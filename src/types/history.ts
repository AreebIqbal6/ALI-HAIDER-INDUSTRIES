import type { OperatorReasonCode, StopCategory } from './index';

export type TrendRange = '24h' | '14d';

export type StopCounts = Record<StopCategory, number>;

export interface TrendPoint {
  /** Bucket start (UTC ISO). Hour, or production day starting 08:00 PKT. */
  start: string;
  /** null = no data was received in this bucket. */
  efficiencyPct: number | null;
  rpmAvg: number | null;
  meters: number;
  picks: number;
  runMinutes: number;
  stopMinutes: number;
  stops: StopCounts;
}

export interface TrendResponse {
  success: true;
  range: TrendRange;
  bucket: 'hour' | 'day';
  points: TrendPoint[];
}

export interface LoomTotals {
  machineId: string;
  efficiencyPct: number | null;
  rpmAvg: number | null;
  meters: number;
  picks: number;
  runMinutes: number;
  stopMinutes: number;
  stops: StopCounts;
}

export interface HistoryResponse {
  success: true;
  from: string;
  to: string;
  bucket: 'hour' | 'shift' | 'day';
  /** true when the period reaches the current time, so the newest bucket is still filling. */
  open: boolean;
  points: TrendPoint[];
  /** Per-loom totals for the whole period (empty when one loom was asked for). */
  looms: LoomTotals[];
}

export interface StopRecord {
  id: string;
  machineId: string;
  category: StopCategory;
  start: string;
  end: string | null;
  /** null while the stop is still open. */
  durationMs: number | null;
  reason: OperatorReasonCode | null;
  note: string | null;
  declaredBy: string | null;
}

export interface StopsResponse {
  success: true;
  stops: StopRecord[];
  /** Server clock, to time a stop that is still open. */
  now: string;
  /** true when older stops in the range were cut off by the limit. */
  truncated: boolean;
}

export type MaintenanceStatus = 'OVERDUE' | 'DUE_SOON' | 'OK';

export interface MaintenancePlanInput {
  id: string;
  machineId: string;
  taskName: string;
  intervalRunHours: number | null;
  intervalDays: number | null;
  lastDoneAt: string;
  runHours: number;
}

export interface MaintenancePlan extends MaintenancePlanInput {
  daysSince: number;
  /** Share of the interval used, 1 = due now. The nearer of the hour and day limits. */
  usedFraction: number;
  status: MaintenanceStatus;
}

export interface MaintenanceRecord {
  id: string;
  machineId: string;
  /** null = unplanned repair. */
  planId: string | null;
  taskName: string;
  doneAt: string;
  doneBy: string;
  notes: string | null;
  runHours: number | null;
}

export interface MaintenanceResponse {
  success: true;
  plans: MaintenancePlan[];
  records: MaintenanceRecord[];
}
