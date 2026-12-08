-- Version reserved by scripts/new-migration.mjs.
-- @live-proof: NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e WHERE (coalesce(e.value->'config'->>'isRebuy','false')='true' OR coalesce(e.value->'config'->'midwayWeeklyTerms'->>'is_rebuy','false')='true') AND (coalesce(e.value->'config'->>'addOnAvailable','false')<>'true' OR coalesce(e.value->'config'->'midwayWeeklyTerms'->>'add_on_available','false')<>'true' OR coalesce(nullif(e.value->'config'->>'addonCost','')::numeric,0)<=0 OR coalesce(nullif(e.value->'config'->'midwayWeeklyTerms'->>'addon_cost','')::numeric,0)<=0 OR coalesce(nullif(e.value->'config'->'midwayWeeklyTerms'->>'addon_chips','')::numeric,0)<=0 OR coalesce(nullif(e.value->'config'->'midwayWeeklyTerms'->>'addon_levels','')::numeric,0)<=0)) AND NOT EXISTS (SELECT 1 FROM public.tournament_schedules s WHERE s.active AND coalesce(s.config->>'isRebuy','false')='true' AND (coalesce(s.config->>'addOnAvailable','false')<>'true' OR coalesce(nullif(s.config->>'addonCost','')::numeric,0)<=0))
-- ============================================================================
-- EVERY REBUY TOURNAMENT INCLUDES AN ADD-ON (Owner 2026-12-07)
-- ============================================================================
--
-- Forensic audit of all 147 active tournament_schedules and 14 days of
-- completed rebuy tournaments identified exactly 5 rebuy schedules with
-- add_on_available = false (causing 0 add-ons across 30 completed events):
--   1. 25 Chip Bankroll Builder (NLH)  (a70c1028-1800-2500-9000-000000000001)
--   2. Afternoon Free Buy (NLH)        (9a1b9e88-0bee-4f24-a0b6-f4dee36be24b)
--   3. Midday Free Buy (NLH)           (5e039757-7396-41db-a92d-90bce0e31c6e)
--   4. Midnight Free Buy (NLH)         (b9c31f19-70df-4b5c-9e8a-04ebaa945f61)
--   5. Sunday 200 Deep Stack           (4a367d72-c992-44d1-a258-f093646e2c6f)
--
-- Root causes fixed permanently here (zero table locks - CREATE OR REPLACE
-- only on existing trigger functions and catalog function):
--   1. Patch public.fn_ca_midway_weekly_catalog() for all 5 schedules and
--      repopulate their public.tournament_schedules rows from the catalog.
--   2. Update public.fn_freerolls_are_free_buy() so all 4 Midway Free Buy
--      formats (regular, pko, aiof, mystery) enable 1-chip add-ons.
--   3. Harden public.fn_ca_chip_awards_match_starting_stack() (the existing
--      final BEFORE INSERT OR UPDATE trigger on public.tournaments) so every
--      new/unregistered rebuy tournament enforces add_on_available=true with
--      valid addon_cost, addon_chips=starting_chips, addon_levels>=1, and
--      addon_break_minutes>=1, and any registered UPDATE attempting to disable
--      add-ons on a rebuy tournament is refused (ERRCODE 23514).
--   4. Repopulate existing pre-start, zero-player REGISTERING occurrences
--      spawned from those 5 schedules. Started or registered events are never
--      mutated.
-- ============================================================================
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- 1. Patch public.fn_ca_midway_weekly_catalog() for the 5 rebuy schedules
--    that had addOnAvailable=false, and sync public.tournament_schedules.
DO $rebuy_addons$
DECLARE
  targets constant uuid[] := ARRAY[
    'a70c1028-1800-2500-9000-000000000001'::uuid, -- 25 Chip Bankroll Builder (NLH)
    '9a1b9e88-0bee-4f24-a0b6-f4dee36be24b'::uuid, -- Afternoon Free Buy (NLH)
    '5e039757-7396-41db-a92d-90bce0e31c6e'::uuid, -- Midday Free Buy (NLH)
    'b9c31f19-70df-4b5c-9e8a-04ebaa945f61'::uuid, -- Midnight Free Buy (NLH)
    '4a367d72-c992-44d1-a258-f093646e2c6f'::uuid  -- Sunday 200 Deep Stack
  ];
  source text := pg_get_functiondef('public.fn_ca_midway_weekly_catalog()'::regprocedure);
  original text := split_part(source, '$catalog$', 2);
  doc jsonb := original::jsonb;
  entry record;
  event jsonb;
  v_cost numeric;
  v_chips integer;
  v_free boolean;
  hits integer := 0;
