-- 010_trends_maintenance_lines.sql
-- Shed line number per loom, hourly production rollup (trend graphs + running hours),
-- and preventive-maintenance plans / service records.
-- Idempotent. Requires 001 and 006. Apply BEFORE deploying the matching app version.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Shed line (row of looms on the floor)
-- ---------------------------------------------------------------------------
ALTER TABLE public.looms ADD COLUMN IF NOT EXISTS line_number SMALLINT
    CHECK (line_number BETWEEN 1 AND 99);

-- ---------------------------------------------------------------------------
-- 2. Hourly rollup of loom_minute_counters, kept current by a trigger.
--    Deleting old minute rows does NOT reduce it, so minute data can be purged safely.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.loom_hourly (
    machine_id     VARCHAR(50) NOT NULL REFERENCES public.looms(machine_id) ON UPDATE CASCADE ON DELETE CASCADE,
    hour_start     TIMESTAMPTZ NOT NULL,
    run_ms         BIGINT NOT NULL DEFAULT 0,
    stop_ms        BIGINT NOT NULL DEFAULT 0,
    offline_ms     BIGINT NOT NULL DEFAULT 0,
    picks          BIGINT NOT NULL DEFAULT 0,
    rpm_run_ms     NUMERIC NOT NULL DEFAULT 0, -- SUM(rpm * run_ms), for a run-time weighted average
    stops_warp     INTEGER NOT NULL DEFAULT 0,
    stops_filling  INTEGER NOT NULL DEFAULT 0,
    stops_selvedge INTEGER NOT NULL DEFAULT 0,
    stops_other    INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (machine_id, hour_start)
);
CREATE INDEX IF NOT EXISTS loom_hourly_hour_idx ON public.loom_hourly (hour_start);

CREATE OR REPLACE FUNCTION public.loom_hourly_apply()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    -- Logger re-sends overwrite the same minute: take the old values out first.
    IF TG_OP = 'UPDATE' THEN
        UPDATE public.loom_hourly SET
            run_ms         = run_ms - OLD.run_ms,
            stop_ms        = stop_ms - OLD.stop_ms,
            offline_ms     = offline_ms - OLD.offline_ms,
            picks          = picks - OLD.picks_delta,
            rpm_run_ms     = rpm_run_ms - COALESCE(OLD.rpm_avg_running, 0) * OLD.run_ms,
            stops_warp     = stops_warp - OLD.stops_warp,
            stops_filling  = stops_filling - OLD.stops_filling,
            stops_selvedge = stops_selvedge - OLD.stops_selvedge,
            stops_other    = stops_other - OLD.stops_other
        WHERE machine_id = OLD.machine_id
          AND hour_start = date_trunc('hour', OLD.window_start);
    END IF;

    INSERT INTO public.loom_hourly AS h (machine_id, hour_start, run_ms, stop_ms, offline_ms, picks, rpm_run_ms,
                                         stops_warp, stops_filling, stops_selvedge, stops_other)
    VALUES (NEW.machine_id, date_trunc('hour', NEW.window_start), NEW.run_ms, NEW.stop_ms, NEW.offline_ms,
            NEW.picks_delta, COALESCE(NEW.rpm_avg_running, 0) * NEW.run_ms,
            NEW.stops_warp, NEW.stops_filling, NEW.stops_selvedge, NEW.stops_other)
    ON CONFLICT (machine_id, hour_start) DO UPDATE SET
        run_ms         = h.run_ms + EXCLUDED.run_ms,
        stop_ms        = h.stop_ms + EXCLUDED.stop_ms,
        offline_ms     = h.offline_ms + EXCLUDED.offline_ms,
        picks          = h.picks + EXCLUDED.picks,
        rpm_run_ms     = h.rpm_run_ms + EXCLUDED.rpm_run_ms,
        stops_warp     = h.stops_warp + EXCLUDED.stops_warp,
        stops_filling  = h.stops_filling + EXCLUDED.stops_filling,
        stops_selvedge = h.stops_selvedge + EXCLUDED.stops_selvedge,
        stops_other    = h.stops_other + EXCLUDED.stops_other;
    RETURN NULL;
END;
$$;

-- Block counter writes until COMMIT so no minute is missed or counted twice by the backfill.
LOCK TABLE public.loom_minute_counters IN SHARE ROW EXCLUSIVE MODE;

