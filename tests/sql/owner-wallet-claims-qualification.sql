-- Run in a migrated disposable database, with one synthetic club owner whose player
-- wallet is empty and one player with an Arena profile and 50 unrestricted chips. Supply their UUIDs
-- as session settings owner_wallet_test.club_id, .owner_id and .holder_id.
-- A fresh claim queue prevents this qualification from processing other work.
BEGIN;
SET LOCAL statement_timeout = '15s';

DO $test$
DECLARE
    club uuid := current_setting('owner_wallet_test.club_id')::uuid;
    owner_user uuid := current_setting('owner_wallet_test.owner_id')::uuid;
    holder uuid := current_setting('owner_wallet_test.holder_id')::uuid;
    partial_op uuid := gen_random_uuid();
    later_op uuid := gen_random_uuid();
    own_op uuid := gen_random_uuid();
    own_start numeric;
    player_alias text := 'Alias' || left(holder::text,8);
    private_label text := 'Private' || left(holder::text,8);
    result jsonb;
    holder_balance numeric;
    old_bank numeric;
    new_bank numeric;
    operations integer;
    movements integer;
BEGIN
    IF current_database() !~ '^owner_wallet_test($|_)'
       OR EXISTS (SELECT FROM smarter_private.owner_wallet_claims)
       OR NOT EXISTS (SELECT FROM public.clubs WHERE id=club AND owner_id=owner_user AND asset='chips')
       OR owner_user=holder THEN
        RAISE EXCEPTION 'Use a fresh owner_wallet_test database and synthetic member fixtures';
    END IF;
    SELECT chip_balance INTO STRICT holder_balance FROM public.club_members
     WHERE club_id=club AND user_id=holder;
    SELECT chip_treasury INTO STRICT old_bank FROM public.clubs WHERE id=club;
    IF holder_balance IS DISTINCT FROM 50 OR public.fn_ca_promo_restricted_at(club,holder,'player_wallet',holder) IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'Fixture requires a 50-chip unrestricted player balance';
    END IF;

    PERFORM set_config('request.jwt.claim.sub',holder::text,true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',holder,'role','authenticated')::text,true);
    result := public.fn_owner_wallet_claim_back(club,holder,90,'player_wallet','club_bank','Partial test',partial_op);
    IF result->>'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Non-owner accepted: %', result; END IF;

    PERFORM set_config('request.jwt.claim.sub',owner_user::text,true);
    PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'role','authenticated')::text,true);
    UPDATE public.profiles SET alias=player_alias,display_name=private_label WHERE id=holder;
    IF NOT FOUND THEN RAISE EXCEPTION 'The synthetic holder requires an Arena profile'; END IF;
    result := public.fn_owner_claim_wallet_search(club,player_alias);
    IF NOT (result @> jsonb_build_array(jsonb_build_object('user_id',holder,'alias',player_alias,'display_name',player_alias)))
       OR public.fn_owner_claim_wallet_search(club,private_label) IS DISTINCT FROM '[]'::jsonb THEN
        RAISE EXCEPTION 'Owner wallet directory exposed or searched a private profile name';
    END IF;
    result := public.fn_owner_wallet_claim_back(club,holder,90,'player_wallet','club_bank','Partial test',partial_op);
    IF result->>'status' IS DISTINCT FROM 'partially_collected'
       OR (result->>'collected_amount')::numeric IS DISTINCT FROM 50
       OR (result->>'outstanding_amount')::numeric IS DISTINCT FROM 40 THEN
        RAISE EXCEPTION 'Wrong initial installment: %', result;
    END IF;
    result := public.fn_owner_wallet_claim_back(club,holder,90,'player_wallet','club_bank','Partial test',partial_op);
    IF result->>'replayed' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Retry did not replay'; END IF;
    result := public.fn_owner_wallet_claim_back(club,holder,91,'player_wallet','club_bank','Partial test',partial_op);
    IF result->>'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Conflicting key accepted'; END IF;

    result := public.fn_owner_wallet_claim_back(club,holder,10,'player_wallet','club_bank','Later test',later_op);
    IF result->>'status' IS DISTINCT FROM 'queued' OR (result->>'amount')::numeric IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'Empty wallet did not queue: %',result;
    END IF;
    -- This test recycles chips the fixture just collected. The transfer is
    -- part of this transaction, as are the following worker passes.
    result := public.fn_club_bank_send(club,holder,45,'player_wallet','Fixture funding',gen_random_uuid());
    IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Fixture funding failed: %',result; END IF;
    UPDATE smarter_private.owner_wallet_claims SET next_attempt='-infinity' WHERE op_id IN (partial_op,later_op);
    PERFORM smarter_private.settle_due_owner_wallet_claims(2);
    SELECT receipt INTO STRICT result FROM public.cashier_rpc_operation_intents WHERE operation_id=partial_op;
    IF result->>'status' IS DISTINCT FROM 'collected' OR (result->>'amount')::numeric IS DISTINCT FROM 90 THEN
        RAISE EXCEPTION 'Older claim was not funded first: %',result;
    END IF;
    SELECT receipt INTO STRICT result FROM public.cashier_rpc_operation_intents WHERE operation_id=later_op;
    IF (result->>'amount')::numeric IS DISTINCT FROM 5 OR (result->>'outstanding_amount')::numeric IS DISTINCT FROM 5 THEN
        RAISE EXCEPTION 'Remainder was not assigned to next claim: %',result;
    END IF;

    SELECT count(*) INTO operations FROM smarter_private.owner_wallet_claim_installments WHERE claim_op IN (partial_op,later_op);
    SELECT count(*) INTO movements
      FROM smarter_private.owner_wallet_claim_installments x
      JOIN public.chip_transactions t ON t.id=x.transaction_id AND t.club_id=club AND t.from_user_id=holder AND t.amount=x.amount
      JOIN public.chip_ledger l ON l.club_id=club AND l.from_entity_id=holder AND l.to_entity_id=club AND l.amount=x.amount
       AND l.idempotency_key='club_wallet_claim:'||x.installment_op::text
     WHERE x.claim_op IN (partial_op,later_op);
    SELECT chip_treasury INTO STRICT new_bank FROM public.clubs WHERE id=club;
    IF operations<>3 OR movements<>3 OR new_bank IS DISTINCT FROM old_bank+50 THEN
        RAISE EXCEPTION 'Ledger, transactions and balances diverged';
    END IF;

    -- A diagnostic receipt must never replace the missing original
    -- instruction. Repeat the worker to catch an accidental second-pass debit.
    BEGIN
        UPDATE public.cashier_rpc_operation_intents SET receipt=NULL WHERE operation_id=later_op;
        result := public.fn_club_bank_send(club,holder,5,'player_wallet','Retry fixture',gen_random_uuid());
        IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Retry fixture funding failed'; END IF;
        FOR attempt IN 1..2 LOOP
            UPDATE smarter_private.owner_wallet_claims SET next_attempt='-infinity' WHERE op_id=later_op;
            PERFORM smarter_private.settle_due_owner_wallet_claims(1);
            SELECT chip_balance INTO STRICT holder_balance FROM public.club_members
             WHERE club_id=club AND user_id=holder;
            IF holder_balance IS DISTINCT FROM 5 OR EXISTS (
                SELECT FROM public.cashier_rpc_operation_intents WHERE operation_id=later_op AND receipt IS NOT NULL
            ) THEN RAISE EXCEPTION 'Worker reconstructed missing authority or moved chips'; END IF;
        END LOOP;
        RAISE SQLSTATE 'ZX501';
    EXCEPTION WHEN SQLSTATE 'ZX501' THEN
        NULL; -- Restore the original valid instruction for cancellation below.
    END;
    result := public.fn_cancel_owner_wallet_claim(later_op);
    IF result->>'status' IS DISTINCT FROM 'cancelled' OR (result->>'cancelled_amount')::numeric IS DISTINCT FROM 5 THEN
        RAISE EXCEPTION 'Incorrect cancellation: %',result;
    END IF;
    SELECT chip_balance INTO STRICT own_start FROM public.club_members WHERE club_id=club AND user_id=owner_user;
    IF own_start IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'Fixture requires an empty owner player wallet'; END IF;
    result := public.fn_owner_wallet_claim_back(club,owner_user,20,'player_wallet','player_wallet','Same wallet test',gen_random_uuid());
    IF result->>'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Owner self-transfer accepted the same wallet'; END IF;
    result := public.fn_club_bank_send(club,owner_user,5,'player_wallet','Owner fixture funding',gen_random_uuid());
    IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Owner fixture funding failed: %',result; END IF;
    result := public.fn_owner_wallet_claim_back(club,owner_user,20,'player_wallet','club_bank','Owner self-claim test',own_op);
    IF result->>'status' IS DISTINCT FROM 'partially_collected' OR (result->>'collected_amount')::numeric IS DISTINCT FROM 5
       OR (result->>'outstanding_amount')::numeric IS DISTINCT FROM 15 OR NOT EXISTS (
        SELECT FROM smarter_private.owner_wallet_claim_installments i
         JOIN public.chip_ledger l ON l.idempotency_key='club_wallet_claim:'||i.installment_op::text
         JOIN public.chip_transactions t ON t.id=i.transaction_id
        WHERE i.claim_op=own_op AND i.amount=5 AND l.amount=5 AND t.amount=5 AND t.from_user_id=owner_user
          AND l.from_type='player_wallet' AND l.from_entity_id=owner_user AND l.to_type='club_treasury' AND l.to_entity_id=club
    ) THEN RAISE EXCEPTION 'Owner claim did not account for the separate source and destination: %',result; END IF;
    IF has_function_privilege('authenticated','smarter_private.settle_due_owner_wallet_claims(integer)','execute') THEN
        RAISE EXCEPTION 'Browser role can run the private worker';
    END IF;
END
$test$;
ROLLBACK;
