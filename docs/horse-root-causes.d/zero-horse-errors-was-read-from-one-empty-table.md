---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    tests/unit/horseErrors.test.ts,
    tests/unit/aHorseErrorIsWrittenAndReadEndToEnd.pg.test.ts,
    tests/unit/horseOptionShadowWatch.test.ts,
    tests/unit/shadowReadReport.test.ts,
  ]
---

### "Zero Horse Errors" Was Read From One Table That Has Never Held A Row

- Symptom: every "zero Horse errors" this lane reported (switch watches, shadow readbacks, handoffs) was the row count of `public.horse_error_log`. Read on 2026-12-08: the table holds 0 rows and has held none since it was created. In the window from 2026-12-07 22:00Z to 2026-12-08 17:30Z, where that count read 0, the flush receipts held 38 fires of failing features: `option_shadow_stage_self_disabled_seen` 19, of which `option_shadow_holdemTournamentIcmCacheIsTableShared_stage_self_disabled_seen` 16 (16 workers, 3 releases) and `option_shadow_holdemPremiumFourBetIsOneSize_stage_self_disabled_seen` 3. The running engine's fallback and legalizer counters read 0.
- Why and how it got there: the table became a rollback trigger before anything wrote it; a writer was added on 2026-11-24 (`services/HorseErrorLog.ts`) for four kinds of event only (a rejected FAST decision, a legalizer correction, the same on a Lightning turn, a dead worker shard). Everything else that names a failure is a telemetry feature in `horse_brain_flush_receipts`, and the live fallback counters are in `/metrics` and reset at each cutover. Each reader counted the table on its own (`horse-option-shadow-watch-lib.mjs` its own SELECT, `shadow-read-report-lib.mjs` its own subquery plus a narrower feature list from the daily telemetry table), so nothing made a reader look at all three, and the one test of the writer replaced the database with an array, so no insert into a real table had been observed either.
- Fix: one shared read, `readHorseErrors` in `scripts/ops/horse-errors-lib.mjs`, returns three sources apart and a combined verdict: (1) `horse_error_log` occurrences in the window; (2) the fires in `horse_brain_flush_receipts` in the window of every feature holding `_failed`, `_threw`, `exception`, `illegal`, `alarm`, `breaker`, `config_error`, `self_disabled`, `execution_fallback` or `horse_error_log_write_exception_seen`, with how many receipts the window holds; (3) the live `/metrics` counters `poker_horse_decision_fallbacks_total` and `poker_horse_legalizer_degraded_total` with the process start time. ERRORS when any source shows one; UNKNOWN when none does but a source was not read or the window holds no receipt; CLEAN only when all three were read and are zero. The shadow watch and the shadow read report call it and no longer count the table themselves; `scripts/ops/horse-errors.mjs --since <time>` is the same read on its own (exit 0 CLEAN, 1 ERRORS, 3 UNKNOWN). Tooling only: no engine source changes.
- Guard: `tests/unit/horseErrors.test.ts` (a planted failing feature with an empty `horse_error_log` is reported as ERRORS; each source alone is ERRORS; a source not read is UNKNOWN, never a zero; no script under `scripts/ops` reads `horse_error_log` except the shared read, and both runners call it). `tests/unit/aHorseErrorIsWrittenAndReadEndToEnd.pg.test.ts` (the real writer inserts a row for each of its four call sites into the table built by the repository's migration on a scratch PostgreSQL, as the service role, and the shared read reads them back; a refused insert is a counted write failure that the read reports).
- Gap (open): the trial and readback VERDICT rules are unchanged (an occurrence in `horse_error_log` is DIRTY or a rollback reason; the receipt and `/metrics` sources are printed with their own `HORSE_ERRORS=` line). Whether a failing receipt feature of another option should make an option's watch DIRTY is the lane lead's ruling and is not made here.
- Gap (open): `scripts/sql/variety-drain-live-check.sql` and `scripts/audit/cash-floor-health.py` still count `horse_error_log` on their own (a SQL file and a Python audit outside this lane's readers; neither can call the JavaScript read).
