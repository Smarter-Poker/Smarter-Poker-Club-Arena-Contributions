# tests/attention-hardening-suite-20261202.law.test.ts

Enforces the 2026-12-02 hardening migration invariants: `monitoring_self` alert classes for new detectors, `otp_verify_rate` in `fn_sp_daily_metrics_compute`, false-positive rule detection (`noisy_digest_rule`) in `fn_sp_digest_attention`, structured Arm 7 diagnostics in `fn_ca_alarm_drill`, `stale_unverified` auto-reconciliation and 60s unreachable-hand closure in `reliability_proved_source_resolution` and `reliability_tick`, and zero trigger DDL on hot-path `smarter_private.hand_submission_dispositions`.
