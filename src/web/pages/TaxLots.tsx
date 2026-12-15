import { useState } from 'react';
import { useApi } from '../hooks';
import { money, moneySigned, qty, signClass } from '../format';
import { Card, Loading, PageHead, Seg, Stat, SyntheticBadge } from '../ui';

type Method = 'fifo' | 'lifo' | 'hifo' | 'specific';
interface Lots {
  method: Method;
  open: { accountName: string; symbol: string; currency: string; buyId: number; acquired: string; quantityE8: number; costMinor: number; valueMinor: number; unrealizedMinor: number; term: 'short' | 'long' }[];
  realized: { accountName: string; symbol: string; currency: string; sellId: number; buyId: number; acquired: string; sold: string; quantityE8: number; proceedsMinor: number; costMinor: number; gainMinor: number; term: 'short' | 'long' }[];
  summary: { year: string; short: number; long: number; total: number }[];
  totals: { unrealized: number; unrealizedShort: number; unrealizedLong: number };
}

const METHODS: { value: Method; label: string }[] = [
  { value: 'fifo', label: 'FIFO' },
  { value: 'lifo', label: 'LIFO' },
  { value: 'hifo', label: 'HIFO' },
  { value: 'specific', label: 'Specific ID' },
];

export default function TaxLots() {
  const [method, setMethod] = useState<Method>('fifo');
  const [symbol, setSymbol] = useState('all');
  const [showAll, setShowAll] = useState(false);
  const { data } = useApi<Lots>(`/taxlots?method=${method}`);
  if (!data) return <Loading />;
  const symbols = [...new Set(data.open.map((l) => l.symbol))].sort();
  const open = data.open.filter((l) => symbol === 'all' || l.symbol === symbol);
  const realizedTotal = data.summary.reduce((s, y) => s + y.total, 0);
  return (
    <>
      <PageHead
        title="Tax lots"
        subtitle="Each purchase is a lot. The method decides which lots a sale draws from. Holding more than one year makes a gain long-term. This is a record, not tax advice."
        actions={<><SyntheticBadge /><Seg value={method} onChange={setMethod} options={METHODS} /></>}
      />
      <div className="grid g-4">
        <Stat label="Unrealized gain" value={moneySigned(data.totals.unrealized)} deltaClass={signClass(data.totals.unrealized)} delta={`${open.length} open lots shown`} />
        <Stat label="Short-term unrealized" value={moneySigned(data.totals.unrealizedShort)} deltaClass={signClass(data.totals.unrealizedShort)} delta="Held one year or less" />
        <Stat label="Long-term unrealized" value={moneySigned(data.totals.unrealizedLong)} deltaClass={signClass(data.totals.unrealizedLong)} delta="Held more than one year" />
        <Stat label="Realized gain, all years" value={moneySigned(realizedTotal)} deltaClass={signClass(realizedTotal)} delta={method === 'specific' ? 'Unselected sales fall back to FIFO' : `Using ${method.toUpperCase()}`} />
      </div>
      <div className="grid g-main mt-16">
        <Card title="Realized gains" flush>
          {data.realized.length === 0 ? <div className="empty">No sales yet.</div> : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Sold</th><th>Lot</th><th className="r">Quantity</th><th className="r">Proceeds</th><th className="r">Cost</th><th className="r">Gain</th><th>Term</th></tr></thead>
                <tbody>
                  {data.realized.map((r) => (
                    <tr key={`${r.sellId}-${r.buyId}`}>
                      <td><div className="cell-main">{r.symbol}</div><div className="cell-sub">{r.sold} · {r.accountName}</div></td>
                      <td className="muted small">Bought {r.acquired}</td>
                      <td className="r num">{qty(r.quantityE8)}</td>
                      <td className="r num">{money(r.proceedsMinor, r.currency)}</td>
                      <td className="r num muted">{money(r.costMinor, r.currency)}</td>
                      <td className={`r num ${signClass(r.gainMinor)}`}>{moneySigned(r.gainMinor, r.currency)}</td>
                      <td><span className={`tag ${r.term}`}>{r.term === 'long' ? 'Long' : 'Short'}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="By tax year" flush>
          <table className="table">
            <thead><tr><th>Year</th><th className="r">Short</th><th className="r">Long</th><th className="r">Total</th></tr></thead>
            <tbody>
              {data.summary.map((y) => (
                <tr key={y.year}>
                  <td className="cell-main">{y.year}</td>
                  <td className={`r num ${signClass(y.short)}`}>{moneySigned(y.short)}</td>
                  <td className={`r num ${signClass(y.long)}`}>{moneySigned(y.long)}</td>
                  <td className={`r num ${signClass(y.total)}`}><strong>{moneySigned(y.total)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
      <Card
        title="Open lots"
        className="mt-16"
        action={
          <select className="input" style={{ width: 140 }} value={symbol} onChange={(e) => setSymbol(e.target.value)} aria-label="Filter by symbol">
            <option value="all">All holdings</option>
            {symbols.map((s) => <option key={s}>{s}</option>)}
          </select>
        }
        flush
      >
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Holding</th><th>Acquired</th><th className="r">Quantity</th><th className="r">Cost</th><th className="r">Value</th><th className="r">Unrealized</th><th>Term</th></tr></thead>
            <tbody>
              {(showAll ? open : open.slice(0, 40)).map((l) => (
                <tr key={`${l.accountName}-${l.buyId}`}>
                  <td><div className="cell-main">{l.symbol}</div><div className="cell-sub">{l.accountName}</div></td>
                  <td className="num muted">{l.acquired}</td>
                  <td className="r num">{qty(l.quantityE8)}</td>
                  <td className="r num muted">{money(l.costMinor, l.currency)}</td>
                  <td className="r num">{money(l.valueMinor, l.currency)}</td>
                  <td className={`r num ${signClass(l.unrealizedMinor)}`}>{moneySigned(l.unrealizedMinor, l.currency)}</td>
                  <td><span className={`tag ${l.term}`}>{l.term === 'long' ? 'Long' : 'Short'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {open.length > 40 && (
          <div className="row" style={{ justifyContent: 'space-between', padding: '10px 18px' }}>
            <span className="small muted">{showAll ? `All ${open.length} lots` : `First 40 of ${open.length} lots, oldest first`}</span>
            <button className="btn sm" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : 'Show all'}</button>
          </div>
        )}
      </Card>
    </>
  );
}
