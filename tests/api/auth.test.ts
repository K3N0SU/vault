import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { Client, makeEnv } from '../helpers';
import { auditLog, sessions, users } from '../../src/server/db/schema';
import { base32Decode, totp } from '../../src/server/lib/totp';

const PW = 'a-long-enough-password';

function events(env: ReturnType<typeof makeEnv>) {
  return env.db.select().from(auditLog).all().map((a) => a.event);
}

describe('registration and login', () => {
  it('registers, stores an argon2id hash and sets a hardened session cookie', async () => {
    const env = makeEnv();
    const c = new Client(env);
    await c.refreshCsrf();
    const res = await c.agent
      .post('/api/auth/register')
      .set('x-csrf-token', c.csrf)
      .send({ email: 'A@Example.test', password: PW, displayName: 'A' });
    expect(res.status).toBe(201);
    const cookie = res.headers['set-cookie'] as unknown as string[];
    const sid = cookie.find((x) => x.startsWith('vault_sid='))!;
    expect(sid).toMatch(/HttpOnly/i);
    expect(sid).toMatch(/SameSite=Strict/i);
    const row = env.db.select().from(users).where(eq(users.email, 'a@example.test')).get()!;
    expect(row.passwordHash.startsWith('$argon2id$')).toBe(true);
    const token = decodeURIComponent(sid.split(';')[0].split('=')[1]);
    expect(env.db.select().from(sessions).all().some((s) => s.id === token)).toBe(false);
    const me = await c.get('/api/auth/me');
    expect(me.body.user.email).toBe('a@example.test');
  });

  it('rejects weak passwords and duplicate emails', async () => {
    const env = makeEnv();
    const c = new Client(env);
    expect((await c.post('/api/auth/register', { email: 'b@x.test', password: 'short', displayName: 'B' })).status).toBe(400);
    await c.register('b@x.test');
    const d = new Client(env);
    expect((await d.post('/api/auth/register', { email: 'b@x.test', password: PW, displayName: 'B' })).status).toBe(409);
  });

  it('gives the same answer for unknown email and wrong password', async () => {
    const env = makeEnv();
    await new Client(env).register('c@x.test');
    const c = new Client(env);
    const a = await c.login('c@x.test', 'wrong-password-123');
    const b = await c.login('nobody@x.test', 'wrong-password-123');
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body).toEqual(b.body);
  });

  it('locks the account after five failures, even for the right password, then unlocks after 15 minutes', async () => {
    const env = makeEnv();
    await new Client(env).register('d@x.test');
    const c = new Client(env);
    for (let i = 0; i < 5; i++) expect((await c.login('d@x.test', 'wrong-password-123')).status).toBe(401);
    const locked = await c.login('d@x.test', PW);
    expect(locked.status).toBe(429);
    expect(locked.body.error).toBe('locked');
    expect(events(env)).toContain('auth.login.locked');
    env.clock.t += 15 * 60_000 + 1;
    expect((await c.login('d@x.test', PW)).status).toBe(200);
  });

  it('locks unknown emails the same way so lockout does not reveal which accounts exist', async () => {
    const env = makeEnv();
    const c = new Client(env);
    for (let i = 0; i < 5; i++) await c.login('ghost@x.test', 'wrong-password-123');
    expect((await c.login('ghost@x.test', 'wrong-password-123')).body.error).toBe('locked');
  });

  it('rate limits login attempts per IP', async () => {
    const env = makeEnv({ rateLimit: { windowMs: 60_000, max: 3 } });
    const c = new Client(env);
    for (let i = 0; i < 3; i++) expect((await c.login(`u${i}@x.test`, 'wrong-password-123')).status).toBe(401);
    const res = await c.login('u9@x.test', 'wrong-password-123');
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBeDefined();
    env.clock.t += 60_001;
    expect((await c.login('u9@x.test', 'wrong-password-123')).status).toBe(401);
  });
});

