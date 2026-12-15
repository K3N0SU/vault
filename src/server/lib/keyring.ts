import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, isNull, ne } from 'drizzle-orm';
import type { DB } from '../db/client';
import { accounts, bankConnections, dataKeys, users } from '../db/schema';
import { decryptField, encryptField } from './crypto';

export function parseMasterKeys(raw: string | undefined, legacy: string | undefined): { keys: Map<string, Buffer>; activeId: string } {
  const keys = new Map<string, Buffer>();
  let activeId = '';
  if (raw) {
    for (const part of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
      const i = part.indexOf(':');
      if (i < 1) throw new Error('VAULT_MASTER_KEYS entries must look like "<id>:<base64 key>"');
      const id = part.slice(0, i);
      const key = Buffer.from(part.slice(i + 1), 'base64');
      if (key.length !== 32) throw new Error(`Master key ${id} must decode to 32 bytes`);
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) throw new Error(`Invalid master key id ${id}`);
      keys.set(id, key);
      activeId ||= id;
    }
  } else if (legacy) {
    const key = Buffer.from(legacy, 'base64');
    if (key.length !== 32) throw new Error('VAULT_ENC_KEY must decode to 32 bytes');
    keys.set('k1', key);
    activeId = 'k1';
  }
  if (!activeId) throw new Error('Set VAULT_MASTER_KEYS (first entry is the active key)');
  return { keys, activeId };
}

export type FieldPurpose = 'acct' | 'totp' | 'bank';

export class FieldCrypto {
  private cache = new Map<string, Buffer>();

  constructor(
    private db: DB,
    private keks: Map<string, Buffer>,
    private activeKekId: string,
    private now: () => number = Date.now,
  ) {}

  private wrapAad(dekId: string, userId: string) {
    return `dek:${dekId}:${userId}`;
  }

  private kek(id: string): Buffer {
    const k = this.keks.get(id);
    if (!k) throw new Error(`Master key "${id}" is not configured; cannot unwrap data key`);
    return k;
  }

  private unwrap(row: typeof dataKeys.$inferSelect): Buffer {
    const hit = this.cache.get(row.id);
    if (hit) return hit;
    const key = Buffer.from(decryptField(this.kek(row.kekId), row.wrappedKey, this.wrapAad(row.id, row.userId)), 'base64');
    this.cache.set(row.id, key);
    return key;
  }

  private createDek(userId: string) {
    const id = randomUUID();
    const key = randomBytes(32);
    this.db
      .insert(dataKeys)
      .values({
        id,
        userId,
        kekId: this.activeKekId,
        wrappedKey: encryptField(this.kek(this.activeKekId), key.toString('base64'), this.wrapAad(id, userId)),
        createdAt: this.now(),
      })
      .run();
    this.cache.set(id, key);
    return { id, key };
  }

  private activeDek(userId: string) {
    const row = this.db
      .select()
      .from(dataKeys)
      .where(and(eq(dataKeys.userId, userId), isNull(dataKeys.retiredAt)))
      .get();
    return row ? { id: row.id, key: this.unwrap(row) } : this.createDek(userId);
  }

  encrypt(userId: string, purpose: FieldPurpose, plaintext: string): string {
    const dek = this.activeDek(userId);
    return `v2.${dek.id}.${encryptField(dek.key, plaintext, `${purpose}:${userId}`).slice(3)}`;
  }

  decrypt(userId: string, purpose: FieldPurpose, payload: string): string {
    const parts = payload.split('.');
    if (parts[0] !== 'v2' || parts.length !== 5) throw new Error('Unsupported ciphertext format');
    const row = this.db.select().from(dataKeys).where(eq(dataKeys.id, parts[1])).get();
    if (!row || row.userId !== userId) throw new Error('Data key not found for this user');
    return decryptField(this.unwrap(row), `v1.${parts.slice(2).join('.')}`, `${purpose}:${userId}`);
  }

  rewrapAll(): number {
    const rows = this.db.select().from(dataKeys).where(ne(dataKeys.kekId, this.activeKekId)).all();
    for (const row of rows) {
      const key = this.unwrap(row);
      this.db
        .update(dataKeys)
        .set({
          kekId: this.activeKekId,
          wrappedKey: encryptField(this.kek(this.activeKekId), key.toString('base64'), this.wrapAad(row.id, row.userId)),
        })
        .where(eq(dataKeys.id, row.id))
        .run();
    }
    return rows.length;
  }

  rotateUserKey(userId: string): { fields: number } {
    let fields = 0;
    this.db.transaction(() => {
      const old = this.db.select().from(dataKeys).where(and(eq(dataKeys.userId, userId), isNull(dataKeys.retiredAt))).all();
      const user = this.db.select().from(users).where(eq(users.id, userId)).get();
      const accs = this.db.select().from(accounts).where(eq(accounts.userId, userId)).all();
      const conns = this.db.select().from(bankConnections).where(eq(bankConnections.userId, userId)).all();
      const plain = {
        totp: user?.totpSecretEnc ? this.decrypt(userId, 'totp', user.totpSecretEnc) : null,
        accts: accs.filter((a) => a.numberEnc).map((a) => [a.id, this.decrypt(userId, 'acct', a.numberEnc!)] as const),
        conns: conns.map((c) => [c.id, this.decrypt(userId, 'bank', c.tokenEnc)] as const),
      };
      for (const o of old) {
        this.db.delete(dataKeys).where(eq(dataKeys.id, o.id)).run();
        this.cache.delete(o.id);
      }
      this.createDek(userId);
      if (plain.totp) {
        this.db.update(users).set({ totpSecretEnc: this.encrypt(userId, 'totp', plain.totp) }).where(eq(users.id, userId)).run();
        fields++;
      }
      for (const [id, v] of plain.accts) {
        this.db.update(accounts).set({ numberEnc: this.encrypt(userId, 'acct', v) }).where(eq(accounts.id, id)).run();
        fields++;
      }
      for (const [id, v] of plain.conns) {
        this.db.update(bankConnections).set({ tokenEnc: this.encrypt(userId, 'bank', v) }).where(eq(bankConnections.id, id)).run();
        fields++;
      }
    });
    return { fields };
  }

  clearCache() {
    this.cache.clear();
  }
}
