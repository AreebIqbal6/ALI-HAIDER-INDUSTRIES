import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  PermanentIngestError,
  TransientIngestError,
  createBatchHandler,
  createRateLimiter,
  hashToken,
  type DeviceRecord,
  type IngestStore,
  type StoreStatus,
  type StoredEnvelope,
} from '@/lib/ingest';

const EXAMPLES = path.resolve(__dirname, '..', 'contract', 'v1', 'examples');
const load = (name: string) => JSON.parse(fs.readFileSync(path.join(EXAMPLES, name), 'utf8'));

const TOKEN = 'test-device-token-0123456789abcdef'; // test fixture, not a real credential
const DEVICE: DeviceRecord = { deviceId: 'e0e2e6aabbcc', machineId: 'PIC-427708', status: 'active' };
const RECEIVED = new Date('2026-11-26T09:17:01.000Z');

class MockStore implements IngestStore {
  devices = new Map<string, DeviceRecord>([[hashToken(TOKEN), { ...DEVICE }]]);
  seen = new Set<string>();
  forced = new Map<string, StoreStatus | Error>();
  calls: StoredEnvelope[] = [];

  async findDeviceByTokenHash(h: string) {
    return this.devices.get(h) ?? null;
  }
  former = new Map<string, string[]>();
  formerLookups = 0;
  async isFormerMachineId(machineId: string, formerId: string) {
    this.formerLookups++;
    return this.former.get(machineId)?.includes(formerId) ?? false;
  }
  async ingestMessage(env: StoredEnvelope): Promise<StoreStatus> {
    this.calls.push(env);
    const f = this.forced.get(env.msgId);
    if (f instanceof Error) throw f;
    if (this.seen.has(env.msgId)) return 'duplicate';
    this.seen.add(env.msgId);
    return f ?? 'stored';
  }
}

function req(body: unknown, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }) {
  return new Request('http://localhost/api/ingest/v1/batch', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

let store: MockStore;
let handle: (r: Request) => Promise<Response>;
beforeEach(() => {
  store = new MockStore();
  handle = createBatchHandler({ getStore: () => store, now: () => RECEIVED });
});

describe('loom renamed in the app while the logger still sends the old serial', () => {
  beforeEach(() => {
    store.devices.get(hashToken(TOKEN))!.machineId = 'PIC-999001';
  });

  it('stores the messages under the new serial, with one lookup per batch', async () => {
    store.former.set('PIC-999001', ['PIC-427708']);
    const body = load('batch_request.json');
    const json = await (await handle(req(body))).json();
    expect(json.results.map((r: { status: string }) => r.status)).toEqual(body.envelopes.map(() => 'stored'));
    expect(new Set(store.calls.map((c) => c.machineId))).toEqual(new Set(['PIC-999001']));
    expect(store.formerLookups).toBe(1);
  });

  it('still rejects a serial that never belonged to this loom', async () => {
    const json = await (await handle(req(load('batch_request.json')))).json();
    expect(json.results.every((r: { status: string }) => r.status === 'rejected')).toBe(true);
    expect(store.calls).toHaveLength(0);
  });
});

describe('batch speed', () => {
  it('writes the messages of a batch in parallel and still answers in input order', async () => {
    const delays = [30, 5, 20, 1];
    let running = 0;
    let maxRunning = 0;
    store.ingestMessage = async (env: StoredEnvelope) => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      const i = store.calls.push(env) - 1;
      await new Promise((r) => setTimeout(r, delays[i]));
      running--;
      return 'stored' as StoreStatus;
    };
    const body = load('batch_request.json');
    const json = await (await handle(req(body))).json();
    expect(json.results.map((r: { msgId: string }) => r.msgId)).toEqual(
      body.envelopes.map((e: { msgId: string }) => e.msgId),
    );
    expect(maxRunning).toBeGreaterThan(1);
  });

  it('never runs more than the limit at once', async () => {
    const { mapWithConcurrency } = await import('@/lib/ingest/handler');
    let running = 0;
    let maxRunning = 0;
    const out = await mapWithConcurrency(Array.from({ length: 25 }, (_, i) => i), 4, async (n) => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, 2));
      running--;
      return n * 2;
    });
    expect(maxRunning).toBe(4);
    expect(out).toEqual(Array.from({ length: 25 }, (_, i) => i * 2));
  });
});

