-- Scratch database: the minimal Supabase surface the access-rule migrations touch.
-- PostgREST connects as authenticator and SETs ROLE; session_user is never postgres.
CREATE ROLE authenticator LOGIN NOINHERIT;
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth; CREATE SCHEMA smarter_private; CREATE SCHEMA storage; CREATE SCHEMA extensions;
GRANT anon, authenticated, service_role TO authenticator;
GRANT USAGE ON SCHEMA public, auth, storage TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA smarter_private TO service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $f$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role' $f$;
GRANT EXECUTE ON FUNCTION auth.uid(), auth.role() TO PUBLIC;

CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text, is_admin boolean, status text, is_horse boolean,
  phone text, phone_verified boolean, email text, email_verified boolean, bio text,
  diamonds bigint DEFAULT 0, diamond_balance bigint DEFAULT 0, diamond_multiplier numeric, is_vip boolean, vip_tier text, vip_expires_at timestamptz,
  alias text, username text, display_name text, first_name text, last_name text, full_name text, player_number text);
CREATE TABLE public.clubs (id uuid PRIMARY KEY, club_id integer, name text, owner_id uuid, union_id uuid, is_union boolean DEFAULT false,
  asset text DEFAULT 'chips', is_platform boolean DEFAULT false, lifecycle_status text DEFAULT 'active');
CREATE TABLE public.club_members (club_id uuid, user_id uuid, role text DEFAULT 'member', status text DEFAULT 'active', agent_id uuid);
CREATE TABLE public.union_clubs (union_id uuid, club_id uuid);
CREATE TABLE public.ca_arena_settings (club_id uuid);
CREATE TABLE public.player_stats_snapshots (user_id uuid, club_id uuid, snapshot_date date, hands_played numeric DEFAULT 0,
  total_winnings numeric DEFAULT 0, total_losses numeric DEFAULT 0, tournaments_won numeric DEFAULT 0, total_rake numeric DEFAULT 0);
CREATE TABLE public.player_stats (user_id uuid, club_id uuid, hands_played numeric DEFAULT 0, total_winnings numeric DEFAULT 0,
  total_losses numeric DEFAULT 0, tournaments_won numeric DEFAULT 0, total_rake numeric DEFAULT 0);
CREATE TABLE public.promo_vault_catalog (item_key text PRIMARY KEY, category text, label text, description text, duration_days integer,
  pack_size integer, tier text, diamond_cost integer, icon_key text, sort_order integer, is_active boolean DEFAULT true);
CREATE TABLE public.promo_vault_inventory (club_id uuid, item_key text, quantity integer);
CREATE TABLE public.promo_vault_records (id uuid DEFAULT gen_random_uuid(), created_at timestamptz DEFAULT now(), club_id uuid, action text,
  item_key text, quantity integer, diamonds_spent integer, actor_user_id uuid, recipient_user_id uuid, note text);
CREATE TABLE smarter_private.club_tournament_leaderboard_state (singleton boolean PRIMARY KEY DEFAULT true, folded_before timestamptz);
CREATE TABLE smarter_private.club_tournament_leaderboard_totals (club_id uuid, user_id uuid, tournaments_played integer, wins integer,
  final_tables integer, itm_finishes integer, total_prizes numeric, total_buy_ins numeric, biggest_win numeric, username text);

-- Stubs for helpers outside the review's scope.
CREATE FUNCTION public.fn_cashier_member_is_active(uuid, uuid) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true';
CREATE FUNCTION public.fn_union_overseer_of_record(p_union uuid, p_user uuid) RETURNS boolean LANGUAGE sql STABLE AS
  $f$ SELECT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_union AND c.owner_id = p_user AND c.is_union) $f$;
CREATE FUNCTION public.fn_arena_name(text, text, text, text, text, text) RETURNS text LANGUAGE sql IMMUTABLE AS 'SELECT COALESCE($1, $2, $3)';
