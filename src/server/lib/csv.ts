import { z } from 'zod';
import { parseMoney } from '../../shared/money';
import type { ParsedTransaction } from './importTypes';

export function parseCsv(text: string, delimiter?: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const delim = delimiter ?? detectDelimiter(src);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw new Error('Unterminated quoted field');
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ''));
}

function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const candidates = [',', ';', '\t', '|'];
  let best = ',';
  let bestCount = -1;
  for (const c of candidates) {
    const n = firstLine.split(c).length - 1;
    if (n > bestCount) {
      best = c;
      bestCount = n;
    }
  }
  return best;
}

export const csvMappingSchema = z
  .object({
    hasHeader: z.boolean().default(true),
    date: z.number().int().min(0),
    dateFormat: z.enum(['YYYY-MM-DD', 'MM/DD/YYYY', 'DD/MM/YYYY', 'DD.MM.YYYY']),
    description: z.number().int().min(0),
    amount: z.number().int().min(0).optional(),
    debit: z.number().int().min(0).optional(),
    credit: z.number().int().min(0).optional(),
    fitid: z.number().int().min(0).optional(),
    category: z.number().int().min(0).optional(),
    decimalSeparator: z.enum(['.', ',']).default('.'),
    invertSign: z.boolean().default(false),
  })
  .refine((m) => m.amount !== undefined || (m.debit !== undefined && m.credit !== undefined), {
    message: 'Map either an amount column or both debit and credit columns',
  });

export type CsvMapping = z.infer<typeof csvMappingSchema>;

export function parseDate(value: string, format: CsvMapping['dateFormat']): string {
  const v = value.trim();
  let y: number, m: number, d: number;
  const nums = v.split(/[-/.]/).map((p) => Number(p));
  if (nums.length !== 3 || nums.some((n) => !Number.isInteger(n))) throw new Error(`Invalid date "${value}"`);
  if (format === 'YYYY-MM-DD') [y, m, d] = nums;
  else if (format === 'MM/DD/YYYY') [m, d, y] = nums;
  else [d, m, y] = nums;
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new Error(`Invalid date "${value}"`);
  }
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export interface CsvResult {
  rows: ParsedTransaction[];
  errors: { line: number; message: string }[];
}

export function mapCsv(text: string, mapping: CsvMapping, currency: string): CsvResult {
  const all = parseCsv(text);
  const data = mapping.hasHeader ? all.slice(1) : all;
  const offset = mapping.hasHeader ? 2 : 1;
  const rows: ParsedTransaction[] = [];
  const errors: { line: number; message: string }[] = [];
  const opts = { decimalSeparator: mapping.decimalSeparator };
  data.forEach((cols, i) => {
    try {
      const cell = (idx: number | undefined) => (idx === undefined ? '' : (cols[idx] ?? '').trim());
      let amount: number;
      if (mapping.amount !== undefined) {
        amount = parseMoney(cell(mapping.amount), currency, opts);
      } else {
        const debit = cell(mapping.debit);
        const credit = cell(mapping.credit);
        const d = debit ? Math.abs(parseMoney(debit, currency, opts)) : 0;
        const c = credit ? Math.abs(parseMoney(credit, currency, opts)) : 0;
        if (!debit && !credit) throw new Error('Row has neither debit nor credit');
        amount = c - d;
      }
      if (mapping.invertSign) amount = -amount;
      const description = cell(mapping.description);
      if (!description) throw new Error('Missing description');
      rows.push({
        date: parseDate(cell(mapping.date), mapping.dateFormat),
        amountMinor: amount,
        description: description.slice(0, 200),
        fitid: cell(mapping.fitid) || undefined,
        category: cell(mapping.category) || undefined,
      });
    } catch (e) {
      errors.push({ line: i + offset, message: (e as Error).message });
    }
  });
  return { rows, errors };
}
