# tests/operational-alert-emitters-match-original-alert-proof.law.test.ts

Every operational alert source family recognized by the daily digest (`financial-alerts`, `alertmanager`, `local.%-runtime`, `sp-critical-pager`, `weekly-payout`, `owner-operational-notifications`, and `verified_fixed`) must have a strict verification branch in `public.fn_sp_original_alert_proof(bigint)`.
