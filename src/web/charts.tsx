import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { ReactNode } from 'react';
import { useCssVars } from './hooks';
import { moneyCompact, money, monthLabel, dateLabel } from './format';

const VARS = ['--series-1', '--series-2', '--series-3', '--series-4', '--series-5', '--series-6', '--series-7', '--series-8', '--grid', '--text-3', '--text-2', '--surface', '--accent', '--neg', '--pos', '--border-strong'];

export function useChartColors() {
  return useCssVars(VARS);
}

export function resolveColor(c: Record<string, string>, v: string) {
  const m = /^var\((--[\w-]+)\)$/.exec(v);
  return m ? (c[m[1]] ?? v) : v;
}

function TipBox({ title, rows }: { title: ReactNode; rows: { label: string; value: string; color?: string }[] }) {
  return (
    <div className="chart-tooltip">
      <div className="t">{title}</div>
      {rows.map((r) => (
        <div className="r" key={r.label}>
          <span className="row" style={{ gap: 6 }}>
            {r.color && <span className="dot" style={{ background: r.color }} />}
            {r.label}
          </span>
          <strong>{r.value}</strong>
        </div>
      ))}
    </div>
  );
}

const axisProps = (c: Record<string, string>) => ({
  stroke: c['--text-3'],
  tick: { fill: c['--text-3'], fontSize: 11 },
  tickLine: false,
  axisLine: false,
});

