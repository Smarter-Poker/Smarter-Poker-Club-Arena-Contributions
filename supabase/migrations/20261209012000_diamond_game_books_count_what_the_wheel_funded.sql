-- Diamond game books count what the wheel funded (Dan, 2026-12-08: check for
-- every bug, gap and wiring issue in Diamond Spins and harden it).
--
-- Every earned game is funded by the wheel: the diamonds a paid spin takes in
-- are credited to the game's pool as wheel_allocated_diamonds, and the game
-- doors (fn_crash_start, fn_crash_decide, fn_diamond_game_cap_cents,
-- fn_wheel_state_v2) already measure "taken in" as intake_diamonds plus
-- wheel_allocated_diamonds. The two readers below measured direct intake only,
-- so the operator console reported Crash at a 2,418% realized return, its
-- house take as a loss, and its exposure as 24,000 chips over, and the metrics
-- invariant would have raised a false critical drift incident once a pool's
-- payouts passed direct intake plus the allowance (Mines was already past it
-- on that wrong measure). Both now read the doors' own figure. Reporting only:
-- no balance, reservation or payout changes.
-- @live-proof: position('wheel_allocated_diamonds' in pg_get_functiondef('public.fn_diamond_game_metrics(uuid,text)'::regprocedure))>0
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';

DO $patch$
DECLARE item record; body text; taken constant text:='(pool.intake_diamonds+COALESCE(pool.wheel_allocated_diamonds,0))';
BEGIN
 -- Exact production preimages.
 IF md5(pg_get_functiondef('public.fn_diamond_game_metrics(uuid,text)'::regprocedure))<>'5ec4ca01b885f3040f73a7bd87ec5186'
  -- 0dc3dfc4 is the live state body. 9f913030 is the last post-image any
  -- migration declared for it (20261012140447); later patches, including
  -- 20261208213000, did not declare theirs, so the static collision checker
  -- still believes it. The exact-text counts below remain the real gate.
  OR md5(pg_get_functiondef('public.fn_diamond_game_state(uuid,text)'::regprocedure)) NOT IN ('0dc3dfc4dc57550691947d9b113004c4','9f9130305c7df2a922e32d280883b11b') THEN
  RAISE EXCEPTION 'Diamond game book preimage differs'; END IF;

 -- The metrics read the pool's taken-in figure in nine places, every one of
 -- them the same quantity: replace each.
 body:=pg_get_functiondef('public.fn_diamond_game_metrics(uuid,text)'::regprocedure);
 IF (length(body)-length(replace(body,'pool.intake_diamonds','')))/length('pool.intake_diamonds')<>9 THEN
  RAISE EXCEPTION 'Metrics intake preimage differs'; END IF;
 EXECUTE replace(body,'pool.intake_diamonds',taken);

 -- The state reports raw intake and allocation separately (kept), and reads
 -- taken-in for intake_chips and realized_rtp.
 body:=pg_get_functiondef('public.fn_diamond_game_state(uuid,text)'::regprocedure);
 FOR item IN SELECT * FROM (VALUES
  ($o$'intake_chips', round(COALESCE(pool.intake_diamonds, 0)::numeric / v_rate, 2),$o$,
   $n$'intake_chips', round(COALESCE((pool.intake_diamonds+COALESCE(pool.wheel_allocated_diamonds,0)), 0)::numeric / v_rate, 2),$n$),
  ($o$'realized_rtp', CASE WHEN COALESCE(pool.intake_diamonds, 0) > 0$o$,
   $n$'realized_rtp', CASE WHEN COALESCE((pool.intake_diamonds+COALESCE(pool.wheel_allocated_diamonds,0)), 0) > 0$n$),
  ($o$/ (pool.intake_diamonds::numeric / v_rate), 4) END),$o$,
   $n$/ ((pool.intake_diamonds+COALESCE(pool.wheel_allocated_diamonds,0))::numeric / v_rate), 4) END),$n$)
 ) x(old,new) LOOP
  IF (length(body)-length(replace(body,item.old,'')))/length(item.old)<>1 THEN
   RAISE EXCEPTION 'State intake preimage differs: %',item.old; END IF;
  body:=replace(body,item.old,item.new);
 END LOOP;
 EXECUTE body;

 -- Nothing in either reader measures taken-in without the wheel's allocation.
 IF pg_get_functiondef('public.fn_diamond_game_metrics(uuid,text)'::regprocedure) ~ '[^+(]pool\.intake_diamonds[^+]'
  OR pg_get_functiondef('public.fn_diamond_game_state(uuid,text)'::regprocedure) ~ 'round\(COALESCE\(pool\.intake_diamonds, 0\)' THEN
  RAISE EXCEPTION 'A Diamond game book still reads direct intake as taken in'; END IF;
