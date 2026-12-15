import { useMemo, useState } from 'react';
import { api } from '../api';
import { useApi } from '../hooks';
import { dateTime, money } from '../format';
import { Alert, Card, Field, PageHead, Seg } from '../ui';

interface Preview { total: number; duplicates: number; errors: { line: number; message: string }[]; warning: string | null; rows: { date: string; amountMinor: number; description: string; category?: string; fitid?: string; duplicate: boolean }[] }
type Mapping = { hasHeader: boolean; date: number; dateFormat: string; description: number; amount?: number; debit?: number; credit?: number; fitid?: number; category?: number; decimalSeparator: '.' | ','; invertSign: boolean };

function splitLine(line: string): string[] {
  const delim = (line.match(/;/g)?.length ?? 0) > (line.match(/,/g)?.length ?? 0) ? ';' : line.includes('\t') ? '\t' : ',';
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === delim && !q) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

export default function ImportPage() {
  const accts = useApi<{ accounts: { id: string; name: string; currency: string; type: string }[] }>('/accounts');
  const history = useApi<{ id: string; filename: string; format: string; inserted: number; skipped: number; createdAt: number; accountId: string }[]>('/imports');
  const [format, setFormat] = useState<'csv' | 'ofx'>('csv');
  const [accountId, setAccountId] = useState('');
  const [file, setFile] = useState<{ name: string; content: string } | null>(null);
  const [mapping, setMapping] = useState<Mapping>({ hasHeader: true, date: 0, dateFormat: 'YYYY-MM-DD', description: 1, amount: 2, decimalSeparator: '.', invertSign: false });
  const [amountMode, setAmountMode] = useState<'single' | 'split'>('single');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success' | 'warn'; text: string } | null>(null);

  const header = useMemo(() => (file && format === 'csv' ? splitLine(file.content.split(/\r?\n/)[0] ?? '') : []), [file, format]);
  const cols = header.map((h, i) => ({ i, label: mapping.hasHeader ? `${i + 1}: ${h.trim() || '(blank)'}` : `Column ${i + 1}` }));
  const effective = { ...mapping, ...(amountMode === 'single' ? { debit: undefined, credit: undefined } : { amount: undefined }) };
  const body = file && accountId ? (format === 'csv' ? { format, accountId, filename: file.name, content: file.content, mapping: effective } : { format, accountId, filename: file.name, content: file.content }) : null;

  async function onFile(f: File | undefined) {
    if (!f) return;
    if (f.size > 2_000_000) return setMsg({ kind: 'error', text: 'Files up to 2 MB are supported.' });
    setFile({ name: f.name, content: await f.text() });
    setFormat(/\.(ofx|qfx)$/i.test(f.name) ? 'ofx' : 'csv');
    setPreview(null);
    setMsg(null);
  }
  async function doPreview() {
    if (!body) return;
    try {
      setPreview(await api<Preview>('/import/preview', { method: 'POST', body }));
      setMsg(null);
    } catch (e) {
      setMsg({ kind: 'error', text: (e as Error).message });
      setPreview(null);
    }
  }
  async function commit() {
    if (!body) return;
    try {
      const r = await api<{ inserted: number; skipped: number }>('/import/commit', { method: 'POST', body });
      setMsg({ kind: 'success', text: `Imported ${r.inserted} transactions. Skipped ${r.skipped} already present.` });
      setPreview(null);
      history.reload();
    } catch (e) {
      setMsg({ kind: 'error', text: (e as Error).message });
    }
  }
  const selected = accts.data?.accounts.find((a) => a.id === accountId);
  const colSelect = (key: keyof Mapping, optional = false) => (
    <select className="input" value={mapping[key] === undefined ? '' : String(mapping[key])} onChange={(e) => setMapping({ ...mapping, [key]: e.target.value === '' ? undefined : Number(e.target.value) })}>
      {optional && <option value="">Not mapped</option>}
      {cols.map((c) => <option key={c.i} value={c.i}>{c.label}</option>)}
    </select>
  );

  return (
    <>
      <PageHead title="Import" subtitle="Bring in CSV exports or OFX/QFX statements. Re-importing the same file never creates duplicates: rows are matched by the bank's transaction ID, or by date, amount and description." />
      <Alert kind={msg?.kind}>{msg?.text}</Alert>
      <div className="grid g-main">
        <Card title="1. Choose a file and account">
          <div className="grid g-2">
            <Field label="Account">
              <select className="input" value={accountId} onChange={(e) => { setAccountId(e.target.value); setPreview(null); }}>
                <option value="">Select an account</option>
                {accts.data?.accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>)}
              </select>
            </Field>
            <Field label="File">
              <input className="input" type="file" accept=".csv,.txt,.ofx,.qfx" onChange={(e) => onFile(e.target.files?.[0])} />
            </Field>
          </div>
          {file && (
            <div className="row mt-16" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">{file.name} · {file.content.split(/\r?\n/).length} lines</span>
              <Seg value={format} onChange={(v) => { setFormat(v); setPreview(null); }} options={[{ value: 'csv', label: 'CSV' }, { value: 'ofx', label: 'OFX / QFX' }]} />
            </div>
          )}
        </Card>
        <Card title="Recent imports" flush>
          {history.data?.length ? (
            <div className="list">
              {history.data.slice(0, 6).map((h) => (
                <div className="list-item" key={h.id}>
                  <div><div className="cell-main">{h.filename}</div><div className="cell-sub">{dateTime(h.createdAt)} · {h.format.toUpperCase()}</div></div>
                  <span className="small num">+{h.inserted} / {h.skipped} skipped</span>
                </div>
              ))}
            </div>
          ) : <div className="empty">No imports yet.</div>}
        </Card>
      </div>
      {file && format === 'csv' && (
        <Card title="2. Map the columns" className="mt-16">
          <div className="grid g-4">
            <Field label="Date column">{colSelect('date')}</Field>
            <Field label="Date format">
              <select className="input" value={mapping.dateFormat} onChange={(e) => setMapping({ ...mapping, dateFormat: e.target.value })}>
                {['YYYY-MM-DD', 'MM/DD/YYYY', 'DD/MM/YYYY', 'DD.MM.YYYY'].map((d) => <option key={d}>{d}</option>)}
              </select>
            </Field>
            <Field label="Description column">{colSelect('description')}</Field>
            <div className="field"><span className="field-label">Amounts</span>
              <Seg value={amountMode} onChange={setAmountMode} options={[{ value: 'single', label: 'One column' }, { value: 'split', label: 'Debit + credit' }]} />
            </div>
            {amountMode === 'single' ? <Field label="Amount column">{colSelect('amount')}</Field> : (
              <>
                <Field label="Debit column">{colSelect('debit')}</Field>
                <Field label="Credit column">{colSelect('credit')}</Field>
              </>
            )}
            <Field label="Transaction ID column">{colSelect('fitid', true)}</Field>
            <Field label="Category column">{colSelect('category', true)}</Field>
            <div className="field"><span className="field-label">Decimal separator</span>
              <Seg value={mapping.decimalSeparator} onChange={(v) => setMapping({ ...mapping, decimalSeparator: v })} options={[{ value: '.', label: '1,234.56' }, { value: ',', label: '1.234,56' }]} />
            </div>
          </div>
          <div className="row mt-16" style={{ gap: 20 }}>
            <label className="check"><input type="checkbox" checked={mapping.hasHeader} onChange={(e) => setMapping({ ...mapping, hasHeader: e.target.checked })} /> First row is a header</label>
            <label className="check"><input type="checkbox" checked={mapping.invertSign} onChange={(e) => setMapping({ ...mapping, invertSign: e.target.checked })} /> Spending is positive in this file</label>
          </div>
        </Card>
      )}
      {file && (
        <Card title={format === 'csv' ? '3. Preview' : '2. Preview'} className="mt-16" action={<div className="row"><button className="btn" disabled={!body} onClick={doPreview}>Preview</button><button className="btn primary" disabled={!preview || preview.errors.length > 0} onClick={commit}>Import {preview ? preview.total - preview.duplicates : ''} rows</button></div>} flush>
          {!preview ? <div className="empty">{accountId ? 'Run a preview to check the rows before importing.' : 'Choose an account first.'}</div> : (
            <>
              <div className="row small" style={{ padding: '10px 18px', gap: 18 }}>
                <span>{preview.total} rows</span>
                <span className="muted">{preview.duplicates} already imported</span>
                {preview.errors.length > 0 && <span className="neg">{preview.errors.length} with errors</span>}
                {preview.warning && <span className="neg">{preview.warning}</span>}
              </div>
              {preview.errors.length > 0 && (
                <div style={{ padding: '0 18px 10px' }}>
                  {preview.errors.slice(0, 5).map((e) => <div className="small neg" key={e.line}>Line {e.line}: {e.message}</div>)}
                </div>
              )}
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Date</th><th>Description</th><th>Category</th><th className="r">Amount</th><th /></tr></thead>
                  <tbody>
                    {preview.rows.map((r, i) => (
                      <tr key={i} style={{ opacity: r.duplicate ? 0.5 : 1 }}>
                        <td className="num muted">{r.date}</td>
                        <td className="cell-main">{r.description}</td>
                        <td className="muted small">{r.category ?? 'Auto'}</td>
                        <td className={`r num ${r.amountMinor < 0 ? 'neg' : 'pos'}`}>{money(r.amountMinor, selected?.currency)}</td>
                        <td>{r.duplicate && <span className="tag">Duplicate</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Card>
      )}
    </>
  );
}
