# Engine tests cannot be broken by a change nobody ran them on

2026-12-07

## What went wrong on 2026-12-06

Two engine tests failed engine prequalification overnight, and each one would
have kept every engine build from being certified until somebody repaired it
by hand.

1. A client-only pull request (#12814) changed one line of
   `src/services/TableService.ts`. An engine test read that line. The server
   suite does not run on a pull request that never touches the server, so
   every check was green and the break showed up on the next engine commit
   (repaired in #12828).
2. An engine test seated a horse that is off shift from 05:00 to 15:00 UTC and
   used a fake clock that started at the real time, so it was red from 11 PM
   to 9 AM Chicago and green all day (repaired in #12856).

Both repairs fixed one test. This change removes the two ways it happened.

## What changed

**The list of client files the engine suite reads now exists and is
measured.** `scripts/ci/server-tests-client-inputs.json` names each client
file a `server/src` test reads (18 files, 19 tests today). The CI classifier
runs the server suite when a pull request changes one of them. A setup file
in the server suite
(`server/src/testing/aServerTestThatReadsClientSourceIsRegistered.ts`) fails
any engine test that reads a client file missing from the list and prints the
line to add, so the list cannot fall behind. If the list cannot be read, every
client change runs the server suite.

**Two engine laws no longer scan the whole client tree from the server
suite.** `HorseDailyDecisionGradeChipsInTruth.law.test.ts` and
`theReconcilerTrustsWhatItCanProve.law.test.ts` each walked all of `src/`.
Their client half moved to
`tests/the-client-names-nothing-the-engine-suite-forbids.law.test.ts`, which
runs when the client changes and reads its needles from the engine laws
themselves.

**A fake clock must set a time.**
`scripts/ci/check-server-test-determinism.mjs` now refuses a new
`vi.useFakeTimers()` in a file that never sets the time (`vi.setSystemTime`,
a `now:` option, a `Date.now` spy). 165 existing files (334 calls) are
recorded in the closed baseline and may only shrink.

## How it was checked

- The list was built from a recorded run of the 309 engine tests that read
  files and mention the client tree; the pull request's own eight server
  shards run the whole suite with the setup file enforcing, so a read the
  recording missed fails there with the line to add.
- The 21 reader tests and the two moved laws pass with the list enforced.
- `tests/the-server-suite-runs-when-a-client-file-it-reads-changes.law.test.ts`
  pins the list, the classifier and the setup file;
  `tests/server-test-determinism.law.test.ts` pins the fake clock rule.

## Not in this change

The 165 grandfathered files have not been proved independent of the time of
day. A run of the whole engine suite with the clock moved 13 hours is in
progress; anything it finds is repaired separately.

## The push gate counts a setup file as read by every test

`scripts/ci/prepush-engine-related-count.mjs` decides whether the push gate
runs the engine tests related to a change locally or leaves them to the
required hosted engine check (above 300 tests). It followed imports only, so
a change to a server setup file (listed in `server/vitest.config.ts`
`setupFiles`, which `vitest related` treats as read by every test) counted 0
related tests and the gate then ran the whole engine suite locally. It now
counts every server test for a change to the config, a setup file, or
anything a setup file imports, which hands that run to the hosted check that
already runs the whole engine suite on the same commit.
