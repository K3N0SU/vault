import { describe, expect, it } from 'vitest';
import {
  allocateMinor,
  convertMinor,
  formatMoney,
  marketValueMinor,
  minorToDecimalString,
  mulDivRound,
  parseDecimal,
  parseMoney,
} from '../../src/shared/money';

describe('parseMoney', () => {
  it.each([
    ['1234.56', 'USD', 123456],
    ['1,234.56', 'USD', 123456],
    ['-0.01', 'USD', -1],
    ['(40.00)', 'USD', -4000],
    ['$ 7', 'USD', 700],
    ['12.5', 'USD', 1250],
    ['15-', 'USD', -1500],
    ['+3.10', 'EUR', 310],
    ['1500', 'JPY', 1500],
    ['0.10', 'USD', 10],
  ])('%s %s -> %i', (input, cur, expected) => {
    expect(parseMoney(input, cur)).toBe(expected);
  });

  it('never goes through floating point', () => {
    expect(parseMoney('0.29', 'USD')).toBe(29);
    expect(() => parseMoney('1.005', 'USD')).toThrow(/decimal places/);
    expect(parseMoney('1.000', 'USD')).toBe(100);
  });

  it('supports comma decimal separators', () => {
    expect(parseMoney('1.234,56', 'EUR', { decimalSeparator: ',' })).toBe(123456);
    expect(parseMoney('-7,5', 'EUR', { decimalSeparator: ',' })).toBe(-750);
  });

  it('rejects garbage', () => {
    for (const bad of ['', 'abc', '1.2.3', '--', '.']) expect(() => parseMoney(bad, 'USD')).toThrow();
    expect(() => parseMoney('1', 'XYZ')).toThrow(/Unsupported/);
  });

  it('handles values beyond float precision as BigInt', () => {
    expect(parseDecimal('123456789012345678.12345678', 8)).toBe(12345678901234567812345678n);
  });
});

describe('formatting', () => {
  it('formats minor units exactly', () => {
    expect(minorToDecimalString(-123456, 'USD')).toBe('-1234.56');
    expect(minorToDecimalString(5, 'USD')).toBe('0.05');
    expect(minorToDecimalString(1500, 'JPY')).toBe('1500');
    expect(formatMoney(123456789, 'USD')).toBe('$1,234,567.89');
    expect(formatMoney(-5, 'USD')).toBe('-$0.05');
    expect(formatMoney(9_007_199_254_740_991, 'USD')).toBe('$90,071,992,547,409.91');
  });
});

describe('integer arithmetic', () => {
  it('rounds half to even', () => {
    expect(mulDivRound(5n, 1n, 2n)).toBe(2n);
    expect(mulDivRound(7n, 1n, 2n)).toBe(4n);
    expect(mulDivRound(-5n, 1n, 2n)).toBe(-2n);
    expect(mulDivRound(10n, 1n, 3n)).toBe(3n);
  });

  it('computes market value from 1e8-scaled quantity and price', () => {
    expect(marketValueMinor(50_000_000n, 6_400_012_345_678n, 'USD')).toBe(3_200_006);
    expect(marketValueMinor(300_000_000n, 1_000_500_000n, 'USD')).toBe(3002);
  });

  it('converts between currencies through USD rates', () => {
    const rates: Record<string, bigint> = { USD: 100_000_000n, EUR: 108_000_000n, JPY: 670_000n };
    const r = (c: string) => rates[c];
    expect(convertMinor(10_000, 'EUR', 'USD', r)).toBe(10_800);
    expect(convertMinor(10_800, 'USD', 'EUR', r)).toBe(10_000);
    expect(convertMinor(10_000, 'USD', 'JPY', r)).toBe(14_925);
    expect(convertMinor(1000, 'USD', 'USD', r)).toBe(1000);
  });

  it('allocates without losing a cent', () => {
    expect(allocateMinor(100, [1, 1, 1])).toEqual([34, 33, 33]);
    const parts = allocateMinor(1_000_001, [6000, 3000, 1000]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(1_000_001);
    expect(allocateMinor(-100, [1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(-100);
  });
});
