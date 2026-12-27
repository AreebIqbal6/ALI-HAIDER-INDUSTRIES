"use client";
import React from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatDateTime, formatDay, formatHour } from '@/lib/format';
import { shiftOf } from '@/lib/shifts';
import type { StopCategory } from '@/types';
import type { TrendPoint } from '@/types/history';

const TARGET_PCT = 92;
const BLUE = '#257de0';
const GRID = '#e2e8f0';
const MUTED = '#64748b';

// One fixed colour per stop cause, in a colour-blind-safe order.
export const STOP_SERIES: { key: StopCategory; label: string; color: string }[] = [
  { key: 'WARP', label: 'Warp', color: '#257de0' },
  { key: 'FILLING', label: 'Weft', color: '#f47230' },
  { key: 'SELVEDGE', label: 'Selvedge', color: '#00b894' },
  { key: 'OTHER', label: 'Other', color: '#f2a600' },
];

export type TrendBucket = 'hour' | 'shift' | 'day';
export type Row = TrendPoint & { label: string; title: string } & Record<StopCategory, number>;
type Metric = { label: string; color: string; value: (r: Row) => string };

const METRICS: Record<'efficiency' | 'rpm' | 'meters', Metric[]> = {
  efficiency: [
    { label: 'Efficiency', color: BLUE, value: (r) => (r.efficiencyPct === null ? 'No data' : `${r.efficiencyPct}%`) },
    { label: 'Target', color: MUTED, value: () => `${TARGET_PCT}%` },
  ],
  rpm: [{ label: 'Average RPM while running', color: BLUE, value: (r) => (r.rpmAvg === null ? 'No data' : `${r.rpmAvg}`) }],
  meters: [{ label: 'Metres woven', color: BLUE, value: (r) => `${r.meters.toLocaleString()} m` }],
};
// Running (series 1), stopped (series 2) and offline (neutral gray: no data, not a category).
const TIME_SERIES = [
  { key: 'runMinutes', label: 'Running', color: '#257de0' },
  { key: 'stopMinutes', label: 'Stopped', color: '#f47230' },
  { key: 'offlineMinutes', label: 'Offline (no data)', color: '#94a3b8' },
] as const;
const TIME_METRICS: Metric[] = TIME_SERIES.map((s) => ({
  label: s.label,
  color: s.color,
  value: (r) => `${(r[s.key] / 60).toFixed(1)} h`,
}));

const STOP_METRICS: Metric[] = STOP_SERIES.map((s) => ({ label: s.label, color: s.color, value: (r) => `${r.stops[s.key]}` }));

function ChartTooltip({ active, payload, metrics }: { active?: boolean; payload?: ReadonlyArray<{ payload?: Row }>; metrics: Metric[] }) {
  const row = payload?.[0]?.payload;
  if (!active || !row) return null;
  return (
    <div className="bg-white rounded-lg border border-slate-200 shadow-md px-3 py-2 text-[11px]">
      <div className="text-slate-500 mb-1">{row.title}</div>
      {metrics.map((m) => (
        <div key={m.label} className="flex items-center gap-1.5">
          <span className="w-3 h-0.5 rounded" style={{ background: m.color }} />
          <strong className="text-slate-900 tabular-nums">{m.value(row)}</strong>
          <span className="text-slate-500">{m.label}</span>
        </div>
      ))}
    </div>
  );
}

function ChartCard({ title, note, children }: { title: string; note?: React.ReactNode; children: React.ReactElement }) {
  return (
    <section className="bg-white p-4 rounded-xl border border-slate-200/90 shadow-sm min-w-0" aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-1.5 mb-2">
        <h3 className="text-xs font-semibold text-slate-700">{title}</h3>
        {note}
      </div>
      <div className="w-full h-[210px]">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          {children}
        </ResponsiveContainer>
      </div>
    </section>
  );
}

