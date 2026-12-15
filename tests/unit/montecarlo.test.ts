import { describe, expect, it } from 'vitest';
import { lognormalParams, percentile, portfolioAssumptions, simulatePlan, type PlanInput } from '../../src/shared/montecarlo';

const base: PlanInput = {
  startBalance: 100_000_00,
  annualContribution: 10_000_00,
  yearsToRetirement: 20,
  yearsInRetirement: 30,
  annualSpending: 40_000_00,
  expectedReturn: 0.06,
  volatility: 0,
  inflation: 0,
  paths: 50,
  seed: 1,
};

describe('Monte Carlo plan', () => {
  it('reduces to the closed-form future value when volatility is zero', () => {
    const r = 0.06;
    const n = 20;
    const fv = 100_000_00 * Math.pow(1 + r, n) + (10_000_00 * (Math.pow(1 + r, n) - 1)) / r;
    const res = simulatePlan(base);
    expect(res.medianAtRetirement).toBeCloseTo(fv, -1);
    expect(res.years[n].p10).toBe(res.years[n].p90);
  });

  it('reports success 1 when spending is covered and 0 when it cannot be', () => {
    expect(simulatePlan({ ...base, annualSpending: 1_000_00 }).successRate).toBe(1);
    expect(simulatePlan({ ...base, annualSpending: 1_000_000_00 }).successRate).toBe(0);
  });

  it('is deterministic for a seed and keeps percentiles ordered', () => {
    const a = simulatePlan({ ...base, volatility: 0.15, paths: 500, seed: 7 });
    const b = simulatePlan({ ...base, volatility: 0.15, paths: 500, seed: 7 });
    expect(a).toEqual(b);
    for (const y of a.years) expect(y.p10 <= y.p25 && y.p25 <= y.p50 && y.p50 <= y.p75 && y.p75 <= y.p90).toBe(true);
  });

  it('matches the lognormal median for a lump sum', () => {
    const { mu } = lognormalParams(0.07, 0.18);
    const res = simulatePlan({ ...base, annualContribution: 0, annualSpending: 0, expectedReturn: 0.07, volatility: 0.18, paths: 20_000, yearsToRetirement: 10, yearsInRetirement: 0, seed: 3 });
    const expected = 100_000_00 * Math.exp(10 * mu);
    expect(Math.abs(res.medianAtRetirement / expected - 1)).toBeLessThan(0.02);
  });

  it('lognormal parameters reproduce the arithmetic mean and deviation', () => {
    const { mu, sigma } = lognormalParams(0.07, 0.18);
    const m = Math.exp(mu + sigma ** 2 / 2);
    const sd = Math.sqrt((Math.exp(sigma ** 2) - 1) * Math.exp(2 * mu + sigma ** 2));
    expect(m).toBeCloseTo(1.07, 12);
    expect(sd).toBeCloseTo(0.18, 12);
  });

  it('deflates results to today\'s money', () => {
    const res = simulatePlan({ ...base, expectedReturn: 0.03, inflation: 0.03, annualContribution: 0, annualSpending: 0, yearsInRetirement: 0 });
    expect(res.medianAtRetirement).toBeCloseTo(100_000_00, -1);
  });

  it('interpolates percentiles and blends assumptions', () => {
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2.5);
    const all = portfolioAssumptions({ bonds: 1 });
    expect(all.expectedReturn).toBeCloseTo(0.04, 12);
    expect(all.volatility).toBeCloseTo(0.06, 12);
    const mix = portfolioAssumptions({ us_equity: 60, bonds: 40 });
    expect(mix.expectedReturn).toBeCloseTo(0.058, 12);
    expect(mix.volatility).toBeCloseTo(Math.sqrt(0.009216 + 0.000576 + 0.0004608), 12);
  });
});
