-- 20261205185658_horse_journal_cold_archive
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-05 18:56:58 UTC.
--
-- HORSE OBSERVATIONS NO READER CAN REACH MOVE TO COLD STORAGE
-- (2026-12-05, Supabase cost programme round 2, lane cold-storage).
--
-- WHAT WAS MEASURED (production, read-only, 2026-12-05 18:40-19:10 UTC):
--   public.horse_adaptive_observation_journal is 68 GB (42 GB heap and
--   toast, 26 GB in four indexes), ~37.6 M rows, oldest recorded
--   2026-09-15. pg_stats puts ~30% of rows (~11 M rows, ~20 GB) more than
--   32 days old. Since 20261012170542 the adaptive retention retires only
--   CERTIFIED HORSE-ONLY hands (their rows become 30-day sufficient
--   statistics and replay fences); every observation from a hand a human
--   was dealt into, and every protected hand, stays in this table for ever
--   ("preserve every hand containing a human forever", owner direction
--   2026-10-12, docs/HORSE-HAND-RETENTION-PLAN.md). So the table only grows.
--
--   EVERY reader of the table is bounded to the last 30 days, in SQL:
--   * fn_horse_adaptive_journal_snapshot (the engine's learner read) returns
--     invalid_request when p_from_ms < now - 2592000000 ms (30 days);
--   * fn_claim_horse_journaled_model and _statistics read
--     observed_at_ms >= now - 2592000000 only (their cursor picks the next
--     (actor_key, scope_key) and then reads that 30-day window);
--   * fn_append_horse_adaptive_observations refuses (raises) any observation
--     with observed_at_ms < now - 30 days and any new batch whose from_ms is
--     older, BEFORE it consults the journal or a fence; a batch already
--     recorded answers from horse_adaptive_observation_batches, which this
--     file does not touch;
--   * retire_horse_adaptive_hand_deferred and purge_legacy_horse_learning
--     read a hand's own rows; no certified hand is pending (0 rows in
--     horse_adaptive_disposal_pending at 19:00 UTC), and a hand retired with
--     its 32-day-old rows already archived simply records no statistics,
--     which the 30-day expiry would have removed anyway.
--   The engine's client (server/src/services/HorseAdaptiveObservationJournal.ts)
--   enforces the same ADAPTIVE_OBSERVATION_HORIZON_MS = 30 days. So a row
--   older than 32 days by both its recorded_at and its observed_at_ms can
--   never be read, replayed or learned from again by any horse: archiving it
--   changes no Horse decision and slows no read.
--
-- WHAT THIS ADDS (the rows are KEPT, only their place changes):
--   1. Private Storage bucket horse-cold-archive (gzip only, 50 MB a file).
--   2. smarter_private.horse_cold_archive_manifest: one row per archived
--      object (object path, key range, row count, observed range, SHA-256 of
--      the exact JSONL and of the gzip bytes), so every archived row stays
--      findable and verifiable for ever. No foreign key (CLAUDE.md section 2
--      rule 7).
--   3. smarter_private.horse_journal_cold_line(row): the one serialization,
--      used by both functions below, so the bytes written and the bytes
--      checked at delete time cannot differ. Every column, recorded_at in
--      UTC with microseconds, independent of the session time zone.
--   4. smarter_private.horse_journal_cold_page(p_limit): the oldest page
--      (<= 20,000 rows) older than 32 days, in (recorded_at, observation_id)
--      order through the existing horse_adaptive_journal_retention index, as
--      the exact JSONL plus its SHA-256. Read-only.
--   5. smarter_private.horse_journal_cold_commit(...): called only after the
--      archiver has uploaded the gzip AND downloaded it again and checked
--      both digests. In one subtransaction it deletes exactly the rows of
--      that key range that are still older than 32 days, recomputes the
--      SHA-256 of their serialization from the deleted rows themselves, and
--      keeps the delete only if count and digest equal what was uploaded;
--      otherwise it rolls the delete back and answers 'changed' (a row was
--      retired or purged meanwhile; the next page simply rereads). The
--      manifest row is written in the same transaction as the delete.
--   Both functions are SECURITY INVOKER, owner postgres, no grant to anon,
--   authenticated or service_role: only the archiver's database identity
--   (the repository's DATABASE_URL secret) can call them.
--
-- WHO RUNS IT: .github/workflows/horse-cold-archive.yml with
-- scripts/ci/horse-cold-archive.mjs (daily, plus manual dispatch; the same
-- DATABASE_URL boundary as horse-adaptive-retention-drain.yml and the
-- service-role key only for the Storage API). Its schedule is the product:
-- retention of rows that have aged past every reader (CLAUDE.md 10.12). It
-- repairs nothing; no live path is wrong. `mode: read` downloads one archived
-- object and re-verifies it against its manifest row.
--
-- Deleting rows does not shrink the Supabase disk by itself: Postgres reuses
-- the space for new journal rows, so the table stops growing. See
-- docs/changelog/2026-12-05-horse-journal-cold-archive.md.
--
-- periodic-work: retention only (archive then delete), via a GitHub workflow;
-- no pg_cron job is added.
--
-- @live-proof: to_regclass('smarter_private.horse_cold_archive_manifest') IS NOT NULL AND to_regprocedure('smarter_private.horse_journal_cold_page(integer)') IS NOT NULL AND to_regprocedure('smarter_private.horse_journal_cold_commit(text,text,text,text,text,integer,text,bigint,text,bigint,text)') IS NOT NULL

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- storage.buckets exists in production; a schema-only rehearsal copy has no
-- storage schema, so the bucket is created only where Storage exists.
DO $bucket$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES ('horse-cold-archive', 'horse-cold-archive', false, 52428800, ARRAY['application/gzip'])
    ON CONFLICT (id) DO NOTHING;
    IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'horse-cold-archive' AND NOT public) THEN
      RAISE EXCEPTION 'HORSE_COLD_ARCHIVE_BUCKET';
    END IF;
  END IF;
