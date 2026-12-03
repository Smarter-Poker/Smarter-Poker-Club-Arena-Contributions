-- 20261201164409_a_horse_keeps_an_opponent_s_bet_record_past_the_boot_window.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE HORSE OWN-RECORD HANDS: THE LONG LAYER OF AN OPPONENT'S BET RECORD (PLO-OWNER lead-12 worker INFRA, 2026-12-01)
--
-- WHY. The per-opponent bet records the Horses read (engine HorseOmahaBetRead, HorseHoldemBetRead) are memory only:
-- each decision worker rebuilds them at boot from the last 72 hours of hands a person was dealt into. A person who
-- makes a given bet a few times a month never has an own record, so the evidence order (own record -> people ->
-- equilibrium) stops at the people cell for him. Measured Nov 24 - Dec 1 (lane INFRA BUILD.md): 134 Horse decisions
-- a day facing a person's first bet read an empty own cell; a 30-day window fills 44 a day of them. Reading 30 days
-- of hand rows at every boot would be about 580 MB per worker (eight workers), so the long layer keeps only the
-- learners' own per-hand INCREMENTS (a few hundred bytes a hand, public facts only: who made the first bet of which
-- street at which size, whether it was shown, and whether the shown hand was value), one row per hand.
--
-- WHAT. One table and two SECURITY DEFINER functions, service_role only:
--  - public.horse_own_record_hands: hand_key (the learners' hand key), family (plo4 | plo5 | nlh), accepted_at,
--    speed (table | lightning | null), version (1), increments (jsonb object, at most 16 KB);
--  - fn_horse_own_record_append(p_rows jsonb): at most 200 rows; a hand already stored is left as it is (ON CONFLICT
--    DO NOTHING); returns the rows newly stored;
--  - fn_horse_own_record_page(p_from, p_through, p_after_at, p_after_key, p_limit): the hands accepted in
--    (p_from, p_through], oldest first, keyset after (p_after_at, p_after_key), at most 5000 rows.
-- Nothing writes the table until the runtime setting horse.opponentRecordWindowDays is above its default (3), and
-- nothing reads it into a decision unless omahaOwnRecordReadsLongWindow / holdemOwnRecordReadsLongWindow is on.
-- Installing this changes no decision.
--
-- COST: one empty table with two indexes (primary key, accepted_at), two functions. No hot table is touched.
-- Growth: about 1,000 rows a day (PLO4/PLO5/NLH cash hands with a person dealt in), a few hundred bytes each.
BEGIN;

SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.horse_own_record_hands (
  hand_key    text        PRIMARY KEY CHECK (char_length(hand_key) BETWEEN 1 AND 200),
  family      text        NOT NULL CHECK (family IN ('plo4', 'plo5', 'nlh')),
  accepted_at timestamptz NOT NULL,
  speed       text        CHECK (speed IS NULL OR speed IN ('table', 'lightning')),
  version     smallint    NOT NULL CHECK (version = 1),
  increments  jsonb       NOT NULL CHECK (jsonb_typeof(increments) = 'object' AND octet_length(increments::text) <= 16384),
  written_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS horse_own_record_hands_accepted
  ON public.horse_own_record_hands (accepted_at, hand_key);
ALTER TABLE public.horse_own_record_hands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.horse_own_record_hands FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_horse_own_record_append(p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_n integer;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'fn_horse_own_record_append: p_rows must be a json array' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_rows) > 200 THEN
    RAISE EXCEPTION 'fn_horse_own_record_append: at most 200 rows per call' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.horse_own_record_hands (hand_key, family, accepted_at, speed, version, increments)
  SELECT r.hand_key, r.family, r.accepted_at, r.speed, r.version, r.increments
  FROM jsonb_to_recordset(p_rows)
    AS r(hand_key text, family text, accepted_at timestamptz, speed text, version smallint, increments jsonb)
  ON CONFLICT (hand_key) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

-- @probe-for: public.fn_horse_own_record_append
DO $probe$
DECLARE
  v_n integer;
BEGIN
  v_n := public.fn_horse_own_record_append(jsonb_build_array(jsonb_build_object(
    'hand_key', 'probe:own-record:1', 'family', 'plo5', 'accepted_at', now(), 'speed', 'table',
    'version', 1, 'increments', jsonb_build_object('o', jsonb_build_array()))));
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'fn_horse_own_record_append probe stored % rows, expected 1', v_n;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_horse_own_record_page(
  p_from timestamptz, p_through timestamptz, p_after_at timestamptz, p_after_key text, p_limit integer)
RETURNS TABLE (hand_key text, family text, accepted_at timestamptz, speed text, version smallint, increments jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT h.hand_key, h.family, h.accepted_at, h.speed, h.version, h.increments
  FROM public.horse_own_record_hands h
  WHERE h.accepted_at > p_from
    AND h.accepted_at <= p_through
    AND (p_after_at IS NULL OR (h.accepted_at, h.hand_key) > (p_after_at, p_after_key))
  ORDER BY h.accepted_at, h.hand_key
  LIMIT least(greatest(coalesce(p_limit, 0), 0), 5000);
$$;

REVOKE ALL ON FUNCTION public.fn_horse_own_record_append(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_horse_own_record_page(timestamptz, timestamptz, timestamptz, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_horse_own_record_append(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_horse_own_record_page(timestamptz, timestamptz, timestamptz, text, integer)
  TO service_role;

COMMIT;
