-- Run on a migrated, disposable owner_wallet_test database with the same
-- three synthetic UUID settings as owner-wallet-claims-qualification.sql.
BEGIN;
SET LOCAL statement_timeout='15s';
DO $qualification$
DECLARE
    club uuid:=current_setting('owner_wallet_test.club_id')::uuid;
    owner_user uuid:=current_setting('owner_wallet_test.owner_id')::uuid;
    holder uuid:=current_setting('owner_wallet_test.holder_id')::uuid;
    claim_id uuid:=gen_random_uuid();
    claim jsonb;
    initial_bank numeric;
    result jsonb;
    refused boolean;
BEGIN
    IF current_database()!~'^owner_wallet_test($|_)' OR EXISTS(SELECT FROM smarter_private.owner_wallet_claims)
       OR NOT EXISTS(SELECT FROM public.clubs WHERE id=club AND owner_id=owner_user AND asset='chips')
       OR NOT EXISTS(SELECT FROM public.club_members WHERE club_id=club AND user_id=holder AND chip_balance=50)
       OR public.fn_ca_promo_restricted_at(club,holder,'player_wallet',holder) IS DISTINCT FROM 0
       OR owner_user=holder THEN
        RAISE EXCEPTION 'Use a fresh disposable database and synthetic fixtures with 50 unrestricted chips';
    END IF;
    SELECT chip_treasury INTO STRICT initial_bank FROM public.clubs WHERE id=club;
    PERFORM set_config('request.jwt.claim.sub',owner_user::text,true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'role','authenticated')::text,true);
    claim:=public.fn_owner_wallet_claim_back(club,holder,80,'player_wallet','club_bank','Reservation test',claim_id);
    IF (claim->>'outstanding_amount')::numeric IS DISTINCT FROM 30 THEN RAISE EXCEPTION 'Missing initial claim: %',claim; END IF;
    result:=public.fn_club_bank_send(club,holder,45,'player_wallet','Test incoming credit',gen_random_uuid());
    IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Funding failed: %',result;END IF;

    PERFORM set_config('request.jwt.claim.sub',holder::text,true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',holder,'role','authenticated')::text,true);
    -- With 45 available and 30 owed, a transfer of 16 must not leave the wallet.
    refused:=false;
    BEGIN
        result:=public.fn_transfer_chips(club,holder,owner_user,16,'Fixture outgoing transfer');
    EXCEPTION WHEN check_violation THEN
        IF SQLERRM<>'Chips reserved for an outstanding owner claim' THEN RAISE; END IF;
        refused:=true;
    END;
    IF NOT refused THEN RAISE EXCEPTION 'Outstanding claim failed to reserve a new credit'; END IF;
    IF NOT EXISTS(SELECT FROM public.club_members WHERE club_id=club AND user_id=holder AND chip_balance=45) THEN
        RAISE EXCEPTION 'Refused transfer changed wallet';
    END IF;

    -- Exercise the generic engine debit with an explicit category. A caller
    -- may delegate its journal instead of setting the table-buy-in context.
    PERFORM set_config('app.ledger_club_id',club::text,true);
    PERFORM set_config('app.ledger_category','',true);
    PERFORM set_config('app.ledger_counterparty','table_stack',true);
    refused:=false;
    BEGIN
        PERFORM public.atomic_deduct_wallet_and_log(holder,16,'buyin','Fixture buy-in',NULL,NULL,gen_random_uuid());
    EXCEPTION WHEN check_violation THEN
        IF SQLERRM<>'Chips reserved for an outstanding owner claim' THEN RAISE; END IF;
        refused:=true;
    END;
    IF NOT refused THEN RAISE EXCEPTION 'Generic debit spent reserved chips'; END IF;

    -- Cancellation releases the outstanding reservation without charging
    -- another installment. A new ordinary transfer then succeeds.
    PERFORM set_config('request.jwt.claim.sub',owner_user::text,true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'role','authenticated')::text,true);
    result:=public.fn_cancel_owner_wallet_claim(claim_id);
    IF (result->>'cancelled_amount')::numeric IS DISTINCT FROM 30 THEN RAISE EXCEPTION 'Cancellation failed'; END IF;
    PERFORM set_config('request.jwt.claim.sub',holder::text,true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',holder,'role','authenticated')::text,true);
    result:=public.fn_transfer_chips(club,holder,owner_user,16,'Fixture outgoing transfer');
    IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Cancelled reservation still blocks transfers: %',result;END IF;
    IF NOT EXISTS(SELECT FROM public.club_members WHERE club_id=club AND user_id=holder AND chip_balance=29)
       OR NOT EXISTS(SELECT FROM public.clubs WHERE id=club AND chip_treasury=initial_bank+5) THEN
        RAISE EXCEPTION 'Spend or owner collection posted an incorrect balance';
    END IF;
END
$qualification$;
DO $wallet_types$
DECLARE
    club uuid:=current_setting('owner_wallet_test.club_id')::uuid;
    owner_user uuid:=current_setting('owner_wallet_test.owner_id')::uuid;
    holder uuid:=current_setting('owner_wallet_test.holder_id')::uuid;
    wallet text;
    receipt jsonb;
    is_refused boolean;
BEGIN
    -- Each trigger receives a different NEW/OLD row type. Exercise both agent
    -- columns and the club member's separate promotional column with real
    -- outstanding claim receipts, in addition to the player wallet above.
    INSERT INTO public.agents(club_id,user_id,agent_wallet_balance,promo_wallet_balance)
      VALUES(club,holder,0,0);
    PERFORM set_config('request.jwt.claim.sub',owner_user::text,true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'role','authenticated')::text,true);
    FOREACH wallet IN ARRAY ARRAY['member_promo_wallet','agent_wallet','promo_wallet'] LOOP
        receipt:=public.fn_owner_wallet_claim_back(club,holder,10,wallet,
          CASE WHEN wallet='agent_wallet' THEN 'club_bank' ELSE 'club_promo_wallet' END,
          'Typed reservation fixture',gen_random_uuid());
        IF (receipt->>'outstanding_amount')::numeric IS DISTINCT FROM 10 THEN
            RAISE EXCEPTION 'Missing % reservation: %',wallet,receipt;
        END IF;
    END LOOP;
    UPDATE public.club_members SET promo_balance=12 WHERE club_id=club AND user_id=holder;
    UPDATE public.agents SET agent_wallet_balance=12,promo_wallet_balance=12 WHERE club_id=club AND user_id=holder;
    PERFORM set_config('app.ledger_category','promo_send',true);
    PERFORM set_config('app.ledger_counterparty','promo_wallet',true);
    UPDATE public.club_members SET promo_balance=10 WHERE club_id=club AND user_id=holder;
    UPDATE public.agents SET agent_wallet_balance=10,promo_wallet_balance=10 WHERE club_id=club AND user_id=holder;
    FOREACH wallet IN ARRAY ARRAY['member_promo_wallet','agent_wallet','promo_wallet'] LOOP
        is_refused:=false;
        BEGIN
            CASE wallet
              WHEN 'member_promo_wallet' THEN UPDATE public.club_members SET promo_balance=9 WHERE club_id=club AND user_id=holder;
              WHEN 'agent_wallet' THEN UPDATE public.agents SET agent_wallet_balance=9 WHERE club_id=club AND user_id=holder;
              WHEN 'promo_wallet' THEN UPDATE public.agents SET promo_wallet_balance=9 WHERE club_id=club AND user_id=holder;
            END CASE;
        EXCEPTION WHEN check_violation THEN
            IF SQLERRM<>'Chips reserved for an outstanding owner claim' THEN RAISE; END IF;
            is_refused:=true;
        END;
        IF NOT is_refused THEN RAISE EXCEPTION 'Unprotected wallet: %',wallet; END IF;
    END LOOP;
    IF NOT EXISTS(SELECT FROM public.club_members WHERE club_id=club AND user_id=holder AND promo_balance=10)
       OR NOT EXISTS(SELECT FROM public.agents WHERE club_id=club AND user_id=holder AND agent_wallet_balance=10 AND promo_wallet_balance=10)
       THEN RAISE EXCEPTION 'Declined debit changed a reserved wallet'; END IF;
END
$wallet_types$;
ROLLBACK;
