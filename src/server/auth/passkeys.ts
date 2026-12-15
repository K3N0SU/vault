import type { Request, Response, Router } from 'express';
import { and, eq } from 'drizzle-orm';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { z } from 'zod';
import type { Ctx, UserRow } from '../context';
import { users, webauthnCredentials } from '../db/schema';
import { audit } from '../lib/audit';
import { verifyPassword } from '../lib/passwords';
import { bindingFor } from './csrf';
import { requireAuth } from './middleware';

const CHALLENGE_TTL = 5 * 60_000;
type Purpose = 'register' | 'login' | 'mfa';

export class ChallengeStore {
  private map = new Map<string, { challenge: string; expiresAt: number }>();
  constructor(private now: () => number) {}
  put(purpose: Purpose, key: string, challenge: string) {
    const t = this.now();
    if (this.map.size > 10_000) for (const [k, v] of this.map) if (v.expiresAt < t) this.map.delete(k);
    this.map.set(`${purpose}:${key}`, { challenge, expiresAt: t + CHALLENGE_TTL });
  }
  take(purpose: Purpose, key: string): string | null {
    const k = `${purpose}:${key}`;
    const v = this.map.get(k);
    this.map.delete(k);
    return v && v.expiresAt >= this.now() ? v.challenge : null;
  }
}

const responseSchema = z
  .object({ id: z.string().min(1).max(1024), rawId: z.string().max(1024), type: z.literal('public-key'), response: z.record(z.string(), z.unknown()) })
  .passthrough();

export function passkeyCount(ctx: Ctx, userId: string) {
  return ctx.db.select({ id: webauthnCredentials.id }).from(webauthnCredentials).where(eq(webauthnCredentials.userId, userId)).all().length;
}

function rp(ctx: Ctx) {
  return { rpID: ctx.config.rpId, expectedOrigin: ctx.config.allowedOrigins };
}

export async function verifyAssertion(ctx: Ctx, challenge: string | null, raw: unknown, userId?: string): Promise<string | null> {
  const parsed = responseSchema.safeParse(raw);
  if (!challenge || !parsed.success) return null;
  const body = parsed.data as unknown as AuthenticationResponseJSON;
  const cred = ctx.db.select().from(webauthnCredentials).where(eq(webauthnCredentials.id, body.id)).get();
  if (!cred || (userId && cred.userId !== userId)) return null;
  if (body.response.userHandle && Buffer.from(body.response.userHandle, 'base64url').toString('utf8') !== cred.userId) return null;
  try {
    const out = await verifyAuthenticationResponse({
      response: body,
      expectedChallenge: challenge,
      expectedOrigin: rp(ctx).expectedOrigin,
      expectedRPID: rp(ctx).rpID,
      requireUserVerification: true,
      credential: {
        id: cred.id,
        publicKey: new Uint8Array(Buffer.from(cred.publicKey, 'base64url')),
        counter: cred.counter,
        transports: cred.transports ? (JSON.parse(cred.transports) as never) : undefined,
      },
    });
    if (!out.verified) return null;
    const next = out.authenticationInfo.newCounter;
    if (cred.counter > 0 && next <= cred.counter) return null;
    ctx.db.update(webauthnCredentials).set({ counter: next, lastUsedAt: ctx.config.now() }).where(eq(webauthnCredentials.id, cred.id)).run();
    return cred.userId;
  } catch {
    return null;
  }
}

export interface PasskeyHelpers {
  rateLimited(req: Request, res: Response, bucket: string): boolean;
  isLocked(user: UserRow): boolean;
  startSession(req: Request, res: Response, user: UserRow, mfaPending: boolean): string;
  publicUser(user: UserRow): unknown;
  ensureRecoveryCodes(userId: string): string[] | null;
}

