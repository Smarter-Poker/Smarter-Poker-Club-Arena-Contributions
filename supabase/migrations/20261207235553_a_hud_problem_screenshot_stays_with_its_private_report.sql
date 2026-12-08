-- Optional private screenshots for the existing HUD report. No rollout settings, funds, or engine state change.
-- @live-proof: to_regclass('public.player_hud_report_screenshots') IS NOT NULL AND to_regprocedure('public.fn_player_hud_report_with_screenshot(uuid,bigint,uuid,text,jsonb,uuid,text)') IS NOT NULL AND to_regprocedure('public.fn_player_hud_staff_report_screenshot(bigint)') IS NOT NULL AND NOT has_table_privilege('authenticated', 'public.player_hud_report_screenshots', 'SELECT') AND NOT has_function_privilege('anon', 'public.fn_player_hud_staff_report_screenshot(bigint)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS public.player_hud_report_screenshots (
  report_id bigint PRIMARY KEY REFERENCES public.player_hud_problem_reports(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  request_id uuid NOT NULL,
  png bytea NOT NULL CHECK (octet_length(png) BETWEEN 67 AND 262144),
  UNIQUE (user_id, request_id)
);
ALTER TABLE public.player_hud_report_screenshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_hud_report_screenshots FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_player_hud_report_with_screenshot(
  p_table_id uuid, p_hand_number bigint, p_opponent_id uuid, p_message text, p_context jsonb,
  p_request_id uuid, p_png text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_image bytea;
  v_size int;
  v_offset int := 8;
  v_len int;
  v_chunk bytea;
  v_has_pixels boolean := false;
  v_id bigint;
  v_result jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'signed_out'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.player_hud_beta_users b WHERE b.user_id = v_uid)
     OR EXISTS (SELECT 1 FROM public.player_hud_revoked_users r WHERE r.user_id = v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'beta_only');
  END IF;
  IF p_request_id IS NULL OR jsonb_typeof(coalesce(p_context, '{}'::jsonb)) <> 'object' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_request');
  END IF;
  IF p_png IS NULL OR octet_length(p_png) NOT BETWEEN 92 AND 349528 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_screenshot');
  END IF;
  BEGIN
    v_image := decode(p_png, 'base64');
  EXCEPTION WHEN data_exception THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_screenshot');
  END;
  v_size := octet_length(v_image);
  IF v_size NOT BETWEEN 67 AND 262144 OR
     substring(v_image FROM 1 FOR 16) <> decode('89504e470d0a1a0a0000000d49484452','hex') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_screenshot');
  END IF;
  -- Canvas PNG only. Bound the image dimensions and every chunk, reject unknown chunks, trailing bytes,
  -- animations and text/EXIF metadata, and require image data. Only an image/png data URL is ever constructed.
  IF get_byte(v_image,16) + get_byte(v_image,17) + get_byte(v_image,20) + get_byte(v_image,21) <> 0 OR
     (get_byte(v_image,18)*256 + get_byte(v_image,19)) NOT BETWEEN 1 AND 1280 OR
     (get_byte(v_image,22)*256 + get_byte(v_image,23)) NOT BETWEEN 1 AND 1280 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_screenshot');
  END IF;
  WHILE v_offset + 12 <= v_size LOOP
    IF get_byte(v_image, v_offset) <> 0 THEN EXIT; END IF;
    v_len := get_byte(v_image,v_offset+1)*65536 + get_byte(v_image,v_offset+2)*256 + get_byte(v_image,v_offset+3);
    IF v_len > v_size - v_offset - 12 THEN EXIT; END IF;
    v_chunk := substring(v_image FROM v_offset+5 FOR 4);
    IF v_chunk = 'IEND'::bytea THEN
      IF v_offset + 12 = v_size AND v_len = 0 AND v_has_pixels AND
         substring(v_image FROM v_size-3 FOR 4) = decode('ae426082','hex') THEN
        v_offset := v_size;
      END IF;
      EXIT;
    ELSIF v_chunk = 'IDAT'::bytea THEN
      v_has_pixels := v_has_pixels OR v_len > 0;
    ELSIF NOT ((v_offset = 8 AND v_chunk = 'IHDR'::bytea) OR
       v_chunk IN ('PLTE'::bytea,'tRNS'::bytea,'pHYs'::bytea,'sRGB'::bytea,'sBIT'::bytea,'gAMA'::bytea,'cHRM'::bytea,'cICP'::bytea,'iCCP'::bytea)) THEN
      EXIT;
    END IF;
    v_offset := v_offset + v_len + 12;
  END LOOP;
  IF v_offset <> v_size OR v_chunk IS DISTINCT FROM 'IEND'::bytea THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_screenshot');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('player_hud_report_problem'), hashtext(v_uid::text));
  SELECT s.report_id INTO v_id FROM public.player_hud_report_screenshots s
   WHERE s.user_id = v_uid AND s.request_id = p_request_id;
  IF FOUND THEN RETURN jsonb_build_object('ok', true, 'id', v_id); END IF;

  v_result := public.fn_player_hud_report_problem(p_table_id, p_hand_number, p_opponent_id, p_message,
                     p_context);
  IF v_result->>'ok' IS DISTINCT FROM 'true' THEN RETURN v_result; END IF;
  v_id := (v_result->>'id')::bigint;
  INSERT INTO public.player_hud_report_screenshots(report_id, user_id, request_id, png)
    VALUES (v_id, v_uid, p_request_id, v_image);
  RETURN v_result;
END $f$;

CREATE OR REPLACE FUNCTION public.fn_player_hud_staff_reports(p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_reports jsonb;
BEGIN
  IF v_uid IS NULL OR NOT coalesce(public.fn_is_platform_admin(), false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_staff');
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id,
           'user_id', r.user_id,
           'username', coalesce(p.username,
             public.fn_arena_name(p.alias, p.username, p.display_name, p.first_name, p.last_name, p.full_name)),
           'table_id', r.table_id,
           'hand_number', r.hand_number,
           'opponent_id', r.opponent_id,
           'message', r.message,
           'context', r.context,
           'has_screenshot', EXISTS(SELECT 1 FROM public.player_hud_report_screenshots s WHERE s.report_id = r.id),
           'created_at', r.created_at) ORDER BY r.created_at DESC, r.id DESC), '[]'::jsonb)
    INTO v_reports
    FROM (SELECT x.* FROM public.player_hud_problem_reports x ORDER BY x.created_at DESC, x.id DESC LIMIT v_limit) r
    LEFT JOIN public.profiles p ON p.id = r.user_id;

  RETURN jsonb_build_object('ok', true, 'reports', v_reports);
