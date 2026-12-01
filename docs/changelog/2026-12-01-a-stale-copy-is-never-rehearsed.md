# A Stale Copy Is Never Rehearsed

Date: 2026-12-01. Lane: release-custody. Source `scripts/release/copy-age.py`, called once by `.github/workflows/backup-engine.yml` (job `refresh`, step `due`); law `tests/a-held-migration-does-not-block-the-commit-below-it.law.test.ts`.

## What Happened

Two Backup runs refused a healthy build with `rollback_rehearsal_failed`, cause `from_never_dealt`: the engine came up live on the Backup copy in about 35 seconds and then committed no hand in the 300 seconds `wait_pretrial_dealing` allows.

| Run         | Start (UTC)      | Build        | Copy restored    | Copy age   |
| ----------- | ---------------- | ------------ | ---------------- | ---------- |
| 46305666542 | 2026-11-29 20:19 | 00d71d349ec6 | about 16:15      | about 4 h  |
| 46598193842 | 2026-12-01 07:26 | 5bb6ba724b63 | 2026-11-30 16:20 | about 15 h |

The first was left unexplained on November 29 and counted toward the missed 16:00 cycle. The second refused a build whose engine code is identical to the one serving production. Each build passed on the fresh copy the next run restored.

## Why

Both runs reused the copy (their `refresh` job took 53 and 32 seconds). `trials.jsonl` on the Backup host holds 29 swap trials from November 29 to December 1: every one on a copy under 90 minutes old dealt its first hand in 1 to 72 seconds (the oldest that passed was 87 minutes), and the only two on a copy hours old never dealt. A room copied hours ago is not the room production hands over at a cutover, so a rehearsal on it proves nothing either way. What inside the engine keeps an hours-old room from dealing within five minutes was not isolated; it does not need to be for the rig to stop asking the question.

## The Fix

When a certification is really going to run and the copy is older than 90 minutes, the `due` step restores a fresh copy first and says so (`STALE COPY: ...`). The decision lives in a checked-out script because the `due` step is at its size ceiling; the step calls it once and keeps its own value if the script cannot decide. The rule sits below the standing-success hand-back, so a keep-serving run that certifies nothing never exports production. The 04:00 freeze baseline keeps its frozen copy. An unreadable restore time changes nothing.

## Hardening

The law runs the real `due` step against fake hosts: 80 minutes is reused, 95 minutes, 4 hours and 15 hours are restored, a freeze baseline and an unreadable time are left alone, the rule is decided after the hand-back, the script is in the job's sparse checkout, and its limit is a constant no environment value can move.

## Method For The Next Agent

Follow `docs/ops/cutover-fix-verification-and-hardening.md`: audit the wiring line by line, prove the failure first on unmodified main, run the affected laws and operations tests, push through `scripts/agent-push.sh`, prove it on the first live run, and record the result. Keep implemented, tested, merged and live-verified apart.
