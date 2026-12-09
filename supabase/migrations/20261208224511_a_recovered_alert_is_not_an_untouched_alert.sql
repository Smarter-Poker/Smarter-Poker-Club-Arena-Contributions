-- 20261208224511_a_recovered_alert_is_not_an_untouched_alert.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A RECOVERED ALERT IS NOT AN UNTOUCHED ALERT (2026-12-08). Read-only
-- functions only: no alert row, status or investigation is written.
--
-- WHAT WAS WRONG: the 2026-12-08 digest said "Not Yet Picked Up - 0 of 4
-- linked original alert records are resolved or reviewed" for alert events
-- 454442 (HostHeartbeatMissing, ops-mac-studio), 454517, 454546 and 454574
-- (ScraperDead). Each had cleared hours earlier: 454442 was resolved in place
-- by host-heartbeat ("heartbeat resumed", 2026-12-07 16:11 UTC), and each
-- ScraperDead firing had a resolved twin from workers.scraper-watchdog
-- (454624, 454625, 454626 at 18:00 UTC; event_key || ':resolved',
-- payload.resolves = event_key). public.fn_sp_original_alert_proof(bigint)
-- answers only reviewed and verified (a verified fix or a written review),
-- and public.fn_sp_daily_digest(date,boolean) called everything else that
-- nobody had marked investigating "not_picked_up". An alert that recovered on
-- its own read as if nothing had happened.
--
-- FIX:
--  1. fn_sp_original_alert_proof also answers recovered, recovered_at and
--     recovery when the alert is neither verified nor reviewed and its source
--     reported it cleared after its last firing: the row resolved in place
--     (payload.resolved_at), or a resolved twin from the same source and alert
--     (the 20261202192940 twin shape). It sets no kind or reference and never
--     changes verified or reviewed: recovery is not a fix, and every caller
--     that reads verified, reviewed or kind
--     (smarter_private.reliability_proved_source_resolution included) answers
--     exactly as before.
--  2. fn_sp_daily_digest counts recovered members of the grouped critical
--     alert item. When every member is reviewed or recovered and none is
--     being investigated, the item's status is 'recovered' and its
--     resolution says how many recovered on their own with the cause not yet
--     verified fixed; a single linked alert item gets 'recovered' the same
--     way, with the recovery note as its resolution. attention_status gains a
--     'recovered' bucket. Nothing marks an alert verified_fixed or resolved.
--     The World Hub renderer labels the status "Recovered; Cause Not Yet
--     Verified Fixed" (World Hub change, same day).
--
-- MEASURED BEFORE INSTALL (production, pg_temp copies of both bodies, one
-- read): the four alerts answer recovered = true, verified = false,
-- reviewed = false; the 2026-12-07 grouped item reads "0 of 4 linked original
-- alert records are resolved or reviewed; 4 recovered on their own, cause not
-- yet verified fixed" (its status is in_progress now because all four were
-- marked investigating at 17:22 UTC today; with none investigating it is
-- 'recovered').
--
-- HARDENING: tests/a-recovered-alert-is-not-an-untouched-alert.law.test.ts.
--
-- periodic-work: none added.
--
-- @live-proof: (SELECT md5(prosrc) = 'eb7f9e9337fb207f3c615a9b14f69fc8' FROM pg_proc WHERE oid = 'public.fn_sp_original_alert_proof(bigint)'::regprocedure) AND (SELECT md5(prosrc) = '32a46935c8caec459084efa49b478c0a' FROM pg_proc WHERE oid = 'public.fn_sp_daily_digest(date,boolean)'::regprocedure) AND COALESCE((public.fn_sp_original_alert_proof(454517)->>'recovered')::boolean, false) AND NOT COALESCE((public.fn_sp_original_alert_proof(454517)->>'verified')::boolean, true) AND COALESCE((public.fn_sp_original_alert_proof(454442)->>'recovered')::boolean, false)
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- Anchored edits on the exact bodies production holds; refuse anything else.
DO $edit$
DECLARE
  v_p text := pg_get_functiondef('public.fn_sp_original_alert_proof(bigint)'::regprocedure);
  v_d text := pg_get_functiondef('public.fn_sp_daily_digest(date,boolean)'::regprocedure);
  c_old text; c_new text;
