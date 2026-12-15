import type { AccountType } from '../db/schema';

export interface ExternalAccount {
  externalId: string;
  name: string;
  type: AccountType;
  currency: string;
  maskedNumber: string | null;
}

export interface ExternalTransaction {
  transactionId: string;
  bookingDate: string;
  amountMinor: number;
  description: string;
  status: 'booked' | 'pending';
}

export interface ExternalBalance {
  amountMinor: number;
  asOf: string;
}

export type ConnectorErrorCode = 'consent_expired' | 'unavailable' | 'bad_response' | 'invalid_grant';

export class ConnectorError extends Error {
  constructor(
    public code: ConnectorErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface BankConnector {
  readonly provider: string;
  readonly displayName: string;
  authorizeUrl(state: string, redirectUri: string): string;
  exchangeCode(code: string, redirectUri: string): Promise<{ accessToken: string; expiresAt: number }>;
  listAccounts(token: string): Promise<ExternalAccount[]>;
  getBalance(token: string, externalId: string): Promise<ExternalBalance>;
  listTransactions(token: string, externalId: string, fromDate: string): Promise<ExternalTransaction[]>;
}
