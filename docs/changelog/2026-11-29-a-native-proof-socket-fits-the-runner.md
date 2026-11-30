# A native proof's socket fits the runner

**Found:** 2026-11-29, delivering the weekend table cap (20261129223443, PR #12433).

The weekend proof passed on the agent's machine and failed on the hosted runner
with `pg_ctl: could not start server`. Nothing in the proof was wrong. A proof
that puts its throwaway PostgreSQL under the checkout's `work/` folder listens on
`work/<prefix><8 random>/<dir>/.s.PGSQL.5432`. On the runner the checkout is
`/home/runner/work/Smarter-Poker-Club-Arena/Smarter-Poker-Club-Arena`, so the
prefix `hc-weekend-` came to 108 characters, one past the 107 a Unix socket path
holds. The agent's own TMPDIR is short, so the local run could not see it, and
`hc-popular-` (PR #12435) was the same length. Both prefixes were shortened
(`hc-wk-`, `hc-pop-`).

**The guard:** `tests/a-native-proof-socket-fits-the-runner.law.test.ts` measures
every proof that defaults to `work/` at the runner's own path, on the agent's
machine, so the next long prefix fails in seconds before push instead of after a
CI cycle. It refuses to pass if it finds fewer than the eight proofs it guards
today, so a scan that silently matches nothing cannot read as green.