END $patch$;

-- Declare the post-images, so a later migration that pins these bodies is
-- checked against what is really installed. This includes the seven functions
-- 20261208213000 patched without declaring their post-images (the gap that
-- left the collision checker stale); this migration does not change them.
DO $post_images$
BEGIN
 IF md5(pg_get_functiondef('public.fn_diamond_game_metrics(uuid,text)'::regprocedure)) IS DISTINCT FROM '774e37c55c1f5cad056ce2a7dba424d6' THEN
  RAISE EXCEPTION 'Post-image differs for public.fn_diamond_game_metrics(uuid,text)'; END IF;
 IF md5(pg_get_functiondef('public.fn_diamond_game_state(uuid,text)'::regprocedure)) IS DISTINCT FROM 'f94dccbf6d9ab44d86d67f8d41d12e05' THEN
  RAISE EXCEPTION 'Post-image differs for public.fn_diamond_game_state(uuid,text)'; END IF;
 IF md5(pg_get_functiondef('public.fn_crash_start(uuid,uuid,text,bigint,integer)'::regprocedure)) IS DISTINCT FROM '6dc16f07a541312851244ad4163596d0' THEN
  RAISE EXCEPTION 'Post-image differs for public.fn_crash_start(uuid,uuid,text,bigint,integer)'; END IF;
 IF md5(pg_get_functiondef('public.fn_crash_round_result(crash_rounds)'::regprocedure)) IS DISTINCT FROM '2759596465c9bcc4330455917f3807a0' THEN
  RAISE EXCEPTION 'Post-image differs for public.fn_crash_round_result(crash_rounds)'; END IF;
 IF md5(pg_get_functiondef('public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid)'::regprocedure)) IS DISTINCT FROM 'f95a10618920481e1cef1e21c4cbc6bf' THEN
  RAISE EXCEPTION 'Post-image differs for public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid)'; END IF;
 IF md5(pg_get_functiondef('public.fn_wheel_state_v2(uuid,bigint)'::regprocedure)) IS DISTINCT FROM '30b6a1b6cc44ecf239be24554885e7b6' THEN
  RAISE EXCEPTION 'Post-image differs for public.fn_wheel_state_v2(uuid,bigint)'; END IF;
 IF md5(pg_get_functiondef('public.fn_horse_diamond_spins(uuid,text,jsonb)'::regprocedure)) IS DISTINCT FROM '8f12c14072e848f1069b33e10ae5f072' THEN
  RAISE EXCEPTION 'Post-image differs for public.fn_horse_diamond_spins(uuid,text,jsonb)'; END IF;
 IF md5(pg_get_functiondef('public.fn_wheel_diamond_cards_pick(uuid,smallint)'::regprocedure)) IS DISTINCT FROM '86536cca07da0f987d7c1ac00927057f' THEN
  RAISE EXCEPTION 'Post-image differs for public.fn_wheel_diamond_cards_pick(uuid,smallint)'; END IF;
 IF md5(pg_get_functiondef('public.fn_wheel_bonus_guarantee(wheel_bonus_awards)'::regprocedure)) IS DISTINCT FROM '6b7b6825018be6c6f9051706d8121754' THEN
  RAISE EXCEPTION 'Post-image differs for public.fn_wheel_bonus_guarantee(wheel_bonus_awards)'; END IF;
END $post_images$;

-- @probe-for: public.fn_diamond_game_metrics
DO $probe$
BEGIN
  PERFORM public.fn_diamond_game_metrics(gen_random_uuid(),'crash');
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
COMMIT;
