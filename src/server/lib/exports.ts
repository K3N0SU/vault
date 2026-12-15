import { and, asc, eq, gte, inArray, lt, lte } from 'drizzle-orm';
import type { DB } from '../db/client';
import { accounts, transactions } from '../db/schema';
import { formatMoney } from '../../shared/money';
import { PdfDoc } from './pdf';
import type { AccountRow } from './snapshots';

export function csvCell(v: string | number | null, isText = true): string {
  if (v === null) return '';
  let s = String(v);
  if (isText && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function transactionsCsv(db: DB, accs: AccountRow[], from?: string, to?: string): string {
  const byId = new Map(accs.map((a) => [a.id, a]));
  const conds = [inArray(transactions.accountId, accs.length ? accs.map((a) => a.id) : ['-'])];
  if (from) conds.push(gte(transactions.date, from));
  if (to) conds.push(lte(transactions.date, to));
  const rows = db.select().from(transactions).where(and(...conds)).orderBy(asc(transactions.date), asc(transactions.id)).all();
  const lines = ['date,account,description,category,kind,amount,currency'];
  for (const t of rows) {
    const a = byId.get(t.accountId)!;
    const amount = (t.amountMinor / 10 ** (a.currency === 'JPY' ? 0 : 2)).toFixed(a.currency === 'JPY' ? 0 : 2);
    lines.push([csvCell(t.date, false), csvCell(a.name), csvCell(t.description), csvCell(t.category), csvCell(t.kind, false), csvCell(amount, false), csvCell(a.currency, false)].join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

export interface StatementData {
  account: AccountRow;
  month: string;
  openingMinor: number;
  closingMinor: number;
  creditsMinor: number;
  debitsMinor: number;
  rows: { date: string; description: string; amountMinor: number; balanceMinor: number }[];
}

export function statementData(db: DB, account: AccountRow, month: string): StatementData {
  const start = `${month}-01`;
  const [y, m] = month.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  const before = db
    .select({ a: transactions.amountMinor })
    .from(transactions)
    .where(and(eq(transactions.accountId, account.id), lt(transactions.date, start)))
    .all();
  const opening = account.openingBalanceMinor + before.reduce((s, r) => s + r.a, 0);
  const txs = db
    .select()
    .from(transactions)
    .where(and(eq(transactions.accountId, account.id), gte(transactions.date, start), lt(transactions.date, next)))
    .orderBy(asc(transactions.date), asc(transactions.id))
    .all();
  let bal = opening;
  const rows = txs.map((t) => {
    bal += t.amountMinor;
    return { date: t.date, description: t.description, amountMinor: t.amountMinor, balanceMinor: bal };
  });
  return {
    account,
    month,
    openingMinor: opening,
    closingMinor: bal,
    creditsMinor: txs.filter((t) => t.amountMinor > 0).reduce((s, t) => s + t.amountMinor, 0),
    debitsMinor: txs.filter((t) => t.amountMinor < 0).reduce((s, t) => s + t.amountMinor, 0),
    rows,
  };
}

export function statementPdf(d: StatementData, ownerName: string, generatedOn: string): Buffer {
  const pdf = new PdfDoc();
  const cur = d.account.currency;
  const fm = (v: number) => formatMoney(v, cur);
  const L = 48;
  const R = pdf.width - 48;
  const ink: [number, number, number] = [0.06, 0.11, 0.15];
  const muted: [number, number, number] = [0.4, 0.45, 0.5];

  const header = (first: boolean) => {
    pdf.rect(0, pdf.height - 64, pdf.width, 64, [0.05, 0.11, 0.15]);
    pdf.text(L, pdf.height - 40, 'Vault', { size: 18, bold: true, color: [1, 1, 1] });
    pdf.text(R, pdf.height - 40, first ? 'Account statement' : 'Account statement (continued)', { size: 11, color: [0.8, 0.86, 0.9], align: 'right' });
  };

  pdf.addPage();
  header(true);
  let y = pdf.height - 100;
  pdf.text(L, y, d.account.name, { size: 14, bold: true, color: ink });
  pdf.text(R, y, `Period: ${d.month}`, { size: 10, color: muted, align: 'right' });
  y -= 16;
  pdf.text(L, y, `${ownerName}${d.account.numberLast4 ? `  -  account ending ${d.account.numberLast4}` : ''}  -  ${cur}`, { size: 10, color: muted });
  y -= 30;

  const boxes: [string, number][] = [
    ['Opening balance', d.openingMinor],
    ['Money in', d.creditsMinor],
    ['Money out', d.debitsMinor],
    ['Closing balance', d.closingMinor],
  ];
  const bw = (R - L - 30) / 4;
  boxes.forEach(([label, v], i) => {
    const x = L + i * (bw + 10);
    pdf.rect(x, y - 38, bw, 48, [0.95, 0.96, 0.97]);
    pdf.text(x + 10, y - 6, label, { size: 8.5, color: muted });
    pdf.text(x + 10, y - 26, fm(v), { size: 12, bold: true, color: ink });
  });
  y -= 70;

  const cols = { date: L, desc: L + 72, amt: R - 110, bal: R };
  const tableHead = () => {
    pdf.text(cols.date, y, 'DATE', { size: 8, bold: true, color: muted });
    pdf.text(cols.desc, y, 'DESCRIPTION', { size: 8, bold: true, color: muted });
    pdf.text(cols.amt, y, 'AMOUNT', { size: 8, bold: true, color: muted, align: 'right' });
    pdf.text(cols.bal, y, 'BALANCE', { size: 8, bold: true, color: muted, align: 'right' });
    y -= 8;
    pdf.line(L, y, R, y, 0.75);
    y -= 14;
  };
  tableHead();
  if (d.rows.length === 0) pdf.text(L, y, 'No transactions in this period.', { size: 10, color: muted });
  for (const r of d.rows) {
    if (y < 72) {
      pdf.addPage();
      header(false);
      y = pdf.height - 100;
      tableHead();
    }
    pdf.text(cols.date, y, r.date, { size: 9, color: ink });
    pdf.text(cols.desc, y, r.description.length > 52 ? r.description.slice(0, 51) + '...' : r.description, { size: 9, color: ink });
    pdf.text(cols.amt, y, fm(r.amountMinor), { size: 9, color: r.amountMinor < 0 ? [0.7, 0.18, 0.15] : [0.05, 0.45, 0.25], align: 'right' });
    pdf.text(cols.bal, y, fm(r.balanceMinor), { size: 9, color: ink, align: 'right' });
    y -= 6;
    pdf.line(L, y, R, y, 0.92, 0.4);
    y -= 12;
  }
  pdf.text(L, 36, `Generated by Vault on ${generatedOn}. Figures come from the data stored in Vault, which for the demo is synthetic.`, { size: 7.5, color: muted });
  return pdf.toBuffer();
}

export function ownerAccountsById(db: DB, ownerId: string, id: string) {
  return db.select().from(accounts).where(and(eq(accounts.id, id), eq(accounts.userId, ownerId))).get();
}