DROP TRIGGER IF EXISTS loom_minute_counters_hourly ON public.loom_minute_counters;
-- Column list on purpose: a machine_id change cascades to loom_hourly by itself and must not be counted again.
CREATE TRIGGER loom_minute_counters_hourly
    AFTER INSERT OR UPDATE OF window_start, picks_delta, run_ms, stop_ms, offline_ms,
        stops_warp, stops_filling, stops_selvedge, stops_other, rpm_avg_running
    ON public.loom_minute_counters
    FOR EACH ROW EXECUTE FUNCTION public.loom_hourly_apply();

-- Backfill existing minutes on the first run only (the trigger owns the table afterwards).
INSERT INTO public.loom_hourly (machine_id, hour_start, run_ms, stop_ms, offline_ms, picks, rpm_run_ms,
                                stops_warp, stops_filling, stops_selvedge, stops_other)
SELECT machine_id, date_trunc('hour', window_start), SUM(run_ms), SUM(stop_ms), SUM(offline_ms), SUM(picks_delta),
       SUM(COALESCE(rpm_avg_running, 0) * run_ms),
       SUM(stops_warp), SUM(stops_filling), SUM(stops_selvedge), SUM(stops_other)
FROM public.loom_minute_counters
WHERE NOT EXISTS (SELECT 1 FROM public.loom_hourly)
GROUP BY 1, 2;

