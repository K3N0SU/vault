import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { DB } from '../db/client';
import {
  accounts,
  balanceSnapshots,
  holdings,
  INVESTMENT_TYPES,
  journalEntries,
  LIABILITY_TYPES,
  postings,
  transactions,
  valuations,
} from '../db/schema';
import type { AccountRow } from './snapshots';

export const TRANSFER_KINDS = ['transfer', 'payment', 'contribution', 'withdrawal'] as const;
export const CLEARING = 'Equity:Transfers clearing';

export function ledgerRoot(a: AccountRow) {
  return `${LIABILITY_TYPES.includes(a.type) ? 'Liabilities' : 'Assets'}:${a.name}`;
}

function cashLeg(a: AccountRow) {
  return INVESTMENT_TYPES.includes(a.type) ? `${ledgerRoot(a)}:Cash` : ledgerRoot(a);
}

interface Leg {
  ledgerAccount: string;
  amountMinor: number;
}

export function rebuildLedger(db: DB, account: AccountRow) {
  const txns = db
    .select()
    .from(transactions)
    .where(eq(transactions.accountId, account.id))
    .orderBy(asc(transactions.date), asc(transactions.id))
    .all();
  const entries: { date: string; description: string; sourceTxnId: number | null; legs: Leg[] }[] = [];
  const cash = cashLeg(account);

  if (account.openingBalanceMinor !== 0) {
    entries.push({
      date: account.openedOn,
      description: 'Opening balance',
      sourceTxnId: null,
      legs: [
        { ledgerAccount: cash, amountMinor: account.openingBalanceMinor },
        { ledgerAccount: 'Equity:Opening balances', amountMinor: -account.openingBalanceMinor },
      ],
    });
  }

  const qty = new Map<string, bigint>();
  const cost = new Map<string, number>();
  for (const t of txns) {
    const a = t.amountMinor;
    const legs: Leg[] = [{ ledgerAccount: cash, amountMinor: a }];
    switch (t.kind) {
      case 'income':
        legs.push({ ledgerAccount: `Income:${t.category ?? 'Other income'}`, amountMinor: -a });
        break;
      case 'expense':
        legs.push({ ledgerAccount: `Expenses:${t.category ?? 'Uncategorized'}`, amountMinor: -a });
        break;
      case 'interest':
        legs.push({ ledgerAccount: a >= 0 ? 'Income:Interest' : `Expenses:${t.category ?? 'Interest'}`, amountMinor: -a });
        break;
      case 'fee':
        legs.push({ ledgerAccount: 'Expenses:Fees', amountMinor: -a });
        break;
      case 'dividend':
        legs.push({ ledgerAccount: 'Income:Dividends', amountMinor: -a });
        break;
      case 'buy': {
        const sid = t.securityId!;
        qty.set(sid, (qty.get(sid) ?? 0n) + BigInt(t.quantityE8 ?? 0));
        cost.set(sid, (cost.get(sid) ?? 0) - a);
        legs.push({ ledgerAccount: `${ledgerRoot(account)}:Securities`, amountMinor: -a });
        break;
      }
      case 'sell': {
        const sid = t.securityId!;
        const before = qty.get(sid) ?? 0n;
        const sold = -BigInt(t.quantityE8 ?? 0);
        const c = cost.get(sid) ?? 0;
        const removed = before > 0n ? Number((BigInt(c) * sold) / before) : 0;
        qty.set(sid, before - sold);
        cost.set(sid, c - removed);
        legs.push({ ledgerAccount: `${ledgerRoot(account)}:Securities`, amountMinor: -removed });
        legs.push({ ledgerAccount: 'Income:Realized gains', amountMinor: -(a - removed) });
        break;
      }
      default:
        legs.push({ ledgerAccount: CLEARING, amountMinor: -a });
    }
    entries.push({ date: t.date, description: t.description, sourceTxnId: t.id, legs: legs.filter((l) => l.amountMinor !== 0 || l === legs[0]) });
  }

  if (account.type === 'real_estate') {
    const vals = db.select().from(valuations).where(eq(valuations.accountId, account.id)).orderBy(asc(valuations.date)).all();
    let prev = 0;
    for (const v of vals) {
      const delta = v.valueMinor - prev;
      prev = v.valueMinor;
      if (delta === 0) continue;
      entries.push({
        date: v.date,
        description: 'Valuation update',
        sourceTxnId: null,
        legs: [
          { ledgerAccount: ledgerRoot(account), amountMinor: delta },
          { ledgerAccount: 'Equity:Revaluation', amountMinor: -delta },
        ],
      });
    }
  }

  db.transaction((tx) => {
    tx.delete(journalEntries).where(eq(journalEntries.accountId, account.id)).run();
    for (const e of entries) {
      const sum = e.legs.reduce((s, l) => s + l.amountMinor, 0);
      if (sum !== 0) throw new Error(`Unbalanced journal entry for "${e.description}" (${sum})`);
      const { id } = tx
        .insert(journalEntries)
        .values({ userId: account.userId, accountId: account.id, date: e.date, description: e.description, sourceTxnId: e.sourceTxnId })
        .returning({ id: journalEntries.id })
        .get();
      tx.insert(postings)
        .values(e.legs.map((l) => ({ entryId: id, ledgerAccount: l.ledgerAccount, amountMinor: l.amountMinor, currency: account.currency })))
        .run();
    }
  });
}