describe('authentication', () => {
  it('401 without Authorization header', async () => {
    expect((await handle(req(load('batch_request.json'), {}))).status).toBe(401);
  });
  it('401 with a wrong token', async () => {
    const r = await handle(req(load('batch_request.json'), { authorization: 'Bearer wrong-token-wrong-token-xx' }));
    expect(r.status).toBe(401);
  });
  it('401 with a malformed Authorization header', async () => {
    const r = await handle(req(load('batch_request.json'), { authorization: TOKEN }));
    expect(r.status).toBe(401);
  });
  it('401 when the device is disabled', async () => {
    store.devices.get(hashToken(TOKEN))!.status = 'disabled';
    expect((await handle(req(load('batch_request.json')))).status).toBe(401);
  });
  it('401 when body deviceId does not match the token', async () => {
    const body = { ...load('batch_request.json'), deviceId: 'ffffffffffff' };
    expect((await handle(req(body))).status).toBe(401);
  });
  it('503 when the store is not configured', async () => {
    const h = createBatchHandler({ getStore: () => null });
    expect((await h(req(load('batch_request.json')))).status).toBe(503);
  });
});

describe('request shape', () => {
  it('400 for unparseable JSON', async () => {
    expect((await handle(req('{not json'))).status).toBe(400);
  });
  it('400 for a body without envelopes', async () => {
    expect((await handle(req({ deviceId: DEVICE.deviceId }))).status).toBe(400);
  });
  it('413 for more than 50 envelopes', async () => {
    const env = load('state.json');
    const r = await handle(req({ deviceId: DEVICE.deviceId, envelopes: Array(51).fill(env) }));
    expect(r.status).toBe(413);
    expect(store.calls).toHaveLength(0);
  });
});