const margin = { top: 8, right: 12, left: 0, bottom: 0 };
const xAxis = { dataKey: 'label', stroke: MUTED, fontSize: 10, tickLine: false, minTickGap: 14 } as const;
const yAxis = {
  stroke: MUTED,
  fontSize: 10,
  tickLine: false,
  axisLine: false,
  width: 44,
  tickFormatter: (v: number) => v.toLocaleString(),
} as const;

const NOUN: Record<TrendBucket, string> = { hour: 'hour', shift: 'shift', day: 'day' };

/** Chart rows with axis labels and tooltip titles. The newest bucket is marked "so far" when it is still running. */
export function buildTrendRows(points: TrendPoint[], bucket: TrendBucket, lastIsOpen: boolean): Row[] {
  const spansDays = points.length > 0 && formatDay(points[0].start) !== formatDay(points[points.length - 1].start);
  return points.map((p, i) => {
    let label: string;
    let title: string;
    if (bucket === 'hour') {
      label = spansDays ? `${formatDay(p.start)} ${formatHour(p.start)}` : formatHour(p.start);
      title = formatDateTime(p.start);
    } else if (bucket === 'shift') {
      const sh = shiftOf(p.start);
      label = `${formatDay(sh.dayStart)} ${sh.letter}`;
      title = `${formatDay(sh.dayStart)}, Shift ${sh.letter} (${sh.hours})`;
    } else {
      label = formatDay(p.start);
      title = `${label}, 08:00 to 08:00`;
    }
    return { ...p, ...p.stops, label, title: lastIsOpen && i === points.length - 1 ? `${title} (so far)` : title };
  });
}

