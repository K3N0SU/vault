import type { Request, Response } from 'express';
import { and, eq, ne } from 'drizzle-orm';
import { sessions, users } from '../db/schema';
import { clientIp, type AuthState, type Ctx } from '../context';
import { randomToken, sha256Hex } from '../lib/crypto';

export function sessionCookieName(ctx: Ctx) {
  return ctx.config.production ? '__Host-vault_sid' : 'vault_sid';
}

export function preCookieName(ctx: Ctx) {
  return ctx.config.production ? '__Host-vault_pre' : 'vault_pre';
}

export function parseCookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function cookieOptions(ctx: Ctx, maxAgeMs?: number) {
  return {
    httpOnly: true,
    secure: ctx.config.production,
    sameSite: 'strict' as const,
    path: '/',
    ...(maxAgeMs ? { maxAge: maxAgeMs } : {}),
  };
}

export function createSession(ctx: Ctx, req: Request, res: Response, userId: string, mfaPending: boolean): string {
  const token = randomToken(32);
  const id = sha256Hex(token);
  const t = ctx.config.now();
  ctx.db
    .insert(sessions)
    .values({
      id,
      userId,
      mfaPending,
      createdAt: t,
      lastSeenAt: t,
      expiresAt: t + (mfaPending ? 5 * 60_000 : ctx.config.session.absoluteMs),
      ip: clientIp(req),
      userAgent: (req.get('user-agent') ?? '').slice(0, 200),
    })
    .run();
  res.cookie(sessionCookieName(ctx), token, cookieOptions(ctx, ctx.config.session.absoluteMs));
  return id;
}

export function loadSession(ctx: Ctx, req: Request): AuthState | null {
  const token = parseCookies(req)[sessionCookieName(ctx)];
  if (!token || token.length > 100) return null;
  const id = sha256Hex(token);
  const row = ctx.db
    .select()
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.id, id))
    .get();
  if (!row) return null;
  const t = ctx.config.now();
  const s = row.sessions;
  if (s.expiresAt <= t || s.lastSeenAt + ctx.config.session.idleMs <= t || s.createdAt < row.users.passwordChangedAt) {
    ctx.db.delete(sessions).where(eq(sessions.id, id)).run();
    return null;
  }
  if (t - s.lastSeenAt > 60_000) {
    ctx.db.update(sessions).set({ lastSeenAt: t }).where(eq(sessions.id, id)).run();
    s.lastSeenAt = t;
  }
  return { session: s, user: row.users };
}

export function destroySession(ctx: Ctx, res: Response, id: string) {
  ctx.db.delete(sessions).where(eq(sessions.id, id)).run();
  res.clearCookie(sessionCookieName(ctx), cookieOptions(ctx));
}

export function destroyUserSessions(ctx: Ctx, userId: string, exceptId?: string) {
  const where = exceptId ? and(eq(sessions.userId, userId), ne(sessions.id, exceptId)) : eq(sessions.userId, userId);
  ctx.db.delete(sessions).where(where).run();
}
