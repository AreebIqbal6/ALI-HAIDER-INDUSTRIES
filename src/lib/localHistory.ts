// Local LAN mode: hourly production history, stop log and maintenance data.
// Kept apart from localStore's file because it is larger and may be written less often.
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import type { OperatorReasonCode, StopCategory } from '@/types';
import type { MaintenancePlanInput, MaintenanceRecord, StopCounts, StopRecord } from '@/types/history';

export const HOUR_MS = 3_600_000;
const RETENTION_MS = 35 * 24 * HOUR_MS;
const MAX_STOPS = 20_000;
const WRITE_DELAY_MS = 10_000;
const FILE = path.join(process.cwd(), 'data', 'local_history.json');

export interface HourBucket {
  machineId: string;
  hourStart: number;
  runMs: number;
  stopMs: number;
  picks: number;
  /** Sum of rpm x runMs, for a run-time weighted average. */
  rpmRunMs: number;
  stops: StopCounts;
}

interface StoredPlan extends Omit<MaintenancePlanInput, 'runHours'> {
  /** The machine's total run time at the last service. Can be negative (hours run before the logger). */
  baselineRunMs: number;
}

interface HistoryState {
  hours: Map<string, HourBucket>;
  /** Oldest first. */
  stops: StopRecord[];
  totalRunMs: Map<string, number>;
  plans: StoredPlan[];
  records: MaintenanceRecord[];
}

function load(): HistoryState {
  try {
    if (fs.existsSync(FILE)) {
      const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      return {
        hours: new Map((raw.hours ?? []).map((h: HourBucket) => [key(h.machineId, h.hourStart), h])),
        stops: raw.stops ?? [],
        totalRunMs: new Map(raw.totalRunMs ?? []),
        plans: raw.plans ?? [],
        records: raw.records ?? [],
      };
    }
  } catch (err) {
    console.warn('[LocalHistory] Error reading local_history.json:', err);
  }
  return { hours: new Map(), stops: [], totalRunMs: new Map(), plans: [], records: [] };
}

const globalKey = Symbol.for('weavesync.localhistory.v1');
const globalAny = globalThis as unknown as { [globalKey]?: HistoryState };
const state = (globalAny[globalKey] ??= load());

let timer: NodeJS.Timeout | null = null;

function writeNow() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = `${FILE}.tmp.${process.pid}`;
    fs.writeFileSync(
      tmp,
      JSON.stringify({
        hours: [...state.hours.values()],
        stops: state.stops,
        totalRunMs: [...state.totalRunMs],
        plans: state.plans,
        records: state.records,
      }),
      'utf8',
    );
    fs.renameSync(tmp, FILE);
  } catch {
    // Non-fatal on read-only filesystems (e.g. Vercel serverless)
  }
}

function writeSoon() {
  if (timer) return;
  timer = setTimeout(writeNow, WRITE_DELAY_MS);
  timer.unref?.();
}

function key(machineId: string, hourStart: number) {
  return `${machineId}|${hourStart}`;
}

function bucketFor(machineId: string, ms: number): HourBucket {
  const hourStart = Math.floor(ms / HOUR_MS) * HOUR_MS;
  const k = key(machineId, hourStart);
  let b = state.hours.get(k);
  if (!b) {
    b = { machineId, hourStart, runMs: 0, stopMs: 0, picks: 0, rpmRunMs: 0, stops: { WARP: 0, FILLING: 0, SELVEDGE: 0, OTHER: 0 } };
    state.hours.set(k, b);
    prune(ms);
  }
  return b;
}

function prune(nowMs: number) {
  const oldest = nowMs - RETENTION_MS;
  for (const [k, b] of state.hours) if (b.hourStart < oldest) state.hours.delete(k);
  state.stops = state.stops.filter((s) => s.end === null || Date.parse(s.end) >= oldest).slice(-MAX_STOPS);
}

