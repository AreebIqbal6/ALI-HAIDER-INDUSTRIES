// Trend and stop-history reads. Cloud mode uses the loom_trend RPC and downtime_logs, LAN mode the local history.
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { StopCategory, OperatorReasonCode } from '@/types';
import type { StopRecord, TrendPoint, TrendRange } from '@/types/history';
import { getHours, getStops, HOUR_MS } from './localHistory';
import { getLocalStoreSnapshot } from './localStore';
import { bucketsBetween, bucketStart, type HistoryBucket } from './shifts';
import type { LoggerDay, LoomTotals } from '@/types/history';

const DAY_MS = 24 * HOUR_MS;
/** Production days start at 08:00 PKT = 03:00 UTC. Must match loom_trend() in migration 010. */
const DAY_OFFSET_MS = 3 * HOUR_MS;

export interface TrendScope {
  machineId: string | null;
  lineNumber: number | null;
}

interface TrendRow {
  bucket_start: string;
  run_ms: number;
  stop_ms: number;
  offline_ms?: number;
  picks: number;
  meters: number;
  rpm_run_ms: number;
  stops_warp: number;
  stops_filling: number;
  stops_selvedge: number;
  stops_other: number;
  failed_starts?: number;
}

/** Bucket start times for a range, oldest first; the last one is still in progress. */
export function trendBuckets(range: TrendRange, nowMs: number): number[] {
  const hourly = range === '24h';
  const size = hourly ? HOUR_MS : DAY_MS;
  const offset = hourly ? 0 : DAY_OFFSET_MS;
  const last = Math.floor((nowMs - offset) / size) * size + offset;
  const count = hourly ? 24 : 14;
  return Array.from({ length: count }, (_, i) => last - (count - 1 - i) * size);
}

function toPoint(start: number, r: TrendRow | undefined): TrendPoint {
  const run = Number(r?.run_ms ?? 0);
  const stop = Number(r?.stop_ms ?? 0);
  return {
    start: new Date(start).toISOString(),
    efficiencyPct: run + stop > 0 ? Math.round((run / (run + stop)) * 1000) / 10 : null,
    rpmAvg: run > 0 ? Math.round(Number(r?.rpm_run_ms ?? 0) / run) : null,
    meters: Math.round(Number(r?.meters ?? 0) * 100) / 100,
    picks: Number(r?.picks ?? 0),
    runMinutes: Math.round(run / 60_000),
    stopMinutes: Math.round(stop / 60_000),
    offlineMinutes: Math.round(Number(r?.offline_ms ?? 0) / 60_000),
    stops: {
      WARP: Number(r?.stops_warp ?? 0),
      FILLING: Number(r?.stops_filling ?? 0),
      SELVEDGE: Number(r?.stops_selvedge ?? 0),
      OTHER: Number(r?.stops_other ?? 0),
    },
    failedStarts: Number(r?.failed_starts ?? 0),
  };
}

function localTrendRows(buckets: number[], range: TrendRange, scope: TrendScope): TrendRow[] {
  const looms = getLocalStoreSnapshot().looms.filter(
    (l) =>
      (!scope.machineId || l.machine_id === scope.machineId) &&
      (scope.lineNumber === null || l.line_number === scope.lineNumber),
  );
  const density = new Map(looms.map((l) => [l.machine_id, l.weft_density_picks_per_cm || 27.2]));
  const size = range === '24h' ? HOUR_MS : DAY_MS;
  const rows = new Map<number, TrendRow>();
  for (const h of getHours(buckets[0], new Set(density.keys()))) {
    const start = buckets[Math.floor((h.hourStart - buckets[0]) / size)];
    if (start === undefined) continue;
    const r = rows.get(start) ?? {
      bucket_start: new Date(start).toISOString(), run_ms: 0, stop_ms: 0, picks: 0, meters: 0, rpm_run_ms: 0,
      stops_warp: 0, stops_filling: 0, stops_selvedge: 0, stops_other: 0,
    };
    r.run_ms += h.runMs;
    r.stop_ms += h.stopMs;
    r.picks += h.picks;
    r.meters += h.picks / (density.get(h.machineId)! * 100);
    r.rpm_run_ms += h.rpmRunMs;
    r.stops_warp += h.stops.WARP;
    r.stops_filling += h.stops.FILLING;
    r.stops_selvedge += h.stops.SELVEDGE;
    r.stops_other += h.stops.OTHER;
    rows.set(start, r);
  }
  return [...rows.values()];
}

