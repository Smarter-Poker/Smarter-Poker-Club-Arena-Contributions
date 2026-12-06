-- @install-window: daily-maintenance
-- @locks: smarter_private.owner_wallet_claims
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Different internal sources keep restricted grant requests out of the ordinary
-- wallet spending reserve, its FIFO and its free-balance calculation.
-- Existing rows have NULL promo_grant_id and passed the stricter original
-- checks. PostgreSQL enforces both replacements for every subsequent write.
DO $scope_check$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='smarter_private.owner_wallet_claims'::regclass
     AND conname='owner_wallet_claims_check1' AND contype='c' AND convalidated
     AND pg_get_constraintdef(oid) LIKE '%destination%union_promo_wallet%union_id IS NOT NULL%') THEN
    RAISE EXCEPTION 'Original owner claim destination and union constraint changed';
  END IF;
END $scope_check$;
ALTER TABLE smarter_private.owner_wallet_claims
  ADD COLUMN promo_grant_id uuid,
  DROP CONSTRAINT owner_wallet_claims_check1,
  ADD CONSTRAINT owner_wallet_claims_destination_scope_check CHECK (
    promo_grant_id IS NOT NULL OR ((destination IN ('union_bank','union_promo_wallet'))=(union_id IS NOT NULL))) NOT VALID,
  DROP CONSTRAINT owner_wallet_claims_source_wallet_check,
  ADD CONSTRAINT owner_wallet_claims_source_wallet_check CHECK (
    (promo_grant_id IS NULL AND source_wallet IN
     ('player_wallet','agent_wallet','promo_wallet','member_promo_wallet','club_bank','club_promo_wallet'))
    OR (promo_grant_id IS NOT NULL AND source_wallet IN ('original_player_principal','original_agent_principal')
        AND destination IN ('club_promo_wallet','promo_wallet','union_promo_wallet'))) NOT VALID;
CREATE INDEX owner_claims_pending_grant ON smarter_private.owner_wallet_claims(promo_grant_id,opened_at,op_id)
  WHERE promo_grant_id IS NOT NULL AND cancelled_at IS NULL AND collected<requested;

-- Resolve the grant's actual issuer exactly as the monetary posting primitive
-- does, including historical grants that store the union wallet's row ID.
CREATE FUNCTION smarter_private.owner_promo_return_origin(
  g public.ca_promo_play_through_grants, selected_union uuid, actor uuid)
RETURNS TABLE(destination text,destination_id uuid,union_id uuid,funding_name text)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $f$
  WITH authority AS (
    SELECT c.id AS club_id,
      CASE WHEN selected_union IS NULL AND c.owner_id=actor THEN NULL ELSE scope.union_id END AS scope_union
    FROM public.clubs c
    LEFT JOIN LATERAL (
      SELECT uc.union_id FROM public.union_clubs uc JOIN public.unions u ON u.id=uc.union_id
       WHERE uc.club_id=c.id AND u.owner_id=actor AND (selected_union IS NULL OR selected_union=u.id)
         AND (g.funded_from_type<>'union_wallet' OR EXISTS (SELECT FROM public.union_wallets w
               WHERE w.union_id=u.id AND (w.id=g.funded_from_id OR w.union_id=g.funded_from_id)))
       ORDER BY uc.union_id LIMIT 1
    ) scope ON true
    WHERE c.id=g.club_id AND c.asset='chips' AND actor IS NOT NULL
      AND ((selected_union IS NULL AND c.owner_id=actor) OR scope.union_id IS NOT NULL)
  )
  SELECT 'club_promo_wallet'::text,c.id,authority.scope_union,c.name
    FROM authority JOIN public.clubs c ON c.id=authority.club_id
   WHERE g.funded_from_type='promo_wallet' AND c.id=g.funded_from_id
  UNION ALL
  SELECT 'promo_wallet'::text,a.user_id,authority.scope_union,public.fn_player_display_name(a.user_id)
    FROM authority JOIN public.agents a ON a.club_id=authority.club_id
   WHERE g.funded_from_type='promo_wallet' AND a.user_id=g.funded_from_id
     AND NOT EXISTS (SELECT FROM public.clubs collision WHERE collision.id=g.funded_from_id)
  UNION ALL
  SELECT 'union_promo_wallet'::text,u.id,authority.scope_union,u.name
    FROM authority JOIN public.union_clubs uc ON uc.club_id=authority.club_id
    JOIN public.unions u ON u.id=uc.union_id JOIN public.union_wallets w ON w.union_id=u.id
   WHERE g.funded_from_type='union_wallet' AND (w.id=g.funded_from_id OR w.union_id=g.funded_from_id)
     AND (authority.scope_union IS NULL OR authority.scope_union=u.id)
     AND NOT EXISTS (SELECT FROM public.union_wallets collision WHERE collision.id<>w.id
                     AND (collision.id=g.funded_from_id OR collision.union_id=g.funded_from_id))
