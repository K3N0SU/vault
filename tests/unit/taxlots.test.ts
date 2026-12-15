import { describe, expect, it } from 'vitest';
import { computeLots, holdingTerm, summarizeRealized, type LotTrade } from '../../src/shared/taxlots';

const Q = (n: number) => Math.round(n * 1e8);
const trades: LotTrade[] = [
  { id: 1, date: '2023-01-10', type: 'buy', quantityE8: Q(10), amountMinor: 100_000 },
  { id: 2, date: '2023-06-01', type: 'buy', quantityE8: Q(10), amountMinor: 150_000 },
  { id: 3, date: '2024-03-01', type: 'sell', quantityE8: Q(15), amountMinor: 300_000 },
];

describe('tax lots', () => {
  it('FIFO sells the oldest lot first', () => {
    const { open, realized } = computeLots(trades, 'fifo');
    expect(realized.map((r) => [r.buyId, r.quantityE8, r.costMinor, r.proceedsMinor, r.gainMinor, r.term])).toEqual([
      [1, Q(10), 100_000, 200_000, 100_000, 'long'],
      [2, Q(5), 75_000, 100_000, 25_000, 'short'],
    ]);
    expect(open).toEqual([{ buyId: 2, acquired: '2023-06-01', quantityE8: Q(5), costMinor: 75_000 }]);
  });

  it('LIFO sells the newest lot first', () => {
    const { open, realized } = computeLots(trades, 'lifo');
    expect(realized.map((r) => [r.buyId, r.gainMinor, r.term])).toEqual([
      [2, 50_000, 'short'],
      [1, 50_000, 'long'],
    ]);
    expect(open[0]).toMatchObject({ buyId: 1, quantityE8: Q(5), costMinor: 50_000 });
  });

  it('HIFO sells the highest unit cost first', () => {
    const t: LotTrade[] = [
      { id: 1, date: '2023-01-01', type: 'buy', quantityE8: Q(1), amountMinor: 30_000 },
      { id: 2, date: '2023-02-01', type: 'buy', quantityE8: Q(1), amountMinor: 50_000 },
      { id: 3, date: '2023-03-01', type: 'buy', quantityE8: Q(1), amountMinor: 40_000 },
      { id: 4, date: '2023-04-01', type: 'sell', quantityE8: Q(2), amountMinor: 90_000 },
    ];
    expect(computeLots(t, 'hifo').realized.map((r) => r.buyId)).toEqual([2, 3]);
    expect(computeLots(t, 'hifo').realized.reduce((s, r) => s + r.gainMinor, 0)).toBe(0);
  });

  it('specific identification uses the recorded selection', () => {
    const sel = new Map([[3, [{ buyId: 1, quantityE8: Q(5) }, { buyId: 2, quantityE8: Q(10) }]]]);
    const { open, realized } = computeLots(trades, 'specific', sel);
    expect(realized.map((r) => [r.buyId, r.costMinor, r.proceedsMinor])).toEqual([
      [1, 50_000, 100_000],
      [2, 150_000, 200_000],
    ]);
    expect(open).toEqual([{ buyId: 1, acquired: '2023-01-10', quantityE8: Q(5), costMinor: 50_000 }]);
    expect(() => computeLots(trades, 'specific', new Map([[3, [{ buyId: 1, quantityE8: Q(5) }]]]))).toThrow(/does not match/);
    expect(() => computeLots(trades, 'specific', new Map([[3, [{ buyId: 1, quantityE8: Q(15) }]]]))).toThrow(/cannot cover/);
  });

  it('keeps totals exact when quantities do not divide evenly', () => {
    const t: LotTrade[] = [
      { id: 1, date: '2023-01-01', type: 'buy', quantityE8: Q(3), amountMinor: 10_000 },
      { id: 2, date: '2023-02-01', type: 'sell', quantityE8: Q(1), amountMinor: 3_333 },
      { id: 3, date: '2023-03-01', type: 'sell', quantityE8: Q(1), amountMinor: 3_333 },
      { id: 4, date: '2023-04-01', type: 'sell', quantityE8: Q(1), amountMinor: 3_334 },
    ];
    const { open, realized } = computeLots(t, 'fifo');
    expect(open).toHaveLength(0);
    expect(realized.reduce((s, r) => s + r.costMinor, 0)).toBe(10_000);
    expect(realized.reduce((s, r) => s + r.gainMinor, 0)).toBe(0);
  });

  it('rejects selling more than is held', () => {
    expect(() => computeLots([{ id: 1, date: '2023-01-01', type: 'sell', quantityE8: 1, amountMinor: 1 }], 'fifo')).toThrow(/more than is held/);
  });

  it('classifies holding periods at the one-year boundary', () => {
    expect(holdingTerm('2023-01-10', '2024-01-10')).toBe('short');
    expect(holdingTerm('2023-01-10', '2024-01-11')).toBe('long');
    expect(holdingTerm('2024-02-29', '2025-03-01')).toBe('short');
    expect(holdingTerm('2024-02-29', '2025-03-02')).toBe('long');
  });

  it('summarizes realized gains by year and term', () => {
    expect(summarizeRealized(computeLots(trades, 'fifo').realized)).toEqual([{ year: '2024', short: 25_000, long: 100_000, total: 125_000 }]);
  });
});
