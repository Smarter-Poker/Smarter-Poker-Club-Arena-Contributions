-- Read-only pg_get_functiondef capture. These functions execute only in the local synthetic database.
CREATE OR REPLACE FUNCTION public.fn_cashier_exact_intent_begin(p_action text, p_club uuid, p_operation uuid, p_intent jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_existing public.cashier_rpc_operation_intents%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN
    RETURN jsonb_build_object('state', 'return', 'response',
      jsonb_build_object('success', false, 'error', 'Not Authenticated'));
  END IF;
  IF p_operation IS NULL THEN
    RETURN jsonb_build_object('state', 'return', 'response',
      jsonb_build_object('success', false, 'error', 'A Retry Key Is Required'));
  END IF;

  -- Global ownership prevents two actors racing the same UUID through the
  -- legacy core's looser metadata replay lookup.
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-exact-intent:' || p_operation, 0));
  SELECT * INTO v_existing
    FROM public.cashier_rpc_operation_intents
   WHERE operation_id = p_operation
   FOR UPDATE;

  IF FOUND THEN
    IF v_existing.actor_user_id IS DISTINCT FROM v_actor
       OR v_existing.action IS DISTINCT FROM p_action
       OR v_existing.club_id IS DISTINCT FROM p_club
       OR v_existing.operation_intent IS DISTINCT FROM p_intent THEN
      RETURN jsonb_build_object('state', 'return', 'response',
        jsonb_build_object('success', false,
          'error', 'That Retry Key Belongs To A Different Cashier Request'));
    END IF;
    IF v_existing.receipt IS NOT NULL THEN
      RETURN jsonb_build_object('state', 'return', 'response',
        v_existing.receipt || jsonb_build_object('replayed', true));
    END IF;
    IF NOT public.fn_ca_launch_accounting_accepts(v_existing.club_id,v_existing.created_at) THEN
      RETURN jsonb_build_object('state','return','response',jsonb_build_object('success',false,'error','Prior Launch Cashier Request Was Waived'));
    END IF;
    RETURN jsonb_build_object('state', 'proceed');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.chip_transactions t
     WHERE t.metadata ->> 'op_id' = p_operation::text
  ) OR EXISTS (
    SELECT 1 FROM public.chip_requests r
     WHERE r.op_id = p_operation
  ) THEN
    RETURN jsonb_build_object('state', 'return', 'response',
      jsonb_build_object('success', false,
        'error', 'That Legacy Retry Key Cannot Be Verified; Reconcile It Before Retrying'));
  END IF;

  INSERT INTO public.cashier_rpc_operation_intents(
    operation_id, actor_user_id, action, club_id, operation_intent, intent_fingerprint
  ) VALUES (
    p_operation, v_actor, p_action, p_club, p_intent, md5(p_intent::text)
  );
  RETURN jsonb_build_object('state', 'proceed');
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_cashier_exact_intent_finish(p_operation uuid, p_receipt jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF coalesce((p_receipt ->> 'success')::boolean, false) THEN
    UPDATE public.cashier_rpc_operation_intents
       SET receipt = p_receipt, completed_at = clock_timestamp()
     WHERE operation_id = p_operation AND actor_user_id = auth.uid();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'cashier_operation_owner_changed' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN p_receipt;
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_cashier_browser_recovery_valid(p_actor_id uuid, p_club_id uuid, p_kind text, p_intent_key text, p_envelope jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_identity text; v_targets jsonb; v_target text; v_failure jsonb; v_value jsonb; v_seen text[]:=ARRAY[]::text[];
 -- Operation identities accept every UUID shape; only the zero sentinel is invalid.
 v_uuid constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
 v_entity constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
 IF p_actor_id IS NULL OR p_club_id IS NULL OR p_actor_id='00000000-0000-0000-0000-000000000000'::uuid OR p_club_id='00000000-0000-0000-0000-000000000000'::uuid
 OR p_kind IS NULL OR p_kind NOT IN ('wallet','transfer') OR p_intent_key IS NULL OR length(p_intent_key)>160
 OR p_envelope IS NULL OR jsonb_typeof(p_envelope)<>'object' OR octet_length(p_envelope::text)>16777216
 OR p_envelope->'version' IS DISTINCT FROM '1'::jsonb
 OR p_envelope->>'userId' IS DISTINCT FROM p_actor_id::text OR p_envelope->>'clubId' IS DISTINCT FROM p_club_id::text
 OR jsonb_typeof(p_envelope->'createdAt') IS DISTINCT FROM 'number'
 OR (p_envelope->>'createdAt')::numeric<0 OR (p_envelope->>'createdAt')::numeric>1000000000000000 THEN RETURN false;END IF;
 IF p_kind='wallet' THEN
  IF p_envelope-ARRAY['version','userId','clubId','action','digest','operationId','createdAt']<>'{}'::jsonb
  OR p_envelope->>'action' IS NULL OR p_envelope->>'action' NOT IN ('fn_club_bank_send','fn_club_bank_claim_back','fn_club_wallet_claim_back','fn_agent_wallet_send','fn_agent_wallet_claim_back','fn_club_bank_reverse','fn_promo_wallet_send','fn_club_promo_wallet_send')
  OR coalesce(p_envelope->>'digest','')!~'^[0-9a-f]{64}$'
  OR p_intent_key IS DISTINCT FROM (p_envelope->>'action')||':'||(p_envelope->>'digest')
  OR coalesce(p_envelope->>'operationId','')!~*v_uuid OR p_envelope->>'operationId'='00000000-0000-0000-0000-000000000000' THEN RETURN false;END IF;
  RETURN true;
 END IF;
 IF p_intent_key!~'^[0-9a-f]{64}$'
 OR p_envelope-ARRAY['version','userId','clubId','kind','amount','targetIds','targetAmounts','failures','submissionId','opIds','destinations','source','ticketNote','tournamentId','createdAt']<>'{}'::jsonb
 OR coalesce(p_envelope->>'kind','') NOT IN ('send','ticket')
 OR coalesce(p_envelope->>'submissionId','')!~*v_uuid OR p_envelope->>'submissionId'='00000000-0000-0000-0000-000000000000'
 OR jsonb_typeof(p_envelope->'amount') IS DISTINCT FROM 'number'
 OR (p_envelope->>'amount')::numeric<=0 OR (p_envelope->>'amount')::numeric>1000000000
 OR (p_envelope->>'amount')::numeric<>round((p_envelope->>'amount')::numeric,2)
 OR jsonb_typeof(p_envelope->'targetIds') IS DISTINCT FROM 'array'
 OR jsonb_typeof(p_envelope->'failures') IS DISTINCT FROM 'array'
 OR jsonb_typeof(p_envelope->'opIds') IS DISTINCT FROM 'object' THEN RETURN false;END IF;
 v_targets:=p_envelope->'targetIds';
 IF jsonb_array_length(v_targets) NOT BETWEEN 1 AND 10000
 OR jsonb_array_length(p_envelope->'failures') NOT BETWEEN 1 AND jsonb_array_length(v_targets) THEN RETURN false;END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(v_targets) t WHERE jsonb_typeof(t)<>'string') THEN RETURN false;END IF;
 FOR v_target IN SELECT jsonb_array_elements_text(v_targets) LOOP
  IF v_target!~*v_entity OR v_target='00000000-0000-0000-0000-000000000000' OR v_target=ANY(v_seen) THEN RETURN false;END IF;
  v_seen:=array_append(v_seen,v_target);
  IF p_envelope->>'kind'='send' AND (coalesce(p_envelope->'opIds'->>v_target,'')!~*v_uuid OR p_envelope->'opIds'->>v_target='00000000-0000-0000-0000-000000000000') THEN RETURN false;END IF;
 END LOOP;
 FOR v_target,v_value IN SELECT key,value FROM jsonb_each(p_envelope->'opIds') LOOP
  IF NOT(v_targets? v_target) OR jsonb_typeof(v_value)<>'string' OR trim(both '"' FROM v_value::text)!~*v_uuid OR trim(both '"' FROM v_value::text)='00000000-0000-0000-0000-000000000000' THEN RETURN false;END IF;
 END LOOP;
 IF p_envelope?'source' AND coalesce(p_envelope->>'source','') NOT IN ('agent_wallet','club_bank','promo_wallet','club_promo_wallet','player_wallet') THEN RETURN false;END IF;
 IF p_envelope?'ticketNote' AND p_envelope->>'ticketNote' IS DISTINCT FROM 'Cashier Ticket' THEN RETURN false;END IF;
 IF p_envelope?'tournamentId' AND (p_envelope->>'kind'<>'ticket' OR coalesce(p_envelope->>'tournamentId','')!~*v_entity OR p_envelope->>'tournamentId'='00000000-0000-0000-0000-000000000000') THEN RETURN false;END IF;
 IF p_envelope?'targetAmounts' THEN
  IF jsonb_typeof(p_envelope->'targetAmounts') IS DISTINCT FROM 'object'
  OR (SELECT count(*) FROM jsonb_object_keys(p_envelope->'targetAmounts'))<>jsonb_array_length(v_targets) THEN RETURN false;END IF;
  FOR v_target,v_value IN SELECT key,value FROM jsonb_each(p_envelope->'targetAmounts') LOOP
   IF NOT(v_targets? v_target) OR jsonb_typeof(v_value)<>'number' OR v_value::text::numeric<=0 OR v_value::text::numeric>1000000000 OR v_value::text::numeric<>round(v_value::text::numeric,2) THEN RETURN false;END IF;
  END LOOP;
 END IF;
 IF p_envelope?'destinations' THEN
  IF jsonb_typeof(p_envelope->'destinations') IS DISTINCT FROM 'object'
  OR (SELECT count(*) FROM jsonb_object_keys(p_envelope->'destinations'))<>jsonb_array_length(v_targets) THEN RETURN false;END IF;
  FOR v_target,v_value IN SELECT key,value FROM jsonb_each(p_envelope->'destinations') LOOP
   IF NOT(v_targets? v_target) OR jsonb_typeof(v_value)<>'string' OR trim(both '"' FROM v_value::text) NOT IN ('agent_wallet','player_wallet','promo_wallet') THEN RETURN false;END IF;
  END LOOP;
 END IF;
 v_seen:=ARRAY[]::text[];
 FOR v_failure IN SELECT jsonb_array_elements(p_envelope->'failures') LOOP
  v_target:=v_failure->>'userId';
  IF jsonb_typeof(v_failure)<>'object' OR v_failure-ARRAY['userId','name','message']<>'{}'::jsonb
  OR v_target IS NULL OR NOT(v_targets? v_target) OR v_target=ANY(v_seen)
  OR jsonb_typeof(v_failure->'name') IS DISTINCT FROM 'string' OR length(v_failure->>'name') NOT BETWEEN 1 AND 200
  OR jsonb_typeof(v_failure->'message') IS DISTINCT FROM 'string' OR length(v_failure->>'message') NOT BETWEEN 1 AND 500 THEN RETURN false;END IF;
  v_seen:=array_append(v_seen,v_target);
 END LOOP;
 RETURN p_intent_key=encode(sha256(convert_to(public.fn_cashier_browser_recovery_canonical(p_envelope-ARRAY['submissionId','opIds','failures','createdAt']),'UTF8')),'hex');
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RETURN false;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_cashier_recipient_wallet_balances(p_club_id uuid, p_user_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE actor uuid:=auth.uid(); actor_role text;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Not Authenticated' USING ERRCODE='42501'; END IF;
 actor_role:=public.fn_club_bank_role(p_club_id);
 IF actor_role IS NULL OR actor_role NOT IN ('owner','co_owner','admin','super_agent','agent','sub_agent') THEN RAISE EXCEPTION 'Cashier Access Is Required' USING ERRCODE='42501'; END IF;
 IF p_user_ids IS NULL OR cardinality(p_user_ids)>25 OR EXISTS(SELECT 1 FROM unnest(p_user_ids) u WHERE u IS NULL) THEN RAISE EXCEPTION 'Choose At Most 25 Recipients' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM unnest(p_user_ids) u WHERE u<>actor AND NOT public.fn_club_cashier_can_transact(p_club_id,actor,u)) THEN RAISE EXCEPTION 'That Member Is Not In Your Downline' USING ERRCODE='42501'; END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('user_id',cm.user_id,
  'player_wallet',CASE WHEN cm.role<>'admin' THEN coalesce(cm.chip_balance,0) END,
  'agent_wallet',CASE WHEN cm.role IN ('owner','co_owner','admin','super_agent','agent','sub_agent') THEN coalesce(a.agent_wallet_balance,0) END,
  'promo_wallet',CASE WHEN cm.role IN ('owner','co_owner','admin','super_agent','agent','sub_agent') THEN coalesce(a.promo_wallet_balance,0) END)), '[]'::jsonb)
  FROM public.club_members cm LEFT JOIN public.agents a ON a.club_id=cm.club_id AND a.user_id=cm.user_id
  WHERE cm.club_id=p_club_id AND cm.user_id=ANY(p_user_ids) AND coalesce(cm.status,'active') IN ('active','approved'));
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_club_wallet_claim_back(p_club_id uuid, p_from_user_id uuid, p_amount numeric, p_source text, p_destination text, p_reason text, p_op_id uuid, p_transaction_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
 actor uuid:=auth.uid(); actor_role text; holder_role text; gate jsonb; result jsonb;
 held numeric; holder_after numeric; destination_after numeric; source_agent uuid; target_agent uuid;
 original public.chip_transactions%ROWTYPE; v_amount numeric:=p_amount; claimed numeric; remaining numeric; repay numeric:=0; drawn numeric; repaid numeric; used numeric; movement_type text:=CASE WHEN p_transaction_id IS NULL THEN 'club_bank_claim' ELSE 'agent_wallet_claim_back' END;
 tx uuid; context jsonb; setting text; destination_pool text; destination_entity uuid;
BEGIN
 IF p_op_id IS NULL THEN RETURN jsonb_build_object('success',false,'error','A Retry Key Is Required'); END IF;
 gate:=public.fn_cashier_exact_intent_begin(CASE WHEN p_transaction_id IS NULL THEN 'club_bank_claim' ELSE 'agent_wallet_claim_back' END,p_club_id,p_op_id,
  jsonb_build_object('actor',actor,'club',p_club_id,'action','club_wallet_claim','source_user',p_from_user_id,
   'amount',p_amount,'source',p_source,'destination',p_destination,'reason',p_reason,'original_transaction_id',p_transaction_id));
 IF gate->>'state'='return' THEN RETURN gate->'response'; END IF;
 IF actor IS NULL OR p_club_id IS NULL OR p_from_user_id IS NULL THEN RETURN jsonb_build_object('success',false,'error','Choose An Active Club Member'); END IF;
 IF (p_amount IS NULL AND p_transaction_id IS NULL) OR p_amount<=0 OR p_amount>1e9 OR p_amount<>round(p_amount,2) THEN RETURN jsonb_build_object('success',false,'error','Enter A Valid Claim Amount'); END IF;
 IF p_source IS NULL OR p_source NOT IN ('player_wallet','agent_wallet','promo_wallet') OR p_destination IS NULL OR p_destination NOT IN ('club_bank','club_promo_wallet','player_wallet','agent_wallet','promo_wallet') THEN RETURN jsonb_build_object('success',false,'error','Unknown Wallet'); END IF;
 IF p_source='promo_wallet' AND p_destination NOT IN ('promo_wallet','club_promo_wallet') THEN RETURN jsonb_build_object('success',false,'error','Promo Chips Must Return To A Promo Wallet'); END IF;
 IF actor=p_from_user_id AND p_source=p_destination THEN RETURN jsonb_build_object('success',false,'error','Choose A Different Return Wallet'); END IF;
 -- Shared authority locks precede balance locks, matching existing cashier writers.
 PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||p_club_id::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||p_club_id::text,0));
 PERFORM 1 FROM public.clubs WHERE id=p_club_id FOR UPDATE;
 PERFORM 1 FROM public.club_members WHERE club_id=p_club_id AND user_id IN (actor,p_from_user_id) ORDER BY user_id FOR UPDATE;
 actor_role:=public.fn_club_bank_role(p_club_id);
 IF actor_role IS NULL OR actor_role NOT IN ('owner','co_owner','admin','super_agent','agent','sub_agent') THEN RETURN jsonb_build_object('success',false,'error','Your Claim Authority Is Not Active'); END IF;
 IF p_transaction_id IS NULL AND actor IS DISTINCT FROM p_from_user_id AND actor_role NOT IN ('owner','co_owner','admin') THEN RETURN jsonb_build_object('success',false,'error','Choose One Of Your Recent Sends'); END IF;
 IF p_destination IN ('club_bank','club_promo_wallet') AND actor_role NOT IN ('owner','co_owner','admin') THEN RETURN jsonb_build_object('success',false,'error','Only Club Staff May Claim Into A Club Wallet'); END IF;
 IF p_transaction_id IS NOT NULL THEN
  SELECT * INTO original FROM public.chip_transactions WHERE id=p_transaction_id AND club_id=p_club_id FOR UPDATE;
  IF original.id IS NULL OR original.transaction_type<>'agent_wallet_send' OR original.from_user_id IS DISTINCT FROM actor OR original.to_user_id IS DISTINCT FROM p_from_user_id OR coalesce(original.metadata->>'destination','player_wallet') IS DISTINCT FROM p_source THEN RETURN jsonb_build_object('success',false,'error','You Can Only Claim Your Own Recent Send From Its Original Wallet'); END IF;
  IF coalesce(original.is_reversed,false) OR original.reversible_until IS NULL OR now()>original.reversible_until THEN RETURN jsonb_build_object('success',false,'error','The Ten Minute Claim Window Has Closed'); END IF;
  claimed:=coalesce((original.metadata->>'claimed_back')::numeric,0);
  repaid:=coalesce((original.metadata->>'credit_repaid')::numeric,0);
  remaining:=trunc(greatest(original.amount-claimed,0),2);
  v_amount:=coalesce(p_amount,remaining);
  IF remaining<0.01 OR v_amount>remaining THEN RETURN jsonb_build_object('success',false,'error','That Amount Is No Longer Claimable'); END IF;
 END IF;
 IF actor<>p_from_user_id AND NOT public.fn_club_cashier_can_transact(p_club_id,actor,p_from_user_id) THEN RETURN jsonb_build_object('success',false,'error','That Member Is Not In Your Downline'); END IF;
 SELECT role INTO holder_role FROM public.club_members WHERE club_id=p_club_id AND user_id=p_from_user_id AND coalesce(status,'active') IN ('active','approved');
 IF holder_role IS NULL THEN RETURN jsonb_build_object('success',false,'error','That Person Is Not An Active Member'); END IF;
 IF p_destination='player_wallet' AND actor_role='admin' THEN RETURN jsonb_build_object('success',false,'error','Admins Do Not Hold A Player Wallet'); END IF;
 IF p_source='player_wallet' THEN
  SELECT coalesce(chip_balance,0) INTO held FROM public.club_members WHERE club_id=p_club_id AND user_id=p_from_user_id;
 ELSE
  IF holder_role NOT IN ('owner','co_owner','admin','super_agent','agent','sub_agent') THEN RETURN jsonb_build_object('success',false,'error','That Member Does Not Hold That Wallet'); END IF;
  SELECT id,CASE WHEN p_source='promo_wallet' THEN coalesce(promo_wallet_balance,0) ELSE coalesce(agent_wallet_balance,0) END INTO source_agent,held FROM public.agents WHERE club_id=p_club_id AND user_id=p_from_user_id FOR UPDATE;
 END IF;
 IF held IS NULL OR held<v_amount THEN RETURN jsonb_build_object('success',false,'error','Insufficient Chips In The Selected Wallet'); END IF;
 IF p_transaction_id IS NOT NULL AND p_source<>'promo_wallet' THEN
  drawn:=coalesce((original.metadata->>'credit_drawn')::numeric,0); repaid:=coalesce((original.metadata->>'credit_repaid')::numeric,0);
  SELECT coalesce(credit_used,0) INTO used FROM public.agents WHERE club_id=p_club_id AND user_id=actor FOR UPDATE;
  repay:=least(coalesce(used,0),greatest(drawn-repaid,0),CASE WHEN original.amount-claimed-v_amount<0.01 THEN greatest(drawn-repaid,0) ELSE trunc(drawn*v_amount/original.amount,2) END);
 END IF;
 IF p_destination IN ('agent_wallet','promo_wallet') THEN target_agent:=public.fn_ensure_agent_row(p_club_id,actor,actor_role); END IF;
 destination_pool:=CASE p_destination WHEN 'club_bank' THEN 'club_treasury' WHEN 'club_promo_wallet' THEN 'promo_wallet' ELSE p_destination END;
 destination_entity:=CASE WHEN p_destination IN ('club_bank','club_promo_wallet') THEN p_club_id ELSE actor END;
 SELECT jsonb_object_agg(k,coalesce(current_setting(k,true),'')) INTO context FROM unnest(ARRAY['app.ledger_category','app.ledger_counterparty','app.ledger_counterparty_entity','app.ledger_counterparty_label','app.ledger_correlation','app.ledger_idempotency_key','app.ledger_autoskip_agents','app.ledger_autoskip_club_members','app.ledger_autoskip_clubs','app.ledger_tournament','app.ledger_settlement']) settings(k);
 PERFORM set_config('app.ledger_tournament','',true); PERFORM set_config('app.ledger_settlement','',true);
 PERFORM public.fn_ca_declare_ledger('club_bank_claim',destination_pool,destination_entity,NULL,'club_wallet_claim:'||p_op_id::text,ARRAY['club_members','agents','clubs']);
 PERFORM set_config('app.ledger_correlation',p_op_id::text,true);
 IF p_source='player_wallet' THEN UPDATE public.club_members SET chip_balance=coalesce(chip_balance,0)-v_amount,updated_at=now() WHERE club_id=p_club_id AND user_id=p_from_user_id RETURNING chip_balance INTO holder_after;
 ELSIF p_source='agent_wallet' THEN UPDATE public.agents SET agent_wallet_balance=coalesce(agent_wallet_balance,0)-v_amount,updated_at=now() WHERE id=source_agent RETURNING agent_wallet_balance INTO holder_after;
 ELSE UPDATE public.agents SET promo_wallet_balance=coalesce(promo_wallet_balance,0)-v_amount,updated_at=now() WHERE id=source_agent RETURNING promo_wallet_balance INTO holder_after; END IF;
 CASE p_destination
 WHEN 'club_bank' THEN UPDATE public.clubs SET chip_treasury=coalesce(chip_treasury,0)+(v_amount-repay),updated_at=now() WHERE id=p_club_id RETURNING chip_treasury INTO destination_after;
 WHEN 'club_promo_wallet' THEN UPDATE public.clubs SET promo_balance=coalesce(promo_balance,0)+(v_amount-repay),updated_at=now() WHERE id=p_club_id RETURNING promo_balance INTO destination_after;
 WHEN 'player_wallet' THEN UPDATE public.club_members SET chip_balance=coalesce(chip_balance,0)+(v_amount-repay),updated_at=now() WHERE club_id=p_club_id AND user_id=actor RETURNING chip_balance INTO destination_after;
 WHEN 'agent_wallet' THEN UPDATE public.agents SET agent_wallet_balance=coalesce(agent_wallet_balance,0)+(v_amount-repay),updated_at=now() WHERE id=target_agent RETURNING agent_wallet_balance INTO destination_after;
 WHEN 'promo_wallet' THEN UPDATE public.agents SET promo_wallet_balance=coalesce(promo_wallet_balance,0)+(v_amount-repay),updated_at=now() WHERE id=target_agent RETURNING promo_wallet_balance INTO destination_after;
 END CASE;
 IF repay>0 THEN UPDATE public.agents SET credit_used=credit_used-repay,updated_at=now() WHERE club_id=p_club_id AND user_id=actor; END IF;
 IF holder_after IS NULL OR destination_after IS NULL THEN RAISE EXCEPTION 'The Claim Credit Landed Nowhere'; END IF;
 PERFORM set_config('app.ledger_idempotency_key','',true);
 IF v_amount>repay AND NOT public.fn_ca_post_leg('club_bank_claim',p_source,p_from_user_id,destination_pool,destination_entity,v_amount-repay,p_club_id,'club_wallet_claim:'||p_op_id::text,'Cashier Claim Back') THEN RAISE EXCEPTION 'The Claim Journal Was Not Written'; END IF;
 IF repay>0 AND NOT public.fn_ca_post_leg('credit_repayment',p_source,p_from_user_id,'credit_facility',actor,repay,p_club_id,'club_wallet_claim:credit:'||p_op_id::text,'Claim Repays The Original Credit Draw') THEN RAISE EXCEPTION 'The Credit Repayment Journal Was Not Written'; END IF;
 IF actor=p_from_user_id AND p_source IN('player_wallet','agent_wallet')
  AND p_destination IN('player_wallet','agent_wallet') AND p_source<>p_destination AND v_amount>repay THEN
  DECLARE promo_leg uuid; BEGIN
   SELECT id INTO STRICT promo_leg FROM public.chip_ledger
    WHERE club_id=p_club_id AND idempotency_key='club_wallet_claim:'||p_op_id::text
     AND from_type=p_source AND from_entity_id=actor AND to_type=p_destination
     AND to_entity_id=actor AND amount=v_amount-repay;
   PERFORM public.fn_ca_promo_move_owned_wallet(promo_leg,held-repay);
  END;
 END IF;
 IF p_transaction_id IS NOT NULL THEN
  UPDATE public.chip_transactions SET metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object('claimed_back',claimed+v_amount,'credit_repaid',coalesce(repaid,0)+repay),is_reversed=(original.amount-claimed-v_amount<0.01),clawed_back=(original.amount-claimed-v_amount<0.01) WHERE id=p_transaction_id;
 END IF;
 FOR setting IN SELECT jsonb_object_keys(context) LOOP PERFORM set_config(setting,context->>setting,true); END LOOP;
 INSERT INTO public.chip_transactions(club_id,from_user_id,to_user_id,amount,transaction_type,notes,metadata,balance_after)
 VALUES(p_club_id,p_from_user_id,actor,v_amount,movement_type,coalesce(p_reason,'Cashier Claim Back'),jsonb_build_object('op_id',p_op_id,'source',p_source,'destination',p_destination,'original_transaction_id',p_transaction_id,'credit_repaid',repay,'returned_amount',v_amount-repay,'actor_role',actor_role,'holder_balance_after',holder_after,'destination_balance_after',destination_after),destination_after) RETURNING id INTO tx;
 result:=jsonb_build_object('success',true,'replayed',false,'transaction_id',tx,'op_id',p_op_id,'amount',v_amount,'source',p_source,'destination',p_destination,'credit_repaid',repay,'returned_amount',v_amount-repay,'holder_balance_after',holder_after,'destination_balance_after',destination_after);
 RETURN public.fn_cashier_exact_intent_finish(p_op_id,result);
