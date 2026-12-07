# A quiet cycle still starts the next one

2026-12-07

## What happened

The 10:00 Chicago cutover on 2026-12-07 had no owner and did not run. The
engine kept serving the 07:00 build; nothing new was waiting to ship.

A cycle is prepared only by a Stage run created inside its election window
(start - 130 to start - 30 minutes). Between 07:50 and 09:30 nothing created
one:

- nothing merged to main between 04:26 and 10:00;
- the 07:00 cycle's post-seal Backup had nothing to certify and ended before
  the window opened, so its completion elected nothing;
- GitHub delivered no scheduled Stage run (it delivers about four of 96 a
  day);
- the operator fallback, a cron on the owner's Mac Studio, did not run: the
  Mac was off from 00:41 until it rebooted at 10:08.

This was the gap the 2026-11-27 change listed as still open.

## What changed

The Stage run that owns a cycle now holds once, until two minutes after the
next cycle's election window opens, and looks. If no Stage run can own the
next cycle and no Backup whose completion would elect is still running, it
sends one Backup of main as the estate App, titled
`Backup after keep-serving <cycle>`. That Backup plans nothing and ends in
about a minute (or certifies main's newest build if one is waiting), and its
completion is the event the election already admits. So every cycle with an
owner gives the next cycle one, without a push, a schedule or the Mac.

- `scripts/release/next-election-keeper.py` decides (plan, decide); it reads
  the election rule from `scripts/release/cycle-without-outcome.py`.
- `.github/workflows/stage-engine-release.yml`: jobs `next-election-evaluate`
  (read-only, no secret) and `next-election-dispatch` (github-app-main, one
  POST as the estate App, nothing without an App token). Both cannot fail the
  run, and nothing in the cutover path needs them.
- Three existing laws list Stage's jobs and the estate App senders; they now
  name the two new jobs.

## How it was checked

- `tests/a-quiet-cycle-still-starts-the-next-one.law.test.ts` runs the script
  on the 2026-12-07 timeline (send), with an owner already present, with an
  electing Backup running, with a job-token Backup running (does not count),
  with unreadable lists, before the window and near its cutoff, and on the
  daily policy; and pins the two jobs.
- The 41 test files that read the Stage workflow pass except for pre-existing
  environment failures that fail the same way on unchanged main.

## Not proved here

The first live hold happens on the first cycle after this merges. The custodian
checks its "Next Election" summary line on that run.
