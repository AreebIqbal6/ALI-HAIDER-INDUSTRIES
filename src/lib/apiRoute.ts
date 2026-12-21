// Shared guards for the history and maintenance API routes.
import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { authorizeOperatorRequest, checkOperatorRateLimit, checkReadRateLimit } from './operatorAuth';
import { sanitizeApiError } from './audit';

export function apiError(status: number, error: string, headers?: Record<string, string>) {
  return NextResponse.json({ success: false, error }, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

export function apiOk(body: object) {
  return NextResponse.json({ success: true, ...body }, { headers: { 'Cache-Control': 'no-store' } });
}

/** Returns an error response when the request may not proceed, otherwise null. */
export async function guard(req: NextRequest, access: 'read' | 'write'): Promise<NextResponse | null> {
  const allowed = access === 'read' ? checkReadRateLimit(req) : checkOperatorRateLimit(req);
  if (!allowed) return apiError(429, 'Rate limit exceeded', { 'Retry-After': '60' });
  const auth = await authorizeOperatorRequest(req, access);
  return auth.ok ? null : apiError(auth.status, auth.error);
}

// Function/table/column missing: migration 010 has not been applied to this database.
const MISSING_SCHEMA_CODES = new Set(['PGRST202', 'PGRST204', 'PGRST205', '42P01', '42703', '42883']);

export function dbFailure(err: unknown, message: string) {
  const code = (err as { code?: string } | null)?.code ?? '';
  if (MISSING_SCHEMA_CODES.has(code)) {
    return apiError(503, 'Database update needed: apply migration 010_trends_maintenance_lines.sql');
  }
  console.error(`[api] ${message}:`, code, err instanceof Error ? err.message : '');
  return apiError(502, sanitizeApiError(err, message));
}
