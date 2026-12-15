import { Router, type Request, type Response } from 'express';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import QRCode from 'qrcode';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Ctx, UserRow } from '../context';
import { auditLog, passwordResetTokens, recoveryCodes, sessions, users } from '../db/schema';
import { audit } from '../lib/audit';
import { randomToken, sha256Hex } from '../lib/crypto';
import { burnVerify, hashPassword, passwordSchema, verifyPassword } from '../lib/passwords';
import { RateLimiter } from '../lib/ratelimit';
import { base32Decode, base32Encode, generateTotpSecret, otpauthUrl, verifyTotp } from '../lib/totp';
import { randomBytes } from 'node:crypto';
import { csrfTokenForBinding, issueCsrfToken } from './csrf';
import { requireAuth } from './middleware';
import { createSession, destroySession, destroyUserSessions } from './session';
import { ChallengeStore, passkeyCount, passkeyRoutes, verifyAssertion } from './passkeys';

const emailSchema = z.string().trim().toLowerCase().email().max(254);

const loginBody = z.object({ email: emailSchema, password: z.string().min(1).max(128) });
const registerBody = z.object({
  email: emailSchema,
  password: passwordSchema,
  displayName: z.string().trim().min(1).max(80),
});
const mfaBody = z.union([
  z.object({ code: z.string().trim().regex(/^\d{6}$/) }),
  z.object({ recoveryCode: z.string().trim().min(10).max(20) }),
  z.object({ passkey: z.record(z.string(), z.unknown()) }),
]);

export function publicUser(u: UserRow) {
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    role: u.role,
    baseCurrency: u.baseCurrency,
    totpEnabled: u.totpEnabled,
  };
}

function normalizeRecovery(code: string) {
  return code.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function makeRecoveryCodes(ctx: Ctx, userId: string): string[] {
  ctx.db.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId)).run();
  const codes: string[] = [];
  for (let i = 0; i < 10; i++) {
    const raw = base32Encode(randomBytes(7)).slice(0, 10).toLowerCase();
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
    ctx.db.insert(recoveryCodes).values({ userId, codeHash: sha256Hex(normalizeRecovery(raw)) }).run();
  }
  return codes;
}

