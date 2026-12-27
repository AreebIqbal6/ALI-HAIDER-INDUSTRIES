"use client";
import React, { useId, useMemo, useState } from 'react';
import { useTelemetry } from '@/contexts/TelemetryContext';
import { useApiData } from '@/hooks/useApiData';
import type { TrendRange, TrendResponse } from '@/types/history';
import { buildTrendRows, TrendCharts } from './TrendCharts';

export { STOP_SERIES } from './TrendCharts';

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

  const rows = useMemo(() => buildTrendRows(data?.points ?? [], data?.bucket ?? 'hour', true), [data]);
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
      ) : (
        <TrendCharts rows={rows} bucket={data?.bucket ?? 'hour'} showTable={showTable} isStale={isStale} />
      )}
    </div>
  );
};
