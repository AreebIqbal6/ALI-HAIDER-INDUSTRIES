"use client";
import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '@/lib/apiClient';

/**
 * Loads `url` and refreshes it while the tab is visible. While a new url loads, the previous
 * data stays available and `isStale` is true, so charts can dim instead of disappearing.
 * An empty url loads nothing.
 */
export function useApiData<T>(url: string, refreshMs = 60_000) {
  const [state, setState] = useState<{ url: string | null; data: T | null; error: string | null }>({
    url: null,
    data: null,
    error: null,
  });
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    if (!url) return; // nothing to load (e.g. the chosen period is invalid)
    let active = true;
    const load = async () => {
      try {
        const data = await apiRequest<T>(url);
        if (active) setState({ url, data, error: null });
      } catch (err: unknown) {
        const error = err instanceof Error ? err.message : 'Failed to load';
        if (active) setState((prev) => ({ url, data: prev.url === url ? prev.data : null, error }));
      }
    };
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, refreshMs);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [url, refreshMs, version]);

  return { data: state.data, error: state.error, isStale: state.url !== url, reload };
}
