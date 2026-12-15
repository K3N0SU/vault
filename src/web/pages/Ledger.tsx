import { useState } from 'react';
import { useApi } from '../hooks';
import { money } from '../format';
import { Card, Loading, PageHead, Stat, SyntheticBadge } from '../ui';

interface LedgerData {
  trialBalance: { rows: { ledgerAccount: string; currency: string; balance: number }[]; totalsByCurrency: Record<string, number>; unbalancedEntries: number };
  reconciliation: { accountId: string; name: string; currency: string; ledgerMinor: number; snapshotMinor: number; unrealizedMinor: number; differenceMinor: number; reconciled: boolean }[];
  transfers: { pairs: number; unmatched: { id: number; date: string; account: string; amountMinor: number; currency: string; description: string }[] };
}
interface Journal { entries: { id: number; date: string; description: string; postings: { id: number; ledgerAccount: string; amountMinor: number; currency: string }[] }[] }

const ROOTS = ['Assets', 'Liabilities', 'Income', 'Expenses', 'Equity'];

export default function Ledger() {
  const { data } = useApi<LedgerData>('/ledger');
  const [account, setAccount] = useState('');
  const journal = useApi<Journal>(`/ledger/journal?limit=30${account ? `&account=${encodeURIComponent(account)}` : ''}`);
  if (!data) return <Loading />;
  const tb = data.trialBalance;
  const reconciled = data.reconciliation.filter((r) => r.reconciled).length;
  const allZero = Object.values(tb.totalsByCurrency).every((v) => v === 0);
  return (
    <>
      <PageHead
        title="Ledger"
        subtitle="Every transaction is also recorded as a balanced double-entry journal entry. Balances computed from the journal are checked against balances computed from transactions, prices and valuations."
        actions={<SyntheticBadge />}
      />
      <div className="grid g-4">
        <Stat label="Trial balance" value={allZero ? 'Balanced' : 'Out of balance'} deltaClass={allZero ? 'pos' : 'neg'} delta={Object.entries(tb.totalsByCurrency).map(([c, v]) => `${c} ${money(v, c)}`).join(' · ')} />
        <Stat label="Unbalanced entries" value={String(tb.unbalancedEntries)} deltaClass={tb.unbalancedEntries ? 'neg' : 'pos'} delta="Entries whose postings do not sum to zero" />
        <Stat label="Accounts reconciled" value={`${reconciled} of ${data.reconciliation.length}`} deltaClass={reconciled === data.reconciliation.length ? 'pos' : 'neg'} delta="Journal vs. snapshot engine, to the cent" />
        <Stat label="Transfers matched" value={String(data.transfers.pairs)} delta={`${data.transfers.unmatched.length} one-sided (money from outside tracked accounts)`} />
      </div>
      <Card title="Reconciliation" subtitle="Investment accounts hold securities at cost in the journal; the difference to market value must equal unrealized gains." className="mt-16" flush>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Account</th><th className="r">Journal (at cost)</th><th className="r">Unrealized</th><th className="r">Snapshot (at market)</th><th className="r">Difference</th></tr></thead>
            <tbody>
              {data.reconciliation.map((r) => (
                <tr key={r.accountId}>
                  <td className="cell-main">{r.name}</td>
                  <td className="r num">{money(r.ledgerMinor, r.currency)}</td>
                  <td className="r num muted">{r.unrealizedMinor ? money(r.unrealizedMinor, r.currency) : ''}</td>
                  <td className="r num">{money(r.snapshotMinor, r.currency)}</td>
                  <td className={`r num ${r.reconciled ? 'pos' : 'neg'}`}>{r.reconciled ? '0.00' : money(r.differenceMinor, r.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <div className="grid g-2 mt-16">
        <Card title="Trial balance" flush>
          <div className="table-wrap" style={{ maxHeight: 520, overflow: 'auto' }}>
            <table className="table">
              <thead><tr><th>Ledger account</th><th className="r">Debit</th><th className="r">Credit</th></tr></thead>
              <tbody>
                {ROOTS.flatMap((root) =>
                  tb.rows
                    .filter((r) => r.ledgerAccount.startsWith(root + ':') || r.ledgerAccount === root)
                    .map((r) => (
                      <tr key={r.ledgerAccount + r.currency} className="clickable" onClick={() => setAccount(r.ledgerAccount)}>
                        <td><span className="cell-main">{r.ledgerAccount}</span> {r.currency !== 'USD' && <span className="tag">{r.currency}</span>}</td>
                        <td className="r num">{r.balance > 0 ? money(r.balance, r.currency) : ''}</td>
                        <td className="r num">{r.balance < 0 ? money(-r.balance, r.currency) : ''}</td>
                      </tr>
                    )),
                )}
              </tbody>
            </table>
          </div>
        </Card>
        <Card title="Journal" subtitle={account ? `Filtered to ${account}` : 'Latest entries. Click a ledger account to filter.'} action={account ? <button className="btn sm ghost" onClick={() => setAccount('')}>Clear filter</button> : undefined} flush>
          {!journal.data ? <Loading /> : (
            <div className="list" style={{ maxHeight: 520, overflow: 'auto' }}>
              {journal.data.entries.map((e) => (
                <div key={e.id} className="list-item" style={{ display: 'block' }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <span className="cell-main">{e.description}</span>
                    <span className="small muted num">{e.date}</span>
                  </div>
                  <div className="posting mt-8">
                    {e.postings.map((p) => (
                      <div key={p.id} style={{ display: 'contents' }}>
                        <span className="muted" style={{ paddingLeft: p.amountMinor < 0 ? 24 : 0 }}>{p.ledgerAccount}</span>
                        <span className="num">{p.amountMinor > 0 ? 'Dr' : 'Cr'} {money(Math.abs(p.amountMinor), p.currency)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
