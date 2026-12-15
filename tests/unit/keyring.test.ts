import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { openDatabase } from '../../src/server/db/client';
import { accounts, dataKeys, users } from '../../src/server/db/schema';
import { FieldCrypto, parseMasterKeys } from '../../src/server/lib/keyring';

function setup() {
  const db = openDatabase(':memory:');
  const userId = randomUUID();
  db.insert(users).values({ id: userId, email: `${userId}@x.test`, displayName: 'U', passwordHash: 'x' }).run();
  return { db, userId };
}

describe('envelope encryption', () => {
  it('encrypts with a per-user data key and never stores the data key in the clear', () => {
    const { db, userId } = setup();
    const k1 = randomBytes(32);
    const fc = new FieldCrypto(db, new Map([['k1', k1]]), 'k1');
    const ct = fc.encrypt(userId, 'acct', '123456789');
    expect(ct.startsWith('v2.')).toBe(true);
    expect(fc.decrypt(userId, 'acct', ct)).toBe('123456789');
    const row = db.select().from(dataKeys).get()!;
    expect(row.kekId).toBe('k1');
    expect(row.wrappedKey.startsWith('v1.')).toBe(true);
    expect(() => fc.decrypt(userId, 'totp', ct)).toThrow();
    const other = randomUUID();
    db.insert(users).values({ id: other, email: 'o@x.test', displayName: 'O', passwordHash: 'x' }).run();
    expect(() => fc.decrypt(other, 'acct', ct)).toThrow();
  });

  it('rotates the master key by rewrapping data keys, without touching field ciphertext', () => {
    const { db, userId } = setup();
    const k1 = randomBytes(32);
    const k2 = randomBytes(32);
    const ct = new FieldCrypto(db, new Map([['k1', k1]]), 'k1').encrypt(userId, 'acct', 'secret-1');

    const both = new FieldCrypto(db, new Map([['k2', k2], ['k1', k1]]), 'k2');
    expect(both.rewrapAll()).toBe(1);
    expect(db.select().from(dataKeys).get()!.kekId).toBe('k2');

    const onlyK2 = new FieldCrypto(db, new Map([['k2', k2]]), 'k2');
    expect(onlyK2.decrypt(userId, 'acct', ct)).toBe('secret-1');
  });

  it('fails clearly when the master key for a data key is missing', () => {
    const { db, userId } = setup();
    const ct = new FieldCrypto(db, new Map([['k1', randomBytes(32)]]), 'k1').encrypt(userId, 'acct', 'x');
    const fc = new FieldCrypto(db, new Map([['k9', randomBytes(32)]]), 'k9');
    expect(() => fc.decrypt(userId, 'acct', ct)).toThrow(/Master key "k1" is not configured/);
  });

  it('detects a tampered wrapped key', () => {
    const { db, userId } = setup();
    const k1 = randomBytes(32);
    const ct = new FieldCrypto(db, new Map([['k1', k1]]), 'k1').encrypt(userId, 'acct', 'x');
    const row = db.select().from(dataKeys).get()!;
    const parts = row.wrappedKey.split('.');
    const ctBytes = Buffer.from(parts[3], 'base64url');
    ctBytes[0] ^= 1;
    parts[3] = ctBytes.toString('base64url');
    db.update(dataKeys).set({ wrappedKey: parts.join('.') }).run();
    expect(() => new FieldCrypto(db, new Map([['k1', k1]]), 'k1').decrypt(userId, 'acct', ct)).toThrow();
  });

  it('rotates a user data key: re-encrypts fields and crypto-shreds the old key', () => {
    const { db, userId } = setup();
    const fc = new FieldCrypto(db, new Map([['k1', randomBytes(32)]]), 'k1');
    const accId = randomUUID();
    const oldCt = fc.encrypt(userId, 'acct', '555544443333');
    db.insert(accounts)
      .values({ id: accId, userId, name: 'A', type: 'checking', currency: 'USD', openedOn: '2026-01-01', numberEnc: oldCt })
      .run();
    db.update(users).set({ totpSecretEnc: fc.encrypt(userId, 'totp', 'JBSWY3DPEHPK3PXP') }).where(eq(users.id, userId)).run();
    const oldKeyId = db.select().from(dataKeys).get()!.id;

    expect(fc.rotateUserKey(userId).fields).toBe(2);
    const keys = db.select().from(dataKeys).all();
    expect(keys).toHaveLength(1);
    expect(keys[0].id).not.toBe(oldKeyId);
    const acc = db.select().from(accounts).where(eq(accounts.id, accId)).get()!;
    expect(acc.numberEnc).not.toBe(oldCt);
    expect(fc.decrypt(userId, 'acct', acc.numberEnc!)).toBe('555544443333');
    expect(fc.decrypt(userId, 'totp', db.select().from(users).get()!.totpSecretEnc!)).toBe('JBSWY3DPEHPK3PXP');
    fc.clearCache();
    expect(() => fc.decrypt(userId, 'acct', oldCt)).toThrow(/Data key not found/);
  });

  it('parses master key configuration', () => {
    const a = randomBytes(32).toString('base64');
    const b = randomBytes(32).toString('base64');
    const r = parseMasterKeys(`k2:${a}, k1:${b}`, undefined);
    expect(r.activeId).toBe('k2');
    expect([...r.keys.keys()]).toEqual(['k2', 'k1']);
    expect(parseMasterKeys(undefined, a).activeId).toBe('k1');
    expect(() => parseMasterKeys('k1:short', undefined)).toThrow(/32 bytes/);
    expect(() => parseMasterKeys(undefined, undefined)).toThrow();
  });
});
