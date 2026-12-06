-- 20261203205750_horse_option_trial_instrument_ships_dark.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY (PLO-OWNER lead-14 worker TRIAL, 2026-12-03; design l14-ab/DESIGN.md sha256 a6040f3e,
-- lead ruling 2026-12-03 2:50 PM CST; engine side server/src/engine/HorseOptionTrial.ts):
--
-- The randomised split trial of ONE Horse option, DARK. This file creates no trial and prepares none: with no row in
-- ca_horse_option_trial the engine applies nothing (fn_ca_horse_option_trial_effective answers no trial).
--
-- WHY. Four fixes failed the fold-rate-versus-break-even bar while the realised chips of their added calls came out
-- positive; the hand audit is NOT validated (JOB C, 2026-12-03 20:35Z) and matched realised chips are confounded by
-- selection. A split assigned before the hand is the only unconfounded instrument. It needs a place outside the
-- switch: a `trial` state in ca_horse_style_switch would make every older build void the whole option set
-- (optionSwitchStatesFrom), so the trial lives in its OWN table with its OWN read call.
--
-- WHAT:
--   ca_horse_option_trial_admission  the entry check, made by the database from the option's whole authority file:
--                                    "TRIAL ADMITTED for <game> bars <sha256>" in its status paragraph and a
--                                    "## Trial admission" section whose E1..E6 safety bars all read PASS, E7 states
--                                    why the offline bars cannot decide (80+ characters), the bars it replaces, the
--                                    changes it declares. Lead actor only.
--   ca_horse_option_trial            the trial rows. HARD CAPS as CHECKs: share_bp 1..2000 (20% ON), a horizon of at
--                                    most 21 days, ONE running trial at a time (unique index), harm_z in [-2, 0),
--                                    chip_cap in (0, 10000]. A row's terms never change after it is written (trigger);
--                                    a stopped or expired trial never runs again.
--   ca_horse_trial_receipts          one row per in-trial Horse decision of a people-present table hand (arm, the
--                                    option's verdict before and after, applied, chips from the node on).
--   fn_ca_horse_option_trial_record_admission / _set   lead actor only, every entry rule checked here.
--   fn_ca_horse_option_trial_stop    anyone with the service role, any time, no checks: stopping is never gated.
--   fn_ca_horse_option_trial_effective  what the engines read every 30 s. It first applies the AUTOMATIC STOPS, with no
--                                    agent running: S4 expiry; and at most every 5 minutes S1 harm (ON-arm changed
--                                    decisions >= min_changed and the per-changed-decision estimate below harm_z SE),
--                                    S2 broken split (hands by arm off the share by more than 3 SE once 200 hands),
--                                    S3 chip cap (ON-arm changed decisions' chips net of the OFF stratum mean below
--                                    -chip_cap), S5 three workers tripped. Then it returns {version:1, trials:[...]}.
--
-- UNCHANGED: every switch row, the switch set function and its Evidence MET authority check (a trial result never
-- turns an option on: ON still goes through fn_ca_horse_option_switch_set), every other table.

BEGIN;

SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.ca_horse_option_trial_admission (
  id                 bigserial PRIMARY KEY,
  option             text        NOT NULL,
  game               text        NOT NULL CHECK (game IN ('plo4', 'plo5', 'nlh_cash')),
  authority_path     text        NOT NULL,
  authority_sha256   text        NOT NULL CHECK (authority_sha256 ~ '^[0-9a-f]{64}$'),
  bars_sha256        text        NOT NULL CHECK (bars_sha256 ~ '^[0-9a-f]{64}$'),
  safety             jsonb       NOT NULL,
  offline_reason     text        NOT NULL CHECK (length(offline_reason) BETWEEN 80 AND 4000),
  replaces_bars      text[]      NOT NULL CHECK (cardinality(replaces_bars) BETWEEN 1 AND 20),
  declared_changes   text[]      NOT NULL CHECK (cardinality(declared_changes) <= 30),
  checked_by         text        NOT NULL,
  checked_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ca_horse_option_trial_admission_key
  ON public.ca_horse_option_trial_admission (option, game, bars_sha256, checked_at DESC);

CREATE TABLE IF NOT EXISTS public.ca_horse_option_trial (
  trial_id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  option             text        NOT NULL,
  game               text        NOT NULL CHECK (game IN ('plo4', 'plo5', 'nlh_cash')),
  share_bp           integer     NOT NULL CHECK (share_bp BETWEEN 1 AND 2000),
  starts_at          timestamptz NOT NULL,
  expires_at         timestamptz NOT NULL,
  bars_sha256        text        NOT NULL CHECK (bars_sha256 ~ '^[0-9a-f]{64}$'),
  authority_sha256   text        NOT NULL CHECK (authority_sha256 ~ '^[0-9a-f]{64}$'),
  admission_id       bigint      NOT NULL REFERENCES public.ca_horse_option_trial_admission (id),
  code_version       text        NOT NULL CHECK (code_version ~ '^[0-9a-f]{40}$'),
  replaces_bars      text[]      NOT NULL,
  declared_changes   text[]      NOT NULL,
  harm_z             numeric     NOT NULL CHECK (harm_z >= -2.0 AND harm_z < 0),
  min_changed        integer     NOT NULL CHECK (min_changed BETWEEN 20 AND 200),
  chip_cap           numeric     NOT NULL CHECK (chip_cap > 0 AND chip_cap <= 10000),
  status             text        NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'stopped', 'expired')),
  stop_reason        text,
  stopped_at         timestamptz,
  stopped_by         text,
  last_checked_at    timestamptz,
  last_check         jsonb,
  actor              text        NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ca_horse_option_trial_horizon CHECK (
    expires_at > starts_at AND expires_at <= starts_at + interval '21 days'),
  CONSTRAINT ca_horse_option_trial_stop_reason CHECK (
    (status = 'running') = (stop_reason IS NULL AND stopped_at IS NULL))
);
-- ONE TRIAL AT A TIME (lead ruling 2026-12-03)
CREATE UNIQUE INDEX IF NOT EXISTS ca_horse_option_trial_one_running
  ON public.ca_horse_option_trial ((true)) WHERE status = 'running';

