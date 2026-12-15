import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { useApi } from '../hooks';
import { ACCOUNT_LABEL, money } from '../format';
import { Alert, Card, Field, Loading, PageHead, SyntheticBadge } from '../ui';

interface Acct { id: string; name: string; type: string; currency: string; institution: string | null; maskedNumber: string | null; balanceMinor: number; balanceBaseMinor: number; isLiability: boolean; openedOn: string }

const GROUPS: { label: string; types: string[] }[] = [
  { label: 'Cash', types: ['checking', 'savings'] },
  { label: 'Investments', types: ['brokerage', 'retirement', 'crypto'] },
  { label: 'Property', types: ['real_estate'] },
  { label: 'Debt', types: ['credit_card', 'loan'] },
];

export default function Accounts() {
  const { user } = useAuth();
  const nav = useNavigate();
  const { data, reload } = useApi<{ baseCurrency: string; accounts: Acct[] }>('/accounts');
  const [adding, setAdding] = useState(false);
  const canWrite = user?.role === 'owner';
  const cur = data?.baseCurrency ?? 'USD';

  return (
    <>
      <PageHead
        title="Accounts"
        subtitle="Balances are month-end snapshots rebuilt from transactions, prices and valuations."
        actions={
          <>
            <SyntheticBadge />
            {canWrite && <button className="btn primary" onClick={() => setAdding(!adding)}>{adding ? 'Close' : 'Add account'}</button>}
          </>
        }
      />
      {adding && <AddAccount onDone={() => { setAdding(false); reload(); }} />}
      {!data ? (
        <Loading />
      ) : (
        <div className="stack" style={{ gap: 16 }}>
          {GROUPS.map((g) => {
            const rows = data.accounts.filter((a) => g.types.includes(a.type));
            if (!rows.length) return null;
            const total = rows.reduce((s, a) => s + a.balanceBaseMinor, 0);
            return (
              <Card key={g.label} title={g.label} action={<strong className="num">{money(total, cur)}</strong>} flush>
                <table className="table">
                  <tbody>
                    {rows.map((a) => (
                      <tr key={a.id} className="clickable" onClick={() => nav(`/accounts/${a.id}`)}>
                        <td style={{ width: '40%' }}>
                          <div className="cell-main">{a.name}</div>
                          <div className="cell-sub">{a.institution ?? 'Manual account'}{a.maskedNumber ? ` · ${a.maskedNumber}` : ''}</div>
                        </td>
                        <td className="muted">{ACCOUNT_LABEL[a.type]}</td>
                        <td className="muted small">Since {a.openedOn}</td>
                        <td className={`r num ${a.isLiability ? 'neg' : ''}`}>
                          {money(a.balanceMinor, a.currency)}
                          {a.currency !== cur && <div className="cell-sub">{money(a.balanceBaseMinor, cur)}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}

function AddAccount({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ name: '', type: 'checking', currency: 'USD', institutionName: '', accountNumber: '', openingBalance: '0', openedOn: new Date().toISOString().slice(0, 10) });
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api('/accounts', {
        method: 'POST',
        body: { ...f, institutionName: f.institutionName || undefined, accountNumber: f.accountNumber || undefined },
      });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Card title="New account" subtitle="The account number is encrypted at rest. Only the last four digits are shown." className="mt-16">
      <Alert>{error}</Alert>
      <form onSubmit={submit} className="grid g-3">
        <Field label="Name"><input className="input" value={f.name} onChange={set('name')} required maxLength={80} /></Field>
        <Field label="Type">
          <select className="input" value={f.type} onChange={set('type')}>
            {Object.entries(ACCOUNT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        <Field label="Currency">
          <select className="input" value={f.currency} onChange={set('currency')}>
            {['USD', 'EUR', 'GBP', 'CHF', 'CAD', 'JPY'].map((c) => <option key={c}>{c}</option>)}
          </select>
        </Field>
        <Field label="Institution (optional)"><input className="input" value={f.institutionName} onChange={set('institutionName')} maxLength={80} /></Field>
        <Field label="Account number (optional)"><input className="input" value={f.accountNumber} onChange={set('accountNumber')} autoComplete="off" /></Field>
        <Field label="Opening balance" hint="Debts can be entered as positive amounts."><input className="input" value={f.openingBalance} onChange={set('openingBalance')} inputMode="decimal" /></Field>
        <Field label="Opened on"><input className="input" type="date" value={f.openedOn} onChange={set('openedOn')} required /></Field>
        <div className="row" style={{ alignItems: 'flex-end' }}><button className="btn primary">Create account</button></div>
      </form>
    </Card>
  );
}
