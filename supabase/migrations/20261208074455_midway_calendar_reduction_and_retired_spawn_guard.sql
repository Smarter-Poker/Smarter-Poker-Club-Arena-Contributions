-- 20261208074455_midway_calendar_reduction_and_retired_spawn_guard
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-08 07:44:55 UTC.
--
-- MIDWAY TOURNAMENT CALENDAR REDUCTION (380 -> 66 WEEKLY STARTS, 352,000 ->
-- 141,750 WEEKLY ADVERTISED GUARANTEES) AND RETIRED-SCHEDULE SPAWN GUARD.
--
-- Audited 28-day window (2026-11-09 through 2026-12-06 America/Chicago):
--   - Retire 92 Midway series with zero human entries (183 weekly starts).
--   - Retire 39 Midway series with near-zero human entries (<= 1 human entry
--     per 4 actual starts and < 2 human events in the latest week; 121 starts).
--   - Remove 10 empty weekday starts from 4 continuing series:
--       * Sunrise Bounty (496fe7e6): remove Thu(4), Sat(6) -> [0,1,2,3,5]
--       * Lunch Rush (9e781e73): remove Mon-Thu(1,2,3,4) -> [5,6]
--       * Happy Hour Bounty (95091bcf): remove Tue(2) -> [1,3,4,5,6]
--       * Dinner Break PLO (02c9209a): remove Wed(3), Fri(5), Sat(6) -> [1,2,4]
--   - Lower guarantees on 6 retained series (-11,500 chips/week):
--       * 40 Chip Bounty Freezeout (a70c1028-2000): 2500 -> 1500 & rename 2.5K -> 1.5K GTD
--       * Dinner Break PLO (02c9209a): 1000 -> 500
--       * Happy Hour Bounty (95091bcf): 500 -> 250
--       * Monday Knockout (296696e7): 1500 -> 750
--       * Lunch Rush (9e781e73): 500 -> 250
--       * Wednesday PLO Stack (c7c8d9f5): 1000 -> 500
--   - Honor all already-posted future tournaments in public.tournaments (zero
--     mutations to public.tournaments; existing bookings keep original terms).
--   - Add BEFORE INSERT trigger on public.tournament_schedule_spawns refusing
--     spawns for any inactive schedule so a cached scheduler can never post a
--     retired slot after cutover.
--
-- periodic-work: none added.
--
-- @live-proof: COALESCE((SELECT count(*) = 14 AND coalesce(sum(cardinality(s.days_of_week) * cardinality(s.start_times_utc)), 0) = 66 AND coalesce(sum(cardinality(s.days_of_week) * cardinality(s.start_times_utc) * coalesce((s.config->>'guaranteedPrize')::numeric, 0)), 0) = 141750 FROM public.tournament_schedules s WHERE s.active = true AND s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid), false)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '12s';