/** Charts (or a table) for production rows. */
export const TrendCharts: React.FC<{ rows: Row[]; bucket: TrendBucket; showTable: boolean; isStale: boolean }> = ({
  rows,
  bucket,
  showTable,
  isStale,
}) => {
  const noun = NOUN[bucket];
  return showTable ? (
        <div className={`bg-white rounded-xl border border-slate-200/90 shadow-sm overflow-x-auto ${isStale ? 'opacity-50' : ''}`}>
          <table className="w-full text-left text-xs min-w-[640px]">
            <thead className="bg-slate-50 text-slate-600 text-[11px] border-b border-slate-200">
              <tr>
                {['Period', 'Efficiency', 'RPM', 'Metres', 'Picks', 'Run min', 'Stop min', 'Offline min', ...STOP_SERIES.map((s) => `${s.label} stops`), 'Failed starts'].map((h) => (
                  <th key={h} className="py-2 px-3 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums text-slate-700">
              {[...rows].reverse().map((r) => (
                <tr key={r.start}>
                  <td className="py-2 px-3 whitespace-nowrap">{r.title}</td>
                  <td className="py-2 px-3 font-semibold text-slate-900">{r.efficiencyPct === null ? '—' : `${r.efficiencyPct}%`}</td>
                  <td className="py-2 px-3">{r.rpmAvg ?? '—'}</td>
                  <td className="py-2 px-3">{r.meters.toLocaleString()}</td>
                  <td className="py-2 px-3">{r.picks.toLocaleString()}</td>
                  <td className="py-2 px-3">{r.runMinutes.toLocaleString()}</td>
                  <td className="py-2 px-3">{r.stopMinutes.toLocaleString()}</td>
                  <td className="py-2 px-3">{r.offlineMinutes.toLocaleString()}</td>
                  {STOP_SERIES.map((s) => (
                    <td key={s.key} className="py-2 px-3">{r.stops[s.key]}</td>
                  ))}
                  <td className="py-2 px-3">{r.failedStarts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className={`grid grid-cols-1 lg:grid-cols-2 gap-3 transition-opacity ${isStale ? 'opacity-50' : ''}`}>
          <ChartCard title={`Efficiency by ${noun}`}>
            <LineChart data={rows} margin={margin}>
              <CartesianGrid vertical={false} stroke={GRID} />
              <XAxis {...xAxis} />
              <YAxis {...yAxis} domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v: number) => `${v}%`} />
              <ReferenceLine
                y={TARGET_PCT}
                stroke={MUTED}
                strokeWidth={1.5}
                strokeDasharray="6 4"
                label={{ value: `Target ${TARGET_PCT}%`, position: 'insideBottomRight', fontSize: 10, fill: MUTED }}
              />
              <Tooltip content={<ChartTooltip metrics={METRICS.efficiency} />} />
              <Line dataKey="efficiencyPct" stroke={BLUE} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: '#fff', strokeWidth: 2 }} isAnimationActive={false} />
            </LineChart>
          </ChartCard>

          <div className="lg:col-span-2">
            <ChartCard
              title={`Running, stopped and offline time by ${noun}`}
              note={
                <ul className="flex flex-wrap gap-x-3 text-[11px] text-slate-600">
                  {TIME_SERIES.map((s) => (
                    <li key={s.key} className="flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded-sm" style={{ background: s.color }} />
                      {s.label}
                    </li>
                  ))}
                </ul>
              }
            >
              <BarChart data={rows} margin={margin}>
                <CartesianGrid vertical={false} stroke={GRID} />
                <XAxis {...xAxis} />
                <YAxis {...yAxis} tickFormatter={(v: number) => `${Number.isInteger(v / 60) ? v / 60 : (v / 60).toFixed(1)} h`} />
                <Tooltip cursor={{ fill: '#f1f5f9' }} content={<ChartTooltip metrics={TIME_METRICS} />} />
                {TIME_SERIES.map((s) => (
                  <Bar key={s.key} dataKey={s.key} stackId="time" fill={s.color} stroke="#fff" strokeWidth={1} maxBarSize={24} isAnimationActive={false} />
                ))}
              </BarChart>
            </ChartCard>
          </div>

          <ChartCard title={`Average RPM while running, by ${noun}`}>
            <LineChart data={rows} margin={margin}>
              <CartesianGrid vertical={false} stroke={GRID} />
              <XAxis {...xAxis} />
              <YAxis {...yAxis} domain={[0, 'auto']} />
              <Tooltip content={<ChartTooltip metrics={METRICS.rpm} />} />
              <Line dataKey="rpmAvg" stroke={BLUE} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: '#fff', strokeWidth: 2 }} isAnimationActive={false} />
            </LineChart>
          </ChartCard>

          <ChartCard title={`Metres woven by ${noun}`}>
            <BarChart data={rows} margin={margin}>
              <CartesianGrid vertical={false} stroke={GRID} />
              <XAxis {...xAxis} />
              <YAxis {...yAxis} />
              <Tooltip cursor={{ fill: '#f1f5f9' }} content={<ChartTooltip metrics={METRICS.meters} />} />
              <Bar dataKey="meters" fill={BLUE} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
            </BarChart>
          </ChartCard>

          <ChartCard
            title={`Stops by ${noun} and cause`}
            note={
              <ul className="flex flex-wrap gap-x-3 text-[11px] text-slate-600">
                {STOP_SERIES.map((s) => (
                  <li key={s.key} className="flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-sm" style={{ background: s.color }} />
                    {s.label}
                  </li>
                ))}
              </ul>
            }
          >
            <BarChart data={rows} margin={margin}>
              <CartesianGrid vertical={false} stroke={GRID} />
              <XAxis {...xAxis} />
              <YAxis {...yAxis} allowDecimals={false} />
              <Tooltip cursor={{ fill: '#f1f5f9' }} content={<ChartTooltip metrics={STOP_METRICS} />} />
              {STOP_SERIES.map((s) => (
                <Bar key={s.key} dataKey={s.key} stackId="stops" fill={s.color} stroke="#fff" strokeWidth={1} maxBarSize={24} isAnimationActive={false} />
              ))}
            </BarChart>
          </ChartCard>
        </div>
);
};