describe('sessions', () => {
  it('rotates the session id on login', async () => {
    const env = makeEnv();
    const c = new Client(env);
    await c.register('e@x.test');
    const before = env.db.select().from(sessions).all().map((s) => s.id);
    await c.login('e@x.test');
    const after = env.db.select().from(sessions).all().map((s) => s.id);
    expect(after).toHaveLength(1);
    expect(before).not.toContain(after[0]);
  });

  it('expires after 30 minutes idle and after 12 hours absolute', async () => {
    const env = makeEnv();
    const c = new Client(env);
    await c.register('f@x.test');
    env.clock.t += 29 * 60_000;
    expect((await c.get('/api/auth/me')).status).toBe(200);
    env.clock.t += 31 * 60_000;
    expect((await c.get('/api/auth/me')).status).toBe(401);

    await c.login('f@x.test');
    for (let i = 0; i < 25; i++) {
      env.clock.t += 29 * 60_000;
      await c.get('/api/auth/me');
    }
    expect((await c.get('/api/auth/me')).status).toBe(401);
  });

  it('logout destroys the server-side session', async () => {
    const env = makeEnv();
    const c = new Client(env);
    await c.register('g@x.test');
    const cookie = (await c.agent.get('/api/auth/me')).request.cookies;
    expect(cookie).toBeTruthy();
    await c.post('/api/auth/logout');
    expect(env.db.select().from(sessions).all()).toHaveLength(0);
    expect((await c.get('/api/auth/me')).status).toBe(401);
  });

  it('changing the password signs out every other session', async () => {
    const env = makeEnv();
    const a = new Client(env);
    await a.register('h@x.test');
    const b = new Client(env);
    await b.login('h@x.test');
    const res = await a.post('/api/auth/password/change', { currentPassword: PW, newPassword: 'another-long-password' });
    expect(res.status).toBe(200);
    expect((await a.get('/api/auth/me')).status).toBe(200);
    expect((await b.get('/api/auth/me')).status).toBe(401);
  });

  it('lists and revokes sessions', async () => {
    const env = makeEnv();
    const a = new Client(env);
    await a.register('i@x.test');
    const b = new Client(env);
    await b.login('i@x.test');
    const list = (await a.get('/api/auth/sessions')).body as { id: string; current: boolean }[];
    expect(list).toHaveLength(2);
    const other = list.find((s) => !s.current)!;
    expect((await a.send('delete', `/api/auth/sessions/${other.id}`)).status).toBe(200);
    expect((await b.get('/api/auth/me')).status).toBe(401);
  });
});

describe('CSRF', () => {
  it('rejects writes without the token, with a token from another session, or from a foreign origin', async () => {
    const env = makeEnv();
    const c = new Client(env);
    await c.register('j@x.test');
    const body = { name: 'X', type: 'checking', currency: 'USD', openedOn: '2026-01-01' };

    expect((await c.agent.post('/api/accounts').send(body)).status).toBe(403);

    const other = new Client(env);
    await other.register('k@x.test');
    expect((await c.agent.post('/api/accounts').set('x-csrf-token', other.csrf).send(body)).status).toBe(403);

    expect(
      (await c.agent.post('/api/accounts').set({ 'x-csrf-token': c.csrf, origin: 'https://evil.example' }).send(body)).status,
    ).toBe(403);
    expect(
      (await c.agent.post('/api/accounts').set({ 'x-csrf-token': c.csrf, 'sec-fetch-site': 'cross-site' }).send(body)).status,
    ).toBe(403);
    expect(events(env)).toContain('csrf.rejected');

    expect((await c.agent.post('/api/accounts').set('x-csrf-token', c.csrf).send(body)).status).toBe(201);
  });

  it('protects the login form too (pre-session token)', async () => {
    const env = makeEnv();
    const c = new Client(env);
    await c.register('l@x.test');
    const fresh = new Client(env);
    expect((await fresh.agent.post('/api/auth/login').send({ email: 'l@x.test', password: PW })).status).toBe(403);
  });

  it('invalidates the token when the session rotates', async () => {
    const env = makeEnv();
    const c = new Client(env);
    await c.register('m@x.test');
    const old = c.csrf;
    await c.login('m@x.test');
    expect(c.csrf).not.toBe(old);
    const res = await c.agent.post('/api/auth/logout').set('x-csrf-token', old);
    expect(res.status).toBe(403);
  });
});

