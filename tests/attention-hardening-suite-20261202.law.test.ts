/**
 * LAW: ATTENTION HARDENING SUITE (2026-12-02)
 *
 * Guards all 6 database hardening enhancements in migration
 * 20261202223843_attention_hardening_metrics_reliability_drill_dispositions.sql:
 *   1. Explicit monitoring_self alert classes for DailyDigest.noisy_digest_rule,
 *      DailyDigest.tour_sources_stale, and TourLayoutDriftSuspected.
 *   2. Dedicated otp_verify_rate metric in fn_sp_daily_metrics_compute(date).
 *   3. False-positive digest rule detector (noisy_digest_rule) in fn_sp_digest_attention.
 *   4. Structured Arm 7 subject diagnostics (selected_user_id, selected_club_id, sqlstate)
 *      in fn_ca_alarm_drill().
 *   5. Auto-reconciliation of proved stale_unverified incidents (drift-incidents,
 *      sp-daily-digest, local.%-runtime) and 60s unreachable-hand closure in
 *      reliability_proved_source_resolution & reliability_tick (with zero triggers or
 *      DDL locks on hot-path smarter_private.hand_submission_dispositions).
 */
import { describe, expect, it } from 'vitest';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

const MIG_NAME = migrationNames()
  .filter((n) => n.endsWith('_attention_hardening_metrics_reliability_drill_dispositions.sql'))
  .at(-1);
if (!MIG_NAME) throw new Error('attention hardening suite migration is missing');
const MIG = migrationText(MIG_NAME);

describe('attention hardening suite (2026-12-02)', () => {
  it('registers explicit monitoring_self alert classes for all new hardening detectors', () => {
    expect(MIG).toContain("'DailyDigest.noisy_digest_rule'");
    expect(MIG).toContain("'DailyDigest.tour_sources_stale'");
    expect(MIG).toContain("'TourLayoutDriftSuspected'");
    expect(MIG).toContain(
      'ON CONFLICT (source_pattern, alertname_pattern, severity_pattern, job_pattern) DO NOTHING'
    );
  });

  it('adds otp_verify_rate to fn_sp_daily_metrics_compute with exact pre/post pins', () => {
    expect(MIG).toContain('c932a574b496b1743e7d921e2bb96fee');
    expect(MIG).toContain('3f877738265ef889849f3a9ac60f586f');
    expect(MIG).toContain("'otp_verify_rate'");
    expect(MIG).toContain('max_degraded_run');
  });

  it('adds noisy_digest_rule false-positive detector to fn_sp_digest_attention', () => {
    expect(MIG).toContain('b79ec1ce568b5089b2a5f1e4982d2b65');
    expect(MIG).toContain('8bb67d6e7b3b08fcf4cb7d25cd1852ca');
    expect(MIG).toContain("'noisy_digest_rule'");
    expect(MIG).toContain("ev.alertname <> 'DailyDigest.noisy_digest_rule'");
  });

  it('adds structured Arm 7 subject diagnostics to fn_ca_alarm_drill', () => {
    expect(MIG).toContain(
      '-- @replaces-md5: public.fn_ca_alarm_drill()=9d2425809e906bbd58bff14ce3f8babf'
    );
    expect(MIG).toContain('a3b31564bc4b8306d0f1053478170e7b');
    expect(MIG).toContain("'selected_user_id', c_cert_user");
    expect(MIG).toContain("'selected_club_id', c_midway_club");
    expect(MIG).toContain('GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE');
  });

  it('auto-reconciles proved stale_unverified incidents and unreachable hands in reliability_tick without hot-table trigger DDL', () => {
    expect(MIG).toContain('5632e498e4c0bab2a7b55f3d34af3e3e');
    expect(MIG).toContain('cc5da615996f1c1d515d25c069ef7cea');
    expect(MIG).toContain("i.source='drift-incidents'");
    expect(MIG).toContain("proof->>'kind' IN ('verified_fixed','local_runtime_resolved')");
    expect(MIG).toContain('7e7653706e188585571981e5a44c671b');
    expect(MIG).toContain('1107cc06fc5087cf0f905ea2934821db');
    expect(MIG).toContain("'stale_verified_reconciled'");
    expect(MIG).toContain("'unreachable_hands_resolved'");
    expect(MIG).toContain('public.fn_ca_resolve_landed_unreachable_hand_alerts()');
    expect(MIG).not.toMatch(/\b(CREATE|DROP)\s+TRIGGER\b/i);
    expect(MIG).not.toMatch(/ON\s+smarter_private\.hand_submission_dispositions/i);
  });
});
