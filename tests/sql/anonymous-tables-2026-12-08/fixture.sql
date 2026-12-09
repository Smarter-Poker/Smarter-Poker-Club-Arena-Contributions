-- Scratch database for the 2026-12-08 anonymous-table, session and stats
-- migrations: the minimal Supabase surface they touch, in its pre-fix state
-- as read from production's catalog on 2026-12-08. No production rows.
CREATE ROLE authenticator LOGIN NOINHERIT;
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT anon, authenticated, service_role TO authenticator;
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $f$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role' $f$;
GRANT EXECUTE ON FUNCTION auth.uid(), auth.role() TO PUBLIC;
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid, not_after timestamptz);

CREATE TABLE public.profiles (id uuid PRIMARY KEY, username text, is_admin boolean DEFAULT false, is_horse boolean DEFAULT false, arena_avatar_url text);
CREATE TABLE public.clubs (id uuid PRIMARY KEY, owner_id uuid, union_id uuid);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, role text, status text, is_active boolean DEFAULT true);
CREATE TABLE public.union_clubs (union_id uuid, club_id uuid);
CREATE FUNCTION public.fn_union_overseer_of_record(uuid, uuid) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
CREATE TABLE public.tables (id uuid PRIMARY KEY, club_id uuid, union_id uuid, is_anonymous boolean DEFAULT false);
CREATE TABLE public.table_seats (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, user_id uuid, seat_number integer, left_at timestamptz);
CREATE TABLE public.ca_observed_hands (viewer_id uuid, table_id uuid, hand_id uuid, hand_number integer);
CREATE TABLE public.ca_hand_facts (hand_id uuid, user_id uuid, club_id uuid);
CREATE TABLE public.ca_player_session_revocations (user_id uuid PRIMARY KEY);
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, club_id uuid, is_private boolean, ended_at timestamptz, buy_in_amount numeric, buy_in_fee numeric);
CREATE TABLE public.tournament_players (tournament_id uuid, user_id uuid, status text, "position" integer, prize numeric, username text);
CREATE FUNCTION public.fn_club_tournament_leaderboard_folded(p_club_id uuid)
RETURNS TABLE(user_id uuid, tournaments_played integer, wins integer, final_tables integer, itm_finishes integer,
  total_prizes numeric, total_buy_ins numeric, biggest_win numeric, username text, folded_before timestamptz)
LANGUAGE sql STABLE AS $f$ SELECT NULL::uuid, 0, 0, 0, 0, 0::numeric, 0::numeric, 0::numeric, NULL::text, NULL::timestamptz WHERE false $f$;
CREATE FUNCTION public.fn_poker_arena_context(p text) RETURNS jsonb LANGUAGE sql STABLE AS $f$
  SELECT jsonb_build_object('member', EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id::text = p AND m.user_id = auth.uid())) $f$;

-- Realtime (F5.8): the parts of realtime.messages the topic policies read.
CREATE SCHEMA realtime;
GRANT USAGE ON SCHEMA realtime TO anon, authenticated, service_role;
CREATE TABLE realtime.messages (id bigserial PRIMARY KEY, topic text, extension text, payload jsonb, private boolean DEFAULT true);
CREATE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS $f$ SELECT NULLIF(current_setting('realtime.topic', true), '') $f$;
GRANT EXECUTE ON FUNCTION realtime.topic() TO PUBLIC;
ALTER TABLE public.tables ADD COLUMN tournament_id uuid;
CREATE FUNCTION public.fn_table_chat_is_silenced(p_table_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $f$
  SELECT auth.uid() = '0a000000-0000-4000-8000-000000000001'::uuid $f$;
