# A certification request has a deadline (2026-12-04)

In Post-Deploy E2E run 47233216590, the Client browser verification step
"Prepare the isolated row-delivery target" started at 00:37 UTC and was
still running at 02:20, when the job hit its 120-minute limit. GitHub
cancelled the whole job, and a cancelled job keeps no log. Every result the
job had produced was lost, along with any record of where it stopped.

`scripts/ci/production-e2e-account.mjs` bounds all of its own loops and
freeze waits. The waits it did not bound were its requests: every fetch to
production, and the two direct database connections, had no deadline. Now
they all do:

- Every request goes through `deadlineFetch`, which stops after 120 s with
  an error naming the method and path. An abort does not count as a
  transient failure, so a write whose outcome is unknown is reported and
  never replayed.
- Both `pg` clients carry `connectionTimeoutMillis` (30 s) and a client
  `query_timeout` (180 s). The client limit is above the 120 s server
  `statement_timeout`, so the server still answers first.

The script serves 38 workflow steps across 10 workflows, and the deadline
covers every one of them. Pinned by
`tests/unit/productionE2EAccountRequestsHaveADeadline.test.ts`.
