// POST /api/ingest/v1/batch — Data Contract v1 handler (framework-agnostic: Request -> Response).
import {
  BatchRequestShellSchema,
  MAX_ENVELOPES_PER_BATCH,
  type BatchResponse,
  type BatchResult,
} from '@/lib/contract';
import { authenticateDevice, parseBearer } from './auth';
import { ingestEnvelope } from './ingest';
import { createRateLimiter, DEVICE_RATE_LIMIT_PER_MIN, type RateLimiter } from './rateLimit';
import { TransientIngestError, type IngestStore } from './types';
import { validateEnvelope } from './validate';
import {
  LEGACY_KEY_HEADER,
  isLegacyIngestEnabled,
  isValidLegacyKey,
  processLegacyBodyAsync,
} from './legacy';

/** Messages of one batch written to the database at the same time. */
export const INGEST_CONCURRENCY = 10;

/** Like Promise.all over `items`, with at most `limit` calls running; results keep the input order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Enforce strict 128 KB cap to prevent Large Payload DoS (LPDos). */
export const MAX_BODY_BYTES = 128 * 1024;

export interface BatchHandlerDeps {
  /** null when the store is not configured (Supabase disabled / no service key) */
  getStore: () => IngestStore | null;
  rateLimiter?: RateLimiter;
  now?: () => Date;
}

function json(body: unknown, status: number, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extraHeaders },
  });
}

function getClientIp(req: Request): string {
  const vercelIp = req.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim();
  if (vercelIp) return vercelIp;
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  const fwd = req.headers.get('x-forwarded-for');
  if (fwd) {
    const parts = fwd.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return 'local';
}

async function readJsonBody(req: Request): Promise<{ ok: true; body: unknown } | { ok: false; status: number }> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return { ok: false, status: 413 };
  let text: string;
  try {
    text = await req.text();
  } catch {
    return { ok: false, status: 400 };
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) return { ok: false, status: 413 };
  try {
    return { ok: true, body: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400 };
  }
}

export function createBatchHandler(deps: BatchHandlerDeps) {
  const limiter =
    deps.rateLimiter ?? createRateLimiter({ limit: DEVICE_RATE_LIMIT_PER_MIN, windowMs: 60_000 });
  const ipPreAuthLimiter = deps.rateLimiter
    ? null
    : createRateLimiter({ limit: 600, windowMs: 60_000 });
  const now = deps.now ?? (() => new Date());

  return async function handle(req: Request): Promise<Response> {
    const authHeader = req.headers.get('authorization');
    const legacyKey = req.headers.get(LEGACY_KEY_HEADER);
    const ip = getClientIp(req);

    // ---- Shared-Key Hardware / Edge Gateway Path (x-weavesync-key) ----------
    if (!authHeader && legacyKey !== null) {
      if (!isLegacyIngestEnabled() || !isValidLegacyKey(legacyKey)) {
        return json({ error: 'unauthorized' }, 401);
      }
      if (!limiter.check(`legacy:${ip}`)) {
        return json({ error: 'rate limit exceeded' }, 429, { 'retry-after': '60' });
      }
      const parsed = await readJsonBody(req);
      if (!parsed.ok) return json({ error: parsed.status === 413 ? 'payload too large' : 'invalid JSON body' }, parsed.status);
      const [status, body] = await processLegacyBodyAsync(parsed.body);
      return json(body, status);
    }

    // ---- Contract v1 path ----------------------------------------------------
    if (ipPreAuthLimiter && !ipPreAuthLimiter.check(`ip:${ip}`)) {
      return json({ error: 'rate limit exceeded' }, 429, { 'retry-after': '60' });
    }

    const token = parseBearer(authHeader);
    if (!token) return json({ error: 'unauthorized' }, 401);

    const parsed = await readJsonBody(req);
    if (!parsed.ok) {
      return json({ error: parsed.status === 413 ? 'payload too large' : 'invalid JSON body' }, parsed.status);
    }
    const shell = BatchRequestShellSchema.safeParse(parsed.body);
    if (!shell.success) return json({ error: 'body must be {deviceId, envelopes[]}' }, 400);
    if (shell.data.envelopes.length > MAX_ENVELOPES_PER_BATCH) {
      return json({ error: `too many envelopes (max ${MAX_ENVELOPES_PER_BATCH})` }, 413);
    }

    const store = deps.getStore();
    if (!store) return json({ error: 'ingest store not configured' }, 503, { 'retry-after': '60' });

    let auth;
    try {
      auth = await authenticateDevice(store, token, shell.data.deviceId);
    } catch {
      return json({ error: 'store unavailable' }, 503, { 'retry-after': '5' });
    }
    if (!auth.ok) return json({ error: 'unauthorized' }, 401);
    const device = auth.device;

    if (!limiter.check(`device:${device.deviceId}`)) {
      return json({ error: 'rate limit exceeded' }, 429, { 'retry-after': '60' });
    }

    const receivedAt = now();
    let results: BatchResult[];
    // One lookup per old serial, shared by all messages of the batch (they run in parallel).
    const formerIds = new Map<string, Promise<boolean>>();
    /** After a rename in the app the logger still sends the old serial: file it under the new one. */
    const withCurrentMachineId = async (raw: unknown): Promise<unknown> => {
      const sent = raw && typeof raw === 'object' ? (raw as { machineId?: unknown }).machineId : undefined;
      if (typeof sent !== 'string' || sent.length > 64 || sent === device.machineId) return raw;
      if (!formerIds.has(sent)) formerIds.set(sent, store.isFormerMachineId(device.machineId, sent));
      return (await formerIds.get(sent)) ? { ...(raw as object), machineId: device.machineId } : raw;
    };
    try {
      // Each message is one database round trip. Done one after another, a full batch from a
      // logger far from the database took longer than the logger's 10 s HTTP timeout.
      // Running them side by side is safe: ingest_message() is idempotent per msgId and only
      // moves the live state forward (hw_ts/bootId/seq), so the order of completion does not matter.
      results = await mapWithConcurrency(shell.data.envelopes, INGEST_CONCURRENCY, async (sentEnvelope) => {
        const raw = await withCurrentMachineId(sentEnvelope);
        const v = validateEnvelope(raw, device);
        if (!v.ok) return { msgId: v.msgId, status: 'rejected', reason: v.reason } as BatchResult;
        const outcome = await ingestEnvelope(store, v.env, receivedAt);
        return outcome.reason
          ? { msgId: v.msgId, status: outcome.status, reason: outcome.reason }
          : { msgId: v.msgId, status: outcome.status };
      });
    } catch (err) {
      // Already-stored messages come back as 'duplicate' on retry, so a 503 is safe.
      const transient = err instanceof TransientIngestError;
      console.error('[ingest] batch aborted:', transient ? err.message : err);
      return json({ error: 'store unavailable' }, 503, { 'retry-after': '5' });
    }

    const response: BatchResponse = { serverTime: now().toISOString(), results };
    return json(response, 200);
  };
}
