-- Disposable PostgreSQL fixture. Only the house cover decision is under test.
CREATE SCHEMA auth;
CREATE SCHEMA extensions;
CREATE SCHEMA smarter_private;
CREATE TABLE public.ca_daily_mission_correction_reserve(id integer PRIMARY KEY, remaining bigint NOT NULL);
CREATE TABLE public.ca_diamond_house(id integer PRIMARY KEY, balance numeric, updated_at timestamptz);
CREATE TABLE public.poker_diamond_spin_reserve_source(id integer PRIMARY KEY, max_underwrite_per_spin bigint);
CREATE TABLE public.clubs(id uuid PRIMARY KEY, asset text, is_platform boolean, union_id uuid);
CREATE TABLE public.tournaments(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, union_id uuid, name text, game_type text,
  variant text, tournament_type text, buy_in_amount numeric, buy_in_fee numeric, guaranteed_prize numeric,
  starting_chips int, max_players int, table_size int, min_players int, current_players int, status text,
  blind_structure text, payout_structure text, start_time timestamptz, late_reg_levels int, late_reg_mins int,
  is_bounty boolean, is_pko boolean, is_mystery_bounty boolean, bounty_amount numeric, is_rebuy boolean,
  is_reentry boolean, add_on_available boolean, free_buy boolean, is_private boolean, action_time_seconds int,
  format_contract text DEFAULT 'spin-v1'
);
CREATE TABLE public.tables(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, tournament_id uuid, name text, game_type text,
  game_variant text, stakes text, small_blind numeric, big_blind numeric, min_buy_in numeric, max_buy_in numeric,
  max_players int, current_players int, status text
);
CREATE TABLE public.poker_diamond_spin_contracts(
  tournament_id uuid, buy_in bigint, starting_chips int, rake_rate numeric, rule_manifest jsonb,
  rule_sha256 text, worst_excess bigint, required_cover bigint, created_by uuid
);
CREATE TABLE public.tournament_players(id uuid PRIMARY KEY, user_id uuid, tournament_id uuid, status text);
CREATE TABLE public.poker_diamond_custody(
  id uuid PRIMARY KEY, user_id uuid, purpose text, target_id uuid, state text, balance bigint, entry_key text
);
CREATE TABLE public.spin_draw_receipts(tournament_id uuid, launch_id uuid, entrants jsonb, receipt jsonb);
CREATE TABLE public.poker_diamond_tournament_ledger(
  tournament_id uuid, kind text, custody_id uuid, user_id uuid, registration_id uuid, amount bigint,
  prize_part bigint, bounty_part bigint, fee_part bigint
);
CREATE TABLE public.ca_mint_ledger(action text, amount numeric, asset text);

CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT '00000000-0000-4000-8000-000000000001'::uuid$$;
CREATE FUNCTION public.fn_is_platform_admin() RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION public.fn_ca_tournament_unit_cents(uuid) RETURNS int LANGUAGE sql AS $$SELECT 100$$;
CREATE FUNCTION public.fn_poker_diamond_tournament(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION public.fn_ca_tournament_recorded_format(uuid) RETURNS text LANGUAGE sql AS $$SELECT 'spin-v1'::text$$;
CREATE FUNCTION public.fn_ca_tournament_recorded_seat_first(uuid,boolean) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION public.fn_poker_diamond_spin_contract(bigint,int,jsonb,jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('worst_excess',100,'required_cover',100,'manifest',jsonb_build_object('rake_rate',0,'tiers',$3));
$$;
CREATE FUNCTION public.fn_ca_diamond_earmark_open(text) RETURNS bigint LANGUAGE sql AS $$SELECT 100::bigint$$;
CREATE FUNCTION public.fn_poker_diamond_tournament_escrow(uuid)
RETURNS TABLE(prize_balance numeric,bounty_balance numeric,fee_balance numeric)
LANGUAGE sql AS $$SELECT 30::numeric,0::numeric,0::numeric$$;
CREATE FUNCTION public.fn_poker_diamond_tournament_custody(uuid) RETURNS numeric LANGUAGE sql AS $$SELECT 30::numeric$$;
CREATE FUNCTION extensions.digest(text,text) RETURNS bytea LANGUAGE sql AS $$SELECT sha256(convert_to($1,'UTF8'))$$;
-- Prove the server reached the draw only after rechecking funded cover. No prize is simulated.
CREATE FUNCTION extensions.gen_random_bytes(int) RETURNS bytea LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION USING ERRCODE='P9911', MESSAGE='fixture reached the multiplier draw'; END $$;

INSERT INTO public.clubs VALUES (auth.uid(),'diamonds',true,NULL);
INSERT INTO public.ca_diamond_house VALUES (1,2000100,now());
INSERT INTO public.ca_daily_mission_correction_reserve VALUES (1,2000000);
INSERT INTO public.poker_diamond_spin_reserve_source VALUES (1,100);