BEGIN
  FOR entry IN SELECT value, ordinality FROM jsonb_array_elements(doc->'events') WITH ORDINALITY LOOP
    event := entry.value;
    CONTINUE WHEN NOT ((event->>'id')::uuid = ANY(targets));
    v_free := COALESCE((event#>>'{terms,free_buy}')::boolean, false);
    v_cost := COALESCE(
      NULLIF((event#>>'{config,rebuyCost}')::numeric, 0),
      NULLIF((event#>>'{terms,rebuy_cost}')::numeric, 0),
      CASE WHEN v_free THEN 1 ELSE (event#>>'{config,buyIn}')::numeric END
    );
    v_chips := COALESCE(
      NULLIF((event#>>'{terms,starting_chips}')::integer, 0),
      NULLIF((event#>>'{config,startingStack}')::integer, 0)
    );
    IF v_cost IS NULL OR v_cost <= 0 OR v_chips IS NULL OR v_chips <= 0 THEN
      RAISE EXCEPTION 'Invalid rebuy add-on defaults for catalog entry %', event->>'name';
    END IF;

    event := jsonb_set(event, '{config,addOnAvailable}', 'true'::jsonb, true);
    event := jsonb_set(event, '{config,addOnCost}', to_jsonb(v_cost), true);
    event := jsonb_set(event, '{config,addonCost}', to_jsonb(v_cost), true);
    event := jsonb_set(event, '{config,addOnChips}', to_jsonb(v_chips), true);
    event := jsonb_set(event, '{config,addonChips}', to_jsonb(v_chips), true);
    event := jsonb_set(event, '{config,addonLevels}', '1'::jsonb, true);
    event := jsonb_set(event, '{config,addonFromStart}', to_jsonb(v_free), true);
    event := jsonb_set(event, '{config,addonBreakMinutes}', '1'::jsonb, true);

    event := jsonb_set(event, '{terms,add_on_available}', 'true'::jsonb, true);
    event := jsonb_set(event, '{terms,addon_cost}', to_jsonb(v_cost), true);
    event := jsonb_set(event, '{terms,addon_chips}', to_jsonb(v_chips), true);
    event := jsonb_set(event, '{terms,addon_levels}', '1'::jsonb, true);
    event := jsonb_set(event, '{terms,addon_from_start}', to_jsonb(v_free), true);
    event := jsonb_set(event, '{terms,addon_break_minutes}', '1'::jsonb, true);

    doc := jsonb_set(doc, ARRAY['events', (entry.ordinality - 1)::text], event);
    hits := hits + 1;
  END LOOP;

  IF hits <> array_length(targets, 1) THEN
    RAISE EXCEPTION 'Expected % Midway weekly catalog targets, found %', array_length(targets, 1), hits;
  END IF;

  EXECUTE replace(source, '$catalog$' || original || '$catalog$', '$catalog$' || doc::text || '$catalog$');

  UPDATE public.tournament_schedules s
     SET config = r.config,
         name = r.name
    FROM jsonb_populate_recordset(NULL::public.tournament_schedules, public.fn_ca_midway_weekly_catalog()) r
   WHERE s.id = r.id
     AND s.id = ANY(targets)
     AND s.union_id = r.union_id;

  IF EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = ANY(targets))
     AND (SELECT count(*)
            FROM public.tournament_schedules
           WHERE id = ANY(targets)
             AND config->>'addOnAvailable' = 'true'
             AND COALESCE(NULLIF(config->>'addonCost', '')::numeric, 0) > 0
             AND config#>>'{midwayWeeklyTerms,add_on_available}' = 'true'
             AND COALESCE(NULLIF(config#>>'{midwayWeeklyTerms,addon_cost}', '')::numeric, 0) > 0
             AND COALESCE(NULLIF(config#>>'{midwayWeeklyTerms,addon_chips}', '')::numeric, 0) > 0
             AND COALESCE(NULLIF(config#>>'{midwayWeeklyTerms,addon_levels}', '')::numeric, 0) = 1) <> array_length(targets, 1) THEN
    RAISE EXCEPTION 'Midway weekly rebuy schedules did not persist mandatory add-on terms';
  END IF;
END $rebuy_addons$;

-- 2. Update public.fn_freerolls_are_free_buy() so ALL 4 Midway Free Buy
--    formats (regular, pko, aiof, mystery) include 1-chip add-ons.
CREATE OR REPLACE FUNCTION public.fn_freerolls_are_free_buy()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_changed jsonb := '{}'::jsonb;
  v_stack   integer;
  v_op      text;
  v_price   numeric;
BEGIN
  IF NOT public.fn_is_free_buy_event(
       NEW.buy_in_amount, NEW.buy_in_fee, NEW.tournament_type, NEW.variant
     ) THEN
    RETURN NEW;
  END IF;

  -- A live or finished event keeps the contract its players entered under.
  -- Inserts are always pre-start.
  IF TG_OP = 'UPDATE'
     AND upper(COALESCE(NEW.status, '')) NOT IN ('ANNOUNCED', 'REGISTERING') THEN
    RETURN NEW;
  END IF;

  -- Midway Free Buys (owner 2026-11-04 & 2026-12-07): four formats, each
  -- funded with one Midway promo chip per entry, and all four include 1-chip
  -- rebuys and 1-chip add-ons. A registered event keeps the shape its players
  -- entered under; only the private legacy converter may change it, inside its
  -- own transaction.
  IF (NEW.union_id='fade0000-0000-0000-0000-000000000001'::uuid
      OR NEW.club_id='fade0000-0000-0000-0000-000000000001'::uuid)
     AND NEW.free_buy AND NEW.satellite_target_id IS NULL
     AND lower(coalesce(NEW.variant,''))<>'satellite' THEN
    IF TG_OP='UPDATE'
       AND EXISTS(SELECT 1 FROM public.tournament_players WHERE tournament_id=NEW.id) THEN
      IF NOT coalesce(OLD.is_pko,false) AND NOT coalesce(OLD.is_mystery_bounty,false)
         AND NOT coalesce(OLD.is_bounty,false)
         AND coalesce(current_setting('app.midway_free_buy_conversion',true),'')=OLD.id::text THEN
        RETURN NEW;
      END IF;
      NEW.is_bounty:=OLD.is_bounty; NEW.is_pko:=OLD.is_pko; NEW.is_mystery_bounty:=OLD.is_mystery_bounty;
      NEW.bounty_amount:=OLD.bounty_amount; NEW.guaranteed_prize:=OLD.guaranteed_prize;
      NEW.buy_in_fee:=OLD.buy_in_fee; NEW.all_in_or_fold:=OLD.all_in_or_fold;
      NEW.is_rebuy:=OLD.is_rebuy; NEW.is_reentry:=OLD.is_reentry; NEW.rebuy_cost:=OLD.rebuy_cost;
      NEW.add_on_available:=OLD.add_on_available; NEW.addon_from_start:=OLD.addon_from_start;
      NEW.addon_cost:=OLD.addon_cost; NEW.addon_chips:=OLD.addon_chips; NEW.addon_levels:=OLD.addon_levels;
      NEW.mystery_bounty_min:=OLD.mystery_bounty_min; NEW.mystery_bounty_max:=OLD.mystery_bounty_max;
      RETURN NEW;
    END IF;
    v_op:=CASE WHEN coalesce(NEW.is_mystery_bounty,false) THEN 'mystery'
               WHEN coalesce(NEW.is_pko,false) OR coalesce(NEW.is_bounty,false) THEN 'pko'
               WHEN coalesce(NEW.all_in_or_fold,false) THEN 'aiof'
               ELSE 'regular' END;
    NEW.buy_in_fee:=0; NEW.is_rebuy:=true; NEW.is_reentry:=true; NEW.rebuy_cost:=1;
    IF TG_OP='INSERT' THEN
      NEW.rebuy_chips:=CASE WHEN coalesce(NEW.rebuy_chips,0)>0 THEN NEW.rebuy_chips
        ELSE coalesce(nullif(NEW.starting_chips,0),10000) END;
      NEW.rebuy_levels:=CASE WHEN coalesce(NEW.rebuy_levels,0)>0 THEN NEW.rebuy_levels ELSE 4 END;
    END IF;
    IF v_op='pko' THEN
      NEW.is_bounty:=true; NEW.is_pko:=true; NEW.is_mystery_bounty:=false;
      NEW.bounty_amount:=1; NEW.guaranteed_prize:=0;
    ELSIF v_op='mystery' THEN
      NEW.is_bounty:=true; NEW.is_pko:=false; NEW.is_mystery_bounty:=true; NEW.all_in_or_fold:=false;
      NEW.variant:='mystery_bounty';
      NEW.bounty_amount:=0.50; NEW.guaranteed_prize:=0;
      NEW.mystery_bounty_min:=0.25; NEW.mystery_bounty_max:=5.00;
      NEW.mystery_bounty_profile:='classic'; NEW.mystery_bounty_activation:='at_the_money';
      NEW.mystery_bounty_activation_value:=NULL; NEW.mystery_bounty_pool_percent:=100;
      NEW.mystery_bounty_regular_pool_percent:=0; NEW.mystery_bounty_top_percent:=20;
      NEW.mystery_bounty_stage:=coalesce(NEW.mystery_bounty_stage,'pending');
    ELSE
      NEW.is_bounty:=false; NEW.is_pko:=false; NEW.is_mystery_bounty:=false;
      NEW.bounty_amount:=0; NEW.all_in_or_fold:=(v_op='aiof');
      NEW.guaranteed_prize:=CASE WHEN v_op='aiof' THEN 500 ELSE 250 END;
    END IF;
    -- Owner 2026-12-07: every rebuy tournament includes an add-on, including
    -- all four Midway Free Buy formats (regular, pko, aiof, mystery).
    NEW.add_on_available:=true; NEW.addon_from_start:=true;
    NEW.addon_cost:=1; NEW.addon_levels:=1;
    NEW.addon_chips:=coalesce(nullif(NEW.addon_chips,0),nullif(NEW.starting_chips,0),10000);
    NEW.short_description:=CASE v_op
      WHEN 'pko' THEN 'Free Entry. Midway Promo Funds Your 1-Chip Bounty. 1-Chip Rebuys And Add-Ons For The First Hour. No Rake. Bounties Split 50% To Your Wallet, 50% To Your Head. The Winner Keeps Their Bounty.'
      WHEN 'regular' THEN 'Free Entry. Midway Promo Funds Your Entry. 250 Chip Guarantee. 1-Chip Rebuys And Add-Ons For The First Hour. No Rake.'
      WHEN 'aiof' THEN 'All-In Or Fold. Free Entry. Midway Promo Funds Your Entry. 500 Chip Guarantee. 1-Chip Rebuys And Add-Ons For The First Hour. No Rake.'
      ELSE 'Mystery Bounty. Free Entry. Midway Promo Funds Your 1-Chip Entry: Half To The Mystery Bounty Pool, Half To The Prize Pool. 1-Chip Rebuys And Add-Ons For The First Hour Split The Same Way. No Rake.' END;
    RETURN NEW;
  END IF;
  v_stack := COALESCE(NULLIF(NEW.starting_chips, 0), 10000);

  /* EVERY FREEROLL REBUY AND ADD-ON HAS ONE PRICE (Dan 2026-10-16): "ALL REBUY
     ADD ON'S FOR MIDWAY UNION ARE 1 CHIP REBUY ADD ON NOT 2, DIAMOND REBUYS
     ARE 100 DIAMONDS (ONE DOLLAR)". 1 in a chip club, 100 in a Diamond club.
     The 2026-09-04 exception that let a scheduled Free Buy charge 2 is gone. */
  v_price := CASE
    WHEN EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = NEW.club_id AND c.asset = 'diamonds')
      THEN 100.00
    ELSE 1.00
  END;

  IF NEW.buy_in_fee IS DISTINCT FROM 0 THEN
    v_changed := v_changed || jsonb_build_object('buy_in_fee',
      jsonb_build_object('from', NEW.buy_in_fee, 'to', 0));
    NEW.buy_in_fee := 0;
  END IF;

  IF NOT COALESCE(NEW.is_rebuy, false) THEN
    v_changed := v_changed || jsonb_build_object('is_rebuy',
      jsonb_build_object('from', NEW.is_rebuy, 'to', true));
    NEW.is_rebuy := true;
  END IF;

  IF NOT COALESCE(NEW.add_on_available, false) THEN
    v_changed := v_changed || jsonb_build_object('add_on_available',
      jsonb_build_object('from', NEW.add_on_available, 'to', true));
    NEW.add_on_available := true;
  END IF;

  IF NEW.rebuy_cost IS DISTINCT FROM v_price THEN
    v_changed := v_changed || jsonb_build_object('rebuy_cost',
      jsonb_build_object('from', NEW.rebuy_cost, 'to', v_price));
    NEW.rebuy_cost := v_price;
  END IF;

  IF NEW.addon_cost IS DISTINCT FROM v_price THEN
    v_changed := v_changed || jsonb_build_object('addon_cost',
      jsonb_build_object('from', NEW.addon_cost, 'to', v_price));
    NEW.addon_cost := v_price;
  END IF;

  IF COALESCE(NEW.rebuy_chips, 0) <= 0 THEN
    v_changed := v_changed || jsonb_build_object('rebuy_chips',
      jsonb_build_object('from', NEW.rebuy_chips, 'to', v_stack));
    NEW.rebuy_chips := v_stack;
  END IF;

  IF COALESCE(NEW.addon_chips, 0) <= 0 THEN
    v_changed := v_changed || jsonb_build_object('addon_chips',
      jsonb_build_object('from', NEW.addon_chips, 'to', v_stack));
    NEW.addon_chips := v_stack;
  END IF;

  IF COALESCE(NEW.rebuy_levels, 0) <= 0 THEN
    v_changed := v_changed || jsonb_build_object('rebuy_levels',
      jsonb_build_object('from', NEW.rebuy_levels, 'to', 4));
    NEW.rebuy_levels := 4;
  END IF;

  IF COALESCE(NEW.addon_levels, 0) <= 0 THEN
    v_changed := v_changed || jsonb_build_object('addon_levels',
      jsonb_build_object('from', NEW.addon_levels, 'to', 1));
    NEW.addon_levels := 1;
  END IF;

  IF NEW.max_rebuys IS NOT NULL AND NEW.max_rebuys <= 0 THEN
    v_changed := v_changed || jsonb_build_object('max_rebuys',
      jsonb_build_object('from', NEW.max_rebuys, 'to', NULL));
    NEW.max_rebuys := NULL;
  END IF;

  IF v_changed <> '{}'::jsonb THEN
    v_op := CASE
      WHEN COALESCE(current_setting('app.freeroll_free_buy_backfill', true), '') = 'on'
        THEN 'BACKFILL'
      ELSE TG_OP
    END;
    BEGIN
      INSERT INTO public.ca_freeroll_free_buy_log
        (tournament_id, tournament_name, op, status, changed)
      VALUES
        (NEW.id, NEW.name, v_op, NEW.status, v_changed);
    EXCEPTION WHEN OTHERS THEN
      -- The log is evidence, not a gate. Never let it block the row.
      RAISE WARNING 'fn_freerolls_are_free_buy: could not log % for %: %',
        v_op, NEW.id, SQLERRM;
    END;
  END IF;

  RETURN NEW;
END;
$function$;

-- 3. Harden existing final BEFORE INSERT OR UPDATE trigger function
--    public.fn_ca_chip_awards_match_starting_stack() so every rebuy tournament
--    always carries an add-on with valid cost, starting-stack chips, levels,
--    and break duration, and registered UPDATEs cannot strip it.
CREATE OR REPLACE FUNCTION public.fn_ca_chip_awards_match_starting_stack()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $fn$
BEGIN
  IF TG_OP='UPDATE' AND EXISTS (
    SELECT 1 FROM public.tournament_players tp WHERE tp.tournament_id=NEW.id
  ) THEN
    IF ROW(NEW.starting_chips,NEW.rebuy_chips,NEW.is_rebuy,NEW.is_reentry) IS DISTINCT FROM
       ROW(OLD.starting_chips,OLD.rebuy_chips,OLD.is_rebuy,OLD.is_reentry)
       AND (COALESCE(NEW.is_rebuy,false) OR COALESCE(NEW.is_reentry,false))
       AND (COALESCE(NEW.starting_chips,0)<=0
            OR NEW.rebuy_chips IS DISTINCT FROM NEW.starting_chips) THEN
      RAISE EXCEPTION 'rebuy chips must equal the registered starting stack'
        USING ERRCODE='23514';
    END IF;
    IF ROW(NEW.is_rebuy,NEW.add_on_available,NEW.addon_cost,NEW.addon_chips,NEW.addon_levels) IS DISTINCT FROM
       ROW(OLD.is_rebuy,OLD.add_on_available,OLD.addon_cost,OLD.addon_chips,OLD.addon_levels)
       AND COALESCE(NEW.is_rebuy,false)
       AND (NOT COALESCE(NEW.add_on_available,false)
            OR COALESCE(NEW.addon_cost,0)<=0
            OR COALESCE(NEW.addon_chips,0)<=0
            OR COALESCE(NEW.addon_levels,0)<=0) THEN
      RAISE EXCEPTION 'every rebuy tournament must include an add-on'
        USING ERRCODE='23514';
    END IF;
    IF ROW(NEW.starting_chips,NEW.addon_chips,NEW.add_on_available) IS DISTINCT FROM
       ROW(OLD.starting_chips,OLD.addon_chips,OLD.add_on_available)
       AND COALESCE(NEW.add_on_available,false)
       AND (COALESCE(NEW.starting_chips,0)<=0
            OR NEW.addon_chips IS DISTINCT FROM NEW.starting_chips) THEN
      RAISE EXCEPTION 'addon chips must equal the registered starting stack'
        USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;

  IF (COALESCE(NEW.is_rebuy,false) OR COALESCE(NEW.is_reentry,false)
      OR COALESCE(NEW.add_on_available,false))
     AND COALESCE(NEW.starting_chips,0)<=0 THEN
    RAISE EXCEPTION 'chip purchases require a positive starting stack'
      USING ERRCODE='23514';
  END IF;

  -- Owner 2026-12-07: every rebuy tournament includes an add-on.
  IF COALESCE(NEW.is_rebuy,false) THEN
    NEW.add_on_available := true;
    IF COALESCE(NEW.addon_cost,0) <= 0 THEN
      NEW.addon_cost := COALESCE(
        NULLIF(NEW.rebuy_cost,0),
        NULLIF(COALESCE(NEW.buy_in_amount,0) + COALESCE(NEW.buy_in_fee,0),0),
        CASE WHEN EXISTS (
          SELECT 1 FROM public.clubs c WHERE c.id = NEW.club_id AND c.asset = 'diamonds'
        ) THEN 100.00 ELSE 1.00 END
      );
    END IF;
    IF COALESCE(NEW.addon_levels,0) <= 0 THEN
      NEW.addon_levels := 1;
    END IF;
    IF COALESCE(NEW.addon_break_minutes,0) <= 0 THEN
      NEW.addon_break_minutes := 1;
    END IF;
  END IF;

  IF (COALESCE(NEW.is_rebuy,false) OR COALESCE(NEW.is_reentry,false))
     AND COALESCE(NEW.starting_chips,0)>0
     AND NEW.rebuy_chips IS DISTINCT FROM NEW.starting_chips THEN
    NEW.rebuy_chips:=NEW.starting_chips;
  END IF;
  IF COALESCE(NEW.add_on_available,false)
     AND COALESCE(NEW.starting_chips,0)>0
     AND NEW.addon_chips IS DISTINCT FROM NEW.starting_chips THEN
    NEW.addon_chips:=NEW.starting_chips;
  END IF;
  RETURN NEW;
END;
$fn$;

-- 4. Repopulate pre-start, zero-player REGISTERING occurrences spawned from
--    the 5 fixed schedules so upcoming tournaments immediately include add-ons.
--    Started or registered events keep their contract untouched.
UPDATE public.tournaments t
   SET add_on_available = true
 WHERE t.schedule_id IN (
         'a70c1028-1800-2500-9000-000000000001'::uuid,
         '9a1b9e88-0bee-4f24-a0b6-f4dee36be24b'::uuid,
         '5e039757-7396-41db-a92d-90bce0e31c6e'::uuid,
         'b9c31f19-70df-4b5c-9e8a-04ebaa945f61'::uuid,
         '4a367d72-c992-44d1-a258-f093646e2c6f'::uuid
       )
   AND upper(COALESCE(t.status, '')) IN ('ANNOUNCED', 'REGISTERING', 'SCHEDULED')
   AND t.started_at IS NULL
   AND NOT COALESCE(t.add_on_available, false)
   AND NOT EXISTS (
         SELECT 1 FROM public.tournament_players tp WHERE tp.tournament_id = t.id
       );

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
DECLARE
  v_bad integer;
BEGIN
  BEGIN
    SELECT count(*) INTO v_bad
      FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
     WHERE (coalesce(e.value->'config'->>'isRebuy','false') = 'true'
            OR coalesce(e.value->'config'->'midwayWeeklyTerms'->>'is_rebuy','false') = 'true')
       AND (coalesce(e.value->'config'->>'addOnAvailable','false') <> 'true'
            OR coalesce(e.value->'config'->'midwayWeeklyTerms'->>'add_on_available','false') <> 'true'
            OR coalesce(nullif(e.value->'config'->>'addonCost','')::numeric, 0) <= 0
            OR coalesce(nullif(e.value->'config'->'midwayWeeklyTerms'->>'addon_cost','')::numeric, 0) <= 0);
    IF v_bad <> 0 THEN
      RAISE EXCEPTION 'probe failed: % Midway weekly rebuy schedule(s) missing mandatory add-on', v_bad;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
  END;
END $probe$;

COMMIT;
