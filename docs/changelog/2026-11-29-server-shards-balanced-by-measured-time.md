# Server Shards Are Balanced By Measured Time

**Problem.** Engine release prequalification and the pull-request `Server Engine` check both split the server suite into eight shards. Vitest splits by file count. On main `287742ac2a16` (run `46282656817`) every shard held about 339 files, but the summed test time per shard ran from 637 to 1,825 seconds. The run took as long as its slowest shard: 20 minutes 4 seconds, while the fastest finished in 8 minutes 28 seconds.

**Change.** `server/vitest.config.ts` uses a sequencer that places each file by its measured duration (`server/src/testing/measuredShards.ts`, table `server/src/testing/measuredTestDurations.json`): longest first, each to the shard carrying the least. Shards that run named work alone first (prequalification shards 5 and 7, pull-request shard 2) start with a head start so they are handed less.

**What does not change.** No test, assertion, timeout, shard count or workflow. Only which shard a file runs in. No release-control file.

**Safety.** The assignment is a pure function of the file list and the committed table, so all eight jobs of a run agree and every file runs in exactly one shard. `tests/unit/serverShardsAreBalancedByMeasuredTime.test.ts` proves that over the real file list for both workflows. A file the table does not name is still placed. An unreadable table falls back to Vitest's own split.

**Expected effect (from the table, to be confirmed on the first hosted runs).** Per-shard summed test time goes from 637-1,825 seconds to about 1,200 seconds each. Modelled wall time per shard is about 14 minutes, against 20 for the slowest today.

**Keeping it true.** When a shard drifts slow, refresh the table from recent passing runs:

```
node scripts/ops/refresh-server-test-durations.mjs <run-id> <run-id> <run-id>
```

If the by-name steps move (retained historical qualification, loaded census proof), update the `preload` block in the table: seconds of work that runs alone, times 2,500.
