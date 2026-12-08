-- Two accepted objectives earn the dated seal even when the wallet is temporarily unavailable.
-- Only an independently adjudicated Staff Desk correction can fund a closed date.
-- @replaces-md5: smarter_private.daily_v1_settle_missions(uuid,date,integer)=d4a288b4436db56543384287a33442a4
-- @live-proof: position('Daily Missions issuer unavailable' in pg_get_functiondef('smarter_private.daily_v1_settle_missions(uuid,date,integer)'::regprocedure)) > 0
-- @live-proof: EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.ca_diamond_adjustment_receipts'::regclass AND tgname='daily_missions_record_staff_correction' AND tgenabled='O')
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $pin$
BEGIN
 IF md5(pg_get_functiondef('public.fn_ca_diamond_adjustment_settle(uuid)'::regprocedure)) <> '909dd285ffdb39ea90ab00bb2302642d' THEN
  RAISE EXCEPTION 'Review Staff Desk source, approval and atomic receipt rules before attaching recovery';
 END IF;
 IF md5(pg_get_functiondef('smarter_private.daily_v1_settle_missions(uuid,date,integer)'::regprocedure)) <> 'd4a288b4436db56543384287a33442a4' THEN
  RAISE EXCEPTION 'Review the installed mission settlement before replacing it';
 END IF;
END $pin$;

CREATE FUNCTION smarter_private.daily_v1_record_mission_day(u uuid,d date,n integer)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $day$
DECLARE k text; awards text[]:=ARRAY['mission-seal'];
BEGIN
 -- Both callers serialize on the member reward lock. A pre-existing date keeps its ordinal and inventory.
 IF NOT EXISTS (SELECT FROM smarter_private.daily_v1_days WHERE user_id=u AND lane='missions' AND reward_date=d) THEN
  k:=CASE n WHEN 7 THEN 'mission-missionace' WHEN 14 THEN 'mission-analyst' WHEN 21 THEN 'mission-studypack' WHEN 28 THEN 'mission-worksheet' END;
  IF k IS NOT NULL THEN awards:=array_append(awards,k); END IF;
  awards:=awards || smarter_private.daily_v1_recognition('missions',n);
  INSERT INTO smarter_private.daily_v1_days(user_id,lane,reward_date,ordinal,items) VALUES(u,'missions',d,n,awards);
  FOREACH k IN ARRAY awards LOOP PERFORM smarter_private.daily_v1_add_item(u,k,d); END LOOP;
 END IF;
END $day$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_record_mission_day(uuid,date,integer) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION smarter_private.daily_v1_settle_missions(u uuid,d date,n integer) RETURNS void LANGUAGE plpgsql VOLATILE
SET search_path='' AS $$
DECLARE verified int; unpaid int; result jsonb; refusal text;
BEGIN
 SELECT count(*), count(*) FILTER (WHERE owner='daily_v1') INTO verified,unpaid FROM smarter_private.daily_v1_answers
 WHERE user_id=u AND reward_date=d;
 IF verified<2 THEN RETURN; END IF;
 PERFORM smarter_private.daily_v1_record_mission_day(u,d,n);
 IF unpaid<2 OR EXISTS(SELECT FROM smarter_private.daily_v1_days WHERE user_id=u AND lane='missions' AND reward_date=d AND diamonds=4) THEN RETURN; END IF;
 IF EXISTS(SELECT FROM smarter_private.daily_v1_days WHERE user_id=u AND lane='missions' AND reward_date BETWEEN d-29 AND d
    HAVING coalesce(sum(diamonds) FILTER(WHERE reward_date>=d-6),0)>=12 OR coalesce(sum(diamonds),0)>=48) THEN
   UPDATE smarter_private.daily_v1_days SET funding_reason='rolling_cap' WHERE user_id=u AND lane='missions' AND reward_date=d; RETURN;
 END IF;
 -- A Partial Platform Allowance Cannot Produce A Partial Award. The Inner Subtransaction Rolls Back All Issuer Writes.
 BEGIN
  BEGIN
   result:=public.award_diamonds_v2(u,'daily_v1_mission','challenge_claim:daily_v1_mission:'||u||':'||d,NULL,
                                   jsonb_build_object('_source','sp_daily_rewards_v1'));
  EXCEPTION WHEN insufficient_privilege OR lock_not_available THEN
   -- All issuer writes roll back together. Keep the two accepted answers and the earned seal.
   RAISE WARNING 'Daily Missions issuer unavailable (%)', SQLSTATE;
   UPDATE smarter_private.daily_v1_days SET funding_reason='issuer_unavailable'
    WHERE user_id=u AND lane='missions' AND reward_date=d;
   RETURN;
  END;
  IF coalesce((result->>'success')::boolean,false) AND (result->>'awarded')::integer=4 THEN
   UPDATE smarter_private.daily_v1_days SET diamonds=4,items=array_append(items,'mission-diamonds'),funding_reason='funded'
   WHERE user_id=u AND lane='missions' AND reward_date=d;
  ELSIF coalesce((result->>'success')::boolean,false) THEN
   RAISE EXCEPTION USING ERRCODE='P0404',MESSAGE='Partial Allowance';
  ELSE
   refusal:=coalesce(result->>'reason','issuer_unavailable');
   UPDATE smarter_private.daily_v1_days SET funding_reason=refusal WHERE user_id=u AND lane='missions' AND reward_date=d;
  END IF;
 EXCEPTION WHEN SQLSTATE 'P0407' THEN
  UPDATE smarter_private.daily_v1_days SET funding_reason='accounting_limit' WHERE user_id=u AND lane='missions' AND reward_date=d;
 WHEN SQLSTATE 'P0404' THEN
  UPDATE smarter_private.daily_v1_days SET funding_reason='insufficient_allowance' WHERE user_id=u AND lane='missions' AND reward_date=d;
 END;
