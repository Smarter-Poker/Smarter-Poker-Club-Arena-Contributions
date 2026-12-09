-- @install-window: daily-maintenance
-- @locks: public.table_seats, public.hand_history
-- @live-proof: array_to_string((SELECT reloptions FROM pg_class WHERE oid = 'public.hand_history_for_viewer'::regclass), ',') ~ 'security_invoker=false' AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'table_seats' AND policyname = 'seat_identity_stays_anonymous' AND permissive = 'RESTRICTIVE' AND qual ~ 'fn_ca_seat_identity_visible') AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'hand_history' AND policyname = 'anonymous_hands_are_read_through_the_viewer' AND permissive = 'RESTRICTIVE' AND qual ~ 'fn_ca_hand_is_anonymous')
--
-- 20261208201147_anonymous_seats_and_hands_close_their_direct_reads.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- ANONYMOUS SEATS AND HANDS CLOSE THEIR DIRECT READS (2026-12-08).
-- Security review F4.3, the database half the engine fix does not reach.
-- Policies read from production's catalog on 2026-12-08 (no user rows).
--
-- WHAT WAS WRONG:
--   table_seats: "seat_read_with_table_or_own" lets a signed-in account read
--   every seat row of every table it may read, user_id included. At an
--   anonymous table (tables.is_anonymous) that names every seat the engine
--   now shows only as "Player <seat>" with an aliased id.
--   hand_history: "hand_history_authenticated_select" lets a participant read
--   the raw players[].userId of every other seat of an anonymous hand.
--
-- WHAT THIS CHANGES:
--   1. fn_ca_seat_identity_visible(table, user): a seat row is visible when it
--      is the caller's own, or its table is not anonymous, or the caller runs
--      the table's club (owner, co-owner, admin), oversees its union, or is a
--      platform admin, or is a server job. One primary-key lookup on tables
--      for the ordinary case.
--   2. A RESTRICTIVE policy on table_seats asks (1). The permissive policies
--      are untouched: a seat row still needs a table the caller may read.
--   3. A RESTRICTIVE policy on hand_history refuses an anonymous hand
--      (fn_ca_hand_is_anonymous, installed by 20261208201041) to a browser
--      role. The participant reads it through public.hand_history_for_viewer,
--      which aliases every other seat; ca_table_review_hands and
--      ca_own_hand_history_by_club already alias. Ordinary hands are unchanged.
--   Horses and people are treated identically: nothing here reads is_horse.
--
-- CALLERS TRACED (all three repositories, 2026-12-08):
--   table_seats, signed-in browser: twenty-six reads of the caller's own row
--   (unchanged); other players' rows are read by TablePage (mount restore,
--   seat-first roster, sit-out poll: the engine snapshot is the authority for
--   other seats and repairs them, and at an anonymous table its ids are aliases
--   that never matched these rows anyway), GameLobbyPanel's seat map (no
--   longer drawn for an anonymous table, it showed each seat's picture),
--   TableService.getSeatedPlayers (staff screens; staff keep the rows),
--   FriendSuggestionService and the noted-players lobby filter (both already
--   skip anonymous tables, now enforced). The engine, World Hub API routes and
--   Commander read with the service role (unaffected). table_seats is not in
--   the realtime publication.
--   hand_history: see 20261208201041. World Hub browser components that read
--   hand_history directly keep ordinary hands and lose anonymous ones until
--   they read hand_history_for_viewer.
--
-- WHY THE WINDOW: CREATE POLICY takes ACCESS EXCLUSIVE on table_seats and
-- hand_history, which play holds continuously. CLAUDE.md section 2 rule 10.
-- Nothing here writes a row. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- 0. The reader this file relies on is installed.
DO $need$
BEGIN
  IF to_regprocedure('public.fn_ca_hand_is_anonymous(jsonb,uuid)') IS NULL
     OR to_regclass('public.hand_history_for_viewer') IS NULL THEN
    RAISE EXCEPTION 'ANONYMOUS_READS_PREREQUISITE: 20261208201041 is not installed'
      USING ERRCODE = '55000';
  END IF;
END
$need$;

-- 1. Who may see which seat row's account.
CREATE OR REPLACE FUNCTION public.fn_ca_seat_identity_visible(p_table_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    (p_user_id IS NOT NULL AND p_user_id = auth.uid())
    OR public.fn_caller_is_engine()
    OR NOT COALESCE((SELECT t.is_anonymous FROM public.tables t WHERE t.id = p_table_id), false)
    OR (
      auth.uid() IS NOT NULL
      AND (
        EXISTS (
          SELECT 1 FROM public.tables t
           WHERE t.id = p_table_id
             AND t.club_id IS NOT NULL
             AND (
               COALESCE(public.fn_ca_is_club_staff(t.club_id, auth.uid()), false)
               OR COALESCE(public.fn_union_oversees_club(t.club_id, auth.uid()), false)
             )
        )
        OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin)
      )
    );
$function$;
COMMENT ON FUNCTION public.fn_ca_seat_identity_visible(uuid, uuid) IS
  'True when the CALLER may see which account holds this seat: its own seat, a table that is not anonymous, the club''s owner or admins, its union''s overseer, a platform admin, or a server job. Asked by the restrictive policy seat_identity_stays_anonymous on table_seats.';
REVOKE ALL ON FUNCTION public.fn_ca_seat_identity_visible(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_seat_identity_visible(uuid, uuid) TO authenticated, service_role;

-- 2. table_seats.
DROP POLICY IF EXISTS seat_identity_stays_anonymous ON public.table_seats;
CREATE POLICY seat_identity_stays_anonymous ON public.table_seats
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (public.fn_ca_seat_identity_visible(table_id, user_id));

-- 3. hand_history.
-- The participant's reader runs with its owner's rights. Production's event
-- trigger trg_new_view_respects_the_caller made hand_history_for_viewer
-- security_invoker when 20261208201041 created it, so under the restriction
-- below it would read the raw table as the participant and lose every
-- anonymous hand. The view keeps its own participant rule (players contains
-- the caller) and aliases every other seat, so owner's rights add no reach.
-- Same pattern as 20261208170417 (tournament_players_public).
ALTER VIEW public.hand_history_for_viewer SET (security_invoker = false);

DROP POLICY IF EXISTS anonymous_hands_are_read_through_the_viewer ON public.hand_history;
CREATE POLICY anonymous_hands_are_read_through_the_viewer ON public.hand_history
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (NOT public.fn_ca_hand_is_anonymous(players, table_id));

-- 4. Postconditions.
DO $post$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'table_seats'
                  AND policyname = 'seat_identity_stays_anonymous' AND permissive = 'RESTRICTIVE') THEN
    RAISE EXCEPTION 'ANONYMOUS_READS_POSTCONDITION: table_seats restriction missing';
  END IF;
  IF COALESCE(array_to_string((SELECT reloptions FROM pg_class WHERE oid = 'public.hand_history_for_viewer'::regclass), ','), '') !~ 'security_invoker=false' THEN
    RAISE EXCEPTION 'ANONYMOUS_READS_POSTCONDITION: the participant reader would read anonymous hands with the caller''s rights';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'hand_history'
                  AND policyname = 'anonymous_hands_are_read_through_the_viewer' AND permissive = 'RESTRICTIVE') THEN
    RAISE EXCEPTION 'ANONYMOUS_READS_POSTCONDITION: hand_history restriction missing';
  END IF;
END
$post$;

COMMIT;
