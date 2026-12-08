-- Version reserved by scripts/new-migration.mjs.
-- @live-proof: position('mandatory rebuy add-on' in pg_get_functiondef('public.fn_ca_schedule_level_clock_floor()'::regprocedure)) > 0 AND position('MIDWAY_FREE_BUY_ADDON_DIFFERS_FROM_ITS_SCHEDULE' in pg_get_functiondef('public.fn_ca_a_built_midway_free_buy_matches_its_schedule()'::regprocedure)) > 0 AND position('v_addon_mismatch' in pg_get_functiondef('public.fn_ca_rebuild_midway_free_buy_to_its_schedule(uuid)'::regprocedure)) > 0
-- ============================================================================
-- HARDEN REBUY SCHEDULES AND MIDWAY FREE BUY ADD-ON DRIFT (Owner 2026-12-08)
-- ============================================================================
--
-- Companion hardening to 20261208055653_every_rebuy_tournament_includes_an_addon:
--   1. public.fn_ca_schedule_level_clock_floor() (existing BEFORE INSERT OR
--      UPDATE trigger on public.tournament_schedules; zero table lock):
--      normalizes every rebuy schedule config so addOnAvailable=true with
--      positive addOnCost/addonCost, starting-stack addOnChips/addonChips,
--      addonLevels=1, and addonBreakMinutes=1.
--   2. public.fn_ca_a_built_midway_free_buy_matches_its_schedule() (existing
--      AFTER INSERT OR UPDATE trigger on public.tournaments; zero table lock):
--      also verifies add_on_available matches the schedule on pre-start
--      Midway Free Buys.
--   3. public.fn_ca_rebuild_midway_free_buy_to_its_schedule(uuid): also
--      detects add_on_available drift so the existing horse-only rebuild door
--      can cleanly cancel, refund horses via atomic_cancel_tournament, and
--      respawn any pre-start horse-only Midway Free Buy whose add-on terms
--      differ from its schedule.
-- ============================================================================
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- 1. Harden public.fn_ca_schedule_level_clock_floor() to enforce mandatory
--    rebuy add-on fields on public.tournament_schedules.
CREATE OR REPLACE FUNCTION public.fn_ca_schedule_level_clock_floor()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_structure text;
  v_floor numeric;
  v_authored text;
  v_late integer;
  v_is_rebuy boolean;
  v_addon_cost numeric;
  v_stack integer;
  v_is_diamond boolean;
