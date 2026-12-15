import { and, asc, eq, inArray } from 'drizzle-orm';
import type { DB } from '../db/client';
import {
  accounts,
  balanceSnapshots,
  fxRates,
  holdings,
  INVESTMENT_TYPES,
  LIABILITY_TYPES,
  securities,
  securityPrices,
  targetAllocations,
  transactions,
  type AccountType,
} from '../db/schema';
import { convertMinor, marketValueMinor } from '../../shared/money';
import { forecastCashFlow, rebalance, twr, xirr, type CashFlow, type Valuation } from '../../shared/finance';
import { accountValuesAt, loadPriceSeries, monthEnds, StepSeries, type AccountRow } from './snapshots';

export const CASH_ACCOUNT_TYPES: AccountType[] = ['checking', 'savings', 'credit_card', 'loan'];

export function fxLookup(db: DB) {
  const rows = db.select().from(fxRates).all();
  const byCur = new Map<string, { date: string; value: number }[]>();
  for (const r of rows) {
    if (!byCur.has(r.currency)) byCur.set(r.currency, []);
    byCur.get(r.currency)!.push({ date: r.date, value: r.usdPerUnitE8 });
  }
  const series = new Map([...byCur].map(([c, pts]) => [c, new StepSeries(pts)]));
  return (currency: string, date: string): bigint => {
    if (currency === 'USD') return 100_000_000n;
    const v = series.get(currency)?.at(date);
    if (v === undefined) throw new Error(`No FX rate for ${currency} on or before ${date}`);
    return BigInt(v);
  };
}

export function ownerAccounts(db: DB, ownerId: string): AccountRow[] {
  return db
    .select()
    .from(accounts)
    .where(and(eq(accounts.userId, ownerId), eq(accounts.archived, false)))
    .orderBy(asc(accounts.name))
    .all();
}

function convertAt(fx: ReturnType<typeof fxLookup>, minor: number, from: string, to: string, date: string) {
  return convertMinor(minor, from, to, (c) => fx(c, date));
}

export function latestBalances(db: DB, accs: AccountRow[]): Map<string, { date: string; balance: number }> {
  const out = new Map<string, { date: string; balance: number }>();
  if (accs.length === 0) return out;
  const rows = db
    .select()
    .from(balanceSnapshots)
    .where(inArray(balanceSnapshots.accountId, accs.map((a) => a.id)))
    .all();
  for (const r of rows) {
    const cur = out.get(r.accountId);
    if (!cur || r.date > cur.date) out.set(r.accountId, { date: r.date, balance: r.balanceMinor });
  }
  return out;
}

export function netWorthSeries(db: DB, ownerId: string, base: string) {
  const accs = ownerAccounts(db, ownerId);
  if (accs.length === 0) return [];
  const fx = fxLookup(db);
  const byId = new Map(accs.map((a) => [a.id, a]));
  const rows = db
    .select()
    .from(balanceSnapshots)
    .where(inArray(balanceSnapshots.accountId, accs.map((a) => a.id)))
    .all();
  const byDate = new Map<string, { assets: number; liabilities: number }>();
  for (const r of rows) {
    const a = byId.get(r.accountId)!;
    const v = convertAt(fx, r.balanceMinor, a.currency, base, r.date);
    const e = byDate.get(r.date) ?? { assets: 0, liabilities: 0 };
    if (LIABILITY_TYPES.includes(a.type)) e.liabilities += v;
    else e.assets += v;
    byDate.set(r.date, e);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, e]) => ({ date, assets: e.assets, liabilities: e.liabilities, netWorth: e.assets + e.liabilities }));
}

export interface PositionView {
  accountId: string;
  accountName: string;
  securityId: string;
  symbol: string;
  name: string;
  assetClass: string;
  currency: string;
  quantityE8: number;
  priceE8: number;
  valueMinor: number;
  costBasisMinor: number;
}

export function positions(db: DB, ownerId: string, today: string): PositionView[] {
  const accs = ownerAccounts(db, ownerId);
  if (accs.length === 0) return [];
  const byId = new Map(accs.map((a) => [a.id, a]));
  const rows = db
    .select()
    .from(holdings)
    .innerJoin(securities, eq(holdings.securityId, securities.id))
    .where(inArray(holdings.accountId, accs.map((a) => a.id)))
    .all();
  const prices = loadPriceSeries(db, [...new Set(rows.map((r) => r.securities.id))]);
  return rows.map((r) => {
    const acc = byId.get(r.holdings.accountId)!;
    const price = Number(prices.get(r.securities.id)?.at(today) ?? 0);
    return {
      accountId: acc.id,
      accountName: acc.name,
      securityId: r.securities.id,
      symbol: r.securities.symbol,
      name: r.securities.name,
      assetClass: r.securities.assetClass,
      currency: acc.currency,
      quantityE8: r.holdings.quantityE8,
      priceE8: price,
      valueMinor: marketValueMinor(r.holdings.quantityE8, price, acc.currency),
      costBasisMinor: r.holdings.costBasisMinor,
    };
  });
}