END
$bucket$;

CREATE TABLE IF NOT EXISTS smarter_private.horse_cold_archive_manifest (
  object_path          text        PRIMARY KEY
                       CHECK (object_path ~ '^journal/[0-9]{4}-[0-9]{2}-[0-9]{2}/[a-f0-9]{64}[.]jsonl[.]gz$'),
  bucket               text        NOT NULL DEFAULT 'horse-cold-archive' CHECK (bucket = 'horse-cold-archive'),
  source_table         text        NOT NULL CHECK (source_table = 'public.horse_adaptive_observation_journal'),
  first_recorded_at    timestamptz NOT NULL,
  first_observation_id text        NOT NULL,
  last_recorded_at     timestamptz NOT NULL,
  last_observation_id  text        NOT NULL,
  row_count            integer     NOT NULL CHECK (row_count BETWEEN 1 AND 20000),
  min_observed_at_ms   bigint      NOT NULL,
  max_observed_at_ms   bigint      NOT NULL,
  content_sha256       text        NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  content_bytes        bigint      NOT NULL CHECK (content_bytes > 0),
  gzip_sha256          text        NOT NULL CHECK (gzip_sha256 ~ '^[a-f0-9]{64}$'),
  gzip_bytes           bigint      NOT NULL CHECK (gzip_bytes > 0),
  cutoff               timestamptz NOT NULL,
  archived_at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((first_recorded_at, first_observation_id) <= (last_recorded_at, last_observation_id)),
  CHECK (last_recorded_at < cutoff)
);

CREATE INDEX IF NOT EXISTS horse_cold_archive_manifest_range
  ON smarter_private.horse_cold_archive_manifest (first_recorded_at, last_recorded_at);

ALTER TABLE smarter_private.horse_cold_archive_manifest ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.horse_cold_archive_manifest FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE smarter_private.horse_cold_archive_manifest IS
  'One row per gzip JSONL object in Storage bucket horse-cold-archive holding public.horse_adaptive_observation_journal rows older than 32 days (past every reader''s 30-day horizon). Rows are kept there, not destroyed: content_sha256 is the SHA-256 of the exact uncompressed JSONL (smarter_private.horse_journal_cold_line per row, newline after each), gzip_sha256 of the stored object. No foreign key by design.';

