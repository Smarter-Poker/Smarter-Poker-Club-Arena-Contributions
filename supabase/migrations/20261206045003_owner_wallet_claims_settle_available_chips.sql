BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- A claim is an owner instruction. Only settled installments move chips.
CREATE TABLE smarter_private.owner_wallet_claims (
    op_id uuid PRIMARY KEY,
    club_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    holder_id uuid NOT NULL,
    union_id uuid,
    source_wallet text NOT NULL CHECK (source_wallet IN ('player_wallet','agent_wallet','promo_wallet','member_promo_wallet','club_bank','club_promo_wallet')),
    destination text NOT NULL CHECK (destination IN ('club_bank','club_promo_wallet','player_wallet','agent_wallet','promo_wallet','union_bank','union_promo_wallet')),
    reason text NOT NULL,
    requested numeric(20,2) NOT NULL CHECK (requested > 0),
    collected numeric(20,2) NOT NULL DEFAULT 0 CHECK (collected >= 0 AND collected <= requested),
    cancelled_at timestamptz,
    opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    next_attempt timestamptz NOT NULL DEFAULT clock_timestamp(),
    last_error text,
    last_receipt jsonb NOT NULL DEFAULT '{}'::jsonb,
    CHECK ((destination IN ('union_bank','union_promo_wallet')) = (union_id IS NOT NULL))
);
CREATE INDEX owner_claims_due ON smarter_private.owner_wallet_claims(next_attempt,opened_at)
    WHERE collected < requested AND cancelled_at IS NULL;
CREATE INDEX owner_claims_source ON smarter_private.owner_wallet_claims(club_id,holder_id,source_wallet,opened_at)
    WHERE collected < requested AND cancelled_at IS NULL;
