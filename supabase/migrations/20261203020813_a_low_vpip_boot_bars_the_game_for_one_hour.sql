-- @live-proof: (SELECT position('v_bar_window constant integer := 3600000' IN pg_get_functiondef('public.fn_cash_session_close(uuid,uuid,numeric,text)'::regprocedure))>0 AND position('v_exp := v_now + make_interval(secs => v_bar_window / 1000.0);' IN pg_get_functiondef('public.fn_cash_session_close(uuid,uuid,numeric,text)'::regprocedure))>0 AND NOT has_function_privilege('anon','public.fn_cash_session_close(uuid,uuid,numeric,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_cash_session_close(uuid,uuid,numeric,text)','EXECUTE'))
-- 20261203020813_a_low_vpip_boot_bars_the_game_for_one_hour.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A LOW-VPIP BOOT BARS THE GAME FOR ONE HOUR, NOT TWO (Dan, 2026-12-02 19:35 CT)
--
-- Dan, verbatim: "PLAYERS GET BOOTED WHEN THEIR VPIP ISN'T HIGH ENOUGH TO
-- CONTINUE IN THE GAME. CURRENTLY YOU HAVE TO SIT OUT 2 HOURS BEFORE COMING
-- BACK IN, CHANGE THAT TO 1 HOUR."
--
-- WHERE THE TWO HOURS CAME FROM:
--   public.fn_cash_session_close held ONE number, v_window = 7200000 ms, and
--   used it for two different rules:
--     1. the low-VPIP bar (barred_until), written when the engine cashes a
--        seat out with p_reason = 'vpip_evicted';
--     2. the no-rathole window (expires_at on required_stack): a player who
--        leaves with chips buys back in for at least that stack for two hours.
--   Every reader (fn_cash_rejoin_floor, fn_cash_game_barred_seconds, the lobby
--   countdown, the buy-in refusal text, the horse fleet's door rules) reads
--   barred_until from the row, so this writer is the only place the length of
--   the bar is decided.
--
-- WHAT THIS CHANGES:
--   1. The bar gets its own constant, v_bar_window = 3600000 ms (one hour).
--      The vpip_evicted block computes barred_until from it.
--   2. The no-rathole window is NOT changed. v_window stays 7200000 ms and the
--      winner's floor still expires two hours after the cash-out (Dan,
--      October 2026: "wait 2 hours"). A player booted with chips may sit down
--      again after one hour, and until the two-hour mark buys in for at least
--      the stack they were removed with.
--   3. Bars already running were written as boot + 2 hours by the old body
--      (measured on production 2026-12-02 19:55 CT: 210 active bars, every one
--      exactly left_at + 2:00:00). Each is moved to boot + 1 hour, so a player
--      booted before this installed serves the same hour as one booted after.
--      expires_at and required_stack are not touched.
--
-- HORSES ARE PLAYERS (CLAUDE.md 10.5): no horse predicate anywhere; the same
-- hour for every seat.
--
-- Row locks only: one UPDATE of the active bar rows in cash_rejoin_constraints
-- by primary key order. No table lock, no hot table.
--
-- One transaction (club-arena CLAUDE.md production DDL policy).

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';
SET LOCAL search_path = public;

DO $install$
DECLARE
  sig constant regprocedure := 'public.fn_cash_session_close(uuid,uuid,numeric,text)'::regprocedure;
  o1 text := $o1$v_window integer := 7200000; v_exp timestamptz;$o1$;
  n1 text := $n1$v_window integer := 7200000; v_bar_window constant integer := 3600000; v_exp timestamptz;$n1$;
  o2 text := $o2$  -- BOOTED FOR LOW VPIP = BARRED FROM THIS GAME FOR THE WINDOW (Dan 2026-09-05).
  IF p_reason = 'vpip_evicted' AND v_scope IS NOT NULL AND v_t.club_id IS NOT NULL
     AND v_t.game_variant IS NOT NULL AND v_t.small_blind IS NOT NULL AND v_t.big_blind IS NOT NULL THEN
    v_exp := v_now + make_interval(secs => v_window / 1000.0);$o2$;
  n2 text := $n2$  -- BOOTED FOR LOW VPIP = BARRED FROM THIS GAME FOR ONE HOUR (Dan 2026-12-02;
  -- two hours from 2026-09-05 until then). The no-rathole floor below keeps
  -- its own two-hour v_window.
  IF p_reason = 'vpip_evicted' AND v_scope IS NOT NULL AND v_t.club_id IS NOT NULL
     AND v_t.game_variant IS NOT NULL AND v_t.small_blind IS NOT NULL AND v_t.big_blind IS NOT NULL THEN
    v_exp := v_now + make_interval(secs => v_bar_window / 1000.0);$n2$;
  d text;
  before jsonb;
  v_moved integer;
