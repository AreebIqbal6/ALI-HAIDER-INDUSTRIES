-- 011_loom_rename.sql
-- Lets a loom's serial number (looms.machine_id) be changed after it has data:
--   1. every foreign key to looms(machine_id) follows the change;
--   2. the old serial is remembered, so a logger that still sends it keeps being accepted
--      (its firmware deletes messages the server rejects).
-- Idempotent. Requires 001. Run after 010.

BEGIN;

ALTER TABLE public.looms ADD COLUMN IF NOT EXISTS previous_machine_ids TEXT[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION public.looms_remember_machine_id()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.machine_id IS DISTINCT FROM OLD.machine_id THEN
        NEW.previous_machine_ids :=
            array_append(array_remove(OLD.previous_machine_ids, OLD.machine_id::text), OLD.machine_id::text);
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS looms_remember_machine_id ON public.looms;
CREATE TRIGGER looms_remember_machine_id
    BEFORE UPDATE OF machine_id ON public.looms
    FOR EACH ROW EXECUTE FUNCTION public.looms_remember_machine_id();

-- Recreate each foreign key to looms(machine_id) that does not cascade updates yet.
DO $$
DECLARE
    fk RECORD;
BEGIN
    FOR fk IN
        SELECT c.conname, c.conrelid::regclass AS tbl, pg_get_constraintdef(c.oid) AS def
          FROM pg_constraint c
          JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = ANY (c.confkey)
         WHERE c.contype = 'f'
           AND c.confrelid = 'public.looms'::regclass
           AND a.attname = 'machine_id'
           AND c.confupdtype <> 'c'
    LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.tbl, fk.conname);
        EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s ON UPDATE CASCADE', fk.tbl, fk.conname, fk.def);
    END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
