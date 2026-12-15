import { parseMoney } from '../../shared/money';
import type { ParsedTransaction } from './importTypes';

export interface OfxStatement {
  currency: string;
  accountId?: string;
  accountType?: string;
  ledgerBalanceMinor?: number;
  ledgerBalanceDate?: string;
  transactions: (ParsedTransaction & { type?: string })[];
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function leaf(block: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i').exec(block);
  return m ? decodeEntities(m[1].trim()) : undefined;
}

export function parseOfxDate(v: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(v.trim());
  if (!m) throw new Error(`Invalid OFX date "${v}"`);
  const [, y, mo, d] = m;
  const dt = new Date(Date.UTC(+y, +mo - 1, +d));
  if (dt.getUTCMonth() !== +mo - 1 || dt.getUTCDate() !== +d) throw new Error(`Invalid OFX date "${v}"`);
  return `${y}-${mo}-${d}`;
}

export function parseOfx(text: string): OfxStatement {
  const body = text.includes('<OFX>') || text.includes('<ofx>') ? text.slice(text.search(/<OFX>/i)) : null;
  if (!body) throw new Error('Not an OFX/QFX document (no <OFX> element)');
  const currency = (leaf(body, 'CURDEF') ?? 'USD').toUpperCase();
  const accountId = leaf(body, 'ACCTID');
  const accountType = leaf(body, 'ACCTTYPE') ?? (/<CCACCTFROM>/i.test(body) ? 'CREDITCARD' : undefined);

  const transactions: OfxStatement['transactions'] = [];
  const re = /<STMTTRN>([\s\S]*?)<\/STMTTRN>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const block = m[1];
    const amt = leaf(block, 'TRNAMT');
    const posted = leaf(block, 'DTPOSTED');
    if (amt === undefined || posted === undefined) throw new Error('STMTTRN missing TRNAMT or DTPOSTED');
    const name = leaf(block, 'NAME') ?? leaf(block, 'PAYEE') ?? '';
    const memo = leaf(block, 'MEMO') ?? '';
    const description = (name && memo && memo !== name ? `${name} - ${memo}` : name || memo || 'Transaction').slice(0, 200);
    transactions.push({
      date: parseOfxDate(posted),
      amountMinor: parseMoney(amt, currency),
      description,
      fitid: leaf(block, 'FITID') || undefined,
      type: leaf(block, 'TRNTYPE'),
    });
  }

  let ledgerBalanceMinor: number | undefined;
  let ledgerBalanceDate: string | undefined;
  const ledger = /<LEDGERBAL>([\s\S]*?)<\/LEDGERBAL>/i.exec(body);
  if (ledger) {
    const bal = leaf(ledger[1], 'BALAMT');
    const asOf = leaf(ledger[1], 'DTASOF');
    if (bal !== undefined) ledgerBalanceMinor = parseMoney(bal, currency);
    if (asOf) ledgerBalanceDate = parseOfxDate(asOf);
  }
  return { currency, accountId, accountType, ledgerBalanceMinor, ledgerBalanceDate, transactions };
}
