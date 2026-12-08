-- Pre-fix state of the objects migration 20261208170409 touches, as read from production 2026-12-08.
CREATE TABLE public.messenger_conversations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), type text, title text, created_by uuid);
CREATE TABLE public.messenger_participants (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid, user_id uuid, role text DEFAULT 'member',
  joined_at timestamptz DEFAULT now(), last_read_at timestamptz, is_muted boolean, created_at timestamptz DEFAULT now(), settings jsonb, last_read_message_id uuid);
CREATE TABLE public.messenger_messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid, sender_id uuid, body text);
ALTER TABLE public.messenger_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messenger_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messenger_messages ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.messenger_conversations, public.messenger_participants, public.messenger_messages TO anon, authenticated;
CREATE FUNCTION public.fn_user_in_conversation(p_conversation_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
  SELECT EXISTS(SELECT 1 FROM public.messenger_participants mp WHERE mp.conversation_id = p_conversation_id AND mp.user_id = (SELECT auth.uid())); $f$;
CREATE FUNCTION public.fn_user_is_conversation_admin(p_conversation_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
  SELECT EXISTS(SELECT 1 FROM public.messenger_participants mp WHERE mp.conversation_id = p_conversation_id AND mp.user_id = (SELECT auth.uid()) AND mp.role IN ('owner', 'admin')); $f$;
CREATE POLICY "Users can create conversations" ON public.messenger_conversations FOR INSERT TO public WITH CHECK (created_by = (SELECT auth.uid()));
CREATE POLICY "Users can view own conversations" ON public.messenger_conversations FOR SELECT TO public USING (id IN (SELECT conversation_id FROM messenger_participants WHERE user_id = (SELECT auth.uid())));
CREATE POLICY "Users can join conversations" ON public.messenger_participants FOR INSERT TO public WITH CHECK (user_id = (SELECT auth.uid()));
CREATE POLICY "Users can update own participations" ON public.messenger_participants FOR UPDATE TO public USING ((SELECT auth.uid()) = user_id);
CREATE POLICY "Users can view conversation participants" ON public.messenger_participants FOR SELECT TO public USING (fn_user_in_conversation(conversation_id));
CREATE POLICY "Admins can manage participants" ON public.messenger_participants FOR DELETE TO public USING (fn_user_is_conversation_admin(conversation_id));
CREATE POLICY "Users can view conversation messages" ON public.messenger_messages FOR SELECT TO public USING (conversation_id IN (SELECT conversation_id FROM messenger_participants WHERE user_id = (SELECT auth.uid())));

CREATE TABLE public.commander_staff (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, user_id uuid, role text, permissions jsonb, pin_code text, is_active boolean DEFAULT true,
  hired_at timestamptz, created_at timestamptz DEFAULT now(), display_name text, email text, phone text, member_id uuid, qr_code text, id_type text, id_number text, id_state text,
  id_expiry date, photo_url text, date_of_birth date, linked_user_id uuid, pin_hash text);
CREATE FUNCTION public.fn_user_is_active_staff_at_venue(p_venue_id integer) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
  SELECT EXISTS(SELECT 1 FROM public.commander_staff cs WHERE cs.venue_id = p_venue_id AND cs.user_id = (SELECT auth.uid()) AND cs.is_active = true); $f$;
CREATE FUNCTION public.fn_user_is_venue_manager(p_venue_id integer) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
  SELECT EXISTS(SELECT 1 FROM public.commander_staff cs WHERE cs.venue_id = p_venue_id AND cs.user_id = (SELECT auth.uid()) AND cs.role IN ('owner', 'manager') AND cs.is_active = true); $f$;
CREATE TABLE public.commander_shift_handoffs (id uuid DEFAULT gen_random_uuid(), venue_id integer, notes text);
CREATE TABLE public.commander_staff_shifts (id uuid DEFAULT gen_random_uuid(), venue_id text, staff_name text);
CREATE TABLE public.commander_time_clock (id uuid DEFAULT gen_random_uuid(), venue_id bigint, staff_id uuid, hours_worked numeric);
CREATE TABLE public.commander_seat_preferences (id uuid DEFAULT gen_random_uuid(), player_id uuid, venue_id integer, notes text);
CREATE TABLE public.commander_venue_settings (venue_id bigint PRIMARY KEY, room_open boolean, time_billing_rate numeric);
CREATE TABLE public.commander_tournaments (id uuid PRIMARY KEY, venue_id integer);
CREATE TABLE public.commander_waitlist (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, player_id uuid, position integer, status text);
CREATE TABLE public.commander_tournament_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, player_id uuid, status text, payout_amount numeric, payout_status text);
CREATE TABLE public.commander_player_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, player_id uuid, comps_earned integer);
CREATE TABLE public.commander_comp_redemptions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id integer, player_id uuid, cash_value numeric, status text);
CREATE TABLE public.commander_promotions (id uuid DEFAULT gen_random_uuid(), venue_id integer, is_active boolean, title text);
DO $d$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['commander_staff','commander_shift_handoffs','commander_staff_shifts','commander_time_clock','commander_seat_preferences','commander_venue_settings',
    'commander_tournaments','commander_waitlist','commander_tournament_entries','commander_player_sessions','commander_comp_redemptions','commander_promotions'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP; END $d$;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.commander_staff, public.commander_player_sessions, public.commander_comp_redemptions TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.commander_waitlist, public.commander_tournament_entries TO authenticated;
GRANT SELECT ON public.commander_shift_handoffs, public.commander_staff_shifts, public.commander_time_clock, public.commander_seat_preferences, public.commander_venue_settings,
  public.commander_tournaments, public.commander_promotions TO anon, authenticated;
CREATE POLICY captain_staff_select ON public.commander_staff FOR SELECT TO public USING (user_id = (SELECT auth.uid()) OR fn_user_is_active_staff_at_venue(venue_id));
CREATE POLICY captain_staff_insert ON public.commander_staff FOR INSERT TO public WITH CHECK (fn_user_is_venue_manager(venue_id));
CREATE POLICY captain_staff_update ON public.commander_staff FOR UPDATE TO public USING (fn_user_is_venue_manager(venue_id));
CREATE POLICY commander_shift_handoffs_select ON public.commander_shift_handoffs FOR SELECT TO public USING (true);
CREATE POLICY commander_staff_shifts_select ON public.commander_staff_shifts FOR SELECT TO public USING (true);
CREATE POLICY commander_time_clock_select ON public.commander_time_clock FOR SELECT TO public USING (true);
CREATE POLICY commander_seat_preferences_select ON public.commander_seat_preferences FOR SELECT TO public USING (true);
CREATE POLICY commander_venue_settings_select ON public.commander_venue_settings FOR SELECT TO public USING (true);
CREATE POLICY tournaments_read ON public.commander_tournaments FOR SELECT TO public USING (true);
-- A policy on another Commander table that reads commander_staff as the querying role (47 exist in production).
CREATE POLICY promotions_select ON public.commander_promotions FOR SELECT TO public
  USING (is_active OR venue_id IN (SELECT commander_staff.venue_id FROM commander_staff WHERE commander_staff.user_id = (SELECT auth.uid()) AND commander_staff.is_active = true));
CREATE POLICY captain_waitlist_select ON public.commander_waitlist FOR SELECT TO authenticated USING (player_id = (SELECT auth.uid()) OR venue_id IN (SELECT cs.venue_id FROM commander_staff cs WHERE cs.user_id = (SELECT auth.uid()) AND cs.is_active = true));
CREATE POLICY captain_waitlist_update ON public.commander_waitlist FOR UPDATE TO public USING (player_id = (SELECT auth.uid()) OR venue_id IN (SELECT commander_staff.venue_id FROM commander_staff WHERE commander_staff.user_id = (SELECT auth.uid()) AND commander_staff.is_active = true));
CREATE POLICY captain_entries_select ON public.commander_tournament_entries FOR SELECT TO authenticated USING (player_id = (SELECT auth.uid()) OR tournament_id IN (SELECT ct.id FROM commander_tournaments ct WHERE ct.venue_id IN (SELECT cs.venue_id FROM commander_staff cs WHERE cs.user_id = (SELECT auth.uid()) AND cs.is_active = true)));
CREATE POLICY captain_entries_update ON public.commander_tournament_entries FOR UPDATE TO public USING (player_id = (SELECT auth.uid()) OR tournament_id IN (SELECT ct.id FROM commander_tournaments ct WHERE ct.venue_id IN (SELECT cs.venue_id FROM commander_staff cs WHERE cs.user_id = (SELECT auth.uid()) AND cs.is_active = true)));
CREATE POLICY captain_sessions_select ON public.commander_player_sessions FOR SELECT TO public USING (player_id = (SELECT auth.uid()) OR venue_id IN (SELECT commander_staff.venue_id FROM commander_staff WHERE commander_staff.user_id = (SELECT auth.uid()) AND commander_staff.is_active = true));
CREATE POLICY captain_sessions_insert ON public.commander_player_sessions FOR INSERT TO public WITH CHECK (player_id = (SELECT auth.uid()) OR venue_id IN (SELECT commander_staff.venue_id FROM commander_staff WHERE commander_staff.user_id = (SELECT auth.uid()) AND commander_staff.is_active = true));
CREATE POLICY captain_sessions_update ON public.commander_player_sessions FOR UPDATE TO public USING (player_id = (SELECT auth.uid()) OR venue_id IN (SELECT commander_staff.venue_id FROM commander_staff WHERE commander_staff.user_id = (SELECT auth.uid()) AND commander_staff.is_active = true));
CREATE POLICY comp_redemptions_select ON public.commander_comp_redemptions FOR SELECT TO public USING (player_id = (SELECT auth.uid()) OR venue_id IN (SELECT commander_staff.venue_id FROM commander_staff WHERE commander_staff.user_id = (SELECT auth.uid()) AND commander_staff.is_active = true));
CREATE POLICY comp_redemptions_insert ON public.commander_comp_redemptions FOR INSERT TO public WITH CHECK (player_id = (SELECT auth.uid()) OR venue_id IN (SELECT commander_staff.venue_id FROM commander_staff WHERE commander_staff.user_id = (SELECT auth.uid()) AND commander_staff.is_active = true));

CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, owner_id text, metadata jsonb, UNIQUE (bucket_id, name));
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO anon, authenticated;
CREATE POLICY "club assets public read" ON storage.objects FOR SELECT TO public USING (bucket_id = 'club-assets');
CREATE POLICY "club cards authenticated insert" ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'club-assets' AND name LIKE 'club-cards/%');
CREATE POLICY "club cards owner update" ON storage.objects FOR UPDATE TO authenticated USING (bucket_id = 'club-assets' AND name LIKE 'club-cards/%') WITH CHECK (bucket_id = 'club-assets' AND name LIKE 'club-cards/%');
CREATE TABLE public.seed_reveals (id uuid DEFAULT gen_random_uuid(), seed_plaintext text);
CREATE TABLE public.hands (id uuid DEFAULT gen_random_uuid(), player_cards jsonb);
ALTER TABLE public.seed_reveals ENABLE ROW LEVEL SECURITY; ALTER TABLE public.hands ENABLE ROW LEVEL SECURITY;
CREATE POLICY seed_read ON public.seed_reveals FOR SELECT TO authenticated USING (true);
CREATE POLICY hands_read ON public.hands FOR SELECT TO public USING (true);
GRANT SELECT ON public.seed_reveals, public.hands TO anon, authenticated;

