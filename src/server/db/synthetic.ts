
import { randomUUID } from 'node:crypto';
import type { DB } from './client';
import {
  accounts,
  advisorGrants,
  fxRates,
  institutions,
  budgets,
  securities,
  securityPrices,
  targetAllocations,
  transactions,
  users,
  valuations,
  type AccountType,
  type Role,
  type TxnKind,
} from './schema';
import type { FieldCrypto } from '../lib/keyring';
import { hashPassword } from '../lib/passwords';
import { rebuildUser, monthEnds } from '../lib/snapshots';
import { marketValueMinor } from '../../shared/money';

export { DEMO_PASSWORD, DEMO_USERS } from './demo';
import { DEMO_PASSWORD, DEMO_USERS } from './demo';

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Txn {
  accountId: string;
  date: string;
  amountMinor: number;
  description: string;
  category: string | null;
  kind: TxnKind;
  securityId?: string;
  quantityE8?: number;
}

const cents = (major: number) => Math.round(major * 100);
const iso = (y: number, m: number, d: number) =>
  `${y}-${String(m).padStart(2, '0')}-${String(Math.min(d, daysIn(y, m))).padStart(2, '0')}`;
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export async function seedDemo(db: DB, opts: { crypto: FieldCrypto; now: number; start?: string }) {
  const rand = mulberry32(8);
  const between = (lo: number, hi: number) => lo + (hi - lo) * rand();
  const normal = () => {
    const u = Math.max(rand(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
  };
  const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];

  const today = new Date(opts.now).toISOString().slice(0, 10);
  const start = opts.start ?? '2023-01-01';
  const hash = await hashPassword(DEMO_PASSWORD);

  const mkUser = (email: string, displayName: string, role: Role) => {
    const id = randomUUID();
    db.insert(users)
      .values({ id, email, displayName, role, passwordHash: hash, createdAt: opts.now, passwordChangedAt: opts.now })
      .run();
    return id;
  };
  const ownerId = mkUser(DEMO_USERS.owner, 'Jordan Ellis', 'owner');
  const advisorId = mkUser(DEMO_USERS.advisor, 'Priya Raman', 'advisor');
  mkUser(DEMO_USERS.admin, 'Site Admin', 'admin');
  const otherId = mkUser(DEMO_USERS.other, 'Sam Okafor', 'owner');
  db.insert(advisorGrants).values({ ownerId, advisorId, createdAt: opts.now }).run();

  const secDefs = [
    { symbol: 'USTM', name: 'US Total Market Index Fund', assetClass: 'us_equity', p0: 190, mu: 0.1, sigma: 0.15 },
    { symbol: 'INTL', name: 'International Developed Index Fund', assetClass: 'intl_equity', p0: 48, mu: 0.06, sigma: 0.14 },
    { symbol: 'AGGB', name: 'Aggregate Bond Index Fund', assetClass: 'bonds', p0: 96, mu: 0.015, sigma: 0.05 },
    { symbol: 'BTC', name: 'Bitcoin', assetClass: 'crypto', p0: 16_550, mu: 0.45, sigma: 0.6 },
    { symbol: 'ETH', name: 'Ether', assetClass: 'crypto', p0: 1_200, mu: 0.25, sigma: 0.7 },
  ] as const;
  const [sy, sm] = start.split('-').map(Number);
  const priceStart = iso(sm === 1 ? sy - 1 : sy, sm === 1 ? 12 : sm - 1, 31);
  const priceDates = [priceStart, ...monthEnds(start, today)];
  const priceOf = new Map<string, Map<string, number>>();
  const sec: Record<string, string> = {};
  for (const s of secDefs) {
    const id = randomUUID();
    sec[s.symbol] = id;
    db.insert(securities).values({ id, symbol: s.symbol, name: s.name, assetClass: s.assetClass, currency: 'USD' }).run();
    let p = s.p0;
    const series = new Map<string, number>();
    const rows = priceDates.map((date, i) => {
      if (i > 0) p *= Math.exp((s.mu - (s.sigma * s.sigma) / 2) / 12 + (s.sigma / Math.sqrt(12)) * normal());
      const priceE8 = cents(p) * 1_000_000;
      series.set(date, priceE8);
      return { securityId: id, date, priceE8 };
    });
    priceOf.set(id, series);
    db.insert(securityPrices).values(rows).run();
  }
  {
    const id = randomUUID();
    db.insert(securities).values({ id, symbol: 'BM6040', name: 'Synthetic 60/40 benchmark', assetClass: 'us_equity', currency: 'USD', isBenchmark: true }).run();
    const eqP = priceOf.get(sec.USTM)!;
    const bd = priceOf.get(sec.AGGB)!;
    let level = 100;
    const rows = priceDates.map((date, i) => {
      if (i > 0) {
        const prev = priceDates[i - 1];
        level *= 1 + 0.6 * (eqP.get(date)! / eqP.get(prev)! - 1) + 0.4 * (bd.get(date)! / bd.get(prev)! - 1);
      }
      return { securityId: id, date, priceE8: Math.round(level * 1e8) };
    });
    db.insert(securityPrices).values(rows).run();
  }
  const priceAt = (securityId: string, date: string) => {
    let best = 0;
    for (const [d, p] of priceOf.get(securityId)!) if (d <= date) best = p;
    return best;
  };

  let eur = 1.07;
  db.insert(fxRates)
    .values(
      priceDates.map((date, i) => {
        if (i > 0) eur = Math.min(1.2, Math.max(1.0, eur + 0.015 * normal()));
        return { currency: 'EUR', date, usdPerUnitE8: Math.round(eur * 10_000) * 10_000 };
      }),
    )
    .run();

  const inst = (userId: string, name: string) => {
    const id = randomUUID();
    db.insert(institutions).values({ id, userId, name, createdAt: opts.now }).run();
    return id;
  };
  const northwind = inst(ownerId, 'Northwind Bank');
  const harbor = inst(ownerId, 'Harbor Credit Union');
  const rhein = inst(ownerId, 'Rheinland Sparkasse (fictional)');
  const meridian = inst(ownerId, 'Meridian Brokerage');
  const keystone = inst(ownerId, 'Keystone Retirement Services');
  const lattice = inst(ownerId, 'Lattice Exchange');
  const homeLender = inst(ownerId, 'Cedar Home Lending');

  const accountNumber = () => Array.from({ length: 12 }, () => Math.floor(rand() * 10)).join('');
  const mkAccount = (
    userId: string,
    institutionId: string | null,
    name: string,
    type: AccountType,
    currency: string,
    openingMajor: number,
    withNumber = true,
  ) => {
    const id = randomUUID();
    const number = withNumber ? accountNumber() : null;
    db.insert(accounts)
      .values({
        id,
        userId,
        institutionId,
        name,
        type,
        currency,
        numberEnc: number ? opts.crypto.encrypt(userId, 'acct', number) : null,
        numberLast4: number ? number.slice(-4) : null,
        openingBalanceMinor: cents(openingMajor),
        openedOn: start,
        createdAt: opts.now,
      })
      .run();
    return id;
  };
  const checking = mkAccount(ownerId, northwind, 'Everyday Checking', 'checking', 'USD', 6_200);
  const savings = mkAccount(ownerId, northwind, 'High-Yield Savings', 'savings', 'USD', 18_000);
  const euro = mkAccount(ownerId, rhein, 'Euro Savings', 'savings', 'EUR', 4_000);
  const card = mkAccount(ownerId, harbor, 'Copperline Rewards Card', 'credit_card', 'USD', 0);
  const brokerage = mkAccount(ownerId, meridian, 'Taxable Brokerage', 'brokerage', 'USD', 25_000);
  const retirement = mkAccount(ownerId, keystone, 'Workplace 401(k)', 'retirement', 'USD', 64_000);
  const crypto = mkAccount(ownerId, lattice, 'Crypto Wallet', 'crypto', 'USD', 3_000);
  const home = mkAccount(ownerId, null, 'Home (estimated value)', 'real_estate', 'USD', 0, false);
  const mortgage = mkAccount(ownerId, homeLender, 'Mortgage', 'loan', 'USD', -372_000);
  const auto = mkAccount(ownerId, harbor, 'Auto Loan', 'loan', 'USD', -18_500);

  const txns: Txn[] = [];
  const add = (t: Txn) => {
    if (t.date <= today) txns.push(t);
  };

  const cashIn = new Map<string, number>([
    [brokerage, cents(25_000)],
    [retirement, cents(64_000)],
    [crypto, cents(3_000)],
  ]);
  const qtyHeld = new Map<string, bigint>();
  const buy = (accountId: string, symbol: string, allocMinor: number, date: string, qtyStepE8: bigint) => {
    const sid = sec[symbol];
    const price = BigInt(priceAt(sid, date));
    let qty = (BigInt(allocMinor) * 100_000_000_000_000n) / price;
    qty -= qty % qtyStepE8;
    if (qty <= 0n) return;
    const cost = marketValueMinor(qty, price, 'USD');
    add({ accountId, date, amountMinor: -cost, description: `Buy ${symbol}`, category: null, kind: 'buy', securityId: sid, quantityE8: Number(qty) });
    cashIn.set(accountId, (cashIn.get(accountId) ?? 0) - cost);
    qtyHeld.set(`${accountId}:${sid}`, (qtyHeld.get(`${accountId}:${sid}`) ?? 0n) + qty);
  };
  const sell = (accountId: string, symbol: string, fraction: number, date: string) => {
    const sid = sec[symbol];
    const held = qtyHeld.get(`${accountId}:${sid}`) ?? 0n;
    let qty = (held * BigInt(Math.round(fraction * 10_000))) / 10_000n;
    qty -= qty % 10_000n;
    if (qty <= 0n) return 0;
    const proceeds = marketValueMinor(qty, BigInt(priceAt(sid, date)), 'USD');
    add({ accountId, date, amountMinor: proceeds, description: `Sell ${symbol}`, category: null, kind: 'sell', securityId: sid, quantityE8: -Number(qty) });
    cashIn.set(accountId, (cashIn.get(accountId) ?? 0) + proceeds);
    qtyHeld.set(`${accountId}:${sid}`, held - qty);
    return proceeds;
  };
  const invest = (accountId: string, date: string, split: [string, number][], step: bigint) => {
    const available = cashIn.get(accountId) ?? 0;
    for (const [sym, w] of split) buy(accountId, sym, Math.floor(available * w), date, step);
  };
  const FUND_STEP = 10_000n;
  const COIN_STEP = 1n;

  const amortizing = (principal: number, annualRate: number, months: number) => {
    const r = annualRate / 12;
    return { balance: cents(principal), rate: r, payment: cents((principal * r) / (1 - Math.pow(1 + r, -months))) };
  };
  const mort = amortizing(372_000, 0.061, 360);
  const car = amortizing(18_500, 0.054, 48);

  const [ty, tm] = today.split('-').map(Number);
  let cardBalance = 0;
  let savingsBal = cents(18_000);
  let euroBal = cents(4_000);
  let homeValue = 465_000;
  let first = true;

  for (let y = sy, m = sm; y < ty || (y === ty && m <= tm); m === 12 ? (y++, (m = 1)) : m++) {
    const yearIdx = y - sy;
    const d = (day: number) => iso(y, m, day);
    const raise = Math.pow(1.04, yearIdx);

    for (const day of [1, 15]) {
      add({ accountId: checking, date: d(day), amountMinor: cents(3_425 * raise), description: 'Acme Logistics Payroll', category: 'Salary', kind: 'income' });
    }

    if (mort.balance > 0) {
      const interest = Math.round(mort.balance * mort.rate);
      const pay = Math.min(mort.payment, mort.balance + interest);
      add({ accountId: checking, date: d(1), amountMinor: -pay, description: 'Cedar Home Lending payment', category: 'Transfer', kind: 'payment' });
      add({ accountId: mortgage, date: d(1), amountMinor: -interest, description: 'Interest charged', category: 'Mortgage interest', kind: 'interest' });
      add({ accountId: mortgage, date: d(1), amountMinor: pay, description: 'Payment received', category: 'Transfer', kind: 'payment' });
      mort.balance += interest - pay;
    }
    if (car.balance > 0) {
      const interest = Math.round(car.balance * car.rate);
      let pay = Math.min(car.payment, car.balance + interest);
      if (car.balance + interest - pay < 100) pay = car.balance + interest;
      add({ accountId: checking, date: d(5), amountMinor: -pay, description: 'Harbor Credit Union auto loan', category: 'Transfer', kind: 'payment' });
      add({ accountId: auto, date: d(5), amountMinor: -interest, description: 'Interest charged', category: 'Auto loan interest', kind: 'interest' });
      add({ accountId: auto, date: d(5), amountMinor: pay, description: 'Payment received', category: 'Transfer', kind: 'payment' });
      car.balance += interest - pay;
    }

    const winter = [12, 1, 2].includes(m);
    const summer = [7, 8].includes(m);
    add({ accountId: checking, date: d(8), amountMinor: -cents(between(winter ? 150 : summer ? 170 : 90, winter ? 210 : summer ? 230 : 130)), description: 'City Power & Light', category: 'Utilities', kind: 'expense' });
    if (m % 3 === 0) add({ accountId: checking, date: d(10), amountMinor: -cents(between(62, 94)), description: 'Riverside Water Utility', category: 'Utilities', kind: 'expense' });
    add({ accountId: checking, date: d(12), amountMinor: -7499, description: 'Fiberline Internet', category: 'Utilities', kind: 'expense' });
    add({ accountId: checking, date: d(18), amountMinor: -6500, description: 'Northstar Mobile', category: 'Utilities', kind: 'expense' });
    add({ accountId: checking, date: d(22), amountMinor: -cents(142.5 * Math.pow(1.06, yearIdx)), description: 'Shield Mutual Insurance', category: 'Insurance', kind: 'expense' });

    add({ accountId: checking, date: d(2), amountMinor: -80_000, description: 'Transfer to High-Yield Savings', category: 'Transfer', kind: 'transfer' });
    add({ accountId: savings, date: d(2), amountMinor: 80_000, description: 'Transfer from Everyday Checking', category: 'Transfer', kind: 'transfer' });
    savingsBal += 80_000;
    const apy = y === 2023 ? 0.039 : y === 2024 ? 0.042 : 0.036;
    const sInt = Math.round((savingsBal * apy) / 12);
    add({ accountId: savings, date: d(31), amountMinor: sInt, description: 'Interest paid', category: 'Interest', kind: 'interest' });
    savingsBal += sInt;
    const eInt = Math.round((euroBal * 0.02) / 12);
    add({ accountId: euro, date: d(31), amountMinor: eInt, description: 'Zinsgutschrift (interest)', category: 'Interest', kind: 'interest' });
    euroBal += eInt;

    if (first) {
      invest(brokerage, d(3), [['USTM', 0.6], ['INTL', 0.25], ['AGGB', 0.15]], FUND_STEP);
      invest(retirement, d(3), [['USTM', 0.55], ['INTL', 0.3], ['AGGB', 0.15]], FUND_STEP);
      invest(crypto, d(5), [['BTC', 0.7], ['ETH', 0.3]], COIN_STEP);
    }
    add({ accountId: checking, date: d(3), amountMinor: -100_000, description: 'Transfer to Meridian Brokerage', category: 'Transfer', kind: 'transfer' });
    add({ accountId: brokerage, date: d(3), amountMinor: 100_000, description: 'Deposit from checking', category: 'Contribution', kind: 'contribution' });
    cashIn.set(brokerage, cashIn.get(brokerage)! + 100_000);
    invest(brokerage, d(3), [['USTM', 0.6], ['INTL', 0.25], ['AGGB', 0.15]], FUND_STEP);

    add({ accountId: checking, date: d(3), amountMinor: -20_000, description: 'Transfer to Lattice Exchange', category: 'Transfer', kind: 'transfer' });
    add({ accountId: crypto, date: d(3), amountMinor: 20_000, description: 'Deposit from checking', category: 'Contribution', kind: 'contribution' });
    cashIn.set(crypto, cashIn.get(crypto)! + 20_000);
    invest(crypto, d(3), [['BTC', 0.7], ['ETH', 0.3]], COIN_STEP);

    const k401 = cents(1_140 * raise);
    add({ accountId: retirement, date: d(15), amountMinor: k401, description: 'Payroll contribution incl. employer match', category: 'Contribution', kind: 'contribution' });
    cashIn.set(retirement, cashIn.get(retirement)! + k401);
    invest(retirement, d(15), [['USTM', 0.55], ['INTL', 0.3], ['AGGB', 0.15]], FUND_STEP);

    for (const acc of [brokerage, retirement]) {
      const divs: [string, number][] = [['AGGB', 0.0028]];
      if (m % 3 === 0) divs.push(['USTM', 0.0035], ['INTL', 0.007]);
      for (const [sym, yld] of divs) {
        const sid = sec[sym];
        const q = qtyHeld.get(`${acc}:${sid}`) ?? 0n;
        const value = marketValueMinor(q, BigInt(priceAt(sid, d(24))), 'USD');
        const amt = Math.round(value * yld);
        if (amt > 0 && d(24) <= today) {
          add({ accountId: acc, date: d(24), amountMinor: amt, description: `Dividend ${sym}`, category: 'Dividends', kind: 'dividend', securityId: sid });
          cashIn.set(acc, cashIn.get(acc)! + amt);
        }
      }
    }
    if (y === 2025 && m === 3) {
      sell(brokerage, 'USTM', 0.12, d(20));
      invest(brokerage, d(20), [['INTL', 0.6], ['AGGB', 0.4]], FUND_STEP);
    }

    const spend = (day: number, lo: number, hi: number, names: string[], category: string) => {
      const date = d(day);
      const amt = cents(between(lo, hi));
      add({ accountId: card, date, amountMinor: -amt, description: pick(names), category, kind: 'expense' });
      if (date <= today && day < 20) cardBalance += amt;
      return { date, amt };
    };
    const lateCharges: number[] = [];
    const record = (r: { date: string; amt: number }, day: number) => {
      if (day >= 20 && r.date <= today) lateCharges.push(r.amt);
    };
    for (const day of [4, 11, 18, 25]) record(spend(day, 70, 165, ['Fresh Market Grocery', 'Greenleaf Food Co-op'], 'Groceries'), day);
    for (let i = 0; i < 6; i++) {
      const day = 1 + Math.floor(rand() * 27);
      record(spend(day, 18, 85, ['Corner Bistro', 'Saffron Kitchen', 'Blue Door Cafe', 'Pizzeria Nove'], 'Dining'), day);
    }
    for (const day of [6, 13, 20, 27]) record(spend(day, 35, 68, ['Quickfill Fuel', 'Quickfill Fuel', 'Metro Transit'], 'Transport'), day);
    for (let i = 0; i < 3; i++) {
      const day = 1 + Math.floor(rand() * 27);
      record(spend(day, 20, 210, ['Hollow Oak Books', 'Parcel Depot Online', 'Ridge Outfitters', 'Homeward Hardware'], 'Shopping'), day);
    }
    record(spend(9, 15.99, 15.99, ['StreamBox'], 'Subscriptions'), 9);
    record(spend(14, 10.99, 10.99, ['Tuneful Music'], 'Subscriptions'), 14);
    if (rand() < 0.35) {
      const day = 1 + Math.floor(rand() * 27);
      record(spend(day, 12, 70, ['Oakview Pharmacy', 'Lakeside Dental Clinic'], 'Health'), day);
    }
    if (m === 6 || m === 11) {
      record(spend(7, 380, 880, ['Skyway Airlines'], 'Travel'), 7);
      record(spend(16, 300, 720, ['Harborview Hotel'], 'Travel'), 16);
    }
    if (m === 12) for (const day of [5, 12, 19]) record(spend(day, 120, 420, ['Hollow Oak Books', 'Ridge Outfitters'], 'Gifts'), day);

    if (cardBalance > 0 && d(21) <= today) {
      add({ accountId: checking, date: d(21), amountMinor: -cardBalance, description: 'Copperline Card payment', category: 'Transfer', kind: 'payment' });
      add({ accountId: card, date: d(21), amountMinor: cardBalance, description: 'Payment - thank you', category: 'Transfer', kind: 'payment' });
      cardBalance = 0;
    }
    cardBalance += lateCharges.reduce((a, b) => a + b, 0);

    homeValue *= 1 + 0.003 + 0.004 * normal();
    const vDate = d(31) <= today ? d(31) : today;
    db.insert(valuations).values({ accountId: home, date: vDate, valueMinor: cents(Math.round(homeValue / 100) * 100) }).run();
    if (first) db.insert(valuations).values({ accountId: home, date: start, valueMinor: cents(465_000) }).run();
    first = false;
  }

  {
    const back = (n: number) => new Date(opts.now - n * 86_400_000).toISOString().slice(0, 10);
    add({ accountId: card, date: back(4), amountMinor: -4_786, description: 'Corner Bistro', category: 'Dining', kind: 'expense' });
    add({ accountId: card, date: back(4), amountMinor: -4_786, description: 'Corner Bistro', category: 'Dining', kind: 'expense' });
    add({ accountId: card, date: back(6), amountMinor: -14_388, description: 'StreamBox', category: 'Subscriptions', kind: 'expense' });
  }

  const samBank = inst(otherId, 'Northwind Bank');
  const samChecking = mkAccount(otherId, samBank, 'Checking', 'checking', 'USD', 2_500);
  for (let i = 0; i < 6; i++) {
    add({ accountId: samChecking, date: iso(ty, Math.max(1, tm - 5 + i), 1), amountMinor: 280_000, description: 'Payroll', category: 'Salary', kind: 'income' });
  }

  const seen = new Map<string, number>();
  const rows = txns.map((t) => {
    const k = `${t.accountId}|${t.date}|${t.amountMinor}|${t.description}`;
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    return {
      ...t,
      securityId: t.securityId ?? null,
      quantityE8: t.quantityE8 ?? null,
      dedupeKey: `seed:${k}|${n}`,
      createdAt: opts.now,
    };
  });
  db.transaction((tx) => {
    for (let i = 0; i < rows.length; i += 300) tx.insert(transactions).values(rows.slice(i, i + 300)).run();
    for (const [assetClass, weightBp] of Object.entries({ us_equity: 5000, intl_equity: 2000, bonds: 1500, cash: 1000, crypto: 500 })) {
      tx.insert(targetAllocations).values({ userId: ownerId, assetClass: assetClass as 'cash', weightBp }).run();
    }
    const limits: Record<string, number> = { Groceries: 50_000, Dining: 30_000, Transport: 25_000, Shopping: 30_000, Subscriptions: 3_000, Utilities: 32_000 };
    for (const [category, monthlyLimitMinor] of Object.entries(limits)) tx.insert(budgets).values({ userId: ownerId, category, monthlyLimitMinor }).run();
  });
  rebuildUser(db, ownerId, today);
  rebuildUser(db, otherId, today);
  return { ownerId, advisorId, otherId, transactions: rows.length };
}