$f$;
REVOKE ALL ON FUNCTION smarter_private.owner_promo_return_origin(public.ca_promo_play_through_grants,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.fn_owner_promo_principal_options(
  p_club_id uuid,p_member_id uuid,p_wallet text,p_union_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE actor uuid:=auth.uid(); options jsonb;
BEGIN
  IF actor IS NULL OR p_wallet IS NULL OR p_wallet NOT IN ('player_wallet','agent_wallet')
     OR NOT (smarter_private.owner_claim_authorized(p_club_id,p_union_id,actor) OR
       (p_union_id IS NULL AND EXISTS (SELECT FROM public.union_clubs uc JOIN public.unions u ON u.id=uc.union_id
                                      WHERE uc.club_id=p_club_id AND u.owner_id=actor))) THEN RETURN '[]'::jsonb; END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.granted_at,q.grant_id),'[]'::jsonb) INTO options FROM (
    SELECT g.id AS grant_id,g.club_id,g.user_id AS holder_id,p_wallet AS source_wallet,
      origin.destination,origin.destination_id,origin.funding_name,g.granted_at,g.source_kind AS grant_label,
      position.available AS available_amount,position.available::text AS available_amount_text,
      g.remaining AS remaining_principal,g.remaining::text AS remaining_principal_text,
      greatest(0,g.remaining-pending.owed) AS requestable_amount,
      greatest(0,g.remaining-pending.owed)::text AS requestable_amount_text
    FROM public.ca_promo_play_through_grants g
    CROSS JOIN LATERAL smarter_private.owner_promo_return_origin(g,p_union_id,actor) origin
    JOIN public.fn_ca_promo_play_through_state(p_club_id,p_member_id) state
      ON state.grant_id=g.id AND state.state IN ('locked','expired_pending')
    LEFT JOIN public.ca_promo_principal_custody custody
      ON custody.grant_id=g.id AND custody.kind=p_wallet AND custody.entity_id=g.user_id
    CROSS JOIN LATERAL (SELECT least(g.remaining,coalesce(custody.amount,0),
      coalesce(CASE WHEN p_wallet='player_wallet' THEN (SELECT m.chip_balance FROM public.club_members m
                  WHERE m.club_id=g.club_id AND m.user_id=g.user_id)
        ELSE (SELECT a.agent_wallet_balance FROM public.agents a WHERE a.club_id=g.club_id AND a.user_id=g.user_id) END,0)) available) position
    CROSS JOIN LATERAL (SELECT coalesce(sum(c.requested-c.collected),0) owed FROM smarter_private.owner_wallet_claims c
       WHERE c.promo_grant_id=g.id AND c.cancelled_at IS NULL AND c.collected<c.requested) pending
    WHERE g.club_id=p_club_id AND g.user_id=p_member_id AND g.closed_at IS NULL AND g.remaining>0
      AND (p_wallet='player_wallet' OR EXISTS (SELECT FROM public.agents a WHERE a.club_id=g.club_id AND a.user_id=g.user_id))
    ORDER BY g.granted_at DESC,g.id LIMIT 100
  ) q;
  RETURN options;
