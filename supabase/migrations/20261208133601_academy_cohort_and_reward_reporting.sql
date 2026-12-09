-- Cohort counts use verified learner records. Anonymous product events remain anonymous.
BEGIN;
CREATE FUNCTION public.academy_cohort_report(p_since timestamptz, p_first_check_page integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH cohort AS MATERIALIZED (
    SELECT e.user_id, e.graduated_at FROM public.academy_enrollments e
    WHERE e.started_at >= p_since AND e.started_at <= statement_timestamp()
  ), reading AS MATERIALIZED (
    SELECT p.user_id, p.phase_id,
      bool_or(p.lesson_id='lesson-1-1-1') AS opened_first,
      bool_or(p.lesson_id='lesson-1-1-1' AND (p.status='completed' OR
        (p_first_check_page >= 2 AND p.reader_page >= p_first_check_page))) AS first_practice
    FROM public.academy_lesson_progress p JOIN cohort USING(user_id)
    GROUP BY p.user_id, p.phase_id
  ), learners AS (
    SELECT user_id, bool_or(opened_first) AS opened_first, bool_or(first_practice) AS first_practice
    FROM reading GROUP BY user_id
  ), graduates AS (
    SELECT c.user_id, public.academy_reward_snapshot(c.user_id) AS reward
    FROM cohort c WHERE c.graduated_at IS NOT NULL
  )
  SELECT jsonb_build_object(
    'enrolled', (SELECT count(*) FROM cohort),
    'firstLesson', (SELECT count(*) FROM learners WHERE opened_first),
    'firstPractice', (SELECT count(*) FROM learners WHERE first_practice),
    'graduated', (SELECT count(*) FROM graduates),
    'rewardsActive', (SELECT enabled FROM public.academy_reward_program WHERE rules_version='academy-rewards-v1'),
    'settled', (SELECT count(*) FROM graduates WHERE (reward->>'addedToWallet')::bigint >= (reward->>'earned')::bigint AND (reward->>'earned')::bigint > 0),
    'pendingDiamonds', (SELECT coalesce(sum((reward->>'pending')::bigint),0) FROM graduates),
    'phases', (SELECT coalesce(jsonb_object_agg(phase_id, learners),'{}'::jsonb) FROM (
       SELECT phase_id, count(*) AS learners FROM reading GROUP BY phase_id
    ) distinct_phases)
  );
$$;
REVOKE ALL ON FUNCTION public.academy_cohort_report(timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.academy_cohort_report(timestamptz, integer) TO service_role;
COMMIT;
