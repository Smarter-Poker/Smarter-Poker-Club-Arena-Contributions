-- Catalog readback for the 2026-12-08 access-rule migrations. Read-only.
--   bash scripts/dev/rehearse-migration.sh tests/sql/access-rules-2026-12-08/verify.sql --wait
-- Every row must read ok = true. Rows 12 to 14 belong to the daily-maintenance
-- window file and read false until it has installed.
SELECT n, what, ok FROM (VALUES
 (1, 'club leaderboard v2 asks who is calling',
     position('fn_can_read_club_leaderboard(p_club_id)' IN pg_get_functiondef('public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer)'::regprocedure)) > 0),
 (2, 'union leaderboard v2 asks who is calling',
     position('fn_can_read_union_leaderboard(p_union_id)' IN pg_get_functiondef('public.fn_union_leaderboard_period_v2(uuid,text,text,integer,integer)'::regprocedure)) > 0),
 (3, 'daily profit report asks who is calling',
     position('ca_can_read_club_production' IN pg_get_functiondef('public.fn_club_member_daily_profit_exact(uuid,date)'::regprocedure)) > 0),
 (4, 'vault records ask who is calling',
     position('fn_promo_vault_visible' IN pg_get_functiondef('public.ca_promo_vault_records(uuid,integer)'::regprocedure)) > 0),
 (5, 'anon cannot execute the club leaderboard',
     NOT has_function_privilege('anon', 'public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer)', 'EXECUTE')),
 (6, 'profile guard unverifies an edited phone and email',
     position('NEW.phone_verified := false;' IN pg_get_functiondef('public.fn_guard_profile_privileged_columns()'::regprocedure)) > 0
     AND position('NEW.email_verified := false;' IN pg_get_functiondef('public.fn_guard_profile_privileged_columns()'::regprocedure)) > 0),
 (7, 'messenger join policy replaced',
     EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'messenger_participants' AND policyname = 'messenger_participants_added_by_creator_or_admin')
     AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'messenger_participants' AND policyname = 'Users can join conversations')),
 (8, 'staff credentials not selectable by a browser role',
     NOT has_column_privilege('authenticated', 'public.commander_staff', 'pin_hash', 'SELECT')
     AND NOT has_column_privilege('authenticated', 'public.commander_staff', 'id_number', 'SELECT')
     AND has_column_privilege('anon', 'public.commander_staff', 'venue_id', 'SELECT')),
 (9, 'staff-only Commander tables closed to anon',
     NOT has_table_privilege('anon', 'public.commander_shift_handoffs', 'SELECT')
     AND NOT has_table_privilege('anon', 'public.commander_venue_settings', 'SELECT')),
 (10, 'players do not write Commander rows from the browser',
     NOT has_table_privilege('authenticated', 'public.commander_waitlist', 'UPDATE')
     AND NOT has_table_privilege('authenticated', 'public.commander_tournament_entries', 'UPDATE')),
 (11, 'second factor is server-written and its secrets unreadable',
     NOT has_any_column_privilege('authenticated', 'public.user_mfa_factors', 'INSERT, UPDATE')
     AND NOT has_column_privilege('authenticated', 'public.user_mfa_factors', 'secret', 'SELECT')
     AND has_column_privilege('authenticated', 'public.user_mfa_factors', 'enabled', 'SELECT')),
 (12, 'WINDOW: roster policies follow the tournament',
     NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('tournament_players', 'tournament_registrations')
                  AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND qual = 'true' AND NOT (roles = ARRAY['service_role']::name[]))),
 (13, 'WINDOW: the public roster view filters by the caller',
     position('fn_ca_can_read_tournament_roster' IN pg_get_viewdef('public.tournament_players_public'::regclass)) > 0),
 (14, 'WINDOW: table chat follows its table',
     EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'table_chat' AND policyname = 'table_chat_read_follows_its_table')
     AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'table_chat' AND policyname = 'chat_read_all'))
) AS v(n, what, ok) ORDER BY n;
