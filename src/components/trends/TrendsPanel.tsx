"use client";
import React, { useId, useMemo, useState } from 'react';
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
import { useTelemetry } from '@/contexts/TelemetryContext';
import { useApiData } from '@/hooks/useApiData';
import { formatDateTime, formatDay, formatHour } from '@/lib/format';
import type { StopCategory } from '@/types';
import type { TrendPoint, TrendRange, TrendResponse } from '@/types/history';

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

type Row = TrendPoint & { label: string; title: string } & Record<StopCategory, number>;
type Metric = { label: string; color: string; value: (r: Row) => string };

const METRICS: Record<'efficiency' | 'rpm' | 'meters', Metric[]> = {
  efficiency: [
    { label: 'Efficiency', color: BLUE, value: (r) => (r.efficiencyPct === null ? 'No data' : `${r.efficiencyPct}%`) },
    { label: 'Target', color: MUTED, value: () => `${TARGET_PCT}%` },
  ],
  rpm: [{ label: 'Average RPM while running', color: BLUE, value: (r) => (r.rpmAvg === null ? 'No data' : `${r.rpmAvg}`) }],
  meters: [{ label: 'Metres woven', color: BLUE, value: (r) => `${r.meters.toLocaleString()} m` }],
};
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

/** Efficiency, speed, output and stops by hour or by day. Fixed to one loom when machineId is given. */
export const TrendsPanel: React.FC<{ machineId?: string }> = ({ machineId }) => {
  const { looms } = useTelemetry();
  const scopeId = useId();
  const [range, setRange] = useState<TrendRange>('24h');
  const [scope, setScope] = useState('all');
  const [showTable, setShowTable] = useState(false);

  const loomList = useMemo(
    () => Object.values(looms).sort((a, b) => (a.loomNumber ?? 9999) - (b.loomNumber ?? 9999)),
    [looms],
  );
  const lines = useMemo(
    () => [...new Set(loomList.flatMap((l) => (l.lineNumber ? [l.lineNumber] : [])))].sort((a, b) => a - b),
    [loomList],
  );

  const params = new URLSearchParams({ range });
  if (machineId) params.set('machineId', machineId);
  else if (scope.startsWith('line:')) params.set('line', scope.slice(5));
  else if (scope.startsWith('loom:')) params.set('machineId', scope.slice(5));
  const { data, error, isStale } = useApiData<TrendResponse>(`/api/history/trend?${params}`);

  const rows = useMemo<Row[]>(
    () =>
      (data?.points ?? []).map((p, i, all) => {
        const label = data?.bucket === 'hour' ? formatHour(p.start) : formatDay(p.start);
        const base = data?.bucket === 'hour' ? formatDateTime(p.start) : `${label}, 08:00 to 08:00`;
        return { ...p, ...p.stops, label, title: i === all.length - 1 ? `${base} (so far)` : base };
      }),
    [data],
  );
  const hasData = rows.some((r) => r.efficiencyPct !== null || r.picks > 0);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold text-slate-800 mr-1">Trends</h2>
        <div role="group" aria-label="Time range" className="flex rounded-lg border border-slate-300 bg-white overflow-hidden">
          {(['24h', '14d'] as const).map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={range === r}
              onClick={() => setRange(r)}
              className={`px-3 min-h-[36px] text-xs font-medium cursor-pointer ${
                range === r ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {r === '24h' ? 'Last 24 hours' : 'Last 14 days'}
            </button>
          ))}
        </div>
        {!machineId && (
          <>
            <label htmlFor={scopeId} className="sr-only">Looms shown</label>
            <select
              id={scopeId}
              value={scope}
              onChange={(e) => setScope(e.target.value)}
              className="bg-white border border-slate-300 rounded-lg px-2 min-h-[36px] text-xs font-medium text-slate-800"
            >
              <option value="all">All looms</option>
              {lines.map((n) => (
                <option key={n} value={`line:${n}`}>Line {n}</option>
              ))}
              {loomList.map((l) => (
                <option key={l.machineId} value={`loom:${l.machineId}`}>
                  Loom {l.loomNumber ?? '—'} ({l.machineId})
                </option>
              ))}
            </select>
          </>
        )}
        <button
          type="button"
          aria-pressed={showTable}
          onClick={() => setShowTable((v) => !v)}
          className="px-3 min-h-[36px] rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
        >
          {showTable ? 'Show charts' : 'Show table'}
        </button>
      </div>

      {error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
          Trends could not be loaded: {error}
        </p>
      )}

      {!hasData ? (
        !error && (
          <p className="bg-white rounded-xl border border-slate-200/90 p-6 text-center text-xs text-slate-500">
            {data ? 'No production has been recorded in this period.' : 'Loading trends...'}
          </p>
        )
      ) : showTable ? (
        <div className={`bg-white rounded-xl border border-slate-200/90 shadow-sm overflow-x-auto ${isStale ? 'opacity-50' : ''}`}>
          <table className="w-full text-left text-xs min-w-[640px]">
            <thead className="bg-slate-50 text-slate-600 text-[11px] border-b border-slate-200">
              <tr>
                {['Period', 'Efficiency', 'RPM', 'Metres', 'Run min', 'Stop min', ...STOP_SERIES.map((s) => `${s.label} stops`)].map((h) => (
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
                  <td className="py-2 px-3">{r.runMinutes.toLocaleString()}</td>
                  <td className="py-2 px-3">{r.stopMinutes.toLocaleString()}</td>
                  {STOP_SERIES.map((s) => (
                    <td key={s.key} className="py-2 px-3">{r.stops[s.key]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className={`grid grid-cols-1 lg:grid-cols-2 gap-3 transition-opacity ${isStale ? 'opacity-50' : ''}`}>
          <ChartCard title={`Efficiency by ${data?.bucket}`}>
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

          <ChartCard title={`Average RPM while running, by ${data?.bucket}`}>
            <LineChart data={rows} margin={margin}>
              <CartesianGrid vertical={false} stroke={GRID} />
              <XAxis {...xAxis} />
              <YAxis {...yAxis} domain={[0, 'auto']} />
              <Tooltip content={<ChartTooltip metrics={METRICS.rpm} />} />
              <Line dataKey="rpmAvg" stroke={BLUE} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: '#fff', strokeWidth: 2 }} isAnimationActive={false} />
            </LineChart>
          </ChartCard>

          <ChartCard title={`Metres woven by ${data?.bucket}`}>
            <BarChart data={rows} margin={margin}>
              <CartesianGrid vertical={false} stroke={GRID} />
              <XAxis {...xAxis} />
              <YAxis {...yAxis} />
              <Tooltip cursor={{ fill: '#f1f5f9' }} content={<ChartTooltip metrics={METRICS.meters} />} />
              <Bar dataKey="meters" fill={BLUE} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
            </BarChart>
          </ChartCard>

          <ChartCard
            title={`Stops by ${data?.bucket} and cause`}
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
      )}
    </div>
  );
};
