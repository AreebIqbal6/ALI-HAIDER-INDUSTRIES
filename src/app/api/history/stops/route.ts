import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { apiError, apiOk, dbFailure, guard } from '@/lib/apiRoute';
import { readStops } from '@/lib/history';
import { getServiceSupabase } from '@/lib/supabase-admin';

export const dynamic = 'force-dynamic';

const LIMIT = 500;
const MAX_RANGE_MS = 93 * 86_400_000;
const Query = z.object({
  machineId: z.string().trim().min(1).max(50).optional(),
  hours: z.coerce.number().int().min(1).max(24 * 31).default(24),
  /** Either `hours` back from now, or an explicit from/to period (at most 93 days). */
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});

export async function GET(req: NextRequest) {
  const denied = await guard(req, 'read');
  if (denied) return denied;

  const q = Query.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!q.success) return apiError(400, 'Invalid query');
  try {
    const fromMs = q.data.from ? Date.parse(q.data.from) : Date.now() - q.data.hours * 3_600_000;
    const toMs = q.data.to ? Date.parse(q.data.to) : undefined;
    if (toMs !== undefined && (!(fromMs < toMs) || toMs - fromMs > MAX_RANGE_MS)) {
      return apiError(400, 'Choose a period of at most 93 days');
    }
    const stops = await readStops(getServiceSupabase(), {
      machineId: q.data.machineId ?? null,
      fromMs,
      toMs,
      limit: LIMIT + 1,
    });
    return apiOk({ now: new Date().toISOString(), stops: stops.slice(0, LIMIT), truncated: stops.length > LIMIT });
  } catch (err: unknown) {
    return dbFailure(err, 'Failed to load stop history');
  }
}
