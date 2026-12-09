-- Diamond Spins never return more than they take in (Dan, 2026-12-08: keep the
-- 150% earned-game guarantee and trim the wheel only enough that it can never
-- return more than 100%).
--
-- Measured before this change: paid spins sealed under wheel contract 5 returned
-- 104.8% of what players paid (4,024 chips in, 4,219 out, 2026-11-11..12-08), the
-- exact long-run return with optimal Crash play was 120.4%, and Crash contract 6
-- alone was worth 4.58x its award to a player who auto-cashed near 8.65x,
-- because its crash point never fell below 2.50x and reached 10x in 35% of
-- rounds while the award was also guaranteed 150%.
--
-- New paid spins seal WHEEL CONTRACT 6 and new Crash rounds seal PAYOUT VERSION 7:
--  * Crash v7 plays every earned game's rule: with the round's loss floor L (the
--    greater of its sealed minimum and the wheel guarantee) and return
--    R = max(1.05 B, L + 0.05 B), P(point >= x) <= (R - L)/(x - L), so no cash-out
--    target, manual or automatic, is worth more than R (proved in integer cents).
--  * The 150% guarantee, the 0.5x instant-chip minimum and the half Diamonds card
--    round DOWN to the cent, so rounding can only lower a return, never raise it.
--  * The paid wheel keeps its 25% game odds, 1% Upgrade, no-repeat law and every
--    label. Only the non-game weights move: 1x Chips 29,600 -> 17,050 and the
--    three 0.5x Chips 6,667/6,666/6,667 -> 10,851/10,849/10,850 (same 51,200 total).
--  * Every previous-outcome state (13 ordinary and 4 Super) is then worth at most
--    0.999939 of the entry, so no stake strategy can return more than it pays.
--    fn_diamond_spins_worst_played_return computes it, and the release row and
--    plinko table activation refuse any state that would exceed 1.
-- Welcome and daily free spins keep contract 4 and their own declared budgets.
-- Historical receipts, rounds, proofs and balances are not rewritten.
-- @live-proof: (SELECT contract_version=6 FROM public.diamond_wheel_release WHERE singleton) AND public.fn_diamond_spins_worst_played_return()<=1
-- @live-proof: public.fn_crash_point_cents_v7(281474976710655,1,.5,1.5)=155 AND public.fn_crash_point_cents_v7(0,1,.5,1.5)=2000
-- @live-proof: EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.crash_rounds'::regclass AND conname='crash_flight_v7_terms' AND convalidated)
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';

-- Every function patched below is checked against its exact production preimage.
DO $preimage$
DECLARE item record; actual text;
BEGIN
 FOR item IN SELECT * FROM (VALUES
  ('public.fn_wheel_spin_v5_core(uuid,uuid,text,bigint,text,uuid)','484319e818446c1d82595a6e1ee1d83d'),
  ('public.fn_wheel_spin_v5(uuid,uuid,text,bigint,text,uuid)','4a01b2c18bce2abf8e3ba0f15577ad67'),
  ('public.fn_wheel_state_v2(uuid,bigint)','fdfc3af4f154d55f6052f9a85526c813'),
  ('public.fn_horse_diamond_spins(uuid,text,jsonb)','be27ffb808e721f10b1f3cf63cfc3d55'),
  ('public.fn_crash_start(uuid,uuid,text,bigint,integer)','0d3cd61e93095652ba12fe56ce50f772'),
  ('public.fn_crash_round_result(crash_rounds)','3ab1c24f45dcb74c35e6e8a7d42094eb'),
  ('public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid)','953e65cb09c4bbeacda58e6f87a08da5'),
  ('public.fn_diamond_game_state(uuid,text)','019d44dde750aead87e61061e3857f01'),
  ('public.fn_wheel_diamond_cards_pick(uuid,smallint)','19e14c75512fc27472b65acba2fbc4dd'),
  ('public.fn_wheel_bonus_guarantee(wheel_bonus_awards)','1ca42849fbd52db9c93f96d7ee0d5f5b')
 ) x(sig,md5) LOOP
  SELECT md5(pg_get_functiondef(to_regprocedure(item.sig))) INTO actual;
  IF actual IS DISTINCT FROM item.md5 THEN
   RAISE EXCEPTION 'Diamond Spins contract 6 preimage differs for %: %',item.sig,actual; END IF;
 END LOOP;
