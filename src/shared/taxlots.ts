
export type LotMethod = 'fifo' | 'lifo' | 'hifo' | 'specific';

export interface LotTrade {
  id: number;
  date: string;
  type: 'buy' | 'sell';
  quantityE8: number;
  amountMinor: number;
}

export interface OpenLot {
  buyId: number;
  acquired: string;
  quantityE8: number;
  costMinor: number;
}

export interface RealizedLot {
  sellId: number;
  buyId: number;
  acquired: string;
  sold: string;
  quantityE8: number;
  proceedsMinor: number;
  costMinor: number;
  gainMinor: number;
  term: 'short' | 'long';
}

export type Selections = Map<number, { buyId: number; quantityE8: number }[]>;

export function holdingTerm(acquired: string, sold: string): 'short' | 'long' {
  const [y, m, d] = acquired.split('-').map(Number);
  const anniv = new Date(Date.UTC(y + 1, m - 1, d)).toISOString().slice(0, 10);
  return sold > anniv ? 'long' : 'short';
}

function share(total: number, part: bigint, whole: bigint): number {
  return Number((BigInt(total) * part) / whole);
}

export function computeLots(trades: LotTrade[], method: LotMethod, selections: Selections = new Map()) {
  const sorted = [...trades].sort((a, b) => (a.date === b.date ? a.id - b.id : a.date < b.date ? -1 : 1));
  const open: OpenLot[] = [];
  const realized: RealizedLot[] = [];

  for (const t of sorted) {
    if (t.quantityE8 <= 0 || t.amountMinor < 0) throw new Error(`Trade ${t.id} has a non-positive quantity or negative amount`);
    if (t.type === 'buy') {
      open.push({ buyId: t.id, acquired: t.date, quantityE8: t.quantityE8, costMinor: t.amountMinor });
      continue;
    }

    let plan: { lot: OpenLot; qty: number }[] = [];
    const available = open.reduce((s, l) => s + l.quantityE8, 0);
    if (t.quantityE8 > available) throw new Error(`Sale ${t.id} sells more than is held`);

    const chosen = method === 'specific' ? selections.get(t.id) : undefined;
    if (method === 'specific' && chosen) {
      const total = chosen.reduce((s, c) => s + c.quantityE8, 0);
      if (total !== t.quantityE8) throw new Error(`Lot selection for sale ${t.id} does not match the quantity sold`);
      plan = chosen.map((c) => {
        const lot = open.find((l) => l.buyId === c.buyId);
        if (!lot || lot.quantityE8 < c.quantityE8) throw new Error(`Lot ${c.buyId} cannot cover the selection for sale ${t.id}`);
        if (lot.acquired > t.date) throw new Error(`Lot ${c.buyId} was bought after sale ${t.id}`);
        return { lot, qty: c.quantityE8 };
      });
    } else {
      const order = [...open];
      if (method === 'lifo') order.reverse();
      if (method === 'hifo') order.sort((a, b) => b.costMinor * a.quantityE8 - a.costMinor * b.quantityE8 || (a.acquired < b.acquired ? -1 : 1));
      let left = t.quantityE8;
      for (const lot of order) {
        if (left === 0) break;
        const q = Math.min(left, lot.quantityE8);
        plan.push({ lot, qty: q });
        left -= q;
      }
    }

    let proceedsLeft = t.amountMinor;
    let qtyLeft = BigInt(t.quantityE8);
    for (const { lot, qty } of plan) {
      const q = BigInt(qty);
      const cost = qty === lot.quantityE8 ? lot.costMinor : share(lot.costMinor, q, BigInt(lot.quantityE8));
      const proceeds = q === qtyLeft ? proceedsLeft : share(proceedsLeft, q, qtyLeft);
      realized.push({
        sellId: t.id,
        buyId: lot.buyId,
        acquired: lot.acquired,
        sold: t.date,
        quantityE8: qty,
        proceedsMinor: proceeds,
        costMinor: cost,
        gainMinor: proceeds - cost,
        term: holdingTerm(lot.acquired, t.date),
      });
      lot.quantityE8 -= qty;
      lot.costMinor -= cost;
      proceedsLeft -= proceeds;
      qtyLeft -= q;
    }
    for (let i = open.length - 1; i >= 0; i--) if (open[i].quantityE8 === 0) open.splice(i, 1);
  }
  return { open, realized };
}

export function summarizeRealized(realized: RealizedLot[]) {
  const byYear = new Map<string, { short: number; long: number }>();
  for (const r of realized) {
    const y = r.sold.slice(0, 4);
    const e = byYear.get(y) ?? { short: 0, long: 0 };
    e[r.term] += r.gainMinor;
    byYear.set(y, e);
  }
  return [...byYear.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([year, v]) => ({ year, ...v, total: v.short + v.long }));
}
