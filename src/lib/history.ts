// Trend and stop-history reads. Cloud mode uses the loom_trend RPC and downtime_logs, LAN mode the local history.
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { StopCategory, OperatorReasonCode } from '@/types';
import type { StopRecord, TrendPoint, TrendRange } from '@/types/history';
import { getHours, getStops, HOUR_MS } from './localHistory';
import { getLocalStoreSnapshot } from './localStore';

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
  picks: number;
  meters: number;
  rpm_run_ms: number;
  stops_warp: number;
  stops_filling: number;
  stops_selvedge: number;
  stops_other: number;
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
    meters: Math.round(Number(r?.meters ?? 0) * 10) / 10,
    picks: Number(r?.picks ?? 0),
    runMinutes: Math.round(run / 60_000),
    stopMinutes: Math.round(stop / 60_000),
    stops: {
      WARP: Number(r?.stops_warp ?? 0),
      FILLING: Number(r?.stops_filling ?? 0),
      SELVEDGE: Number(r?.stops_selvedge ?? 0),
      OTHER: Number(r?.stops_other ?? 0),
    },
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
  opts: { machineId: string | null; fromMs: number; limit: number },
): Promise<StopRecord[]> {
  if (!supabase) return getStops(opts.fromMs, opts.machineId, opts.limit);
  let query = supabase
    .from('downtime_logs')
    .select('id, machine_id, stop_category, downtime_start, downtime_end, duration_ms, operator_reason, acknowledged_by, technician_notes')
    .gte('downtime_start', new Date(opts.fromMs).toISOString())
    .order('downtime_start', { ascending: false })
    .limit(opts.limit);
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
