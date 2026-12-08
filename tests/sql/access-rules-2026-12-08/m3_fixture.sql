-- Pre-fix state of the objects migration 20261208170417 touches, as read from production 2026-12-08.
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, club_id uuid, union_id uuid, is_private boolean DEFAULT false, name text);
CREATE TABLE public.tournament_players (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, user_id uuid, username text, chips integer, status text, "position" integer,
  prize numeric(15,2), rebuys integer, add_on boolean, registered_at timestamptz, eliminated_at timestamptz, bounties_collected integer, bounty_winnings numeric(15,2),
  mystery_bounty_value numeric(15,2), current_bounty numeric, table_id uuid, seat_number integer, chip_count numeric, club_id uuid, is_satellite_qualifier boolean,
  rebuy_prompt_until timestamptz, push_15m_sent boolean, push_2m_sent boolean, source_satellite_id uuid, elimination_sequence bigint, terminal_closed_at timestamptz);
CREATE TABLE public.tournament_registrations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, user_id uuid, status text, prize_amount integer, display_name text);
CREATE TABLE public.tables (id uuid PRIMARY KEY, club_id uuid, union_id uuid, is_private boolean DEFAULT false, tournament_id uuid);
CREATE TABLE public.table_chat (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, user_id uuid, message text, message_type text, display_name text, avatar_url text, created_at timestamptz DEFAULT now());
CREATE FUNCTION public.fn_table_chat_is_silenced(uuid) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
CREATE VIEW public.ca_closed_player_labels WITH (security_invoker = false) AS
 SELECT p.id, COALESCE(NULLIF(btrim(p.username), ''), 'Player') AS label FROM profiles p
  WHERE p.status = 'deleted' AND p.is_horse IS NOT TRUE AND EXISTS (SELECT 1 FROM tournament_players tp WHERE tp.user_id = p.id);
CREATE VIEW public.tournament_players_public WITH (security_invoker = false) AS
 SELECT tp.id, tp.tournament_id, tp.user_id,
        CASE WHEN closed.id IS NULL THEN tp.username
             WHEN EXISTS (SELECT 1 FROM profiles reader WHERE reader.id = (SELECT auth.uid()) AND reader.role = ANY (ARRAY['admin','superadmin','god'])) THEN tp.username
             ELSE closed.label END AS username,
    tp.chips, tp.status, tp."position", tp.prize, tp.rebuys, tp.add_on, tp.registered_at, tp.eliminated_at, tp.bounties_collected, tp.bounty_winnings,
    tp.mystery_bounty_value, tp.current_bounty, tp.table_id, tp.seat_number, tp.chip_count, tp.club_id, tp.is_satellite_qualifier, tp.rebuy_prompt_until,
    tp.push_15m_sent, tp.push_2m_sent, tp.source_satellite_id, tp.elimination_sequence, tp.terminal_closed_at
   FROM tournament_players tp LEFT JOIN ca_closed_player_labels closed ON closed.id = tp.user_id;
ALTER TABLE public.tournaments ENABLE ROW LEVEL SECURITY; ALTER TABLE public.tournament_players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tournament_registrations ENABLE ROW LEVEL SECURITY; ALTER TABLE public.tables ENABLE ROW LEVEL SECURITY; ALTER TABLE public.table_chat ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.tournaments, public.tournament_players, public.tournament_registrations, public.tournament_players_public, public.ca_closed_player_labels, public.tables TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.table_chat TO anon, authenticated;
GRANT SELECT ON public.profiles TO anon, authenticated;
CREATE POLICY tournament_players_select ON public.tournament_players FOR SELECT TO public USING (true);
CREATE POLICY a_closed_persons_rows_are_read_through_the_public_view ON public.tournament_players AS RESTRICTIVE FOR SELECT TO authenticated
  USING ((SELECT fn_is_platform_admin()) OR NOT EXISTS (SELECT 1 FROM ca_closed_player_labels closed WHERE closed.id = tournament_players.user_id));
CREATE POLICY a_closed_persons_rows_are_read_through_the_public_view_anon ON public.tournament_players AS RESTRICTIVE FOR SELECT TO anon
  USING (NOT EXISTS (SELECT 1 FROM ca_closed_player_labels closed WHERE closed.id = tournament_players.user_id));
