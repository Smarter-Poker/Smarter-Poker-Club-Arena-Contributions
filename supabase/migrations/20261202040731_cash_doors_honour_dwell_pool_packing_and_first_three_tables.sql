-- @live-proof: (SELECT position('fn_lightning_pool_prefers_another_table(p_table_id)' IN pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure)) > 0 AND position('fn_cash_table_holds_its_human(p_table_id, now_at)' IN pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure)) > 0 AND position('fn_lightning_pool_prefers_another_table(p_table_id)' IN pg_get_functiondef('public.fn_cash_hourly_call_admissible(uuid,uuid)'::regprocedure)) > 0 AND position('fn_cash_table_holds_its_human(p_table_id)' IN pg_get_functiondef('public.fn_cash_hourly_call_admissible(uuid,uuid)'::regprocedure)) > 0 AND position('interval ''45 seconds''' IN pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_table_admit(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_cash_hourly_table_admit(uuid,uuid)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_cash_hourly_table_admit(uuid,uuid)', 'EXECUTE') AND (SELECT hourly_fingerprint IS NOT NULL FROM public.fn_lightning_admission_policy()))
-- 20261202040731_cash_doors_honour_dwell_pool_packing_and_first_three_tables.sql
--
-- EVERY CASH DOOR HONOURS THE HUMAN WAIT, POOL PACKING AND FIRST-THREE-TABLES ORDER.
--
-- Post-install line-by-line audit of the table-break and cash-floor programme
-- (20261129220330 through 20261201153659) against live production on 2026-12-01
-- uncovered three gaps where authoritative gates lagged behind the rules:
--
-- 1. LIGHTNING POOL PACKING AT THE AUTHORITATIVE BUY-IN & SEAT-CALL DOORS.
--    20261201153659 added `NOT fn_lightning_pool_prefers_another_table(t.id)` to
--    the advisory projection (`fn_cash_hourly_table_admissions`) and ordered the
--    human join door (`fn_cash_game_join`), but never checked it in the
--    authoritative buy-in gate (`fn_cash_hourly_table_admit`) or the waitlist
--    seat-call gate (`fn_cash_hourly_call_admissible`). Because HorseFleetManager
--    reads admissions once per 30-118 s cycle, a seat opening on a fuller pool
--    table mid-cycle let a Horse buy into a sparser/empty pool table and open a
--    wasted hourly-cap slot. Now both authoritative gates enforce the same rule
--    under the capacity advisory lock (`cash_hourly_lightning_pool_prefers_fuller`,
--    already classified as `hourly_cap` by HorseBuyInRefusal). Sanctioned funded
--    moves and humans are untouched.
--
-- 2. HUMAN DEPARTURE DWELL AT THE BUY-IN & SEAT-CALL DOORS.
--    `fn_cash_hourly_table_census`, `fn_cash_hourly_table_close` and
--    `fn_cash_cluster_tick_uncapped` all protect a table through its 30-60 min
--    human departure wait (`fn_cash_table_holds_its_human`), but
--    `fn_cash_hourly_table_admit` and `fn_cash_hourly_call_admissible` still
--    checked only currently seated humans. If the last Horse left a short-handed
--    table inside its human wait, both doors refused Horses from refilling it at
--    a full cap. Both doors now read `fn_cash_table_holds_its_human`.
--
-- 3. DEEP (4TH+) FEEDERS NEVER STEAL A NEWLY EXPIRED PACING SLOT FROM DORMANT
--    FIRST-THREE-TABLES GAMES.
--    Measured live 2026-12-01 18:38:25 Chicago (0.4 s after `next_open_at`
--    expired): the 5 s cluster tick called `fn_cash_hourly_feeder_admissible`
--    for PLO6 0.10/0.25 Classic's 6th table (`deep = true`), which beat PLO4's
--    7th table (`deep = true`) and immediately claimed the single swap slot 6 s
--    before HorseFleetManager's 30 s beat could wake up and start dormant
--    `deep = false` games (NLH 1/2 Classic, PLO5 1/2 Lightning, PLO4 0.50/1
--    Classic). That race starved those games for 10-20 hours and caused 9 of 24
--    hourly closures (18:39-19:58 CST) draining unnecessary 4th-7th feeders back
--    down. Now a 4th+ feeder (`nt.ordinal > 3`) yields for 45 seconds after
--    floor pacing expires whenever any dormant `deep = false` candidate yields
--    in the slot plan - giving the Horse fleet one full cycle to start the
--    higher-ranked game while never deadlocking on non-Horse games.
--
-- Functions only, no table DDL, no hot-table lock, no money moves. All three
-- predecessors are md5-pinned and fail closed if drifted. Native proof:
-- scripts/ci/test-cash-doors-honour-dwell-pool-and-rank-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE f record;
BEGIN
 FOR f IN SELECT * FROM (VALUES
  ('fn_cash_hourly_table_admit(uuid,uuid)', 'd0ff7cc8b079365dec2be6606d51dab8'),
  ('fn_cash_hourly_call_admissible(uuid,uuid)', 'e5d70d463c0cea77bb18fad28e478d96'),
  ('fn_cash_hourly_feeder_admissible(uuid)', 'c5ea4664b7973243fd554487b6ca6605')
 ) expected(signature, digest) LOOP
  IF to_regprocedure('public.' || f.signature) IS NULL OR
   md5(pg_get_functiondef(to_regprocedure('public.' || f.signature))) IS DISTINCT FROM f.digest THEN
   RAISE EXCEPTION 'cash_doors_hardening_predecessor_changed:%', f.signature;
  END IF;
 END LOOP;
END $preimage$;

-- 1 & 2a. Authoritative buy-in door: honour fn_cash_table_holds_its_human and
-- enforce fn_lightning_pool_prefers_another_table under the capacity lock.
DO $admit$
DECLARE
  s text;
  anchor_human constant text := $a$ SELECT EXISTS(SELECT 1 FROM public.table_seats s LEFT JOIN public.profiles p ON p.id=s.user_id
 WHERE s.table_id=p_table_id AND s.left_at IS NULL AND p.is_horse IS DISTINCT FROM true) INTO human;$a$;
  repl_human constant text := $r$ -- EVERY CASH DOOR HONOURS THE HUMAN WAIT (20261202040731).
 SELECT EXISTS(SELECT 1 FROM public.table_seats s LEFT JOIN public.profiles p ON p.id=s.user_id
 WHERE s.table_id=p_table_id AND s.left_at IS NULL AND p.is_horse IS DISTINCT FROM true)
 OR public.fn_cash_table_holds_its_human(p_table_id, now_at) INTO human;$r$;
  anchor_lock constant text := $a$ IF NOT pg_try_advisory_xact_lock(hashtextextended('cash_hourly_table_capacity',0)) THEN
  RAISE EXCEPTION 'cash_hourly_table_capacity_busy' USING ERRCODE='55P03'; END IF;
 IF NOT human THEN$a$;
  repl_lock constant text := $r$ IF NOT pg_try_advisory_xact_lock(hashtextextended('cash_hourly_table_capacity',0)) THEN
  RAISE EXCEPTION 'cash_hourly_table_capacity_busy' USING ERRCODE='55P03'; END IF;
 -- EVERY CASH DOOR HONOURS POOL PACKING (20261202040731): stale cycle
 -- admissions cannot anchor a Horse onto a sparser Lightning pool table.
 IF NOT coalesce(funded_move,false) AND public.fn_lightning_pool_prefers_another_table(p_table_id) THEN
  RAISE EXCEPTION 'cash_hourly_lightning_pool_prefers_fuller' USING ERRCODE='42501'; END IF;
 IF NOT human THEN$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_hourly_table_admit(uuid,uuid)'::regprocedure);
  IF (length(s) - length(replace(s, anchor_human, ''))) / length(anchor_human) <> 1 THEN
    RAISE EXCEPTION 'the human check of fn_cash_hourly_table_admit must appear exactly once';
  END IF;
  s := replace(s, anchor_human, repl_human);
  IF (length(s) - length(replace(s, anchor_lock, ''))) / length(anchor_lock) <> 1 THEN
    RAISE EXCEPTION 'the capacity lock of fn_cash_hourly_table_admit must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor_lock, repl_lock);
END $admit$;

-- 1 & 2b. Seat-call door: match fn_cash_hourly_table_admit and admissions on
-- both Lightning pool packing and the 30-60 min human departure wait.
DO $call$
DECLARE
  s text;
  anchor constant text := $a$  WHEN NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user_id AND is_horse) THEN true
  WHEN EXISTS(SELECT 1 FROM public.table_seats s LEFT JOIN public.profiles p ON p.id=s.user_id
   WHERE s.table_id=p_table_id AND s.left_at IS NULL AND p.is_horse IS DISTINCT FROM true) THEN true$a$;
  repl constant text := $r$  WHEN NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user_id AND is_horse) THEN true
  -- EVERY CASH DOOR HONOURS POOL PACKING AND THE HUMAN WAIT (20261202040731).
  WHEN public.fn_lightning_pool_prefers_another_table(p_table_id) THEN false
  WHEN EXISTS(SELECT 1 FROM public.table_seats s LEFT JOIN public.profiles p ON p.id=s.user_id
   WHERE s.table_id=p_table_id AND s.left_at IS NULL AND p.is_horse IS DISTINCT FROM true)
   OR public.fn_cash_table_holds_its_human(p_table_id) THEN true$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_hourly_call_admissible(uuid,uuid)'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'the human branch of fn_cash_hourly_call_admissible must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $call$;

