CREATE OR REPLACE FUNCTION public.fn_lightning_horse_admit_paced(p_table uuid, p_player uuid, p_now timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_game uuid;
  v_mode text;
  v_progress public.lightning_horse_admission%ROWTYPE;
  v_rescue uuid;
BEGIN
  SELECT g.id, g.cluster_mode INTO v_game, v_mode
    FROM public.tables t JOIN public.cash_games g ON g.id = t.cluster_id
   WHERE t.id = p_table AND g.enabled AND g.lightning_enabled;
  IF v_game IS NULL THEN RETURN; END IF;

  INSERT INTO public.lightning_horse_admission(game_id, next_admission_at)
  VALUES (v_game, p_now) ON CONFLICT (game_id) DO NOTHING;
  SELECT * INTO STRICT v_progress FROM public.lightning_horse_admission
   WHERE game_id = v_game FOR UPDATE;

  -- A lone person's first opponent belongs at that person's table.
  IF v_mode = 'must_move' THEN
    SELECT t.id INTO v_rescue
      FROM public.tables t JOIN public.table_seats s ON s.table_id = t.id
      LEFT JOIN public.profiles p ON p.id = s.user_id
     WHERE t.cluster_id = v_game AND NOT coalesce(t.is_deleted, false)
       AND coalesce(t.lifecycle, '') <> 'closed' AND s.left_at IS NULL
       AND s.user_id IS NOT NULL AND coalesce(s.stack, 0) > 0
       AND NOT coalesce(s.is_sitting_out, false) AND NOT coalesce(s.leave_pending, false)
     GROUP BY t.id HAVING count(DISTINCT s.user_id) = 1 AND bool_or(NOT coalesce(p.is_horse, false))
     ORDER BY t.id LIMIT 1;
    IF v_rescue IS NOT NULL AND p_table IS DISTINCT FROM v_rescue THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001',
        MESSAGE = 'LIGHTNING_ADMISSION_DEMAND: the heads-up opponent belongs at the waiting human table';
    END IF;
  END IF;

  IF p_now < v_progress.next_admission_at THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001',
      MESSAGE = 'LIGHTNING_ADMISSION_PACED: next individual arrival is not due';
  END IF;

  -- 70 to 90 whole seconds after THIS admission, in every pool, at any size.
  UPDATE public.lightning_horse_admission
     SET admitted_count = admitted_count + 1, last_admitted_at = p_now, last_player_id = p_player,
         next_admission_at = p_now + make_interval(secs => 70 + floor(random() * 21)::integer)
   WHERE game_id = v_game;
END
$function$;