END $f$;

CREATE OR REPLACE FUNCTION public.fn_player_hud_staff_report_screenshot(p_report_id bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $f$
DECLARE v_png text;
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.fn_is_platform_admin(), false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_staff');
  END IF;
  SELECT replace(encode(s.png, 'base64'), chr(10), '') INTO v_png
    FROM public.player_hud_report_screenshots s WHERE s.report_id = p_report_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'missing_attachment'); END IF;
  RETURN jsonb_build_object('ok', true, 'png', v_png);
END $f$;

REVOKE ALL ON FUNCTION public.fn_player_hud_report_with_screenshot(uuid,bigint,uuid,text,jsonb,uuid,text),
  public.fn_player_hud_staff_reports(integer), public.fn_player_hud_staff_report_screenshot(bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_player_hud_report_with_screenshot(uuid,bigint,uuid,text,jsonb,uuid,text),
  public.fn_player_hud_staff_reports(integer), public.fn_player_hud_staff_report_screenshot(bigint) TO authenticated;

-- @probe-for: public.fn_player_hud_report_with_screenshot
-- @probe-for: public.fn_player_hud_staff_reports
-- @probe-for: public.fn_player_hud_staff_report_screenshot
DO $probe$
DECLARE
  v_user uuid := gen_random_uuid();
  v_req uuid := gen_random_uuid();
  -- A one-pixel PNG with WebKit's significant-bits color chunk.
  v_png text := 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAABHNCSVQICAgIfAhkiAAAAA1JREFUeJxjmLbiwX8ABxQDHu3Q+z8AAAAASUVORK5CYII=';
  v_result jsonb;
  v_id bigint;
  v_staff uuid;
BEGIN
  IF public.fn_player_hud_staff_report_screenshot(1)->>'reason' IS DISTINCT FROM 'not_staff' OR
     public.fn_player_hud_report_with_screenshot(NULL,NULL,NULL,'x','{}',v_req,v_png)->>'reason' IS DISTINCT FROM 'signed_out' THEN
    RAISE EXCEPTION 'HUD screenshot probe: signed out caller accepted';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  IF public.fn_player_hud_report_with_screenshot(NULL,NULL,NULL,'x','{}',v_req,v_png)->>'reason' IS DISTINCT FROM 'beta_only' THEN
    RAISE EXCEPTION 'HUD screenshot probe: non-beta caller accepted';
  END IF;
  INSERT INTO public.player_hud_beta_users(user_id) VALUES (v_user);
  IF public.fn_player_hud_staff_report_screenshot(1)->>'reason' IS DISTINCT FROM 'not_staff' OR
     public.fn_player_hud_report_with_screenshot(NULL,NULL,NULL,'x','{}',v_req,repeat('a',100))->>'reason' IS DISTINCT FROM 'invalid_screenshot' OR
     public.fn_player_hud_report_with_screenshot(NULL,NULL,NULL,'','{}',v_req,v_png)->>'reason' IS DISTINCT FROM 'invalid_request' THEN
    RAISE EXCEPTION 'HUD screenshot probe: invalid read or write accepted';
  END IF;
  v_result := public.fn_player_hud_report_with_screenshot(NULL,42,NULL,'probe','{}',v_req,v_png);
  v_id := (v_result->>'id')::bigint;
  IF v_id IS NULL OR public.fn_player_hud_report_with_screenshot(NULL,42,NULL,'probe','{}',v_req,v_png) IS DISTINCT FROM v_result OR
     NOT EXISTS (SELECT 1 FROM public.player_hud_report_screenshots WHERE report_id = v_id AND png = decode(v_png,'base64')) OR
     (SELECT count(*) FROM public.player_hud_problem_reports WHERE user_id=v_user) <> 1 THEN
    RAISE EXCEPTION 'HUD screenshot probe: valid report or retry lost its attachment';
  END IF;
  -- The schema rehearsal has no profiles. A populated deployment also proves the report list
  -- contains only the presence flag and a staff caller can retrieve the image separately.
  SELECT id INTO v_staff FROM public.profiles WHERE role IN ('admin', 'superadmin', 'god') ORDER BY id LIMIT 1;
  IF v_staff IS NOT NULL THEN
    PERFORM set_config('request.jwt.claim.sub', v_staff::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_staff, 'role', 'authenticated')::text, true);
    IF public.fn_player_hud_staff_report_screenshot(v_id)->>'png' IS DISTINCT FROM v_png OR
       NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.fn_player_hud_staff_reports(50)->'reports') r
                   WHERE (r->>'id')::bigint = v_id AND (r->>'has_screenshot')::boolean AND NOT (r ? 'png')) THEN
      RAISE EXCEPTION 'HUD screenshot probe: staff could not read the attachment privately';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
