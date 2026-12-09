-- Pre-fix policies and grants as read from production on 2026-12-08, and the
-- scratch rows the cases read. A = viewer, B = another person, H = a horse,
-- O = club owner, S = an observer of a Lightning room. TA is anonymous, TO not.
REVOKE ALL ON FUNCTION public.ca_table_review_hands(uuid,uuid[],bigint,integer,text,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ca_own_hand_history_by_club(uuid,uuid,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ca_table_review_hands(uuid,uuid[],bigint,integer,text,integer), public.ca_own_hand_history_by_club(uuid,uuid,integer,integer) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_player_session_live(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_ca_player_session_live(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_tournament_stats(uuid,integer,integer) TO PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.table_seats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hand_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY tables_read ON public.tables FOR SELECT TO authenticated USING (true);
CREATE POLICY "Service role manages" ON public.table_seats FOR ALL TO service_role USING (true);
CREATE POLICY seat_read_with_table_or_own ON public.table_seats FOR SELECT TO authenticated
  USING ((user_id = (SELECT auth.uid())) OR (EXISTS (SELECT 1 FROM tables t WHERE t.id = table_seats.table_id)));
CREATE POLICY "Service role manages" ON public.hand_history FOR ALL TO service_role USING (true);
CREATE POLICY hand_history_authenticated_select ON public.hand_history FOR SELECT TO authenticated
  USING (players @> jsonb_build_array(jsonb_build_object('userId', ((SELECT auth.uid()))::text)));
GRANT SELECT ON public.tables, public.table_seats, public.hand_history, public.profiles, public.tournaments, public.tournament_players TO anon, authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;

INSERT INTO profiles (id, username, is_horse) VALUES
 ('a0000000-0000-4000-8000-000000000001', 'alice', false),
 ('b0000000-0000-4000-8000-000000000001', 'bob', false),
 ('e0000000-0000-4000-8000-000000000001', 'horsey', true),
 ('0a000000-0000-4000-8000-000000000001', 'owner', false),
 ('5a000000-0000-4000-8000-000000000001', 'watcher', false);
INSERT INTO clubs (id, owner_id) VALUES ('cccccccc-0000-4000-8000-000000000000', '0a000000-0000-4000-8000-000000000001');
INSERT INTO club_members (club_id, user_id, role, status) VALUES
 ('cccccccc-0000-4000-8000-000000000000', 'a0000000-0000-4000-8000-000000000001', 'member', 'active'),
 ('cccccccc-0000-4000-8000-000000000000', 'b0000000-0000-4000-8000-000000000001', 'member', 'active'),
 ('cccccccc-0000-4000-8000-000000000000', 'e0000000-0000-4000-8000-000000000001', 'member', 'active'),
 ('cccccccc-0000-4000-8000-000000000000', '0a000000-0000-4000-8000-000000000001', 'owner', 'active');
INSERT INTO tables (id, club_id, is_anonymous) VALUES
 ('7a000000-0000-4000-8000-000000000001', 'cccccccc-0000-4000-8000-000000000000', true),
 ('70000000-0000-4000-8000-000000000001', 'cccccccc-0000-4000-8000-000000000000', false);
INSERT INTO table_seats (table_id, user_id, seat_number) VALUES
 ('7a000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 1),
 ('7a000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 2),
 ('7a000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-000000000001', 3),
 ('70000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 1),
 ('70000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 2);
-- HA: an anonymous hand written before the engine stamped seat names (real names stored).
-- HS: an anonymous hand on the ordinary table, stamped by the engine (players[].anonymous).
-- HO: an ordinary hand.
INSERT INTO hand_history (id, table_id, hand_number, winner_name, summary, players, actions, winners, showdown) VALUES
 ('11111111-0000-4000-8000-0000000000a1', '7a000000-0000-4000-8000-000000000001', 5, 'bob', 'bob wins',
  '[{"userId":"a0000000-0000-4000-8000-000000000001","username":"alice","seat":1,"avatar_url":"a.png"},
    {"userId":"b0000000-0000-4000-8000-000000000001","username":"bob","seat":2,"avatar_url":"b.png","equipped_frame":"gold"},
    {"userId":"e0000000-0000-4000-8000-000000000001","username":"horsey","seat":3,"avatar_url":"h.png"}]',
  '[{"userId":"b0000000-0000-4000-8000-000000000001","action":"raise","amount":4},{"userId":"e0000000-0000-4000-8000-000000000001","action":"call","amount":4},{"userId":"a0000000-0000-4000-8000-000000000001","action":"fold"}]',
  '[{"userId":"b0000000-0000-4000-8000-000000000001","name":"bob","amount":10,"hand":{"name":"Full House"}}]',
  '{"revealed":{"b0000000-0000-4000-8000-000000000001":["As","Ad"]}}'),
 ('11111111-0000-4000-8000-0000000000b2', '70000000-0000-4000-8000-000000000001', 6, NULL, NULL,
  '[{"userId":"a0000000-0000-4000-8000-000000000001","username":"Player 1","seat":1,"anonymous":true},
    {"userId":"e0000000-0000-4000-8000-000000000001","username":"Player 3","seat":3,"anonymous":true}]',
  '[{"userId":"e0000000-0000-4000-8000-000000000001","action":"check"}]', '[]', NULL),
 ('11111111-0000-4000-8000-0000000000c3', '70000000-0000-4000-8000-000000000001', 7, 'bob', 'bob wins',
  '[{"userId":"a0000000-0000-4000-8000-000000000001","username":"alice","seat":1},{"userId":"b0000000-0000-4000-8000-000000000001","username":"bob","seat":2}]',
  '[]', '[{"userId":"b0000000-0000-4000-8000-000000000001","name":"bob","amount":3}]', NULL);
INSERT INTO ca_hand_facts (hand_id, user_id, club_id) VALUES
 ('11111111-0000-4000-8000-0000000000a1', 'a0000000-0000-4000-8000-000000000001', 'cccccccc-0000-4000-8000-000000000000'),
 ('11111111-0000-4000-8000-0000000000c3', 'a0000000-0000-4000-8000-000000000001', 'cccccccc-0000-4000-8000-000000000000');
INSERT INTO ca_observed_hands (viewer_id, table_id, hand_id, hand_number) VALUES
 ('5a000000-0000-4000-8000-000000000001', '7a000000-0000-4000-8000-000000000001', '11111111-0000-4000-8000-0000000000a1', 5);
INSERT INTO auth.sessions (id, user_id, not_after) VALUES
 ('5e000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', NULL),
 ('5e000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', now() - interval '1 hour');

-- Realtime (F5.8).
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON realtime.messages TO authenticated;
GRANT USAGE ON SEQUENCE realtime.messages_id_seq TO authenticated;
INSERT INTO realtime.messages (topic, extension) VALUES
 ('table-voice:70000000-0000-4000-8000-000000000001', 'presence'),
 ('club:cccccccc-0000-4000-8000-000000000000', 'presence');
INSERT INTO table_seats (table_id, user_id, seat_number) VALUES ('70000000-0000-4000-8000-000000000001', '0a000000-0000-4000-8000-000000000001', 3);
-- (the owner holds seat 3 at TO and is silenced there by the stub)
CREATE FUNCTION t.rt(p_topic text, p_op text, p_ext text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v int;
BEGIN
  PERFORM set_config('realtime.topic', p_topic, true);
  IF p_op = 'read' THEN
    SELECT count(*) INTO v FROM realtime.messages WHERE topic = p_topic AND extension = p_ext;
    RETURN v::text;
  END IF;
  INSERT INTO realtime.messages (topic, extension) VALUES (p_topic, p_ext);
  RETURN 'sent';
END $f$;
GRANT EXECUTE ON FUNCTION t.rt(text, text, text) TO PUBLIC;
