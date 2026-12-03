/**
 * LAW: ATTENTION AUDIT HARDENING (2026-12-03)
 *
 * Guards the 3 audit-discovered root-cause database fixes in migration
 * 20261203082941_attention_audit_drift_mirror_otp_cohort_noisy_firing.sql:
 *   1. smarter_private.reliability_proved_source_resolution proves
 *      financial-alerts drift_incident:* mirrors by verifying both the resolved
 *      public.financial_alerts row and its referenced public.ca_drift_incidents row.
 *   2. public.fn_sp_daily_metrics_compute computes otp_verify_rate over the exact
 *      same deduplicated real-human user_id cohort (bounded in [0, 1]).
 *   3. public.fn_sp_digest_attention noisy_digest_rule filters ev.status = 'firing'
 *      and requires 100% informational review agreement (info_reviews = count(*)).
 *   4. Zero hot-table trigger DDL in this migration.
 */
import { describe, expect, it } from 'vitest';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

const MIG_NAME = migrationNames()
  .filter((n) => n.endsWith('_attention_audit_drift_mirror_otp_cohort_noisy_firing.sql'))
  .at(-1);
if (!MIG_NAME) throw new Error('attention audit hardening migration is missing');
const MIG = migrationText(MIG_NAME);

describe('attention audit hardening (2026-12-03)', () => {
  it('proves financial-alerts drift_incident mirrors through both financial_alerts and ca_drift_incidents', () => {
    expect(MIG).toContain('cc5da615996f1c1d515d25c069ef7cea');
    expect(MIG).toContain('b449642c56c74e93fd1e36b646055b41');
    expect(MIG).toContain("i.alertname LIKE 'drift_incident:%'");
    expect(MIG).toContain('^financial-alerts:drift_incident:.*:[0-9a-fA-F-]{36}$');
    expect(MIG).toContain('^Closed with drift incident ([0-9a-fA-F-]{36}):');
    expect(MIG).toContain("d.closure_basis IS DISTINCT FROM 'aged_out_unverified'");
  });

  it('computes otp_verify_rate on the exact deduplicated real-human OTP cohort', () => {
    expect(MIG).toContain('3f877738265ef889849f3a9ac60f586f');
    expect(MIG).toContain('4fc33dfbc5d2d4b7d930f2729f14997c');
    expect(MIG).toContain('SELECT DISTINCT l.user_id');
    expect(MIG).toContain('JOIN hu ON hu.id = su.user_id');
    expect(MIG).toContain('max_degraded_run');
  });

  it('restricts noisy_digest_rule to firing events with 100% informational reviews', () => {
    expect(MIG).toContain('8bb67d6e7b3b08fcf4cb7d25cd1852ca');
    expect(MIG).toContain('941061751e1edd89a19130f0e7cbc9ee');
    expect(MIG).toContain("AND ev.status = 'firing'");
    expect(MIG).toContain(
      "AND count(*) FILTER (WHERE ev.investigation_status = 'informational') = count(*)"
    );
  });

  it('contains zero trigger DDL on hot tables', () => {
    expect(MIG).not.toMatch(/\b(CREATE|DROP)\s+TRIGGER\b/i);
    expect(MIG).not.toMatch(/ON\s+smarter_private\.hand_submission_dispositions/i);
  });
});
