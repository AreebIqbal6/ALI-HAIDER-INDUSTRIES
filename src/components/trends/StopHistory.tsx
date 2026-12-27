"use client";
import React, { useId, useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { useApiData } from '@/hooks/useApiData';
import { downloadCsv } from '@/lib/csv';
import { formatDateTime, formatDuration } from '@/lib/format';
import { OPERATOR_REASON_LABELS } from '@/types';
import type { StopsResponse } from '@/types/history';
import { STOP_SERIES } from './TrendCharts';

const RANGES = [
  { hours: 12, label: 'Last 12 hours' },
  { hours: 24, label: 'Last 24 hours' },
  { hours: 24 * 7, label: 'Last 7 days' },
  { hours: 24 * 14, label: 'Last 14 days' },
  { hours: 24 * 31, label: 'Last 31 days' },
];

const causeLabel = (c: string) => STOP_SERIES.find((x) => x.key === c)?.label ?? c;

/**
 * Recorded stops, newest first, with real time lost per cause. One loom or all looms; either a
 * period chosen here or a fixed `range` from the page around it.
 */
export const StopHistory: React.FC<{
  machineId?: string;
  range?: { from: string; to: string };
  loomName?: (machineId: string) => string;
}> = ({ machineId, range, loomName = (id) => id }) => {
  const rangeId = useId();
  const [hours, setHours] = useState(24);
  const params = new URLSearchParams(range ? { from: range.from, to: range.to } : { hours: String(hours) });
  if (machineId) params.set('machineId', machineId);
  const { data, error, isStale } = useApiData<StopsResponse>(`/api/history/stops?${params}`, 30_000);
  const stops = useMemo(() => data?.stops ?? [], [data]);

  // A stop without an end is still going on only if it is the newest stop of its loom;
  // an older one lost its end message.
  const lengths = useMemo(() => {
    const seen = new Set<string>();
    return stops.map((s) => {
      const newest = !seen.has(s.machineId);
      seen.add(s.machineId);
      if (s.durationMs !== null) return { ms: s.durationMs, ongoing: false };
      return newest && data ? { ms: Math.max(0, Date.parse(data.now) - Date.parse(s.start)), ongoing: true } : null;
    });
  }, [stops, data]);

  const totals = STOP_SERIES.map((s) => {
    let count = 0;
    let ms = 0;
    stops.forEach((x, i) => {
      if (x.category !== s.key) return;
      count += 1;
      ms += lengths[i]?.ms ?? 0;
    });
    return { ...s, count, ms };
  });

  const exportCsv = () =>
    downloadCsv(`stops${machineId ? `-${machineId}` : ''}.csv`, [
      ['Started', 'Loom', 'Cause', 'Ended', 'Minutes', 'Reason', 'Note', 'Logged by'],
      ...stops.map((s, i) => [
        formatDateTime(s.start),
        loomName(s.machineId),
        causeLabel(s.category),
        s.end ? formatDateTime(s.end) : lengths[i]?.ongoing ? 'still stopped' : 'not recorded',
        lengths[i] ? Math.round((lengths[i]!.ms / 60000) * 10) / 10 : '',
        s.reason ? OPERATOR_REASON_LABELS[s.reason] : '',
        s.note ?? '',
        s.declaredBy ?? '',
      ]),
    ]);

  const headers = ['Started', ...(machineId ? [] : ['Loom']), 'Cause', 'Duration', 'Reason', 'Logged by'];

  return (
    <div className="bg-white rounded-xl border border-slate-200/90 p-3.5 sm:p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-semibold text-slate-800">Stop history</h2>
        <div className="flex gap-2">
          {!range && (
            <>
              <label htmlFor={rangeId} className="sr-only">Period</label>
              <select
                id={rangeId}
                value={hours}
                onChange={(e) => setHours(Number(e.target.value))}
                className="bg-white border border-slate-300 rounded-lg px-2 min-h-[36px] text-xs font-medium text-slate-800"
              >
                {RANGES.map((r) => (
                  <option key={r.hours} value={r.hours}>{r.label}</option>
                ))}
              </select>
            </>
          )}
          <button
            type="button"
            disabled={stops.length === 0}
            onClick={exportCsv}
            className="inline-flex items-center gap-1.5 px-3 min-h-[36px] rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
          >
            <Download size={13} /> CSV
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
          Stop history could not be loaded: {error}
        </p>
      )}

      <div className={isStale && data ? 'opacity-50' : ''}>
        {stops.length > 0 && (
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3">
            {totals.map((t) => (
              <div key={t.key} className="rounded-lg border border-slate-200 px-3 py-2">
                <dt className="text-[11px] text-slate-500 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-sm" style={{ background: t.color }} />
                  {t.label}
                </dt>
                <dd className="text-sm font-semibold text-slate-900">
                  {t.count} {t.count === 1 ? 'stop' : 'stops'}
                  <span className="block text-[11px] font-normal text-slate-500">{formatDuration(t.ms)} lost</span>
                </dd>
              </div>
            ))}
          </dl>
        )}
        {data?.truncated && (
          <p className="text-[11px] text-slate-500 mb-2">
            Showing the latest {stops.length} stops. Choose a shorter period or one loom to see all of them.
          </p>
        )}
        <div className="overflow-x-auto max-h-[60vh] overflow-y-auto">
          <table className="w-full text-left text-xs min-w-[560px]">
            <thead className="bg-slate-50 text-slate-600 text-[11px] sticky top-0">
              <tr>
                {headers.map((h) => (
                  <th key={h} className="py-2 px-2.5 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {stops.map((s, i) => (
                <tr key={s.id} className={lengths[i]?.ongoing ? 'bg-red-50/60' : ''}>
                  <td className="py-2 px-2.5 tabular-nums whitespace-nowrap">{formatDateTime(s.start)}</td>
                  {!machineId && <td className="py-2 px-2.5 font-medium text-slate-900 whitespace-nowrap">{loomName(s.machineId)}</td>}
                  <td className="py-2 px-2.5 font-medium text-slate-900">{causeLabel(s.category)}</td>
                  <td className="py-2 px-2.5 tabular-nums whitespace-nowrap">
                    {s.durationMs !== null ? (
                      formatDuration(s.durationMs)
                    ) : lengths[i]?.ongoing ? (
                      <span className="font-semibold text-red-700">{formatDuration(lengths[i]!.ms)}, stopped now</span>
                    ) : (
                      <span className="text-slate-500">End not recorded</span>
                    )}
                  </td>
                  <td className="py-2 px-2.5">
                    {s.reason ? OPERATOR_REASON_LABELS[s.reason] : '—'}
                    {s.note && <span className="block text-[11px] text-slate-500">{s.note}</span>}
                  </td>
                  <td className="py-2 px-2.5">{s.declaredBy ?? '—'}</td>
                </tr>
              ))}
              {stops.length === 0 && !error && (
                <tr>
                  <td colSpan={headers.length} className="py-6 text-center text-slate-500">
                    {data ? 'No stops were recorded in this period.' : 'Loading stops...'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
