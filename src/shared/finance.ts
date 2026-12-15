
const DAY_MS = 86_400_000;

export function dayNumber(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
}

export interface CashFlow {
  date: string;
  amount: number;
}

export function xirr(flows: CashFlow[], guess = 0.1): number | null {
  const fs = flows.filter((f) => f.amount !== 0);
  if (fs.length < 2) return null;
  if (!fs.some((f) => f.amount > 0) || !fs.some((f) => f.amount < 0)) return null;
  const d0 = Math.min(...fs.map((f) => dayNumber(f.date)));
  const pts = fs.map((f) => ({ t: (dayNumber(f.date) - d0) / 365, a: f.amount }));

  const npv = (r: number) => pts.reduce((s, p) => s + p.a / Math.pow(1 + r, p.t), 0);
  const dnpv = (r: number) => pts.reduce((s, p) => s - (p.t * p.a) / Math.pow(1 + r, p.t + 1), 0);

  let r = guess;
  for (let i = 0; i < 100; i++) {
    const f = npv(r);
    const df = dnpv(r);
    if (!Number.isFinite(f) || !Number.isFinite(df) || df === 0) break;
    const next = r - f / df;
    if (next <= -1) break;
    if (Math.abs(next - r) < 1e-12) return next;
    r = next;
  }

  let lo = -0.999999;
  let hi = 1;
  let flo = npv(lo);
  let fhi = npv(hi);
  while (flo * fhi > 0 && hi < 1e6) {
    hi *= 2;
    fhi = npv(hi);
  }
  if (flo * fhi > 0) return null;
  for (let i = 0; i < 300; i++) {
    const mid = (lo + hi) / 2;
    const fm = npv(mid);
    if (Math.abs(fm) < 1e-9 || hi - lo < 1e-13) return mid;
    if (flo * fm < 0) {
      hi = mid;
      fhi = fm;
    } else {
      lo = mid;
      flo = fm;
    }
  }
  return (lo + hi) / 2;
}

export interface Valuation {
  date: string;
  value: number;
  flow: number;
}

export interface TwrResult {
  cumulative: number;
  annualized: number | null;
  periods: { date: string; ret: number }[];
}

export function twr(series: Valuation[]): TwrResult {
  const pts = [...series].sort((a, b) => dayNumber(a.date) - dayNumber(b.date));
  let growth = 1;
  const periods: { date: string; ret: number }[] = [];
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1].value;
    if (prev <= 0) {
      periods.push({ date: pts[i].date, ret: 0 });
      continue;
    }
    const r = (pts[i].value - pts[i].flow) / prev - 1;
    growth *= 1 + r;
    periods.push({ date: pts[i].date, ret: r });
  }
  const cumulative = growth - 1;
  let annualized: number | null = null;
  if (pts.length >= 2) {
    const days = dayNumber(pts[pts.length - 1].date) - dayNumber(pts[0].date);
    if (days >= 365 && growth > 0) annualized = Math.pow(growth, 365 / days) - 1;
  }
  return { cumulative, annualized, periods };
}

export interface RebalanceLine {
  assetClass: string;
  currentMinor: number;
  currentWeight: number;
  targetWeight: number;
  targetMinor: number;
  tradeMinor: number;
}

export function rebalance(
  current: Record<string, number>,
  targetsBp: Record<string, number>,
  opts: { newCash?: number; allowSell?: boolean } = {},
): RebalanceLine[] {
  const newCash = opts.newCash ?? 0;
  const allowSell = opts.allowSell ?? true;
  const classes = Array.from(new Set([...Object.keys(current), ...Object.keys(targetsBp)])).sort();
  const totalBp = Object.values(targetsBp).reduce((a, b) => a + b, 0);
  if (totalBp !== 10_000) throw new Error('Target weights must sum to 100%');
  const currentTotal = classes.reduce((s, c) => s + (current[c] ?? 0), 0);
  const total = currentTotal + newCash;

  const targetMinor = (c: string) => Math.round((total * (targetsBp[c] ?? 0)) / 10_000);
  let trades: Record<string, number> = {};

  if (allowSell) {
    for (const c of classes) trades[c] = targetMinor(c) - (current[c] ?? 0);
  } else {
    const shortfalls = classes.map((c) => Math.max(0, targetMinor(c) - (current[c] ?? 0)));
    const totalShort = shortfalls.reduce((a, b) => a + b, 0);
    trades = Object.fromEntries(classes.map((c) => [c, 0]));
    if (newCash > 0 && totalShort > 0) {
      const budget = Math.min(newCash, totalShort);
      classes.forEach((c, i) => {
        trades[c] = Math.floor((budget * shortfalls[i]) / totalShort);
      });
      const spent = Object.values(trades).reduce((a, b) => a + b, 0);
      const idx = shortfalls.indexOf(Math.max(...shortfalls));
      trades[classes[idx]] += newCash - spent;
    } else if (newCash > 0) {
      const idx = classes.map((c) => targetsBp[c] ?? 0).indexOf(Math.max(...classes.map((c) => targetsBp[c] ?? 0)));
      trades[classes[idx]] = newCash;
    }
  }

  const drift = newCash - Object.values(trades).reduce((a, b) => a + b, 0);
  if (drift !== 0) {
    const largest = classes.reduce((a, c) => ((targetsBp[c] ?? 0) > (targetsBp[a] ?? 0) ? c : a), classes[0]);
    trades[largest] += drift;
  }

  return classes.map((c) => ({
    assetClass: c,
    currentMinor: current[c] ?? 0,
    currentWeight: currentTotal > 0 ? (current[c] ?? 0) / currentTotal : 0,
    targetWeight: (targetsBp[c] ?? 0) / 10_000,
    targetMinor: targetMinor(c),
    tradeMinor: trades[c],
  }));
}

export interface MonthFlow {
  month: string;
  income: number;
  spending: number;
}

export interface ForecastPoint {
  month: string;
  balance: number;
  low: number;
  high: number;
}

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
}

export function forecastCashFlow(
  history: MonthFlow[],
  startBalance: number,
  months: number,
  lookback = 6,
): { expectedNet: number; points: ForecastPoint[] } {
  const recent = history.slice(-lookback);
  if (recent.length === 0) return { expectedNet: 0, points: [] };
  const nets = recent.map((h) => h.income - h.spending);
  const mean = nets.reduce((a, b) => a + b, 0) / nets.length;
  const variance = nets.length > 1 ? nets.reduce((s, n) => s + (n - mean) ** 2, 0) / (nets.length - 1) : 0;
  const sd = Math.sqrt(variance);
  const last = recent[recent.length - 1].month;
  const points: ForecastPoint[] = [];
  for (let i = 1; i <= months; i++) {
    const balance = Math.round(startBalance + mean * i);
    const band = Math.round(sd * Math.sqrt(i));
    points.push({ month: addMonths(last, i), balance, low: balance - band, high: balance + band });
  }
  return { expectedNet: Math.round(mean), points };
}
