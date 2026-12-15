import { formatMoney } from '../shared/money';

export const money = (minor: number, currency = 'USD') => formatMoney(minor, currency);
export const moneyCompact = (minor: number, currency = 'USD') => formatMoney(minor, currency, { compact: true });
export const moneySigned = (minor: number, currency = 'USD') => formatMoney(minor, currency, { signed: true });

export function pct(v: number | null | undefined, digits = 1, signed = false) {
  if (v == null || !Number.isFinite(v)) return '—';
  const s = (v * 100).toFixed(digits) + '%';
  return signed && v > 0 ? '+' + s : s;
}

export function signClass(v: number | null | undefined) {
  if (v == null || v === 0) return '';
  return v > 0 ? 'pos' : 'neg';
}

export function qty(e8: number, maxDecimals = 4) {
  const v = e8 / 1e8;
  return v.toLocaleString('en-US', { maximumFractionDigits: maxDecimals });
}

export function price(e8: number, currency = 'USD') {
  return (e8 / 1e8).toLocaleString('en-US', { style: 'currency', currency, maximumFractionDigits: 2 });
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function monthLabel(m: string, withYear = true) {
  const [y, mm] = m.split('-');
  return withYear ? `${MONTHS[Number(mm) - 1]} '${y.slice(2)}` : MONTHS[Number(mm) - 1];
}
export function dateLabel(d: string) {
  const [y, m, day] = d.split('-');
  return `${MONTHS[Number(m) - 1]} ${Number(day)}, ${y}`;
}
export function dateTime(ms: number) {
  return new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
}

export const ASSET_LABEL: Record<string, string> = {
  us_equity: 'US equity',
  intl_equity: 'International equity',
  bonds: 'Bonds',
  cash: 'Cash',
  crypto: 'Crypto',
  real_estate: 'Real estate',
};

export const ASSET_COLOR: Record<string, string> = {
  us_equity: 'var(--series-1)',
  intl_equity: 'var(--series-3)',
  bonds: 'var(--series-7)',
  cash: 'var(--series-4)',
  crypto: 'var(--series-2)',
  real_estate: 'var(--series-5)',
};

export const ACCOUNT_LABEL: Record<string, string> = {
  checking: 'Checking',
  savings: 'Savings',
  brokerage: 'Brokerage',
  retirement: 'Retirement',
  crypto: 'Crypto',
  real_estate: 'Real estate',
  credit_card: 'Credit card',
  loan: 'Loan',
};