CREATE TABLE IF NOT EXISTS public.ca_horse_trial_receipts (
  hand_id            uuid        NOT NULL,
  trial_id           uuid        NOT NULL REFERENCES public.ca_horse_option_trial (trial_id),
  option             text        NOT NULL CHECK (option ~ '^[A-Za-z][A-Za-z0-9]{0,62}$'),
  arm                text        NOT NULL CHECK (arm IN ('on', 'off')),
  action_ordinal     integer     NOT NULL CHECK (action_ordinal >= 0),
  verdict_before     text        NOT NULL CHECK (verdict_before IN ('fold','check','call','bet','raise','allin','other')),
  verdict_after      text        NOT NULL CHECK (verdict_after IN ('fold','check','call','bet','raise','allin','other')),
  size_changed       boolean     NOT NULL,
  applied            boolean     NOT NULL,
  unread             boolean     NOT NULL,
  from_node_chips    numeric     NOT NULL,
  big_blind          numeric     NOT NULL CHECK (big_blind > 0),
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (hand_id, trial_id, action_ordinal),
  CHECK (arm = 'on' OR NOT applied)
);
CREATE INDEX IF NOT EXISTS ca_horse_trial_receipts_trial ON public.ca_horse_trial_receipts (trial_id, arm);

ALTER TABLE public.ca_horse_option_trial_admission ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ca_horse_option_trial ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ca_horse_trial_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_horse_option_trial_admission FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.ca_horse_option_trial FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.ca_horse_trial_receipts FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.ca_horse_option_trial_admission_id_seq FROM PUBLIC, anon, authenticated, service_role;
-- reads for the reader script; trial rows are written only by the functions below; receipts are inserted by the engine
GRANT SELECT ON TABLE public.ca_horse_option_trial_admission TO service_role;
GRANT SELECT ON TABLE public.ca_horse_option_trial TO service_role;
GRANT SELECT, INSERT ON TABLE public.ca_horse_trial_receipts TO service_role;

