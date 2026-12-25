"use client";
import React, { useCallback, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Plus, Trash2, Wrench } from 'lucide-react';
import { useTelemetry } from '@/contexts/TelemetryContext';
import { useApiData } from '@/hooks/useApiData';
import { formatDate } from '@/lib/format';
import { describeRemaining, MAINTENANCE_CHANGED } from '@/lib/maintenance';
import type { MaintenanceResponse, MaintenanceStatus } from '@/types/history';
import { MaintenanceDialog, type MaintenanceDialogState } from './MaintenanceDialog';

const STATUS: Record<MaintenanceStatus, { label: string; icon: React.ElementType; badge: string; bar: string }> = {
  OVERDUE: { label: 'Overdue', icon: AlertTriangle, badge: 'bg-red-50 text-red-700 border-red-200', bar: 'bg-red-600' },
  DUE_SOON: { label: 'Due soon', icon: Clock, badge: 'bg-amber-50 text-amber-800 border-amber-200', bar: 'bg-amber-500' },
  OK: { label: 'OK', icon: CheckCircle2, badge: 'bg-emerald-50 text-emerald-700 border-emerald-200', bar: 'bg-emerald-600' },
};

const FILTERS = ['ALL', 'OVERDUE', 'DUE_SOON', 'OK'] as const;

