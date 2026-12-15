import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useApi } from '../hooks';
import { ACCOUNT_LABEL, dateTime, money, moneySigned } from '../format';
import { Alert, Card, Loading, PageHead } from '../ui';

interface Conn {
  id: string; provider: string; providerName: string; status: 'active' | 'expired' | 'error'; lastSyncAt: number | null; lastError: string | null; createdAt: number;
  accounts: { id: string; name: string; type: string; currency: string; reported: number | null }[];
}
interface Sync { inserted: number; skippedPending: number; status: string; error?: string; accounts: { accountId: string; name: string; reportedMinor: number; vaultMinor: number; differenceMinor: number }[] }

const NOTICE: Record<string, { kind: 'success' | 'error'; text: string }> = {
  linked: { kind: 'success', text: 'Connected. Accounts and 90 days of booked transactions were imported.' },
  state: { kind: 'error', text: 'The connection request expired or did not come from this session. Start again.' },
  denied: { kind: 'error', text: 'Access was not granted at the bank.' },
  link: { kind: 'error', text: 'The bank did not return usable data. Nothing was imported.' },
};

export default function Connections() {
  const [params] = useSearchParams();
  const providers = useApi<{ id: string; name: string }[]>('/connections/providers');
  const conns = useApi<Conn[]>('/connections');
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<Record<string, Sync>>({});
  const [error, setError] = useState<string | null>(null);
  const notice = params.get('linked') ? NOTICE.linked : params.get('error') ? NOTICE[params.get('error')!] : null;

  async function connect(provider: string) {
    try {
      const r = await api<{ authorizeUrl: string }>('/connections/start', { method: 'POST', body: { provider } });
      window.location.assign(r.authorizeUrl);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function sync(id: string) {
    setBusy(id);
    try {
      const r = await api<Sync>(`/connections/${id}/sync`, { method: 'POST' });
      setResult({ ...result, [id]: r });
    } catch (e) {
      const body = (e as { body?: Sync }).body;
      if (body?.status) setResult({ ...result, [id]: body });
      else setError((e as Error).message);
    } finally {
      setBusy(null);
      conns.reload();
    }
  }
  async function remove(id: string) {
    if (!confirm('Disconnect? Imported accounts and transactions stay, but stop syncing.')) return;
    await api(`/connections/${id}`, { method: 'DELETE' });
    conns.reload();
  }

  return (
    <>
      <PageHead title="Connections" subtitle="Link a bank through an open-banking style consent flow. Vault gets read-only access to accounts, balances and booked transactions." />
      {notice && <Alert kind={notice.kind}>{notice.text}</Alert>}
      <Alert>{error}</Alert>
      <div className="grid g-main">
        <div className="stack" style={{ gap: 16 }}>
          {!conns.data ? <Loading /> : conns.data.length === 0 ? (
            <Card><div className="empty">No connections yet.</div></Card>
          ) : (
            conns.data.map((c) => {
              const r = result[c.id];
              return (
                <Card
                  key={c.id}
                  title={c.providerName}
                  subtitle={`Connected ${dateTime(c.createdAt)}${c.lastSyncAt ? ` · last sync ${dateTime(c.lastSyncAt)}` : ''}`}
                  action={
                    <div className="row">
                      <span className={`badge ${c.status === 'active' ? 'ok' : 'bad'}`}>{c.status === 'active' ? 'Active' : c.status === 'expired' ? 'Consent expired' : 'Error'}</span>
                      {c.status === 'expired' ? (
                        <button className="btn sm primary" onClick={() => connect(c.provider)}>Reconnect</button>
                      ) : (
                        <button className="btn sm" disabled={busy === c.id} onClick={() => sync(c.id)}>{busy === c.id ? 'Syncing' : 'Sync now'}</button>
                      )}
                      <button className="btn sm ghost" onClick={() => remove(c.id)}>Disconnect</button>
                    </div>
                  }
                  flush
                >
                  {r && (
                    <div className="small" style={{ padding: '10px 18px', borderBottom: '1px solid var(--border)' }}>
                      {r.status === 'active' ? `Imported ${r.inserted} new transactions, skipped ${r.skippedPending} pending.` : <span className="neg">{r.error}</span>}
                    </div>
                  )}
                  <table className="table">
                    <thead><tr><th>Account</th><th className="r">Bank reports</th><th className="r">Vault balance</th><th className="r">Difference</th></tr></thead>
                    <tbody>
                      {c.accounts.map((a) => {
                        const line = r?.accounts.find((x) => x.accountId === a.id);
                        return (
                          <tr key={a.id}>
                            <td><div className="cell-main">{a.name}</div><div className="cell-sub">{ACCOUNT_LABEL[a.type]}</div></td>
                            <td className="r num">{a.reported != null ? money(a.reported, a.currency) : '—'}</td>
                            <td className="r num">{line ? money(line.vaultMinor, a.currency) : '—'}</td>
                            <td className={`r num ${line && line.differenceMinor !== 0 ? 'neg' : 'muted'}`}>{line ? (line.differenceMinor === 0 ? 'Reconciled' : moneySigned(line.differenceMinor, a.currency)) : 'Sync to check'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </Card>
              );
            })
          )}
        </div>
        <Card title="Add a connection">
          {providers.data?.length ? (
            <div className="stack" style={{ gap: 10 }}>
              {providers.data.map((p) => (
                <button key={p.id} className="btn block" onClick={() => connect(p.id)}>Connect {p.name}</button>
              ))}
              <p className="small faint">
                The Sandbox Bank is built into this demo and serves synthetic data. A real provider would plug in through the same connector interface.
                Access tokens are stored encrypted with your data key. Pending transactions are skipped until they are booked.
              </p>
            </div>
          ) : (
            <div className="empty">No providers are configured on this server.</div>
          )}
        </Card>
      </div>
    </>
  );
}
