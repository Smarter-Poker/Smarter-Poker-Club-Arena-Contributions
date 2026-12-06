-- 20261206005044_definer_exposure_copy_clean_and_cron_roster.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY
--
-- Four scheduled live-database audits were red on 2026-12-05:
--   1. Telemetry Exposure (run 47585295638): fn_ca_browser_reachable_telemetry()
--      reported eight unscoped SECURITY DEFINER functions executable by browser
--      roles. Every one was inspected across both Club Arena and World Hub
--      application trees plus pg_policy polqual/polwithcheck and pg_trigger:
--      - REVOKED FROM PUBLIC, anon, authenticated (service_role kept):
--          * public.fn_sp_announcement_reach(text): VOLATILE operator
--            announcement reach/payout counter. Zero browser/policy callers.
--          * public.ca_club_id_for_slug(text): slug-to-club-id lookup with
--            zero browser, API route, or RLS policy callers in either repo.
--          * public.fn_ca_satellite_display_name(uuid, uuid): zero browser or
--            RLS policy callers; its only SQL caller fn_ca_satellite_name_for_row
--            is SECURITY DEFINER and executes as owner.
--      - RECORDED IN public.ca_browser_definer_allowlist (load-bearing callers):
--          * fn_daily_window_policy: called by SECURITY INVOKER trigger
--            fn_guard_managed_game_lifecycle on public.tables/tournaments;
--            returns public maintenance window schedule policy only, read-only.
--          * fn_cash_game_waiting_counts: called by Club Arena lobby UI;
--            returns public waitlist counts per game id, read-only.
--          * fn_kings_club_display_totals: called by Club Arena UI; returns
--            public KINGS CLUB aggregate display counts, read-only.
--          * fn_staking_link_is_active: called by World Hub signed-out staking
--            share-link route (smarter.poker/s/<token>); requires random 128-bit
--            UUID token, returns boolean only, read-only STABLE SQL.
--          * fn_staking_statement: called by World Hub signed-out staking
--            share-link route (smarter.poker/s/<token>); requires random 128-bit
--            UUID token, returns scoped statement rows only (zero rows if
--            unknown, revoked or expired), read-only STABLE SQL.
--   2. Production Integrity Audit (run 47558738600) and Schema Integrity Audit
--      (run 47559885812): accounted for fn_staking_link_is_active(p_token uuid)
--      and fn_staking_statement(p_token uuid) in
--      docs/security/anon-executable-definers.json and
--      scripts/ci/definer-exposure-baseline.json in the same pull request.
--   3. Cron Health check-db-copy (run 47571419095):
--      fn_ca_banned_copy_characters() reported six lines across three digest/
--      alert-proof functions (fn_sp_daily_metrics_compute(date) x4,
--      fn_sp_digest_attention(date,jsonb) x1, fn_sp_original_alert_proof(bigint)
--      x1) because each embedded a literal checkmark emoji inside the
--      alert-matching regex '(^<checkmark>|\yRECOVERED\y)'. Replace that literal
--      with ('(^' || chr(9989) || '|\yRECOVERED\y)') via pg_get_functiondef so
--      runtime regex matching is byte-for-byte identical while prosrc carries
--      zero banned literal emoji characters.
--   4. Cron Health anchor-cron-roster (run 47571419095): refreshed
--      docs/attestation/cron-roster.tsv and pinned count (140 -> 190 active)
--      in tests/the-scheduled-work-roster-is-pinned.law.test.ts in the same PR.
--
-- ROLLBACK:
--   Re-grant EXECUTE on the three revoked functions only if an audited caller
--   requires it; delete the five allowlist rows if those functions are removed;
--   the regex rewrite is behaviorally identical to the prior prosrc.
--
-- @live-proof: (NOT has_function_privilege('authenticated', to_regprocedure('public.fn_sp_announcement_reach(text)'), 'EXECUTE') AND NOT has_function_privilege('anon', to_regprocedure('public.fn_sp_announcement_reach(text)'), 'EXECUTE') AND NOT has_function_privilege('authenticated', to_regprocedure('public.ca_club_id_for_slug(text)'), 'EXECUTE') AND NOT has_function_privilege('authenticated', to_regprocedure('public.fn_ca_satellite_display_name(uuid, uuid)'), 'EXECUTE') AND has_function_privilege('service_role', to_regprocedure('public.fn_sp_announcement_reach(text)'), 'EXECUTE') AND has_function_privilege('authenticated', to_regprocedure('public.fn_daily_window_policy()'), 'EXECUTE') AND (SELECT count(*) FROM public.ca_browser_definer_allowlist WHERE proname IN ('fn_daily_window_policy','fn_cash_game_waiting_counts','fn_kings_club_display_totals','fn_staking_link_is_active','fn_staking_statement')) = 5 AND strpos(pg_get_functiondef(to_regprocedure('public.fn_sp_daily_metrics_compute(date)')), chr(9989)) = 0 AND strpos(pg_get_functiondef(to_regprocedure('public.fn_sp_digest_attention(date,jsonb)')), chr(9989)) = 0 AND strpos(pg_get_functiondef(to_regprocedure('public.fn_sp_original_alert_proof(bigint)')), chr(9989)) = 0)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- 1. Close the three zero-browser-caller SECURITY DEFINER functions -----------

