-- 20261208170403_club_reports_leaderboards_and_vault_readers_check_the_caller.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- CLUB REPORTS, LEADERBOARDS AND VAULT READERS CHECK THE CALLER (2026-12-08).
-- Security review findings F4.1, F4.2, F5.3 and the database half of F2.3.
--
-- WHAT WAS WRONG (definitions read from production on 2026-12-08):
--   F4.1  fn_club_member_daily_profit_exact(club, date) returned every
--         member's exact daily win or loss for any club to any signed-in
--         account: SECURITY DEFINER, filtered only by the caller's p_club_id.
--   F4.2  ca_promo_vault_records / ca_promo_vault_catalog returned any club's
--         vault records (actor, recipient, note, Diamonds spent) and inventory
--         to any signed-in account. The tables' own policies already ask
--         fn_promo_vault_visible; the two definer readers never did.
--   F5.3  The club and union leaderboard readers returned per-player winnings,
--         losses and rake for any club or union id. fn_club_leaderboard_period_v2
--         and fn_club_tournament_leaderboard_folded were also callable with no
--         sign-in at all.
--   F2.3  A signed-in browser could rewrite profiles.phone and keep
--         phone_verified = true, so the text-message second factor (which reads
--         profiles.phone and trusts it only when phone_verified is true) could
--         be pointed at another handset with the first factor alone.
--
-- WHAT THIS CHANGES:
--   1. Two readers of authority, both SQL, both answering for the CALLER only:
--        fn_can_read_club_leaderboard(club)   engine or server job, an active
--          member or the owner of the club, anyone fn_poker_can_read_games
--          already lets read the club's games (which covers a union's member
--          clubs and its overseers), a club production reader, platform staff.
--        fn_can_read_union_leaderboard(union) the same for the union row, or
--          an active member of any club in the union, or the union overseer.
--   2. fn_club_member_daily_profit_exact: every row for a club production
--      reader or a server job; otherwise only the caller's own row.
--   3. ca_promo_vault_records: rows only when fn_promo_vault_visible(club) (the
--      rule the table policy already states) or a server job.
--      ca_promo_vault_catalog: the public catalog still lists; the club's
--      inventory counts join only under the same rule.
--   4. fn_club_tournament_leaderboard_folded: the folded totals join only for a
--      caller who may read the club leaderboard. The boundary row is still
--      returned, so fn_club_tournament_stats keeps reading its live tail under
--      the caller's own row security.
--   5. The five PL/pgSQL leaderboard readers gain one guard as their first
--      statement, by an anchored edit of their installed text (their bodies are
--      otherwise untouched, so a concurrent change to one is not overwritten;
--      each preimage is pinned below). fn_user_rank_period and
--      fn_user_rank_by_dates read through two of them and inherit the guard.
--   6. EXECUTE on fn_club_leaderboard_period_v2 is withdrawn from PUBLIC and
--      anon. Its only client caller is the signed-in LeaderboardService.
--   7. fn_guard_profile_privileged_columns (the BEFORE UPDATE guard that fires
--      on every profiles update) clears phone_verified when a caller that is
--      not the server changes the digits of a verified phone. The edit itself
--      still saves (the profile editor sends phone and email on every save),
--      but the number is no longer trusted until the server verifies it again.
--      It does the same for email_verified when the stored email changes,
--      because email_verified is read as proof of mailbox ownership.
--   8. Two offline V31 validators get a fixed search_path (linter hygiene).
--
-- CALLERS TRACED (all three repositories, 2026-12-08):
--   src/services/LeaderboardService.ts (signed-in browser) for the club, union
--   and rank readers; src/pages/PromoVaultPage.tsx (signed-in browser) for the
--   vault readers; fn_club_profit_drift, fn_club_profit_conservation and
--   fn_payout_leaderboard (service_role only) for the SQL callers. No caller of
--   fn_club_member_daily_profit_exact exists in any client.
--
-- No table is altered and no table lock is taken: functions and grants only.
-- periodic-work: none added.
--
-- @replaces-md5: public.fn_club_member_daily_profit_exact(uuid,date)=8824c4761f3e3930c1716d92b550b649
-- @replaces-md5: public.ca_promo_vault_records(uuid,integer)=0fb4a7881c69275fae7468cede209121
-- @replaces-md5: public.ca_promo_vault_catalog(uuid)=021d5fd4910e83803c8cd54671eeedce
-- @replaces-md5: public.fn_club_tournament_leaderboard_folded(uuid)=ddb4ca84368f07f82847d69f74f76c51
-- @replaces-md5: public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer)=3a785f72cee6dee70a792d4dcb9a13e2
-- @replaces-md5: public.fn_club_leaderboard_by_dates(uuid,text,date,date,integer,integer)=9162b850276ce59bc83c5ad598687eeb
-- @replaces-md5: public.fn_club_leaderboard_period(uuid,text,text,integer)=e7cfca42a9a0b942866b08983b6f02bb
-- @replaces-md5: public.fn_union_leaderboard_period_v2(uuid,text,text,integer,integer)=bd04aa4c1df821e6d29fdd270639eaa6
-- @replaces-md5: public.fn_union_leaderboard_period(uuid,text,text,integer)=12067527e3a26b8652914a0ce1c8877e
-- @replaces-md5: public.fn_guard_profile_privileged_columns()=82d4a9878b70e9ff8c80599de6819c7e
-- @probe-exempt: public.fn_guard_profile_privileged_columns trigger function, reached only by an UPDATE of public.profiles; plpgsql_check covers it
-- @live-proof: position('fn_can_read_club_leaderboard' IN pg_get_functiondef('public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer)'::regprocedure)) > 0 AND position('ca_can_read_club_production' IN pg_get_functiondef('public.fn_club_member_daily_profit_exact(uuid,date)'::regprocedure)) > 0 AND position('fn_promo_vault_visible' IN pg_get_functiondef('public.ca_promo_vault_records(uuid,integer)'::regprocedure)) > 0 AND position('NEW.phone_verified := false' IN pg_get_functiondef('public.fn_guard_profile_privileged_columns()'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.ca_promo_vault_records(uuid,integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.ca_promo_vault_catalog(uuid)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- 0. Every function replaced or edited below is still the one that was read.
DO $pin$
DECLARE
  v_pin record;
BEGIN
  FOR v_pin IN
    SELECT * FROM (VALUES
      ('public.fn_club_member_daily_profit_exact(uuid,date)', '8824c4761f3e3930c1716d92b550b649'),
      ('public.ca_promo_vault_records(uuid,integer)', '0fb4a7881c69275fae7468cede209121'),
      ('public.ca_promo_vault_catalog(uuid)', '021d5fd4910e83803c8cd54671eeedce'),
      ('public.fn_club_tournament_leaderboard_folded(uuid)', 'ddb4ca84368f07f82847d69f74f76c51'),
      ('public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer)', '3a785f72cee6dee70a792d4dcb9a13e2'),
      ('public.fn_club_leaderboard_by_dates(uuid,text,date,date,integer,integer)', '9162b850276ce59bc83c5ad598687eeb'),
      ('public.fn_club_leaderboard_period(uuid,text,text,integer)', 'e7cfca42a9a0b942866b08983b6f02bb'),
      ('public.fn_union_leaderboard_period_v2(uuid,text,text,integer,integer)', 'bd04aa4c1df821e6d29fdd270639eaa6'),
      ('public.fn_union_leaderboard_period(uuid,text,text,integer)', '12067527e3a26b8652914a0ce1c8877e'),
      ('public.fn_guard_profile_privileged_columns()', '82d4a9878b70e9ff8c80599de6819c7e')
    ) AS t(signature, expected)
  LOOP
    IF md5(pg_get_functiondef(v_pin.signature::regprocedure)) IS DISTINCT FROM v_pin.expected THEN
      RAISE EXCEPTION 'ACCESS_RULES_PREIMAGE_CHANGED: % is no longer the definition this migration read', v_pin.signature
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$pin$;

-- 1. Who may read a club leaderboard, and a union leaderboard.
CREATE OR REPLACE FUNCTION public.fn_can_read_club_leaderboard(p_club_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p_club_id IS NOT NULL AND (
    public.fn_caller_is_engine()
    OR (
      auth.uid() IS NOT NULL
      AND (
        EXISTS (
          SELECT 1 FROM public.club_members cm
           WHERE cm.club_id = p_club_id
             AND cm.user_id = auth.uid()
             AND COALESCE(cm.status, 'approved') IN ('active', 'approved')
        )
        OR EXISTS (
          SELECT 1 FROM public.clubs c
           WHERE c.id = p_club_id AND c.owner_id = auth.uid()
        )
        OR COALESCE(public.fn_poker_can_read_games(p_club_id), false)
        OR COALESCE(public.ca_can_read_club_production(p_club_id), false)
        OR COALESCE(public.fn_is_platform_admin(), false)
      )
    )
  );
$function$;

COMMENT ON FUNCTION public.fn_can_read_club_leaderboard(uuid) IS
  'True when the CALLER may read this club''s leaderboard: a server job, an active member or the owner, anyone who may read the club''s games (union members and overseers included), a club production reader, or platform staff. Never takes a user id: it answers only for auth.uid().';

CREATE OR REPLACE FUNCTION public.fn_can_read_union_leaderboard(p_union_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p_union_id IS NOT NULL AND (
    public.fn_caller_is_engine()
    OR (
      auth.uid() IS NOT NULL
      AND (
        public.fn_can_read_club_leaderboard(p_union_id)
        OR EXISTS (
          SELECT 1
            FROM public.union_clubs uc
            JOIN public.club_members cm ON cm.club_id = uc.club_id
           WHERE uc.union_id = p_union_id
             AND cm.user_id = auth.uid()
             AND COALESCE(cm.status, 'approved') IN ('active', 'approved')
        )
        OR COALESCE(public.fn_is_union_overseer(p_union_id, auth.uid()), false)
      )
    )
  );
$function$;

COMMENT ON FUNCTION public.fn_can_read_union_leaderboard(uuid) IS
  'True when the CALLER may read this union''s leaderboard: a server job, anyone who may read the union row''s own leaderboard, an active member of a club in the union, or the union overseer.';

REVOKE ALL ON FUNCTION public.fn_can_read_club_leaderboard(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_can_read_union_leaderboard(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_can_read_club_leaderboard(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_can_read_union_leaderboard(uuid) TO authenticated, service_role;

-- 2. F4.1: every member's row for a production reader, otherwise your own.
CREATE OR REPLACE FUNCTION public.fn_club_member_daily_profit_exact(p_club_id uuid, p_date date)
 RETURNS TABLE(user_id uuid, exact_profit numeric, basis text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT b.user_id,
         (a.total_winnings - b.total_winnings) - (a.total_losses - b.total_losses),
         CASE WHEN p_date >= DATE '2026-08-20' THEN 'exact'
              ELSE 'partial_raked_hands_only' END
    FROM player_stats_snapshots b
    JOIN player_stats_snapshots a
      ON a.user_id = b.user_id AND a.club_id = b.club_id AND a.snapshot_date = p_date + 1
   WHERE b.snapshot_date = p_date AND b.club_id = p_club_id
     AND (
       (SELECT public.fn_caller_is_engine()
               OR COALESCE(public.ca_can_read_club_production(p_club_id), false))
       OR b.user_id = (SELECT auth.uid())
     );
$function$;

-- 3. F4.2: the vault readers ask the rule the vault tables already state.
CREATE OR REPLACE FUNCTION public.ca_promo_vault_records(p_club_id uuid, p_limit integer DEFAULT 100)
 RETURNS TABLE(id uuid, created_at timestamp with time zone, action text, item_key text, item_label text, item_category text, item_duration_days integer, quantity integer, diamonds_spent integer, actor_user_id uuid, actor_name text, recipient_user_id uuid, recipient_name text, recipient_player_number text, note text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT
    r.id,
    r.created_at,
    r.action,
    r.item_key,
    coalesce(c.label, r.item_key)::text,
    coalesce(c.category, 'feature')::text,
    c.duration_days,
    r.quantity,
    r.diamonds_spent,
    r.actor_user_id,
    public.fn_arena_name(ap.alias, ap.username, ap.display_name,
                         ap.first_name, ap.last_name, ap.full_name)::text,
    r.recipient_user_id,
    public.fn_arena_name(rp.alias, rp.username, rp.display_name,
                         rp.first_name, rp.last_name, rp.full_name)::text,
    rp.player_number::text,
    r.note
  FROM public.promo_vault_records r
  LEFT JOIN public.promo_vault_catalog c ON c.item_key = r.item_key
  LEFT JOIN public.profiles ap ON ap.id = r.actor_user_id
  LEFT JOIN public.profiles rp ON rp.id = r.recipient_user_id
  WHERE r.club_id = p_club_id
    AND (SELECT public.fn_caller_is_engine()
                OR COALESCE(public.fn_promo_vault_visible(p_club_id), false))
  ORDER BY r.created_at DESC
  LIMIT greatest(1, least(coalesce(p_limit, 100), 500));
$function$;

CREATE OR REPLACE FUNCTION public.ca_promo_vault_catalog(p_club_id uuid)
 RETURNS TABLE(item_key text, category text, label text, description text, duration_days integer, pack_size integer, tier text, diamond_cost integer, icon_key text, sort_order integer, quantity integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT
    c.item_key,
    c.category,
    c.label,
    c.description,
    c.duration_days,
    c.pack_size,
    c.tier,
    c.diamond_cost,
    c.icon_key,
    c.sort_order,
    coalesce(i.quantity, 0) AS quantity
  FROM public.promo_vault_catalog c
  LEFT JOIN public.promo_vault_inventory i
    ON i.item_key = c.item_key AND i.club_id = p_club_id
   AND (SELECT public.fn_caller_is_engine()
               OR COALESCE(public.fn_promo_vault_visible(p_club_id), false))
  WHERE c.is_active
  ORDER BY c.sort_order, c.label;
$function$;

-- 4. F5.3: the folded tournament totals join only for a leaderboard reader.
CREATE OR REPLACE FUNCTION public.fn_club_tournament_leaderboard_folded(p_club_id uuid)
 RETURNS TABLE(folded_before timestamp with time zone, user_id uuid, tournaments_played integer, wins integer, final_tables integer, itm_finishes integer, total_prizes numeric, total_buy_ins numeric, biggest_win numeric, username text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT s.folded_before, x.user_id, x.tournaments_played, x.wins, x.final_tables, x.itm_finishes,
         x.total_prizes, x.total_buy_ins, x.biggest_win, x.username
    FROM smarter_private.club_tournament_leaderboard_state s
    LEFT JOIN smarter_private.club_tournament_leaderboard_totals x
      ON x.club_id = p_club_id
     AND (SELECT public.fn_can_read_club_leaderboard(p_club_id))
   WHERE s.singleton;
$function$;

-- 5. F5.3: one guard as the first statement of each PL/pgSQL leaderboard
--    reader. The anchor is the function's single top-level BEGIN line; the
--    edit refuses unless that anchor occurs exactly once and the guard is
--    present afterwards.
DO $edit$
DECLARE
  v_anchor constant text := E'\nBEGIN\n';
  v_club_guard constant text :=
    E'\nBEGIN\n  IF NOT public.fn_can_read_club_leaderboard(p_club_id) THEN\n    RETURN;\n  END IF;\n';
  v_union_guard constant text :=
    E'\nBEGIN\n  IF NOT public.fn_can_read_union_leaderboard(p_union_id) THEN\n    RETURN;\n  END IF;\n';
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer)'::regprocedure);
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'ACCESS_RULES_ANCHOR_MISSING: fn_club_leaderboard_period_v2';
  END IF;
  EXECUTE replace(v_def, v_anchor, v_club_guard);

  v_def := pg_get_functiondef('public.fn_club_leaderboard_by_dates(uuid,text,date,date,integer,integer)'::regprocedure);
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'ACCESS_RULES_ANCHOR_MISSING: fn_club_leaderboard_by_dates';
  END IF;
  EXECUTE replace(v_def, v_anchor, v_club_guard);

  v_def := pg_get_functiondef('public.fn_club_leaderboard_period(uuid,text,text,integer)'::regprocedure);
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'ACCESS_RULES_ANCHOR_MISSING: fn_club_leaderboard_period';
  END IF;
  EXECUTE replace(v_def, v_anchor, v_club_guard);

  v_def := pg_get_functiondef('public.fn_union_leaderboard_period_v2(uuid,text,text,integer,integer)'::regprocedure);
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'ACCESS_RULES_ANCHOR_MISSING: fn_union_leaderboard_period_v2';
  END IF;
  EXECUTE replace(v_def, v_anchor, v_union_guard);

  v_def := pg_get_functiondef('public.fn_union_leaderboard_period(uuid,text,text,integer)'::regprocedure);
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'ACCESS_RULES_ANCHOR_MISSING: fn_union_leaderboard_period';
  END IF;
  EXECUTE replace(v_def, v_anchor, v_union_guard);
END
$edit$;

-- 6. Nobody without a session calls the club leaderboard directly.
REVOKE EXECUTE ON FUNCTION public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer) TO authenticated, service_role;

-- The Promo Vault readers are read by signed-in club pages only
-- (src/pages/PromoVaultPage.tsx). A visitor with no account has no club to
-- read, so the two readers are not executable without one.
REVOKE ALL ON FUNCTION public.fn_club_member_daily_profit_exact(uuid, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_club_tournament_leaderboard_folded(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_member_daily_profit_exact(uuid, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_tournament_leaderboard_folded(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.ca_promo_vault_records(uuid, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ca_promo_vault_catalog(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_promo_vault_records(uuid, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ca_promo_vault_catalog(uuid) TO authenticated, service_role;

-- 7. F2.3: a browser edit of a verified phone is saved but no longer trusted.
--    Anchored on the guard's own first statement so that the money-door list
--    that follows it (edited as recently as 2026-12-07) is carried over
--    exactly as installed.
DO $edit$
DECLARE
  v_anchor constant text :=
    E'  IF public.fn_is_service_context() THEN RETURN NEW; END IF;\n';
  v_rule constant text :=
    E'  IF public.fn_is_service_context() THEN RETURN NEW; END IF;\n'
    || E'\n'
    || E'  -- A NUMBER THE SERVER DID NOT VERIFY IS NOT A VERIFIED NUMBER (2026-12-08).\n'
    || E'  -- The text-message second factor reads profiles.phone and trusts it only\n'
    || E'  -- while phone_verified is true. A browser edit of the digits is saved,\n'
    || E'  -- and the number stops being trusted until the server verifies it again.\n'
    || E'  IF OLD.phone_verified IS TRUE\n'
    || E'     AND regexp_replace(COALESCE(NEW.phone, ''''), ''[^0-9]'', '''', ''g'')\n'
    || E'         IS DISTINCT FROM regexp_replace(COALESCE(OLD.phone, ''''), ''[^0-9]'', '''', ''g'')\n'
    || E'  THEN\n'
    || E'    NEW.phone_verified := false;\n'
    || E'  END IF;\n'
    || E'  -- The same for the mailbox: email_verified is read as proof of mailbox\n'
    || E'  -- ownership, so an address the browser typed is not a verified address.\n'
    || E'  IF OLD.email_verified IS TRUE\n'
    || E'     AND lower(btrim(COALESCE(NEW.email, ''''))) IS DISTINCT FROM lower(btrim(COALESCE(OLD.email, '''')))\n'
    || E'  THEN\n'
    || E'    NEW.email_verified := false;\n'
    || E'  END IF;\n';
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.fn_guard_profile_privileged_columns()'::regprocedure);
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'ACCESS_RULES_ANCHOR_MISSING: fn_guard_profile_privileged_columns';
  END IF;
  EXECUTE replace(v_def, v_anchor, v_rule);
  PERFORM public.fn_ca_declare_guard_redefinition('fn_guard_profile_privileged_columns', 'migration club_reports_leaderboards_and_vault_readers_check_the_caller');
END
$edit$;

-- 8. Two offline V31 validators: a fixed search_path. Both call only
--    pg_catalog built-ins and schema-qualified public functions.
ALTER FUNCTION public.fn_gto_v31_public215_cards(text, jsonb) SET search_path TO 'pg_catalog', 'public';
ALTER FUNCTION public.fn_gto_v31_public215_runtime_protocol_valid(jsonb, jsonb) SET search_path TO 'pg_catalog', 'public';

-- 9. The installed result is what this migration meant to install.
DO $post$
DECLARE
  v_sig text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer)',
    'public.fn_club_leaderboard_by_dates(uuid,text,date,date,integer,integer)',
    'public.fn_club_leaderboard_period(uuid,text,text,integer)'
  ] LOOP
    IF position('IF NOT public.fn_can_read_club_leaderboard(p_club_id) THEN' IN pg_get_functiondef(v_sig::regprocedure)) = 0 THEN
      RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: % does not ask who is calling', v_sig;
    END IF;
  END LOOP;
  FOREACH v_sig IN ARRAY ARRAY[
    'public.fn_union_leaderboard_period_v2(uuid,text,text,integer,integer)',
    'public.fn_union_leaderboard_period(uuid,text,text,integer)'
  ] LOOP
    IF position('IF NOT public.fn_can_read_union_leaderboard(p_union_id) THEN' IN pg_get_functiondef(v_sig::regprocedure)) = 0 THEN
      RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: % does not ask who is calling', v_sig;
    END IF;
  END LOOP;
  IF position('NEW.phone_verified := false;' IN pg_get_functiondef('public.fn_guard_profile_privileged_columns()'::regprocedure)) = 0
     OR position('NEW.email_verified := false;' IN pg_get_functiondef('public.fn_guard_profile_privileged_columns()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: the profile guard does not unverify an edited phone or email';
  END IF;
  IF has_function_privilege('anon', 'public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: anon can still execute fn_club_leaderboard_period_v2';
  END IF;
END
$post$;

-- 10. Each edited reader runs once before COMMIT, as the server job this
--     transaction is, for a club and a union that do not exist.
-- @probe-for: public.fn_club_leaderboard_period_v2
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_club_leaderboard_period_v2('00000000-0000-0000-0000-000000000000'::uuid, 'profit', 'weekly', 1, 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_leaderboard_by_dates
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_club_leaderboard_by_dates('00000000-0000-0000-0000-000000000000'::uuid, 'profit', NULL, NULL, 1, 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_leaderboard_period
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_club_leaderboard_period('00000000-0000-0000-0000-000000000000'::uuid, 'profit', 'weekly', 1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_union_leaderboard_period_v2
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_union_leaderboard_period_v2('00000000-0000-0000-0000-000000000000'::uuid, 'profit', 'weekly', 1, 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_union_leaderboard_period
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_union_leaderboard_period('00000000-0000-0000-0000-000000000000'::uuid, 'profit', 'weekly', 1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
