CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_admit(p_table_id uuid, p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE t public.tables%ROWTYPE; n integer; cap integer; human boolean; empty boolean;
 funded_move boolean; releases_source boolean; neutral_swap boolean; policy_enabled boolean;
 called boolean; own_seating boolean; reserved integer:=0;
 now_at timestamptz:=clock_timestamp(); pace public.cash_hourly_table_starts%ROWTYPE;
BEGIN
 SELECT * INTO t FROM public.tables WHERE id=p_table_id;
 IF NOT FOUND OR t.tournament_id IS NOT NULL OR coalesce(t.is_spins,false) THEN RETURN; END IF;
 policy_enabled:=public.fn_cash_hourly_table_enabled();
 -- A first human seat and boundary close share this lock. Existing stack,
 -- settlement and departure updates bypass this function in the caller.
 SELECT * INTO t FROM public.tables WHERE id=p_table_id FOR NO KEY UPDATE;
 IF policy_enabled AND (t.status='closed' OR t.lifecycle='closed') THEN
  RAISE EXCEPTION 'cash_hourly_table_closed' USING ERRCODE='42501'; END IF;
 -- The original atomic swap temporarily clears BOTH old chairs first. Its
 -- reciprocal, ready, unexpired plans prove a headcount-neutral exchange;
 -- never mistake that temporary empty state for a newly started game.
 SELECT coalesce(public.fn_caller_is_engine(),false)
 AND current_setting('app.cash_seat_move',true)='on' AND t.cluster_id IS NOT NULL
 AND EXISTS(SELECT 1 FROM public.cash_seat_moves m JOIN public.cash_seat_moves partner
 ON partner.id=m.swap_move_id AND partner.swap_move_id=m.id
 WHERE m.player_id=p_user_id AND m.to_table_id=t.id AND m.game_id=t.cluster_id
 AND partner.game_id=m.game_id AND partner.from_table_id=m.to_table_id
 AND partner.to_table_id=m.from_table_id AND partner.player_id<>m.player_id
 AND m.state='pending' AND partner.state='pending'
 AND m.ready_at IS NOT NULL AND partner.ready_at IS NOT NULL
 AND m.expires_at>now_at AND partner.expires_at>now_at) INTO neutral_swap;
 IF neutral_swap THEN RETURN; END IF;
 SELECT NOT EXISTS(SELECT 1 FROM public.table_seats WHERE table_id=p_table_id AND left_at IS NULL)
 INTO empty;
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user_id AND is_horse) THEN
  IF empty AND EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user_id AND is_horse IS FALSE) THEN
   INSERT INTO public.cash_hourly_table_origins(table_id,human_started) VALUES(p_table_id,true)
   ON CONFLICT(table_id) DO UPDATE SET human_started=true;
  END IF;
  RETURN;
 END IF;
 IF empty THEN
  INSERT INTO public.cash_hourly_table_origins(table_id,human_started) VALUES(p_table_id,false)
  ON CONFLICT(table_id) DO UPDATE SET human_started=false;
 END IF;
 -- Origin follows actual first seating across cold starts/older rollbacks;
 -- capacity and arrival restrictions still remain inactive for that leader.
 IF NOT policy_enabled THEN RETURN; END IF;
 -- EVERY CASH DOOR HONOURS THE HUMAN WAIT (20261202040731).
 SELECT EXISTS(SELECT 1 FROM public.table_seats s LEFT JOIN public.profiles p ON p.id=s.user_id
 WHERE s.table_id=p_table_id AND s.left_at IS NULL AND p.is_horse IS DISTINCT FROM true)
 OR public.fn_cash_table_holds_its_human(p_table_id, now_at) INTO human;
 -- One-way funded moves into established games keep their ordinary behavior.
 -- An assembling game still admits one arrival per window, whoever funds it.
 -- The original one-way executor inserts before releasing its source chair.
 SELECT coalesce(public.fn_caller_is_engine(),false)
 AND current_setting('app.cash_seat_move',true)='on' AND t.cluster_id IS NOT NULL
 AND EXISTS(SELECT 1 FROM public.table_seats s JOIN public.tables src ON src.id=s.table_id
 WHERE s.user_id=p_user_id AND s.left_at IS NULL AND src.id<>t.id
 AND src.cluster_id=t.cluster_id AND src.tournament_id IS NULL AND NOT coalesce(src.is_spins,false))
 INTO funded_move;
 IF funded_move AND NOT empty
 AND NOT EXISTS(SELECT 1 FROM public.cash_hourly_table_starts WHERE table_id=t.id)
 AND EXISTS(SELECT 1 FROM public.table_seats s JOIN public.profiles p ON p.id=s.user_id
 WHERE s.table_id=t.id AND s.left_at IS NULL AND p.is_horse) THEN RETURN; END IF;
 SELECT coalesce(funded_move,false) AND EXISTS(
 SELECT 1 FROM public.table_seats s JOIN public.tables src ON src.id=s.table_id
 WHERE s.user_id=p_user_id AND s.left_at IS NULL AND src.id<>t.id AND src.cluster_id=t.cluster_id
 AND NOT EXISTS(SELECT 1 FROM public.table_seats other WHERE other.table_id=src.id
 AND other.left_at IS NULL AND other.id<>s.id)) INTO releases_source;
 -- THE GAME'S OWN SEATING IS NOT PACED (20261123013241). A name the list called
 -- to THIS table (a live hold fn_offer_open_seat wrote) and a sanctioned move
 -- inside the game (must-move, a feeder start's bump, a break) are the game's
 -- own seating, already spaced by the game itself: one name per table at a
 -- time, a move at a hand boundary. The 2-4 minute arrival and start clocks
 -- space the fleet's own unsolicited purchases; refusing a called name lapsed
 -- its sixty-second hold and took it off the list, and refusing a bump
 -- abandoned the feeder. The table cap still applies to both.
 SELECT EXISTS(SELECT 1 FROM public.table_waitlist h WHERE h.table_id=p_table_id AND h.user_id=p_user_id
 AND h.status='notified' AND coalesce(h.hold_expires_at,h.notified_at+interval '60 seconds')>now_at) INTO called;
 own_seating:=coalesce(funded_move,false) OR called;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('cash_hourly_table_capacity',0)) THEN
  RAISE EXCEPTION 'cash_hourly_table_capacity_busy' USING ERRCODE='55P03'; END IF;
 -- EVERY CASH DOOR HONOURS POOL PACKING (20261202040731): stale cycle
 -- admissions cannot anchor a Horse onto a sparser Lightning pool table.
 IF NOT coalesce(funded_move,false) AND public.fn_lightning_pool_prefers_another_table(p_table_id) THEN
  RAISE EXCEPTION 'cash_hourly_lightning_pool_prefers_fuller' USING ERRCODE='42501'; END IF;
 IF NOT human THEN
  SELECT table_cap INTO STRICT cap FROM public.fn_cash_hourly_table_range();
  SELECT count(*) INTO n FROM public.fn_cash_hourly_table_capacity_census();
  -- AN OPENING FEEDER HOLDS ITS SLOT (20261123013241). The opener admitted it on
  -- the census plus every empty opening feeder (fn_cash_hourly_feeder_admissible);
  -- a new start counts the same reservations, other than its own table, so an
  -- unrelated start cannot take the slot before the feeder's first player sits.
  IF empty THEN
   SELECT count(*) INTO reserved FROM public.tables tb
    WHERE tb.cluster_id IS NOT NULL AND tb.role='feeder' AND tb.lifecycle='opening'
      AND tb.status IN('waiting','running','active') AND NOT coalesce(tb.is_deleted,false)
      AND tb.tournament_id IS NULL AND NOT coalesce(tb.is_spins,false)
      AND NOT EXISTS(SELECT 1 FROM public.table_seats ts WHERE ts.table_id=tb.id AND ts.left_at IS NULL)
      AND tb.id<>p_table_id;
  END IF;
  IF (empty AND n+reserved-CASE WHEN releases_source THEN 1 ELSE 0 END>=cap) THEN
   -- A MORE PLAYED GAME TAKES THE SLOT OF A LESS PLAYED ONE (20261129225316):
   -- the worst kept Horse-only table then ranks past the cap and closes at its
   -- own hand boundary.
   IF NOT coalesce((SELECT pl.yields FROM public.fn_cash_hourly_slot_plan() pl
                     WHERE pl.table_id=p_table_id AND NOT pl.occupied), false) THEN
    RAISE EXCEPTION 'cash_hourly_table_cap_reached:%',cap USING ERRCODE='42501'; END IF;
  ELSIF NOT empty AND public.fn_cash_hourly_table_excess(p_table_id) THEN
   RAISE EXCEPTION 'cash_hourly_table_cap_reached:%',cap USING ERRCODE='42501'; END IF;
  IF empty THEN
   -- A feeder the opener admitted starts with its first called name or bump;
   -- that start still restarts the floor clock for every other start.
   IF NOT (own_seating AND t.cluster_id IS NOT NULL AND t.role='feeder')
      AND EXISTS(SELECT 1 FROM public.cash_hourly_table_pacing WHERE scope='floor' AND next_open_at>now_at) THEN
    RAISE EXCEPTION 'cash_hourly_table_start_paced' USING ERRCODE='42501'; END IF;
   UPDATE public.cash_hourly_table_pacing SET next_open_at=greatest(next_open_at,now_at+public.fn_cash_hourly_table_delay(p_table_id))
    WHERE scope='floor';
  END IF;
 END IF;
 -- Every NEW game builds its Horse seats individually over 2-4 minute gaps.
 -- A human who starts an empty table grants only THAT table the cap exception.
 -- Once established, ordinary replenishment keeps its existing behavior.
 IF empty OR NOT EXISTS(SELECT 1 FROM public.table_seats s JOIN public.profiles p ON p.id=s.user_id
                        WHERE s.table_id=p_table_id AND s.left_at IS NULL AND p.is_horse) THEN
  INSERT INTO public.cash_hourly_table_starts(table_id,started_at,next_horse_at)
  VALUES(p_table_id,now_at,'-infinity') ON CONFLICT(table_id) DO NOTHING;
 END IF;
 SELECT * INTO pace FROM public.cash_hourly_table_starts WHERE table_id=p_table_id;
 IF FOUND THEN
  IF pace.next_horse_at>now_at AND NOT own_seating THEN
   RAISE EXCEPTION 'cash_hourly_horse_arrival_paced' USING ERRCODE='42501'; END IF;
  IF (SELECT count(*) FROM public.table_seats WHERE table_id=p_table_id AND left_at IS NULL)+1>=t.max_players THEN
   DELETE FROM public.cash_hourly_table_starts WHERE table_id=p_table_id;
  ELSE
   UPDATE public.cash_hourly_table_starts SET next_horse_at=greatest(next_horse_at,now_at+public.fn_cash_hourly_table_delay(p_table_id))
    WHERE table_id=p_table_id;
  END IF;
 END IF;
END;
$function$;
