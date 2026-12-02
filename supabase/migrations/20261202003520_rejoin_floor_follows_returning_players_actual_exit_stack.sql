-- @live-proof: (SELECT position('v_s.opened_at >= v_c.left_at' IN pg_get_functiondef('public.fn_cash_session_close(uuid,uuid,numeric,text)'::regprocedure))>0)
-- 20261202003520_rejoin_floor_follows_returning_players_actual_exit_stack.sql
--
-- WHAT WAS WRONG (BUG-604B29E7, @BANKAI, 2026-11-17)
--
-- When a player left a cash game with a positive stack (e.g. 18.39 on NLH
-- 0.05/0.10, 5-20 buy-in), fn_cash_session_close wrote a 2-hour
-- cash_rejoin_constraints row requiring 18.39 to rejoin. When the player
-- obeyed that rule, brought the full 18.39 back onto the felt, played, lost
-- down to 7.88 (or busted to 0), and left, fn_cash_session_close updated the
-- existing row with:
--   required_stack = GREATEST(required_stack, p_stack)
--   expires_at     = GREATEST(expires_at, v_exp)
-- That pinned required_stack at the old pre-loss high-water mark (18.39) AND
-- extended the lockout another two hours, locking the player out of the 5-20
-- game even when they had 7.88 in their wallet and had never rat-holed. A
-- player who returned with their full stack and busted to 0 likewise kept the
-- old required_stack active because p_stack <= 0 returned early.
--
-- WHAT THIS CHANGES
--
-- In public.fn_cash_session_close:
--   * When the closing session v_s opened on or after the active constraint's
--     left_at with baseline >= v_c.required_stack, the player already brought
--     the full prior stack back onto the felt of this game.
--     - If they leave with p_stack > 0, replace required_stack with p_stack
--       (their actual departing stack, not the stale pre-loss high-water mark).
--     - If they bust (p_stack <= 0), expire the satisfied floor (while
--       preserving any active VPIP bar barred_until > v_now).
--   * When v_s opened BEFORE v_c.left_at (concurrent multi-table seat in the
--     same game scope) or baseline < v_c.required_stack, keep the existing
--     GREATEST(required_stack, p_stack) behavior so closing a smaller second
--     seat can never erase a larger seat's rathole lock.
--
-- One transaction (club-arena CLAUDE.md production DDL policy).

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';
SET LOCAL search_path = public;

