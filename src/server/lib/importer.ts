import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { DB } from '../db/client';
import { importBatches, transactions, type TxnKind } from '../db/schema';
import { sha256Hex } from './crypto';
import type { ParsedTransaction } from './importTypes';
import { rebuildAccount, type AccountRow } from './snapshots';

export function dedupeKeys(rows: ParsedTransaction[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    if (r.fitid) return `fitid:${r.fitid}`;
    const base = `${r.date}|${r.amountMinor}|${r.description.toLowerCase().replace(/\s+/g, ' ').trim()}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `hash:${sha256Hex(`${base}|${n}`)}`;
  });
}

const RULES: [RegExp, string][] = [
  [/payroll|salary|direct dep/i, 'Salary'],
  [/interest/i, 'Interest'],
  [/grocer|market|food co/i, 'Groceries'],
  [/rent|mortgage/i, 'Housing'],
  [/power|electric|water|gas co|utility|internet|broadband/i, 'Utilities'],
  [/bistro|cafe|coffee|restaurant|pizza|kitchen|diner/i, 'Dining'],
  [/fuel|transit|parking|rideshare|metro/i, 'Transport'],
  [/pharmacy|clinic|dental|health/i, 'Health'],
  [/stream|music|subscription/i, 'Subscriptions'],
  [/airline|hotel|travel/i, 'Travel'],
  [/insurance/i, 'Insurance'],
];

export function categorize(description: string): string | null {
  for (const [re, cat] of RULES) if (re.test(description)) return cat;
  return null;
}

export function commitImport(
  db: DB,
  account: AccountRow,
  rows: ParsedTransaction[],
  meta: { userId: string; filename: string; format: 'csv' | 'ofx' | 'api'; now: number; today: string },
) {
  const keys = dedupeKeys(rows);
  const batchId = randomUUID();
  let inserted = 0;
  db.transaction((tx) => {
    tx.insert(importBatches)
      .values({
        id: batchId,
        userId: meta.userId,
        accountId: account.id,
        filename: meta.filename,
        format: meta.format,
        inserted: 0,
        skipped: 0,
        createdAt: meta.now,
      })
      .run();
    rows.forEach((r, i) => {
      const kind: TxnKind = r.amountMinor >= 0 ? 'income' : 'expense';
      const res = tx
        .insert(transactions)
        .values({
          accountId: account.id,
          date: r.date,
          amountMinor: r.amountMinor,
          description: r.description,
          category: r.category ?? categorize(r.description) ?? (kind === 'income' ? 'Other income' : 'Uncategorized'),
          kind,
          fitid: r.fitid ?? null,
          dedupeKey: keys[i],
          importBatchId: batchId,
          createdAt: meta.now,
        })
        .onConflictDoNothing({ target: [transactions.accountId, transactions.dedupeKey] })
        .run();
      inserted += res.changes;
    });
  });
  const skipped = rows.length - inserted;
  db.update(importBatches)
    .set({ inserted, skipped })
    .where(eq(importBatches.id, batchId))
    .run();
  rebuildAccount(db, account, meta.today);
  return { batchId, inserted, skipped };
}
