-- 20261202233707_a_manual_session_never_locks_smarter_private.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A MANUAL SESSION NEVER LOCKS SMARTER_PRIVATE
-- (2026-12-02, incidents 77e30480, 84a55549, 153d749a, 816b36a9).
--
-- WHY IT BROKE. Since 20261119053515 a direct postgres session that is not
-- the migration applier is refused table, index, trigger, policy and rule DDL
-- on a live table BEFORE the command asks for its lock
-- (ca_live_tables_refuse_manual_ddl, ddl_command_start), with a
-- ddl_command_end backstop on the locks actually held. Both read
-- smarter_private.ca_live_tables, a list of 31 relation names, and both only
-- ever look in schema public.
--
-- At 22:40:25 UTC on 2026-12-02 a direct session probed a migration draft:
--   DROP TRIGGER IF EXISTS ... ON smarter_private.hand_submission_dispositions;
--   CREATE TRIGGER ... ON smarter_private.hand_submission_dispositions ...;
-- and then ran a 35 s query in the same transaction. The guard said nothing:
-- the table is not in public. fn_f06_retain_hand_continuation reads it on
-- every hand save, 323 saves queued for 38 s, 63 table engines fenced
-- themselves and three events (572 players) dealt nothing for twenty minutes.
--
-- smarter_private is where the engine keeps its hand, permit and custody
-- tables: f06_hand_permits, hand_submissions, hand_continuations,
-- hand_submission_disposals, hand_submission_dispositions and some forty more
-- are read or written by every hand. A longer list of names would be the same
-- defect one table later, so the schema itself is live:
--
--   1. smarter_private.ca_live_schemas names a schema in which EVERY relation
--      is live. It holds smarter_private.
--   2. fn_ca_live_tables_named also returns each existing relation of a live
--      schema that the statement names with its schema. A function named in
--      EXECUTE FUNCTION is not a relation and is not counted; a table the
--      statement is only now creating does not exist yet and is not counted.
--   3. fn_ca_live_table_noop_add_columns refuses ADD COLUMN IF NOT EXISTS of
--      an existing column there too, before its lock, for the applier as
--      well.
--   4. The ddl_command_end backstop refuses a session left holding a
--      writer-blocking lock on a table of a live schema, whatever its text
--      spelled. The table a CREATE TABLE has just created is the one
--      exception: nobody can be waiting on it.
--
-- Unchanged: who is judged (login role postgres), who is exempt (the bound
-- migration applier, CREATE/DROP INDEX CONCURRENTLY), the command tags, the
-- 31 public tables and every refusal text for them. In the three weeks the
-- DDL log has existed, every table, index and trigger command in
-- smarter_private came from apply-recorded-migration; nothing that runs today
-- is refused by this.
--
-- Native proof: scripts/ci/test-live-guards-reach-smarter-private-postgres.py.
-- Law: tests/a-manual-session-never-locks-smarter-private.law.test.ts.
-- Write-up: docs/changelog/2026-12-02-a-probe-locked-the-hand-save-and-three-events-froze.md.
--
-- @replaces-md5: smarter_private.fn_ca_live_tables_named(text, text)=4630c764e3cbd2da20b4b87db4d5d616
-- @replaces-md5: smarter_private.fn_ca_live_table_noop_add_columns(text)=ea1f5078960c28ec5f356275e788fc97
-- @replaces-md5: smarter_private.fn_ca_live_tables_refuse_manual_ddl_held()=3f2250c66461cd1fe4cd373783765e47
-- @live-proof: EXISTS (SELECT 1 FROM smarter_private.ca_live_schemas WHERE nspname = 'smarter_private') AND smarter_private.fn_ca_live_tables_named('DROP TRIGGER x ON smarter_private.hand_submission_dispositions') = ARRAY['smarter_private.hand_submission_dispositions'] AND smarter_private.fn_ca_live_tables_named('ALTER TABLE tables ADD x int') = ARRAY['public.tables'] AND (SELECT count(*) FROM pg_event_trigger WHERE evtname LIKE 'ca_live_tables_refuse_manual_ddl%' AND evtenabled = 'O') = 2

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE smarter_private.ca_live_schemas (
  nspname text PRIMARY KEY CHECK (nspname ~ '^[a-z_][a-z0-9_]*$'),
  why     text NOT NULL
);
COMMENT ON TABLE smarter_private.ca_live_schemas IS
  'Schemas in which every relation is live: a postgres session that is not the migration applier may not run table, index, trigger, policy or rule DDL on any relation in them (ca_live_tables_refuse_manual_ddl). Public is judged table by table in ca_live_tables.';
ALTER TABLE smarter_private.ca_live_schemas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.ca_live_schemas FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO smarter_private.ca_live_schemas (nspname, why) VALUES
  ('smarter_private',
   'the engine''s hand, permit and custody tables: every hand save reads them. 2026-12-02 22:40 UTC: a probe''s DROP TRIGGER on hand_submission_dispositions held every hand save for 38 s and froze three events');

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_live_tables_named(p_query text, p_prefix text DEFAULT NULL)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_code text := smarter_private.fn_ca_ddl_code(p_query, true);
  v_lead text := CASE WHEN p_prefix IS NULL THEN '(^|[^a-z0-9_\$."])'
                      ELSE '(^|[^a-z0-9_\$."])(' || p_prefix || ')[[:space:]]*' END;
  v_out  text[] := '{}';
  v_m    text[];
  v_rel  text;
  r      record;
