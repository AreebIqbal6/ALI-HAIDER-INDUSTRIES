import { BUCKET_MS, bucketStart, shiftOf } from './shifts';
import type { StopCategory } from '@/types';
import type { TrendPoint } from '@/types/history';

export type StopDisplayMode = 'count' | 'cmpx';
export const PREVIOUS_SHIFTS_COUNT = 6;
const SHIFT_MINUTES = 12 * 60;

const pkDateFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

export interface ShiftColumn {
  label: string;
  offset: number;
  isCurrent: boolean;
  shiftName: 'A' | 'B';
  startIso: string;
  startDate: string;
  startTime: string;
  shiftDurationMinutes: number;
  hasData: boolean;
  picks: number;
  meters: number;
  rpmAvg: number | null;
  runMinutes: number;
  stopMinutes: number;
  efficiencyPct: number | null;
  totalStops: number;
  stops: Record<StopCategory, number>;
  failedStarts: number;
}

/** Exact [fromIso, toIso) spanning Current shift + `previousCount` prior shifts in PKT. */
export function shiftComparisonWindow(
  nowMs: number,
  previousCount = PREVIOUS_SHIFTS_COUNT,
): { fromIso: string; toIso: string; currentStartMs: number } {
  const currentStartMs = bucketStart(nowMs, 'shift');
  const fromMs = currentStartMs - previousCount * BUCKET_MS.shift;
  const toMs = currentStartMs + BUCKET_MS.shift;
  return {
    fromIso: new Date(fromMs).toISOString(),
    toIso: new Date(toMs).toISOString(),
    currentStartMs,
  };
}

/** Matches Picanol BlueTouch compact duration format: "6h 23m", "12h 0m", "0h 0m". */
export function formatShiftHm(minutes: number): string {
  const safe = Math.max(0, Math.floor(minutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return `${h}h ${m}m`;
}

/** Returns DD/MM/YYYY date and canonical Shift A/B start time in Asia/Karachi. */
export function formatShiftStart(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  const letter = shiftOf(iso).letter;
  return {
    date: pkDateFmt.format(d),
    time: letter === 'A' ? '08:00 am' : '08:00 pm',
  };
}

/** Formats stop metric either as raw count or stops per 100,000 picks (CMPX). */
export function formatStopMetric(
  count: number,
  picks: number,
  mode: StopDisplayMode,
  hasData: boolean,
): string {
  if (!hasData) return '—';
  if (mode === 'count') return String(count);
  return picks > 0 ? ((count / picks) * 100_000).toFixed(1) : '—';
}

/** Builds newest-first columns: Current, -1, -2, ..., -`previousCount`. */
export function buildShiftColumns(
  points: TrendPoint[],
  nowMs: number,
  previousCount = PREVIOUS_SHIFTS_COUNT,
): ShiftColumn[] {
  const { currentStartMs } = shiftComparisonWindow(nowMs, previousCount);
  const byStart = new Map<number, TrendPoint>();
  for (const p of points) {
    byStart.set(Date.parse(p.start), p);
  }

  const columns: ShiftColumn[] = [];
  for (let offset = 0; offset <= previousCount; offset++) {
    const startMs = currentStartMs - offset * BUCKET_MS.shift;
    const startIso = new Date(startMs).toISOString();
    const shiftName = shiftOf(startIso).letter;
    const { date, time } = formatShiftStart(startIso);
    const p = byStart.get(startMs);

    const stops: Record<StopCategory, number> = p
      ? {
          WARP: p.stops.WARP,
          FILLING: p.stops.FILLING,
          SELVEDGE: p.stops.SELVEDGE,
          OTHER: p.stops.OTHER,
        }
      : { WARP: 0, FILLING: 0, SELVEDGE: 0, OTHER: 0 };
    const totalStops = stops.WARP + stops.FILLING + stops.SELVEDGE + stops.OTHER;
    const picks = p?.picks ?? 0;
    const meters = p?.meters ?? 0;
    const runMinutes = p?.runMinutes ?? 0;
    const stopMinutes = p?.stopMinutes ?? 0;
    const failedStarts = p?.failedStarts ?? 0;
    const hasData = Boolean(
      p && (picks > 0 || runMinutes > 0 || stopMinutes > 0 || totalStops > 0 || failedStarts > 0),
    );

    columns.push({
      label: offset === 0 ? 'Current' : `-${offset}`,
      offset,
      isCurrent: offset === 0,
      shiftName,
      startIso,
      startDate: date,
      startTime: time,
      shiftDurationMinutes:
        offset === 0 ? Math.max(0, Math.min(SHIFT_MINUTES, Math.floor((nowMs - startMs) / 60_000))) : SHIFT_MINUTES,
      hasData,
      picks,
      meters,
      rpmAvg: hasData ? (p?.rpmAvg ?? null) : null,
      runMinutes,
      stopMinutes,
      efficiencyPct: hasData ? (p?.efficiencyPct ?? null) : null,
      totalStops,
      stops,
      failedStarts,
    });
  }

  return columns;
}