CREATE OR REPLACE FUNCTION smarter_private.horse_journal_cold_line(j public.horse_adaptive_observation_journal)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'pg_catalog'
AS $function$
  SELECT json_build_object(
    'observation_id', j.observation_id,
    'hand_id', j.hand_id,
    'actor_key', j.actor_key,
    'session_key', j.session_key,
    'observed_at_ms', j.observed_at_ms,
    'partition', j.partition,
    'scope_key', j.scope_key,
    'origin', j.origin,
    'recorded_at', to_char(j.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'payload', j.payload
  )::text
$function$;

CREATE OR REPLACE FUNCTION smarter_private.horse_journal_cold_page(p_limit integer DEFAULT 10000)
RETURNS TABLE (
  cutoff               text,
  row_count            integer,
  first_recorded_at    text,
  first_observation_id text,
  last_recorded_at     text,
  last_observation_id  text,
  min_observed_at_ms   bigint,
  max_observed_at_ms   bigint,
  content_sha256       text,
  content              text
)
LANGUAGE plpgsql
STABLE
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
SET statement_timeout TO '60s'
AS $function$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 10000), 1), 20000);
  v_cutoff timestamptz := date_trunc('second', clock_timestamp()) - interval '32 days';
  v_cutoff_ms bigint := floor(extract(epoch FROM v_cutoff) * 1000)::bigint;