END $preimage$;

-- ── 1. Crash payout version 7 ───────────────────────────────────────────────
CREATE FUNCTION public.fn_crash_v7_terms(p_bet numeric,p_minimum numeric,p_guarantee numeric,
 OUT bet_cents bigint,OUT loss_cents bigint,OUT return_cents bigint)
LANGUAGE plpgsql IMMUTABLE SET search_path=public AS $$
BEGIN
 IF p_bet IS NULL OR p_bet<=0 OR p_bet*100<>trunc(p_bet*100)
  OR COALESCE(p_minimum,0)<0 OR COALESCE(p_guarantee,0)<0 THEN
  RAISE EXCEPTION 'Invalid Crash Terms'; END IF;
 bet_cents:=(p_bet*100)::bigint;
 -- L: what a crash pays. The guarantee is whole cents rounded down at the spin.
 loss_cents:=greatest(ceil(COALESCE(p_minimum,0)*100),floor(COALESCE(p_guarantee,0)*100))::bigint;
 -- R: the same first prize Donkey Cross and Mines pay on an earned award.
 return_cents:=greatest(div(105*bet_cents,100),loss_cents+div(5*bet_cents,100));
END $$;
REVOKE ALL ON FUNCTION public.fn_crash_v7_terms(numeric,numeric,numeric) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fn_crash_v7_terms(numeric,numeric,numeric) TO authenticated,service_role;

-- C = floor(100 (L u + (R - L) 2^48) / (B u)), u = roll + 1, capped at 20x.
-- C >= x  iff  u (x B - 100 L) <= 100 (R - L) 2^48, so a cash-out at x is worth
-- L + P (x B/100 - L) <= R for every x; the floor only lowers P.
CREATE FUNCTION public.fn_crash_point_cents_v7(p_roll numeric,p_bet numeric,p_minimum numeric,p_guarantee numeric)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE SET search_path=public AS $$
DECLARE t record; u numeric;
BEGIN
 IF p_roll IS NULL OR p_roll<0 OR p_roll>281474976710655 OR p_roll<>trunc(p_roll) THEN
  RAISE EXCEPTION 'Invalid Crash Roll'; END IF;
 SELECT * INTO t FROM public.fn_crash_v7_terms(p_bet,p_minimum,p_guarantee);
 u:=p_roll+1;
 RETURN least(2000,div((t.loss_cents*u+(t.return_cents-t.loss_cents)*281474976710656)*100,t.bet_cents*u))::bigint;
