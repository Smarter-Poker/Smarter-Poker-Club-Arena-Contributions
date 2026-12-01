# A Refusal Is Never Repeated On The Copy That Produced It

Date: 2026-12-01. Lane: release-custody. Source `server/standby/standby-engine.sh` (`cmd_certify`), law `tests/a-failed-rehearsal-names-its-cause-and-spends-the-copy.law.test.ts`.

## What Happened

| Run         | Build        | Copy restored (UTC) | Verdict                                     |
| ----------- | ------------ | ------------------- | ------------------------------------------- |
| 46624797773 | ee91a05a21b5 | 10:22               | refused, hand_gap_unintended_delay_exceeded |
| 46632269767 | f055146634b8 | 10:22 (reused)      | refused, hand_gap_unintended_delay_exceeded |
| 46628060459 | ee91a05a21b5 | 11:45 (fresh)       | certified                                   |

Neither refused build changed the engine: both carry the same server code as 2a7944387c58, which was certified at 08:16 and is serving production. Every slow hand in both refusals was on one table of the 10:22 copy (37dc02e9, NLH 0.05/0.10 Classic Main 2): it lost seats from 7 to 4 and waited an extra 1.5, 4.6 or 7.6 seconds before about half its hands. On the fresh copy the same table dealt on time (110 samples, none over). Production showed no change in between-hand delay across the same hours. What put that table in that state inside the 10:22 copy was not isolated; the copy was replaced before it could be read further.

## Why It Repeated

O30 (2026-11-26) spends the copy after a failed rehearsal, so the next run restores. A soak refusal did not, so the second build was judged in the same room and inherited the same table.

## The Fix

Any refusal that is not a failed rehearsal now spends the copy too, with cause `certificate_refused` and its reasons. The next build is judged on a fresh copy: a real fault fails again there, and a fault that lived only in one captured room does not follow the next build. The certificate for the refused build is unchanged.

## Hardening

The law pins the block after the last check that can refuse and before the reasons are frozen, runs `mark_copy_spent` with the refusal reasons, and reads back `restoreValidated: false`, which the workflow's copy stamp reads as never restored.

## Method For The Next Agent

Follow `docs/ops/cutover-fix-verification-and-hardening.md`: audit the wiring line by line, prove the failure first on unmodified main, run the affected laws and operations tests, push through `scripts/agent-push.sh`, prove it on the first live run, and record the result. Keep implemented, tested, merged and live-verified apart.