BEGIN
 IF NEW.config->>'midwayWeeklyRevision'='owner-sheet-2026-11-07-v1'
    AND (NEW.club_id='fade0000-0000-0000-0000-000000000001'::uuid
         OR NEW.union_id='fade0000-0000-0000-0000-000000000001'::uuid) THEN
   PERFORM public.fn_ca_mtt_blind_contract(NEW.config->'midwayWeeklyTerms'->>'blind_structure',
      (NEW.config->'midwayWeeklyTerms'->>'starting_chips')::integer);
   v_authored:=NEW.config->'midwayWeeklyTerms'->>'blind_structure';
   v_structure:=public.fn_ca_strip_repeated_levels(v_authored);
   IF v_structure IS DISTINCT FROM v_authored
      AND coalesce(NEW.config->>'lateRegistrationLevels','') ~ '^[0-9]{1,3}$' THEN
     v_late:=public.fn_ca_repeated_levels_late_reg(v_authored,(NEW.config->>'lateRegistrationLevels')::integer);
     IF coalesce(NEW.config->>'rebuyLevels','')=coalesce(NEW.config->>'lateRegistrationLevels','') THEN
       NEW.config:=jsonb_set(NEW.config,'{rebuyLevels}',to_jsonb(v_late));
     END IF;
     NEW.config:=jsonb_set(NEW.config,'{lateRegistrationLevels}',to_jsonb(v_late));
   END IF;
   NEW.config:=jsonb_set(NEW.config,'{blindStructure}',v_structure::jsonb);
   RETURN NEW;
 END IF;
 IF jsonb_typeof(NEW.config->'blindStructure')='array' THEN
  v_floor:=CASE WHEN coalesce((NEW.config->>'acceleratedMtt')::boolean,false) THEN 10
    WHEN upper(coalesce(NEW.config->>'blindPreset','STANDARD'))='STANDARD' THEN 8 ELSE 5 END;
  v_structure:=(NEW.config->'blindStructure')::text;
  IF lower(coalesce(NEW.config->>'type','mtt')) <> 'spin'
     AND lower(coalesce(NEW.config->>'variant','')) <> 'spin'
     AND upper(coalesce(NEW.config->>'tournamentType','')) <> 'SPIN' THEN
   v_structure:=public.fn_ca_tournament_opening_blinds(v_structure);
  END IF;
  v_structure:=public.fn_ca_minimum_tournament_levels(v_structure,v_floor);
  v_authored:=v_structure;
  v_structure:=public.fn_ca_strip_repeated_levels(v_authored);
  IF v_structure IS DISTINCT FROM v_authored
     AND coalesce(NEW.config->>'lateRegistrationLevels','') ~ '^[0-9]{1,3}$' THEN
    v_late:=public.fn_ca_repeated_levels_late_reg(v_authored,(NEW.config->>'lateRegistrationLevels')::integer);
    IF coalesce(NEW.config->>'rebuyLevels','')=coalesce(NEW.config->>'lateRegistrationLevels','') THEN
      NEW.config:=jsonb_set(NEW.config,'{rebuyLevels}',to_jsonb(v_late));
    END IF;
    NEW.config:=jsonb_set(NEW.config,'{lateRegistrationLevels}',to_jsonb(v_late));
  END IF;
  NEW.config:=jsonb_set(NEW.config,'{blindStructure}',v_structure::jsonb);
 END IF;

 -- Owner 2026-12-07/08: mandatory rebuy add-on invariant on schedules.
 IF jsonb_typeof(NEW.config) = 'object'
    AND lower(coalesce(NEW.config->>'type', 'mtt')) NOT IN ('sng', 'spin')
    AND upper(coalesce(NEW.config->>'tournamentType', 'MTT')) NOT IN ('SNG', 'SPIN') THEN
   v_is_rebuy := lower(coalesce(NEW.config->>'isRebuy', '')) = 'true'
              OR lower(coalesce(NEW.config->>'rebuy', '')) = 'true'
              OR lower(coalesce(NEW.config->>'type', '')) = 'rebuy';
   IF v_is_rebuy THEN
     SELECT EXISTS (
       SELECT 1 FROM public.clubs c WHERE c.id = NEW.club_id AND c.asset = 'diamonds'
     ) INTO v_is_diamond;
     v_addon_cost := COALESCE(
       NULLIF(CASE WHEN coalesce(NEW.config->>'addOnCost', '') ~ '^[0-9]+(\.[0-9]+)?$'
                   THEN (NEW.config->>'addOnCost')::numeric END, 0),
       NULLIF(CASE WHEN coalesce(NEW.config->>'addonCost', '') ~ '^[0-9]+(\.[0-9]+)?$'
                   THEN (NEW.config->>'addonCost')::numeric END, 0),
       NULLIF(CASE WHEN coalesce(NEW.config->>'rebuyCost', '') ~ '^[0-9]+(\.[0-9]+)?$'
                   THEN (NEW.config->>'rebuyCost')::numeric END, 0),
       NULLIF(CASE WHEN coalesce(NEW.config->>'buyIn', '') ~ '^[0-9]+(\.[0-9]+)?$'
                   THEN (NEW.config->>'buyIn')::numeric END, 0),
       CASE WHEN v_is_diamond THEN 100.00 ELSE 1.00 END
     );
     v_stack := COALESCE(
       NULLIF(CASE WHEN coalesce(NEW.config->>'startingStack', '') ~ '^[0-9]+$'
                   THEN (NEW.config->>'startingStack')::integer END, 0),
       10000
     );
     NEW.config := jsonb_set(NEW.config, '{addOnAvailable}', 'true'::jsonb, true);
     NEW.config := jsonb_set(NEW.config, '{addOnCost}', to_jsonb(v_addon_cost), true);
     NEW.config := jsonb_set(NEW.config, '{addonCost}', to_jsonb(v_addon_cost), true);
     NEW.config := jsonb_set(NEW.config, '{addOnChips}', to_jsonb(v_stack), true);
     NEW.config := jsonb_set(NEW.config, '{addonChips}', to_jsonb(v_stack), true);
     IF coalesce(NEW.config->>'addonLevels', '') !~ '^[1-9][0-9]*$' THEN
       NEW.config := jsonb_set(NEW.config, '{addonLevels}', '1'::jsonb, true);
     END IF;
     IF coalesce(NEW.config->>'addonBreakMinutes', '') !~ '^[1-9][0-9]*$' THEN
       NEW.config := jsonb_set(NEW.config, '{addonBreakMinutes}', '1'::jsonb, true);
     END IF;
   END IF;
 END IF;

 RETURN NEW;
END $function$;

-- 2. Extend public.fn_ca_a_built_midway_free_buy_matches_its_schedule() to
--    also verify add_on_available matches the schedule on pre-start events.
CREATE OR REPLACE FUNCTION public.fn_ca_a_built_midway_free_buy_matches_its_schedule()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_slot text;
  v_got text;
  v_promised jsonb;
  v_addon_promised boolean;