export function passkeyRoutes(ctx: Ctx, r: Router, challenges: ChallengeStore, h: PasskeyHelpers) {
  r.get('/passkeys', requireAuth, (req, res) => {
    const rows = ctx.db.select().from(webauthnCredentials).where(eq(webauthnCredentials.userId, req.auth!.user.id)).all();
    res.json(rows.map((c) => ({ id: c.id, name: c.name, createdAt: c.createdAt, lastUsedAt: c.lastUsedAt })));
  });

  r.post('/passkeys/register/options', requireAuth, async (req, res) => {
    const { password } = z.object({ password: z.string().max(128) }).parse(req.body);
    const user = req.auth!.user;
    if (!(await verifyPassword(user.passwordHash, password))) {
      return res.status(400).json({ error: 'invalid_password', message: 'Password is incorrect' });
    }
    const existing = ctx.db.select().from(webauthnCredentials).where(eq(webauthnCredentials.userId, user.id)).all();
    if (existing.length >= 10) return res.status(409).json({ error: 'limit', message: 'You can register up to 10 passkeys' });
    const options = await generateRegistrationOptions({
      rpName: ctx.config.rpName,
      rpID: ctx.config.rpId,
      userName: user.email,
      userDisplayName: user.displayName,
      userID: new Uint8Array(Buffer.from(user.id, 'utf8')),
      attestationType: 'none',
      excludeCredentials: existing.map((c) => ({ id: c.id })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      supportedAlgorithmIDs: [-7, -257],
    });
    challenges.put('register', req.auth!.session.id, options.challenge);
    res.json(options);
  });

  r.post('/passkeys/register/verify', requireAuth, async (req, res) => {
    const body = z.object({ name: z.string().trim().min(1).max(60), response: responseSchema }).parse(req.body);
    const user = req.auth!.user;
    const challenge = challenges.take('register', req.auth!.session.id);
    if (!challenge) return res.status(400).json({ error: 'expired', message: 'Start again; the request expired' });
    let info;
    try {
      const out = await verifyRegistrationResponse({
        response: body.response as unknown as RegistrationResponseJSON,
        expectedChallenge: challenge,
        expectedOrigin: rp(ctx).expectedOrigin,
        expectedRPID: rp(ctx).rpID,
        requireUserVerification: true,
        supportedAlgorithmIDs: [-7, -257],
      });
      if (!out.verified) throw new Error('not verified');
      info = out.registrationInfo;
    } catch (e) {
      return res.status(400).json({ error: 'invalid_response', message: `Passkey could not be verified: ${(e as Error).message}` });
    }
    const cred = info.credential;
    if (ctx.db.select().from(webauthnCredentials).where(eq(webauthnCredentials.id, cred.id)).get()) {
      return res.status(409).json({ error: 'exists', message: 'This passkey is already registered' });
    }
    ctx.db
      .insert(webauthnCredentials)
      .values({
        id: cred.id,
        userId: user.id,
        publicKey: Buffer.from(cred.publicKey).toString('base64url'),
        counter: cred.counter,
        transports: cred.transports ? JSON.stringify(cred.transports) : null,
        name: body.name,
        createdAt: ctx.config.now(),
      })
      .run();
    audit(ctx, req, 'auth.passkey.registered', user.id, { name: body.name });
    const recoveryCodes = h.ensureRecoveryCodes(user.id);
    res.status(201).json({ id: cred.id, recoveryCodes });
  });

  r.delete('/passkeys/:id', requireAuth, async (req, res) => {
    const { password } = z.object({ password: z.string().max(128) }).parse(req.body ?? {});
    if (!(await verifyPassword(req.auth!.user.passwordHash, password))) {
      return res.status(400).json({ error: 'invalid_password', message: 'Password is incorrect' });
    }
    const out = ctx.db
      .delete(webauthnCredentials)
      .where(and(eq(webauthnCredentials.id, String(req.params.id)), eq(webauthnCredentials.userId, req.auth!.user.id)))
      .run();
    if (out.changes === 0) return res.status(404).json({ error: 'not_found' });
    audit(ctx, req, 'auth.passkey.removed', req.auth!.user.id);
    res.json({ ok: true });
  });

  r.post('/passkeys/login/options', async (req, res) => {
    if (h.rateLimited(req, res, 'passkey')) return;
    const key = bindingFor(req, ctx);
    if (!key) return res.status(400).json({ error: 'no_session' });
    const options = await generateAuthenticationOptions({ rpID: ctx.config.rpId, userVerification: 'required', allowCredentials: [] });
    challenges.put('login', key, options.challenge);
    res.json(options);
  });

  r.post('/passkeys/login/verify', async (req, res) => {
    if (h.rateLimited(req, res, 'passkey')) return;
    const key = bindingFor(req, ctx);
    const { response } = z.object({ response: z.unknown() }).parse(req.body);
    const userId = await verifyAssertion(ctx, key ? challenges.take('login', key) : null, response);
    const user = userId ? ctx.db.select().from(users).where(eq(users.id, userId)).get() : undefined;
    if (!user) {
      audit(ctx, req, 'auth.passkey.failure', null, { stage: 'login' });
      return res.status(401).json({ error: 'invalid_passkey', message: 'That passkey was not accepted' });
    }
    if (h.isLocked(user)) return res.status(429).json({ error: 'locked', message: 'Too many failed attempts. Try again in 15 minutes.' });
    const csrfToken = h.startSession(req, res, user, false);
    audit(ctx, req, 'auth.passkey.success', user.id, { stage: 'login' });
    res.json({ status: 'ok', user: h.publicUser(user), csrfToken });
  });

  r.post('/mfa/passkey-options', async (req, res) => {
    if (!req.auth || !req.auth.session.mfaPending) return res.status(401).json({ error: 'unauthenticated' });
    const creds = ctx.db.select().from(webauthnCredentials).where(eq(webauthnCredentials.userId, req.auth.user.id)).all();
    if (creds.length === 0) return res.status(409).json({ error: 'no_passkeys' });
    const options = await generateAuthenticationOptions({
      rpID: ctx.config.rpId,
      userVerification: 'required',
      allowCredentials: creds.map((c) => ({ id: c.id, transports: c.transports ? JSON.parse(c.transports) : undefined })),
    });
    challenges.put('mfa', req.auth.session.id, options.challenge);
    res.json(options);
  });
}