export function trialBalance(db: DB, userId: string) {
  const rows = db
    .select({
      ledgerAccount: postings.ledgerAccount,
      currency: postings.currency,
      balance: sql<number>`sum(${postings.amountMinor})`,
    })
    .from(postings)
    .innerJoin(journalEntries, eq(postings.entryId, journalEntries.id))
    .where(eq(journalEntries.userId, userId))
    .groupBy(postings.ledgerAccount, postings.currency)
    .orderBy(postings.ledgerAccount)
    .all();
  const totals: Record<string, number> = {};
  for (const r of rows) totals[r.currency] = (totals[r.currency] ?? 0) + r.balance;
  const unbalanced = db.all<{ n: number }>(sql`
    select count(*) as n from (
      select e.id from journal_entries e join postings p on p.entry_id = e.id
      where e.user_id = ${userId} group by e.id, p.currency having sum(p.amount_minor) != 0
    )`)[0].n;
  return { rows, totalsByCurrency: totals, unbalancedEntries: unbalanced };
}

export function matchTransfers(db: DB, userId: string) {
  const accs = db.select().from(accounts).where(and(eq(accounts.userId, userId), eq(accounts.archived, false))).all();
  const byId = new Map(accs.map((a) => [a.id, a]));
  if (accs.length === 0) return { pairs: 0, unmatched: [] as { id: number; date: string; account: string; amountMinor: number; currency: string; description: string }[] };
  const rows = db
    .select()
    .from(transactions)
    .where(and(inArray(transactions.accountId, accs.map((a) => a.id)), inArray(transactions.kind, [...TRANSFER_KINDS])))
    .orderBy(asc(transactions.date), asc(transactions.id))
    .all();
  const used = new Set<number>();
  let pairs = 0;
  const DAY = 86_400_000;
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i];
    if (used.has(a.id)) continue;
    for (let j = i + 1; j < rows.length; j++) {
      const b = rows[j];
      if ((Date.parse(b.date) - Date.parse(a.date)) / DAY > 3) break;
      if (used.has(b.id) || b.accountId === a.accountId) continue;
      if (b.amountMinor === -a.amountMinor && byId.get(a.accountId)!.currency === byId.get(b.accountId)!.currency) {
        used.add(a.id);
        used.add(b.id);
        pairs++;
        break;
      }
    }
  }
  const unmatched = rows
    .filter((r) => !used.has(r.id))
    .map((r) => ({
      id: r.id,
      date: r.date,
      account: byId.get(r.accountId)!.name,
      amountMinor: r.amountMinor,
      currency: byId.get(r.accountId)!.currency,
      description: r.description,
    }));
  return { pairs, unmatched };
}

export function reconcile(db: DB, userId: string, marketValueOf: (accountId: string) => number) {
  const accs = db.select().from(accounts).where(and(eq(accounts.userId, userId), eq(accounts.archived, false))).all();
  return accs.map((a) => {
    const root = ledgerRoot(a);
    const ledger =
      db.all<{ s: number | null }>(sql`
        select sum(p.amount_minor) as s from postings p join journal_entries e on e.id = p.entry_id
        where e.account_id = ${a.id} and (p.ledger_account = ${root} or p.ledger_account like ${root + ':%'})`)[0].s ?? 0;
    const snap = db
      .select({ b: balanceSnapshots.balanceMinor, d: balanceSnapshots.date })
      .from(balanceSnapshots)
      .where(eq(balanceSnapshots.accountId, a.id))
      .orderBy(sql`${balanceSnapshots.date} desc`)
      .limit(1)
      .get();
    const snapshot = snap?.b ?? a.openingBalanceMinor;
    let unrealized = 0;
    if (INVESTMENT_TYPES.includes(a.type)) {
      const cost = db.select().from(holdings).where(eq(holdings.accountId, a.id)).all().reduce((s, h) => s + h.costBasisMinor, 0);
      unrealized = marketValueOf(a.id) - cost;
    }
    const difference = snapshot - ledger - unrealized;
    return { accountId: a.id, name: a.name, currency: a.currency, ledgerMinor: ledger, snapshotMinor: snapshot, unrealizedMinor: unrealized, differenceMinor: difference, reconciled: difference === 0 };
  });
}
