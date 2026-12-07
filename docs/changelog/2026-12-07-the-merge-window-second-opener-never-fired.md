# The merge window's second opener never fired, so it is reverted (2026-12-07)

PR #12876 (merged 18:05 UTC) made the completion of the engine receiver
("Auto-Deploy Hetzner Engine") start the migration merge window keeper through
a `workflow_run` trigger.

At the first cutover after it merged (13:00 Chicago), the receiver run
47891553963 completed at 19:06:23 UTC and GitHub created no keeper run: the
keeper workflow has zero `workflow_run` runs. The reason is in the receiver's
own run record: it is dispatched by Stage with the job token
(`actor` and `triggering_actor` are `github-actions[bot]`), and GitHub does not
start `workflow_run` workflows from such runs. The same is visible on every
other workflow that listens to the receiver: `deploy-monitoring.yml` and
`journal-reader-image.yml` have never had a `workflow_run` run, and
`gto-v31-qualification.yml` has had none since 2026-11-10;
`post-cutover-receipt.yml` fires for Stage completions only, never for the
receiver's.

A trigger that can never fire, documented as an opener, is worse than none
(CLAUDE.md 10.86), so #12876 is reverted whole. The 7-day measurement it made
still stands: of 52 admitted windows from 2026-11-30 to 2026-12-07 noon, one
(12-07 07:10) had no keeper and two (12-07 04:15 and 10:10) opened late by hand,
all after the Mac's :04 dispatch stopped. At 13:04 Chicago on 12-07 a :04
dispatch arrived again.

A working second opener has to be sent by something GitHub does start
workflows from (a schedule, a push, or a dispatch sent with a non-job token),
and the senders near the cycle hour are release-control files
(`stage-engine-release.yml`, `auto-deploy-hetzner.yml`), which only the release
custodian may edit.

Undo: revert this revert (it would again add a trigger that does not fire).
