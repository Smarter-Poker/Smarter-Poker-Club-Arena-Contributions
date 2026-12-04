# tests/a-certification-waits-for-github-to-list-its-run.law.test.ts

2026-12-04 (found verifying incident 838c2142): certify-production looked for the Post-Deploy E2E certification run 12 times, 5 s apart, and failed two sealed releases (2026-12-02 16:04, 2026-12-04 01:15) for runs GitHub listed 128 s and ~300 s later; the receiver, lost-App-answer and Backup lookups wait to measured deadlines through one shared `wait_for`, the job outlives every wait, and a miss reports that it could not tell.