END $$;
REVOKE ALL ON FUNCTION public.fn_crash_point_cents_v7(numeric,numeric,numeric,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.fn_crash_point_cents_v7(numeric,numeric,numeric,numeric) TO service_role;

-- Two-phase: added NOT VALID (no full-table lock), then validated under SHARE
-- UPDATE EXCLUSIVE. No row is version 7 before this migration.
ALTER TABLE public.crash_rounds ADD CONSTRAINT crash_flight_v7_terms
 CHECK (payout_version IS DISTINCT FROM 7 OR (crash_cents BETWEEN 100 AND 2000 AND cap_cents=2000)) NOT VALID;
ALTER TABLE public.crash_rounds VALIDATE CONSTRAINT crash_flight_v7_terms;

DO $crash$
DECLARE item record; body text;
BEGIN
 FOR item IN SELECT * FROM (VALUES
  ('public.fn_crash_start(uuid,uuid,text,bigint,integer)',
   $o$v_crash := public.fn_crash_point_cents_v6(v_roll,adm.o_bet_chips,public.fn_diamond_bonus_floor(adm.o_bet_chips,COALESCE((public.fn_wheel_starting_award()).boost_multiplier,1),public.fn_diamond_game_paid_diamonds(p_bet_diamonds),adm.o_rate));$o$,
   $n$v_crash := public.fn_crash_point_cents_v7(v_roll,adm.o_bet_chips,public.fn_diamond_bonus_floor(adm.o_bet_chips,COALESCE((public.fn_wheel_starting_award()).boost_multiplier,1),public.fn_diamond_game_paid_diamonds(p_bet_diamonds),adm.o_rate),public.fn_wheel_earned_prize_floor(p_commit_id));$n$),
  ('public.fn_crash_start(uuid,uuid,text,bigint,integer)','adm.o_rate), 6)','adm.o_rate), 7)'),
  ('public.fn_crash_round_result(crash_rounds)',
   $o$'crash_floor_cents',CASE WHEN r.payout_version>=6 THEN 250$o$,
   $n$'crash_floor_cents',CASE WHEN r.payout_version>=7 THEN (SELECT div(t.return_cents*100,t.bet_cents) FROM public.fn_crash_v7_terms(r.bet_chips,r.minimum_payout_chips,public.fn_wheel_earned_prize_floor(r.commit_id)) t) WHEN r.payout_version>=6 THEN 250$n$),
  ('public.fn_crash_round_result(crash_rounds)',
   $o$'crash_return_ppm',CASE WHEN r.payout_version>=6 THEN NULL$o$,
   $n$'crash_return_ppm',CASE WHEN r.payout_version>=7 THEN (SELECT div(t.return_cents*1000000,t.bet_cents) FROM public.fn_crash_v7_terms(r.bet_chips,r.minimum_payout_chips,public.fn_wheel_earned_prize_floor(r.commit_id)) t) WHEN r.payout_version>=6 THEN NULL$n$),
  ('public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid)',
   $o$WHEN p_game='crash' THEN 6 WHEN p_game='mines'$o$,$n$WHEN p_game='crash' THEN 7 WHEN p_game='mines'$n$),
  ('public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid)',
   $o$'crash_floor_cents',CASE WHEN p_game='crash' THEN 250 ELSE 110 END$o$,
   $n$'crash_floor_cents',CASE WHEN p_game='crash' THEN (SELECT div(t.return_cents*100,t.bet_cents) FROM public.fn_crash_v7_terms(total::numeric/rate,v_floor,(v_award->>'wheel_minimum_payout_chips')::numeric) t) ELSE 110 END$n$),
  ('public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid)',
   $o$'crash_return_ppm',CASE WHEN p_game='crash' THEN NULL::integer END$o$,
   $n$'crash_return_ppm',CASE WHEN p_game='crash' THEN (SELECT div(t.return_cents*1000000,t.bet_cents)::integer FROM public.fn_crash_v7_terms(total::numeric/rate,v_floor,(v_award->>'wheel_minimum_payout_chips')::numeric) t) END$n$),
  ('public.fn_diamond_game_state(uuid,text)',
   $o$'payout_version', CASE WHEN p_game = 'crash' THEN 6 END$o$,$n$'payout_version', CASE WHEN p_game = 'crash' THEN 7 END$n$),
  ('public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid)',
   $o$'wheel_diamonds_per_chip',v_award->'wheel_diamonds_per_chip'); END IF;$o$,
   $n$'wheel_diamonds_per_chip',v_award->'wheel_diamonds_per_chip')||jsonb_strip_nulls(jsonb_build_object('wheel_contract_version',v_award->'wheel_contract_version')); END IF;$n$)
 ) x(sig,old,new) LOOP
  body:=pg_get_functiondef(to_regprocedure(item.sig));
  IF (length(body)-length(replace(body,item.old,'')))/length(item.old)<>1 THEN
   RAISE EXCEPTION 'Crash v7 source preimage differs at %: %',item.sig,item.old; END IF;
  -- Apply each edit to the function's current text, then install it.
  EXECUTE replace(body,item.old,item.new);
 END LOOP;
END $crash$;

-- ── 2. Paid wheel contract 6 ────────────────────────────────────────────────
-- Identical to fn_wheel_v5_weights except the non-game base: 1x Chips 17,050
-- and 0.5x Chips 10,851 / 10,849 / 10,850, the same 51,200 in total.
CREATE FUNCTION public.fn_wheel_v6_weights(p_prev_ord smallint, p_prev_super_game text DEFAULT NULL)
RETURNS integer[] LANGUAGE plpgsql IMMUTABLE SET search_path=public AS $$
DECLARE
 w integer[]:=array_fill(0,ARRAY[12]);
 base integer[]:=ARRAY[0,17050,10851,0,1200,10849,0,240,10850,0,160,0];
 games integer[]; game_budget integer; other_budget integer; total integer; remaining integer;
 hit integer; i integer; r record;
