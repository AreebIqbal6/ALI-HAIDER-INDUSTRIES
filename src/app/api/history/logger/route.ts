import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { apiError, apiOk, dbFailure, guard } from '@/lib/apiRoute';
import { readLoggerHealth } from '@/lib/history';
import { getServiceSupabase } from '@/lib/supabase-admin';

export const dynamic = 'force-dynamic';

const MAX_RANGE_MS = 93 * 86_400_000;
const Query = z.object({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  machineId: z.string().trim().min(1).max(50).optional(),
});

export async function GET(req: NextRequest) {
  const denied = await guard(req, 'read');
  if (denied) return denied;

  const q = Query.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!q.success) return apiError(400, 'Invalid query: from and to (ISO) are required');
  const fromMs = Date.parse(q.data.from);
  const toMs = Date.parse(q.data.to);
  if (!(fromMs < toMs) || toMs - fromMs > MAX_RANGE_MS) return apiError(400, 'Choose a period of at most 93 days');
  try {
    return apiOk(await readLoggerHealth(getServiceSupabase(), { fromMs, toMs, machineId: q.data.machineId ?? null }));
  } catch (err: unknown) {
    return dbFailure(err, 'Failed to load logger health');
  }
}
