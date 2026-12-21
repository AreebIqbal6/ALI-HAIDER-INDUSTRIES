import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { apiError, apiOk, dbFailure, guard } from '@/lib/apiRoute';
import { readTrend } from '@/lib/history';
import { getServiceSupabase } from '@/lib/supabase-admin';

export const dynamic = 'force-dynamic';

const Query = z.object({
  range: z.enum(['24h', '14d']).default('24h'),
  machineId: z.string().trim().min(1).max(50).optional(),
  line: z.coerce.number().int().min(1).max(99).optional(),
});

export async function GET(req: NextRequest) {
  const denied = await guard(req, 'read');
  if (denied) return denied;

  const q = Query.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!q.success) return apiError(400, 'Invalid query');
  const { range, machineId, line } = q.data;
  try {
    const points = await readTrend(getServiceSupabase(), range, {
      machineId: machineId ?? null,
      lineNumber: line ?? null,
    });
    return apiOk({ range, bucket: range === '24h' ? 'hour' : 'day', points });
  } catch (err: unknown) {
    return dbFailure(err, 'Failed to load trend');
  }
}
