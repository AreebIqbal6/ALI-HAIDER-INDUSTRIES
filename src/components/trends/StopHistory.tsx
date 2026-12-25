"use client";
import React, { useId, useState } from 'react';
import { useApiData } from '@/hooks/useApiData';
import { formatDateTime, formatDuration } from '@/lib/format';
import { OPERATOR_REASON_LABELS } from '@/types';
import type { StopsResponse } from '@/types/history';
import { STOP_SERIES } from './TrendsPanel';

const RANGES = [
  { hours: 12, label: 'Last 12 hours' },
  { hours: 24, label: 'Last 24 hours' },
  { hours: 24 * 7, label: 'Last 7 days' },
  { hours: 24 * 14, label: 'Last 14 days' },
];

/** Every recorded stop of one loom, newest first, with real minutes lost per cause. */
export const StopHistory: React.FC<{ machineId: string }> = ({ machineId }) => {
  const rangeId = useId();
  const [hours, setHours] = useState(24);
  const { data, error, isStale } = useApiData<StopsResponse>(
    `/api/history/stops?${new URLSearchParams({ machineId, hours: String(hours) })}`,
    30_000,
  );
  const stops = data?.stops ?? [];
  // Only the newest stop can still be going on; an older one without an end lost its end message.
  const ongoingMs =
    data && stops[0]?.end === null ? Math.max(0, Date.parse(data.now) - Date.parse(stops[0].start)) : 0;
  const lengthOf = (i: number) => stops[i].durationMs ?? (i === 0 ? ongoingMs : 0);
  const totals = STOP_SERIES.map((s) => {
    let count = 0;
    let ms = 0;
    stops.forEach((x, i) => {
      if (x.category !== s.key) return;
      count += 1;
      ms += lengthOf(i);
    });
    return { ...s, count, ms };
  });

  return (
    <div className="bg-white rounded-xl border border-slate-200/90 p-3.5 sm:p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-semibold text-slate-800">Stop history</h2>
        <div>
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
          <p className="text-[11px] text-slate-500 mb-2">Showing the latest {stops.length} stops. Choose a shorter period to see all of it.</p>
        )}
        <div className="overflow-x-auto max-h-[60vh] overflow-y-auto">
          <table className="w-full text-left text-xs min-w-[560px]">
            <thead className="bg-slate-50 text-slate-600 text-[11px] sticky top-0">
              <tr>
                {['Started', 'Cause', 'Duration', 'Reason', 'Logged by'].map((h) => (
                  <th key={h} className="py-2 px-2.5 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {stops.map((s, i) => (
                <tr key={s.id} className={s.end === null && i === 0 ? 'bg-red-50/60' : ''}>
                  <td className="py-2 px-2.5 tabular-nums whitespace-nowrap">{formatDateTime(s.start)}</td>
                  <td className="py-2 px-2.5 font-medium text-slate-900">
                    {STOP_SERIES.find((x) => x.key === s.category)?.label ?? s.category}
                  </td>
                  <td className="py-2 px-2.5 tabular-nums whitespace-nowrap">
                    {s.durationMs !== null ? (
                      formatDuration(s.durationMs)
                    ) : i === 0 ? (
                      <span className="font-semibold text-red-700">{formatDuration(ongoingMs)}, stopped now</span>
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
                  <td colSpan={5} className="py-6 text-center text-slate-500">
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
