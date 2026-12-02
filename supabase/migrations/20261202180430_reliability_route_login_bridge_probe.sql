-- 20261202180430_reliability_route_login_bridge_probe.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- RELIABILITY CONTROLLER: CLASSIFY & ROUTE OpenClawOperationalAlert FOR
-- job=/api/internal/login-bridge-probe WITH COMMANDER RUNBOOK CONTEXT.
--
-- WHY. World Hub's OpenClaw dispatcher (scripts/openclaw-cron-dispatcher.py)
-- emits `OpenClawOperationalAlert` (source = 'openclaw', severity = 'critical')
-- with `payload.jobname` and `payload.labels.job` set to
-- `/api/internal/login-bridge-probe` when the Commander SSO login-bridge probe
-- fails two consecutive hourly runs. Previously:
--   1. `smarter_private.reliability_alert_classes` had no job/scope matcher, so
--      every `OpenClawOperationalAlert` fell into the priority-200 `OpenClaw%`
--      catch-all (`monitoring_self`) with zero Commander runbook context.
--   2. `smarter_private.reliability_render_escalation` had no class-level
--      runbook/triage line, so escalations pointed operators at generic
--      monitoring triage instead of `smarter-poker-commander/docs/runbooks/login-bridge.md`
--      and the `failed_checks` / bare-401 triage split.
--
-- WHAT THIS CHANGES (one bounded transaction, zero hot-table locks, 100% idempotent):
--   1. Adds `job_pattern text NOT NULL DEFAULT '%'`, `runbook_ref text`, and
--      `triage_hint text` to `smarter_private.reliability_alert_classes` and
--      widens its unique match key to `(source_pattern, alertname_pattern,
--      severity_pattern, job_pattern)`.
--   2. Seeds a priority-140 rule (ahead of the priority-200 `OpenClaw%`
--      catch-all) for `source = 'openclaw'`, `alertname = 'OpenClawOperationalAlert'`,
--      `job_pattern = '%/api/internal/login-bridge-probe%'` classifying it as
--      `product_health` (existing class from 20261125022248) with runbook
--      `smarter-poker-commander/docs/runbooks/login-bridge.md` and `failed_checks`
--      triage guidance.
--   3. Keeps the 4-arg `smarter_private.reliability_classify(text,text,text,boolean)`
--      signature intact (scoped to `job_pattern = '%'` so unscoped callers never
--      falsely hit a job-scoped rule) and adds the 5-arg overload
--      `smarter_private.reliability_classify(text,text,text,boolean,text)`
--      (no default on the 5th arg, so zero overload ambiguity).
--   4. Wires the extracted job name into `reliability_ingest_alert` and
--      `reliability_apply_signal` (preserving `ONE INCIDENT, ONE LOCK ORDER`
--      byte-for-byte) and renders `smarter_private.reliability_class_runbook_line`
--      inside `reliability_render_escalation`.
--   5. Backfills any currently non-closed `openclaw` / `OpenClawOperationalAlert`
--      incident for `/api/internal/login-bridge-probe` still sitting in
--      `monitoring_self` or `unclassified`.
--
-- @live-proof: (SELECT EXISTS (SELECT 1 FROM smarter_private.reliability_alert_classes WHERE source_pattern = 'openclaw' AND alertname_pattern = 'OpenClawOperationalAlert' AND job_pattern = '%/api/internal/login-bridge-probe%' AND priority < 200 AND incident_class = 'product_health' AND runbook_ref = 'smarter-poker-commander/docs/runbooks/login-bridge.md' AND is_incident) AND (smarter_private.reliability_classify('openclaw', 'OpenClawOperationalAlert', 'critical', false, '/api/internal/login-bridge-probe')).incident_class = 'product_health' AND (smarter_private.reliability_classify('openclaw', 'OpenClawOperationalAlert', 'critical', true, '/api/internal/login-bridge-probe')).incident_class = 'product_health' AND (smarter_private.reliability_classify('openclaw', 'OpenClawOperationalAlert', 'critical', false, '/api/cron/video-library-scraper')).incident_class = 'monitoring_self' AND (smarter_private.reliability_classify('openclaw', 'OpenClawOperationalAlert', 'critical', false)).incident_class = 'monitoring_self' AND strpos(pg_get_functiondef('smarter_private.reliability_render_escalation(uuid,text,bigint)'::regprocedure), 'reliability_class_runbook_line(i.id)') > 0 AND strpos(pg_get_functiondef('smarter_private.reliability_apply_signal(text,boolean,text,text,text,text,text,text,jsonb,jsonb,text,text,boolean,timestamp with time zone,bigint,text,timestamp with time zone,timestamp with time zone)'::regprocedure), 'ONE INCIDENT, ONE LOCK ORDER') > 0 AND NOT has_function_privilege('anon', 'smarter_private.reliability_classify(text,text,text,boolean,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.reliability_classify(text,text,text,boolean,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'smarter_private.reliability_class_runbook_line(uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.reliability_class_runbook_line(uuid)', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- ---------------------------------------------------------------------------
-- 1. Schema evolution on smarter_private.reliability_alert_classes
-- ---------------------------------------------------------------------------
ALTER TABLE smarter_private.reliability_alert_classes
  ADD COLUMN IF NOT EXISTS job_pattern text NOT NULL DEFAULT '%',
  ADD COLUMN IF NOT EXISTS runbook_ref text,
  ADD COLUMN IF NOT EXISTS triage_hint text;

COMMENT ON COLUMN smarter_private.reliability_alert_classes.job_pattern IS
  'Optional ILIKE pattern matched against payload.jobname / labels.job (default ''%'' matches all jobs). Added 20261202180430.';
COMMENT ON COLUMN smarter_private.reliability_alert_classes.runbook_ref IS
  'Authoritative operator runbook path/reference rendered in reliability escalation handoffs (20261202180430).';
COMMENT ON COLUMN smarter_private.reliability_alert_classes.triage_hint IS
  'Concise operator triage hint rendered beside runbook_ref in reliability escalation handoffs (20261202180430).';

DO $widen_unique_key$
DECLARE
  v_con record;
BEGIN
  -- Replace the legacy 3-column unique constraint with the 4-column match key
  -- so multiple job-scoped rules for the same (source, alertname, severity)
  -- can coexist without colliding.
  FOR v_con IN
    SELECT c.conname
      FROM pg_constraint c
     WHERE c.conrelid = 'smarter_private.reliability_alert_classes'::regclass
       AND c.contype = 'u'
       AND (
         SELECT array_agg(a.attname::text ORDER BY u.ord)
           FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
           JOIN pg_attribute a
             ON a.attrelid = c.conrelid AND a.attnum = u.attnum
       ) = ARRAY['source_pattern', 'alertname_pattern', 'severity_pattern']
  LOOP
    EXECUTE format(
      'ALTER TABLE smarter_private.reliability_alert_classes DROP CONSTRAINT %I',
      v_con.conname
    );
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint c
     WHERE c.conrelid = 'smarter_private.reliability_alert_classes'::regclass
       AND c.contype = 'u'
       AND (
         SELECT array_agg(a.attname::text ORDER BY u.ord)
           FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
           JOIN pg_attribute a
             ON a.attrelid = c.conrelid AND a.attnum = u.attnum
       ) = ARRAY['source_pattern', 'alertname_pattern', 'severity_pattern', 'job_pattern']
  ) THEN
    ALTER TABLE smarter_private.reliability_alert_classes
      ADD CONSTRAINT reliability_alert_classes_match_key
      UNIQUE (source_pattern, alertname_pattern, severity_pattern, job_pattern);
  END IF;
END
$widen_unique_key$;

-- ---------------------------------------------------------------------------
-- 2. Seed higher-priority route rule for OpenClawOperationalAlert login-bridge-probe
-- ---------------------------------------------------------------------------
INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, job_pattern,
   incident_class, default_severity, escalate_immediately, is_incident,
   runbook_ref, triage_hint, note)
VALUES
  (140, 'openclaw', 'OpenClawOperationalAlert', '%', '%/api/internal/login-bridge-probe%',
   'product_health', 'critical', false, true,
   'smarter-poker-commander/docs/runbooks/login-bridge.md',
   'Check failed_checks in probe response JSON: bare HTTP 401 {"error":"Unauthorized"} means hub relay CRON_SECRET drift in /etc/openclaw.env; HTTP 500 with failed_checks names the failing Commander login-bridge check.',
   'OpenClaw CRITICAL_JOBS /api/internal/login-bridge-probe (World Hub scripts/openclaw-cron-dispatcher.py): runbook smarter-poker-commander/docs/runbooks/login-bridge.md; triage failed_checks first (20261202180430)')
ON CONFLICT (source_pattern, alertname_pattern, severity_pattern, job_pattern) DO UPDATE
  SET priority = EXCLUDED.priority,
      incident_class = EXCLUDED.incident_class,
      default_severity = EXCLUDED.default_severity,
      escalate_immediately = EXCLUDED.escalate_immediately,
      is_incident = EXCLUDED.is_incident,
      runbook_ref = EXCLUDED.runbook_ref,
      triage_hint = EXCLUDED.triage_hint,
      note = EXCLUDED.note;

-- ---------------------------------------------------------------------------
-- 3. Job-aware classification (4-arg preserved + 5-arg overload, zero ambiguity)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION smarter_private.reliability_classify(
  p_source text,
  p_alertname text,
  p_severity text,
  p_resolved boolean
)
RETURNS smarter_private.reliability_alert_classes
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog', 'smarter_private'
AS $fn$
  SELECT c
    FROM smarter_private.reliability_alert_classes c
   WHERE p_source ILIKE c.source_pattern
     AND p_alertname ILIKE c.alertname_pattern
     AND CASE WHEN p_resolved THEN c.is_incident ELSE lower(p_severity) ILIKE c.severity_pattern END
     AND c.job_pattern = '%'
   ORDER BY c.priority, c.id
   LIMIT 1
$fn$;

CREATE OR REPLACE FUNCTION smarter_private.reliability_classify(
  p_source text,
  p_alertname text,
  p_severity text,
  p_resolved boolean,
  p_job text
)
RETURNS smarter_private.reliability_alert_classes
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog', 'smarter_private'
AS $fn$
  SELECT c
    FROM smarter_private.reliability_alert_classes c
   WHERE p_source ILIKE c.source_pattern
     AND p_alertname ILIKE c.alertname_pattern
     AND CASE WHEN p_resolved THEN c.is_incident ELSE lower(p_severity) ILIKE c.severity_pattern END
     AND (c.job_pattern = '%' OR coalesce(p_job, '') ILIKE c.job_pattern)
   ORDER BY c.priority, c.id
   LIMIT 1
$fn$;

REVOKE ALL ON FUNCTION smarter_private.reliability_classify(text, text, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.reliability_classify(text, text, text, boolean, text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Escalation runbook/triage metadata line from matched alert class
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION smarter_private.reliability_class_runbook_line(p_incident_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path TO 'pg_catalog', 'smarter_private'
AS $fn$
DECLARE
  v_inc smarter_private.reliability_incidents;
  v_cls smarter_private.reliability_alert_classes;
  v_runbook text;
  v_triage text;
BEGIN
  SELECT * INTO v_inc FROM smarter_private.reliability_incidents WHERE id = p_incident_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_inc.class_rule_id IS NOT NULL THEN
    SELECT * INTO v_cls
      FROM smarter_private.reliability_alert_classes
     WHERE id = v_inc.class_rule_id;
  END IF;

  IF v_cls.id IS NULL THEN
    v_cls := smarter_private.reliability_classify(
      coalesce(v_inc.latest_evidence->>'raw_source', v_inc.source),
      smarter_private.reliability_normalize_alertname(v_inc.alertname),
      v_inc.severity,
      false,
      coalesce(v_inc.scope->>'jobname', v_inc.latest_evidence->'labels'->>'job')
    );
  END IF;

  v_runbook := nullif(btrim(coalesce(v_cls.runbook_ref, '')), '');
  IF v_runbook IS NULL THEN
    RETURN NULL;
  END IF;

  v_triage := nullif(btrim(coalesce(v_cls.triage_hint, '')), '');
  RETURN 'Runbook: ' || smarter_private.reliability_one_line(v_runbook, 180)
    || CASE WHEN v_triage IS NOT NULL
            THEN ' | Triage: ' || smarter_private.reliability_one_line(v_triage, 200)
            ELSE '' END
    || E'\n';
END
$fn$;

REVOKE ALL ON FUNCTION smarter_private.reliability_class_runbook_line(uuid) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Wire job-aware classification and runbook line into intake & handoff
-- ---------------------------------------------------------------------------
DO $patch_reliability_routing$
DECLARE
  c_ingest_sig constant text :=
    'smarter_private.reliability_ingest_alert(bigint,text,text,text,text,text,jsonb,timestamptz,timestamptz,bigint,text,text)';
  c_apply_sig constant text :=
    'smarter_private.reliability_apply_signal(text,boolean,text,text,text,text,text,text,jsonb,jsonb,text,text,boolean,timestamp with time zone,bigint,text,timestamp with time zone,timestamp with time zone)';
  c_render_sig constant text :=
    'smarter_private.reliability_render_escalation(uuid,text,bigint)';

  c_ingest_old constant text :=
    '  v_class := smarter_private.reliability_classify(p_source, v_name, p_severity, v_resolved);';
  c_ingest_new constant text :=
    E'  -- JOB-SCOPED ROUTE MATCHING (20261202180430): pass payload.jobname / labels.job\n'
    || E'  v_class := smarter_private.reliability_classify(\n'
    || E'    p_source, v_name, p_severity, v_resolved,\n'
    || E'    coalesce(smarter_private.reliability_payload_id(v_labels, p_payload, ''jobname''), left(v_labels->>''job'', 120))\n'
    || E'  );';

  c_apply_old constant text :=
    '  v_hold := smarter_private.reliability_classify(coalesce(p_evidence->>''raw_source'', p_source_family), p_normalized_name, p_severity, p_status = ''resolved'');';
  c_apply_new constant text :=
    E'  -- JOB-SCOPED ROUTE MATCHING (20261202180430): pass scope.jobname / labels.job\n'
    || E'  v_hold := smarter_private.reliability_classify(\n'
    || E'    coalesce(p_evidence->>''raw_source'', p_source_family), p_normalized_name, p_severity, p_status = ''resolved'',\n'
    || E'    coalesce(p_scope->>''jobname'', p_evidence->''labels''->>''job'')\n'
    || E'  );';

  c_render_old constant text :=
    '    || CASE WHEN v_summary IS NOT NULL THEN ''Rule summary: '' || v_summary || E''\n'' ELSE '''' END';
  c_render_new constant text :=
    E'    || CASE WHEN v_summary IS NOT NULL THEN ''Rule summary: '' || v_summary || E''\\n'' ELSE '''' END\n'
    || E'    || coalesce(smarter_private.reliability_class_runbook_line(i.id), '''')';

  v_def text;
  v_new text;
BEGIN
  -- 5a. reliability_ingest_alert
  v_def := pg_get_functiondef(c_ingest_sig::regprocedure);
  IF strpos(v_def, 'JOB-SCOPED ROUTE MATCHING (20261202180430)') = 0 THEN
    IF (length(v_def) - length(replace(v_def, c_ingest_old, ''))) / length(c_ingest_old) <> 1 THEN
      RAISE EXCEPTION 'reliability_ingest_alert anchor did not match exactly once';
    END IF;
    v_new := replace(v_def, c_ingest_old, c_ingest_new);
    EXECUTE v_new;
  END IF;

  -- 5b. reliability_apply_signal (preserves ONE INCIDENT, ONE LOCK ORDER untouched)
  v_def := pg_get_functiondef(c_apply_sig::regprocedure);
  IF strpos(v_def, 'JOB-SCOPED ROUTE MATCHING (20261202180430)') = 0 THEN
    IF (length(v_def) - length(replace(v_def, c_apply_old, ''))) / length(c_apply_old) <> 1 THEN
      RAISE EXCEPTION 'reliability_apply_signal anchor did not match exactly once';
    END IF;
    v_new := replace(v_def, c_apply_old, c_apply_new);
    EXECUTE v_new;
  END IF;

  -- 5c. reliability_render_escalation
  v_def := pg_get_functiondef(c_render_sig::regprocedure);
  IF strpos(v_def, 'reliability_class_runbook_line(i.id)') = 0 THEN
    IF (length(v_def) - length(replace(v_def, c_render_old, ''))) / length(c_render_old) <> 1 THEN
      RAISE EXCEPTION 'reliability_render_escalation anchor did not match exactly once';
    END IF;
    v_new := replace(v_def, c_render_old, c_render_new);
    EXECUTE v_new;
  END IF;
END
$patch_reliability_routing$;

REVOKE ALL ON FUNCTION smarter_private.reliability_ingest_alert(bigint, text, text, text, text, text, jsonb, timestamptz, timestamptz, bigint, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.reliability_apply_signal(text, boolean, text, text, text, text, text, text, jsonb, jsonb, text, text, boolean, timestamptz, bigint, text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.reliability_render_escalation(uuid, text, bigint) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Backfill any open OpenClawOperationalAlert login-bridge-probe incidents
-- ---------------------------------------------------------------------------
DO $backfill_login_bridge_incidents$
DECLARE
  v_cls smarter_private.reliability_alert_classes;
  v_norm text;
  v_new_fp text;
  v_can_rekey boolean;
  r record;
BEGIN
  IF to_regclass('smarter_private.reliability_incidents') IS NULL THEN
    RETURN;
  END IF;

  FOR r IN
    SELECT i.id, i.fingerprint, i.source, i.alertname, i.severity, i.scope, i.latest_evidence
      FROM smarter_private.reliability_incidents i
     WHERE i.source = 'openclaw'
       AND i.alertname = 'OpenClawOperationalAlert'
       AND i.status NOT IN ('recovered', 'closed')
       AND i.incident_class IN ('monitoring_self', 'unclassified')
       AND coalesce(i.scope->>'jobname', i.latest_evidence->'labels'->>'job', '') ILIKE '%/api/internal/login-bridge-probe%'
     ORDER BY i.created_at
     FOR UPDATE OF i
  LOOP
    v_norm := smarter_private.reliability_normalize_alertname(r.alertname);
    v_cls := smarter_private.reliability_classify(
      coalesce(r.latest_evidence->>'raw_source', r.source),
      v_norm,
      r.severity,
      false,
      coalesce(r.scope->>'jobname', r.latest_evidence->'labels'->>'job')
    );
    IF v_cls.id IS NULL OR v_cls.incident_class IS DISTINCT FROM 'product_health' THEN
      CONTINUE;
    END IF;

    v_new_fp := md5(
      v_cls.incident_class || '|' || r.source || '|' || r.alertname || '|' || coalesce(r.scope, '{}'::jsonb)::text
    );
    v_can_rekey := v_new_fp <> r.fingerprint
      AND NOT EXISTS (
        SELECT 1
          FROM smarter_private.reliability_incidents other
         WHERE other.fingerprint = v_new_fp
           AND other.status <> 'closed'
           AND other.id <> r.id
      );

    IF v_can_rekey AND to_regclass('smarter_private.reliability_alert_members') IS NOT NULL THEN
      UPDATE smarter_private.reliability_alert_members
         SET fingerprint = v_new_fp
       WHERE fingerprint = r.fingerprint;
    END IF;

    UPDATE smarter_private.reliability_incidents
       SET fingerprint = CASE WHEN v_can_rekey THEN v_new_fp ELSE fingerprint END,
           incident_class = v_cls.incident_class,
           class_rule_id = v_cls.id,
           title = smarter_private.reliability_one_line(v_norm, 120) || ' (' || replace(v_cls.incident_class, '_', ' ') || ')',
           group_key = v_cls.incident_class || '|' || v_norm,
           updated_at = clock_timestamp()
     WHERE id = r.id;
  END LOOP;
END
$backfill_login_bridge_incidents$;

-- ---------------------------------------------------------------------------
-- 7. Rolled-back behavioral probe (safe on both empty-schema rehearsal and prod)
-- ---------------------------------------------------------------------------
-- @probe-for: smarter_private.reliability_class_runbook_line
-- @probe-for: smarter_private.reliability_ingest_alert
-- @probe-for: smarter_private.reliability_apply_signal
-- @probe-for: smarter_private.reliability_render_escalation
DO $probe$
DECLARE
  v_rule_id   integer;
  v_cls_fire  smarter_private.reliability_alert_classes;
  v_cls_res   smarter_private.reliability_alert_classes;
  v_cls_other smarter_private.reliability_alert_classes;
  v_cls_4arg  smarter_private.reliability_alert_classes;
  v_key       constant text := 'probe-login-bridge-route-' || md5(clock_timestamp()::text);
  v_id_1      constant bigint := -9223372036854774901;
  v_id_2      constant bigint := -9223372036854774902;
  v_now       constant timestamptz := clock_timestamp();
  v_inc_id    uuid;
  v_inc_id_2  uuid;
  v_obs_id    bigint;
  v_inc       smarter_private.reliability_incidents;
  v_rb_line   text;
  v_handoff   text;
BEGIN
  BEGIN
    SELECT id INTO STRICT v_rule_id
      FROM smarter_private.reliability_alert_classes
     WHERE source_pattern = 'openclaw'
       AND alertname_pattern = 'OpenClawOperationalAlert'
       AND severity_pattern = '%'
       AND job_pattern = '%/api/internal/login-bridge-probe%';

    -- 7a. Direct classification checks (firing, resolved, other job, 4-arg)
    v_cls_fire := smarter_private.reliability_classify(
      'openclaw', 'OpenClawOperationalAlert', 'critical', false, '/api/internal/login-bridge-probe'
    );
    v_cls_res := smarter_private.reliability_classify(
      'openclaw', 'OpenClawOperationalAlert', 'critical', true, '/api/internal/login-bridge-probe'
    );
    v_cls_other := smarter_private.reliability_classify(
      'openclaw', 'OpenClawOperationalAlert', 'critical', false, '/api/cron/video-library-scraper'
    );
    v_cls_4arg := smarter_private.reliability_classify(
      'openclaw', 'OpenClawOperationalAlert', 'critical', false
    );

    IF v_cls_fire.id IS DISTINCT FROM v_rule_id
       OR v_cls_fire.incident_class IS DISTINCT FROM 'product_health'
       OR v_cls_fire.runbook_ref IS DISTINCT FROM 'smarter-poker-commander/docs/runbooks/login-bridge.md' THEN
      RAISE EXCEPTION 'probe failed: login-bridge-probe firing did not match priority-140 product_health rule';
    END IF;
    IF v_cls_res.id IS DISTINCT FROM v_rule_id
       OR v_cls_res.incident_class IS DISTINCT FROM 'product_health' THEN
      RAISE EXCEPTION 'probe failed: login-bridge-probe resolved did not match priority-140 product_health rule';
    END IF;
    IF v_cls_other.id = v_rule_id OR v_cls_other.incident_class = 'product_health' THEN
      RAISE EXCEPTION 'probe failed: unrelated OpenClaw job falsely matched login-bridge-probe rule';
    END IF;
    IF v_cls_4arg.id = v_rule_id OR v_cls_4arg.incident_class = 'product_health' THEN
      RAISE EXCEPTION 'probe failed: unscoped 4-arg reliability_classify falsely matched job-scoped rule';
    END IF;

    -- 7b. End-to-end intake via reliability_ingest_alert (warning avoids
    --     reliability_settings STRICT read on empty schema-only rehearsal DB)
    v_inc_id := smarter_private.reliability_ingest_alert(
      v_id_1,
      'openclaw',
      v_key,
      'OpenClawOperationalAlert',
      'firing',
      'warning',
      jsonb_build_object(
        'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
        'scope_id', v_key,
        'jobname', '/api/internal/login-bridge-probe',
        'labels', jsonb_build_object(
          'job', '/api/internal/login-bridge-probe',
          'jobname', '/api/internal/login-bridge-probe'
        ),
        'message', 'CRITICAL /api/internal/login-bridge-probe failed 2x: HTTP 500 {"ok":false,"failed_checks":["sso-exchange"]}'
      ),
      v_now,
      v_now,
      1,
      'new',
      'INSERT'
    );
    IF v_inc_id IS NULL THEN
      RAISE EXCEPTION 'probe failed: reliability_ingest_alert returned NULL';
    END IF;

    SELECT * INTO STRICT v_inc FROM smarter_private.reliability_incidents WHERE id = v_inc_id;
    IF v_inc.incident_class IS DISTINCT FROM 'product_health'
       OR v_inc.class_rule_id IS DISTINCT FROM v_rule_id THEN
      RAISE EXCEPTION 'probe failed: incident landed in class=% rule=% (expected product_health / %)',
        v_inc.incident_class, v_inc.class_rule_id, v_rule_id;
    END IF;

    -- 7c. Direct probe of reliability_apply_signal redelivery preserving class_rule_id
    INSERT INTO smarter_private.reliability_observations
      (inbox_event_id, delivery_count, status, severity, scope, observed_at)
    VALUES
      (v_id_2, 2, 'firing', 'warning', v_inc.scope, v_now + interval '1 second')
    RETURNING id INTO v_obs_id;

    v_inc_id_2 := smarter_private.reliability_apply_signal(
      'product_health',
      false,
      'critical',
      'openclaw',
      'OpenClawOperationalAlert',
      'OpenClawOperationalAlert',
      'firing',
      'warning',
      v_inc.scope,
      v_inc.latest_evidence,
      NULL,
      'openclaw:' || v_key,
      true,
      v_now + interval '1 second',
      v_obs_id,
      'row:' || v_id_2::text,
      NULL,
      v_now + interval '1 second'
    );
    IF v_inc_id_2 IS DISTINCT FROM v_inc_id THEN
      RAISE EXCEPTION 'probe failed: reliability_apply_signal redelivery returned % instead of %', v_inc_id_2, v_inc_id;
    END IF;

    -- 7d. Runbook line and escalation handoff rendering
    v_rb_line := smarter_private.reliability_class_runbook_line(v_inc_id);
    IF v_rb_line IS NULL
       OR strpos(v_rb_line, 'smarter-poker-commander/docs/runbooks/login-bridge.md') = 0
       OR strpos(v_rb_line, 'failed_checks') = 0 THEN
      RAISE EXCEPTION 'probe failed: reliability_class_runbook_line missing runbook/triage metadata: %', coalesce(v_rb_line, '<null>');
    END IF;

    v_handoff := smarter_private.reliability_render_escalation(v_inc_id, 'escalation', NULL);
    IF v_handoff IS NULL
       OR strpos(v_handoff, 'Incident class: product_health') = 0
       OR strpos(v_handoff, 'Runbook: smarter-poker-commander/docs/runbooks/login-bridge.md') = 0
       OR strpos(v_handoff, 'failed_checks') = 0 THEN
      RAISE EXCEPTION 'probe failed: reliability_render_escalation missing class or runbook line';
    END IF;

    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
  END;
END
$probe$;

COMMIT;
