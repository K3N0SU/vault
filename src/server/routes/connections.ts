import { Router } from 'express';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Ctx } from '../context';
import { accounts, bankConnections, linkedAccounts } from '../db/schema';
import { requireAuth } from '../auth/middleware';
import { audit } from '../lib/audit';
import { randomToken } from '../lib/crypto';
import { linkConnection, syncConnection } from '../lib/banksync';

const STATE_TTL = 10 * 60_000;
export const CALLBACK_PATH = '/api/connections/callback';

export function connectionsRouter(ctx: Ctx): Router {
  const r = Router();
  r.use(requireAuth);
  const pending = new Map<string, { userId: string; sessionId: string; provider: string; expiresAt: number }>();

  r.use((req, res, next) => {
    if (req.auth!.user.role !== 'owner') {
      audit(ctx, req, 'authz.denied', req.auth!.user.id, { path: req.path });
      return res.status(403).json({ error: 'forbidden', message: 'Only account owners can connect banks' });
    }
    next();
  });

  r.get('/providers', (_req, res) => {
    res.json([...ctx.connectors.values()].map((c) => ({ id: c.provider, name: c.displayName })));
  });

  r.get('/', (req, res) => {
    const conns = ctx.db.select().from(bankConnections).where(eq(bankConnections.userId, req.auth!.user.id)).all();
    res.json(
      conns.map((c) => ({
        id: c.id,
        provider: c.provider,
        providerName: ctx.connectors.get(c.provider)?.displayName ?? c.provider,
        status: c.status,
        lastSyncAt: c.lastSyncAt,
        lastError: c.lastError,
        createdAt: c.createdAt,
        accounts: ctx.db
          .select({ id: accounts.id, name: accounts.name, type: accounts.type, currency: accounts.currency, reported: linkedAccounts.lastReportedBalanceMinor })
          .from(linkedAccounts)
          .innerJoin(accounts, eq(linkedAccounts.accountId, accounts.id))
          .where(eq(linkedAccounts.connectionId, c.id))
          .all(),
      })),
    );
  });

  r.post('/start', (req, res) => {
    const { provider } = z.object({ provider: z.string().max(40) }).parse(req.body);
    const connector = ctx.connectors.get(provider);
    if (!connector) return res.status(404).json({ error: 'not_found' });
    const now = ctx.config.now();
    for (const [k, v] of pending) if (v.expiresAt < now) pending.delete(k);
    const state = randomToken(24);
    pending.set(state, { userId: req.auth!.user.id, sessionId: req.auth!.session.id, provider, expiresAt: now + STATE_TTL });
    res.json({ authorizeUrl: connector.authorizeUrl(state, CALLBACK_PATH) });
  });

  r.get('/callback', async (req, res) => {
    const q = z.object({ state: z.string().max(200), code: z.string().max(200).optional(), error: z.string().max(100).optional() }).safeParse(req.query);
    const entry = q.success ? pending.get(q.data.state) : undefined;
    if (q.success) pending.delete(q.data.state);
    if (!q.success || !entry || entry.expiresAt < ctx.config.now() || entry.sessionId !== req.auth!.session.id) {
      return res.redirect(303, '/connections?error=state');
    }
    if (q.data.error || !q.data.code) return res.redirect(303, '/connections?error=denied');
    try {
      const id = await linkConnection(ctx, entry.userId, ctx.connectors.get(entry.provider)!, q.data.code, CALLBACK_PATH);
      audit(ctx, req, 'bank.linked', entry.userId, { id, provider: entry.provider });
      res.redirect(303, '/connections?linked=1');
    } catch (e) {
      console.error('bank link failed', (e as Error).message);
      res.redirect(303, '/connections?error=link');
    }
  });

  r.post('/:id/sync', async (req, res) => {
    const conn = ctx.db
      .select()
      .from(bankConnections)
      .where(and(eq(bankConnections.id, String(req.params.id)), eq(bankConnections.userId, req.auth!.user.id)))
      .get();
    if (!conn) return res.status(404).json({ error: 'not_found' });
    const connector = ctx.connectors.get(conn.provider);
    if (!connector) return res.status(409).json({ error: 'provider_unavailable' });
    const result = await syncConnection(ctx, conn, connector);
    audit(ctx, req, 'bank.synced', req.auth!.user.id, { id: conn.id, inserted: result.inserted, status: result.status });
    res.status(result.status === 'active' ? 200 : 409).json(result);
  });

  r.delete('/:id', (req, res) => {
    const out = ctx.db
      .delete(bankConnections)
      .where(and(eq(bankConnections.id, String(req.params.id)), eq(bankConnections.userId, req.auth!.user.id)))
      .run();
    if (out.changes === 0) return res.status(404).json({ error: 'not_found' });
    audit(ctx, req, 'bank.removed', req.auth!.user.id, { id: req.params.id });
    res.json({ ok: true });
  });
  return r;
}
