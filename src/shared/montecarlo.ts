
export interface PlanInput {
  startBalance: number;
  annualContribution: number;
  yearsToRetirement: number;
  yearsInRetirement: number;
  annualSpending: number;
  expectedReturn: number;
  volatility: number;
  inflation: number;
  paths: number;
  seed: number;
}

export interface PlanResult {
  years: { year: number; p10: number; p25: number; p50: number; p75: number; p90: number }[];
  successRate: number;
  medianAtRetirement: number;
  medianAtEnd: number;
}

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function lognormalParams(mean: number, sd: number) {
  const s2 = Math.log(1 + (sd * sd) / ((1 + mean) * (1 + mean)));
  return { mu: Math.log(1 + mean) - s2 / 2, sigma: Math.sqrt(s2) };
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function simulatePlan(input: PlanInput): PlanResult {
  const rand = mulberry32(input.seed);
  const normal = () => {
    const u = Math.max(rand(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
  };
  const { mu, sigma } = lognormalParams(input.expectedReturn, input.volatility);
  const horizon = input.yearsToRetirement + input.yearsInRetirement;
  const byYear: number[][] = Array.from({ length: horizon + 1 }, () => []);
  let successes = 0;

  for (let p = 0; p < input.paths; p++) {
    let bal = input.startBalance;
    let alive = true;
    byYear[0].push(bal);
    for (let y = 1; y <= horizon; y++) {
      const priceLevel = Math.pow(1 + input.inflation, y - 1);
      const retired = y > input.yearsToRetirement;
      if (retired) bal -= input.annualSpending * priceLevel;
      if (bal <= 0) {
        bal = 0;
        alive = false;
      }
      const growth = sigma === 0 ? Math.exp(mu) : Math.exp(mu + sigma * normal());
      bal *= growth;
      if (!retired) bal += input.annualContribution * priceLevel * (1 + input.inflation);
      byYear[y].push(bal / Math.pow(1 + input.inflation, y));
    }
    if (alive) successes++;
  }
  const years = byYear.map((vals, year) => {
    vals.sort((a, b) => a - b);
    const q = (x: number) => Math.round(percentile(vals, x));
    return { year, p10: q(0.1), p25: q(0.25), p50: q(0.5), p75: q(0.75), p90: q(0.9) };
  });
  return {
    years,
    successRate: successes / input.paths,
    medianAtRetirement: years[input.yearsToRetirement].p50,
    medianAtEnd: years[horizon].p50,
  };
}

export const CAPITAL_MARKET_ASSUMPTIONS: Record<string, { ret: number; vol: number }> = {
  us_equity: { ret: 0.07, vol: 0.16 },
  intl_equity: { ret: 0.065, vol: 0.17 },
  bonds: { ret: 0.04, vol: 0.06 },
  cash: { ret: 0.03, vol: 0.01 },
  crypto: { ret: 0.1, vol: 0.65 },
  real_estate: { ret: 0.05, vol: 0.12 },
};

const ORDER = ['us_equity', 'intl_equity', 'bonds', 'cash', 'crypto', 'real_estate'];
const CORR = [
  [1, 0.85, 0.1, 0, 0.35, 0.55],
  [0.85, 1, 0.15, 0, 0.3, 0.5],
  [0.1, 0.15, 1, 0.2, 0, 0.2],
  [0, 0, 0.2, 1, 0, 0],
  [0.35, 0.3, 0, 0, 1, 0.15],
  [0.55, 0.5, 0.2, 0, 0.15, 1],
];

export function portfolioAssumptions(weights: Record<string, number>) {
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  const w = ORDER.map((c) => (total > 0 ? (weights[c] ?? 0) / total : 0));
  const ret = w.reduce((s, wi, i) => s + wi * CAPITAL_MARKET_ASSUMPTIONS[ORDER[i]].ret, 0);
  let variance = 0;
  for (let i = 0; i < ORDER.length; i++)
    for (let j = 0; j < ORDER.length; j++)
      variance += w[i] * w[j] * CORR[i][j] * CAPITAL_MARKET_ASSUMPTIONS[ORDER[i]].vol * CAPITAL_MARKET_ASSUMPTIONS[ORDER[j]].vol;
  return { expectedReturn: ret, volatility: Math.sqrt(variance) };
}
