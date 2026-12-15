import { Router, type Request, type Response } from 'express';
import { and, asc, desc, eq, inArray, like, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Ctx } from '../context';
import {
  ACCOUNT_TYPES,
  ASSET_CLASSES,
  accounts,
  advisorGrants,
  balanceSnapshots,
  importBatches,
  institutions,
  INVESTMENT_TYPES,
  LIABILITY_TYPES,
  targetAllocations,
  transactions,
  users,
} from '../db/schema';
import { requireAuth, requireWrite, resolveScope, type Scope } from '../auth/middleware';
import { audit } from '../lib/audit';
import {
  accountPerformance,
  allocation,
  cashFlow,
  forecast,
  fxLookup,
  holdingPerformance,
  latestBalances,
  netWorthSeries,
  ownerAccounts,
  rebalancePlan,
  targetsFor,
} from '../lib/analytics';
import { csvMappingSchema, mapCsv } from '../lib/csv';
import { parseOfx } from '../lib/ofx';
import { commitImport, dedupeKeys } from '../lib/importer';
import { rebuildAccount } from '../lib/snapshots';
import { addMonths } from '../../shared/finance';
import { convertMinor, parseMoney, SUPPORTED_CURRENCIES } from '../../shared/money';
import type { ParsedTransaction } from '../lib/importTypes';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), 'Invalid date');
const idParam = z.string().uuid();

