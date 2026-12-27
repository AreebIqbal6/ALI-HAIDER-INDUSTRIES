import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { apiError, apiOk, dbFailure, guard } from '@/lib/apiRoute';
import { readHistory } from '@/lib/history';
import { BUCKET_MS } from '@/lib/shifts';
import { getServiceSupabase } from '@/lib/supabase-admin';

export const dynamic = 'force-dynamic';

const DAY = 86_400_000;
/** Longest period per grouping, so a chart never has more than about 200 bars. */
const MAX_SPAN_MS = { hour: 8 * DAY, shift: 93 * DAY, day: 400 * DAY } as const;

const Query = z.object({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  bucket: z.enum(['hour', 'shift', 'day']),
  machineId: z.string().trim().min(1).max(50).optional(),
  line: z.coerce.number().int().min(1).max(99).optional(),
});

export async function GET(req: NextRequest) {
  const denied = await guard(req, 'read');
  if (denied) return denied;

  const q = Query.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!q.success) return apiError(400, 'Invalid query: from, to (ISO) and bucket (hour, shift or day) are required');
  const { bucket, machineId, line } = q.data;
  const now = Date.now();
  const fromMs = Date.parse(q.data.from);
  const toMs = Math.min(Date.parse(q.data.to), now + BUCKET_MS[bucket]);
  if (!(fromMs < toMs)) return apiError(400, '"from" must be before "to"');
  if (toMs - fromMs > MAX_SPAN_MS[bucket]) {
    return apiError(400, `Period too long for grouping by ${bucket}: choose a coarser grouping`);
  }
  try {
    const { points, looms } = await readHistory(getServiceSupabase(), {
      fromMs,
      toMs,
      bucket,
      machineId: machineId ?? null,
      lineNumber: line ?? null,
    });
    return apiOk({
      from: new Date(fromMs).toISOString(),
      to: new Date(toMs).toISOString(),
      bucket,
      open: toMs > now,
      points,
      looms,
    });
  } catch (err: unknown) {
    return dbFailure(err, 'Failed to load history');
  }
}
