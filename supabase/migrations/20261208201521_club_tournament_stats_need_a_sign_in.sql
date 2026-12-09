-- 20261208201521_club_tournament_stats_need_a_sign_in.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- CLUB TOURNAMENT STATS NEED A SIGN-IN (2026-12-08). Security review,
-- fn_club_tournament_stats executable by anon and PUBLIC.
-- Grants read from production's catalog on 2026-12-08:
--   {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}
--
-- WHAT WAS WRONG:
--   fn_club_tournament_stats(club, limit, offset) returns every player's
--   tournaments played, wins, final tables, cash finishes, total prizes, ROI
--   and biggest win for a club, with each player's id, username and avatar.
--   PUBLIC and anon could execute it, so a visitor with only the public key
--   could ask for any club id. Its live half reads under the caller's own row
--   security, but its folded half (fn_club_tournament_leaderboard_folded, a
--   definer reader) answered without a caller check until 20261208170403.
--
-- WHAT AN ANONYMOUS VISITOR LEGITIMATELY SEES: nothing from this function.
--   Its one caller is LeaderboardService.getClubTournamentStats, used only by
--   the signed-in Club Leaderboard page (src/pages/LeaderboardPage.tsx) for a
--   club the viewer selected. No World Hub or Commander code calls it, and a
--   visitor's own row security already hides every club tournament from it.
--
-- WHAT THIS CHANGES: EXECUTE withdrawn from PUBLIC and anon; authenticated and
--   service_role keep it. The body is untouched. GRANT/REVOKE takes no table
--   lock and triggers no schema reload. periodic-work: none added.
--
-- @live-proof: NOT has_function_privilege('anon', 'public.fn_club_tournament_stats(uuid,integer,integer)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_club_tournament_stats(uuid,integer,integer)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

REVOKE EXECUTE ON FUNCTION public.fn_club_tournament_stats(uuid, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_tournament_stats(uuid, integer, integer) TO authenticated, service_role;

DO $post$
BEGIN
  IF has_function_privilege('anon', 'public.fn_club_tournament_stats(uuid,integer,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'TOURNAMENT_STATS_POSTCONDITION: anon can still execute fn_club_tournament_stats';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.fn_club_tournament_stats(uuid,integer,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'TOURNAMENT_STATS_POSTCONDITION: the signed-in leaderboard lost fn_club_tournament_stats';
  END IF;
END
$post$;

COMMIT;