-- A trial's terms never change once written; only running -> stopped / expired, once. No row is ever deleted.
CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_terms_are_fixed()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a trial row is never deleted (stop it: fn_ca_horse_option_trial_stop)';
  END IF;
  IF OLD.status <> 'running' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'trial % is %: a stopped or expired trial never runs again (a new trial needs a new id)',
      OLD.trial_id, OLD.status;
  END IF;
  IF (NEW.trial_id, NEW.option, NEW.game, NEW.share_bp, NEW.starts_at, NEW.expires_at, NEW.bars_sha256,
      NEW.authority_sha256, NEW.admission_id, NEW.code_version, NEW.replaces_bars, NEW.declared_changes,
      NEW.harm_z, NEW.min_changed, NEW.chip_cap, NEW.actor, NEW.created_at)
     IS DISTINCT FROM
     (OLD.trial_id, OLD.option, OLD.game, OLD.share_bp, OLD.starts_at, OLD.expires_at, OLD.bars_sha256,
      OLD.authority_sha256, OLD.admission_id, OLD.code_version, OLD.replaces_bars, OLD.declared_changes,
      OLD.harm_z, OLD.min_changed, OLD.chip_cap, OLD.actor, OLD.created_at) THEN
    RAISE EXCEPTION 'the terms of trial % are fixed once written (bars are never edited after arming: a new trial needs a new id)',
      OLD.trial_id;
  END IF;
  IF OLD.status <> 'running' AND (NEW.stop_reason, NEW.stopped_at, NEW.stopped_by)
       IS DISTINCT FROM (OLD.stop_reason, OLD.stopped_at, OLD.stopped_by) THEN
    RAISE EXCEPTION 'trial % already ended', OLD.trial_id;
  END IF;
  RETURN NEW;
END
$function$;
DROP TRIGGER IF EXISTS ca_horse_option_trial_terms_are_fixed ON public.ca_horse_option_trial;
CREATE TRIGGER ca_horse_option_trial_terms_are_fixed
  BEFORE UPDATE OR DELETE ON public.ca_horse_option_trial
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_horse_option_trial_terms_are_fixed();
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_terms_are_fixed() FROM PUBLIC, anon, authenticated;

-- The options no trial may take: the engine's main-thread readers do not see a trial (HorseOptionTrial.ts
-- OPTION_TRIAL_REFUSED, kept equal to this list by optionTrialRefusedNamesAreComplete.law.test.ts).
CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_refused()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $function$
  SELECT ARRAY[
    'holdemOopReraiseRangeHoldsVsReraise',
    'holdemProfileCompletenessCap',
    'horseRunItTwiceIsPriced',
    'omahaBigBetCallsArePriced',
    'omahaBluffIsPricedAgainstTheTarget',
    'omahaMathCore',
    'omahaMathCorePlo4Flop',
    'omahaMathCorePlo4River',
    'omahaMathCorePlo4Turn',
    'omahaMathCorePlo5Flop',
    'omahaMathCorePlo5River',
    'omahaMathCorePlo5Turn',
    'omahaMathCorePreflop',
    'omahaMultiwayIsPricedInTournaments',
    'omahaOopReraiseRangeHoldsVsReraise',
    'omahaOpponentLifetimeHud',
    'omahaPricedInLightning',
    'omahaPricedRaiseNeverMakesNonNutRaise',
    'omahaSlowplayMixInLightning',
    'omahaStrategyInPlo6',
    'omahaTurnRiverRaiseIsPriced',
    'plo6FacingBetIsPriced',
    'plo6FacingBetIsPricedV2',
    'styleLongShownMemory'
  ]::text[]
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_refused() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_trial_refused() TO service_role;

