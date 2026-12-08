-- 20261208075758_retired_schedule_spawn_guard
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-08 07:57:58 UTC.
--
-- PREVENT CACHED SCHEDULERS FROM SPAWNING RETIRED TOURNAMENT SCHEDULES
-- (2026-12-08).
--
-- Adds a BEFORE INSERT trigger on public.tournament_schedule_spawns that
-- verifies the referenced public.tournament_schedules row is active = true.
-- Even a running engine holding a cached pre-cutover calendar cannot post a
-- retired tournament slot after cutover.
--
-- periodic-work: none added.
--
-- @live-proof: EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.tournament_schedule_spawns'::regclass AND t.tgname = 'trg_ca_block_retired_schedule_spawn' AND NOT t.tgisinternal)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_block_retired_schedule_spawn()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_active boolean;
BEGIN
  SELECT s.active INTO v_active
    FROM public.tournament_schedules s
   WHERE s.id = NEW.schedule_id;
  IF NOT FOUND OR v_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'SCHEDULE_RETIRED: schedule % is inactive and cannot claim new spawns', NEW.schedule_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_block_retired_schedule_spawn() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_ca_block_retired_schedule_spawn ON public.tournament_schedule_spawns;
CREATE TRIGGER trg_ca_block_retired_schedule_spawn
  BEFORE INSERT ON public.tournament_schedule_spawns
  FOR EACH ROW
  EXECUTE FUNCTION smarter_private.fn_ca_block_retired_schedule_spawn();

COMMIT;
