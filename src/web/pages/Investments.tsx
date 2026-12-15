import { useApi } from '../hooks';
import { ACCOUNT_LABEL, ASSET_COLOR, ASSET_LABEL, money, moneyCompact, moneySigned, pct, price, qty, signClass } from '../format';
import { Card, Loading, PageHead, Stat, SyntheticBadge } from '../ui';

interface Perf {
  accounts: { accountId: string; name: string; type: string; currency: string; valueMinor: number; netContributionsMinor: number; gainMinor: number; twrCumulative: number | null; twrAnnualized: number | null; twr1y: number | null; xirr: number | null; since: string }[];
  holdings: { accountName: string; symbol: string; name: string; assetClass: string; currency: string; quantityE8: number; priceE8: number; valueMinor: number; costBasisMinor: number; unrealizedMinor: number; dividendsMinor: number; twrAnnualized: number | null; xirr: number | null }[];
}

export default function Investments() {
  const { data } = useApi<Perf>('/performance');
  if (!data) return <Loading />;
  const total = data.accounts.reduce((s, a) => s + a.valueMinor, 0);
  const gain = data.accounts.reduce((s, a) => s + a.gainMinor, 0);
  const unreal = data.holdings.reduce((s, h) => s + h.unrealizedMinor, 0);
  const divs = data.holdings.reduce((s, h) => s + h.dividendsMinor, 0);
  return (
    <>
      <PageHead
        title="Performance"
        subtitle="Time-weighted return removes the effect of deposits and withdrawals. Money-weighted return (IRR) includes their timing."
        actions={<SyntheticBadge />}
      />
      <div className="grid g-4">
        <Stat label="Invested value" value={money(total)} />
        <Stat label="Total gain" value={moneySigned(gain)} deltaClass={signClass(gain)} delta="Value minus deposits" />
        <Stat label="Unrealized gain" value={moneySigned(unreal)} deltaClass={signClass(unreal)} delta="Average-cost basis" />
        <Stat label="Dividends received" value={money(divs)} />
      </div>
      <Card title="Accounts" className="mt-16" flush>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Account</th><th className="r">Value</th><th className="r">Net deposits</th><th className="r">Gain</th>
                <th className="r">TWR, 1 yr</th><th className="r">TWR / yr</th><th className="r">IRR</th>
              </tr>
            </thead>
            <tbody>
              {data.accounts.map((a) => (
                <tr key={a.accountId}>
                  <td><div className="cell-main">{a.name}</div><div className="cell-sub">{ACCOUNT_LABEL[a.type]} since {a.since}</div></td>
                  <td className="r num">{money(a.valueMinor, a.currency)}</td>
                  <td className="r num muted">{money(a.netContributionsMinor, a.currency)}</td>
                  <td className={`r num ${signClass(a.gainMinor)}`}>{moneySigned(a.gainMinor, a.currency)}</td>
                  <td className={`r num ${signClass(a.twr1y)}`}>{pct(a.twr1y, 1, true)}</td>
                  <td className={`r num ${signClass(a.twrAnnualized)}`}>{pct(a.twrAnnualized, 1, true)}</td>
                  <td className={`r num ${signClass(a.xirr)}`}>{pct(a.xirr, 1, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card title="Holdings" className="mt-16" flush>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Holding</th><th className="r">Quantity</th><th className="r">Price</th><th className="r">Value</th>
                <th className="r">Cost</th><th className="r">Unrealized</th><th className="r">Dividends</th><th className="r">TWR / yr</th><th className="r">IRR</th>
              </tr>
            </thead>
            <tbody>
              {data.holdings.map((h) => (
                <tr key={`${h.accountName}-${h.symbol}`}>
                  <td>
                    <div className="cell-main row" style={{ gap: 8 }}><span className="dot" style={{ background: ASSET_COLOR[h.assetClass] }} />{h.symbol}</div>
                    <div className="cell-sub">{h.name} · {h.accountName} · {ASSET_LABEL[h.assetClass]}</div>
                  </td>
                  <td className="r num">{qty(h.quantityE8)}</td>
                  <td className="r num muted">{price(h.priceE8, h.currency)}</td>
                  <td className="r num">{moneyCompact(h.valueMinor, h.currency)}</td>
                  <td className="r num muted">{moneyCompact(h.costBasisMinor, h.currency)}</td>
                  <td className={`r num ${signClass(h.unrealizedMinor)}`}>{moneySigned(h.unrealizedMinor, h.currency)}</td>
                  <td className="r num muted">{moneyCompact(h.dividendsMinor, h.currency)}</td>
                  <td className={`r num ${signClass(h.twrAnnualized)}`}>{pct(h.twrAnnualized, 1, true)}</td>
                  <td className={`r num ${signClass(h.xirr)}`}>{pct(h.xirr, 1, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