export function allocation(db: DB, ownerId: string, base: string, today: string, investableOnly: boolean) {
  const accs = ownerAccounts(db, ownerId);
  const fx = fxLookup(db);
  const latest = latestBalances(db, accs);
  const pos = positions(db, ownerId, today);
  const classes: Record<string, number> = {};
  const add = (cls: string, v: number) => (classes[cls] = (classes[cls] ?? 0) + v);
  for (const a of accs) {
    const bal = latest.get(a.id)?.balance ?? 0;
    if (LIABILITY_TYPES.includes(a.type)) continue;
    if (a.type === 'real_estate') {
      if (!investableOnly) add('real_estate', convertAt(fx, bal, a.currency, base, today));
      continue;
    }
    if (INVESTMENT_TYPES.includes(a.type)) {
      const held = pos.filter((p) => p.accountId === a.id);
      let invested = 0;
      for (const p of held) {
        invested += p.valueMinor;
        add(p.assetClass, convertAt(fx, p.valueMinor, a.currency, base, today));
      }
      add('cash', convertAt(fx, bal - invested, a.currency, base, today));
      continue;
    }
    add('cash', convertAt(fx, bal, a.currency, base, today));
  }
  const total = Object.values(classes).reduce((s, v) => s + v, 0);
  return {
    total,
    classes: Object.entries(classes)
      .filter(([, v]) => v !== 0)
      .map(([assetClass, value]) => ({ assetClass, value, weight: total > 0 ? value / total : 0 }))
      .sort((a, b) => b.value - a.value),
  };
}

function sliceFromDate(series: Valuation[], from: string): Valuation[] {
  const idx = series.findIndex((p) => p.date >= from);
  if (idx <= 0) return series;
  return series.slice(idx - 1).map((p, i) => (i === 0 ? { ...p, flow: 0 } : p));
}

function minusOneYear(date: string) {
  const [y, m, d] = date.split('-');
  return `${Number(y) - 1}-${m}-${d}`;
}

export function accountPerformance(db: DB, account: AccountRow, today: string) {
  const flowsRows = db
    .select()
    .from(transactions)
    .where(and(eq(transactions.accountId, account.id), inArray(transactions.kind, ['contribution', 'withdrawal'])))
    .all();
  const flowByDate = new Map<string, number>();
  for (const f of flowsRows) flowByDate.set(f.date, (flowByDate.get(f.date) ?? 0) + f.amountMinor);
  const dates = [...new Set([...monthEnds(account.openedOn, today), ...flowByDate.keys()])]
    .filter((d) => d >= account.openedOn && d <= today)
    .sort();
  const { balances } = accountValuesAt(db, account, dates);
  const series: Valuation[] = [
    { date: account.openedOn, value: account.openingBalanceMinor, flow: 0 },
    ...dates.map((date, i) => ({ date, value: balances[i], flow: flowByDate.get(date) ?? 0 })),
  ];
  const value = balances[balances.length - 1] ?? account.openingBalanceMinor;
  const netContrib = flowsRows.reduce((s, f) => s + f.amountMinor, 0);
  const cash: CashFlow[] = [
    { date: account.openedOn, amount: -account.openingBalanceMinor },
    ...flowsRows.map((f) => ({ date: f.date, amount: -f.amountMinor })),
    { date: today, amount: value },
  ];
  const all = twr(series);
  const oneYear = twr(sliceFromDate(series, minusOneYear(today)));
  return {
    accountId: account.id,
    name: account.name,
    type: account.type,
    currency: account.currency,
    valueMinor: value,
    startValueMinor: account.openingBalanceMinor,
    netContributionsMinor: netContrib,
    gainMinor: value - account.openingBalanceMinor - netContrib,
    twrCumulative: all.cumulative,
    twrAnnualized: all.annualized,
    twr1y: oneYear.cumulative,
    xirr: xirr(cash),
    since: account.openedOn,
  };
}

