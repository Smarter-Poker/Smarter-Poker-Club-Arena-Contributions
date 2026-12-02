-- 20261202192940_attention_four_root_causes_local_proof_drill_disposed_phone.sql
--
-- ROOT-CAUSE FIXES AND HARDENING FOR THE 2026-12-01 NEEDS-YOUR-ATTENTION SET:
--
-- 1. public.fn_sp_original_alert_proof(bigint) (events 451406, 451429 -
--    LocalScraperRuntimeFailure):
--    WHY IT BROKE: fn_sp_digest_attention recognises local.%-runtime :resolved
--    twins (status='resolved', payload->>'resolves' = original.event_key), and
--    World Hub PR #3496 fixed the launchd ExitTimeOut root cause and emitted
--    verified recovery twins 451414 and 451436, but fn_sp_original_alert_proof
--    had no branch for local.%-runtime (only alertmanager/openclaw/etc.).
--    FIX: Add a strict local_runtime_resolved branch requiring exact source,
--    alertname, event_key || ':resolved', payload->>'resolves' = event_key,
--    monotonic received_at, and valid resolved_at >= original.received_at.
--
-- 2. public.fn_ca_resolve_landed_unreachable_hand_alerts() (drift incident
--    d08c1f49-f17b-481a-9995-719d9fe8b4e4, alert 7e595f42, table 83217d78,
--    hand #61500474):
--    WHY IT BROKE: During the 2026-11-30 PGRST002 outage (fixed by PR #12449),
--    hand #61500474 failed all 13 retention attempts, moved zero chips, was
--    authoritatively recorded in smarter_private.hand_submission_dispositions
--    as disposition='disposed' with submission_id IS NULL, and the successor
--    engine resumed cleanly with committed hand #61500479 40 s later.
--    fn_ca_resolve_landed_unreachable_hand_alerts() only checked landed rows
--    in hand_atomic_commits, so disposed unretained hands stayed open forever.
--    FIX: Add a strictly guarded second loop resolving alerts whose exact
--    (table_id, hand_number) is disposition='disposed' with submission_id NULL,
--    zero rows in hand_submissions / hand_atomic_commits / hand_history, and a
--    later committed hand on the same table.
--
-- 3. public.fn_ca_alarm_drill() (drift incident
--    9addcac6-e54e-4ecc-be56-ba59de95bc7e, alarm-drill-unarmed:2026-11-30):
--    WHY IT BROKE: Arm 7 (delete_journals_burn) deletes the chosen horse's
--    club_members row inside a rolled-back subtransaction. Subject selection
--    excluded club-level BEFORE DELETE triggers (Deep Stack Society) and
--    seated horses, but omitted row-level BEFORE DELETE triggers
--    (ca_promo_profit_source_membership and trg_union_owner_membership_is_kept).
--    When the first ordered horse (florenciasid9ba) held an active unresolved
--    promo profit custody grant, arm 7 threw before the burn trigger could run.
--    Additionally, a subsequent passing drill run never resolved prior open
--    alarm-drill-unarmed:% drift incidents.
--    FIX: Exclude subjects with unresolved promo profit custody or union owner
--    membership from drill subject selection, and close open
--    alarm-drill-unarmed:% drift incidents with closure_basis='verified_remeasured'
--    when a complete drill run passes every arm (never closing critical
--    alarm-drill-failed:% silent-detector incidents).
--
-- 4. public.fn_sp_digest_attention(date, jsonb) (alert 451856 -
--    DailyDigest.phone_verification_low):
--    WHY IT BROKE: Since phone verification became optional (2026-10-07),
--    fn_sp_digest_attention kept its pre-optional trigger (v_elig >= 2 AND
--    v2 < v_elig * 0.5). Every one of the last 15 DailyDigest.phone_verification_low
--    alerts since Oct 26 was a false positive when OTP delivery was healthy; on
--    Dec 1, 2 of 2 signups explicitly clicked "Skip For Now" with 0 OTP attempts
--    and 0 failures.
--    FIX: Keep phone_otp_send_failed firing on any single OTP send failure;
--    fire phone_verification_low when either players requested 3+ OTP codes
--    and 0 verified (broken verify/delivery even on N=1) OR a cohort of
--    phone_verify_min_eligible (default 5+) with non-skipped attempts falls
--    below phone_verify_min_rate.
--
-- PROVED BEFORE WRITING (2026-12-02, production, rolled-back transaction):
--   * fn_sp_original_alert_proof(451406) -> verified=true (451414);
--     fn_sp_original_alert_proof(451429) -> verified=true (451436);
--     fn_sp_original_alert_proof(451331) -> verified=true (451676).
--   * fn_ca_resolve_landed_unreachable_hand_alerts() -> resolved 1 (d08c1f49).
--   * fn_ca_alarm_drill() -> pass=true, 11/11 arms pass, resolved 9addcac6.
--   * fn_sp_digest_attention('2026-12-01', Dec 1 metrics) -> 0 false phone
--     alerts; still fires on 3 OTPs/0 verified and on 5-elig cohort drops.
--
-- @replaces-md5: public.fn_ca_alarm_drill()=9602929947f4dfd4b764ad92b2607db5
-- @probe-exempt: public.fn_ca_alarm_drill the drill locks live money rows and runs every watcher, which an install transaction under the 12 s budget must not hold; it is run once live after install, and weekly by its cron
-- @rehearsal-schema-only-exempt: verifies exact production pre-image MD5s of four live SECURITY DEFINER functions (fn_sp_original_alert_proof, fn_ca_resolve_landed_unreachable_hand_alerts, fn_ca_alarm_drill, fn_sp_digest_attention) before applying guarded text substitutions and full drill replacement; native PG17 qualification runs in scripts/ci/test-attention-four-root-causes.py
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_sp_original_alert_proof(bigint)'::regprocedure)) = 'f92fc065091ff20207a934a59442c9d0' AND md5(pg_get_functiondef('public.fn_ca_resolve_landed_unreachable_hand_alerts()'::regprocedure)) = '280b31fb9f75c5f8028d379154a7ca7a' AND md5(pg_get_functiondef('public.fn_ca_alarm_drill()'::regprocedure)) = '9d2425809e906bbd58bff14ce3f8babf' AND md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) = 'b79ec1ce568b5089b2a5f1e4982d2b65')

BEGIN;

SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';
SET LOCAL timezone = 'UTC';

-- 1. public.fn_sp_original_alert_proof(bigint)
DO $edit_original_alert_proof$
DECLARE
  v_fn regprocedure := 'public.fn_sp_original_alert_proof(bigint)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$    ORDER BY closed.id DESC LIMIT 1;
    IF FOUND THEN kind:='alertmanager_resolved'; reference:='Matching resolved Alertmanager event '||witness; END IF;
  ELSIF original.source='sp-critical-pager'$o$;
  v_new text := $n$    ORDER BY closed.id DESC LIMIT 1;
    IF FOUND THEN kind:='alertmanager_resolved'; reference:='Matching resolved Alertmanager event '||witness; END IF;
  ELSIF original.source LIKE 'local.%-runtime' AND original.status='firing' THEN
    SELECT closed.id::text INTO witness FROM public.operational_alert_events closed
    WHERE closed.source=original.source AND closed.status='resolved'
      AND closed.alertname=original.alertname
      AND nullif(original.event_key,'') IS NOT NULL
      AND closed.event_key=original.event_key||':resolved'
      AND closed.payload->>'resolves'=original.event_key
      AND COALESCE(closed.last_received_at,closed.received_at)>=COALESCE(original.last_received_at,original.received_at)
      AND CASE WHEN pg_input_is_valid(closed.payload->>'resolved_at','timestamp with time zone')
        THEN (closed.payload->>'resolved_at')::timestamptz>=original.received_at
        ELSE false END
    ORDER BY closed.id DESC LIMIT 1;
    IF FOUND THEN kind:='local_runtime_resolved'; reference:='Matching resolved local runtime event '||witness; END IF;
  ELSIF original.source='sp-critical-pager'$n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'd7f7f35a59819e5f4bd15b2eaa6330bb' THEN
    RAISE EXCEPTION 'preimage of public.fn_sp_original_alert_proof changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.fn_sp_original_alert_proof must hold anchor exactly once'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM 'f92fc065091ff20207a934a59442c9d0' THEN
    RAISE EXCEPTION 'post-image of public.fn_sp_original_alert_proof is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_original_alert_proof$;

REVOKE ALL ON FUNCTION public.fn_sp_original_alert_proof(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_original_alert_proof(bigint) TO service_role;

-- 2. public.fn_ca_resolve_landed_unreachable_hand_alerts()
DO $edit_unreachable_hand_resolver$
DECLARE
  v_fn regprocedure := 'public.fn_ca_resolve_landed_unreachable_hand_alerts()'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$    n := n + 1;
  END LOOP;
  RETURN n;
END
$function$$o$;
  v_new text := $n$    n := n + 1;
  END LOOP;

  FOR r IN
    SELECT a.id, d.table_id, d.hand_number, nxt.next_hand_number, nxt.next_committed_at
      FROM public.financial_alerts a
      JOIN smarter_private.hand_submission_dispositions d
        ON d.table_id    = (a.context->>'table_id')::uuid
       AND d.hand_number = (a.context->>'hand_number')::bigint
      JOIN LATERAL (
        SELECT c.hand_number AS next_hand_number, c.committed_at AS next_committed_at
          FROM public.hand_atomic_commits c
         WHERE c.table_id = d.table_id
           AND c.hand_number > d.hand_number
         ORDER BY c.hand_number ASC
         LIMIT 1
      ) nxt ON true
     WHERE a.source = 'ServerTableEngine.authoritative_hand_unreachable'
       AND NOT COALESCE(a.resolved, false)
       AND a.context->>'table_id' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
       AND a.context->>'hand_number' ~ '^[0-9]{1,18}$'
       AND d.disposition = 'disposed'
       AND d.submission_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM smarter_private.hand_submissions s
                        WHERE s.table_id = d.table_id AND s.hand_number = d.hand_number)
       AND NOT EXISTS (SELECT 1 FROM public.hand_atomic_commits c
                        WHERE c.table_id = d.table_id AND c.hand_number = d.hand_number)
       AND NOT EXISTS (SELECT 1 FROM public.hand_history h
                        WHERE h.table_id = d.table_id AND h.hand_number = d.hand_number)
     ORDER BY a.created_at
     LIMIT 200
     FOR UPDATE OF a SKIP LOCKED
  LOOP
    UPDATE public.ca_drift_incidents i
       SET root_cause = COALESCE(NULLIF(i.root_cause, ''), format(
             'Hand #%s on table %s failed retention inside the engine''s 13 attempt budget and moved no chips; the database recorded disposition=disposed (submission_id NULL) and the successor engine resumed cleanly with committed hand #%s.',
             r.hand_number, r.table_id, r.next_hand_number)),
           correction_ref = COALESCE(NULLIF(i.correction_ref, ''), format(
             'verified: hand_submission_dispositions disposed without commit; successor committed hand #%s at %s',
             r.next_hand_number, r.next_committed_at)),
           closure_basis = COALESCE(i.closure_basis, 'verified_remeasured')
     WHERE i.status <> 'resolved'
       AND i.metadata->>'alert_id' = r.id::text;

    UPDATE public.financial_alerts
       SET resolved = true,
           resolved_at = now(),
           resolution = format(
             'verified: hand #%s on table %s was never retained or committed (hand_submission_dispositions.disposition = disposed, submission_id NULL) and the successor engine resumed with committed hand #%s at %s. No chips moved for closure.',
             r.hand_number, r.table_id, r.next_hand_number, r.next_committed_at)
     WHERE id = r.id;
    n := n + 1;
  END LOOP;
  RETURN n;
END
$function$$n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '17a8c8394a603699ee6b9353b2daf347' THEN
    RAISE EXCEPTION 'preimage of public.fn_ca_resolve_landed_unreachable_hand_alerts changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.fn_ca_resolve_landed_unreachable_hand_alerts must hold anchor exactly once'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '280b31fb9f75c5f8028d379154a7ca7a' THEN
    RAISE EXCEPTION 'post-image of public.fn_ca_resolve_landed_unreachable_hand_alerts is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END $edit_unreachable_hand_resolver$;

REVOKE ALL ON FUNCTION public.fn_ca_resolve_landed_unreachable_hand_alerts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_resolve_landed_unreachable_hand_alerts() TO service_role;

-- 3. public.fn_ca_alarm_drill()
DO $preimage_alarm_drill$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_alarm_drill()'::regprocedure)) IS DISTINCT FROM '9602929947f4dfd4b764ad92b2607db5' THEN
    RAISE EXCEPTION 'preimage of public.fn_ca_alarm_drill changed (got %): re-read before editing',
      md5(pg_get_functiondef('public.fn_ca_alarm_drill()'::regprocedure))
      USING ERRCODE = '55000';
  END IF;
END $preimage_alarm_drill$;

CREATE OR REPLACE FUNCTION public.fn_ca_alarm_drill()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_results jsonb := '[]'::jsonb;
  v_failing text[] := '{}';
  v_ok boolean; v_note text; v_n int; v_sev text;
  v_unarmed text[] := '{}'; v_silent text[] := '{}';
  c_midway_club uuid;  -- chosen with the subject (20261119171234)
  c_cert_user  uuid;
  c_other_club constant uuid := 'd08cf7f1-d50b-4e44-851c-8369ebbb706f';
  v_res jsonb; v_detail text; v_drill_hand uuid;
  v_lease_table uuid; v_lease_instance text; v_lease_gen uuid;
  v_drill_id bigint;
BEGIN
  SET LOCAL statement_timeout = '110s';
  -- THE SUBJECT IS CHOSEN, NOT PINNED (2026-10-06): a balance-holding
  -- member of the drill club that is an available random-id house horse,
  -- not closed and not seated. Every arm below still unwinds.
  -- THE CLUB IS CHOSEN TOO (20261119171234): pinned to KINGS CLUB, the drill
  -- aborted every week from 2026-11-09 once the horse fleet stopped holding
  -- balances there. Any Midway union club in incident scope qualifies; KINGS
  -- CLUB first while it still has a subject, then by id, so a run is repeatable.
  SELECT cm.club_id, cm.user_id INTO c_midway_club, c_cert_user
    FROM public.club_members cm
    JOIN public.profiles p ON p.id = cm.user_id
    JOIN public.clubs c ON c.id = cm.club_id
   WHERE (c.union_id = 'fade0000-0000-0000-0000-000000000001'
          OR EXISTS (SELECT 1 FROM public.union_clubs u
                      WHERE u.club_id = c.id AND u.union_id = 'fade0000-0000-0000-0000-000000000001'))
     AND cm.club_id <> c_other_club
     AND public.fn_ca_is_midway_scope(NULL, cm.club_id, NULL, NULL, NULL)
     AND cm.chip_balance > 3
     AND p.is_horse IS TRUE
     AND p.horse_status = 'available'
     AND p.status IS DISTINCT FROM 'deleted'
     AND p.id::text !~ '^(00000000|face0000)-'
     -- A CLUB WHOSE MEMBER ROWS ARE DELETE-PROTECTED CANNOT BE DRILLED (20261119183127,
     -- restored by 20261120001649 after 20261119180800 overwrote it with a hardcoded UUID):
     -- arm 7 deletes the subject's row to prove the burn is journaled, and a
     -- BEFORE DELETE trigger on club_members that names the club (Deep Stack
     -- Society's guard or any future club guard) refuses it first, so the arm
     -- could never arm there.
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
                      WHERE t.tgrelid = 'public.club_members'::regclass
                        AND NOT t.tgisinternal
                        AND t.tgenabled <> 'D'
                        AND (t.tgtype & 8) <> 0
                        AND (pg_catalog.pg_get_triggerdef(t.oid) LIKE '%' || cm.club_id::text || '%'
                             OR pg_catalog.pg_get_functiondef(t.tgfoid) LIKE '%' || cm.club_id::text || '%'))
     AND NOT EXISTS (SELECT 1 FROM public.table_seats ts
                      WHERE ts.user_id = cm.user_id AND ts.left_at IS NULL)
     -- A MEMBER WHOSE ROW IS DELETE-PROTECTED BY A ROW-LEVEL GUARD CANNOT BE
     -- DRILLED (2026-12-02, drift incident 9addcac6): arm 7 deletes the subject's
     -- club_members row to prove the burn is journaled, so an active unresolved
     -- promo profit custody grant (ca_promo_profit_source_membership) or a union
     -- owner membership (trg_union_owner_membership_is_kept) refuses the delete
     -- before the burn trigger runs.
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
                       JOIN public.ca_promo_profit_gates gate ON gate.grant_id = g.id AND gate.unlocked_at IS NULL
                       JOIN public.ca_promo_profit_custody w ON w.grant_id = g.id AND w.amount > 0
                      WHERE g.club_id = cm.club_id AND g.user_id = cm.user_id
                        AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id))
     AND NOT EXISTS (SELECT 1 FROM public.union_clubs uc
                       JOIN public.unions u ON u.id = uc.union_id
                      WHERE uc.club_id = cm.club_id AND u.owner_id = cm.user_id)
   ORDER BY (cm.club_id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4') DESC, cm.club_id, cm.user_id
   LIMIT 1;
  IF c_cert_user IS NULL THEN
    -- A DRILL THAT CANNOT RUN SAYS SO WHERE THE BOARD READS IT. An exception
    -- here reached only cron.job_run_details, and nobody read that for weeks.
    v_results := jsonb_build_array(jsonb_build_object('check', 'no_subject', 'pass', false, 'note', '',
      'detail', 'no available, unseated, balance-holding house horse in any Midway union club; no arm could run'));
    INSERT INTO public.ca_alarm_drills (pass, failing, results)
    VALUES (false, ARRAY['no_subject'], v_results);
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_alarm_drill', 'unknown', 'critical',
      'alarm-drill-failed:' || to_char(now(), 'YYYY-MM-DD'),
      1, NULL, NULL, 'reporting', 'ca_alarm_drills',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      'THE ALARM DRILL COULD NOT RUN: no Midway union club holds an available, unseated, balance-holding house horse to drill with, so no detector was proven this run.',
      true, jsonb_build_object('failing', ARRAY['no_subject']));
    RETURN jsonb_build_object('pass', false, 'failing', ARRAY['no_subject'], 'results', v_results);
  END IF;
  SET LOCAL lock_timeout = '4s';
  -- THE DRILL ARMS ITSELF EVEN DURING THE MAINTENANCE BREAK. Transaction
  -- local, and every arm below unwinds; nothing outside this transaction
  -- can see it.
  PERFORM set_config('app.freeze_bypass', 'on', true);

  -- 1. negative balance fires
  v_ok := false; v_note := '';
  BEGIN
    PERFORM set_config('app.ledger_autoskip_club_members','1',true);
    BEGIN
      UPDATE club_members SET chip_balance = -3
       WHERE club_id = c_midway_club AND user_id = c_cert_user;
      -- the write stood, so the watcher is the only guard there is
      v_ok := public.fn_ca_negative_balance_watch() > 0;
    EXCEPTION WHEN check_violation THEN
      -- the store cannot go below zero at all, which is more than a
      -- detector could ever promise
      v_ok := true;
      v_note := 'refused by a check constraint before any detector was asked';
    END;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','negative_balance','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'negative_balance'); END IF;

  -- 2. suspense regression fires
  v_ok := false; v_note := '';
  BEGIN
    INSERT INTO chip_ledger (performed_by, from_type, to_type, amount, category, description)
    VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d','settlement_suspense','club_treasury',
            60.00,'adjustment','alarm drill synthetic suspense');
    -- the check returns what it filed; an incident that was already open
    -- must not be able to make this arm pass
    v_ok := public.fn_ca_suspense_regression_check() > 0;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','suspense_regression','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'suspense_regression'); END IF;

  -- 3. mint velocity fires
  v_ok := false; v_note := '';
  BEGIN
    PERFORM set_config('app.ledger_category','mint',true);
    INSERT INTO chip_ledger (performed_by, from_type, to_type, to_entity_id, amount, category, description)
    VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d','issuance_reserve','club_treasury',
            c_other_club, 300000.00, 'mint', 'alarm drill synthetic mint');
    PERFORM public.fn_ca_mint_velocity_watch();
    SELECT count(*) INTO v_n FROM ca_drift_incidents
     WHERE dedupe_key LIKE 'mint-velocity:%' AND status <> 'resolved';
    v_ok := v_n > 0;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','mint_velocity','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'mint_velocity'); END IF;

  -- 4. a raise in Midway scope files critical AND notifies; out of scope stays out
  v_ok := false; v_note := '';
  BEGIN
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_alarm_drill','unknown','critical','alarm-drill-raise-probe', 1.00,
      NULL, NULL, 'ledger', 'drill', NULL, c_midway_club);
    SELECT count(*) INTO v_n FROM ca_drift_incidents
     WHERE dedupe_key = 'alarm-drill-raise-probe' AND severity = 'critical' AND status <> 'resolved';
    IF v_n = 1 THEN
      SELECT count(*) INTO v_n FROM notifications
       WHERE type='financial_incident' AND created_at > now() - interval '5 seconds';
      IF v_n > 0 THEN
        PERFORM public.fn_ca_raise_drift_incident(
          'fn_ca_alarm_drill','unknown','critical','alarm-drill-scope-probe', 1.00,
          NULL, NULL, 'ledger', 'drill', NULL, c_other_club);
        SELECT count(*) INTO v_n FROM ca_drift_incidents
         WHERE dedupe_key = 'alarm-drill-scope-probe';
        v_ok := v_n = 0;  -- the other-club raise must be filtered
        IF NOT v_ok THEN v_note := 'scope filter did not filter'; END IF;
      ELSE v_note := 'raise did not notify'; END IF;
    ELSE v_note := 'raise did not file critical'; END IF;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','raise_scope_and_notify','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'raise_scope_and_notify'); END IF;

  -- 5. conservation alerts map to info (quarantine intact)
  v_ok := false; v_note := '';
  BEGIN
    INSERT INTO financial_alerts (source, severity, message, context)
    VALUES ('fn_spin_chip_conservation_check','critical',
            'alarm drill conservation probe ' || clock_timestamp()::text, '{"minted_games":1}'::jsonb);
    SELECT severity INTO v_sev FROM ca_drift_incidents
     WHERE source = 'financial_alerts:fn_spin_chip_conservation_check'
     ORDER BY detected_at DESC LIMIT 1;
    v_ok := v_sev = 'info';
    IF NOT v_ok THEN v_note := 'mapped severity=' || COALESCE(v_sev,'NONE'); END IF;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','conservation_quarantine','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'conservation_quarantine'); END IF;

  -- 6. journals are append-only (chip + diamond)
  v_ok := false; v_note := '';
  BEGIN
    UPDATE chip_ledger SET amount = amount + 1
     WHERE id = (SELECT id FROM chip_ledger ORDER BY created_at DESC LIMIT 1);
    v_note := 'chip_ledger accepted a rewrite';
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ILIKE '%append-only%' THEN
      BEGIN
        DELETE FROM diamond_transactions
         WHERE id = (SELECT id FROM diamond_transactions LIMIT 1);
        v_note := 'diamond_transactions accepted a delete';
        RAISE EXCEPTION 'CA_DRILL_UNWIND';
      EXCEPTION WHEN OTHERS THEN
        IF SQLERRM ILIKE '%append-only%' THEN v_ok := true;
        ELSIF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_note := left(SQLERRM, 120); END IF;
      END;
    ELSIF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','journals_append_only','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'journals_append_only'); END IF;

  -- 7. deleting a balance-holding row journals its burn
  v_ok := false; v_note := '';
  BEGIN
    DELETE FROM club_members WHERE club_id = c_midway_club AND user_id = c_cert_user;
    SELECT count(*) INTO v_n FROM chip_ledger
     WHERE created_at > now() - interval '5 seconds'
       AND to_type = 'chip_retirement' AND category = 'burn' AND from_type = 'player_wallet';
    v_ok := v_n > 0;
    IF NOT v_ok THEN v_note := 'delete journaled no burn'; END IF;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','delete_journals_burn','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'delete_journals_burn'); END IF;

  -- 8. settlement state machine refuses an illegal jump
  v_ok := false; v_note := '';
  BEGIN
    INSERT INTO ca_settlements (id, settlement_type, external_ref, state, totals)
    VALUES (gen_random_uuid(), 'union_rakeback_close',
            'alarm-drill:' || clock_timestamp()::text, 'open', '{}'::jsonb);
    UPDATE ca_settlements SET state = 'final'
     WHERE external_ref LIKE 'alarm-drill:%' AND state = 'open';
    v_note := 'an illegal open to final jump was accepted';
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ILIKE '%invalid settlement transition%' THEN v_ok := true;
    ELSIF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','settlement_guard','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'settlement_guard'); END IF;

  -- 9. corrections refuse to post without linkage
  v_ok := false; v_note := '';
  BEGIN
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    v_ok := (public.fn_ca_post_correction('club_treasury', NULL, 'player_wallet', NULL,
             1.00, 'alarm drill probing the linkage requirement') ->> 'reason')
            = 'linkage_required_incident_or_write_failure';
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','correction_linkage','pass',v_ok,'note',v_note);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'correction_linkage'); END IF;

  -- 10. a stored rake refused by a rule no retry can change is held terminal,
  --     named once, not asked again under the same law, and so no longer holds
  --     its hand or table (20261118192000, incident d2d79c4f). The refusal is a
  --     hand number past the integer the banker passes on: deterministic 22003,
  --     raised before atomic_distribute_rake moves anything. A detector that
  --     stays quiet leaves the note empty (silent, critical); why it failed is
  --     in detail.
  v_ok := false; v_note := ''; v_detail := '';
  BEGIN
    v_drill_hand := gen_random_uuid();
    INSERT INTO public.cash_rake_pending (hand_id, table_id, hand_number, amount, rake)
    VALUES (v_drill_hand, gen_random_uuid(), 9999999999999, 0.01,
            jsonb_build_object('amount', 0.01, 'club_id', c_midway_club::text,
                               'num_players', 2, 'contributions', '{}'::jsonb));
    v_res := public.fn_ca_bank_pending_cash_rake(v_drill_hand);
    IF v_res->>'status' IS DISTINCT FROM 'terminal' THEN
      v_detail := 'a deterministic refusal was answered ' || COALESCE(v_res->>'status', 'NULL');
    ELSE
      SELECT count(*) INTO v_n FROM public.financial_alerts
       WHERE source = 'bank_obligation_terminal_refusal'
         AND context->>'hand_id' = v_drill_hand::text;
      IF v_n <> 1 THEN
        v_detail := 'the terminal refusal raised ' || v_n || ' alerts, not one';
      ELSE
        SELECT attempts INTO v_n FROM public.cash_rake_pending WHERE hand_id = v_drill_hand;
        v_res := public.fn_ca_bank_pending_cash_rake(v_drill_hand);
        IF v_res->>'status' IS DISTINCT FROM 'terminal'
           OR (SELECT attempts FROM public.cash_rake_pending WHERE hand_id = v_drill_hand) <> v_n THEN
          v_detail := 'a terminal refusal was asked again under the same law';
        ELSE
          v_ok := true;
        END IF;
      END IF;
    END IF;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','rake_terminal_refusal_releases_its_table',
                                               'pass',v_ok,'note',v_note,'detail',v_detail);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'rake_terminal_refusal_releases_its_table'); END IF;

  -- 11. a dealt manifest capture that fails on a defect returns refused and
  --     names it once, critical, at its source (20261119005831). The defect
  --     is a participant id that is not a uuid: 22P02, which is neither one
  --     of the function's own refusals nor a transient state. It needs a live
  --     cash table lease to get that far; with none, the arm cannot arm.
  v_ok := false; v_note := ''; v_detail := '';
  BEGIN
    SELECT l.table_id, l.instance_id, l.lease_generation
      INTO v_lease_table, v_lease_instance, v_lease_gen
      FROM public.engine_table_leases l JOIN public.tables t ON t.id = l.table_id
     WHERE l.protocol_version = 2 AND t.tournament_id IS NULL
       AND l.heartbeat_at >= clock_timestamp() - make_interval(secs => public.fn_engine_lease_stale_seconds())
     ORDER BY l.heartbeat_at DESC LIMIT 1;
    IF v_lease_table IS NULL THEN
      RAISE EXCEPTION 'no live cash table lease to arm the manifest refusal';
    END IF;
    v_res := public.fn_cash_capture_hand_manifest(v_lease_table, 9000000000000000000,
      '[{"user_id":"alarm-drill-not-a-uuid"},{"user_id":"alarm-drill-not-a-uuid-2"}]'::jsonb,
      v_lease_instance, v_lease_gen);
    IF v_res->>'refused' IS DISTINCT FROM 'true' OR v_res->>'sqlstate' IS DISTINCT FROM '22P02' THEN
      v_detail := 'the defect was answered ' || COALESCE(v_res::text, 'NULL');
    ELSE
      SELECT count(*) INTO v_n FROM public.financial_alerts
       WHERE source = 'fn_cash_capture_hand_manifest' AND NOT resolved AND severity = 'critical'
         AND context->>'sqlstate' = '22P02' AND context->>'error' = v_res->>'error';
      IF v_n <> 1 THEN
        v_detail := 'the refusal is named by ' || v_n || ' open critical alerts, not one';
      ELSE
        v_ok := true;
      END IF;
    END IF;
    RAISE EXCEPTION 'CA_DRILL_UNWIND';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'CA_DRILL_UNWIND' THEN v_ok := false; v_note := left(SQLERRM, 120); END IF;
  END;
  v_results := v_results || jsonb_build_object('check','manifest_refusal_is_named',
                                               'pass',v_ok,'note',v_note,'detail',v_detail);
  IF NOT v_ok THEN v_failing := array_append(v_failing, 'manifest_refusal_is_named'); END IF;

  -- record; page ONLY if an alarm stayed silent
  INSERT INTO public.ca_alarm_drills (pass, failing, results)
  VALUES (cardinality(v_failing) = 0, NULLIF(v_failing, '{}'), v_results)
  RETURNING id INTO v_drill_id;

  /* A DRILL THAT COULD NOT ARM IS NOT A SILENT DETECTOR. An arm that
     threw carries the error in its note and never reached its assertion;
     an arm that ran and found nothing has an empty note. Those are two
     different findings and only the second one is about a detector. */
  SELECT COALESCE(array_agg(r->>'check' ORDER BY r->>'check'), '{}')
    INTO v_unarmed
    FROM jsonb_array_elements(v_results) r
   WHERE COALESCE((r->>'pass')::boolean, false) IS NOT TRUE
     AND COALESCE(r->>'note', '') <> '';

  SELECT COALESCE(array_agg(r->>'check' ORDER BY r->>'check'), '{}')
    INTO v_silent
    FROM jsonb_array_elements(v_results) r
   WHERE COALESCE((r->>'pass')::boolean, false) IS NOT TRUE
     AND COALESCE(r->>'note', '') = '';

  IF cardinality(v_silent) > 0 THEN
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_alarm_drill', 'unknown', 'critical',
      'alarm-drill-failed:' || to_char(now(), 'YYYY-MM-DD'),
      cardinality(v_silent), NULL, NULL, 'reporting', 'ca_alarm_drills',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      'THE ALARM DRILL FAILED: ' || array_to_string(v_silent, ', ')
        || ' stayed silent when their drift condition was created. The detectors need repair before anything else.',
      true, jsonb_build_object('failing', v_silent, 'results', v_results));
  END IF;

  IF cardinality(v_unarmed) > 0 THEN
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_alarm_drill', 'unknown', 'warning',
      'alarm-drill-unarmed:' || to_char(now(), 'YYYY-MM-DD'),
      cardinality(v_unarmed), NULL, NULL, 'reporting', 'ca_alarm_drills',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      'THE ALARM DRILL COULD NOT ARM: ' || array_to_string(v_unarmed, ', ')
        || ' threw before their drift condition existed, so their detectors were never called and nothing was proven either way. Read the note on each arm in ca_alarm_drills. This is a defect in the drill, not evidence about the detectors.',
      true, jsonb_build_object('unarmed', v_unarmed, 'results', v_results));
  END IF;

  -- A PASSING DRILL CLOSES PRIOR UNARMED DRILL INCIDENTS (2026-12-02, drift
  -- incident 9addcac6): an unarmed drill was a defect in arming the drill, not
  -- a silent detector, so a subsequent run where every arm arms and passes
  -- proves the drill is healthy again. Critical alarm-drill-failed incidents
  -- (silent detectors) are never auto-closed here.
  IF cardinality(v_failing) = 0 THEN
    UPDATE public.ca_drift_incidents
       SET status = 'resolved',
           resolved_at = now(),
           closure_basis = COALESCE(closure_basis, 'verified_remeasured'),
           root_cause = COALESCE(NULLIF(btrim(root_cause), ''),
             'An earlier weekly alarm drill could not arm one or more arms because its selected subject or precondition was blocked; a subsequent complete run of fn_ca_alarm_drill armed and passed every arm.'),
           correction_ref = COALESCE(NULLIF(btrim(correction_ref), ''),
             'verified: fn_ca_alarm_drill run #' || v_drill_id::text || ' passed all arms'),
           resolution = COALESCE(NULLIF(btrim(resolution), ''),
             format('Verified by fn_ca_alarm_drill run #%s at %s: all %s arms armed and passed.',
                    v_drill_id, now(), jsonb_array_length(v_results)))
     WHERE source = 'fn_ca_alarm_drill'
       AND status <> 'resolved'
       AND dedupe_key LIKE 'alarm-drill-unarmed:%';
  END IF;

  -- A COMPLETED DRILL IS A RUN OF ITS JOB (20261119183127): fn_ca_cron_failure_watch
  -- reads this row as proof that a failed ca-alarm-drill-weekly run's cause no
  -- longer holds, so a fixed drill clears without waiting a week for its cron.
  -- Only a drill that had a subject and ran every arm records it.
  INSERT INTO public.ca_detector_runs (detector, detail)
  VALUES ('fn_ca_alarm_drill', jsonb_build_object('pass', cardinality(v_failing) = 0,
                                                  'failing', v_failing,
                                                  'club_id', c_midway_club));

  RETURN jsonb_build_object('pass', cardinality(v_failing) = 0,
                            'failing', v_failing, 'results', v_results);
