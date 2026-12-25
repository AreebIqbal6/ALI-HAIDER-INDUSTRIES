// Browser-side calls to this app's own API, with the signed-in user's token in cloud mode.
import { isSupabaseEnabled, supabase } from './supabase';

export async function authHeaders(): Promise<Record<string, string>> {
  if (!isSupabaseEnabled || !supabase) return {};
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ? { Authorization: `Bearer ${data.session.access_token}` } : {};
}

export async function apiRequest<T>(url: string, body?: object): Promise<T> {
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: { ...(await authHeaders()), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !json) throw new Error(json?.error || `Request failed (HTTP ${res.status})`);
  return json;
}