export function dataRouter(ctx: Ctx): Router {
  const r = Router();
  r.use(requireAuth);

  const today = () => new Date(ctx.config.now()).toISOString().slice(0, 10);

  function withScope(handler: (req: Request, res: Response, scope: Scope) => unknown) {
    return async (req: Request, res: Response) => {
      const scope = resolveScope(ctx, req, res);
      if (!scope) return;
      await handler(req, res, scope);
    };
  }

  function baseCurrency(ownerId: string) {
    return ctx.db.select({ c: users.baseCurrency }).from(users).where(eq(users.id, ownerId)).get()?.c ?? 'USD';
  }

  function findAccount(scope: Scope, id: string) {
    const parsed = idParam.safeParse(id);
    if (!parsed.success) return undefined;
    return ctx.db
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, parsed.data), eq(accounts.userId, scope.ownerId), eq(accounts.archived, false)))
      .get();
  }

  r.get(
    '/accounts',
    withScope((_req, res, scope) => {
      const base = baseCurrency(scope.ownerId);
      const accs = ownerAccounts(ctx.db, scope.ownerId);
      const latest = latestBalances(ctx.db, accs);
      const fx = fxLookup(ctx.db);
      const insts = new Map(
        ctx.db
          .select()
          .from(institutions)
          .where(eq(institutions.userId, scope.ownerId))
          .all()
          .map((i) => [i.id, i.name]),
      );
      const t = today();
      res.json({
        baseCurrency: base,
        accounts: accs.map((a) => {
          const bal = latest.get(a.id)?.balance ?? a.openingBalanceMinor;
          return {
            id: a.id,
            name: a.name,
            type: a.type,
            currency: a.currency,
            institution: a.institutionId ? (insts.get(a.institutionId) ?? null) : null,
            maskedNumber: a.numberLast4 ? `•••• ${a.numberLast4}` : null,
            balanceMinor: bal,
            balanceBaseMinor: convertMinor(bal, a.currency, base, (c) => fx(c, t)),
            isLiability: LIABILITY_TYPES.includes(a.type),
            openedOn: a.openedOn,
          };
        }),
      });
    }),
  );

  const createAccountBody = z.object({
    name: z.string().trim().min(1).max(80),
    type: z.enum(ACCOUNT_TYPES),
    currency: z.enum(SUPPORTED_CURRENCIES as [string, ...string[]]),
    institutionName: z.string().trim().min(1).max(80).optional(),
    accountNumber: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9 -]{4,34}$/, 'Account number must be 4-34 letters, digits, spaces or dashes')
      .optional(),
    openingBalance: z.string().trim().max(32).default('0'),
    openedOn: isoDate,
  });

  r.post(
    '/accounts',
    withScope((req, res, scope) => {
      if (!requireWrite(ctx, req, res, scope)) return;
      const body = createAccountBody.parse(req.body);
      let opening: number;
      try {
        opening = parseMoney(body.openingBalance, body.currency);
      } catch (e) {
        return res.status(400).json({ error: 'validation', message: (e as Error).message });
      }
      if (LIABILITY_TYPES.includes(body.type) && opening > 0) opening = -opening;
      let institutionId: string | null = null;
      if (body.institutionName) {
        const existing = ctx.db
          .select()
          .from(institutions)
          .where(and(eq(institutions.userId, scope.ownerId), eq(institutions.name, body.institutionName)))
          .get();
        institutionId = existing?.id ?? randomUUID();
        if (!existing) {
          ctx.db.insert(institutions).values({ id: institutionId, userId: scope.ownerId, name: body.institutionName }).run();
        }
      }
      const id = randomUUID();
      const digits = body.accountNumber?.replace(/[^A-Za-z0-9]/g, '');
      ctx.db
        .insert(accounts)
        .values({
          id,
          userId: scope.ownerId,
          institutionId,
          name: body.name,
          type: body.type,
          currency: body.currency,
          numberEnc: digits ? ctx.crypto.encrypt(scope.ownerId, 'acct', digits) : null,
          numberLast4: digits ? digits.slice(-4) : null,
          openingBalanceMinor: opening,
          openedOn: body.openedOn,
        })
        .run();
      const acc = ctx.db.select().from(accounts).where(eq(accounts.id, id)).get()!;
      rebuildAccount(ctx.db, acc, today());
      audit(ctx, req, 'account.created', scope.viewerId, { accountId: id, type: body.type });
      res.status(201).json({ id });
    }),
  );

  r.get(
    '/accounts/:id',
    withScope((req, res, scope) => {
      const a = findAccount(scope, String(req.params.id));
      if (!a) return res.status(404).json({ error: 'not_found' });
      const snaps = ctx.db
        .select({ date: balanceSnapshots.date, balanceMinor: balanceSnapshots.balanceMinor })
        .from(balanceSnapshots)
        .where(eq(balanceSnapshots.accountId, a.id))
        .orderBy(asc(balanceSnapshots.date))
        .all();
      const perf = INVESTMENT_TYPES.includes(a.type) ? accountPerformance(ctx.db, a, today()) : null;
      res.json({
        id: a.id,
        name: a.name,
        type: a.type,
        currency: a.currency,
        maskedNumber: a.numberLast4 ? `•••• ${a.numberLast4}` : null,
        openedOn: a.openedOn,
        isLiability: LIABILITY_TYPES.includes(a.type),
        balanceMinor: snaps.at(-1)?.balanceMinor ?? a.openingBalanceMinor,
        history: snaps,
        performance: perf,
      });
    }),
  );

  r.post(
    '/accounts/:id/reveal',
    withScope((req, res, scope) => {
      if (!requireWrite(ctx, req, res, scope)) return;
      const a = findAccount(scope, String(req.params.id));
      if (!a) return res.status(404).json({ error: 'not_found' });
      if (!a.numberEnc) return res.json({ accountNumber: null });
      const number = ctx.crypto.decrypt(scope.ownerId, 'acct', a.numberEnc);
      audit(ctx, req, 'account.number.revealed', scope.viewerId, { accountId: a.id });
      res.json({ accountNumber: number });
    }),
  );

  r.delete(
    '/accounts/:id',
    withScope((req, res, scope) => {
      if (!requireWrite(ctx, req, res, scope)) return;
      const a = findAccount(scope, String(req.params.id));
      if (!a) return res.status(404).json({ error: 'not_found' });
      ctx.db.update(accounts).set({ archived: true }).where(eq(accounts.id, a.id)).run();
      audit(ctx, req, 'account.deleted', scope.viewerId, { accountId: a.id });
      res.json({ ok: true });
    }),
  );

  r.get(
    '/accounts/:id/transactions',
    withScope((req, res, scope) => {
      const a = findAccount(scope, String(req.params.id));
      if (!a) return res.status(404).json({ error: 'not_found' });
      const q = z
        .object({
          limit: z.coerce.number().int().min(1).max(200).default(50),
          offset: z.coerce.number().int().min(0).default(0),
          search: z.string().max(80).optional(),
        })
        .parse(req.query);
      const where = q.search
        ? and(eq(transactions.accountId, a.id), like(transactions.description, `%${q.search.replace(/[%_]/g, '')}%`))
        : eq(transactions.accountId, a.id);
      const rows = ctx.db
        .select({
          id: transactions.id,
          date: transactions.date,
          amountMinor: transactions.amountMinor,
          description: transactions.description,
          category: transactions.category,
          kind: transactions.kind,
        })
        .from(transactions)
        .where(where)
        .orderBy(desc(transactions.date), desc(transactions.id))
        .limit(q.limit)
        .offset(q.offset)
        .all();
      const total = ctx.db.select({ n: sql<number>`count(*)` }).from(transactions).where(where).get()!.n;
      res.json({ total, rows, currency: a.currency });
    }),
  );

  r.post(
    '/accounts/:id/transactions',
    withScope((req, res, scope) => {
      if (!requireWrite(ctx, req, res, scope)) return;
      const a = findAccount(scope, String(req.params.id));
      if (!a) return res.status(404).json({ error: 'not_found' });
      const body = z
        .object({
          date: isoDate,
          amount: z.string().trim().min(1).max(32),
          description: z.string().trim().min(1).max(200),
          category: z.string().trim().max(40).optional(),
        })
        .parse(req.body);
      let amountMinor: number;
      try {
        amountMinor = parseMoney(body.amount, a.currency);
      } catch (e) {
        return res.status(400).json({ error: 'validation', message: (e as Error).message });
      }
      const row = ctx.db
        .insert(transactions)
        .values({
          accountId: a.id,
          date: body.date,
          amountMinor,
          description: body.description,
          category: body.category ?? null,
          kind: amountMinor >= 0 ? 'income' : 'expense',
          dedupeKey: `manual:${randomUUID()}`,
          createdAt: ctx.config.now(),
        })
        .returning({ id: transactions.id })
        .get();
      rebuildAccount(ctx.db, a, today());
      res.status(201).json(row);
    }),
  );

  r.patch(
    '/transactions/:id',
    withScope((req, res, scope) => {
      if (!requireWrite(ctx, req, res, scope)) return;
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const { category } = z.object({ category: z.string().trim().min(1).max(40) }).parse(req.body);
      const owned = ctx.db
        .select({ id: transactions.id })
        .from(transactions)
        .innerJoin(accounts, eq(transactions.accountId, accounts.id))
        .where(and(eq(transactions.id, id), eq(accounts.userId, scope.ownerId)))
        .get();
      if (!owned) return res.status(404).json({ error: 'not_found' });
      ctx.db.update(transactions).set({ category }).where(eq(transactions.id, id)).run();
      res.json({ ok: true });
    }),
  );

  r.get(
    '/overview',
    withScope((_req, res, scope) => {
      const base = baseCurrency(scope.ownerId);
      const t = today();
      const series = netWorthSeries(ctx.db, scope.ownerId, base);
      const last = series.at(-1);
      const find = (months: number) => {
        const target = addMonths(t.slice(0, 7), -months);
        return [...series].reverse().find((p) => p.date.slice(0, 7) <= target);
      };
      const m1 = find(1);
      const m12 = find(12);
      const cf = cashFlow(ctx.db, scope.ownerId, base, addMonths(t.slice(0, 7), -12));
      const complete = cf.months.filter((m) => m.month < t.slice(0, 7));
      const lastFull = complete.at(-1) ?? null;
      const avgSavings =
        complete.length > 0
          ? complete.slice(-6).reduce((s, m) => s + (m.income - m.spending), 0) / Math.min(6, complete.length)
          : 0;
      res.json({
        baseCurrency: base,
        asOf: t,
        netWorth: last?.netWorth ?? 0,
        assets: last?.assets ?? 0,
        liabilities: last?.liabilities ?? 0,
        change1m: last && m1 ? last.netWorth - m1.netWorth : null,
        change12m: last && m12 ? last.netWorth - m12.netWorth : null,
        lastMonth: lastFull,
        avgMonthlySavings: Math.round(avgSavings),
      });
    }),
  );

  r.get(
    '/networth',
    withScope((_req, res, scope) => {
      const base = baseCurrency(scope.ownerId);
      res.json({ baseCurrency: base, series: netWorthSeries(ctx.db, scope.ownerId, base) });
    }),
  );

  r.get(
    '/allocation',
    withScope((req, res, scope) => {
      const { scope: which } = z.object({ scope: z.enum(['all', 'investable']).default('all') }).parse(req.query);
      const base = baseCurrency(scope.ownerId);
      res.json({ baseCurrency: base, ...allocation(ctx.db, scope.ownerId, base, today(), which === 'investable') });
    }),
  );

  r.get(
    '/performance',
    withScope((_req, res, scope) => {
      const t = today();
      const accs = ownerAccounts(ctx.db, scope.ownerId).filter((a) => INVESTMENT_TYPES.includes(a.type));
      res.json({
        accounts: accs.map((a) => accountPerformance(ctx.db, a, t)),
        holdings: holdingPerformance(ctx.db, scope.ownerId, t),
      });
    }),
  );

  r.get(
    '/cashflow',
    withScope((req, res, scope) => {
      const { months } = z.object({ months: z.coerce.number().int().min(1).max(60).default(12) }).parse(req.query);
      const base = baseCurrency(scope.ownerId);
      const from = addMonths(today().slice(0, 7), -(months - 1));
      res.json({ baseCurrency: base, from, ...cashFlow(ctx.db, scope.ownerId, base, from) });
    }),
  );

  r.get(
    '/forecast',
    withScope((req, res, scope) => {
      const { months } = z.object({ months: z.coerce.number().int().min(1).max(36).default(12) }).parse(req.query);
      const base = baseCurrency(scope.ownerId);
      res.json({ baseCurrency: base, ...forecast(ctx.db, scope.ownerId, base, today(), months) });
    }),
  );

  r.get(
    '/targets',
    withScope((_req, res, scope) => res.json({ targets: targetsFor(ctx.db, scope.ownerId) })),
  );

  r.put(
    '/targets',
    withScope((req, res, scope) => {
      if (!requireWrite(ctx, req, res, scope)) return;
      const { targets } = z
        .object({ targets: z.partialRecord(z.enum(ASSET_CLASSES), z.number().int().min(0).max(10_000)) })
        .parse(req.body);
      const sum = Object.values(targets).reduce((a, b) => a + (b ?? 0), 0);
      if (sum !== 10_000) return res.status(400).json({ error: 'validation', message: 'Targets must add up to 100%' });
      ctx.db.transaction((tx) => {
        tx.delete(targetAllocations).where(eq(targetAllocations.userId, scope.ownerId)).run();
        for (const [assetClass, weightBp] of Object.entries(targets)) {
          if (weightBp) {
            tx.insert(targetAllocations)
              .values({ userId: scope.ownerId, assetClass: assetClass as (typeof ASSET_CLASSES)[number], weightBp })
              .run();
          }
        }
      });
      res.json({ ok: true });
    }),
  );

  r.get(
    '/rebalance',
    withScope((req, res, scope) => {
      const q = z
        .object({ cash: z.string().max(32).default('0'), allowSell: z.enum(['true', 'false']).default('true') })
        .parse(req.query);
      const base = baseCurrency(scope.ownerId);
      let cash: number;
      try {
        cash = parseMoney(q.cash, base);
      } catch (e) {
        return res.status(400).json({ error: 'validation', message: (e as Error).message });
      }
      if (cash < 0) return res.status(400).json({ error: 'validation', message: 'New cash cannot be negative' });
      res.json({
        baseCurrency: base,
        newCash: cash,
        ...rebalancePlan(ctx.db, scope.ownerId, base, today(), cash, q.allowSell === 'true'),
      });
    }),
  );

  const importBody = z.discriminatedUnion('format', [
    z.object({
      format: z.literal('csv'),
      accountId: idParam,
      filename: z.string().max(200).default('upload.csv'),
      content: z.string().max(2_000_000),
      mapping: csvMappingSchema,
    }),
    z.object({
      format: z.literal('ofx'),
      accountId: idParam,
      filename: z.string().max(200).default('upload.ofx'),
      content: z.string().max(2_000_000),
    }),
  ]);

  function parseImport(req: Request, res: Response, scope: Scope) {
    const body = importBody.parse(req.body);
    const account = findAccount(scope, body.accountId);
    if (!account) {
      res.status(404).json({ error: 'not_found' });
      return null;
    }
    let rows: ParsedTransaction[];
    let errors: { line: number; message: string }[] = [];
    let warning: string | null = null;
    try {
      if (body.format === 'csv') {
        const out = mapCsv(body.content, body.mapping, account.currency);
        rows = out.rows;
        errors = out.errors;
      } else {
        const st = parseOfx(body.content);
        if (st.currency !== account.currency) {
          res.status(400).json({
            error: 'validation',
            message: `Statement currency ${st.currency} does not match account currency ${account.currency}`,
          });
          return null;
        }
        rows = st.transactions;
        if (st.accountId && account.numberEnc) {
          const number = ctx.crypto.decrypt(scope.ownerId, 'acct', account.numberEnc);
          if (!number.endsWith(st.accountId.slice(-4))) warning = 'Statement account number does not match this account';
        }
      }
    } catch (e) {
      res.status(400).json({ error: 'parse_error', message: (e as Error).message });
      return null;
    }
    return { body, account, rows, errors, warning };
  }

  r.post(
    '/import/preview',
    withScope((req, res, scope) => {
      const parsed = parseImport(req, res, scope);
      if (!parsed) return;
      const keys = dedupeKeys(parsed.rows);
      const existing = new Set<string>();
      for (let i = 0; i < keys.length; i += 500) {
        const chunk = keys.slice(i, i + 500);
        if (chunk.length === 0) continue;
        ctx.db
          .select({ k: transactions.dedupeKey })
          .from(transactions)
          .where(and(eq(transactions.accountId, parsed.account.id), inArray(transactions.dedupeKey, chunk)))
          .all()
          .forEach((r) => existing.add(r.k));
      }
      res.json({
        total: parsed.rows.length,
        duplicates: keys.filter((k) => existing.has(k)).length,
        errors: parsed.errors,
        warning: parsed.warning,
        rows: parsed.rows.slice(0, 50).map((r, i) => ({ ...r, duplicate: existing.has(keys[i]) })),
      });
    }),
  );

  r.post(
    '/import/commit',
    withScope((req, res, scope) => {
      if (!requireWrite(ctx, req, res, scope)) return;
      const parsed = parseImport(req, res, scope);
      if (!parsed) return;
      if (parsed.errors.length > 0) {
        return res.status(400).json({ error: 'validation', message: 'Fix the rows with errors first', errors: parsed.errors });
      }
      const result = commitImport(ctx.db, parsed.account, parsed.rows, {
        userId: scope.ownerId,
        filename: parsed.body.filename,
        format: parsed.body.format,
        now: ctx.config.now(),
        today: today(),
      });
      audit(ctx, req, 'import.committed', scope.viewerId, {
        accountId: parsed.account.id,
        format: parsed.body.format,
        inserted: result.inserted,
        skipped: result.skipped,
      });
      res.json(result);
    }),
  );

  r.get(
    '/imports',
    withScope((_req, res, scope) => {
      res.json(
        ctx.db
          .select()
          .from(importBatches)
          .where(eq(importBatches.userId, scope.ownerId))
          .orderBy(desc(importBatches.createdAt))
          .limit(20)
          .all(),
      );
    }),
  );

  r.get('/sharing', (req, res) => {
    const user = req.auth!.user;
    if (user.role !== 'owner') return res.status(403).json({ error: 'forbidden' });
    const rows = ctx.db
      .select({ id: users.id, email: users.email, displayName: users.displayName, since: advisorGrants.createdAt })
      .from(advisorGrants)
      .innerJoin(users, eq(advisorGrants.advisorId, users.id))
      .where(eq(advisorGrants.ownerId, user.id))
      .all();
    res.json(rows);
  });

  r.post('/sharing', (req, res) => {
    const user = req.auth!.user;
    if (user.role !== 'owner') return res.status(403).json({ error: 'forbidden' });
    const { email } = z.object({ email: z.string().trim().toLowerCase().email() }).parse(req.body);
    const advisor = ctx.db.select().from(users).where(eq(users.email, email)).get();
    if (!advisor || advisor.role !== 'advisor') {
      return res.status(404).json({ error: 'not_found', message: 'No advisor account with that email' });
    }
    ctx.db.insert(advisorGrants).values({ ownerId: user.id, advisorId: advisor.id }).onConflictDoNothing().run();
    audit(ctx, req, 'advisor.granted', user.id, { advisorId: advisor.id });
    res.status(201).json({ ok: true });
  });

  r.delete('/sharing/:advisorId', (req, res) => {
    const user = req.auth!.user;
    if (user.role !== 'owner') return res.status(403).json({ error: 'forbidden' });
    const advisorId = idParam.parse(req.params.advisorId);
    ctx.db
      .delete(advisorGrants)
      .where(and(eq(advisorGrants.ownerId, user.id), eq(advisorGrants.advisorId, advisorId)))
      .run();
    audit(ctx, req, 'advisor.revoked', user.id, { advisorId });
    res.json({ ok: true });
  });

  r.get('/clients', (req, res) => {
    const user = req.auth!.user;
    if (user.role !== 'advisor') return res.status(403).json({ error: 'forbidden' });
    res.json(
      ctx.db
        .select({ id: users.id, displayName: users.displayName, email: users.email })
        .from(advisorGrants)
        .innerJoin(users, eq(advisorGrants.ownerId, users.id))
        .where(eq(advisorGrants.advisorId, user.id))
        .all(),
    );
  });

  return r;
}
