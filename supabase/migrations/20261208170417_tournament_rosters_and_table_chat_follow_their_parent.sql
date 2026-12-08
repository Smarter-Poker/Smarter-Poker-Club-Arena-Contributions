-- @install-window: daily-maintenance
-- @locks: public.tournament_players, public.tournament_registrations, public.table_chat
-- @live-proof: EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'tournament_players' AND policyname = 'tournament_players_select' AND qual ~ 'fn_ca_can_read_tournament_roster') AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'table_chat' AND policyname = 'table_chat_read_follows_its_table') AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('tournament_players', 'tournament_registrations', 'table_chat') AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND qual = 'true' AND NOT (roles = ARRAY['service_role']::name[])) AND position('fn_ca_can_read_tournament_roster' IN pg_get_viewdef('public.tournament_players_public'::regclass)) > 0
--
-- 20261208170417_tournament_rosters_and_table_chat_follow_their_parent.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- TOURNAMENT ROSTERS AND TABLE CHAT FOLLOW THEIR PARENT (2026-12-08).
-- Security review findings F5.2 and F5.9. Policies read from production on
-- 2026-12-08.
--
-- WHAT WAS WRONG:
--   F5.2  tournament_players ("tournament_players_select") and
--         tournament_registrations ("Public view registrations") were
--         SELECT ... USING (true) for every role, and the definer view
--         tournament_players_public returned every row. The parent table
--         public.tournaments is scoped: a visitor with no session reads only
--         tournaments with no club and no union, and a signed-in account reads
--         only clubs whose games it may read. The children ignored that, so
--         anyone holding the public key could read who plays in a private
--         club's tournaments, their stacks and what they won.
--   F5.9  table_chat was readable by every signed-in account for every table
--         ("chat_read_all" USING (true)), and "table_chat_insert" let any
--         signed-in account post into any table. table_chat is in the realtime
--         publication, so one unfiltered subscription streamed every table.
--
-- WHAT THIS CHANGES:
--   1. fn_ca_can_read_tournament_roster(tournament) states the parent's rule
--      once, for the CALLER: a tournament with no club and no union is public;
--      a club or union tournament is read by a signed-in account that
--      fn_poker_can_read_games admits to COALESCE(union_id, club_id), and, when
--      the tournament is private, only by an active member or the owner of its
--      club (the two conditions the tournaments policies state). A server job
--      reads everything. One primary-key lookup and at most one
--      fn_poker_can_read_games call per row; it never scans.
--   2. tournament_players and tournament_registrations: a row is read by the
--      player it is about, or by a caller who may read its tournament.
--   3. tournament_players_public stays a definer view (it must, to label the
--      rows of closed accounts) and carries the same filter in its WHERE.
--   4. fn_ca_can_read_table_chat(table) states the tables rule the same way;
--      chat is read, and posted into, only for a table the caller may read.
--
-- CALLERS TRACED (all three repositories, 2026-12-08):
--   tournament_players: the engine (service role, not subject to policies) and
--     twenty signed-in Club Arena screens, every one of them opened from a
--     tournament the caller can already read. tournament_players_public:
--     TournamentResultsPage and readTournamentStandings (signed in).
--     tournament_registrations: World Hub pages/hub/my-tournaments.js (the
--     caller's own rows). Neither table is in the realtime publication.
--   table_chat: Club Arena useTableChat and World Hub TableChatHUD (signed in,
--     a table the caller has open), HorseTableTalk and the World Hub
--     table-chat API route (service role).
--
-- WHY THE WINDOW: CREATE/DROP POLICY takes ACCESS EXCLUSIVE on
-- tournament_players, which live tournaments hold continuously, and on
-- table_chat, which play writes. CLAUDE.md section 2 rule 10.
-- Nothing here writes a row. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- 1. The parent's rule, for the caller, once.
CREATE OR REPLACE FUNCTION public.fn_ca_can_read_tournament_roster(p_tournament_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public.fn_caller_is_engine() OR EXISTS (
    SELECT 1
      FROM public.tournaments t
     WHERE t.id = p_tournament_id
       AND (
         (t.club_id IS NULL AND t.union_id IS NULL)
         OR (
           auth.uid() IS NOT NULL
           AND COALESCE(public.fn_poker_can_read_games(COALESCE(t.union_id, t.club_id)), false)
           AND (
             NOT COALESCE(t.is_private, false)
             OR t.club_id IS NULL
             OR EXISTS (
               SELECT 1 FROM public.club_members cm
                WHERE cm.club_id = t.club_id
                  AND cm.user_id = auth.uid()
                  AND cm.status = 'active'
             )
             OR EXISTS (
               SELECT 1 FROM public.clubs c
                WHERE c.id = t.club_id
                  AND (c.owner_id = auth.uid() OR c.asset = 'diamonds')
             )
           )
         )
       )
  );
$function$;

COMMENT ON FUNCTION public.fn_ca_can_read_tournament_roster(uuid) IS
  'True when the CALLER may read this tournament under the rules public.tournaments states: no club and no union is public; otherwise a signed-in account fn_poker_can_read_games admits, and for a private tournament an active member or the owner of its club. Asked by the tournament_players and tournament_registrations read policies and by tournament_players_public.';

-- anon is revoked and granted back on purpose: public tournament rosters
-- are read by signed-out visitors through policies that call this helper.
REVOKE ALL ON FUNCTION public.fn_ca_can_read_tournament_roster(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_can_read_tournament_roster(uuid) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_can_read_table_chat(p_table_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public.fn_caller_is_engine() OR (
    auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.tables t
       WHERE t.id = p_table_id
         AND (
           (t.club_id IS NULL AND t.union_id IS NULL)
           OR (
             COALESCE(public.fn_poker_can_read_games(COALESCE(t.union_id, t.club_id)), false)
             AND (
               NOT COALESCE(t.is_private, false)
               OR t.club_id IS NULL
               OR EXISTS (
                 SELECT 1 FROM public.club_members cm
                  WHERE cm.club_id = t.club_id
                    AND cm.user_id = auth.uid()
                    AND cm.status = 'active'
               )
               OR EXISTS (
                 SELECT 1 FROM public.clubs c
                  WHERE c.id = t.club_id
                    AND (c.owner_id = auth.uid() OR c.asset = 'diamonds')
               )
               OR COALESCE(public.fn_union_oversees_club(t.club_id, auth.uid()), false)
             )
           )
         )
    )
  );
$function$;

COMMENT ON FUNCTION public.fn_ca_can_read_table_chat(uuid) IS
  'True when the signed-in CALLER may read this table under the rules public.tables states. Asked by the table_chat read and post policies.';

REVOKE ALL ON FUNCTION public.fn_ca_can_read_table_chat(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_can_read_table_chat(uuid) TO authenticated, service_role;

-- 2. F5.2: the roster tables.
DROP POLICY IF EXISTS tournament_players_select ON public.tournament_players;
CREATE POLICY tournament_players_select
  ON public.tournament_players
  FOR SELECT TO public
  USING (
    user_id = (SELECT auth.uid())
    OR public.fn_ca_can_read_tournament_roster(tournament_id)
  );

DROP POLICY IF EXISTS "Public view registrations" ON public.tournament_registrations;
DROP POLICY IF EXISTS tournament_registrations_read_follows_the_tournament ON public.tournament_registrations;
CREATE POLICY tournament_registrations_read_follows_the_tournament
  ON public.tournament_registrations
  FOR SELECT TO public
  USING (
    user_id = (SELECT auth.uid())
    OR public.fn_ca_can_read_tournament_roster(tournament_id)
  );

-- 3. F5.2: the definer view returns the rows the caller may read, no others.
--    Column list and closed-account labelling are exactly as installed.
CREATE OR REPLACE VIEW public.tournament_players_public
WITH (security_invoker = false) AS
 SELECT tp.id,
    tp.tournament_id,
    tp.user_id,
        CASE
            WHEN (closed.id IS NULL) THEN tp.username
            WHEN (EXISTS ( SELECT 1
               FROM public.profiles reader
              WHERE ((reader.id = ( SELECT auth.uid() AS uid)) AND (reader.role = ANY (ARRAY['admin'::text, 'superadmin'::text, 'god'::text]))))) THEN tp.username
            ELSE closed.label
        END AS username,
    tp.chips,
    tp.status,
    tp."position",
    tp.prize,
    tp.rebuys,
    tp.add_on,
    tp.registered_at,
    tp.eliminated_at,
    tp.bounties_collected,
    tp.bounty_winnings,
    tp.mystery_bounty_value,
    tp.current_bounty,
    tp.table_id,
    tp.seat_number,
    tp.chip_count,
    tp.club_id,
    tp.is_satellite_qualifier,
    tp.rebuy_prompt_until,
    tp.push_15m_sent,
    tp.push_2m_sent,
    tp.source_satellite_id,
    tp.elimination_sequence,
    tp.terminal_closed_at
   FROM (public.tournament_players tp
     LEFT JOIN public.ca_closed_player_labels closed ON ((closed.id = tp.user_id)))
  WHERE tp.user_id = ( SELECT auth.uid() AS uid)
     OR public.fn_ca_can_read_tournament_roster(tp.tournament_id);

REVOKE ALL ON public.tournament_players_public FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.tournament_players_public TO anon, authenticated, service_role;

-- 4. F5.9: chat follows its table.
DROP POLICY IF EXISTS chat_read_all ON public.table_chat;
DROP POLICY IF EXISTS table_chat_read_follows_its_table ON public.table_chat;
CREATE POLICY table_chat_read_follows_its_table
  ON public.table_chat
  FOR SELECT TO authenticated
  USING (public.fn_ca_can_read_table_chat(table_id));

DROP POLICY IF EXISTS table_chat_insert ON public.table_chat;
CREATE POLICY table_chat_insert
  ON public.table_chat
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = (SELECT auth.uid())
    AND message_type = 'player'
    AND NOT public.fn_table_chat_is_silenced(table_id)
    AND public.fn_ca_can_read_table_chat(table_id)
  );

-- No browser role edits or deletes chat, and anon has no policy on the table.
REVOKE ALL ON public.table_chat FROM anon;
REVOKE UPDATE, DELETE ON public.table_chat FROM authenticated;

-- 5. The installed result is what this migration meant to install.
DO $post$
DECLARE
  v_open text;
BEGIN
  SELECT string_agg(tablename || '/' || policyname, ', ') INTO v_open
    FROM pg_policies
   WHERE schemaname = 'public'
     AND tablename IN ('tournament_players', 'tournament_registrations', 'table_chat')
     AND cmd IN ('SELECT', 'ALL')
     AND permissive = 'PERMISSIVE'
     AND NOT (roles = ARRAY['service_role']::name[])
     AND COALESCE(qual, 'true') !~ '(fn_ca_can_read_tournament_roster|fn_ca_can_read_table_chat)';
  IF v_open IS NOT NULL THEN
    RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: a read policy does not follow its parent: %', v_open;
  END IF;
  IF position('fn_ca_can_read_tournament_roster' IN pg_get_viewdef('public.tournament_players_public'::regclass)) = 0 THEN
    RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: tournament_players_public does not filter by the caller';
  END IF;
END
$post$;

COMMIT;