END;
$$;

-- Only a database owner can register independently verified gateway/database evidence.
-- The published migration contains no account identifiers or private incident records.
CREATE TABLE smarter_private.daily_v1_recovery_cases (
 case_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES smarter_private.daily_v1_members(user_id),
 reward_date date NOT NULL,
 first_request_at timestamptz NOT NULL,
 first_failure_at timestamptz NOT NULL UNIQUE,
 evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
 failed_attempts integer NOT NULL CHECK (failed_attempts > 0),
 adjustment_id uuid UNIQUE REFERENCES public.ca_diamond_adjustment_receipts(adjustment_id),
 UNIQUE (user_id,reward_date),
 CHECK ((first_request_at AT TIME ZONE 'America/Chicago')::date = reward_date),
 CHECK (first_failure_at >= first_request_at)
);
ALTER TABLE smarter_private.daily_v1_recovery_cases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.daily_v1_recovery_cases FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION smarter_private.daily_v1_record_staff_correction() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $correction$
DECLARE
 signature text[];
 evidence smarter_private.daily_v1_recovery_cases;
 journal smarter_private.daily_v1_days;
 u uuid := NEW.target_id;
 d date;
 today date := (now() AT TIME ZONE 'America/Chicago')::date;
 n integer;
BEGIN
 signature:=regexp_match(NEW.receipt->>'reason','^Daily Missions recovery ([0-9]{4}-[0-9]{2}-[0-9]{2}) case ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');
 IF signature IS NULL OR NEW.target_kind<>'diamond_wallet' OR NEW.amount<>4 OR u IS NULL
    OR NEW.receipt->>'direction' IS DISTINCT FROM 'credit'
    OR NULLIF(NEW.receipt->>'proposed_by','') IS NULL OR NULLIF(NEW.receipt->>'approved_by','') IS NULL
    OR NEW.receipt->>'proposed_by'=NEW.receipt->>'approved_by' THEN
  RAISE EXCEPTION 'Expected a dated four-diamond mission correction with independent approval and a verified case';
 END IF;
 d:=signature[1]::date;
 IF d>today THEN RAISE EXCEPTION 'Mission corrections cannot fund a future Chicago date'; END IF;
 -- Staff settlement already owns the wallet row. Avoid taking these locks in the reverse order from a member claim.
 IF NOT pg_try_advisory_xact_lock(hashtextextended('sp_daily_reward:'||u::text,0)) THEN
  RAISE EXCEPTION 'Member reward operation in progress; retry settlement' USING ERRCODE='55P03';
 END IF;
 SELECT * INTO evidence FROM smarter_private.daily_v1_recovery_cases c
 WHERE c.case_id=signature[2]::uuid AND c.user_id=u AND c.reward_date=d FOR UPDATE;
 IF NOT FOUND OR evidence.adjustment_id IS NOT NULL THEN RAISE EXCEPTION 'Missing or already settled mission recovery case'; END IF;
 IF NOT EXISTS (SELECT FROM smarter_private.daily_v1_members m WHERE m.user_id=u AND m.starts_on<=d)
    OR NOT EXISTS (SELECT FROM smarter_private.daily_v1_answers a WHERE a.user_id=u AND a.reward_date=d AND a.owner='daily_v1') THEN
  RAISE EXCEPTION 'Missing original board evidence on the earned date';
 END IF;
 SELECT * INTO journal FROM smarter_private.daily_v1_days j WHERE j.user_id=u AND j.lane='missions' AND j.reward_date=d;
 IF journal.diamonds=4 OR (journal.funding_reason IS NOT NULL AND journal.funding_reason<>'issuer_unavailable')
    OR EXISTS (SELECT FROM public.diamond_transactions t WHERE t.user_id=u AND t.amount>0
        AND (t.reference_id='challenge_claim:daily_v1_mission:'||u||':'||d OR
          (t.transaction_type='daily_v1_mission' AND (t.created_at AT TIME ZONE 'America/Chicago')::date=d))) THEN
  RAISE EXCEPTION 'The dated reward already has funding or an issuer policy decision';
 END IF;
 -- Adding four may affect later rolling windows. Check each funded endpoint in the next 29 days and the earned date itself.
 IF EXISTS (
  SELECT FROM (SELECT d AS endpoint UNION SELECT reward_date FROM smarter_private.daily_v1_days
      WHERE user_id=u AND lane='missions' AND diamonds=4 AND reward_date BETWEEN d+1 AND d+29) e
  CROSS JOIN LATERAL (SELECT coalesce(sum(j.diamonds) FILTER(WHERE j.reward_date>=e.endpoint-6),0) AS weekly,
      coalesce(sum(j.diamonds),0) AS monthly FROM smarter_private.daily_v1_days j
      WHERE j.user_id=u AND j.lane='missions' AND j.reward_date BETWEEN e.endpoint-29 AND e.endpoint) used
  WHERE (e.endpoint<=d+6 AND used.weekly+4>12) OR used.monthly+4>48
 ) OR NOT coalesce(smarter_private.daily_v1_wallet_has_room(u,d),false)
   OR EXISTS(SELECT FROM public.ca_payout_freeze f WHERE f.scope='diamond_issuance' AND f.cleared_at IS NULL) THEN
  RAISE EXCEPTION 'Funding limits or an issuance freeze prevent mission correction';
 END IF;
 IF journal.user_id IS NULL THEN
  -- Progress numbers are awarded in settlement order. Preserve all issued milestones and today's partially answered board.
  IF d<today AND EXISTS (SELECT FROM smarter_private.daily_v1_answers a WHERE a.user_id=u AND a.reward_date=today)
    AND NOT EXISTS (SELECT FROM smarter_private.daily_v1_days j WHERE j.user_id=u AND j.lane='missions' AND j.reward_date=today) THEN
   RAISE EXCEPTION 'Finish or close the current board before adding historical progress';
  END IF;
  n:=smarter_private.daily_v1_next_day(u,'missions');
  PERFORM smarter_private.daily_v1_record_mission_day(u,d,n);
 END IF;
 UPDATE smarter_private.daily_v1_days SET diamonds=4, funding_reason='staff_correction', items=array_append(items,'mission-diamonds')
  WHERE user_id=u AND lane='missions' AND reward_date=d;
 UPDATE smarter_private.daily_v1_recovery_cases SET adjustment_id=NEW.adjustment_id WHERE case_id=evidence.case_id;
 RETURN NEW;
END $correction$;
REVOKE ALL ON FUNCTION smarter_private.daily_v1_record_staff_correction() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER daily_missions_record_staff_correction AFTER INSERT ON public.ca_diamond_adjustment_receipts
 FOR EACH ROW WHEN (starts_with(NEW.receipt->>'reason','Daily Missions recovery'))
 EXECUTE FUNCTION smarter_private.daily_v1_record_staff_correction();

-- @probe-for: smarter_private.daily_v1_settle_missions
DO $probe$
BEGIN
 PERFORM smarter_private.daily_v1_settle_missions(NULL,NULL,1);
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
