import { Link, useNavigate } from 'react-router-dom';
import { useApi } from '../hooks';
import { CashFlowChart, Donut, NetWorthChart } from '../charts';
import { ACCOUNT_LABEL, ASSET_COLOR, ASSET_LABEL, money, moneyCompact, moneySigned, monthLabel, pct, signClass } from '../format';
import { Card, Loading, PageHead, Stat, SyntheticBadge } from '../ui';
import { useAuth } from '../auth';

interface Overview {
  baseCurrency: string;
  asOf: string;
  netWorth: number;
  assets: number;
  liabilities: number;
  change1m: number | null;
  change12m: number | null;
  lastMonth: { month: string; income: number; spending: number } | null;
  avgMonthlySavings: number;
}
interface Accounts {
  baseCurrency: string;
  accounts: { id: string; name: string; type: string; currency: string; institution: string | null; balanceMinor: number; balanceBaseMinor: number; isLiability: boolean }[];
}
interface Alerts {
  anomalies: { kind: string; txnId: number; date: string; description: string; amountMinor: number; detail: string; accountName: string }[];
  budget: { kind: string; category: string; spentMinor: number; limitMinor: number; projectedMinor: number }[];
  currency: string;
}

const KIND_LABEL: Record<string, string> = {
  unusual_amount: 'Unusual amount',
  possible_duplicate: 'Possible duplicate',
  new_payee_large: 'Large new payee',
  budget_over: 'Over budget',
  budget_at_risk: 'Budget at risk',
};

