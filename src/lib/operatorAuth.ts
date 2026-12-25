import type { NextRequest } from 'next/server';
import { checkDistributedRateLimit, createRateLimiter, safeEqual } from '@/lib/ingest';
import { getServiceSupabase } from '@/lib/supabase-admin';

const WRITE_LIMIT_PER_MIN = 30;
// Dashboards refresh by themselves and a whole factory can share one public IP.
const READ_LIMIT_PER_MIN = 240;
const operatorLimiter = createRateLimiter({ limit: WRITE_LIMIT_PER_MIN, windowMs: 60_000 });
const readLimiter = createRateLimiter({ limit: READ_LIMIT_PER_MIN, windowMs: 60_000 });

export function getOperatorClientIp(req?: NextRequest): string {
  const vercelIp = req?.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim();
  if (vercelIp) return vercelIp;
  const realIp = req?.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  const fwd = req?.headers.get('x-forwarded-for');
  if (fwd) {
    const parts = fwd.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return 'local';
}

export function checkOperatorRateLimit(req?: NextRequest): boolean {
  return operatorLimiter.check(`op:${getOperatorClientIp(req)}`);
}

export function checkReadRateLimit(req?: NextRequest): boolean {
  return readLimiter.check(`read:${getOperatorClientIp(req)}`);
}

const MAX_OPERATOR_BODY_BYTES = 16 * 1024;

export async function readBoundedJsonBody(
  req: NextRequest,
  maxBytes = MAX_OPERATOR_BODY_BYTES,
): Promise<{ ok: true; body: unknown } | { ok: false; status: 400 | 413; error: string }> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, status: 413, error: 'Payload too large' };
  }
  let text: string;
  try {
    text = await req.text();
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON body' };
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    return { ok: false, status: 413, error: 'Payload too large' };
  }
  try {
    return { ok: true, body: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON body' };
  }
}

export async function authorizeOperatorRequest(
  req?: NextRequest,
  access: 'read' | 'write' = 'write',
): Promise<{ ok: true } | { ok: false; status: 401 | 403 | 429; error: string }> {
  const fetchSite = req?.headers.get('sec-fetch-site');
  if (fetchSite === 'cross-site') {
    return { ok: false, status: 403, error: 'Cross-site operator requests are forbidden' };
  }

  const ip = getOperatorClientIp(req);
  const distributedAllowed =
    access === 'read'
      ? await checkDistributedRateLimit(`read:${ip}`, READ_LIMIT_PER_MIN, 60)
      : await checkDistributedRateLimit(`op:${ip}`, WRITE_LIMIT_PER_MIN, 60);
  if (distributedAllowed === false) {
    return { ok: false, status: 429, error: 'Rate limit exceeded' };
  }

  const configuredKey = process.env.OPERATOR_API_KEY;
  const keyHeader = req?.headers.get('x-operator-key') ?? null;
  if (configuredKey && safeEqual(keyHeader, configuredKey)) {
    return { ok: true };
  }

  const authHeader = req?.headers.get('authorization');
  const match = authHeader ? /^Bearer\s+(\S+)\s*$/i.exec(authHeader) : null;
  if (match) {
    const supabase = getServiceSupabase();
    if (supabase) {
      const { data, error } = await supabase.auth.getUser(match[1]);
      if (!error && data.user) {
        return { ok: true };
      }
    }
  }

  // Only permit unauthenticated floor access in explicit air-gapped Local LAN mode
  // or local dev/test when no OPERATOR_API_KEY is configured.
  const isOfflineLanOnly = process.env.OFFLINE_MODE === 'true';
  const isNonProd = process.env.NODE_ENV !== 'production';
  if (!configuredKey && (isOfflineLanOnly || isNonProd)) {
    return { ok: true };
  }

  return { ok: false, status: 401, error: 'Unauthorized operator action' };
}