BEGIN
 IF p_prev_ord IS NOT NULL AND p_prev_ord NOT BETWEEN 1 AND 12 THEN
  RAISE EXCEPTION 'The Previous Wheel Outcome Is Invalid'; END IF;
 IF p_prev_super_game IS NOT NULL THEN
  hit:=CASE p_prev_super_game WHEN 'plinko' THEN 1 WHEN 'crash' THEN 4 WHEN 'crossing' THEN 7 WHEN 'mines' THEN 10 END;
  IF hit IS NULL THEN RAISE EXCEPTION 'The Previous Super Game Is Invalid'; END IF;
 END IF;
 w[12]:=CASE WHEN p_prev_ord=12 THEN 0 ELSE 1000 END;
 game_budget:=25000-w[12]*4/5;
 SELECT array_agg(ord ORDER BY ord) INTO games FROM unnest(ARRAY[1,4,7,10]) ord
 WHERE ord IS DISTINCT FROM p_prev_ord AND ord IS DISTINCT FROM hit;
 FOR i IN 1..array_length(games,1) LOOP
  w[games[i]]:=game_budget/array_length(games,1)+CASE WHEN i<=game_budget%array_length(games,1) THEN 1 ELSE 0 END;
 END LOOP;
 IF p_prev_ord IS NOT NULL THEN base[p_prev_ord]:=0; END IF;
 SELECT sum(x)::integer INTO total FROM unnest(base) x;
 other_budget:=100000-game_budget-w[12];
 FOR i IN 1..12 LOOP
  IF base[i]>0 THEN w[i]:=(base[i]::bigint*other_budget/total)::integer; END IF;
 END LOOP;
 SELECT 100000-sum(x)::integer INTO remaining FROM unnest(w) x;
 FOR r IN SELECT ord FROM generate_series(1,12) ord WHERE base[ord]>0
  ORDER BY (base[ord]::bigint*other_budget)%total DESC,ord LOOP
  EXIT WHEN remaining=0;
  w[r.ord]:=w[r.ord]+1; remaining:=remaining-1;
 END LOOP;
 RETURN w;
