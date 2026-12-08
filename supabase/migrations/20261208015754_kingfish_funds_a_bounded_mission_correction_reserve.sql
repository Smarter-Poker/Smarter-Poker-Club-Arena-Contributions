-- Owner ruling, December 7, 2026: "PULL 2 MILLION DIAMONDS FROM THE KINGFISH WALLET AND USE THOSE"
-- @replaces-md5: public.fn_ca_diamond_adjustment_propose(text,uuid,numeric,text)=03fe72a96a3d18e49f0e4e973d810f4d
-- @replaces-md5: public.fn_ca_diamond_adjustment_settle(uuid)=909dd285ffdb39ea90ab00bb2302642d
-- @replaces-md5: public.fn_ca_diamond_house_available()=9ff2bf1983563ce706cfa786f5d0b73e
-- @live-proof: EXISTS (SELECT FROM public.ca_daily_mission_correction_reserve WHERE id=1)
-- @live-proof: NOT has_table_privilege('service_role','public.ca_daily_mission_correction_reserve','UPDATE,DELETE,INSERT,TRUNCATE') AND NOT has_table_privilege('authenticated','public.ca_daily_mission_correction_reserve','SELECT,UPDATE,INSERT,DELETE')
-- @live-proof: has_function_privilege('authenticated','public.fn_ca_mission_correction_reserve_status()','EXECUTE') AND NOT has_function_privilege('anon','public.fn_ca_mission_correction_reserve_status()','EXECUTE') AND position('mission_reserve_insufficient' in pg_get_functiondef('public.fn_ca_diamond_adjustment_settle(uuid)'::regprocedure))>0
-- @live-proof: EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.ca_diamond_house'::regclass AND tgname='mission_reserve_protects_house_balance' AND tgenabled='O')
BEGIN;
SET LOCAL lock_timeout='4s';

DO $preimage$
BEGIN
 IF md5(pg_get_functiondef('public.fn_ca_diamond_adjustment_propose(text,uuid,numeric,text)'::regprocedure)) <> '03fe72a96a3d18e49f0e4e973d810f4d'
 OR md5(pg_get_functiondef('public.fn_ca_diamond_adjustment_settle(uuid)'::regprocedure)) <> '909dd285ffdb39ea90ab00bb2302642d'
 OR md5(pg_get_functiondef('public.fn_ca_diamond_house_available()'::regprocedure)) <> '9ff2bf1983563ce706cfa786f5d0b73e'
 OR NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.ca_diamond_adjustment_receipts'::regclass AND tgname='daily_missions_record_staff_correction' AND tgenabled='O') THEN
   RAISE EXCEPTION 'Expected the reviewed Staff Desk, House availability and proved mission recovery trigger';
 END IF;
END $preimage$;

-- This value is a restriction on existing House custody. Its balance is never added to supply.
CREATE TABLE public.ca_daily_mission_correction_reserve (
 id smallint PRIMARY KEY CHECK (id=1),
 funding_adjustment_id uuid UNIQUE REFERENCES public.ca_diamond_adjustment_receipts(adjustment_id) DEFERRABLE INITIALLY DEFERRED,
 remaining bigint NOT NULL DEFAULT 0 CHECK (remaining BETWEEN 0 AND 2000000),
 CHECK (funding_adjustment_id IS NOT NULL OR remaining=0)
);
ALTER TABLE public.ca_daily_mission_correction_reserve ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_daily_mission_correction_reserve FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.ca_daily_mission_correction_reserve TO service_role;
CREATE POLICY service_reads_mission_reserve ON public.ca_daily_mission_correction_reserve FOR SELECT TO service_role USING (true);
INSERT INTO public.ca_daily_mission_correction_reserve(id) VALUES(1);

CREATE UNIQUE INDEX ca_one_kingfish_mission_reserve_request ON public.ca_manual_adjustments(reason)
 WHERE asset='diamonds' AND reason='KingFish Daily Missions correction reserve' AND status IN ('proposed','approved','settled');

CREATE OR REPLACE FUNCTION public.fn_ca_diamond_house_available()
RETURNS bigint LANGUAGE sql STABLE SET search_path=public,pg_temp AS $available$
 SELECT h.balance::bigint - public.fn_ca_diamond_earmarks_open(NULL) - r.remaining
 FROM public.ca_diamond_house h JOIN public.ca_daily_mission_correction_reserve r ON r.id=h.id WHERE h.id=1