function openStopFor(machineId: string): StopRecord | undefined {
  return state.stops.findLast((s) => s.machineId === machineId && s.end === null);
}

/** Called for every accepted telemetry frame. */
export function recordHistory(p: {
  machineId: string;
  nowMs: number;
  state: 'RUNNING' | 'STOPPED' | 'OFFLINE';
  category: StopCategory | null;
  since: string;
  elapsedMs: number;
  picksDelta: number;
  rpm: number;
}): void {
  const b = bucketFor(p.machineId, p.nowMs);
  b.picks += p.picksDelta;
  if (p.state === 'RUNNING') {
    b.runMs += p.elapsedMs;
    b.rpmRunMs += p.elapsedMs * p.rpm;
    state.totalRunMs.set(p.machineId, (state.totalRunMs.get(p.machineId) ?? 0) + p.elapsedMs);
  } else if (p.state === 'STOPPED') {
    b.stopMs += p.elapsedMs;
  }

  const open = openStopFor(p.machineId);
  if (p.state === 'STOPPED') {
    if (!open) {
      const category = p.category ?? 'OTHER';
      state.stops.push({
        id: randomUUID(), machineId: p.machineId, category, start: p.since,
        end: null, durationMs: null, reason: null, note: null, declaredBy: null,
      });
      b.stops[category] += 1;
    } else if (open.category === 'OTHER' && p.category && p.category !== 'OTHER') {
      // The logger refines the cause shortly after the stop: move the count with it.
      const started = bucketFor(p.machineId, Date.parse(open.start));
      started.stops.OTHER = Math.max(0, started.stops.OTHER - 1);
      started.stops[p.category] += 1;
      open.category = p.category;
    }
  } else if (p.state === 'RUNNING' && open) {
    open.end = new Date(p.nowMs).toISOString();
    open.durationMs = Math.max(0, p.nowMs - Date.parse(open.start));
  }
  writeSoon();
}

export function setOpenStopReason(machineId: string, reason: string, note: string | null, declaredBy: string): void {
  const open = openStopFor(machineId);
  if (!open) return;
  Object.assign(open, { reason: reason as OperatorReasonCode, note, declaredBy });
  writeSoon();
}

export function getHours(fromMs: number, machineIds: Set<string>): HourBucket[] {
  return [...state.hours.values()].filter((b) => b.hourStart >= fromMs && machineIds.has(b.machineId));
}

/** Newest first. */
export function getStops(fromMs: number, machineId: string | null, limit: number): StopRecord[] {
  const out: StopRecord[] = [];
  for (let i = state.stops.length - 1; i >= 0 && out.length < limit; i--) {
    const s = state.stops[i];
    if (Date.parse(s.start) >= fromMs && (!machineId || s.machineId === machineId)) out.push({ ...s });
  }
  return out;
}

// --- Maintenance -----------------------------------------------------------

function runHoursSince(plan: StoredPlan): number {
  return Math.max(0, ((state.totalRunMs.get(plan.machineId) ?? 0) - plan.baselineRunMs) / HOUR_MS);
}

/** Total run time as it was at `atMs` (exact to the hour, within the retained history). */
function totalRunMsAt(machineId: string, atMs: number): number {
  let total = state.totalRunMs.get(machineId) ?? 0;
  for (const b of state.hours.values()) if (b.machineId === machineId && b.hourStart >= atMs) total -= b.runMs;
  return total;
}

export function listPlans(machineId: string | null): MaintenancePlanInput[] {
  return state.plans
    .filter((p) => !machineId || p.machineId === machineId)
    .map(({ baselineRunMs: _baseline, ...p }) => ({ ...p, runHours: runHoursSince({ ...p, baselineRunMs: _baseline }) }));
}

export function listRecords(machineId: string | null, limit: number): MaintenanceRecord[] {
  return state.records
    .filter((r) => !machineId || r.machineId === machineId)
    .sort((a, b) => Date.parse(b.doneAt) - Date.parse(a.doneAt))
    .slice(0, limit);
}

