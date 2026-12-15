import express from 'express';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { configFromEnv } from '../../src/server/config';
import { openDatabase } from '../../src/server/db/client';
import { makeCtx } from '../../src/server/context';
import { createApp } from '../../src/server/app';
import { MockBank } from '../../src/server/connectors/mockbank';
import { OpenBankingConnector } from '../../src/server/connectors/openbanking';
import { ConnectorError } from '../../src/server/connectors/types';
import { bankConnections, transactions } from '../../src/server/db/schema';
import { Client, type TestEnv } from '../helpers';

let server: Server;
let bank: MockBank;
let baseUrl: string;
let env: TestEnv;

beforeAll(async () => {
  const clock = { t: Date.UTC(2026, 11, 1, 12, 0, 0) };
  bank = new MockBank('2026-12-01', () => clock.t);
  const bankApp = express();
  bankApp.use('/mock-bank', bank.router());
  await new Promise<void>((ok) => (server = bankApp.listen(0, '127.0.0.1', () => ok())));
  const port = (server.address() as { port: number }).port;
  baseUrl = `http://127.0.0.1:${port}/mock-bank`;
  const db = openDatabase(':memory:');
  const config = configFromEnv({ now: () => clock.t });
  const ctx = makeCtx(db, config, { sendPasswordReset: () => {} }, [new OpenBankingConnector('sandbox', 'Sandbox Bank', baseUrl, 'vault-test')]);
  env = { ctx, db, app: createApp(ctx, { staticDir: '__none__' }), clock, mail: [] };
});

afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

async function link(c: Client) {
  const start = await c.post('/api/connections/start', { provider: 'sandbox' });
  expect(start.status).toBe(200);
  const url = new URL(start.body.authorizeUrl);
  const state = url.searchParams.get('state')!;
  expect(url.searchParams.get('redirect_uri')).toBe('/api/connections/callback');
  const consent = await fetch(`${baseUrl}/authorize`, {
    method: 'POST',
    body: new URLSearchParams({ state, redirect_uri: '/api/connections/callback', decision: 'allow' }),
    redirect: 'manual',
  });
  expect(consent.status).toBe(303);
  const back = new URL(consent.headers.get('location')!, 'http://x');
  return c.get(`${back.pathname}${back.search}`);
}

