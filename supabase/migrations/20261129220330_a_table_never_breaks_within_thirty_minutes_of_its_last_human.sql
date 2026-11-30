-- 20261129220330_a_table_never_breaks_within_thirty_minutes_of_its_last_human.sql
--
-- A TABLE NEVER BREAKS WITHIN THIRTY MINUTES OF ITS LAST HUMAN.
--
-- Dan, 2026-11-29 15:53 Chicago: "A TABLE JUST BROKE LITERALLY WITHIN 5 HANDS
-- OF THE HUMAN GOING BUST!! THAT CAN NEVER HAPPEN AND WE HAD RULES IN PLACE TO
-- PREVENT THAT". Then, 16:02: "30 MINUTES IS FINE AND WHAT IT SHOULD BE, NEVER
-- BEFORE THAT..." and 16:05: "NOT A FLAT, A MINIMUM... IT SHOULD VARY FROM 30
-- MINUTES TO AN HOUR." This replaces the 2026-11-11 "20-30 MINUTE MINIMUM TIME
-- TO BREAK A GAME": every table keeps its own deterministic wait of 30 to 60
-- minutes after its last human, never less than 30.
--
-- What happened, read from rows: PLO5 1/2 Madness (table 9a8d34f8). WooWoo
-- busted in hand 61416959 (ended 21:50:04Z) and stood up at 21:50:10Z. One
-- Horse-only hand later, at 21:50:42Z, fn_cash_hourly_table_close cashed out
-- all five Horses and closed the table (receipt operation 2be587f5, policy
-- 3 PM cap 18). The hourly cap (20261116153902) protects a table only while a
-- person is SEATED: fn_cash_hourly_table_census() counted the table as
-- Horse-only the instant he stood up, drain_candidate() picked it as excess,
-- and the engine closed it at the next hand boundary. The 2026-11-11 dwell
-- lived only in the Horse fleet's seating plan (HorseUnionCashPlan) and was
-- never read by the hourly cap. Measured: since 2026-11-16, 182 of 542 hourly
-- closures came within 30 minutes of a human leaving, 164 within 5 minutes.
--
-- The fix, at the line that produced it:
-- 1. fn_cash_human_departure_dwell(table) holds the wait, in one place: 30 to
--    60 minutes per table, from md5(table id || ':human_departure_dwell'),
--    the same arithmetic as the engine's humanDepartureDwellMinutes.
-- 2. fn_cash_hourly_table_census() counts a table whose last human left inside
--    its window as a human table. Every hourly door reads this census:
--    drain_candidate() and excess() never pick it, admissions() keep seating
--    it (the fleet keeps it playing), and capacity_census() keeps a
--    human-started game as extra capacity for the window. A Lightning pool
--    is protected as a whole, as it already is for a seated person.
-- 3. fn_cash_hourly_table_close() refuses such a table outright with reason
--    human_departure_dwell (drain_candidate is re-read under its locks).
--
-- tables.last_human_seen_at is stamped by zz_note_human_seat_seen at every
-- human seat event; over the last seven days it covered 125 of 125 human cash
-- departures. No money moves: the closed table's five Horses were cashed out
-- through fn_cashout_seat_occupancy, credited once each.
--
-- Zero table DDL, no hot-table lock. Preserves SECURITY DEFINER, search_path
-- and the service_role-only ACL. Native proof:
-- scripts/ci/test-a-table-keeps-its-last-human-postgres.py.
-- Reserved by scripts/new-migration.mjs.
--
-- @live-proof: (SELECT min(extract(epoch FROM public.fn_cash_human_departure_dwell(t.id))) >= 1800 AND max(extract(epoch FROM public.fn_cash_human_departure_dwell(t.id))) <= 3600 FROM (SELECT id FROM public.tables ORDER BY id LIMIT 500) t) AND extract(epoch FROM public.fn_cash_human_departure_dwell('01814ab1-48e9-4a34-ac0f-6b41ed9fde61'::uuid)) = 2760 AND position('human_dwell' in pg_get_functiondef('public.fn_cash_hourly_table_census()'::regprocedure)) > 0 AND position('human_departure_dwell' in pg_get_functiondef('public.fn_cash_hourly_table_close(uuid,uuid,text,uuid)'::regprocedure)) > 0 AND (SELECT hourly_fingerprint IS NOT NULL FROM public.fn_lightning_admission_policy()) AND has_function_privilege('service_role', 'public.fn_cash_hourly_table_close(uuid,uuid,text,uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_table_close(uuid,uuid,text,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_cash_hourly_table_census()', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE f record;
BEGIN
 FOR f IN SELECT * FROM (VALUES
  ('fn_cash_hourly_table_census()', '67120d8badcc5bca7002bd644c1cdf52'),
  ('fn_cash_hourly_table_close(uuid,uuid,text,uuid)', 'bee578efb8c0735715189b293c1cfc18')
 ) expected(signature, digest) LOOP
  IF to_regprocedure('public.' || f.signature) IS NULL OR
   md5(pg_get_functiondef(to_regprocedure('public.' || f.signature))) IS DISTINCT FROM f.digest THEN
   RAISE EXCEPTION 'human_departure_dwell_predecessor_changed:%', f.signature;
  END IF;
 END LOOP;
END $preimage$;

-- THE ONE PLACE THE WAIT LIVES (Dan 2026-11-29: "IT SHOULD VARY FROM 30
-- MINUTES TO AN HOUR"). 30 + (first 32 bits of md5(id:human_departure_dwell)
-- mod 31) minutes: 30 to 60 inclusive, fixed per table so the floor never
-- breaks every game on one clock. The engine's humanDepartureDwellMinutes
-- (HorseUnionCashPlan.ts) is the same arithmetic;
-- tests/a-table-never-breaks-within-thirty-minutes-of-its-last-human.law.test.ts
-- holds the two together.
CREATE OR REPLACE FUNCTION public.fn_cash_human_departure_dwell(p_table_id uuid)
 RETURNS interval
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
 SELECT make_interval(mins => 30 + ((('x' || substr(md5(p_table_id::text || ':human_departure_dwell'), 1, 8))::bit(32)::bigint % 31))::integer);
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_census()
 RETURNS TABLE(table_id uuid, occupied bigint, humans bigint, opened_at timestamp with time zone)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 -- Single-pass open cash floor census (incident 1e532243): avoids scanning
 -- historical closed tables per Lightning cluster via correlated SubPlan 3.
 -- A TABLE NEVER BREAKS WITHIN THIRTY MINUTES OF ITS LAST HUMAN (Dan
 -- 2026-11-29, 20261129220330): a table whose last human left less than
 -- fn_cash_human_departure_dwell(id) ago counts as a human table here, so every
 -- hourly door (drain, excess, admissions, close) protects it exactly as it
 -- protects a seated person. tables.last_human_seen_at is stamped by
 -- zz_note_human_seat_seen at every human seat event.
 WITH base AS (
  SELECT t.id AS table_id,
         t.cluster_id,
         count(*)::bigint AS occupied,
         (count(*) FILTER (WHERE p.is_horse IS DISTINCT FROM true))::bigint AS direct_humans,
         coalesce(t.last_human_seen_at > clock_timestamp() - public.fn_cash_human_departure_dwell(t.id), false) AS human_dwell,
         coalesce(t.live_at, t.opened_at, t.created_at) AS opened_at
  FROM public.table_seats s
  JOIN public.tables t ON t.id = s.table_id
  LEFT JOIN public.profiles p ON p.id = s.user_id
  WHERE s.left_at IS NULL
    AND t.tournament_id IS NULL
    AND NOT coalesce(t.is_spins, false)
    AND NOT coalesce(t.is_template, false)
    AND NOT coalesce(t.is_deleted, false)
    AND t.status IN ('waiting', 'running')
  GROUP BY t.id
 ),
 lightning_clusters AS (
  SELECT g.id FROM public.cash_games g WHERE g.cluster_mode = 'lightning'
 )
 SELECT b.table_id,
        b.occupied,
        greatest(
          b.direct_humans,
          CASE WHEN b.human_dwell THEN 1::bigint ELSE 0::bigint END,
          CASE WHEN lc.id IS NOT NULL
               AND bool_or(b.direct_humans > 0 OR b.human_dwell) OVER (PARTITION BY b.cluster_id)
               THEN 1::bigint ELSE 0::bigint END
        ) AS humans,
        b.opened_at
 FROM base b
 LEFT JOIN lightning_clusters lc ON lc.id = b.cluster_id;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_close(p_table_id uuid, p_operation_id uuid, p_instance_id text, p_lease_generation uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE t public.tables%ROWTYPE; s record; r jsonb; result jsonb; paid jsonb:='[]';
BEGIN
 IF NOT coalesce(public.fn_caller_is_engine(),false) THEN
  RAISE EXCEPTION 'Engine authority required' USING ERRCODE='42501'; END IF;
 IF p_operation_id IS NULL THEN RAISE EXCEPTION 'cash_hourly_operation_required'; END IF;
 -- Join a possibly still-running original request BEFORE reading its result.
 -- This wait owns no financial/table lock and cannot let an unknown original
 -- be mistaken for a new within-cap skip after the clock or floor changed.
 PERFORM pg_advisory_xact_lock(hashtextextended('cash_hourly_operation:'||p_operation_id::text,0));
 SELECT receipt INTO result FROM public.cash_hourly_table_closures
 WHERE operation_id=p_operation_id AND table_id=p_table_id;
 IF FOUND THEN RETURN result; END IF;
 IF EXISTS(SELECT 1 FROM public.cash_hourly_table_closures WHERE operation_id=p_operation_id) THEN
  RAISE EXCEPTION 'cash_hourly_operation_scope_mismatch'; END IF;
 SELECT * INTO t FROM public.tables WHERE id=p_table_id;
 IF NOT FOUND OR t.tournament_id IS NOT NULL OR coalesce(t.is_spins,false) THEN
  RETURN jsonb_build_object('closed',false,'reason','not_cash'); END IF;
 IF public.fn_platform_frozen() THEN RETURN jsonb_build_object('closed',false,'reason','frozen'); END IF;
 -- Original holder protocol: admit NO KEY UPDATE heartbeats; the maintained
 -- claim_table_lease_v2 takeover's explicit FOR UPDATE excludes this holder.
 PERFORM 1 FROM public.engine_table_leases WHERE table_id=p_table_id
  AND instance_id=p_instance_id AND lease_generation=p_lease_generation FOR KEY SHARE NOWAIT;
 IF NOT FOUND THEN
  RAISE EXCEPTION 'cash_hourly_engine_lease_changed' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.engine_leader WHERE id=true AND instance_id=p_instance_id) THEN
  RETURN jsonb_build_object('closed',false,'reason','not_serving_leader'); END IF;
 IF NOT public.fn_cash_hourly_table_enabled() THEN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('cash_hourly_table_capacity',0)) THEN
   RAISE EXCEPTION 'cash_hourly_table_capacity_busy' USING ERRCODE='55P03'; END IF;
  UPDATE public.cash_hourly_table_pacing SET enabled_instance_id=p_instance_id,
   next_open_at=greatest(next_open_at,clock_timestamp()+interval '2 minutes') WHERE scope='floor';
  -- A first chair adopted during cold boot is still a gradually assembling
  -- game. It must not receive an instant ring on the first active fleet pass.
  INSERT INTO public.cash_hourly_table_starts(table_id,started_at,next_horse_at)
  SELECT table_id,clock_timestamp(),clock_timestamp()+public.fn_cash_hourly_table_delay(table_id)
  FROM public.fn_cash_hourly_table_census() WHERE occupied=1 AND humans=0
  ON CONFLICT(table_id) DO NOTHING;
 END IF;
 -- A TABLE NEVER BREAKS WITHIN THIRTY MINUTES OF ITS LAST HUMAN (Dan
 -- 2026-11-29): never sooner than 30 minutes, varying per table up to an hour.
 -- drain_candidate() already skips such a table (the census counts it as a
 -- human table, re-read under the locks below); this names the refusal.
 IF t.last_human_seen_at > clock_timestamp() - public.fn_cash_human_departure_dwell(p_table_id) THEN
  RETURN jsonb_build_object('closed',false,'reason','human_departure_dwell'); END IF;
 -- Fast-path (incident 1e532243): closure-paced floor, empty table, or a table
 -- with a seated human can never be selected by drain_candidate().
 IF EXISTS(SELECT 1 FROM public.cash_hourly_table_pacing WHERE scope='floor' AND next_close_at>clock_timestamp())
  OR NOT EXISTS(SELECT 1 FROM public.table_seats WHERE table_id=p_table_id AND left_at IS NULL)
  OR EXISTS(SELECT 1 FROM public.table_seats hs LEFT JOIN public.profiles hp ON hp.id=hs.user_id
            WHERE hs.table_id=p_table_id AND hs.left_at IS NULL AND hp.is_horse IS DISTINCT FROM true) THEN
  RETURN jsonb_build_object('closed',false,'reason','within_cap_or_human'); END IF;
 IF public.fn_cash_hourly_table_drain_candidate() IS DISTINCT FROM p_table_id THEN
  RETURN jsonb_build_object('closed',false,'reason','within_cap_or_human'); END IF;
 -- Preserve original user-lock -> table -> seat ordering; never queue behind
 -- another transaction while holding the global capacity key.
 FOR s IN SELECT user_id FROM public.table_seats WHERE table_id=p_table_id AND left_at IS NULL ORDER BY user_id LOOP
  IF NOT pg_try_advisory_xact_lock(hashtextextended('table_cap:'||s.user_id::text,0)) THEN
   RAISE EXCEPTION 'cash_hourly_departure_busy' USING ERRCODE='55P03'; END IF;
 END LOOP;
 PERFORM 1 FROM public.tables WHERE id=p_table_id FOR NO KEY UPDATE NOWAIT;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('cash_hourly_table_capacity',0)) THEN
  RAISE EXCEPTION 'cash_hourly_table_capacity_busy' USING ERRCODE='55P03'; END IF;
 IF public.fn_cash_hourly_table_drain_candidate() IS DISTINCT FROM p_table_id THEN
  RETURN jsonb_build_object('closed',false,'reason','within_cap_or_human'); END IF;
 IF EXISTS(SELECT 1 FROM public.cash_hourly_table_pacing WHERE scope='floor' AND next_close_at>clock_timestamp()) THEN
  RETURN jsonb_build_object('closed',false,'reason','closure_paced'); END IF;
 FOR s IN SELECT user_id,seat_number,occupancy_id FROM public.table_seats
 WHERE table_id=p_table_id AND left_at IS NULL ORDER BY user_id FOR UPDATE LOOP
  IF NOT pg_try_advisory_xact_lock(hashtextextended('table_cap:'||s.user_id::text,0)) THEN
   RAISE EXCEPTION 'cash_hourly_departure_busy' USING ERRCODE='55P03'; END IF;
  -- Original occupancy-bound engine door owns settlement, wallet, ledger and
  -- replay. Any live Lightning hand/financial refusal rolls back ALL exits.
  r:=public.fn_cashout_seat_occupancy(s.user_id,p_table_id,s.seat_number,s.occupancy_id,'forced');
  IF r->>'ok' IS DISTINCT FROM 'true' OR r->>'occupancy_id' IS DISTINCT FROM s.occupancy_id::text THEN
   RAISE EXCEPTION 'cash_hourly_departure_unconfirmed'; END IF;
  paid:=paid||jsonb_build_array(r);
 END LOOP;
 UPDATE public.tables SET status='closed',lifecycle='closed',current_players=0,updated_at=clock_timestamp()
 WHERE id=p_table_id;
 UPDATE public.cash_hourly_table_pacing SET next_close_at=clock_timestamp()+public.fn_cash_hourly_table_delay(p_table_id)
 WHERE scope='floor';
 result:=jsonb_build_object('closed',true,'table_id',p_table_id,'operation_id',p_operation_id,
 'departures',paid,'policy',(SELECT to_jsonb(policy_row) FROM public.fn_cash_hourly_table_range() policy_row));
 INSERT INTO public.cash_hourly_table_closures(operation_id,table_id,receipt) VALUES(p_operation_id,p_table_id,result);
 RETURN result;
END;
$function$;

REVOKE ALL ON FUNCTION
 public.fn_cash_human_departure_dwell(uuid),
 public.fn_cash_hourly_table_census(),
 public.fn_cash_hourly_table_close(uuid, uuid, text, uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
 public.fn_cash_human_departure_dwell(uuid),
 public.fn_cash_hourly_table_census(),
 public.fn_cash_hourly_table_close(uuid, uuid, text, uuid)
TO service_role;

-- @probe-for: public.fn_cash_hourly_table_census
DO $probe$
BEGIN
 PERFORM count(*) FROM public.fn_cash_hourly_table_census();
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_table_close
DO $probe$
DECLARE v_res jsonb;
BEGIN
 v_res := public.fn_cash_hourly_table_close(
  '00000000-0000-4000-8000-000000000000'::uuid,
  gen_random_uuid(),
  'probe',
  gen_random_uuid()
 );
 IF v_res->>'closed' IS DISTINCT FROM 'false' THEN
  RAISE EXCEPTION 'probe_unexpected_result:%', v_res;
 END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
