# 2026-12-02 - Needs Your Attention (4): Root Causes, Fixes & Hardening

This changelog records why each of the four 2026-12-01 Needs Your Attention items broke, how it was fixed at its authoritative source, and which guards prevent regression.

## 1. `LocalScraperRuntimeFailure` (events `451406`, `451429`)

- **What happened:** On 2026-12-01 at 12:51:32Z and 13:35:30Z, release restarts (`launchctl kickstart -k`) SIGKILLed the PokerAtlas runner after launchd's 5 s default `ExitTimeOut` before the runner's 10 s `STOP_GRACE_SECONDS` could stop its child process group. The orphaned collector held the writer lock for 96 s, causing the replacement collector to exit 0 (`daemon_exited_0`). World Hub PR `#3496` (`6f5af02f0fb`) already fixed the root cause (`ExitTimeOut = 30` across all 4 collector plists, verified installed live via `launchctl print`), and the supervisor emitted matching `:resolved` recovery twins (`451414`, `451436`) after 15 continuous healthy minutes. Yet the digest still reported `0 of 2 verified fixed (no verified fix yet)`.
- **Why the system allowed it:** `public.fn_sp_original_alert_proof(bigint)` had resolved-twin proof branches for `alertmanager` (`alertmanager_resolved`) and `openclaw` (`openclaw_recovery_twin`), but no branch for `source LIKE 'local.%-runtime'` even though `fn_sp_digest_attention` already defined the exact `local.%-runtime` `:resolved` twin protocol.
- **Why nothing caught it sooner:** Earlier `LocalScraperRuntimeFailure` alerts had been closed manually via `investigation_status = 'verified_fixed'`, masking the missing automated proof branch.
- **Fix & guard:** Migration `20261202192940` adds a strict `local_runtime_resolved` branch to `public.fn_sp_original_alert_proof` requiring exact `source`, `alertname`, `event_key || ':resolved'`, `payload->>'resolves' = original.event_key`, monotonic `last_received_at`, and `resolved_at >= original.received_at`. Hardened by `tests/attention-four-root-causes-20261202.law.test.ts` (LAW 1).

## 2. Two Open Drift Incidents Past Deadline (`9addcac6`, `d08c1f49`)

### 2A. `fn_ca_alarm_drill` (`9addcac6-e54e-4ecc-be56-ba59de95bc7e`, `alarm-drill-unarmed:2026-11-30`)

- **What happened:** Arm 7 (`delete_journals_burn`) threw `original_promo_winnings_requirement_must_be_resolved_before_leaving_club` before the burn trigger ran, leaving the weekly drill unarmed and its drift incident open past deadline.
- **Why the system allowed it:** `fn_ca_alarm_drill()` filtered out club-level `BEFORE DELETE` triggers (Deep Stack Society) and seated horses, but omitted row-level `BEFORE DELETE` triggers (`ca_promo_profit_source_membership` and `trg_union_owner_membership_is_kept`). When the first ordered horse (`florenciasid9ba`) held an active unresolved promo profit custody grant, the delete guard refused arm 7. Additionally, passing drill runs never closed prior open `alarm-drill-unarmed:%` incidents.
- **Why nothing caught it sooner:** The weekly drill runs once per week on Monday at 11:07 UTC, and promo profit custody had not yet landed on the first ordered horse during the Nov 23 run.
- **Fix & guard:** Migration `20261202192940` excludes subjects with active unresolved promo profit custody or union owner membership from `fn_ca_alarm_drill()` subject selection (without bypassing any delete guard) and resolves open `alarm-drill-unarmed:%` incidents with `closure_basis = 'verified_remeasured'` whenever a complete drill run passes every arm (never auto-closing critical `alarm-drill-failed:%` silent-detector incidents). Hardened by `tests/attention-four-root-causes-20261202.law.test.ts` (LAW 3) and `tests/unit/theDrillSkipsProtectedClubsAndAProvenJobClearsItsFailure.test.ts`.

### 2B. `ServerTableEngine.authoritative_hand_unreachable` (`d08c1f49-f17b-481a-9995-719d9fe8b4e4`, alert `7e595f42`, table `83217d78`, hand `#61500474`)

- **What happened:** During the 2026-11-30 09:25Z PGRST002 outage (fixed at its source by PR `#12449`), hand `#61500474` failed all 13 retention attempts, moved zero chips, was recorded as `disposition = 'disposed'` (`submission_id IS NULL`) in `smarter_private.hand_submission_dispositions`, and the successor engine resumed cleanly with committed hand `#61500479` 40 s later. The alert and drift incident remained open past their deadline.
- **Why the system allowed it:** `public.fn_ca_resolve_landed_unreachable_hand_alerts()` (called every 20 minutes by `sp_ca_resolve_settled_financial_alerts_in_pages`) only resolved hands present in `public.hand_atomic_commits`, ignoring hands authoritatively disposed without commit.
- **Why nothing caught it sooner:** Previous unreachable-hand incidents had retained and later committed via a successor, so the unretained-disposed branch was never exercised until the 178 s PGRST002 outage blocked `fn_ca_retain_hand_submission` for all 13 attempts.
- **Fix & guard:** Migration `20261202192940` adds a strictly guarded second loop to `public.fn_ca_resolve_landed_unreachable_hand_alerts()` resolving open alerts only when `hand_submission_dispositions` proves `disposition = 'disposed'` and `submission_id IS NULL`, zero rows exist in `hand_submissions` / `hand_atomic_commits` / `hand_history` for that hand, and a later committed hand (`hand_number > r.hand_number`) proves the successor resumed the table. Hardened by `tests/attention-four-root-causes-20261202.law.test.ts` (LAW 2).

## 3. `phone_verification_low` (alert `451856`)

- **What happened:** Daily digest raised `Only 0 of 2 eligible new players verified their phone (2 skipped the offer)` on 2026-12-01 when both new signups explicitly saw `/hub/verify-phone` and clicked "Skip For Now" (`phone_prompt_dismissed_at` written, 0 OTP codes sent, 0 OTP failures). All 15 `DailyDigest.phone_verification_low` alerts since 2026-10-26 were false positives with healthy OTP delivery.
- **Why the system allowed it:** After phone verification became optional (2026-10-07), `fn_sp_digest_attention` kept its pre-optional trigger `v_elig >= 2 AND v2 < v_elig * 0.5`, treating 2 voluntary skips on a 2-signup day identically to an OTP outage.
- **Why nothing caught it sooner:** Prior alerts were closed one-by-one as `historical` / `informational` ("low-volume player choice, not a defect") instead of fixing the rule in `fn_sp_digest_attention`.
- **Fix & guard:** Migration `20261202192940` updates `fn_sp_digest_attention` so `phone_otp_send_failed` still pages on any single OTP send failure, while `phone_verification_low` fires when either players requested 3+ OTP codes and 0 verified (`otp_codes_sent >= 3 AND verified = 0`) OR a meaningful cohort (`phone_verify_min_eligible`, default 5+) with non-skipped attempts falls below `phone_verify_min_rate`. Hardened by `tests/attention-four-root-causes-20261202.law.test.ts` (LAW 4).

## 4. `tour_sources_stale` (`BORGATA 8 days, error`)

- Fixed and hardened in Smarter-Poker-World-Hub (`scripts/tour_stealth_scraper.py`, `scripts/test_tour_stealth_scraper.py`, `docs/runbooks/pnm-local-collectors.md`) and installed into the SSD2 `pnm/tours` production runtime.
