-- 20261202231735_the_writer_lock_sentinel_guards_every_schema_and_ends_an_idl.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE WRITER LOCK SENTINEL GUARDS EVERY SCHEMA AND ENDS AN IDLE HOLDER
-- (2026-12-02, incidents 77e30480, 84a55549, 153d749a, 816b36a9).
--
-- WHY IT BROKE. At 22:40:25 UTC a direct postgres session (Supavisor, pid
-- 2409568) probed an unmerged migration draft against production inside one
-- transaction: CREATE OR REPLACE of two functions, then
--   DROP TRIGGER IF EXISTS trg_hand_submission_disposition_close_unreachable
--     ON smarter_private.hand_submission_dispositions;
--   CREATE TRIGGER ... ON smarter_private.hand_submission_dispositions ...;
-- and then a 35 s verification query (fn_sp_daily_metrics_compute) with the
-- ACCESS EXCLUSIVE lock still held. fn_f06_retain_hand_continuation reads
-- that table on every hand save, so 323 saves queued behind the lock until
-- the probe rolled back at 22:41:05. PostgREST cancelled them at its 8 s
-- statement timeout, every retry of every table lost its reply
-- (DatabaseWriteRetriesExhausted), 63 table engines fenced themselves in one
-- burst (ClubArenaEngineKillStorm) and three events dealt nothing for twenty
-- minutes (PokerTablesFrozen, TableStoppedDealing).
--
-- fn_ca_writer_lock_sentinel exists to end exactly this within 15 s (DDL
-- policy rule 9, 20261022030326). It did nothing: its candidate read was
-- `n.nspname = 'public'`, and the hand save's tables live in
-- smarter_private. It has a second hole the 2026-09-08 outage already
-- showed: it only ever sends pg_cancel_backend, which a holder that is idle
-- in transaction (a probe whose client hung) ignores, so such a holder was
-- "cancelled" every five seconds and kept its lock.
--
-- THE FIX, at the guard that was supposed to hold:
--   1. every schema this project owns is guarded (the schema's owner is a
--      role postgres is a member of: public, smarter_private, ca_archive,
--      ops and whatever is created next), never a list of names. Supabase's
--      own schemas (auth, storage, realtime, cron, vault, pg_catalog) are
--      owned by supabase_admin and stay untouched;
--   2. a holder that is idle in transaction is terminated, because a cancel
--      cannot reach it; an active one is still cancelled, which aborts its
--      transaction and releases the lock;
--   3. the record and the alert name which of the two was sent.
-- Nothing else changes: the same four writer-blocking modes, the same
-- 15 s ceiling and 5 s job (ca-writer-lock-sentinel-5s is not rescheduled),
-- the same exemptions (authenticator, non-client backends, itself), and a
-- session that blocks nobody is still left alone.
--
-- The engine half (a table whose sequence-zero save is unanswered is fenced
-- at once; a successor drain held only by parked tables is rebuilt) ships in
-- the engine release; see
-- docs/changelog/2026-12-02-a-probe-locked-the-hand-save-and-three-events-froze.md.
--
-- @replaces-md5: public.fn_ca_writer_lock_sentinel(integer)=8f82b0e3546b4551242dd4fe5c846359
-- @live-proof: position($$pg_catalog.pg_has_role('postgres', n.nspowner, 'MEMBER')$$ IN pg_get_functiondef('public.fn_ca_writer_lock_sentinel(integer)'::regprocedure)) > 0 AND pg_has_role('postgres', (SELECT nspowner FROM pg_namespace WHERE nspname = 'smarter_private'), 'MEMBER') AND pg_has_role('postgres', (SELECT nspowner FROM pg_namespace WHERE nspname = 'public'), 'MEMBER') AND NOT pg_has_role('postgres', (SELECT nspowner FROM pg_namespace WHERE nspname = 'auth'), 'MEMBER') AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-writer-lock-sentinel-5s' AND active)

BEGIN;

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.fn_ca_writer_lock_sentinel(p_max_xact_seconds integer DEFAULT 15)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
 SET statement_timeout TO '4s'
 SET lock_timeout TO '1s'
AS $function$
DECLARE
  v_max  interval := make_interval(secs => GREATEST(COALESCE(p_max_xact_seconds, 15), 5));
  r      record;
  v_blk  integer;
  v_ok   boolean;
  v_sent text;
  v_n    integer := 0;
