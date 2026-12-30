"use client";
import React, { useId, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Download } from 'lucide-react';
import { useTelemetry } from '@/contexts/TelemetryContext';
import { useApiData } from '@/hooks/useApiData';
import { downloadCsv } from '@/lib/csv';
import { formatDay, toDateInput } from '@/lib/format';
import { bucketStart, productionDayStart, type HistoryBucket } from '@/lib/shifts';
import type { HistoryResponse, LoggerHealthResponse, TrendPoint } from '@/types/history';
import { buildTrendRows, STOP_SERIES, TrendCharts } from '@/components/trends/TrendCharts';
import { ShiftComparisonTable } from '@/components/trends/ShiftComparisonTable';
import { StopHistory } from '@/components/trends/StopHistory';

const DAY = 86_400_000;
const MAX_DAYS: Record<HistoryBucket, number> = { hour: 8, shift: 93, day: 400 };
const BUCKET_LABEL: Record<HistoryBucket, string> = { hour: 'By hour', shift: 'By shift', day: 'By day' };

type Preset = 'today' | 'yesterday' | 'last7' | 'last30' | 'thisMonth' | 'lastMonth' | 'custom';
const PRESETS: { key: Preset; label: string; bucket: HistoryBucket }[] = [
  { key: 'today', label: 'Today (from 08:00)', bucket: 'hour' },
  { key: 'yesterday', label: 'Yesterday', bucket: 'hour' },
  { key: 'last7', label: 'Last 7 days', bucket: 'shift' },
  { key: 'last30', label: 'Last 30 days', bucket: 'day' },
  { key: 'thisMonth', label: 'This month', bucket: 'day' },
  { key: 'lastMonth', label: 'Last month', bucket: 'day' },
  { key: 'custom', label: 'Choose dates', bucket: 'day' },
];

/** [from, to) for a preset, on production days (08:00 to 08:00 Pakistan time). */
function presetRange(p: Preset, nowMs: number, fromDate: string, toDate: string): [number, number] {
  const today = bucketStart(nowMs, 'day');
  const month = toDateInput(today).slice(0, 7);
  switch (p) {
    case 'today':
      return [today, today + DAY];
    case 'yesterday':
      return [today - DAY, today];
    case 'last7':
      return [today - 6 * DAY, today + DAY];
    case 'last30':
      return [today - 29 * DAY, today + DAY];
    case 'thisMonth':
      return [productionDayStart(`${month}-01`), today + DAY];
    case 'lastMonth': {
      const [y, m] = month.split('-').map(Number);
      const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
      return [productionDayStart(`${prev}-01`), productionDayStart(`${month}-01`)];
    }
    default:
      return [productionDayStart(fromDate), productionDayStart(toDate) + DAY];
  }
}

function sum(points: TrendPoint[]) {
  const t = points.reduce(
    (a, p) => ({
      run: a.run + p.runMinutes,
      stop: a.stop + p.stopMinutes,
      offline: a.offline + p.offlineMinutes,
      failed: a.failed + p.failedStarts,
      picks: a.picks + p.picks,
      meters: a.meters + p.meters,
      stops: a.stops + p.stops.WARP + p.stops.FILLING + p.stops.SELVEDGE + p.stops.OTHER,
    }),
    { run: 0, stop: 0, offline: 0, failed: 0, picks: 0, meters: 0, stops: 0 },
  );
  return { ...t, efficiency: t.run + t.stop > 0 ? Math.round((t.run / (t.run + t.stop)) * 1000) / 10 : null };
}

const hoursText = (minutes: number) => `${(minutes / 60).toFixed(1)} h`;
const selectClass = 'bg-white border border-slate-300 rounded-lg px-2 min-h-[38px] text-xs font-medium text-slate-800';