interface LoomRow extends Omit<TrendRow, 'bucket_start'> {
  machine_id: string;
}

function emptyRow(start: string): TrendRow {
  return {
    bucket_start: start, run_ms: 0, stop_ms: 0, picks: 0, meters: 0, rpm_run_ms: 0,
    stops_warp: 0, stops_filling: 0, stops_selvedge: 0, stops_other: 0,
  };
}

/** Local LAN mode: the same totals as loom_history / loom_history_by_loom, from the local hours. */
function localHistory(q: HistoryQuery): { rows: TrendRow[]; looms: LoomRow[] } {
  const looms = getLocalStoreSnapshot().looms.filter(
    (l) =>
      (!q.machineId || l.machine_id === q.machineId) &&
      (q.lineNumber === null || l.line_number === q.lineNumber),
  );
  const density = new Map(looms.map((l) => [l.machine_id, l.weft_density_picks_per_cm || 27.2]));
  const rows = new Map<number, TrendRow>();
  const perLoom = new Map<string, LoomRow>();
  for (const h of getHours(q.fromMs, new Set(density.keys()))) {
    if (h.hourStart >= q.toMs) continue;
    const start = bucketStart(h.hourStart, q.bucket);
    const r = rows.get(start) ?? emptyRow(new Date(start).toISOString());
    const m = perLoom.get(h.machineId) ?? { ...emptyRow(''), machine_id: h.machineId };
    for (const t of [r, m]) {
      t.run_ms += h.runMs;
      t.stop_ms += h.stopMs;
      t.picks += h.picks;
      t.meters += h.picks / (density.get(h.machineId)! * 100);
      t.rpm_run_ms += h.rpmRunMs;
      t.stops_warp += h.stops.WARP;
      t.stops_filling += h.stops.FILLING;
      t.stops_selvedge += h.stops.SELVEDGE;
      t.stops_other += h.stops.OTHER;
    }
    rows.set(start, r);
    perLoom.set(h.machineId, m);
  }
  return { rows: [...rows.values()], looms: [...perLoom.values()] };
}

export interface HistoryQuery {
  fromMs: number;
  toMs: number;
  bucket: HistoryBucket;
  machineId: string | null;
  lineNumber: number | null;
}

/** Production per hour, shift or production day over [from, to), plus totals per loom. */
export async function readHistory(
  supabase: SupabaseClient | null,
  q: HistoryQuery,
): Promise<{ points: TrendPoint[]; looms: LoomTotals[] }> {
  let rows: TrendRow[];
  let loomRows: LoomRow[] = [];
  if (supabase) {
    const range = { p_from: new Date(q.fromMs).toISOString(), p_to: new Date(q.toMs).toISOString() };
    const [hist, byLoom] = await Promise.all([
      supabase.rpc('loom_history', { ...range, p_bucket: q.bucket, p_machine_id: q.machineId, p_line_number: q.lineNumber }),
      q.machineId ? Promise.resolve({ data: [], error: null }) : supabase.rpc('loom_history_by_loom', { ...range, p_line_number: q.lineNumber }),
    ]);
    if (hist.error) throw hist.error;
    if (byLoom.error) throw byLoom.error;
    rows = (hist.data ?? []) as TrendRow[];
    loomRows = (byLoom.data ?? []) as LoomRow[];
  } else {
    const local = localHistory(q);
    rows = local.rows;
    loomRows = q.machineId ? [] : local.looms;
  }
  const byStart = new Map(rows.map((r) => [Date.parse(r.bucket_start), r]));
  return {
    points: bucketsBetween(q.fromMs, q.toMs, q.bucket).map((start) => toPoint(start, byStart.get(start))),
    looms: loomRows.map((r) => {
      const totals: Partial<TrendPoint> = toPoint(0, { ...r, bucket_start: '' });
      delete totals.start;
      return { machineId: r.machine_id, ...(totals as Omit<TrendPoint, 'start'>) };
    }),
  };
}