export function holdingPerformance(db: DB, ownerId: string, today: string) {
  const pos = positions(db, ownerId, today);
  const out = [];
  for (const p of pos) {
    const trades = db
      .select()
      .from(transactions)
      .where(and(eq(transactions.accountId, p.accountId), eq(transactions.securityId, p.securityId)))
      .orderBy(asc(transactions.date), asc(transactions.id))
      .all();
    if (trades.length === 0) continue;
    const prices = loadPriceSeries(db, [p.securityId]).get(p.securityId)!;
    const dates = [...new Set([...trades.map((t) => t.date), ...monthEnds(trades[0].date, today)])].sort();
    let qty = 0n;
    let k = 0;
    const series: Valuation[] = [];
    for (const date of dates) {
      let flow = 0;
      while (k < trades.length && trades[k].date <= date) {
        const t = trades[k++];
        flow += -t.amountMinor;
        if (t.quantityE8) qty += BigInt(t.quantityE8);
      }
      const price = prices.at(date);
      const value = price === undefined ? 0 : marketValueMinor(qty, price, p.currency);
      series.push({ date, value, flow });
    }
    if (series.length) series[0] = { ...series[0], flow: 0 };
    const result = twr(series);
    const flows: CashFlow[] = trades.map((t) => ({ date: t.date, amount: t.amountMinor }));
    flows.push({ date: today, amount: p.valueMinor });
    const dividends = trades.filter((t) => t.kind === 'dividend').reduce((s, t) => s + t.amountMinor, 0);
    out.push({
      ...p,
      unrealizedMinor: p.valueMinor - p.costBasisMinor,
      dividendsMinor: dividends,
      twrCumulative: result.cumulative,
      twrAnnualized: result.annualized,
      xirr: xirr(flows),
      firstTrade: trades[0].date,
    });
  }
  return out.sort((a, b) => b.valueMinor - a.valueMinor);
}

export function cashFlow(db: DB, ownerId: string, base: string, fromMonth: string) {
  const accs = ownerAccounts(db, ownerId).filter((a) => CASH_ACCOUNT_TYPES.includes(a.type));
  const fx = fxLookup(db);
  const byId = new Map(accs.map((a) => [a.id, a]));
  if (accs.length === 0) return { months: [], categories: [] };
  const rows = db
    .select()
    .from(transactions)
    .where(
      and(
        inArray(transactions.accountId, accs.map((a) => a.id)),
        inArray(transactions.kind, ['income', 'expense', 'interest', 'fee']),
      ),
    )
    .all()
    .filter((t) => t.date.slice(0, 7) >= fromMonth);
  const months = new Map<string, { income: number; spending: number }>();
  const cats = new Map<string, number>();
  for (const t of rows) {
    const a = byId.get(t.accountId)!;
    const v = convertAt(fx, t.amountMinor, a.currency, base, t.date);
    const m = t.date.slice(0, 7);
    const e = months.get(m) ?? { income: 0, spending: 0 };
    if (v >= 0) e.income += v;
    else {
      e.spending += -v;
      const c = t.category ?? 'Uncategorized';
      cats.set(c, (cats.get(c) ?? 0) + -v);
    }
    months.set(m, e);
  }
  return {
    months: [...months.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([month, e]) => ({ month, ...e })),
    categories: [...cats.entries()].map(([category, total]) => ({ category, total })).sort((a, b) => b.total - a.total),
  };
}

export function forecast(db: DB, ownerId: string, base: string, today: string, months: number) {
  const accs = ownerAccounts(db, ownerId);
  const fx = fxLookup(db);
  const latest = latestBalances(db, accs);
  const liquid = accs
    .filter((a) => a.type === 'checking' || a.type === 'savings' || a.type === 'credit_card')
    .reduce((s, a) => s + convertAt(fx, latest.get(a.id)?.balance ?? 0, a.currency, base, today), 0);
  const currentMonth = today.slice(0, 7);
  const [y, m] = currentMonth.split('-').map(Number);
  const from = `${y - 1}-${String(m).padStart(2, '0')}`;
  const history = cashFlow(db, ownerId, base, from).months.filter((h) => h.month < currentMonth);
  const result = forecastCashFlow(history, liquid, months, 6);
  return { startBalance: liquid, ...result, history: history.slice(-6) };
}

export const DEFAULT_TARGETS: Record<string, number> = {
  us_equity: 5000,
  intl_equity: 2000,
  bonds: 1500,
  cash: 1000,
  crypto: 500,
};

export function targetsFor(db: DB, ownerId: string): Record<string, number> {
  const rows = db.select().from(targetAllocations).where(eq(targetAllocations.userId, ownerId)).all();
  if (rows.length === 0) return { ...DEFAULT_TARGETS };
  return Object.fromEntries(rows.map((r) => [r.assetClass, r.weightBp]));
}

export function rebalancePlan(db: DB, ownerId: string, base: string, today: string, newCash: number, allowSell: boolean) {
  const alloc = allocation(db, ownerId, base, today, true);
  const current = Object.fromEntries(alloc.classes.map((c) => [c.assetClass, c.value]));
  const targets = targetsFor(db, ownerId);
  const lines = rebalance(current, targets, { newCash, allowSell });
  const drift = lines.reduce((m, l) => Math.max(m, Math.abs(l.currentWeight - l.targetWeight)), 0);
  return { total: alloc.total, targets, lines, maxDrift: drift };
}

export function priceHistory(db: DB, securityId: string) {
  return db
    .select()
    .from(securityPrices)
    .where(eq(securityPrices.securityId, securityId))
    .orderBy(asc(securityPrices.date))
    .all();
}
