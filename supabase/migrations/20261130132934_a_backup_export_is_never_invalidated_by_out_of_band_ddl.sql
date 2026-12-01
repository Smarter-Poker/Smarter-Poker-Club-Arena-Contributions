-- 20261130132934_a_backup_export_is_never_invalidated_by_out_of_band_ddl.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A BACKUP EXPORT IS NEVER INVALIDATED BY OUT-OF-BAND DDL
--
-- Reliability incidents db5a8a84 (CutoverReadinessAtRisk) and 19214937
-- (EngineCutoverMissed), 2026-11-30.
--
-- THE CAUSE, READ FROM ACTIONS AND THE MIGRATION LEDGER. Backup run
-- 46351540847 (job "refresh") exported production's structure from 04:15:21
-- to 04:28:20 UTC. Its schema evidence compare refused twice ("production's
-- schema evidence moved during the export"), the refresh failed, the
-- certificate for 957b97ef was published failure at 04:28:43, the 03:00
-- readiness check found no certified candidate and the 04:00 cutover shipped
-- nothing. What moved it: migrations applied straight to production through
-- the Supabase MCP during both export attempts (ledger versions are the MCP's
-- apply time): 20261130041730, 20261130042056, 20261130042451, inside
-- 04:15-04:28 UTC, with 20261130041232 and 20261130041358 just before.
--
-- Club Arena's own applier already waits out an export
-- (scripts/ci/backup-export-holds-installs.mjs). Every other path to the
-- database - the MCP, the CLI, psql, the dashboard, World Hub sessions - did
-- not, and nothing told them an export was running.
--
-- THE FIX. backup-engine.yml now holds a SESSION advisory lock
-- (smarter_private.ca_backup_export_lock_key()) from before its first schema
-- capture to after its last, on an idle autocommit connection (no open
-- transaction, no snapshot; production's long-snapshot guard is untouched).
-- A new event trigger refuses any non-temporary DDL from a governed session
-- (fn_ca_break_window_governs: postgres and its members, the MCP and CLI
-- included) while ANOTHER session holds that lock, with a message saying to
-- apply once the export ends (minutes). If the export job dies, its
-- connection closes and the lock is gone: the guard can never be left stuck.
-- GRANT/REVOKE and temporary objects pass, as with the other guards. The
-- shared override reason (ca.break_window_migration_override, a reason, not
-- a switch) still lets an outage through; that export then repeats once.
--
-- @live-proof: (SELECT to_regprocedure('smarter_private.ca_backup_export_lock_key()') IS NOT NULL AND to_regprocedure('smarter_private.fn_ca_backup_export_in_progress()') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = 'ca_backup_export_refuses_ddl' AND evtevent = 'ddl_command_end' AND evtenabled = 'O') AND EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = 'ca_backup_export_refuses_drops' AND evtevent = 'sql_drop' AND evtenabled = 'O') AND smarter_private.fn_ca_backup_export_in_progress() IS NOT NULL)

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION smarter_private.ca_backup_export_lock_key()
 RETURNS bigint
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  -- The one key backup-engine.yml holds while it exports production's
  -- structure (20261130132934). The workflow computes it through this function.
  SELECT hashtextextended('ca-backup-export-reads-production', 0)
$function$;
GRANT EXECUTE ON FUNCTION smarter_private.ca_backup_export_lock_key() TO PUBLIC;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_backup_export_in_progress()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
  -- True while another session holds the export's session advisory lock. A
  -- bigint advisory key appears in pg_locks as classid = high 32 bits,
  -- objid = low 32 bits, objsubid = 1.
  SELECT EXISTS (
    SELECT 1 FROM pg_locks l
     WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
       AND l.pid <> pg_backend_pid()
       AND l.classid::bigint = ((smarter_private.ca_backup_export_lock_key() >> 32) & 4294967295)
       AND l.objid::bigint   = (smarter_private.ca_backup_export_lock_key() & 4294967295))
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_backup_export_in_progress() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_backup_export_in_progress() TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_backup_export_ddl_guard()
 RETURNS event_trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_app      text := '';
  v_what     text;
  v_override text;
BEGIN
  BEGIN
    v_app := coalesce(current_setting('application_name', true), '');
    IF NOT public.fn_ca_break_window_governs(session_user::text, v_app) THEN RETURN; END IF;
    IF TG_EVENT = 'ddl_command_end' AND TG_TAG IN ('GRANT', 'REVOKE') THEN RETURN; END IF;
    IF NOT smarter_private.fn_ca_backup_export_in_progress() THEN RETURN; END IF;

    IF TG_EVENT = 'sql_drop' THEN
      SELECT 'DROP ' || upper(d.object_type) || coalesce(' ' || d.object_identity, '')
        INTO v_what
        FROM pg_catalog.pg_event_trigger_dropped_objects() d
       WHERE NOT d.is_temporary
       LIMIT 1;
    ELSE
      SELECT c.command_tag || coalesce(' ' || c.object_identity, '')
        INTO v_what
        FROM pg_catalog.pg_event_trigger_ddl_commands() c
       WHERE c.schema_name IS DISTINCT FROM 'pg_temp'
         AND coalesce(c.object_identity, '') NOT LIKE 'pg_temp.%'
       LIMIT 1;
    END IF;
    IF v_what IS NULL THEN RETURN; END IF;

    -- The shared outage reason (a reason, never a switch) lets an outage
    -- through; the other guards record it. The export then repeats once.
    v_override := nullif(btrim(coalesce(current_setting('ca.break_window_migration_override', true), '')), '');
    IF current_setting('ca.break_window_override_in_force', true) = txid_current()::text
       OR (v_override IS NOT NULL AND lower(v_override) NOT IN
           ('on', 'off', 'true', 'false', 't', 'f', 'yes', 'no', 'y', 'n', '1', '0')) THEN
      RETURN;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF v_what IS NOT NULL THEN RAISE; END IF;
    RAISE WARNING 'fn_ca_backup_export_ddl_guard could not decide (% %), so it allowed the command', SQLSTATE, SQLERRM;
    RETURN;
  END;

  RAISE EXCEPTION USING
    ERRCODE = '55000',
    MESSAGE = 'migration refused: a Backup export is reading production''s structure right now',
    DETAIL  = format('%s was refused and nothing in this transaction was applied (login role %s, application %s). '
                     'A schema change during the export makes the Backup copy disagree with itself and leaves the next engine cutover without a certificate.',
                     v_what, session_user, coalesce(nullif(v_app, ''), 'none')),
    HINT    = 'Apply it once the export ends (it takes minutes; SELECT smarter_private.fn_ca_backup_export_in_progress() reads false then). '
              'Apply it ONCE, never in a retry loop. club-arena CLAUDE.md, Production DDL policy.';
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_backup_export_ddl_guard() FROM PUBLIC, anon, authenticated;

DROP EVENT TRIGGER IF EXISTS ca_backup_export_refuses_ddl;
CREATE EVENT TRIGGER ca_backup_export_refuses_ddl ON ddl_command_end
  EXECUTE FUNCTION smarter_private.fn_ca_backup_export_ddl_guard();
DROP EVENT TRIGGER IF EXISTS ca_backup_export_refuses_drops;
CREATE EVENT TRIGGER ca_backup_export_refuses_drops ON sql_drop
  EXECUTE FUNCTION smarter_private.fn_ca_backup_export_ddl_guard();

COMMIT;
