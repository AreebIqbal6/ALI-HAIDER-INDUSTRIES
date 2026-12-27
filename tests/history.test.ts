import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { GET as getReport } from '@/app/api/history/report/route';
import { GET as getStops } from '@/app/api/history/stops/route';
import { GET as getLogger } from '@/app/api/history/logger/route';
import { readStops } from '@/lib/history';
import { clearAllLooms, updateLoomTelemetry } from '@/lib/localStore';
import { bucketStart, bucketsBetween, shiftOf } from '@/lib/shifts';
import { csvCell } from '@/lib/csv';
import type { HistoryResponse, StopsResponse } from '@/types/history';

const get = (path: string) => new NextRequest(`http://localhost${path}`);
const report = async (q: Record<string, string>) =>
  (await getReport(get(`/api/history/report?${new URLSearchParams(q)}`))).json() as Promise<HistoryResponse>;

// 26 Dec 2026, 07:50 PKT (shift B of the 25th) ... 08:10 PKT (shift A of the 26th)
const T0 = Date.parse('2026-12-26T02:50:00Z');

function weave(machineId: string, fromMs: number, minutes: number, stopAtMinute?: number) {
  for (let i = 0; i <= minutes * 2; i++) {
    vi.setSystemTime(fromMs + i * 30_000);
    const stopped = stopAtMinute !== undefined && i === stopAtMinute * 2;
    updateLoomTelemetry({
      machineId,
      deviceId: `dev-${machineId}`,
      state: stopped ? 'STOPPED' : 'RUNNING',
      stopCategory: stopped ? 'WARP' : null,
      rpm: 500,
      picksDelta: stopped ? 0 : 250,
    });
  }
}

describe('production history (LAN mode)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('NEXT_PUBLIC_ENABLE_SUPABASE', 'false');
    vi.stubEnv('OPERATOR_API_KEY', '');
    clearAllLooms();
  });
  afterEach(() => {
    clearAllLooms();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('puts hours into the right shift and production day (08:00 / 20:00 Pakistan time)', () => {
    expect(new Date(bucketStart(Date.parse('2026-12-26T02:59:00Z'), 'shift')).toISOString()).toBe('2026-12-25T15:00:00.000Z');
    expect(new Date(bucketStart(Date.parse('2026-12-26T03:00:00Z'), 'shift')).toISOString()).toBe('2026-12-26T03:00:00.000Z');
    expect(new Date(bucketStart(Date.parse('2026-12-26T02:59:00Z'), 'day')).toISOString()).toBe('2026-12-25T03:00:00.000Z');
    expect(shiftOf('2026-12-25T15:00:00.000Z')).toMatchObject({ letter: 'B', dayStart: '2026-12-25T03:00:00.000Z' });
    expect(shiftOf('2026-12-26T03:00:00.000Z')).toMatchObject({ letter: 'A', dayStart: '2026-12-26T03:00:00.000Z' });
    expect(bucketsBetween(Date.parse('2026-12-25T03:00:00Z'), Date.parse('2026-12-27T03:00:00Z'), 'shift')).toHaveLength(4);
  });

  it('splits production across the shift change and gives totals per loom', async () => {
    weave('PIC-1', T0, 20, 15); // 10 min before 08:00 PKT and 10 min after, one warp stop
    weave('PIC-2', T0 + 600_000, 5);
    const r = await report({ from: '2026-12-25T03:00:00.000Z', to: '2026-12-27T03:00:00.000Z', bucket: 'shift' });
    expect(r.points.map((p) => p.start)).toEqual([
      '2026-12-25T03:00:00.000Z', '2026-12-25T15:00:00.000Z', '2026-12-26T03:00:00.000Z', '2026-12-26T15:00:00.000Z',
    ]);
    const [, shiftB, shiftA] = r.points;
    // one frame every 30 s, both ends included: 20 frames before 08:00 PKT
    expect(shiftB.picks).toBe(20 * 250);
    // PIC-1: 21 frames from 08:00 minus the stopped one; PIC-2: 11 frames
    expect(shiftA.picks).toBe(20 * 250 + 11 * 250);
    expect(shiftA.stops.WARP).toBe(1);
    expect(r.looms.map((l) => [l.machineId, l.picks]).sort()).toEqual([['PIC-1', 40 * 250], ['PIC-2', 11 * 250]]);

    const one = await report({ from: '2026-12-25T03:00:00.000Z', to: '2026-12-27T03:00:00.000Z', bucket: 'day', machineId: 'PIC-2' });
    expect(one.looms).toEqual([]);
    expect(one.points.map((p) => p.picks)).toEqual([0, 11 * 250]);
  });

  it('refuses periods too long for the grouping and reversed dates', async () => {
    const long = await getReport(get('/api/history/report?from=2026-11-01T03:00:00.000Z&to=2026-11-20T03:00:00.000Z&bucket=hour'));
    expect(long.status).toBe(400);
    const reversed = await getReport(get('/api/history/report?from=2026-12-20T03:00:00.000Z&to=2026-12-19T03:00:00.000Z&bucket=day'));
    expect(reversed.status).toBe(400);
  });

  it('lists the stops of a chosen period, for all looms', async () => {
    weave('PIC-1', T0, 20, 15);
    const inRange = (await (
      await getStops(get('/api/history/stops?from=2026-12-26T03:00:00.000Z&to=2026-12-26T04:00:00.000Z'))
    ).json()) as StopsResponse;
    expect(inRange.stops).toHaveLength(1);
    expect(inRange.stops[0]).toMatchObject({ machineId: 'PIC-1', category: 'WARP' });
    const before = (await (
      await getStops(get('/api/history/stops?from=2026-12-25T03:00:00.000Z&to=2026-12-26T03:00:00.000Z'))
    ).json()) as StopsResponse;
    expect(before.stops).toHaveLength(0);
  });

  it('reports offline time and failed starts as zero in LAN mode, and logger health as cloud-only', async () => {
    weave('PIC-1', T0, 5);
    const r = await report({ from: '2026-12-25T03:00:00.000Z', to: '2026-12-27T03:00:00.000Z', bucket: 'day' });
    expect(r.points[0]).toMatchObject({ offlineMinutes: 0, failedStarts: 0 });
    expect(r.looms[0]).toMatchObject({ machineId: 'PIC-1', offlineMinutes: 0, failedStarts: 0 });
    const res = await getLogger(get('/api/history/logger?from=2026-12-25T03:00:00.000Z&to=2026-12-27T03:00:00.000Z'));
    expect(await res.json()).toMatchObject({ success: true, available: false, days: [] });
    expect((await getLogger(get('/api/history/logger?from=2026-01-01T00:00:00.000Z&to=2026-12-27T00:00:00.000Z'))).status).toBe(400);
  });

  it('neutralises spreadsheet formulas in CSV exports', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell(-12.5)).toBe('-12.5');
    expect(csvCell('Loom 1, line 2')).toBe('"Loom 1, line 2"');
  });
});

