import { z } from 'zod';
import { parseMoney } from '../../shared/money';
import type { AccountType } from '../db/schema';
import { ConnectorError, type BankConnector, type ExternalAccount, type ExternalTransaction } from './types';

const amount = z.object({ Amount: z.string().regex(/^\d+(\.\d+)?$/), Currency: z.string().length(3) });

const tokenRes = z.object({ access_token: z.string().min(10), token_type: z.literal('Bearer'), expires_in: z.number().int().positive() });
const accountsRes = z.object({
  Data: z.object({
    Account: z.array(
      z.object({
        AccountId: z.string().min(1).max(64),
        Currency: z.string().length(3),
        AccountSubType: z.enum(['CurrentAccount', 'Savings', 'CreditCard', 'Loan']),
        Nickname: z.string().max(80),
        Account: z.array(z.object({ Identification: z.string().max(40) })).optional(),
      }),
    ),
  }),
});
const balanceRes = z.object({
  Data: z.object({
    Balance: z.array(
      z.object({ Amount: amount, CreditDebitIndicator: z.enum(['Credit', 'Debit']), Type: z.string(), DateTime: z.string() }),
    ),
  }),
});
const txRes = z.object({
  Data: z.object({
    Transaction: z.array(
      z.object({
        TransactionId: z.string().min(1).max(64),
        Status: z.enum(['Booked', 'Pending']),
        BookingDateTime: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
        Amount: amount,
        CreditDebitIndicator: z.enum(['Credit', 'Debit']),
        TransactionInformation: z.string().max(200),
      }),
    ),
  }),
  Links: z.object({ Next: z.string().optional() }).optional(),
});

const SUBTYPE: Record<string, AccountType> = { CurrentAccount: 'checking', Savings: 'savings', CreditCard: 'credit_card', Loan: 'loan' };

export class OpenBankingConnector implements BankConnector {
  constructor(
    readonly provider: string,
    readonly displayName: string,
    private baseUrl: string,
    private clientId: string,
    private fetchImpl: typeof fetch = fetch,
    private maxPages = 50,
    private authorizeBase = baseUrl,
  ) {}

  authorizeUrl(state: string, redirectUri: string) {
    const q = new URLSearchParams({ response_type: 'code', client_id: this.clientId, state, redirect_uri: redirectUri, scope: 'accounts' });
    return `${this.authorizeBase}/authorize?${q}`;
  }

  private async call(path: string, init: RequestInit = {}) {
    let res: Response;
    try {
      res = await this.fetchImpl(path.startsWith('http') ? path : `${this.baseUrl}${path}`, {
        ...init,
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      });
    } catch (e) {
      throw new ConnectorError('unavailable', `Provider unreachable: ${(e as Error).message}`);
    }
    if (res.status === 401 || res.status === 403) throw new ConnectorError('consent_expired', 'Consent has expired or was revoked');
    if (res.status === 400) throw new ConnectorError('invalid_grant', 'Provider rejected the request');
    if (!res.ok) throw new ConnectorError('unavailable', `Provider returned ${res.status}`);
    return res.json();
  }

  private parse<T>(schema: z.ZodType<T>, body: unknown): T {
    const r = schema.safeParse(body);
    if (!r.success) throw new ConnectorError('bad_response', `Unexpected provider response: ${r.error.issues[0]?.message}`);
    return r.data;
  }

  private auth(token: string) {
    return { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } };
  }

  async exchangeCode(code: string, redirectUri: string) {
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, client_id: this.clientId, redirect_uri: redirectUri });
    const res = this.parse(
      tokenRes,
      await this.call('/oauth/token', { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }),
    );
    return { accessToken: res.access_token, expiresAt: Date.now() + res.expires_in * 1000 };
  }

  async listAccounts(token: string): Promise<ExternalAccount[]> {
    const res = this.parse(accountsRes, await this.call('/accounts', this.auth(token)));
    return res.Data.Account.map((a) => {
      const ident = a.Account?.[0]?.Identification;
      return {
        externalId: a.AccountId,
        name: a.Nickname,
        type: SUBTYPE[a.AccountSubType],
        currency: a.Currency,
        maskedNumber: ident ? ident.slice(-4) : null,
      };
    });
  }

  async getBalance(token: string, externalId: string) {
    const res = this.parse(balanceRes, await this.call(`/accounts/${encodeURIComponent(externalId)}/balances`, this.auth(token)));
    const b = res.Data.Balance.find((x) => x.Type === 'InterimBooked') ?? res.Data.Balance[0];
    if (!b) throw new ConnectorError('bad_response', 'No balance returned');
    const v = parseMoney(b.Amount.Amount, b.Amount.Currency);
    return { amountMinor: b.CreditDebitIndicator === 'Debit' ? -v : v, asOf: b.DateTime.slice(0, 10) };
  }

  async listTransactions(token: string, externalId: string, fromDate: string): Promise<ExternalTransaction[]> {
    const out: ExternalTransaction[] = [];
    let url: string | undefined = `/accounts/${encodeURIComponent(externalId)}/transactions?fromBookingDateTime=${fromDate}T00:00:00Z`;
    for (let page = 0; url; page++) {
      if (page >= this.maxPages) throw new ConnectorError('bad_response', 'Too many pages');
      if (url.startsWith('http') && !url.startsWith(this.baseUrl)) throw new ConnectorError('bad_response', 'Pagination link points elsewhere');
      const res: z.infer<typeof txRes> = this.parse(txRes, await this.call(url, this.auth(token)));
      for (const t of res.Data.Transaction) {
        const v = parseMoney(t.Amount.Amount, t.Amount.Currency);
        out.push({
          transactionId: t.TransactionId,
          bookingDate: t.BookingDateTime.slice(0, 10),
          amountMinor: t.CreditDebitIndicator === 'Debit' ? -v : v,
          description: t.TransactionInformation,
          status: t.Status === 'Booked' ? 'booked' : 'pending',
        });
      }
      url = res.Links?.Next;
    }
    return out;
  }
}