END $function$;

CREATE OR REPLACE FUNCTION public.fn_union_clawback_promo_from_club(p_union_id uuid, p_club_id uuid, p_amount numeric, p_notes text DEFAULT NULL::text, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid       uuid := auth.uid();
  v_amt       numeric := round(COALESCE(p_amount, 0), 2);
  v_op        uuid := COALESCE(p_op_id, gen_random_uuid());
  v_is_lead   boolean;
  v_club_name text;
  v_pot_after numeric;
  v_after     numeric;
  v_note      text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not authenticated');
  END IF;
  IF v_amt <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be > 0');
  END IF;
  IF v_amt > 1e9 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount Exceeds The Single Send Limit');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM union_admins ua
     WHERE ua.union_id = p_union_id AND ua.user_id = v_uid AND ua.role = 'union_lead'
  ) OR EXISTS (
    SELECT 1 FROM unions u WHERE u.id = p_union_id AND u.owner_id = v_uid
  ) INTO v_is_lead;
  IF NOT v_is_lead THEN
    RETURN jsonb_build_object('success', false, 'error', 'union lead access required');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM union_clubs uc WHERE uc.union_id = p_union_id AND uc.club_id = p_club_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'club is not in this union');
  END IF;

  PERFORM 1 FROM union_wallets WHERE union_id = p_union_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'union wallet not found');
  END IF;
  SELECT c.name INTO v_club_name FROM clubs c WHERE c.id = p_club_id FOR UPDATE;
  IF v_club_name IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'club not found');
  END IF;
  v_note := COALESCE(NULLIF(btrim(p_notes), ''),
                     'Promo Pulled Back From ' || v_club_name || ' Promo Wallet');

  PERFORM public.fn_ca_declare_ledger('promo', 'union_wallet', p_union_id, NULL,
    'union_promo_clawback:' || v_op::text, ARRAY['union_wallets']);
  PERFORM set_config('app.ledger_correlation', v_op::text, true);

  UPDATE clubs
     SET promo_balance = COALESCE(promo_balance, 0) - v_amt, updated_at = now()
   WHERE id = p_club_id AND COALESCE(promo_balance, 0) >= v_amt
   RETURNING promo_balance INTO v_pot_after;
  IF NOT FOUND THEN
    PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);
    RETURN jsonb_build_object('success', false, 'error', 'insufficient club promo wallet balance',
      'club_promo', (SELECT COALESCE(promo_balance, 0) FROM clubs WHERE id = p_club_id),
      'requested', v_amt);
  END IF;

  UPDATE union_wallets
     SET promo_wallet = COALESCE(promo_wallet, 0) + v_amt, updated_at = now()
   WHERE union_id = p_union_id
   RETURNING promo_wallet INTO v_after;
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

  INSERT INTO union_wallet_transactions
    (union_id, club_id, wallet, direction, amount, balance_after, tx_type, period_id, notes, created_by)
  VALUES
    (p_union_id, p_club_id, 'promo_wallet', 'credit', v_amt, v_after, 'promo_clawback', v_op,
     v_note, v_uid);

  INSERT INTO chip_transactions
    (club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after, metadata)
  VALUES
    (p_club_id, v_uid, NULL, v_amt, 'union_promo_clawback', v_note, v_pot_after,
     jsonb_build_object('union_id', p_union_id, 'op_id', v_op,
                        'source', 'club_promo_wallet',
                        'club_promo_after', v_pot_after,
                        'union_promo_after', v_after));

  RETURN jsonb_build_object('success', true, 'amount', v_amt, 'op_id', v_op,
                            'club_promo_after', v_pot_after, 'promo_after', v_after);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true,
                            'error', 'operation already processed');
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_club_bank_role(p_club_id uuid, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN p_club_id IS NULL THEN NULL
    WHEN EXISTS (
      SELECT 1 FROM public.clubs c
       WHERE c.id = p_club_id
         AND c.owner_id = coalesce(p_user_id, auth.uid())
    ) THEN 'owner'
    ELSE (
      SELECT m.role
        FROM public.club_members m
       WHERE m.club_id = p_club_id
         AND m.user_id = coalesce(p_user_id, auth.uid())
         AND public.fn_cashier_member_is_active(m.club_id, m.user_id)
       LIMIT 1
    )
  END
$function$;

CREATE OR REPLACE FUNCTION public.fn_club_cashier_can_transact(p_club_id uuid, p_actor uuid, p_target uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN p_club_id IS NULL OR p_actor IS NULL OR p_target IS NULL THEN false
    ELSE (
      SELECT CASE s.scope
        WHEN 'all'      THEN true
        WHEN 'downline' THEN public.fn_club_is_in_downline(p_club_id, p_actor, p_target)
        ELSE false
      END
      FROM (SELECT public.fn_club_cashier_scope(p_club_id, p_actor) AS scope) s
    )
  END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_club_cashier_scope(p_club_id uuid, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select case public.fn_club_bank_role(p_club_id, coalesce(p_user_id, auth.uid()))
    when 'owner'       then 'all'
    when 'co_owner'    then 'all'
    when 'admin'       then 'all'
    when 'super_agent' then 'downline'
    when 'agent'       then 'downline'
    when 'sub_agent'   then 'downline'
    else 'none'
  end;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cashier_member_is_active(p_club uuid, p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT EXISTS (
  SELECT 1 FROM public.club_members m WHERE m.club_id=p_club AND m.user_id=p_user
   AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=m.user_id AND p.status='deleted')
   AND coalesce(m.status,'active') IN ('active','approved')
   AND (coalesce(m.role,'player') NOT IN ('super_agent','agent','sub_agent')
    OR EXISTS (SELECT 1 FROM public.agents a WHERE a.club_id=m.club_id
     AND a.user_id=m.user_id AND a.status='active'))
 )
$function$;

CREATE OR REPLACE FUNCTION public.fn_club_is_in_downline(p_club_id uuid, p_upline_user_id uuid, p_member_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH RECURSIVE chain(parent,depth,path) AS (
  SELECT m.agent_id,1,ARRAY[m.user_id] FROM public.club_members m
  WHERE m.club_id=p_club_id AND m.user_id=p_member_user_id AND m.agent_id IS NOT NULL
   AND p_upline_user_id IS NOT NULL AND p_member_user_id IS NOT NULL AND p_upline_user_id<>p_member_user_id
   AND public.fn_cashier_member_is_active(m.club_id,m.user_id)
  UNION ALL
  SELECT m.agent_id,c.depth+1,c.path||m.user_id FROM chain c
  JOIN public.club_members m ON m.club_id=p_club_id AND m.user_id=c.parent
  WHERE c.depth<20 AND m.agent_id IS NOT NULL AND NOT m.user_id=ANY(c.path)
   AND public.fn_cashier_member_is_active(m.club_id,m.user_id)
 ) SELECT EXISTS(SELECT 1 FROM chain WHERE parent=p_upline_user_id)
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_restricted_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE principal numeric;profit numeric;review numeric;overlap numeric;
BEGIN
 principal:=public.fn_ca_promo_locked_at(p_club,p_user,p_kind,p_entity);
 profit:=public.fn_ca_promo_profit_locked_at(p_club,p_user,p_kind,p_entity);
 review:=public.fn_ca_promo_integrity_locked_at(p_club,p_user,p_kind,p_entity);
 overlap:=public.fn_ca_promo_profit_overlap_at(p_club,p_user,p_kind,p_entity);
 IF overlap<0 OR overlap>LEAST(profit,review) THEN RAISE EXCEPTION 'winnings_review_intersection_not_conserved';END IF;
 RETURN principal+profit+review-overlap;
END $function$;
