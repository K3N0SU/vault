
export const CURRENCY_EXPONENT: Record<string, number> = {
  USD: 2,
  EUR: 2,
  GBP: 2,
  CHF: 2,
  CAD: 2,
  JPY: 0,
};

export const SUPPORTED_CURRENCIES = Object.keys(CURRENCY_EXPONENT);

export const SCALE_E8 = 100_000_000n;

export function exponentOf(currency: string): number {
  const e = CURRENCY_EXPONENT[currency];
  if (e === undefined) throw new Error(`Unsupported currency ${currency}`);
  return e;
}

export function mulDivRound(a: bigint, b: bigint, d: bigint): bigint {
  if (d <= 0n) throw new Error('divisor must be positive');
  const n = a * b;
  const neg = n < 0n;
  const abs = neg ? -n : n;
  let q = abs / d;
  const r = abs % d;
  const twice = r * 2n;
  if (twice > d || (twice === d && q % 2n === 1n)) q += 1n;
  return neg ? -q : q;
}

function toSafeNumber(v: bigint): number {
  if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error('Amount outside safe integer range');
  }
  return Number(v);
}

export function parseDecimal(
  input: string,
  scale: number,
  opts: { decimalSeparator?: '.' | ',' } = {},
): bigint {
  const decimalSeparator = opts.decimalSeparator ?? '.';
  let s = input.trim();
  if (s === '') throw new Error('Empty amount');
  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/[^\d.,+\-]/g, '');
  if (s.endsWith('-')) {
    negative = !negative;
    s = s.slice(0, -1);
  }
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  const thousands = decimalSeparator === '.' ? ',' : '.';
  s = s.split(thousands).join('');
  const parts = s.split(decimalSeparator);
  if (parts.length > 2) throw new Error(`Invalid amount "${input}"`);
  const [intPart, fracPart = ''] = parts;
  if (!/^\d*$/.test(intPart) || !/^\d*$/.test(fracPart) || (intPart === '' && fracPart === '')) {
    throw new Error(`Invalid amount "${input}"`);
  }
  if (fracPart.length > scale) {
    const extra = fracPart.slice(scale);
    if (/[1-9]/.test(extra)) throw new Error(`Too many decimal places in "${input}"`);
  }
  const frac = fracPart.slice(0, scale).padEnd(scale, '0');
  const value = BigInt((intPart || '0') + frac);
  return negative ? -value : value;
}

export function parseMoney(
  input: string,
  currency: string,
  opts: { decimalSeparator?: '.' | ',' } = {},
): number {
  return toSafeNumber(parseDecimal(input, exponentOf(currency), opts));
}

export function minorToDecimalString(minor: number | bigint, currency: string): string {
  return scaledToString(BigInt(minor), exponentOf(currency));
}

export function scaledToString(v: bigint, scale: number): string {
  const neg = v < 0n;
  const abs = (neg ? -v : v).toString().padStart(scale + 1, '0');
  const intPart = abs.slice(0, abs.length - scale);
  const frac = scale > 0 ? '.' + abs.slice(abs.length - scale) : '';
  return (neg ? '-' : '') + intPart + frac;
}

export function formatMoney(
  minor: number,
  currency: string,
  opts: { compact?: boolean; signed?: boolean } = {},
): string {
  const nf = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    notation: opts.compact ? 'compact' : 'standard',
    maximumFractionDigits: opts.compact ? 1 : exponentOf(currency),
    signDisplay: opts.signed ? 'exceptZero' : 'auto',
  });
  return nf.format(minorToDecimalString(minor, currency) as unknown as number);
}

export function marketValueMinor(quantityE8: number | bigint, priceE8: number | bigint, currency: string): number {
  const exp = 10n ** BigInt(exponentOf(currency));
  return toSafeNumber(mulDivRound(BigInt(quantityE8) * BigInt(priceE8), exp, SCALE_E8 * SCALE_E8));
}

export function convertMinor(
  minor: number,
  from: string,
  to: string,
  usdPerUnitE8: (currency: string) => bigint,
): number {
  if (from === to) return minor;
  const rf = usdPerUnitE8(from);
  const rt = usdPerUnitE8(to);
  const ef = 10n ** BigInt(exponentOf(from));
  const et = 10n ** BigInt(exponentOf(to));
  return toSafeNumber(mulDivRound(BigInt(minor) * rf, et, ef * rt));
}

export function allocateMinor(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) throw new Error('weights must sum to a positive number');
  const raw = weights.map((w) => (BigInt(total) * BigInt(w)) / BigInt(sum));
  let remainder = BigInt(total) - raw.reduce((a, b) => a + b, 0n);
  const out = raw.map(Number);
  const step = remainder >= 0n ? 1 : -1;
  for (let i = 0; remainder !== 0n; i = (i + 1) % out.length) {
    if (weights[i] > 0) {
      out[i] += step;
      remainder -= BigInt(step);
    }
  }
  return out;
}
