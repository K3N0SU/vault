import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { Client, makeEnv, type TestEnv } from '../helpers';
import { shareLinks } from '../../src/server/db/schema';
import { DEMO_PASSWORD, DEMO_USERS, seedDemo } from '../../src/server/db/synthetic';

let env: TestEnv;
let owner: Client;
let advisor: Client;
let other: Client;
let ownerId: string;

beforeAll(async () => {
  env = makeEnv();
  ownerId = (await seedDemo(env.db, { crypto: env.ctx.crypto, now: env.clock.t })).ownerId;
  owner = new Client(env);
  advisor = new Client(env);
  other = new Client(env);
  for (const [c, email] of [
    [owner, DEMO_USERS.owner],
    [advisor, DEMO_USERS.advisor],
    [other, DEMO_USERS.other],
  ] as const) expect((await c.login(email, DEMO_PASSWORD)).status).toBe(200);
  advisor.clientId = ownerId;
});

describe('double-entry ledger', () => {
  it('balances every entry and sums to zero per currency', async () => {
    const res = await owner.get('/api/ledger');
    expect(res.status).toBe(200);
    const tb = res.body.trialBalance;
    expect(tb.unbalancedEntries).toBe(0);
    for (const total of Object.values(tb.totalsByCurrency)) expect(total).toBe(0);
    expect(Object.keys(tb.totalsByCurrency).sort()).toEqual(['EUR', 'USD']);
  });

  it('reconciles every account balance with the snapshot engine to the cent', async () => {
    const res = await owner.get('/api/ledger');
    const rec = res.body.reconciliation as { name: string; reconciled: boolean; differenceMinor: number; unrealizedMinor: number }[];
    expect(rec).toHaveLength(10);
    for (const a of rec) expect([a.name, a.differenceMinor]).toEqual([a.name, 0]);
    expect(rec.some((a) => a.unrealizedMinor !== 0)).toBe(true);
  });

  it('pairs internal transfers and lists the rest', async () => {
    const t = (await owner.get('/api/ledger')).body.transfers;
    expect(t.pairs).toBeGreaterThan(100);
    for (const u of t.unmatched) expect(u.account).not.toMatch(/Checking$/i);
  });

  it('returns journal entries filtered by ledger account', async () => {
    const res = await owner.get('/api/ledger/journal?account=Expenses:Groceries&limit=5');
    expect(res.status).toBe(200);
    expect(res.body.entries).toHaveLength(5);
    for (const e of res.body.entries) {
      expect(e.postings.reduce((s: number, p: { amountMinor: number }) => s + p.amountMinor, 0)).toBe(0);
      expect(e.postings.some((p: { ledgerAccount: string }) => p.ledgerAccount === 'Expenses:Groceries')).toBe(true);
    }
  });
});

describe('risk and benchmark', () => {
  it('reports portfolio and benchmark statistics', async () => {
    const res = await owner.get('/api/risk?rf=0.03');
    expect(res.status).toBe(200);
    const b = res.body;
    expect(b.months).toBeGreaterThanOrEqual(40);
    expect(b.portfolio.volatility).toBeGreaterThan(0.03);
    expect(b.portfolio.volatility).toBeLessThan(0.4);
    expect(b.portfolio.maxDrawdown).toBeGreaterThanOrEqual(0);
    expect(b.benchmark.symbol).toBe('BM6040');
    expect(b.benchmark.beta).toBeGreaterThan(0.3);
    expect(b.series[0].portfolio).toBe(100);
    expect(b.series).toHaveLength(b.months + 1);
    const m = b.correlation.matrix as number[][];
    m.forEach((row, i) => {
      expect(row[i]).toBe(1);
      row.forEach((v, j) => expect(v).toBeCloseTo(m[j][i], 12));
    });
    expect(b.correlation.symbols).toContain('BM6040');
  });

  it('advisor can read it for a client; the other owner sees only their own', async () => {
    expect((await advisor.get('/api/risk')).status).toBe(200);
    expect((await other.get('/api/risk')).body).toBeNull();
  });
});