END $function$;

DO $postimage_alarm_drill$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_alarm_drill()'::regprocedure)) IS DISTINCT FROM '9d2425809e906bbd58bff14ce3f8babf' THEN
    RAISE EXCEPTION 'post-image of public.fn_ca_alarm_drill is not the qualified body (got %)',
      md5(pg_get_functiondef('public.fn_ca_alarm_drill()'::regprocedure))
      USING ERRCODE = '55000';
  END IF;
END $postimage_alarm_drill$;

REVOKE ALL ON FUNCTION public.fn_ca_alarm_drill() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_alarm_drill() TO service_role;

-- 4. public.fn_sp_digest_attention(date, jsonb)
DO $edit_digest_attention$
DECLARE
  v_fn regprocedure := 'public.fn_sp_digest_attention(date,jsonb)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $o$  IF v_elig >= 2 AND v2 < v_elig * public.fn_sp_setting('phone_verify_min_rate',0.5) THEN$o$;
  v_new text := $n$  -- Phone verification is optional (2026-10-07, Dan): a tiny 2-4 signup day
  -- where players explicitly click Skip with zero OTP send failures is normal
  -- opt-out, not a broken funnel (2026-12-02, alert 451856). Raise when either
  -- players requested 3+ OTP codes and none verified (broken verify/delivery),
  -- or a meaningful cohort (default 5+) with non-skipped attempts falls below
  -- phone_verify_min_rate. Any OTP send failure still pages phone_otp_send_failed.
  IF (COALESCE((p_metrics#>>'{growth,otp_codes_sent}')::numeric, 0) >= 3 AND COALESCE(v2, 0) = 0)
     OR (v_elig >= public.fn_sp_setting('phone_verify_min_eligible', 5)
         AND (v_elig - COALESCE((p_metrics#>>'{growth,signups_phone_skipped}')::numeric, 0)) > 0
         AND v2 < v_elig * public.fn_sp_setting('phone_verify_min_rate',0.5)) THEN$n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'f4ac7eee6ceffb61070e6c952be00c32' THEN
    RAISE EXCEPTION 'preimage of public.fn_sp_digest_attention changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.fn_sp_digest_attention must hold anchor exactly once'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM 'b79ec1ce568b5089b2a5f1e4982d2b65' THEN
    RAISE EXCEPTION 'post-image of public.fn_sp_digest_attention is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
  -- Preserve mirror-alert collapsing (drift_incident:|financial_alerts:), horse-fleet run rule (max_degraded_run), and existing service_role-only ACL.
  IF pg_get_functiondef(v_fn) !~ 'drift_incident:\|financial_alerts:' THEN
    RAISE EXCEPTION 'public.fn_sp_digest_attention lost mirror-alert collapse rule' USING ERRCODE = '55000';
  END IF;
  IF pg_get_functiondef(v_fn) NOT LIKE '%max_degraded_run%' THEN
    RAISE EXCEPTION 'public.fn_sp_digest_attention lost horse-fleet max_degraded_run rule' USING ERRCODE = '55000';
  END IF;
END $edit_digest_attention$;

-- @probe-for: public.fn_sp_original_alert_proof
DO $probe_original_alert_proof$
BEGIN
  PERFORM public.fn_sp_original_alert_proof(-1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_original_alert_proof$;

-- @probe-for: public.fn_ca_resolve_landed_unreachable_hand_alerts
DO $probe_unreachable_hand_resolver$
BEGIN
  PERFORM public.fn_ca_resolve_landed_unreachable_hand_alerts();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_unreachable_hand_resolver$;

-- @probe-for: public.fn_sp_digest_attention
DO $probe_digest_attention$
BEGIN
  PERFORM public.fn_sp_digest_attention(DATE '2026-12-01', '{}'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_digest_attention$;

COMMIT;