export default function Dashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const ov = useApi<Overview>('/overview');
  const nw = useApi<{ series: { date: string; netWorth: number; assets: number; liabilities: number }[] }>('/networth');
  const alloc = useApi<{ total: number; classes: { assetClass: string; value: number; weight: number }[] }>('/allocation?scope=all');
  const cf = useApi<{ months: { month: string; income: number; spending: number }[] }>('/cashflow?months=12');
  const accts = useApi<Accounts>('/accounts');
  const alerts = useApi<Alerts>('/alerts');
  const o = ov.data;
  const cur = o?.baseCurrency ?? 'USD';
  const firstName = user?.role === 'owner' ? user.displayName.split(' ')[0] : null;

  const nwPct = o && o.change12m != null && o.netWorth - o.change12m !== 0 ? o.change12m / Math.abs(o.netWorth - o.change12m) : null;
  const alertCount = (alerts.data?.anomalies.length ?? 0) + (alerts.data?.budget.length ?? 0);

  return (
    <>
      <PageHead title={firstName ? `Good to see you, ${firstName}` : 'Dashboard'} subtitle={o ? `Balances as of ${o.asOf}` : undefined} actions={<SyntheticBadge />} />
      <div className="grid g-4">
        <Stat
          label="Net worth"
          value={o ? money(o.netWorth, cur) : '—'}
          delta={o?.change12m != null ? `${moneySigned(o.change12m, cur)} (${pct(nwPct, 1, true)}) past 12 months` : undefined}
          deltaClass={signClass(o?.change12m)}
        />
        <Stat label="Assets" value={o ? money(o.assets, cur) : '—'} delta={o?.change1m != null ? `${moneySigned(o.change1m, cur)} net worth this month` : undefined} deltaClass={signClass(o?.change1m)} />
        <Stat label="Liabilities" value={o ? money(o.liabilities, cur) : '—'} delta="Mortgage, auto loan and card" />
        <Stat
          label="Avg. monthly savings"
          value={o ? money(o.avgMonthlySavings, cur) : '—'}
          delta={o?.lastMonth ? `${monthLabel(o.lastMonth.month)}: ${moneySigned(o.lastMonth.income - o.lastMonth.spending, cur)}` : undefined}
          deltaClass={signClass(o?.lastMonth ? o.lastMonth.income - o.lastMonth.spending : null)}
        />
      </div>

      <div className="grid g-main" style={{ marginTop: 16 }}>
        <Card title="Net worth" subtitle="Assets minus liabilities, month-end balances">
          {nw.data ? <NetWorthChart data={nw.data.series} currency={cur} height={300} /> : <Loading height={300} />}
        </Card>
        <Card title="Allocation" subtitle="All assets, including property" action={<Link className="small" to="/rebalance">Rebalance</Link>}>
          {alloc.data ? (
            <>
              <Donut
                data={alloc.data.classes.filter((c) => c.value > 0).map((c) => ({ key: c.assetClass, label: ASSET_LABEL[c.assetClass], value: c.value, color: ASSET_COLOR[c.assetClass] }))}
                centerLabel="Total assets"
                centerValue={moneyCompact(alloc.data.total, cur)}
                height={190}
              />
              <div className="legend" style={{ marginTop: 14 }}>
                {alloc.data.classes.map((c) => (
                  <div className="legend-row" key={c.assetClass}>
                    <span className="dot" style={{ background: ASSET_COLOR[c.assetClass] }} />
                    <span>{ASSET_LABEL[c.assetClass]}</span>
                    <span className="num muted">{pct(c.weight)}</span>
                    <span className="num">{moneyCompact(c.value, cur)}</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <Loading height={300} />
          )}
        </Card>
      </div>

      <div className="grid g-main" style={{ marginTop: 16 }}>
        <Card title="Income and spending" subtitle="Last 12 months, bank and card accounts" action={<Link className="small" to="/cashflow">Details</Link>}>
          {cf.data ? <CashFlowChart data={cf.data.months} currency={cur} /> : <Loading height={260} />}
          <div className="row small muted" style={{ gap: 16, marginTop: 8 }}>
            <span className="row" style={{ gap: 6 }}><span className="dot" style={{ background: 'var(--series-3)' }} />Income</span>
            <span className="row" style={{ gap: 6 }}><span className="dot" style={{ background: 'var(--series-2)' }} />Spending</span>
          </div>
        </Card>
        <Card title="Alerts" subtitle="Last 30 days" action={alertCount ? <span className="badge bad">{alertCount}</span> : <span className="badge ok">None</span>} flush>
          {!alerts.data ? (
            <Loading height={200} />
          ) : alertCount === 0 ? (
            <div className="empty">Nothing unusual in the last 30 days.</div>
          ) : (
            <div className="list">
              {alerts.data.budget.map((b) => (
                <Link to="/budgets" className="list-item" key={b.category} style={{ color: 'inherit' }}>
                  <div>
                    <div className="cell-main">{b.category}</div>
                    <div className="cell-sub">{KIND_LABEL[b.kind]}: {moneyCompact(b.spentMinor, alerts.data!.currency)} of {moneyCompact(b.limitMinor, alerts.data!.currency)}</div>
                  </div>
                  <span className={`badge ${b.kind === 'budget_over' ? 'bad' : ''}`}>{b.kind === 'budget_over' ? 'Over' : 'Pace'}</span>
                </Link>
              ))}
              {alerts.data.anomalies.slice(0, 5).map((a) => (
                <div className="list-item" key={`${a.kind}-${a.txnId}`}>
                  <div>
                    <div className="cell-main">{a.description} <span className="num">{money(a.amountMinor, alerts.data!.currency)}</span></div>
                    <div className="cell-sub">{KIND_LABEL[a.kind]} on {a.date}. {a.detail}.</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Card title="Accounts" className="mt-16" action={<Link className="small" to="/accounts">All accounts</Link>} flush>
        {accts.data ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Type</th>
                  <th className="r">Balance</th>
                  <th className="r">In {cur}</th>
                </tr>
              </thead>
              <tbody>
                {accts.data.accounts.map((a) => (
                  <tr key={a.id} className="clickable" onClick={() => navigate(`/accounts/${a.id}`)}>
                    <td>
                      <div className="cell-main">{a.name}</div>
                      <div className="cell-sub">{a.institution ?? 'Manual account'}</div>
                    </td>
                    <td className="muted">{ACCOUNT_LABEL[a.type]}</td>
                    <td className={`r num ${a.isLiability ? 'neg' : ''}`}>{money(a.balanceMinor, a.currency)}</td>
                    <td className="r num muted">{a.currency === cur ? '' : money(a.balanceBaseMinor, cur)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Loading height={200} />
        )}
      </Card>
    </>
  );
}
