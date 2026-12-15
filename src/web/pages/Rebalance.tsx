import { useEffect, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { useApi } from '../hooks';
import { ASSET_COLOR, ASSET_LABEL, money, moneySigned, pct } from '../format';
import { Alert, Card, Field, Loading, PageHead, Stat, SyntheticBadge } from '../ui';

interface Plan {
  baseCurrency: string; total: number; newCash: number; maxDrift: number; targets: Record<string, number>;
  lines: { assetClass: string; currentMinor: number; currentWeight: number; targetWeight: number; targetMinor: number; tradeMinor: number }[];
}
const CLASSES = ['us_equity', 'intl_equity', 'bonds', 'cash', 'crypto'];

export default function Rebalance() {
  const { user } = useAuth();
  const [cash, setCash] = useState('0');
  const [allowSell, setAllowSell] = useState(true);
  const [query, setQuery] = useState('cash=0&allowSell=true');
  const { data, error, reload } = useApi<Plan>(`/rebalance?${query}`);
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  useEffect(() => {
    if (data) setTargets(Object.fromEntries(CLASSES.map((c) => [c, ((data.targets[c] ?? 0) / 100).toString()])));
  }, [data]);
  useEffect(() => {
    const t = setTimeout(() => setQuery(`cash=${encodeURIComponent(cash || '0')}&allowSell=${allowSell}`), 300);
    return () => clearTimeout(t);
  }, [cash, allowSell]);

  const sum = Object.values(targets).reduce((s, v) => s + (Number(v) || 0), 0);
  async function saveTargets() {
    try {
      const body = Object.fromEntries(Object.entries(targets).map(([k, v]) => [k, Math.round((Number(v) || 0) * 100)]));
      await api('/targets', { method: 'PUT', body: { targets: body } });
      setMsg({ kind: 'success', text: 'Targets saved.' });
      reload();
    } catch (e) {
      setMsg({ kind: 'error', text: (e as Error).message });
    }
  }
  const cur = data?.baseCurrency ?? 'USD';
  return (
    <>
      <PageHead title="Rebalance" subtitle="Trades that move the investable portfolio (excluding property) back to your target weights." actions={<SyntheticBadge />} />
      <Alert>{error}</Alert>
      <div className="grid g-3">
        <Stat label="Investable assets" value={data ? money(data.total, cur) : '—'} />
        <Stat label="Largest drift" value={data ? pct(data.maxDrift) : '—'} delta="Distance from target weight" />
        <Card>
          <div className="stack" style={{ gap: 10 }}>
            <Field label="New cash to invest">
              <input className="input" inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value)} />
            </Field>
            <label className="check"><input type="checkbox" checked={allowSell} onChange={(e) => setAllowSell(e.target.checked)} /> Allow selling overweight classes</label>
          </div>
        </Card>
      </div>
      <div className="grid g-main mt-16">
        <Card title="Suggested trades" flush>
          {!data ? <Loading /> : (
            <table className="table">
              <thead><tr><th>Asset class</th><th style={{ width: '30%' }}>Current vs target</th><th className="r">Current</th><th className="r">Target</th><th className="r">Trade</th></tr></thead>
              <tbody>
                {data.lines.map((l) => (
                  <tr key={l.assetClass}>
                    <td><div className="cell-main row" style={{ gap: 8 }}><span className="dot" style={{ background: ASSET_COLOR[l.assetClass] }} />{ASSET_LABEL[l.assetClass]}</div></td>
                    <td>
                      <div className="meter"><span style={{ width: `${Math.min(100, l.currentWeight * 100)}%`, background: ASSET_COLOR[l.assetClass] }} /><i style={{ left: `${l.targetWeight * 100}%` }} /></div>
                      <div className="cell-sub">{pct(l.currentWeight)} now, {pct(l.targetWeight)} target</div>
                    </td>
                    <td className="r num">{money(l.currentMinor, cur)}</td>
                    <td className="r num muted">{money(l.targetMinor, cur)}</td>
                    <td className={`r num ${l.tradeMinor > 0 ? 'pos' : l.tradeMinor < 0 ? 'neg' : 'muted'}`}>
                      {l.tradeMinor === 0 ? 'Hold' : `${l.tradeMinor > 0 ? 'Buy' : 'Sell'} ${money(Math.abs(l.tradeMinor), cur)}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <Card title="Target weights" subtitle="Percent of investable assets. Must add up to 100.">
          <Alert kind={msg?.kind}>{msg?.text}</Alert>
          <div className="stack" style={{ gap: 8 }}>
            {CLASSES.map((c) => (
              <div className="row" key={c}>
                <span className="dot" style={{ background: ASSET_COLOR[c] }} />
                <span className="grow small">{ASSET_LABEL[c]}</span>
                <input className="input inline-input right" inputMode="decimal" value={targets[c] ?? ''} disabled={user?.role !== 'owner'} onChange={(e) => setTargets({ ...targets, [c]: e.target.value })} aria-label={`${ASSET_LABEL[c]} target percent`} />
                <span className="small muted">%</span>
              </div>
            ))}
            <div className="row" style={{ justifyContent: 'space-between', marginTop: 6 }}>
              <span className={`small ${Math.abs(sum - 100) < 0.001 ? 'muted' : 'neg'}`}>Total {sum.toFixed(2)}%</span>
              {user?.role === 'owner' && <button className="btn sm primary" disabled={Math.abs(sum - 100) > 0.001} onClick={saveTargets}>Save targets</button>}
            </div>
          </div>
          {data && data.newCash > 0 && <p className="small muted" style={{ marginTop: 12 }}>Includes {moneySigned(data.newCash, cur)} of new cash.</p>}
        </Card>
      </div>
    </>
  );
}