BEGIN
  FOR r IN SELECT h.relname FROM smarter_private.ca_live_tables h ORDER BY h.relname LOOP
    IF v_code ~* (v_lead || '("?public"?[[:space:]]*\.[[:space:]]*)?"?' || r.relname || '"?([^a-z0-9_\$]|\Z)') THEN
      v_out := v_out || ('public.' || r.relname);
    END IF;
  END LOOP;
  -- A live schema: every relation that exists in it, named with its schema.
  -- to_regclass answers for tables, indexes, views and sequences only, so a
  -- function named in EXECUTE FUNCTION is never mistaken for a relation.
  FOR r IN SELECT s.nspname FROM smarter_private.ca_live_schemas s ORDER BY s.nspname LOOP
    FOR v_m IN
      SELECT regexp_matches(v_code,
        v_lead || '"?' || r.nspname || '"?[[:space:]]*\.[[:space:]]*"?([a-z_][a-z0-9_\$]*)"?', 'gi')
    LOOP
      v_rel := lower(v_m[cardinality(v_m)]);
      IF to_regclass(format('%I.%I', r.nspname, v_rel)) IS NOT NULL
         AND NOT (format('%s.%s', r.nspname, v_rel) = ANY (v_out)) THEN
        v_out := v_out || format('%s.%s', r.nspname, v_rel);
      END IF;
    END LOOP;
  END LOOP;
  RETURN v_out;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_live_tables_named(text, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_live_table_noop_add_columns(p_query text)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_out  text[] := '{}';
  v_stmt text;
  v_rel  text[];
  v_nsp  text;
  v_tbl  text;
  v_oid  oid;
  v_col  text[];
BEGIN
  FOREACH v_stmt IN ARRAY string_to_array(smarter_private.fn_ca_ddl_code(p_query, false), ';') LOOP
    v_rel := regexp_match(v_stmt,
      '^[[:space:]]*alter[[:space:]]+table[[:space:]]+(if[[:space:]]+exists[[:space:]]+)?(only[[:space:]]+)?'
      || '(("?[a-z_][a-z0-9_\$]*"?)[[:space:]]*\.[[:space:]]*)?("?[a-z_][a-z0-9_\$]*"?)[[:space:]]', 'i');
    CONTINUE WHEN v_rel IS NULL;
    v_nsp := lower(btrim(coalesce(v_rel[4], 'public'), '"'));
    v_tbl := lower(btrim(v_rel[5], '"'));
    IF v_nsp = 'public' THEN
      CONTINUE WHEN NOT EXISTS (SELECT 1 FROM smarter_private.ca_live_tables h WHERE h.relname = v_tbl);
    ELSE
      CONTINUE WHEN NOT EXISTS (SELECT 1 FROM smarter_private.ca_live_schemas s WHERE s.nspname = v_nsp);
    END IF;
    v_oid := to_regclass(format('%I.%I', v_nsp, v_tbl));
    CONTINUE WHEN v_oid IS NULL;
    FOR v_col IN
      SELECT regexp_matches(v_stmt,
        'add[[:space:]]+(column[[:space:]]+)?if[[:space:]]+not[[:space:]]+exists[[:space:]]+("?[a-z_][a-z0-9_\$]*"?)', 'gi')
    LOOP
      IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
                  WHERE a.attrelid = v_oid AND a.attnum > 0 AND NOT a.attisdropped
                    AND a.attname = lower(btrim(v_col[2], '"'))) THEN
        v_out := v_out || format('%s.%s.%s', v_nsp, v_tbl, lower(btrim(v_col[2], '"')));
      END IF;
    END LOOP;
  END LOOP;
  RETURN v_out;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_live_table_noop_add_columns(text) FROM PUBLIC, anon, authenticated, service_role;

-- ddl_command_end: the backstop on the locks this session actually holds.
-- @probe-exempt: smarter_private.fn_ca_live_tables_refuse_manual_ddl_held event trigger function, never called directly; it fires on this file's own CREATE TABLE and CREATE FUNCTION commands and is proved natively by scripts/ci/test-live-guards-reach-smarter-private-postgres.py
CREATE OR REPLACE FUNCTION smarter_private.fn_ca_live_tables_refuse_manual_ddl_held()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_app     text := coalesce(nullif(current_setting('application_name', true), ''), 'none');
  v_claimed boolean := false;
  v_held    text;
