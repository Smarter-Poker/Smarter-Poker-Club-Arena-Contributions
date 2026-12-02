-- 20261201194358_the_horse_option_switch_keeps_paired_options_in_order.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE HORSE OPTION SWITCH: A PAIRED OPTION IS SWITCHED IN ITS ORDER BY THE DATABASE ITSELF
--
-- WHY (PLO-OWNER lead-12 worker CRON, 2026-12-01; root cause P9 / P14 of docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md):
-- four options act only with another option on (B omahaTurnFacingBetPriorIsLineSplit needs A
-- omahaPeoplePriorCountsHiddenBets; E omahaHiddenBetsArePricedAsGiveUps needs A and B; R omahaRiverBluffRollIsPriced
-- needs C omahaRiverBluffIsPricedOnPeopleFolds; the aces fold twin omahaAcesFoldReraisesWhenCommitted needs the call
-- twin omahaAcesReraiseWhenCommitted). The order is enforced only in the repository switch tool
-- (checkPairedOptionOrder, PAIRED_PARENT_NOT_READY / PAIRED_CHILD_STILL_UP). The delivery wrapper the lead writes
-- with (switch-l8.sh) calls fn_ca_horse_option_switch_set directly and never reads the pairs table, so an ON of R
-- with C in shadow, or C rolled back to off under an ON R, would have been accepted (ON kit dry run, 2026-12-01
-- 19:24Z). The engine keeps R inert without C, but the switch row would then claim an option ON that does nothing,
-- and a later C write would switch on an R that nobody re-read.
--
-- WHAT THIS CHANGES:
--   - public.fn_ca_horse_option_pairs(): the pairs, (follower, leader), exactly PAIRED_OPTION_PARENTS of
--     scripts/ops/horse-option-switch-lib.mjs (tests/unit/horseOptionPairsMatchTheDatabase.test.ts fails the build
--     when the two differ).
--   - public.fn_ca_horse_option_switch_set: production's live body (= 20261201101524, read 2026-12-01 from
--     pg_get_functiondef) plus the same rule as checkPairedOptionOrder:
--       follower -> on / on_shadow  only while every leader is on or on_shadow;
--       follower -> shadow          only while every leader is shadow, on_shadow or on;
--       leader   -> off             only once every follower is off or has no row;
--       leader   -> shadow          only once no follower is on or on_shadow.
--     Every paired write takes one advisory lock (ca_horse_option_switch:pairs) before it reads the other rows.
--
-- ROLLBACK STAYS POSSIBLE (proven below and in the lane's local Postgres proof):
--   - follower first, two calls: set(R, 'shadow' | 'off'), then set(C, 'shadow' | 'off');
--   - both in ONE call, atomic: DO $$ BEGIN PERFORM public.fn_ca_horse_option_switch_set('<R>', 'shadow', <actor>, <note>);
--     PERFORM public.fn_ca_horse_option_switch_set('<C>', 'shadow', <actor>, <note>); END $$; (follower first inside
--     the block; one Management API request; any refusal undoes both);
--   - an emergency reset of a row the serving build does not register uses fn_ca_horse_option_switch_clear, which this
--     file does not change (an unregistered leader reads false in the engine, so its followers are inert).
--   - A leader going UP and a follower going DOWN are never refused by this rule.
--
-- UNCHANGED: every other rule of the set function (states, actor, note, own citation, recorded evidence, the
-- authority check of 20261201101524, the per-game scope, the serving-registry guard, the per-option lock, the audit
-- row), clear, the evidence and authority record functions, every existing row. No switch row is written or changed.
-- The install fails if any live row already breaks the order (none did on 2026-12-01 at audit #251).
--
-- COST: one IMMUTABLE function of four rows; a paired write reads at most three more indexed rows and one lock.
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
    ('omahaTurnFacingBetPriorIsLineSplit', 'omahaPeoplePriorCountsHiddenBets')
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_pairs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_pairs() TO service_role;

-- The live rows must already keep the order, or this file would install a rule production breaks.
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

-- The write: production's body (= 20261201101524) plus the pair rule.
CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_switch_set(p_option text, p_state text, p_actor text, p_note text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_states  text[] := public.fn_ca_horse_option_switch_states(p_option);
  v_old     text;
  v_at      timestamptz := now();
  v_refusal text;
  v_cited   text;
  v_check   record;
  v_live    int[];
  v_key     text;
  v_scope   text;
  v_pair    text;
BEGIN
  IF v_states IS NULL THEN
    RAISE EXCEPTION 'not a switchable option: %', coalesce(p_option, '(null)');
  END IF;
  IF p_state IS NULL OR NOT (p_state = ANY (v_states)) THEN
    RAISE EXCEPTION 'option % does not support state % (it supports %)',
      p_option, coalesce(p_state, '(null)'), array_to_string(v_states, ', ');
  END IF;
  IF p_actor IS NULL OR length(p_actor) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'an actor is required';
  END IF;
  IF p_note IS NOT NULL AND length(p_note) > 500 THEN
    RAISE EXCEPTION 'the note is longer than 500 characters';
  END IF;
  -- PAIRED OPTIONS (this migration): the repository's checkPairedOptionOrder (scripts/ops/horse-option-switch-lib.mjs
  -- PAIRED_OPTION_PARENTS), enforced where every writer meets it. A follower goes on / on_shadow only while every
  -- leader is on or on_shadow, and shadow only while every leader is shadow, on_shadow or on. A leader goes off only
  -- once every follower is off (or has no row), and shadow only once no follower is on or on_shadow. One lock for
  -- every paired option, so a follower going up and its leader going down can never pass each other.
  IF EXISTS (SELECT 1 FROM public.fn_ca_horse_option_pairs() pr WHERE p_option IN (pr.follower, pr.leader)) THEN
    PERFORM pg_advisory_xact_lock(hashtext('ca_horse_option_switch:pairs'));
    SELECT string_agg(pr.leader || '=' || coalesce(s.state, 'off'), ', ' ORDER BY pr.leader) INTO v_pair
    FROM public.fn_ca_horse_option_pairs() pr
    LEFT JOIN public.ca_horse_style_switch s ON s.option = pr.leader
    WHERE pr.follower = p_option
      AND NOT (CASE
                 WHEN p_state IN ('on', 'on_shadow') THEN coalesce(s.state, 'off') IN ('on', 'on_shadow')
                 WHEN p_state = 'shadow' THEN coalesce(s.state, 'off') IN ('shadow', 'on_shadow', 'on')
                 ELSE true
               END);
    IF v_pair IS NOT NULL THEN
      RAISE EXCEPTION 'paired option % acts only with its leader on; it cannot go % while %. Order: switch the leader first, then %.',
        p_option, p_state, v_pair, p_option;
    END IF;
    SELECT string_agg(pr.follower || '=' || s.state, ', ' ORDER BY pr.follower) INTO v_pair
    FROM public.fn_ca_horse_option_pairs() pr
    JOIN public.ca_horse_style_switch s ON s.option = pr.follower
    WHERE pr.leader = p_option
      AND CASE
            WHEN p_state = 'off' THEN s.state <> 'off'
            WHEN p_state = 'shadow' THEN s.state IN ('on', 'on_shadow')
            ELSE false
          END;
    IF v_pair IS NOT NULL THEN
      RAISE EXCEPTION 'leader % cannot go % while % still needs it. Order: switch the follower down first (or both in one transaction, follower first), then %.',
        p_option, p_state, v_pair, p_option;
    END IF;
  END IF;
  -- 'on' and 'on_shadow' (which acts as on) for a non-style option carry the option's own citation; the note is kept
  -- in the audit row below
  IF p_state IN ('on', 'on_shadow') AND NOT ('canary' = ANY (v_states))
     AND NOT (p_note IS NOT NULL AND p_note LIKE 'authority: ' || p_option || ' %'
              AND p_note ~ 'sha256 [0-9a-f]{64}') THEN
    RAISE EXCEPTION 'option % may be set % only with a note that cites its own authority (authority: % <file> sha256 <64 hex>)',
      p_option, p_state, p_option;
  END IF;
  -- and the cited sha256 is a recorded evidence file of this option (an ACCEPT or an owner-forced record)
  IF p_state IN ('on', 'on_shadow') AND NOT ('canary' = ANY (v_states))
     AND NOT EXISTS (
       SELECT 1 FROM public.ca_horse_option_switch_evidence e
       WHERE e.option = p_option
         AND e.evidence_sha256 = substring(p_note FROM 'sha256 ([0-9a-f]{64})')) THEN
    RAISE EXCEPTION 'option % may be set % only after its evidence is recorded: the sha256 its note cites has no row in ca_horse_option_switch_evidence (fn_ca_horse_option_switch_record_evidence)',
      p_option, p_state;
  END IF;
  -- and the database itself read the cited file within 2 hours and found "Evidence MET" in its status paragraph
  -- (20261201101524). Exempt: restoring an authority an earlier on / on_shadow row of this option already cited.
  IF p_state = ANY (ARRAY['on', 'on_shadow']) AND NOT ('canary' = ANY (v_states)) THEN
    v_cited := substring(p_note FROM 'sha256 ([0-9a-f]{64})');
    SELECT c.met_games, c.checked_at INTO v_check
    FROM public.ca_horse_option_switch_authority_check c
    WHERE c.option = p_option AND c.evidence_sha256 = v_cited
      AND c.checked_at >= v_at - interval '2 hours'
    ORDER BY c.checked_at DESC LIMIT 1;
    IF v_check.checked_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_horse_style_switch_audit a
         WHERE a.option = p_option AND a.new_state IN ('on', 'on_shadow')
           AND substring(a.note FROM 'sha256 ([0-9a-f]{64})') = v_cited) THEN
      RAISE EXCEPTION 'option % may be set % only after the database has read its cited authority file (sha256 %) within the last 2 hours and found "Evidence MET" in its status paragraph. Fix: run node scripts/ops/horse-option-switch.mjs set % % (it hands the file to the database itself), or record_authority first: select public.fn_ca_horse_option_switch_record_authority(''%'', ''docs/horse-option-authority.d/%.md'', <the whole file text>, <actor>). A rollback that restores an authority an earlier on row cited needs no new check.',
        p_option, p_state, v_cited, p_option, p_state, p_option, p_option;
    END IF;
    -- a per-game MET admits the write only where the published game scope keeps the option inside the MET games
    IF v_check.checked_at IS NOT NULL AND v_check.met_games IS NOT NULL THEN
      IF p_option = 'vpipFloorLimpOnlyTenHandWindow' THEN
        v_key := 'horse.vpipFloorTenHandWindowGame.plo4 / .plo5';
        SELECT coalesce(array_agg(g ORDER BY g), '{}') INTO v_live
        FROM unnest(ARRAY[4, 5]) g
        WHERE (SELECT v.settings ->> ('horse.vpipFloorTenHandWindowGame.plo' || g)
               FROM public.ca_engine_runtime_settings_active a
               JOIN public.ca_engine_runtime_settings_versions v ON v.version = a.version LIMIT 1) = '1';
        IF cardinality(v_live) = 0 THEN v_live := ARRAY[4, 5]; END IF;
      ELSE
        v_key := 'horse.omahaGameScope.' || p_option;
        SELECT v.settings ->> v_key INTO v_scope
        FROM public.ca_engine_runtime_settings_active a
        JOIN public.ca_engine_runtime_settings_versions v ON v.version = a.version LIMIT 1;
        v_live := CASE coalesce(v_scope, '0') WHEN '4' THEN ARRAY[4] WHEN '5' THEN ARRAY[5] ELSE ARRAY[4, 5] END;
      END IF;
      IF NOT (v_live <@ v_check.met_games) THEN
        RAISE EXCEPTION 'option % may be set % only inside the games its evidence is MET for (PLO%): the published runtime setting % lets it act in PLO%. Publish that scope first (scripts/runtime-settings-publish.ts), then switch.',
          p_option, p_state, array_to_string(v_check.met_games, ' and PLO'), v_key, array_to_string(v_live, ' and PLO');
      END IF;
    END IF;
  END IF;
  -- the serving engine must register the option and this state, or the row resets that engine (reset trap)
  v_refusal := public.fn_ca_horse_option_registry_refusal(p_option, p_state);
  IF v_refusal IS NOT NULL THEN
    RAISE EXCEPTION '%', v_refusal;
  END IF;

  -- the same lock key as fn_ca_horse_style_switch_set, so the two writers of one option never interleave
  PERFORM pg_advisory_xact_lock(hashtext('ca_horse_style_switch:' || p_option));
  SELECT s.state INTO v_old FROM public.ca_horse_style_switch s WHERE s.option = p_option FOR UPDATE;

  INSERT INTO public.ca_horse_style_switch AS s (option, state, updated_by, updated_at, note)
  VALUES (p_option, p_state, p_actor, v_at, p_note)
  ON CONFLICT (option) DO UPDATE
    SET state = excluded.state, updated_by = excluded.updated_by, updated_at = excluded.updated_at,
        note = excluded.note;

  INSERT INTO public.ca_horse_style_switch_audit (option, old_state, new_state, changed_by, changed_at, note)
  VALUES (p_option, v_old, p_state, p_actor, v_at, p_note);

  RETURN jsonb_build_object('option', p_option, 'state', p_state, 'updated_at', v_at);
END
$function$;

-- Probes (tests/a-migration-proves-its-functions-before-commit.law.test.ts): the new body runs before COMMIT in a
-- subtransaction that is always undone. Fixture: the pair R (omahaRiverBluffRollIsPriced) needs C
-- (omahaRiverBluffIsPricedOnPeopleFolds), both registered in production. Fixture authority files are text built
-- here, never a repo file.

-- @probe-for: public.fn_ca_horse_option_switch_set
DO $probe$
DECLARE
  v_c    text := 'omahaRiverBluffIsPricedOnPeopleFolds';
  v_r    text := 'omahaRiverBluffRollIsPriced';
  v_met  text;
  v_sha  text;
  v_cn   text;
  v_rn   text;
BEGIN
  -- schema-only rehearsal (no whitelist rows): the new body refuses the unregistered option first, and the probe ends
  IF public.fn_ca_horse_option_switch_states(v_r) IS NULL OR public.fn_ca_horse_option_switch_states(v_c) IS NULL THEN
    BEGIN
      PERFORM public.fn_ca_horse_option_switch_set(v_r, 'shadow', 'migration-probe', 'probe');
      RAISE EXCEPTION 'probe: an unregistered option was switched';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'not a switchable option:%' THEN RAISE; END IF;
    END;
    RAISE EXCEPTION 'probe-unwind';
  END IF;
  -- both down, then a follower may not go shadow with its leader off
  PERFORM public.fn_ca_horse_option_switch_set(v_r, 'off', 'migration-probe', 'off: probe');
  PERFORM public.fn_ca_horse_option_switch_set(v_c, 'off', 'migration-probe', 'off: probe');
  BEGIN
    PERFORM public.fn_ca_horse_option_switch_set(v_r, 'shadow', 'migration-probe', 'probe');
    RAISE EXCEPTION 'probe: a follower went shadow with its leader off';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'paired option % acts only with its leader on%' THEN RAISE; END IF;
  END;
  -- leader first, then follower: shadow passes
  PERFORM public.fn_ca_horse_option_switch_set(v_c, 'shadow', 'migration-probe', 'probe');
  PERFORM public.fn_ca_horse_option_switch_set(v_r, 'shadow', 'migration-probe', 'probe');
  -- a leader may not go off under a follower in shadow
  BEGIN
    PERFORM public.fn_ca_horse_option_switch_set(v_c, 'off', 'migration-probe', 'off: probe');
    RAISE EXCEPTION 'probe: a leader went off under its follower';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'leader % cannot go off while %' THEN RAISE; END IF;
  END;
  -- the follower ON with its leader in shadow is refused by the pair rule (before any authority rule)
  v_met := E'# probe\n\n**State: SHADOW.** **Evidence MET** (probe, pair R).\n';
  v_sha := encode(sha256(convert_to(v_met, 'UTF8')), 'hex');
  v_rn  := 'authority: ' || v_r || ' docs/horse-option-authority.d/' || v_r || '.md sha256 ' || v_sha;
  PERFORM public.fn_ca_horse_option_switch_record_evidence(v_r, 'docs/horse-option-authority.d/' || v_r || '.md', v_sha, 'evidence', 'migration probe', NULL, 'migration-probe');
  PERFORM public.fn_ca_horse_option_switch_record_authority(v_r, 'docs/horse-option-authority.d/' || v_r || '.md', v_met, 'migration-probe');
  BEGIN
    PERFORM public.fn_ca_horse_option_switch_set(v_r, 'on', 'migration-probe', v_rn);
    RAISE EXCEPTION 'probe: a follower went on with its leader in shadow';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'paired option % acts only with its leader on; it cannot go on while omahaRiverBluffIsPricedOnPeopleFolds=shadow%' THEN RAISE; END IF;
  END;
  -- leader ON (its own evidence and authority), then the follower ON passes
  v_met := E'# probe\n\n**State: SHADOW.** **Evidence MET** (probe, pair C).\n';
  v_sha := encode(sha256(convert_to(v_met, 'UTF8')), 'hex');
  v_cn  := 'authority: ' || v_c || ' docs/horse-option-authority.d/' || v_c || '.md sha256 ' || v_sha;
  PERFORM public.fn_ca_horse_option_switch_record_evidence(v_c, 'docs/horse-option-authority.d/' || v_c || '.md', v_sha, 'evidence', 'migration probe', NULL, 'migration-probe');
  PERFORM public.fn_ca_horse_option_switch_record_authority(v_c, 'docs/horse-option-authority.d/' || v_c || '.md', v_met, 'migration-probe');
  PERFORM public.fn_ca_horse_option_switch_set(v_c, 'on', 'migration-probe', v_cn);
  PERFORM public.fn_ca_horse_option_switch_set(v_r, 'on', 'migration-probe', v_rn);
  IF (SELECT state FROM public.ca_horse_style_switch WHERE option = v_r) <> 'on' THEN
    RAISE EXCEPTION 'probe: the follower was not admitted with its leader on';
  END IF;
  -- the leader may not go shadow under an ON follower
  BEGIN
    PERFORM public.fn_ca_horse_option_switch_set(v_c, 'shadow', 'migration-probe', 'probe');
    RAISE EXCEPTION 'probe: a leader went shadow under an ON follower';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'leader % cannot go shadow while omahaRiverBluffRollIsPriced=on%' THEN RAISE; END IF;
  END;
  -- rollback of both in one block, follower first, passes
  PERFORM public.fn_ca_horse_option_switch_set(v_r, 'shadow', 'migration-probe', 'rollback: probe');
  PERFORM public.fn_ca_horse_option_switch_set(v_c, 'shadow', 'migration-probe', 'rollback: probe');
  IF (SELECT state FROM public.ca_horse_style_switch WHERE option = v_c) <> 'shadow' THEN
    RAISE EXCEPTION 'probe: the pair rollback did not land';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE ALL ON FUNCTION public.fn_ca_horse_option_switch_set(text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_switch_set(text, text, text, text) TO service_role;

-- Read back: the set function keeps every earlier rule and has the pair rule; no browser role reaches it.
DO $readback$
DECLARE
  v_set text := pg_get_functiondef('public.fn_ca_horse_option_switch_set(text, text, text, text)'::regprocedure);
BEGIN
  IF position('fn_ca_horse_option_registry_refusal(p_option, p_state)' IN v_set) = 0
     OR position('ca_horse_option_switch_evidence' IN v_set) = 0
     OR position('NOT (''canary'' = ANY (v_states))' IN v_set) = 0
     OR position('ca_horse_option_switch_authority_check' IN v_set) = 0
     OR position('horse.omahaGameScope.' IN v_set) = 0 THEN
    RAISE EXCEPTION 'the installed set function lost an earlier rule (registry guard, evidence row, style test, authority check or game scope)';
  END IF;
  IF position('fn_ca_horse_option_pairs()' IN v_set) = 0
     OR position('ca_horse_option_switch:pairs' IN v_set) = 0 THEN
    RAISE EXCEPTION 'the installed set function does not hold the pair order';
  END IF;
  IF (SELECT count(*) FROM public.fn_ca_horse_option_pairs()) <> 5 THEN
    RAISE EXCEPTION 'the pairs function does not hold the five (follower, leader) rows';
  END IF;
  IF has_function_privilege('anon', 'public.fn_ca_horse_option_switch_set(text, text, text, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_ca_horse_option_switch_set(text, text, text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'a browser role can reach the option switch';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.fn_ca_horse_option_switch_set(text, text, text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role cannot write the switch';
  END IF;
END
$readback$;

COMMIT;
