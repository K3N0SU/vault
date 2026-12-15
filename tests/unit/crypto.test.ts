import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { decryptField, encryptField, loadKey } from '../../src/server/lib/crypto';

const key = randomBytes(32);

describe('AES-256-GCM field encryption', () => {
  it('round-trips and uses a fresh IV each time', () => {
    const a = encryptField(key, '123456789012', 'acct:u1');
    const b = encryptField(key, '123456789012', 'acct:u1');
    expect(a).not.toBe(b);
    expect(a).not.toContain('123456789012');
    expect(decryptField(key, a, 'acct:u1')).toBe('123456789012');
  });

  it('detects tampering', () => {
    const c = encryptField(key, 'secret', 'acct:u1');
    const [v, iv, tag, ct] = c.split('.');
    const flipped = Buffer.from(ct, 'base64url');
    flipped[0] ^= 1;
    expect(() => decryptField(key, [v, iv, tag, flipped.toString('base64url')].join('.'), 'acct:u1')).toThrow();
  });

  it('refuses ciphertext moved to another owner (AAD mismatch)', () => {
    const c = encryptField(key, 'secret', 'acct:u1');
    expect(() => decryptField(key, c, 'acct:u2')).toThrow();
  });

  it('refuses the wrong key', () => {
    const c = encryptField(key, 'secret', 'x');
    expect(() => decryptField(randomBytes(32), c, 'x')).toThrow();
  });

  it('validates key material', () => {
    expect(() => loadKey(undefined)).toThrow();
    expect(() => loadKey(randomBytes(16).toString('base64'))).toThrow(/32 bytes/);
    expect(loadKey(randomBytes(32).toString('base64')).length).toBe(32);
  });
});
