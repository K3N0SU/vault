import { useEffect, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { useApi } from '../hooks';
import { money, monthLabel } from '../format';
import { Alert, Card, Loading, PageHead, SyntheticBadge } from '../ui';
import { parseMoney } from '../../shared/money';

interface Report {
  month: string; dayOfMonth: number; daysInMonth: number; currency: string;
  items: { category: string; limitMinor: number; spentMinor: number; avg6Minor: number; projectedMinor: number; state: 'ok' | 'at_risk' | 'over'; usedFraction: number }[];
  unbudgeted: { category: string; spentMinor: number }[];
}
interface Alerts {
  since: string; currency: string;
  anomalies: { kind: string; txnId: number; date: string; description: string; amountMinor: number; detail: string; accountName: string; score?: number }[];
}

const STATE = { ok: { label: 'On track', color: 'var(--series-3)' }, at_risk: { label: 'Pace over', color: 'var(--series-4)' }, over: { label: 'Over', color: 'var(--neg)' } };
const KIND: Record<string, string> = { unusual_amount: 'Unusual amount', possible_duplicate: 'Possible duplicate', new_payee_large: 'Large new payee' };

export default function Budgets() {
  const { user } = useAuth();
  const rep = useApi<Report>('/budgets');
  const alerts = useApi<Alerts>('/alerts');
  const [editing, setEditing] = useState(false);
  const r = rep.data;
  const timeFraction = r ? r.dayOfMonth / r.daysInMonth : 0;

  return (
    <>
      <PageHead
        title="Budgets"
        subtitle={r ? `${monthLabel(r.month)}, day ${r.dayOfMonth} of ${r.daysInMonth}. Pace assumes spending continues at the month's rate so far.` : undefined}
        actions={<><SyntheticBadge />{user?.role === 'owner' && <button className="btn" onClick={() => setEditing(!editing)}>{editing ? 'Close' : 'Edit budgets'}</button>}</>}
      />
      {editing && r && <EditBudgets report={r} onSaved={() => { setEditing(false); rep.reload(); alerts.reload(); }} />}
      <div className="grid g-main">
        <Card title="This month" flush>
          {!r ? <Loading /> : r.items.length === 0 ? <div className="empty">No budgets yet.</div> : (
            <table className="table">
              <thead><tr><th>Category</th><th style={{ width: '38%' }}>Used</th><th className="r">Spent</th><th className="r">Budget</th><th className="r">Projected</th><th className="r">6-mo avg</th></tr></thead>
              <tbody>
                {r.items.map((b) => (
                  <tr key={b.category}>
                    <td><div className="cell-main">{b.category}</div><div className="cell-sub" style={{ color: STATE[b.state].color }}>{STATE[b.state].label}</div></td>
                    <td>
                      <div className="meter" title={`${Math.round(b.usedFraction * 100)}% used, ${Math.round(timeFraction * 100)}% of month elapsed`}>
                        <span style={{ width: `${Math.min(100, b.usedFraction * 100)}%`, background: STATE[b.state].color }} />
                        <i style={{ left: `${timeFraction * 100}%` }} />
                      </div>
                    </td>
                    <td className="r num">{money(b.spentMinor, r.currency)}</td>
                    <td className="r num muted">{money(b.limitMinor, r.currency)}</td>
                    <td className="r num">{money(b.projectedMinor, r.currency)}</td>
                    <td className="r num muted">{money(b.avg6Minor, r.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {r && r.unbudgeted.length > 0 && (
            <div className="small muted" style={{ padding: '12px 18px', borderTop: '1px solid var(--border)' }}>
              Not budgeted this month: {r.unbudgeted.map((u) => `${u.category} ${money(u.spentMinor, r.currency)}`).join(' · ')}
            </div>
          )}
        </Card>
        <Card title="Unusual activity" subtitle={alerts.data ? `Since ${alerts.data.since}` : undefined} flush>
          {!alerts.data ? <Loading /> : alerts.data.anomalies.length === 0 ? <div className="empty">Nothing unusual.</div> : (
            <div className="list">
              {alerts.data.anomalies.map((a) => (
                <div className="list-item" key={`${a.kind}-${a.txnId}`} style={{ alignItems: 'flex-start' }}>
                  <div>
                    <div className="cell-main">{a.description}</div>
                    <div className="cell-sub">{a.date} · {a.accountName}</div>
                    <div className="small" style={{ marginTop: 4 }}>{a.detail}.</div>
                  </div>
                  <div className="right">
                    <div className="num neg">{money(a.amountMinor, alerts.data!.currency)}</div>
                    <span className="tag short" style={{ marginTop: 4 }}>{KIND[a.kind]}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="small faint" style={{ padding: '10px 18px', borderTop: '1px solid var(--border)' }}>
            Outliers use a median-based score per payee (needs four earlier charges). Duplicates are same payee and amount within two days.
          </div>
        </Card>
      </div>
    </>
  );
}

function EditBudgets({ report, onSaved }: { report: Report; onSaved: () => void }) {
  const [rows, setRows] = useState(() => report.items.map((i) => ({ category: i.category, amount: (i.limitMinor / 100).toFixed(2) })));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [rows]);
  async function save() {
    try {
      const budgets = rows.filter((r) => r.category.trim()).map((r) => ({ category: r.category.trim(), monthlyLimitMinor: parseMoney(r.amount, report.currency) }));
      await api('/budgets', { method: 'PUT', body: { budgets } });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <Card title="Edit budgets" className="mt-16" action={<div className="row"><button className="btn sm" onClick={() => setRows([...rows, { category: '', amount: '100.00' }])}>Add row</button><button className="btn sm primary" onClick={save}>Save</button></div>}>
      <Alert>{error}</Alert>
      <div className="stack" style={{ gap: 8 }}>
        {rows.map((r, i) => (
          <div className="row" key={i}>
            <input className="input grow" value={r.category} placeholder="Category" onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, category: e.target.value } : x)))} />
            <input className="input inline-input" value={r.amount} inputMode="decimal" onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
            <button className="btn sm ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</button>
          </div>
        ))}
      </div>
    </Card>
  );
}