$available$;

CREATE FUNCTION smarter_private.daily_v1_protect_reserve() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $guard$
DECLARE reserved bigint;
BEGIN
 SELECT remaining INTO STRICT reserved FROM public.ca_daily_mission_correction_reserve WHERE id=1;
 IF reserved=0 THEN RETURN NULL; END IF;
 IF TG_OP='UPDATE' THEN
   IF NEW.id=1 AND NEW.balance>=reserved THEN RETURN NULL; END IF;
 END IF;
 RAISE EXCEPTION 'KingFish mission correction reserve requires % diamonds to remain in House custody', reserved
     USING ERRCODE='23514';
END $guard$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_protect_reserve() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER mission_reserve_protects_house_balance AFTER UPDATE OR DELETE ON public.ca_diamond_house
 FOR EACH ROW EXECUTE FUNCTION smarter_private.daily_v1_protect_reserve();
CREATE TRIGGER mission_reserve_protects_house_on_truncate AFTER TRUNCATE ON public.ca_diamond_house
 FOR EACH STATEMENT EXECUTE FUNCTION smarter_private.daily_v1_protect_reserve();

CREATE FUNCTION public.fn_ca_mission_correction_reserve_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $status$
BEGIN
 IF NOT public.fn_is_platform_admin() THEN RETURN jsonb_build_object('ok',false,'refused_reason','platform_staff_only'); END IF;
 IF NOT public.fn_caller_session_is_live() THEN RETURN jsonb_build_object('ok',false,'refused_reason','diamond_staff_session_required'); END IF;
 RETURN (SELECT jsonb_build_object('ok',true,'authorized',2000000,
   'donor_id',(SELECT id FROM public.profiles WHERE player_number='1' AND lower(username)='kingfish'),
   'deposited',CASE WHEN r.funding_adjustment_id IS NULL THEN 0 ELSE 2000000 END,
   'spent',CASE WHEN r.funding_adjustment_id IS NULL THEN 0 ELSE 2000000-r.remaining END,'remaining',r.remaining,
   'funding_adjustment_id',a.id,'funding_status',a.status,'deposit_reason','KingFish Daily Missions correction reserve',
   'single_mint_cap',(SELECT per_operation_cap_diamonds FROM public.ca_mint_policy WHERE id=1))
   FROM public.ca_daily_mission_correction_reserve r LEFT JOIN public.ca_manual_adjustments a
     ON a.asset='diamonds' AND a.reason='KingFish Daily Missions correction reserve' AND a.status IN ('proposed','approved','settled')
   WHERE r.id=1);
