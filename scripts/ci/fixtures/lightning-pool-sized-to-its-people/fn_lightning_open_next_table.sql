CREATE OR REPLACE FUNCTION public.fn_lightning_open_next_table(p_game_id uuid, p_eligible integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
-- A LIGHTNING POOL OPENS ITS NEXT TABLE (20261130015136). Called from the
-- pool-mode stand-down of fn_cash_cluster_tick_uncapped with the full table's
-- buyer probe. One more live table, opened as the join door opens it, when
-- every chair is taken, two Horses are buyers and the hourly cap admits the
-- game's next table. Lock-free until it is about to open; then the join
-- door's lock, never waited for.
DECLARE
  v_mode text;
  v_table uuid;
  v_sqlstate text;
  v_message text;
BEGIN
  IF coalesce(p_eligible, 0) < 2 THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'fewer_than_two_buyers');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cash_games cg
                  WHERE cg.id = p_game_id AND coalesce(cg.enabled, false)
                    AND coalesce(cg.lightning_enabled, false) AND cg.cluster_mode = 'lightning') THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'not_a_lightning_pool');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tables tb
                  WHERE tb.cluster_id = p_game_id AND coalesce(tb.is_deleted, false) = false
                    AND tb.status IN ('waiting', 'running', 'active') AND tb.lifecycle = 'live') THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'no_live_table');
  END IF;
  -- The join door's chair test (fn_cash_game_join, LIGHTNING NEVER QUEUES).
  IF EXISTS (SELECT 1 FROM public.tables tb
              WHERE tb.cluster_id = p_game_id AND coalesce(tb.is_deleted, false) = false
                AND tb.status IN ('waiting', 'running', 'active') AND tb.lifecycle IN ('live', 'opening')
                AND public.fn_cash_game_open_seats(tb.id) > 0) THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'a_chair_is_open');
  END IF;
  IF NOT public.fn_cash_hourly_feeder_admissible(p_game_id) THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'hourly_cap');
  END IF;

  -- The join door's lock, never waited for.
  SELECT cg.cluster_mode INTO v_mode FROM public.cash_games cg
   WHERE cg.id = p_game_id FOR NO KEY UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'game_row_busy');
  END IF;
  IF v_mode IS DISTINCT FROM 'lightning' THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'not_a_lightning_pool');
  END IF;
  -- Again under the lock: a join that committed a moment ago may have opened one.
  IF EXISTS (SELECT 1 FROM public.tables tb
              WHERE tb.cluster_id = p_game_id AND coalesce(tb.is_deleted, false) = false
                AND tb.status IN ('waiting', 'running', 'active') AND tb.lifecycle IN ('live', 'opening')
                AND public.fn_cash_game_open_seats(tb.id) > 0) THEN
    RETURN jsonb_build_object('opened', false, 'reason', 'a_chair_is_open');
  END IF;

  BEGIN
    v_table := public.fn_cash_cluster_open_table(p_game_id, 'feeder', NULL, 'live', NULL);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
    RETURN jsonb_build_object('opened', false, 'reason', 'open_failed',
                              'sqlstate', v_sqlstate, 'message', v_message);
  END;
  INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload)
  VALUES (p_game_id, v_table, 'lightning_table_opened_for_buyers',
          jsonb_build_object('eligible_horses', p_eligible));
  RETURN jsonb_build_object('opened', true, 'table_id', v_table);
END
$function$;
