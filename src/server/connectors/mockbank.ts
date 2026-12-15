import express, { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { minorToDecimalString } from '../../shared/money';

interface MockAccount {
  id: string;
  nickname: string;
  subType: 'CurrentAccount' | 'Savings';
  currency: string;
  number: string;
  openingMinor: number;
  txns: { id: string; date: string; amountMinor: number; info: string; status: 'Booked' | 'Pending' }[];
}

export class MockBank {
  accounts: MockAccount[] = [];
  codes = new Map<string, { expiresAt: number }>();
  tokens = new Map<string, { expiresAt: number }>();
  pageSize = 25;
  requests = 0;

  constructor(
    public today: string,
    private now: () => number = Date.now,
  ) {
    this.reset();
  }

  reset() {
    let seed = 42;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const day = (n: number) => new Date(Date.parse(this.today) - n * 86_400_000).toISOString().slice(0, 10);
    const chk: MockAccount = { id: 'SBX-CHK-001', nickname: 'Sandbox Everyday', subType: 'CurrentAccount', currency: 'USD', number: '00-1234-55667788', openingMinor: 250_000, txns: [] };
    const sav: MockAccount = { id: 'SBX-SAV-002', nickname: 'Sandbox Saver', subType: 'Savings', currency: 'USD', number: '00-1234-99001122', openingMinor: 1_200_000, txns: [] };
    let n = 0;
    for (let d = 89; d >= 1; d--) {
      if (d % 14 === 0) chk.txns.push({ id: `T${++n}`, date: day(d), amountMinor: 210_000, info: 'Sandbox Employer Payroll', status: 'Booked' });
      if (d % 3 === 0) chk.txns.push({ id: `T${++n}`, date: day(d), amountMinor: -Math.round(1500 + rnd() * 9000), info: 'Sandbox Grocer', status: 'Booked' });
      if (d % 30 === 5) chk.txns.push({ id: `T${++n}`, date: day(d), amountMinor: -145_000, info: 'Sandbox Rent', status: 'Booked' });
      if (d % 30 === 6) {
        chk.txns.push({ id: `T${++n}`, date: day(d), amountMinor: -30_000, info: 'Transfer to Sandbox Saver', status: 'Booked' });
        sav.txns.push({ id: `T${++n}`, date: day(d), amountMinor: 30_000, info: 'Transfer from Sandbox Everyday', status: 'Booked' });
      }
      if (d % 30 === 1) sav.txns.push({ id: `T${++n}`, date: day(d), amountMinor: Math.round(sav.openingMinor * 0.003), info: 'Interest', status: 'Booked' });
    }
    chk.txns.push({ id: `T${++n}`, date: day(0), amountMinor: -4_250, info: 'Sandbox Coffee (pending)', status: 'Pending' });
    this.accounts = [chk, sav];
  }

  bookedBalance(a: MockAccount) {
    return a.openingMinor + a.txns.filter((t) => t.status === 'Booked').reduce((s, t) => s + t.amountMinor, 0);
  }

  issueCode() {
    const code = randomBytes(16).toString('hex');
    this.codes.set(code, { expiresAt: this.now() + 5 * 60_000 });
    return code;
  }

  expireAllTokens() {
    for (const t of this.tokens.values()) t.expiresAt = 0;
  }

  router(): Router {
    const r = Router();
    r.use(express.urlencoded({ extended: false, limit: '10kb' }));
    r.use((_req, _res, next) => {
      this.requests++;
      next();
    });

    r.get('/authorize', (req, res) => {
      const state = String(req.query.state ?? '');
      const redirect = String(req.query.redirect_uri ?? '');
      if (!/^[A-Za-z0-9_-]{16,128}$/.test(state) || !redirect.startsWith('/')) return res.status(400).send('Bad request');
      const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
      res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><title>Sandbox Bank consent</title>
<link rel="stylesheet" href="/mock-bank/consent.css"></head><body><main>
<p class="tag">Sandbox bank, synthetic data</p><h1>Share account data with Vault?</h1>
<p>Vault is asking to read your account list, balances and transactions for 90 days. It cannot move money.</p>
<ul>${this.accounts.map((a) => `<li>${esc(a.nickname)} &middot; ending ${esc(a.number.slice(-4))}</li>`).join('')}</ul>
<form method="post" action="/mock-bank/authorize"><input type="hidden" name="state" value="${esc(state)}"><input type="hidden" name="redirect_uri" value="${esc(redirect)}">
<button type="submit" name="decision" value="allow">Allow access</button> <button type="submit" name="decision" value="deny" class="secondary">Cancel</button></form>
</main></body></html>`);
    });

    r.get('/consent.css', (_req, res) => {
      res.type('css').send(
        'body{font-family:system-ui,sans-serif;background:#eef1f4;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;color:#1b2733}' +
          'main{background:#fff;padding:32px;border-radius:12px;max-width:420px;box-shadow:0 4px 24px rgba(0,0,0,.08)}' +
          '.tag{font-size:12px;color:#8a5a00;background:#fff3d6;display:inline-block;padding:2px 8px;border-radius:99px}' +
          'h1{font-size:20px}button{font:inherit;font-weight:600;padding:10px 16px;border-radius:8px;border:0;background:#1f4f7a;color:#fff;cursor:pointer}' +
          'button.secondary{background:#e3e8ee;color:#1b2733}',
      );
    });

    r.post('/authorize', (req, res) => {
      const state = String(req.body.state ?? '');
      const redirect = String(req.body.redirect_uri ?? '');
      if (!/^[A-Za-z0-9_-]{16,128}$/.test(state) || !redirect.startsWith('/') || redirect.startsWith('//')) return res.status(400).send('Bad request');
      const q = new URLSearchParams({ state });
      if (req.body.decision === 'allow') q.set('code', this.issueCode());
      else q.set('error', 'access_denied');
      res.redirect(303, `${redirect}?${q}`);
    });

    r.post('/oauth/token', (req, res) => {
      const code = String(req.body.code ?? '');
      const entry = this.codes.get(code);
      if (req.body.grant_type !== 'authorization_code' || !entry || entry.expiresAt < this.now()) {
        return res.status(400).json({ error: 'invalid_grant' });
      }
      this.codes.delete(code);
      const token = randomBytes(24).toString('base64url');
      this.tokens.set(token, { expiresAt: this.now() + 90 * 86_400_000 });
      res.json({ access_token: token, token_type: 'Bearer', expires_in: 90 * 86_400 });
    });

    const authed = (req: express.Request, res: express.Response) => {
      const m = /^Bearer (.+)$/.exec(req.get('authorization') ?? '');
      const t = m && this.tokens.get(m[1]);
      if (!t || t.expiresAt < this.now()) {
        res.status(401).json({ error: 'consent_expired' });
        return false;
      }
      return true;
    };
    const find = (id: string) => this.accounts.find((a) => a.id === id);
    const amt = (minor: number, currency: string) => ({ Amount: minorToDecimalString(Math.abs(minor), currency), Currency: currency });

    r.get('/accounts', (req, res) => {
      if (!authed(req, res)) return;
      res.json({
        Data: {
          Account: this.accounts.map((a) => ({
            AccountId: a.id,
            Currency: a.currency,
            AccountSubType: a.subType,
            Nickname: a.nickname,
            Account: [{ Identification: a.number }],
          })),
        },
      });
    });

    r.get('/accounts/:id/balances', (req, res) => {
      if (!authed(req, res)) return;
      const a = find(req.params.id);
      if (!a) return res.status(404).json({ error: 'not_found' });
      const b = this.bookedBalance(a);
      res.json({
        Data: { Balance: [{ Amount: amt(b, a.currency), CreditDebitIndicator: b >= 0 ? 'Credit' : 'Debit', Type: 'InterimBooked', DateTime: `${this.today}T00:00:00Z` }] },
      });
    });

    r.get('/accounts/:id/transactions', (req, res) => {
      if (!authed(req, res)) return;
      const a = find(req.params.id);
      if (!a) return res.status(404).json({ error: 'not_found' });
      const from = String(req.query.fromBookingDateTime ?? '').slice(0, 10);
      const page = Math.max(0, Number(req.query.page ?? 0) | 0);
      const all = a.txns.filter((t) => !from || t.date >= from);
      const slice = all.slice(page * this.pageSize, (page + 1) * this.pageSize);
      const base = `${req.protocol}://${req.get('host')}${req.baseUrl}`;
      const next =
        (page + 1) * this.pageSize < all.length
          ? `${base}/accounts/${a.id}/transactions?fromBookingDateTime=${encodeURIComponent(String(req.query.fromBookingDateTime ?? ''))}&page=${page + 1}`
          : undefined;
      res.json({
        Data: {
          Transaction: slice.map((t) => ({
            TransactionId: t.id,
            Status: t.status,
            BookingDateTime: `${t.date}T12:00:00Z`,
            Amount: amt(t.amountMinor, a.currency),
            CreditDebitIndicator: t.amountMinor < 0 ? 'Debit' : 'Credit',
            TransactionInformation: t.info,
          })),
        },
        Links: next ? { Next: next } : {},
      });
    });
    return r;
  }
}