END $status$;
REVOKE ALL ON FUNCTION public.fn_ca_mission_correction_reserve_status() FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_mission_correction_reserve_status() TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_ca_diamond_adjustment_propose(p_target_kind text, p_target_id uuid, p_amount numeric, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_house constant uuid := '00000000-0000-0000-0000-00000000d1a0';
  v_uid   uuid := auth.uid();
  v_kind  text := lower(btrim(COALESCE(p_target_kind, '')));
  v_label text;
  v_existing uuid;
BEGIN
  IF NOT public.fn_is_platform_admin() THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'platform_staff_only');
  END IF;
  IF NOT public.fn_caller_session_is_live() THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'diamond_staff_session_required');
  END IF;
  IF v_kind NOT IN ('diamond_wallet', 'diamond_house') THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'not_a_diamond_target', 'target_kind', v_kind);
  END IF;
  IF v_kind = 'diamond_wallet'
     AND (p_target_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_target_id)) THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'player_not_found', 'target_id', p_target_id);
  END IF;
  IF v_kind = 'diamond_house' AND p_target_id IS NOT NULL AND p_target_id <> c_house THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'the_house_target_is_the_house_sentinel_or_null',
      'target_id', p_target_id);
  END IF;
  IF btrim(p_reason)='KingFish Daily Missions correction reserve' THEN
    IF v_kind IS DISTINCT FROM 'diamond_wallet' OR p_amount IS DISTINCT FROM -2000000 OR NOT EXISTS (
      SELECT FROM public.profiles WHERE id=p_target_id AND player_number='1' AND lower(username)='kingfish') THEN
      RETURN jsonb_build_object('ok',false,'refused_reason','invalid_mission_reserve_funding');
    END IF;
    PERFORM 1 FROM public.ca_daily_mission_correction_reserve WHERE id=1 FOR UPDATE;
    SELECT id INTO v_existing FROM public.ca_manual_adjustments WHERE asset='diamonds'
      AND reason='KingFish Daily Missions correction reserve' AND status IN ('proposed','approved','settled');
    IF FOUND THEN RETURN jsonb_build_object('ok',false,'refused_reason','mission_reserve_funding_already_requested',
        'adjustment_id',v_existing); END IF;
  END IF;
  SELECT COALESCE(NULLIF(btrim(p.username), ''), p.full_name, p.id::text) INTO v_label
    FROM public.profiles p WHERE p.id = v_uid;
  RETURN public.fn_ca_propose_manual_adjustment(
           p_reason, p_amount, v_kind,
           CASE WHEN v_kind = 'diamond_house' THEN c_house ELSE p_target_id END,
           NULL, v_uid, v_label, 'diamonds');
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_diamond_adjustment_settle(p_adjustment_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_house   constant uuid := '00000000-0000-0000-0000-00000000d1a0';
  v_uid     uuid := auth.uid();
  v_label   text;
  v_adj     public.ca_manual_adjustments%ROWTYPE;
  v_src     public.ca_diamond_correction_source%ROWTYPE;
  v_prior   public.ca_diamond_adjustment_receipts%ROWTYPE;
  v_n       numeric;
  v_credit  boolean;
  v_player  boolean;
  v_reason  text;
  v_plan    text[];
  v_step    text;
  v_holder  text;
  v_key     text;
  v_leg     jsonb;
  v_legs    jsonb := '[]'::jsonb;
  v_moved   numeric := 0;
  v_refusal jsonb;
  v_receipt jsonb;
  v_deposit boolean;
  v_spend boolean;
  v_reserve public.ca_daily_mission_correction_reserve%ROWTYPE;
  v_donor_balance bigint;
  v_collateral numeric;
BEGIN
  IF NOT public.fn_is_platform_admin() THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'platform_staff_only');
  END IF;
  IF NOT public.fn_caller_session_is_live() THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'diamond_staff_session_required');
  END IF;

  SELECT * INTO v_adj FROM public.ca_manual_adjustments WHERE id = p_adjustment_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'not_found', 'adjustment_id', p_adjustment_id);
  END IF;
  IF v_adj.asset IS DISTINCT FROM 'diamonds' OR v_adj.target_kind NOT IN ('diamond_wallet', 'diamond_house') THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'not_a_diamond_adjustment',
      'adjustment_id', p_adjustment_id, 'asset', v_adj.asset, 'target_kind', v_adj.target_kind);
  END IF;

  -- EXACTLY ONCE. The row is locked, so a second caller waits here and then
  -- reads what the first committed: a replay moves nothing and answers what
  -- the settlement answered.
  IF v_adj.status = 'settled' THEN
    SELECT * INTO v_prior FROM public.ca_diamond_adjustment_receipts WHERE adjustment_id = v_adj.id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'refused_reason', 'settled_without_a_receipt',
        'adjustment_id', p_adjustment_id);
    END IF;
    RETURN v_prior.receipt || jsonb_build_object('replayed', true);
  END IF;
  IF v_adj.status <> 'approved' THEN
    RETURN jsonb_build_object('ok', false, 'refused_reason', 'not_approved',
      'adjustment_id', p_adjustment_id, 'status', v_adj.status);
  END IF;

  v_deposit := v_adj.reason = 'KingFish Daily Missions correction reserve';
  v_spend := starts_with(v_adj.reason,'Daily Missions recovery');
  IF v_deposit OR v_spend THEN
    IF v_adj.actor IS NULL OR v_adj.approver IS NULL OR v_adj.actor=v_adj.approver THEN
      RETURN jsonb_build_object('ok',false,'refused_reason','four_eyes_violated');
    END IF;
    -- Use the same lock order as the native Diamond Mint. Refusals never publish a partial journal.
    PERFORM pg_advisory_xact_lock(hashtext('ca_mint_ledger:diamonds'));
    SELECT * INTO STRICT v_reserve FROM public.ca_daily_mission_correction_reserve WHERE id=1 FOR UPDATE;
    IF EXISTS (SELECT FROM public.ca_payout_freeze WHERE scope='diamond_issuance' AND cleared_at IS NULL) THEN
      RETURN jsonb_build_object('ok',false,'refused_reason','diamond_issuance_frozen');
    END IF;
    IF v_deposit THEN
      SELECT diamonds INTO v_donor_balance FROM public.profiles WHERE id=v_adj.target_id
        AND player_number='1' AND lower(username)='kingfish' FOR UPDATE;
      IF NOT FOUND OR v_adj.target_kind<>'diamond_wallet' OR v_adj.amount<>-2000000 THEN
        RETURN jsonb_build_object('ok',false,'refused_reason','invalid_mission_reserve_funding');
      END IF;
      IF v_reserve.funding_adjustment_id IS NOT NULL THEN
        RETURN jsonb_build_object('ok',false,'refused_reason','mission_reserve_already_funded');
      END IF;
      IF NOT EXISTS (SELECT FROM public.ca_mint_policy WHERE id=1 AND per_operation_cap_diamonds>=2000000 AND rolling_24h_cap_diamonds IS NOT NULL) THEN
        RETURN jsonb_build_object('ok',false,'refused_reason','amount_over_the_single_mint_cap');
      END IF;
      SELECT coalesce(sum(greatest(issued-consumed-refunded-arena_reserved,0)),0) INTO v_collateral
        FROM public.diamond_purchase_lots WHERE user_id=v_adj.target_id;
      IF v_donor_balance IS NULL OR v_donor_balance-v_collateral < 2000000 THEN
        RETURN jsonb_build_object('ok',false,'refused_reason','insufficient_transferable_diamonds');
      END IF;
    ELSE
      IF v_adj.amount<>4 OR v_adj.target_kind<>'diamond_wallet' THEN
        RETURN jsonb_build_object('ok',false,'refused_reason','invalid_mission_reserve_payment');
      END IF;
      IF v_reserve.funding_adjustment_id IS NULL OR v_reserve.remaining<4 THEN
        RETURN jsonb_build_object('ok',false,'refused_reason','mission_reserve_insufficient');
      END IF;
      IF to_regprocedure('smarter_private.daily_v1_wallet_cap_usage(uuid,date)') IS NULL THEN
        RETURN jsonb_build_object('ok',false,'refused_reason','mission_wallet_caps_not_installed');
      END IF;
    END IF;
    v_src.source := 'diamond_house';
  ELSE
    SELECT * INTO v_src FROM public.ca_diamond_correction_source WHERE id=1;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok',false,'refused_reason','diamond_correction_source_not_authorized',
        'adjustment_id',p_adjustment_id);
    END IF;
  END IF;

  SELECT COALESCE(NULLIF(btrim(p.username), ''), p.full_name, p.id::text) INTO v_label
    FROM public.profiles p WHERE p.id = v_uid;
  v_n      := abs(v_adj.amount);
  v_credit := v_adj.amount > 0;
  v_player := v_adj.target_kind = 'diamond_wallet';
  -- Each step is <mint|burn>:<player|house>, in the order the Mint runs them.
  -- A house row has no counterparty but the register, whatever pays.
  v_plan := CASE
    WHEN v_player AND v_src.source = 'diamond_house' AND v_credit THEN ARRAY['burn:house', 'mint:player']
    WHEN v_player AND v_src.source = 'diamond_house' THEN ARRAY['burn:player', 'mint:house']
    WHEN v_player AND v_credit THEN ARRAY['mint:player']
    WHEN v_player THEN ARRAY['burn:player']
    WHEN v_credit THEN ARRAY['mint:house']
    ELSE ARRAY['burn:house']
  END;
  v_reason := format('Diamond adjustment %s (proposed by %s, approved by %s): %s',
                     v_adj.id, COALESCE(v_adj.actor_label, v_adj.actor::text),
                     COALESCE(v_adj.approver_label, v_adj.approver::text), v_adj.reason);

  BEGIN
    IF v_spend THEN
      UPDATE public.ca_daily_mission_correction_reserve SET remaining=remaining-4 WHERE id=1;
    END IF;
    FOREACH v_step IN ARRAY v_plan LOOP
      v_holder := split_part(v_step, ':', 2);
      v_key    := 'diamond-adjustment:' || v_adj.id::text || ':' || v_step;
      IF split_part(v_step, ':', 1) = 'mint' THEN
        v_leg := public.fn_ca_mint('diamonds', v_holder,
                   CASE WHEN v_holder = 'house' THEN c_house ELSE v_adj.target_id END,
                   v_n, v_reason, v_key, 'admin');
      ELSE
        v_leg := public.fn_ca_burn('diamonds', v_holder,
                   CASE WHEN v_holder = 'house' THEN c_house ELSE v_adj.target_id END,
                   v_n, v_reason, v_key, 'admin');
      END IF;
      IF COALESCE((v_leg ->> 'ok')::boolean, false) IS NOT TRUE THEN
        v_refusal := jsonb_build_object('ok', false,
          'refused_reason', COALESCE(v_leg ->> 'reason', 'the_mint_refused'),
          'adjustment_id', p_adjustment_id, 'status', 'approved', 'source', v_src.source,
          'leg', v_step, 'mint_answer', v_leg);
        RAISE EXCEPTION 'a Diamond adjustment leg was refused' USING ERRCODE = 'P0961';
      END IF;
      IF COALESCE((v_leg ->> 'replayed')::boolean, false) THEN
        RAISE EXCEPTION 'Diamond adjustment %: the Mint had already answered op id %; refusing to record a settlement this door did not make',
          v_adj.id, v_key;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.ca_mint_ledger m
                      WHERE m.op_id = v_key AND m.asset = 'diamonds' AND m.amount = v_n
                        AND m.action = split_part(v_step, ':', 1) AND m.holder_type = v_holder) THEN
        RAISE EXCEPTION 'Diamond adjustment %: the register does not carry leg %', v_adj.id, v_step;
      END IF;
      v_moved := v_moved + CASE WHEN split_part(v_step, ':', 1) = 'mint' THEN v_n ELSE -v_n END;
      v_legs  := v_legs || jsonb_build_array(v_leg);
    END LOOP;

    v_receipt := jsonb_build_object(
      'ok', true, 'replayed', false, 'adjustment_id', v_adj.id, 'status', 'settled',
      'asset', 'diamonds', 'target_kind', v_adj.target_kind, 'target_id', v_adj.target_id,
      'amount', v_adj.amount, 'direction', CASE WHEN v_credit THEN 'credit' ELSE 'debit' END,
      'source', v_src.source, 'supply_moved', v_moved, 'legs', v_legs, 'reason', v_adj.reason,
      'proposed_by', v_adj.actor, 'proposed_by_label', v_adj.actor_label,
      'approved_by', v_adj.approver, 'approved_by_label', v_adj.approver_label,
      'approved_at', v_adj.approved_at,
      'settled_by', v_uid, 'settled_by_label', v_label, 'settled_at', now());
    IF v_deposit THEN
      IF public.fn_ca_diamond_house_available() IS NULL OR public.fn_ca_diamond_house_available()<2000000 THEN
        RAISE EXCEPTION 'House cannot set aside the full KingFish deposit without using existing earmarks';
      END IF;
      UPDATE public.ca_daily_mission_correction_reserve SET remaining=2000000,funding_adjustment_id=v_adj.id WHERE id=1;
    END IF;
    IF v_spend OR v_deposit THEN
      v_receipt:=v_receipt || jsonb_build_object('reserve','kingfish_daily_missions',
        'funding_adjustment_id',coalesce(v_reserve.funding_adjustment_id,v_adj.id));
    END IF;
    INSERT INTO public.ca_diamond_adjustment_receipts
      (adjustment_id, target_kind, target_id, amount, source, settled_by, settled_by_label, receipt)
    VALUES
      (v_adj.id, v_adj.target_kind, v_adj.target_id, v_adj.amount, v_src.source, v_uid, v_label, v_receipt);
    UPDATE public.ca_manual_adjustments SET status = 'settled'
     WHERE id = v_adj.id AND status = 'approved';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Diamond adjustment %: the approved row could not be marked settled', v_adj.id;
    END IF;
  EXCEPTION WHEN SQLSTATE 'P0961' THEN
    IF v_refusal IS NULL THEN
      RAISE;
    END IF;
    RETURN v_refusal;
  END;
  RETURN v_receipt;