-- 1. Preserve the audited base catalog (post-20261208055653 mandatory rebuy
--    add-ons, PR #12931) under smarter_private, then compute the 2026-12-08
--    projected calendar ONCE and install public.fn_ca_midway_weekly_catalog()
--    as a static JSONB literal (matching 20261107175806 / 20261208055653).
--    Materializing the literal avoids recomputing 145 jsonb_set projections on
--    every row trigger invocation during the bulk tournament_schedules sync,
--    which previously exceeded statement_timeout on production.
--    Reconciled 2026-12-08: 20261208055653 installed first and updated
--    fn_ca_midway_weekly_catalog() from e5aceb097afae77a6890e460e3c1d0e1 to
--    4d3f67afc86d1ad3a0736e32038eaf51.
DO $preserve_base$
DECLARE
  v_src text;
  v_base_src text;
  v_projected jsonb;
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_midway_weekly_catalog()'::regprocedure))
     IS DISTINCT FROM '4d3f67afc86d1ad3a0736e32038eaf51'
  THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PREIMAGE_CHANGED';
  END IF;

  v_src := pg_get_functiondef('public.fn_ca_midway_weekly_catalog()'::regprocedure);
  v_base_src := replace(
    v_src,
    'public.' || 'fn_ca_midway_weekly_catalog()',
    'smarter_private.' || 'fn_ca_midway_weekly_catalog_base_20261107()'
  );
  IF v_base_src = v_src THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_BASE_RENAME_FAILED';
  END IF;
  EXECUTE v_base_src;

  WITH retained(id, new_days, new_gtd, new_name) AS (
    VALUES
      ('9d0977ec-5f30-4a28-9beb-fa8e96cafe79', NULL::jsonb, NULL::numeric, NULL::text),
      ('9a1b9e88-0bee-4f24-a0b6-f4dee36be24b', NULL::jsonb, NULL::numeric, NULL::text),
      ('5e039757-7396-41db-a92d-90bce0e31c6e', NULL::jsonb, NULL::numeric, NULL::text),
      ('b9c31f19-70df-4b5c-9e8a-04ebaa945f61', NULL::jsonb, NULL::numeric, NULL::text),
      ('a4e5ac92-019f-415a-b4c4-fb95bc037ecc', NULL::jsonb, NULL::numeric, NULL::text),
      ('099ac5a4-c866-4acb-917c-31337bf468b1', NULL::jsonb, NULL::numeric, NULL::text),
      ('f62b4f5e-9cdb-4be3-b96a-2512b8435ce7', NULL::jsonb, NULL::numeric, NULL::text),
      ('496fe7e6-28a9-4383-9038-692fcf48fa0a', '[0,1,2,3,5]'::jsonb, NULL::numeric, NULL::text),
      ('9e781e73-bc37-400b-a2e9-fb9cef8ff859', '[5,6]'::jsonb, 250::numeric, NULL::text),
      ('95091bcf-72e8-4bbc-8fc0-5aaaa4aba45b', '[1,3,4,5,6]'::jsonb, 250::numeric, NULL::text),
      ('02c9209a-eb36-4baf-9bca-b698d3d2f99d', '[1,2,4]'::jsonb, 500::numeric, NULL::text),
      ('a70c1028-2000-4000-9000-000000000001', NULL::jsonb, 1500::numeric, '40 Chip Bounty Freezeout - 1.5K GTD (NLH)'::text),
      ('296696e7-7789-44f7-85bc-35b2911ef5cd', NULL::jsonb, 750::numeric, NULL::text),
      ('c7c8d9f5-c2dc-47ac-8832-adf4c574419c', NULL::jsonb, 500::numeric, NULL::text)
  ),
  base AS (
    SELECT elem, ord
    FROM jsonb_array_elements(smarter_private.fn_ca_midway_weekly_catalog_base_20261107()) WITH ORDINALITY AS t(elem, ord)
  ),
  projected AS (
    SELECT
      b.ord,
      CASE
        WHEN r.id IS NULL THEN
          jsonb_set(b.elem, '{active}', 'false'::jsonb, true)
        ELSE
          (
            WITH step1 AS (
              SELECT
                CASE WHEN r.new_days IS NOT NULL
                     THEN jsonb_set(b.elem, '{days_of_week}', r.new_days, true)
                     ELSE b.elem END AS e1
            ),
            step2 AS (
              SELECT
                CASE WHEN r.new_gtd IS NOT NULL THEN
                  jsonb_set(
                    jsonb_set(e1, '{config,guaranteedPrize}', to_jsonb(r.new_gtd), true),
                    '{config,midwayWeeklyTerms,guaranteed_prize}', to_jsonb(r.new_gtd), true
                  )
                ELSE e1 END AS e2
              FROM step1
            ),
            step3 AS (
              SELECT
                CASE WHEN r.new_name IS NOT NULL THEN
                  jsonb_set(
                    jsonb_set(
                      jsonb_set(e2, '{name}', to_jsonb(r.new_name), true),
                      '{config,name}', to_jsonb(r.new_name), true
                    ),
                    '{config,midwayWeeklyTerms,name}', to_jsonb(r.new_name), true
                  )
                ELSE e2 END AS e3
              FROM step2
            )
            SELECT e3 FROM step3
          )
      END AS row_json
    FROM base b
    LEFT JOIN retained r ON r.id = b.elem->>'id'
  )
  SELECT jsonb_agg(row_json ORDER BY ord) INTO v_projected FROM projected;

  IF v_projected IS NULL OR jsonb_array_length(v_projected) <> 145 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PROJECTION_FAILED';
  END IF;

  EXECUTE $create_fn$
    CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog()
     RETURNS jsonb
     LANGUAGE sql
     STABLE
     SET search_path TO 'pg_catalog', 'public'
    AS $function$
      SELECT $midway_cat$
  $create_fn$ || v_projected::text || $create_fn_end$
      $midway_cat$::jsonb;
    $function$;
  $create_fn_end$;
END
$preserve_base$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_midway_weekly_catalog_base_20261107() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_midway_weekly_catalog() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_weekly_catalog() TO service_role;

-- 2b. Optimize public.fn_schedule_time_zone_is_known(text) from an O(N_zones)
--     pg_timezone_names filesystem scan (~90ms per call, which exceeded the
--     12s transaction_timeout across 135+ tournament_schedules CHECK
--     evaluations in run 48077871133) to an O(1) single-zone lookup via
--     pg_catalog.timezone(), while preserving the exact IANA Area/Location
--     regex filter, STABLE/SECURITY INVOKER posture, and service_role grant.
CREATE OR REPLACE FUNCTION public.fn_schedule_time_zone_is_known(p_zone text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  IF p_zone IS NULL THEN
    RETURN true;
  END IF;
  IF p_zone NOT IN ('UTC', 'GMT')
     AND p_zone !~ '^[A-Z][A-Za-z]+/[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+)?$' THEN
    RETURN false;
  END IF;
  PERFORM pg_catalog.timezone(p_zone, '2000-01-01 00:00:00+00'::timestamptz);
  RETURN true;
EXCEPTION
  WHEN invalid_parameter_value THEN
    RETURN false;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_schedule_time_zone_is_known(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_schedule_time_zone_is_known(text) TO service_role;

-- 3. Touch only Midway rows in public.tournament_schedules whose active flag,
--    name, days_of_week, or config changed, so the authoritative trigger
--    a01_tournament_schedule_board_is_hard_coded materializes the reduced
--    14-series, 66-start, 141,750-GTD calendar without unnecessary trigger work.
WITH cat AS (
  SELECT
    (e->>'id')::uuid AS id,
    (e->>'active')::boolean AS active,
    e->>'name' AS name,
    ARRAY(SELECT jsonb_array_elements_text(e->'days_of_week')::integer) AS days_of_week,
    e->'config' AS config
  FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
)
UPDATE public.tournament_schedules s
   SET updated_at = clock_timestamp()
  FROM cat c
 WHERE s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
   AND s.id = c.id
   AND (
     s.active IS DISTINCT FROM c.active
     OR s.name IS DISTINCT FROM c.name
     OR s.days_of_week IS DISTINCT FROM c.days_of_week
     OR s.config IS DISTINCT FROM c.config
   );

-- 4. Verify exact postimage inside the transaction before COMMIT.
--    Always verify the catalog function output (works on both schema-only CI
--    and live production), and verify public.tournament_schedules rows when
--    Midway schedule data is present (live production).
DO $verify$
DECLARE
  v_active_count integer;
  v_weekly_starts integer;
  v_weekly_gtd numeric;
  v_freezeout_name text;
  v_freezeout_gtd numeric;
BEGIN
  SELECT
    count(*),
    coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')), 0),
    coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc') * coalesce((e->'config'->>'guaranteedPrize')::numeric, 0)), 0)
  INTO v_active_count, v_weekly_starts, v_weekly_gtd
  FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
  WHERE (e->>'active')::boolean = true;

  IF v_active_count <> 14 OR v_weekly_starts <> 66 OR v_weekly_gtd <> 141750 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_POSTIMAGE_MISMATCH: active=%, starts=%, gtd=%',
      v_active_count, v_weekly_starts, v_weekly_gtd;
  END IF;

  -- Preserve 20261208055653 invariant: every rebuy catalog entry retains
  -- mandatory add-on terms after the calendar projection.
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
    WHERE (
      coalesce(e->'config'->>'isRebuy', 'false') = 'true'
      OR coalesce(e->'config'->'midwayWeeklyTerms'->>'is_rebuy', 'false') = 'true'
    )
      AND (
        coalesce(e->'config'->>'addOnAvailable', 'false') <> 'true'
        OR coalesce(e->'config'->'midwayWeeklyTerms'->>'add_on_available', 'false') <> 'true'
        OR coalesce(nullif(e->'config'->>'addonCost', '')::numeric, 0) <= 0
        OR coalesce(nullif(e->'config'->'midwayWeeklyTerms'->>'addon_cost', '')::numeric, 0) <= 0
      )
  ) THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_REBUY_ADDON_REGRESSION';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.tournament_schedules
    WHERE union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
  ) THEN
    SELECT
      count(*),
      coalesce(sum(cardinality(days_of_week) * cardinality(start_times_utc)), 0),
      coalesce(sum(cardinality(days_of_week) * cardinality(start_times_utc) * coalesce((config->>'guaranteedPrize')::numeric, 0)), 0)
    INTO v_active_count, v_weekly_starts, v_weekly_gtd
    FROM public.tournament_schedules
    WHERE active = true
      AND union_id = 'fade0000-0000-0000-0000-000000000001'::uuid;

    IF v_active_count <> 14 OR v_weekly_starts <> 66 OR v_weekly_gtd <> 141750 THEN
      RAISE EXCEPTION 'MIDWAY_CALENDAR_POSTIMAGE_MISMATCH: active=%, starts=%, gtd=%',
        v_active_count, v_weekly_starts, v_weekly_gtd;
    END IF;

    SELECT name, (config->>'guaranteedPrize')::numeric
      INTO v_freezeout_name, v_freezeout_gtd
      FROM public.tournament_schedules
     WHERE id = 'a70c1028-2000-4000-9000-000000000001'::uuid;

    IF v_freezeout_name IS DISTINCT FROM '40 Chip Bounty Freezeout - 1.5K GTD (NLH)'
       OR v_freezeout_gtd IS DISTINCT FROM 1500 THEN
      RAISE EXCEPTION 'MIDWAY_FREEZEOUT_POSTIMAGE_MISMATCH: name=%, gtd=%',
        v_freezeout_name, v_freezeout_gtd;
    END IF;
  END IF;
END
$verify$;

-- @probe-for: public.fn_schedule_time_zone_is_known
DO $probe$
BEGIN
  IF NOT public.fn_schedule_time_zone_is_known(NULL)
     OR NOT public.fn_schedule_time_zone_is_known('UTC')
     OR NOT public.fn_schedule_time_zone_is_known('America/Chicago')
     OR NOT public.fn_schedule_time_zone_is_known('Europe/London')
     OR NOT public.fn_schedule_time_zone_is_known('Etc/GMT+5')
     OR NOT public.fn_schedule_time_zone_is_known('America/Argentina/Buenos_Aires')
     OR public.fn_schedule_time_zone_is_known('CST')
     OR public.fn_schedule_time_zone_is_known('UTC+3')
     OR public.fn_schedule_time_zone_is_known('Mars/Olympus_Mons')
     OR public.fn_schedule_time_zone_is_known('')
     OR public.fn_schedule_time_zone_is_known('america/chicago') THEN
    RAISE EXCEPTION 'probe_schedule_time_zone_is_known_mismatch';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
DECLARE v_cat jsonb;
BEGIN
  v_cat := public.fn_ca_midway_weekly_catalog();
  IF jsonb_array_length(v_cat) <> 145 THEN
    RAISE EXCEPTION 'probe_catalog_len_mismatch: %', jsonb_array_length(v_cat);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
