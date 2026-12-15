import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, download } from '../api';
import { useAuth } from '../auth';
import { useApi } from '../hooks';
import { BalanceChart } from '../charts';
import { ACCOUNT_LABEL, money, moneySigned, pct, signClass } from '../format';
import { Alert, Card, Loading, PageHead, Stat } from '../ui';

interface Detail {
  id: string; name: string; type: string; currency: string; maskedNumber: string | null; openedOn: string; isLiability: boolean; balanceMinor: number;
  history: { date: string; balanceMinor: number }[];
  performance: { twrCumulative: number | null; twrAnnualized: number | null; twr1y: number | null; xirr: number | null; gainMinor: number; netContributionsMinor: number } | null;
}
interface Txns { total: number; currency: string; rows: { id: number; date: string; amountMinor: number; description: string; category: string | null; kind: string }[] }

export default function AccountDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const nav = useNavigate();
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [revealed, setRevealed] = useState<string | null>(null);
  const [month, setMonth] = useState(() => {
    const d = new Date();
    d.setUTCDate(0);
    return d.toISOString().slice(0, 7);
  });
  const [error, setError] = useState<string | null>(null);
  const detail = useApi<Detail>(`/accounts/${id}`);
  const txns = useApi<Txns>(`/accounts/${id}/transactions?limit=25&offset=${page * 25}${search ? `&search=${encodeURIComponent(search)}` : ''}`);
  const d = detail.data;
  const isOwner = user?.role === 'owner';

  if (detail.error) return <Alert>{detail.error}</Alert>;
  if (!d) return <Loading />;

  async function reveal() {
    try {
      const r = await api<{ accountNumber: string | null }>(`/accounts/${id}/reveal`, { method: 'POST' });
      setRevealed(r.accountNumber ?? 'No number on file');
      setTimeout(() => setRevealed(null), 15_000);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function archive() {
    if (!confirm(`Archive ${d!.name}? It will be hidden from totals. Transactions are kept.`)) return;
    await api(`/accounts/${id}`, { method: 'DELETE' });
    nav('/accounts');
  }

  const p = d.performance;
  return (
    <>
      <PageHead
        title={d.name}
        subtitle={<>{ACCOUNT_LABEL[d.type]} · {d.currency} · opened {d.openedOn}{d.maskedNumber && <> · {revealed ?? d.maskedNumber}</>}</>}
        actions={
          <>
            {isOwner && d.maskedNumber && !revealed && <button className="btn sm" onClick={reveal}>Show number</button>}
            {isOwner && <button className="btn sm ghost" onClick={archive}>Archive</button>}
            <Link className="btn sm" to="/accounts">Back</Link>
          </>
        }
      />
      <Alert>{error}</Alert>
      <div className="grid g-4">
        <Stat label="Balance" value={money(d.balanceMinor, d.currency)} />
        {p ? (
          <>
            <Stat label="Time-weighted return" value={pct(p.twrAnnualized ?? p.twrCumulative)} delta={p.twrAnnualized != null ? 'Annualized since opening' : 'Cumulative'} />
            <Stat label="Money-weighted (IRR)" value={pct(p.xirr)} delta="Annualized, includes timing of deposits" />
            <Stat label="Investment gain" value={moneySigned(p.gainMinor, d.currency)} deltaClass={signClass(p.gainMinor)} delta={`After ${money(p.netContributionsMinor, d.currency)} net deposits`} />
          </>
        ) : (
          <Stat label="Change, 12 months" value={(() => {
            const h = d.history;
            const prev = h.length > 12 ? h[h.length - 13].balanceMinor : h[0]?.balanceMinor ?? 0;
            return moneySigned(d.balanceMinor - prev, d.currency);
          })()} />
        )}
      </div>
      <Card title="Balance history" className="mt-16">
        <BalanceChart data={d.history} currency={d.currency} height={240} />
      </Card>
      <Card
        className="mt-16"
        title="Transactions"
        subtitle={txns.data ? `${txns.data.total.toLocaleString()} total` : undefined}
        action={
          <div className="row">
            <input className="input" placeholder="Search" value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} style={{ width: 180 }} />
            <input className="input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} style={{ width: 150 }} aria-label="Statement month" />
            <button className="btn sm" onClick={() => download(`/exports/statement.pdf?account=${id}&month=${month}`, `statement-${month}.pdf`).catch((e: Error) => setError(e.message))}>
              PDF statement
            </button>
          </div>
        }
        flush
      >
        {!txns.data ? (
          <Loading />
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr><th>Date</th><th>Description</th><th>Category</th><th className="r">Amount</th></tr>
                </thead>
                <tbody>
                  {txns.data.rows.map((t) => (
                    <tr key={t.id}>
                      <td className="num muted" style={{ whiteSpace: 'nowrap' }}>{t.date}</td>
                      <td className="cell-main">{t.description}</td>
                      <td><span className="tag">{t.category ?? t.kind}</span></td>
                      <td className={`r num ${signClass(t.amountMinor)}`}>{money(t.amountMinor, txns.data!.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="row" style={{ justifyContent: 'space-between', padding: '10px 18px' }}>
              <span className="small muted">Page {page + 1} of {Math.max(1, Math.ceil(txns.data.total / 25))}</span>
              <div className="row">
                <button className="btn sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
                <button className="btn sm" disabled={(page + 1) * 25 >= txns.data.total} onClick={() => setPage(page + 1)}>Next</button>
              </div>
            </div>
          </>
        )}
      </Card>
    </>
  );
}
