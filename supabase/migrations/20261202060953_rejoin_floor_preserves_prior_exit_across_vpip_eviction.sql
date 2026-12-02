-- @live-proof: (SELECT position('v_prior_left_at' IN pg_get_functiondef('public.fn_cash_session_close(uuid,uuid,numeric,text)'::regprocedure))>0 AND NOT has_function_privilege('anon','public.fn_cash_session_close(uuid,uuid,numeric,text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_cash_session_close(uuid,uuid,numeric,text)','EXECUTE'))
-- 20261202060953_rejoin_floor_preserves_prior_exit_across_vpip_eviction.sql
--
-- HARDENING (post-BUG-604B29E7 audit, 2026-12-02)
--
-- WHY IT STILL BROKE ON vpip_evicted:
--   In public.fn_cash_session_close (after 20261202003520), when a returning
--   player brought their full prior required_stack back onto the felt, lost
--   down (or busted to 0), and was removed with p_reason = 'vpip_evicted':
--     1. The vpip_evicted block ran FIRST and updated cash_rejoin_constraints
--        with left_at = v_now.
--     2. Ten lines later, the returning-player check re-selected v_c and
--        compared v_s.opened_at >= v_c.left_at - which was ALWAYS FALSE
--        because v_c.left_at had just been overwritten to v_now (> opened_at).
--     3. Consequently, required_stack stayed pinned at the stale pre-loss
--        high-water mark instead of dropping to p_stack (or 0.01 on bust while
--        preserving barred_until).
--   In addition, fn_cash_rejoin_floor reads max(required_stack) across all
--   unexpired rows for (player_id, game_scope). If duplicate unexpired rows
--   ever existed, updating only LIMIT 1 left an older row's stale floor live.
--
-- WHAT THIS CHANGES:
--   1. Captures v_prior_left_at := v_c.left_at before the vpip_evicted UPDATE
--      overwrites left_at, and evaluates the returning-player predicate against
--      COALESCE(v_prior_left_at, v_c.left_at) and the game-scope maximum prior
--      required_stack (v_prior_floor).
--   2. When the returning session satisfies that prior floor, also retires any
--      older duplicate unexpired rows for (p_user_id, v_scope) that were
--      satisfied (preserving any active barred_until > v_now).
--
-- One transaction (club-arena CLAUDE.md production DDL policy).

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';
SET LOCAL search_path = public;

