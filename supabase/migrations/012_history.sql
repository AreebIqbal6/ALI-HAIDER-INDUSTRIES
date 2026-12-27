-- 012_history.sql
-- Production history for any date range: totals per hour, shift or production day, per loom,
-- plus a clean-up for raw data that the history no longer needs.
-- Idempotent. Requires 010 (loom_hourly).

BEGIN;

-- Shift A 08:00-20:00 PKT and Shift B 20:00-08:00 PKT start at 03:00 and 15:00 UTC.
-- A production day runs 08:00-08:00 PKT. Both fall on whole hours, like loom_hourly.
CREATE OR REPLACE FUNCTION public.history_bucket(p_hour TIMESTAMPTZ, p_bucket TEXT)
RETURNS TIMESTAMPTZ
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT CASE p_bucket
        WHEN 'day'   THEN to_timestamp(floor((extract(epoch FROM p_hour) - 10800) / 86400) * 86400 + 10800)
        WHEN 'shift' THEN to_timestamp(floor((extract(epoch FROM p_hour) - 10800) / 43200) * 43200 + 10800)
        ELSE date_trunc('hour', p_hour)
    END;
$$;

-- Totals per bucket in [p_from, p_to), for all looms, one line or one loom.
CREATE OR REPLACE FUNCTION public.loom_history(
    p_from        TIMESTAMPTZ,
    p_to          TIMESTAMPTZ,
    p_bucket      TEXT,
    p_machine_id  TEXT DEFAULT NULL,
    p_line_number INTEGER DEFAULT NULL
)
RETURNS TABLE (bucket_start TIMESTAMPTZ, run_ms BIGINT, stop_ms BIGINT, picks BIGINT, meters NUMERIC,
               rpm_run_ms NUMERIC, stops_warp BIGINT, stops_filling BIGINT, stops_selvedge BIGINT, stops_other BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT public.history_bucket(h.hour_start, p_bucket),
           SUM(h.run_ms)::bigint, SUM(h.stop_ms)::bigint, SUM(h.picks)::bigint,
           SUM(h.picks / (l.weft_density_picks_per_cm * 100)),
           SUM(h.rpm_run_ms),
           SUM(h.stops_warp)::bigint, SUM(h.stops_filling)::bigint,
           SUM(h.stops_selvedge)::bigint, SUM(h.stops_other)::bigint
      FROM public.loom_hourly h
      JOIN public.looms l ON l.machine_id = h.machine_id
     WHERE h.hour_start >= p_from AND h.hour_start < p_to
       AND (p_machine_id IS NULL OR h.machine_id = p_machine_id)
       AND (p_line_number IS NULL OR l.line_number = p_line_number)
     GROUP BY 1
     ORDER BY 1;
$$;

-- Totals per loom over [p_from, p_to).
CREATE OR REPLACE FUNCTION public.loom_history_by_loom(
    p_from        TIMESTAMPTZ,
    p_to          TIMESTAMPTZ,
    p_line_number INTEGER DEFAULT NULL
)
RETURNS TABLE (machine_id TEXT, run_ms BIGINT, stop_ms BIGINT, picks BIGINT, meters NUMERIC, rpm_run_ms NUMERIC,
               stops_warp BIGINT, stops_filling BIGINT, stops_selvedge BIGINT, stops_other BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT h.machine_id::text,
           SUM(h.run_ms)::bigint, SUM(h.stop_ms)::bigint, SUM(h.picks)::bigint,
           SUM(h.picks / (l.weft_density_picks_per_cm * 100)),
           SUM(h.rpm_run_ms),
           SUM(h.stops_warp)::bigint, SUM(h.stops_filling)::bigint,
           SUM(h.stops_selvedge)::bigint, SUM(h.stops_other)::bigint
      FROM public.loom_hourly h
      JOIN public.looms l ON l.machine_id = h.machine_id
     WHERE h.hour_start >= p_from AND h.hour_start < p_to
       AND (p_line_number IS NULL OR l.line_number = p_line_number)
     GROUP BY h.machine_id;
$$;

-- History lives in loom_hourly, downtime_logs and maintenance_records, which are kept for good.
-- The raw per-message log and per-minute counters grow quickly (about 3 messages per loom per
-- minute) and are only needed for a short while. Deleting minute counters does not change
-- loom_hourly. Returns the number of rows removed from each table.
CREATE OR REPLACE FUNCTION public.purge_raw_history(p_event_days INTEGER DEFAULT 30, p_minute_days INTEGER DEFAULT 120)
RETURNS TABLE (table_name TEXT, rows_deleted BIGINT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_rows BIGINT;
BEGIN
    IF p_event_days < 7 OR p_minute_days < 30 THEN
        RAISE EXCEPTION 'keep at least 7 days of events and 30 days of minute counters';
    END IF;
    DELETE FROM public.loom_events WHERE received_at < NOW() - make_interval(days => p_event_days);
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    table_name := 'loom_events'; rows_deleted := v_rows; RETURN NEXT;
    DELETE FROM public.loom_minute_counters WHERE window_start < NOW() - make_interval(days => p_minute_days);
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    table_name := 'loom_minute_counters'; rows_deleted := v_rows; RETURN NEXT;
END;
$$;

CREATE INDEX IF NOT EXISTS downtime_logs_start_idx ON public.downtime_logs (downtime_start DESC);
CREATE INDEX IF NOT EXISTS loom_events_received_idx ON public.loom_events (received_at);

REVOKE ALL ON FUNCTION public.loom_history(TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT, INTEGER),
    public.loom_history_by_loom(TIMESTAMPTZ, TIMESTAMPTZ, INTEGER),
    public.purge_raw_history(INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.loom_history(TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT, INTEGER),
    public.loom_history_by_loom(TIMESTAMPTZ, TIMESTAMPTZ, INTEGER),
    public.purge_raw_history(INTEGER, INTEGER)
    TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