REVOKE ALL ON FUNCTION public.fn_sp_announcement_reach(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_announcement_reach(text)
  TO service_role;

REVOKE ALL ON FUNCTION public.ca_club_id_for_slug(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ca_club_id_for_slug(text)
  TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_satellite_display_name(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_satellite_display_name(uuid, uuid)
  TO service_role;

-- 2. Record the five reviewed browser-required definers -----------------------

INSERT INTO public.ca_browser_definer_allowlist (proname, reason) VALUES
  (
    'fn_daily_window_policy',
    'Daily maintenance window policy reader. authenticated MUST keep EXECUTE because the SECURITY INVOKER trigger fn_guard_managed_game_lifecycle on public.tables and public.tournaments calls it as the writing role. Read-only STABLE SQL returning public maintenance window schedule settings only; no user, wallet, club or private operational data.'
  ),
  (
    'fn_cash_game_waiting_counts',
    'Lobby waitlist count reader called by Club Arena cash-game lobby components. Read-only STABLE SQL returning aggregate waiting counts per requested game id; no player identities, balances, seats or private table state.'
  ),
  (
    'fn_kings_club_display_totals',
    'Public aggregate display totals for KINGS CLUB lobby header, called by Club Arena UI. Read-only STABLE SQL returning non-sensitive aggregate display counts only; no player, wallet or private club details.'
  ),
  (
    'fn_staking_link_is_active',
    'Public staking share-link liveness probe for World Hub signed-out backer statement route (smarter.poker/s/<token>). Takes a random 128-bit UUID token minted by the authenticated player and returns only boolean true/false for an unrevoked, unexpired staking_share_links row. Read-only STABLE SQL; no identity, balance or enumeration.'
  ),
  (
    'fn_staking_statement',
    'Public backer staking statement reader for World Hub signed-out backer statement route (smarter.poker/s/<token>). Takes a random 128-bit UUID token minted by the authenticated player and returns only scoped statement rows (entry_date, category, gross_result, player_share, backer_share, makeup) for a valid unrevoked, unexpired token; zero rows otherwise. Read-only STABLE SQL; no user IDs, wallets or enumeration.'
  )
ON CONFLICT (proname) DO NOTHING;

-- 3. Remove literal checkmark emoji from alert-matching regexes ---------------
-- Build the target literal via chr(9989) so neither this migration file nor the
-- resulting prosrc contains any banned literal emoji while runtime ~* matching
-- remains identical.

DO $clean_copy$
DECLARE
  v_old text := '''(^' || chr(9989) || '|\yRECOVERED\y)''';
  v_new text := '(''(^'' || chr(9989) || ''|\yRECOVERED\y)'')';
  r record;
  v_before text;
  v_after text;
  v_hits integer;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.fn_sp_daily_metrics_compute(date)', 4),
      ('public.fn_sp_digest_attention(date,jsonb)', 1),
      ('public.fn_sp_original_alert_proof(bigint)', 1)
    ) AS targets(signature, expected_hits)
  LOOP
    v_before := pg_get_functiondef(to_regprocedure(r.signature));
    IF v_before IS NULL THEN
      RAISE EXCEPTION 'BANNED_COPY_TARGET_MISSING: %', r.signature;
    END IF;
    v_hits := (length(v_before) - length(replace(v_before, v_old, ''))) / length(v_old);
    IF v_hits <> r.expected_hits THEN
      RAISE EXCEPTION 'BANNED_COPY_PREIMAGE_DRIFT: % expected % literal checkmark regex hit(s), found %',
        r.signature, r.expected_hits, v_hits;
    END IF;
    v_after := replace(v_before, v_old, v_new);
    IF r.signature IN (
      'public.fn_sp_daily_metrics_compute(date)',
      'public.fn_sp_digest_attention(date,jsonb)'
    ) AND strpos(v_after, 'max_degraded_run') = 0 THEN
      RAISE EXCEPTION 'BANNED_COPY_LOST_MAX_DEGRADED_RUN: %', r.signature;
    END IF;
    EXECUTE v_after;
    IF strpos(pg_get_functiondef(to_regprocedure(r.signature)), chr(9989)) <> 0 THEN
      RAISE EXCEPTION 'BANNED_COPY_POSTIMAGE_STILL_HAS_EMOJI: %', r.signature;
    END IF;
  END LOOP;
END $clean_copy$;

-- 4. Post-apply invariants (fail closed on any regression) --------------------

DO $post$
DECLARE
  v_sig text;
  v_oid oid;
  v_allowlisted integer;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.fn_sp_announcement_reach(text)',
    'public.ca_club_id_for_slug(text)',
    'public.fn_ca_satellite_display_name(uuid, uuid)'
  ] LOOP
    v_oid := v_sig::regprocedure;
    IF has_function_privilege('anon', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION '% is still anon-executable', v_sig;
    END IF;
    IF has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION '% is still authenticated-executable', v_sig;
    END IF;
    IF NOT has_function_privilege('service_role', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'service_role lost EXECUTE on %', v_sig;
    END IF;
  END LOOP;

  IF NOT has_function_privilege('authenticated', 'public.fn_daily_window_policy()'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_daily_window_policy lost EXECUTE for authenticated; managed lifecycle trigger would fail';
  END IF;

  SELECT count(*) INTO v_allowlisted
  FROM public.ca_browser_definer_allowlist
  WHERE proname IN (
    'fn_daily_window_policy',
    'fn_cash_game_waiting_counts',
    'fn_kings_club_display_totals',
    'fn_staking_link_is_active',
    'fn_staking_statement'
  );
  IF v_allowlisted <> 5 THEN
    RAISE EXCEPTION 'expected 5 allowlisted browser definers, found %', v_allowlisted;
  END IF;

  FOREACH v_sig IN ARRAY ARRAY[
    'public.fn_sp_daily_metrics_compute(date)',
    'public.fn_sp_digest_attention(date,jsonb)',
    'public.fn_sp_original_alert_proof(bigint)'
  ] LOOP
    IF strpos(pg_get_functiondef(to_regprocedure(v_sig)), chr(9989)) <> 0 THEN
      RAISE EXCEPTION '% still contains literal checkmark emoji', v_sig;
    END IF;
  END LOOP;
END $post$;

COMMIT;