BEGIN
  FOR r IN
    SELECT DISTINCT ON (a.pid)
           a.pid, a.usename::text AS usename, a.application_name,
           l.mode, format('%I.%I', n.nspname, c.relname) AS rel,
           now() - a.xact_start AS age, NOT l.granted AS waiting,
           COALESCE(a.state, '') LIKE 'idle in transaction%' AS idle_in_xact,
           left(a.query, 500) AS query
      FROM pg_catalog.pg_locks l
      JOIN pg_catalog.pg_stat_activity a ON a.pid = l.pid
      JOIN pg_catalog.pg_class c ON c.oid = l.relation
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE l.locktype = 'relation'
       AND l.mode IN ('ShareLock','ShareRowExclusiveLock','ExclusiveLock','AccessExclusiveLock')
       AND pg_catalog.pg_has_role('postgres', n.nspowner, 'MEMBER')
       AND c.relpersistence = 'p'
       AND a.backend_type = 'client backend'
       AND a.pid <> pg_backend_pid()
       AND a.usename IS DISTINCT FROM 'authenticator'
       AND a.xact_start < now() - v_max
     ORDER BY a.pid, (NOT l.granted) DESC, l.mode DESC
  LOOP
    SELECT count(*) INTO v_blk
      FROM pg_catalog.pg_stat_activity b
     WHERE b.wait_event_type = 'Lock'
       AND b.pid <> r.pid
       AND r.pid = ANY (pg_catalog.pg_blocking_pids(b.pid));

    CONTINUE WHEN NOT r.waiting AND v_blk = 0;

    -- A cancel only reaches a running statement. A holder that is idle in
    -- transaction keeps its lock through any number of cancels, so it is
    -- terminated; its transaction rolls back either way.
    v_sent := CASE WHEN r.idle_in_xact AND NOT r.waiting THEN 'terminated' ELSE 'cancelled' END;
    BEGIN
      IF v_sent = 'terminated' THEN
        v_ok := pg_catalog.pg_terminate_backend(r.pid);
      ELSE
        v_ok := pg_catalog.pg_cancel_backend(r.pid);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_ok := false;
    END;

    INSERT INTO public.ca_writer_lock_sentinel_cancels
      (pid, usename, application_name, lock_mode, relation, xact_age, waiting, blocked, cancelled, query)
    VALUES (r.pid, r.usename, r.application_name, r.mode, r.rel, r.age, r.waiting, v_blk, COALESCE(v_ok, false),
            CASE WHEN v_sent = 'terminated' THEN '[terminated: idle in transaction] ' ELSE '' END || r.query);

    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('warning', 'fn_ca_writer_lock_sentinel',
            format('A %s session (pid %s, %s, transaction open %s) was %s for %s on %s while %s live request(s) waited behind it. '
                   || 'A migration may not hold the live tables: apply it again outside the :50-:03 break, after its lock can be taken in one short try.',
                   COALESCE(NULLIF(r.application_name, ''), 'database'), r.pid, COALESCE(r.usename, '?'),
                   date_trunc('second', r.age),
                   CASE WHEN COALESCE(v_ok, false) THEN v_sent ELSE 'NOT ' || v_sent || ' (signal refused)' END,
                   CASE WHEN r.waiting THEN 'queueing ' ELSE 'holding ' END || r.mode, r.rel, v_blk),
            jsonb_build_object('pid', r.pid, 'usename', r.usename, 'application_name', r.application_name,
                               'lock_mode', r.mode, 'relation', r.rel, 'xact_age_s', extract(epoch FROM r.age)::int,
                               'waiting', r.waiting, 'blocked', v_blk, 'cancelled', COALESCE(v_ok, false),
                               'signal', v_sent));
    v_n := v_n + 1;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'checked_at', now(), 'cancelled', v_n);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_writer_lock_sentinel(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_writer_lock_sentinel(integer) TO service_role;

-- Post-image: the body this file installed is the every-schema body.
DO $postimage$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_writer_lock_sentinel(integer)'::regprocedure);
BEGIN
  IF position($$n.nspname = 'public'$$ IN v_def) > 0
     OR position($$pg_catalog.pg_has_role('postgres', n.nspowner, 'MEMBER')$$ IN v_def) = 0
     OR position('pg_catalog.pg_terminate_backend(r.pid)' IN v_def) = 0 THEN
    RAISE EXCEPTION 'public.fn_ca_writer_lock_sentinel is not the every-schema body' USING ERRCODE = '55000';
  END IF;
END
$postimage$;

-- The new body runs once before COMMIT, exactly as the 5 s job runs it. Its
-- record and alert rows are undone with the subtransaction.
-- @probe-for: public.fn_ca_writer_lock_sentinel
DO $probe$
BEGIN
  PERFORM public.fn_ca_writer_lock_sentinel(15);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