-- Only the PLO-OWNER lead's actor writes a trial or its admission (the switch's actor form: "PLO-OWNER lead-<n>
-- (Claude session_<id>)"). Workers and lane wrappers are refused here, whatever path they take.
CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_actor_is_lead(p_actor text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $function$
  SELECT coalesce(p_actor ~ '^PLO-OWNER lead-[0-9]+ \(Claude session_[A-Za-z0-9]+\)$', false)
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_actor_is_lead(text) FROM PUBLIC, anon, authenticated;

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
  -- "- Replaces: <bar>, <bar>", "- Declared changes: call>fold, call>raise[, stackoff]"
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
    IF v_d !~ '^(fold|check|call|bet|raise|allin)>(fold|check|call|bet|raise|allin)$' AND v_d <> 'stackoff' THEN
      RAISE EXCEPTION 'declared change % is not <kind>><kind> or stackoff', v_d;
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

CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_set(
  p_option text, p_game text, p_share_bp integer, p_days integer, p_bars_sha256 text, p_code_version text,
  p_harm_z numeric, p_min_changed integer, p_chip_cap numeric, p_actor text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_adm     record;
  v_state   text;
  v_running uuid;
  v_id      uuid;
  v_at      timestamptz := now();
  v_rel     text;
BEGIN
  IF NOT public.fn_ca_horse_option_trial_actor_is_lead(p_actor) THEN
    RAISE EXCEPTION 'only the PLO-OWNER lead sets a trial (actor "PLO-OWNER lead-<n> (Claude session_<id>)"); got %',
      coalesce(p_actor, '(null)');
  END IF;
  -- the caps, stated here as well as in the table's CHECKs so the refusal names them
  IF p_share_bp IS NULL OR p_share_bp NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'a trial share is 1..2000 basis points ON (20%% at most); got %', coalesce(p_share_bp::text, '(null)');
  END IF;
  IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 21 THEN
    RAISE EXCEPTION 'a trial horizon is 1..21 days; got %', coalesce(p_days::text, '(null)');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ca_horse_option_trial'));
  SELECT t.trial_id INTO v_running FROM public.ca_horse_option_trial t WHERE t.status = 'running';
  IF v_running IS NOT NULL THEN
    RAISE EXCEPTION 'trial % is running: one trial at a time', v_running;
  END IF;
  SELECT * INTO v_adm FROM public.ca_horse_option_trial_admission a
  WHERE a.option = p_option AND a.game = p_game AND a.bars_sha256 = p_bars_sha256
    AND a.checked_at > v_at - interval '2 hours'
  ORDER BY a.checked_at DESC LIMIT 1;
  IF v_adm.id IS NULL THEN
    RAISE EXCEPTION 'option % has no trial admission for % with bars % recorded in the last 2 hours (fn_ca_horse_option_trial_record_admission reads its authority file first)',
      p_option, p_game, coalesce(p_bars_sha256, '(null)');
  END IF;
  IF p_option = ANY (public.fn_ca_horse_option_trial_refused()) THEN
    RAISE EXCEPTION 'option % cannot be in a trial', p_option;
  END IF;
  SELECT s.state INTO v_state FROM public.ca_horse_style_switch s WHERE s.option = p_option;
  IF v_state IS DISTINCT FROM 'off' THEN
    RAISE EXCEPTION 'option % runs in a trial only while its switch row is off (it is %)', p_option, coalesce(v_state, 'without a row');
  END IF;
  -- E9: the serving build reads trials. Every release that flushed Horse counters in the last 30 minutes must have
  -- reported option_trial_capable_seen in that window.
  SELECT r.source_release INTO v_rel
  FROM public.horse_brain_flush_receipts r
  WHERE r.accepted_at > v_at - interval '30 minutes'
  GROUP BY r.source_release
  HAVING NOT bool_or(r.fires @> '[{"feature": "option_trial_capable_seen"}]'::jsonb)
  LIMIT 1;
  IF v_rel IS NOT NULL THEN
    RAISE EXCEPTION 'release % serves Horse decisions and does not read trials (no option_trial_capable_seen in 30 minutes)', v_rel;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.horse_brain_flush_receipts r
                 WHERE r.accepted_at > v_at - interval '30 minutes'
                   AND r.fires @> '[{"feature": "option_trial_capable_seen"}]'::jsonb) THEN
    RAISE EXCEPTION 'no serving build has reported option_trial_capable_seen in the last 30 minutes';
  END IF;
  INSERT INTO public.ca_horse_option_trial
    (option, game, share_bp, starts_at, expires_at, bars_sha256, authority_sha256, admission_id, code_version,
     replaces_bars, declared_changes, harm_z, min_changed, chip_cap, actor)
  VALUES (p_option, p_game, p_share_bp, v_at, v_at + make_interval(days => p_days), p_bars_sha256,
          v_adm.authority_sha256, v_adm.id, p_code_version, v_adm.replaces_bars, v_adm.declared_changes,
          p_harm_z, p_min_changed, p_chip_cap, p_actor)
  RETURNING trial_id INTO v_id;
  RETURN jsonb_build_object('trial_id', v_id, 'option', p_option, 'game', p_game, 'share_bp', p_share_bp,
                            'starts_at', v_at, 'expires_at', v_at + make_interval(days => p_days));
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_set(text, text, integer, integer, text, text, numeric, integer, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_trial_set(text, text, integer, integer, text, text, numeric, integer, numeric, text) TO service_role;

-- Stopping is never gated: no actor rule, no window, no evidence.
CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_stop(p_trial_id uuid, p_reason text, p_actor text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE v_n integer;
BEGIN
  UPDATE public.ca_horse_option_trial
     SET status = 'stopped', stop_reason = left('manual: ' || coalesce(p_reason, '(no reason)'), 500),
         stopped_at = now(), stopped_by = left(coalesce(p_actor, '(unnamed)'), 200)
   WHERE trial_id = p_trial_id AND status = 'running';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN jsonb_build_object('trial_id', p_trial_id, 'stopped', v_n = 1);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_stop(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_trial_stop(uuid, text, text) TO service_role;

-- The automatic stops of one running trial. Returns the stop reason, or NULL to keep running. Pure read.
CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_stop_reason(p_trial_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  t        record;
  v_on     bigint;
  v_off    bigint;
  v_p      numeric;
  v_z      numeric;
  c        record;
  v_se     numeric;
  v_est    numeric;
  v_trips  bigint;
  v_tag    text;
BEGIN
  SELECT * INTO t FROM public.ca_horse_option_trial WHERE trial_id = p_trial_id;
  IF t.trial_id IS NULL OR t.status <> 'running' THEN RETURN NULL; END IF;
  -- S5: three workers tripped (undeclared change, stack-off change, or a slow verdict)
  v_tag := 'option_trial_tripped_' || replace(t.trial_id::text, '-', '') || '_seen';
  SELECT count(DISTINCT r.worker_id) INTO v_trips FROM public.horse_brain_flush_receipts r
  WHERE r.accepted_at >= t.starts_at AND r.fires @> jsonb_build_array(jsonb_build_object('feature', v_tag));
  IF v_trips >= 3 THEN
    RETURN jsonb_build_object('stop', 'S5 trips', 'workers', v_trips);
  END IF;
  -- S2: the split (people-present hands with a receipt, by arm) off the share by more than 3 SE, from 200 hands
  SELECT count(DISTINCT hand_id) FILTER (WHERE arm = 'on'), count(DISTINCT hand_id) FILTER (WHERE arm = 'off')
    INTO v_on, v_off FROM public.ca_horse_trial_receipts WHERE trial_id = t.trial_id;
  IF v_on + v_off >= 200 THEN
    v_p := t.share_bp / 10000.0;
    v_z := (v_on - (v_on + v_off) * v_p) / sqrt((v_on + v_off) * v_p * (1 - v_p));
    IF abs(v_z) > 3 THEN
      RETURN jsonb_build_object('stop', 'S2 split', 'on_hands', v_on, 'off_hands', v_off, 'z', round(v_z, 2));
    END IF;
  END IF;
  -- the changed stratum (the option's verdict differs from before), both arms, outcome = Horses' chips from the node
  SELECT count(*) FILTER (WHERE arm = 'on')                                         AS n_on,
         count(*) FILTER (WHERE arm = 'off')                                        AS n_off,
         avg(from_node_chips / big_blind) FILTER (WHERE arm = 'on')                 AS m_on,
         avg(from_node_chips / big_blind) FILTER (WHERE arm = 'off')                AS m_off,
         var_samp(from_node_chips / big_blind) FILTER (WHERE arm = 'on')            AS v_on,
         var_samp(from_node_chips / big_blind) FILTER (WHERE arm = 'off')           AS v_off,
         sum(from_node_chips) FILTER (WHERE arm = 'on')                             AS chips_on,
         avg(from_node_chips) FILTER (WHERE arm = 'off')                            AS chips_off_mean
    INTO c
    FROM public.ca_horse_trial_receipts
   WHERE trial_id = t.trial_id AND NOT unread AND (verdict_before <> verdict_after OR size_changed);
  -- S3: catastrophe cap on the ON arm's changed decisions, net of the OFF stratum's mean
  IF c.n_on > 0 AND (c.chips_on - c.n_on * coalesce(c.chips_off_mean, 0)) < -t.chip_cap THEN
    RETURN jsonb_build_object('stop', 'S3 chip cap', 'n_on', c.n_on,
                              'net_chips', round(c.chips_on - c.n_on * coalesce(c.chips_off_mean, 0), 2));
  END IF;
  -- S1: harm, once the ON arm has min_changed changed decisions: estimate below harm_z standard errors
  IF c.n_on >= t.min_changed AND c.n_off >= 2 THEN
    v_se := sqrt(coalesce(c.v_on, 0) / c.n_on + coalesce(c.v_off, 0) / c.n_off);
    v_est := c.m_on - c.m_off;
    IF v_se > 0 AND v_est / v_se < t.harm_z THEN
      RETURN jsonb_build_object('stop', 'S1 harm', 'n_on', c.n_on, 'n_off', c.n_off,
                                'estimate_bb', round(v_est, 3), 'se_bb', round(v_se, 3));
    END IF;
  END IF;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_stop_reason(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_trial_stop_reason(uuid) TO service_role;

-- What the engines read. Applies the automatic stops first (no agent needed), then answers the trial in force.
CREATE OR REPLACE FUNCTION public.fn_ca_horse_option_trial_effective()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  t      record;
  v_stop jsonb;
  v_out  jsonb := '[]'::jsonb;
BEGIN
  -- S4: expiry ends the trial
  UPDATE public.ca_horse_option_trial
     SET status = 'expired', stop_reason = 'S4 expiry', stopped_at = now(), stopped_by = 'database'
   WHERE status = 'running' AND now() >= expires_at;
  -- S1, S2, S3, S5: one caller every 5 minutes claims the check
  FOR t IN
    UPDATE public.ca_horse_option_trial
       SET last_checked_at = now()
     WHERE status = 'running' AND (last_checked_at IS NULL OR last_checked_at < now() - interval '5 minutes')
    RETURNING trial_id
  LOOP
    v_stop := public.fn_ca_horse_option_trial_stop_reason(t.trial_id);
    IF v_stop IS NOT NULL THEN
      UPDATE public.ca_horse_option_trial
         SET status = 'stopped', stop_reason = v_stop ->> 'stop', stopped_at = now(), stopped_by = 'database',
             last_check = v_stop
       WHERE trial_id = t.trial_id AND status = 'running';
    END IF;
  END LOOP;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'trial_id', x.trial_id, 'option', x.option, 'game', x.game, 'share_bp', x.share_bp,
           'starts_at', to_char(x.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'expires_at', to_char(x.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'declared_changes', to_jsonb(x.declared_changes))), '[]'::jsonb)
    INTO v_out
    FROM public.ca_horse_option_trial x
   WHERE x.status = 'running' AND now() >= x.starts_at AND now() < x.expires_at;
  RETURN jsonb_build_object('version', 1, 'trials', v_out);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_option_trial_effective() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_option_trial_effective() TO service_role;

-- PROBE (rolled back): ships dark. No trial row exists, the effective call answers none, the caps hold, no browser
-- role reaches any of it.
DO $probe$
DECLARE v jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.ca_horse_option_trial) THEN
    RAISE EXCEPTION 'the trial instrument must ship with no trial row';
  END IF;
  v := public.fn_ca_horse_option_trial_effective();
  IF v IS DISTINCT FROM '{"version": 1, "trials": []}'::jsonb THEN
    RAISE EXCEPTION 'with no trial row the effective call must answer no trial, got %', v;
  END IF;
  IF has_function_privilege('anon', 'public.fn_ca_horse_option_trial_effective()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_ca_horse_option_trial_set(text, text, integer, integer, text, text, numeric, integer, numeric, text)', 'EXECUTE')
     OR has_table_privilege('anon', 'public.ca_horse_trial_receipts', 'INSERT')
     OR has_table_privilege('authenticated', 'public.ca_horse_option_trial', 'SELECT') THEN
    RAISE EXCEPTION 'a browser role can reach the trial instrument';
  END IF;
  IF NOT public.fn_ca_horse_option_trial_actor_is_lead('PLO-OWNER lead-14 (Claude session_013U37bYtUc8C81tjcZc7MBN)')
     OR public.fn_ca_horse_option_trial_actor_is_lead('PLO-OWNER lead-14 worker TRIAL (Claude session_x)') THEN
    RAISE EXCEPTION 'the lead-actor rule does not read as written';
  END IF;
END
$probe$;

-- FUNCTION PROBES (tests/a-migration-proves-its-functions-before-commit.law.test.ts): each body runs once inside a
-- subtransaction that is always undone. No trial row survives any of them.

-- @probe-for: public.fn_ca_horse_option_trial_stop
DO $probe$
BEGIN
  PERFORM public.fn_ca_horse_option_trial_stop(gen_random_uuid(), 'migration probe', 'migration probe');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_horse_option_trial_stop_reason
DO $probe$
BEGIN
  PERFORM public.fn_ca_horse_option_trial_stop_reason(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_horse_option_trial_effective
DO $probe$
BEGIN
  PERFORM public.fn_ca_horse_option_trial_effective();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The admission and the set run on an option whose switch row is off and which takes on (any such row; none on an
-- empty schema). The set may stop at its E9 rule (no serving build reads trials before this release serves): that
-- refusal, and only it, is expected here; any other error rolls the migration back.
-- @probe-for: public.fn_ca_horse_option_trial_record_admission
-- @probe-for: public.fn_ca_horse_option_trial_set
DO $probe$
DECLARE
  v_opt  text;
  v_bars text := repeat('a', 64);
  v_lead text := 'PLO-OWNER lead-14 (Claude session_migrationprobe)';
  v_doc  text;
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
      || '- E7: migration probe only: this text exercises the admission parser inside a subtransaction that is always undone'
      || E'\n- Replaces: probe\n- Declared changes: call>fold\n';
    PERFORM public.fn_ca_horse_option_trial_record_admission(
      v_opt, 'plo5', 'docs/horse-option-authority.d/' || v_opt || '.md', v_doc, v_lead);
    BEGIN
      PERFORM public.fn_ca_horse_option_trial_set(v_opt, 'plo5', 1, 1, v_bars, repeat('0', 40), -2.0, 40, 100, v_lead);
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE '%does not read trials%' AND SQLERRM NOT LIKE 'no serving build has reported%' THEN RAISE; END IF;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
