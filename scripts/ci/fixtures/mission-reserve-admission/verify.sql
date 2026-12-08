DO $test$
DECLARE
  config jsonb := '{"buyIn":10,"startingStack":1000,"spinTiers":[{"multiplier":3,"freq":1}],"blindStructure":[{"smallBlind":10,"bigBlind":20}]}';
  new_spin jsonb;
  spin uuid;
  overlay uuid := gen_random_uuid();
  launch uuid := gen_random_uuid();
  lease uuid := gen_random_uuid();
  result jsonb;
BEGIN
  UPDATE public.ca_diamond_house SET balance=2000099 WHERE id=1;
  BEGIN
    PERFORM public.fn_poker_diamond_create_spin(config, auth.uid());
    RAISE EXCEPTION 'An underfunded Spin was listed';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    IF SQLERRM NOT LIKE 'diamond_spin_reserve_cannot_cover_the_table:%holds 99,%needs 100%' THEN RAISE; END IF;
  END;
  IF EXISTS (SELECT FROM public.tournaments) THEN RAISE EXCEPTION 'A refused Spin created a listing'; END IF;

  UPDATE public.ca_diamond_house SET balance=2000100 WHERE id=1;
  new_spin := public.fn_poker_diamond_create_spin(config, auth.uid());
  IF NOT (new_spin->>'success')::boolean THEN RAISE EXCEPTION 'Funded Spin failed creation'; END IF;
  spin := (new_spin->>'tournamentId')::uuid;
  INSERT INTO public.tournament_players SELECT gen_random_uuid(),gen_random_uuid(),spin,'registered' FROM generate_series(1,3);
  INSERT INTO public.poker_diamond_custody
    SELECT gen_random_uuid(),p.user_id,'tournament_entry',spin,'active',10,'entry:'||p.id FROM public.tournament_players p;
  INSERT INTO public.poker_diamond_tournament_ledger
    SELECT spin,'entry',c.id,p.user_id,p.id,10,10,0,0 FROM public.tournament_players p
      JOIN public.poker_diamond_custody c ON c.user_id=p.user_id;
  UPDATE public.ca_diamond_house SET balance=2000099 WHERE id=1;
  result := public.fn_poker_diamond_spin_draw(spin,launch,lease);
  IF result IS DISTINCT FROM jsonb_build_object('ok',false,'reason','diamond_spin_reserve_cannot_cover_the_table',
      'required_cover',100,'source_balance',99) THEN RAISE EXCEPTION 'A draw used the wrong cover: %',result; END IF;

  INSERT INTO public.tournaments(id,club_id,name) VALUES(overlay,auth.uid(),'Fixture overlay');
  BEGIN
    PERFORM public.fn_poker_diamond_tournament_settle_overlay(overlay,'lock',100);
    RAISE EXCEPTION 'An overlay used correction funds';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'diamond_house_cannot_pay_the_overlay:99 held, 100 needed' THEN RAISE; END IF;
  END;
  UPDATE public.ca_diamond_house SET balance=2000100 WHERE id=1;
  BEGIN
    PERFORM public.fn_poker_diamond_spin_draw(spin,launch,lease);
    RAISE EXCEPTION 'A covered draw did not reach multiplier selection';
  EXCEPTION WHEN SQLSTATE 'P9911' THEN NULL;
  END;
  BEGIN
    PERFORM public.fn_poker_diamond_tournament_settle_overlay(overlay,'lock',100);
    RAISE EXCEPTION 'An overlay without a seat unexpectedly settled';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    IF SQLERRM <> 'diamond_overlay_has_no_entry_to_hold_it' THEN RAISE; END IF;
  END;
  IF (SELECT remaining FROM public.ca_daily_mission_correction_reserve WHERE id=1) <> 2000000
      OR EXISTS (SELECT FROM public.ca_mint_ledger) THEN RAISE EXCEPTION 'Admission altered custody or supply'; END IF;
  UPDATE public.ca_daily_mission_correction_reserve SET remaining=0 WHERE id=1;
  IF smarter_private.house_balance_after_mission_reserve(100) <> 100 THEN RAISE EXCEPTION 'A zero balance changed cover'; END IF;
  DELETE FROM public.ca_daily_mission_correction_reserve WHERE id=1;
  IF smarter_private.house_balance_after_mission_reserve(100) <> 0 THEN RAISE EXCEPTION 'Missing reserve allowed House spend'; END IF;
END $test$;
