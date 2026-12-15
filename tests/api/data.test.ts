import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { Client, makeEnv, type TestEnv } from '../helpers';
import { accounts, users } from '../../src/server/db/schema';
import { DEMO_PASSWORD, DEMO_USERS, seedDemo } from '../../src/server/db/synthetic';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

let env: TestEnv;
let owner: Client;
let advisor: Client;
let other: Client;
let admin: Client;
let ownerId: string;

beforeAll(async () => {
  env = makeEnv();
  const r = await seedDemo(env.db, { crypto: env.ctx.crypto, now: env.clock.t });
  ownerId = r.ownerId;
  owner = new Client(env);
  advisor = new Client(env);
  other = new Client(env);
  admin = new Client(env);
  for (const [c, email] of [
    [owner, DEMO_USERS.owner],
    [advisor, DEMO_USERS.advisor],
    [other, DEMO_USERS.other],
    [admin, DEMO_USERS.admin],
  ] as const) {
    const res = await c.login(email, DEMO_PASSWORD);
    expect(res.status).toBe(200);
  }
  advisor.clientId = ownerId;
});

describe('authorization', () => {
  it('owner reads their own accounts', async () => {
    const res = await owner.get('/api/accounts');
    expect(res.status).toBe(200);
    expect(res.body.accounts.length).toBe(10);
    for (const a of res.body.accounts) if (a.maskedNumber) expect(a.maskedNumber).toMatch(/^•••• \d{4}$/);
  });

  it('user A cannot read or modify user B accounts', async () => {
    const mine = (await owner.get('/api/accounts')).body.accounts[0].id;
    expect((await other.get(`/api/accounts/${mine}`)).status).toBe(404);
    expect((await other.get(`/api/accounts/${mine}/transactions`)).status).toBe(404);
    expect((await other.post(`/api/accounts/${mine}/reveal`)).status).toBe(404);
    expect((await other.send('delete', `/api/accounts/${mine}`)).status).toBe(404);
    expect((await other.post(`/api/accounts/${mine}/transactions`, { date: '2026-11-01', amount: '1', description: 'x' })).status).toBe(404);
    const theirs = (await other.get('/api/accounts')).body.accounts;
    expect(theirs.map((a: { id: string }) => a.id)).not.toContain(mine);
    const imp = await other.post('/api/import/commit', { format: 'ofx', accountId: mine, content: fixture('checking.ofx') });
    expect(imp.status).toBe(404);
  });

  it('user A cannot recategorize user B transactions', async () => {
    const acc = (await owner.get('/api/accounts')).body.accounts.find((a: { type: string }) => a.type === 'checking');
    const tx = (await owner.get(`/api/accounts/${acc.id}/transactions?limit=1`)).body.rows[0];
    expect((await other.send('patch', `/api/transactions/${tx.id}`, { category: 'Hacked' })).status).toBe(404);
  });

  it('advisor reads a granted client but cannot write', async () => {
    const list = await advisor.get('/api/accounts');
    expect(list.status).toBe(200);
    const acc = list.body.accounts[0];
    expect((await advisor.get('/api/overview')).status).toBe(200);
    expect((await advisor.get('/api/performance')).status).toBe(200);
    expect((await advisor.post('/api/accounts', { name: 'X', type: 'checking', currency: 'USD', openedOn: '2026-01-01' })).status).toBe(403);
    expect((await advisor.send('delete', `/api/accounts/${acc.id}`)).status).toBe(403);
    expect((await advisor.send('put', '/api/targets', { targets: { cash: 10000 } })).status).toBe(403);
    expect((await advisor.post(`/api/accounts/${acc.id}/reveal`)).status).toBe(403);
    expect((await advisor.post('/api/import/commit', { format: 'ofx', accountId: acc.id, content: fixture('checking.ofx') })).status).toBe(403);
  });

  it('advisor cannot read a client who did not grant access', async () => {
    const otherId = env.db.select().from(users).where(eq(users.email, DEMO_USERS.other)).get()!.id;
    const res = await advisor.agent.get('/api/accounts').set('x-vault-client', otherId);
    expect(res.status).toBe(404);
  });

  it('admin manages users but sees no financial data', async () => {
    expect((await admin.get('/api/accounts')).status).toBe(403);
    expect((await admin.get('/api/overview')).status).toBe(403);
    const usersRes = await admin.get('/api/admin/users');
    expect(usersRes.status).toBe(200);
    expect(usersRes.body.length).toBe(4);
    expect((await admin.get('/api/admin/audit')).status).toBe(200);
    expect((await owner.get('/api/admin/users')).status).toBe(403);
    expect((await advisor.get('/api/admin/audit')).status).toBe(403);
  });

  it('owner can grant and revoke advisor access', async () => {
    const otherId = env.db.select().from(users).where(eq(users.email, DEMO_USERS.other)).get()!.id;
    expect((await other.post('/api/sharing', { email: DEMO_USERS.advisor })).status).toBe(201);
    expect((await advisor.agent.get('/api/accounts').set('x-vault-client', otherId)).status).toBe(200);
    const advisorId = (await other.get('/api/sharing')).body[0].id;
    expect((await other.send('delete', `/api/sharing/${advisorId}`)).status).toBe(200);
    expect((await advisor.agent.get('/api/accounts').set('x-vault-client', otherId)).status).toBe(404);
  });
});

