import { describe, expect, it } from 'vitest';
import {
  buildShiftColumns,
  formatShiftHm,
  formatShiftStart,
  formatStopMetric,
  shiftComparisonWindow,
} from '@/lib/shiftComparison';
import type { TrendPoint } from '@/types/history';

function makePoint(startIso: string, overrides: Partial<TrendPoint> = {}): TrendPoint {
  return {
    start: startIso,
    efficiencyPct: 94.1,
    rpmAvg: 854,
    meters: 113.35,
    picks: 308015,
    runMinutes: 361,
    stopMinutes: 22,
    offlineMinutes: 0,
    stops: { WARP: 3, FILLING: 19, SELVEDGE: 8, OTHER: 1 },
    failedStarts: 5,
    ...overrides,
  };
}

describe('shiftComparison helpers (Picanol Current + 6 previous shifts)', () => {
  it('computes exact 7-shift (84h) PKT windows for both Shift A and Shift B', () => {
    // 30 Dec 2026 14:30 PKT = 09:30 UTC (Shift A: starts 03:00 UTC)
    const winA = shiftComparisonWindow(Date.parse('2026-12-30T09:30:00.000Z'));
    expect(winA.currentStartMs).toBe(Date.parse('2026-12-30T03:00:00.000Z'));
    expect(winA.fromIso).toBe('2026-12-27T03:00:00.000Z');
    expect(winA.toIso).toBe('2026-12-30T15:00:00.000Z');
    expect(Date.parse(winA.toIso) - Date.parse(winA.fromIso)).toBe(7 * 12 * 3_600_000);

    // 30 Dec 2026 02:15 PKT = 29 Dec 21:15 UTC (Shift B: started 29 Dec 15:00 UTC)
    const winB = shiftComparisonWindow(Date.parse('2026-12-29T21:15:00.000Z'));
    expect(winB.currentStartMs).toBe(Date.parse('2026-12-29T15:00:00.000Z'));
    expect(winB.fromIso).toBe('2026-12-26T15:00:00.000Z');
    expect(winB.toIso).toBe('2026-12-30T03:00:00.000Z');
  });

  it('builds 7 columns newest-first (Current, -1..-6) with alternating A/B shifts and exact elapsed time', () => {
    const nowMs = Date.parse('2026-12-30T09:23:00.000Z'); // 6h 23m into Shift A
    const current = makePoint('2026-12-30T03:00:00.000Z');
    const prev1 = makePoint('2026-12-29T15:00:00.000Z', {
      picks: 584695,
      meters: 215.17,
      runMinutes: 684,
      stopMinutes: 36,
      efficiencyPct: 95.0,
      stops: { WARP: 4, FILLING: 36, SELVEDGE: 11, OTHER: 1 },
      failedStarts: 9,
    });

    const cols = buildShiftColumns([prev1, current], nowMs);
    expect(cols).toHaveLength(7);
    expect(cols.map((c) => c.label)).toEqual(['Current', '-1', '-2', '-3', '-4', '-5', '-6']);
    expect(cols.map((c) => c.shiftName)).toEqual(['A', 'B', 'A', 'B', 'A', 'B', 'A']);

    expect(cols[0].isCurrent).toBe(true);
    expect(cols[0].shiftDurationMinutes).toBe(383); // 6h 23m
    expect(cols[0].totalStops).toBe(31);
    expect(cols[0].hasData).toBe(true);

    expect(cols[1].shiftDurationMinutes).toBe(720); // 12h 0m
    expect(cols[1].totalStops).toBe(52);
    expect(cols[1].meters).toBe(215.17);
    expect(cols[1].hasData).toBe(true);

    // Missing historical shifts render cleanly with hasData = false
    expect(cols[2].hasData).toBe(false);
    expect(cols[2].efficiencyPct).toBeNull();
    expect(cols[6].hasData).toBe(false);
  });

  it('formats durations, PKT start timestamps, and stop count vs CMPX accurately', () => {
    expect(formatShiftHm(0)).toBe('0h 0m');
    expect(formatShiftHm(383)).toBe('6h 23m');
    expect(formatShiftHm(720)).toBe('12h 0m');

    expect(formatShiftStart('2026-12-30T03:00:00.000Z')).toEqual({ date: '30/12/2026', time: '08:00 am' });
    expect(formatShiftStart('2026-12-29T15:00:00.000Z')).toEqual({ date: '29/12/2026', time: '08:00 pm' });

    expect(formatStopMetric(31, 308015, 'count', true)).toBe('31');
    expect(formatStopMetric(31, 308015, 'cmpx', true)).toBe('10.1');
    expect(formatStopMetric(0, 0, 'cmpx', true)).toBe('—');
    expect(formatStopMetric(3, 1000, 'count', false)).toBe('—');
  });
});