describe('open-banking connector', () => {
  it('links accounts through the consent flow, skipping pending items', async () => {
    const c = new Client(env);
    await c.register('linker@example.test');
    const cb = await link(c);
    expect(cb.status).toBe(303);
    expect(cb.headers.location).toBe('/connections?linked=1');

    const list = (await c.get('/api/connections')).body;
    expect(list).toHaveLength(1);
    expect(list[0].accounts.map((a: { type: string }) => a.type).sort()).toEqual(['checking', 'savings']);
    const accs = (await c.get('/api/accounts')).body.accounts as { id: string; name: string; balanceMinor: number; maskedNumber: string }[];
    expect(accs).toHaveLength(2);
    for (const a of accs) {
      const ext = bank.accounts.find((x) => a.name.startsWith(x.nickname))!;
      expect(a.balanceMinor).toBe(bank.bookedBalance(ext));
      expect(a.maskedNumber).toBe(`•••• ${ext.number.slice(-4)}`);
    }
    const all = env.db.select().from(transactions).all();
    expect(all.some((t) => t.description.includes('pending'))).toBe(false);
    expect(all.every((t) => t.fitid?.startsWith('ob:'))).toBe(true);
    const conn = env.db.select().from(bankConnections).get()!;
    expect(conn.tokenEnc.startsWith('v2.')).toBe(true);
    expect([...bank.tokens.keys()].some((t) => conn.tokenEnc.includes(t))).toBe(false);
  });

  it('syncs idempotently and picks up new booked transactions', async () => {
    const c = new Client(env);
    await c.register('syncer@example.test');
    await link(c);
    const id = (await c.get('/api/connections')).body[0].id;
    const first = await c.post(`/api/connections/${id}/sync`);
    expect(first.status).toBe(200);
    expect(first.body.inserted).toBe(0);
    expect(first.body.skippedPending).toBe(1);
    for (const a of first.body.accounts) expect(a.differenceMinor).toBe(0);

    bank.accounts[0].txns.push({ id: 'T-NEW-1', date: '2026-12-01', amountMinor: -1_999, info: 'Sandbox Bookshop', status: 'Booked' });
    const second = (await c.post(`/api/connections/${id}/sync`)).body;
    expect(second.inserted).toBe(1);
    for (const a of second.accounts) expect(a.differenceMinor).toBe(0);
    expect((await c.post(`/api/connections/${id}/sync`)).body.inserted).toBe(0);
    bank.accounts[0].txns.pop();
  });

  it('follows pagination across many pages', async () => {
    const conn = new OpenBankingConnector('sandbox', 'Sandbox Bank', baseUrl, 'vault-test');
    const code = bank.issueCode();
    const { accessToken } = await conn.exchangeCode(code, '/cb');
    bank.pageSize = 7;
    const txns = await conn.listTransactions(accessToken, 'SBX-CHK-001', '2026-09-01');
    bank.pageSize = 25;
    expect(txns).toHaveLength(bank.accounts[0].txns.filter((t) => t.date >= '2026-09-01').length);
    expect(new Set(txns.map((t) => t.transactionId)).size).toBe(txns.length);
    await expect(conn.exchangeCode(code, '/cb')).rejects.toMatchObject({ code: 'invalid_grant' });
  });

  it('marks the connection expired when consent lapses', async () => {
    const c = new Client(env);
    await c.register('expiry@example.test');
    await link(c);
    const id = (await c.get('/api/connections')).body[0].id;
    bank.expireAllTokens();
    const res = await c.post(`/api/connections/${id}/sync`);
    expect(res.status).toBe(409);
    expect(res.body.status).toBe('expired');
    expect(env.db.select().from(bankConnections).where(eq(bankConnections.id, id)).get()!.status).toBe('expired');
  });

  it('rejects a callback with a state from another session, and denied consent', async () => {
    const a = new Client(env);
    const b = new Client(env);
    await a.register('state-a@example.test');
    await b.register('state-b@example.test');
    const start = await a.post('/api/connections/start', { provider: 'sandbox' });
    const state = new URL(start.body.authorizeUrl).searchParams.get('state')!;
    const code = bank.issueCode();
    const res = await b.get(`/api/connections/callback?state=${state}&code=${code}`);
    expect(res.headers.location).toBe('/connections?error=state');
    expect((await b.get('/api/connections')).body).toHaveLength(0);

    const s2 = new URL((await a.post('/api/connections/start', { provider: 'sandbox' })).body.authorizeUrl).searchParams.get('state')!;
    const denied = await a.get(`/api/connections/callback?state=${s2}&error=access_denied`);
    expect(denied.headers.location).toBe('/connections?error=denied');
  });

  it('validates provider responses instead of trusting them', async () => {
    const bad = new OpenBankingConnector('x', 'X', 'http://bank.invalid', 'id', (async () =>
      new Response(JSON.stringify({ Data: { Account: [{ AccountId: 'a', Currency: 'USDX' }] } }), { status: 200 })) as typeof fetch);
    await expect(bad.listAccounts('token')).rejects.toBeInstanceOf(ConnectorError);
    const offsite = new OpenBankingConnector('x', 'X', 'http://bank.invalid', 'id', (async () =>
      new Response(JSON.stringify({ Data: { Transaction: [] }, Links: { Next: 'http://evil.invalid/steal' } }), { status: 200 })) as typeof fetch);
    await expect(offsite.listTransactions('t', 'a', '2026-01-01')).rejects.toThrow(/elsewhere/);
  });
});