-- People: a1 owns club A (number 111) and created conversation X with a2. b1 is in club B. c1 is a stranger.
-- Room 1 staff: s1 (manager), s2 (floor). Room 2 staff: r1. p1 is a player in room 1.
INSERT INTO messenger_conversations (id, type, created_by) VALUES ('11111111-0000-0000-0000-000000000000', 'group', 'a0000000-0000-0000-0000-000000000001');
INSERT INTO messenger_participants (conversation_id, user_id, role) VALUES
 ('11111111-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000001', 'admin'),
 ('11111111-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000002', 'member');
INSERT INTO messenger_conversations (id, type, created_by) VALUES ('22222222-0000-0000-0000-000000000000', 'group', 'a0000000-0000-0000-0000-000000000001');
INSERT INTO messenger_messages (conversation_id, sender_id, body) VALUES ('11111111-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000001', 'private');
INSERT INTO commander_staff (venue_id, user_id, role, display_name, pin_hash, id_number, date_of_birth) VALUES
 (1, '51000000-0000-0000-0000-000000000001', 'manager', 'Manager One', '$2a$06$managerhash', 'D1234567', DATE '1980-01-01'),
 (1, '51000000-0000-0000-0000-000000000002', 'floor', 'Floor Two', '$2a$06$floorhash', 'D7654321', DATE '1990-01-01'),
 (2, '52000000-0000-0000-0000-000000000001', 'manager', 'Other Room', '$2a$06$otherhash', 'X1', DATE '1985-01-01');
