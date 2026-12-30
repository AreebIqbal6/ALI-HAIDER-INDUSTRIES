"use client";
import React, { useEffect, useId, useMemo, useState } from 'react';
import { Clock, Download, PauseCircle, Play, RotateCw, Table2 } from 'lucide-react';
import { useApiData } from '@/hooks/useApiData';
import { downloadCsv } from '@/lib/csv';
import {
  PREVIOUS_SHIFTS_COUNT,
  buildShiftColumns,
  formatShiftHm,
  formatStopMetric,
  shiftComparisonWindow,
  type StopDisplayMode,
} from '@/lib/shiftComparison';
import type { HistoryResponse } from '@/types/history';

const STOP_ROWS = [
  { key: 'WARP' as const, label: 'Warp', dotClass: 'bg-blue-600' },
  { key: 'FILLING' as const, label: 'Weft (Filling)', dotClass: 'bg-amber-500' },
  { key: 'SELVEDGE' as const, label: 'Selvedge (Leno)', dotClass: 'bg-emerald-600' },
  { key: 'OTHER' as const, label: 'Other / Manual', dotClass: 'bg-slate-500' },
];

function efficiencyTextClass(pct: number | null): string {
  if (pct === null) return 'text-slate-400';
  if (pct >= 90) return 'text-emerald-700';
  if (pct >= 75) return 'text-amber-700';
  return 'text-red-700';
}

export interface ShiftComparisonTableProps {
  machineId?: string;
  lineNumber?: number | null;
  title?: string;
  subtitle?: string;
}

