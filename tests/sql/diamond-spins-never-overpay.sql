-- Diamond Spins contract 6 / Crash v7: nothing a player can do returns more than
-- it costs. Private fixture only; every money leg rolls back.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL "test.user"='d1000000-0000-4000-8000-000000000005';
SET LOCAL "request.jwt.claims"='{"role":"authenticated"}';
DO $test$
DECLARE
 player constant uuid:='d1000000-0000-4000-8000-000000000005';
 club constant uuid:='d1000000-0000-4000-8000-000000000003';
 two48 constant numeric:=281474976710656;
 worst numeric; w integer[]; up integer[]; total integer; previous integer; super_game text;
 c record; t record; x integer; n numeric; lhs numeric; checked integer:=0;
 ticket uuid; seed text; receipt jsonb; replay jsonb; quote jsonb; refused jsonb; samples jsonb:='{}';
 before_diamonds numeric; before_chips numeric; entry integer; entries integer[]:=ARRAY[1,3,7,25,99,100,2500];
 i integer; ord integer; game text; row_weights integer[]; a public.wheel_bonus_awards; card public.wheel_card_awards;
 paid numeric; mult numeric; crash_played integer[]:=ARRAY[0,0]; r jsonb; cr public.crash_rounds; prior_ord integer; prior_game text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.ca_financial_epochs WHERE name='Isolated Diamond financial probe' AND is_current) THEN
  RAISE EXCEPTION 'Private accounting fixture required'; END IF;

 -- 1. The worst state of the paid wheel, from the installed functions.
 worst:=public.fn_diamond_spins_worst_played_return();
 IF worst<=0.9999 OR worst>0.99994 THEN RAISE EXCEPTION 'Worst played return moved: %',worst; END IF;
 IF public.fn_diamond_spins_game_value('crash')<>1.55 OR public.fn_diamond_spins_game_value('plinko')<>1.5+269::numeric/65536 THEN
  RAISE EXCEPTION 'Game values moved: %, %',public.fn_diamond_spins_game_value('crash'),public.fn_diamond_spins_game_value('plinko'); END IF;
 IF public.fn_wheel_v6_weights(NULL,NULL)<>ARRAY[6050,24909,15853,6050,1753,15850,6050,350,15851,6050,234,1000] THEN
  RAISE EXCEPTION 'Published contract 6 row moved: %',public.fn_wheel_v6_weights(NULL,NULL); END IF;
 FOR previous IN 0..12 LOOP
  FOREACH super_game IN ARRAY ARRAY[NULL,'plinko','crash','crossing','mines'] LOOP
   CONTINUE WHEN super_game IS NOT NULL AND previous<>12;
   w:=public.fn_wheel_v6_weights(NULLIF(previous,0)::smallint,super_game);
   up:=public.fn_wheel_v4_upgrade_weights(CASE WHEN previous IN(1,4,7,10) THEN
     CASE previous WHEN 1 THEN 'plinko' WHEN 4 THEN 'crash' WHEN 7 THEN 'crossing' ELSE 'mines' END ELSE super_game END);
   SELECT sum(v)::integer INTO total FROM unnest(w) v;
   IF total<>100000 OR w[1]+w[4]+w[7]+w[10]+w[12]::numeric*(up[1]+up[2]+up[3]+up[4])/100000<>25000
    OR (previous>0 AND w[previous]<>0) OR EXISTS(SELECT 1 FROM unnest(w) v WHERE v<0)
    OR w[12]<>(CASE WHEN previous=12 THEN 0 ELSE 1000 END) THEN
    RAISE EXCEPTION 'Contract 6 conditional law broken for % / %: %',previous,super_game,w; END IF;
   RAISE NOTICE 'V6_WEIGHT %',jsonb_build_object('previous',previous,'super_game',super_game,'weights',w);
  END LOOP;
 END LOOP;
 -- Raising any prize past the ceiling is refused where it is released.
 BEGIN
  UPDATE public.plinko_tables SET multipliers_cents=ARRAY[200000,500,200,140,125,110,105,102,100,102,105,110,125,140,200,500,200000]
   WHERE activated_at IS NOT NULL;
  SET CONSTRAINTS ALL IMMEDIATE;
  RAISE EXCEPTION 'A richer Plinko board was activated';
 EXCEPTION WHEN check_violation THEN NULL; WHEN others THEN
  IF SQLERRM NOT LIKE '%Diamond Spins Would Return%' AND SQLERRM NOT LIKE '%sealed%' AND SQLERRM NOT LIKE '%immutable%' THEN RAISE; END IF;
 END;

 -- 2. Crash v7: every hundredth 1.01x..20x is worth at most R on every stake
 -- shape, counted exactly over the 2^48 rolls, and the boundary rolls agree
 -- with the installed point function.
 FOR c IN SELECT * FROM (VALUES (1::numeric,.5::numeric,1.5::numeric),(2,1,3),(.01,0,.01),(.07,.04,.10),(25,12.5,37.5),(.25,.13,.37)) v(bet,minimum,guarantee) LOOP
  SELECT * INTO STRICT t FROM public.fn_crash_v7_terms(c.bet,c.minimum,c.guarantee);
  IF t.return_cents>greatest(t.bet_cents*105/100.0,t.loss_cents+t.bet_cents*.05) OR t.loss_cents>t.return_cents THEN
   RAISE EXCEPTION 'Crash v7 terms wrong: % %',c,t; END IF;
  IF public.fn_crash_point_cents_v7(two48-1,c.bet,c.minimum,c.guarantee)<>div(t.return_cents*100,t.bet_cents) THEN
   RAISE EXCEPTION 'Crash v7 lowest point is not R: %',c; END IF;
  FOR x IN 101..2000 LOOP
   IF x*t.bet_cents<=100*t.loss_cents THEN CONTINUE; END IF;
   n:=least(two48,floor(100*(t.return_cents-t.loss_cents)*two48/(x*t.bet_cents-100*t.loss_cents)));
   IF n>=1 AND public.fn_crash_point_cents_v7(n-1,c.bet,c.minimum,c.guarantee)<x THEN
    RAISE EXCEPTION 'Boundary roll % is below % for %',n-1,x,c; END IF;
   IF n<two48 AND public.fn_crash_point_cents_v7(n,c.bet,c.minimum,c.guarantee)>=x THEN
    RAISE EXCEPTION 'Roll % still reaches % for %',n,x,c; END IF;
   lhs:=100*t.loss_cents*two48+n*(x*t.bet_cents-100*t.loss_cents);
   IF lhs>100*t.return_cents*two48 THEN RAISE EXCEPTION 'Cash-out at % is worth more than R for %',x,c; END IF;
   checked:=checked+1;
  END LOOP;
 END LOOP;

 -- 3. Real paid spins through the new endpoint.
 UPDATE public.wheel_configs SET enabled=true,min_seconds_between_spins=0,max_spins_per_player_per_day=100000,
  purchased_only=false,welcome_spin_enabled=false WHERE host_id=club;
 INSERT INTO public.diamond_game_configs(host_id,host_kind,game,enabled,min_seconds_between_rounds,exposure_allowance_chips)
 SELECT club,'club',g,true,0,1000000 FROM unnest(ARRAY['plinko','crash','crossing','mines']) g ON CONFLICT DO NOTHING;
 INSERT INTO public.diamond_game_pools(host_id,game) SELECT club,g FROM unnest(ARRAY['plinko','crash','crossing','mines']) g ON CONFLICT DO NOTHING;
 UPDATE public.diamond_game_configs SET enabled=true,min_seconds_between_rounds=0,max_multiplier_cents=2000 WHERE host_id=club;
 UPDATE public.diamond_wheel_release SET enabled=true;
 PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
 PERFORM public.add_diamonds_to_balance(player,5000000,'adjustment','Private contract 6 fixture','wheel-v6-fixture-float',NULL);
 PERFORM set_config('request.jwt.claims','{"role":"authenticated"}',true);

 SELECT diamonds INTO before_diamonds FROM public.profiles WHERE id=player;
 ticket:=gen_random_uuid();
 seed:=encode(extensions.digest('wheel-v6-old-tab','sha256'),'hex');
 INSERT INTO public.wheel_seed_commits(id,user_id,server_seed,server_seed_hash) VALUES(ticket,player,seed,encode(extensions.digest(seed,'sha256'),'hex'));
 SET LOCAL ROLE authenticated;
 refused:=public.fn_wheel_spin_v5(club,ticket,'old-tab',100,'paid',NULL);
 quote:=public.fn_wheel_state_v2(club,3);
 RESET ROLE;
 IF refused->>'ok'<>'false' OR refused->>'error' NOT LIKE 'Refresh Diamond Spins%'
  OR (SELECT diamonds FROM public.profiles WHERE id=player)<>before_diamonds
  OR has_function_privilege('authenticated','public.fn_wheel_spin_v6_core(uuid,uuid,text,bigint,text,uuid)','EXECUTE') THEN
  RAISE EXCEPTION 'Contract 5 tab refusal or private core permission failed: %',refused; END IF;
 IF quote->>'contract_version'<>'6' OR quote->>'model_version'<>'wheel-v6' OR (quote->>'minimum_payout_chips')::numeric<>0.01
  OR (SELECT array_agg((s->>'weight')::integer ORDER BY (s->>'ord')::integer) FROM jsonb_array_elements(quote->'segments') s)<>public.fn_wheel_v6_weights(NULL,NULL) THEN
  RAISE EXCEPTION 'Wrong contract 6 quote: %',quote; END IF;
 samples:=jsonb_set(samples,ARRAY['quote'],quote);

 FOR i IN 1..1400 LOOP
  entry:=entries[1+(i%cardinality(entries))];
  seed:=encode(extensions.digest('wheel-v6-real-draw:'||i,'sha256'),'hex'); ticket:=gen_random_uuid();
  INSERT INTO public.wheel_seed_commits(id,user_id,server_seed,server_seed_hash) VALUES(ticket,player,seed,encode(extensions.digest(seed,'sha256'),'hex'));
  SELECT diamonds INTO before_diamonds FROM public.profiles WHERE id=player;
  SELECT chip_balance INTO before_chips FROM public.club_members WHERE user_id=player AND club_id=club;
  SET LOCAL ROLE authenticated;
  receipt:=public.fn_wheel_spin_v6(club,ticket,'contract-six',entry,'paid',NULL);
  replay:=public.fn_wheel_spin_v6(club,ticket,'contract-six',entry,'paid',NULL);
  RESET ROLE;
  IF receipt->>'ok'<>'true' OR receipt->>'contract_version'<>'6' OR receipt->>'segment_version'<>'6'
   OR receipt->>'model'<>'wheel-v6' OR receipt#>>'{fairness,domain}'<>'wheel-v6'
   OR replay->>'replayed'<>'true' OR receipt-'replayed' IS DISTINCT FROM replay-'replayed'
   OR (SELECT diamonds FROM public.profiles WHERE id=player)<>before_diamonds-entry
   OR (receipt->>'minimum_payout_chips')::numeric<>floor(entry*50/100.0)/100 THEN
   RAISE EXCEPTION 'Contract 6 draw/debit/replay % failed: %',i,receipt; END IF;
  ord:=(receipt#>>'{outcome,ord}')::integer;
  game:=coalesce(receipt#>>'{secondary,outcome,game}',receipt#>>'{outcome,game}');
  SELECT array_agg(value::integer ORDER BY k) INTO row_weights FROM jsonb_array_elements_text(receipt#>'{fairness,weights}') WITH ORDINALITY q(value,k);
  IF row_weights IS DISTINCT FROM public.fn_wheel_v6_weights((receipt#>>'{fairness,previous,ord}')::smallint,
    CASE WHEN receipt#>>'{fairness,previous,tier}'='super' THEN receipt#>>'{fairness,previous,game}' END)
   OR ord=prior_ord OR (game IS NOT NULL AND game=prior_game) THEN RAISE EXCEPTION 'Contract 6 draw law broken at %',i; END IF;
  SELECT * INTO a FROM public.wheel_bonus_awards WHERE spin_id=(receipt->>'spin_id')::uuid;
  IF a.id IS NOT NULL AND (receipt->>'minimum_bonus_payout_chips')::numeric<>floor(a.base_diamonds*150/100.0)/100 THEN
   RAISE EXCEPTION 'Guarantee did not round down: %',receipt; END IF;
  SELECT * INTO card FROM public.wheel_card_awards WHERE spin_id=(receipt->>'spin_id')::uuid;
  IF card.id IS NOT NULL AND card.half_diamonds<>entry/2 THEN RAISE EXCEPTION 'Half card did not round down: %',card; END IF;
  IF card.id IS NOT NULL AND NOT samples?('cards-'||(entry%2)) THEN
   SET LOCAL ROLE authenticated;
   r:=public.fn_wheel_diamond_cards_pick(card.id,1::smallint);
   RESET ROLE;
   IF r->>'ok'<>'true' OR r->>'contract_version'<>'6' OR r->>'payout_rules_version'<>'2'
    OR NOT (r->'cards')@>to_jsonb(ARRAY[entry/2,2*entry,3*entry]) THEN
    RAISE EXCEPTION 'Contract 6 card pick wrong: %',r; END IF;
   samples:=jsonb_set(samples,ARRAY['cards-'||(entry%2)],r);
  END IF;
  IF receipt#>>'{outcome,kind}'='chips' OR receipt#>>'{secondary,outcome,kind}'='chips' THEN
   mult:=coalesce((receipt#>>'{secondary,outcome,multiplier}')::numeric,(receipt#>>'{outcome,multiplier}')::numeric);
   paid:=(SELECT chip_balance FROM public.club_members WHERE user_id=player AND club_id=club)-before_chips;
   IF paid<floor(entry*mult)/100 OR paid>ceil(entry*mult)/100 THEN
    RAISE EXCEPTION 'Chip prize % is not the unbiased rounding of %x on %',paid,mult,entry; END IF;
  END IF;
  -- Play the first ordinary and the first Super Crash award through the real door.
  IF a.id IS NOT NULL AND a.game='crash' AND entry>=25 AND crash_played[a.boost_multiplier]=0 THEN
   ticket:=gen_random_uuid();
   INSERT INTO public.diamond_game_commits(id,user_id,game,server_seed,server_seed_hash) VALUES(ticket,player,'crash',seed,encode(extensions.digest(seed,'sha256'),'hex'));
   SET LOCAL ROLE authenticated;
   quote:=public.fn_wheel_bonus_state(club,'crash',false,NULL,a.id);
   r:=public.fn_wheel_bonus_start(a.id,ticket,'contract-six-crash',false,NULL,NULL,NULL,NULL,NULL);
   RESET ROLE;
   SELECT * INTO cr FROM public.crash_rounds WHERE commit_id=ticket;
   SELECT * INTO STRICT t FROM public.fn_crash_v7_terms(cr.bet_chips,cr.minimum_payout_chips,floor(a.base_diamonds*150/100.0)/100);
   IF cr.id IS NULL OR cr.payout_version<>7 OR quote#>>'{game_state,payout_version}'<>'7'
    OR cr.crash_cents<>public.fn_crash_point_cents_v7(cr.roll,cr.bet_chips,cr.minimum_payout_chips,floor(a.base_diamonds*150/100.0)/100)
    OR (r->>'crash_floor_cents')::bigint<>div(t.return_cents*100,t.bet_cents)
    OR (quote#>>'{game_state,crash_floor_cents}')::bigint<>div(t.return_cents*100,t.bet_cents)
    OR (r->>'crash_return_ppm')::bigint<>div(t.return_cents*1000000,t.bet_cents)
    OR t.return_cents*100>155*t.bet_cents THEN
    RAISE EXCEPTION 'Crash v7 round did not seal its terms: % / % / %',quote,r,to_jsonb(cr); END IF;
   -- Fly it for real to 1.27x and cash out: the point is at least R/B >= 1.55x,
   -- so the click books, and the guarantee, never more than R, is what it pays.
   PERFORM pg_sleep(least(20,ln(1.28)/cr.growth_k+0.3));
   SET LOCAL ROLE authenticated;
   r:=public.fn_crash_cashout(cr.id,127);
   RESET ROLE;
   SELECT * INTO cr FROM public.crash_rounds WHERE id=cr.id;
   IF cr.status<>'cashed' OR cr.cashout_cents<>127
    OR cr.payout_chips<>greatest(floor(a.base_diamonds*150/100.0)/100,floor(cr.bet_chips*127)/100)
     AND cr.payout_chips<>greatest(floor(a.base_diamonds*150/100.0)/100,ceil(cr.bet_chips*127)/100)
    OR cr.payout_chips*100>t.return_cents THEN
    RAISE EXCEPTION 'Crash v7 cash-out paid wrongly: %',to_jsonb(cr); END IF;
   samples:=jsonb_set(samples,ARRAY['crash-v7-'||a.boost_multiplier],r||jsonb_build_object('sealed',to_jsonb(cr)));
   crash_played[a.boost_multiplier]:=1;
  END IF;
  IF NOT samples?ord::text THEN samples:=jsonb_set(samples,ARRAY[ord::text],receipt); END IF;
  IF ord=12 THEN samples:=jsonb_set(samples,ARRAY['upgrade-'||(receipt#>>'{secondary,outcome,kind}')],receipt); END IF;
  prior_ord:=ord; prior_game:=game;
  -- Fixture-only: every spin keeps its ledger and receipt; unplayed entitlements
  -- are cleared only so the next paid draw is admitted.
  DELETE FROM public.wheel_bonus_awards WHERE user_id=player AND status<>'redeemed';
  DELETE FROM public.wheel_card_awards WHERE user_id=player AND status='pending';
  UPDATE public.diamond_game_pools SET reserved_chips=0,wheel_allocated_diamonds=0 WHERE host_id=club;
 END LOOP;
 IF crash_played<>ARRAY[1,1] OR NOT samples?'cards-1' OR NOT samples?'upgrade-bonus' OR NOT samples?'upgrade-chips' OR checked<9000 THEN
  RAISE EXCEPTION 'Coverage incomplete: crash %, samples %, checked %',crash_played,(SELECT jsonb_agg(k) FROM jsonb_object_keys(samples) k),checked; END IF;
 RAISE NOTICE 'V6_RECEIPTS %',samples;
 RAISE NOTICE 'PASS Diamond Spins never overpay: worst state % of an entry over 17 states, % Crash v7 targets each worth at most R, 1400 real contract 6 spins at 1..2500 diamonds with exact debit, replay, rounded-down guarantees and half cards, both Crash award kinds sealed at v7, and the contract 5 tab refused before funds moved',worst,checked;
END $test$;
ROLLBACK;