BEGIN
  RETURN QUERY
  WITH page AS MATERIALIZED (
    SELECT j.recorded_at, j.observation_id, j.observed_at_ms,
           smarter_private.horse_journal_cold_line(j) AS line
      FROM public.horse_adaptive_observation_journal j
     WHERE j.recorded_at < v_cutoff
       AND j.observed_at_ms < v_cutoff_ms
     ORDER BY j.recorded_at, j.observation_id
     LIMIT v_limit
  ), ordered AS (
    SELECT p.*, row_number() OVER (ORDER BY p.recorded_at, p.observation_id) AS n,
           count(*) OVER () AS total
      FROM page p
  )
  SELECT to_char(v_cutoff AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
         count(*)::integer,
         max(to_char(o.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) FILTER (WHERE o.n = 1),
         max(o.observation_id) FILTER (WHERE o.n = 1),
         max(to_char(o.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) FILTER (WHERE o.n = o.total),
         max(o.observation_id) FILTER (WHERE o.n = o.total),
         min(o.observed_at_ms),
         max(o.observed_at_ms),
         CASE WHEN count(*) > 0 THEN encode(sha256(convert_to(
           string_agg(o.line || E'\n', '' ORDER BY o.recorded_at, o.observation_id), 'UTF8')), 'hex') END,
         string_agg(o.line || E'\n', '' ORDER BY o.recorded_at, o.observation_id)
    FROM ordered o;
END
$function$;

CREATE OR REPLACE FUNCTION smarter_private.horse_journal_cold_commit(
  p_object_path          text,
  p_first_recorded_at    text,
  p_first_observation_id text,
  p_last_recorded_at     text,
  p_last_observation_id  text,
  p_row_count            integer,
  p_content_sha256       text,
  p_content_bytes        bigint,
  p_gzip_sha256          text,
  p_gzip_bytes           bigint,
  p_cutoff               text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SET search_path TO 'pg_catalog', 'public', 'smarter_private'
SET statement_timeout TO '60s'
SET lock_timeout TO '1s'
AS $function$
DECLARE
  v_first timestamptz := p_first_recorded_at::timestamptz;
  v_last timestamptz := p_last_recorded_at::timestamptz;
  v_cutoff timestamptz := p_cutoff::timestamptz;
  v_cutoff_ms bigint;
  v_count integer;
  v_sha text;
  v_bytes bigint;
  v_min bigint;
  v_max bigint;
BEGIN
  IF p_object_path IS NULL OR p_first_observation_id IS NULL OR p_last_observation_id IS NULL
     OR v_first IS NULL OR v_last IS NULL OR v_cutoff IS NULL
     OR p_row_count IS NULL OR p_row_count NOT BETWEEN 1 AND 20000
     OR p_content_sha256 !~ '^[a-f0-9]{64}$' OR p_gzip_sha256 !~ '^[a-f0-9]{64}$'
     OR COALESCE(p_content_bytes, 0) <= 0 OR COALESCE(p_gzip_bytes, 0) <= 0
     OR (v_first, p_first_observation_id) > (v_last, p_last_observation_id)
     OR v_last >= v_cutoff THEN
    RAISE EXCEPTION 'HORSE_COLD_ARCHIVE_INVALID_REQUEST';
  END IF;
  -- The cutoff the page used is never younger than 32 days at delete time.
  IF v_cutoff > clock_timestamp() - interval '32 days' THEN
    RAISE EXCEPTION 'HORSE_COLD_ARCHIVE_CUTOFF_TOO_YOUNG';
  END IF;
  IF p_object_path <> 'journal/' || to_char(v_first AT TIME ZONE 'UTC', 'YYYY-MM-DD') || '/' || p_content_sha256 || '.jsonl.gz' THEN
    RAISE EXCEPTION 'HORSE_COLD_ARCHIVE_PATH_MISMATCH';
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.horse_cold_archive_manifest m WHERE m.object_path = p_object_path) THEN
    RETURN jsonb_build_object('status', 'already_archived', 'deleted', 0, 'objectPath', p_object_path);
  END IF;
  v_cutoff_ms := floor(extract(epoch FROM v_cutoff) * 1000)::bigint;

  BEGIN
    -- Delete exactly the uploaded key range, still past the cutoff, and
    -- recompute the archived bytes from the deleted rows themselves.
    WITH gone AS (
      DELETE FROM public.horse_adaptive_observation_journal j
       WHERE (j.recorded_at, j.observation_id) >= (v_first, p_first_observation_id)
         AND (j.recorded_at, j.observation_id) <= (v_last, p_last_observation_id)
         AND j.recorded_at < v_cutoff
         AND j.observed_at_ms < v_cutoff_ms
      RETURNING j.recorded_at, j.observation_id, j.observed_at_ms,
                smarter_private.horse_journal_cold_line(j) AS line
    )
    SELECT count(*)::integer,
           encode(sha256(convert_to(COALESCE(string_agg(g.line || E'\n', '' ORDER BY g.recorded_at, g.observation_id), ''), 'UTF8')), 'hex'),
           COALESCE(sum(octet_length(g.line) + 1), 0)::bigint,
           min(g.observed_at_ms), max(g.observed_at_ms)
      INTO v_count, v_sha, v_bytes, v_min, v_max
      FROM gone g;
    IF v_count <> p_row_count OR v_sha <> p_content_sha256 OR v_bytes <> p_content_bytes THEN
      RAISE EXCEPTION 'HORSE_COLD_ARCHIVE_CHANGED';
    END IF;
    INSERT INTO smarter_private.horse_cold_archive_manifest (
      object_path, source_table, first_recorded_at, first_observation_id,
      last_recorded_at, last_observation_id, row_count, min_observed_at_ms,
      max_observed_at_ms, content_sha256, content_bytes, gzip_sha256, gzip_bytes, cutoff)
    VALUES (
      p_object_path, 'public.horse_adaptive_observation_journal', v_first, p_first_observation_id,
      v_last, p_last_observation_id, v_count, v_min, v_max, p_content_sha256, v_bytes,
      p_gzip_sha256, p_gzip_bytes, v_cutoff);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'HORSE_COLD_ARCHIVE_CHANGED' THEN RAISE; END IF;
    -- The subtransaction is undone: nothing was deleted.
    RETURN jsonb_build_object('status', 'changed', 'deleted', 0, 'objectPath', p_object_path,
      'expectedRows', p_row_count);
  END;
  RETURN jsonb_build_object('status', 'archived', 'deleted', v_count, 'objectPath', p_object_path,
    'minObservedAtMs', v_min, 'maxObservedAtMs', v_max);
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.horse_journal_cold_line(public.horse_adaptive_observation_journal)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.horse_journal_cold_page(integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.horse_journal_cold_commit(text, text, text, text, text, integer, text, bigint, text, bigint, text)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION smarter_private.horse_journal_cold_page(integer) IS
  'Read-only: the oldest <= 20000 horse_adaptive_observation_journal rows older than 32 days by recorded_at and observed_at_ms, as exact JSONL with its SHA-256. Used only by scripts/ci/horse-cold-archive.mjs.';
COMMENT ON FUNCTION smarter_private.horse_journal_cold_commit(text, text, text, text, text, integer, text, bigint, text, bigint, text) IS
  'After an archived object was uploaded and read back: deletes exactly that key range (still older than 32 days) and records the manifest row, only if the deleted rows serialize to the uploaded SHA-256; otherwise undoes the delete and answers changed.';

DO $verify$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid IN ('smarter_private.horse_journal_cold_page(integer)'::regprocedure,
                     'smarter_private.horse_journal_cold_commit(text,text,text,text,text,integer,text,bigint,text,bigint,text)'::regprocedure)
       AND (p.prosecdef
         OR has_function_privilege('service_role', p.oid, 'EXECUTE')
         OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
         OR has_function_privilege('anon', p.oid, 'EXECUTE'))
  ) THEN
    RAISE EXCEPTION 'HORSE_COLD_ARCHIVE_FUNCTION_SHAPE';
  END IF;
END
$verify$;

COMMIT;
