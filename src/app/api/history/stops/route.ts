import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { apiError, apiOk, dbFailure, guard } from '@/lib/apiRoute';
import { readStops } from '@/lib/history';
import { getServiceSupabase } from '@/lib/supabase-admin';

export const dynamic = 'force-dynamic';

const LIMIT = 500;
const Query = z.object({
  machineId: z.string().trim().min(1).max(50).optional(),
  hours: z.coerce.number().int().min(1).max(24 * 31).default(24),
});

export async function GET(req: NextRequest) {
  const denied = await guard(req, 'read');
  if (denied) return denied;

  const q = Query.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!q.success) return apiError(400, 'Invalid query');
  try {
    const stops = await readStops(getServiceSupabase(), {
      machineId: q.data.machineId ?? null,
      fromMs: Date.now() - q.data.hours * 3_600_000,
      limit: LIMIT + 1,
    });
    return apiOk({ now: new Date().toISOString(), stops: stops.slice(0, LIMIT), truncated: stops.length > LIMIT });
  } catch (err: unknown) {
    return dbFailure(err, 'Failed to load stop history');
  }
}
