CREATE OR REPLACE FUNCTION public.fn_training_leaderboard_board_v1(
  p_period_type text,
  p_period_key text,
  p_dimension_type text,
  p_dimension_key text,
  p_min_questions integer,
  p_sort text,
  p_limit integer,
  p_viewer uuid
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  WITH params AS (
    SELECT
      GREATEST(COALESCE(p_min_questions, 1), 1) AS min_q,
      CASE WHEN p_sort = 'correct' THEN 'correct' ELSE 'accuracy' END AS sort_mode,
      LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100) AS lim
  ),
  board AS (
    SELECT
      l.user_id,
      l.sessions_completed,
      l.questions_answered,
      l.questions_correct,
      l.accuracy,
      l.gtow_score_avg,
      l.best_streak,
      p.username,
      p.avatar_url,
      (l.questions_answered >= params.min_q) AS qualified,
      GREATEST(params.min_q - l.questions_answered, 0) AS to_qualify
    FROM public.training_verified_leaderboard l
    CROSS JOIN params
    LEFT JOIN public.profiles p ON p.id = l.user_id
    WHERE l.period_type = p_period_type
      AND l.period_key = p_period_key
      AND l.dimension_type = p_dimension_type
      AND l.dimension_key = p_dimension_key
      AND COALESCE(p.status, 'active') <> 'deleted'
  ),
  ranked AS (
    SELECT
      b.*,
      row_number() OVER (
        ORDER BY
          CASE WHEN params.sort_mode = 'accuracy' AND NOT b.qualified THEN 1 ELSE 0 END,
          CASE WHEN params.sort_mode = 'accuracy' AND b.qualified THEN b.accuracy END DESC NULLS LAST,
          b.questions_correct DESC NULLS LAST,
          b.accuracy DESC NULLS LAST,
          b.user_id::text
      ) AS rank
    FROM board b
    CROSS JOIN params
  ),
  shaped AS (
    SELECT
      r.rank,
      r.user_id,
      jsonb_build_object(
        'rank', r.rank,
        'userId', r.user_id,
        'username', r.username,
        'avatarUrl', r.avatar_url,
        'accuracy', r.accuracy,
        'sessionsCompleted', r.sessions_completed,
        'questionsAnswered', r.questions_answered,
        'questionsCorrect', r.questions_correct,
        'gtowScoreAvg', r.gtow_score_avg,
        'bestStreak', r.best_streak,
        'qualified', r.qualified,
        'questionsToQualify', r.to_qualify,
        'minQuestions', (SELECT min_q FROM params)
      ) AS entry
    FROM ranked r
  )
  SELECT jsonb_build_object(
    'sort', (SELECT sort_mode FROM params),
    'minQuestions', (SELECT min_q FROM params),
    'playerCount', (SELECT count(*) FROM board),
    'rankedCount', (SELECT count(*) FROM board WHERE qualified),
    'provisionalCount', (SELECT count(*) FROM board WHERE NOT qualified),
    'rows', COALESCE(
      (SELECT jsonb_agg(s.entry ORDER BY s.rank)
         FROM shaped s, params
        WHERE s.rank <= params.lim),
      '[]'::jsonb
    ),
    'myRank', (SELECT s.rank FROM shaped s WHERE p_viewer IS NOT NULL AND s.user_id = p_viewer),
    'myEntry', (SELECT s.entry FROM shaped s WHERE p_viewer IS NOT NULL AND s.user_id = p_viewer)
  );
$function$;

REVOKE ALL ON FUNCTION public.fn_training_leaderboard_board_v1(text, text, text, text, integer, text, integer, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_training_leaderboard_board_v1(text, text, text, text, integer, text, integer, uuid)
  TO service_role;

DO $assert$
DECLARE
  v_board jsonb;
BEGIN
  IF to_regprocedure('public.fn_training_leaderboard_board_v1(text, text, text, text, integer, text, integer, uuid)') IS NULL THEN
    RAISE EXCEPTION 'fn_training_leaderboard_board_v1 was not created';
  END IF;
  IF has_function_privilege('anon', 'public.fn_training_leaderboard_board_v1(text, text, text, text, integer, text, integer, uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_training_leaderboard_board_v1(text, text, text, text, integer, text, integer, uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_training_leaderboard_board_v1 must be service_role only';
  END IF;
  v_board := public.fn_training_leaderboard_board_v1('alltime', 'alltime', 'overall', 'overall', 100, 'accuracy', 100, NULL);
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(v_board->'rows') e
      JOIN public.profiles p ON p.id = (e->>'userId')::uuid
     WHERE p.status = 'deleted'
  ) THEN
    RAISE EXCEPTION 'a deleted account is still on the all-time board';
  END IF;
END
$assert$;