describe('result mapping', () => {
  it('stores the golden batch and reports duplicates on retry', async () => {
    const body = load('batch_request.json');
    const first = await handle(req(body));
    expect(first.status).toBe(200);
    const j1 = await first.json();
    expect(j1.serverTime).toBe(RECEIVED.toISOString());
    expect(j1.results.map((r: { status: string }) => r.status)).toEqual(['stored', 'stored', 'stored', 'stored']);
    expect(j1.results.map((r: { msgId: string }) => r.msgId)).toEqual(
      body.envelopes.map((e: { msgId: string }) => e.msgId),
    );

    const j2 = await (await handle(req(body))).json();
    expect(j2.results.every((r: { status: string }) => r.status === 'duplicate')).toBe(true);
  });

  it("maps internal 'stale' to 'stored' for the device", async () => {
    const env = load('state.json');
    store.forced.set(env.msgId, 'stale');
    const j = await (await handle(req({ deviceId: DEVICE.deviceId, envelopes: [env] }))).json();
    expect(j.results).toEqual([{ msgId: env.msgId, status: 'stored' }]);
  });

  it('rejects an envelope whose machineId does not match the registration', async () => {
    const env = { ...load('health.json'), machineId: 'PIC-999999' };
    const j = await (await handle(req({ deviceId: DEVICE.deviceId, envelopes: [env] }))).json();
    expect(j.results[0]).toEqual({
      msgId: env.msgId,
      status: 'rejected',
      reason: 'machineId does not match device registration',
    });
    expect(store.calls).toHaveLength(0);
  });

  it('rejects messages recorded before the logger knew the time (1970), and keeps the rest', async () => {
    const body = load('batch_request.json');
    body.envelopes[0].ts = '1970-01-01T00:01:15.000Z';
    body.envelopes[2].data.windowStart = '1970-01-01T00:01:00.000Z';
    const json = await (await handle(req(body))).json();
    expect(json.results.map((r: { status: string }) => r.status)).toEqual(['rejected', 'stored', 'rejected', 'stored']);
    expect(json.results[0].reason).toContain('device clock was not set');
    expect(store.calls).toHaveLength(2);
  });

  it('rejects invalid envelopes individually and keeps the rest', async () => {
    const good = load('counters.json');
    const bad = { ...load('state.json'), seq: 0 };
    const j = await (await handle(req({ deviceId: DEVICE.deviceId, envelopes: [bad, good] }))).json();
    expect(j.results[0].status).toBe('rejected');
    expect(j.results[0].reason).toMatch(/seq/);
    expect(j.results[1]).toEqual({ msgId: good.msgId, status: 'stored' });
  });

  it("maps store 'rejected' and permanent DB errors to rejected", async () => {
    const a = load('state.json');
    const b = load('counters.json');
    store.forced.set(a.msgId, 'rejected');
    store.forced.set(b.msgId, new PermanentIngestError('22P02'));
    const j = await (await handle(req({ deviceId: DEVICE.deviceId, envelopes: [a, b] }))).json();
    expect(j.results.map((r: { status: string }) => r.status)).toEqual(['rejected', 'rejected']);
  });

  it('503 (device keeps its buffer) on transient store errors', async () => {
    const env = load('state.json');
    store.forced.set(env.msgId, new TransientIngestError('connection reset'));
    expect((await handle(req({ deviceId: DEVICE.deviceId, envelopes: [env] }))).status).toBe(503);
  });

  it('applies the skew rule before storing', async () => {
    const env = { ...load('state.json'), ts: '2026-11-26T09:30:00.000Z' }; // 13 min ahead
    await handle(req({ deviceId: DEVICE.deviceId, envelopes: [env] }));
    expect(store.calls[0].tsQuality).toBe('ESTIMATED');
    expect(store.calls[0].clockSkewed).toBe(true);
    expect(store.calls[0].ts).toBe(env.ts); // original ts is preserved
  });

  it('does not touch tsQuality for normal timestamps', async () => {
    await handle(req({ deviceId: DEVICE.deviceId, envelopes: [load('state.json')] }));
    expect(store.calls[0].tsQuality).toBe('SYNCED');
    expect(store.calls[0].clockSkewed).toBeUndefined();
  });
});

describe('rate limiting', () => {
  it('429 once the per-device limit is exceeded', async () => {
    const h = createBatchHandler({
      getStore: () => store,
      now: () => RECEIVED,
      rateLimiter: createRateLimiter({ limit: 2, windowMs: 60_000 }),
    });
    const body = { deviceId: DEVICE.deviceId, envelopes: [] };
    expect((await h(req(body))).status).toBe(200);
    expect((await h(req(body))).status).toBe(200);
    expect((await h(req(body))).status).toBe(429);
  });

  it('window resets after windowMs', () => {
    let t = 0;
    const rl = createRateLimiter({ limit: 1, windowMs: 1000, now: () => t });
    expect(rl.check('a')).toBe(true);
    expect(rl.check('a')).toBe(false);
    expect(rl.check('b')).toBe(true);
    t = 1000;
    expect(rl.check('a')).toBe(true);
  });
});

