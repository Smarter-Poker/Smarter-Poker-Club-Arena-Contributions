-- Over a grid of satellites: the projection (entry open, then closed) equals
-- the plan the materializer freezes, and next_seat_gap is exact. Prints PASS
-- with the case count, or raises naming the first mismatch.
DO $check$
DECLARE
  v_target uuid := gen_random_uuid();
  v_pool numeric;
  v_ticket numeric;
  v_configured integer;
  v_field integer;
  v_id uuid;
  v_open jsonb;
  v_closed jsonb;
  v_frozen jsonb;
  v_mat jsonb;
  v_cases integer := 0;
  v_gaps integer := 0;
  v_more jsonb;
  v_less jsonb;
BEGIN
  INSERT INTO public.tournaments(id, status, variant, tournament_type)
  VALUES (v_target, 'REGISTERING', 'mtt', 'MTT');

  FOREACH v_pool IN ARRAY ARRAY[0, 0.5, 10, 24.99, 25, 49.5, 75, 100, 435.5, 477, 1000.37]::numeric[] LOOP
  FOREACH v_ticket IN ARRAY ARRAY[0, 25, 33.33, 200]::numeric[] LOOP
  FOREACH v_configured IN ARRAY ARRAY[0, 1, 2, 3]::integer[] LOOP
  FOREACH v_field IN ARRAY ARRAY[1, 2, 3, 9, 40]::integer[] LOOP
    -- The materializer refuses an unfunded guarantee; those never freeze.
    CONTINUE WHEN v_pool + 0.005 < round(LEAST(v_field, v_configured) * v_ticket, 2);
    v_id := gen_random_uuid();
    INSERT INTO public.tournaments(id, status, variant, tournament_type, satellite_target_id,
                                   satellite_seats, prize_pool, prize_pool_finalized)
    VALUES (v_id, 'RUNNING', 'satellite', 'SATELLITE', v_target, v_configured, v_pool, false);
    INSERT INTO public.tournament_players(tournament_id)
    SELECT v_id FROM generate_series(1, v_field);
    INSERT INTO public.tournament_satellite_economic_snapshots(
      tournament_id, target_tournament_id, configured_seats, ticket_value)
    VALUES (v_id, v_target, v_configured, v_ticket);

    v_open := public.fn_ca_satellite_projected_plan(v_id);
    IF (v_open->>'provisional')::boolean IS NOT TRUE THEN
      RAISE EXCEPTION 'open projection not provisional: %', v_open;
    END IF;

    UPDATE public.tournaments SET prize_pool_finalized = true WHERE id = v_id;
    INSERT INTO public.tournament_entry_close_receipts VALUES (v_id, v_pool, now());
    v_closed := public.fn_ca_satellite_projected_plan(v_id);
    IF (v_closed->>'provisional')::boolean IS NOT FALSE THEN
      RAISE EXCEPTION 'closed projection still provisional: %', v_closed;
    END IF;

    v_mat := public.fn_materialize_satellite_entitlements_locked(v_id);
    IF (v_mat->>'ok')::boolean IS NOT TRUE OR (v_mat->>'ready')::boolean IS NOT TRUE THEN
      RAISE EXCEPTION 'materializer refused pool % ticket % configured % field %: %',
        v_pool, v_ticket, v_configured, v_field, v_mat;
    END IF;
    v_frozen := public.fn_ca_satellite_award_plan(v_id);

    IF (v_frozen->>'ready')::boolean IS TRUE THEN
      IF (v_open->>'seats')::int IS DISTINCT FROM (v_frozen->>'seats')::int
         OR (v_open->>'remainder_value')::numeric IS DISTINCT FROM (v_frozen->>'remainder_value')::numeric
         OR (v_open->>'remainder_position')::int IS DISTINCT FROM (v_frozen->>'remainder_position')::int
         OR (v_open->>'source_pool')::numeric IS DISTINCT FROM (v_frozen->>'source_pool')::numeric
         OR (v_closed - 'provisional' - 'next_seat_gap') IS DISTINCT FROM (v_open - 'provisional' - 'next_seat_gap') THEN
        RAISE EXCEPTION 'projection % / % differs from frozen % (pool % ticket % configured % field %)',
          v_open, v_closed, v_frozen, v_pool, v_ticket, v_configured, v_field;
      END IF;
      IF (v_frozen->>'seats')::int > 0
         AND (v_open->>'ticket_value')::numeric IS DISTINCT FROM (v_frozen->>'ticket_value')::numeric THEN
        RAISE EXCEPTION 'ticket differs: % vs %', v_open, v_frozen;
      END IF;
    ELSE
      -- Nothing frozen (an empty pool): the projection must pay nothing.
      IF (v_open->>'seats')::int <> 0 OR (v_open->>'remainder_value')::numeric <> 0 THEN
        RAISE EXCEPTION 'projection pays % where nothing froze', v_open;
      END IF;
    END IF;

    IF v_open->>'next_seat_gap' IS NOT NULL THEN
      v_more := public.fn_ca_satellite_plan_from_pool(
        v_pool + (v_open->>'next_seat_gap')::numeric, v_ticket, v_configured, v_field);
      v_less := public.fn_ca_satellite_plan_from_pool(
        v_pool + (v_open->>'next_seat_gap')::numeric - 0.01, v_ticket, v_configured, v_field);
      IF (v_more->>'seats')::int <> (v_open->>'seats')::int + 1
         OR ((v_open->>'next_seat_gap')::numeric > 0
             AND (v_less->>'seats')::int <> (v_open->>'seats')::int) THEN
        RAISE EXCEPTION 'next_seat_gap wrong for %: more %, less %', v_open, v_more, v_less;
      END IF;
      v_gaps := v_gaps + 1;
    END IF;
    v_cases := v_cases + 1;
  END LOOP; END LOOP; END LOOP; END LOOP;

  IF v_cases < 300 OR v_gaps < 100 THEN
    RAISE EXCEPTION 'grid too small: % cases, % gaps', v_cases, v_gaps;
  END IF;
  RAISE NOTICE 'cases %', v_cases;
  PERFORM set_config('sat.cases', v_cases::text, false);
  PERFORM set_config('sat.gaps', v_gaps::text, false);
END
$check$;
SELECT 'PASS satellite projection equals the frozen plan: '
       || current_setting('sat.cases') || ' satellites, '
       || current_setting('sat.gaps') || ' exact next-seat gaps';
