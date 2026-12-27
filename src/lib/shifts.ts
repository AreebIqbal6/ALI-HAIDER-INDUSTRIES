// Factory time: Pakistan (UTC+5, no daylight saving). Shift A 08:00-20:00, Shift B 20:00-08:00,
// a production day runs 08:00-08:00. Must match history_bucket() in migration 012.
const H = 3_600_000;
const PKT = 5 * H;
const DAY_START = 3 * H; // 08:00 PKT in UTC

export type HistoryBucket = 'hour' | 'shift' | 'day';
export const BUCKET_MS: Record<HistoryBucket, number> = { hour: H, shift: 12 * H, day: 24 * H };

/** Start of the hour, shift or production day containing `ms`. */
export function bucketStart(ms: number, bucket: HistoryBucket): number {
  const size = BUCKET_MS[bucket];
  const offset = bucket === 'hour' ? 0 : DAY_START;
  return Math.floor((ms - offset) / size) * size + offset;
}

/** All bucket starts in [fromMs, toMs). */
export function bucketsBetween(fromMs: number, toMs: number, bucket: HistoryBucket): number[] {
  const out: number[] = [];
  for (let t = bucketStart(fromMs, bucket); t < toMs; t += BUCKET_MS[bucket]) out.push(t);
  return out;
}

/** Shift letter, its hours and the production day it belongs to. */
export function shiftOf(iso: string): { letter: 'A' | 'B'; hours: string; dayStart: string } {
  const ms = Date.parse(iso);
  const pktHour = new Date(ms + PKT).getUTCHours();
  const isA = pktHour >= 8 && pktHour < 20;
  return {
    letter: isA ? 'A' : 'B',
    hours: isA ? '08:00-20:00' : '20:00-08:00',
    dayStart: new Date(bucketStart(ms, 'day')).toISOString(),
  };
}

/** Production-day start (08:00 PKT) for a factory-time date "yyyy-mm-dd". */
export function productionDayStart(date: string): number {
  return Date.parse(`${date}T08:00:00+05:00`);
}
