DO $mig$
DECLARE v_id uuid := 'eab6f974-05a9-4ba0-a331-0d66b4a3578c'; v_r jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.tournament_players WHERE tournament_id = v_id) THEN
    RAISE EXCEPTION 'duplicate % now has players; not cancelling', v_id;
  END IF;
  PERFORM smarter_private.cancellation_lane(v_id);
  PERFORM set_config('app.managed_game_lifecycle', 'on', true);
  v_r := public.atomic_cancel_tournament(v_id, '47965354-0e56-43ef-931c-ddaab82af765'::uuid);
  PERFORM set_config('app.managed_game_lifecycle', '', true);
  IF v_r->>'ok' IS DISTINCT FROM 'true' OR v_r->>'status' IS DISTINCT FROM 'CANCELLED' THEN
    RAISE EXCEPTION 'cancel of % failed: %', v_id, v_r;
  END IF;
END $mig$;