DO $install$
DECLARE
  sig constant regprocedure := 'public.fn_cash_session_close(uuid,uuid,numeric,text)'::regprocedure;
  o1 text := $o1$  v_scope text;$o1$;
  n1 text := $n1$  v_scope text; v_prior_left_at timestamptz; v_prior_floor numeric;$n1$;
  o2 text := $o2$    IF FOUND THEN
      UPDATE public.cash_rejoin_constraints
         SET barred_until = GREATEST(COALESCE(barred_until, v_exp), v_exp),
             expires_at   = GREATEST(expires_at, v_exp),
             left_at      = v_now,
             source_table_id = p_table_id
       WHERE id = v_c.id;
    ELSE$o2$;
  n2 text := $n2$    IF FOUND THEN
      v_prior_left_at := v_c.left_at;
      UPDATE public.cash_rejoin_constraints
         SET barred_until = GREATEST(COALESCE(barred_until, v_exp), v_exp),
             expires_at   = GREATEST(expires_at, v_exp),
             left_at      = v_now,
             source_table_id = p_table_id
       WHERE id = v_c.id;
    ELSE$n2$;
  o3 text := $o3$  SELECT * INTO v_c FROM public.cash_rejoin_constraints c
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
  ELSE$o3$;
  n3 text := $n3$  SELECT * INTO v_c FROM public.cash_rejoin_constraints c
   WHERE c.player_id = p_user_id AND c.game_scope = v_scope AND c.expires_at > v_now
   ORDER BY c.expires_at DESC LIMIT 1
   FOR UPDATE;

  IF FOUND THEN
    v_prior_left_at := COALESCE(v_prior_left_at, v_c.left_at);
    SELECT max(c.required_stack) INTO v_prior_floor
      FROM public.cash_rejoin_constraints c
     WHERE c.player_id = p_user_id AND c.game_scope = v_scope AND c.expires_at > v_now;
  END IF;

  -- A returning session that opened on or after the prior cashout with at least
  -- the prior required stack already brought those chips back onto the felt.
  -- Whatever happens on the felt next (losing down to a smaller stack or busting
  -- to zero) replaces that satisfied floor with the actual departing stack,
  -- including across vpip_evicted (where left_at was updated above).
  -- A concurrent multi-table seat opened before v_prior_left_at keeps GREATEST.
  IF COALESCE(p_stack, 0) <= 0 THEN
    IF FOUND AND v_s.id IS NOT NULL AND v_s.opened_at IS NOT NULL
       AND v_s.opened_at >= v_prior_left_at
       AND COALESCE(v_s.baseline, 0) >= COALESCE(v_prior_floor, v_c.required_stack) THEN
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
      UPDATE public.cash_rejoin_constraints
         SET required_stack  = CASE WHEN barred_until IS NOT NULL AND barred_until > v_now THEN 0.01 ELSE required_stack END,
             expires_at      = CASE WHEN barred_until IS NOT NULL AND barred_until > v_now THEN expires_at ELSE v_now END
       WHERE player_id = p_user_id AND game_scope = v_scope AND expires_at > v_now
         AND id <> v_c.id
         AND left_at <= v_s.opened_at
         AND required_stack <= COALESCE(v_s.baseline, 0);
    END IF;
    RETURN;
  END IF;

  v_exp := v_now + make_interval(secs => v_window / 1000.0);

  IF FOUND THEN
    IF v_s.id IS NOT NULL AND v_s.opened_at IS NOT NULL
       AND v_s.opened_at >= v_prior_left_at
       AND COALESCE(v_s.baseline, 0) >= COALESCE(v_prior_floor, v_c.required_stack) THEN
      UPDATE public.cash_rejoin_constraints
         SET required_stack  = p_stack,
             expires_at      = GREATEST(expires_at, v_exp),
             left_at         = v_now,
             source_table_id = p_table_id
       WHERE id = v_c.id;
      UPDATE public.cash_rejoin_constraints
         SET required_stack  = CASE WHEN barred_until IS NOT NULL AND barred_until > v_now THEN 0.01 ELSE required_stack END,
             expires_at      = CASE WHEN barred_until IS NOT NULL AND barred_until > v_now THEN expires_at ELSE v_now END
       WHERE player_id = p_user_id AND game_scope = v_scope AND expires_at > v_now
         AND id <> v_c.id
         AND left_at <= v_s.opened_at
         AND required_stack <= COALESCE(v_s.baseline, 0);
    ELSE
      UPDATE public.cash_rejoin_constraints
         SET required_stack  = GREATEST(required_stack, p_stack),
             expires_at      = GREATEST(expires_at, v_exp),
             left_at         = v_now,
             source_table_id = p_table_id
       WHERE id = v_c.id;
    END IF;
  ELSE$n3$;
  d text;
  before jsonb;
BEGIN
  IF current_user NOT IN ('postgres', 'supabase_admin') OR NULLIF(current_setting('request.jwt.claims', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'cash_session_close_vpip_operator_refused' USING ERRCODE = '42501';
  END IF;
  d := pg_get_functiondef(sig);
  IF md5(d) <> '721542a1623877741f0c4b8cd44443bd' THEN
    RAISE EXCEPTION 'cash_session_close_vpip_preimage_refused: %', md5(d);
  END IF;
  IF (length(d) - length(replace(d, o1, ''))) / length(o1) <> 1 THEN
    RAISE EXCEPTION 'cash_session_close_vpip_anchor1_refused';
  END IF;
  IF (length(d) - length(replace(d, o2, ''))) / length(o2) <> 1 THEN
    RAISE EXCEPTION 'cash_session_close_vpip_anchor2_refused';
  END IF;
  IF (length(d) - length(replace(d, o3, ''))) / length(o3) <> 1 THEN
    RAISE EXCEPTION 'cash_session_close_vpip_anchor3_refused';
  END IF;
  SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
    INTO before FROM pg_proc p WHERE p.oid = sig;
  EXECUTE replace(replace(replace(d, o1, n1), o2, n2), o3, n3);
  d := pg_get_functiondef(sig);
  IF position('v_prior_left_at' IN d) = 0
     OR position('v_s.opened_at >= v_prior_left_at' IN d) = 0
     OR position('GREATEST(required_stack, p_stack)' IN d) = 0
     OR position('vpip_evicted' IN d) = 0 THEN
    RAISE EXCEPTION 'cash_session_close_vpip_postimage_refused';
  END IF;
  IF (SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
        FROM pg_proc p WHERE p.oid = sig) IS DISTINCT FROM before THEN
    RAISE EXCEPTION 'cash_session_close_vpip_security_refused';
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