BEGIN
  IF NOT COALESCE(NEW.free_buy, false) OR NEW.schedule_id IS NULL THEN
    RETURN NULL;
  END IF;
  -- A started event keeps the terms its players entered under.
  IF NEW.started_at IS NOT NULL
     OR upper(COALESCE(NEW.status, '')) NOT IN ('SCHEDULED', 'ANNOUNCED', 'REGISTERING') THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.is_pko IS NOT DISTINCT FROM OLD.is_pko
     AND NEW.is_bounty IS NOT DISTINCT FROM OLD.is_bounty
     AND NEW.is_mystery_bounty IS NOT DISTINCT FROM OLD.is_mystery_bounty
     AND NEW.all_in_or_fold IS NOT DISTINCT FROM OLD.all_in_or_fold
     AND NEW.bounty_amount IS NOT DISTINCT FROM OLD.bounty_amount
     AND NEW.guaranteed_prize IS NOT DISTINCT FROM OLD.guaranteed_prize
     AND NEW.add_on_available IS NOT DISTINCT FROM OLD.add_on_available
     AND NEW.schedule_id IS NOT DISTINCT FROM OLD.schedule_id
     AND NEW.free_buy IS NOT DISTINCT FROM OLD.free_buy
     AND NEW.union_id IS NOT DISTINCT FROM OLD.union_id
     AND NEW.club_id IS NOT DISTINCT FROM OLD.club_id THEN
    RETURN NULL;
  END IF;

  SELECT public.fn_ca_midway_free_buy_slot_format(NEW.id),
         s.config->'guaranteedPrize',
         COALESCE((s.config->>'addOnAvailable')::boolean, false)
    INTO v_slot, v_promised, v_addon_promised
    FROM public.tournament_schedules s WHERE s.id = NEW.schedule_id;
  IF v_slot IS NULL THEN
    RETURN NULL; -- not a Midway rotation slot
  END IF;
  v_got := public.fn_ca_midway_free_buy_format(NEW.id);
  IF v_got IS DISTINCT FROM v_slot THEN
    RAISE EXCEPTION 'MIDWAY_FREE_BUY_SHAPE_DIFFERS_FROM_ITS_SCHEDULE: "%" starting % is built as %, its schedule names %',
      NEW.name, NEW.start_time, COALESCE(v_got, 'no Free Buy format'), v_slot
      USING ERRCODE = '23514';
  END IF;
  IF jsonb_typeof(v_promised) IS DISTINCT FROM 'number'
     OR to_jsonb(NEW.guaranteed_prize) IS DISTINCT FROM v_promised THEN
    RAISE EXCEPTION 'MIDWAY_FREE_BUY_GUARANTEE_DIFFERS_FROM_ITS_SCHEDULE: "%" starting % guarantees %, its schedule promises %',
      NEW.name, NEW.start_time, NEW.guaranteed_prize, v_promised
      USING ERRCODE = '23514';
  END IF;
  IF v_addon_promised AND NOT COALESCE(NEW.add_on_available, false) THEN
    RAISE EXCEPTION 'MIDWAY_FREE_BUY_ADDON_DIFFERS_FROM_ITS_SCHEDULE: "%" starting % has add_on_available=false, its schedule requires add-ons',
      NEW.name, NEW.start_time
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$function$;

