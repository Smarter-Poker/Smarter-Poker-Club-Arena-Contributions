DO $mig$
DECLARE v_def text; v_anchor text := E'        CONTINUE WHEN v_key = ''addon_break_minutes''';
BEGIN
  SELECT pg_get_functiondef('public.fn_guard_managed_game_lifecycle()'::regprocedure) INTO v_def;
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'guard anchor not unique';
  END IF;
  EXECUTE replace(v_def, v_anchor,
    E'        -- Operator display-name rename (name column only) before the event starts.\n'
 || E'        CONTINUE WHEN v_key = ''name''\n'
 || E'          AND current_user = ''postgres''\n'
 || E'          AND COALESCE(current_setting(''app.display_rename_rule'', true), '''') = ''on''\n'
 || E'          AND NEW.club_id IS NOT DISTINCT FROM OLD.club_id\n'
 || E'          AND jsonb_typeof(v_new_document -> v_key) = ''string''\n'
 || E'          AND btrim(v_new_document ->> v_key) <> ''''\n'
 || E'          AND upper(COALESCE(OLD.status, '''')) IN (''ANNOUNCED'', ''REGISTERING'');\n'
 || v_anchor);
END $mig$;

SELECT set_config('app.display_rename_rule', 'on', true);
UPDATE public.tournaments SET name = replace(name,'Union Mystery Bounty','Afternoon Mystery Bounty')
 WHERE name ILIKE 'Union Mystery Bounty%' AND status IN ('ANNOUNCED','REGISTERING');
UPDATE public.tournaments SET name = replace(name,'Union Mystery Bounty','Afternoon Mystery Bounty')
 WHERE name ILIKE 'Satellite Into Union Mystery Bounty%' AND status IN ('ANNOUNCED','REGISTERING');
SELECT set_config('app.display_rename_rule', 'off', true);