END $function$;

-- The game-specific guarantee and Spin rules continue to use their own commitments.
-- Their reserve tests must exclude the amount held for approved mission corrections.
-- Keep the raw House balance on existing register and custody receipts.
-- @replaces-md5: public.fn_poker_diamond_create_spin(jsonb,uuid)=0e3becd7819a0f58b99cfd6cc2750b5a
-- @replaces-md5: public.fn_poker_diamond_spin_draw(uuid,uuid,uuid)=f29373a83570e158d6c5ab32638468d7
-- @replaces-md5: public.fn_poker_diamond_tournament_settle_overlay(uuid,text,numeric)=3a48520cfc2c31b2279f1d14ef9b41fe

CREATE FUNCTION smarter_private.house_balance_after_mission_reserve(p_held numeric)
RETURNS numeric LANGUAGE sql STABLE SET search_path = '' AS $cover$
  SELECT COALESCE((
    SELECT p_held - r.remaining
    FROM public.ca_daily_mission_correction_reserve r
    WHERE r.id = 1
  ), 0);
$cover$;
REVOKE ALL ON FUNCTION smarter_private.house_balance_after_mission_reserve(numeric)
FROM PUBLIC, anon, authenticated, service_role;

DO $admission$
DECLARE
  change record;
  definition text;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    ('public.fn_poker_diamond_create_spin(jsonb,uuid)'::regprocedure,
     '0e3becd7819a0f58b99cfd6cc2750b5a',
     $old$SELECT COALESCE(h.balance, 0) INTO v_held FROM public.ca_diamond_house h WHERE h.id = 1;$old$,
     $new$SELECT smarter_private.house_balance_after_mission_reserve(h.balance) INTO v_held
    FROM public.ca_diamond_house h WHERE h.id = 1;$new$),
    ('public.fn_poker_diamond_spin_draw(uuid,uuid,uuid)'::regprocedure,
     'f29373a83570e158d6c5ab32638468d7',
     $old$  IF COALESCE(v_held_before, 0) < v_cover THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'diamond_spin_reserve_cannot_cover_the_table',
      'required_cover', v_cover, 'source_balance', COALESCE(v_held_before, 0));
  END IF;$old$,
     $new$  DECLARE
    v_available numeric := smarter_private.house_balance_after_mission_reserve(v_held_before);
  BEGIN
    IF v_available < v_cover THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'diamond_spin_reserve_cannot_cover_the_table',
        'required_cover', v_cover, 'source_balance', v_available);
    END IF;
  END;$new$),
    ('public.fn_poker_diamond_tournament_settle_overlay(uuid,text,numeric)'::regprocedure,
     '3a48520cfc2c31b2279f1d14ef9b41fe',
     $old$    IF v_before < v_amount THEN
      RAISE EXCEPTION 'diamond_house_cannot_pay_the_overlay:% held, % needed', v_before, v_amount
        USING ERRCODE = '23514';
    END IF;$old$,
     $new$    DECLARE
      v_available numeric := smarter_private.house_balance_after_mission_reserve(v_before);
    BEGIN
      IF v_available < v_amount THEN
        RAISE EXCEPTION 'diamond_house_cannot_pay_the_overlay:% held, % needed', v_available, v_amount
          USING ERRCODE = '23514';
      END IF;
    END;$new$)
  ) AS changes(signature, preimage, original, replacement)
  LOOP
    definition := pg_get_functiondef(change.signature);
    IF md5(definition) <> change.preimage OR strpos(definition, change.original) = 0 THEN
      RAISE EXCEPTION 'The current House cover check in % differs from the reviewed version', change.signature;
    END IF;
    EXECUTE replace(definition, change.original, change.replacement);
  END LOOP;
END $admission$;

-- These inputs cannot identify a financial transaction. The destructive and successful branches
-- run on the real native functions in the disposable PostgreSQL qualification.
-- @probe-for: public.fn_ca_mission_correction_reserve_status
DO $probe$
BEGIN
 PERFORM public.fn_ca_mission_correction_reserve_status();
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_diamond_adjustment_propose
DO $probe$
BEGIN
 PERFORM public.fn_ca_diamond_adjustment_propose(NULL,NULL,NULL,NULL);
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_diamond_adjustment_settle
DO $probe$
BEGIN
 PERFORM public.fn_ca_diamond_adjustment_settle(NULL);
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
