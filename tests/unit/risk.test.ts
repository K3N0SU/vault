import { describe, expect, it } from 'vitest';
import {
  annualizedReturn, annualizedVolatility, beta, correlation, correlationMatrix, maxDrawdown, mean, sharpe,
  simpleReturns, stdev, trackingError, growthIndex,
} from '../../src/shared/risk';

describe('risk statistics', () => {
  const r = [0.1, -0.05, 0.02, 0.03];

  it('computes mean and sample standard deviation', () => {
    expect(mean(r)).toBeCloseTo(0.025, 12);
    expect(stdev(r)).toBeCloseTo(Math.sqrt(0.0113 / 3), 12);
    expect(stdev(r)).toBeCloseTo(0.0613731, 6);
    expect(annualizedVolatility(r)).toBeCloseTo(0.0613731 * Math.sqrt(12), 5);
  });

  it('computes simple returns and a growth index', () => {
    expect(simpleReturns([100, 110, 99])).toEqual([0.10000000000000009, -0.09999999999999998]);
    expect(growthIndex([0.1, -0.1])[2]).toBeCloseTo(99, 10);
  });

  it('computes a Sharpe ratio against a risk-free rate', () => {
    expect(sharpe(r, 0)).toBeCloseTo(1.41107, 4);
    expect(sharpe(r, 0.04)).toBeLessThan(sharpe(r, 0));
  });

  it('finds the maximum drawdown with peak, trough and recovery dates', () => {
    const pts = [100, 120, 90, 95, 130, 100].map((value, i) => ({ date: `2024-0${i + 1}-01`, value }));
    const dd = maxDrawdown(pts);
    expect(dd.maxDrawdown).toBeCloseTo(0.25, 12);
    expect(dd.peakDate).toBe('2024-02-01');
    expect(dd.troughDate).toBe('2024-03-01');
    expect(dd.recoveryDate).toBe('2024-05-01');
    expect(maxDrawdown([1, 2, 3].map((value, i) => ({ date: `2024-0${i + 1}-01`, value }))).maxDrawdown).toBe(0);
  });

  it('computes Pearson correlation against a textbook example (r = 0.7746)', () => {
    expect(correlation([1, 2, 3, 4, 5], [2, 4, 5, 4, 5])).toBeCloseTo(0.7745966692, 9);
    expect(correlation([1, 2, 3], [3, 2, 1])).toBeCloseTo(-1, 12);
    const m = correlationMatrix([[1, 2, 3], [2, 4, 6.5], [3, 1, 2]]);
    expect(m[0][0]).toBe(1);
    expect(m[0][1]).toBeCloseTo(m[1][0], 12);
  });

  it('computes beta and tracking error', () => {
    const bench = [0.01, -0.02, 0.03, 0.005];
    const lever = bench.map((x) => 2 * x);
    expect(beta(lever, bench)).toBeCloseTo(2, 12);
    expect(trackingError(bench, bench)).toBe(0);
  });

  it('annualizes a monthly return series', () => {
    expect(annualizedReturn(Array(12).fill(0.01))).toBeCloseTo(Math.pow(1.01, 12) - 1, 12);
    expect(annualizedReturn(Array(24).fill(0.01))).toBeCloseTo(Math.pow(1.01, 12) - 1, 12);
  });
});
