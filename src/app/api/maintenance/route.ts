import type { NextRequest } from 'next/server';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { MaintenancePlanInput, MaintenanceRecord } from '@/types/history';
import { apiError, apiOk, dbFailure, guard } from '@/lib/apiRoute';
import { listPlans, listRecords } from '@/lib/localHistory';
import { evaluatePlan } from '@/lib/maintenance';
import { getServiceSupabase } from '@/lib/supabase-admin';

export const dynamic = 'force-dynamic';

const RECORD_LIMIT = 200;
const Query = z.object({ machineId: z.string().trim().min(1).max(50).optional() });

type Row = Record<string, unknown>;

async function readCloud(supabase: SupabaseClient, machineId: string | null) {
  // Larger fleets pass PostgREST's 1000-row page, so ask for plans page by page.
  const plans: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .rpc('maintenance_status', { p_machine_id: machineId })
      .order('id')
      .range(from, from + 999);
    if (error) throw error;
    plans.push(...((data ?? []) as Row[]));
    if ((data ?? []).length < 1000) break;
  }

  let query = supabase
    .from('maintenance_records')
    .select('id, machine_id, plan_id, task_name, done_at, done_by, notes, run_hours')
    .order('done_at', { ascending: false })
    .limit(RECORD_LIMIT);
  if (machineId) query = query.eq('machine_id', machineId);
  const { data: records, error } = await query;
  if (error) throw error;

  return {
    plans: plans.map(
      (p): MaintenancePlanInput => ({
        id: String(p.id),
        machineId: String(p.machine_id),
        taskName: String(p.task_name),
        intervalRunHours: p.interval_run_hours as number | null,
        intervalDays: p.interval_days as number | null,
        lastDoneAt: String(p.last_done_at),
        runHours: Number(p.run_hours),
      }),
    ),
    records: ((records ?? []) as Row[]).map(
      (r): MaintenanceRecord => ({
        id: String(r.id),
        machineId: String(r.machine_id),
        planId: r.plan_id as string | null,
        taskName: String(r.task_name),
        doneAt: String(r.done_at),
        doneBy: String(r.done_by),
        notes: r.notes as string | null,
        runHours: r.run_hours === null ? null : Number(r.run_hours),
      }),
    ),
  };
}

export async function GET(req: NextRequest) {
  const denied = await guard(req, 'read');
  if (denied) return denied;

  const q = Query.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!q.success) return apiError(400, 'Invalid query');
  const machineId = q.data.machineId ?? null;
  try {
    const supabase = getServiceSupabase();
    const { plans, records } = supabase
      ? await readCloud(supabase, machineId)
      : { plans: listPlans(machineId), records: listRecords(machineId, RECORD_LIMIT) };
    const now = Date.now();
    return apiOk({
      plans: plans.map((p) => evaluatePlan(p, now)).sort((a, b) => b.usedFraction - a.usedFraction),
      records,
    });
  } catch (err: unknown) {
    return dbFailure(err, 'Failed to load maintenance');
  }
}