export const HistoryView: React.FC = () => {
  const { looms } = useTelemetry();
  const search = useSearchParams();
  const ids = { preset: useId(), from: useId(), to: useId(), bucket: useId(), scope: useId() };
  const [nowMs] = useState(() => Date.now());
  const [preset, setPreset] = useState<Preset>('last7');
  const [bucket, setBucket] = useState<HistoryBucket>('shift');
  const [fromDate, setFromDate] = useState(() => toDateInput(nowMs - 7 * DAY));
  const [toDate, setToDate] = useState(() => toDateInput(nowMs));
  const [scope, setScope] = useState(() => {
    const m = search.get('machineId');
    return m ? `loom:${m}` : 'all';
  });
  const [showTable, setShowTable] = useState(false);

  const loomList = useMemo(
    () => Object.values(looms).sort((a, b) => (a.loomNumber ?? 9999) - (b.loomNumber ?? 9999)),
    [looms],
  );
  const lines = [...new Set(loomList.flatMap((l) => (l.lineNumber ? [l.lineNumber] : [])))].sort((a, b) => a - b);
  const loomName = (id: string) => (looms[id]?.loomNumber ? `Loom ${looms[id].loomNumber}` : id);

  const [fromMs, toMs] = presetRange(preset, nowMs, fromDate, toDate);
  const days = (toMs - fromMs) / DAY;
  const invalid = !(fromMs < toMs) ? 'The start date must be before the end date.' : null;
  const effectiveBucket: HistoryBucket =
    days <= MAX_DAYS[bucket] ? bucket : days <= MAX_DAYS.shift ? 'shift' : 'day';
  const tooLong = days > MAX_DAYS.day ? `Choose at most ${MAX_DAYS.day} days.` : null;

  const machineId = scope.startsWith('loom:') ? scope.slice(5) : undefined;
  const params = new URLSearchParams({
    from: new Date(fromMs).toISOString(),
    to: new Date(toMs).toISOString(),
    bucket: effectiveBucket,
  });
  if (machineId) params.set('machineId', machineId);
  if (scope.startsWith('line:')) params.set('line', scope.slice(5));
  const { data, error, isStale } = useApiData<HistoryResponse>(
    invalid || tooLong ? '' : `/api/history/report?${params}`,
    120_000,
  );

  const loggerParams = new URLSearchParams({ from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() });
  if (machineId) loggerParams.set('machineId', machineId);
  const logger = useApiData<LoggerHealthResponse>(
    invalid || tooLong || days > 93 ? '' : `/api/history/logger?${loggerParams}`,
    300_000,
  );
  const loggerDays = (logger.data?.days ?? []).filter(
    (d) => !scope.startsWith('line:') || String(looms[d.machineId]?.lineNumber) === scope.slice(5),
  );

  const rows = useMemo(
    () => (data ? buildTrendRows(data.points, data.bucket, data.open) : []),
    [data],
  );
  const total = sum(data?.points ?? []);
  const hasData = rows.some((r) => r.efficiencyPct !== null || r.picks > 0);
  const loomRows = [...(data?.looms ?? [])].sort(
    (a, b) => (looms[a.machineId]?.loomNumber ?? 9999) - (looms[b.machineId]?.loomNumber ?? 9999),
  );
  const exportLogger = () =>
    downloadCsv(`logger-health-${periodName}.csv`, [
      ['Day', 'Loom', 'Messages', 'Hours with data', 'Restarts', 'Most unsent messages', 'Clock known %', 'Firmware', 'IP', 'Last error'],
      ...loggerDays.map((d) => [formatDay(d.day), loomName(d.machineId), d.messages, d.hoursWithData, d.restarts, d.maxBacklog, d.clockSyncedPct, d.firmware, d.ipAddress, d.lastError]),
    ]);
  const periodName = `${toDateInput(fromMs)}_to_${toDateInput(toMs - 1)}`;

  const exportPeriods = () =>
    downloadCsv(`production-${periodName}.csv`, [
      ['Period', 'Efficiency %', 'Average RPM', 'Metres', 'Picks', 'Run min', 'Stop min', 'Offline min', ...STOP_SERIES.map((s) => `${s.label} stops`), 'Failed starts'],
      ...rows.map((r) => [r.title, r.efficiencyPct, r.rpmAvg, r.meters, r.picks, r.runMinutes, r.stopMinutes, r.offlineMinutes, ...STOP_SERIES.map((s) => r.stops[s.key]), r.failedStarts]),
    ]);
  const exportLooms = () =>
    downloadCsv(`production-per-loom-${periodName}.csv`, [
      ['Loom', 'Machine ID', 'Efficiency %', 'Average RPM', 'Metres', 'Picks', 'Run h', 'Stop h', 'Offline h', ...STOP_SERIES.map((s) => `${s.label} stops`), 'Failed starts'],
      ...loomRows.map((l) => [
        loomName(l.machineId), l.machineId, l.efficiencyPct, l.rpmAvg, l.meters, l.picks,
        (l.runMinutes / 60).toFixed(1), (l.stopMinutes / 60).toFixed(1), (l.offlineMinutes / 60).toFixed(1),
        ...STOP_SERIES.map((s) => l.stops[s.key]), l.failedStarts,
      ]),
    ]);

  return (
    <div className="p-2.5 sm:p-5 space-y-3.5 h-[calc(100dvh-56px)] overflow-y-auto overscroll-y-contain bg-[#e8ebf0]">
      <div>
        <h1 className="text-lg sm:text-2xl font-bold text-slate-900 tracking-tight leading-tight">Production history</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Past production, stops and efficiency for any period. Days run 08:00 to 08:00 (Shift A 08:00-20:00, Shift B 20:00-08:00).
        </p>
      </div>

      <div className="bg-white p-3 rounded-xl border border-slate-200/90 shadow-sm flex flex-wrap items-end gap-2">
        <div>
          <label htmlFor={ids.preset} className="block text-[11px] font-medium text-slate-500 mb-0.5">Period</label>
          <select
            id={ids.preset}
            value={preset}
            onChange={(e) => {
              const p = e.target.value as Preset;
              setPreset(p);
              setBucket(PRESETS.find((x) => x.key === p)!.bucket);
            }}
            className={selectClass}
          >
            {PRESETS.map((p) => (
              <option key={p.key} value={p.key}>{p.label}</option>
            ))}
          </select>
        </div>
        {preset === 'custom' && (
          <>
            <div>
              <label htmlFor={ids.from} className="block text-[11px] font-medium text-slate-500 mb-0.5">From</label>
              <input id={ids.from} type="date" value={fromDate} max={toDateInput(nowMs)} onChange={(e) => setFromDate(e.target.value)} className={selectClass} />
            </div>
            <div>
              <label htmlFor={ids.to} className="block text-[11px] font-medium text-slate-500 mb-0.5">To (included)</label>
              <input id={ids.to} type="date" value={toDate} max={toDateInput(nowMs)} onChange={(e) => setToDate(e.target.value)} className={selectClass} />
            </div>
          </>
        )}
        <div>
          <label htmlFor={ids.bucket} className="block text-[11px] font-medium text-slate-500 mb-0.5">Group</label>
          <select id={ids.bucket} value={effectiveBucket} onChange={(e) => setBucket(e.target.value as HistoryBucket)} className={selectClass}>
            {(Object.keys(BUCKET_LABEL) as HistoryBucket[]).map((b) => (
              <option key={b} value={b} disabled={days > MAX_DAYS[b]}>
                {BUCKET_LABEL[b]}{days > MAX_DAYS[b] ? ` (max ${MAX_DAYS[b]} days)` : ''}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={ids.scope} className="block text-[11px] font-medium text-slate-500 mb-0.5">Looms</label>
          <select id={ids.scope} value={scope} onChange={(e) => setScope(e.target.value)} className={selectClass}>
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
        </div>
        <button
          type="button"
          aria-pressed={showTable}
          onClick={() => setShowTable((v) => !v)}
          className="px-3 min-h-[38px] rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
        >
          {showTable ? 'Show charts' : 'Show table'}
        </button>
        <button
          type="button"
          disabled={!hasData}
          onClick={exportPeriods}
          className="inline-flex items-center gap-1.5 px-3 min-h-[38px] rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
        >
          <Download size={13} /> CSV
        </button>
      </div>

      {(invalid || tooLong || error) && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
          {invalid || tooLong || `History could not be loaded: ${error}`}
        </p>
      )}

      <dl className={`grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3 ${isStale ? 'opacity-50' : ''}`}>
        {[
          ['Efficiency', total.efficiency !== null ? `${total.efficiency}%` : '—'],
          ['Metres woven', `${Math.round(total.meters).toLocaleString()} m`],
          ['Picks', total.picks.toLocaleString()],
          ['Running time', hoursText(total.run)],
          ['Stopped time', hoursText(total.stop)],
          ['Offline (no data)', hoursText(total.offline)],
          ['Stops', total.stops.toLocaleString()],
          ['Failed start attempts', total.failed.toLocaleString()],
        ].map(([label, value]) => (
          <div key={label} className="bg-white p-3.5 rounded-xl border border-slate-200/90 shadow-sm">
            <dt className="text-xs font-medium text-slate-500">{label}</dt>
            <dd className="text-xl font-bold text-slate-900 mt-0.5">{value}</dd>
          </div>
        ))}
      </dl>

      <ShiftComparisonTable
        machineId={machineId}
        lineNumber={scope.startsWith('line:') ? Number(scope.slice(5)) : null}
      />

      {!hasData ? (
        !error && !invalid && !tooLong && (
          <p className="bg-white rounded-xl border border-slate-200/90 p-6 text-center text-xs text-slate-500">
            {data ? 'No production was recorded in this period.' : 'Loading history...'}
          </p>
        )
      ) : (
        <TrendCharts rows={rows} bucket={data!.bucket} showTable={showTable} isStale={isStale} />
      )}

      {loomRows.length > 0 && (
        <section aria-label="Production per loom" className="bg-white rounded-xl border border-slate-200/90 shadow-sm overflow-x-auto">
          <div className="flex items-center justify-between px-3 pt-3 pb-2">
            <h2 className="text-sm font-semibold text-slate-800">Per loom</h2>
            <button
              type="button"
              onClick={exportLooms}
              className="inline-flex items-center gap-1.5 px-3 min-h-[34px] rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Download size={13} /> CSV
            </button>
          </div>
          <table className="w-full text-left text-xs min-w-[760px]">
            <thead className="bg-slate-50 text-slate-600 text-[11px] border-y border-slate-200">
              <tr>
                {['Loom', 'Efficiency', 'Avg RPM', 'Metres', 'Picks', 'Run', 'Stopped', 'Offline', ...STOP_SERIES.map((s) => s.label), 'Failed starts'].map((h) => (
                  <th key={h} className="py-2 px-3 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 tabular-nums">
              {loomRows.map((l) => (
                <tr key={l.machineId}>
                  <td className="py-2 px-3">
                    <button
                      type="button"
                      onClick={() => setScope(`loom:${l.machineId}`)}
                      className="font-semibold text-blue-700 hover:underline cursor-pointer"
                      title="Show only this loom"
                    >
                      {loomName(l.machineId)}
                    </button>
                  </td>
                  <td className="py-2 px-3 font-semibold text-slate-900">{l.efficiencyPct !== null ? `${l.efficiencyPct.toFixed(1)}%` : '—'}</td>
                  <td className="py-2 px-3">{l.rpmAvg ?? '—'}</td>
                  <td className="py-2 px-3">{Math.round(l.meters).toLocaleString()} m</td>
                  <td className="py-2 px-3">{l.picks.toLocaleString()}</td>
                  <td className="py-2 px-3">{hoursText(l.runMinutes)}</td>
                  <td className="py-2 px-3">{hoursText(l.stopMinutes)}</td>
                  <td className="py-2 px-3">{hoursText(l.offlineMinutes)}</td>
                  {STOP_SERIES.map((s) => (
                    <td key={s.key} className="py-2 px-3">{l.stops[s.key]}</td>
                  ))}
                  <td className="py-2 px-3">{l.failedStarts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {!invalid && !tooLong && days <= 93 && (
        <section aria-label="Logger health" className="bg-white rounded-xl border border-slate-200/90 shadow-sm overflow-x-auto">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-3 pb-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-800">Logger health per day</h2>
              <p className="text-[11px] text-slate-500">
                From the loggers&apos; own reports, kept for the last 30 days. Restarts usually mean a power problem.
              </p>
            </div>
            <button
              type="button"
              disabled={loggerDays.length === 0}
              onClick={exportLogger}
              className="inline-flex items-center gap-1.5 px-3 min-h-[34px] rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
            >
              <Download size={13} /> CSV
            </button>
          </div>
          {logger.error ? (
            <p role="alert" className="mx-3 mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
              Logger health could not be loaded: {logger.error}
            </p>
          ) : (
            <table className="w-full text-left text-xs min-w-[760px]">
              <thead className="bg-slate-50 text-slate-600 text-[11px] border-y border-slate-200">
                <tr>
                  {['Day', 'Loom', 'Messages', 'Hours with data', 'Restarts', 'Most unsent', 'Clock known', 'Firmware', 'IP', 'Last error'].map((h) => (
                    <th key={h} className="py-2 px-3 font-medium">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700 tabular-nums">
                {loggerDays.map((d) => (
                  <tr key={`${d.day}-${d.machineId}`}>
                    <td className="py-2 px-3 whitespace-nowrap">{formatDay(d.day)}</td>
                    <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap">{loomName(d.machineId)}</td>
                    <td className="py-2 px-3">{d.messages.toLocaleString()}</td>
                    <td className="py-2 px-3">{d.hoursWithData}</td>
                    <td className={`py-2 px-3 ${d.restarts > 2 ? 'font-semibold text-red-700' : ''}`}>{d.restarts}</td>
                    <td className="py-2 px-3">{d.maxBacklog ?? '—'}</td>
                    <td className="py-2 px-3">{d.clockSyncedPct !== null ? `${d.clockSyncedPct}%` : '—'}</td>
                    <td className="py-2 px-3 whitespace-nowrap">{d.firmware ?? '—'}</td>
                    <td className="py-2 px-3">{d.ipAddress ?? '—'}</td>
                    <td className="py-2 px-3 text-slate-500">{d.lastError ?? '—'}</td>
                  </tr>
                ))}
                {loggerDays.length === 0 && (
                  <tr>
                    <td colSpan={10} className="py-6 text-center text-slate-500">
                      {!logger.data
                        ? 'Loading logger health...'
                        : logger.data.available
                          ? 'No logger reports in this period.'
                          : 'Logger health is only kept in cloud mode.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </section>
      )}

      {!invalid && !tooLong && days <= 93 && (
        <StopHistory
          key={`${scope}-${fromMs}-${toMs}`}
          machineId={machineId}
          range={{ from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() }}
          loomName={loomName}
        />
      )}
    </div>
  );
};