-- 3. Extend public.fn_ca_rebuild_midway_free_buy_to_its_schedule(uuid) so
--    add_on_available drift is also rebuildable for horse-only pre-start events.
CREATE OR REPLACE FUNCTION public.fn_ca_rebuild_midway_free_buy_to_its_schedule(p_tournament_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '120s'
AS $function$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_slot text;
  v_got text;
  v_addon_promised boolean;
  v_addon_mismatch boolean;
  v_entries integer;
  v_humans integer;
  v_key text;
  v_receipt jsonb;
  v_status text;
BEGIN
  IF p_tournament_id IS NULL THEN
    RAISE EXCEPTION 'Tournament id is required' USING ERRCODE = '22004';
  END IF;
  -- The engine rebuilds; a signed-in person never does (EXECUTE is also
  -- revoked from every browser role below).
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Only the engine rebuilds a scheduled Free Buy' USING ERRCODE = '42501';
  END IF;

  -- Same lock order as atomic_cancel_tournament: the lane, then the row.
  PERFORM smarter_private.cancellation_lane(p_tournament_id);
  -- @lifecycle-exclusive-lock: cancellation lane serializes atomic_cancel_tournament rebuild
  SELECT * INTO v_t FROM public.tournaments t WHERE t.id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'rebuilt', false, 'reason', 'not_found');
  END IF;

  v_slot := public.fn_ca_midway_free_buy_slot_format(p_tournament_id);
  v_got := public.fn_ca_midway_free_buy_format(p_tournament_id);
  IF v_slot IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'rebuilt', false, 'reason', 'no_schedule_format');
  END IF;

  SELECT COALESCE((s.config->>'addOnAvailable')::boolean, false)
    INTO v_addon_promised
    FROM public.tournament_schedules s
   WHERE s.id = v_t.schedule_id;
  v_addon_mismatch := COALESCE(v_addon_promised, false) AND NOT COALESCE(v_t.add_on_available, false);

  IF v_got IS NOT DISTINCT FROM v_slot AND NOT v_addon_mismatch THEN
    RETURN jsonb_build_object('ok', true, 'rebuilt', false, 'reason', 'matches_its_schedule');
  END IF;

  IF upper(COALESCE(v_t.status, '')) NOT IN ('ANNOUNCED', 'REGISTERING')
     OR v_t.started_at IS NOT NULL
     OR COALESCE(v_t.prize_pool_finalized, false) THEN
    RETURN jsonb_build_object('ok', true, 'rebuilt', false, 'reason', 'started',
                              'format', v_got, 'expected_format', v_slot,
                              'addon_mismatch', v_addon_mismatch);
  END IF;
  IF v_t.start_time IS NULL OR v_t.start_time <= now() + interval '20 minutes' THEN
    RETURN jsonb_build_object('ok', true, 'rebuilt', false, 'reason', 'too_close_to_start',
                              'format', v_got, 'expected_format', v_slot,
                              'addon_mismatch', v_addon_mismatch);
  END IF;

  -- A registration with no horse profile counts as a human (fail closed).
  SELECT count(*), count(*) FILTER (WHERE NOT COALESCE(p.is_horse, false))
    INTO v_entries, v_humans
    FROM public.tournament_players tp
    LEFT JOIN public.profiles p ON p.id = tp.user_id
   WHERE tp.tournament_id = p_tournament_id;
  IF v_humans > 0 THEN
    RETURN jsonb_build_object('ok', true, 'rebuilt', false, 'reason', 'a_human_is_registered',
                              'format', v_got, 'expected_format', v_slot, 'humans', v_humans);
  END IF;

  SELECT s.spawn_key INTO v_key
    FROM public.tournament_schedule_spawns s
   WHERE s.tournament_id = p_tournament_id
   ORDER BY s.id
   LIMIT 1
   FOR UPDATE;
  IF v_key IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'rebuilt', false, 'reason', 'not_a_scheduled_occurrence',
                              'format', v_got, 'expected_format', v_slot);
  END IF;

  -- The platform's one cancellation authority refunds every registration and
  -- writes the immutable receipt. Any refusal raises and rolls back all of it.
  v_receipt := public.atomic_cancel_tournament(p_tournament_id, NULL);
  SELECT upper(COALESCE(t.status, '')) INTO v_status FROM public.tournaments t WHERE t.id = p_tournament_id;
  IF v_status NOT IN ('CANCELLED', 'CANCELED') THEN
    RAISE EXCEPTION 'MIDWAY_FREE_BUY_REBUILD_NOT_CANCELLED %', p_tournament_id USING ERRCODE = '55000';
  END IF;

  -- The date goes back to its schedule in the same transaction.
  DELETE FROM public.tournament_schedule_spawns s
   WHERE s.spawn_key = v_key AND s.tournament_id = p_tournament_id;

  RETURN jsonb_build_object(
    'ok', true, 'rebuilt', true, 'reason', 'rebuilt_to_its_schedule',
    'tournament_id', p_tournament_id, 'spawn_key', v_key,
    'format', v_got, 'expected_format', v_slot,
    'addon_mismatch', v_addon_mismatch,
    'entries_refunded', v_entries, 'receipt', v_receipt);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_rebuild_midway_free_buy_to_its_schedule(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_rebuild_midway_free_buy_to_its_schedule(uuid) TO service_role;

-- @probe-for: public.fn_ca_rebuild_midway_free_buy_to_its_schedule
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  BEGIN
    v_res := public.fn_ca_rebuild_midway_free_buy_to_its_schedule('00000000-0000-0000-0000-000000000000'::uuid);
    IF COALESCE(v_res->>'reason', '') <> 'not_found' THEN
      RAISE EXCEPTION 'probe failed: unexpected rebuild answer %', v_res;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
  END;
END $probe$;

COMMIT;