BEGIN
  IF TG_TAG NOT IN ('ALTER TABLE', 'CREATE TABLE', 'DROP TABLE', 'CREATE INDEX', 'DROP INDEX', 'ALTER INDEX',
                    'REINDEX', 'CREATE TRIGGER', 'DROP TRIGGER', 'ALTER TRIGGER', 'CREATE POLICY',
                    'ALTER POLICY', 'DROP POLICY', 'CREATE RULE', 'DROP RULE') THEN
    RETURN;
  END IF;
  IF session_user::text <> 'postgres' THEN
    RETURN;
  END IF;
  BEGIN
    v_claimed := coalesce(smarter_private.fn_ca_migration_applier_claimed(), false);
  EXCEPTION WHEN OTHERS THEN
    v_claimed := false;
  END;
  IF v_claimed THEN
    RETURN;
  END IF;
  SELECT string_agg(DISTINCT format('%s on public.%s', l.mode, c.relname), ', ')
    INTO v_held
    FROM pg_catalog.pg_locks l
    JOIN pg_catalog.pg_class c ON c.oid = l.relation
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    JOIN smarter_private.ca_live_tables h ON h.relname = c.relname
   WHERE l.locktype = 'relation'
     AND l.pid = pg_catalog.pg_backend_pid()
     AND l.granted
     AND l.mode IN ('ShareLock', 'ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock');
  IF v_held IS NULL THEN
    -- A live schema: any of its tables, except the one this very CREATE
    -- TABLE has just created (nobody can be waiting on it).
    SELECT string_agg(DISTINCT format('%s on %s.%s', l.mode, n.nspname, c.relname), ', ')
      INTO v_held
      FROM pg_catalog.pg_locks l
      JOIN pg_catalog.pg_class c ON c.oid = l.relation
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN smarter_private.ca_live_schemas s ON s.nspname = n.nspname
     WHERE l.locktype = 'relation'
       AND l.pid = pg_catalog.pg_backend_pid()
       AND l.granted
       AND c.relkind IN ('r', 'p')
       AND c.relpersistence = 'p'
       AND l.mode IN ('ShareLock', 'ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock')
       AND NOT (TG_TAG = 'CREATE TABLE'
                AND c.oid IN (SELECT d.objid
                                FROM pg_catalog.pg_event_trigger_ddl_commands() d
                               WHERE d.classid = 'pg_catalog.pg_class'::regclass));
  END IF;
  IF v_held IS NOT NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = format('live-table DDL refused: %s left this session holding %s and this session is not the migration applier', TG_TAG, v_held),
      DETAIL  = format('Login role %s, application %s. Rolled back; nothing in this transaction was applied.', session_user, v_app),
      HINT    = 'Merge the change as a migration: it installs through apply-merged-migration.yml, or in the daily 04:00 America/Chicago window when it locks a live table. club-arena CLAUDE.md, Production DDL policy.';
  END IF;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_live_tables_refuse_manual_ddl_held() FROM PUBLIC, anon, authenticated, service_role;

-- What the two readers now answer, proved before COMMIT on names this file
-- itself created (so it holds on a schema-only rehearsal copy too).
-- @probe-for: smarter_private.fn_ca_live_tables_named
-- @probe-for: smarter_private.fn_ca_live_table_noop_add_columns
DO $probe$
DECLARE
  v text;
BEGIN
  v := smarter_private.fn_ca_live_tables_named(
         'DROP TRIGGER x ON smarter_private.ca_live_schemas; CREATE TRIGGER x AFTER INSERT ON "smarter_private" . "ca_live_schemas" FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_ca_ddl_code()')::text;
  IF v <> '{smarter_private.ca_live_schemas}' THEN
    RAISE EXCEPTION 'a relation of a live schema must be named once, and a function never: %', v USING ERRCODE = '55000';
  END IF;
  v := smarter_private.fn_ca_live_tables_named(
         E'-- smarter_private.ca_live_schemas\nCREATE TRIGGER x AFTER INSERT ON public.zz_never_live FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_ca_ddl_code(); ALTER TABLE smarter_private.zz_not_created_yet ADD y int; ALTER TABLE not_smarter_private.ca_live_schemas ADD y int')::text;
  IF v <> '{}' THEN
    RAISE EXCEPTION 'a comment, a function, a missing relation and another schema name nothing: %', v USING ERRCODE = '55000';
  END IF;
  v := smarter_private.fn_ca_live_tables_named(
         'CREATE TABLE b (s text REFERENCES smarter_private.ca_live_schemas(nspname)); CREATE TABLE smarter_private.ca_live_schemas_copy (n text)',
         'references|partition[[:space:]]+of|inherits[[:space:]]*\(')::text;
  IF v <> '{smarter_private.ca_live_schemas}' THEN
    RAISE EXCEPTION 'CREATE TABLE names a live-schema relation only through REFERENCES: %', v USING ERRCODE = '55000';
  END IF;
  v := smarter_private.fn_ca_live_table_noop_add_columns(
         'ALTER TABLE smarter_private.ca_live_schemas ADD COLUMN IF NOT EXISTS why text, ADD COLUMN IF NOT EXISTS brand_new int; ALTER TABLE zz_never_live ADD COLUMN IF NOT EXISTS why text')::text;
  IF v <> '{smarter_private.ca_live_schemas.why}' THEN
    RAISE EXCEPTION 'a no-op clause on a live-schema table must be found: %', v USING ERRCODE = '55000';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
