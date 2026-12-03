-- 20261202223138_the_database_pair_list_carries_the_turn_pot_type_split_pair.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE DATABASE PAIR LIST CARRIES THE SIXTH PAIR (omahaTurnBetPriorIsPotTypeSplit <- omahaFacingBetPriorIsPeopleMeasured)
--
-- WHY (PLO-OWNER lead-13, 2026-12-02): a merge race left main red. #12505 (merged 2026-12-01 16:11 Chicago)
-- registered omahaTurnBetPriorIsPotTypeSplit and added its pair to PAIRED_OPTION_PARENTS in
-- scripts/ops/horse-option-switch-lib.mjs: the option acts only inside omahaFacingBetPriorIsPeopleMeasured's price.
-- #12509 (20261201194358_the_horse_option_switch_keeps_paired_options_in_order.sql, merged 2026-12-02 16:10 Chicago)
-- was written before that and wrote fn_ca_horse_option_pairs() with the five earlier pairs only. So the database
-- would let a writer that calls fn_ca_horse_option_switch_set directly switch the follower up with its leader down,
-- or take the leader down under an up follower, and tests/unit/horseOptionPairsMatchTheDatabase.test.ts fails on
-- main for every pull request.
--
-- WHAT THIS CHANGES: public.fn_ca_horse_option_pairs() is replaced with the six rows of PAIRED_OPTION_PARENTS.
-- Nothing else. fn_ca_horse_option_switch_set (20261201194358) reads the pairs through this function on every
-- write, so the rule now covers the sixth pair with no change to the set function. No switch row is written.
--
-- LIVE ROWS: the install refuses if any live row already breaks the order of the six pairs (on 2026-12-02 the
-- follower has no switch row; docs/horse-option-authority.d/omahaTurnBetPriorIsPotTypeSplit.md, State: OFF).
--
-- COST: one IMMUTABLE SQL function of six rows replaced; no table is locked, so no install window is needed.
BEGIN;

SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_pairs()
RETURNS TABLE (follower text, leader text)
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $function$
  VALUES
    ('omahaAcesFoldReraisesWhenCommitted', 'omahaAcesReraiseWhenCommitted'),
    ('omahaHiddenBetsArePricedAsGiveUps', 'omahaPeoplePriorCountsHiddenBets'),
    ('omahaHiddenBetsArePricedAsGiveUps', 'omahaTurnFacingBetPriorIsLineSplit'),
    ('omahaRiverBluffRollIsPriced', 'omahaRiverBluffIsPricedOnPeopleFolds'),
    ('omahaTurnBetPriorIsPotTypeSplit', 'omahaFacingBetPriorIsPeopleMeasured'),
    ('omahaTurnFacingBetPriorIsLineSplit', 'omahaPeoplePriorCountsHiddenBets')
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_pairs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_pairs() TO service_role;

-- The live rows must already keep the order of all six pairs, or this file would install a rule production breaks.
DO $live$
DECLARE v_bad text;
BEGIN
  SELECT string_agg(pr.follower || '=' || f.state || ' needs ' || pr.leader || '=' || coalesce(l.state, 'off'), '; ') INTO v_bad
  FROM public.fn_ca_horse_option_pairs() pr
  JOIN public.ca_horse_style_switch f ON f.option = pr.follower
  LEFT JOIN public.ca_horse_style_switch l ON l.option = pr.leader
  WHERE (f.state IN ('on', 'on_shadow') AND coalesce(l.state, 'off') NOT IN ('on', 'on_shadow'))
     OR (f.state = 'shadow' AND coalesce(l.state, 'off') NOT IN ('shadow', 'on_shadow', 'on'));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'live switch rows already break the pair order: %', v_bad;
  END IF;
END
$live$;

-- Read back: six rows, the new pair among them, and the set function still reads the pairs through this function.
DO $readback$
BEGIN
  IF (SELECT count(*) FROM public.fn_ca_horse_option_pairs()) <> 6 THEN
    RAISE EXCEPTION 'the pairs function does not hold the six (follower, leader) rows';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.fn_ca_horse_option_pairs()
    WHERE follower = 'omahaTurnBetPriorIsPotTypeSplit' AND leader = 'omahaFacingBetPriorIsPeopleMeasured'
  ) THEN
    RAISE EXCEPTION 'the pairs function does not hold the turn pot type split pair';
  END IF;
  IF position('fn_ca_horse_option_pairs()' IN
       pg_get_functiondef('public.fn_ca_horse_option_switch_set(text, text, text, text)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'the installed set function does not read the pairs function';
  END IF;
  IF has_function_privilege('anon', 'public.fn_ca_horse_option_pairs()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_ca_horse_option_pairs()', 'EXECUTE') THEN
    RAISE EXCEPTION 'a browser role can read the pairs function';
  END IF;
END
$readback$;

COMMIT;
