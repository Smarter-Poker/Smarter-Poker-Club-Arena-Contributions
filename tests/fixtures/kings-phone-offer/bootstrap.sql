-- Disposable stand-ins for the production objects the Kings Club phone offer
-- reads and writes. Shapes mirror production as read on 2026-12-08; no
-- production data. The signup-bonus helpers are stubs driven by the fixture
-- tables at the bottom, so each refusal can be set up on purpose.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE supabase_auth_admin NOLOGIN;
CREATE SCHEMA auth;
CREATE SCHEMA smarter_private;
GRANT USAGE ON SCHEMA auth, public TO anon, authenticated, service_role, supabase_auth_admin;

CREATE TABLE auth.users (
  id uuid PRIMARY KEY, email text, created_at timestamptz NOT NULL DEFAULT now(),
  email_confirmed_at timestamptz, last_sign_in_at timestamptz, is_anonymous boolean NOT NULL DEFAULT false,
  raw_app_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb);
-- The auth server writes as its own role, as it does in production.
ALTER TABLE auth.users OWNER TO supabase_auth_admin;

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY, username text, alias text, created_at timestamptz NOT NULL DEFAULT now(),
  phone text, phone_verified boolean DEFAULT false, email_verified boolean DEFAULT false,
  referred_by uuid, is_horse boolean DEFAULT false, is_vip boolean DEFAULT false,
  vip_tier text, vip_expires_at timestamptz);
CREATE VIEW smarter_private.sp_real_humans AS
  SELECT p.id, p.created_at FROM public.profiles p WHERE NOT COALESCE(p.is_horse, false);

CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text, owner_id uuid, lifecycle_status text DEFAULT 'active');
CREATE TABLE public.club_members (
  club_id uuid, user_id uuid, role text DEFAULT 'player', status text DEFAULT 'active',
  is_active boolean DEFAULT true, membership_lifecycle_status text DEFAULT 'active',
  PRIMARY KEY (club_id, user_id));
CREATE TABLE public.sp_signup_welcome_back_awards (user_id uuid PRIMARY KEY, status text);
CREATE TABLE public.ca_signup_bonus_reviews (user_id uuid PRIMARY KEY, decision text);
CREATE TABLE public.ca_mint_ledger (id bigserial PRIMARY KEY, op_id text);
CREATE TABLE public.diamond_transactions (id bigserial PRIMARY KEY, user_id uuid, transaction_type text, reference_id text);

-- Stubs: fixture tables decide what the real helpers would answer.
CREATE TABLE public.fixture_existing_players (user_id uuid PRIMARY KEY, reason text);
CREATE TABLE public.fixture_chip_dumpers (user_id uuid PRIMARY KEY);
CREATE FUNCTION public.fn_ca_signup_bonus_existing_player(p_user_id uuid) RETURNS text
  LANGUAGE sql STABLE AS $$ SELECT reason FROM public.fixture_existing_players WHERE user_id = p_user_id $$;
CREATE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(p_user_id uuid) RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.fixture_chip_dumpers WHERE user_id = p_user_id) $$;

CREATE TABLE public.social_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
  last_message_at timestamptz DEFAULT now(), last_message_preview text, is_group boolean DEFAULT false,
  is_request boolean DEFAULT false, context_entity_id uuid, context_entity_type text);
CREATE TABLE public.social_conversation_participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid REFERENCES public.social_conversations(id) ON DELETE CASCADE,
  user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  joined_at timestamptz DEFAULT now(), last_read_at timestamptz, context_entity_id uuid, context_entity_type text,
  UNIQUE (conversation_id, user_id));
CREATE TABLE public.social_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid REFERENCES public.social_conversations(id) ON DELETE CASCADE,
  sender_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  content text NOT NULL, message_type text DEFAULT 'text', created_at timestamptz DEFAULT now(),
  is_deleted boolean DEFAULT false, media_metadata jsonb, request_id uuid);
-- Stand-in for production's restriction guard: a fault inside the send.
CREATE TABLE public.fixture_restricted (user_id uuid PRIMARY KEY);
CREATE FUNCTION public.fixture_refuse_restricted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.social_conversation_participants p
              JOIN public.fixture_restricted r ON r.user_id = p.user_id
             WHERE p.conversation_id = NEW.conversation_id) THEN
    RAISE EXCEPTION 'restricted_social' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER zz_restriction_social_guard BEFORE INSERT ON public.social_messages
  FOR EACH ROW EXECUTE FUNCTION public.fixture_refuse_restricted();

CREATE TABLE public.push_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), recipient_user_id uuid, title text NOT NULL, body text NOT NULL,
  url text, icon_url text, tag text, status text DEFAULT 'pending', attempts integer DEFAULT 0,
  failure_reason text, related_entity_id uuid, event text, created_at timestamptz DEFAULT now());
