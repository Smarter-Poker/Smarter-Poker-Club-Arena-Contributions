DO $cases$
DECLARE x fixture.scenarios; s text; w text; options jsonb; receipt jsonb; replay jsonb; op uuid; un uuid; remaining numeric; full_case fixture.scenarios; third uuid:=gen_random_uuid(); n int;
BEGIN
 FOREACH s IN ARRAY ARRAY['union','club','agent'] LOOP
  FOREACH w IN ARRAY ARRAY['player_wallet','agent_wallet'] LOOP
   x:=fixture.new_grant('owner-'||s||w,s,w);
   un:=CASE WHEN s='union' THEN x.union_id END;
   PERFORM set_config('request.jwt.claim.sub',x.owner_id::text,true);
   PERFORM set_config('request.jwt.claim.role','authenticated',true);
   options:=public.fn_owner_promo_principal_options(x.club_id,x.player_id,w,un);
   IF jsonb_array_length(options)<>1 OR options->0->>'grant_id' IS DISTINCT FROM x.grant_id::text OR (options->0->>'available_amount')::numeric IS DISTINCT FROM 25 OR options->0->>'destination_id' IS DISTINCT FROM x.funder_id::text THEN RAISE EXCEPTION 'Picker lacks eligible original grant % %',x.case_name,options;END IF;
   op:=gen_random_uuid();
   receipt:=public.fn_owner_return_promo_principal(x.club_id,x.player_id,w,x.grant_id,5,op,un,'Fixture owner return');
   IF receipt->>'success' IS DISTINCT FROM 'true' OR (receipt->>'collected_amount')::numeric IS DISTINCT FROM 5 THEN RAISE EXCEPTION 'Partial owner return %',receipt;END IF;
   replay:=public.fn_owner_return_promo_principal(x.club_id,x.player_id,w,x.grant_id,5,op,un,'Fixture owner return');
   IF replay->>'replayed' IS DISTINCT FROM 'true' OR (replay->>'collected_amount')::numeric IS DISTINCT FROM 5 THEN RAISE EXCEPTION 'Bad exact replay %',replay;END IF;
   PERFORM fixture.assert_balance(x,5,1);
   receipt:=public.fn_owner_return_promo_principal(x.club_id,x.player_id,w,x.grant_id,7,op,un,'Fixture owner return');
   IF receipt->>'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Accepted mutated retry';END IF;
   PERFORM set_config('request.jwt.claim.sub',third::text,true);
   IF public.fn_owner_promo_principal_options(x.club_id,x.player_id,w,un)<>'[]'::jsonb THEN RAISE EXCEPTION 'Picker discloses grant to non-owner';END IF;
   receipt:=public.fn_owner_return_promo_principal(x.club_id,x.player_id,w,x.grant_id,1,gen_random_uuid(),un,'Foreign');
   IF receipt->>'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Foreign owner admitted';END IF;
   PERFORM set_config('request.jwt.claim.sub',x.owner_id::text,true);
   receipt:=public.fn_owner_return_promo_principal(x.club_id,x.player_id,w,x.grant_id,21,gen_random_uuid(),un,'Excess');
   IF receipt->>'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Outstanding grant exceeded';END IF;
   receipt:=public.fn_owner_return_promo_principal(x.club_id,x.player_id,w,x.grant_id,20,gen_random_uuid(),un,'Remainder');
   IF receipt->>'success' IS DISTINCT FROM 'true' OR (receipt->>'collected_amount')::numeric IS DISTINCT FROM 20 THEN RAISE EXCEPTION 'Remainder %',receipt;END IF;
   PERFORM fixture.assert_balance(x,25,2);
  END LOOP;
 END LOOP;
 full_case:=fixture.new_grant('owner-union-full','union','player_wallet');
 PERFORM set_config('request.jwt.claim.sub',full_case.owner_id::text,true);
 receipt:=public.fn_owner_return_promo_principal(full_case.club_id,full_case.player_id,'player_wallet',full_case.grant_id,25,gen_random_uuid(),full_case.union_id,'Full');
 IF (receipt->>'collected_amount')::numeric IS DISTINCT FROM 25 THEN RAISE EXCEPTION 'Full owner return %',receipt;END IF;
 PERFORM fixture.assert_balance(full_case,25,1);