INSERT INTO commander_shift_handoffs (venue_id, notes) VALUES (1, 'room one notes');
INSERT INTO commander_staff_shifts (venue_id, staff_name) VALUES ('1', 'Floor Two');
INSERT INTO commander_time_clock (venue_id, hours_worked) VALUES (1, 8);
INSERT INTO commander_seat_preferences (player_id, venue_id, notes) VALUES ('70000000-0000-0000-0000-000000000001', 1, 'seat 3');
INSERT INTO commander_venue_settings VALUES (1, true, 6.5);
INSERT INTO commander_tournaments VALUES ('33333333-0000-0000-0000-000000000000', 1);
INSERT INTO commander_waitlist (id, venue_id, player_id, position, status) VALUES ('44444444-0000-0000-0000-000000000000', 1, '70000000-0000-0000-0000-000000000001', 9, 'waiting');
INSERT INTO commander_tournament_entries (id, tournament_id, player_id, status, payout_amount) VALUES ('55555555-0000-0000-0000-000000000000', '33333333-0000-0000-0000-000000000000', '70000000-0000-0000-0000-000000000001', 'registered', 0);
INSERT INTO commander_promotions (venue_id, is_active, title) VALUES (1, true, 'Open promotion');
INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('club-assets', 'club-cards/111-card-v2.webp', 'a0000000-0000-0000-0000-000000000001');
INSERT INTO seed_reveals (seed_plaintext) VALUES ('secret-seed');
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
CREATE TABLE public.user_mfa_factors (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL UNIQUE, secret text NOT NULL, enabled boolean, backup_codes text[],
  disabled_at timestamptz, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE public.sms_otp_codes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), phone text NOT NULL, code text NOT NULL, expires_at timestamptz NOT NULL, attempts integer, created_at timestamptz);
