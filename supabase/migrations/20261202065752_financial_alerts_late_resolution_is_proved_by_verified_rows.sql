-- 20261202065752_financial_alerts_late_resolution_is_proved_by_verified_rows.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A FINANCIAL-ALERTS LATE RESOLUTION IS PROVED BY ITS VERIFIED ALERT ROWS
--
-- Incident 24cc0da7-0ac0-4c95-b501-762ce750f5da (weekly_club_accounting):
--
-- WHY IT STAYED STALE_UNVERIFIED AFTER RESOLVING. All three financial_alerts
-- members (4b92e0cc, 5141619f, 8a5f4ff1) fired on 2026-11-30 04:35-04:40 CST,
-- aged into stale_unverified 24 hours later (2026-12-01 04:41 CST), and then
-- resolved cleanly on verified union_accounting_runs completion receipts at
-- 2026-12-01 10:24:00 CST (fn_resolve_settled_financial_alerts). The controller
-- received all three resolve observations (78734..78736), marked all three
-- alert members resolved, and updated last_resolved_at = 2026-12-01 10:24:00,
-- but never moved the incident out of stale_unverified because
-- smarter_private.reliability_proved_source_resolution(uuid) only allowlisted
-- ('owner-operational-notifications','sp-critical-pager','sp-daily-digest',
-- 'ca-stall-watch','weekly-payout') and omitted 'financial-alerts'.
--
-- THE FIX.
-- 1. Add 'financial-alerts' to smarter_private.reliability_proved_source_resolution(uuid)
--    via a counted text edit pinned by exact pre-image and post-image hashes,
--    preserving all five existing source branches byte-for-byte. A stale
--    financial-alerts incident is proved resolved ONLY when:
--      - every shared outer invariant holds (stale_unverified, resolution_state
--        = 'none', last_resolved_at >= last_firing_received_at, zero non-resolved
--        members in the episode);
--      - a same-episode financial-alerts-updates resolved observation arrived in
--        operational_alert_events after the member's last_firing_received_at; and
--      - EVERY member of the episode maps to a public.financial_alerts row that
--        is resolved = true, resolved_at >= m.last_firing_at, and carries a
--        verified or re-measured resolution text ('verified%' / 're-measured%').
-- 2. Admit already-received proved stale financial-alerts resolutions strictly
--    through smarter_private.reliability_transition(r.id, 'verifying', ...),
--    matching 20261118164804 and 20261124152017.
--
-- PROVED BEFORE WRITING (2026-12-02, production, session-local pg_temp copy,
-- nothing persisted):
--   * pg_temp.reliability_proved_source_resolution matches ONLY 24cc0da7
--     (weekly_club_accounting) across all stale_unverified incidents, and
--     returns false for every unresolved or unverified stale incident.
--
-- @live-proof: (SELECT md5(pg_get_functiondef('smarter_private.reliability_proved_source_resolution(uuid)'::regprocedure)) = '5632e498e4c0bab2a7b55f3d34af3e3e' AND NOT EXISTS (SELECT 1 FROM smarter_private.reliability_incidents i WHERE i.status = 'stale_unverified' AND i.source = 'financial-alerts' AND smarter_private.reliability_proved_source_resolution(i.id)))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';
SET LOCAL timezone = 'UTC';

DO $edit$
DECLARE
  v_fn regprocedure := 'smarter_private.reliability_proved_source_resolution(uuid)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text[] := ARRAY[
