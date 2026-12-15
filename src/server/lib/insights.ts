import { and, asc, eq, inArray } from 'drizzle-orm';
import type { DB } from '../db/client';
import { budgets, INVESTMENT_TYPES, lotSelections, securities, transactions } from '../db/schema';
import { convertMinor, marketValueMinor } from '../../shared/money';
import {
  annualizedReturn,
  annualizedVolatility,
  beta,
  correlationMatrix,
  growthIndex,
  maxDrawdown,
  sharpe,
  simpleReturns,
  trackingError,
} from '../../shared/risk';
import { computeLots, holdingTerm, summarizeRealized, type LotMethod, type LotTrade, type Selections } from '../../shared/taxlots';
import { budgetStatus, detectAnomalies, type SpendTxn } from '../../shared/anomaly';
import { portfolioAssumptions } from '../../shared/montecarlo';
import { allocation, CASH_ACCOUNT_TYPES, fxLookup, ownerAccounts } from './analytics';
import { accountValuesAt, loadPriceSeries, monthEnds } from './snapshots';

function isMonthEnd(date: string) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.getUTCDate() === 1;
}

export function riskReport(db: DB, ownerId: string, base: string, today: string, riskFree: number) {
  const accs = ownerAccounts(db, ownerId).filter((a) => INVESTMENT_TYPES.includes(a.type));
  const bench = db.select().from(securities).where(eq(securities.isBenchmark, true)).get();
  if (accs.length === 0) return null;
  const start = accs.reduce((m, a) => (a.openedOn < m ? a.openedOn : m), today);
  const dates = monthEnds(start, today).filter(isMonthEnd);
  if (dates.length < 4) return null;
  const fx = fxLookup(db);

  const values = dates.map(() => 0);
  const flows = dates.map(() => 0);
  for (const a of accs) {
    const { balances } = accountValuesAt(db, a, dates);
    balances.forEach((b, i) => (values[i] += convertMinor(b, a.currency, base, (c) => fx(c, dates[i]))));
    const f = db
      .select()
      .from(transactions)
      .where(and(eq(transactions.accountId, a.id), inArray(transactions.kind, ['contribution', 'withdrawal'])))
      .all();
    for (const t of f) {
      const i = dates.findIndex((d) => d >= t.date);
      if (i > 0) flows[i] += convertMinor(t.amountMinor, a.currency, base, (c) => fx(c, t.date));
    }
  }
  const first = values.findIndex((v) => v > 0);
  const periods: { date: string; r: number }[] = [];
  for (let i = Math.max(1, first + 1); i < dates.length; i++) {
    if (values[i - 1] <= 0) continue;
    periods.push({ date: dates[i], r: (values[i] - flows[i]) / values[i - 1] - 1 });
  }
  const pr = periods.map((p) => p.r);
  const pDates = [dates[Math.max(0, first)], ...periods.map((p) => p.date)];

  let benchReturns: number[] = [];
  if (bench) {
    const s = loadPriceSeries(db, [bench.id]).get(bench.id)!;
    const px = pDates.map((d) => Number(s.at(d) ?? 0));
    benchReturns = simpleReturns(px);
  }

  const held = db
    .selectDistinct({ id: securities.id, symbol: securities.symbol })
    .from(transactions)
    .innerJoin(securities, eq(transactions.securityId, securities.id))
    .where(inArray(transactions.accountId, accs.map((a) => a.id)))
    .orderBy(asc(securities.symbol))
    .all();
  const secs = bench ? [...held, { id: bench.id, symbol: bench.symbol }] : held;
  const series = loadPriceSeries(db, secs.map((s) => s.id));
  const secReturns = secs.map((s) => simpleReturns(pDates.map((d) => Number(series.get(s.id)?.at(d) ?? 0))));
  const usable = secs.map((s, i) => ({ s, r: secReturns[i] })).filter((x) => x.r.length === pr.length);

  const idx = growthIndex(pr);
  const benchIdx = benchReturns.length === pr.length ? growthIndex(benchReturns) : [];
  const dd = maxDrawdown(pDates.map((date, i) => ({ date, value: idx[i] })));
  const rolling = pr.map((_, i) => (i >= 11 ? annualizedVolatility(pr.slice(i - 11, i + 1)) : null));

  const stats = (r: number[]) => ({
    annualizedReturn: annualizedReturn(r),
    volatility: annualizedVolatility(r),
    sharpe: sharpe(r, riskFree),
  });
  return {
    months: pr.length,
    from: pDates[0],
    to: pDates[pDates.length - 1],
    riskFree,
    portfolio: { ...stats(pr), ...dd },
    benchmark: benchIdx.length
      ? {
          symbol: bench!.symbol,
          name: bench!.name,
          ...stats(benchReturns),
          ...maxDrawdown(pDates.map((date, i) => ({ date, value: benchIdx[i] }))),
          beta: beta(pr, benchReturns),
          trackingError: trackingError(pr, benchReturns),
        }
      : null,
    series: pDates.map((date, i) => ({
      date,
      portfolio: idx[i],
      benchmark: benchIdx[i] ?? null,
      drawdown: idx[i] / Math.max(...idx.slice(0, i + 1)) - 1,
      rollingVol: i > 0 ? rolling[i - 1] : null,
      monthReturn: i > 0 ? pr[i - 1] : null,
    })),
    correlation: { symbols: usable.map((x) => x.s.symbol), matrix: correlationMatrix(usable.map((x) => x.r)) },
  };
}

