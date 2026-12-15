import { and, asc, eq, inArray } from 'drizzle-orm';
import type { DB } from '../db/client';
import {
  accounts,
  balanceSnapshots,
  holdings,
  INVESTMENT_TYPES,
  securityPrices,
  transactions,
  valuations,
} from '../db/schema';
import { marketValueMinor } from '../../shared/money';
import { rebuildLedger } from './ledger';

export type AccountRow = typeof accounts.$inferSelect;

export function monthEnds(from: string, today: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number);
  for (;;) {
    const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    if (last >= today) {
      out.push(today);
      break;
    }
    out.push(last);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

export class StepSeries {
  constructor(private points: { date: string; value: number | bigint }[]) {
    this.points.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }
  at(date: string): number | bigint | undefined {
    let lo = 0;
    let hi = this.points.length - 1;
    let found: number | bigint | undefined;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.points[mid].date <= date) {
        found = this.points[mid].value;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found;
  }
}

export function loadPriceSeries(db: DB, securityIds: string[]): Map<string, StepSeries> {
  const map = new Map<string, StepSeries>();
  if (securityIds.length === 0) return map;
  const rows = db.select().from(securityPrices).where(inArray(securityPrices.securityId, securityIds)).all();
  const grouped = new Map<string, { date: string; value: number }[]>();
  for (const r of rows) {
    if (!grouped.has(r.securityId)) grouped.set(r.securityId, []);
    grouped.get(r.securityId)!.push({ date: r.date, value: r.priceE8 });
  }
  for (const [id, pts] of grouped) map.set(id, new StepSeries(pts));
  return map;
}

export interface AccountValues {
  balances: number[];
  quantities: Map<string, bigint>;
  costBasis: Map<string, number>;
}

export function accountValuesAt(db: DB, account: AccountRow, dates: string[]): AccountValues {
  const txns = db
    .select()
    .from(transactions)
    .where(eq(transactions.accountId, account.id))
    .orderBy(asc(transactions.date), asc(transactions.id))
    .all();
  const isInvestment = INVESTMENT_TYPES.includes(account.type);
  const securityIds = [...new Set(txns.filter((t) => t.securityId).map((t) => t.securityId!))];
  const prices = isInvestment ? loadPriceSeries(db, securityIds) : new Map<string, StepSeries>();
  const vals =
    account.type === 'real_estate'
      ? new StepSeries(
          db
            .select()
            .from(valuations)
            .where(eq(valuations.accountId, account.id))
            .all()
            .map((v) => ({ date: v.date, value: v.valueMinor })),
        )
      : null;

  let cash = account.openingBalanceMinor;
  const qty = new Map<string, bigint>();
  const cost = new Map<string, number>();
  let i = 0;
  const balances: number[] = [];

  for (const date of dates) {
    while (i < txns.length && txns[i].date <= date) {
      const t = txns[i++];
      cash += t.amountMinor;
      if (t.securityId && t.quantityE8 && (t.kind === 'buy' || t.kind === 'sell')) {
        const before = qty.get(t.securityId) ?? 0n;
        if (t.kind === 'buy') {
          cost.set(t.securityId, (cost.get(t.securityId) ?? 0) - t.amountMinor);
        } else if (before > 0n) {
          const c = cost.get(t.securityId) ?? 0;
          cost.set(t.securityId, c - Number((BigInt(c) * -BigInt(t.quantityE8)) / before));
        }
        qty.set(t.securityId, before + BigInt(t.quantityE8));
      }
    }
    let balance = cash;
    if (isInvestment) {
      for (const [sid, q] of qty) {
        if (q === 0n) continue;
        const p = prices.get(sid)?.at(date);
        if (p !== undefined) balance += marketValueMinor(q, p, account.currency);
      }
    }
    if (vals) balance += Number(vals.at(date) ?? 0);
    balances.push(balance);
  }
  return { balances, quantities: qty, costBasis: cost };
}

export function rebuildAccount(db: DB, account: AccountRow, today: string) {
  const dates = monthEnds(account.openedOn, today);
  const { balances, quantities, costBasis } = accountValuesAt(db, account, dates);
  const snaps = dates.map((date, k) => ({ accountId: account.id, date, balanceMinor: balances[k] }));
  db.transaction((tx) => {
    tx.delete(balanceSnapshots).where(eq(balanceSnapshots.accountId, account.id)).run();
    for (let k = 0; k < snaps.length; k += 200) tx.insert(balanceSnapshots).values(snaps.slice(k, k + 200)).run();
    tx.delete(holdings).where(eq(holdings.accountId, account.id)).run();
    for (const [sid, q] of quantities) {
      if (q === 0n) continue;
      tx.insert(holdings)
        .values({ accountId: account.id, securityId: sid, quantityE8: Number(q), costBasisMinor: costBasis.get(sid) ?? 0 })
        .run();
    }
  });
  rebuildLedger(db, account);
}

export function rebuildUser(db: DB, userId: string, today: string) {
  const rows = db
    .select()
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.archived, false)))
    .all();
  for (const a of rows) rebuildAccount(db, a, today);
}