END $cases$;
DO $worker$
DECLARE x fixture.scenarios; request_id uuid:=gen_random_uuid(); receipt jsonb; worker_seen int;
BEGIN
 x:=fixture.new_grant('pending-live-seat','union','player_wallet');
 -- Synthetic play commits 20 of this grant to a live table. The player keeps 7 of unrelated cash.
 PERFORM set_config('session_replication_role','replica',true);
 UPDATE public.ca_promo_principal_custody SET amount=5 WHERE grant_id=x.grant_id AND kind=x.holder_wallet;
 INSERT INTO public.ca_promo_principal_custody(grant_id,kind,entity_id,amount) VALUES(x.grant_id,'table_stack',gen_random_uuid(),20);
 UPDATE public.club_members SET chip_balance=12 WHERE club_id=x.club_id AND user_id=x.player_id;
 PERFORM set_config('session_replication_role','origin',true);
 PERFORM set_config('request.jwt.claim.sub',x.owner_id::text,true);
 receipt:=public.fn_owner_return_promo_principal(x.club_id,x.player_id,x.holder_wallet,x.grant_id,25,request_id,x.union_id,'Any amount');
 IF (receipt->>'collected_amount')::numeric IS DISTINCT FROM 5 OR (receipt->>'outstanding_amount')::numeric IS DISTINCT FROM 20 OR (SELECT chip_balance FROM public.club_members WHERE club_id=x.club_id AND user_id=x.player_id)<>7 OR (SELECT amount FROM public.ca_promo_principal_custody WHERE grant_id=x.grant_id AND kind='table_stack')<>20 THEN RAISE EXCEPTION 'Seized a live position or unrelated chips: %',receipt;END IF;
 -- The original game returns this same tagged principal, distinct from a new deposit.
 PERFORM set_config('session_replication_role','replica',true);
 UPDATE public.ca_promo_principal_custody SET amount=CASE WHEN kind='table_stack' THEN 0 ELSE 20 END WHERE grant_id=x.grant_id;
 UPDATE public.club_members SET chip_balance=27 WHERE club_id=x.club_id AND user_id=x.player_id;
 PERFORM set_config('session_replication_role','origin',true);
 UPDATE smarter_private.owner_wallet_claims SET next_attempt=clock_timestamp()-interval '1 second' WHERE op_id=request_id;
 PERFORM set_config('request.jwt.claim.sub','',true);PERFORM set_config('request.jwt.claim.role','service_role',true);
 worker_seen:=smarter_private.settle_due_owner_wallet_claims(20);
 IF worker_seen<1 THEN RAISE EXCEPTION 'Worker did not revisit the instruction';END IF;
 PERFORM fixture.assert_balance(x,25,2);
 IF (SELECT collected FROM smarter_private.owner_wallet_claims WHERE op_id=request_id) IS DISTINCT FROM 25 THEN RAISE EXCEPTION 'Original pending obligation was not settled';END IF;