export function taxLotReport(db: DB, ownerId: string, today: string, method: LotMethod) {
  const accs = ownerAccounts(db, ownerId).filter((a) => INVESTMENT_TYPES.includes(a.type));
  if (accs.length === 0) return { method, open: [], realized: [], summary: [], totals: { unrealized: 0, unrealizedShort: 0, unrealizedLong: 0 } };
  const byId = new Map(accs.map((a) => [a.id, a]));
  const trades = db
    .select()
    .from(transactions)
    .innerJoin(securities, eq(transactions.securityId, securities.id))
    .where(and(inArray(transactions.accountId, accs.map((a) => a.id)), inArray(transactions.kind, ['buy', 'sell'])))
    .all();
  const sellIds = trades.filter((t) => t.transactions.kind === 'sell').map((t) => t.transactions.id);
  const sel: Selections = new Map();
  if (sellIds.length) {
    for (const s of db.select().from(lotSelections).where(inArray(lotSelections.sellTxnId, sellIds)).all()) {
      sel.set(s.sellTxnId, [...(sel.get(s.sellTxnId) ?? []), { buyId: s.buyTxnId, quantityE8: s.quantityE8 }]);
    }
  }
  const groups = new Map<string, typeof trades>();
  for (const t of trades) {
    const k = `${t.transactions.accountId}|${t.securities.id}`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  const prices = loadPriceSeries(db, [...new Set(trades.map((t) => t.securities.id))]);
  const open = [];
  const realized = [];
  for (const [, g] of groups) {
    const acc = byId.get(g[0].transactions.accountId)!;
    const sec = g[0].securities;
    const lt: LotTrade[] = g.map((t) => ({
      id: t.transactions.id,
      date: t.transactions.date,
      type: t.transactions.kind as 'buy' | 'sell',
      quantityE8: Math.abs(t.transactions.quantityE8 ?? 0),
      amountMinor: Math.abs(t.transactions.amountMinor),
    }));
    const res = computeLots(lt, method, sel);
    const price = Number(prices.get(sec.id)?.at(today) ?? 0);
    for (const l of res.open) {
      const value = marketValueMinor(l.quantityE8, price, acc.currency);
      open.push({ accountId: acc.id, accountName: acc.name, symbol: sec.symbol, currency: acc.currency, ...l, valueMinor: value, unrealizedMinor: value - l.costMinor, term: holdingTerm(l.acquired, today) });
    }
    for (const r of res.realized) realized.push({ accountId: acc.id, accountName: acc.name, symbol: sec.symbol, currency: acc.currency, ...r });
  }
  open.sort((a, b) => (a.acquired < b.acquired ? -1 : 1));
  realized.sort((a, b) => (a.sold < b.sold ? 1 : -1));
  const totals = {
    unrealized: open.reduce((s, l) => s + l.unrealizedMinor, 0),
    unrealizedShort: open.filter((l) => l.term === 'short').reduce((s, l) => s + l.unrealizedMinor, 0),
    unrealizedLong: open.filter((l) => l.term === 'long').reduce((s, l) => s + l.unrealizedMinor, 0),
  };
  return { method, open, realized, summary: summarizeRealized(realized), totals };
}

function spendRows(db: DB, ownerId: string, base: string, from: string) {
  const accs = ownerAccounts(db, ownerId).filter((a) => CASH_ACCOUNT_TYPES.includes(a.type));
  if (accs.length === 0) return [];
  const fx = fxLookup(db);
  const byId = new Map(accs.map((a) => [a.id, a]));
  return db
    .select()
    .from(transactions)
    .where(and(inArray(transactions.accountId, accs.map((a) => a.id)), inArray(transactions.kind, ['expense', 'fee'])))
    .all()
    .filter((t) => t.date >= from)
    .map((t) => {
      const a = byId.get(t.accountId)!;
      return { ...t, accountName: a.name, baseMinor: convertMinor(t.amountMinor, a.currency, base, (c) => fx(c, t.date)) };
    });
}

function daysIn(month: string) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function budgetReport(db: DB, ownerId: string, base: string, today: string) {
  const month = today.slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const sixAgo = `${m <= 6 ? y - 1 : y}-${String(((m - 7 + 12) % 12) + 1).padStart(2, '0')}-01`;
  const rows = spendRows(db, ownerId, base, sixAgo);
  const limits = db.select().from(budgets).where(eq(budgets.userId, ownerId)).all();
  const day = Number(today.slice(8, 10));
  const items = limits
    .map((b) => {
      const mine = rows.filter((r) => (r.category ?? 'Uncategorized') === b.category);
      const spent = -mine.filter((r) => r.date.slice(0, 7) === month).reduce((s, r) => s + r.baseMinor, 0);
      const history = -mine.filter((r) => r.date.slice(0, 7) < month).reduce((s, r) => s + r.baseMinor, 0);
      return {
        category: b.category,
        limitMinor: b.monthlyLimitMinor,
        spentMinor: spent,
        avg6Minor: Math.round(history / 6),
        ...budgetStatus(spent, b.monthlyLimitMinor, day, daysIn(month)),
      };
    })
    .sort((a, b) => b.usedFraction - a.usedFraction);
  const unbudgeted = new Map<string, number>();
  for (const r of rows.filter((x) => x.date.slice(0, 7) === month)) {
    const c = r.category ?? 'Uncategorized';
    if (!limits.some((l) => l.category === c)) unbudgeted.set(c, (unbudgeted.get(c) ?? 0) - r.baseMinor);
  }
  return {
    month,
    dayOfMonth: day,
    daysInMonth: daysIn(month),
    currency: base,
    items,
    unbudgeted: [...unbudgeted.entries()].map(([category, spentMinor]) => ({ category, spentMinor })).sort((a, b) => b.spentMinor - a.spentMinor),
  };
}

export function alertReport(db: DB, ownerId: string, base: string, today: string) {
  const since = new Date(Date.parse(today) - 30 * 86_400_000).toISOString().slice(0, 10);
  const from = new Date(Date.parse(today) - 400 * 86_400_000).toISOString().slice(0, 10);
  const rows = spendRows(db, ownerId, base, from);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const spend: SpendTxn[] = rows.map((r) => ({ id: r.id, date: r.date, amountMinor: r.baseMinor, description: r.description, category: r.category }));
  const anomalies = detectAnomalies(spend, since).map((a) => ({ ...a, accountName: byId.get(a.txnId)!.accountName }));
  const budget = budgetReport(db, ownerId, base, today)
    .items.filter((b) => b.state !== 'ok')
    .map((b) => ({ kind: b.state === 'over' ? ('budget_over' as const) : ('budget_at_risk' as const), category: b.category, spentMinor: b.spentMinor, limitMinor: b.limitMinor, projectedMinor: b.projectedMinor }));
  return { since, currency: base, anomalies: anomalies.sort((a, b) => (a.date < b.date ? 1 : -1)), budget };
}

export function planDefaults(db: DB, ownerId: string, base: string, today: string) {
  const alloc = allocation(db, ownerId, base, today, true);
  const weights: Record<string, number> = {};
  for (const c of alloc.classes) weights[c.assetClass] = Math.max(0, c.value);
  const a = portfolioAssumptions(weights);
  const accs = ownerAccounts(db, ownerId).filter((x) => INVESTMENT_TYPES.includes(x.type));
  const yearAgo = new Date(Date.parse(today) - 365 * 86_400_000).toISOString().slice(0, 10);
  let contrib = 0;
  if (accs.length) {
    const fx = fxLookup(db);
    const byId = new Map(accs.map((x) => [x.id, x]));
    for (const t of db
      .select()
      .from(transactions)
      .where(and(inArray(transactions.accountId, accs.map((x) => x.id)), eq(transactions.kind, 'contribution')))
      .all()) {
      if (t.date >= yearAgo) contrib += convertMinor(t.amountMinor, byId.get(t.accountId)!.currency, base, (c) => fx(c, t.date));
    }
  }
  return { startBalance: alloc.total, annualContribution: contrib, expectedReturn: a.expectedReturn, volatility: a.volatility, weights };
}