BEGIN
  IF md5(v_p) IS DISTINCT FROM 'f2a4c4e488bdeeb856d2b1ca243935c5' THEN
    RAISE EXCEPTION 'RECOVERED_PROOF_PREIMAGE_DRIFT: fn_sp_original_alert_proof is %', md5(v_p);
  END IF;
  IF md5(v_d) IS DISTINCT FROM '5a49bd50a060dcfd733b6679d1e16549' THEN
    RAISE EXCEPTION 'RECOVERED_DIGEST_PREIMAGE_DRIFT: fn_sp_daily_digest is %', md5(v_d);
  END IF;
  c_old := $o$        v_last_firing_at timestamptz;
$o$;
  c_new := $n$        v_last_firing_at timestamptz;
        v_recovered_at timestamptz; v_recovery text;
$n$;
  IF (length(v_p) - length(replace(v_p, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'RECOVERED_PROOF_ANCHOR_0: anchor did not match exactly once';
  END IF;
  v_p := replace(v_p, c_old, c_new);
  c_old := $o$  RETURN jsonb_build_object('reviewed',reviewed OR verified OR COALESCE(original.investigation_status='historical',false),
    'verified',verified,'kind',kind,'reference',reference);$o$;
  c_new := $n$  -- recovered_is_not_fixed_v1 (2026-12-08): a firing alert whose source has
  -- since reported it cleared is RECOVERED, which is not verified or
  -- reviewed: recovery says the symptom stopped, not that its cause was
  -- fixed. Two shapes of source evidence, both after the last firing:
  --   * the alert row itself resolved by its producer (payload.resolved_at,
  --     for example host-heartbeat "heartbeat resumed");
  --   * a resolved twin from the same source and alert:
  --     event_key = original.event_key || ':resolved' and
  --     payload.resolves = original.event_key (the 20261202192940 shape).
  -- It sets no status, kind or reference, so nothing that reads verified,
  -- reviewed or kind changes; the digest reads 'recovered' to say the alert
  -- cleared on its own instead of calling it untouched.
  IF NOT verified AND NOT reviewed THEN
    IF original.status='resolved'
       AND pg_input_is_valid(original.payload->>'resolved_at','timestamp with time zone')
       AND (original.payload->>'resolved_at')::timestamptz>=v_last_firing_at THEN
      v_recovered_at:=(original.payload->>'resolved_at')::timestamptz;
      v_recovery:='Recovered at '||to_char(v_recovered_at AT TIME ZONE 'America/Chicago','Mon DD HH12:MI AM')
        ||' Chicago ('||COALESCE(NULLIF(btrim(original.payload->>'resolution'),''),'resolved by its source')
        ||'); cause not yet verified fixed';
    ELSIF nullif(original.event_key,'') IS NOT NULL THEN
      SELECT COALESCE(CASE WHEN pg_input_is_valid(closed.payload->>'resolved_at','timestamp with time zone')
                           THEN (closed.payload->>'resolved_at')::timestamptz END,
                      closed.received_at),
             'Recovered at %s Chicago (resolved event '||closed.id::text||' from '||closed.source||'); cause not yet verified fixed'
        INTO v_recovered_at, v_recovery
        FROM public.operational_alert_events closed
       WHERE closed.source=original.source
         AND closed.event_key=original.event_key||':resolved'
         AND closed.status='resolved'
         AND closed.alertname IS NOT DISTINCT FROM original.alertname
         AND closed.payload->>'resolves'=original.event_key
         AND COALESCE(CASE WHEN pg_input_is_valid(closed.payload->>'resolved_at','timestamp with time zone')
                           THEN (closed.payload->>'resolved_at')::timestamptz END,
                      closed.received_at)>=v_last_firing_at
       ORDER BY closed.id DESC LIMIT 1;
      IF v_recovered_at IS NOT NULL THEN
        v_recovery:=format(v_recovery,to_char(v_recovered_at AT TIME ZONE 'America/Chicago','Mon DD HH12:MI AM'));
      END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object('reviewed',reviewed OR verified OR COALESCE(original.investigation_status='historical',false),
    'verified',verified,'kind',kind,'reference',reference,
    'recovered',v_recovered_at IS NOT NULL,'recovered_at',v_recovered_at,'recovery',v_recovery);$n$;
  IF (length(v_p) - length(replace(v_p, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'RECOVERED_PROOF_ANCHOR_1: anchor did not match exactly once';
  END IF;
  v_p := replace(v_p, c_old, c_new);
  c_old := $o$                       WHEN COALESCE((public.fn_sp_original_alert_proof(o.id)->>'reviewed')::boolean,false) THEN 'fixed'
                       WHEN o.investigation_status = 'investigating' THEN 'in_progress'
$o$;
  c_new := $n$                       WHEN COALESCE((public.fn_sp_original_alert_proof(o.id)->>'reviewed')::boolean,false) THEN 'fixed'
                       WHEN o.investigation_status = 'investigating' THEN 'in_progress'
                       WHEN COALESCE((public.fn_sp_original_alert_proof(o.id)->>'recovered')::boolean,false) THEN 'recovered'
$n$;
  IF (length(v_d) - length(replace(v_d, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'RECOVERED_DIGEST_ANCHOR_0: anchor did not match exactly once';
  END IF;
  v_d := replace(v_d, c_old, c_new);
  c_old := $o$                              WHEN grouped.investigating > 0 THEN 'in_progress'
                              ELSE 'not_picked_up' END
                       WHEN it->>'rule' = 'drift_past_deadline' THEN$o$;
  c_new := $n$                              WHEN grouped.investigating > 0 THEN 'in_progress'
                              WHEN grouped.recovered > 0 AND grouped.reviewed + grouped.recovered = grouped.members THEN 'recovered'
                              ELSE 'not_picked_up' END
                       WHEN it->>'rule' = 'drift_past_deadline' THEN$n$;
  IF (length(v_d) - length(replace(v_d, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'RECOVERED_DIGEST_ANCHOR_1: anchor did not match exactly once';
  END IF;
  v_d := replace(v_d, c_old, c_new);
  c_old := $o$ELSE format('%s of %s linked original alert records are resolved or reviewed; historical daily counts are retained.',grouped.reviewed,grouped.members) END$o$;
  c_new := $n$WHEN grouped.recovered > 0
                              THEN format('%s of %s linked original alert records are resolved or reviewed; %s recovered on their own, cause not yet verified fixed; historical daily counts are retained.',grouped.reviewed,grouped.members,grouped.recovered)
                              ELSE format('%s of %s linked original alert records are resolved or reviewed; historical daily counts are retained.',grouped.reviewed,grouped.members) END$n$;
  IF (length(v_d) - length(replace(v_d, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'RECOVERED_DIGEST_ANCHOR_2: anchor did not match exactly once';
  END IF;
  v_d := replace(v_d, c_old, c_new);
  c_old := $o$                       ELSE COALESCE(o.investigation->>'resolution',public.fn_sp_original_alert_proof(o.id)->>'reference') END)$o$;
  c_new := $n$                       ELSE COALESCE(o.investigation->>'resolution',public.fn_sp_original_alert_proof(o.id)->>'reference',public.fn_sp_original_alert_proof(o.id)->>'recovery') END)$n$;
  IF (length(v_d) - length(replace(v_d, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'RECOVERED_DIGEST_ANCHOR_3: anchor did not match exactly once';
  END IF;
  v_d := replace(v_d, c_old, c_new);
  c_old := $o$'verified',m.proof->'verified','kind',m.proof->'kind','reference',m.proof->'reference') ORDER BY m.id) proofs,$o$;
  c_new := $n$'verified',m.proof->'verified','kind',m.proof->'kind','reference',m.proof->'reference',
              'recovered',m.proof->'recovered','recovery',m.proof->'recovery') ORDER BY m.id) proofs,$n$;
  IF (length(v_d) - length(replace(v_d, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'RECOVERED_DIGEST_ANCHOR_4: anchor did not match exactly once';
  END IF;
  v_d := replace(v_d, c_old, c_new);
  c_old := $o$               count(*) FILTER(WHERE (m.proof->>'reviewed')::boolean) reviewed,
               count(*) FILTER(WHERE original.investigation_status='investigating') investigating,$o$;
  c_new := $n$               count(*) FILTER(WHERE (m.proof->>'reviewed')::boolean) reviewed,
               count(*) FILTER(WHERE NOT COALESCE((m.proof->>'reviewed')::boolean,false)
                                 AND COALESCE((m.proof->>'recovered')::boolean,false)) recovered,
               count(*) FILTER(WHERE original.investigation_status='investigating') investigating,$n$;
  IF (length(v_d) - length(replace(v_d, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'RECOVERED_DIGEST_ANCHOR_5: anchor did not match exactly once';
  END IF;
  v_d := replace(v_d, c_old, c_new);
  c_old := $o$                            'in_progress', count(*) FILTER (WHERE x->>'status' = 'in_progress'),
$o$;
  c_new := $n$                            'in_progress', count(*) FILTER (WHERE x->>'status' = 'in_progress'),
                            'recovered', count(*) FILTER (WHERE x->>'status' = 'recovered'),
$n$;
  IF (length(v_d) - length(replace(v_d, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'RECOVERED_DIGEST_ANCHOR_6: anchor did not match exactly once';
  END IF;
  v_d := replace(v_d, c_old, c_new);
  EXECUTE v_p;
  EXECUTE v_d;
END
$edit$;

REVOKE ALL ON FUNCTION public.fn_sp_original_alert_proof(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_original_alert_proof(bigint) TO service_role;
REVOKE ALL ON FUNCTION public.fn_sp_daily_digest(date,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_daily_digest(date,boolean) TO service_role;

-- @probe-for: public.fn_sp_original_alert_proof
-- @probe-exempt: public.fn_sp_daily_digest the anchored edits add one count, one status branch, one resolution branch and one attention_status key; a full digest run takes longer than the install transaction (its own statement timeout is 60 s); its live behaviour is the @live-proof read of the 2026-12-07 day
-- The proof is probed on an id no alert can have, so the install reads no
-- production row: it must answer the not-found shape, and the new body must
-- compile and run its recovery branch guard without error.
DO $probe_recovered$
DECLARE
  v jsonb;
BEGIN
  v := public.fn_sp_original_alert_proof(-1);
  IF v IS NULL OR (v->>'verified')::boolean IS DISTINCT FROM false OR (v->>'reviewed')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'RECOVERED_PROBE: a missing alert must be neither verified nor reviewed: %', v;
  END IF;
  IF strpos(pg_get_functiondef('public.fn_sp_original_alert_proof(bigint)'::regprocedure), '''recovered'',v_recovered_at IS NOT NULL') = 0 THEN
    RAISE EXCEPTION 'RECOVERED_PROBE: fn_sp_original_alert_proof does not answer recovered';
  END IF;
  IF strpos(pg_get_functiondef('public.fn_sp_daily_digest(date,boolean)'::regprocedure), '''recovered'', count(*) FILTER (WHERE x->>''status'' = ''recovered'')') = 0 THEN
    RAISE EXCEPTION 'RECOVERED_PROBE: fn_sp_daily_digest does not count recovered';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_recovered$;

DO $post$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_sp_original_alert_proof(bigint)'::regprocedure)
     IS DISTINCT FROM 'eb7f9e9337fb207f3c615a9b14f69fc8' THEN
    RAISE EXCEPTION 'RECOVERED_PROOF_POSTIMAGE_MISMATCH fn_sp_original_alert_proof(bigint)';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_sp_daily_digest(date,boolean)'::regprocedure)
     IS DISTINCT FROM '32a46935c8caec459084efa49b478c0a' THEN
    RAISE EXCEPTION 'RECOVERED_DIGEST_POSTIMAGE_MISMATCH fn_sp_daily_digest(date,boolean)';
  END IF;
END $post$;

COMMIT;
