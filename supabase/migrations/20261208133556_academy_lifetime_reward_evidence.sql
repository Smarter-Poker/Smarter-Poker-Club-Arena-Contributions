-- Versioned Academy credit, staged dormant. The release owner reviews the
-- dry-run (academy_reward_snapshot) before enabling the single program row.
BEGIN;

CREATE TABLE public.academy_reward_program (
  rules_version text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  defer_historical boolean NOT NULL DEFAULT false,
  defer_score_bonuses boolean NOT NULL DEFAULT false,
  activated_at timestamptz,
  chapter integer NOT NULL CHECK (chapter = 250),
  graduate integer NOT NULL CHECK (graduate = 1250),
  bonus integer NOT NULL CHECK (bonus = 2500),
  lifetime_limit integer NOT NULL CHECK (lifetime_limit = 10000),
  duration_hours integer NOT NULL CHECK (duration_hours = 1440)
);
INSERT INTO public.academy_reward_program(rules_version,enabled,chapter,graduate,bonus,lifetime_limit,duration_hours) VALUES ('academy-rewards-v1', false, 250, 1250, 2500, 10000, 1440);

CREATE TABLE public.academy_reward_accounts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  rules_version text NOT NULL DEFAULT 'academy-rewards-v1' REFERENCES public.academy_reward_program,
  mode text NOT NULL DEFAULT 'undecided' CHECK (mode IN ('undecided','study','timed','legacy')),
  challenge_start timestamptz,
  protected_start timestamptz,
  equivalent_start timestamptz,
  equivalent_targets text[],
  entitlement integer NOT NULL DEFAULT 0 CHECK (entitlement BETWEEN 0 AND 10000),
  reconciled_credit bigint NOT NULL DEFAULT 0 CHECK (reconciled_credit >= 0),
  last_reconciled_at timestamptz,
  settlement_error text,
  historical_hold integer NOT NULL DEFAULT 0 CHECK (historical_hold BETWEEN 0 AND 10000),
  historical_bonus_hold integer NOT NULL DEFAULT 0 CHECK (historical_bonus_hold BETWEEN 0 AND 7500),
  deferred_score_credit integer NOT NULL DEFAULT 0 CHECK (deferred_score_credit BETWEEN 0 AND 7500),
  CHECK (mode <> 'timed' OR challenge_start IS NOT NULL)
);
CREATE TABLE public.academy_reward_targets (
  target_id text PRIMARY KEY,
  assessment_type text NOT NULL,
  questions integer NOT NULL
);
INSERT INTO public.academy_reward_targets
SELECT format('course-%s-%s',chapter,course), 'course_quiz', 10
FROM generate_series(1,5) chapter CROSS JOIN generate_series(1,4) course
UNION ALL SELECT 'phase-'||n,'phase_exam', (ARRAY[15,15,18,20,17])[n] FROM generate_series(1,5) n
UNION ALL SELECT 'capstone','capstone',25;

