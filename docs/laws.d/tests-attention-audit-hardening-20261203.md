# tests/attention-audit-hardening-20261203.law.test.ts

Guards the 2026-12-03 audit-hardening migration invariants: `financial-alerts` `drift_incident:*` mirror proof in `reliability_proved_source_resolution`, deduplicated same-cohort `otp_verify_rate` in `fn_sp_daily_metrics_compute`, strict `status = 'firing'` and 100% informational review check in `fn_sp_digest_attention`'s `noisy_digest_rule`, and zero hot-table trigger DDL.