export function savePlans(p: {
  machineIds: string[];
  taskName: string;
  intervalRunHours: number | null;
  intervalDays: number | null;
  lastDoneAt: string;
  carryOverHours: number;
}): number {
  for (const machineId of p.machineIds) {
    const existing = state.plans.find(
      (x) => x.machineId === machineId && x.taskName.toLowerCase() === p.taskName.toLowerCase(),
    );
    if (existing) {
      existing.intervalRunHours = p.intervalRunHours;
      existing.intervalDays = p.intervalDays;
    } else {
      state.plans.push({
        id: randomUUID(), machineId, taskName: p.taskName,
        intervalRunHours: p.intervalRunHours, intervalDays: p.intervalDays, lastDoneAt: p.lastDoneAt,
        baselineRunMs: totalRunMsAt(machineId, Date.parse(p.lastDoneAt)) - p.carryOverHours * HOUR_MS,
      });
    }
  }
  writeNow();
  return p.machineIds.length;
}

export function completePlan(p: { planId: string; doneBy: string; notes: string | null; doneAt: string }): string | null | 'TOO_EARLY' {
  const plan = state.plans.find((x) => x.id === p.planId);
  if (!plan) return null;
  if (Date.parse(p.doneAt) < Date.parse(plan.lastDoneAt)) return 'TOO_EARLY';
  const totalAt = totalRunMsAt(plan.machineId, Date.parse(p.doneAt));
  state.records.push({
    id: randomUUID(), machineId: plan.machineId, planId: plan.id, taskName: plan.taskName,
    doneAt: p.doneAt, doneBy: p.doneBy, notes: p.notes,
    runHours: Math.round(Math.max(0, (totalAt - plan.baselineRunMs) / HOUR_MS) * 10) / 10,
  });
  plan.lastDoneAt = p.doneAt;
  plan.baselineRunMs = totalAt;
  writeNow();
  return plan.machineId;
}

export function addRepair(p: { machineId: string; taskName: string; doneBy: string; notes: string | null; doneAt: string }): void {
  state.records.push({ id: randomUUID(), planId: null, runHours: null, ...p });
  writeNow();
}

export function removePlan(planId: string): string | null {
  const i = state.plans.findIndex((x) => x.id === planId);
  if (i < 0) return null;
  const [plan] = state.plans.splice(i, 1);
  writeNow();
  return plan.machineId;
}

// --- Machine lifecycle (mirrors localStore) --------------------------------

export function renameHistoryMachine(from: string, to: string): void {
  for (const [k, b] of [...state.hours]) {
    if (b.machineId !== from) continue;
    state.hours.delete(k);
    b.machineId = to;
    state.hours.set(key(to, b.hourStart), b);
  }
  for (const list of [state.stops, state.plans, state.records]) {
    for (const row of list) if (row.machineId === from) row.machineId = to;
  }
  const total = state.totalRunMs.get(from);
  if (total !== undefined) {
    state.totalRunMs.delete(from);
    state.totalRunMs.set(to, total);
  }
  writeNow();
}

/** Removes one machine's history, or everything when no id is given. */
export function clearHistory(machineId?: string): void {
  const keep = (row: { machineId: string }) => machineId !== undefined && row.machineId !== machineId;
  for (const [k, b] of [...state.hours]) if (!keep(b)) state.hours.delete(k);
  state.stops = state.stops.filter(keep);
  state.plans = state.plans.filter(keep);
  state.records = state.records.filter(keep);
  if (machineId !== undefined) {
    state.totalRunMs.delete(machineId);
    writeNow();
    return;
  }
  state.totalRunMs.clear();
  if (timer) clearTimeout(timer);
  timer = null;
  try {
    fs.rmSync(FILE, { force: true });
  } catch {
    // Ignore cleanup errors
  }
}
