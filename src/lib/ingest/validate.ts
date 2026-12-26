import { EnvelopeSchema, type Envelope } from '@/lib/contract';
import type { DeviceRecord } from './types';

export type ValidationResult =
  | { ok: true; msgId: string; env: Envelope }
  | { ok: false; msgId: string | null; reason: string };

/** Before this, a logger's clock was not set: it was counting from power-on (shows as 1970). */
export const CLOCK_VALID_FROM_MS = Date.UTC(2020, 0, 1);
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** First timestamp in the envelope (ts or any ISO time in data) that is before 2020, if any. */
function preClockTime(env: Envelope): string | null {
  const values = [env.ts, ...Object.values(env.data as Record<string, unknown>)];
  for (const v of values) {
    if (typeof v === 'string' && ISO_RE.test(v) && Date.parse(v) < CLOCK_VALID_FROM_MS) return v;
  }
  return null;
}

function summariseIssues(issues: { path: PropertyKey[]; message: string }[]): string {
  return issues
    .slice(0, 3)
    .map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`)
    .join('; ')
    .slice(0, 300);
}

/**
 * Validates one envelope against Data Contract v1 and against the authenticated device
 * (deviceId and machineId must match the registration).
 */
export function validateEnvelope(raw: unknown, device?: DeviceRecord): ValidationResult {
  const rawMsgId =
    raw && typeof raw === 'object' && typeof (raw as { msgId?: unknown }).msgId === 'string'
      ? ((raw as { msgId: string }).msgId).slice(0, 64)
      : null;

  const parsed = EnvelopeSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, msgId: rawMsgId, reason: `invalid envelope: ${summariseIssues(parsed.error.issues)}` };
  }
  const env = parsed.data;
  if (device) {
    if (env.deviceId !== device.deviceId) {
      return { ok: false, msgId: env.msgId, reason: 'deviceId does not match authenticated device' };
    }
    if (env.machineId !== device.machineId) {
      return { ok: false, msgId: env.msgId, reason: 'machineId does not match device registration' };
    }
  }
  // It cannot be placed in time: storing it would put production and stops in 1970.
  const early = preClockTime(env);
  if (early) {
    return { ok: false, msgId: env.msgId, reason: `device clock was not set (time ${early})` };
  }
  return { ok: true, msgId: env.msgId, env };
}
