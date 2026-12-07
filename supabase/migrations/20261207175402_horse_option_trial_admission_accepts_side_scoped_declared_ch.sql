-- 20261207175402_horse_option_trial_admission_accepts_side_scoped_declared_ch.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY (2026-12-07 Forensic Hardening, M-C3; #12698 side-scoped trials):
--
-- Engine-side `HorseOptionTrial.ts` accepts side-scoped `declared_changes` entries
-- (`ip:<from>><to>` and `oop:<from>><to>` alongside unscoped `<from>><to>` and `stackoff`)
-- via `DECLARED = /^(?:(?:ip|oop):)?(fold|check|call|bet|raise|allin)>(fold|check|call|bet|raise|allin)$/`.
--
-- Previously `public.fn_ca_horse_option_trial_record_admission` (20261203205750) only allowed
-- unscoped `^(fold|check|call|bet|raise|allin)>(fold|check|call|bet|raise|allin)$`, rejecting
-- every authority document that declared `ip:` or `oop:` side-scoped changes before a trial
-- could even be admitted.
--
-- This engine-inert forward migration updates `public.fn_ca_horse_option_trial_record_admission`
-- to use the exact same regex as `HorseOptionTrial.ts`, preserving every existing lead-actor,
-- safety-bar (E1..E6), offline-reason (E7), privilege (REVOKE/GRANT), and immutability gate.

BEGIN;

SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_record_admission(
  p_option text, p_game text, p_path text, p_text text, p_actor text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_states  text[] := public.fn_ca_horse_option_switch_states(p_option);
  v_lines   text[];
  v_n       integer;
  v_i       integer;
  v_status  text := '';
  v_m       text[];
  v_bars    text;
  v_safety  jsonb := '{}'::jsonb;
  v_bar     text;
  v_reason  text;
  v_repl    text[];
  v_decl    text[];
  v_d       text;
  v_sha     text;
  v_id      bigint;
BEGIN
  IF NOT public.fn_ca_horse_option_trial_actor_is_lead(p_actor) THEN
    RAISE EXCEPTION 'only the PLO-OWNER lead records a trial admission (actor "PLO-OWNER lead-<n> (Claude session_<id>)"); got %',
      coalesce(p_actor, '(null)');
  END IF;
  IF v_states IS NULL OR NOT ('on' = ANY (v_states)) OR 'canary' = ANY (v_states) THEN
    RAISE EXCEPTION 'option % cannot be in a trial: not a registered option that takes on', coalesce(p_option, '(null)');
  END IF;
  IF p_option = ANY (public.fn_ca_horse_option_trial_refused()) THEN
    RAISE EXCEPTION 'option % cannot be in a trial: a main-thread reader gates on it and would not see the trial', p_option;
  END IF;
  IF p_game IS NULL OR p_game NOT IN ('plo4', 'plo5', 'nlh_cash') THEN
    RAISE EXCEPTION 'a trial game is plo4, plo5 or nlh_cash (got %)', coalesce(p_game, '(null)');
  END IF;
  IF p_path IS DISTINCT FROM ('docs/horse-option-authority.d/' || p_option || '.md') THEN
    RAISE EXCEPTION 'the authority file of option % is docs/horse-option-authority.d/%.md (got %)',
      p_option, p_option, coalesce(p_path, '(null)');
  END IF;
  IF p_text IS NULL OR length(p_text) NOT BETWEEN 1 AND 2000000 THEN
    RAISE EXCEPTION 'the whole authority file text is required (1 to 2,000,000 characters)';
  END IF;
  -- the status paragraph: the first paragraph under the "# " title (as fn_ca_horse_option_switch_record_authority)
  v_lines := string_to_array(p_text, E'\n');
  v_n := coalesce(array_length(v_lines, 1), 0);
  v_i := 1;
  WHILE v_i <= v_n AND left(v_lines[v_i], 2) <> '# ' LOOP v_i := v_i + 1; END LOOP;
  IF v_i > v_n THEN RAISE EXCEPTION 'the authority file of option % has no "# " title', p_option; END IF;
  v_i := v_i + 1;
  WHILE v_i <= v_n AND v_lines[v_i] ~ '^\s*$' LOOP v_i := v_i + 1; END LOOP;
  WHILE v_i <= v_n AND v_lines[v_i] !~ '^\s*$' AND left(v_lines[v_i], 1) <> '#' LOOP
    v_status := v_status || CASE WHEN v_status = '' THEN '' ELSE ' ' END || v_lines[v_i];
    v_i := v_i + 1;
  END LOOP;
  v_m := regexp_match(regexp_replace(v_status, '\*', '', 'g'),
                      'TRIAL ADMITTED for ' || p_game || ' bars ([0-9a-f]{64})');
  IF v_m IS NULL THEN
    RAISE EXCEPTION 'the status paragraph of option % does not state "TRIAL ADMITTED for % bars <sha256>"', p_option, p_game;
  END IF;
  v_bars := v_m[1];
  -- the "## Trial admission" section: "- E1: PASS" ... "- E6: PASS", "- E7: <why the offline bars cannot decide>",
  -- "- Replaces: <bar>, <bar>", "- Declared changes: [ip:|oop:]call>fold, call>raise[, stackoff]"
  v_i := 1;
  WHILE v_i <= v_n AND v_lines[v_i] !~ '^## Trial admission\s*$' LOOP v_i := v_i + 1; END LOOP;
  IF v_i > v_n THEN RAISE EXCEPTION 'the authority file of option % has no "## Trial admission" section', p_option; END IF;
  v_i := v_i + 1;
  WHILE v_i <= v_n AND left(v_lines[v_i], 3) <> '## ' LOOP
    v_m := regexp_match(v_lines[v_i], '^- (E1b|E[1-7]|Replaces|Declared changes): (.*)$');
    IF v_m IS NOT NULL THEN
      IF v_m[1] = 'E7' THEN v_reason := btrim(v_m[2]);
      ELSIF v_m[1] = 'Replaces' THEN
        SELECT array_agg(btrim(x)) INTO v_repl FROM unnest(string_to_array(v_m[2], ',')) x WHERE btrim(x) <> '';
      ELSIF v_m[1] = 'Declared changes' THEN
        SELECT coalesce(array_agg(btrim(x)), '{}') INTO v_decl FROM unnest(string_to_array(v_m[2], ',')) x
        WHERE btrim(x) NOT IN ('', 'none');
      ELSE v_safety := v_safety || jsonb_build_object(v_m[1], btrim(v_m[2]));
      END IF;
    END IF;
    v_i := v_i + 1;
  END LOOP;
  FOREACH v_bar IN ARRAY ARRAY['E1', 'E1b', 'E2', 'E3', 'E4', 'E5', 'E6'] LOOP
    IF coalesce(v_safety ->> v_bar, '') !~ '^PASS\M' THEN
      RAISE EXCEPTION 'option % cannot enter a trial: safety bar % is not recorded PASS (a safety failure is never routed to a trial)',
        p_option, v_bar;
    END IF;
  END LOOP;
  IF v_reason IS NULL OR length(v_reason) < 80 THEN
    RAISE EXCEPTION 'option % cannot enter a trial: E7 must state (80+ characters) which bars failed, by which instrument, and why that instrument cannot decide here',
      p_option;
  END IF;
  IF v_repl IS NULL OR cardinality(v_repl) = 0 THEN
    RAISE EXCEPTION 'option % cannot enter a trial: "- Replaces:" must name the bars the trial result may replace', p_option;
  END IF;
  IF v_decl IS NULL THEN v_decl := '{}'; END IF;
  FOREACH v_d IN ARRAY v_decl LOOP
    IF v_d !~ '^(?:(?:ip|oop):)?(fold|check|call|bet|raise|allin)>(fold|check|call|bet|raise|allin)$' AND v_d <> 'stackoff' THEN
      RAISE EXCEPTION 'declared change % is not [ip:|oop:]<kind>><kind> or stackoff', v_d;
    END IF;
  END LOOP;
  v_sha := encode(sha256(convert_to(p_text, 'UTF8')), 'hex');
  INSERT INTO public.ca_horse_option_trial_admission
    (option, game, authority_path, authority_sha256, bars_sha256, safety, offline_reason, replaces_bars,
     declared_changes, checked_by)
  VALUES (p_option, p_game, p_path, v_sha, v_bars, v_safety, v_reason, v_repl, v_decl, p_actor)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('admission_id', v_id, 'option', p_option, 'game', p_game, 'authority_sha256', v_sha,
                            'bars_sha256', v_bars, 'replaces_bars', to_jsonb(v_repl),
                            'declared_changes', to_jsonb(v_decl));
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_record_admission(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_trial_record_admission(text, text, text, text, text) TO service_role;

-- @probe-for: public.fn_ca_horse_option_trial_record_admission
DO $probe$
DECLARE
  v_opt  text;
  v_bars text := repeat('a', 64);
  v_lead text := 'PLO-OWNER lead-15 (Claude session_migrationprobe)';
  v_doc  text;
  v_res  jsonb;
BEGIN
  SELECT s.option INTO v_opt FROM public.ca_horse_style_switch s
   WHERE s.state = 'off'
     AND 'on' = ANY (coalesce(public.fn_ca_horse_option_switch_states(s.option), '{}'))
     AND NOT 'canary' = ANY (coalesce(public.fn_ca_horse_option_switch_states(s.option), '{}'))
     AND NOT s.option = ANY (public.fn_ca_horse_option_trial_refused())
   ORDER BY s.option LIMIT 1;
  IF v_opt IS NOT NULL THEN
    v_doc := '# ' || v_opt || E'\n\nEvidence NOT MET for PLO5; TRIAL ADMITTED for plo5 bars ' || v_bars || E'.\n\n## Trial admission\n\n'
      || E'- E1: PASS probe\n- E1b: PASS probe\n- E2: PASS probe\n- E3: PASS probe\n- E4: PASS probe\n- E5: PASS probe\n- E6: PASS probe\n'
      || '- E7: migration probe only: this text exercises side-scoped ip:/oop: trial admission inside a subtransaction that is always undone'
      || E'\n- Replaces: probe\n- Declared changes: ip:fold>call, oop:call>fold, call>raise, stackoff\n';
    v_res := public.fn_ca_horse_option_trial_record_admission(
      v_opt, 'plo5', 'docs/horse-option-authority.d/' || v_opt || '.md', v_doc, v_lead);
    IF (v_res -> 'declared_changes') IS DISTINCT FROM '["ip:fold>call","oop:call>fold","call>raise","stackoff"]'::jsonb THEN
      RAISE EXCEPTION 'probe mismatch: got %', v_res;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
