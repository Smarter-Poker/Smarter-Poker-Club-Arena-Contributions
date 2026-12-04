# A sealed release's certification waits for GitHub to list its run

**Date:** 2026-12-04
**Found:** verifying incident `838c2142` across the 19:00 Chicago cutover of 2026-12-03 (receiver run 47237105718)

## What happened

The 19:00 cutover **sealed** (`ENGINE_RELEASE_RESULT=sealed`, target `955b1299`, the first release to carry #12635's journald provisioning). Its post-seal job "Dispatch Exact Cross-Artifact Production Certification" then went red:

```
01:15:54 Production E2E dispatch accepted for exact engine component 955b1299...
01:17:15 ##[error]GitHub accepted the exact certification event but no correlated post-deploy E2E run appeared.
```

GitHub created that run, `47242698390` (`repository_dispatch`, carrying the exact nonce), at **01:20:58**, about five minutes after accepting the event. The same thing happened after the 2026-12-02 15:31 UTC release, whose run was listed 128 s late.

## Root cause

`certify-production` looked for the receiver 12 times, 5 s apart (60 s). Measured over the last 23 releases, GitHub lists the run **2–7 s** after the POST, except in degraded windows: **128 s** (2026-12-02 16:04) and **~300 s** (2026-12-04 01:15). The budget was sized to the latency usually seen, with no room for GitHub's own queue (CLAUDE.md 10.86 rule 4). Then it reported "no run appeared", a confident answer it could not know. The Backup acceptance check (8 × 5 s) and the lost-App-answer lookup (6 × 5 s) in the same step had the same fixed counts.

## The fix (`.github/workflows/auto-deploy-hetzner.yml`, `certify-production`)

- One bounded `wait_for SECONDS CMD` polls every 10 s, for `SECONDS/10 + 1` looks. It is a counted loop (the estate-app law forbids unbounded polls), and the measured latencies sit beside the constants.
- **Receiver:** `RECEIVER_WAIT_S=900`. **Backup acceptance:** the same 900 s. **Lost App answer:** `LOST_ANSWER_WAIT_S=180` before a second send, so a slow listing cannot start a duplicate receiver.
- A miss now says what it actually knows. It names the send time and the wait, and says the run may still appear, the job cannot tell, and that is not a pass.
- `timeout-minutes` goes from 8 to 40, so the job outlives its worst case (lost-answer + receiver + Backup, ~36 min). The engine is already sealed, so the longer wait costs runner time only.

## Hardening

`tests/a-certification-waits-for-github-to-list-its-run.law.test.ts`:

- no fixed `seq` count and no unbounded loop in the step;
- the deadlines clear the worst measured latency;
- the job timeout covers every wait;
- the miss message says it could not tell;
- **runs the shipped `wait_for`** under `set -euo pipefail`: it finds a run listed on the third look, gives up empty, survives a failing lookup, and takes exactly `30/10 + 1 = 4` looks.

`the-estate-app-starts-the-next-cycle.law.test.ts` keeps its pin on Stage's unchanged six-look loop and pins the receiver's new bounded `wait_for`. Its executed send scenarios (refused App, late listing, both refused, read identity) all still pass.

## Not changed

Stage's own `start-backup-as-estate-app` lost-answer lookup (6 × 5 s) is a pre-release control in a different workflow, and the same latency could start a duplicate Backup there. It is left for the release custodian's merge window. This change touches only post-seal reporting.
