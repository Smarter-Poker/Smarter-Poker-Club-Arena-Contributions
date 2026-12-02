-- @live-proof: (SELECT count(*) FROM public.ca_retired_cron_jobs WHERE job_name = '/cron/generate-trivia-questions' AND replaced_by LIKE 'pages/api/cron/generate-trivia.js%') = 1
-- 20261202003459_retire_generate_trivia_questions_cron_job.sql
--
-- /cron/generate-trivia-questions IS A RETIRED CRON JOB (Incident 8e4f5378 /
-- OpenClawJobsHaveGoneSilent, 2026-12-01).
--
-- World Hub PR #3453 (commit 797554f2d4c, 2026-11-30) intentionally retired
-- /api/cron/generate-trivia-questions from scripts/openclaw-cron-dispatcher.py
-- (both ALL_CRONS and WORKERS_PREFERRED), because the workers port had inserted
-- nothing for months and the canonical generator is
-- pages/api/cron/generate-trivia.js on Vercel (whose output goes through
-- verification before serving).
--
-- Without a matching row in public.ca_retired_cron_jobs, v_openclaw_job_staleness
-- continued seeing 176 successes in the last 30 days (p90 gap 240 min, threshold
-- 480 min), paging OpenClawJobsHaveGoneSilent once silent > 480 min and poised to
-- page OpenClawFleetLongSilence once silent > 1,440 min.
--
-- Data only: one registry row in public.ca_retired_cron_jobs, no DDL, no money,
-- no player row.
-- Regression: scripts/ci/test-the-dead-tour-scraper-is-retired.py pattern.

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $retire_trivia_gen$
BEGIN
  IF to_regclass('public.ca_retired_cron_jobs') IS NULL THEN
    RAISE EXCEPTION 'ca_retired_cron_jobs is missing';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ca_retired_cron_jobs WHERE job_name = '/cron/generate-trivia-questions') THEN
    RAISE EXCEPTION '/cron/generate-trivia-questions is already registered: this migration has run';
  END IF;
END $retire_trivia_gen$;

INSERT INTO public.ca_retired_cron_jobs (job_name, retired_at, reason, replaced_by)
VALUES (
  '/cron/generate-trivia-questions',
  '2026-11-30T00:00:00Z'::timestamptz,
  'Retired from the canonical OpenClaw dispatcher in World Hub #3453 (797554f2d4c) on 2026-11-30: the workers port had inserted nothing for months because the trivia pool already exceeded targetTotal. Verified absent from ALL_CRONS and WORKERS_PREFERRED on 2026-12-01; last scheduled run was 2026-12-01 04:30 UTC.',
  'pages/api/cron/generate-trivia.js on Vercel (World Hub #3453)'
);

COMMIT;
