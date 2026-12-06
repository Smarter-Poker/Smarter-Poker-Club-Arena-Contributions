DO $cases$
DECLARE x fixture.scenarios; s text; w text; accepted numeric;ref text;full_case fixture.scenarios;
BEGIN
 FOREACH s IN ARRAY ARRAY['union','club','agent'] LOOP
  FOREACH w IN ARRAY ARRAY['player_wallet','agent_wallet'] LOOP
   x:=fixture.new_grant(s||w,s,w);
   PERFORM set_config('request.jwt.claim.sub',x.owner_id::text,true);
   IF (SELECT state FROM public.fn_ca_promo_play_through_state(x.club_id,x.player_id) WHERE grant_id=x.grant_id) IS DISTINCT FROM 'locked' THEN RAISE EXCEPTION 'Genuine live fee state is not locked';END IF;
   ref:=gen_random_uuid()::text;
   accepted:=public.fn_ca_promo_return_principal(x.grant_id,w,'returned',5,ref);
   IF accepted IS DISTINCT FROM 5 THEN RAISE EXCEPTION 'Partial %',accepted;END IF;
   accepted:=public.fn_ca_promo_return_principal(x.grant_id,w,'returned',5,ref);
   IF accepted IS DISTINCT FROM 5 THEN RAISE EXCEPTION 'Replay %',accepted;END IF;
   PERFORM fixture.assert_balance(x,5,1);
   BEGIN PERFORM public.fn_ca_promo_return_principal(x.grant_id,w,'returned',7,ref);RAISE EXCEPTION USING ERRCODE='ZZ001';EXCEPTION WHEN invalid_parameter_value THEN NULL;END;
   accepted:=public.fn_ca_promo_return_principal(x.grant_id,w,'returned',20,gen_random_uuid()::text);
   IF accepted IS DISTINCT FROM 20 THEN RAISE EXCEPTION 'Remainder';END IF;
   PERFORM fixture.assert_balance(x,25,2);
  END LOOP;
 END LOOP;
 full_case:=fixture.new_grant('one-union-principal-25','union','player_wallet');
 accepted:=public.fn_ca_promo_return_principal(full_case.grant_id,'player_wallet','returned',25,gen_random_uuid()::text);
 IF accepted IS DISTINCT FROM 25 THEN RAISE EXCEPTION 'Full grant';END IF;
 PERFORM fixture.assert_balance(full_case,25,1);
END $cases$;
