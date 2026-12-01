-- 20261201101524_the_horse_option_switch_on_needs_a_server_checked_authority.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE HORSE OPTION SWITCH: AN ON WRITE NEEDS AN AUTHORITY FILE THE DATABASE HAS READ AND FOUND "Evidence MET"
--
-- WHY (PLO-OWNER lead-12 worker WIRING, 2026-12-01): five options were switched ON between 2026-11-28 and
-- 2026-11-29 (audits #212, #217, #218, #235, #238) while the authority file each switch note cited said
-- "Evidence NOT MET ... this file does not authorize switching the option on". The repo's switch tool refuses
-- that (scripts/ops/horse-option-switch.mjs preflight, AUTHORITY_EVIDENCE_NOT_MET), but lane wrappers called
-- fn_ca_horse_option_switch_set directly through the Management API: the database checked only that the cited
-- sha256 had an evidence row, and an evidence row says nothing about what the file claims. The same wrappers
-- skipped the records step, so docs/horse-option-switch-state.json stood at audit #210 while production reached #244.
--
-- WHAT THIS CHANGES:
--   - public.ca_horse_option_switch_authority_check: one row per check the database made of an authority file.
--   - public.fn_ca_horse_option_switch_record_authority(p_option, p_path, p_text, p_actor): the caller hands the
--     WHOLE authority file. The database computes its sha256 itself and reads its status paragraph (the first
--     paragraph under the `# ` title) exactly as parseAuthorityDocEvidence in scripts/ops/horse-option-switch-lib.mjs
--     does: "Evidence NOT MET" refuses, "Evidence MET" is recorded, anything else refuses. The path must be the
--     option's own file, docs/horse-option-authority.d/<option>.md.
--   - public.fn_ca_horse_option_switch_set: production's live body (read 2026-12-01 from pg_get_functiondef, equal
--     to 20261119233811) plus ONE rule: 'on' or 'on_shadow' for a non-style option needs a check row of this option
--     with the sha256 its note cites, made in the last 2 hours. EXEMPT, so nothing that works today stops working:
--     off and shadow (never gated), and a write that restores an authority an earlier on / on_shadow audit row of the
--     same option already cited (a rollback to the previous on row, or re-writing the current one). So every option
--     ON today keeps its row, can be rolled back to off, and can be restored by rollback without a new check.
--
-- CONSEQUENCE (lead-12 ruling, 2026-12-01): an option kept ON by lead ruling with its status NOT MET stays ON, but
-- any FUTURE on write that cites a new authority file needs that file to say "Evidence MET" first. A shadow-arbitrated
-- ON therefore needs a docs PR carrying the live evidence (merged, so the serving tree has the file) before the switch.
--
-- THE FIX A REFUSED WRITER RUNS: node scripts/ops/horse-option-switch.mjs set <option> on --authority <file> ...
-- (it records the check itself), or call fn_ca_horse_option_switch_record_authority with the file's text first.
--
-- UNCHANGED: every other rule of the set function (states, actor, note length, own citation, recorded evidence, the
-- serving-registry guard, the advisory lock, the audit row), clear, the evidence record function, the reads, every
-- existing row. No switch row is written or changed.
--
-- COST: one new table (empty) and two functions, in one transaction. The set function reads at most two indexed rows
-- more per on write.
BEGIN;

SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.ca_horse_option_switch_authority_check (
  id               bigserial PRIMARY KEY,
  option           text        NOT NULL,
  evidence_path    text        NOT NULL,
  evidence_sha256  text        NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  status_paragraph text        NOT NULL,
  met_games        int[],
  checked_by       text        NOT NULL,
  checked_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ca_horse_option_switch_authority_check_option_sha
  ON public.ca_horse_option_switch_authority_check (option, evidence_sha256, checked_at DESC);
ALTER TABLE public.ca_horse_option_switch_authority_check ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_horse_option_switch_authority_check FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.ca_horse_option_switch_authority_check_id_seq FROM PUBLIC, anon, authenticated, service_role;
-- the tool reads the checks back; only the SECURITY DEFINER function writes them
GRANT SELECT ON TABLE public.ca_horse_option_switch_authority_check TO service_role;

-- The status paragraph of an authority file, read as parseAuthorityDocEvidence reads it.
CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_switch_record_authority(
  p_option text, p_path text, p_text text, p_actor text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_states text[] := public.fn_ca_horse_option_switch_states(p_option);
  v_lines  text[];
  v_n      integer;
  v_i      integer;
  v_status text := '';
  v_sha    text;
  v_id     bigint;
  v_plain  text;
  v_met    int[];
  v_not    int[];
  v_games  int[];
BEGIN
  IF v_states IS NULL THEN
    RAISE EXCEPTION 'not a switchable option: %', coalesce(p_option, '(null)');
  END IF;
  IF NOT ('on' = ANY (v_states)) OR 'canary' = ANY (v_states) THEN
    RAISE EXCEPTION 'option % takes no authority check (off-only or a style option)', p_option;
  END IF;
  IF p_path IS DISTINCT FROM ('docs/horse-option-authority.d/' || p_option || '.md') THEN
    RAISE EXCEPTION 'the authority file of option % is docs/horse-option-authority.d/%.md (got %)',
      p_option, p_option, coalesce(p_path, '(null)');
  END IF;
  IF p_text IS NULL OR length(p_text) NOT BETWEEN 1 AND 2000000 THEN
    RAISE EXCEPTION 'the whole authority file text is required (1 to 2,000,000 characters)';
  END IF;
  IF p_actor IS NULL OR length(p_actor) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'an actor is required';
  END IF;
  v_lines := string_to_array(p_text, E'\n');
  v_n := coalesce(array_length(v_lines, 1), 0);
  v_i := 1;
  WHILE v_i <= v_n AND left(v_lines[v_i], 2) <> '# ' LOOP v_i := v_i + 1; END LOOP;
  IF v_i > v_n THEN
    RAISE EXCEPTION 'the authority file of option % has no "# " title, so it has no status paragraph', p_option;
  END IF;
  v_i := v_i + 1;
  WHILE v_i <= v_n AND v_lines[v_i] ~ '^\s*$' LOOP v_i := v_i + 1; END LOOP;
  WHILE v_i <= v_n AND v_lines[v_i] !~ '^\s*$' AND left(v_lines[v_i], 1) <> '#' LOOP
    v_status := v_status || CASE WHEN v_status = '' THEN '' ELSE ' ' END || v_lines[v_i];
    v_i := v_i + 1;
  END LOOP;
  -- PER-GAME STATUS (lead-12 ruling 2026-12-01): "Evidence MET for PLO5; Evidence NOT MET for PLO4" is a claim per
  -- game. The games of a "... MET for <games>" or "... NOT MET for <games>" phrase are the PLO4 / PLO5 named up to
  -- the next '.' or ';', markdown '*' and parentheses removed. A plain "Evidence NOT MET" refuses; a plain "Evidence MET" covers
  -- every game (met_games NULL); otherwise met_games = the MET games less the NOT MET games, checked against the
  -- published game scope at the set function.
  v_plain := regexp_replace(regexp_replace(v_status, '\*', '', 'g'), '\([^()]*\)', '', 'g');
  SELECT coalesce(array_agg(DISTINCT x.g ORDER BY x.g), '{}') INTO v_met
  FROM (SELECT (regexp_matches(m.s, 'PLO([45])', 'g'))[1]::int AS g
        FROM (SELECT (regexp_matches(v_plain, 'Evidence MET for ([^.;]*)', 'g'))[1] AS s) m) x;
  SELECT coalesce(array_agg(DISTINCT x.g ORDER BY x.g), '{}') INTO v_not
  FROM (SELECT (regexp_matches(m.s, 'PLO([45])', 'g'))[1]::int AS g
        FROM (SELECT (regexp_matches(v_plain, 'Evidence NOT MET for ([^.;]*)', 'g'))[1] AS s) m) x;
  IF v_plain ~ '\mEvidence NOT MET\M(?! for PLO[45])' THEN
    RAISE EXCEPTION 'the authority file of option % states "Evidence NOT MET" in its status paragraph: it does not authorize an on write (land the evidence in the file first)', p_option;
  END IF;
  IF v_plain ~ '\mEvidence MET\M(?! for PLO[45])' AND cardinality(v_not) = 0 THEN
    v_games := NULL;
  ELSIF cardinality(v_met) > 0 THEN
    SELECT coalesce(array_agg(g ORDER BY g), '{}') INTO v_games FROM unnest(v_met) g WHERE NOT (g = ANY (v_not));
    IF cardinality(v_games) = 0 THEN
      RAISE EXCEPTION 'the authority file of option % states "Evidence MET" for no game it does not also state NOT MET for', p_option;
    END IF;
    IF v_games @> ARRAY[4, 5] THEN v_games := NULL; END IF;
  ELSE
    RAISE EXCEPTION 'the authority file of option % does not state "Evidence MET" in its status paragraph', p_option;
  END IF;
  v_sha := encode(sha256(convert_to(p_text, 'UTF8')), 'hex');
  INSERT INTO public.ca_horse_option_switch_authority_check
    (option, evidence_path, evidence_sha256, status_paragraph, met_games, checked_by)
  VALUES (p_option, p_path, v_sha, left(v_status, 2000), v_games, p_actor)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id, 'option', p_option, 'evidence_sha256', v_sha, 'evidence', 'met',
                            'met_games', to_jsonb(v_games));
END
$function$;

-- The write: production's body (= 20261119233811) plus the authority-check rule.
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

-- Probes (tests/a-migration-proves-its-functions-before-commit.law.test.ts): each runs the new bodies before COMMIT in
-- a subtransaction that is always undone. Fixture option: omahaAcesFoldReraisesWhenCommitted (registered in production;
-- on a schema-only rehearsal with no whitelist rows each probe runs its function's first refusal and stops).
-- Fixture files are text built here, never a repo file; their sha256 are computed here.

-- @probe-for: public.fn_ca_horse_option_switch_record_authority
DO $probe$
DECLARE
  v_opt  text := 'omahaAcesFoldReraisesWhenCommitted';
  v_path text;
  v_met  text := E'# probe\n\n**State: OFF.** Probe file. **Evidence MET** (probe).\n\n## Next\n\nEvidence NOT MET below the status paragraph is not read.\n';
  v_not  text := E'# probe\n\nProbe file. **Evidence NOT MET**: the grades are pending.\n';
  v_none text := E'# probe\n\nProbe file with no claim.\n\nEvidence MET only in a later paragraph.\n';
  v_out  jsonb;
BEGIN
  -- the fixture option is a registered PLO option. On a schema-only rehearsal (no whitelist rows) the new body still
  -- runs: it refuses the unregistered option first, and the probe ends there (this file never writes the whitelist)
  v_path := 'docs/horse-option-authority.d/' || v_opt || '.md';
  IF public.fn_ca_horse_option_switch_states(v_opt) IS NULL THEN
    BEGIN
      PERFORM public.fn_ca_horse_option_switch_record_authority(v_opt, v_path, E'# x\n\n**Evidence MET**\n', 'migration-probe');
      RAISE EXCEPTION 'probe: an unregistered option was recorded';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'not a switchable option:%' THEN RAISE; END IF;
    END;
    RAISE EXCEPTION 'probe-unwind';
  END IF;
  v_out := public.fn_ca_horse_option_switch_record_authority(v_opt, v_path, v_met, 'migration-probe');
  IF v_out ->> 'evidence_sha256' <> encode(sha256(convert_to(v_met, 'UTF8')), 'hex') THEN
    RAISE EXCEPTION 'probe: the recorded sha256 is not the sha256 of the text (%)', v_out;
  END IF;
  BEGIN
    PERFORM public.fn_ca_horse_option_switch_record_authority(v_opt, v_path, v_not, 'migration-probe');
    RAISE EXCEPTION 'probe: a NOT MET file was recorded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%states "Evidence NOT MET"%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.fn_ca_horse_option_switch_record_authority(v_opt, v_path, v_none, 'migration-probe');
    RAISE EXCEPTION 'probe: a file without a claim in its status paragraph was recorded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%does not state "Evidence MET"%' THEN RAISE; END IF;
  END;
  -- per game: MET for PLO5 and NOT MET for PLO4 records PLO5 only; MET for both games records every game
  v_out := public.fn_ca_horse_option_switch_record_authority(v_opt, v_path,
    E'# probe\n\n**Evidence MET for PLO5; Evidence NOT MET for PLO4 (probe).**\n', 'migration-probe');
  IF (v_out -> 'met_games') <> '[5]'::jsonb THEN
    RAISE EXCEPTION 'probe: a PLO5-only status did not record PLO5 alone (%)', v_out;
  END IF;
  v_out := public.fn_ca_horse_option_switch_record_authority(v_opt, v_path,
    E'# probe\n\n**Evidence MET for PLO5 (2026-11-28) and for PLO4 (re-graded).**\n', 'migration-probe');
  IF (v_out -> 'met_games') <> 'null'::jsonb THEN
    RAISE EXCEPTION 'probe: a both-games status did not record every game (%)', v_out;
  END IF;
  BEGIN
    PERFORM public.fn_ca_horse_option_switch_record_authority(v_opt, 'docs/other.md', v_met, 'migration-probe');
    RAISE EXCEPTION 'probe: a file at another path was recorded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'the authority file of option % is docs/horse-option-authority.d/%' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_horse_option_switch_set
DO $probe$
DECLARE
  v_opt  text := 'omahaAcesFoldReraisesWhenCommitted';
  v_path text;
  v_met  text := E'# probe\n\nProbe file. **Evidence MET** (probe, set).\n';
  v_sha  text;
  v_note text;
BEGIN
  -- the fixture option is a registered PLO option. On a schema-only rehearsal (no whitelist rows) the new body still
  -- runs: it refuses the unregistered option first, and the probe ends there (this file never writes the whitelist)
  v_path := 'docs/horse-option-authority.d/' || v_opt || '.md';
  IF public.fn_ca_horse_option_switch_states(v_opt) IS NULL THEN
    BEGIN
      PERFORM public.fn_ca_horse_option_switch_set(v_opt, 'on', 'migration-probe', 'authority: ' || v_opt || ' ' || v_path || ' sha256 ' || repeat('a', 64));
      RAISE EXCEPTION 'probe: an unregistered option was switched';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'not a switchable option:%' THEN RAISE; END IF;
    END;
    RAISE EXCEPTION 'probe-unwind';
  END IF;
  v_sha  := encode(sha256(convert_to(v_met, 'UTF8')), 'hex');
  v_note := 'authority: ' || v_opt || ' ' || v_path || ' sha256 ' || v_sha;
  -- the evidence row of today's rule (an ACCEPT); without the authority check an on write is REFUSED, as a direct
  -- Management API call from a wrapper is now
  PERFORM public.fn_ca_horse_option_switch_record_evidence(v_opt, v_path, v_sha, 'evidence', 'migration probe', NULL, 'migration-probe');
  BEGIN
    PERFORM public.fn_ca_horse_option_switch_set(v_opt, 'on', 'migration-probe', v_note);
    RAISE EXCEPTION 'probe: an on write without an authority check was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%only after the database has read its cited authority file%horse-option-switch.mjs set%record_authority first%' THEN RAISE; END IF;
  END;
  -- shadow and off are never gated
  PERFORM public.fn_ca_horse_option_switch_set(v_opt, 'shadow', 'migration-probe', 'migration probe shadow');
  -- the official sequence (record_authority, then set) passes
  PERFORM public.fn_ca_horse_option_switch_record_authority(v_opt, v_path, v_met, 'migration-probe');
  PERFORM public.fn_ca_horse_option_switch_set(v_opt, 'on', 'migration-probe', v_note);
  IF (SELECT state FROM public.ca_horse_style_switch WHERE option = v_opt) <> 'on' THEN
    RAISE EXCEPTION 'probe: the recorded authority did not admit the on write';
  END IF;
  -- rollback to off needs nothing; restoring the same authority needs no new check, even when the check is old
  PERFORM public.fn_ca_horse_option_switch_set(v_opt, 'off', 'migration-probe', 'off: migration probe rollback');
  DELETE FROM public.ca_horse_option_switch_authority_check WHERE option = v_opt AND evidence_sha256 = v_sha;
  PERFORM public.fn_ca_horse_option_switch_set(v_opt, 'on', 'migration-probe', v_note);
  IF (SELECT state FROM public.ca_horse_style_switch WHERE option = v_opt) <> 'on' THEN
    RAISE EXCEPTION 'probe: restoring an authority an earlier on row cited was refused';
  END IF;
  -- a PLO5-only MET does not admit an on write while the published scope lets the option act in PLO4 too (the fixture
  -- option has no horse.omahaGameScope key in the active settings: both games)
  v_met  := E'# probe\n\n**Evidence MET for PLO5; Evidence NOT MET for PLO4 (probe, set).**\n';
  v_sha  := encode(sha256(convert_to(v_met, 'UTF8')), 'hex');
  v_note := 'authority: ' || v_opt || ' ' || v_path || ' sha256 ' || v_sha;
  PERFORM public.fn_ca_horse_option_switch_record_evidence(v_opt, v_path, v_sha, 'evidence', 'migration probe', NULL, 'migration-probe');
  PERFORM public.fn_ca_horse_option_switch_record_authority(v_opt, v_path, v_met, 'migration-probe');
  IF (SELECT v.settings ->> ('horse.omahaGameScope.' || v_opt)
      FROM public.ca_engine_runtime_settings_active a
      JOIN public.ca_engine_runtime_settings_versions v ON v.version = a.version LIMIT 1) IS NULL THEN
    BEGIN
      PERFORM public.fn_ca_horse_option_switch_set(v_opt, 'on', 'migration-probe', v_note);
      RAISE EXCEPTION 'probe: a PLO5-only MET admitted an on write with no published scope';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE '%only inside the games its evidence is MET for (PLO5)%horse.omahaGameScope.%' THEN RAISE; END IF;
    END;
  END IF;
  -- a check older than 2 hours does not admit a NEW authority
  v_met  := v_met || E'\nchanged\n';
  v_sha  := encode(sha256(convert_to(v_met, 'UTF8')), 'hex');
  v_note := 'authority: ' || v_opt || ' ' || v_path || ' sha256 ' || v_sha;
  PERFORM public.fn_ca_horse_option_switch_record_evidence(v_opt, v_path, v_sha, 'evidence', 'migration probe', NULL, 'migration-probe');
  PERFORM public.fn_ca_horse_option_switch_record_authority(v_opt, v_path, v_met, 'migration-probe');
  UPDATE public.ca_horse_option_switch_authority_check SET checked_at = now() - interval '3 hours'
  WHERE option = v_opt AND evidence_sha256 = v_sha;
  BEGIN
    PERFORM public.fn_ca_horse_option_switch_set(v_opt, 'on_shadow', 'migration-probe', v_note);
    RAISE EXCEPTION 'probe: a stale authority check admitted a new authority';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%only after the database has read its cited authority file%' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE ALL ON FUNCTION public.fn_ca_horse_option_switch_record_authority(text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_switch_set(text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_switch_record_authority(text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_switch_set(text, text, text, text) TO service_role;

-- Read back: the set function keeps every earlier rule and has the authority-check rule; no browser role reaches
-- either function or the table. Any miss rolls the whole file back.
DO $readback$
DECLARE
  v_set text := pg_get_functiondef('public.fn_ca_horse_option_switch_set(text, text, text, text)'::regprocedure);
BEGIN
  IF position('fn_ca_horse_option_registry_refusal(p_option, p_state)' IN v_set) = 0
     OR position('ca_horse_option_switch_evidence' IN v_set) = 0
     OR position('NOT (''canary'' = ANY (v_states))' IN v_set) = 0 THEN
    RAISE EXCEPTION 'the installed set function lost an earlier rule (registry guard, evidence row or style test)';
  END IF;
  IF position('ca_horse_option_switch_authority_check' IN v_set) = 0
     OR position('ca_horse_style_switch_audit a' IN v_set) = 0 THEN
    RAISE EXCEPTION 'the installed set function does not hold on writes to the authority check';
  END IF;
  IF has_function_privilege('anon', 'public.fn_ca_horse_option_switch_set(text, text, text, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_ca_horse_option_switch_set(text, text, text, text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_ca_horse_option_switch_record_authority(text, text, text, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_ca_horse_option_switch_record_authority(text, text, text, text)', 'EXECUTE')
     OR has_table_privilege('anon', 'public.ca_horse_option_switch_authority_check', 'SELECT')
     OR has_table_privilege('authenticated', 'public.ca_horse_option_switch_authority_check', 'SELECT') THEN
    RAISE EXCEPTION 'a browser role can reach the option switch authority check';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.fn_ca_horse_option_switch_record_authority(text, text, text, text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_ca_horse_option_switch_set(text, text, text, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role cannot record an authority check or write the switch';
  END IF;
END
$readback$;

COMMIT;