END $worker$;
DO $issuer_scope$
DECLARE x fixture.scenarios; s text; mode text; req uuid; receipt jsonb; opts jsonb; acting_owner uuid; union_owner uuid; scope uuid; outside_club uuid:=gen_random_uuid(); outside_owner uuid:=gen_random_uuid(); outside_union uuid:=gen_random_uuid(); posted_by uuid; recorded_actor uuid;
BEGIN
 FOREACH mode IN ARRAY ARRAY['club_owner_of_agent','union_owner_of_agent','union_owner_of_club','club_owner_of_union'] LOOP
  s:=CASE mode WHEN 'union_owner_of_club' THEN 'club' WHEN 'club_owner_of_union' THEN 'union' ELSE 'other_agent' END;
  x:=fixture.new_grant(mode,s,'player_wallet');req:=gen_random_uuid();union_owner:=gen_random_uuid();
  UPDATE public.unions SET owner_id=union_owner WHERE id=x.union_id;
  INSERT INTO public.profiles(id,display_name) VALUES(union_owner,'Different Union Owner');
  acting_owner:=CASE WHEN mode LIKE 'union_owner%' THEN union_owner ELSE x.owner_id END;
  scope:=CASE WHEN mode LIKE 'union_owner%' THEN x.union_id END;
  PERFORM set_config('request.jwt.claim.sub',acting_owner::text,true);
  opts:=public.fn_owner_promo_principal_options(x.club_id,x.player_id,x.holder_wallet,scope);
  IF jsonb_array_length(opts)<>1 OR opts->0->>'grant_id' IS DISTINCT FROM x.grant_id::text OR opts->0->>'destination_id' IS DISTINCT FROM x.funder_id::text THEN RAISE EXCEPTION 'Authorized owner cannot see correct issuer in %: %',mode,opts;END IF;
  IF public.fn_owner_promo_principal_options(outside_club,x.player_id,x.holder_wallet,scope)<>'[]'::jsonb OR public.fn_owner_promo_principal_options(x.club_id,x.player_id,x.holder_wallet,outside_union)<>'[]'::jsonb THEN RAISE EXCEPTION 'Different club/union leaked grant in %',mode;END IF;
  receipt:=public.fn_owner_return_promo_principal(outside_club,x.player_id,x.holder_wallet,x.grant_id,1,gen_random_uuid(),scope,'Wrong club');
  IF receipt->>'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Wrong club accepted';END IF;
  receipt:=public.fn_owner_return_promo_principal(x.club_id,x.player_id,x.holder_wallet,x.grant_id,1,gen_random_uuid(),outside_union,'Wrong union');
  IF receipt->>'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Wrong union accepted';END IF;
  PERFORM set_config('request.jwt.claim.sub',CASE WHEN s='other_agent' THEN x.funder_id ELSE x.player_id END::text,true);
  IF public.fn_owner_promo_principal_options(x.club_id,x.player_id,x.holder_wallet,scope)<>'[]'::jsonb THEN RAISE EXCEPTION 'Ordinary agent can see owner return';END IF;
  receipt:=public.fn_owner_return_promo_principal(x.club_id,x.player_id,x.holder_wallet,x.grant_id,1,gen_random_uuid(),scope,'Ordinary agent');
  IF receipt->>'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'Ordinary agent can act as owner';END IF;
  PERFORM set_config('request.jwt.claim.sub',acting_owner::text,true);
  receipt:=public.fn_owner_return_promo_principal(x.club_id,x.player_id,x.holder_wallet,x.grant_id,5,req,scope,'Return 5 from original grant');
  IF receipt->>'success' IS DISTINCT FROM 'true' OR (receipt->>'collected_amount')::numeric IS DISTINCT FROM 5 THEN RAISE EXCEPTION 'Authorized owner cannot return 5 in %: %',mode,receipt;END IF;
  PERFORM fixture.assert_balance(x,5,1);
  IF s='other_agent' AND (SELECT promo_wallet_balance FROM public.agents WHERE club_id=x.club_id AND user_id=x.owner_id) IS DISTINCT FROM 400 THEN RAISE EXCEPTION 'Different agent return went to owner wallet in %',mode;END IF;
  SELECT l.performed_by INTO posted_by FROM public.chip_ledger l JOIN public.ca_promo_principal_return_receipts r ON r.ledger_id=l.id WHERE r.grant_id=x.grant_id;
  SELECT c.actor_id INTO recorded_actor FROM smarter_private.owner_wallet_claims c WHERE c.op_id=req AND c.holder_id=x.player_id AND c.promo_grant_id=x.grant_id;
  IF posted_by IS DISTINCT FROM acting_owner OR recorded_actor IS DISTINCT FROM acting_owner OR NOT EXISTS(SELECT FROM public.cashier_rpc_operation_intents i WHERE i.operation_id=req AND i.actor_user_id=acting_owner AND i.operation_intent->>'destination_id'=x.funder_id::text) THEN RAISE EXCEPTION 'Journal/owner claim/intent disagree about original fund or actor in %',mode;END IF;
 END LOOP;
