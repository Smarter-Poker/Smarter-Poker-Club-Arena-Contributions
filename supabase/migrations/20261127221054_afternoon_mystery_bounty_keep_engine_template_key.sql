DO $mig$
DECLARE v_def text;
  v_old text := '"fixedBoard": "Afternoon Mystery Bounty (PLO5)"';
  v_new text := '"fixedBoard": "Union Mystery Bounty (PLO5)"';
BEGIN
  SELECT pg_get_functiondef('public.fn_ca_midway_weekly_catalog()'::regprocedure) INTO v_def;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'expected exactly one renamed fixedBoard key';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
END $mig$;

UPDATE public.tournament_schedules SET updated_at = now()
 WHERE id = '574129d4-2592-4732-856e-144bb51bc9f4';

UPDATE public.tournament_schedules SET active = false, updated_at = now()
 WHERE id = 'f267fb55-1e15-4ef9-b885-b0bcfb28e94d';