-- 3. Feeder opener: a 4th+ (deep) feeder yields one fleet cycle (45 s after
-- floor pacing expires) whenever a higher-ranked first-three-tables game is
-- waiting to start.
DO $feeder$
DECLARE
  s text;
  anchor constant text := $a$             AND ROW(pl.deep, -pl.played, -pl.last_played, pl.ordinal)
               > ROW(nt.ordinal > 3, -nt.played, -nt.last_played, nt.ordinal))$a$;
  repl constant text := $r$             AND ROW(pl.deep, -pl.played, -pl.last_played, pl.ordinal)
               > ROW(nt.ordinal > 3, -nt.played, -nt.last_played, nt.ordinal)
             -- DEEP FEEDERS YIELD ONE FLEET CYCLE TO DORMANT FIRST-THREE GAMES (20261202040731).
             AND NOT (nt.ordinal > 3
                      AND EXISTS (SELECT 1 FROM public.cash_hourly_table_pacing pc
                                   WHERE pc.scope = 'floor'
                                     AND pc.next_open_at > clock_timestamp() - interval '45 seconds')
                      AND EXISTS (SELECT 1 FROM plan c
                                   WHERE NOT c.occupied AND NOT c.deep AND c.yields)))$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure);
  IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'the ranked comparison of fn_cash_hourly_feeder_admissible must appear exactly once';
  END IF;
  EXECUTE replace(s, anchor, repl);
END $feeder$;

-- @probe-for: public.fn_cash_hourly_table_admit
DO $probe$
BEGIN
  PERFORM public.fn_cash_hourly_table_admit(gen_random_uuid(), gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_call_admissible
DO $probe$
BEGIN
  PERFORM public.fn_cash_hourly_call_admissible(gen_random_uuid(), gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_hourly_feeder_admissible
DO $probe$
BEGIN
  PERFORM public.fn_cash_hourly_feeder_admissible(coalesce((SELECT cg.id FROM public.cash_games cg WHERE cg.enabled ORDER BY cg.id LIMIT 1), gen_random_uuid()));
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