ALTER TABLE public.user_mfa_factors ENABLE ROW LEVEL SECURITY; ALTER TABLE public.sms_otp_codes ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_mfa_factors, public.sms_otp_codes TO anon, authenticated;
CREATE POLICY users_read_own_mfa ON public.user_mfa_factors FOR SELECT TO public USING ((SELECT auth.uid()) = user_id);
CREATE POLICY users_insert_own_mfa ON public.user_mfa_factors FOR INSERT TO public WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY users_update_own_mfa ON public.user_mfa_factors FOR UPDATE TO public USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY users_delete_own_mfa ON public.user_mfa_factors FOR DELETE TO public USING ((SELECT auth.uid()) = user_id);
CREATE POLICY deny_all_sms_otp_codes ON public.sms_otp_codes FOR ALL TO authenticated USING (false);
INSERT INTO profiles (id, username, phone, phone_verified) VALUES
 ('f0000000-0000-0000-0000-000000000001', 'mfa_user', '+15550100009', true),
 ('f0000000-0000-0000-0000-000000000002', 'mfa_unverified', '+15550100010', false),
 ('f0000000-0000-0000-0000-000000000003', 'mfa_bound', '+15550100011', true);
INSERT INTO user_mfa_factors (user_id, secret, enabled, backup_codes) VALUES
 ('f0000000-0000-0000-0000-000000000001', 'sms', true, ARRAY['h1','h2']),
 ('f0000000-0000-0000-0000-000000000002', 'sms', true, ARRAY['h3']),
 ('f0000000-0000-0000-0000-000000000003', 'sms:+15550100000', true, ARRAY['h4']);
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
