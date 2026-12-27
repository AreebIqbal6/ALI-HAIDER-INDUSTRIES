-- 013_history_everything.sql
-- Adds the rest of what the loggers measure to the history: offline time, failed start
-- attempts, and a daily logger-health summary. Idempotent. Requires 012.

BEGIN;

-- The return columns change, so the 012 versions are replaced.
DROP FUNCTION IF EXISTS public.loom_history(TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT, INTEGER);
DROP FUNCTION IF EXISTS public.loom_history_by_loom(TIMESTAMPTZ, TIMESTAMPTZ, INTEGER);

-- Totals per bucket in [p_from, p_to). Failed start attempts come from the stop log (kept for good),
-- counted in the bucket where the stop began.
CREATE FUNCTION public.loom_history(
    p_from        TIMESTAMPTZ,
    p_to          TIMESTAMPTZ,
    p_bucket      TEXT,
    p_machine_id  TEXT DEFAULT NULL,
    p_line_number INTEGER DEFAULT NULL
)
RETURNS TABLE (bucket_start TIMESTAMPTZ, run_ms BIGINT, stop_ms BIGINT, offline_ms BIGINT, picks BIGINT,
               meters NUMERIC, rpm_run_ms NUMERIC, stops_warp BIGINT, stops_filling BIGINT,
               stops_selvedge BIGINT, stops_other BIGINT, failed_starts BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH prod AS (
        SELECT public.history_bucket(h.hour_start, p_bucket) AS b,
               SUM(h.run_ms) AS run_ms, SUM(h.stop_ms) AS stop_ms, SUM(h.offline_ms) AS offline_ms,
               SUM(h.picks) AS picks, SUM(h.picks / (l.weft_density_picks_per_cm * 100)) AS meters,
               SUM(h.rpm_run_ms) AS rpm_run_ms,
               SUM(h.stops_warp) AS w, SUM(h.stops_filling) AS f, SUM(h.stops_selvedge) AS s, SUM(h.stops_other) AS o
          FROM public.loom_hourly h
          JOIN public.looms l ON l.machine_id = h.machine_id
         WHERE h.hour_start >= p_from AND h.hour_start < p_to
           AND (p_machine_id IS NULL OR h.machine_id = p_machine_id)
           AND (p_line_number IS NULL OR l.line_number = p_line_number)
         GROUP BY 1
    ), starts AS (
        SELECT public.history_bucket(d.downtime_start, p_bucket) AS b, SUM(d.failed_start_attempts) AS n
          FROM public.downtime_logs d
          JOIN public.looms l ON l.machine_id = d.machine_id
         WHERE d.downtime_start >= p_from AND d.downtime_start < p_to
           AND (p_machine_id IS NULL OR d.machine_id = p_machine_id)
           AND (p_line_number IS NULL OR l.line_number = p_line_number)
         GROUP BY 1
    )
    SELECT COALESCE(p.b, s.b),
           COALESCE(p.run_ms, 0)::bigint, COALESCE(p.stop_ms, 0)::bigint, COALESCE(p.offline_ms, 0)::bigint,
           COALESCE(p.picks, 0)::bigint, COALESCE(p.meters, 0), COALESCE(p.rpm_run_ms, 0),
           COALESCE(p.w, 0)::bigint, COALESCE(p.f, 0)::bigint, COALESCE(p.s, 0)::bigint, COALESCE(p.o, 0)::bigint,
           COALESCE(s.n, 0)::bigint
      FROM prod p
      FULL JOIN starts s ON s.b = p.b
     ORDER BY 1;
$$;

-- Totals per loom over [p_from, p_to).
CREATE FUNCTION public.loom_history_by_loom(
    p_from        TIMESTAMPTZ,
    p_to          TIMESTAMPTZ,
    p_line_number INTEGER DEFAULT NULL
)
RETURNS TABLE (machine_id TEXT, run_ms BIGINT, stop_ms BIGINT, offline_ms BIGINT, picks BIGINT, meters NUMERIC,
               rpm_run_ms NUMERIC, stops_warp BIGINT, stops_filling BIGINT, stops_selvedge BIGINT,
               stops_other BIGINT, failed_starts BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH prod AS (
        SELECT h.machine_id AS m,
               SUM(h.run_ms) AS run_ms, SUM(h.stop_ms) AS stop_ms, SUM(h.offline_ms) AS offline_ms,
               SUM(h.picks) AS picks, SUM(h.picks / (l.weft_density_picks_per_cm * 100)) AS meters,
               SUM(h.rpm_run_ms) AS rpm_run_ms,
               SUM(h.stops_warp) AS w, SUM(h.stops_filling) AS f, SUM(h.stops_selvedge) AS s, SUM(h.stops_other) AS o
          FROM public.loom_hourly h
          JOIN public.looms l ON l.machine_id = h.machine_id
         WHERE h.hour_start >= p_from AND h.hour_start < p_to
           AND (p_line_number IS NULL OR l.line_number = p_line_number)
         GROUP BY 1
    ), starts AS (
        SELECT d.machine_id AS m, SUM(d.failed_start_attempts) AS n
          FROM public.downtime_logs d
          JOIN public.looms l ON l.machine_id = d.machine_id
         WHERE d.downtime_start >= p_from AND d.downtime_start < p_to
           AND (p_line_number IS NULL OR l.line_number = p_line_number)
         GROUP BY 1
    )
    SELECT COALESCE(p.m, s.m)::text,
           COALESCE(p.run_ms, 0)::bigint, COALESCE(p.stop_ms, 0)::bigint, COALESCE(p.offline_ms, 0)::bigint,
           COALESCE(p.picks, 0)::bigint, COALESCE(p.meters, 0), COALESCE(p.rpm_run_ms, 0),
           COALESCE(p.w, 0)::bigint, COALESCE(p.f, 0)::bigint, COALESCE(p.s, 0)::bigint, COALESCE(p.o, 0)::bigint,
           COALESCE(s.n, 0)::bigint
      FROM prod p
      FULL JOIN starts s ON s.m = p.m;
$$;

-- Logger health per production day and loom, from the message log (kept 30 days by
-- purge_raw_history by default). bootId goes up by one on every start of the logger.
CREATE OR REPLACE FUNCTION public.logger_health_daily(
    p_from       TIMESTAMPTZ,
    p_to         TIMESTAMPTZ,
    p_machine_id TEXT DEFAULT NULL
)
RETURNS TABLE (day_start TIMESTAMPTZ, machine_id TEXT, messages BIGINT, hours_with_data BIGINT, restarts INTEGER,
               max_backlog INTEGER, clock_synced_pct NUMERIC, firmware TEXT, ip_address TEXT, last_error TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT public.history_bucket(e.received_at, 'day'),
           e.machine_id::text,
           COUNT(*),
           COUNT(DISTINCT date_trunc('hour', e.received_at)),
           COALESCE(MAX(e.boot_id) - MIN(e.boot_id), 0),
           MAX((e.event_data->>'bufferBacklog')::integer) FILTER (WHERE e.event_type = 'HEALTH'),
           ROUND(100.0 * AVG(CASE WHEN e.ts_quality = 'SYNCED' THEN 1 ELSE 0 END), 0),
           (ARRAY_AGG(e.event_data->>'firmwareVersion' ORDER BY e.received_at DESC)
               FILTER (WHERE e.event_type = 'HEALTH'))[1],
           (ARRAY_AGG(e.event_data->>'ipAddress' ORDER BY e.received_at DESC)
               FILTER (WHERE e.event_type = 'HEALTH'))[1],
           (ARRAY_AGG(e.event_data->>'lastError' ORDER BY e.received_at DESC)
               FILTER (WHERE e.event_type = 'HEALTH' AND e.event_data->>'lastError' IS NOT NULL))[1]
      FROM public.loom_events e
     WHERE e.received_at >= p_from AND e.received_at < p_to
       AND (p_machine_id IS NULL OR e.machine_id = p_machine_id)
     GROUP BY 1, 2
     ORDER BY 1 DESC, 2;
$$;

REVOKE ALL ON FUNCTION public.loom_history(TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT, INTEGER),
    public.loom_history_by_loom(TIMESTAMPTZ, TIMESTAMPTZ, INTEGER),
    public.logger_health_daily(TIMESTAMPTZ, TIMESTAMPTZ, TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.loom_history(TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT, INTEGER),
    public.loom_history_by_loom(TIMESTAMPTZ, TIMESTAMPTZ, INTEGER),
    public.logger_health_daily(TIMESTAMPTZ, TIMESTAMPTZ, TEXT)
    TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
