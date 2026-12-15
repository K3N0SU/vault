import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const ROLES = ['owner', 'advisor', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const ACCOUNT_TYPES = [
  'checking',
  'savings',
  'brokerage',
  'retirement',
  'crypto',
  'real_estate',
  'credit_card',
  'loan',
] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];
export const LIABILITY_TYPES: AccountType[] = ['credit_card', 'loan'];
export const INVESTMENT_TYPES: AccountType[] = ['brokerage', 'retirement', 'crypto'];

export const ASSET_CLASSES = ['us_equity', 'intl_equity', 'bonds', 'cash', 'crypto', 'real_estate'] as const;
export type AssetClass = (typeof ASSET_CLASSES)[number];

export const TXN_KINDS = [
  'income',
  'expense',
  'transfer',
  'payment',
  'contribution',
  'withdrawal',
  'buy',
  'sell',
  'dividend',
  'interest',
  'fee',
] as const;
export type TxnKind = (typeof TXN_KINDS)[number];

const now = sql`(unixepoch() * 1000)`;

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: text('role', { enum: ROLES }).notNull().default('owner'),
  baseCurrency: text('base_currency').notNull().default('USD'),
  totpSecretEnc: text('totp_secret_enc'),
  totpEnabled: integer('totp_enabled', { mode: 'boolean' }).notNull().default(false),
  totpLastCounter: integer('totp_last_counter'),
  failedLogins: integer('failed_logins').notNull().default(0),
  lockedUntil: integer('locked_until'),
  passwordChangedAt: integer('password_changed_at').notNull().default(now),
  createdAt: integer('created_at').notNull().default(now),
});

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    mfaPending: integer('mfa_pending', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const recoveryCodes = sqliteTable(
  'recovery_codes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: integer('used_at'),
  },
  (t) => [index('recovery_user_idx').on(t.userId)],
);

export const passwordResetTokens = sqliteTable('password_reset_tokens', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: integer('expires_at').notNull(),
  usedAt: integer('used_at'),
  createdAt: integer('created_at').notNull(),
});

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: text('user_id'),
    event: text('event').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    detail: text('detail'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('audit_user_idx').on(t.userId, t.createdAt)],
);

export const advisorGrants = sqliteTable(
  'advisor_grants',
  {
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    advisorId: text('advisor_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.advisorId] })],
);

export const institutions = sqliteTable('institutions', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  createdAt: integer('created_at').notNull().default(now),
});

export const accounts = sqliteTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    institutionId: text('institution_id').references(() => institutions.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    type: text('type', { enum: ACCOUNT_TYPES }).notNull(),
    currency: text('currency').notNull(),
    numberEnc: text('number_enc'),
    numberLast4: text('number_last4'),
    openingBalanceMinor: integer('opening_balance_minor').notNull().default(0),
    openedOn: text('opened_on').notNull(),
    archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('accounts_user_idx').on(t.userId)],
);

export const securities = sqliteTable('securities', {
  id: text('id').primaryKey(),
  symbol: text('symbol').notNull().unique(),
  name: text('name').notNull(),
  assetClass: text('asset_class', { enum: ASSET_CLASSES }).notNull(),
  currency: text('currency').notNull(),
  isBenchmark: integer('is_benchmark', { mode: 'boolean' }).notNull().default(false),
});

export const securityPrices = sqliteTable(
  'security_prices',
  {
    securityId: text('security_id')
      .notNull()
      .references(() => securities.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    priceE8: integer('price_e8').notNull(),
  },
  (t) => [primaryKey({ columns: [t.securityId, t.date] })],
);

export const fxRates = sqliteTable(
  'fx_rates',
  {
    currency: text('currency').notNull(),
    date: text('date').notNull(),
    usdPerUnitE8: integer('usd_per_unit_e8').notNull(),
  },
  (t) => [primaryKey({ columns: [t.currency, t.date] })],
);

export const importBatches = sqliteTable('import_batches', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  accountId: text('account_id')
    .notNull()
    .references(() => accounts.id, { onDelete: 'cascade' }),
  filename: text('filename').notNull(),
  format: text('format', { enum: ['csv', 'ofx', 'api'] }).notNull(),
  inserted: integer('inserted').notNull(),
  skipped: integer('skipped').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const transactions = sqliteTable(
  'transactions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    amountMinor: integer('amount_minor').notNull(),
    description: text('description').notNull(),
    category: text('category'),
    kind: text('kind', { enum: TXN_KINDS }).notNull(),
    securityId: text('security_id').references(() => securities.id),
    quantityE8: integer('quantity_e8'),
    fitid: text('fitid'),
    dedupeKey: text('dedupe_key').notNull(),
    importBatchId: text('import_batch_id').references(() => importBatches.id, { onDelete: 'set null' }),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('txn_dedupe_idx').on(t.accountId, t.dedupeKey),
    index('txn_account_date_idx').on(t.accountId, t.date),
  ],
);

export const holdings = sqliteTable(
  'holdings',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    securityId: text('security_id')
      .notNull()
      .references(() => securities.id),
    quantityE8: integer('quantity_e8').notNull(),
    costBasisMinor: integer('cost_basis_minor').notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.securityId] })],
);