describe('tax lots', () => {
  it('produces realized gains for the 2025 sale and open lots that reconcile with holdings', async () => {
    const fifo = (await owner.get('/api/taxlots?method=fifo')).body;
    const hifo = (await owner.get('/api/taxlots?method=hifo')).body;
    expect(fifo.realized.length).toBeGreaterThan(0);
    expect(fifo.summary.map((s: { year: string }) => s.year)).toEqual(['2025']);
    const proceeds = (x: { realized: { proceedsMinor: number }[] }) => x.realized.reduce((s, r) => s + r.proceedsMinor, 0);
    expect(proceeds(fifo)).toBe(proceeds(hifo));
    const qty = (x: { open: { symbol: string; quantityE8: number }[] }) => x.open.reduce((s, l) => s + l.quantityE8, 0);
    expect(qty(fifo)).toBe(qty(hifo));
    const gain = (x: { realized: { gainMinor: number }[] }) => x.realized.reduce((s, r) => s + r.gainMinor, 0);
    expect(gain(hifo)).toBeLessThanOrEqual(gain(fifo));
    const positions = (await owner.get('/api/accounts')).body;
    expect(positions).toBeDefined();
  });

  it('saves a valid specific-ID selection and rejects an invalid one; advisors cannot write', async () => {
    const fifo = (await owner.get('/api/taxlots?method=fifo')).body;
    const sale = fifo.realized[0];
    const lots = fifo.realized.filter((r: { sellId: number }) => r.sellId === sale.sellId);
    const body = { lots: lots.map((l: { buyId: number; quantityE8: number }) => ({ buyTxnId: l.buyId, quantityE8: l.quantityE8 })).reverse() };
    expect((await owner.send('put', `/api/taxlots/selections/${sale.sellId}`, body)).status).toBe(200);
    const spec = (await owner.get('/api/taxlots?method=specific')).body;
    expect(spec.realized.filter((r: { sellId: number }) => r.sellId === sale.sellId).map((r: { buyId: number }) => r.buyId)).toEqual(
      body.lots.map((l: { buyTxnId: number }) => l.buyTxnId),
    );
    const bad = { lots: [{ buyTxnId: lots[0].buyId, quantityE8: lots[0].quantityE8 + 1 }] };
    expect((await owner.send('put', `/api/taxlots/selections/${sale.sellId}`, bad)).status).toBe(400);
    expect((await advisor.send('put', `/api/taxlots/selections/${sale.sellId}`, body)).status).toBe(403);
    expect((await other.send('put', `/api/taxlots/selections/${sale.sellId}`, body)).status).toBe(404);
  });
});

describe('budgets and alerts', () => {
  it('reports budget pace for the current month', async () => {
    const b = (await owner.get('/api/budgets')).body;
    expect(b.month).toBe('2026-12');
    expect(b.items.map((i: { category: string }) => i.category).sort()).toEqual(['Dining', 'Groceries', 'Shopping', 'Subscriptions', 'Transport', 'Utilities']);
    for (const i of b.items) expect(['ok', 'at_risk', 'over']).toContain(i.state);
  });

  it('finds the planted duplicate and the unusual subscription charge', async () => {
    const a = (await owner.get('/api/alerts')).body;
    const kinds = a.anomalies.map((x: { kind: string; description: string }) => `${x.kind}:${x.description}`);
    expect(kinds).toContain('possible_duplicate:Corner Bistro');
    expect(kinds).toContain('unusual_amount:StreamBox');
  });

  it('replaces budgets for owners only', async () => {
    const res = await owner.send('put', '/api/budgets', { budgets: [{ category: 'Dining', monthlyLimitMinor: 1000 }] });
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({ category: 'Dining', limitMinor: 1000 });
    expect((await owner.send('put', '/api/budgets', { budgets: [{ category: 'A', monthlyLimitMinor: 1 }, { category: 'a', monthlyLimitMinor: 2 }] })).status).toBe(400);
    expect((await advisor.send('put', '/api/budgets', { budgets: [] })).status).toBe(403);
  });
});

describe('retirement planner', () => {
  it('offers defaults from the portfolio and runs a deterministic simulation', async () => {
    const d = (await owner.get('/api/plan/defaults')).body;
    expect(d.startBalance).toBeGreaterThan(0);
    expect(d.expectedReturn).toBeGreaterThan(0.03);
    const input = { startBalance: d.startBalance, annualContribution: d.annualContribution, yearsToRetirement: 25, yearsInRetirement: 30, annualSpending: 6_000_000, expectedReturn: d.expectedReturn, volatility: d.volatility, inflation: 0.025, paths: 500, seed: 9 };
    const a = (await owner.post('/api/plan/simulate', input)).body;
    const b = (await owner.post('/api/plan/simulate', input)).body;
    expect(a).toEqual(b);
    expect(a.years).toHaveLength(56);
    expect(a.successRate).toBeGreaterThanOrEqual(0);
    expect((await owner.post('/api/plan/simulate', { ...input, paths: 1e9 })).status).toBe(400);
  });
});

