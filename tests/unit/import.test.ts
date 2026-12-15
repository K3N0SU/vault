import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { csvMappingSchema, mapCsv, parseCsv, parseDate } from '../../src/server/lib/csv';
import { parseOfx } from '../../src/server/lib/ofx';
import { categorize, dedupeKeys } from '../../src/server/lib/importer';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

describe('parseCsv', () => {
  it('handles quotes, escaped quotes, embedded newlines and CRLF', () => {
    const rows = parseCsv('a,b,c\r\n"x, y","he said ""hi""","line1\nline2"\r\n1,2,3\n');
    expect(rows).toEqual([
      ['a', 'b', 'c'],
      ['x, y', 'he said "hi"', 'line1\nline2'],
      ['1', '2', '3'],
    ]);
  });

  it('detects semicolon and tab delimiters', () => {
    expect(parseCsv('a;b\n1;2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('rejects an unterminated quote', () => {
    expect(() => parseCsv('a,"b\n1,2')).toThrow(/Unterminated/);
  });
});

describe('parseDate', () => {
  it('parses the supported formats and rejects impossible dates', () => {
    expect(parseDate('2025-02-28', 'YYYY-MM-DD')).toBe('2025-02-28');
    expect(parseDate('02/03/2025', 'MM/DD/YYYY')).toBe('2025-02-03');
    expect(parseDate('02/03/2025', 'DD/MM/YYYY')).toBe('2025-03-02');
    expect(parseDate('31.12.24', 'DD.MM.YYYY')).toBe('2024-12-31');
    expect(() => parseDate('2025-02-30', 'YYYY-MM-DD')).toThrow();
    expect(() => parseDate('13/01/2025', 'MM/DD/YYYY')).toThrow();
  });
});

describe('mapCsv', () => {
  it('maps a single signed amount column', () => {
    const csv = 'Date,Payee,Amount,Ref\n2025-11-03,Fresh Market,-84.17,A1\n2025-11-15,Payroll,"3,425.00",A2\n';
    const mapping = csvMappingSchema.parse({ date: 0, dateFormat: 'YYYY-MM-DD', description: 1, amount: 2, fitid: 3 });
    const out = mapCsv(csv, mapping, 'USD');
    expect(out.errors).toEqual([]);
    expect(out.rows).toEqual([
      { date: '2025-11-03', amountMinor: -8417, description: 'Fresh Market', fitid: 'A1', category: undefined },
      { date: '2025-11-15', amountMinor: 342500, description: 'Payroll', fitid: 'A2', category: undefined },
    ]);
  });

  it('maps debit/credit columns with comma decimals and reports bad rows by line', () => {
    const csv = 'Datum;Text;Soll;Haben\n03.11.2025;Miete;1.200,00;\n04.11.2025;Gehalt;;2.500,50\n05.11.2025;Kaputt;abc;\n';
    const mapping = csvMappingSchema.parse({
      date: 0,
      dateFormat: 'DD.MM.YYYY',
      description: 1,
      debit: 2,
      credit: 3,
      decimalSeparator: ',',
    });
    const out = mapCsv(csv, mapping, 'EUR');
    expect(out.rows.map((r) => r.amountMinor)).toEqual([-120000, 250050]);
    expect(out.errors).toHaveLength(1);
    expect(out.errors[0].line).toBe(4);
  });

  it('requires an amount mapping', () => {
    expect(csvMappingSchema.safeParse({ date: 0, dateFormat: 'YYYY-MM-DD', description: 1 }).success).toBe(false);
  });
});

describe('parseOfx', () => {
  it('reads an OFX 1.x SGML bank statement', () => {
    const st = parseOfx(fixture('checking.ofx'));
    expect(st.currency).toBe('USD');
    expect(st.accountId).toBe('900000004421');
    expect(st.accountType).toBe('CHECKING');
    expect(st.ledgerBalanceMinor).toBe(512033);
    expect(st.ledgerBalanceDate).toBe('2025-11-30');
    expect(st.transactions).toHaveLength(3);
    expect(st.transactions[0]).toMatchObject({
      date: '2025-11-03',
      amountMinor: -8417,
      fitid: '202511030001',
      description: 'FRESH MARKET GROCERY - Card purchase',
      type: 'DEBIT',
    });
    expect(st.transactions[2].description).toBe('Smith & Sons Hardware');
  });

  it('reads an OFX 2.x XML credit card statement (QFX)', () => {
    const st = parseOfx(fixture('card.qfx'));
    expect(st.currency).toBe('EUR');
    expect(st.accountType).toBe('CREDITCARD');
    expect(st.transactions.map((t) => [t.date, t.amountMinor, t.fitid])).toEqual([
      ['2025-10-02', -4590, 'CC-77'],
      ['2025-10-10', 50000, 'CC-78'],
    ]);
    expect(st.ledgerBalanceMinor).toBe(-120010);
  });

  it('rejects non-OFX input and bad dates', () => {
    expect(() => parseOfx('Date,Amount\n')).toThrow(/Not an OFX/);
    expect(() => parseOfx('<OFX><STMTTRN><TRNAMT>1.00<DTPOSTED>20251340</STMTTRN></OFX>')).toThrow(/Invalid OFX date/);
  });
});

describe('dedupe keys', () => {
  it('prefers FITID and is stable across re-parses', () => {
    const a = dedupeKeys(parseOfx(fixture('checking.ofx')).transactions);
    const b = dedupeKeys(parseOfx(fixture('checking.ofx')).transactions);
    expect(a).toEqual(b);
    expect(a[0]).toBe('fitid:202511030001');
  });

  it('keeps identical same-day rows distinct without a FITID', () => {
    const row = { date: '2025-01-01', amountMinor: -500, description: 'Coffee' };
    const keys = dedupeKeys([row, { ...row }, { ...row, description: '  coffee ' }]);
    expect(new Set(keys).size).toBe(3);
    expect(dedupeKeys([row])[0]).toBe(keys[0]);
  });

  it('categorizes common descriptions', () => {
    expect(categorize('FRESH MARKET GROCERY')).toBe('Groceries');
    expect(categorize('ACME PAYROLL')).toBe('Salary');
    expect(categorize('Unknown thing')).toBeNull();
  });
});