describe('TOTP two-factor', () => {
  async function enroll(env: ReturnType<typeof makeEnv>, email: string) {
    const c = new Client(env);
    await c.register(email);
    const setup = await c.post('/api/auth/totp/setup', { password: PW });
    expect(setup.status).toBe(200);
    expect(setup.body.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(setup.body.otpauthUrl).toContain('otpauth://totp/');
    const secret = base32Decode(setup.body.secret);
    const row = env.db.select().from(users).where(eq(users.email, email)).get()!;
    expect(row.totpSecretEnc).not.toContain(setup.body.secret);
    expect((await c.post('/api/auth/totp/enable', { code: '000000' })).status).toBe(400);
    const en = await c.post('/api/auth/totp/enable', { code: totp(secret, env.clock.t) });
    expect(en.status).toBe(200);
    expect(en.body.recoveryCodes).toHaveLength(10);
    return { secret, recoveryCodes: en.body.recoveryCodes as string[] };
  }

  it('requires a valid code after the password and rotates the session', async () => {
    const env = makeEnv();
    const { secret } = await enroll(env, 'n@x.test');
    env.clock.t += 60_000;
    const c = new Client(env);
    const step1 = await c.login('n@x.test');
    expect(step1.body.status).toBe('mfa_required');
    expect((await c.get('/api/accounts')).status).toBe(401);
    expect((await c.post('/api/auth/mfa', { code: '123456' })).status).toBe(401);
    const pendingId = env.db.select().from(sessions).all().find((s) => s.mfaPending)!.id;
    const ok = await c.post('/api/auth/mfa', { code: totp(secret, env.clock.t) });
    expect(ok.status).toBe(200);
    expect(env.db.select().from(sessions).all().some((s) => s.id === pendingId)).toBe(false);
    expect((await c.get('/api/accounts')).status).toBe(200);
    expect(events(env)).toContain('auth.mfa.success');
  });

  it('rejects a replayed code', async () => {
    const env = makeEnv();
    const { secret } = await enroll(env, 'o@x.test');
    env.clock.t += 60_000;
    const code = totp(secret, env.clock.t);
    const a = new Client(env);
    await a.login('o@x.test');
    expect((await a.post('/api/auth/mfa', { code })).status).toBe(200);
    const b = new Client(env);
    await b.login('o@x.test');
    expect((await b.post('/api/auth/mfa', { code })).status).toBe(401);
  });

  it('accepts each recovery code once', async () => {
    const env = makeEnv();
    const { recoveryCodes } = await enroll(env, 'p@x.test');
    const a = new Client(env);
    await a.login('p@x.test');
    expect((await a.post('/api/auth/mfa', { recoveryCode: recoveryCodes[0].toUpperCase() })).status).toBe(200);
    const status = await a.get('/api/auth/recovery-codes/status');
    expect(status.body).toEqual({ total: 10, remaining: 9 });
    const b = new Client(env);
    await b.login('p@x.test');
    expect((await b.post('/api/auth/mfa', { recoveryCode: recoveryCodes[0] })).status).toBe(401);
  });

  it('counts wrong codes toward lockout and kills the pending session', async () => {
    const env = makeEnv();
    await enroll(env, 'q@x.test');
    const c = new Client(env);
    await c.login('q@x.test');
    for (let i = 0; i < 5; i++) await c.post('/api/auth/mfa', { code: '000000' });
    expect(env.db.select().from(sessions).all().filter((s) => s.mfaPending)).toHaveLength(0);
    await c.refreshCsrf();
    expect((await c.login('q@x.test')).status).toBe(429);
  });

  it('disables only with password and a current code', async () => {
    const env = makeEnv();
    const { secret } = await enroll(env, 'r@x.test');
    const c = new Client(env);
    await c.login('r@x.test');
    env.clock.t += 60_000;
    await c.post('/api/auth/mfa', { code: totp(secret, env.clock.t) });
    env.clock.t += 60_000;
    expect((await c.post('/api/auth/totp/disable', { password: 'nope-nope-nope', code: totp(secret, env.clock.t) })).status).toBe(400);
    expect((await c.post('/api/auth/totp/disable', { password: PW, code: totp(secret, env.clock.t) })).status).toBe(200);
    expect(events(env)).toContain('auth.totp.disabled');
  });
});

describe('password reset', () => {
  it('sends a single-use, expiring token and stores only its hash', async () => {
    const env = makeEnv();
    const owner = new Client(env);
    await owner.register('s@x.test');
    const c = new Client(env);
    expect((await c.post('/api/auth/password-reset/request', { email: 's@x.test' })).status).toBe(202);
    expect((await c.post('/api/auth/password-reset/request', { email: 'nobody@x.test' })).status).toBe(202);
    expect(env.mail).toHaveLength(1);
    const token = env.mail[0].url.split('#token=')[1];
    const stored = env.db.$client.prepare('select token_hash from password_reset_tokens').all() as { token_hash: string }[];
    expect(stored[0].token_hash).not.toBe(token);

    const res = await c.post('/api/auth/password-reset/confirm', { token, password: 'brand-new-password-1' });
    expect(res.status).toBe(200);
    expect((await owner.get('/api/auth/me')).status).toBe(401);
    expect((await c.post('/api/auth/password-reset/confirm', { token, password: 'another-new-password' })).status).toBe(400);
    expect((await c.login('s@x.test', 'brand-new-password-1')).status).toBe(200);
  });

  it('rejects an expired token', async () => {
    const env = makeEnv();
    await new Client(env).register('t@x.test');
    const c = new Client(env);
    await c.post('/api/auth/password-reset/request', { email: 't@x.test' });
    const token = env.mail[0].url.split('#token=')[1];
    env.clock.t += 31 * 60_000;
    expect((await c.post('/api/auth/password-reset/confirm', { token, password: 'brand-new-password-1' })).status).toBe(400);
  });
});

describe('security headers', () => {
  it('sends a strict CSP and related headers', async () => {
    const env = makeEnv();
    const res = await new Client(env).get('/api/auth/csrf');
    const csp = res.headers['content-security-policy'];
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('no-store');
  });
});