CREATE POLICY "Public view registrations" ON public.tournament_registrations FOR SELECT TO public USING (true);
CREATE POLICY chat_read_all ON public.table_chat FOR SELECT TO authenticated USING (true);
CREATE POLICY table_chat_insert ON public.table_chat FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()) AND message_type = 'player' AND NOT fn_table_chat_is_silenced(table_id));

INSERT INTO profiles (id, role, username, status) VALUES
 ('a0000000-0000-0000-0000-000000000001', NULL, 'a_owner', NULL), ('a0000000-0000-0000-0000-000000000002', NULL, 'a_member', NULL),
 ('a0000000-0000-0000-0000-000000000003', NULL, 'a_closed', 'deleted'),
 ('b0000000-0000-0000-0000-000000000001', NULL, 'b_member', NULL), ('c0000000-0000-0000-0000-000000000001', NULL, 'stranger', NULL),
 ('d0000000-0000-0000-0000-000000000001', NULL, 'd_union_sibling', NULL),
 ('e0000000-0000-0000-0000-000000000001', NULL, 'a_horse', NULL);
UPDATE profiles SET is_horse = true WHERE username = 'a_horse';
INSERT INTO clubs (id, club_id, name, owner_id, is_union) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000000', 111, 'Club A', 'a0000000-0000-0000-0000-000000000001', false),
 ('bbbbbbbb-0000-0000-0000-000000000000', 222, 'Club B', 'b0000000-0000-0000-0000-000000000009', false),
 ('dddddddd-0000-0000-0000-000000000000', 333, 'Club D', 'd0000000-0000-0000-0000-000000000009', false),
 ('eeeeeeee-0000-0000-0000-000000000000', 900, 'Union U', 'd0000000-0000-0000-0000-000000000009', true);
INSERT INTO union_clubs VALUES ('eeeeeeee-0000-0000-0000-000000000000', 'aaaaaaaa-0000-0000-0000-000000000000'), ('eeeeeeee-0000-0000-0000-000000000000', 'dddddddd-0000-0000-0000-000000000000');
INSERT INTO club_members (club_id, user_id, role, status) VALUES
 ('aaaaaaaa-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000001', 'owner', 'active'),
 ('aaaaaaaa-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000002', 'member', 'active'),
 ('aaaaaaaa-0000-0000-0000-000000000000', 'e0000000-0000-0000-0000-000000000001', 'member', 'active'),
 ('bbbbbbbb-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-000000000001', 'member', 'active'),
 ('dddddddd-0000-0000-0000-000000000000', 'd0000000-0000-0000-0000-000000000001', 'member', 'active');
-- T1: club A, T2: platform (no club), T3: union U event, T4: club A private.
INSERT INTO tournaments (id, club_id, union_id, is_private, name) VALUES
 ('10000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000000', NULL, false, 'Club A daily'),
 ('10000000-0000-0000-0000-000000000002', NULL, NULL, false, 'Platform freeroll'),
 ('10000000-0000-0000-0000-000000000003', 'eeeeeeee-0000-0000-0000-000000000000', 'eeeeeeee-0000-0000-0000-000000000000', false, 'Union event'),
 ('10000000-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-000000000000', NULL, true, 'Club A private');
INSERT INTO tournament_players (tournament_id, user_id, username, chips, prize) VALUES
 ('10000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', 'a_member', 5000, 120),
 ('10000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001', 'a_horse', 7000, 300),
 ('10000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000003', 'a_closed', 0, 0),
 ('10000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 'b_member_former', 0, 0),
 ('10000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000001', 'stranger', 1000, 0),
 ('10000000-0000-0000-0000-000000000003', 'd0000000-0000-0000-0000-000000000001', 'd_union_sibling', 2000, 0),
 ('10000000-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-000000000002', 'a_member', 900, 0);
INSERT INTO tournament_registrations (tournament_id, user_id, status, prize_amount) VALUES
 ('10000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', 'registered', 120),
 ('10000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000001', 'registered', 0);
INSERT INTO tables (id, club_id, union_id, is_private) VALUES
 ('20000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000000', NULL, false),
 ('20000000-0000-0000-0000-000000000002', NULL, NULL, false);
INSERT INTO table_chat (table_id, user_id, message, message_type) VALUES
 ('20000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', 'club a talk', 'player'),
 ('20000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000001', 'platform talk', 'player');
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
