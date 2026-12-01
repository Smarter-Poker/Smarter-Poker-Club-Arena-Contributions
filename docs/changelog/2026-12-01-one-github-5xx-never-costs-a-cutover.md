# One GitHub 5xx Never Costs A Cutover

Date: 2026-12-01. Lane: release-custody. Source `scripts/ci/read-engine-prequalification.py`, proof `tests/operations/engine-prequalification.test.py` (`GitHubReadSurvivesOneServerError`).

## What Happened

Receiver run 46617252088 prepared the 04:00 Chicago cycle for 2a7944387c58, a build that was selected, prequalified and Backup certified. Its step "Require previously completed daytime qualification" read the selection archive once, GitHub answered `HTTP 503`, the reader exited 2 ("Qualification provenance unavailable") and every later job was skipped at 03:32, 28 minutes before the cycle. The release custodian re-ran the failed job by hand at 03:36 under runbook 7.2 (it had released nothing) and the same step passed unchanged.

## Why

`api()` and the archive download each called `gh api` exactly once. The Backup verdict path already retries a 5xx (2026-11-14, run 43565758486); the receiver's provenance reader never got the same treatment, so the one unprotected GitHub read sat on the critical path of every cycle.

## The Fix

Every GitHub read in the reader goes through one call, `gh_api`. A 500/502/503/504, a timeout or a network error is asked again up to three more times (2 s, 5 s, 10 s) inside that call. A 4xx fails at once. Every provenance check on the bytes that arrive (digest, size, single entry, cutoff, control and serving identity) is unchanged. No timer, watcher, second run or new release path.

## Hardening

- A 5xx, a timeout and a connection reset each answer on the second ask; a 404, 403 and 401 are asked once; a lasting 503 is asked four times and then fails.
- The reader source holds exactly one `"gh", "api"` call, so a new unprotected read fails the test.
- The worst case added to the step is bounded (under three minutes) and pinned.

## Method For The Next Agent

Follow `docs/ops/cutover-fix-verification-and-hardening.md`: audit the wiring line by line, prove the failure first on unmodified main, run the affected laws and operations tests, push through `scripts/agent-push.sh`, prove it on the first live run, and record the result. Keep implemented, tested, merged and live-verified apart.
