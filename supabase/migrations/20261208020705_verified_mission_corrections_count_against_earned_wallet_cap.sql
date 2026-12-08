-- Count verified Staff Desk corrections on their earned Chicago date in every reward-cap reader.
-- @replaces-md5: public.award_diamonds_v2(uuid,text,text,text,jsonb)=cf1e0cb9ce77e2f354ca2445b184453b
-- @replaces-md5: public.fn_ca_daily_bonus_caps(uuid,boolean)=a66987fab793c188ff6adeaa914e923b
-- @replaces-md5: smarter_private.daily_v1_wallet_has_room(uuid,date)=20ebe9a5ce5e37fdc5c0b59ed9f88404
-- @live-proof: position('daily_v1_wallet_cap_usage' in pg_get_functiondef('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure)) > 0
-- @live-proof: position('daily_v1_wallet_cap_usage' in pg_get_functiondef('public.fn_ca_daily_bonus_caps(uuid,boolean)'::regprocedure)) > 0
-- @live-proof: position('daily_v1_wallet_cap_usage' in pg_get_functiondef('smarter_private.daily_v1_wallet_has_room(uuid,date)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '4s';

DO $gate$
BEGIN
 IF md5(pg_get_functiondef('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure)) <> 'cf1e0cb9ce77e2f354ca2445b184453b'
 OR md5(pg_get_functiondef('public.fn_ca_daily_bonus_caps(uuid,boolean)'::regprocedure)) <> 'a66987fab793c188ff6adeaa914e923b'
 OR md5(pg_get_functiondef('smarter_private.daily_v1_wallet_has_room(uuid,date)'::regprocedure)) <> '20ebe9a5ce5e37fdc5c0b59ed9f88404'
 OR to_regclass('smarter_private.daily_v1_recovery_cases') IS NULL THEN
   RAISE EXCEPTION 'Expected the reviewed reward issuer, Daily Bonus and Daily Missions cap readers and verified recovery cases';
 END IF;
END $gate$;

-- Native catalog awards stay on their original posting date. A settled dated case links to a
-- real Staff Desk receipt. Its wallet mint remains an ordinary mint with its actual posting
-- timestamp. Open proposals, general adjustments, and naturally funded missions supply no
-- case receipt. The existing unique (user_id, reward_date) limits the indexed case range.
CREATE FUNCTION smarter_private.daily_v1_wallet_cap_usage(u uuid, d date)
RETURNS TABLE(daily_used bigint, monthly_used bigint)
LANGUAGE sql STABLE SET search_path = '' AS $usage$
 WITH bounds AS (
   SELECT date_trunc('month', d::timestamp)::date AS month_start,
          (date_trunc('month', d::timestamp) + interval '1 month')::date AS month_end
 ), native AS (
   SELECT coalesce(sum(t.amount) FILTER (
              WHERE t.created_at >= d::timestamp AT TIME ZONE 'America/Chicago'
                AND t.created_at < (d+1)::timestamp AT TIME ZONE 'America/Chicago'),0) AS daily,
          coalesce(sum(t.amount),0) AS monthly
   FROM bounds b, public.diamond_transactions t
   JOIN public.diamond_reward_catalog c ON c.action_key = t.transaction_type
   WHERE t.user_id = u AND t.amount > 0 AND c.counts_toward_daily_cap
     AND t.created_at >= b.month_start::timestamp AT TIME ZONE 'America/Chicago'
     AND t.created_at < b.month_end::timestamp AT TIME ZONE 'America/Chicago'
 ), corrections AS (
   SELECT coalesce(sum(r.amount) FILTER (WHERE c.reward_date = d),0) AS daily,
          coalesce(sum(r.amount),0) AS monthly
   FROM bounds b, smarter_private.daily_v1_recovery_cases c
   JOIN public.ca_diamond_adjustment_receipts r ON r.adjustment_id = c.adjustment_id
      AND r.target_id = c.user_id AND r.target_kind = 'diamond_wallet' AND r.amount = 4
   WHERE c.user_id = u AND c.reward_date >= b.month_start AND c.reward_date < b.month_end
 )
 SELECT (n.daily + s.daily)::bigint, (n.monthly + s.monthly)::bigint
 FROM native n CROSS JOIN corrections s;
$usage$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_wallet_cap_usage(uuid,date)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION smarter_private.daily_v1_wallet_has_room(u uuid, d date)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $room$
 WITH wallet AS (
   SELECT coalesce(p.is_vip,false) AND (coalesce(p.vip_tier,'')='lifetime' OR p.vip_expires_at>now()) AS vip
   FROM public.profiles p WHERE p.id=u
 )
 SELECT usage.daily_used + 4 <= CASE WHEN wallet.vip IS TRUE THEN 150 ELSE 110 END
    AND usage.monthly_used + 4 <= CASE WHEN wallet.vip IS TRUE THEN 4500 ELSE 3300 END
 FROM wallet CROSS JOIN smarter_private.daily_v1_wallet_cap_usage(u,d) usage;
$room$;

-- Replace only the existing wallet-wide cap totals. Both original writers and the staff
-- settlement own the profile row before authorizing a credit. The legacy family-specific
-- cap, daily-login state, action limits, identity checks and grant lists are preserved.
DO $rewire$
DECLARE
  patch record;
  definition text;
BEGIN
  FOR patch IN SELECT * FROM (VALUES
    ('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure,
     $before$        SELECT COALESCE(SUM(t.amount), 0)::int
          INTO v_daily_used
          FROM public.diamond_transactions t
          JOIN public.diamond_reward_catalog c ON c.action_key = t.transaction_type
         WHERE t.user_id = p_user_id
           AND t.amount > 0
           AND c.counts_toward_daily_cap = true
           AND t.created_at >= v_day_start
           AND t.created_at < v_day_end;

        SELECT COALESCE(SUM(t.amount), 0)::int
          INTO v_monthly_used
          FROM public.diamond_transactions t
          JOIN public.diamond_reward_catalog c ON c.action_key = t.transaction_type
         WHERE t.user_id = p_user_id
           AND t.amount > 0
           AND c.counts_toward_daily_cap = true
           AND t.created_at >= v_month_start
           AND t.created_at < v_month_end;$before$,
     $after$        SELECT usage.daily_used, usage.monthly_used INTO v_daily_used, v_monthly_used
          FROM smarter_private.daily_v1_wallet_cap_usage(p_user_id, v_today) usage;$after$),
    ('public.fn_ca_daily_bonus_caps(uuid,boolean)'::regprocedure,
     $before$  SELECT COALESCE(SUM(t.amount), 0)::int INTO v_daily_used
    FROM public.diamond_transactions t
    JOIN public.diamond_reward_catalog c ON c.action_key = t.transaction_type
   WHERE t.user_id = p_user_id AND t.amount > 0 AND c.counts_toward_daily_cap
     AND t.created_at >= v_day_start AND t.created_at < v_day_end;
  SELECT COALESCE(SUM(t.amount), 0)::int INTO v_month_used
    FROM public.diamond_transactions t
    JOIN public.diamond_reward_catalog c ON c.action_key = t.transaction_type
   WHERE t.user_id = p_user_id AND t.amount > 0 AND c.counts_toward_daily_cap
     AND t.created_at >= v_month_start AND t.created_at < v_month_end;$before$,
     $after$  SELECT usage.daily_used, usage.monthly_used INTO v_daily_used, v_month_used
    FROM smarter_private.daily_v1_wallet_cap_usage(p_user_id, v_today) usage;$after$)
  ) AS blocks(signature, original, replacement)
  LOOP
    definition := pg_get_functiondef(patch.signature);
    IF strpos(definition, patch.original) = 0 THEN
      RAISE EXCEPTION 'Reviewed wallet cap calculation missing in %', patch.signature;
    END IF;
    EXECUTE replace(definition, patch.original, patch.replacement);
  END LOOP;
END $rewire$;

-- The two changed public function bodies each execute before COMMIT. The private
-- projections are reached again through the legacy reader and the receipt's room test.
-- @probe-for: public.award_diamonds_v2
DO $issuer_probe$
BEGIN
 IF public.award_diamonds_v2(NULL,NULL,NULL,NULL,'{}')->>'reason' IS DISTINCT FROM 'invalid_input' THEN
   RAISE EXCEPTION 'Unexpected reward issuer behavior without a member';
 END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $issuer_probe$;

-- @probe-for: public.fn_ca_daily_bonus_caps
DO $cap_probe$
BEGIN
 IF (public.fn_ca_daily_bonus_caps(NULL,false)->>'daily_used')::int IS DISTINCT FROM 0
 OR (SELECT monthly_used FROM smarter_private.daily_v1_wallet_cap_usage(NULL,current_date)) IS DISTINCT FROM 0
 OR smarter_private.daily_v1_wallet_has_room(NULL,current_date) IS NOT NULL THEN
   RAISE EXCEPTION 'Unexpected wallet cap behavior without a member';
 END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $cap_probe$;
COMMIT;
