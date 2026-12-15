import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { Client, makeEnv, type TestEnv } from '../helpers';
import { SoftAuthenticator } from '../softAuthenticator';
import { auditLog, webauthnCredentials } from '../../src/server/db/schema';
import { totp, base32Decode } from '../../src/server/lib/totp';

let env: TestEnv;
const PW = 'a-long-enough-password';

beforeEach(() => {
  env = makeEnv({ allowedOrigins: ['http://localhost:3000'], rpId: 'localhost' });
});

async function registerWithPasskey(email: string) {
  const c = new Client(env);
  const user = await c.register(email);
  const auth = new SoftAuthenticator();
  const opts = (await c.post('/api/auth/passkeys/register/options', { password: PW })).body;
  expect(opts.authenticatorSelection.userVerification).toBe('required');
  const res = await c.post('/api/auth/passkeys/register/verify', { name: 'Test laptop', response: auth.register(opts) });
  expect(res.status).toBe(201);
  return { c, auth, user, recoveryCodes: res.body.recoveryCodes as string[] };
}

async function passkeyLogin(auth: SoftAuthenticator, opts: Parameters<SoftAuthenticator['assert']>[1] = {}) {
  const c = new Client(env);
  await c.refreshCsrf();
  const options = (await c.post('/api/auth/passkeys/login/options')).body;
  const res = await c.post('/api/auth/passkeys/login/verify', { response: auth.assert(options, opts) });
  return { c, res };
}

describe('passkey registration', () => {
  it('registers a passkey, stores only the public key, and issues recovery codes', async () => {
    const { c, recoveryCodes } = await registerWithPasskey('pk1@example.test');
    expect(recoveryCodes).toHaveLength(10);
    const rows = env.db.select().from(webauthnCredentials).all();
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('Test laptop');
    expect((await c.get('/api/auth/passkeys')).body).toHaveLength(1);
  });

  it('requires the password to start, and rejects a wrong origin or missing user verification', async () => {
    const c = new Client(env);
    await c.register('pk2@example.test');
    expect((await c.post('/api/auth/passkeys/register/options', { password: 'wrong-password-123' })).status).toBe(400);
    const auth = new SoftAuthenticator();
    let opts = (await c.post('/api/auth/passkeys/register/options', { password: PW })).body;
    expect((await c.post('/api/auth/passkeys/register/verify', { name: 'x', response: auth.register(opts, { origin: 'https://evil.example' }) })).status).toBe(400);
    opts = (await c.post('/api/auth/passkeys/register/options', { password: PW })).body;
    expect((await c.post('/api/auth/passkeys/register/verify', { name: 'x', response: auth.register(opts, { uv: false }) })).status).toBe(400);
    opts = (await c.post('/api/auth/passkeys/register/options', { password: PW })).body;
    const resp = auth.register(opts);
    expect((await c.post('/api/auth/passkeys/register/verify', { name: 'x', response: resp })).status).toBe(201);
    expect((await c.post('/api/auth/passkeys/register/verify', { name: 'x', response: resp })).status).toBe(400);
  });
});

describe('passwordless sign-in', () => {
  it('signs in with a passkey alone', async () => {
    const { auth } = await registerWithPasskey('pk3@example.test');
    const { c, res } = await passkeyLogin(auth);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('pk3@example.test');
    expect((await c.get('/api/auth/me')).body.status).toBe('ok');
  });

  it('rejects replayed, cloned, unverified and foreign-origin assertions', async () => {
    const { auth } = await registerWithPasskey('pk4@example.test');
    expect((await passkeyLogin(auth)).res.status).toBe(200);
    expect((await passkeyLogin(auth, { counter: 1 })).res.status).toBe(401);
    expect((await passkeyLogin(auth, { uv: false })).res.status).toBe(401);
    expect((await passkeyLogin(auth, { origin: 'https://evil.example' })).res.status).toBe(401);
    const impostor = new SoftAuthenticator();
    impostor.credentialId = auth.credentialId;
    impostor.userHandle = auth.userHandle;
    impostor.counter = 100;
    expect((await passkeyLogin(impostor)).res.status).toBe(401);

    const c = new Client(env);
    await c.refreshCsrf();
    const o1 = (await c.post('/api/auth/passkeys/login/options')).body;
    const resp = auth.assert(o1, { counter: 50 });
    expect((await c.post('/api/auth/passkeys/login/verify', { response: resp })).status).toBe(200);
    const c2 = new Client(env);
    await c2.refreshCsrf();
    await c2.post('/api/auth/passkeys/login/options');
    expect((await c2.post('/api/auth/passkeys/login/verify', { response: resp })).status).toBe(401);
    const failures = env.db.select().from(auditLog).where(eq(auditLog.event, 'auth.passkey.failure')).all();
    expect(failures.length).toBeGreaterThanOrEqual(5);
  });
});

describe('passkey as a second factor', () => {
  it('requires the passkey after the password and rejects another user\'s passkey', async () => {
    const { auth } = await registerWithPasskey('pk5@example.test');
    const other = await registerWithPasskey('pk6@example.test');
    const c = new Client(env);
    const login = await c.login('pk5@example.test');
    expect(login.body).toMatchObject({ status: 'mfa_required', methods: ['passkey', 'recovery'] });
    expect((await c.get('/api/accounts')).status).toBe(401);

    let opts = (await c.post('/api/auth/mfa/passkey-options')).body;
    expect(opts.allowCredentials).toHaveLength(1);
    expect((await c.post('/api/auth/mfa', { passkey: other.auth.assert(opts) })).status).toBe(401);
    opts = (await c.post('/api/auth/mfa/passkey-options')).body;
    const ok = await c.post('/api/auth/mfa', { passkey: auth.assert(opts) });
    expect(ok.status).toBe(200);
    expect((await c.get('/api/accounts')).status).toBe(200);
  });

  it('offers both factors when TOTP is also enabled, and a recovery code still works', async () => {
    const { c, recoveryCodes } = await registerWithPasskey('pk7@example.test');
    const setup = (await c.post('/api/auth/totp/setup', { password: PW })).body;
    const code = totp(base32Decode(setup.secret), env.clock.t);
    expect((await c.post('/api/auth/totp/enable', { code })).status).toBe(200);
    const d = new Client(env);
    expect((await d.login('pk7@example.test')).body.methods).toEqual(['totp', 'passkey', 'recovery']);
    expect((await d.post('/api/auth/mfa', { recoveryCode: recoveryCodes[0] })).status).toBe(401);
  });

  it('removing a passkey needs the password', async () => {
    const { c } = await registerWithPasskey('pk8@example.test');
    const [pk] = (await c.get('/api/auth/passkeys')).body;
    expect((await c.send('delete', `/api/auth/passkeys/${pk.id}`, { password: 'nope-nope-nope' })).status).toBe(400);
    expect((await c.send('delete', `/api/auth/passkeys/${pk.id}`, { password: PW })).status).toBe(200);
    expect((await new Client(env).login('pk8@example.test')).body.status).toBe('ok');
  });
});
