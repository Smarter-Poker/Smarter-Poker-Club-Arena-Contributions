-- A cached Club Arena client asks 'shown' before displaying the check-in dialog.
-- Keep that request read-only and decline the presentation. Manual claims,
-- existing receipts, the Hub and Missions have separate actions.
-- @live-proof: (SELECT position($proof$IF p_lane = 'arena' AND p_action = 'shown' THEN$proof$ IN prosrc) > 0 AND position($proof$jsonb_build_object('canShow', false, 'newVisit', false, 'accepted', false)$proof$ IN prosrc) > 0 AND position('INSERT INTO smarter_private.daily_v1_shown' IN prosrc) = 0 FROM pg_proc WHERE oid = 'public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure)
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $migration$
DECLARE
  target CONSTANT regprocedure := 'public.sp_daily_rewards_v1(text,text,date,text,integer,text)'::regprocedure;
  expected_before CONSTANT text := 'ec857c2b91edb1de3ddb7746d0e18144';
  expected_after CONSTANT text := '6334eb3d4ed01afb0f46b0a43be454f9';
  old_branch CONSTANT text := $old$ ELSIF p_action='shown' AND p_lane='arena' THEN
   INSERT INTO smarter_private.daily_v1_shown VALUES(u,d) ON CONFLICT DO NOTHING; GET DIAGNOSTICS added=ROW_COUNT; can_show:=added=1;
$old$;
  rollout_read CONSTANT text := $anchor$ SELECT mode='active' INTO enabled FROM smarter_private.daily_v1_rollout;$anchor$;
  disabled_branch CONSTANT text := $new$ IF p_lane = 'arena' AND p_action = 'shown' THEN
  RETURN smarter_private.daily_v1_status(u, p_lane, d) || jsonb_build_object('canShow', false, 'newVisit', false, 'accepted', false);
 END IF;
$new$;
  body_hash text;
  definition text;
BEGIN
  SELECT md5(prosrc), pg_get_functiondef(oid)
    INTO STRICT body_hash, definition FROM pg_proc WHERE oid = target;
  IF body_hash = expected_after THEN RETURN; END IF;
  IF body_hash <> expected_before THEN
    RAISE EXCEPTION 'Daily rewards function has changed; review current definition before removing the prompt.';
  END IF;

  -- Replace only the automatic presentation path. The existing function
  -- signature, owner, privileges, security mode and settings are retained.
  EXECUTE replace(replace(definition, old_branch, ''), rollout_read, disabled_branch || rollout_read);
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = target) IS DISTINCT FROM expected_after THEN
    RAISE EXCEPTION 'Unexpected daily rewards function body after removing the prompt.';
  END IF;
END;
$migration$;

COMMIT;
