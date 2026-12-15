import { useState } from 'react';
import { download } from '../api';
import { useApi } from '../hooks';
import { CashFlowChart, ForecastChart, HBarList } from '../charts';
import { money, moneySigned, signClass } from '../format';
import { Alert, Card, Loading, PageHead, Seg, Stat, SyntheticBadge } from '../ui';

interface CF { baseCurrency: string; months: { month: string; income: number; spending: number }[]; categories: { category: string; total: number }[] }
interface FC { baseCurrency: string; startBalance: number; expectedNet: number; points: { month: string; balance: number; low: number; high: number }[]; history: { month: string; income: number; spending: number }[] }

export default function CashFlow() {
  const [months, setMonths] = useState<'6' | '12' | '24'>('12');
  const [error, setError] = useState<string | null>(null);
  const cf = useApi<CF>(`/cashflow?months=${months}`);
  const fc = useApi<FC>('/forecast?months=12');
  const cur = cf.data?.baseCurrency ?? 'USD';
  const income = cf.data?.months.reduce((s, m) => s + m.income, 0) ?? 0;
  const spending = cf.data?.months.reduce((s, m) => s + m.spending, 0) ?? 0;
  const forecastRows = fc.data
    ? [{ month: 'now', balance: fc.data.startBalance, low: fc.data.startBalance, high: fc.data.startBalance, actual: fc.data.startBalance }, ...fc.data.points.map((p) => ({ ...p, actual: null }))].map((r, i) =>
        i === 0 ? { ...r, month: fc.data!.points[0] ? prevMonth(fc.data!.points[0].month) : r.month } : r,
      )
    : [];

  return (
    <>
      <PageHead
        title="Cash flow"
        subtitle="Income and spending across checking, savings, card and loan accounts. Transfers between your own accounts are excluded."
        actions={
          <>
            <SyntheticBadge />
            <Seg value={months} onChange={setMonths} options={[{ value: '6', label: '6 mo' }, { value: '12', label: '12 mo' }, { value: '24', label: '24 mo' }]} />
            <button className="btn sm" onClick={() => download('/exports/transactions.csv', 'vault-transactions.csv').catch((e: Error) => setError(e.message))}>Export CSV</button>
          </>
        }
      />
      <Alert>{error}</Alert>
      <div className="grid g-3">
        <Stat label="Income" value={money(income, cur)} delta={`${months} months`} />
        <Stat label="Spending" value={money(spending, cur)} delta={`${months} months`} />
        <Stat label="Saved" value={moneySigned(income - spending, cur)} deltaClass={signClass(income - spending)} delta={income ? `${Math.round(((income - spending) / income) * 100)}% of income` : undefined} />
      </div>
      <div className="grid g-main mt-16">
        <Card title="By month">{cf.data ? <CashFlowChart data={cf.data.months} currency={cur} height={280} /> : <Loading />}</Card>
        <Card title="Spending by category">
          {cf.data ? <HBarList items={cf.data.categories.slice(0, 10).map((c) => ({ label: c.category, value: c.total }))} currency={cur} color="var(--series-2)" /> : <Loading />}
        </Card>
      </div>
      <Card
        className="mt-16"
        title="Cash forecast"
        subtitle={fc.data ? `Liquid cash projected with the average net of the last 6 full months (${moneySigned(fc.data.expectedNet, cur)} a month). The band widens with the spread of those months.` : undefined}
      >
        {fc.data ? <ForecastChart data={forecastRows} currency={cur} height={260} /> : <Loading />}
      </Card>
    </>
  );
}

function prevMonth(m: string) {
  const [y, mm] = m.split('-').map(Number);
  return mm === 1 ? `${y - 1}-12` : `${y}-${String(mm - 1).padStart(2, '0')}`;
}
