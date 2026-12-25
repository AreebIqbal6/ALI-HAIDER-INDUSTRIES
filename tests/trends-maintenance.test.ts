import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as getTrend } from '@/app/api/history/trend/route';
import { GET as getStops } from '@/app/api/history/stops/route';
import { GET as getMaintenance } from '@/app/api/maintenance/route';
import { POST as postMaintenance } from '@/app/api/operator/maintenance/route';
import { POST as configureLoom } from '@/app/api/operator/configure-loom/route';
import { summariseLines } from '@/components/LineEfficiencyStrip';
import { trendBuckets } from '@/lib/history';
import {
  assignStopReason,
  assignWeaverToLoom,
  clearAllLooms,
  getWeaverState,
  updateLoomTelemetry,
  upsertWeaver,
} from '@/lib/localStore';
import { describeRemaining, evaluatePlan } from '@/lib/maintenance';
import type { LoomClientState } from '@/types';
import type { MaintenanceResponse, StopsResponse, TrendResponse } from '@/types/history';

const BASE = 'http://localhost';
const get = (path: string) => new NextRequest(`${BASE}${path}`);
const post = (path: string, body: unknown) =>
  new NextRequest(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const T0 = Date.parse('2026-12-20T10:05:00Z');
type Frame = Partial<Parameters<typeof updateLoomTelemetry>[0]>;

/** One frame every 30 s; returns the time of the last one. */
function play(machineId: string, fromMs: number, frames: Frame[]): number {
  let t = fromMs;
  for (const f of frames) {
    vi.setSystemTime(t);
    updateLoomTelemetry({ machineId, deviceId: `dev-${machineId}`, state: 'RUNNING', stopCategory: null, rpm: 600, ...f });
    t += 30_000;
  }
  return t - 30_000;
}

const run: Frame = { picksDelta: 300 };
const stop = (stopCategory: 'WARP' | 'OTHER'): Frame => ({ state: 'STOPPED', stopCategory, rpm: 0 });

describe('trends, stop history, lines and maintenance (LAN mode)', () => {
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

  it('builds hourly buckets and production days that start at 08:00 PKT', () => {
    const hours = trendBuckets('24h', T0);
    expect(hours).toHaveLength(24);
    expect(new Date(hours[23]).toISOString()).toBe('2026-12-20T10:00:00.000Z');
    const days = trendBuckets('14d', Date.parse('2026-12-20T02:59:00Z'));
    expect(days).toHaveLength(14);
    expect(new Date(days[13]).toISOString()).toBe('2026-12-19T03:00:00.000Z');
  });

  it('records run time, picks and stops per hour, and leaves empty hours as "no data"', async () => {
    play('PIC-1', T0, [run, run, run, stop('WARP'), stop('WARP'), run]);
    const json = (await (await getTrend(get('/api/history/trend?range=24h&machineId=PIC-1'))).json()) as TrendResponse;
    const now = json.points.at(-1)!;
    // Each interval counts for the state reported at its end: 3 running, 2 stopped.
    expect(now.efficiencyPct).toBe(60);
    expect(now.rpmAvg).toBe(600);
    expect(now.picks).toBe(1200);
    expect(now.stops).toEqual({ WARP: 1, FILLING: 0, SELVEDGE: 0, OTHER: 0 });
    expect(json.points[0]).toMatchObject({ efficiencyPct: null, rpmAvg: null, meters: 0 });
  });

  it('keeps every stop with duration, refined cause and operator reason', async () => {
    const t = play('PIC-1', T0, [run, stop('OTHER'), stop('WARP')]);
    assignStopReason({ machineId: 'PIC-1', reasonCode: 'KNT', notes: 'beam', declaredBy: 'Ali' });
    play('PIC-1', t + 30_000, [run, stop('OTHER')]);
    const json = (await (await getStops(get('/api/history/stops?machineId=PIC-1'))).json()) as StopsResponse;
    expect(json.stops).toHaveLength(2);
    expect(json.stops[0]).toMatchObject({ category: 'OTHER', end: null, durationMs: null });
    expect(json.stops[1]).toMatchObject({ category: 'WARP', durationMs: 60_000, reason: 'KNT', declaredBy: 'Ali' });
    const trend = (await (await getTrend(get('/api/history/trend'))).json()) as TrendResponse;
    expect(trend.points.at(-1)!.stops).toMatchObject({ WARP: 1, OTHER: 1 });
  });

  it('filters the trend by shed line and rejects bad line numbers', async () => {
    play('PIC-1', T0, [run, run]);
    play('PIC-2', T0, [run, run, run]);
    const set = await configureLoom(post('/api/operator/configure-loom', { machineId: 'PIC-2', lineNumber: 3 }));
    expect(set.status).toBe(200);
    expect((await configureLoom(post('/api/operator/configure-loom', { machineId: 'PIC-2', lineNumber: 0 }))).status).toBe(400);
    const line = (await (await getTrend(get('/api/history/trend?line=3'))).json()) as TrendResponse;
    expect(line.points.at(-1)!.picks).toBe(900);
  });

  it('keeps history, maintenance and weaver when a loom gets its real serial', async () => {
    const t = play('PIC-1', T0, [run, run, stop('WARP')]);
    const weaver = upsertWeaver({ fullName: 'Tariq', employeeCode: 'T1' });
    assignWeaverToLoom({ machineId: 'PIC-1', weaverId: weaver.id, shiftType: 'SHIFT_A' });
    await postMaintenance(
      post('/api/operator/maintenance', {
        action: 'savePlan', machineIds: ['PIC-1'], taskName: 'Oil change', intervalRunHours: 10,
        intervalDays: null, lastDoneAt: new Date(t).toISOString(),
      }),
    );
    const res = await configureLoom(post('/api/operator/configure-loom', { machineId: 'PIC-1', newMachineId: 'PIC-9' }));
    expect(res.status).toBe(200);
    const trend = (await (await getTrend(get('/api/history/trend?machineId=PIC-9'))).json()) as TrendResponse;
    expect(trend.points.at(-1)!.picks).toBe(600);
    const stops = (await (await getStops(get('/api/history/stops?machineId=PIC-9'))).json()) as StopsResponse;
    expect(stops.stops).toHaveLength(1);
    const plans = ((await (await getMaintenance(get('/api/maintenance?machineId=PIC-9'))).json()) as MaintenanceResponse).plans;
    expect(plans).toHaveLength(1);
    expect(getWeaverState().assignments).toMatchObject([{ machineId: 'PIC-9', weaverName: 'Tariq' }]);
  });

  it('weights line efficiency by time and leaves out looms without a line', () => {
    const loom = (o: Partial<LoomClientState>) =>
      ({ state: 'RUNNING', metresWoven: 10, runMsShift: 0, stopMsShift: 0, lineNumber: 1, ...o }) as LoomClientState;
    const lines = summariseLines([
      loom({ runMsShift: 90, stopMsShift: 10 }),
      loom({ runMsShift: 10, stopMsShift: 90, state: 'STOPPED' }),
      loom({ lineNumber: null, runMsShift: 1000 }),
      loom({ lineNumber: 2 }),
    ]);
    expect(lines).toEqual([
      { line: 1, total: 2, running: 1, metres: 20, efficiency: 50 },
      { line: 2, total: 1, running: 1, metres: 10, efficiency: null },
    ]);
  });

  it('marks tasks due soon at 90% and overdue at 100% of the nearer limit', () => {
    const plan = {
      id: 'p', machineId: 'PIC-1', taskName: 'Oil change', intervalRunHours: 100, intervalDays: 30,
      lastDoneAt: new Date(T0 - 3 * 86_400_000).toISOString(), runHours: 0,
    };
    expect(evaluatePlan({ ...plan, runHours: 89 }, T0).status).toBe('OK');
    expect(evaluatePlan({ ...plan, runHours: 90 }, T0).status).toBe('DUE_SOON');
    const late = evaluatePlan({ ...plan, runHours: 112.5 }, T0);
    expect(late.status).toBe('OVERDUE');
    expect(describeRemaining(late)).toBe('12 run h overdue');
    const byDays = evaluatePlan({ ...plan, lastDoneAt: new Date(T0 - 29 * 86_400_000).toISOString() }, T0);
    expect(byDays.status).toBe('DUE_SOON');
    expect(describeRemaining(byDays)).toBe('1 day left');
  });

  it('counts only weaving time, then restarts the interval when marked as done', async () => {
    const maintenance = async () => (await (await getMaintenance(get('/api/maintenance'))).json()) as MaintenanceResponse;
    const act = (body: object) => postMaintenance(post('/api/operator/maintenance', body));
    let t = play('PIC-1', T0, [run]);

    const planBody = {
      action: 'savePlan', machineIds: ['PIC-1', 'NOPE'], taskName: 'Oil change', intervalRunHours: 10,
      intervalDays: null, lastDoneAt: new Date(t).toISOString(), hoursAlreadyRun: 9,
    };
    expect((await act(planBody)).status).toBe(200);
    // 60 min weaving + 30 min stopped
    t = play('PIC-1', t + 30_000, [...Array(120).fill(run), ...Array(60).fill(stop('WARP'))]);
    let [plan] = (await maintenance()).plans;
    expect(plan.runHours).toBeCloseTo(10, 1);
    expect(plan.status).toBe('OVERDUE');

    // Saving the same task again changes the interval but not the last service.
    expect((await act({ ...planBody, taskName: 'OIL CHANGE', intervalRunHours: 500, hoursAlreadyRun: 0 })).status).toBe(200);
    const again = (await maintenance()).plans;
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ intervalRunHours: 500, status: 'OK' });
    expect(again[0].runHours).toBeCloseTo(10, 1);

    const complete = { action: 'complete', planId: plan.id, doneBy: 'Ali', notes: 'ISO VG 150', doneAt: new Date(t).toISOString() };
    expect((await act({ ...complete, doneAt: new Date(T0 - 1000).toISOString() })).status).toBe(409);
    expect((await act({ ...complete, doneAt: new Date(t + 3_600_000).toISOString() })).status).toBe(400);
    expect((await act(complete)).status).toBe(200);
    const after = await maintenance();
    [plan] = after.plans;
    expect(plan.runHours).toBe(0);
    expect(after.records).toHaveLength(1);
    expect(after.records[0]).toMatchObject({ taskName: 'Oil change', doneBy: 'Ali', runHours: 10 });

    expect((await act({ action: 'logRepair', machineId: 'PIC-1', taskName: 'Belt replaced', doneBy: 'Ali', doneAt: new Date(t).toISOString() })).status).toBe(200);
    expect((await act({ action: 'removePlan', planId: plan.id })).status).toBe(200);
    const end = await maintenance();
    expect(end.plans).toHaveLength(0);
    expect(end.records).toHaveLength(2);
  });

  it('refuses a plan without an interval and requests without authorization', async () => {
    const body = { action: 'savePlan', machineIds: ['PIC-1'], taskName: 'Oil change', intervalRunHours: null, intervalDays: null, lastDoneAt: new Date(T0 - 1000).toISOString() };
    vi.setSystemTime(T0);
    expect((await postMaintenance(post('/api/operator/maintenance', body))).status).toBe(400);
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('OFFLINE_MODE', 'false');
    for (const res of [
      await getTrend(get('/api/history/trend')),
      await getStops(get('/api/history/stops')),
      await getMaintenance(get('/api/maintenance')),
      await postMaintenance(post('/api/operator/maintenance', { ...body, intervalDays: 7 })),
    ]) {
      expect(res.status).toBe(401);
    }
  });
});
