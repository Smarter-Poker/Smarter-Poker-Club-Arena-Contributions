# The client certificate keeps its log (2026-12-04)

Starting with the run at 2026-12-03 03:04 UTC, eleven Post-Deploy E2E
"Client browser verification" jobs in a row hit their 120-minute job
deadline while still inside "Run the specs that need a deployed page". A job
cancelled at its deadline keeps no log, runs no fixture cleanup and gives no
verdict. So none of the eleven recorded what it was doing, and
PostDeployVerificationIncomplete (incident 838c2142) fired on every one.

Measured from 2026-11-28 to 2026-12-03:

- The deployed-page step took 68 to 96 minutes on the runs where it
  finished.
- The steps before it took up to 24 minutes on the cancelled runs, and the
  steps after it take about 2 minutes.
- The next run that finished (job 144753724867) spent 86 minutes in the step
  and 108 minutes on the whole job, so a 120-minute deadline left almost no
  margin.

Changes:

- The deployed-page step is bounded at 115 minutes. An overrun now fails that
  step by name and keeps its log, and every step after it still runs.
- The job deadline is now 150 minutes. That covers the step bound, the longest
  measured setup time and a reserve for the report and cleanup steps.

Pinned by `tests/the-client-certificate-keeps-its-log.law.test.ts`. The
existing job-deadline pin in `tests/ubuntuAptMirror.test.ts` moved to 150 in
the same commit.