describe('field encryption', () => {
  it('stores account numbers encrypted and reveals them to the owner with an audit entry', async () => {
    const res = await owner.post('/api/accounts', {
      name: 'Test Checking',
      type: 'checking',
      currency: 'USD',
      accountNumber: '9000-0000-4421',
      openingBalance: '100.00',
      openedOn: '2026-06-01',
    });
    expect(res.status).toBe(201);
    const row = env.db.select().from(accounts).where(eq(accounts.id, res.body.id)).get()!;
    expect(row.numberEnc).not.toContain('4421');
    expect(row.numberEnc!.startsWith('v2.')).toBe(true);
    expect(row.numberLast4).toBe('4421');
    const reveal = await owner.post(`/api/accounts/${res.body.id}/reveal`);
    expect(reveal.body.accountNumber).toBe('900000004421');
  });
});

describe('imports', () => {
  it('imports OFX idempotently by FITID', async () => {
    const acc = (await owner.get('/api/accounts')).body.accounts.find((a: { name: string }) => a.name === 'Test Checking');
    const preview = await owner.post('/api/import/preview', { format: 'ofx', accountId: acc.id, content: fixture('checking.ofx') });
    expect(preview.status).toBe(200);
    expect(preview.body.total).toBe(3);
    expect(preview.body.duplicates).toBe(0);
    expect(preview.body.warning).toBeNull();

    const first = await owner.post('/api/import/commit', { format: 'ofx', accountId: acc.id, content: fixture('checking.ofx') });
    expect(first.body).toMatchObject({ inserted: 3, skipped: 0 });
    const again = await owner.post('/api/import/commit', { format: 'ofx', accountId: acc.id, content: fixture('checking.ofx') });
    expect(again.body).toMatchObject({ inserted: 0, skipped: 3 });

    const detail = await owner.get(`/api/accounts/${acc.id}`);
    expect(detail.body.balanceMinor).toBe(10000 - 8417 + 342500 - 1200);
    const txs = await owner.get(`/api/accounts/${acc.id}/transactions`);
    expect(txs.body.rows.find((t: { description: string }) => t.description.startsWith('ACME')).category).toBe('Salary');
  });

  it('imports CSV with a column mapping, idempotently, without FITIDs', async () => {
    const acc = (await owner.get('/api/accounts')).body.accounts.find((a: { name: string }) => a.name === 'Test Checking');
    const csv = 'When,What,Out,In\n12/01/2026,Corner Bistro,24.50,\n12/01/2026,Corner Bistro,24.50,\n12/02/2026,Refund,,5.00\n';
    const mapping = { date: 0, dateFormat: 'MM/DD/YYYY', description: 1, debit: 2, credit: 3 };
    const a = await owner.post('/api/import/commit', { format: 'csv', accountId: acc.id, content: csv, mapping });
    expect(a.body).toMatchObject({ inserted: 3, skipped: 0 });
    const b = await owner.post('/api/import/commit', { format: 'csv', accountId: acc.id, content: csv, mapping });
    expect(b.body).toMatchObject({ inserted: 0, skipped: 3 });
  });

  it('refuses a statement in another currency and reports CSV row errors', async () => {
    const acc = (await owner.get('/api/accounts')).body.accounts.find((a: { name: string }) => a.name === 'Test Checking');
    expect((await owner.post('/api/import/preview', { format: 'ofx', accountId: acc.id, content: fixture('card.qfx') })).status).toBe(400);
    const bad = await owner.post('/api/import/commit', {
      format: 'csv',
      accountId: acc.id,
      content: 'd,desc,amt\nnot-a-date,X,1.00\n',
      mapping: { date: 0, dateFormat: 'YYYY-MM-DD', description: 1, amount: 2 },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.errors[0].line).toBe(2);
  });
});

describe('analytics endpoints', () => {
  it('returns a net worth series that matches the sum of account balances', async () => {
    const nw = (await owner.get('/api/networth')).body.series;
    expect(nw.length).toBeGreaterThan(40);
    const last = nw.at(-1);
    expect(last.netWorth).toBe(last.assets + last.liabilities);
    const accs = (await owner.get('/api/accounts')).body.accounts;
    const sum = accs.reduce((s: number, a: { balanceBaseMinor: number }) => s + a.balanceBaseMinor, 0);
    expect(sum).toBe(last.netWorth);
  });

  it('returns allocation weights that sum to one', async () => {
    const a = (await owner.get('/api/allocation')).body;
    const w = a.classes.reduce((s: number, c: { weight: number }) => s + c.weight, 0);
    expect(w).toBeCloseTo(1, 10);
    const inv = (await owner.get('/api/allocation?scope=investable')).body;
    expect(inv.classes.map((c: { assetClass: string }) => c.assetClass)).not.toContain('real_estate');
  });

  it('returns performance, cash flow, forecast and a balanced rebalance plan', async () => {
    const perf = (await owner.get('/api/performance')).body;
    expect(perf.accounts).toHaveLength(3);
    for (const p of perf.accounts) expect(typeof p.xirr).toBe('number');
    expect(perf.holdings.length).toBeGreaterThanOrEqual(5);
    const cf = (await owner.get('/api/cashflow?months=6')).body;
    expect(cf.months.length).toBeLessThanOrEqual(6);
    expect(cf.categories[0].total).toBeGreaterThan(0);
    const fc = (await owner.get('/api/forecast?months=6')).body;
    expect(fc.points).toHaveLength(6);
    const rb = (await owner.get('/api/rebalance?cash=1000.00&allowSell=false')).body;
    expect(rb.lines.reduce((s: number, l: { tradeMinor: number }) => s + l.tradeMinor, 0)).toBe(100000);
    expect(rb.lines.every((l: { tradeMinor: number }) => l.tradeMinor >= 0)).toBe(true);
    expect((await owner.get('/api/rebalance?cash=abc')).status).toBe(400);
  });

  it('validates targets', async () => {
    expect((await owner.send('put', '/api/targets', { targets: { cash: 5000 } })).status).toBe(400);
    expect((await owner.send('put', '/api/targets', { targets: { cash: 5000, bogus: 5000 } })).status).toBe(400);
    const okRes = await owner.send('put', '/api/targets', { targets: { us_equity: 6000, bonds: 4000 } });
    expect(okRes.body).toEqual({ ok: true });
    expect((await owner.get('/api/targets')).body.targets).toEqual({ us_equity: 6000, bonds: 4000 });
  });
});