export function NetWorthChart({ data, currency, height = 280 }: { data: { date: string; netWorth: number; assets: number; liabilities: number }[]; currency: string; height?: number }) {
  const c = useChartColors();
  const color = c['--series-1'];
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id="nwFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.28} />
            <stop offset="100%" stopColor={color} stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke={c['--grid']} />
        <XAxis dataKey="date" {...axisProps(c)} tickFormatter={(d: string) => monthLabel(d.slice(0, 7))} minTickGap={40} />
        <YAxis {...axisProps(c)} width={64} tickFormatter={(v: number) => moneyCompact(v, currency)} domain={['auto', 'auto']} />
        <Tooltip
          cursor={{ stroke: c['--border-strong'], strokeWidth: 1 }}
          content={({ active, payload }) =>
            active && payload?.length ? (
              <TipBox
                title={dateLabel(String(payload[0].payload.date))}
                rows={[
                  { label: 'Net worth', value: money(payload[0].payload.netWorth, currency), color },
                  { label: 'Assets', value: money(payload[0].payload.assets, currency) },
                  { label: 'Liabilities', value: money(payload[0].payload.liabilities, currency) },
                ]}
              />
            ) : null
          }
        />
        <Area type="monotone" dataKey="netWorth" stroke={color} strokeWidth={2} fill="url(#nwFill)" activeDot={{ r: 4, strokeWidth: 2, stroke: c['--surface'] }} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function BalanceChart({ data, currency, height = 220 }: { data: { date: string; balanceMinor: number }[]; currency: string; height?: number }) {
  const c = useChartColors();
  const color = c['--series-3'];
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id="balFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.25} />
            <stop offset="100%" stopColor={color} stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke={c['--grid']} />
        <XAxis dataKey="date" {...axisProps(c)} tickFormatter={(d: string) => monthLabel(d.slice(0, 7))} minTickGap={40} />
        <YAxis {...axisProps(c)} width={64} tickFormatter={(v: number) => moneyCompact(v, currency)} />
        <Tooltip
          content={({ active, payload }) =>
            active && payload?.length ? (
              <TipBox title={dateLabel(String(payload[0].payload.date))} rows={[{ label: 'Balance', value: money(Number(payload[0].value), currency), color }]} />
            ) : null
          }
        />
        <Area type="monotone" dataKey="balanceMinor" stroke={color} strokeWidth={2} fill="url(#balFill)" />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function Donut({ data, height = 200, centerLabel, centerValue }: { data: { key: string; label: string; value: number; color: string }[]; height?: number; centerLabel?: string; centerValue?: string }) {
  const c = useChartColors();
  return (
    <div style={{ position: 'relative', height }}>
      <ResponsiveContainer width="100%" height={height}>
        <PieChart>
          <Pie data={data} dataKey="value" nameKey="label" innerRadius="68%" outerRadius="94%" paddingAngle={1.2} stroke={c['--surface']} strokeWidth={2} isAnimationActive={false}>
            {data.map((d) => (
              <Cell key={d.key} fill={resolveColor(c, d.color)} />
            ))}
          </Pie>
          <Tooltip
            content={({ active, payload }) =>
              active && payload?.length ? (
                <TipBox title={String(payload[0].name)} rows={[{ label: 'Value', value: money(Number(payload[0].value)) }]} />
              ) : null
            }
          />
        </PieChart>
      </ResponsiveContainer>
      {centerValue && (
        <div className="donut-center">
          <span className="small muted">{centerLabel}</span>
          <strong className="num">{centerValue}</strong>
        </div>
      )}
    </div>
  );
}

export function CashFlowChart({ data, currency, height = 260 }: { data: { month: string; income: number; spending: number }[]; currency: string; height?: number }) {
  const c = useChartColors();
  const inc = c['--series-3'];
  const sp = c['--series-2'];
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={2} barCategoryGap="22%">
        <CartesianGrid vertical={false} stroke={c['--grid']} />
        <XAxis dataKey="month" {...axisProps(c)} tickFormatter={(m: string) => monthLabel(m, false)} />
        <YAxis {...axisProps(c)} width={56} tickFormatter={(v: number) => moneyCompact(v, currency)} />
        <Tooltip
          cursor={{ fill: c['--grid'], opacity: 0.5 }}
          content={({ active, payload }) =>
            active && payload?.length ? (
              <TipBox
                title={monthLabel(String(payload[0].payload.month))}
                rows={[
                  { label: 'Income', value: money(payload[0].payload.income, currency), color: inc },
                  { label: 'Spending', value: money(payload[0].payload.spending, currency), color: sp },
                  { label: 'Net', value: money(payload[0].payload.income - payload[0].payload.spending, currency) },
                ]}
              />
            ) : null
          }
        />
        <Bar dataKey="income" fill={inc} radius={[4, 4, 0, 0]} maxBarSize={18} />
        <Bar dataKey="spending" fill={sp} radius={[4, 4, 0, 0]} maxBarSize={18} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function ForecastChart({ data, currency, height = 260 }: { data: { month: string; balance: number | null; low: number | null; high: number | null; actual?: number | null }[]; currency: string; height?: number }) {
  const c = useChartColors();
  const color = c['--series-1'];
  const rows = data.map((d) => ({ ...d, band: d.low != null && d.high != null ? [d.low, d.high] : null }));
  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke={c['--grid']} />
        <XAxis dataKey="month" {...axisProps(c)} tickFormatter={(m: string) => monthLabel(m)} minTickGap={24} />
        <YAxis {...axisProps(c)} width={64} tickFormatter={(v: number) => moneyCompact(v, currency)} domain={['auto', 'auto']} />
        <Tooltip
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const p = payload[0].payload as (typeof rows)[number];
            const r = [] as { label: string; value: string; color?: string }[];
            if (p.actual != null) r.push({ label: 'Actual', value: money(p.actual, currency), color: c['--text-2'] });
            if (p.balance != null) r.push({ label: 'Projected', value: money(p.balance, currency), color });
            if (p.low != null && p.high != null) r.push({ label: 'Range', value: `${moneyCompact(p.low, currency)} – ${moneyCompact(p.high, currency)}` });
            return <TipBox title={monthLabel(p.month)} rows={r} />;
          }}
        />
        <Area dataKey="band" stroke="none" fill={color} fillOpacity={0.14} isAnimationActive={false} />
        <Line dataKey="actual" stroke={c['--text-2']} strokeWidth={2} dot={false} connectNulls={false} />
        <Line dataKey="balance" stroke={color} strokeWidth={2} strokeDasharray="5 4" dot={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

export function MultiLineChart({ data, series, height = 260, yFormat, xFormat }: {
  data: Record<string, number | string | null>[];
  series: { key: string; label: string; color: string; dashed?: boolean }[];
  height?: number;
  yFormat: (v: number) => string;
  xFormat: (v: string) => string;
}) {
  const c = useChartColors();
  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke={c['--grid']} />
        <XAxis dataKey="x" {...axisProps(c)} tickFormatter={xFormat} minTickGap={32} />
        <YAxis {...axisProps(c)} width={64} tickFormatter={yFormat} domain={['auto', 'auto']} />
        <Tooltip
          content={({ active, payload }) =>
            active && payload?.length ? (
              <TipBox
                title={xFormat(String(payload[0].payload.x))}
                rows={series
                  .filter((s) => payload[0].payload[s.key] != null)
                  .map((s) => ({ label: s.label, value: yFormat(Number(payload[0].payload[s.key])), color: resolveColor(c, s.color) }))}
              />
            ) : null
          }
        />
        {series.map((s) => (
          <Line key={s.key} dataKey={s.key} stroke={resolveColor(c, s.color)} strokeWidth={2} dot={false} strokeDasharray={s.dashed ? '5 4' : undefined} />
        ))}
      </ComposedChart>
    </ResponsiveContainer>
  );
}

export function FanChart({ data, height = 280, yFormat }: { data: { year: number; p10: number; p50: number; p90: number; p25: number; p75: number }[]; height?: number; yFormat: (v: number) => string }) {
  const c = useChartColors();
  const color = c['--series-7'];
  const rows = data.map((d) => ({ ...d, outer: [d.p10, d.p90], inner: [d.p25, d.p75] }));
  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke={c['--grid']} />
        <XAxis dataKey="year" {...axisProps(c)} minTickGap={24} />
        <YAxis {...axisProps(c)} width={64} tickFormatter={yFormat} />
        <Tooltip
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const p = payload[0].payload as (typeof rows)[number];
            return (
              <TipBox
                title={String(p.year)}
                rows={[
                  { label: '90th percentile', value: yFormat(p.p90) },
                  { label: 'Median', value: yFormat(p.p50), color },
                  { label: '10th percentile', value: yFormat(p.p10) },
                ]}
              />
            );
          }}
        />
        <Area dataKey="outer" stroke="none" fill={color} fillOpacity={0.12} isAnimationActive={false} />
        <Area dataKey="inner" stroke="none" fill={color} fillOpacity={0.2} isAnimationActive={false} />
        <Line dataKey="p50" stroke={color} strokeWidth={2} dot={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

export function HBarList({ items, currency, color }: { items: { label: string; value: number }[]; currency: string; color: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="legend">
      {items.map((i) => (
        <div key={i.label} style={{ display: 'grid', gridTemplateColumns: '140px 1fr 90px', gap: 12, alignItems: 'center' }}>
          <span className="small" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.label}</span>
          <div className="bar-track">
            <div className="bar-fill" style={{ width: `${(i.value / max) * 100}%`, background: color }} />
          </div>
          <span className="small num" style={{ textAlign: 'right' }}>{moneyCompact(i.value, currency)}</span>
        </div>
      ))}
    </div>
  );
}
