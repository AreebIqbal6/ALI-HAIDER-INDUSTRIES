"use client";
import React, { useEffect, useId, useState } from 'react';
import toast from 'react-hot-toast';
import { X } from 'lucide-react';
import { apiRequest } from '@/lib/apiClient';
import { fromDateInput, toDateInput } from '@/lib/format';
import type { LoomClientState } from '@/types';
import type { MaintenancePlan } from '@/types/history';

export type MaintenanceDialogState =
  | { kind: 'plan' }
  | { kind: 'repair' }
  | { kind: 'complete' | 'remove'; plan: MaintenancePlan };

const TASK_SUGGESTIONS = [
  'Oil change',
  'Oil level check',
  'Greasing',
  'Air filter cleaning',
  'Relay nozzle check',
  'Belt inspection',
  'General overhaul',
];

const TEXT = {
  plan: { title: 'Schedule maintenance', submit: 'Save schedule', done: 'Schedule saved' },
  repair: { title: 'Log a repair', submit: 'Log repair', done: 'Repair logged' },
  complete: { title: 'Mark as done', submit: 'Mark as done', done: 'Service recorded' },
  remove: { title: 'Remove schedule', submit: 'Remove schedule', done: 'Schedule removed' },
};

const inputClass =
  'w-full bg-slate-50 border border-slate-300 rounded-lg p-2 text-xs font-medium min-h-[40px] text-slate-900';

const Field: React.FC<{ label: string; hint?: string; children: (id: string) => React.ReactNode }> = ({
  label,
  hint,
  children,
}) => {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium text-slate-700 mb-1">
        {label}
      </label>
      {children(id)}
      {hint && <p className="text-[11px] text-slate-500 mt-1">{hint}</p>}
    </div>
  );
};

