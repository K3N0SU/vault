
export function simpleReturns(values: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < values.length; i++) if (values[i - 1] !== 0) out.push(values[i] / values[i - 1] - 1);
  return out;
}

export function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
}

export function stdev(xs: number[]): number {
  if (xs.length < 2) return NaN;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
}

export function annualizedVolatility(periodReturns: number[], periodsPerYear = 12): number {
  return stdev(periodReturns) * Math.sqrt(periodsPerYear);
}

export function sharpe(periodReturns: number[], riskFreeAnnual: number, periodsPerYear = 12): number {
  const rf = Math.pow(1 + riskFreeAnnual, 1 / periodsPerYear) - 1;
  const excess = periodReturns.map((r) => r - rf);
  return (mean(excess) / stdev(excess)) * Math.sqrt(periodsPerYear);
}

export function growthIndex(periodReturns: number[], base = 100): number[] {
  const out = [base];
  for (const r of periodReturns) out.push(out[out.length - 1] * (1 + r));
  return out;
}

export function maxDrawdown(points: { date: string; value: number }[]) {
  let peak = points[0];
  let worst = 0;
  let peakDate = points[0]?.date ?? null;
  let troughDate: string | null = null;
  let candidatePeak = peak;
  for (const p of points) {
    if (p.value > candidatePeak.value) candidatePeak = p;
    const dd = candidatePeak.value > 0 ? 1 - p.value / candidatePeak.value : 0;
    if (dd > worst) {
      worst = dd;
      peak = candidatePeak;
      peakDate = candidatePeak.date;
      troughDate = p.date;
    }
  }
  let recoveryDate: string | null = null;
  if (troughDate) {
    const after = points.filter((p) => p.date > troughDate!);
    recoveryDate = after.find((p) => p.value >= peak.value)?.date ?? null;
  }
  return { maxDrawdown: worst, peakDate: worst > 0 ? peakDate : null, troughDate, recoveryDate };
}

export function covariance(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length < 2) return NaN;
  const ma = mean(a);
  const mb = mean(b);
  return a.reduce((s, x, i) => s + (x - ma) * (b[i] - mb), 0) / (a.length - 1);
}

export function correlation(a: number[], b: number[]): number {
  return covariance(a, b) / (stdev(a) * stdev(b));
}

export function correlationMatrix(series: number[][]): number[][] {
  return series.map((a, i) => series.map((b, j) => (i === j ? 1 : correlation(a, b))));
}

export function beta(asset: number[], benchmark: number[]): number {
  return covariance(asset, benchmark) / covariance(benchmark, benchmark);
}

export function trackingError(asset: number[], benchmark: number[], periodsPerYear = 12): number {
  return stdev(asset.map((r, i) => r - benchmark[i])) * Math.sqrt(periodsPerYear);
}

export function annualizedReturn(periodReturns: number[], periodsPerYear = 12): number {
  const g = periodReturns.reduce((acc, r) => acc * (1 + r), 1);
  return Math.pow(g, periodsPerYear / periodReturns.length) - 1;
}
