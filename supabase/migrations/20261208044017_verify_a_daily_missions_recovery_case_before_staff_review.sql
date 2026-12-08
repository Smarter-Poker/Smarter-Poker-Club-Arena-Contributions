-- Admit only one verified, unpaid mission correction into active staff review.
-- @replaces-md5: public.fn_ca_propose_manual_adjustment(text,numeric,text,uuid,uuid,uuid,text,text)=da73a86110bccc223923e61fc67f12c8
-- @replaces-md5: public.fn_ca_approve_manual_adjustment(uuid,uuid,text,text)=87c480eddf6aa3f9b0c0a6c51b9b78ef
-- @replaces-md5: public.fn_ca_diamond_adjustment_settle(uuid)=dcd9030a3a39a8a612a3695142799f5a
-- @live-proof: NOT has_function_privilege('authenticated','smarter_private.daily_v1_review_recovery(uuid,text,numeric,text,uuid,uuid,uuid)','EXECUTE') AND NOT has_function_privilege('anon','smarter_private.daily_v1_review_recovery(uuid,text,numeric,text,uuid,uuid,uuid)','EXECUTE') AND NOT has_function_privilege('service_role','smarter_private.daily_v1_review_recovery(uuid,text,numeric,text,uuid,uuid,uuid)','EXECUTE')
-- @live-proof: position('daily_v1_review_recovery' in pg_get_functiondef('public.fn_ca_propose_manual_adjustment(text,numeric,text,uuid,uuid,uuid,text,text)'::regprocedure))>0 AND position('daily_v1_review_recovery' in pg_get_functiondef('public.fn_ca_approve_manual_adjustment(uuid,uuid,text,text)'::regprocedure))>0 AND position('daily_v1_review_recovery' in pg_get_functiondef('public.fn_ca_diamond_adjustment_settle(uuid)'::regprocedure))>0
-- @live-proof: position('public.fn_ca_propose_manual_adjustment' in pg_get_functiondef('public.fn_ca_diamond_adjustment_propose(text,uuid,numeric,text)'::regprocedure))>0 AND position('public.fn_ca_approve_manual_adjustment' in pg_get_functiondef('public.fn_ca_diamond_adjustment_approve(uuid,text)'::regprocedure))>0
BEGIN;
SET LOCAL lock_timeout = '4s';