CREATE TABLE smarter_private.owner_wallet_claim_installments (
    installment_op uuid PRIMARY KEY,
    claim_op uuid NOT NULL REFERENCES smarter_private.owner_wallet_claims(op_id),
    transaction_id uuid NOT NULL UNIQUE,
    amount numeric(20,2) NOT NULL CHECK (amount > 0),
    posted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE smarter_private.owner_wallet_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.owner_wallet_claim_installments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.owner_wallet_claims, smarter_private.owner_wallet_claim_installments FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION smarter_private.owner_claim_authorized(p_club uuid,p_union uuid,p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $f$
  SELECT p_actor IS NOT NULL AND CASE WHEN p_union IS NULL THEN
    EXISTS (SELECT FROM public.clubs c WHERE c.id=p_club AND c.owner_id=p_actor AND c.asset='chips')
  ELSE
    EXISTS (SELECT FROM public.union_clubs uc JOIN public.unions u ON u.id=uc.union_id
            JOIN public.clubs c ON c.id=uc.club_id AND c.asset='chips'
            WHERE uc.club_id=p_club AND uc.union_id=p_union AND u.owner_id=p_actor)
  END
$f$;
REVOKE ALL ON FUNCTION smarter_private.owner_claim_authorized(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION smarter_private.owner_claim_receipt(p_claim smarter_private.owner_wallet_claims)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $f$
  SELECT p_claim.last_receipt || jsonb_build_object(
     'success',true,'op_id',p_claim.op_id,'amount',p_claim.collected,
     'source',p_claim.source_wallet,'destination',p_claim.destination,
     'holder_id',p_claim.holder_id,'club_id',p_claim.club_id,'union_id',p_claim.union_id,'opened_at',p_claim.opened_at,
     'requested_amount',p_claim.requested,'collected_amount',p_claim.collected,
     'requested_amount_text',p_claim.requested::text,'collected_amount_text',p_claim.collected::text,
     'outstanding_amount_text',(CASE WHEN p_claim.cancelled_at IS NULL THEN p_claim.requested-p_claim.collected ELSE 0 END)::text,
     'cancelled_amount_text',(CASE WHEN p_claim.cancelled_at IS NULL THEN 0 ELSE p_claim.requested-p_claim.collected END)::text,
     'outstanding_amount',CASE WHEN p_claim.cancelled_at IS NULL THEN p_claim.requested-p_claim.collected ELSE 0 END,
     'cancelled_amount',CASE WHEN p_claim.cancelled_at IS NULL THEN 0 ELSE p_claim.requested-p_claim.collected END,
     'status', CASE WHEN p_claim.cancelled_at IS NOT NULL THEN 'cancelled' WHEN p_claim.collected=p_claim.requested THEN 'collected'
                    WHEN p_claim.last_error IS NOT NULL THEN 'pending_review'
                    WHEN p_claim.collected>0 THEN 'partially_collected' ELSE 'queued' END,
     'last_error',p_claim.last_error)
$f$;
REVOKE ALL ON FUNCTION smarter_private.owner_claim_receipt(smarter_private.owner_wallet_claims) FROM PUBLIC,anon,authenticated,service_role;

-- The existing club promo return writes its journal from the source column.
-- Name its union sub-wallet in that same statement for new and existing callers.
DO $label$
DECLARE
  body text:=pg_get_functiondef('public.fn_union_clawback_promo_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure);
  marker text:='PERFORM set_config(''app.ledger_correlation'', v_op::text, true);';
  stamp text:='PERFORM set_config(''app.ledger_counterparty_label'', ''union_wallets.promo_wallet'', true);';
BEGIN
  IF position(stamp IN body) = 0 THEN
    IF position(marker IN body) = 0 OR strpos(substr(body,strpos(body,marker)+length(marker)),marker)>0 THEN
      RAISE EXCEPTION 'Club promo return journal differs from the qualified version';
    END IF;
    EXECUTE replace(body,marker,marker || chr(10) || '  ' || stamp);
  END IF;
END
$label$;

-- A private settlement step called by the owner's durable claim while its
-- authorization, source and queue locks are held. The same receipt survives a retry.
CREATE OR REPLACE FUNCTION smarter_private.collect_union_owner_claim(
  p_club uuid, p_user uuid, p_source text, p_destination text, p_amount numeric,
  p_reason text, p_op uuid, p_actor uuid, p_union uuid
) RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog AS $collect$
DECLARE
  before_source numeric;
  after_source numeric;
  after_destination numeric;
  restricted numeric := 0;
  agent_id uuid;
  source_kind text;
  source_label text;
  dest_kind text;
  dest_label text;
  tx_id uuid;
  journal_id uuid;
  previous public.chip_transactions%ROWTYPE;
  union_tx public.union_wallet_transactions%ROWTYPE;
  native_result jsonb;
  prior_context jsonb;
  ctx_key text;
  receipt jsonb;
  request_key text := 'owner_wallet_installment:' || p_op::text;
BEGIN
  IF auth.uid() IS DISTINCT FROM p_actor OR p_actor IS NULL OR p_user IS NULL OR p_club IS NULL
     OR p_op IS NULL OR p_amount IS NULL OR p_amount <= 0 OR p_amount > 1000000000
     OR p_amount <> round(p_amount, 2) OR p_source IS NULL OR p_destination IS NULL
     OR p_source NOT IN ('player_wallet','agent_wallet','promo_wallet','member_promo_wallet','club_bank','club_promo_wallet') THEN
    RAISE EXCEPTION 'Invalid owner claim installment';
  END IF;
  IF p_union IS NULL THEN
    IF p_source <> 'member_promo_wallet' OR p_destination <> 'club_promo_wallet' THEN
      RAISE EXCEPTION 'Unknown club promo return';
    END IF;
    PERFORM 1 FROM public.clubs WHERE id=p_club AND owner_id=p_actor AND asset='chips' FOR UPDATE;
  ELSE
    IF (p_source IN ('club_bank','club_promo_wallet') AND (p_user<>p_club OR
           (p_source='club_bank' AND p_destination<>'union_bank') OR
           (p_source='club_promo_wallet' AND p_destination<>'union_promo_wallet')))
       OR p_destination NOT IN ('union_bank','union_promo_wallet')
       OR (p_source IN ('promo_wallet','member_promo_wallet') AND p_destination<>'union_promo_wallet') THEN
      RAISE EXCEPTION 'Incompatible source and destination wallets';
    END IF;
    PERFORM 1 FROM public.unions u JOIN public.union_clubs uc ON uc.union_id=u.id
      JOIN public.clubs c ON c.id=uc.club_id AND c.asset='chips'
      WHERE u.id=p_union AND u.owner_id=p_actor AND c.id=p_club FOR SHARE OF u,uc,c;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Owner or club membership changed' USING ERRCODE='42501'; END IF;
  -- An installment ID belongs to one source, destination, amount and actor.
  PERFORM pg_advisory_xact_lock(hashtextextended(request_key,0));
  IF p_source IN ('club_bank','club_promo_wallet') THEN
    SELECT * INTO union_tx FROM public.union_wallet_transactions t WHERE t.union_id=p_union
      AND t.period_id=p_op AND t.tx_type IN ('clawback','promo_clawback');
    IF NOT FOUND THEN
      IF p_source='club_bank' THEN
        native_result:=public.fn_union_clawback_from_club(p_union,p_club,p_amount,p_reason,p_op);
      ELSE
        native_result:=public.fn_union_clawback_promo_from_club(p_union,p_club,p_amount,p_reason,p_op);
      END IF;
      IF native_result->>'success' IS DISTINCT FROM 'true' THEN
        RAISE EXCEPTION 'Club wallet return refused: %',native_result->>'error';
      END IF;
      SELECT * INTO STRICT union_tx FROM public.union_wallet_transactions t WHERE t.union_id=p_union
        AND t.period_id=p_op AND t.tx_type IN ('clawback','promo_clawback');
    END IF;
    IF union_tx.club_id IS DISTINCT FROM p_club OR union_tx.amount IS DISTINCT FROM p_amount
       OR union_tx.created_by IS DISTINCT FROM p_actor OR union_tx.direction IS DISTINCT FROM 'credit'
       OR union_tx.wallet IS DISTINCT FROM (CASE p_source WHEN 'club_bank' THEN 'chip_balance' ELSE 'promo_wallet' END) THEN
      RAISE EXCEPTION 'Installment ID already names another club return';
    END IF;
    SELECT l.id INTO STRICT journal_id FROM public.chip_ledger l WHERE l.correlation_id=p_op
      AND l.club_id=p_club AND l.from_entity_id=p_club AND l.to_entity_id=p_union
      AND l.status='posted' AND l.amount=p_amount AND l.performed_by=p_actor
      AND ((p_source='club_bank' AND l.idempotency_key='union_clawback:'||p_op::text
            AND l.from_type='club_treasury' AND l.from_label='clubs.chip_treasury' AND l.to_type='union_bank')
         OR (p_source='club_promo_wallet' AND l.idempotency_key='union_promo_clawback:'||p_op::text
            AND l.from_type='promo_wallet' AND l.from_label='clubs.promo_balance' AND l.to_type='union_wallet'
            AND l.to_label='union_wallets.promo_wallet'));
    RETURN jsonb_build_object('success',true,'op_id',p_op,'transaction_id',union_tx.id,
      'receipt_table','union_wallet_transactions','source',p_source,'destination',p_destination,
      'amount',p_amount,'destination_balance_after',union_tx.balance_after,'ledger_id',journal_id,
      'replayed',native_result IS NULL);
  END IF;
  SELECT * INTO previous FROM public.chip_transactions WHERE club_id=p_club
    AND transaction_type='club_bank_claim' AND metadata->>'op_id'=p_op::text;
  IF FOUND THEN
    IF previous.from_user_id IS DISTINCT FROM p_user OR previous.amount IS DISTINCT FROM p_amount
       OR previous.metadata->>'source' IS DISTINCT FROM p_source
       OR previous.metadata->>'destination' IS DISTINCT FROM p_destination
       OR previous.metadata->>'actor_id' IS DISTINCT FROM p_actor::text
       OR previous.metadata->>'union_id' IS DISTINCT FROM p_union::text THEN
      RAISE EXCEPTION 'Installment ID already names another transfer';
    END IF;
    RETURN previous.metadata || jsonb_build_object('success',true,'amount',previous.amount,
      'transaction_id',previous.id,'replayed',true);
  END IF;
  PERFORM 1 FROM public.club_members cm WHERE cm.club_id=p_club AND cm.user_id=p_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Source membership missing'; END IF;
  IF p_source IN ('player_wallet','member_promo_wallet') THEN
    SELECT CASE WHEN p_source='player_wallet' THEN chip_balance ELSE promo_balance END
      INTO before_source FROM public.club_members WHERE club_id=p_club AND user_id=p_user;
    source_label:=CASE WHEN p_source='player_wallet' THEN 'club_members.chip_balance' ELSE 'club_members.promo_balance' END;
  ELSE
    SELECT a.id, CASE WHEN p_source='agent_wallet' THEN a.agent_wallet_balance ELSE a.promo_wallet_balance END
      INTO agent_id,before_source FROM public.agents a WHERE a.club_id=p_club AND a.user_id=p_user FOR UPDATE;
    source_label:=CASE WHEN p_source='agent_wallet' THEN 'agents.agent_wallet_balance' ELSE 'agents.promo_wallet_balance' END;
  END IF;
  source_kind:=CASE WHEN p_source='member_promo_wallet' THEN 'promo_wallet' ELSE p_source END;
  IF p_source IN ('player_wallet','agent_wallet') THEN
    restricted:=public.fn_ca_promo_restricted_at(p_club,p_user,p_source,p_user);
  END IF;
  IF before_source IS NULL OR restricted IS NULL OR before_source-restricted < p_amount THEN
    RAISE EXCEPTION 'Source has insufficient unrestricted chips';
  END IF;
  dest_kind:=CASE p_destination WHEN 'union_bank' THEN 'union_bank' WHEN 'union_promo_wallet' THEN 'union_wallet' ELSE 'promo_wallet' END;
  dest_label:=CASE p_destination WHEN 'union_bank' THEN 'union_wallets.chip_balance' WHEN 'union_promo_wallet' THEN 'union_wallets.promo_wallet' ELSE 'clubs.promo_balance' END;
  SELECT jsonb_object_agg(k,coalesce(current_setting(k,true),'')) INTO prior_context FROM unnest(ARRAY[
    'app.ledger_category','app.ledger_counterparty','app.ledger_counterparty_entity','app.ledger_counterparty_label',
    'app.ledger_correlation','app.ledger_idempotency_key','app.ledger_autoskip_agents','app.ledger_autoskip_club_members',
    'app.ledger_autoskip_union_wallets','app.ledger_autoskip_clubs','app.ledger_tournament','app.ledger_settlement']) AS settings(k);
  PERFORM public.fn_ca_declare_ledger('club_bank_claim',dest_kind,coalesce(p_union,p_club),NULL,request_key,
    ARRAY['agents','club_members','union_wallets','clubs']);
  PERFORM set_config('app.ledger_counterparty_label',dest_label,true);
  PERFORM set_config('app.ledger_correlation',p_op::text,true);
  PERFORM set_config('app.ledger_tournament','',true);
  PERFORM set_config('app.ledger_settlement','',true);
  CASE p_source
    WHEN 'player_wallet' THEN UPDATE public.club_members SET chip_balance=chip_balance-p_amount,updated_at=now() WHERE club_id=p_club AND user_id=p_user RETURNING chip_balance INTO after_source;
    WHEN 'member_promo_wallet' THEN UPDATE public.club_members SET promo_balance=promo_balance-p_amount,updated_at=now() WHERE club_id=p_club AND user_id=p_user RETURNING promo_balance INTO after_source;
    WHEN 'agent_wallet' THEN UPDATE public.agents SET agent_wallet_balance=agent_wallet_balance-p_amount,updated_at=now() WHERE id=agent_id RETURNING agent_wallet_balance INTO after_source;
    WHEN 'promo_wallet' THEN UPDATE public.agents SET promo_wallet_balance=promo_wallet_balance-p_amount,updated_at=now() WHERE id=agent_id RETURNING promo_wallet_balance INTO after_source;
  END CASE;
  CASE p_destination
    WHEN 'union_promo_wallet' THEN UPDATE public.union_wallets SET promo_wallet=coalesce(promo_wallet,0)+p_amount,updated_at=now() WHERE union_id=p_union RETURNING promo_wallet INTO after_destination;
    WHEN 'union_bank' THEN UPDATE public.union_wallets SET chip_balance=coalesce(chip_balance,0)+p_amount,updated_at=now() WHERE union_id=p_union RETURNING chip_balance INTO after_destination;
    WHEN 'club_promo_wallet' THEN UPDATE public.clubs SET promo_balance=coalesce(promo_balance,0)+p_amount,updated_at=now() WHERE id=p_club RETURNING promo_balance INTO after_destination;
  END CASE;
  IF after_source IS DISTINCT FROM before_source-p_amount OR after_destination IS NULL THEN
    RAISE EXCEPTION 'Owner claim installment did not reach both wallets';
  END IF;
  INSERT INTO public.chip_ledger(performed_by,from_type,from_entity_id,from_label,to_type,to_entity_id,to_label,
    amount,category,club_id,union_id,description,idempotency_key,correlation_id,pre_from_balance,post_from_balance,pre_to_balance,post_to_balance)
  VALUES(p_actor,source_kind,p_user,source_label,dest_kind,coalesce(p_union,p_club),dest_label,p_amount,'club_bank_claim',p_club,p_union,
    coalesce(nullif(btrim(p_reason),''),'Owner chip claim'),request_key,p_op,before_source,after_source,after_destination-p_amount,after_destination)
  RETURNING id INTO journal_id;
  FOR ctx_key IN SELECT jsonb_object_keys(prior_context) LOOP
    PERFORM set_config(ctx_key,prior_context->>ctx_key,true);
  END LOOP;
  receipt:=jsonb_build_object('op_id',p_op,'actor_id',p_actor,'union_id',p_union,'source',p_source,
    'destination',p_destination,'holder_balance_after',after_source,'destination_balance_after',after_destination,
    'returned_amount',p_amount,'ledger_id',journal_id);
  INSERT INTO public.chip_transactions(club_id,from_user_id,amount,transaction_type,notes,metadata,balance_after)
    VALUES(p_club,p_user,p_amount,'club_bank_claim',p_reason,receipt,after_destination) RETURNING id INTO tx_id;
  IF p_union IS NOT NULL THEN
    INSERT INTO public.union_wallet_transactions(union_id,club_id,wallet,direction,amount,balance_after,tx_type,period_id,notes,created_by)
      VALUES(p_union,p_club,CASE p_destination WHEN 'union_bank' THEN 'chip_balance' ELSE 'promo_wallet' END,
        'credit',p_amount,after_destination,'owner_member_claim',p_op,p_reason,p_actor);
  END IF;
  RETURN receipt || jsonb_build_object('success',true,'amount',p_amount,'transaction_id',tx_id,'replayed',false);
END
$collect$;
REVOKE ALL ON FUNCTION smarter_private.collect_union_owner_claim(uuid,uuid,text,text,numeric,text,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;


CREATE FUNCTION smarter_private.collect_owner_wallet_claim(p_op uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $f$
DECLARE
  c smarter_private.owner_wallet_claims%ROWTYPE;
  available numeric;
  installment numeric;
  installment_op uuid;
  result jsonb;
BEGIN
  SELECT * INTO STRICT c FROM smarter_private.owner_wallet_claims WHERE op_id=p_op FOR UPDATE;
  IF auth.uid() IS DISTINCT FROM c.actor_id THEN
    RAISE EXCEPTION 'Owner claim actor mismatch' USING ERRCODE='42501';
  END IF;
  IF c.collected=c.requested OR c.cancelled_at IS NOT NULL THEN RETURN smarter_private.owner_claim_receipt(c); END IF;

  -- A pending empty wallet needs no table, hierarchy or gameplay locks.
  IF public.fn_platform_frozen() OR NOT (CASE WHEN c.source_wallet IN ('club_bank','club_promo_wallet') THEN
       EXISTS (SELECT FROM public.clubs b WHERE b.id=c.club_id
       AND CASE WHEN c.source_wallet='club_bank' THEN b.chip_treasury ELSE b.promo_balance END>0)
     WHEN c.source_wallet IN ('player_wallet','member_promo_wallet') THEN
       EXISTS (SELECT FROM public.club_members m WHERE m.club_id=c.club_id AND m.user_id=c.holder_id
          AND CASE WHEN c.source_wallet='player_wallet' THEN m.chip_balance ELSE m.promo_balance END>0)
     ELSE EXISTS (SELECT FROM public.agents a WHERE a.club_id=c.club_id AND a.user_id=c.holder_id
          AND CASE WHEN c.source_wallet='agent_wallet' THEN a.agent_wallet_balance ELSE a.promo_wallet_balance END>0) END) THEN
    UPDATE smarter_private.owner_wallet_claims SET next_attempt=clock_timestamp()+interval '1 minute'
      WHERE op_id=c.op_id RETURNING * INTO c;
    RETURN smarter_private.owner_claim_receipt(c);
  END IF;
  -- Match the established claim ordering. An ownership transfer or club move
  -- cannot race the authorization check for an installment.
  PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||c.club_id::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||c.club_id::text,0));
  IF c.union_id IS NOT NULL THEN
    PERFORM 1 FROM public.unions WHERE id=c.union_id FOR SHARE;
    PERFORM 1 FROM public.union_clubs WHERE union_id=c.union_id AND club_id=c.club_id FOR SHARE;
    PERFORM 1 FROM public.union_wallets WHERE union_id=c.union_id FOR UPDATE;
  END IF;
  PERFORM 1 FROM public.clubs WHERE id=c.club_id FOR UPDATE;
  IF NOT smarter_private.owner_claim_authorized(c.club_id,c.union_id,c.actor_id) THEN
    RAISE EXCEPTION 'Claim authority has changed' USING ERRCODE='42501';
  END IF;
  IF EXISTS (SELECT FROM smarter_private.owner_wallet_claims older WHERE older.club_id=c.club_id
     AND older.holder_id=c.holder_id AND older.source_wallet=c.source_wallet
     AND older.collected<older.requested AND older.cancelled_at IS NULL AND (older.opened_at,older.op_id)<(c.opened_at,c.op_id)
     AND smarter_private.owner_claim_authorized(older.club_id,older.union_id,older.actor_id)) THEN
    available:=0;
  ELSIF c.source_wallet IN ('club_bank','club_promo_wallet') THEN
    SELECT CASE WHEN c.source_wallet='club_promo_wallet' THEN b.promo_balance
      ELSE greatest(0,coalesce(b.chip_treasury,0)-CASE WHEN EXISTS (
          SELECT FROM public.chip_transactions opening WHERE opening.club_id=b.id
          AND opening.transaction_type='club_opening_grant') THEN 100000 ELSE 0 END) END
      INTO STRICT available FROM public.clubs b WHERE b.id=c.club_id;
  ELSIF c.source_wallet IN ('player_wallet','member_promo_wallet') THEN
    SELECT CASE WHEN c.source_wallet='player_wallet' THEN cm.chip_balance ELSE cm.promo_balance END INTO STRICT available FROM public.club_members cm
      WHERE cm.club_id=c.club_id AND cm.user_id=c.holder_id FOR UPDATE;
  ELSE
    SELECT CASE c.source_wallet WHEN 'agent_wallet' THEN a.agent_wallet_balance ELSE a.promo_wallet_balance END
      INTO STRICT available FROM public.agents a WHERE a.club_id=c.club_id AND a.user_id=c.holder_id FOR UPDATE;
  END IF;
  IF coalesce(available,0)>0 AND c.source_wallet IN ('player_wallet','agent_wallet') THEN
    available:=greatest(0,available-public.fn_ca_promo_restricted_at(c.club_id,c.holder_id,c.source_wallet,c.holder_id));
  END IF;
  -- The canonical cashier posts at most one billion per installment. The
  -- instruction remains open for larger amounts and for later credits.
  installment:=least(c.requested-c.collected,greatest(0,coalesce(available,0)),1000000000);
  IF installment>0 THEN
    installment_op:=md5('owner-wallet-claim:'||c.op_id::text||':'||c.collected::text)::uuid;
    IF c.union_id IS NULL AND c.source_wallet<>'member_promo_wallet' THEN
      result:=public.fn_club_wallet_claim_back(c.club_id,c.holder_id,installment,c.source_wallet,
                      c.destination,c.reason,installment_op,NULL);
    ELSE
      result:=smarter_private.collect_union_owner_claim(c.club_id,c.holder_id,c.source_wallet,
                       c.destination,installment,c.reason,installment_op,c.actor_id,c.union_id);
    END IF;
    IF result->>'success' IS DISTINCT FROM 'true' OR NULLIF(result->>'transaction_id','') IS NULL
       OR (result->>'amount')::numeric IS DISTINCT FROM installment THEN
      RAISE EXCEPTION 'Claim installment refused: %',coalesce(result->>'error','Receipt did not match');
    END IF;
    INSERT INTO smarter_private.owner_wallet_claim_installments(installment_op,claim_op,transaction_id,amount)
      VALUES(installment_op,c.op_id,(result->>'transaction_id')::uuid,installment);
    c.last_receipt:=result;
  END IF;
  UPDATE smarter_private.owner_wallet_claims
     SET collected=collected+installment,last_error=NULL,last_receipt=c.last_receipt,
         next_attempt=clock_timestamp()+interval '1 minute'
   WHERE op_id=c.op_id RETURNING * INTO c;
  RETURN smarter_private.owner_claim_receipt(c);
END
$f$;
REVOKE ALL ON FUNCTION smarter_private.collect_owner_wallet_claim(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.fn_owner_wallet_claim_back(
    p_club_id uuid,p_from_user_id uuid,p_amount numeric,p_source text,p_destination text,
    p_reason text,p_op_id uuid,p_transaction_id uuid DEFAULT NULL,p_union_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET lock_timeout='4s' AS $f$
DECLARE
  actor uuid:=auth.uid();
  intent jsonb;
  gate jsonb;
  receipt jsonb;
  c smarter_private.owner_wallet_claims%ROWTYPE;
BEGIN
  IF NOT smarter_private.owner_claim_authorized(p_club_id,p_union_id,actor) THEN
    RETURN jsonb_build_object('success',false,'error','Only the owner of this club or selected union can claim these chips');
  END IF;
  IF p_op_id IS NULL OR p_op_id='00000000-0000-0000-0000-000000000000'::uuid
     OR p_transaction_id IS NOT NULL OR p_from_user_id IS NULL OR p_amount IS NULL
     OR p_amount<=0 OR p_amount>=1e18 OR p_amount<>round(p_amount,2)
     OR p_source IS NULL OR p_source NOT IN ('player_wallet','agent_wallet','promo_wallet','member_promo_wallet','club_bank','club_promo_wallet')
     OR p_destination IS NULL OR p_destination NOT IN ('club_bank','club_promo_wallet','player_wallet','agent_wallet','promo_wallet','union_bank','union_promo_wallet')
     OR (p_destination IN ('union_bank','union_promo_wallet')) <> (p_union_id IS NOT NULL)
     OR (p_source='promo_wallet' AND p_destination NOT IN ('promo_wallet','club_promo_wallet','union_promo_wallet'))
     OR (p_source='member_promo_wallet' AND p_destination NOT IN ('club_promo_wallet','union_promo_wallet'))
     OR (p_source IN ('club_bank','club_promo_wallet') AND (p_union_id IS NULL OR p_from_user_id<>p_club_id))
     OR (p_source='club_bank' AND p_destination<>'union_bank')
     OR (p_source='club_promo_wallet' AND p_destination<>'union_promo_wallet')
     OR (p_from_user_id=actor AND p_source=p_destination)
     OR length(coalesce(p_reason,''))>1000 THEN
    RETURN jsonb_build_object('success',false,'error','Choose a valid wallet and an exact positive chip amount');
  END IF;
  intent:=jsonb_build_object('action','owner_wallet_claim','actor',actor,'club',p_club_id,'source_user',p_from_user_id,
          'amount',p_amount,'source',p_source,'destination',p_destination,'reason',p_reason,'union_id',p_union_id);
  gate:=public.fn_cashier_exact_intent_begin('owner_wallet_claim',p_club_id,p_op_id,intent);
  IF gate->>'state'='return' THEN RETURN gate->'response'; END IF;
  IF (p_source NOT IN ('club_bank','club_promo_wallet') AND NOT EXISTS (SELECT FROM public.club_members WHERE club_id=p_club_id AND user_id=p_from_user_id))
     OR (p_source IN ('agent_wallet','promo_wallet') AND NOT EXISTS
         (SELECT FROM public.agents WHERE club_id=p_club_id AND user_id=p_from_user_id)) THEN
    RETURN jsonb_build_object('success',false,'error','That wallet does not exist in this club');
  END IF;
  INSERT INTO smarter_private.owner_wallet_claims
    (op_id,club_id,union_id,actor_id,holder_id,source_wallet,destination,reason,requested)
    VALUES(p_op_id,p_club_id,p_union_id,actor,p_from_user_id,p_source,p_destination,
           coalesce(nullif(btrim(p_reason),''),'Owner chip claim'),p_amount);
  receipt:=smarter_private.collect_owner_wallet_claim(p_op_id);
  RETURN public.fn_cashier_exact_intent_finish(p_op_id,receipt);
END
$f$;
REVOKE ALL ON FUNCTION public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid) TO authenticated;

-- This private database job can only settle an existing owner-signed exact
-- intent and rechecks the current authority under lock for each transfer.
CREATE FUNCTION smarter_private.settle_due_owner_wallet_claims(p_limit integer DEFAULT 50)
RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog SET lock_timeout='1s' AS $f$
DECLARE
  c smarter_private.owner_wallet_claims%ROWTYPE;
  r jsonb;
  visited integer:=0;
  deadline timestamptz:=clock_timestamp()+interval '2 seconds';
  previous_claims text:=current_setting('request.jwt.claims',true);
  previous_sub text:=current_setting('request.jwt.claim.sub',true);
  previous_role text:=current_setting('request.jwt.claim.role',true);
BEGIN
  FOR c IN SELECT q.* FROM smarter_private.owner_wallet_claims q
    WHERE q.collected<q.requested AND q.cancelled_at IS NULL AND q.next_attempt<=clock_timestamp()
    ORDER BY q.next_attempt,q.opened_at LIMIT greatest(0,least(p_limit,100)) FOR UPDATE SKIP LOCKED
  LOOP
    BEGIN
      IF NOT EXISTS(SELECT FROM public.cashier_rpc_operation_intents i WHERE i.operation_id=c.op_id
         AND i.actor_user_id=c.actor_id AND i.club_id=c.club_id AND i.action='owner_wallet_claim'
         AND i.operation_intent @> jsonb_build_object('actor',c.actor_id,'club',c.club_id,'source_user',c.holder_id,
               'action','owner_wallet_claim','amount',c.requested,'source',c.source_wallet,'destination',c.destination,'union_id',c.union_id)
         AND coalesce(nullif(btrim(i.operation_intent->>'reason'),''),'Owner chip claim')=c.reason
         AND i.receipt->>'success'='true' AND i.receipt->>'op_id'=c.op_id::text
         AND (i.receipt->>'requested_amount')::numeric=c.requested) THEN
           RAISE EXCEPTION 'Missing original owner instruction'; END IF;
      PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',c.actor_id,'role','authenticated')::text,true);
      PERFORM set_config('request.jwt.claim.sub',c.actor_id::text,true);
      PERFORM set_config('request.jwt.claim.role','authenticated',true);
      r:=smarter_private.collect_owner_wallet_claim(c.op_id);
      PERFORM public.fn_cashier_exact_intent_finish(c.op_id,r);
    EXCEPTION WHEN OTHERS THEN
      UPDATE smarter_private.owner_wallet_claims
         SET last_error=left(SQLERRM,240),next_attempt=clock_timestamp()+interval '2 minutes'
       WHERE op_id=c.op_id RETURNING * INTO c;
      UPDATE public.cashier_rpc_operation_intents
         SET receipt=smarter_private.owner_claim_receipt(c)
       WHERE operation_id=c.op_id AND actor_user_id=c.actor_id AND action='owner_wallet_claim'
           AND club_id=c.club_id AND receipt IS NOT NULL AND receipt->>'op_id'=c.op_id::text
           AND receipt->>'success'='true' AND receipt->'requested_amount'=to_jsonb(c.requested);
    END;
    PERFORM set_config('request.jwt.claims',coalesce(previous_claims,''),true);
    PERFORM set_config('request.jwt.claim.sub',coalesce(previous_sub,''),true);
    PERFORM set_config('request.jwt.claim.role',coalesce(previous_role,''),true);
    visited:=visited+1;
    EXIT WHEN clock_timestamp()>=deadline;
  END LOOP;
  RETURN visited;
END
$f$;
REVOKE ALL ON FUNCTION smarter_private.settle_due_owner_wallet_claims(integer) FROM PUBLIC,anon,authenticated,service_role;

-- Retained member or agent wallet funds can still be managed by the actual
-- club owner. Existing staff and agent rules keep their current scope.
DO $patch$
DECLARE
    d text:=pg_get_functiondef('public.fn_club_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid)'::regprocedure);
    holder_old text:=$old$AND coalesce(status,'active') IN ('active','approved');$old$;
    role_old text:=$old$IF holder_role NOT IN ('owner','co_owner','admin','super_agent','agent','sub_agent') THEN$old$;
    validator text:=pg_get_functiondef('public.fn_cashier_browser_recovery_valid(uuid,uuid,text,text,jsonb)'::regprocedure);
    balances text:=pg_get_functiondef('public.fn_cashier_recipient_wallet_balances(uuid,uuid[])'::regprocedure);
    marker text:=$old$'player_wallet',CASE WHEN cm.role$old$;
    current_members text:=$old$AND coalesce(cm.status,'active') IN ('active','approved'));$old$;
    allowed text:=$old$'fn_club_wallet_claim_back','fn_agent_wallet_send'$old$;
BEGIN
    IF strpos(d,holder_old)=0 OR strpos(d,role_old)=0 OR strpos(validator,allowed)=0 THEN
       RAISE EXCEPTION 'Existing cashier definition has changed; reconcile before installing'; END IF;
    d:=replace(d,holder_old,$new$AND (coalesce(status,'active') IN ('active','approved') OR EXISTS
       (SELECT FROM public.clubs c WHERE c.id=p_club_id AND c.owner_id=actor));$new$);
    d:=replace(d,role_old,$new$IF holder_role NOT IN ('owner','co_owner','admin','super_agent','agent','sub_agent')
       AND NOT EXISTS (SELECT FROM public.clubs c WHERE c.id=p_club_id AND c.owner_id=actor) THEN$new$);
    EXECUTE d;
    IF strpos(balances,marker)=0 OR strpos(balances,current_members)=0 THEN
       RAISE EXCEPTION 'Existing wallet balance reader changed'; END IF;
    balances:=replace(balances,marker,$new$'member_promo_wallet',CASE WHEN EXISTS
       (SELECT FROM public.clubs c WHERE c.id=p_club_id AND c.owner_id=actor) THEN coalesce(cm.promo_balance,0) END,
       'player_wallet',CASE WHEN cm.role$new$);
    balances:=replace(balances,current_members,$new$AND (coalesce(cm.status,'active') IN ('active','approved') OR EXISTS
       (SELECT FROM public.clubs c WHERE c.id=p_club_id AND c.owner_id=actor)));$new$);
    EXECUTE balances;
    EXECUTE replace(validator,allowed,$new$'fn_club_wallet_claim_back','fn_owner_wallet_claim_back','fn_agent_wallet_send'$new$);
END
$patch$;

CREATE FUNCTION public.fn_owner_claim_wallet_search(p_club_id uuid,p_query text,p_union_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
  SELECT coalesce(jsonb_agg(to_jsonb(matches) || jsonb_build_object('display_name',matches.alias)
           ORDER BY matches.alias,matches.user_id),'[]'::jsonb)
  FROM (
    SELECT m.user_id,p.username,public.fn_player_display_name(m.user_id) AS alias,
           p.player_number,m.role,m.status,coalesce(m.chip_balance,0) player_wallet,
           coalesce(m.promo_balance,0) member_promo_wallet,a.agent_wallet_balance agent_wallet,a.promo_wallet_balance promo_wallet
      FROM public.club_members m JOIN public.profiles p ON p.id=m.user_id
      LEFT JOIN public.agents a ON a.club_id=m.club_id AND a.user_id=m.user_id
     WHERE m.club_id=p_club_id AND smarter_private.owner_claim_authorized(p_club_id,p_union_id,auth.uid())
       AND p_query IS NOT NULL AND length(p_query)<=80
       AND (btrim(p_query)='' OR strpos(lower(concat_ws(' ',p.alias,p.username,p.player_number)),lower(btrim(p_query)))>0)
     ORDER BY (lower(p.username)=lower(btrim(p_query)) OR lower(p.alias)=lower(btrim(p_query)) OR p.player_number=btrim(p_query)) DESC NULLS LAST,
              (m.chip_balance>0 OR m.promo_balance>0 OR a.agent_wallet_balance>0 OR a.promo_wallet_balance>0) DESC NULLS LAST,
              p.username,m.user_id LIMIT 50) matches
$f$;
REVOKE ALL ON FUNCTION public.fn_owner_claim_wallet_search(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fn_owner_claim_wallet_search(uuid,text,uuid) TO authenticated;

CREATE FUNCTION public.fn_owner_wallet_claims(p_club_id uuid,p_union_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $f$
    SELECT coalesce(jsonb_agg(smarter_private.owner_claim_receipt(s.c)
      ORDER BY (s.c).opened_at DESC),'[]'::jsonb) FROM (
      SELECT c FROM smarter_private.owner_wallet_claims c
       WHERE c.actor_id=auth.uid() AND (c.club_id=p_club_id OR (p_club_id IS NULL AND p_union_id IS NOT NULL)) AND c.union_id IS NOT DISTINCT FROM p_union_id
         AND smarter_private.owner_claim_authorized(c.club_id,p_union_id,auth.uid())
       ORDER BY (c.cancelled_at IS NULL AND c.collected<c.requested) DESC,c.opened_at DESC LIMIT 50) s
$f$;
REVOKE ALL ON FUNCTION public.fn_owner_wallet_claims(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fn_owner_wallet_claims(uuid,uuid) TO authenticated;

CREATE FUNCTION public.fn_cancel_owner_wallet_claim(p_op_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE c smarter_private.owner_wallet_claims%ROWTYPE;
BEGIN
    SELECT * INTO c FROM smarter_private.owner_wallet_claims
      WHERE op_id=p_op_id AND actor_id=auth.uid() FOR UPDATE;
    IF NOT FOUND OR NOT smarter_private.owner_claim_authorized(c.club_id,c.union_id,auth.uid()) THEN
      RETURN jsonb_build_object('success',false,'error','Owner claim not found');
    END IF;
    IF c.cancelled_at IS NULL AND c.collected<c.requested THEN
      UPDATE smarter_private.owner_wallet_claims SET cancelled_at=clock_timestamp(),last_error=NULL
        WHERE op_id=c.op_id RETURNING * INTO c;
    END IF;
    RETURN public.fn_cashier_exact_intent_finish(c.op_id,smarter_private.owner_claim_receipt(c));
END
$f$;
REVOKE ALL ON FUNCTION public.fn_cancel_owner_wallet_claim(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fn_cancel_owner_wallet_claim(uuid) TO authenticated;

-- periodic-work: Owners can request future chips before they become available. Each minute, outstanding instructions collect newly available chips in order until fulfilled or released.
SELECT cron.schedule('ca-settle-outstanding-owner-wallet-claims','* * * * *',
  'SELECT smarter_private.settle_due_owner_wallet_claims(50)');

-- The installer exercises authorization and exact request identity without locking a funded wallet.
-- @probe-for: public.fn_owner_wallet_claim_back
DO $probe$
DECLARE
  probe_club uuid; probe_owner uuid; probe_op uuid := gen_random_uuid(); result jsonb;
BEGIN
  result := public.fn_owner_wallet_claim_back(NULL,gen_random_uuid(),1,'player_wallet',
    'club_bank','install probe',probe_op);
  IF result IS DISTINCT FROM jsonb_build_object('success',false,'error',
      'Only the owner of this club or selected union can claim these chips') THEN
    RAISE EXCEPTION 'Owner claim accepted an unknown club';
  END IF;
  SELECT id,owner_id INTO probe_club,probe_owner FROM public.clubs
    WHERE asset='chips' AND owner_id IS NOT NULL LIMIT 1;
  IF FOUND THEN
    PERFORM set_config('request.jwt.claim.sub',probe_owner::text,true);
    result := public.fn_owner_wallet_claim_back(probe_club,gen_random_uuid(),1.001,
      'player_wallet','club_bank','install probe',probe_op);
    IF result IS DISTINCT FROM jsonb_build_object('success',false,'error',
        'Choose a valid wallet and an exact positive chip amount') THEN
      RAISE EXCEPTION 'Owner claim accepted fractional cents';
    END IF;
  END IF;
  IF EXISTS (SELECT FROM smarter_private.owner_wallet_claims WHERE op_id=probe_op) THEN
    RAISE EXCEPTION 'A refused owner claim created an obligation';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cancel_owner_wallet_claim
DO $probe$
DECLARE result jsonb;
BEGIN
  result := public.fn_cancel_owner_wallet_claim(gen_random_uuid());
  IF result IS DISTINCT FROM jsonb_build_object('success',false,'error','Owner claim not found') THEN
    RAISE EXCEPTION 'Missing owner claim produced a cancellation receipt';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_union_clawback_promo_from_club
DO $probe$
DECLARE result jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  result := public.fn_union_clawback_promo_from_club(gen_random_uuid(),gen_random_uuid(),0,
    'install probe',gen_random_uuid());
  IF result IS DISTINCT FROM jsonb_build_object('success',false,'error','amount must be > 0') THEN
    RAISE EXCEPTION 'Union promo return accepted an empty transfer';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_wallet_claim_back
DO $probe$
DECLARE result jsonb;
BEGIN
  result := public.fn_club_wallet_claim_back(gen_random_uuid(),gen_random_uuid(),1,'agent_wallet',
    'club_bank','install probe',NULL,NULL);
  IF result IS DISTINCT FROM jsonb_build_object('success',false,'error','A Retry Key Is Required') THEN
    RAISE EXCEPTION 'Club wallet accepted a claim without an operation identity';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cashier_browser_recovery_valid
DO $probe$
DECLARE
  actor uuid := gen_random_uuid(); club uuid := gen_random_uuid(); digest text := repeat('a',64);
  action text := 'fn_owner_wallet_claim_back'; envelope jsonb;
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

-- @probe-for: public.fn_cashier_recipient_wallet_balances
DO $probe$
DECLARE probe_club uuid; probe_owner uuid; result jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  BEGIN
    PERFORM public.fn_cashier_recipient_wallet_balances(NULL,ARRAY[]::uuid[]);
    RAISE EXCEPTION 'Recipient balances accepted an actor without cashier access';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Cashier Access Is Required' THEN RAISE; END IF;
  END;
  SELECT id,owner_id INTO probe_club,probe_owner FROM public.clubs WHERE owner_id IS NOT NULL LIMIT 1;
  IF FOUND THEN
    PERFORM set_config('request.jwt.claim.sub',probe_owner::text,true);
    result := public.fn_cashier_recipient_wallet_balances(probe_club,ARRAY[]::uuid[]);
    IF result IS DISTINCT FROM '[]'::jsonb THEN
      RAISE EXCEPTION 'Recipient balance lookup returned a wallet outside the requested set';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
