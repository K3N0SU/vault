import { Router, type Request, type Response } from 'express';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Ctx } from '../context';
import { accounts, budgets, journalEntries, lotSelections, postings, transactions, users } from '../db/schema';
import { requireAuth, requireWrite, resolveScope, type Scope } from '../auth/middleware';
import { audit } from '../lib/audit';
import { alertReport, budgetReport, planDefaults, riskReport, taxLotReport } from '../lib/insights';
import { matchTransfers, reconcile, trialBalance } from '../lib/ledger';
import { ownerAccounts, positions } from '../lib/analytics';
import { statementData, statementPdf, transactionsCsv } from '../lib/exports';
import { simulatePlan } from '../../shared/montecarlo';
import { computeLots, type LotTrade } from '../../shared/taxlots';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export function insightsRouter(ctx: Ctx): Router {
  const r = Router();
  r.use(requireAuth);
  const today = () => new Date(ctx.config.now()).toISOString().slice(0, 10);
  const base = (ownerId: string) => ctx.db.select({ c: users.baseCurrency }).from(users).where(eq(users.id, ownerId)).get()?.c ?? 'USD';
  const scoped = (h: (req: Request, res: Response, s: Scope) => unknown) => async (req: Request, res: Response) => {
    const s = resolveScope(ctx, req, res);
    if (s) await h(req, res, s);
  };

  r.get(
    '/risk',
    scoped((req, res, s) => {
      const rf = z.coerce.number().min(0).max(0.2).default(0.03).parse(req.query.rf ?? undefined);
      res.json(riskReport(ctx.db, s.ownerId, base(s.ownerId), today(), rf));
    }),
  );

  r.get(
    '/taxlots',
    scoped((req, res, s) => {
      const method = z.enum(['fifo', 'lifo', 'hifo', 'specific']).default('fifo').parse(req.query.method ?? undefined);
      res.json(taxLotReport(ctx.db, s.ownerId, today(), method));
    }),
  );

  const selectionBody = z.object({
    lots: z.array(z.object({ buyTxnId: z.number().int().positive(), quantityE8: z.number().int().positive() })).min(1).max(200),
  });
  r.put(
    '/taxlots/selections/:sellId',
    scoped((req, res, s) => {
      if (!requireWrite(ctx, req, res, s)) return;
      const sellId = z.coerce.number().int().positive().parse(req.params.sellId);
      const body = selectionBody.parse(req.body);
      const sale = ctx.db
        .select()
        .from(transactions)
        .innerJoin(accounts, eq(transactions.accountId, accounts.id))
        .where(and(eq(transactions.id, sellId), eq(accounts.userId, s.ownerId), eq(transactions.kind, 'sell')))
        .get();
      if (!sale) return res.status(404).json({ error: 'not_found' });
      const trades = ctx.db
        .select()
        .from(transactions)
        .where(
          and(
            eq(transactions.accountId, sale.transactions.accountId),
            eq(transactions.securityId, sale.transactions.securityId!),
            inArray(transactions.kind, ['buy', 'sell']),
          ),
        )
        .all();
      const existing = ctx.db.select().from(lotSelections).where(inArray(lotSelections.sellTxnId, trades.map((t) => t.id))).all();
      const sel = new Map<number, { buyId: number; quantityE8: number }[]>();
      for (const e of existing) if (e.sellTxnId !== sellId) sel.set(e.sellTxnId, [...(sel.get(e.sellTxnId) ?? []), { buyId: e.buyTxnId, quantityE8: e.quantityE8 }]);
      sel.set(sellId, body.lots.map((l) => ({ buyId: l.buyTxnId, quantityE8: l.quantityE8 })));
      const lt: LotTrade[] = trades.map((t) => ({
        id: t.id,
        date: t.date,
        type: t.kind as 'buy' | 'sell',
        quantityE8: Math.abs(t.quantityE8 ?? 0),
        amountMinor: Math.abs(t.amountMinor),
      }));
      try {
        computeLots(lt, 'specific', sel);
      } catch (e) {
        return res.status(400).json({ error: 'validation', message: (e as Error).message });
      }
      ctx.db.transaction((tx) => {
        tx.delete(lotSelections).where(eq(lotSelections.sellTxnId, sellId)).run();
        tx.insert(lotSelections).values(body.lots.map((l) => ({ sellTxnId: sellId, buyTxnId: l.buyTxnId, quantityE8: l.quantityE8 }))).run();
      });
      audit(ctx, req, 'lots.selected', s.viewerId, { sellId });
      res.json({ ok: true });
    }),
  );

  r.get(
    '/plan/defaults',
    scoped((_req, res, s) => res.json(planDefaults(ctx.db, s.ownerId, base(s.ownerId), today()))),
  );
  const planBody = z.object({
    startBalance: z.number().int().min(0).max(1e13),
    annualContribution: z.number().int().min(0).max(1e12),
    yearsToRetirement: z.number().int().min(0).max(60),
    yearsInRetirement: z.number().int().min(1).max(60),
    annualSpending: z.number().int().min(0).max(1e12),
    expectedReturn: z.number().min(-0.05).max(0.2),
    volatility: z.number().min(0).max(1),
    inflation: z.number().min(0).max(0.15),
    paths: z.number().int().min(100).max(10_000).default(2000),
    seed: z.number().int().min(0).max(2 ** 31).default(1),
  });
  r.post(
    '/plan/simulate',
    scoped((req, res) => {
      res.json(simulatePlan(planBody.parse(req.body)));
    }),
  );

  r.get('/budgets', scoped((_req, res, s) => res.json(budgetReport(ctx.db, s.ownerId, base(s.ownerId), today()))));
  r.put(
    '/budgets',
    scoped((req, res, s) => {
      if (!requireWrite(ctx, req, res, s)) return;
      const body = z
        .object({ budgets: z.array(z.object({ category: z.string().trim().min(1).max(60), monthlyLimitMinor: z.number().int().positive().max(1e11) })).max(50) })
        .parse(req.body);
      const cats = body.budgets.map((b) => b.category.toLowerCase());
      if (new Set(cats).size !== cats.length) return res.status(400).json({ error: 'validation', message: 'Each category can have one budget' });
      ctx.db.transaction((tx) => {
        tx.delete(budgets).where(eq(budgets.userId, s.ownerId)).run();
        if (body.budgets.length) tx.insert(budgets).values(body.budgets.map((b) => ({ userId: s.ownerId, ...b }))).run();
      });
      audit(ctx, req, 'budget.updated', s.viewerId, { count: body.budgets.length });
      res.json(budgetReport(ctx.db, s.ownerId, base(s.ownerId), today()));
    }),
  );
  r.get('/alerts', scoped((_req, res, s) => res.json(alertReport(ctx.db, s.ownerId, base(s.ownerId), today()))));

  r.get(
    '/ledger',
    scoped((_req, res, s) => {
      const pos = positions(ctx.db, s.ownerId, today());
      const mv = (id: string) => pos.filter((p) => p.accountId === id).reduce((t, p) => t + p.valueMinor, 0);
      res.json({
        trialBalance: trialBalance(ctx.db, s.ownerId),
        reconciliation: reconcile(ctx.db, s.ownerId, mv),
        transfers: matchTransfers(ctx.db, s.ownerId),
      });
    }),
  );
  r.get(
    '/ledger/journal',
    scoped((req, res, s) => {
      const q = z
        .object({ account: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) })
        .parse(req.query);
      const conds = [eq(journalEntries.userId, s.ownerId)];
      if (q.account) {
        const ids = ctx.db
          .selectDistinct({ id: postings.entryId })
          .from(postings)
          .innerJoin(journalEntries, eq(postings.entryId, journalEntries.id))
          .where(and(eq(journalEntries.userId, s.ownerId), sql`(${postings.ledgerAccount} = ${q.account} or ${postings.ledgerAccount} like ${q.account.replace(/[%_]/g, '') + ':%'})`))
          .all()
          .map((x) => x.id);
        conds.push(inArray(journalEntries.id, ids.length ? ids : [-1]));
      }
      const entries = ctx.db
        .select()
        .from(journalEntries)
        .where(and(...conds))
        .orderBy(desc(journalEntries.date), desc(journalEntries.id))
        .limit(q.limit)
        .offset(q.offset)
        .all();
      const legs = entries.length ? ctx.db.select().from(postings).where(inArray(postings.entryId, entries.map((e) => e.id))).all() : [];
      res.json({
        entries: entries.map((e) => ({ ...e, postings: legs.filter((l) => l.entryId === e.id) })),
      });
    }),
  );

  r.get(
    '/exports/transactions.csv',
    scoped((req, res, s) => {
      const q = z.object({ from: isoDate.optional(), to: isoDate.optional() }).parse(req.query);
      const csv = transactionsCsv(ctx.db, ownerAccounts(ctx.db, s.ownerId), q.from, q.to);
      audit(ctx, req, 'export.downloaded', s.viewerId, { kind: 'transactions.csv', ownerId: s.ownerId });
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', `attachment; filename="vault-transactions-${today()}.csv"`);
      res.send(csv);
    }),
  );
  r.get(
    '/exports/statement.pdf',
    scoped((req, res, s) => {
      const q = z.object({ account: z.string().uuid(), month }).parse(req.query);
      const acc = ctx.db.select().from(accounts).where(and(eq(accounts.id, q.account), eq(accounts.userId, s.ownerId))).get();
      if (!acc) return res.status(404).json({ error: 'not_found' });
      const owner = ctx.db.select({ n: users.displayName }).from(users).where(eq(users.id, s.ownerId)).get()!;
      const pdf = statementPdf(statementData(ctx.db, acc, q.month), owner.n, today());
      audit(ctx, req, 'export.downloaded', s.viewerId, { kind: 'statement.pdf', accountId: acc.id, month: q.month });
      res.set('Content-Type', 'application/pdf');
      res.set('Content-Disposition', `attachment; filename="statement-${q.month}.pdf"`);
      res.send(pdf);
    }),
  );
  r.get(
    '/exports/statement.json',
    scoped((req, res, s) => {
      const q = z.object({ account: z.string().uuid(), month }).parse(req.query);
      const acc = ctx.db.select().from(accounts).where(and(eq(accounts.id, q.account), eq(accounts.userId, s.ownerId))).get();
      if (!acc) return res.status(404).json({ error: 'not_found' });
      const d = statementData(ctx.db, acc, q.month);
      res.json({ ...d, account: { id: acc.id, name: acc.name, currency: acc.currency } });
    }),
  );
  return r;
}