describe('legacy x-weavesync-key path', () => {
  const frame = { deviceId: 'legacy-dev', machineId: 'PIC-111111', pins: { piStrt: 1 }, rpm: 800 };
  afterEach(async () => {
    vi.unstubAllEnvs();
    const { clearAllLooms } = await import('@/lib/localStore');
    clearAllLooms();
  });

  it('is disabled by default (401 even with a plausible key)', async () => {
    vi.stubEnv('LEGACY_INGEST_KEY', '');
    const r = await handle(req(frame, { 'x-weavesync-key': 'anything-at-all' }));
    expect(r.status).toBe(401);
  });

  it('rejects a wrong key when enabled', async () => {
    vi.stubEnv('LEGACY_INGEST_KEY', 'legacy-test-key');
    const r = await handle(req(frame, { 'x-weavesync-key': 'legacy-test-kez' }));
    expect(r.status).toBe(401);
  });

  it('accepts a valid key and deduplicates repeated msgId frames', async () => {
    vi.stubEnv('LEGACY_INGEST_KEY', 'legacy-test-key');
    const uniqueFrame = { ...frame, msgId: `legacy-dup-${Date.now()}` };
    const r1 = await handle(req(uniqueFrame, { 'x-weavesync-key': 'legacy-test-key' }));
    expect(r1.status).toBe(200);
    const j1 = await r1.json();
    expect(j1.processed).toBe(1);

    const r2 = await handle(req(uniqueFrame, { 'x-weavesync-key': 'legacy-test-key' }));
    expect(r2.status).toBe(200);
    const j2 = await r2.json();
    expect(j2.deduplicated).toBe(1);
  });

  it('preserves since timestamp and guards non-alphanumeric deviceId on legacy direct frames', async () => {
    vi.stubEnv('LEGACY_INGEST_KEY', 'legacy-test-key');
    const customSince = '2026-11-28T10:00:00.000Z';
    const r = await handle(
      req(
        {
          deviceId: '---',
          pins: { piStrt: 0, piWd: 1 },
          rpm: 0,
          since: customSince,
          msgId: `legacy-since-${Date.now()}`,
        },
        { 'x-weavesync-key': 'legacy-test-key' },
      ),
    );
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.machineId).toBe('PIC-UNKNOWN');

    const { getLocalStoreSnapshot } = await import('@/lib/localStore');
    const snap = getLocalStoreSnapshot();
    const loom = snap.looms.find((l) => l.machine_id === 'PIC-UNKNOWN');
    expect(loom?.liveState.since).toBe(customSince);
  });

  it('rejects oversized UTF-8 payloads with 413', async () => {
    const huge = { deviceId: DEVICE.deviceId, envelopes: [{ pad: '🚀'.repeat(70_000) }] };
    const r = await handle(req(huge));
    expect(r.status).toBe(413);
  });
});

describe('route module', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    const { clearAllLooms } = await import('@/lib/localStore');
    clearAllLooms();
  });

  it('POST without Supabase configured: bearer -> 503, legacy key -> 401', async () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_SUPABASE', 'false');
    const { POST } = await import('@/app/api/ingest/v1/batch/route');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const call = (r: Request) => POST(r as any);
    expect((await call(req(load('batch_request.json')))).status).toBe(503);
    expect((await call(req(load('batch_request.json'), { 'x-weavesync-key': 'x' }))).status).toBe(401);
  });

  it('DELETE requires ADMIN_API_KEY', async () => {
    const { DELETE } = await import('@/app/api/ingest/v1/batch/route');
    const { NextRequest } = await import('next/server');
    const mk = (h: Record<string, string>) =>
      new NextRequest('http://localhost/api/ingest/v1/batch?id=PIC-000000', { method: 'DELETE', headers: h });
    vi.stubEnv('ADMIN_API_KEY', '');
    expect((await DELETE(mk({ 'x-admin-key': '' }))).status).toBe(401);
    vi.stubEnv('ADMIN_API_KEY', 'admin-test-key');
    expect((await DELETE(mk({ 'x-admin-key': 'wrong' }))).status).toBe(401);
    expect((await DELETE(mk({ 'x-admin-key': 'admin-test-key' }))).status).toBe(200);
  });

  it('GET /api/ingest/v1/batch and GET /api/live/state return Cache-Control: no-store', async () => {
    const { GET: getBatch } = await import('@/app/api/ingest/v1/batch/route');
    const { GET: getLive } = await import('@/app/api/live/state/route');
    const r1 = await getBatch();
    const r2 = await getLive();
    expect(r1.headers.get('cache-control')).toBe('no-store');
    expect(r2.headers.get('cache-control')).toBe('no-store');
  });
});
