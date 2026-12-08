CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA smarter_private;
-- Grant Usage In This Fixture To Prove The Migration Restricts Only Its Own Objects.
GRANT USAGE ON SCHEMA smarter_private TO authenticated;
CREATE FUNCTION smarter_private.existing_member_read() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
GRANT EXECUTE ON FUNCTION smarter_private.existing_member_read() TO authenticated;
CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY,is_anonymous boolean DEFAULT false,deleted_at timestamptz,banned_until timestamptz);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE TABLE public.profiles(id uuid PRIMARY KEY,diamonds bigint default 0,diamond_balance bigint default 0,diamond_multiplier numeric default 1,is_vip boolean default false,vip_tier text,vip_expires_at timestamptz,updated_at timestamptz,is_horse bool default false);
CREATE FUNCTION public.fn_ca_is_cert_account(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION public.fn_ca_is_fixture_account(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE TABLE public.club_members(user_id uuid, is_active bool, status text,departed_at timestamptz);
CREATE TABLE public.feature_purchases(user_id uuid,feature text,cost int, usage_type text,uses_remaining int,expires_at timestamptz,source text);
CREATE TABLE public.diamond_reward_catalog(action_key text PRIMARY KEY,diamonds int,max_per_day int,counts_toward_daily_cap bool,lifetime bool,category text,active bool);
CREATE TABLE public.diamond_transactions(id uuid default gen_random_uuid(),user_id uuid,amount bigint,transaction_type text,type text,description text,reference_id text,created_at timestamptz,balance_after bigint,metadata jsonb,counterparty text,issuance_class text);
CREATE UNIQUE INDEX diamond_transactions_user_reference_uidx ON public.diamond_transactions(user_id,reference_id);
CREATE TABLE public.ca_payout_freeze(scope text,cleared_at timestamptz);
CREATE TABLE public.ca_daily_bonus_days(user_id uuid,bonus_date date,first_claimed_at timestamptz);
CREATE TABLE public.training_streak_activity_days(user_id uuid,activity_date date,first_attempt_id uuid,recorded_at timestamptz);
CREATE TABLE public.trivia_session_results(session_id uuid,user_id uuid,graded_total int,answered int,completed_at timestamptz);
CREATE TABLE public.user_daily_challenges(id uuid,user_id uuid,tier_snapshot text,assigned_date text,completed_at timestamptz,completed bool,challenge_id text);
CREATE TABLE public.daily_challenge_claim_batches(request_id uuid,user_id uuid,challenge_row_ids uuid[],result jsonb);

CREATE TABLE public.ca_daily_bonus_claims(user_id uuid,bonus_date date,slot int,result jsonb,tile jsonb,granted jsonb,created_at timestamptz);
CREATE TABLE public.diamond_bonus_spin_tickets(id uuid,user_id uuid,bonus_date date,streak int,entry_diamonds int,redeemed_at timestamptz);

-- The real Staff Desk settlement is installed by the test. Its role/session checks and mint
-- use isolated fixtures, with a row for each synthetic staff identity and each mint leg.
ALTER TABLE public.profiles ADD COLUMN username text, ADD COLUMN full_name text;
CREATE TABLE public.test_live_staff (user_id uuid PRIMARY KEY, live boolean NOT NULL);
CREATE FUNCTION public.fn_is_platform_admin() RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT FROM public.test_live_staff WHERE user_id=auth.uid()) $$;
CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT FROM public.test_live_staff WHERE user_id=auth.uid() AND live) $$;
CREATE TABLE public.ca_manual_adjustments(
 id uuid PRIMARY KEY, asset text NOT NULL, target_kind text NOT NULL, target_id uuid, amount numeric NOT NULL,
 status text NOT NULL, reason text NOT NULL, actor uuid NOT NULL, approver uuid, actor_label text, approver_label text,
 approved_at timestamptz
);
CREATE TABLE public.ca_diamond_correction_source(id smallint PRIMARY KEY,source text NOT NULL);
CREATE TABLE public.ca_diamond_adjustment_receipts(
 adjustment_id uuid PRIMARY KEY REFERENCES public.ca_manual_adjustments(id),target_kind text NOT NULL,target_id uuid,
 amount numeric NOT NULL,source text NOT NULL CHECK(source IN ('diamond_house','new_issuance')),
 settled_by uuid NOT NULL,settled_by_label text,receipt jsonb NOT NULL
);
CREATE TABLE public.ca_mint_ledger(op_id text PRIMARY KEY, asset text,amount numeric,action text,holder_type text);
CREATE FUNCTION public.fn_ca_mint(text,text,uuid,numeric,text,text,text) RETURNS jsonb LANGUAGE plpgsql AS $$
 BEGIN
  INSERT INTO public.ca_mint_ledger VALUES($6,$1,$4,'mint',$2);
  UPDATE public.profiles SET diamonds=diamonds+$4 WHERE id=$3;
  RETURN jsonb_build_object('ok',true);
 END $$;