export function authRouter(ctx: Ctx): Router {
  const r = Router();
  const limiter = new RateLimiter(ctx.config.rateLimit.windowMs, ctx.config.rateLimit.max, ctx.config.now);
  const ghostFailures = new Map<string, { count: number; lockedUntil: number }>();

  function rateLimited(req: Request, res: Response, bucket: string): boolean {
    const wait = limiter.take(`${bucket}:${req.ip}`);
    if (wait > 0) {
      audit(ctx, req, 'auth.ratelimited', req.auth?.user.id ?? null, { bucket });
      res.set('Retry-After', String(Math.ceil(wait / 1000)));
      res.status(429).json({ error: 'rate_limited', message: 'Too many requests. Try again later.' });
      return true;
    }
    return false;
  }

  function recordFailure(user: UserRow): boolean {
    const failures = user.failedLogins + 1;
    const locks = failures >= ctx.config.lockout.maxFailures;
    ctx.db
      .update(users)
      .set(
        locks
          ? { failedLogins: 0, lockedUntil: ctx.config.now() + ctx.config.lockout.lockMs }
          : { failedLogins: failures },
      )
      .where(eq(users.id, user.id))
      .run();
    return locks;
  }

  function isLocked(user: UserRow) {
    return user.lockedUntil != null && user.lockedUntil > ctx.config.now();
  }

  function lockedResponse(res: Response) {
    res.status(429).json({ error: 'locked', message: 'Too many failed attempts. Try again in 15 minutes.' });
  }

  function startSession(req: Request, res: Response, user: UserRow, mfaPending: boolean) {
    if (req.auth) destroySession(ctx, res, req.auth.session.id);
    const sid = createSession(ctx, req, res, user.id, mfaPending);
    return csrfTokenForBinding(ctx, `sid:${sid}`);
  }

  function mfaMethods(user: UserRow) {
    const m: string[] = [];
    if (user.totpEnabled) m.push('totp');
    if (passkeyCount(ctx, user.id) > 0) m.push('passkey');
    if (m.length) m.push('recovery');
    return m;
  }

  const challenges = new ChallengeStore(ctx.config.now);
  passkeyRoutes(ctx, r, challenges, {
    rateLimited,
    isLocked,
    startSession,
    publicUser,
    ensureRecoveryCodes: (userId) => {
      const left = ctx.db.select().from(recoveryCodes).where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt))).all();
      return left.length ? null : makeRecoveryCodes(ctx, userId);
    },
  });

  r.get('/csrf', (req, res) => {
    res.json({ csrfToken: issueCsrfToken(ctx, req, res) });
  });

  r.get('/me', (req, res) => {
    if (!req.auth) return res.status(401).json({ error: 'unauthenticated' });
    const csrfToken = csrfTokenForBinding(ctx, `sid:${req.auth.session.id}`);
    if (req.auth.session.mfaPending) return res.json({ status: 'mfa_required', methods: mfaMethods(req.auth.user), csrfToken });
    res.json({ status: 'ok', user: publicUser(req.auth.user), csrfToken });
  });

  r.post('/register', async (req, res) => {
    if (rateLimited(req, res, 'register')) return;
    const body = registerBody.parse(req.body);
    const exists = ctx.db.select({ id: users.id }).from(users).where(eq(users.email, body.email)).get();
    if (exists) {
      return res.status(409).json({ error: 'email_taken', message: 'An account with this email already exists' });
    }
    const t = ctx.config.now();
    const id = randomUUID();
    ctx.db
      .insert(users)
      .values({
        id,
        email: body.email,
        displayName: body.displayName,
        passwordHash: await hashPassword(body.password),
        role: 'owner',
        createdAt: t,
        passwordChangedAt: t,
      })
      .run();
    const user = ctx.db.select().from(users).where(eq(users.id, id)).get()!;
    audit(ctx, req, 'auth.register', id);
    const csrfToken = startSession(req, res, user, false);
    res.status(201).json({ status: 'ok', user: publicUser(user), csrfToken });
  });

  r.post('/login', async (req, res) => {
    if (rateLimited(req, res, 'login')) return;
    const body = loginBody.parse(req.body);
    const user = ctx.db.select().from(users).where(eq(users.email, body.email)).get();

    if (!user) {
      await burnVerify(body.password);
      const g = ghostFailures.get(body.email) ?? { count: 0, lockedUntil: 0 };
      if (g.lockedUntil > ctx.config.now()) {
        audit(ctx, req, 'auth.login.locked', null, { email: body.email });
        return lockedResponse(res);
      }
      g.count++;
      if (g.count >= ctx.config.lockout.maxFailures) {
        g.count = 0;
        g.lockedUntil = ctx.config.now() + ctx.config.lockout.lockMs;
      }
      ghostFailures.set(body.email, g);
      audit(ctx, req, 'auth.login.failure', null, { email: body.email, reason: 'unknown email' });
      return res.status(401).json({ error: 'invalid_credentials', message: 'Email or password is incorrect' });
    }

    const ok = await verifyPassword(user.passwordHash, body.password);
    if (isLocked(user)) {
      audit(ctx, req, 'auth.login.locked', user.id);
      return lockedResponse(res);
    }
    if (!ok) {
      const nowLocked = recordFailure(user);
      audit(ctx, req, 'auth.login.failure', user.id, { reason: 'bad password', locked: nowLocked });
      return res.status(401).json({ error: 'invalid_credentials', message: 'Email or password is incorrect' });
    }

    ctx.db.update(users).set({ failedLogins: 0, lockedUntil: null }).where(eq(users.id, user.id)).run();
    const methods = mfaMethods(user);
    if (methods.length) {
      const csrfToken = startSession(req, res, user, true);
      audit(ctx, req, 'auth.login.success', user.id, { stage: 'password', mfa: 'pending' });
      return res.json({ status: 'mfa_required', methods, csrfToken });
    }
    const csrfToken = startSession(req, res, user, false);
    audit(ctx, req, 'auth.login.success', user.id);
    res.json({ status: 'ok', user: publicUser(user), csrfToken });
  });

  r.post('/mfa', async (req, res) => {
    if (rateLimited(req, res, 'mfa')) return;
    if (!req.auth || !req.auth.session.mfaPending) return res.status(401).json({ error: 'unauthenticated' });
    const body = mfaBody.parse(req.body);
    const user = req.auth.user;
    if (isLocked(user)) {
      destroySession(ctx, res, req.auth.session.id);
      return lockedResponse(res);
    }

    let passed = false;
    if ('passkey' in body) {
      passed = (await verifyAssertion(ctx, challenges.take('mfa', req.auth.session.id), body.passkey, user.id)) === user.id;
    } else if ('code' in body) {
      if (!user.totpEnabled) return res.status(400).json({ error: 'totp_not_enabled' });
      const secret = base32Decode(ctx.crypto.decrypt(user.id, 'totp', user.totpSecretEnc!));
      const counter = verifyTotp(secret, body.code, ctx.config.now(), { lastUsedCounter: user.totpLastCounter });
      if (counter !== null) {
        ctx.db.update(users).set({ totpLastCounter: counter }).where(eq(users.id, user.id)).run();
        passed = true;
      }
    } else {
      const hash = sha256Hex(normalizeRecovery(body.recoveryCode));
      const code = ctx.db
        .select()
        .from(recoveryCodes)
        .where(and(eq(recoveryCodes.userId, user.id), eq(recoveryCodes.codeHash, hash), isNull(recoveryCodes.usedAt)))
        .get();
      if (code) {
        ctx.db.update(recoveryCodes).set({ usedAt: ctx.config.now() }).where(eq(recoveryCodes.id, code.id)).run();
        audit(ctx, req, 'auth.recovery.used', user.id);
        passed = true;
      }
    }

    if (!passed) {
      const locked = recordFailure(user);
      audit(ctx, req, 'auth.mfa.failure', user.id, { locked });
      if (locked) destroySession(ctx, res, req.auth.session.id);
      return res.status(401).json({ error: 'invalid_code', message: 'That code is not valid' });
    }
    ctx.db.update(users).set({ failedLogins: 0, lockedUntil: null }).where(eq(users.id, user.id)).run();
    const csrfToken = startSession(req, res, user, false);
    audit(ctx, req, 'auth.mfa.success', user.id, { method: 'passkey' in body ? 'passkey' : 'code' in body ? 'totp' : 'recovery' });
    res.json({ status: 'ok', user: publicUser(user), csrfToken });
  });

  r.post('/logout', (req, res) => {
    if (req.auth) {
      audit(ctx, req, 'auth.logout', req.auth.user.id);
      destroySession(ctx, res, req.auth.session.id);
    }
    res.json({ ok: true });
  });

  r.post('/password/change', requireAuth, async (req, res) => {
    if (rateLimited(req, res, 'password')) return;
    const body = z.object({ currentPassword: z.string().max(128), newPassword: passwordSchema }).parse(req.body);
    const user = req.auth!.user;
    if (!(await verifyPassword(user.passwordHash, body.currentPassword))) {
      return res.status(400).json({ error: 'invalid_password', message: 'Current password is incorrect' });
    }
    const t = ctx.config.now();
    ctx.db
      .update(users)
      .set({ passwordHash: await hashPassword(body.newPassword), passwordChangedAt: t })
      .where(eq(users.id, user.id))
      .run();
    destroyUserSessions(ctx, user.id);
    const csrfToken = startSession(req, res, { ...user, passwordChangedAt: t }, false);
    audit(ctx, req, 'auth.password.change', user.id);
    res.json({ ok: true, csrfToken });
  });

  r.post('/password-reset/request', async (req, res) => {
    if (rateLimited(req, res, 'reset')) return;
    const { email } = z.object({ email: emailSchema }).parse(req.body);
    const user = ctx.db.select().from(users).where(eq(users.email, email)).get();
    if (user) {
      const token = randomToken(32);
      const t = ctx.config.now();
      ctx.db.delete(passwordResetTokens).where(eq(passwordResetTokens.userId, user.id)).run();
      ctx.db
        .insert(passwordResetTokens)
        .values({ tokenHash: sha256Hex(token), userId: user.id, createdAt: t, expiresAt: t + ctx.config.resetTokenTtlMs })
        .run();
      const origin = ctx.config.allowedOrigins[0] ?? '';
      await ctx.mailer.sendPasswordReset(user.email, `${origin}/reset-password#token=${token}`);
      audit(ctx, req, 'auth.password.reset.request', user.id);
    }
    res.status(202).json({ ok: true });
  });

  r.post('/password-reset/confirm', async (req, res) => {
    if (rateLimited(req, res, 'reset')) return;
    const body = z.object({ token: z.string().min(20).max(100), password: passwordSchema }).parse(req.body);
    const t = ctx.config.now();
    const row = ctx.db
      .select()
      .from(passwordResetTokens)
      .where(
        and(
          eq(passwordResetTokens.tokenHash, sha256Hex(body.token)),
          isNull(passwordResetTokens.usedAt),
          gt(passwordResetTokens.expiresAt, t),
        ),
      )
      .get();
    if (!row) return res.status(400).json({ error: 'invalid_token', message: 'This reset link is invalid or has expired' });
    ctx.db.update(passwordResetTokens).set({ usedAt: t }).where(eq(passwordResetTokens.tokenHash, row.tokenHash)).run();
    ctx.db
      .update(users)
      .set({ passwordHash: await hashPassword(body.password), passwordChangedAt: t, failedLogins: 0, lockedUntil: null })
      .where(eq(users.id, row.userId))
      .run();
    destroyUserSessions(ctx, row.userId);
    audit(ctx, req, 'auth.password.reset.complete', row.userId);
    res.json({ ok: true });
  });

  r.post('/totp/setup', requireAuth, async (req, res) => {
    const { password } = z.object({ password: z.string().max(128) }).parse(req.body);
    const user = req.auth!.user;
    if (user.totpEnabled) return res.status(409).json({ error: 'already_enabled' });
    if (!(await verifyPassword(user.passwordHash, password))) {
      return res.status(400).json({ error: 'invalid_password', message: 'Password is incorrect' });
    }
    const secret = generateTotpSecret();
    ctx.db
      .update(users)
      .set({ totpSecretEnc: ctx.crypto.encrypt(user.id, 'totp', secret), totpLastCounter: null })
      .where(eq(users.id, user.id))
      .run();
    const url = otpauthUrl(secret, user.email);
    const qrDataUrl = await QRCode.toDataURL(url, { margin: 1, width: 220, errorCorrectionLevel: 'M' });
    res.json({ secret, otpauthUrl: url, qrDataUrl });
  });

  r.post('/totp/enable', requireAuth, (req, res) => {
    const { code } = z.object({ code: z.string().trim().regex(/^\d{6}$/) }).parse(req.body);
    const user = req.auth!.user;
    if (user.totpEnabled) return res.status(409).json({ error: 'already_enabled' });
    if (!user.totpSecretEnc) return res.status(400).json({ error: 'setup_required' });
    const secret = base32Decode(ctx.crypto.decrypt(user.id, 'totp', user.totpSecretEnc));
    const counter = verifyTotp(secret, code, ctx.config.now());
    if (counter === null) return res.status(400).json({ error: 'invalid_code', message: 'That code is not valid' });
    ctx.db.update(users).set({ totpEnabled: true, totpLastCounter: counter }).where(eq(users.id, user.id)).run();
    const codes = makeRecoveryCodes(ctx, user.id);
    audit(ctx, req, 'auth.totp.enabled', user.id);
    res.json({ recoveryCodes: codes });
  });

  r.post('/totp/disable', requireAuth, async (req, res) => {
    const body = z.object({ password: z.string().max(128), code: z.string().trim().regex(/^\d{6}$/) }).parse(req.body);
    const user = req.auth!.user;
    if (!user.totpEnabled) return res.status(409).json({ error: 'not_enabled' });
    const secret = base32Decode(ctx.crypto.decrypt(user.id, 'totp', user.totpSecretEnc!));
    const passwordOk = await verifyPassword(user.passwordHash, body.password);
    const counter = verifyTotp(secret, body.code, ctx.config.now(), { lastUsedCounter: user.totpLastCounter });
    if (!passwordOk || counter === null) {
      return res.status(400).json({ error: 'invalid_credentials', message: 'Password or code is incorrect' });
    }
    ctx.db
      .update(users)
      .set({ totpEnabled: false, totpSecretEnc: null, totpLastCounter: null })
      .where(eq(users.id, user.id))
      .run();
    if (passkeyCount(ctx, user.id) === 0) ctx.db.delete(recoveryCodes).where(eq(recoveryCodes.userId, user.id)).run();
    audit(ctx, req, 'auth.totp.disabled', user.id);
    res.json({ ok: true });
  });

  r.post('/recovery-codes/regenerate', requireAuth, async (req, res) => {
    const { password } = z.object({ password: z.string().max(128) }).parse(req.body);
    const user = req.auth!.user;
    if (mfaMethods(user).length === 0) return res.status(409).json({ error: 'not_enabled' });
    if (!(await verifyPassword(user.passwordHash, password))) {
      return res.status(400).json({ error: 'invalid_password', message: 'Password is incorrect' });
    }
    const codes = makeRecoveryCodes(ctx, user.id);
    audit(ctx, req, 'auth.recovery.regenerated', user.id);
    res.json({ recoveryCodes: codes });
  });

  r.get('/recovery-codes/status', requireAuth, (req, res) => {
    const rows = ctx.db.select().from(recoveryCodes).where(eq(recoveryCodes.userId, req.auth!.user.id)).all();
    res.json({ total: rows.length, remaining: rows.filter((c) => c.usedAt == null).length });
  });

  r.get('/sessions', requireAuth, (req, res) => {
    const rows = ctx.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.userId, req.auth!.user.id), eq(sessions.mfaPending, false)))
      .orderBy(desc(sessions.lastSeenAt))
      .all();
    res.json(
      rows.map((s) => ({
        id: s.id.slice(0, 16),
        current: s.id === req.auth!.session.id,
        createdAt: s.createdAt,
        lastSeenAt: s.lastSeenAt,
        ip: s.ip,
        userAgent: s.userAgent,
      })),
    );
  });

  r.delete('/sessions/:id', requireAuth, (req, res) => {
    const prefix = z.string().regex(/^[0-9a-f]{16}$/).parse(req.params.id);
    const rows = ctx.db.select().from(sessions).where(eq(sessions.userId, req.auth!.user.id)).all();
    const target = rows.find((s) => s.id.startsWith(prefix));
    if (!target) return res.status(404).json({ error: 'not_found' });
    if (target.id === req.auth!.session.id) destroySession(ctx, res, target.id);
    else ctx.db.delete(sessions).where(eq(sessions.id, target.id)).run();
    audit(ctx, req, 'auth.session.revoked', req.auth!.user.id);
    res.json({ ok: true });
  });

  r.get('/audit', requireAuth, (req, res) => {
    const rows = ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.userId, req.auth!.user.id))
      .orderBy(desc(auditLog.id))
      .limit(100)
      .all();
    res.json(rows.map((a) => ({ ...a, detail: a.detail ? JSON.parse(a.detail) : null })));
  });

  return r;
}
