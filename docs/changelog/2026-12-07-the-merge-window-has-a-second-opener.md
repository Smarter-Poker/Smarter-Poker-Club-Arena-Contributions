# The migration merge window has a second opener (2026-12-07)

## What happened

The required status "Migration merge window" opens 10 to 27 minutes after each
three-hourly engine cycle (04:15 to 04:27 at the 04:00 anchor). It is opened by
a keeper run of `migration-merge-window.yml`. GitHub's own schedule drops most
ticks on this repository, so since 2026-11-26 the dependable opener has been a
clock on the Mac Studio that dispatches the keeper at :04 of every cycle hour
(`ops/openclaw/ca-migration-merge-window-open.json`).

On 2026-12-07 the 04:15 window did not open by itself.

## What GitHub's run history shows (REST, 2026-11-30 00:00 to 2026-12-07 10:40 Chicago)

60 due cycles. Runs of the keeper workflow by event: 75 hand or clock
dispatches, 371 pushes, 32 scheduled.

- **The :04 dispatch arrived for 57 of 60 cycles, every one from 11-30 01:04
  through 12-07 01:04, at :04:01 or :04:02. It did not arrive at 04:04, 07:04
  or 10:04 on 12-07.** Why it stopped cannot be read from GitHub and the Mac
  cannot be reached from here; nobody should assume a cause.
- 12-07 04:15 window: first keeper 04:21:10 (a hand dispatch). Opened six
  minutes late.
- 12-07 07:10 window: no keeper run of any kind overlapped it. Nothing opened
  it. No pull request event or push arrived in it either.
- 12-07 10:10 window: first keeper 10:11:41 (a hand dispatch).
- The 01:10 slot never holds a keeper (8 of 8 days): the :04 dispatch arrives
  and ends in a minute because the policy admits no window then. That is by
  design and is not a miss.
- Before 12-07, one window was held late (12-03 01:10 slot, not admitted
  anyway) and none of the admitted windows was missed.
- GitHub's schedule delivered 32 runs of about 336 due ticks (two an hour) in
  the seven days, about one in ten.

So the window depended on one opener, and when that opener stopped, a quiet
morning with no merges had nothing else.

## The fix

The engine receiver ("Auto-Deploy Hetzner Engine") finishes every cutover a few
minutes after the cycle hour: 04:06:03 and 07:07:41 on 12-07, between :06:03
and :07:41 on all nine cutovers of 12-06 and 12-07. That is before the window
opens and inside the keeper's 25-minute horizon. Its completion now starts the
keeper workflow (`workflow_run`, types `completed`, branch `main`) in a new
mode `on-cycle`, which takes exactly the decision a push takes: hold a window
that is open or near, one closing sweep just after one, nothing otherwise.

Both of the 12-07 windows that had no punctual keeper would have been held from
before their first minute.

What it is not:

- Not a timer and not a watcher: no schedule was added
  (`tests/no-workflow-gains-a-new-timer.law.test.ts` is unchanged and green).
- It does not open anything the policy does not admit, sends no dispatch and
  reads nothing from the run that triggered it; like every trigger of this
  workflow it runs the default branch's script.
- It does not touch the release: the receiver, Stage and the maintenance policy
  are not edited. `scripts/ci/release-control-paths.mjs` classifies neither
  changed file as a release control.
- It is bound to its sender: both jobs run for a `workflow_run` event only when
  the triggering run's file is `.github/workflows/auto-deploy-hetzner.yml`, in
  this repository, started by `repository_dispatch`
  (`tests/unit/aJobTokenCannotStartTrustedWork.law.test.ts`, which caught the
  first draft without it).
- It joins the single `keeper` concurrency group with `cancel-in-progress`
  false, so it waits behind a running keeper and cancels nobody (the 2026-11-27
  failure, where keepers cancelled each other, is pinned by the existing law
  and a new check).

What it does not cover: a cycle with no cutover has no receiver run (the
receiver ran for 15 of about 27 cycles from 12-04 to 12-07). For those the :04
clock, pushes, pull request events and the schedule remain the openers, as
before. The Mac's clock still needs someone with access to it to find out why
it stopped: `openclaw cron runs --id 471acb81-41ba-43cf-ab5c-5008874e1633`.

## Proof

`tests/a-migration-merges-only-inside-its-install-window.law.test.ts`, new
block "the window does not depend on one opener": the trigger names the
receiver by the receiver's own `name`, the keeper group is unchanged, the
receiver's two real completion times on 12-07 decide `keep` with the window
opening inside the horizon, a receiver run away from any window decides
`none`, and the schedule is still the two backstops.

Not proven here: that GitHub delivers the `workflow_run` event for the
receiver. That can only be seen on main after merge, at the first cutover:
`gh api "repos/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/workflows/migration-merge-window.yml/runs?event=workflow_run&per_page=5" --jq '.workflow_runs[] | [.created_at, .conclusion] | @tsv'`

## Undo

Revert this commit: the `workflow_run` trigger, the `on-cycle` line of the run
step and the `on-cycle` mode go away together. Nothing else depends on them.