export const ShiftComparisonTable: React.FC<ShiftComparisonTableProps> = ({
  machineId,
  lineNumber = null,
  title = 'Production shift monitoring',
  subtitle = 'Current + 6 previous shifts • Shift A 08:00–20:00 / Shift B 20:00–08:00 PKT',
}) => {
  const modeId = useId();
  const [stopMode, setStopMode] = useState<StopDisplayMode>('count');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const windowInfo = useMemo(() => shiftComparisonWindow(nowMs, PREVIOUS_SHIFTS_COUNT), [nowMs]);

  const requestUrl = useMemo(() => {
    const params = new URLSearchParams({
      from: windowInfo.fromIso,
      to: windowInfo.toIso,
      bucket: 'shift',
    });
    if (machineId) params.set('machineId', machineId);
    if (lineNumber !== null && lineNumber !== undefined) params.set('line', String(lineNumber));
    return `/api/history/report?${params.toString()}`;
  }, [lineNumber, machineId, windowInfo.fromIso, windowInfo.toIso]);

  const { data, error, isStale } = useApiData<HistoryResponse>(requestUrl, 30_000);

  const columns = useMemo(
    () => buildShiftColumns(data?.points ?? [], nowMs, PREVIOUS_SHIFTS_COUNT),
    [data?.points, nowMs],
  );

  const hasAnyData = columns.some((c) => c.hasData);

  const exportCsv = () => {
    const modeLabel = stopMode === 'count' ? 'count' : 'per 100k picks';
    const header = ['Metric', ...columns.map((c) => `${c.label} (${c.shiftName})`)];
    const csvRows = [
      header,
      ['Name', ...columns.map((c) => c.shiftName)],
      ['Start date', ...columns.map((c) => c.startDate)],
      ['Start time', ...columns.map((c) => c.startTime)],
      ['Shift time', ...columns.map((c) => formatShiftHm(c.shiftDurationMinutes))],
      ['Picks', ...columns.map((c) => (c.hasData ? c.picks : ''))],
      ['Meters', ...columns.map((c) => (c.hasData ? c.meters.toFixed(2) : ''))],
      ['RPM', ...columns.map((c) => (c.rpmAvg !== null ? c.rpmAvg : ''))],
      ['Run time', ...columns.map((c) => (c.hasData ? formatShiftHm(c.runMinutes) : ''))],
      ['Stop time', ...columns.map((c) => (c.hasData ? formatShiftHm(c.stopMinutes) : ''))],
      ['Efficiency %', ...columns.map((c) => (c.efficiencyPct !== null ? c.efficiencyPct.toFixed(1) : ''))],
      [
        `Stops (${modeLabel})`,
        ...columns.map((c) => formatStopMetric(c.totalStops, c.picks, stopMode, c.hasData)),
      ],
      ...STOP_ROWS.map((s) => [
        `  ${s.label} (${modeLabel})`,
        ...columns.map((c) => formatStopMetric(c.stops[s.key], c.picks, stopMode, c.hasData)),
      ]),
      ['Start attempts', ...columns.map((c) => (c.hasData ? c.failedStarts : ''))],
    ];
    const suffix = machineId ? `-${machineId}` : lineNumber ? `-line-${lineNumber}` : '-fleet';
    downloadCsv(`shift-comparison${suffix}.csv`, csvRows);
  };

  return (
    <section
      aria-label={title}
      className="bg-white rounded-xl border border-slate-200/90 shadow-sm overflow-hidden"
    >
      <div className="p-3.5 sm:p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Table2 size={16} className="text-slate-700 shrink-0" />
            <h2 className="text-sm sm:text-base font-semibold text-slate-900 tracking-tight truncate">
              {title}
            </h2>
          </div>
          <p className="text-[11px] text-slate-600 mt-0.5">{subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0 print:hidden">
          <label htmlFor={modeId} className="sr-only">
            Stop metric display
          </label>
          <select
            id={modeId}
            value={stopMode}
            onChange={(e) => setStopMode(e.target.value as StopDisplayMode)}
            className="bg-white border border-slate-300 rounded-lg px-2.5 min-h-[38px] text-xs font-medium text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <option value="count">Total stops</option>
            <option value="cmpx">Stops / 100k picks (CMPX)</option>
          </select>

          <button
            type="button"
            disabled={!hasAnyData}
            onClick={exportCsv}
            className="inline-flex items-center gap-1.5 px-3 min-h-[38px] rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <Download size={13} />
            <span>CSV</span>
          </button>
        </div>
      </div>

      {error && (
        <p
          role="alert"
          className="mx-3.5 sm:mx-5 mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
        >
          Shift comparison could not be loaded: {error}
        </p>
      )}

      <div className={`overflow-x-auto ${isStale && data ? 'opacity-60' : ''}`}>
        <table className="w-full min-w-[740px] border-collapse text-xs tabular-nums">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-slate-700">
              <th className="sticky left-0 z-10 bg-slate-50 py-2.5 px-3 sm:px-4 text-left font-semibold text-slate-600 border-r border-slate-200 w-[168px]">
                Metric
              </th>
              {columns.map((col) => (
                <th
                  key={col.startIso}
                  className={`py-2.5 px-2.5 text-center font-semibold border-r border-slate-100 last:border-r-0 ${
                    col.isCurrent ? 'bg-blue-50/80 text-blue-900' : 'text-slate-700'
                  }`}
                >
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-100 text-slate-800">
            {/* Name */}
            <tr>
              <th scope="row" className="sticky left-0 z-10 bg-white py-2 px-3 sm:px-4 text-left font-medium text-slate-600 border-r border-slate-200">
                Name
              </th>
              {columns.map((col) => (
                <td
                  key={col.startIso}
                  suppressHydrationWarning
                  className={`py-2 px-2.5 text-center font-bold border-r border-slate-100 last:border-r-0 ${
                    col.isCurrent ? 'bg-blue-50/40 text-blue-900' : 'text-slate-900'
                  }`}
                >
                  {col.shiftName}
                </td>
              ))}
            </tr>

            {/* Start */}
            <tr>
              <th scope="row" className="sticky left-0 z-10 bg-white py-2 px-3 sm:px-4 text-left font-medium text-slate-600 border-r border-slate-200">
                Start
              </th>
              {columns.map((col) => (
                <td
                  key={col.startIso}
                  suppressHydrationWarning
                  className={`py-2 px-2 text-center leading-tight border-r border-slate-100 last:border-r-0 ${
                    col.isCurrent ? 'bg-blue-50/40 text-slate-900' : 'text-slate-700'
                  }`}
                >
                  <span className="block font-mono text-[11px]">{col.startDate}</span>
                  <span className="block font-mono text-[10px] text-slate-500">{col.startTime}</span>
                </td>
              ))}
            </tr>

            {/* Shift time */}
            <tr>
              <th scope="row" className="sticky left-0 z-10 bg-white py-2 px-3 sm:px-4 text-left font-medium text-slate-600 border-r border-slate-200">
                <span className="inline-flex items-center gap-1.5">
                  <Clock size={13} className="text-slate-500 shrink-0" />
                  <span>Shift time</span>
                </span>
              </th>
              {columns.map((col) => (
                <td
                  key={col.startIso}
                  suppressHydrationWarning
                  className={`py-2 px-2.5 text-center font-mono border-r border-slate-100 last:border-r-0 ${
                    col.isCurrent ? 'bg-blue-50/40 text-slate-900 font-semibold' : 'text-slate-700'
                  }`}
                >
                  {formatShiftHm(col.shiftDurationMinutes)}
                </td>
              ))}
            </tr>

            {/* Picks */}
            <tr>
              <th scope="row" className="sticky left-0 z-10 bg-white py-2 px-3 sm:px-4 text-left font-medium text-slate-600 border-r border-slate-200">
                Picks
              </th>
              {columns.map((col) => (
                <td
                  key={col.startIso}
                  className={`py-2 px-2.5 text-center font-mono border-r border-slate-100 last:border-r-0 ${
                    col.isCurrent ? 'bg-blue-50/40 font-semibold text-slate-900' : ''
                  }`}
                >
                  {col.hasData ? col.picks.toLocaleString() : '—'}
                </td>
              ))}
            </tr>

            {/* Meters */}
            <tr>
              <th scope="row" className="sticky left-0 z-10 bg-white py-2 px-3 sm:px-4 text-left font-medium text-slate-600 border-r border-slate-200">
                Meters
              </th>
              {columns.map((col) => (
                <td
                  key={col.startIso}
                  className={`py-2 px-2.5 text-center font-mono border-r border-slate-100 last:border-r-0 ${
                    col.isCurrent ? 'bg-blue-50/40 font-semibold text-slate-900' : ''
                  }`}
                >
                  {col.hasData ? `${col.meters.toFixed(2)} m` : '—'}
                </td>
              ))}
            </tr>

            {/* RPM */}
            <tr>
              <th scope="row" className="sticky left-0 z-10 bg-white py-2 px-3 sm:px-4 text-left font-medium text-slate-600 border-r border-slate-200">
                RPM
              </th>
              {columns.map((col) => (
                <td
                  key={col.startIso}
                  className={`py-2 px-2.5 text-center font-mono border-r border-slate-100 last:border-r-0 ${
                    col.isCurrent ? 'bg-blue-50/40 font-semibold text-slate-900' : ''
                  }`}
                >
                  {col.rpmAvg !== null ? Math.round(col.rpmAvg) : '—'}
                </td>
              ))}
            </tr>

            {/* Run time */}
            <tr>
              <th scope="row" className="sticky left-0 z-10 bg-white py-2 px-3 sm:px-4 text-left font-medium text-slate-600 border-r border-slate-200">
                <span className="inline-flex items-center gap-1.5">
                  <Play size={13} className="text-emerald-600 shrink-0" />
                  <span>Run time</span>
                </span>
              </th>
              {columns.map((col) => (
                <td
                  key={col.startIso}
                  className={`py-2 px-2.5 text-center font-mono border-r border-slate-100 last:border-r-0 ${
                    col.isCurrent ? 'bg-blue-50/40 font-semibold text-slate-900' : ''
                  }`}
                >
                  {col.hasData ? formatShiftHm(col.runMinutes) : '—'}
                </td>
              ))}
            </tr>

            {/* Stop time */}
            <tr>
              <th scope="row" className="sticky left-0 z-10 bg-white py-2 px-3 sm:px-4 text-left font-medium text-slate-600 border-r border-slate-200">
                <span className="inline-flex items-center gap-1.5">
                  <PauseCircle size={13} className="text-red-500 shrink-0" />
                  <span>Stop time</span>
                </span>
              </th>
              {columns.map((col) => (
                <td
                  key={col.startIso}
                  className={`py-2 px-2.5 text-center font-mono border-r border-slate-100 last:border-r-0 ${
                    col.isCurrent ? 'bg-blue-50/40 font-semibold text-slate-900' : ''
                  }`}
                >
                  {col.hasData ? formatShiftHm(col.stopMinutes) : '—'}
                </td>
              ))}
            </tr>

            {/* Efficiency */}
            <tr className="bg-slate-50/60">
              <th scope="row" className="sticky left-0 z-10 bg-slate-50/90 py-2.5 px-3 sm:px-4 text-left font-semibold text-slate-900 border-r border-slate-200">
                Efficiency
              </th>
              {columns.map((col) => (
                <td
                  key={col.startIso}
                  className={`py-2.5 px-2.5 text-center font-mono font-bold border-r border-slate-100 last:border-r-0 ${
                    col.isCurrent ? 'bg-blue-50/60' : ''
                  } ${efficiencyTextClass(col.efficiencyPct)}`}
                >
                  {col.efficiencyPct !== null ? `${col.efficiencyPct.toFixed(1)}%` : '—'}
                </td>
              ))}
            </tr>

            {/* Stops total */}
            <tr className="border-t border-slate-200">
              <th scope="row" className="sticky left-0 z-10 bg-white py-2 px-3 sm:px-4 text-left font-semibold text-slate-900 border-r border-slate-200">
                {stopMode === 'count' ? 'Stops' : 'Stops / 100k picks'}
              </th>
              {columns.map((col) => (
                <td
                  key={col.startIso}
                  className={`py-2 px-2.5 text-center font-mono font-bold border-r border-slate-100 last:border-r-0 ${
                    col.isCurrent ? 'bg-blue-50/40 text-slate-900' : 'text-slate-900'
                  }`}
                >
                  {formatStopMetric(col.totalStops, col.picks, stopMode, col.hasData)}
                </td>
              ))}
            </tr>

            {/* Stop breakdown sub-rows */}
            {STOP_ROWS.map((row) => (
              <tr key={row.key}>
                <th scope="row" className="sticky left-0 z-10 bg-white py-1.5 pl-6 pr-3 text-left font-normal text-slate-600 border-r border-slate-200">
                  <span className="inline-flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-sm shrink-0 ${row.dotClass}`} />
                    <span>{row.label}</span>
                  </span>
                </th>
                {columns.map((col) => (
                  <td
                    key={col.startIso}
                    className={`py-1.5 px-2.5 text-center font-mono text-slate-700 border-r border-slate-100 last:border-r-0 ${
                      col.isCurrent ? 'bg-blue-50/40' : ''
                    }`}
                  >
                    {formatStopMetric(col.stops[row.key], col.picks, stopMode, col.hasData)}
                  </td>
                ))}
              </tr>
            ))}

            {/* Start attempts */}
            <tr className="border-t border-slate-200">
              <th scope="row" className="sticky left-0 z-10 bg-white py-2 px-3 sm:px-4 text-left font-medium text-slate-600 border-r border-slate-200">
                <span className="inline-flex items-center gap-1.5">
                  <RotateCw size={13} className="text-slate-500 shrink-0" />
                  <span>Start attempts</span>
                </span>
              </th>
              {columns.map((col) => (
                <td
                  key={col.startIso}
                  className={`py-2 px-2.5 text-center font-mono border-r border-slate-100 last:border-r-0 ${
                    col.isCurrent ? 'bg-blue-50/40 text-slate-900' : 'text-slate-700'
                  }`}
                >
                  {col.hasData ? col.failedStarts : '—'}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>

      {!data && !error && (
        <p className="py-2.5 px-4 text-[11px] text-slate-500 border-t border-slate-100">
          Loading shift comparison...
        </p>
      )}
    </section>
  );
};
