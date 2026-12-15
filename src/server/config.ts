import { existsSync } from 'node:fs';
import { loadKey } from './lib/crypto';
import { parseMasterKeys } from './lib/keyring';

export interface AppConfig {
  masterKeys: Map<string, Buffer>;
  activeMasterKeyId: string;
  rpId: string;
  rpName: string;
  mockBank: boolean;
  csrfSecret: Buffer;
  production: boolean;
  allowedOrigins: string[];
  session: { idleMs: number; absoluteMs: number };
  lockout: { maxFailures: number; lockMs: number };
  rateLimit: { windowMs: number; max: number };
  resetTokenTtlMs: number;
  now: () => number;
}

export function loadEnvFile(path = '.env') {
  if (existsSync(path)) process.loadEnvFile(path);
}

export function configFromEnv(overrides: Partial<AppConfig> = {}): AppConfig {
  const production = process.env.NODE_ENV === 'production';
  const port = process.env.PORT ?? '3000';
  const mk = parseMasterKeys(process.env.VAULT_MASTER_KEYS, process.env.VAULT_ENC_KEY);
  return {
    masterKeys: mk.keys,
    activeMasterKeyId: mk.activeId,
    rpId: process.env.VAULT_RP_ID ?? 'localhost',
    rpName: 'Vault',
    mockBank: process.env.VAULT_MOCK_BANK !== '0' && !production,
    csrfSecret: loadKey(process.env.VAULT_CSRF_SECRET),
    production,
    allowedOrigins: (process.env.VAULT_ORIGINS ?? `http://localhost:${port},http://127.0.0.1:${port},http://localhost:5173`)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    session: { idleMs: 30 * 60_000, absoluteMs: 12 * 60 * 60_000 },
    lockout: { maxFailures: 5, lockMs: 15 * 60_000 },
    rateLimit: { windowMs: 15 * 60_000, max: 30 },
    resetTokenTtlMs: 30 * 60_000,
    now: () => Date.now(),
    ...overrides,
  };
}