END $$;
REVOKE ALL ON FUNCTION public.fn_wheel_v6_weights(smallint,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fn_wheel_v6_weights(smallint,text) TO authenticated,service_role;

CREATE FUNCTION public.fn_wheel_v6_segments(p_entry bigint,p_rate integer,p_secondary boolean DEFAULT false,p_vip boolean DEFAULT false)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=public AS $$
 SELECT CASE WHEN p_secondary THEN public.fn_wheel_v4_segments(p_entry,p_rate,true,p_vip)
 ELSE (SELECT jsonb_agg(value||jsonb_build_object('weight',w[(value->>'ord')::integer],
   'probability',w[(value->>'ord')::integer]/100000::numeric) ORDER BY (value->>'ord')::integer)
 FROM jsonb_array_elements(public.fn_wheel_v4_segments(p_entry,p_rate,false,p_vip)),
 LATERAL (SELECT public.fn_wheel_v6_weights(NULL,NULL) w) weights) END
$$;
REVOKE ALL ON FUNCTION public.fn_wheel_v6_segments(bigint,integer,boolean,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fn_wheel_v6_segments(bigint,integer,boolean,boolean) TO authenticated,service_role;

-- The proven upper bound of what one earned game is worth per unit of its funded
-- base, under the 150% guarantee. Donkey Cross (v8), Mines (v9) and Crash (v7)
-- start at the guarantee plus 5% of the stake and every later choice is a
-- martingale, so 1.55. Plinko pays max(guarantee, drops); its value is largest
-- with one drop: 1.5 + sum over slots of P(slot) * max(0, multiple - 1.5), taken
-- over every activated board.
CREATE FUNCTION public.fn_diamond_spins_game_value(p_game text)
RETURNS numeric LANGUAGE sql STABLE SET search_path=public AS $$
 SELECT CASE
  WHEN p_game IN ('crossing','mines','crash') THEN 1.55
  WHEN p_game='plinko' THEN (
   -- Exact: C(16,k) as integers and multiples in whole cents, over 65,536 paths.
   SELECT 1.5+COALESCE(max(v),0) FROM (
    SELECT t.version,
     sum((ARRAY[1,16,120,560,1820,4368,8008,11440,12870,11440,8008,4368,1820,560,120,16,1])[s.slot]
       *greatest(0,s.m-150))::numeric/6553600 v
    FROM public.plinko_tables t, unnest(t.multipliers_cents) WITH ORDINALITY s(m,slot)
    WHERE t.activated_at IS NOT NULL GROUP BY t.version) x)
 END
$$;
REVOKE ALL ON FUNCTION public.fn_diamond_spins_game_value(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fn_diamond_spins_game_value(text) TO authenticated,service_role;

-- The largest expected value of one paid spin, as a share of its entry, over
-- every previous-outcome state the no-repeat law can be in: no previous spin,
-- each of the twelve ords, and each of the four Super games behind an Upgrade.
-- Instant chips are paid by unbiased stochastic rounding; the Diamonds card set
-- is half (rounded down), double and triple, worth at most 11/6 (stated with an
-- upward margin of 1e-18 so the decimal form can never under-state it); every
-- game is worth fn_diamond_spins_game_value of its funded base, and a Super game
-- is funded at twice the entry. Because the state is known before the stake is
-- chosen, the worst state, not the average, is what a stake strategy can reach.
CREATE FUNCTION public.fn_diamond_spins_worst_played_return()
RETURNS numeric LANGUAGE plpgsql STABLE SET search_path=public AS $$
DECLARE s record; m record; w integer[]; prev_game text; e numeric; worst numeric:=0; item numeric; upgrade numeric;
BEGIN
 FOR s IN SELECT NULL::smallint p,NULL::text g
  UNION ALL SELECT x::smallint,NULL FROM generate_series(1,12) x
  UNION ALL SELECT 12::smallint,y FROM unnest(ARRAY['plinko','crash','crossing','mines']) y LOOP
  w:=public.fn_wheel_v6_weights(s.p,s.g);
  IF (SELECT sum(x) FROM unnest(w) x)<>100000 THEN RAISE EXCEPTION 'The Paid Wheel Weights Are Invalid'; END IF;
  prev_game:=COALESCE(s.g,(SELECT mm.game FROM public.fn_wheel_v4_model() mm WHERE mm.ord=s.p));
  SELECT sum(uw.w::numeric/100000*CASE WHEN um.kind='bonus' THEN um.multiplier*public.fn_diamond_spins_game_value(um.game) ELSE um.multiplier END)
    INTO upgrade
    FROM public.fn_wheel_v3_upgrade_model() um
    JOIN unnest(public.fn_wheel_v4_upgrade_weights(prev_game)) WITH ORDINALITY uw(w,ord) ON uw.ord=um.ord;
  e:=0;
  FOR m IN SELECT * FROM public.fn_wheel_v4_model() LOOP
   item:=CASE m.kind WHEN 'chips' THEN m.multiplier
    WHEN 'diamonds' THEN m.multiplier*(11::numeric/6+0.000000000000000001)
    WHEN 'bonus' THEN m.multiplier*public.fn_diamond_spins_game_value(m.game)
    WHEN 'upgrade' THEN upgrade END;
   IF item IS NULL THEN RAISE EXCEPTION 'The Paid Wheel Has An Unpriced Prize: %',m.label; END IF;
   e:=e+w[m.ord]::numeric/100000*item;
  END LOOP;
  worst:=greatest(worst,e);
 END LOOP;
 RETURN worst;
END $$;
REVOKE ALL ON FUNCTION public.fn_diamond_spins_worst_played_return() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fn_diamond_spins_worst_played_return() TO authenticated,service_role;

-- The paid core: contract 6 weights, domain and segments, and rounding that can
-- only favor the house. Every other line (locks, replay, debit, payouts, owner
-- liability, durable unpaid-prize claims) is byte-for-byte contract 5. Free
-- modes keep contract 4 exactly, so their rounding does not change.
DO $core$
DECLARE body text; item record;
BEGIN
 body:=pg_get_functiondef('public.fn_wheel_spin_v5_core(uuid,uuid,text,bigint,text,uuid)'::regprocedure);
 FOR item IN SELECT * FROM (VALUES
  ($o$v_contract integer:=CASE WHEN p_mode='paid' THEN 5 ELSE 4 END;$o$,
   $n$v_contract integer:=CASE WHEN p_mode='paid' THEN 6 ELSE 4 END;$n$),
  ($o$v_domain text:=CASE WHEN p_mode='paid' THEN 'wheel-v5' ELSE 'wheel-v4' END;$o$,
   $n$v_domain text:=CASE WHEN p_mode='paid' THEN 'wheel-v6' ELSE 'wheel-v4' END;$n$),
  ('public.fn_wheel_v5_segments(v_price,v_rate,false,v_vip)','public.fn_wheel_v6_segments(v_price,v_rate,false,v_vip)'),
  ('public.fn_wheel_v5_weights(v_prev_ord,v_prev_super_game)','public.fn_wheel_v6_weights(v_prev_ord,v_prev_super_game)'),
  ('GREATEST(v_prize_chips,ceil(v_price::numeric*50/v_rate)/100)',
   'GREATEST(v_prize_chips,CASE WHEN v_contract>=6 THEN floor(v_price::numeric*50/v_rate) ELSE ceil(v_price::numeric*50/v_rate) END/100)'),
  ('v_half:=ceil(v_price::numeric/2)::bigint;',
   'v_half:=CASE WHEN v_contract>=6 THEN floor(v_price::numeric/2) ELSE ceil(v_price::numeric/2) END::bigint;'),
  ($o$'minimum_payout_chips',ceil(v_price::numeric*50/v_rate)/100,'minimum_bonus_payout_chips',ceil(v_award.base_diamonds::numeric*150/v_rate)/100$o$,
   $n$'minimum_payout_chips',CASE WHEN v_contract>=6 THEN floor(v_price::numeric*50/v_rate) ELSE ceil(v_price::numeric*50/v_rate) END/100,'minimum_bonus_payout_chips',CASE WHEN v_contract>=6 THEN floor(v_award.base_diamonds::numeric*150/v_rate) ELSE ceil(v_award.base_diamonds::numeric*150/v_rate) END/100$n$),
  ('FUNCTION public.fn_wheel_spin_v5_core(','FUNCTION public.fn_wheel_spin_v6_core(')
 ) x(old,new) LOOP
  IF (length(body)-length(replace(body,item.old,'')))/length(item.old)<>1 THEN
   RAISE EXCEPTION 'Wheel v6 source preimage differs: %',item.old; END IF;
  body:=replace(body,item.old,item.new);
 END LOOP;
 EXECUTE body;

 -- The quote advertises contract 6, its segments and its rounded-down minimum.
 body:=pg_get_functiondef('public.fn_wheel_state_v2(uuid,bigint)'::regprocedure);
 FOR item IN SELECT * FROM (VALUES
  ($o$'contract_version',5,'model_version','wheel-v5','enabled',false$o$,$n$'contract_version',6,'model_version','wheel-v6','enabled',false$n$),
  ($o$'contract_version',5,'model_version','wheel-v5','vip',vip$o$,$n$'contract_version',6,'model_version','wheel-v6','vip',vip$n$),
  ($o$'contract_version',5,'payout_rules_version',2,'minimum_payout_chips',ceil(p_entry_diamonds::numeric*50/rate)/100,'model_version','wheel-v5'$o$,
   $n$'contract_version',6,'payout_rules_version',2,'minimum_payout_chips',floor(p_entry_diamonds::numeric*50/rate)/100,'model_version','wheel-v6'$n$),
  ($o$'segments',public.fn_wheel_v5_segments(p_entry_diamonds,rate,false,vip),'upgrade_segments',public.fn_wheel_v5_segments(p_entry_diamonds,rate,true)$o$,
   $n$'segments',public.fn_wheel_v6_segments(p_entry_diamonds,rate,false,vip),'upgrade_segments',public.fn_wheel_v6_segments(p_entry_diamonds,rate,true)$n$)
 ) x(old,new) LOOP
  IF (length(body)-length(replace(body,item.old,'')))/length(item.old)<>1 THEN
   RAISE EXCEPTION 'Wheel v6 quote preimage differs: %',item.old; END IF;
  body:=replace(body,item.old,item.new);
 END LOOP;
 EXECUTE body;

 -- The engine's horse adapter follows the paid endpoint; identity gates unchanged.
 body:=pg_get_functiondef('public.fn_horse_diamond_spins(uuid,text,jsonb)'::regprocedure);
 IF (length(body)-length(replace(body,'public.fn_wheel_spin_v5(','')))/length('public.fn_wheel_spin_v5(')<>1 THEN
  RAISE EXCEPTION 'Horse wheel adapter preimage differs'; END IF;
 EXECUTE replace(body,'public.fn_wheel_spin_v5(','public.fn_wheel_spin_v6(');
END $core$;
REVOKE ALL ON FUNCTION public.fn_wheel_spin_v6_core(uuid,uuid,text,bigint,text,uuid) FROM PUBLIC,anon,authenticated;

-- A contract 6 card set is dealt with the half rounded down; its pick names the
-- contract so the browser verifies exactly that rule. Earlier picks are unchanged.
DO $cards$
DECLARE body text; old text:=$o$SELECT CASE WHEN receipt_v2->>'payout_rules_version'='2' THEN '{"payout_rules_version":2}'::jsonb
   ELSE '{}'::jsonb END INTO v_rules$o$;
BEGIN
 body:=pg_get_functiondef('public.fn_wheel_diamond_cards_pick(uuid,smallint)'::regprocedure);
 IF (length(body)-length(replace(body,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Card pick preimage differs'; END IF;
 EXECUTE replace(body,old,$n$SELECT CASE WHEN receipt_v2->>'payout_rules_version'='2' THEN '{"payout_rules_version":2}'::jsonb
   ELSE '{}'::jsonb END||CASE WHEN (receipt_v2->>'contract_version')::integer>=6 THEN '{"contract_version":6}'::jsonb ELSE '{}'::jsonb END INTO v_rules$n$);
END $cards$;

-- Every game receipt, quote and award reads its guarantee here. A contract 6
-- guarantee is rounded down at the spin, and says so, so the browser checks it
-- by the rule it was sealed with; earlier guarantees are byte-for-byte unchanged.
DO $guarantee$
DECLARE body text; old text:=$o$ceil(a.base_diamonds::numeric*150/s.diamonds_per_chip)/100))
 FROM public.wheel_spins s$o$;
BEGIN
 body:=pg_get_functiondef('public.fn_wheel_bonus_guarantee(wheel_bonus_awards)'::regprocedure);
 IF (length(body)-length(replace(body,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'Guarantee preimage differs'; END IF;
 EXECUTE replace(body,old,$n$ceil(a.base_diamonds::numeric*150/s.diamonds_per_chip)/100))
   ||CASE WHEN (s.receipt_v2->>'contract_version')::integer>=6 THEN '{"wheel_contract_version":6}'::jsonb ELSE '{}'::jsonb END
 FROM public.wheel_spins s$n$);
END $guarantee$;

CREATE FUNCTION public.fn_wheel_spin_v6(p_club_id uuid,p_commit_id uuid,p_client_seed text,p_entry_diamonds bigint,
 p_mode text DEFAULT 'paid',p_bonus_ticket_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public AS $$
 SELECT public.fn_wheel_spin_v6_core(p_club_id,p_commit_id,p_client_seed,p_entry_diamonds,p_mode,p_bonus_ticket_id)
$$;
REVOKE ALL ON FUNCTION public.fn_wheel_spin_v6(uuid,uuid,text,bigint,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fn_wheel_spin_v6(uuid,uuid,text,bigint,text,uuid) TO authenticated,service_role;

-- A tab still on contract 5 cannot parse a contract 6 receipt. Refuse only its
-- NEW paid request, before funds move; it can always retrieve a sealed spin.
CREATE OR REPLACE FUNCTION public.fn_wheel_spin_v5(p_club_id uuid,p_commit_id uuid,p_client_seed text,p_entry_diamonds bigint,
 p_mode text DEFAULT 'paid',p_bonus_ticket_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF p_mode='paid' AND NOT EXISTS(SELECT 1 FROM public.wheel_spins WHERE commit_id=p_commit_id) THEN
  RETURN jsonb_build_object('ok',false,'error','Refresh Diamond Spins To Load The Updated Wheel. No Diamonds Were Spent');
 END IF;
 RETURN public.fn_wheel_spin_v5_core(p_club_id,p_commit_id,p_client_seed,p_entry_diamonds,p_mode,p_bonus_ticket_id);
END $$;
REVOKE ALL ON FUNCTION public.fn_wheel_spin_v5(uuid,uuid,text,bigint,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fn_wheel_spin_v5(uuid,uuid,text,bigint,text,uuid) TO authenticated,service_role;

-- ── 3. The guard lives where the contract is released ──────────────────────
CREATE FUNCTION public.fn_diamond_spins_refuse_overpaying_release()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE worst numeric:=public.fn_diamond_spins_worst_played_return();
BEGIN
 IF worst>1 THEN
  RAISE EXCEPTION 'Diamond Spins Would Return % Of An Entry In Some State; The Ceiling Is 1',worst
   USING ERRCODE='check_violation';
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.fn_diamond_spins_refuse_overpaying_release() FROM PUBLIC,anon,authenticated;
CREATE CONSTRAINT TRIGGER diamond_wheel_release_never_overpays
 AFTER INSERT OR UPDATE ON public.diamond_wheel_release
 FOR EACH ROW WHEN (NEW.contract_version>=6)
 EXECUTE FUNCTION public.fn_diamond_spins_refuse_overpaying_release();
-- A board activated later changes Plinko's value, so activation re-proves it.
CREATE CONSTRAINT TRIGGER plinko_activation_never_overpays
 AFTER INSERT OR UPDATE OF activated_at,multipliers_cents ON public.plinko_tables
 FOR EACH ROW WHEN (NEW.activated_at IS NOT NULL)
 EXECUTE FUNCTION public.fn_diamond_spins_refuse_overpaying_release();

ALTER TABLE public.diamond_wheel_release DROP CONSTRAINT diamond_wheel_release_contract_version_check,
 ADD CONSTRAINT diamond_wheel_release_contract_version_check CHECK (contract_version IN (4,5,6)) NOT VALID;
ALTER TABLE public.diamond_wheel_release VALIDATE CONSTRAINT diamond_wheel_release_contract_version_check;
UPDATE public.diamond_wheel_release SET contract_version=6 WHERE singleton;

-- Execute every new and redefined body once before COMMIT; only the sentinel is swallowed.
-- @probe-for: public.fn_wheel_spin_v6
DO $probe$
BEGIN
  PERFORM public.fn_wheel_spin_v6(gen_random_uuid(),gen_random_uuid(),'probe',100,'paid',NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_wheel_spin_v6_core
DO $probe$
BEGIN
  PERFORM public.fn_wheel_spin_v6_core(gen_random_uuid(),gen_random_uuid(),'probe',100,'paid',NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_wheel_spin_v5
DO $probe$
BEGIN
  PERFORM public.fn_wheel_spin_v5(gen_random_uuid(),gen_random_uuid(),'probe',100,'paid',NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_wheel_spin_v5_core
DO $probe$
BEGIN
  PERFORM public.fn_wheel_spin_v5_core(gen_random_uuid(),gen_random_uuid(),'probe',100,'welcome',NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_wheel_state_v2
DO $probe$
BEGIN
  PERFORM public.fn_wheel_state_v2(gen_random_uuid(),100);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-exempt: public.fn_horse_diamond_spins only the engine's role may call it (it raises for any other caller); the change is one endpoint name, checked against its md5 preimage above, and the isolated harness spins horses through it
-- @probe-for: public.fn_wheel_diamond_cards_pick
DO $probe$
BEGIN
  PERFORM public.fn_wheel_diamond_cards_pick(gen_random_uuid(),1::smallint);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_wheel_bonus_guarantee
DO $probe$
BEGIN
  PERFORM public.fn_wheel_bonus_guarantee(a) FROM public.wheel_bonus_awards a ORDER BY a.created_at DESC LIMIT 5;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_crash_start
DO $probe$
BEGIN
  PERFORM public.fn_crash_start(gen_random_uuid(),gen_random_uuid(),'probe',100,NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_crash_round_result
DO $probe$
BEGIN
  PERFORM public.fn_crash_round_result(c) FROM public.crash_rounds c ORDER BY c.created_at DESC LIMIT 5;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_wheel_bonus_state
DO $probe$
BEGIN
  PERFORM public.fn_wheel_bonus_state(gen_random_uuid(),'crash',false,NULL,NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_diamond_game_state
DO $probe$
BEGIN
  PERFORM public.fn_diamond_game_state(gen_random_uuid(),'crash');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $proof$
BEGIN
 IF public.fn_diamond_spins_worst_played_return()>0.99994 THEN
  RAISE EXCEPTION 'Contract 6 worst played return is %',public.fn_diamond_spins_worst_played_return(); END IF;
 IF public.fn_crash_point_cents_v7(281474976710655,1,.5,1.5)<>155 OR public.fn_crash_point_cents_v7(0,1,.5,1.5)<>2000 THEN
  RAISE EXCEPTION 'Crash v7 point proof failed'; END IF;
END $proof$;
COMMIT;
