
export interface SpendTxn {
  id: number;
  date: string;
  amountMinor: number;
  description: string;
  category: string | null;
}

export type AnomalyKind = 'unusual_amount' | 'possible_duplicate' | 'new_payee_large';

export interface Anomaly {
  kind: AnomalyKind;
  txnId: number;
  date: string;
  description: string;
  amountMinor: number;
  detail: string;
  score?: number;
}

export function normalizePayee(d: string): string {
  return d.toLowerCase().replace(/[0-9#*]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function dayDiff(a: string, b: string) {
  return Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
}

export function detectAnomalies(txns: SpendTxn[], since: string): Anomaly[] {
  const spend = txns.filter((t) => t.amountMinor < 0).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  const out: Anomaly[] = [];
  const history = spend.filter((t) => t.date < since);
  const recent = spend.filter((t) => t.date >= since);
  const byPayee = new Map<string, number[]>();
  const byCategory = new Map<string, number[]>();
  for (const t of history) {
    const k = normalizePayee(t.description);
    byPayee.set(k, [...(byPayee.get(k) ?? []), -t.amountMinor]);
    const c = t.category ?? '';
    byCategory.set(c, [...(byCategory.get(c) ?? []), -t.amountMinor]);
  }
  for (const t of recent) {
    const amt = -t.amountMinor;
    const key = normalizePayee(t.description);
    const peers = byPayee.get(key);
    if (peers && peers.length >= 4) {
      const med = median(peers);
      const mad = median(peers.map((p) => Math.abs(p - med)));
      const scale = mad > 0 ? mad : Math.max(med * 0.1, 1) / 0.6745;
      const z = (0.6745 * (amt - med)) / scale;
      if (z > 3.5 && amt >= med * 1.5) {
        out.push({ kind: 'unusual_amount', txnId: t.id, date: t.date, description: t.description, amountMinor: t.amountMinor, score: z, detail: `${(amt / med).toFixed(1)}x the usual amount for this payee` });
      }
    } else if (!peers) {
      const cat = byCategory.get(t.category ?? '') ?? [];
      if (cat.length >= 10) {
        const sorted = [...cat].sort((a, b) => a - b);
        const p90 = sorted[Math.floor(0.9 * (sorted.length - 1))];
        if (amt > p90) out.push({ kind: 'new_payee_large', txnId: t.id, date: t.date, description: t.description, amountMinor: t.amountMinor, detail: 'First charge from this payee and larger than 90% of past charges in the category' });
      }
    }
  }
  for (let i = 0; i < recent.length; i++) {
    for (let j = i + 1; j < recent.length; j++) {
      const a = recent[i];
      const b = recent[j];
      if (dayDiff(a.date, b.date) > 2) continue;
      if (a.amountMinor === b.amountMinor && normalizePayee(a.description) === normalizePayee(b.description)) {
        out.push({ kind: 'possible_duplicate', txnId: b.id, date: b.date, description: b.description, amountMinor: b.amountMinor, detail: `Same payee and amount as a charge on ${a.date}` });
      }
    }
  }
  return out;
}

export type BudgetState = 'ok' | 'at_risk' | 'over';

export function budgetStatus(spentMinor: number, limitMinor: number, dayOfMonth: number, daysInMonth: number) {
  const projected = Math.round((spentMinor / Math.max(1, dayOfMonth)) * daysInMonth);
  const state: BudgetState = spentMinor > limitMinor ? 'over' : projected > limitMinor ? 'at_risk' : 'ok';
  return { projectedMinor: projected, state, usedFraction: limitMinor > 0 ? spentMinor / limitMinor : 0 };
}
