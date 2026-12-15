import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, hotp, otpauthUrl, totp, verifyTotp } from '../../src/server/lib/totp';

const sha1Key = Buffer.from('12345678901234567890');
const sha256Key = Buffer.from('12345678901234567890123456789012');
const sha512Key = Buffer.from('1234567890123456789012345678901234567890123456789012345678901234');

describe('RFC 4226 HOTP', () => {
  it('matches Appendix D test values', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expected.forEach((code, counter) => expect(hotp(sha1Key, counter)).toBe(code));
  });
});

describe('RFC 6238 TOTP', () => {
  it.each([
    [59, '94287082', '46119246', '90693936'],
    [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'],
    [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'],
    [20000000000, '65353130', '77737706', '47863826'],
  ])('T=%i', (t, s1, s256, s512) => {
    expect(totp(sha1Key, t * 1000, 8, 'sha1')).toBe(s1);
    expect(totp(sha256Key, t * 1000, 8, 'sha256')).toBe(s256);
    expect(totp(sha512Key, t * 1000, 8, 'sha512')).toBe(s512);
  });

  it('accepts one step of clock skew and rejects more', () => {
    const now = 1_700_000_000_000;
    const prev = totp(sha1Key, now - 30_000);
    const old = totp(sha1Key, now - 90_000);
    expect(verifyTotp(sha1Key, totp(sha1Key, now), now)).not.toBeNull();
    expect(verifyTotp(sha1Key, prev, now)).not.toBeNull();
    expect(verifyTotp(sha1Key, old, now)).toBeNull();
    expect(verifyTotp(sha1Key, 'abcdef', now)).toBeNull();
  });

  it('rejects a replayed code', () => {
    const now = 1_700_000_000_000;
    const code = totp(sha1Key, now);
    const counter = verifyTotp(sha1Key, code, now)!;
    expect(verifyTotp(sha1Key, code, now, { lastUsedCounter: counter })).toBeNull();
  });
});

describe('base32', () => {
  it('matches RFC 4648 vectors', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Encode(Buffer.from('f'))).toBe('MY');
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar');
    expect(base32Decode('mzxw 6ytb oi====').toString()).toBe('foobar');
    expect(() => base32Decode('0189')).toThrow();
  });

  it('builds an otpauth URI', () => {
    const url = otpauthUrl('JBSWY3DPEHPK3PXP', 'user@example.test');
    expect(url).toBe(
      'otpauth://totp/Vault%3Auser%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=Vault&algorithm=SHA1&digits=6&period=30',
    );
  });
});
