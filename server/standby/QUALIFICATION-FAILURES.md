# Qualification failures preserve their cause

## Cause

The qualification driver runs Node checks alongside native PostgreSQL probes.
When one worker failed, it signaled cancellation and terminated active child
processes before its Future could finish. A terminated sibling could therefore
finish first. The coordinator reported that sibling's SIGTERM error instead of
the assertion that initiated cancellation.

Required CI run 48295696365 exposed this ordering in the existing
`test_fail_fast_terminates_active_popen_subprocesses_immediately` regression.
The driver and test were unchanged from a previously passing protected build.

## Fix and hardening

One first-failure record is shared by a qualification's Node track, native
track, and nested native probes. Each worker records its original exception
under a lock before publishing cancellation or terminating children. A failed
Future is then attributed to that recorded cause, followed by the existing
cleanup and rethrow. An independent qualification receives a fresh record.

The coordinator still propagates its own interruption. The change preserves
immediate child termination, queued-work cancellation, both container-removal
passes, process deregistration, and every qualification budget and assertion.
It changes the failure reported; it does not turn a failed qualification into
a certificate.

## Regression proof

`test_qualify_tournament_freeze_fixes.py` deterministically makes a cancelled
sibling finish before the originating worker, for both Node-origin and nested
native-probe-origin failures. It requires the original exception and cause,
and verifies that active children are gone. The existing subprocess termination
regression retains its original error assertion and timing bound.

Run the complete Python suite through the maintained `tests/dr-posture.test.ts`
entry, or directly with:

```sh
python3 -B -m unittest discover -s server/standby -p test_qualify_tournament_freeze_fixes.py
```
