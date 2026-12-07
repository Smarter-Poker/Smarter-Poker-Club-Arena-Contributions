-- 20261207192637_a_cancelled_or_rejected_club_ad_is_refunded
--
-- WHY. A club pays diamonds when it submits an advert (fn_club_ad_submit, through
-- deduct_diamonds). Cancelling it (fn_club_ad_cancel) and rejecting it
-- (fn_ad_campaign_review) give them back through add_diamonds_to_balance, and
-- both are called from a browser. fn_guard_profile_privileged_columns admits a
-- diamonds write only from service context or from a call stack naming a listed
-- money door, and neither door was listed, so the refund would answer 42501 and
-- the advert could be neither cancelled nor rejected. No advert has been bought
-- yet (ad_campaign is empty on 2026-12-07), so nobody is owed anything.
-- Same defect as 20261207164130, found by reading every door for it.
--
-- WHAT. Names the two doors in the guard. A refund cannot repeat or exceed the
-- charge: each door locks the advert and leaves status 'submitted', the reference
-- is one per advert, and fn_ca_authorize_funded_return requires the one original
-- debit and caps the return at it. Every function on the route is pinned. No
-- amount, price or rule changes and nothing is paid here.
--
-- DELIBERATELY NOT NAMED: redeem_referral_code and fn_claim_referral_milestone.
-- Referrals are paid by fn_settle_signup_referral; no client calls the older two
-- and they have never recorded a row, so admitting them could pay twice.
-- fn_ca_commerce_refund refuses a browser session itself, by design.
--
-- @live-proof: position('function (public[.])?fn_club_ad_cancel[(]' in pg_get_functiondef('public.fn_guard_profile_privileged_columns()'::regprocedure)) > 0
-- @live-proof: position('function (public[.])?fn_ad_campaign_review[(]' in pg_get_functiondef('public.fn_guard_profile_privileged_columns()'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10s';

DO $name_the_routes$
DECLARE
  v_def text; v_after text; v_hits integer; r record;
  v_old CONSTANT text := $old$     OR v_stack ~ 'function (public[.])?fn_achievement_unlock_server[(]'$old$;
  v_new CONSTANT text := $new$     OR v_stack ~ 'function (public[.])?fn_achievement_unlock_server[(]'
     -- CLUB ADVERTS (2026-12-07): a cancelled or rejected advert returns exactly
     -- what was charged, proved by fn_ca_authorize_funded_return.
     OR v_stack ~ 'function (public[.])?fn_club_ad_cancel[(]'
     OR v_stack ~ 'function (public[.])?fn_ad_campaign_review[(]'$new$;
BEGIN
  -- The routes the guard is about to admit are the ones that were reviewed.
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_club_ad_cancel(uuid)', 'f293a12171b25be3e5fe9fc6bfa1e07a', true),
    ('public.fn_ad_campaign_review(uuid,text,text)', '0e1a37eff7ff4da786cd187ba6b5c77b', true),
    ('public.fn_ca_authorize_funded_return(text,uuid,text,uuid,numeric,text)', 'bafb1db7899ce1bf1be40826321238c9', false),
    ('public.add_diamonds_to_balance(uuid,integer,text,text,text,uuid)', '21c3363d685fc70145533747c0efc008', false),
    ('public.add_diamonds_to_balance(uuid,bigint,text,text,text,uuid)', '090792c2badce829e97bd265fa47d0b1', false)
  ) AS t(sig, want, player_door) LOOP
    v_def := pg_get_functiondef(r.sig::regprocedure);
    IF md5(v_def) <> r.want THEN
      RAISE EXCEPTION '% changed (md5 %); review it before the guard admits its route', r.sig, md5(v_def);
    END IF;
    IF has_function_privilege('anon', r.sig, 'EXECUTE')
       OR has_function_privilege('authenticated', r.sig, 'EXECUTE') IS DISTINCT FROM r.player_door THEN
      RAISE EXCEPTION 'the grants on % moved; review them before the guard admits its route', r.sig;
    END IF;
  END LOOP;

  v_def := pg_get_functiondef('public.fn_guard_profile_privileged_columns()'::regprocedure);
  IF md5(v_def) <> '72e2618ba48dfce102735eeb3df659fa' THEN
    RAISE EXCEPTION 'fn_guard_profile_privileged_columns changed (md5 %); re-read it before extending it', md5(v_def);
  END IF;
  v_hits := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'guard marker found % time(s), expected 1', v_hits;
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  v_after := pg_get_functiondef('public.fn_guard_profile_privileged_columns()'::regprocedure);
  IF md5(replace(v_after, v_new, v_old)) <> '72e2618ba48dfce102735eeb3df659fa' THEN
    RAISE EXCEPTION 'unrelated profile guard text changed';
  END IF;
  IF has_function_privilege('anon', 'public.fn_guard_profile_privileged_columns()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_guard_profile_privileged_columns()', 'EXECUTE') THEN
    RAISE EXCEPTION 'the profile guard became executable by anon or authenticated';
  END IF;
  PERFORM public.fn_ca_declare_guard_redefinition('fn_guard_profile_privileged_columns',
    'migration 20261207192637_a_cancelled_or_rejected_club_ad_is_refunded');
END $name_the_routes$;

-- The guard is a trigger function, so it is executed by the write it guards, on a
-- temporary table shaped like the columns it reads: a player session's direct
-- write is refused, and a write that moves nothing privileged passes.
-- @probe-for: public.fn_guard_profile_privileged_columns
DO $probe$
DECLARE v_refused boolean := false;
BEGIN
  CREATE TEMP TABLE probe_profiles ON COMMIT DROP AS
    SELECT gen_random_uuid() AS id, 0 AS diamonds, 0 AS diamond_balance, 1.00::numeric AS diamond_multiplier,
           false AS is_vip, NULL::text AS vip_tier, NULL::timestamptz AS vip_expires_at, 'a'::text AS bio;
  CREATE TRIGGER probe_guard BEFORE UPDATE ON probe_profiles
    FOR EACH ROW EXECUTE FUNCTION public.fn_guard_profile_privileged_columns();
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  UPDATE probe_profiles SET bio = 'b' WHERE bio = 'a';
  BEGIN
    UPDATE probe_profiles SET diamonds = 1 WHERE diamonds = 0;
  EXCEPTION WHEN insufficient_privilege THEN v_refused := true;
  END;
  IF NOT v_refused THEN
    RAISE EXCEPTION 'the profile guard let a player session write diamonds directly';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