/** Maintenance schedules and service history, for the whole shed or for one loom. */
export const MaintenancePanel: React.FC<{ machineId?: string }> = ({ machineId }) => {
  const { looms } = useTelemetry();
  const { data, error, reload } = useApiData<MaintenanceResponse>(
    machineId ? `/api/maintenance?${new URLSearchParams({ machineId })}` : '/api/maintenance',
  );
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('ALL');
  const [dialog, setDialog] = useState<MaintenanceDialogState | null>(null);
  const closeDialog = useCallback(() => setDialog(null), []);

  const loomList = useMemo(
    () => Object.values(looms).sort((a, b) => (a.loomNumber ?? 9999) - (b.loomNumber ?? 9999)),
    [looms],
  );
  const loomName = (id: string) => (looms[id]?.loomNumber ? `Loom ${looms[id].loomNumber}` : id);
  const plans = data?.plans ?? [];
  const shown = plans.filter((p) => filter === 'ALL' || p.status === filter);

  const saved = () => {
    setDialog(null);
    reload();
    window.dispatchEvent(new Event(MAINTENANCE_CHANGED));
  };

  return (
    <div className="space-y-3 sm:space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-1.5">
          {FILTERS.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={filter === s}
              onClick={() => setFilter(s)}
              className={`px-3 min-h-[36px] rounded-lg text-xs font-medium border cursor-pointer ${
                filter === s
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-100'
              }`}
            >
              {s === 'ALL'
                ? `All (${plans.length})`
                : `${STATUS[s].label} (${plans.filter((p) => p.status === s).length})`}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={loomList.length === 0}
            onClick={() => setDialog({ kind: 'repair' })}
            className="inline-flex items-center gap-1.5 px-3 min-h-[40px] rounded-lg bg-white border border-slate-300 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
          >
            <Wrench size={14} /> Log a repair
          </button>
          <button
            type="button"
            disabled={loomList.length === 0}
            onClick={() => setDialog({ kind: 'plan' })}
            className="inline-flex items-center gap-1.5 px-3 min-h-[40px] rounded-lg bg-blue-600 hover:bg-blue-700 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
          >
            <Plus size={14} /> Schedule maintenance
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
          Maintenance could not be loaded: {error}
        </p>
      )}

      <section aria-label="Schedules" className="bg-white rounded-xl border border-slate-200/90 shadow-sm overflow-x-auto">
        <table className="w-full text-left text-xs min-w-[720px]">
          <thead className="bg-slate-50 text-slate-600 text-[11px] border-b border-slate-200">
            <tr>
              {!machineId && <th className="py-2.5 px-3 font-medium">Loom</th>}
              <th className="py-2.5 px-3 font-medium">Task</th>
              <th className="py-2.5 px-3 font-medium">Status</th>
              <th className="py-2.5 px-3 font-medium">Used since last service</th>
              <th className="py-2.5 px-3 font-medium">Last done</th>
              <th className="py-2.5 px-3 font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-slate-700">
            {shown.map((p) => {
              const s = STATUS[p.status];
              const usage = [
                p.intervalRunHours && `${Math.floor(p.runHours).toLocaleString()} of ${p.intervalRunHours.toLocaleString()} run h`,
                p.intervalDays && `${Math.floor(p.daysSince)} of ${p.intervalDays} days`,
              ].filter(Boolean);
              return (
                <tr key={p.id}>
                  {!machineId && (
                    <td className="py-2.5 px-3 font-semibold text-slate-900 whitespace-nowrap">{loomName(p.machineId)}</td>
                  )}
                  <td className="py-2.5 px-3 font-medium text-slate-900">{p.taskName}</td>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium ${s.badge}`}>
                      <s.icon size={12} /> {s.label}
                    </span>
                    <span className="block text-[11px] text-slate-500 mt-0.5">{describeRemaining(p)}</span>
                  </td>
                  <td className="py-2.5 px-3 min-w-[170px]">
                    <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden" aria-hidden="true">
                      <div className={`h-full rounded-full ${s.bar}`} style={{ width: `${Math.min(100, p.usedFraction * 100)}%` }} />
                    </div>
                    <span className="block text-[11px] text-slate-500 mt-1 tabular-nums">{usage.join(', ')}</span>
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap tabular-nums">{formatDate(p.lastDoneAt)}</td>
                  <td className="py-2.5 px-3 whitespace-nowrap text-right">
                    <button
                      type="button"
                      onClick={() => setDialog({ kind: 'complete', plan: p })}
                      className="px-2.5 min-h-[34px] rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 cursor-pointer"
                    >
                      Mark as done
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${p.taskName} for ${loomName(p.machineId)}`}
                      onClick={() => setDialog({ kind: 'remove', plan: p })}
                      className="ml-1 p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 cursor-pointer align-middle"
                    >
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
              );
            })}
            {shown.length === 0 && !error && (
              <tr>
                <td colSpan={6} className="py-8 px-4 text-center text-slate-500">
                  {!data
                    ? 'Loading maintenance...'
                    : plans.length > 0
                      ? 'Nothing here with this status.'
                      : 'No maintenance scheduled yet. Add an oil change or another task to get reminders from real running hours.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      <section aria-label="Service history" className="bg-white rounded-xl border border-slate-200/90 shadow-sm overflow-x-auto">
        <h2 className="text-sm font-semibold text-slate-800 px-3 pt-3 pb-2">Service history</h2>
        <table className="w-full text-left text-xs min-w-[640px]">
          <thead className="bg-slate-50 text-slate-600 text-[11px] border-y border-slate-200">
            <tr>
              {['Date', ...(machineId ? [] : ['Loom']), 'Work', 'Type', 'Run hours since previous', 'Done by', 'Notes'].map((h) => (
                <th key={h} className="py-2 px-3 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-slate-700">
            {(data?.records ?? []).map((r) => (
              <tr key={r.id}>
                <td className="py-2 px-3 whitespace-nowrap tabular-nums">{formatDate(r.doneAt)}</td>
                {!machineId && (
                  <td className="py-2 px-3 font-semibold text-slate-900 whitespace-nowrap">{loomName(r.machineId)}</td>
                )}
                <td className="py-2 px-3 font-medium text-slate-900">{r.taskName}</td>
                <td className="py-2 px-3">{r.planId ? 'Scheduled' : 'Repair'}</td>
                <td className="py-2 px-3 tabular-nums">{r.runHours !== null ? `${r.runHours.toLocaleString()} h` : '—'}</td>
                <td className="py-2 px-3">{r.doneBy}</td>
                <td className="py-2 px-3 text-slate-500">{r.notes ?? '—'}</td>
              </tr>
            ))}
            {data && data.records.length === 0 && (
              <tr>
                <td colSpan={7} className="py-6 text-center text-slate-500">
                  No services or repairs recorded yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      {dialog && (
        <MaintenanceDialog
          dialog={dialog}
          machineId={machineId}
          looms={loomList}
          loomName={loomName}
          onClose={closeDialog}
          onSaved={saved}
        />
      )}
    </div>
  );
};
