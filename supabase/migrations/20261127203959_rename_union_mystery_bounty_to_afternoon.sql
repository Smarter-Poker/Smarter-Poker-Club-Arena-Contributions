DO $mig$
DECLARE v_def text;
BEGIN
  SELECT pg_get_functiondef('public.fn_ca_midway_weekly_catalog()'::regprocedure) INTO v_def;
  IF strpos(v_def, 'Union Mystery Bounty') = 0 THEN RAISE EXCEPTION 'catalog no longer contains Union Mystery Bounty'; END IF;
  EXECUTE replace(v_def, 'Union Mystery Bounty', 'Afternoon Mystery Bounty');
END $mig$;

UPDATE public.tournament_schedules SET updated_at = now()
 WHERE id IN (SELECT (value->>'id')::uuid FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog())
              WHERE value::text ILIKE '%Afternoon Mystery Bounty%');