END $issuer_scope$;
DO $earned_out$
DECLARE x fixture.scenarios; req uuid:=gen_random_uuid(); hand uuid:=gen_random_uuid(); receipt jsonb; at_fee timestamptz; actor uuid;
BEGIN
 x:=fixture.new_grant('earned-while-at-a-table','union','player_wallet');
 PERFORM set_config('session_replication_role','replica',true);
 UPDATE public.ca_promo_principal_custody SET amount=0 WHERE grant_id=x.grant_id AND kind=x.holder_wallet;
 INSERT INTO public.ca_promo_principal_custody(grant_id,kind,entity_id,amount) VALUES(x.grant_id,'table_stack',gen_random_uuid(),25);
 UPDATE public.club_members SET chip_balance=7 WHERE club_id=x.club_id AND user_id=x.player_id;
 PERFORM set_config('session_replication_role','origin',true);
 PERFORM set_config('request.jwt.claim.sub',x.owner_id::text,true);
 receipt:=public.fn_owner_return_promo_principal(x.club_id,x.player_id,'player_wallet',x.grant_id,25,req,x.union_id,'All held at table');
 IF (receipt->>'collected_amount')::numeric IS DISTINCT FROM 0 OR (receipt->>'outstanding_amount')::numeric IS DISTINCT FROM 25 THEN RAISE EXCEPTION 'Empty custody created a debit: %',receipt;END IF;
 at_fee:=clock_timestamp();
 INSERT INTO public.ca_promo_cash_hand_clocks(hand_id,table_id,hand_number,accepted_at) VALUES(hand,gen_random_uuid(),1,at_fee);
 INSERT INTO public.rake_attributions(hand_id,player_id,club_id,rake_amount,created_at) VALUES(hand,x.player_id,x.club_id,50,at_fee);
 IF (SELECT state FROM public.fn_ca_promo_play_through_state(x.club_id,x.player_id) WHERE grant_id=x.grant_id) IS DISTINCT FROM 'met_pending' THEN RAISE EXCEPTION 'Actual fee state did not recognize the player earning release';END IF;
 UPDATE smarter_private.owner_wallet_claims SET next_attempt=clock_timestamp()-interval '1 second' WHERE op_id=req;
 PERFORM set_config('request.jwt.claim.sub','',true);
 PERFORM smarter_private.settle_due_owner_wallet_claims(20);
 SELECT i.receipt INTO receipt FROM public.cashier_rpc_operation_intents i WHERE i.operation_id=req;
 IF receipt->>'status' IS DISTINCT FROM 'unrecoverable' OR (receipt->>'unrecoverable_amount')::numeric IS DISTINCT FROM 25 OR (SELECT chip_balance FROM public.club_members WHERE club_id=x.club_id AND user_id=x.player_id)<>7 OR (SELECT promo_wallet FROM public.union_wallets WHERE union_id=x.union_id)<>75 OR EXISTS(SELECT 1 FROM public.ca_promo_principal_return_receipts WHERE grant_id=x.grant_id) THEN RAISE EXCEPTION 'Unlocked funds were treated as issuer-owned: %',receipt;END IF;
END $earned_out$;
DO $permissions$
DECLARE x fixture.scenarios; r jsonb; opts jsonb; p text;
BEGIN
 FOREACH p IN ARRAY ARRAY['public.fn_owner_return_promo_principal(uuid,uuid,text,uuid,numeric,uuid,uuid,text)','public.fn_owner_promo_principal_options(uuid,uuid,text,uuid)'] LOOP
  IF NOT has_function_privilege('authenticated',p,'EXECUTE') OR has_function_privilege('anon',p,'EXECUTE') THEN RAISE EXCEPTION 'Unexpected access to the owner-facing function %',p; END IF;
 END LOOP;
 IF has_function_privilege('authenticated','smarter_private.collect_owner_promo_principal(uuid)','EXECUTE') THEN RAISE EXCEPTION 'Browser can call private settlement directly'; END IF;
 x:=fixture.new_grant('real-authenticated-grant','union','player_wallet');
 PERFORM set_config('request.jwt.claim.sub',x.owner_id::text,true);
 SET LOCAL ROLE authenticated;
 opts:=public.fn_owner_promo_principal_options(x.club_id,x.player_id,x.holder_wallet,x.union_id);
 r:=public.fn_owner_return_promo_principal(x.club_id,x.player_id,x.holder_wallet,x.grant_id,5,gen_random_uuid(),x.union_id,'Authenticated owner');
 RESET ROLE;
 IF jsonb_array_length(opts)<>1 OR (r->>'collected_amount')::numeric IS DISTINCT FROM 5 THEN RAISE EXCEPTION 'Public authenticated-role call refused: %',r;END IF;
 PERFORM fixture.assert_balance(x,5,1);
END $permissions$;