export const valuations = sqliteTable(
  'valuations',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    valueMinor: integer('value_minor').notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.date] })],
);

export const balanceSnapshots = sqliteTable(
  'balance_snapshots',
  {
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    balanceMinor: integer('balance_minor').notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.date] })],
);

export const targetAllocations = sqliteTable(
  'target_allocations',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    assetClass: text('asset_class', { enum: ASSET_CLASSES }).notNull(),
    weightBp: integer('weight_bp').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.assetClass] })],
);

export const dataKeys = sqliteTable(
  'data_keys',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    wrappedKey: text('wrapped_key').notNull(),
    kekId: text('kek_id').notNull(),
    createdAt: integer('created_at').notNull(),
    retiredAt: integer('retired_at'),
  },
  (t) => [index('data_keys_user_idx').on(t.userId)],
);

export const lotSelections = sqliteTable(
  'lot_selections',
  {
    sellTxnId: integer('sell_txn_id')
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    buyTxnId: integer('buy_txn_id')
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    quantityE8: integer('quantity_e8').notNull(),
  },
  (t) => [primaryKey({ columns: [t.sellTxnId, t.buyTxnId] })],
);

export const budgets = sqliteTable(
  'budgets',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    category: text('category').notNull(),
    monthlyLimitMinor: integer('monthly_limit_minor').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.category] })],
);

export const shareLinks = sqliteTable(
  'share_links',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    label: text('label').notNull(),
    expiresAt: integer('expires_at').notNull(),
    revokedAt: integer('revoked_at'),
    lastUsedAt: integer('last_used_at'),
    useCount: integer('use_count').notNull().default(0),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('share_user_idx').on(t.userId)],
);

export const bankConnections = sqliteTable('bank_connections', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  tokenEnc: text('token_enc').notNull(),
  status: text('status', { enum: ['active', 'expired', 'error'] }).notNull().default('active'),
  lastSyncAt: integer('last_sync_at'),
  lastError: text('last_error'),
  createdAt: integer('created_at').notNull(),
});

export const linkedAccounts = sqliteTable(
  'linked_accounts',
  {
    connectionId: text('connection_id')
      .notNull()
      .references(() => bankConnections.id, { onDelete: 'cascade' }),
    externalId: text('external_id').notNull(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    lastReportedBalanceMinor: integer('last_reported_balance_minor'),
  },
  (t) => [primaryKey({ columns: [t.connectionId, t.externalId] })],
);

export const journalEntries = sqliteTable(
  'journal_entries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accountId: text('account_id').references(() => accounts.id, { onDelete: 'cascade' }),
    date: text('date').notNull(),
    description: text('description').notNull(),
    sourceTxnId: integer('source_txn_id'),
  },
  (t) => [index('journal_user_date_idx').on(t.userId, t.date), index('journal_account_idx').on(t.accountId)],
);

export const postings = sqliteTable(
  'postings',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    entryId: integer('entry_id')
      .notNull()
      .references(() => journalEntries.id, { onDelete: 'cascade' }),
    ledgerAccount: text('ledger_account').notNull(),
    amountMinor: integer('amount_minor').notNull(),
    currency: text('currency').notNull(),
  },
  (t) => [index('postings_entry_idx').on(t.entryId)],
);

export const webauthnCredentials = sqliteTable(
  'webauthn_credentials',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    publicKey: text('public_key').notNull(),
    counter: integer('counter').notNull().default(0),
    transports: text('transports'),
    name: text('name').notNull(),
    createdAt: integer('created_at').notNull(),
    lastUsedAt: integer('last_used_at'),
  },
  (t) => [index('webauthn_user_idx').on(t.userId)],
);
