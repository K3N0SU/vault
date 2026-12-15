import { useState } from 'react';
import { useApi } from '../hooks';
import { MultiLineChart, useChartColors } from '../charts';
import { dateLabel, monthLabel, pct } from '../format';
import { Card, Loading, PageHead, Seg, Stat, SyntheticBadge } from '../ui';

interface Side { annualizedReturn: number; volatility: number; sharpe: number; maxDrawdown: number; peakDate: string | null; troughDate: string | null; recoveryDate: string | null }
interface Risk {
  months: number; from: string; to: string; riskFree: number;
  portfolio: Side;
  benchmark: (Side & { symbol: string; name: string; beta: number; trackingError: number }) | null;
  series: { date: string; portfolio: number; benchmark: number | null; drawdown: number; rollingVol: number | null; monthReturn: number | null }[];
  correlation: { symbols: string[]; matrix: number[][] };
}

export default function RiskPage() {
  const [rf, setRf] = useState<'0' | '0.03' | '0.05'>('0.03');
  const { data, loading } = useApi<Risk | null>(`/risk?rf=${rf}`);
  const c = useChartColors();
  if (loading && !data) return <Loading />;
  if (!data) return <div className="empty">Not enough investment history yet.</div>;
  const b = data.benchmark;
  const fmtIdx = (v: number) => v.toFixed(0);
  return (
    <>
      <PageHead
        title="Risk"
        subtitle={`Monthly returns of the investable portfolio from ${monthLabel(data.from.slice(0, 7))} to ${monthLabel(data.to.slice(0, 7))}, net of deposits, compared with a synthetic 60/40 benchmark.`}
        actions={<><SyntheticBadge /><span className="small muted">Risk-free rate</span><Seg value={rf} onChange={setRf} options={[{ value: '0', label: '0%' }, { value: '0.03', label: '3%' }, { value: '0.05', label: '5%' }]} /></>}
      />
      <div className="grid g-4">
        <Stat label="Annualized return" value={pct(data.portfolio.annualizedReturn)} delta={b ? `Benchmark ${pct(b.annualizedReturn)}` : undefined} />
        <Stat label="Volatility" value={pct(data.portfolio.volatility)} delta={b ? `Benchmark ${pct(b.volatility)}` : undefined} />
        <Stat label="Sharpe ratio" value={data.portfolio.sharpe.toFixed(2)} delta={b ? `Benchmark ${b.sharpe.toFixed(2)}` : undefined} />
        <Stat
          label="Max drawdown"
          value={pct(-data.portfolio.maxDrawdown)}
          deltaClass="neg"
          delta={data.portfolio.troughDate ? `${dateLabel(data.portfolio.peakDate!)} to ${dateLabel(data.portfolio.troughDate)}${data.portfolio.recoveryDate ? `, recovered ${monthLabel(data.portfolio.recoveryDate.slice(0, 7))}` : ', not yet recovered'}` : undefined}
        />
      </div>
      <div className="grid g-main mt-16">
        <Card title="Growth of 100" subtitle="Time-weighted, so deposits do not inflate the line">
          <MultiLineChart
            data={data.series.map((s) => ({ x: s.date, portfolio: s.portfolio, benchmark: s.benchmark }))}
            series={[{ key: 'portfolio', label: 'Portfolio', color: 'var(--series-1)' }, { key: 'benchmark', label: b ? `${b.symbol} (synthetic)` : 'Benchmark', color: 'var(--series-2)', dashed: true }]}
            yFormat={fmtIdx}
            xFormat={(d) => monthLabel(d.slice(0, 7))}
            height={280}
          />
          <div className="row small muted" style={{ gap: 16 }}>
            <span className="row" style={{ gap: 6 }}><span className="dot" style={{ background: c['--series-1'] }} />Portfolio</span>
            <span className="row" style={{ gap: 6 }}><span className="dot" style={{ background: c['--series-2'] }} />60/40 benchmark</span>
          </div>
        </Card>
        <Card title="Against the benchmark">
          {b ? (
            <dl className="kv">
              <dt>Beta</dt><dd>{b.beta.toFixed(2)}</dd>
              <dt>Tracking error</dt><dd>{pct(b.trackingError)}</dd>
              <dt>Excess return / yr</dt><dd>{pct(data.portfolio.annualizedReturn - b.annualizedReturn, 1, true)}</dd>
              <dt>Benchmark drawdown</dt><dd>{pct(-b.maxDrawdown)}</dd>
              <dt>Months</dt><dd>{data.months}</dd>
            </dl>
          ) : <div className="empty">No benchmark configured.</div>}
          <p className="small faint" style={{ marginTop: 16 }}>
            Beta is the covariance with the benchmark over its variance. Tracking error is the annualized standard deviation of the monthly difference. Sharpe uses the selected risk-free rate.
          </p>
        </Card>
      </div>
      <div className="grid g-2 mt-16">
        <Card title="Drawdown" subtitle="Distance below the previous high">
          <MultiLineChart data={data.series.map((s) => ({ x: s.date, dd: s.drawdown }))} series={[{ key: 'dd', label: 'Drawdown', color: 'var(--series-8)' }]} yFormat={(v) => pct(v, 0)} xFormat={(d) => monthLabel(d.slice(0, 7))} height={220} />
        </Card>
        <Card title="Rolling 12-month volatility">
          <MultiLineChart data={data.series.filter((s) => s.rollingVol != null).map((s) => ({ x: s.date, v: s.rollingVol }))} series={[{ key: 'v', label: 'Volatility', color: 'var(--series-7)' }]} yFormat={(v) => pct(v, 0)} xFormat={(d) => monthLabel(d.slice(0, 7))} height={220} />
        </Card>
      </div>
      <Card title="Correlation of monthly returns" subtitle="Held securities and the benchmark. 1 moves together, 0 unrelated, -1 opposite." className="mt-16" flush>
        <div className="table-wrap">
          <table className="table heat">
            <thead><tr><th />{data.correlation.symbols.map((s) => <th key={s} className="r">{s}</th>)}</tr></thead>
            <tbody>
              {data.correlation.matrix.map((row, i) => (
                <tr key={data.correlation.symbols[i]}>
                  <th>{data.correlation.symbols[i]}</th>
                  {row.map((v, j) => (
                    <td key={j} className="cell num" style={{ background: heat(v), color: Math.abs(v) > 0.6 ? '#fff' : undefined }} title={`${data.correlation.symbols[i]} / ${data.correlation.symbols[j]}: ${v.toFixed(3)}`}>
                      {v.toFixed(2)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

function heat(v: number) {
  const a = Math.min(1, Math.abs(v));
  const [r, g, b] = v >= 0 ? [37, 125, 224] : [244, 114, 48];
  return `rgba(${r}, ${g}, ${b}, ${0.08 + a * 0.82})`;
}