DO $install$
DECLARE
  sig constant regprocedure := 'public.fn_cash_session_close(uuid,uuid,numeric,text)'::regprocedure;
  o_decl text := '  v_t record; v_s record; v_window integer := 7200000; v_exp timestamptz; v_c record; v_now timestamptz := clock_timestamp();';
  n_decl text := '  v_t record; v_s public.cash_player_session%ROWTYPE; v_window integer := 7200000; v_exp timestamptz; v_c public.cash_rejoin_constraints%ROWTYPE; v_now timestamptz := clock_timestamp();';
  o text := $old$  IF COALESCE(p_stack, 0) <= 0 THEN RETURN; END IF;
  IF v_scope IS NULL OR v_t.club_id IS NULL OR v_t.game_variant IS NULL
     OR v_t.small_blind IS NULL OR v_t.big_blind IS NULL THEN RETURN; END IF;

  v_exp := v_now + make_interval(secs => v_window / 1000.0);

  SELECT * INTO v_c FROM public.cash_rejoin_constraints c
   WHERE c.player_id = p_user_id AND c.game_scope = v_scope AND c.expires_at > v_now
   ORDER BY c.expires_at DESC LIMIT 1
   FOR UPDATE;
  IF FOUND THEN
    UPDATE public.cash_rejoin_constraints
       SET required_stack = GREATEST(required_stack, p_stack),
           expires_at     = GREATEST(expires_at, v_exp),
           left_at        = v_now,
           source_table_id = p_table_id
     WHERE id = v_c.id;
  ELSE
    INSERT INTO public.cash_rejoin_constraints
      (player_id, club_id, variant, sb, bb, required_stack, left_at, expires_at, source_table_id, game_scope)
    VALUES (p_user_id, v_t.club_id, v_t.game_variant, v_t.small_blind, v_t.big_blind,
            p_stack, v_now, v_exp, p_table_id, v_scope);
  END IF;$old$;
  n text := $new$  IF v_scope IS NULL OR v_t.club_id IS NULL OR v_t.game_variant IS NULL
     OR v_t.small_blind IS NULL OR v_t.big_blind IS NULL THEN RETURN; END IF;

  SELECT * INTO v_c FROM public.cash_rejoin_constraints c
   WHERE c.player_id = p_user_id AND c.game_scope = v_scope AND c.expires_at > v_now
   ORDER BY c.expires_at DESC LIMIT 1
   FOR UPDATE;

  -- A returning session that opened on or after the prior cashout with at least
  -- the prior required stack already brought those chips back onto the felt.
  -- Whatever happens on the felt next (losing down to a smaller stack or busting
  -- to zero) replaces that satisfied floor with the actual departing stack.
  -- A concurrent multi-table seat opened before v_c.left_at keeps GREATEST.
  IF COALESCE(p_stack, 0) <= 0 THEN
    IF FOUND AND v_s.id IS NOT NULL AND v_s.opened_at IS NOT NULL
       AND v_s.opened_at >= v_c.left_at
       AND COALESCE(v_s.baseline, 0) >= v_c.required_stack THEN
      IF v_c.barred_until IS NOT NULL AND v_c.barred_until > v_now THEN
        UPDATE public.cash_rejoin_constraints
           SET required_stack  = 0.01,
               left_at         = v_now,
               source_table_id = p_table_id
         WHERE id = v_c.id;
      ELSE
        UPDATE public.cash_rejoin_constraints
           SET expires_at      = v_now,
               left_at         = v_now,
               source_table_id = p_table_id
         WHERE id = v_c.id;
      END IF;
    END IF;
    RETURN;
  END IF;

  v_exp := v_now + make_interval(secs => v_window / 1000.0);

  IF FOUND THEN
    IF v_s.id IS NOT NULL AND v_s.opened_at IS NOT NULL
       AND v_s.opened_at >= v_c.left_at
       AND COALESCE(v_s.baseline, 0) >= v_c.required_stack THEN
      UPDATE public.cash_rejoin_constraints
         SET required_stack  = p_stack,
             expires_at      = GREATEST(expires_at, v_exp),
             left_at         = v_now,
             source_table_id = p_table_id
       WHERE id = v_c.id;
    ELSE
      UPDATE public.cash_rejoin_constraints
         SET required_stack  = GREATEST(required_stack, p_stack),
             expires_at      = GREATEST(expires_at, v_exp),
             left_at         = v_now,
             source_table_id = p_table_id
       WHERE id = v_c.id;
    END IF;
  ELSE
    INSERT INTO public.cash_rejoin_constraints
      (player_id, club_id, variant, sb, bb, required_stack, left_at, expires_at, source_table_id, game_scope)
    VALUES (p_user_id, v_t.club_id, v_t.game_variant, v_t.small_blind, v_t.big_blind,
            p_stack, v_now, v_exp, p_table_id, v_scope);
  END IF;$new$;
  d text;
  before jsonb;
BEGIN
  IF current_user NOT IN ('postgres', 'supabase_admin') OR NULLIF(current_setting('request.jwt.claims', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'cash_session_close_operator_refused' USING ERRCODE = '42501';
  END IF;
  d := pg_get_functiondef(sig);
  IF md5(d) <> '518f5fba3309bd0f80a8d2319434f486' THEN
    RAISE EXCEPTION 'cash_session_close_preimage_refused: %', md5(d);
  END IF;
  IF (length(d) - length(replace(d, o_decl, ''))) / length(o_decl) <> 1 THEN
    RAISE EXCEPTION 'cash_session_close_decl_anchor_refused';
  END IF;
  IF (length(d) - length(replace(d, o, ''))) / length(o) <> 1 THEN
    RAISE EXCEPTION 'cash_session_close_anchor_refused';
  END IF;
  SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
    INTO before FROM pg_proc p WHERE p.oid = sig;
  EXECUTE replace(replace(d, o_decl, n_decl), o, n);
  d := pg_get_functiondef(sig);
  IF position('v_s.opened_at >= v_c.left_at' IN d) = 0
     OR position('GREATEST(required_stack, p_stack)' IN d) = 0
     OR position('vpip_evicted' IN d) = 0 THEN
    RAISE EXCEPTION 'cash_session_close_postimage_refused';
  END IF;
  IF (SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
        FROM pg_proc p WHERE p.oid = sig) IS DISTINCT FROM before THEN
    RAISE EXCEPTION 'cash_session_close_security_refused';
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