$o0$WHERE i.id=p_incident_id AND i.source IN ('owner-operational-notifications','sp-critical-pager','sp-daily-digest','ca-stall-watch','weekly-payout')$o0$,
$o1$     AND EXISTS (
       SELECT 1 FROM smarter_private.reliability_observations o$o1$,
$o2$           OR (e.source='weekly-payout'
               AND e.alertname IN ('WeeklyPayoutNotReadyHalfHourBefore','WeeklyPayoutSlotRefused','WeeklyPayoutScopeDeferred','WeeklyPayoutScopeMoneyStatementLost')
               AND public.fn_sp_original_alert_proof(e.id)->>'kind' IN ('weekly_payout_paid_receipt','weekly_payout_ready_receipt')))));$o2$
  ];
  v_new text[] := ARRAY[
$n0$WHERE i.id=p_incident_id AND i.source IN ('owner-operational-notifications','sp-critical-pager','sp-daily-digest','ca-stall-watch','weekly-payout','financial-alerts')$n0$,
$n1$     AND (
       (i.source<>'financial-alerts' AND EXISTS (
       SELECT 1 FROM smarter_private.reliability_observations o$n1$,
$n2$           OR (e.source='weekly-payout'
               AND e.alertname IN ('WeeklyPayoutNotReadyHalfHourBefore','WeeklyPayoutSlotRefused','WeeklyPayoutScopeDeferred','WeeklyPayoutScopeMoneyStatementLost')
               AND public.fn_sp_original_alert_proof(e.id)->>'kind' IN ('weekly_payout_paid_receipt','weekly_payout_ready_receipt')))))
       OR (i.source='financial-alerts'
         AND EXISTS (
           SELECT 1 FROM smarter_private.reliability_observations o
           JOIN public.operational_alert_events e ON e.id=o.inbox_event_id
           JOIN smarter_private.reliability_alert_members m ON m.fingerprint=i.fingerprint
             AND m.member_key='financial-alert:'||(e.payload#>>'{original_event,id}')
           WHERE o.incident_id=i.id AND o.status='resolved' AND e.status='resolved'
             AND e.source='financial-alerts-updates' AND m.status='resolved'
             AND m.last_firing_at>=i.opened_at
             AND o.observed_at=m.last_event_at AND o.observed_at<=i.last_resolved_at
             AND o.created_at>=m.last_firing_received_at
             AND pg_input_is_valid(e.payload#>>'{original_event,id}','uuid'))
         AND NOT EXISTS (
           SELECT 1 FROM smarter_private.reliability_alert_members m
           WHERE m.fingerprint=i.fingerprint AND m.last_firing_at>=i.opened_at
             AND NOT (m.member_key LIKE 'financial-alert:%'
               AND pg_input_is_valid(substr(m.member_key,17),'uuid')
               AND EXISTS (SELECT 1 FROM public.financial_alerts fa
                 WHERE fa.id=substr(m.member_key,17)::uuid AND fa.resolved IS TRUE
                   AND fa.resolved_at>=m.last_firing_at
                   AND (fa.resolution ILIKE 'verified%' OR fa.resolution ILIKE 're-measured%')))))));$n2$
  ];
  i integer;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '205f565996a8e5b6b4c2205f2c229527' THEN
    RAISE EXCEPTION 'preimage of smarter_private.reliability_proved_source_resolution changed (got %): re-read before editing', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  FOR i IN 1..array_length(v_old, 1) LOOP
    IF (length(v_def) - length(replace(v_def, v_old[i], ''))) / length(v_old[i]) <> 1 THEN
      RAISE EXCEPTION 'smarter_private.reliability_proved_source_resolution must hold edit % exactly once', i
        USING ERRCODE = '55000';
    END IF;
    v_def := replace(v_def, v_old[i], v_new[i]);
  END LOOP;
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '5632e498e4c0bab2a7b55f3d34af3e3e' THEN
    RAISE EXCEPTION 'post-image of smarter_private.reliability_proved_source_resolution is not the qualified body (got %)', md5(pg_get_functiondef(v_fn))
      USING ERRCODE = '55000';
  END IF;
END
$edit$;

DO $received_financial_alert_resolutions$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT i.id
      FROM smarter_private.reliability_incidents i
     WHERE i.status = 'stale_unverified'
       AND i.source = 'financial-alerts'
       AND smarter_private.reliability_proved_source_resolution(i.id)
     ORDER BY i.id
       FOR UPDATE OF i
  LOOP
    PERFORM smarter_private.reliability_transition(
      r.id,
      'verifying',
      'proved verified financial_alerts resolution already received',
      jsonb_build_object('kind', 'resolved_signal', 'basis', 'proved_financial_alert_resolution')
    );
  END LOOP;
END $received_financial_alert_resolutions$;

-- @probe-for: smarter_private.reliability_proved_source_resolution
DO $probe$
BEGIN
  PERFORM smarter_private.reliability_proved_source_resolution('00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
