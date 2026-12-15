import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { Ctx } from '../context';
import { accounts, bankConnections, linkedAccounts } from '../db/schema';
import { ConnectorError, type BankConnector } from '../connectors/types';
import { commitImport } from './importer';
import { latestBalances } from './analytics';

type ConnectionRow = typeof bankConnections.$inferSelect;

const today = (ctx: Ctx) => new Date(ctx.config.now()).toISOString().slice(0, 10);

function minusDays(date: string, n: number) {
  return new Date(Date.parse(date) - n * 86_400_000).toISOString().slice(0, 10);
}

export async function linkConnection(ctx: Ctx, userId: string, connector: BankConnector, code: string, redirectUri: string) {
  const { accessToken } = await connector.exchangeCode(code, redirectUri);
  const id = randomUUID();
  ctx.db
    .insert(bankConnections)
    .values({ id, userId, provider: connector.provider, tokenEnc: ctx.crypto.encrypt(userId, 'bank', accessToken), createdAt: ctx.config.now() })
    .run();
  const t = today(ctx);
  const from = minusDays(t, 90);
  for (const ext of await connector.listAccounts(accessToken)) {
    const txns = (await connector.listTransactions(accessToken, ext.externalId, from)).filter((x) => x.status === 'booked');
    const balance = await connector.getBalance(accessToken, ext.externalId);
    const sum = txns.reduce((s, x) => s + x.amountMinor, 0);
    const accountId = randomUUID();
    const openedOn = txns.reduce((m, x) => (x.bookingDate < m ? x.bookingDate : m), t);
    ctx.db
      .insert(accounts)
      .values({
        id: accountId,
        userId,
        name: `${ext.name} (${connector.displayName})`,
        type: ext.type,
        currency: ext.currency,
        numberLast4: ext.maskedNumber,
        openingBalanceMinor: balance.amountMinor - sum,
        openedOn,
      })
      .run();
    ctx.db.insert(linkedAccounts).values({ connectionId: id, externalId: ext.externalId, accountId, lastReportedBalanceMinor: balance.amountMinor }).run();
    const acc = ctx.db.select().from(accounts).where(eq(accounts.id, accountId)).get()!;
    commitImport(ctx.db, acc, toRows(txns), { userId, filename: `${connector.provider} sync`, format: 'api', now: ctx.config.now(), today: t });
  }
  ctx.db.update(bankConnections).set({ lastSyncAt: ctx.config.now() }).where(eq(bankConnections.id, id)).run();
  return id;
}

function toRows(txns: { transactionId: string; bookingDate: string; amountMinor: number; description: string }[]) {
  return txns.map((x) => ({ date: x.bookingDate, amountMinor: x.amountMinor, description: x.description, fitid: `ob:${x.transactionId}` }));
}

export interface SyncResult {
  connectionId: string;
  status: 'active' | 'expired' | 'error';
  inserted: number;
  skippedPending: number;
  accounts: { accountId: string; name: string; reportedMinor: number; vaultMinor: number; differenceMinor: number }[];
  error?: string;
}

export async function syncConnection(ctx: Ctx, conn: ConnectionRow, connector: BankConnector): Promise<SyncResult> {
  const result: SyncResult = { connectionId: conn.id, status: 'active', inserted: 0, skippedPending: 0, accounts: [] };
  try {
    const token = ctx.crypto.decrypt(conn.userId, 'bank', conn.tokenEnc);
    const links = ctx.db.select().from(linkedAccounts).where(eq(linkedAccounts.connectionId, conn.id)).all();
    const t = today(ctx);
    const since = conn.lastSyncAt ? minusDays(new Date(conn.lastSyncAt).toISOString().slice(0, 10), 7) : minusDays(t, 90);
    for (const link of links) {
      const acc = ctx.db.select().from(accounts).where(and(eq(accounts.id, link.accountId), eq(accounts.userId, conn.userId))).get();
      if (!acc) continue;
      const all = await connector.listTransactions(token, link.externalId, since);
      const booked = all.filter((x) => x.status === 'booked');
      result.skippedPending += all.length - booked.length;
      const r = commitImport(ctx.db, acc, toRows(booked), { userId: conn.userId, filename: `${conn.provider} sync`, format: 'api', now: ctx.config.now(), today: t });
      result.inserted += r.inserted;
      const bal = await connector.getBalance(token, link.externalId);
      ctx.db
        .update(linkedAccounts)
        .set({ lastReportedBalanceMinor: bal.amountMinor })
        .where(and(eq(linkedAccounts.connectionId, conn.id), eq(linkedAccounts.externalId, link.externalId)))
        .run();
      const vault = latestBalances(ctx.db, [acc]).get(acc.id)?.balance ?? acc.openingBalanceMinor;
      result.accounts.push({ accountId: acc.id, name: acc.name, reportedMinor: bal.amountMinor, vaultMinor: vault, differenceMinor: vault - bal.amountMinor });
    }
    ctx.db.update(bankConnections).set({ lastSyncAt: ctx.config.now(), status: 'active', lastError: null }).where(eq(bankConnections.id, conn.id)).run();
  } catch (e) {
    const expired = e instanceof ConnectorError && e.code === 'consent_expired';
    result.status = expired ? 'expired' : 'error';
    result.error = (e as Error).message;
    ctx.db.update(bankConnections).set({ status: result.status, lastError: result.error }).where(eq(bankConnections.id, conn.id)).run();
  }
  return result;
}