export const MaintenanceDialog: React.FC<{
  dialog: MaintenanceDialogState;
  machineId?: string;
  looms: LoomClientState[];
  loomName: (id: string) => string;
  onClose: () => void;
  onSaved: () => void;
}> = ({ dialog, machineId, looms, loomName, onClose, onSaved }) => {
  const { kind } = dialog;
  const plan = 'plan' in dialog ? dialog.plan : null;
  const text = TEXT[kind];
  const titleId = useId();
  const [today] = useState(() => toDateInput(Date.now()));
  const [target, setTarget] = useState(
    machineId ? `loom:${machineId}` : kind === 'repair' ? `loom:${looms[0]?.machineId ?? ''}` : 'all:',
  );
  const [task, setTask] = useState('');
  const [runHours, setRunHours] = useState('');
  const [days, setDays] = useState('');
  const [alreadyRun, setAlreadyRun] = useState('');
  const [date, setDate] = useState(today);
  const [doneBy, setDoneBy] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const lines = [...new Set(looms.flatMap((l) => (l.lineNumber ? [l.lineNumber] : [])))].sort((a, b) => a - b);
  const families = [...new Set(looms.map((l) => l.family))].sort();

  const targetIds = (): string[] => {
    const split = target.indexOf(':');
    const type = target.slice(0, split);
    const value = target.slice(split + 1);
    if (type === 'loom') return [value];
    return looms
      .filter((l) => type === 'all' || (type === 'line' ? String(l.lineNumber) === value : l.family === value))
      .map((l) => l.machineId);
  };

  const buildBody = (): object => {
    const when = fromDateInput(date, Date.now());
    if (kind === 'plan') {
      return {
        action: 'savePlan',
        machineIds: targetIds(),
        taskName: task,
        intervalRunHours: runHours ? Number(runHours) : null,
        intervalDays: days ? Number(days) : null,
        lastDoneAt: when,
        hoursAlreadyRun: Number(alreadyRun || 0),
      };
    }
    if (kind === 'repair') {
      return { action: 'logRepair', machineId: targetIds()[0], taskName: task, doneBy, notes, doneAt: when };
    }
    if (kind === 'complete') {
      // Same day as the previous service: a picked date means midnight, so move it up to that service.
      const last = Date.parse(plan!.lastDoneAt);
      const doneAt = date === toDateInput(last) ? Math.max(Date.parse(when), last) : Date.parse(when);
      return { action: 'complete', planId: plan!.id, doneBy, notes, doneAt: new Date(doneAt).toISOString() };
    }
    return { action: 'removePlan', planId: plan!.id };
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (kind === 'plan' && !runHours && !days) {
      setError('Enter an interval in running hours, in days, or both.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await apiRequest('/api/operator/maintenance', buildBody());
      toast.success(text.done);
      onSaved();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save');
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 p-0 sm:p-4"
    >
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-t-2xl sm:rounded-2xl max-w-md w-full p-4 sm:p-6 shadow-2xl space-y-3 max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 id={titleId} className="text-base font-semibold text-slate-900">
              {text.title}
            </h3>
            {plan && (
              <p className="text-xs text-slate-500 mt-0.5">
                {plan.taskName}, {loomName(plan.machineId)}
              </p>
            )}
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {error && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
            {error}
          </p>
        )}

        {kind === 'remove' && (
          <p className="text-xs text-slate-700">Reminders for this task will stop. Past service records are kept.</p>
        )}

        {(kind === 'plan' || kind === 'repair') && (
          <>
            {!machineId && (
              <Field label={kind === 'plan' ? 'Apply to' : 'Loom'}>
                {(id) => (
                  <select id={id} value={target} onChange={(e) => setTarget(e.target.value)} className={inputClass}>
                    {kind === 'plan' && (
                      <>
                        <option value="all:">All looms ({looms.length})</option>
                        {families.map((f) => (
                          <option key={f} value={`family:${f}`}>
                            All {f}
                          </option>
                        ))}
                        {lines.map((n) => (
                          <option key={n} value={`line:${n}`}>
                            Line {n}
                          </option>
                        ))}
                      </>
                    )}
                    {looms.map((l) => (
                      <option key={l.machineId} value={`loom:${l.machineId}`}>
                        {loomName(l.machineId)}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            )}
            <Field label={kind === 'plan' ? 'Task' : 'What was repaired'}>
              {(id) => (
                <>
                  <input
                    id={id}
                    required
                    maxLength={80}
                    list={kind === 'plan' ? `${id}-list` : undefined}
                    value={task}
                    onChange={(e) => setTask(e.target.value)}
                    placeholder={kind === 'plan' ? 'e.g. Oil change' : 'e.g. Main motor belt replaced'}
                    className={inputClass}
                  />
                  <datalist id={`${id}-list`}>
                    {TASK_SUGGESTIONS.map((t) => (
                      <option key={t} value={t} />
                    ))}
                  </datalist>
                </>
              )}
            </Field>
          </>
        )}

        {kind === 'plan' && (
          <div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Every (running hours)">
                {(id) => (
                  <input
                    id={id}
                    type="number"
                    min={1}
                    max={100000}
                    value={runHours}
                    onChange={(e) => setRunHours(e.target.value)}
                    className={inputClass}
                  />
                )}
              </Field>
              <Field label="or every (days)">
                {(id) => (
                  <input
                    id={id}
                    type="number"
                    min={1}
                    max={3650}
                    value={days}
                    onChange={(e) => setDays(e.target.value)}
                    className={inputClass}
                  />
                )}
              </Field>
            </div>
            <p className="text-[11px] text-slate-500 mt-1">
              Take the interval from the loom&apos;s maintenance manual. If both are set, the one reached first counts.
            </p>
          </div>
        )}

        {kind !== 'remove' && (
          <Field label={kind === 'plan' ? 'Last done on' : 'Done on'}>
            {(id) => (
              <input
                id={id}
                type="date"
                required
                min={kind === 'complete' ? toDateInput(Date.parse(plan!.lastDoneAt)) : undefined}
                max={today}
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className={inputClass}
              />
            )}
          </Field>
        )}

        {kind === 'plan' && (
          <Field
            label="Running hours the logger did not see (optional)"
            hint="Hours run after that date but before the logger was installed. If a loom already has this task, only its interval changes."
          >
            {(id) => (
              <input
                id={id}
                type="number"
                min={0}
                max={100000}
                value={alreadyRun}
                onChange={(e) => setAlreadyRun(e.target.value)}
                placeholder="0"
                className={inputClass}
              />
            )}
          </Field>
        )}

        {(kind === 'complete' || kind === 'repair') && (
          <>
            <Field label="Done by">
              {(id) => (
                <input
                  id={id}
                  required
                  maxLength={64}
                  value={doneBy}
                  onChange={(e) => setDoneBy(e.target.value)}
                  placeholder="Technician name"
                  className={inputClass}
                />
              )}
            </Field>
            <Field label="Notes (optional)">
              {(id) => (
                <textarea
                  id={id}
                  maxLength={500}
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Parts used, oil grade, findings"
                  className={inputClass}
                />
              )}
            </Field>
          </>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 min-h-[44px] text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className={`px-4 min-h-[44px] text-xs font-semibold text-white rounded-lg cursor-pointer disabled:opacity-50 ${
              kind === 'remove' ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-blue-700'
            }`}
          >
            {saving ? 'Saving...' : text.submit}
          </button>
        </div>
      </form>
    </div>
  );
};