CREATE FUNCTION smarter_private.daily_v1_review_recovery(
 p_player uuid, p_kind text, p_amount numeric, p_reason text, p_adjustment_id uuid,
 p_staff_actor uuid, p_tournament_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $review$
DECLARE
 signature text[];
 earned date;
 verified smarter_private.daily_v1_recovery_cases%ROWTYPE;
 journal smarter_private.daily_v1_days%ROWTYPE;
 native_count bigint;
 correct_native_count bigint;
 winner_id uuid;
 winner_status text;
BEGIN
 -- Old callers may vary whitespace, case or separators. Reserve those spellings too,
 -- but only the exact documented reason can address a private case.
 IF p_reason IS NULL OR p_reason !~* '^[[:space:]]*daily[[:space:]_-]*missions?[[:space:]_-]*recover(y|ies)' THEN
   RETURN NULL;
 END IF;
 -- The generic adjustment RPCs also admit the engine/service role and accept an
 -- explicit actor. Only the interactive staff route can use a mission recovery.
 IF auth.role() IS DISTINCT FROM 'authenticated' OR auth.uid() IS NULL
    OR NOT coalesce(public.fn_caller_session_is_live(),false) THEN
   RETURN jsonb_build_object('ok',false,'refused_reason','diamond_staff_session_required');
 END IF;
 IF NOT coalesce(public.fn_is_platform_admin(),false) THEN
   RETURN jsonb_build_object('ok',false,'refused_reason','platform_staff_only');
 END IF;
 IF p_staff_actor IS DISTINCT FROM auth.uid() THEN
   RETURN jsonb_build_object('ok',false,'refused_reason','mission_recovery_staff_identity_mismatch');
 END IF;
 signature := regexp_match(p_reason,'^Daily Missions recovery ([0-9]{4}-[0-9]{2}-[0-9]{2}) case ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');
 IF p_kind IS DISTINCT FROM 'diamond_wallet' OR p_player IS NULL OR p_amount IS DISTINCT FROM 4 OR p_tournament_id IS NOT NULL
    OR signature IS NULL OR NOT pg_input_is_valid(signature[1],'date') THEN
   RETURN jsonb_build_object('ok',false,'refused_reason','invalid_mission_recovery_request');
 END IF;
 earned := signature[1]::date;
 IF earned>(now() AT TIME ZONE 'America/Chicago')::date
    OR p_reason<>format('Daily Missions recovery %s case %s',to_char(earned,'YYYY-MM-DD'),signature[2]) THEN
   RETURN jsonb_build_object('ok',false,'refused_reason','invalid_mission_recovery_request');
 END IF;

 -- No staff case listing or case-ID-only lookup. The supplied triple must match.
 -- The case row serializes simultaneous proposals even when no adjustment exists yet.
 SELECT * INTO verified FROM smarter_private.daily_v1_recovery_cases c
  WHERE c.case_id=signature[2]::uuid AND c.user_id=p_player AND c.reward_date=earned FOR UPDATE;
 IF NOT FOUND THEN
   RETURN jsonb_build_object('ok',false,'refused_reason','mission_recovery_not_verified');
 END IF;
 -- A member already settling this board owns the same per-member lock. Return a
 -- retry instead of waiting in the opposite lock order to the native reward lane.
 IF NOT pg_try_advisory_xact_lock(hashtextextended('sp_daily_reward:'||p_player::text,0)) THEN
   RETURN jsonb_build_object('ok',false,'refused_reason','mission_recovery_busy');
 END IF;
 IF NOT EXISTS (SELECT FROM smarter_private.daily_v1_members m WHERE m.user_id=p_player AND m.starts_on<=earned)
 OR NOT EXISTS (SELECT FROM smarter_private.daily_v1_answers a WHERE a.user_id=p_player AND a.reward_date=earned AND a.owner='daily_v1') THEN
   RETURN jsonb_build_object('ok',false,'refused_reason','mission_recovery_not_verified');
 END IF;
 SELECT * INTO journal FROM smarter_private.daily_v1_days d
  WHERE d.user_id=p_player AND d.lane='missions' AND d.reward_date=earned;
 SELECT count(*), count(*) FILTER (WHERE t.transaction_type='daily_v1_mission' AND t.amount=4
       AND t.reference_id='challenge_claim:daily_v1_mission:'||p_player||':'||to_char(earned,'YYYY-MM-DD'))
   INTO native_count,correct_native_count
   FROM public.diamond_transactions t WHERE t.user_id=p_player AND t.amount>0
    AND (t.reference_id='challenge_claim:daily_v1_mission:'||p_player||':'||to_char(earned,'YYYY-MM-DD')
      OR (t.transaction_type='daily_v1_mission'
          AND t.created_at>=earned::timestamp AT TIME ZONE 'America/Chicago'
          AND t.created_at<(earned+1)::timestamp AT TIME ZONE 'America/Chicago'));
 IF journal.diamonds=4 AND 'mission-seal'=ANY(journal.items) AND (
    (journal.funding_reason='funded' AND native_count=1 AND correct_native_count=1 AND verified.adjustment_id IS NULL)
    OR (journal.funding_reason='staff_correction' AND native_count=0 AND EXISTS (SELECT FROM public.ca_diamond_adjustment_receipts r
         WHERE r.adjustment_id=verified.adjustment_id AND r.target_kind='diamond_wallet'
           AND r.target_id=p_player AND r.amount=4 AND r.receipt->>'reason'=p_reason
           AND r.receipt->>'direction'='credit'
           AND nullif(r.receipt->>'proposed_by','') IS NOT NULL AND nullif(r.receipt->>'approved_by','') IS NOT NULL
           AND r.receipt->>'proposed_by'<>r.receipt->>'approved_by'))) THEN
   RETURN jsonb_build_object('ok',false,'refused_reason','mission_recovery_already_paid');
 END IF;
 -- Conflicting native evidence or an earlier policy decision needs reconciliation.
 IF native_count<>0 OR verified.adjustment_id IS NOT NULL OR coalesce(journal.diamonds,0)<>0
 OR (journal.funding_reason IS NOT NULL AND journal.funding_reason<>'issuer_unavailable')
 OR EXISTS (SELECT FROM public.ca_manual_adjustments a WHERE a.reason=p_reason AND a.asset='diamonds'
      AND a.target_kind='diamond_wallet' AND a.target_id=p_player AND a.amount=4 AND a.status='settled') THEN
   RETURN jsonb_build_object('ok',false,'refused_reason','mission_recovery_ineligible');
 END IF;
 -- Preserve legacy duplicates and declined requests in the audit trail. Among
 -- valid active rows, only the oldest is eligible. Rejection frees that place.
 SELECT a.id,a.status INTO winner_id,winner_status FROM public.ca_manual_adjustments a
  WHERE a.reason=p_reason AND a.asset='diamonds' AND a.target_kind='diamond_wallet'
    AND a.target_id=p_player AND a.amount=4 AND a.tournament_id IS NULL AND a.actor IS NOT NULL
    AND (a.status='proposed' OR (a.status='approved' AND a.approver IS NOT NULL AND a.approver<>a.actor))
  ORDER BY a.created_at ASC NULLS LAST,a.id ASC LIMIT 1;
 IF NOT FOUND AND p_adjustment_id IS NOT NULL THEN
   RETURN jsonb_build_object('ok',false,'refused_reason','mission_recovery_ineligible');
 END IF;
 IF FOUND AND winner_id IS DISTINCT FROM p_adjustment_id THEN
   RETURN jsonb_build_object('ok',false,'refused_reason','mission_recovery_already_requested',
                             'adjustment_id',winner_id,'status',winner_status);
 END IF;
 RETURN jsonb_build_object('ok',true);
END $review$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_review_recovery(uuid,text,numeric,text,uuid,uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role;

-- Modify just the three decision points in the known native definitions. Keep the
-- running bodies, ACLs, four-eyes audit, exact-once receipt replay and Mint unchanged.
DO $install$
DECLARE
 change record;
 definition text;
 needle text;
BEGIN
 IF to_regprocedure('smarter_private.daily_v1_wallet_cap_usage(uuid,date)') IS NULL THEN
   RAISE EXCEPTION 'Install the verified mission wallet cap accounting first';
 END IF;
 FOR change IN SELECT * FROM (VALUES
   ('public.fn_ca_propose_manual_adjustment(text,numeric,text,uuid,uuid,uuid,text,text)'::regprocedure,
     'da73a86110bccc223923e61fc67f12c8',
     $decl$  v_asset text;$decl$, $decl$  v_asset text;
  v_review jsonb;$decl$,
     $pos$  IF v_actor IS NULL THEN$pos$,
     $new$  v_review := smarter_private.daily_v1_review_recovery(p_target_id,v_kind,p_amount,p_reason,NULL,v_actor,p_tournament_id);
  IF v_review IS NOT NULL THEN
    IF (v_review->>'ok')::boolean IS NOT TRUE THEN RETURN v_review; END IF;
    SELECT coalesce(nullif(btrim(p.username),''),p.full_name,p.id::text) INTO STRICT v_label
      FROM public.profiles p WHERE p.id=v_actor;
  END IF;
  IF v_actor IS NULL THEN$new$),
   ('public.fn_ca_approve_manual_adjustment(uuid,uuid,text,text)'::regprocedure,
     '87c480eddf6aa3f9b0c0a6c51b9b78ef',
     $decl$  v_row      public.ca_manual_adjustments%ROWTYPE;$decl$, $decl$  v_row      public.ca_manual_adjustments%ROWTYPE;
  v_review jsonb;$decl$,
     $pos$  -- Four eyes. The CHECK would refuse this too; saying why is the point.$pos$,
     $new$  v_review := smarter_private.daily_v1_review_recovery(v_row.target_id,v_row.target_kind,v_row.amount,
                    v_row.reason,v_row.id,v_approver,v_row.tournament_id);
  IF v_review IS NOT NULL THEN
    IF (v_review->>'ok')::boolean IS NOT TRUE THEN RETURN v_review; END IF;
    SELECT coalesce(nullif(btrim(p.username),''),p.full_name,p.id::text) INTO STRICT v_label
      FROM public.profiles p WHERE p.id=v_approver;
  END IF;
  -- Four eyes. The CHECK would refuse this too; saying why is the point.$new$),
   ('public.fn_ca_diamond_adjustment_settle(uuid)'::regprocedure,
     'dcd9030a3a39a8a612a3695142799f5a',
     $decl$  v_spend boolean;$decl$, $decl$  v_spend boolean;
  v_review jsonb;$decl$,
     $pos$  v_deposit := v_adj.reason = 'KingFish Daily Missions correction reserve';$pos$,
     $new$  -- A previously approved legacy duplicate cannot jump the selected case.
  v_review := smarter_private.daily_v1_review_recovery(v_adj.target_id,v_adj.target_kind,v_adj.amount,v_adj.reason,v_adj.id,v_uid,v_adj.tournament_id);
  IF v_review->>'ok'='false' THEN RETURN v_review; END IF;
  v_deposit := v_adj.reason = 'KingFish Daily Missions correction reserve';$new$)
 ) AS edits(signature,preimage,old_declaration,new_declaration,old_gate,new_gate)
 LOOP
   definition := pg_get_functiondef(change.signature);
   IF md5(definition)<>change.preimage THEN
      RAISE EXCEPTION 'Expected the reviewed predecessor of %',change.signature;
   END IF;
   FOREACH needle IN ARRAY ARRAY[change.old_declaration,change.old_gate] LOOP
     IF (length(definition)-length(replace(definition,needle,'')))<>length(needle) THEN
       RAISE EXCEPTION 'Expected one review insertion point for %',change.signature;
     END IF;
   END LOOP;
   EXECUTE replace(replace(definition,change.old_declaration,change.new_declaration),change.old_gate,change.new_gate);
 END LOOP;
END $install$;

-- @probe-for: smarter_private.daily_v1_review_recovery
DO $probe$
BEGIN
 PERFORM smarter_private.daily_v1_review_recovery(NULL,NULL,NULL,NULL,NULL,NULL,NULL);
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_propose_manual_adjustment
DO $probe$
BEGIN
 PERFORM public.fn_ca_propose_manual_adjustment(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_approve_manual_adjustment
DO $probe$
BEGIN
 PERFORM public.fn_ca_approve_manual_adjustment(NULL,NULL,NULL,NULL);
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
