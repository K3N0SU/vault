import { useEffect, useState } from 'react';
import { api } from '../api';
import { useApi } from '../hooks';
import { FanChart } from '../charts';
import { money, moneyCompact, pct } from '../format';
import { Alert, Card, Field, Loading, PageHead, Stat, SyntheticBadge } from '../ui';

interface Defaults { startBalance: number; annualContribution: number; expectedReturn: number; volatility: number }
interface Result { years: { year: number; p10: number; p25: number; p50: number; p75: number; p90: number }[]; successRate: number; medianAtRetirement: number; medianAtEnd: number }

export default function Planner() {
  const defaults = useApi<Defaults>('/plan/defaults');
  const [f, setF] = useState<Record<string, string> | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const d = defaults.data;
    if (d && !f) {
      setF({
        startBalance: String(Math.round(d.startBalance / 100)),
        annualContribution: String(Math.round(d.annualContribution / 100)),
        yearsToRetirement: '22',
        yearsInRetirement: '30',
        annualSpending: '70000',
        expectedReturn: (d.expectedReturn * 100).toFixed(1),
        volatility: (d.volatility * 100).toFixed(1),
        inflation: '2.5',
      });
    }
  }, [defaults.data, f]);

  useEffect(() => {
    if (!f) return;
    const t = setTimeout(async () => {
      try {
        const n = (k: string) => Number(f[k]);
        const body = {
          startBalance: Math.round(n('startBalance') * 100),
          annualContribution: Math.round(n('annualContribution') * 100),
          yearsToRetirement: Math.round(n('yearsToRetirement')),
          yearsInRetirement: Math.round(n('yearsInRetirement')),
          annualSpending: Math.round(n('annualSpending') * 100),
          expectedReturn: n('expectedReturn') / 100,
          volatility: n('volatility') / 100,
          inflation: n('inflation') / 100,
          paths: 2000,
          seed: 42,
        };
        setResult(await api<Result>('/plan/simulate', { method: 'POST', body }));
        setError(null);
      } catch (e) {
        setError((e as Error).message);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [f]);

  if (!f) return <Loading />;
  const set = (k: string) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const startYear = new Date().getUTCFullYear();
  const rate = result?.successRate ?? 0;
  return (
    <>
      <PageHead title="Retirement plan" subtitle="2,000 simulated paths of yearly returns. Figures are in today's money. Assumptions, not a forecast." actions={<SyntheticBadge />} />
      <Alert>{error}</Alert>
      <div className="grid g-4">
        <Stat label="Chance money lasts" value={result ? pct(rate, 0) : '—'} deltaClass={rate >= 0.85 ? 'pos' : rate < 0.6 ? 'neg' : ''} delta={`Across ${f.yearsInRetirement} years of retirement`} />
        <Stat label="Median at retirement" value={result ? moneyCompact(result.medianAtRetirement) : '—'} delta={`In ${f.yearsToRetirement} years`} />
        <Stat label="Median at end" value={result ? moneyCompact(result.medianAtEnd) : '—'} />
        <Stat label="Assumed return" value={`${f.expectedReturn}%`} delta={`Volatility ${f.volatility}%, from your current mix`} />
      </div>
      <div className="grid g-main mt-16">
        <Card title="Projected balance" subtitle="Shaded bands: 10th to 90th and 25th to 75th percentile. Line: median.">
          {result ? <FanChart data={result.years.map((y) => ({ ...y, year: startYear + y.year }))} yFormat={(v) => moneyCompact(v)} height={320} /> : <Loading height={320} />}
        </Card>
        <Card title="Assumptions">
          <div className="grid g-2" style={{ gap: 12 }}>
            <Field label="Invested today ($)"><input className="input" inputMode="decimal" value={f.startBalance} onChange={set('startBalance')} /></Field>
            <Field label="Saved per year ($)"><input className="input" inputMode="decimal" value={f.annualContribution} onChange={set('annualContribution')} /></Field>
            <Field label="Years to retirement"><input className="input" inputMode="numeric" value={f.yearsToRetirement} onChange={set('yearsToRetirement')} /></Field>
            <Field label="Years in retirement"><input className="input" inputMode="numeric" value={f.yearsInRetirement} onChange={set('yearsInRetirement')} /></Field>
            <Field label="Spending per year ($)"><input className="input" inputMode="decimal" value={f.annualSpending} onChange={set('annualSpending')} /></Field>
            <Field label="Inflation (%)"><input className="input" inputMode="decimal" value={f.inflation} onChange={set('inflation')} /></Field>
            <Field label="Expected return (%)"><input className="input" inputMode="decimal" value={f.expectedReturn} onChange={set('expectedReturn')} /></Field>
            <Field label="Volatility (%)"><input className="input" inputMode="decimal" value={f.volatility} onChange={set('volatility')} /></Field>
          </div>
          <p className="small faint" style={{ marginTop: 12 }}>
            Returns are lognormal with the mean and spread above, drawn independently each year from a fixed seed, so the same inputs give the same answer.
            Savings rise with inflation until retirement; spending is withdrawn at the start of each retirement year. Started from {defaults.data ? money(defaults.data.startBalance) : '—'} of investable assets.
          </p>
        </Card>
      </div>
    </>
  );
}