interface LoggerRow {
  day_start: string;
  machine_id: string;
  messages: number;
  hours_with_data: number;
  restarts: number;
  max_backlog: number | null;
  clock_synced_pct: number | null;
  firmware: string | null;
  ip_address: string | null;
  last_error: string | null;
}

/** Daily logger health. Cloud mode only: LAN mode does not keep the message log. */
export async function readLoggerHealth(
  supabase: SupabaseClient | null,
  q: { fromMs: number; toMs: number; machineId: string | null },
): Promise<{ days: LoggerDay[]; available: boolean }> {
  if (!supabase) return { days: [], available: false };
  const { data, error } = await supabase.rpc('logger_health_daily', {
    p_from: new Date(q.fromMs).toISOString(),
    p_to: new Date(q.toMs).toISOString(),
    p_machine_id: q.machineId,
  });
  if (error) throw error;
  return {
    available: true,
    days: ((data ?? []) as LoggerRow[]).map((r) => ({
      day: r.day_start,
      machineId: r.machine_id,
      messages: Number(r.messages),
      hoursWithData: Number(r.hours_with_data),
      restarts: Number(r.restarts),
      maxBacklog: r.max_backlog === null ? null : Number(r.max_backlog),
      clockSyncedPct: r.clock_synced_pct === null ? null : Number(r.clock_synced_pct),
      firmware: r.firmware,
      ipAddress: r.ip_address,
      lastError: r.last_error,
    })),
  };
}

export async function readTrend(
  supabase: SupabaseClient | null,
  range: TrendRange,
  scope: TrendScope,
  nowMs = Date.now(),
): Promise<TrendPoint[]> {
  const buckets = trendBuckets(range, nowMs);
  let rows: TrendRow[];
  if (supabase) {
    const { data, error } = await supabase.rpc('loom_trend', {
      p_from: new Date(buckets[0]).toISOString(),
      p_bucket: range === '24h' ? 'hour' : 'day',
      p_machine_id: scope.machineId,
      p_line_number: scope.lineNumber,
    });
    if (error) throw error;
    rows = (data ?? []) as TrendRow[];
  } else {
    rows = localTrendRows(buckets, range, scope);
  }
  const byStart = new Map(rows.map((r) => [Date.parse(r.bucket_start), r]));
  return buckets.map((start) => toPoint(start, byStart.get(start)));
}

interface DowntimeRow {
  id: string;
  machine_id: string;
  stop_category: string;
  downtime_start: string;
  downtime_end: string | null;
  duration_ms: number | null;
  operator_reason: string | null;
  acknowledged_by: string | null;
  technician_notes: string | null;
}

export async function readStops(
  supabase: SupabaseClient | null,
  opts: { machineId: string | null; fromMs: number; toMs?: number; limit: number },
): Promise<StopRecord[]> {
  if (!supabase) {
    const toMs = opts.toMs ?? Number.POSITIVE_INFINITY;
    return getStops(opts.fromMs, opts.machineId, Number.MAX_SAFE_INTEGER)
      .filter((s) => Date.parse(s.start) < toMs)
      .slice(0, opts.limit);
  }
  let query = supabase
    .from('downtime_logs')
    .select('id, machine_id, stop_category, downtime_start, downtime_end, duration_ms, operator_reason, acknowledged_by, technician_notes')
    .gte('downtime_start', new Date(opts.fromMs).toISOString())
    .order('downtime_start', { ascending: false })
    .limit(opts.limit);
  if (opts.toMs !== undefined) {
    query = query.lt('downtime_start', new Date(opts.toMs).toISOString());
  }
  if (opts.machineId) query = query.eq('machine_id', opts.machineId);
  const { data, error } = await query;
  if (error) throw error;
  return ((data ?? []) as DowntimeRow[]).map((d) => ({
    id: d.id,
    machineId: d.machine_id,
    category: d.stop_category as StopCategory,
    start: d.downtime_start,
    end: d.downtime_end,
    durationMs: d.downtime_end ? Number(d.duration_ms ?? 0) : null,
    reason: d.operator_reason as OperatorReasonCode | null,
    note: d.technician_notes,
    declaredBy: d.acknowledged_by,
  }));
}
