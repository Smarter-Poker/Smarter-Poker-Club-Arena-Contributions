# Heavy-job queue: a just-released counter mutex is retried, not read as a broken queue (2026-11-29)

Found when `tests/unit/heavyJobQueue.test.ts` ("admits at most SLOTS jobs at
once, in FIFO order") failed a required Client Unit Tests shard on PR #12447,
a change that does not touch the queue.

## Cause

`hq_lock` takes the ticket-counter mutex with `mkdir`. When `mkdir` failed it
looked again: a mutex still there meant "held, wait"; no mutex at all meant
"the queue folder is unusable", so the job failed open and ran without a
ticket. But no mutex on the second look is also what a holder releasing it
between the two looks produces. The job then ran unqueued beside the one it
should have waited for: on the Mac, two heavy jobs launched together could
both run; in the test, the third job starts the moment the second job's ticket
file appears, while the second still holds the mutex, so it hit the window and
the wait for three tickets timed out.

## Fix

A missing mutex in a queue folder that exists and is writable is retried (on
the same 0.1 s / 300-try budget). Only a missing or unwritable queue folder
still fails open, as before.

## Pinned by

`tests/unit/heavyJobQueue.test.ts`, "a mutex released between the attempt and
the check is retried, never read as a broken queue": a shim `mkdir` refuses
the mutex once without creating it. It fails on the old lock (the job reports
the queue unavailable and runs unqueued) and passes on the fix.