describe('readStops (cloud Supabase query bounds)', () => {
  function makeMockSupabase() {
    const calls = {
      gte: [] as Array<[string, string]>,
      lt: [] as Array<[string, string]>,
      eq: [] as Array<[string, string]>,
    };
    const builder = {
      select: () => builder,
      gte: (col: string, val: string) => { calls.gte.push([col, val]); return builder; },
      lt: (col: string, val: string) => { calls.lt.push([col, val]); return builder; },
      eq: (col: string, val: string) => { calls.eq.push([col, val]); return builder; },
      order: () => builder,
      limit: () => builder,
      then: (resolve: (v: { data: unknown[]; error: null }) => void) => resolve({ data: [], error: null }),
    };
    const client = { from: () => builder } as unknown as SupabaseClient;
    return { client, calls };
  }

  it('omits the upper downtime_start bound when toMs is unset (avoids Postgres 22009)', async () => {
    const { client, calls } = makeMockSupabase();
    await readStops(client, {
      machineId: 'PIC-123456789',
      fromMs: Date.parse('2026-12-26T00:00:00Z'),
      limit: 50,
    });
    expect(calls.gte).toEqual([['downtime_start', '2026-12-26T00:00:00.000Z']]);
    expect(calls.lt).toEqual([]);
    expect(calls.eq).toEqual([['machine_id', 'PIC-123456789']]);
  });

  it('applies the upper downtime_start bound when toMs is explicitly set', async () => {
    const { client, calls } = makeMockSupabase();
    await readStops(client, {
      machineId: null,
      fromMs: Date.parse('2026-12-26T00:00:00Z'),
      toMs: Date.parse('2026-12-27T00:00:00Z'),
      limit: 50,
    });
    expect(calls.gte).toEqual([['downtime_start', '2026-12-26T00:00:00.000Z']]);
    expect(calls.lt).toEqual([['downtime_start', '2026-12-27T00:00:00.000Z']]);
    expect(calls.eq).toEqual([]);
  });
});
