-- @install-window: daily-maintenance
-- @locks: public.agents, public.club_members
BEGIN;
SET LOCAL lock_timeout = '1s';

-- A new expenditure from a member wallet must leave outstanding owner claims
-- payable. No balance, receipt or journal is written by this guard.
CREATE FUNCTION smarter_private.check_owner_claim_spend(
  p_club uuid, p_holder uuid, p_source text, p_before numeric, p_after numeric, p_committed_at timestamptz DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
DECLARE
    owed numeric;
    restricted numeric := 0;
    reserved numeric;
BEGIN
    -- The source wallet row is already locked by its writer. Read claim
    -- receipts without taking queue or club locks in the reverse order.
    SELECT sum(c.requested-c.collected) INTO owed
      FROM smarter_private.owner_wallet_claims c
      JOIN public.cashier_rpc_operation_intents i ON i.operation_id=c.op_id
     WHERE c.club_id=p_club AND c.holder_id=p_holder AND c.source_wallet=p_source
       AND c.cancelled_at IS NULL AND c.collected<c.requested
       AND (p_committed_at IS NULL OR c.opened_at<=p_committed_at)
       AND i.action='owner_wallet_claim' AND i.actor_user_id=c.actor_id AND i.club_id=c.club_id
       AND i.operation_intent @> jsonb_build_object('actor',c.actor_id,'club',c.club_id,'source_user',c.holder_id,
              'action','owner_wallet_claim','amount',c.requested,'source',c.source_wallet,
              'destination',c.destination,'union_id',c.union_id)
       AND coalesce(nullif(btrim(i.operation_intent->>'reason'),''),'Owner chip claim')=c.reason
       AND i.receipt->>'success'='true' AND i.receipt->>'op_id'=c.op_id::text
       AND i.receipt->'requested_amount'=to_jsonb(c.requested)
       AND smarter_private.owner_claim_authorized(c.club_id,c.union_id,c.actor_id);
    IF owed IS NULL THEN RETURN; END IF;
    IF p_source IN ('player_wallet','agent_wallet') THEN
        restricted:=public.fn_ca_promo_restricted_at(p_club,p_holder,p_source,p_holder);
        IF restricted IS NULL OR restricted<0 THEN RAISE EXCEPTION 'Unverified existing promo restrictions'; END IF;
    END IF;
    reserved:=least(owed,greatest(0,p_before-restricted));
    -- Pure restricted game credit can still be played normally. Mixed wallets
    -- wait for collection if a new purchase would use reserved free chips.
    IF reserved>0 AND p_after<restricted+reserved THEN
        RAISE EXCEPTION 'Chips reserved for an outstanding owner claim'
            USING ERRCODE='23514';
    END IF;
END
$f$;
REVOKE ALL ON FUNCTION smarter_private.check_owner_claim_spend(uuid,uuid,text,numeric,numeric,timestamptz)
 FROM PUBLIC,anon,authenticated,service_role;
-- The existing generic debit RPC is SECURITY INVOKER and grants EXECUTE only
-- to its owner and service_role. Both need the same private, read-only check.
GRANT EXECUTE ON FUNCTION smarter_private.check_owner_claim_spend(uuid,uuid,text,numeric,numeric,timestamptz) TO service_role;

-- Both relation-specific triggers recognize the same committed ledger context.
-- Existing escrow applications, refunds, prizes and owner collections bypass
-- the reservation check because they are not new voluntary purchases.
CREATE FUNCTION smarter_private.owner_claim_is_voluntary_debit()
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $f$
    SELECT coalesce(
        (category IN ('buyin','rebuy','addon') AND counterparty='table_stack') OR
        (category IN ('tournament_buyin','tournament_rebuy','reentry','rebuy','addon') AND counterparty='prize_liability') OR
        (category IN ('escrow_hold','ticket_issue') AND counterparty='escrow') OR
        (category='transfer' AND counterparty IN ('player_wallet','agent_wallet')
           AND NOT (counterparty='agent_wallet' AND coalesce(current_setting('app.ledger_idempotency_key',true),'') LIKE 'agent-credit-payment:%')) OR
        (category='agent_send' AND counterparty='agent_wallet') OR
        (category='promo_send' AND counterparty='promo_wallet'), false)
    FROM (SELECT current_setting('app.ledger_category',true) AS category,
                 current_setting('app.ledger_counterparty',true) AS counterparty) AS ledger_context
$f$;
REVOKE ALL ON FUNCTION smarter_private.owner_claim_is_voluntary_debit() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION smarter_private.guard_owner_claim_voluntary_member_debit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
BEGIN
    IF smarter_private.owner_claim_is_voluntary_debit() THEN
        IF NEW.chip_balance<OLD.chip_balance THEN
            PERFORM smarter_private.check_owner_claim_spend(OLD.club_id,OLD.user_id,'player_wallet',OLD.chip_balance,NEW.chip_balance);
        END IF;
        IF NEW.promo_balance<OLD.promo_balance THEN
            PERFORM smarter_private.check_owner_claim_spend(OLD.club_id,OLD.user_id,'member_promo_wallet',OLD.promo_balance,NEW.promo_balance);
        END IF;
    END IF;
    RETURN NEW;
END
$f$;
REVOKE ALL ON FUNCTION smarter_private.guard_owner_claim_voluntary_member_debit() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION smarter_private.guard_owner_claim_voluntary_agent_debit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $f$
BEGIN
    IF smarter_private.owner_claim_is_voluntary_debit() THEN
        IF NEW.agent_wallet_balance<OLD.agent_wallet_balance THEN
            PERFORM smarter_private.check_owner_claim_spend(OLD.club_id,OLD.user_id,'agent_wallet',OLD.agent_wallet_balance,NEW.agent_wallet_balance);
        END IF;
        IF NEW.promo_wallet_balance<OLD.promo_wallet_balance THEN
            PERFORM smarter_private.check_owner_claim_spend(OLD.club_id,OLD.user_id,'promo_wallet',OLD.promo_wallet_balance,NEW.promo_wallet_balance);
        END IF;
    END IF;
    RETURN NEW;
END
$f$;
REVOKE ALL ON FUNCTION smarter_private.guard_owner_claim_voluntary_agent_debit() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER zzzzz_owner_claim_new_member_spend BEFORE UPDATE OF chip_balance,promo_balance ON public.club_members
 FOR EACH ROW WHEN (NEW.chip_balance<OLD.chip_balance OR NEW.promo_balance<OLD.promo_balance)
 EXECUTE FUNCTION smarter_private.guard_owner_claim_voluntary_member_debit();
CREATE TRIGGER zzzzz_owner_claim_new_agent_spend BEFORE UPDATE OF agent_wallet_balance,promo_wallet_balance ON public.agents
 FOR EACH ROW WHEN (NEW.agent_wallet_balance<OLD.agent_wallet_balance OR NEW.promo_wallet_balance<OLD.promo_wallet_balance)
 EXECUTE FUNCTION smarter_private.guard_owner_claim_voluntary_agent_debit();
INSERT INTO public.ca_declared_money_triggers(table_name,trigger_name,note) VALUES
  ('club_members','zzzzz_owner_claim_new_member_spend',
   'Refuses a new discretionary member-wallet debit that would spend chips owed to an open owner claim. It never moves chips.'),
  ('agents','zzzzz_owner_claim_new_agent_spend',
   'Refuses a new discretionary agent-wallet debit that would spend chips owed to an open owner claim. It never moves chips.');

-- Some callers, including the Flash Pool, pass the debit category as an
-- argument. The invoice payment path can carry a transfer category but is a
-- prior obligation only if the selected player's actual invoice predates the
-- claim. Leave existing deposit/settlement and global wallet behavior intact.
DO $patch$
DECLARE
    original text:=pg_get_functiondef('public.atomic_deduct_wallet_and_log(uuid,numeric,text,text,uuid,uuid,uuid)'::regprocedure);
    anchor text:=$anchor$    UPDATE public.club_members cm
       SET chip_balance=cm.chip_balance-p_amount,updated_at=now()$anchor$;
    check_spend text:=$check$    IF lower(coalesce(p_category,'')) IN ('buyin','tournament_buyin','tournament_rebuy','rebuy','reentry','addon','transfer','ticket_issue','escrow_hold') THEN
      PERFORM smarter_private.check_owner_claim_spend(v_club_id,p_user_id,'player_wallet',v_balance,v_balance-p_amount);
    ELSIF lower(coalesce(p_category,''))='settlement' AND p_related_entity_id IS NOT NULL
      AND (p_description='Agent Wallet Top-Up: '||p_related_entity_id::text
           OR p_description='Credit Invoice Payment: '||p_related_entity_id::text) THEN
      PERFORM smarter_private.check_owner_claim_spend(v_club_id,p_user_id,'player_wallet',v_balance,v_balance-p_amount,
        (SELECT invoice.created_at FROM public.credit_invoices invoice JOIN public.agents agent ON agent.id=invoice.agent_id
          WHERE invoice.id=p_related_entity_id AND agent.user_id=p_user_id AND agent.club_id=v_club_id
            AND invoice.amount_remaining>=p_amount AND auth.uid()=p_user_id));
    END IF;
$check$;
BEGIN
    IF md5(original)<>'93d5b05aa975345ec37a7ad0662ddfa1' OR cardinality(string_to_array(original,anchor))<>2 THEN
        RAISE EXCEPTION 'Generic debit definition changed';
    END IF;
    EXECUTE replace(original,anchor,check_spend||anchor);
END
$patch$;
-- @probe-for: smarter_private.owner_claim_is_voluntary_debit
DO $probe$
BEGIN
    PERFORM set_config('app.ledger_category','buyin',true);
    PERFORM set_config('app.ledger_counterparty','table_stack',true);
    IF smarter_private.owner_claim_is_voluntary_debit() IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Wallet-funded table entry must respect an open owner claim';
    END IF;
    PERFORM set_config('app.ledger_category','refund',true);
    IF smarter_private.owner_claim_is_voluntary_debit() IS DISTINCT FROM false THEN
        RAISE EXCEPTION 'A refund must not be classified as a voluntary debit';
    END IF;
    RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: smarter_private.check_owner_claim_spend
DO $probe$
BEGIN
    -- A null scope cannot match a claim. Execute the complete authorization
    -- lookup on the installed relations without reading or writing a wallet.
    PERFORM smarter_private.check_owner_claim_spend(NULL,NULL,'player_wallet',1,0,NULL);
    RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.atomic_deduct_wallet_and_log
DO $probe$
BEGIN
    -- The function rejects a missing user before resolving a wallet. The
    -- funded paths are qualified on a disposable database in the SQL tests.
    BEGIN
        PERFORM public.atomic_deduct_wallet_and_log(NULL,0,'buyin','',NULL,NULL,NULL);
        RAISE EXCEPTION 'Generic debit accepted a missing user';
    EXCEPTION WHEN invalid_parameter_value THEN
        IF SQLERRM <> 'wallet debit requires a positive two-decimal amount' THEN RAISE; END IF;
    END;
    RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;
COMMIT;
