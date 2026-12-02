/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW: OpenClawOperationalAlert FOR /api/internal/login-bridge-probe ROUTES
 *       TO product_health WITH COMMANDER RUNBOOK CONTEXT (2026-12-02)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * World Hub's OpenClaw dispatcher (scripts/openclaw-cron-dispatcher.py) emits
 * `OpenClawOperationalAlert` (`source = 'openclaw'`, `severity = 'critical'`)
 * with `payload.jobname` / `payload.labels.job = '/api/internal/login-bridge-probe'`.
 *
 * Previously, `smarter_private.reliability_alert_classes` had no job matcher
 * and fell back to the priority-200 `OpenClaw%` catch-all (`monitoring_self`)
 * with zero Commander runbook context.
 *
 * Migration `20261202180430_reliability_route_login_bridge_probe.sql` adds
 * `job_pattern`, `runbook_ref`, and `triage_hint`, seeds a priority-140 rule
 * for `openclaw` + `OpenClawOperationalAlert` + `%/api/internal/login-bridge-probe%`
 * classified as `product_health` with `smarter-poker-commander/docs/runbooks/login-bridge.md`
 * and `failed_checks` triage guidance, wires job-aware classification into
 * intake/apply_signal, and renders the class runbook line in escalations.
 */
import { describe, expect, it } from 'vitest';
import { migrationCorpus, migrationNames, migrationText } from './helpers/migrationCorpus';

const NAME = migrationNames()
  .filter((n) => n.endsWith('_reliability_route_login_bridge_probe.sql'))
  .at(-1);
if (!NAME) throw new Error('reliability login-bridge-probe routing migration is missing');
const MIG = migrationText(NAME);
const VERSION = NAME.slice(0, 14);

describe('OpenClawOperationalAlert login-bridge-probe classification and runbook routing', () => {
  it('runs in one bounded transaction without touching hot engine or money tables', () => {
    expect((MIG.match(/^BEGIN;$/gm) ?? []).length).toBe(1);
    expect((MIG.match(/^COMMIT;$/gm) ?? []).length).toBe(1);
    expect(MIG).toContain("SET LOCAL lock_timeout = '3s';");
    expect(MIG).toContain("SET LOCAL statement_timeout = '8s';");
    expect(MIG).not.toMatch(/ALTER TABLE public\.(hand_history|tables|clubs|tournaments)\b/i);
    expect(MIG).not.toMatch(/\bcron\.(?:schedule|alter_job|unschedule)\b/i);
  });

  it('adds job_pattern, runbook_ref, triage_hint and widens the unique match key idempotently', () => {
    expect(MIG).toContain("ADD COLUMN IF NOT EXISTS job_pattern text NOT NULL DEFAULT '%'");
    expect(MIG).toContain('ADD COLUMN IF NOT EXISTS runbook_ref text');
    expect(MIG).toContain('ADD COLUMN IF NOT EXISTS triage_hint text');
    expect(MIG).toContain(
      'UNIQUE (source_pattern, alertname_pattern, severity_pattern, job_pattern)'
    );
  });

  it('seeds a priority-140 (< 200) product_health route for openclaw login-bridge-probe with runbook and failed_checks triage', () => {
    const ruleMatch = MIG.match(
      /\(\s*(\d+)\s*,\s*'openclaw'\s*,\s*'OpenClawOperationalAlert'\s*,\s*'%'\s*,\s*'%\/api\/internal\/login-bridge-probe%'\s*,\s*'([^']+)'/
    );
    expect(ruleMatch, 'priority-140 openclaw login-bridge-probe rule must be seeded').not.toBeNull();
    const priority = Number(ruleMatch![1]);
    const incidentClass = ruleMatch![2];
    expect(priority).toBeLessThan(200);
    expect(incidentClass).toBe('product_health');
    expect(MIG).toContain('smarter-poker-commander/docs/runbooks/login-bridge.md');
    expect(MIG).toContain('failed_checks');
    expect(MIG).toContain(
      'ON CONFLICT (source_pattern, alertname_pattern, severity_pattern, job_pattern) DO UPDATE'
    );
  });

  it('preserves 4-arg reliability_classify for unscoped rules and adds 5-arg job-aware overload without ambiguity', () => {
    expect(MIG).toMatch(
      /CREATE OR REPLACE FUNCTION smarter_private\.reliability_classify\(\s*p_source text,\s*p_alertname text,\s*p_severity text,\s*p_resolved boolean\s*\)/
    );
    expect(MIG).toContain("AND c.job_pattern = '%'");
    expect(MIG).toMatch(
      /CREATE OR REPLACE FUNCTION smarter_private\.reliability_classify\(\s*p_source text,\s*p_alertname text,\s*p_severity text,\s*p_resolved boolean,\s*p_job text\s*\)/
    );
    expect(MIG).toContain("AND (c.job_pattern = '%' OR coalesce(p_job, '') ILIKE c.job_pattern)");
    // 5th parameter must not declare DEFAULT so 4-arg calls remain unambiguous
    expect(MIG).not.toMatch(/p_job\s+text\s+DEFAULT/i);
  });

  it('wires job-aware classification into intake/apply_signal and renders class runbook line in escalations', () => {
    expect(MIG).toContain('JOB-SCOPED ROUTE MATCHING (20261202180430)');
    expect(MIG).toContain(
      "coalesce(smarter_private.reliability_payload_id(v_labels, p_payload, ''jobname''), left(v_labels->>''job'', 120))"
    );
    expect(MIG).toContain("coalesce(p_scope->>''jobname'', p_evidence->''labels''->>''job'')");
    expect(MIG).toContain('reliability_class_runbook_line(i.id)');
  });

  it('revokes browser execution, includes rolled-back probes for all rewritten functions, and declares @live-proof', () => {
    expect(MIG).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.reliability_classify(text, text, text, boolean) FROM PUBLIC, anon, authenticated;'
    );
    expect(MIG).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.reliability_classify(text, text, text, boolean, text) FROM PUBLIC, anon, authenticated;'
    );
    expect(MIG).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.reliability_class_runbook_line(uuid) FROM PUBLIC, anon, authenticated;'
    );
    expect(MIG).toContain('-- @probe-for: smarter_private.reliability_class_runbook_line');
    expect(MIG).toContain('-- @probe-for: smarter_private.reliability_ingest_alert');
    expect(MIG).toContain('-- @probe-for: smarter_private.reliability_apply_signal');
    expect(MIG).toContain('-- @probe-for: smarter_private.reliability_render_escalation');
    expect(MIG).toContain("RAISE EXCEPTION 'probe-unwind';");
    expect(MIG).toMatch(/^-- @live-proof: \(SELECT /m);
  });

  it('no later migration drops or demotes the openclaw login-bridge-probe route back into monitoring_self or unclassified', () => {
    const later = migrationCorpus().filter((m) => m.name.slice(0, 14) > VERSION);
    for (const m of later) {
      expect(m.sql, m.name).not.toMatch(
        /DELETE\s+FROM\s+smarter_private\.reliability_alert_classes[\s\S]{0,200}login-bridge-probe/i
      );
      expect(m.sql, m.name).not.toMatch(
        /login-bridge-probe[\s\S]{0,200}'(monitoring_self|unclassified)'/i
      );
      expect(m.sql, m.name).not.toMatch(
        /DROP\s+COLUMN[^;]*\b(job_pattern|runbook_ref|triage_hint)\b/i
      );
    }
  });
});