BEGIN
  IF current_user NOT IN ('postgres', 'supabase_admin') OR NULLIF(current_setting('request.jwt.claims', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'vpip_bar_one_hour_operator_refused' USING ERRCODE = '42501';
  END IF;
  d := pg_get_functiondef(sig);
  IF md5(d) <> '745c2ab6bb017605bcbfbbe6c0025bdb' THEN
    RAISE EXCEPTION 'vpip_bar_one_hour_preimage_refused: %', md5(d);
  END IF;
  IF (length(d) - length(replace(d, o1, ''))) / length(o1) <> 1 THEN
    RAISE EXCEPTION 'vpip_bar_one_hour_anchor1_refused';
  END IF;
  IF (length(d) - length(replace(d, o2, ''))) / length(o2) <> 1 THEN
    RAISE EXCEPTION 'vpip_bar_one_hour_anchor2_refused';
  END IF;
  SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
    INTO before FROM pg_proc p WHERE p.oid = sig;
  EXECUTE replace(replace(d, o1, n1), o2, n2);
  d := pg_get_functiondef(sig);
  IF position('v_bar_window constant integer := 3600000' IN d) = 0
     OR position('v_exp := v_now + make_interval(secs => v_bar_window / 1000.0);' IN d) = 0
     -- the bar is the only v_exp that reads the new constant; the no-rathole
     -- window is still computed from v_window, exactly once, and is still two hours
     OR (length(d) - length(replace(d, 'v_exp := v_now + make_interval(secs => v_window / 1000.0);', '')))
          / length('v_exp := v_now + make_interval(secs => v_window / 1000.0);') <> 1
     OR position('v_window := 7200000;' IN d) = 0
     OR position('v_prior_left_at' IN d) = 0
     OR position('v_s.opened_at >= v_prior_left_at' IN d) = 0
     OR position('GREATEST(required_stack, p_stack)' IN d) = 0 THEN
    RAISE EXCEPTION 'vpip_bar_one_hour_postimage_refused';
  END IF;
  IF (SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
        FROM pg_proc p WHERE p.oid = sig) IS DISTINCT FROM before THEN
    RAISE EXCEPTION 'vpip_bar_one_hour_security_refused';
  END IF;

  -- Bars already running: boot + 2 hours becomes boot + 1 hour. Only a bar
  -- longer than an hour from its own cash-out is moved, so a second run of
  -- this statement changes nothing.
  UPDATE public.cash_rejoin_constraints c
     SET barred_until = c.barred_until - interval '1 hour'
   WHERE c.barred_until > now()
     AND c.barred_until > c.left_at + interval '1 hour';
  GET DIAGNOSTICS v_moved = ROW_COUNT;
  RAISE NOTICE 'vpip_bar_one_hour: % running bar(s) shortened to one hour', v_moved;
  IF EXISTS (SELECT 1 FROM public.cash_rejoin_constraints c
              WHERE c.barred_until > now()
                AND c.barred_until > c.left_at + interval '1 hour') THEN
    RAISE EXCEPTION 'vpip_bar_one_hour_running_bars_refused';
  END IF;
END $install$;

-- @probe-for: public.fn_cash_session_close
DO $probe$
BEGIN
  PERFORM public.fn_cash_session_close(gen_random_uuid(), gen_random_uuid(), 0, 'probe');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
