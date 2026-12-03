-- 20261203041307_weekly_rakeback_receipts_show_only_what_the_player_received.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: position('RECEIPTS SHOW ONLY WHAT THE PLAYER RECEIVED' in pg_get_functiondef('public.fn_my_weekly_rakeback_receipt(uuid)'::regprocedure)) > 0
-- @live-proof: position('rake_generated' in pg_get_functiondef('public.fn_my_weekly_rakeback_receipt(uuid)'::regprocedure)) = 0
--
-- WHAT THIS CHANGES, AND WHY (owner, 2026-12-03):
--
-- "DO NOT ADD A LINE FOR THE RAKE THEY PAID, ONLY WHAT THEY RECEIVED IN RAKE
-- BACK." Every weekly rakeback credit in a player's Transaction History already
-- opens a receipt (fn_my_weekly_rakeback_receipt, 20261101003530), but that
-- receipt also returned the rake the player generated and the rate behind it,
-- and the wallet printed both as "Rake You Generated" and "Rakeback Rate".
--
-- The receipt now returns what the player received and nothing about what
-- they paid: club, accounting week, the amount credited and when. The rake
-- contribution and the rate are no longer returned at all, so no client, old
-- or new, can print them. A commission receipt is unchanged (it never carried
-- rake paid). Same signature, same caller check (the leg must be the caller's
-- own player wallet), same grants; still read-only.
BEGIN;
SET LOCAL statement_timeout='10s';
SET LOCAL lock_timeout='1s';
SET LOCAL search_path=pg_catalog,public;

CREATE OR REPLACE FUNCTION public.fn_my_weekly_rakeback_receipt(p_ledger_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
-- WEEKLY RAKEBACK RECEIPTS SHOW ONLY WHAT THE PLAYER RECEIVED (owner, 2026-12-03):
-- no rake paid and no rate; the amount received, the club, the week and when.
DECLARE v_uid uuid:=auth.uid(); l public.chip_ledger%ROWTYPE; p public.rakeback_period_payouts%ROWTYPE;
 v_direction text; v_club uuid; v_club_name text;
BEGIN
 IF v_uid IS NULL THEN RAISE EXCEPTION 'authentication_required' USING ERRCODE='42501'; END IF;
 SELECT * INTO l FROM public.chip_ledger c WHERE c.id=p_ledger_id
  AND ((c.to_type='player_wallet' AND c.to_entity_id=v_uid) OR (c.from_type='player_wallet' AND c.from_entity_id=v_uid));
 IF NOT FOUND OR l.category NOT IN('rakeback','commission') OR l.status IS DISTINCT FROM 'posted' THEN
  RETURN jsonb_build_object('available',false,'reason','no_weekly_receipt_for_this_movement');
 END IF;
 v_direction:=CASE WHEN l.to_type='player_wallet' AND l.to_entity_id=v_uid THEN 'in' ELSE 'out' END;
 v_club:=COALESCE(l.club_id,CASE WHEN l.from_type='club_treasury' THEN l.from_entity_id WHEN l.to_type='club_treasury' THEN l.to_entity_id END);
 SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id=v_club;
 IF l.category='rakeback' THEN
  SELECT * INTO p FROM public.rakeback_period_payouts x
   WHERE x.id=CASE WHEN l.metadata->>'payout_id' ~ '^[0-9a-f-]{36}$' THEN (l.metadata->>'payout_id')::uuid END AND x.user_id=v_uid;
  IF NOT FOUND THEN RETURN jsonb_build_object('available',false,'reason','no_weekly_receipt_for_this_movement'); END IF;
  RETURN jsonb_build_object('available',true,'kind','rakeback','direction',v_direction,'club_name',v_club_name,
   'period_start',l.metadata->'period_start','period_end',l.metadata->'period_end',
   'amount',l.amount,'paid_at',l.created_at);
 END IF;
 RETURN jsonb_build_object('available',true,'kind','commission','direction',v_direction,'club_name',v_club_name,
  'period_start',l.metadata->'period_start','period_end',l.metadata->'period_end',
  'own_commission',l.metadata->'own_commission','role',l.metadata->>'payee_role_at_transfer',
  'pass_through',l.metadata->'pass_through','amount',l.amount,'paid_at',l.created_at);
END $function$;
REVOKE ALL ON FUNCTION public.fn_my_weekly_rakeback_receipt(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.fn_my_weekly_rakeback_receipt(uuid) TO authenticated;
COMMENT ON FUNCTION public.fn_my_weekly_rakeback_receipt(uuid) IS
 'Read-only weekly rakeback/commission receipt for one posted chip_ledger leg of the caller''s own player wallet: what they received, never the rake they paid.';

-- @probe-for: public.fn_my_weekly_rakeback_receipt
DO $probe$
DECLARE v jsonb;
BEGIN
  -- A signed-in caller asking for a ledger id that is not theirs gets the
  -- refusal shape; the claim is set locally and undone with this block.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000c0de', 'role', 'authenticated')::text, true);
  v := public.fn_my_weekly_rakeback_receipt('00000000-0000-0000-0000-000000000000'::uuid);
  IF (v->>'available')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'fn_my_weekly_rakeback_receipt probe: %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $verify$
BEGIN
  IF position('rake_generated' in pg_get_functiondef('public.fn_my_weekly_rakeback_receipt(uuid)'::regprocedure)) > 0
     OR position('rakeback_pct' in pg_get_functiondef('public.fn_my_weekly_rakeback_receipt(uuid)'::regprocedure)) > 0 THEN
    RAISE EXCEPTION 'fn_my_weekly_rakeback_receipt still returns rake paid';
  END IF;
END $verify$;

COMMIT;
