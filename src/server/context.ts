import type { Request } from 'express';
import type { AppConfig } from './config';
import type { DB } from './db/client';
import { FieldCrypto } from './lib/keyring';
import type { BankConnector } from './connectors/types';
import type { users, sessions } from './db/schema';

export interface Mailer {
  sendPasswordReset(email: string, resetUrl: string): void | Promise<void>;
}

export interface Ctx {
  db: DB;
  config: AppConfig;
  mailer: Mailer;
  crypto: FieldCrypto;
  connectors: Map<string, BankConnector>;
}

export function makeCtx(db: DB, config: AppConfig, mailer: Mailer, connectors: BankConnector[] = []): Ctx {
  return {
    db,
    config,
    mailer,
    crypto: new FieldCrypto(db, config.masterKeys, config.activeMasterKeyId, config.now),
    connectors: new Map(connectors.map((c) => [c.provider, c])),
  };
}

export type UserRow = typeof users.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;

export interface AuthState {
  session: SessionRow;
  user: UserRow;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthState;
      csrfBinding?: string;
    }
  }
}

export function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

export const consoleMailer: Mailer = {
  sendPasswordReset(email, url) {
    console.log(`[dev-mailer] password reset for ${email}: ${url}`);
  },
};
