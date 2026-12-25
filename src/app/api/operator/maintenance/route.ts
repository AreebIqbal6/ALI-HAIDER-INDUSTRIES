import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { apiError, apiOk, dbFailure, guard } from '@/lib/apiRoute';
import { logOperatorAudit } from '@/lib/audit';
import { addRepair, completePlan, removePlan, savePlans } from '@/lib/localHistory';
import { getLocalStoreSnapshot } from '@/lib/localStore';
import { readBoundedJsonBody } from '@/lib/operatorAuth';
import { getServiceSupabase } from '@/lib/supabase-admin';

const machineId = z.string().trim().min(1).max(50);
const taskName = z.string().trim().min(1).max(80);
const doneBy = z.string().trim().min(1).max(64);
const notes = z.string().trim().max(500).optional();
const pastDate = z.iso
  .datetime()
  .refine((v) => Date.parse(v) <= Date.now() + 60_000, 'Date cannot be in the future');

const ActionSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('savePlan'),
      machineIds: z.array(machineId).min(1).max(300),
      taskName,
      intervalRunHours: z.number().int().min(1).max(100_000).nullable(),
      intervalDays: z.number().int().min(1).max(3650).nullable(),
      lastDoneAt: pastDate,
      hoursAlreadyRun: z.number().min(0).max(100_000).default(0),
    })
    .strict()
    .refine((v) => v.intervalRunHours !== null || v.intervalDays !== null, 'Set running hours, days or both'),
  z.object({ action: z.literal('complete'), planId: z.uuid(), doneBy, notes, doneAt: pastDate }).strict(),
  z.object({ action: z.literal('logRepair'), machineId, taskName, doneBy, notes, doneAt: pastDate }).strict(),
  z.object({ action: z.literal('removePlan'), planId: z.uuid() }).strict(),
]);

export async function POST(req: NextRequest) {
  const denied = await guard(req, 'write');
  if (denied) return denied;
  const body = await readBoundedJsonBody(req);
  if (!body.ok) return apiError(body.status, body.error);
  const parsed = ActionSchema.safeParse(body.body);
  if (!parsed.success) return apiError(400, parsed.error.issues[0]?.message ?? 'Validation failed');
  const a = parsed.data;

  try {
    const supabase = getServiceSupabase();
    const localIds = supabase ? null : new Set(getLocalStoreSnapshot().looms.map((l) => l.machine_id));
    let target = '';

    if (a.action === 'savePlan') {
      let saved: number;
      if (supabase) {
        const { data, error } = await supabase.rpc('save_maintenance_plan', {
          p_machine_ids: a.machineIds,
          p_task_name: a.taskName,
          p_interval_run_hours: a.intervalRunHours,
          p_interval_days: a.intervalDays,
          p_last_done_at: a.lastDoneAt,
          p_carry_over_hours: a.hoursAlreadyRun,
        });
        if (error) throw error;
        saved = Number(data);
      } else {
        saved = savePlans({
          machineIds: [...new Set(a.machineIds)].filter((id) => localIds!.has(id)),
          taskName: a.taskName,
          intervalRunHours: a.intervalRunHours,
          intervalDays: a.intervalDays,
          lastDoneAt: a.lastDoneAt,
          carryOverHours: a.hoursAlreadyRun,
        });
      }
      if (saved === 0) return apiError(404, 'Unknown machine');
      target = a.machineIds.length === 1 ? a.machineIds[0] : `${saved} looms`;
    } else if (a.action === 'complete') {
      let result: string | null;
      if (supabase) {
        const { data, error } = await supabase.rpc('complete_maintenance', {
          p_plan_id: a.planId,
          p_done_by: a.doneBy,
          p_notes: a.notes || null,
          p_done_at: a.doneAt,
        });
        if (error && error.code !== 'P0001') throw error;
        result = error ? 'TOO_EARLY' : (data as string | null);
      } else {
        result = completePlan({ planId: a.planId, doneBy: a.doneBy, notes: a.notes || null, doneAt: a.doneAt });
      }
      if (result === 'TOO_EARLY') return apiError(409, 'That date is before the previous service');
      if (!result) return apiError(404, 'Unknown maintenance task');
      target = result;
    } else if (a.action === 'logRepair') {
      if (supabase) {
        const { error } = await supabase.from('maintenance_records').insert({
          machine_id: a.machineId,
          task_name: a.taskName,
          done_at: a.doneAt,
          done_by: a.doneBy,
          notes: a.notes || null,
        });
        if (error?.code === '23503') return apiError(404, 'Unknown machine');
        if (error) throw error;
      } else {
        if (!localIds!.has(a.machineId)) return apiError(404, 'Unknown machine');
        addRepair({ machineId: a.machineId, taskName: a.taskName, doneBy: a.doneBy, notes: a.notes || null, doneAt: a.doneAt });
      }
      target = a.machineId;
    } else {
      let removed: string | null;
      if (supabase) {
        // Kept as inactive so past service records still point at it.
        const { data, error } = await supabase
          .from('maintenance_plans')
          .update({ active: false })
          .eq('id', a.planId)
          .eq('active', true)
          .select('machine_id')
          .maybeSingle();
        if (error) throw error;
        removed = (data?.machine_id as string | undefined) ?? null;
      } else {
        removed = removePlan(a.planId);
      }
      if (!removed) return apiError(404, 'Unknown maintenance task');
      target = removed;
    }

    await logOperatorAudit({
      req,
      actor: 'doneBy' in a ? a.doneBy : 'Floor Supervisor',
      action: `MAINTENANCE_${a.action.toUpperCase()}`,
      targetTable: a.action === 'logRepair' ? 'maintenance_records' : 'maintenance_plans',
      targetId: target,
      beforeState: null,
      afterState: a,
    });
    return apiOk({});
  } catch (err: unknown) {
    return dbFailure(err, 'Failed to save maintenance');
  }
}
