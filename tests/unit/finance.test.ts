import { describe, expect, it } from 'vitest';
import { addMonths, forecastCashFlow, rebalance, twr, xirr } from '../../src/shared/finance';

describe('xirr', () => {
  it('matches the reference example from spreadsheet documentation (0.373362535)', () => {
    const r = xirr([
      { date: '2008-01-01', amount: -10000 },
      { date: '2008-03-01', amount: 2750 },
      { date: '2008-10-30', amount: 4250 },
      { date: '2009-02-15', amount: 3250 },
      { date: '2009-04-01', amount: 2750 },
    ]);
    expect(r).not.toBeNull();
    expect(r!).toBeCloseTo(0.373362535, 8);
  });

  it('gives the simple annual rate for a one-year hold', () => {
    expect(xirr([
      { date: '2021-01-01', amount: -1000 },
      { date: '2022-01-01', amount: 1100 },
    ])!).toBeCloseTo(0.1, 10);
    expect(xirr([
      { date: '2020-01-01', amount: -1000 },
      { date: '2021-01-01', amount: 1100 },
    ])!).toBeCloseTo(Math.pow(1.1, 365 / 366) - 1, 10);
  });

  it('handles losses and multiple contributions', () => {
    const r = xirr([
      { date: '2020-01-01', amount: -1000 },
      { date: '2020-07-01', amount: -1000 },
      { date: '2021-01-01', amount: 1500 },
    ])!;
    expect(r).toBeLessThan(0);
    const npv = -1000 + -1000 / Math.pow(1 + r, 182 / 365) + 1500 / Math.pow(1 + r, 366 / 365);
    expect(Math.abs(npv)).toBeLessThan(1e-6);
  });

  it('returns null without a sign change', () => {
    expect(xirr([{ date: '2020-01-01', amount: 100 }, { date: '2021-01-01', amount: 100 }])).toBeNull();
    expect(xirr([{ date: '2020-01-01', amount: -100 }])).toBeNull();
  });
});

describe('twr', () => {
  it('chain-links sub-period returns around a deposit', () => {
    const r = twr([
      { date: '2023-01-01', value: 100_000, flow: 0 },
      { date: '2023-06-30', value: 132_000, flow: 20_000 },
      { date: '2023-12-31', value: 140_000, flow: 0 },
    ]);
    expect(r.cumulative).toBeCloseTo(1.12 * (140 / 132) - 1, 12);
    expect(r.periods.map((p) => p.ret)[0]).toBeCloseTo(0.12, 12);
  });

  it('is not affected by the size of external flows', () => {
    const a = twr([
      { date: '2023-01-01', value: 1000, flow: 0 },
      { date: '2023-07-01', value: 1100, flow: 0 },
      { date: '2024-01-01', value: 1210, flow: 0 },
    ]);
    const b = twr([
      { date: '2023-01-01', value: 1000, flow: 0 },
      { date: '2023-07-01', value: 101_100, flow: 100_000 },
      { date: '2024-01-01', value: 111_210, flow: 0 },
    ]);
    expect(a.cumulative).toBeCloseTo(0.21, 12);
    expect(b.cumulative).toBeCloseTo(0.21, 12);
  });

  it('annualizes only periods of at least a year', () => {
    const r = twr([
      { date: '2021-01-01', value: 100, flow: 0 },
      { date: '2023-01-01', value: 121, flow: 0 },
    ]);
    expect(r.annualized).toBeCloseTo(0.1, 12);
    expect(twr([{ date: '2021-01-01', value: 100, flow: 0 }, { date: '2021-06-01', value: 110, flow: 0 }]).annualized).toBeNull();
  });

  it('treats a start from zero as no return', () => {
    const r = twr([
      { date: '2023-01-01', value: 0, flow: 0 },
      { date: '2023-01-15', value: 500, flow: 500 },
      { date: '2023-02-01', value: 550, flow: 0 },
    ]);
    expect(r.cumulative).toBeCloseTo(0.1, 12);
  });
});

describe('rebalance', () => {
  const targets = { us_equity: 6000, bonds: 3000, cash: 1000 };

  it('sells overweight and buys underweight classes', () => {
    const lines = rebalance({ us_equity: 70_000, bonds: 20_000, cash: 10_000 }, targets);
    const t = Object.fromEntries(lines.map((l) => [l.assetClass, l.tradeMinor]));
    expect(t).toEqual({ us_equity: -10_000, bonds: 10_000, cash: 0 });
    expect(lines.reduce((s, l) => s + l.tradeMinor, 0)).toBe(0);
  });

  it('deploys only new cash in no-sell mode', () => {
    const lines = rebalance({ us_equity: 70_000, bonds: 20_000, cash: 10_000 }, targets, { newCash: 5_000, allowSell: false });
    const t = Object.fromEntries(lines.map((l) => [l.assetClass, l.tradeMinor]));
    expect(t.us_equity).toBe(0);
    expect(t.bonds + t.cash).toBe(5_000);
    expect(Math.min(...Object.values(t))).toBeGreaterThanOrEqual(0);
  });

  it('keeps the total exact when weights do not divide evenly', () => {
    const lines = rebalance({ a: 33_333, b: 33_333, c: 33_335 }, { a: 3333, b: 3333, c: 3334 }, { newCash: 1 });
    expect(lines.reduce((s, l) => s + l.tradeMinor, 0)).toBe(1);
  });

  it('rejects targets that do not add to 100%', () => {
    expect(() => rebalance({ a: 1 }, { a: 5000 })).toThrow();
  });
});

describe('forecast', () => {
  it('projects the mean monthly net forward', () => {
    const history = ['2024-01', '2024-02', '2024-03'].map((month) => ({ month, income: 5000_00, spending: 4000_00 }));
    const f = forecastCashFlow(history, 10_000_00, 3);
    expect(f.expectedNet).toBe(1000_00);
    expect(f.points.map((p) => p.month)).toEqual(['2024-04', '2024-05', '2024-06']);
    expect(f.points[2].balance).toBe(13_000_00);
    expect(f.points[2].low).toBe(f.points[2].high);
  });

  it('month arithmetic crosses years', () => {
    expect(addMonths('2024-11', 3)).toBe('2025-02');
    expect(addMonths('2024-01', -1)).toBe('2023-12');
  });
});