-- ---------------------------------------------------------------------------
-- 3. Trend query. 'day' = production day, 08:00 to 08:00 PKT (03:00 UTC), i.e. Shift A + Shift B.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.loom_trend(
    p_from        TIMESTAMPTZ,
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
    SELECT CASE WHEN p_bucket = 'day'
                THEN (date_trunc('day', (h.hour_start AT TIME ZONE 'UTC') - INTERVAL '3 hours')
                      + INTERVAL '3 hours') AT TIME ZONE 'UTC'
                ELSE h.hour_start END,
           SUM(h.run_ms)::bigint, SUM(h.stop_ms)::bigint, SUM(h.picks)::bigint,
           SUM(h.picks / (l.weft_density_picks_per_cm * 100)),
           SUM(h.rpm_run_ms),
           SUM(h.stops_warp)::bigint, SUM(h.stops_filling)::bigint,
           SUM(h.stops_selvedge)::bigint, SUM(h.stops_other)::bigint
      FROM public.loom_hourly h
      JOIN public.looms l ON l.machine_id = h.machine_id
     WHERE h.hour_start >= p_from
       AND (p_machine_id IS NULL OR h.machine_id = p_machine_id)
       AND (p_line_number IS NULL OR l.line_number = p_line_number)
     GROUP BY 1
     ORDER BY 1;
$$;

-- ---------------------------------------------------------------------------
-- 4. Maintenance plans (what is due, and when) and service records (what was done)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.maintenance_plans (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    machine_id         VARCHAR(50) NOT NULL REFERENCES public.looms(machine_id) ON UPDATE CASCADE ON DELETE CASCADE,
    task_name          TEXT NOT NULL CHECK (char_length(task_name) BETWEEN 1 AND 80),
    interval_run_hours INTEGER CHECK (interval_run_hours > 0),
    interval_days      INTEGER CHECK (interval_days > 0),
    last_done_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- hours already run since the last service that the logger did not see
    carry_over_hours   NUMERIC(9, 1) NOT NULL DEFAULT 0 CHECK (carry_over_hours >= 0),
    active             BOOLEAN NOT NULL DEFAULT true,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (interval_run_hours IS NOT NULL OR interval_days IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS maintenance_plans_machine_task_idx
    ON public.maintenance_plans (machine_id, lower(task_name));

CREATE TABLE IF NOT EXISTS public.maintenance_records (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    machine_id VARCHAR(50) NOT NULL REFERENCES public.looms(machine_id) ON UPDATE CASCADE ON DELETE CASCADE,
    plan_id    UUID REFERENCES public.maintenance_plans(id) ON DELETE SET NULL, -- NULL = unplanned repair
    task_name  TEXT NOT NULL,
    done_at    TIMESTAMPTZ NOT NULL,
    done_by    TEXT NOT NULL,
    notes      TEXT,
    run_hours  NUMERIC(9, 1), -- running hours since the previous service
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS maintenance_records_machine_done_idx
    ON public.maintenance_records (machine_id, done_at DESC);
CREATE INDEX IF NOT EXISTS maintenance_records_done_idx ON public.maintenance_records (done_at DESC);
CREATE INDEX IF NOT EXISTS maintenance_records_plan_idx ON public.maintenance_records (plan_id);

-- Running hours are counted in whole hours that start after the service.
CREATE OR REPLACE FUNCTION public.maintenance_status(p_machine_id TEXT DEFAULT NULL)
RETURNS TABLE (id UUID, machine_id TEXT, task_name TEXT, interval_run_hours INTEGER, interval_days INTEGER,
               last_done_at TIMESTAMPTZ, run_hours NUMERIC)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT p.id, p.machine_id::text, p.task_name, p.interval_run_hours, p.interval_days, p.last_done_at,
           p.carry_over_hours + COALESCE((SELECT SUM(h.run_ms) FROM public.loom_hourly h
                                           WHERE h.machine_id = p.machine_id
                                             AND h.hour_start >= p.last_done_at), 0) / 3600000.0
      FROM public.maintenance_plans p
     WHERE p.active AND (p_machine_id IS NULL OR p.machine_id = p_machine_id);
$$;

-- Creates the task on each loom. Where it already exists only the interval changes, so the
-- last-service date is never lost; a removed task starts again from the values given.
CREATE OR REPLACE FUNCTION public.save_maintenance_plan(
    p_machine_ids        TEXT[],
    p_task_name          TEXT,
    p_interval_run_hours INTEGER,
    p_interval_days      INTEGER,
    p_last_done_at       TIMESTAMPTZ,
    p_carry_over_hours   NUMERIC
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_rows INTEGER;
BEGIN
    INSERT INTO public.maintenance_plans AS p
        (machine_id, task_name, interval_run_hours, interval_days, last_done_at, carry_over_hours)
    SELECT l.machine_id, p_task_name, p_interval_run_hours, p_interval_days, p_last_done_at, p_carry_over_hours
      FROM public.looms l WHERE l.machine_id = ANY (p_machine_ids)
    ON CONFLICT (machine_id, lower(task_name)) DO UPDATE SET
        interval_run_hours = EXCLUDED.interval_run_hours,
        interval_days      = EXCLUDED.interval_days,
        last_done_at       = CASE WHEN p.active THEN p.last_done_at ELSE EXCLUDED.last_done_at END,
        carry_over_hours   = CASE WHEN p.active THEN p.carry_over_hours ELSE EXCLUDED.carry_over_hours END,
        active             = true;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RETURN v_rows;
END;
$$;

-- Writes the service record and restarts the plan in one transaction.
-- Returns the machine id, or NULL when the plan does not exist.
CREATE OR REPLACE FUNCTION public.complete_maintenance(
    p_plan_id UUID,
    p_done_by TEXT,
    p_notes   TEXT,
    p_done_at TIMESTAMPTZ
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_plan  public.maintenance_plans%ROWTYPE;
    v_hours NUMERIC;
BEGIN
    SELECT * INTO v_plan FROM public.maintenance_plans WHERE id = p_plan_id AND active FOR UPDATE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    IF p_done_at < v_plan.last_done_at THEN
        RAISE EXCEPTION 'service date is before the previous service';
    END IF;

    SELECT v_plan.carry_over_hours + COALESCE(SUM(run_ms), 0) / 3600000.0 INTO v_hours
      FROM public.loom_hourly
     WHERE machine_id = v_plan.machine_id AND hour_start >= v_plan.last_done_at AND hour_start < p_done_at;

    INSERT INTO public.maintenance_records (machine_id, plan_id, task_name, done_at, done_by, notes, run_hours)
    VALUES (v_plan.machine_id, v_plan.id, v_plan.task_name, p_done_at, p_done_by, p_notes, ROUND(v_hours, 1));

    UPDATE public.maintenance_plans SET last_done_at = p_done_at, carry_over_hours = 0 WHERE id = v_plan.id;
    RETURN v_plan.machine_id;
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Access: only the app server (service_role) reads or writes these.
-- ---------------------------------------------------------------------------
ALTER TABLE public.loom_hourly ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.maintenance_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.maintenance_records ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.loom_hourly, public.maintenance_plans, public.maintenance_records
    FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.loom_hourly, public.maintenance_plans, public.maintenance_records
    TO service_role;

REVOKE ALL ON FUNCTION public.loom_hourly_apply(),
    public.loom_trend(TIMESTAMPTZ, TEXT, TEXT, INTEGER),
    public.maintenance_status(TEXT),
    public.save_maintenance_plan(TEXT[], TEXT, INTEGER, INTEGER, TIMESTAMPTZ, NUMERIC),
    public.complete_maintenance(UUID, TEXT, TEXT, TIMESTAMPTZ)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
    public.loom_trend(TIMESTAMPTZ, TEXT, TEXT, INTEGER),
    public.maintenance_status(TEXT),
    public.save_maintenance_plan(TEXT[], TEXT, INTEGER, INTEGER, TIMESTAMPTZ, NUMERIC),
    public.complete_maintenance(UUID, TEXT, TEXT, TIMESTAMPTZ)
    TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