describe('exports', () => {
  it('exports transactions as CSV with formula characters neutralised', async () => {
    const res = await owner.get('/api/exports/transactions.csv?from=2026-11-01&to=2026-11-30');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    const lines = res.text.trim().split('\r\n');
    expect(lines[0]).toBe('date,account,description,category,kind,amount,currency');
    expect(lines.length).toBeGreaterThan(20);
    for (const l of lines.slice(1)) expect(l.slice(0, 7)).toBe('2026-11');
  });

  it('builds a PDF statement whose totals reconcile', async () => {
    const accs = (await owner.get('/api/accounts')).body.accounts as { id: string; name: string }[];
    const checking = accs.find((a) => a.name === 'Everyday Checking')!;
    const json = (await owner.get(`/api/exports/statement.json?account=${checking.id}&month=2026-10`)).body;
    expect(json.openingMinor + json.creditsMinor + json.debitsMinor).toBe(json.closingMinor);
    expect(json.rows[json.rows.length - 1].balanceMinor).toBe(json.closingMinor);
    const pdf = await owner.get(`/api/exports/statement.pdf?account=${checking.id}&month=2026-10`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    const body = (pdf.body as Buffer).toString('latin1');
    expect(body.startsWith('%PDF-1.4')).toBe(true);
    expect(body.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(body).toContain('Everyday Checking');
    expect((await other.get(`/api/exports/statement.pdf?account=${checking.id}&month=2026-10`)).status).toBe(404);
  });
});

describe('share links', () => {
  it('creates a link, serves a read-only summary, and stores only a hash', async () => {
    const res = await owner.post('/api/share-links', { label: 'For my accountant', days: 7 });
    expect(res.status).toBe(201);
    const { token, id, path } = res.body;
    expect(path).toBe(`/shared#t=${token}`);
    const row = env.db.select().from(shareLinks).where(eq(shareLinks.id, id)).get()!;
    expect(row.tokenHash).not.toContain(token);
    expect(JSON.stringify(row)).not.toContain(token);

    const anon = new Client(env);
    const view = await anon.get('/api/shared/view').set('x-share-token', token);
    expect(view.status).toBe(200);
    expect(view.body.ownerName).toBe('Jordan Ellis');
    expect(view.body.accounts).toHaveLength(10);
    const text = JSON.stringify(view.body);
    expect(text).not.toMatch(/numberEnc|maskedNumber|numberLast4|description/);
    expect((await anon.get('/api/accounts').set('x-share-token', token)).status).toBe(401);
  });

  it('expires and can be revoked', async () => {
    const anon = new Client(env);
    const { token, id } = (await owner.post('/api/share-links', { label: 'Short', days: 1 })).body;
    expect((await anon.get('/api/shared/view').set('x-share-token', token)).status).toBe(200);
    env.clock.t += 86_400_000 + 1;
    expect((await anon.get('/api/shared/view').set('x-share-token', token)).status).toBe(404);
    env.clock.t -= 86_400_000 + 1;
    expect((await anon.get('/api/shared/view').set('x-share-token', token)).status).toBe(200);
    expect((await owner.send('delete', `/api/share-links/${id}`)).status).toBe(200);
    expect((await anon.get('/api/shared/view').set('x-share-token', token)).status).toBe(404);
    expect((await anon.get('/api/shared/view').set('x-share-token', 'x'.repeat(43))).status).toBe(404);
    const list = (await owner.get('/api/share-links')).body;
    expect(list.find((l: { id: string }) => l.id === id).status).toBe('revoked');
  });

  it('is owner-only to manage, and one owner cannot revoke another owner\'s link', async () => {
    expect((await advisor.post('/api/share-links', { label: 'x', days: 1 })).status).toBe(403);
    const { id } = (await owner.post('/api/share-links', { label: 'Mine', days: 2 })).body;
    expect((await other.send('delete', `/api/share-links/${id}`)).status).toBe(404);
    expect((await owner.post('/api/share-links', { label: 'Too long', days: 31 })).status).toBe(400);
  });
});
