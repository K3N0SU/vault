import { useEffect, useState } from 'react';
import { Logo } from '../icons';
import { NetWorthChart, Donut } from '../charts';
import { ACCOUNT_LABEL, ASSET_COLOR, ASSET_LABEL, dateTime, money, moneyCompact, pct } from '../format';
import { Alert, Card, Loading, Stat, SyntheticBadge } from '../ui';

interface Shared {
  label: string;
  ownerName: string;
  expiresAt: number;
  currency: string;
  asOf: string;
  netWorth: { date: string; netWorth: number; assets: number; liabilities: number }[];
  allocation: { total: number; classes: { assetClass: string; value: number; weight: number }[] };
  accounts: { name: string; type: string; currency: string; liability: boolean; balanceMinor: number }[];
  performance: { name: string; currency: string; valueMinor: number; twrAnnualized: number | null; xirr: number | null }[];
}

export function SharedView() {
  const [data, setData] = useState<Shared | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get('t') ?? '';
    fetch('/api/shared/view', { headers: { 'X-Share-Token': token, Accept: 'application/json' }, credentials: 'omit' })
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.message ?? 'This link is not valid.');
        setData(body);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  const last = data?.netWorth.at(-1);
  return (
    <div style={{ maxWidth: 1080, margin: '0 auto', padding: '28px 24px 48px' }}>
      <div className="page-head">
        <div className="row" style={{ gap: 12 }}>
          <Logo size={30} />
          <div>
            <h1 style={{ margin: 0 }}>{data ? `${data.ownerName}'s finances` : 'Shared view'}</h1>
            {data && (
              <p className="muted" style={{ margin: 0 }}>
                Read-only snapshot shared as "{data.label}". Link expires {dateTime(data.expiresAt)}.
              </p>
            )}
          </div>
        </div>
        <SyntheticBadge />
      </div>
      {error && <Alert>{error}</Alert>}
      {!data && !error && <Loading />}
      {data && last && (
        <div className="stack" style={{ gap: 16 }}>
          <div className="grid g-3">
            <Stat label="Net worth" value={money(last.netWorth, data.currency)} />
            <Stat label="Assets" value={money(last.assets, data.currency)} />
            <Stat label="Liabilities" value={money(last.liabilities, data.currency)} />
          </div>
          <div className="grid g-main">
            <Card title="Net worth over time">
              <NetWorthChart data={data.netWorth} currency={data.currency} />
            </Card>
            <Card title="Allocation">
              <Donut
                data={data.allocation.classes.filter((c) => c.value > 0).map((c) => ({ key: c.assetClass, label: ASSET_LABEL[c.assetClass], value: c.value, color: ASSET_COLOR[c.assetClass] }))}
                centerLabel="Total assets"
                centerValue={moneyCompact(data.allocation.total, data.currency)}
              />
              <div className="legend" style={{ marginTop: 12 }}>
                {data.allocation.classes.map((c) => (
                  <div className="legend-row" key={c.assetClass}>
                    <span className="dot" style={{ background: ASSET_COLOR[c.assetClass] }} />
                    <span>{ASSET_LABEL[c.assetClass]}</span>
                    <span className="num muted">{pct(c.weight)}</span>
                    <span className="num">{moneyCompact(c.value, data.currency)}</span>
                  </div>
                ))}
              </div>
            </Card>
          </div>
          <div className="grid g-2">
            <Card title="Accounts" flush>
              <table className="table">
                <tbody>
                  {data.accounts.map((a) => (
                    <tr key={a.name}>
                      <td>
                        <div className="cell-main">{a.name}</div>
                        <div className="cell-sub">{ACCOUNT_LABEL[a.type]}</div>
                      </td>
                      <td className="r num">{money(a.balanceMinor, a.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            <Card title="Investment returns" flush>
              <table className="table">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th className="r">Value</th>
                    <th className="r">TWR / yr</th>
                    <th className="r">IRR</th>
                  </tr>
                </thead>
                <tbody>
                  {data.performance.map((p) => (
                    <tr key={p.name}>
                      <td className="cell-main">{p.name}</td>
                      <td className="r num">{moneyCompact(p.valueMinor, p.currency)}</td>
                      <td className="r num">{pct(p.twrAnnualized)}</td>
                      <td className="r num">{pct(p.xirr)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </div>
          <p className="small faint">Account numbers, institutions and transactions are never included in a shared view.</p>
        </div>
      )}
    </div>
  );
}
