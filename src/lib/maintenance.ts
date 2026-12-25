// Pure due-date rules for maintenance plans (shared by the API, UI and tests).
import type { MaintenancePlan, MaintenancePlanInput } from '@/types/history';

export const DUE_SOON_FRACTION = 0.9;

/** Window event fired after a maintenance change, so the header badge refreshes. */
export const MAINTENANCE_CHANGED = 'weavesync:maintenance-changed';

export function evaluatePlan(plan: MaintenancePlanInput, nowMs: number): MaintenancePlan {
  const daysSince = Math.max(0, (nowMs - Date.parse(plan.lastDoneAt)) / 86_400_000);
  const usedFraction = Math.max(
    plan.intervalRunHours ? plan.runHours / plan.intervalRunHours : 0,
    plan.intervalDays ? daysSince / plan.intervalDays : 0,
  );
  return {
    ...plan,
    daysSince,
    usedFraction,
    status: usedFraction >= 1 ? 'OVERDUE' : usedFraction >= DUE_SOON_FRACTION ? 'DUE_SOON' : 'OK',
  };
}

/** "42 h left", "3 days overdue" for whichever limit is nearer. */
export function describeRemaining(plan: MaintenancePlan): string {
  const hourUse = plan.intervalRunHours ? plan.runHours / plan.intervalRunHours : -1;
  const dayUse = plan.intervalDays ? plan.daysSince / plan.intervalDays : -1;
  const byHours = hourUse >= dayUse;
  const left = byHours
    ? (plan.intervalRunHours ?? 0) - plan.runHours
    : (plan.intervalDays ?? 0) - plan.daysSince;
  const amount = Math.floor(Math.abs(left));
  const unit = byHours ? 'run h' : amount === 1 ? 'day' : 'days';
  return `${amount.toLocaleString()} ${unit} ${left <= 0 ? 'overdue' : 'left'}`;
}