END
$f$;
REVOKE ALL ON FUNCTION public.fn_owner_promo_principal_options(uuid,uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fn_owner_promo_principal_options(uuid,uuid,text,uuid) TO authenticated;

-- Limit each instruction to one grant, wallet, issuer and exact operation.
-- The shared worker and cancellation API own its lifecycle.
CREATE FUNCTION public.fn_owner_return_promo_principal(
  p_club_id uuid,p_member_id uuid,p_wallet text,p_grant_id uuid,p_amount numeric,p_op_id uuid,
  p_union_id uuid DEFAULT NULL,p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout FROM CURRENT AS $f$
DECLARE
  actor uuid:=auth.uid(); g public.ca_promo_play_through_grants%ROWTYPE; origin record;
  source_code text; intent jsonb; gate jsonb; receipt jsonb; requestable numeric; current_state text;
  reason text:=coalesce(nullif(btrim(p_reason),''),'Return original promo principal');
BEGIN
  IF actor IS NULL OR p_grant_id IS NULL OR p_op_id IS NULL OR p_op_id='00000000-0000-0000-0000-000000000000'
     OR p_amount IS NULL OR p_amount<=0 OR p_amount>=1e18 OR round(p_amount,2)<>p_amount
     OR p_wallet IS NULL OR p_wallet NOT IN ('player_wallet','agent_wallet') OR length(reason)>1000 THEN
    RETURN jsonb_build_object('success',false,'error','Choose an original grant, wallet and exact positive amount'); END IF;
  SELECT * INTO g FROM public.ca_promo_play_through_grants WHERE id=p_grant_id AND club_id=p_club_id AND user_id=p_member_id;
  IF FOUND THEN SELECT * INTO origin FROM smarter_private.owner_promo_return_origin(g,p_union_id,actor); END IF;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','Original promo fund unavailable to this owner'); END IF;
  source_code:=CASE p_wallet WHEN 'player_wallet' THEN 'original_player_principal' ELSE 'original_agent_principal' END;
  intent:=jsonb_build_object('actor',actor,'club',p_club_id,'source_user',p_member_id,'action','owner_wallet_claim',
    'amount',p_amount,'source',source_code,'destination',origin.destination,'reason',reason,'union_id',origin.union_id,
    'grant_id',p_grant_id,'destination_id',origin.destination_id,'submitted_union_id',p_union_id);
  gate:=public.fn_cashier_exact_intent_begin('owner_wallet_claim',p_club_id,p_op_id,intent);
  IF gate->>'state'='return' THEN RETURN gate->'response'; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('owner-promo-return:'||g.id::text,0)) THEN
    RAISE EXCEPTION 'Original grant is busy; retry the same instruction' USING ERRCODE='55P03';
  END IF;
  SELECT s.state INTO current_state FROM public.fn_ca_promo_play_through_state(p_club_id,p_member_id) s WHERE s.grant_id=g.id;
  SELECT g2.remaining-coalesce((SELECT sum(c.requested-c.collected) FROM smarter_private.owner_wallet_claims c
    WHERE c.promo_grant_id=g2.id AND c.cancelled_at IS NULL AND c.collected<c.requested),0)
    INTO requestable FROM public.ca_promo_play_through_grants g2 WHERE g2.id=g.id AND g2.closed_at IS NULL;
  IF current_state IS NULL OR current_state NOT IN ('locked','expired_pending') OR requestable IS NULL OR p_amount>requestable
     OR NOT EXISTS (SELECT FROM public.club_members WHERE club_id=p_club_id AND user_id=p_member_id)
     OR (p_wallet='agent_wallet' AND NOT EXISTS (SELECT FROM public.agents WHERE club_id=p_club_id AND user_id=p_member_id)) THEN
    RETURN public.fn_cashier_exact_intent_finish(p_op_id,jsonb_build_object('success',false,'op_id',p_op_id,
      'error','Requested amount exceeds available original grant rights or this wallet is unavailable')); END IF;
  INSERT INTO smarter_private.owner_wallet_claims
    (op_id,club_id,actor_id,holder_id,union_id,source_wallet,destination,reason,requested,promo_grant_id,last_receipt)
  VALUES(p_op_id,p_club_id,actor,p_member_id,origin.union_id,source_code,origin.destination,reason,p_amount,g.id,
    jsonb_build_object('source_wallet',p_wallet,'grant_id',g.id,'destination_id',origin.destination_id,
      'funding_name',origin.funding_name,'submitted_union_id',p_union_id));
  receipt:=smarter_private.collect_owner_wallet_claim(p_op_id);
  RETURN public.fn_cashier_exact_intent_finish(p_op_id,receipt);
END
$f$;
REVOKE ALL ON FUNCTION public.fn_owner_return_promo_principal(uuid,uuid,text,uuid,numeric,uuid,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fn_owner_return_promo_principal(uuid,uuid,text,uuid,numeric,uuid,uuid,text) TO authenticated;

CREATE FUNCTION smarter_private.collect_owner_promo_principal(p_op uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $f$
DECLARE
  c smarter_private.owner_wallet_claims%ROWTYPE; g public.ca_promo_play_through_grants%ROWTYPE;
  origin record; principal_receipt public.ca_promo_principal_return_receipts%ROWTYPE;
  v_wallet text; current_state text; wallet_custody numeric; amount_due numeric; paid numeric:=0;
  operation uuid:=gen_random_uuid(); v_operation_ref text:='owner-grant-return:'||operation::text;
  tx_id uuid; evidence jsonb;
BEGIN
  SELECT * INTO STRICT c FROM smarter_private.owner_wallet_claims WHERE op_id=p_op FOR UPDATE;
  IF auth.uid() IS DISTINCT FROM c.actor_id OR c.promo_grant_id IS NULL THEN RAISE EXCEPTION 'Owner grant instruction unavailable' USING ERRCODE='42501'; END IF;
  IF c.cancelled_at IS NOT NULL OR c.collected=c.requested THEN RETURN smarter_private.owner_claim_receipt(c); END IF;
  IF public.fn_platform_frozen() THEN
    UPDATE smarter_private.owner_wallet_claims SET next_attempt=clock_timestamp()+interval '1 minute' WHERE op_id=p_op RETURNING * INTO c;
    RETURN smarter_private.owner_claim_receipt(c);
  END IF;
  v_wallet:=CASE c.source_wallet WHEN 'original_player_principal' THEN 'player_wallet' WHEN 'original_agent_principal' THEN 'agent_wallet' END;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('owner-promo-return:'||c.promo_grant_id::text,0)) THEN
    RAISE EXCEPTION 'Original grant is busy; retry the same instruction' USING ERRCODE='55P03';
  END IF;
  SELECT * INTO STRICT g FROM public.ca_promo_play_through_grants WHERE id=c.promo_grant_id AND club_id=c.club_id AND user_id=c.holder_id;
  IF c.union_id IS NOT NULL THEN
    PERFORM 1 FROM public.unions WHERE id=c.union_id FOR SHARE;
    PERFORM 1 FROM public.union_clubs WHERE union_id=c.union_id AND club_id=c.club_id FOR SHARE;
  ELSIF c.destination='union_promo_wallet' THEN
    PERFORM 1 FROM public.union_clubs WHERE union_id=(c.last_receipt->>'destination_id')::uuid AND club_id=c.club_id FOR SHARE;
  END IF;
  PERFORM public.fn_ca_promo_lock_grant_funds(ARRAY[g.id]);
  PERFORM 1 FROM public.clubs WHERE id=c.club_id FOR SHARE;
  SELECT * INTO origin FROM smarter_private.owner_promo_return_origin(g,c.union_id,c.actor_id);
  IF NOT FOUND OR v_wallet IS NULL THEN RAISE EXCEPTION 'Original promo fund ownership changed' USING ERRCODE='42501'; END IF;
  IF c.destination IS DISTINCT FROM origin.destination OR c.union_id IS DISTINCT FROM origin.union_id
     OR c.last_receipt->>'destination_id' IS DISTINCT FROM origin.destination_id::text OR NOT EXISTS (
       SELECT FROM public.cashier_rpc_operation_intents i WHERE i.operation_id=c.op_id AND i.actor_user_id=c.actor_id
        AND i.club_id=c.club_id AND i.action='owner_wallet_claim' AND i.intent_fingerprint=md5(i.operation_intent::text)
        AND i.operation_intent = jsonb_build_object('actor',c.actor_id,'club',c.club_id,'source_user',c.holder_id,
          'action','owner_wallet_claim','amount',c.requested,'source',c.source_wallet,'destination',c.destination,
          'reason',c.reason,'union_id',c.union_id,'grant_id',g.id,'destination_id',origin.destination_id,
          'submitted_union_id',c.last_receipt->'submitted_union_id')) THEN
    RAISE EXCEPTION 'Original grant instruction or issuer no longer matches';
  END IF;
  -- Hold the original fund, then the selected holder wallet, then the grant
  -- and its custody, in the order used by the canonical return primitive.
  IF v_wallet='player_wallet' THEN
    PERFORM 1 FROM public.club_members WHERE club_id=c.club_id AND user_id=c.holder_id FOR UPDATE;
  ELSE
    PERFORM 1 FROM public.agents WHERE club_id=c.club_id AND user_id=c.holder_id FOR UPDATE;
  END IF;
  SELECT * INTO STRICT g FROM public.ca_promo_play_through_grants WHERE id=c.promo_grant_id FOR UPDATE;
  SELECT s.state INTO current_state FROM public.fn_ca_promo_play_through_state(c.club_id,c.holder_id) s WHERE s.grant_id=g.id;
  amount_due:=c.requested-c.collected;
  IF g.closed_at IS NOT NULL OR g.remaining=0 OR current_state='met_pending' THEN
    UPDATE smarter_private.owner_wallet_claims SET cancelled_at=clock_timestamp(),last_error=NULL,
      last_receipt=last_receipt||jsonb_build_object('unrecoverable',true,'closed_reason',coalesce(g.close_reason,current_state,'depleted'))
      WHERE op_id=c.op_id RETURNING * INTO c;
    RETURN smarter_private.owner_claim_receipt(c);
  ELSIF current_state IS NULL OR current_state NOT IN ('locked','expired_pending') THEN
    RAISE EXCEPTION 'Original grant has no independently verified returnable state';
  END IF;
  IF NOT EXISTS (SELECT FROM smarter_private.owner_wallet_claims earlier
    WHERE earlier.promo_grant_id=g.id AND earlier.source_wallet=c.source_wallet AND earlier.cancelled_at IS NULL
      AND earlier.collected<earlier.requested AND (earlier.opened_at,earlier.op_id)<(c.opened_at,c.op_id)
      AND smarter_private.owner_claim_authorized(earlier.club_id,earlier.union_id,earlier.actor_id)) THEN
    SELECT amount INTO wallet_custody FROM public.ca_promo_principal_custody
      WHERE grant_id=g.id AND kind=v_wallet AND entity_id=c.holder_id;
    IF coalesce(wallet_custody,0)>0 THEN
      paid:=public.fn_ca_promo_return_principal(g.id,v_wallet,'returned',least(amount_due,g.remaining,wallet_custody),v_operation_ref);
      IF paid IS NULL OR paid<0 OR paid>least(amount_due,g.remaining,wallet_custody) THEN RAISE EXCEPTION 'Invalid original principal return amount'; END IF;
    END IF;
  END IF;
  IF paid>0 THEN
    SELECT * INTO STRICT principal_receipt FROM public.ca_promo_principal_return_receipts r
     WHERE r.grant_id=g.id AND r.operation_ref=v_operation_ref AND r.holder_club_id=c.club_id AND r.wallet=v_wallet
       AND r.funded_from_id=origin.destination_id AND r.reason='returned' AND r.amount=paid
       AND r.funded_from_type=CASE WHEN c.destination='union_promo_wallet' THEN 'union_wallet' ELSE 'promo_wallet' END;
    SELECT t.id INTO STRICT tx_id FROM public.chip_transactions t WHERE t.club_id=c.club_id AND t.from_user_id=c.holder_id
      AND t.created_at>=transaction_timestamp() AND t.transaction_type='promo_reversal' AND t.amount=paid
      AND t.metadata @> jsonb_build_object('grant_id',g.id,'operation_ref',v_operation_ref,'ledger_id',principal_receipt.ledger_id);
    IF NOT EXISTS (SELECT FROM public.chip_ledger j WHERE j.id=principal_receipt.ledger_id AND j.club_id=c.club_id
       AND j.amount=paid AND j.category='reversal' AND j.from_type=v_wallet AND j.from_entity_id=c.holder_id
       AND j.to_type=principal_receipt.funded_from_type AND j.to_entity_id=origin.destination_id
       AND j.to_label=CASE c.destination WHEN 'union_promo_wallet' THEN 'union_wallets.promo_wallet'
          WHEN 'club_promo_wallet' THEN 'clubs.promo_balance' ELSE 'agents.promo_wallet_balance' END) THEN
      RAISE EXCEPTION 'Original promo return journal does not match its issuer';
    END IF;
    INSERT INTO smarter_private.owner_wallet_claim_installments(installment_op,claim_op,transaction_id,amount)
      VALUES(operation,c.op_id,tx_id,paid);
    evidence:=jsonb_build_object('return_receipt_id',principal_receipt.id,'ledger_id',principal_receipt.ledger_id,'transaction_id',tx_id);
  END IF;
  UPDATE smarter_private.owner_wallet_claims SET collected=collected+paid,last_error=NULL,
    last_receipt=last_receipt||coalesce(evidence,'{}'::jsonb),next_attempt=clock_timestamp()+interval '1 minute'
    WHERE op_id=c.op_id RETURNING * INTO c;
  RETURN smarter_private.owner_claim_receipt(c);
END
$f$;
REVOKE ALL ON FUNCTION smarter_private.collect_owner_promo_principal(uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $integrate$
DECLARE
  collector text:=pg_get_functiondef('smarter_private.collect_owner_wallet_claim(uuid)'::regprocedure);
  collector_anchor text:='  -- A pending empty wallet needs no table, hierarchy or gameplay locks.';
  receipt text:=pg_get_functiondef('smarter_private.owner_claim_receipt(smarter_private.owner_wallet_claims)'::regprocedure);
  receipt_anchor text:=$anchor$     'last_error',p_claim.last_error)$anchor$;
  browser text:=pg_get_functiondef('public.fn_cashier_browser_recovery_valid(uuid,uuid,text,text,jsonb)'::regprocedure);
  browser_anchor text:=$anchor$'fn_owner_wallet_claim_back','fn_agent_wallet_send'$anchor$;
  history text:=pg_get_functiondef('public.fn_owner_wallet_claims(uuid,uuid)'::regprocedure);
  history_anchor text:=$anchor$c.union_id IS NOT DISTINCT FROM p_union_id
         AND smarter_private.owner_claim_authorized(c.club_id,p_union_id,auth.uid())$anchor$;
BEGIN
  IF cardinality(string_to_array(collector,collector_anchor))<>2 OR cardinality(string_to_array(receipt,receipt_anchor))<>2
     OR cardinality(string_to_array(browser,browser_anchor))<>2 OR cardinality(string_to_array(history,history_anchor))<>2 THEN
    RAISE EXCEPTION 'The owner cashier prerequisite has changed'; END IF;
  EXECUTE replace(collector,collector_anchor,$new$  IF c.promo_grant_id IS NOT NULL THEN
    RETURN smarter_private.collect_owner_promo_principal(c.op_id);
  END IF;
$new$||collector_anchor);
  EXECUTE replace(browser,browser_anchor,$new$'fn_owner_wallet_claim_back','fn_owner_return_promo_principal','fn_agent_wallet_send'$new$);
  EXECUTE replace(history,history_anchor,$new$(c.union_id IS NOT DISTINCT FROM p_union_id OR
         (p_union_id IS NULL AND p_club_id=c.club_id AND c.promo_grant_id IS NOT NULL
          AND c.last_receipt->'submitted_union_id'='null'::jsonb))
         AND smarter_private.owner_claim_authorized(c.club_id,c.union_id,auth.uid())$new$);
  EXECUTE replace(receipt,receipt_anchor,receipt_anchor||$new$ || CASE WHEN p_claim.promo_grant_id IS NULL THEN '{}'::jsonb ELSE
    jsonb_build_object('grant_id',p_claim.promo_grant_id,'source',p_claim.last_receipt->>'source_wallet',
      'source_wallet',p_claim.last_receipt->>'source_wallet','returned_principal',p_claim.collected,
      'unrecoverable_amount',CASE WHEN p_claim.last_receipt->>'unrecoverable'='true' THEN p_claim.requested-p_claim.collected ELSE 0 END,
      'unrecoverable_amount_text',(CASE WHEN p_claim.last_receipt->>'unrecoverable'='true' THEN p_claim.requested-p_claim.collected ELSE 0 END)::text)
    || CASE WHEN p_claim.last_receipt->>'unrecoverable'='true' THEN
      jsonb_build_object('status','unrecoverable','cancelled_amount',0,'cancelled_amount_text','0')
      ELSE '{}'::jsonb END END$new$);
END
$integrate$;

-- @probe-for: public.fn_owner_promo_principal_options
DO $probe$
BEGIN
  IF public.fn_owner_promo_principal_options(NULL,NULL,'player_wallet',NULL)<>'[]'::jsonb THEN RAISE EXCEPTION 'Unscoped principal enumeration'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_owner_return_promo_principal
DO $probe$
BEGIN
  IF public.fn_owner_return_promo_principal(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)->>'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Empty principal instruction accepted'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.collect_owner_wallet_claim
DO $probe$
BEGIN
  BEGIN PERFORM smarter_private.collect_owner_wallet_claim(NULL); RAISE EXCEPTION 'Null owner instruction accepted'; EXCEPTION WHEN no_data_found THEN NULL; END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.collect_owner_promo_principal
DO $probe$
BEGIN
  BEGIN PERFORM smarter_private.collect_owner_promo_principal(NULL); RAISE EXCEPTION 'Null principal instruction accepted'; EXCEPTION WHEN no_data_found THEN NULL; END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.owner_claim_receipt
DO $probe$
BEGIN
  IF smarter_private.owner_claim_receipt(NULL::smarter_private.owner_wallet_claims) IS NOT NULL THEN RAISE EXCEPTION 'Missing owner instruction has a receipt'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_owner_wallet_claims
DO $probe$
BEGIN
  IF public.fn_owner_wallet_claims(NULL,NULL)<>'[]'::jsonb THEN RAISE EXCEPTION 'Unscoped owner history'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cashier_browser_recovery_valid
DO $probe$
DECLARE
  actor uuid := gen_random_uuid(); club uuid := gen_random_uuid(); digest text := repeat('a',64);
  action text := 'fn_owner_return_promo_principal'; envelope jsonb;
BEGIN
  envelope := jsonb_build_object('version',1,'userId',actor,'clubId',club,'createdAt',0,
    'action',action,'digest',digest,'operationId',gen_random_uuid());
  IF public.fn_cashier_browser_recovery_valid(actor,club,'wallet',action||':'||digest,envelope)
      IS DISTINCT FROM true OR
     public.fn_cashier_browser_recovery_valid(actor,club,'wallet',action||':'||repeat('b',64),envelope)
      IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Owner claim recovery did not bind the exact digest';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
