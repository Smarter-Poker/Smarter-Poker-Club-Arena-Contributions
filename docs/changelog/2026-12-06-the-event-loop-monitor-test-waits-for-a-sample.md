# The event-loop monitor test waits for a sample instead of sleeping 45 ms

**2026-12-06, engine cutover custody.**

## What happened

Engine prequalification run 47747482170 (commit 8f12002fc1ba, 22:11 Chicago)
failed one test and nothing else:

`src/observability/eventLoopMonitor.test.ts > samples non-negative event-loop
delay percentiles in milliseconds`: `expected 0 to be greater than 0`.

The commit did not touch the monitor. The next two commits passed the same
stage, so no cutover lost its build, but a failed stage disqualifies a commit
and the same thing can cost a cycle its only candidate.

## Cause

The monitor's histograms sample every 20 ms
(`monitorEventLoopDelay({ resolution: 20 })`). The test slept a fixed 45 ms
and then required at least one sample: room for two samples at best. On a
runner busy with seven other qualification shards none landed.

Not reproduced locally: eight runs of the old test under CPU starvation in a
2-core container all passed. The cause is read from the numbers above and the
log, not from a reproduction.

## The fix

Test only. Each of the six fixed sleeps is replaced by `sampled(now)`, which
polls every 20 ms until the monitor has recorded a sample in the all-time and
the live window, for at most 5 s. With a fake clock it polls at the instant the
live window began, so polling never rotates a window. No assertion changed.
