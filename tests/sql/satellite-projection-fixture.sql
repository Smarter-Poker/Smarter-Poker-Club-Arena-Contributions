-- The tables and helpers fn_materialize_satellite_entitlements_locked,
-- fn_ca_satellite_award_plan and fn_ca_satellite_projected_plan read, with
-- production's column names and types. Used only by
-- scripts/ci/test-satellite-projection-postgres.py on a private PostgreSQL.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.fn_poker_can_read_games(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;

CREATE TABLE public.clubs (id uuid PRIMARY KEY, owner_id uuid, asset text);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, status text);
CREATE TABLE public.tournaments (
  id uuid PRIMARY KEY,
  club_id uuid,
  union_id uuid,
  is_private boolean DEFAULT false,
  status text,
  variant text,
  tournament_type text,
  satellite_target_id uuid,
  satellite_seats integer,
  prize_pool numeric,
  prize_pool_finalized boolean DEFAULT false
);
CREATE TABLE public.tournament_players (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL,
  user_id uuid DEFAULT gen_random_uuid()
);
CREATE TABLE public.tournament_satellite_economic_snapshots (
  tournament_id uuid PRIMARY KEY,
  target_tournament_id uuid,
  configured_seats integer NOT NULL,
  ticket_value numeric NOT NULL,
  promised_seat_value numeric,
  funded_source_pool numeric,
  source_contract_hash text,
  target_contract_hash text,
  source_started_at timestamptz,
  captured_at timestamptz DEFAULT now(),
  capture_source text
);
CREATE TABLE public.tournament_entry_close_receipts (
  tournament_id uuid PRIMARY KEY,
  final_prize_pool numeric NOT NULL,
  entry_closed_at timestamptz NOT NULL
);
CREATE TABLE public.tournament_satellite_entitlements (
  tournament_id uuid NOT NULL,
  position integer NOT NULL,
  target_tournament_id uuid,
  award_kind text NOT NULL,
  ticket_value numeric NOT NULL,
  remainder_value numeric NOT NULL,
  source_pool numeric NOT NULL,
  entry_closed_at timestamptz NOT NULL,
  PRIMARY KEY (tournament_id, position)
);