ALTER TABLE public.academy_assessment_attempts ADD COLUMN bank_version text, ADD COLUMN submission_key text,
 ADD COLUMN is_equivalent boolean NOT NULL DEFAULT false,
 ADD COLUMN correction_of uuid REFERENCES public.academy_assessment_attempts(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX academy_one_equivalent_per_target ON public.academy_assessment_attempts(user_id,target_id) WHERE is_equivalent AND correction_of IS NULL;
CREATE UNIQUE INDEX academy_submission_once
 ON public.academy_assessment_attempts(user_id,submission_key) WHERE submission_key IS NOT NULL;
CREATE TABLE public.academy_reward_first_attempts (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  target_id text NOT NULL REFERENCES public.academy_reward_targets,
  attempt_id uuid NOT NULL UNIQUE REFERENCES public.academy_assessment_attempts(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id,target_id)
);
CREATE TABLE public.academy_reward_corrections (
  bank_version text NOT NULL, question_version text NOT NULL,
  accepted_option_id text NOT NULL, reason text NOT NULL CHECK (length(trim(reason)) > 0),
  approved_at timestamptz NOT NULL DEFAULT now(),
  reviewer_id uuid REFERENCES auth.users(id), report_id text,
  PRIMARY KEY (bank_version,question_version,accepted_option_id)
);
ALTER TABLE public.academy_reward_program ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.academy_reward_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.academy_reward_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.academy_reward_first_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.academy_reward_corrections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.academy_reward_program,public.academy_reward_accounts,public.academy_reward_targets,public.academy_reward_first_attempts,public.academy_reward_corrections FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.academy_reward_program,public.academy_reward_targets,public.academy_reward_corrections TO service_role;
GRANT SELECT,INSERT,UPDATE ON TABLE public.academy_reward_accounts TO service_role;
GRANT SELECT,INSERT ON TABLE public.academy_reward_first_attempts TO service_role;

-- Save a complete official grade once; concurrent devices serialize the
-- accepted order before recording first evidence and use database time.
CREATE FUNCTION public.academy_save_submission(p_user_id uuid,p_submission_key text,p_grade jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE saved public.academy_assessment_attempts%ROWTYPE; graded_correct integer; graded_pct integer; graded_pass boolean; equivalent boolean := coalesce((p_grade->>'is_equivalent')::boolean,false);
BEGIN
 IF p_submission_key IS NULL OR p_submission_key !~ '^[a-f0-9]{64}$' THEN RAISE invalid_parameter_value; END IF;
 PERFORM pg_advisory_xact_lock_shared(1832942574,hashtext(p_grade->>'bank_version'));
 PERFORM pg_advisory_xact_lock(1799876946,hashtext(p_user_id::text));
 SELECT count(*) INTO graded_correct FROM jsonb_array_elements(p_grade->'submitted_answers') ans
 WHERE ans->>'isCorrect'='true' OR EXISTS(SELECT FROM public.academy_reward_corrections c
   WHERE c.bank_version=p_grade->>'bank_version' AND c.question_version=ans->>'versionId' AND c.accepted_option_id=ans->>'selectedOptionId');
 graded_correct:=greatest(graded_correct,(p_grade->>'correct_count')::integer);
 graded_pct:=greatest((p_grade->>'score_pct')::integer,round(100.0*graded_correct / (p_grade->>'total_count')::integer)::integer);
 graded_pass:=(p_grade->>'passed')::boolean OR graded_pct>=CASE WHEN p_grade->>'assessment_type'='course_quiz' THEN 80 ELSE 85 END;
 -- Approval and grading have compatible lock order: review lock, then user.
 -- A grading request prepared just before a favorable review still receives it.
 IF equivalent AND NOT EXISTS (SELECT FROM public.academy_reward_accounts a WHERE a.user_id=p_user_id AND a.mode='legacy'
     AND a.equivalent_start IS NOT NULL AND p_grade->>'target_id'=ANY(a.equivalent_targets)) THEN RAISE insufficient_privilege; END IF;
 IF equivalent AND EXISTS (SELECT FROM public.academy_assessment_attempts a WHERE a.user_id=p_user_id AND a.is_equivalent AND a.correction_of IS NULL
        AND a.target_id=p_grade->>'target_id' AND a.submission_key IS DISTINCT FROM p_submission_key) THEN
    RAISE EXCEPTION 'Already submitted this equivalent assessment' USING ERRCODE='22023';
 END IF;
 INSERT INTO public.academy_assessment_attempts(user_id,submission_key,assessment_type,target_id,question_ids,submitted_answers,
     correct_count,total_count,score_pct,passed,bank_version,graded_at,is_equivalent)
 VALUES (p_user_id,p_submission_key,p_grade->>'assessment_type',p_grade->>'target_id',p_grade->'question_ids',p_grade->'submitted_answers',
     graded_correct,(p_grade->>'total_count')::integer,graded_pct,
     graded_pass,p_grade->>'bank_version',clock_timestamp(),equivalent)
 ON CONFLICT (user_id,submission_key) WHERE submission_key IS NOT NULL DO NOTHING
 RETURNING * INTO saved;
 IF NOT FOUND THEN
   SELECT * INTO STRICT saved FROM public.academy_assessment_attempts WHERE user_id=p_user_id AND submission_key=p_submission_key;
   IF saved.target_id IS DISTINCT FROM p_grade->>'target_id' OR (SELECT jsonb_agg(jsonb_build_array(a->>'questionId',a->>'selectedOptionId') ORDER BY a->>'questionId') FROM jsonb_array_elements(saved.submitted_answers) a)
         IS DISTINCT FROM (SELECT jsonb_agg(jsonb_build_array(a->>'questionId',a->>'selectedOptionId') ORDER BY a->>'questionId') FROM jsonb_array_elements(p_grade->'submitted_answers') a)
      OR saved.bank_version IS DISTINCT FROM p_grade->>'bank_version' THEN
     RAISE EXCEPTION 'Submission ID already bound to another response' USING ERRCODE='22023';
   END IF;
 END IF;
 RETURN jsonb_build_object('id',saved.id,'graded_at',saved.graded_at,'correct_count',saved.correct_count);
END $$;
REVOKE ALL ON FUNCTION public.academy_save_submission(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.academy_save_submission(uuid,text,jsonb) TO service_role;

-- Historical incomplete/ambiguous response sets are never silently upgraded to
-- "perfect". Only accept exactly one selected answer for every delivered ID.
CREATE FUNCTION public.academy_reward_complete(ids jsonb, answers jsonb, expected integer)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
 SELECT CASE WHEN jsonb_typeof(ids)='array' AND jsonb_typeof(answers)='array' THEN
   jsonb_array_length(ids)=expected AND jsonb_array_length(answers)=expected AND
   (SELECT count(DISTINCT a->>'questionId')=expected AND
      bool_and(nullif(a->>'selectedOptionId','') IS NOT NULL AND ids ? (a->>'questionId')
        AND jsonb_typeof(a->'isCorrect')='boolean')
    FROM jsonb_array_elements(answers) a) ELSE false END;
$$;

INSERT INTO public.academy_reward_first_attempts
SELECT DISTINCT ON (a.user_id,a.target_id) a.user_id,a.target_id,a.id
FROM public.academy_assessment_attempts a JOIN public.academy_reward_targets t USING(target_id,assessment_type)
WHERE a.total_count=t.questions AND public.academy_reward_complete(a.question_ids,a.submitted_answers,t.questions)
ORDER BY a.user_id,a.target_id,a.graded_at,a.id;

CREATE FUNCTION public.academy_record_first_accepted() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
 IF NEW.correction_of IS NULL AND EXISTS (SELECT FROM public.academy_reward_targets t WHERE t.target_id=NEW.target_id AND t.assessment_type=NEW.assessment_type AND t.questions=NEW.total_count
      AND public.academy_reward_complete(NEW.question_ids,NEW.submitted_answers,t.questions)) THEN
   INSERT INTO public.academy_reward_first_attempts VALUES (NEW.user_id,NEW.target_id,NEW.id)
   ON CONFLICT (user_id,target_id) DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER academy_record_first_accepted AFTER INSERT ON public.academy_assessment_attempts
FOR EACH ROW EXECUTE FUNCTION public.academy_record_first_accepted();

-- GET progress can lazily create an enrollment. Only protected study or a
-- recognized qualification establishes historical participation.
CREATE FUNCTION public.academy_has_protected_study(uid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
 SELECT EXISTS (SELECT FROM public.academy_lesson_progress WHERE user_id=uid
                 AND lesson_id NOT IN ('lesson-1-1-1','lesson-1-1-2'))
 OR EXISTS (SELECT FROM public.academy_assessment_attempts a JOIN public.academy_reward_targets t USING(target_id,assessment_type) WHERE a.user_id=uid)
 OR EXISTS (SELECT FROM public.academy_enrollments WHERE user_id=uid AND graduated_at IS NOT NULL)
 OR EXISTS (SELECT FROM public.academy_milestones WHERE user_id=uid AND milestone_key ~ '^academy_(phase_[1-5]_complete|zero_to_hero_graduate)$');
$$;
INSERT INTO public.academy_reward_accounts (user_id,mode)
SELECT user_id,'legacy' FROM public.academy_enrollments WHERE public.academy_has_protected_study(user_id);

CREATE FUNCTION public.academy_reward_enrollment(p_user_id uuid,p_mode text DEFAULT 'read')
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE acc public.academy_reward_accounts%ROWTYPE; active boolean; proposal jsonb;
BEGIN
 IF p_mode IS NULL OR p_mode NOT IN ('read','begin','study','timed','equivalent') THEN RAISE invalid_parameter_value; END IF;
 SELECT enabled OR activated_at IS NOT NULL INTO STRICT active FROM public.academy_reward_program WHERE rules_version='academy-rewards-v1';
 IF NOT active THEN RETURN jsonb_build_object('active',false,'installed',true); END IF;
 IF p_mode='read' THEN
   SELECT * INTO acc FROM public.academy_reward_accounts WHERE user_id=p_user_id;
   RETURN jsonb_build_object('active',true,'challengeMode',coalesce(acc.mode,
     CASE WHEN public.academy_has_protected_study(p_user_id) THEN 'legacy' ELSE 'undecided' END),
     'startedAt',acc.challenge_start,'protectedStartedAt',acc.protected_start);
 END IF;
 PERFORM pg_advisory_xact_lock(1799876946,hashtext(p_user_id::text));
 INSERT INTO public.academy_reward_accounts(user_id,mode) VALUES
   (p_user_id,CASE WHEN public.academy_has_protected_study(p_user_id) THEN 'legacy' ELSE 'undecided' END)
   ON CONFLICT DO NOTHING;
 SELECT * INTO STRICT acc FROM public.academy_reward_accounts WHERE user_id=p_user_id FOR UPDATE;
 IF p_mode='equivalent' AND acc.mode='legacy' AND acc.equivalent_start IS NULL THEN
   proposal := public.academy_reward_snapshot(p_user_id)->'equivalent';
   IF (proposal->>'eligible')::boolean THEN
     UPDATE public.academy_reward_accounts SET equivalent_start=clock_timestamp(),
       equivalent_targets=ARRAY(SELECT jsonb_array_elements_text(proposal->'remainingTargets'))
     WHERE user_id=p_user_id RETURNING * INTO acc;
   END IF;
 ELSIF p_mode IN ('study','timed') AND (acc.mode='undecided' OR (acc.mode='study' AND acc.protected_start IS NULL)) THEN
   UPDATE public.academy_reward_accounts SET mode=p_mode,challenge_start=CASE WHEN p_mode='timed' THEN clock_timestamp() END
   WHERE user_id=p_user_id RETURNING * INTO acc;
 ELSIF p_mode='begin' AND acc.mode<>'undecided' AND acc.protected_start IS NULL THEN
   UPDATE public.academy_reward_accounts SET protected_start=clock_timestamp() WHERE user_id=p_user_id RETURNING * INTO acc;
 END IF;
 RETURN jsonb_build_object('active',true,'challengeMode',acc.mode,'startedAt',acc.challenge_start,'protectedStartedAt',acc.protected_start);
END $$;

CREATE FUNCTION public.academy_reward_snapshot(p_user_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
 WITH program AS (SELECT * FROM public.academy_reward_program WHERE rules_version='academy-rewards-v1'),
 acct AS (SELECT e.started_at AS historical_start,e.graduated_at,e.certificate_code,
   COALESCE(a.mode,CASE WHEN public.academy_has_protected_study(p_user_id) THEN 'legacy' ELSE 'undecided' END) AS mode,
   coalesce(a.historical_hold,0) AS held,least(coalesce(a.historical_hold,0),coalesce(a.historical_bonus_hold,0)) AS held_bonus,a.challenge_start,a.protected_start,a.equivalent_start,a.equivalent_targets FROM (SELECT p_user_id AS uid) k LEFT JOIN public.academy_enrollments e ON e.user_id=k.uid
   LEFT JOIN public.academy_reward_accounts a ON a.user_id=k.uid),
 accepted AS (SELECT a.* FROM public.academy_reward_first_attempts f JOIN public.academy_assessment_attempts a ON a.id=f.attempt_id WHERE f.user_id=p_user_id),
 grade AS (SELECT a.id, count(*) FILTER (WHERE (ans->>'isCorrect')::boolean OR fix.reason IS NOT NULL) AS correct,
   count(*) AS total, array_remove(array_agg(DISTINCT fix.reason),NULL) AS reasons
   FROM accepted a CROSS JOIN LATERAL jsonb_array_elements(a.submitted_answers) ans
   LEFT JOIN public.academy_reward_corrections fix ON fix.bank_version=coalesce(a.bank_version,'academy-legacy-v1')
     AND fix.question_version=coalesce(ans->>'versionId',ans->>'questionId') AND fix.accepted_option_id=ans->>'selectedOptionId'
   GROUP BY a.id),
 marks AS (SELECT count(*) AS assessments,coalesce(sum(correct),0) AS correct,coalesce(sum(total),0) AS total FROM grade),
 badges AS (SELECT count(*) FILTER (WHERE milestone_key ~ '^academy_phase_[1-5]_complete$') AS chapters,
   coalesce(sum(CASE
     WHEN milestone_key ~ '^academy_course_complete:course-[1-5]-[1-4]$' THEN 5
     WHEN milestone_key ~ '^academy_perfect_score:(phase-[1-5]|capstone)$' THEN 10
     WHEN milestone_key = 'academy_felt_lab_champion' THEN 25 ELSE 0 END),0) AS early_awards,
   min(awarded_at) FILTER (WHERE milestone_key='academy_zero_to_hero_graduate') AS graduate_badge
   FROM public.academy_milestones WHERE user_id=p_user_id),
 qualified_chapters AS (SELECT count(*) AS chapters FROM generate_series(1,5) n
   WHERE EXISTS (SELECT FROM public.academy_milestones m WHERE m.user_id=p_user_id AND m.milestone_key='academy_phase_'||n||'_complete')
   AND 20=(SELECT count(*) FROM public.academy_lesson_progress l WHERE l.user_id=p_user_id AND l.status='completed'
     AND l.lesson_id ~ ('^lesson-'||n||'-[1-4]-[1-5]$'))
   AND 4=(SELECT count(DISTINCT a.target_id) FROM public.academy_assessment_attempts a WHERE a.user_id=p_user_id
     AND a.assessment_type='course_quiz' AND a.passed AND NOT a.is_equivalent AND a.target_id ~ ('^course-'||n||'-[1-4]$'))
   AND EXISTS(SELECT FROM public.academy_assessment_attempts a WHERE a.user_id=p_user_id
     AND a.assessment_type='phase_exam' AND a.target_id='phase-'||n AND a.passed AND NOT a.is_equivalent)),
 finish AS (SELECT min(graded_at) AS final_at FROM public.academy_assessment_attempts
   WHERE user_id=p_user_id AND NOT is_equivalent AND passed AND assessment_type='capstone' AND target_id='capstone'),
 dates AS (SELECT acct.*, CASE WHEN mode='legacy' OR
   (qualified_chapters.chapters=5 AND finish.final_at IS NOT NULL) THEN COALESCE(acct.graduated_at,badges.graduate_badge) END AS graduate_at,
   CASE WHEN mode='legacy' THEN badges.chapters ELSE qualified_chapters.chapters END AS eligible_chapters,finish.final_at,
   CASE WHEN acct.mode='timed' THEN acct.challenge_start
        WHEN acct.mode='legacy' AND historical_start <= (SELECT min(graded_at) FROM accepted WHERE NOT is_equivalent)
         AND NOT EXISTS (SELECT FROM public.academy_assessment_attempts a WHERE a.user_id=p_user_id AND a.graded_at<historical_start AND a.assessment_type IN ('course_quiz','phase_exam','capstone'))
         AND NOT EXISTS (SELECT FROM public.academy_lesson_progress l WHERE l.user_id=p_user_id AND l.completed_at < historical_start)
        THEN historical_start END AS verified_start FROM acct,badges,finish,qualified_chapters),
 tiers AS (SELECT dates.*,marks.*,badges.early_awards,CASE WHEN graduate_at IS NOT NULL THEN 5 ELSE eligible_chapters END AS chapters,
   graduate_at IS NOT NULL AND assessments=26 AND total=310 AND correct*100>=95*total AS honors,
   graduate_at IS NOT NULL AND assessments=26 AND total=310 AND correct=total AS perfect,
   verified_start + program.duration_hours * interval '1 hour' AS deadline FROM dates,marks,badges,program),
 equivalents AS (
   SELECT coalesce(array_agg(a.target_id),'{}') AS done,max(a.graded_at) AS finished_at,
     bool_and(NOT EXISTS(SELECT FROM jsonb_array_elements(a.submitted_answers) ans
       WHERE ans->>'isCorrect'='false' AND NOT EXISTS(SELECT FROM public.academy_reward_corrections c WHERE c.bank_version=a.bank_version
         AND c.question_version=ans->>'versionId' AND c.accepted_option_id=ans->>'selectedOptionId'))) AS flawless
   FROM public.academy_assessment_attempts a WHERE a.user_id=p_user_id AND a.is_equivalent AND a.correction_of IS NULL),
 bonus_clock AS (SELECT tiers.*,equivalents.done,
   coalesce(graduate_at IS NOT NULL AND mode='legacy' AND ((assessments<26 AND correct+310-total>=295) OR
      (perfect AND (verified_start IS NULL OR final_at IS NULL))),false) AS missing_evidence,
   (perfect AND (final_at BETWEEN verified_start AND deadline OR (
     (verified_start IS NULL OR final_at IS NULL) AND cardinality(equivalent_targets)=26
      AND equivalent_targets <@ equivalents.done AND equivalents.flawless AND equivalents.finished_at BETWEEN equivalent_start
       AND equivalent_start + interval '1440 hours'))) IS TRUE AS superstar
   FROM tiers,equivalents),
 base_earnings AS (
   SELECT bonus_clock.*, CASE WHEN graduate_at IS NOT NULL THEN 5 * program.chapter + program.graduate
     ELSE chapters * program.chapter + early_awards END AS base
   FROM bonus_clock,program),
 results AS (SELECT base_earnings.*, LEAST(program.lifetime_limit,base
   + CASE WHEN honors THEN program.bonus ELSE 0 END + CASE WHEN perfect THEN program.bonus ELSE 0 END
   + CASE WHEN superstar THEN program.bonus ELSE 0 END) AS earned
   FROM base_earnings,program),
 credits AS (SELECT coalesce(sum(amount),0) AS paid,coalesce(jsonb_agg(jsonb_build_object('id',id,'amount',amount,'createdAt',created_at,
      'referenceId',reference_id) ORDER BY created_at,id),'[]') AS receipts FROM public.diamond_transactions WHERE user_id=p_user_id
   AND amount>0 AND transaction_type ~ '^academy_(phase_[1-5]_complete|zero_to_hero_graduate|course_complete|perfect_score|felt_lab_champion|lifetime_settlement)$'),
 outstanding AS (SELECT results.*,credits.*,GREATEST(earned-paid,0) AS unpaid,
   LEAST(held,GREATEST(earned-paid,0)) AS legacy_due FROM results,credits),
 payable AS (SELECT outstanding.*,CASE WHEN NOT program.defer_score_bonuses THEN unpaid-legacy_due
   ELSE GREATEST(0,LEAST(unpaid-legacy_due,base-(held-held_bonus)-paid)) END AS payable_now
   FROM outstanding,program)
 SELECT jsonb_build_object('active',program.enabled OR program.activated_at IS NOT NULL,'postingPaused',NOT program.enabled AND program.activated_at IS NOT NULL,'rulesVersion',program.rules_version,'curriculumVersion','academy-official-2026-12-09-v3',
   'challengeMode',mode,'startedAt',verified_start,'deadlineAt',deadline,
   'projectedDeadlineAt',CASE WHEN mode='undecided' OR (mode='study' AND protected_start IS NULL) THEN statement_timestamp()+duration_hours*interval '1 hour' END,'protectedStartedAt',protected_start,'graduatedAt',graduate_at,
   'earned',earned,'baseEarned',base,'addedToWallet',paid,'pending',unpaid,'payableNow',payable_now,
   'scoreBonusesHeld',program.defer_score_bonuses,'scoreBonusPending',unpaid-legacy_due-payable_now,
   'overlappingScoreBonusPending',CASE WHEN program.defer_score_bonuses THEN least(held_bonus,legacy_due) ELSE 0 END,'firstCorrect',correct,'firstTotal',total,'assessmentsRecorded',assessments,
   'historicalPending',legacy_due,'chapters',chapters,'honors',honors,'perfect',perfect,'superStar',coalesce(superstar,false),'transactions',receipts,
   'equivalent',jsonb_build_object('eligible',missing_evidence OR equivalent_start IS NOT NULL,
      'startedAt',equivalent_start,'deadlineAt',equivalent_start + duration_hours * interval '1 hour',
      'remainingTargets',ARRAY(SELECT t.target_id FROM public.academy_reward_targets t
         WHERE NOT t.target_id=ANY(done) AND ((equivalent_targets IS NOT NULL AND t.target_id=ANY(equivalent_targets))
            OR (equivalent_targets IS NULL AND missing_evidence AND (
               (total=correct AND (verified_start IS NULL OR final_at IS NULL)) OR NOT EXISTS(SELECT FROM accepted a WHERE a.target_id=t.target_id))))
         ORDER BY (t.target_id='capstone'),t.target_id)),
   'corrections',coalesce((SELECT jsonb_agg(DISTINCT reason) FROM grade CROSS JOIN LATERAL unnest(reasons) reason),'[]'),
   'nextTier',CASE WHEN chapters<5 THEN 'Chapter Complete' WHEN graduate_at IS NULL THEN 'Academy Graduate'
     WHEN NOT honors AND assessments<26 AND correct+310-total>=295 THEN 'Honors Graduate'
     WHEN perfect AND NOT superstar AND (verified_start IS NULL OR final_at IS NULL) THEN 'Super Star' ELSE NULL END,
   'schedule',jsonb_build_object('chapter',chapter,'graduate',graduate,'bonus',bonus,'lifetimeLimit',lifetime_limit,'durationHours',duration_hours))
 FROM payable,program;
$$;

-- Capture the exact unpaid pre-launch balance once. An optional staged
-- release can defer that balance without changing eligibility, clock, or
-- settlement of subsequent new earnings. Re-enabling never creates new holds.
CREATE FUNCTION public.academy_capture_reward_rollout() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE candidate record; original jsonb;
BEGIN
 IF OLD.activated_at IS NOT NULL AND (NEW.defer_score_bonuses IS DISTINCT FROM OLD.defer_score_bonuses OR NEW.enabled IS DISTINCT FROM OLD.enabled) THEN
   -- Finish in-flight settlement before publishing a new payment policy.
   PERFORM pg_advisory_xact_lock(1706196823,1);
 END IF;
 IF NEW.enabled AND OLD.activated_at IS NULL THEN
   NEW.activated_at:=clock_timestamp();
   -- The public catalog advertises milestones, while the guarded wallet action
   -- settles their combined entitlement. Both change in this transaction.
   UPDATE public.diamond_reward_catalog SET diamonds=CASE WHEN action_key='academy_zero_to_hero_graduate'
     THEN NEW.graduate ELSE NEW.chapter END, updated_at=now()
   WHERE action_key ~ '^academy_(phase_[1-5]_complete|zero_to_hero_graduate)$';
   IF (SELECT count(*) FROM public.diamond_reward_catalog WHERE active AND
       action_key ~ '^academy_(phase_[1-5]_complete|zero_to_hero_graduate)$') <> 6 THEN
     RAISE EXCEPTION 'Incomplete Academy milestone catalog; activation rolled back';
   END IF;
   INSERT INTO public.academy_reward_accounts(user_id,mode)
     SELECT e.user_id,'legacy' FROM public.academy_enrollments e WHERE public.academy_has_protected_study(e.user_id)
     ON CONFLICT DO NOTHING;
   IF NEW.defer_historical THEN
     FOR candidate IN SELECT user_id FROM public.academy_reward_accounts WHERE mode='legacy' LOOP
       original:=public.academy_reward_snapshot(candidate.user_id);
       UPDATE public.academy_reward_accounts SET historical_hold=(original->>'pending')::integer,
         historical_bonus_hold=(original->>'pending')::integer-LEAST((original->>'pending')::integer,
           GREATEST(0,(original->>'baseEarned')::integer-(original->>'addedToWallet')::integer))
         WHERE user_id=candidate.user_id;
     END LOOP;
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER academy_first_reward_rollout BEFORE UPDATE OF enabled,defer_score_bonuses ON public.academy_reward_program
 FOR EACH ROW EXECUTE FUNCTION public.academy_capture_reward_rollout();
REVOKE ALL ON FUNCTION public.academy_capture_reward_rollout() FROM PUBLIC,anon,authenticated,service_role;

-- Introduce just one guarded action in the currently installed wallet. Keep
-- the original function identity, ACLs, all other action branches, accounting
-- journal, freezes, caps, budget policy and wallet idempotency checks.
INSERT INTO public.diamond_reward_catalog(action_key,diamonds,max_per_day,counts_toward_daily_cap,lifetime,category,active)
VALUES ('academy_lifetime_settlement',0,NULL,false,false,'training',true);
CREATE POLICY academy_internal_settlement ON public.diamond_reward_catalog AS RESTRICTIVE
 FOR SELECT TO anon,authenticated USING (action_key <> 'academy_lifetime_settlement');
DO $body$
DECLARE wallet text := pg_get_functiondef('public.award_diamonds_v2(uuid,text,text,text,jsonb)'::regprocedure);
  anchor text := 'v_requested := COALESCE(v_base_diamonds, 0);';
  academy_branch text := $new$
    IF p_action_key='academy_lifetime_settlement' THEN
        -- This lock matches the one already held by award_diamonds_v2.
        -- Reading the actual journal prevents a stale account snapshot or a
        -- repeated call from exceeding the absolute lifetime entitlement.
        IF NOT pg_try_advisory_xact_lock_shared(1706196823,1) THEN
          RETURN jsonb_build_object('success',false,'awarded',0,'reason','academy_policy_changing');
        END IF;
        SELECT GREATEST(0,LEAST((proof.s->>'payableNow')::integer,a.entitlement-(proof.s->>'addedToWallet')::integer)) INTO v_requested
        FROM public.academy_reward_accounts a JOIN public.academy_reward_program pr USING(rules_version)
        CROSS JOIN LATERAL (SELECT public.academy_reward_snapshot(a.user_id) AS s) proof
        WHERE a.user_id = p_user_id AND pr.enabled AND p_target_id=a.rules_version
          AND v_metadata->>'source'='academy_lifetime_settlement'
          AND p_reference_id = 'academy_lifetime:' || a.user_id || ':' || a.entitlement || ':' || a.reconciled_credit;
        IF coalesce(v_requested,0)<=0 THEN
            RETURN jsonb_build_object('success',false,'awarded',0,'reason','no_earned_academy_balance');
        END IF;
        -- Ruling 18's journal guard covers all promotional catalog awards to
        -- this player. Settle today's headroom and keep the remainder earned.
        IF public.fn_ca_diamond_rule_mode('DR7:user_over_daily_cap')='refuse' THEN
            SELECT least(v_requested,greatest(coalesce(CASE WHEN v_is_vip
                    THEN coalesce(c.max_per_user_per_day_vip,c.max_per_user_per_day)
                    ELSE c.max_per_user_per_day END,v_requested + coalesce(u.awarded,0)) - coalesce(u.awarded,0),0))
              INTO v_requested FROM (SELECT 1) seed
              LEFT JOIN public.diamond_engine_daily_caps c ON c.engine='catalog_v2'
              LEFT JOIN public.diamond_user_daily_awards u ON u.user_id=p_user_id AND u.engine='catalog_v2' AND u.day=v_today;
            IF v_requested<=0 THEN
                RETURN jsonb_build_object('success',false,'awarded',0,'reason','catalog_daily_cap','capped',true);
            END IF;
        END IF;
        v_multiplier := 1;
    ELSIF p_action_key ~ '^academy_(phase_[1-5]_complete|zero_to_hero_graduate|course_complete|perfect_score|felt_lab_champion)$'
        AND EXISTS (SELECT FROM public.academy_reward_program WHERE enabled OR activated_at IS NOT NULL) THEN
        RETURN jsonb_build_object('success',false,'awarded',0,'reason','academy_lifetime_settlement_owns_award');
    END IF;
$new$;
BEGIN
 IF (length(wallet) - length(replace(wallet,anchor,''))) <> length(anchor) OR
    position('v_requested := GREATEST(ROUND(v_requested * v_multiplier)::int, 1);' IN wallet)=0 THEN
   RAISE EXCEPTION 'Unknown wallet contract: review the current authority before adding Academy settlement';
 END IF;
 EXECUTE replace(wallet,anchor,anchor || academy_branch);
END $body$;

CREATE FUNCTION public.academy_settle_lifetime(p_user_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE snap jsonb; amt integer; paid bigint; award jsonb; receipt_ref text;
BEGIN
 PERFORM pg_advisory_xact_lock_shared(1706196823,1);
 PERFORM pg_advisory_xact_lock(1799876946,hashtext(p_user_id::text));
 snap := public.academy_reward_snapshot(p_user_id);
 IF NOT (snap->>'active')::boolean THEN RETURN snap; END IF;
 INSERT INTO public.academy_reward_accounts(user_id,mode)
 SELECT p_user_id,snap->>'challengeMode' WHERE NOT EXISTS (SELECT FROM public.academy_reward_accounts WHERE user_id=p_user_id)
 ON CONFLICT DO NOTHING;
 amt := (snap->>'earned')::integer;
 paid := (snap->>'addedToWallet')::bigint;
 UPDATE public.academy_reward_accounts SET entitlement=GREATEST(entitlement,amt),
   reconciled_credit=paid,deferred_score_credit=(snap->>'scoreBonusPending')::integer,last_reconciled_at=now(),settlement_error=NULL WHERE user_id=p_user_id RETURNING entitlement INTO amt;
 IF NOT (snap->>'postingPaused')::boolean AND (snap->>'payableNow')::integer>0 THEN
   receipt_ref := 'academy_lifetime:'||p_user_id||':'||amt||':'||paid;
   BEGIN
    SELECT public.award_diamonds_v2(p_user_id,'academy_lifetime_settlement',receipt_ref,'academy-rewards-v1',
      jsonb_build_object('source','academy_lifetime_settlement','rules_version','academy-rewards-v1',
      'earned_at',snap->'graduatedAt','earned',amt,'previously_credited',paid)) INTO award;
   EXCEPTION WHEN SQLSTATE 'P0407' THEN
     -- Another engine can consume capacity between our snapshot and the
     -- journal trigger. The wallet subtransaction rolled back completely.
     award:=jsonb_build_object('reason','catalog_daily_cap');
   WHEN OTHERS THEN
     -- All balance/journal writes inside the wallet subtransaction roll back.
     -- Persist the earned amount and retry state independently of the failure.
     RAISE WARNING 'Academy wallet posting deferred: %',SQLSTATE;
     award:=jsonb_build_object('reason','wallet_unavailable');
     UPDATE public.academy_reward_accounts SET settlement_error=SQLSTATE WHERE user_id=p_user_id;
   END;
   snap := public.academy_reward_snapshot(p_user_id);
   UPDATE public.academy_reward_accounts SET reconciled_credit=(snap->>'addedToWallet')::bigint,
     deferred_score_credit=(snap->>'scoreBonusPending')::integer WHERE user_id=p_user_id;
   snap := snap || jsonb_build_object('settlementReason',award->>'reason');
 END IF;
 RETURN snap || jsonb_build_object('earned',amt,'pending',GREATEST(amt-(snap->>'addedToWallet')::bigint,0));
END $$;

CREATE FUNCTION public.academy_rewards_dirty() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
 UPDATE public.academy_reward_accounts SET last_reconciled_at=NULL WHERE user_id=NEW.user_id;
 RETURN NEW;
END $$;
CREATE TRIGGER academy_reward_badge_changed AFTER INSERT ON public.academy_milestones
FOR EACH ROW EXECUTE FUNCTION public.academy_rewards_dirty();
CREATE TRIGGER academy_reward_first_changed AFTER INSERT ON public.academy_reward_first_attempts
FOR EACH ROW EXECUTE FUNCTION public.academy_rewards_dirty();
CREATE TRIGGER academy_reward_graduation_changed AFTER UPDATE OF graduated_at ON public.academy_enrollments
FOR EACH ROW WHEN (NEW.graduated_at IS DISTINCT FROM OLD.graduated_at) EXECUTE FUNCTION public.academy_rewards_dirty();

-- A primary-keyed, append-only approval can only improve a score. Record
-- corrected results in separate attempts with the original qualification date;
-- the original question versions, answers, and grade remain intact.
CREATE FUNCTION public.academy_review_question(p_reviewer uuid,p_report_id text,p_bank_version text,
 p_question_version text,p_option_id text,p_reason text,p_apply boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE attempts integer; learners integer; original record; new_correct integer; new_pct integer;
  threshold integer; new_pass boolean; chapter integer; title text; approval timestamptz; previous_reason text; corrected_id uuid;
BEGIN
 IF NOT EXISTS (SELECT FROM public.profiles p WHERE p.id=p_reviewer AND
    (p.is_admin OR lower(trim(p.role::text)) IN ('admin','superadmin','god','owner'))) THEN
    RAISE insufficient_privilege;
 END IF;
 IF nullif(trim(p_report_id),'') IS NULL OR nullif(trim(p_reason),'') IS NULL OR nullif(trim(p_question_version),'') IS NULL
    OR nullif(trim(p_bank_version),'') IS NULL OR p_option_id !~ '^[a-zA-Z0-9_-]{1,80}$' OR p_option_id IS NULL
    OR length(p_reason)>2000 OR length(p_report_id)>200 OR length(p_question_version)>200 THEN RAISE invalid_parameter_value; END IF;
 IF p_apply IS TRUE THEN PERFORM pg_advisory_xact_lock(1832942574,hashtext(p_bank_version)); END IF;
 SELECT c.approved_at,c.reason INTO approval,previous_reason FROM public.academy_reward_corrections c
 WHERE c.bank_version=p_bank_version AND c.question_version=p_question_version AND c.accepted_option_id=p_option_id;
 IF FOUND THEN RETURN jsonb_build_object('applied',true,'alreadyApplied',true,'approvedAt',approval,'reason',previous_reason,
   'affectedAttempts',0,'affectedLearners',0); END IF;
 SELECT count(*),count(DISTINCT a.user_id) INTO attempts,learners FROM public.academy_assessment_attempts a
 JOIN public.academy_reward_targets t USING(target_id,assessment_type)
 WHERE a.correction_of IS NULL AND coalesce(a.bank_version,'academy-legacy-v1')=p_bank_version AND EXISTS(
   SELECT FROM jsonb_array_elements(a.submitted_answers) ans WHERE coalesce(ans->>'versionId',ans->>'questionId')=p_question_version
      AND ans->>'selectedOptionId'=p_option_id AND ans->>'isCorrect'='false');
 IF p_apply IS NOT TRUE THEN RETURN jsonb_build_object('applied',false,'affectedAttempts',attempts,'affectedLearners',learners); END IF;
 INSERT INTO public.academy_reward_corrections(bank_version,question_version,accepted_option_id,reason,reviewer_id,report_id)
 VALUES(p_bank_version,p_question_version,p_option_id,trim(p_reason),p_reviewer,p_report_id)
 ON CONFLICT DO NOTHING RETURNING approved_at INTO approval;
 IF approval IS NOT NULL THEN
   FOR original IN SELECT a.* FROM public.academy_assessment_attempts a JOIN public.academy_reward_targets t USING(target_id,assessment_type)
     WHERE a.correction_of IS NULL AND coalesce(a.bank_version,'academy-legacy-v1')=p_bank_version AND EXISTS(
       SELECT FROM jsonb_array_elements(a.submitted_answers) ans WHERE coalesce(ans->>'versionId',ans->>'questionId')=p_question_version
       AND ans->>'selectedOptionId'=p_option_id AND ans->>'isCorrect'='false') ORDER BY a.user_id,a.graded_at,a.id
   LOOP
     PERFORM pg_advisory_xact_lock(1799876946,hashtext(original.user_id::text));
     -- Reconciliation takes this same account lock before updating its row.
     UPDATE public.academy_reward_accounts SET last_reconciled_at=NULL WHERE user_id=original.user_id;
     SELECT count(*) INTO new_correct FROM jsonb_array_elements(original.submitted_answers) ans
       WHERE ans->>'isCorrect'='true' OR EXISTS(SELECT FROM public.academy_reward_corrections c WHERE c.bank_version=p_bank_version
        AND c.question_version=coalesce(ans->>'versionId',ans->>'questionId') AND c.accepted_option_id=ans->>'selectedOptionId');
     new_pct := round(100.0*new_correct/original.total_count);
     threshold := CASE WHEN original.assessment_type='course_quiz' THEN 80 ELSE 85 END;
     new_pass := original.passed OR new_pct>=threshold;
     INSERT INTO public.academy_assessment_attempts(user_id,assessment_type,target_id,question_ids,submitted_answers,
         correct_count,total_count,score_pct,passed,graded_at,bank_version,correction_of,is_equivalent)
     VALUES (original.user_id,original.assessment_type,original.target_id,original.question_ids,original.submitted_answers,
         greatest(original.correct_count,new_correct),original.total_count,greatest(original.score_pct,new_pct),new_pass,
         original.graded_at,original.bank_version,original.id,original.is_equivalent) RETURNING id INTO corrected_id;
     IF new_pass AND NOT original.passed AND NOT original.is_equivalent THEN
       IF original.assessment_type='phase_exam' THEN
         chapter := right(original.target_id,1)::integer;
         title := (ARRAY['table-ready','fluent-at-the-felt','math-and-range-architect','postflop-tactician','winning-tactician'])[chapter];
         PERFORM public.record_academy_pass_milestone(original.user_id,corrected_id,'academy_phase_'||chapter||'_complete',title,0,'approved_regrade');
         UPDATE public.academy_enrollments SET highest_unlocked_phase=greatest(highest_unlocked_phase,least(chapter+1,5))
         WHERE user_id=original.user_id;
       ELSIF original.assessment_type='capstone' THEN
         PERFORM public.record_academy_pass_milestone(original.user_id,corrected_id,'academy_zero_to_hero_graduate','zero-to-hero-graduate',0,'approved_regrade');
         UPDATE public.academy_enrollments SET graduated_at=coalesce(graduated_at,original.graded_at),
           certificate_code=coalesce(certificate_code,'SP-Z2H-'||extract(year from original.graded_at AT TIME ZONE 'America/Chicago')::integer||'-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,6)))
           WHERE user_id=original.user_id;
       END IF;
     END IF;
   END LOOP;
 END IF;
 RETURN jsonb_build_object('applied',true,'affectedAttempts',attempts,'affectedLearners',learners);
END $$;
REVOKE ALL ON FUNCTION public.academy_review_question(uuid,text,text,text,text,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.academy_review_question(uuid,text,text,text,text,text,boolean) TO service_role;
GRANT INSERT ON TABLE public.academy_reward_corrections TO service_role;

CREATE INDEX academy_reward_obligations ON public.academy_reward_accounts(last_reconciled_at NULLS FIRST,user_id)
 WHERE last_reconciled_at IS NULL OR entitlement>reconciled_credit+historical_hold OR settlement_error IS NOT NULL;
CREATE FUNCTION public.academy_retry_earned_rewards() RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE learner record; processed integer := 0; hold_scores boolean;
BEGIN
 PERFORM pg_advisory_xact_lock_shared(1706196823,1);
 SELECT defer_score_bonuses INTO hold_scores FROM public.academy_reward_program WHERE enabled;
 IF NOT EXISTS (SELECT FROM public.academy_reward_program WHERE enabled) THEN RETURN 0; END IF;
 FOR learner IN SELECT user_id FROM public.academy_reward_accounts
   WHERE last_reconciled_at IS NULL OR (NOT hold_scores AND deferred_score_credit>0)
    OR ((entitlement>reconciled_credit+historical_hold+deferred_score_credit OR settlement_error IS NOT NULL) AND last_reconciled_at < now()-interval '5 minutes')
   ORDER BY last_reconciled_at NULLS FIRST,user_id LIMIT 50
 LOOP
   IF NOT pg_try_advisory_xact_lock(1799876946,hashtext(learner.user_id::text)) THEN CONTINUE; END IF;
   BEGIN
     PERFORM public.academy_settle_lifetime(learner.user_id);
     processed := processed+1;
   EXCEPTION WHEN OTHERS THEN
     -- Keep the outstanding obligation eligible after the backoff. One faulty
     -- wallet must not roll back successful credits for unrelated learners.
     UPDATE public.academy_reward_accounts SET last_reconciled_at=now(),settlement_error=SQLSTATE WHERE user_id=learner.user_id;
     RAISE WARNING 'Academy wallet settlement deferred for %: %',learner.user_id, SQLSTATE;
   END;
 END LOOP;
 RETURN processed;
END $$;
REVOKE ALL ON FUNCTION public.academy_reward_complete(jsonb,jsonb,integer),public.academy_record_first_accepted(),
 public.academy_has_protected_study(uuid),public.academy_reward_enrollment(uuid,text),public.academy_reward_snapshot(uuid),
 public.academy_settle_lifetime(uuid),public.academy_rewards_dirty(),public.academy_retry_earned_rewards()
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.academy_reward_complete(jsonb,jsonb,integer),public.academy_record_first_accepted(),
 public.academy_has_protected_study(uuid),public.academy_reward_enrollment(uuid,text),public.academy_reward_snapshot(uuid),
 public.academy_settle_lifetime(uuid),public.academy_rewards_dirty(),public.academy_retry_earned_rewards()
 TO service_role;

-- periodic-work: Earned Academy installments become payable as each learner's shared daily Diamond capacity renews, including while the learner is offline.
SELECT cron.schedule('academy-settle-earned-diamonds','*/5 * * * *','select public.academy_retry_earned_rewards()');
COMMIT;
