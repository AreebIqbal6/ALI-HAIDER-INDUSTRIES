import { afterEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ token: null as string | null }));
vi.mock('@/lib/supabase', () => ({
  isSupabaseEnabled: true,
  supabase: {
    auth: { getSession: async () => ({ data: { session: session.token ? { access_token: session.token } : null } }) },
  },
}));

import { apiRequest } from '@/lib/apiClient';

describe('apiRequest', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the signed-in user token (weaver assignment got 401 in cloud mode without it)', async () => {
    session.token = 'user-jwt';
    const fetchMock = vi.fn(async () => Response.json({ success: true }));
    vi.stubGlobal('fetch', fetchMock);
    await apiRequest('/api/operator/weavers', { machineId: 'PIC-1' });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer user-jwt', 'Content-Type': 'application/json' });
  });

  it('throws the server message instead of failing silently', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ success: false, error: 'Unknown machine' }, { status: 404 }));
    await expect(apiRequest('/api/operator/weavers', {})).rejects.toThrow('Unknown machine');
  });
});
