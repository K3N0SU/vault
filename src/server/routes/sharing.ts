import { Router, type Request, type Response } from 'express';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Ctx } from '../context';
import { shareLinks, users } from '../db/schema';
import { requireAuth } from '../auth/middleware';
import { audit } from '../lib/audit';
import { randomToken, sha256Hex } from '../lib/crypto';
import { RateLimiter } from '../lib/ratelimit';
import { accountPerformance, allocation, latestBalances, netWorthSeries, ownerAccounts } from '../lib/analytics';
import { INVESTMENT_TYPES, LIABILITY_TYPES } from '../db/schema';

const DAY = 86_400_000;

export function shareLinksRouter(ctx: Ctx): Router {
  const r = Router();
  r.use(requireAuth);
  const ownerOnly = (req: Request, res: Response) => {
    if (req.auth!.user.role !== 'owner') {
      audit(ctx, req, 'authz.denied', req.auth!.user.id, { path: req.path });
      res.status(403).json({ error: 'forbidden', message: 'Only account owners can manage share links' });
      return false;
    }
    return true;
  };

  r.get('/', (req, res) => {
    if (!ownerOnly(req, res)) return;
    const now = ctx.config.now();
    const rows = ctx.db.select().from(shareLinks).where(eq(shareLinks.userId, req.auth!.user.id)).orderBy(desc(shareLinks.createdAt)).all();
    res.json(
      rows.map((l) => ({
        id: l.id,
        label: l.label,
        createdAt: l.createdAt,
        expiresAt: l.expiresAt,
        revokedAt: l.revokedAt,
        lastUsedAt: l.lastUsedAt,
        useCount: l.useCount,
        status: l.revokedAt ? 'revoked' : l.expiresAt <= now ? 'expired' : 'active',
      })),
    );
  });

  r.post('/', (req, res) => {
    if (!ownerOnly(req, res)) return;
    const body = z.object({ label: z.string().trim().min(1).max(80), days: z.number().int().min(1).max(30) }).parse(req.body);
    const token = randomToken(32);
    const now = ctx.config.now();
    const id = randomUUID();
    ctx.db
      .insert(shareLinks)
      .values({ id, userId: req.auth!.user.id, tokenHash: sha256Hex(token), label: body.label, expiresAt: now + body.days * DAY, createdAt: now })
      .run();
    audit(ctx, req, 'share.created', req.auth!.user.id, { id, days: body.days });
    res.status(201).json({ id, token, path: `/shared#t=${token}`, expiresAt: now + body.days * DAY });
  });

  r.delete('/:id', (req, res) => {
    if (!ownerOnly(req, res)) return;
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return res.status(404).json({ error: 'not_found' });
    const out = ctx.db
      .update(shareLinks)
      .set({ revokedAt: ctx.config.now() })
      .where(and(eq(shareLinks.id, id.data), eq(shareLinks.userId, req.auth!.user.id), isNull(shareLinks.revokedAt)))
      .run();
    if (out.changes === 0) return res.status(404).json({ error: 'not_found' });
    audit(ctx, req, 'share.revoked', req.auth!.user.id, { id: id.data });
    res.json({ ok: true });
  });
  return r;
}

export function sharedViewRouter(ctx: Ctx): Router {
  const r = Router();
  const limiter = new RateLimiter(ctx.config.rateLimit.windowMs, ctx.config.rateLimit.max * 4, ctx.config.now);

  r.get('/view', (req, res) => {
    const wait = limiter.take(`shared:${req.ip}`);
    if (wait > 0) {
      res.set('Retry-After', String(Math.ceil(wait / 1000)));
      return res.status(429).json({ error: 'rate_limited' });
    }
    const token = req.get('x-share-token') ?? '';
    const now = ctx.config.now();
    const link = /^[A-Za-z0-9_-]{20,100}$/.test(token)
      ? ctx.db.select().from(shareLinks).where(eq(shareLinks.tokenHash, sha256Hex(token))).get()
      : undefined;
    if (!link || link.revokedAt || link.expiresAt <= now) {
      audit(ctx, req, 'share.rejected', link?.userId ?? null, { reason: !link ? 'unknown' : link.revokedAt ? 'revoked' : 'expired' });
      return res.status(404).json({ error: 'not_found', message: 'This link is invalid, expired or revoked.' });
    }
    ctx.db
      .update(shareLinks)
      .set({ lastUsedAt: now, useCount: link.useCount + 1 })
      .where(eq(shareLinks.id, link.id))
      .run();
    audit(ctx, req, 'share.viewed', link.userId, { id: link.id });

    const owner = ctx.db.select().from(users).where(eq(users.id, link.userId)).get()!;
    const today = new Date(now).toISOString().slice(0, 10);
    const accs = ownerAccounts(ctx.db, owner.id);
    const latest = latestBalances(ctx.db, accs);
    const nw = netWorthSeries(ctx.db, owner.id, owner.baseCurrency);
    res.json({
      label: link.label,
      ownerName: owner.displayName,
      expiresAt: link.expiresAt,
      currency: owner.baseCurrency,
      asOf: today,
      netWorth: nw.map((p) => ({ date: p.date, netWorth: p.netWorth, assets: p.assets, liabilities: p.liabilities })),
      allocation: allocation(ctx.db, owner.id, owner.baseCurrency, today, false),
      accounts: accs.map((a) => ({
        name: a.name,
        type: a.type,
        currency: a.currency,
        liability: LIABILITY_TYPES.includes(a.type),
        balanceMinor: latest.get(a.id)?.balance ?? 0,
      })),
      performance: accs
        .filter((a) => INVESTMENT_TYPES.includes(a.type))
        .map((a) => {
          const p = accountPerformance(ctx.db, a, today);
          return { name: p.name, currency: p.currency, valueMinor: p.valueMinor, twrAnnualized: p.twrAnnualized, xirr: p.xirr };
        }),
    });
  });
  return r;
}
