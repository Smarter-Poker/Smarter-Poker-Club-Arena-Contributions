# The DDL-guard rehearsal never guesses

**Date:** 2026-12-03
**Found:** sweeping the items from incident `b5780288`'s report (incident `7a93c2e4`, MergedMigrationNotInstalled), alongside `838c2142`

## What happened

`20261203051228_bankroll_challenge_25_to_1k_stand_alone_tracker.sql` (#12603) merged green. Production refused it at install with `migration_adds_a_shared_write_to_the_hand_path`, and the four migrations behind it waited six hours until #12624 fixed the file.

The pre-merge job "Production's DDL guards pass before merge" had said:

```
exact install on production's schema ...: not-installable - migration refused:
02:18:13 America/Chicago is inside the nightly release schema freeze (23:45-04:15 America/Chicago)
20261203051228_...sql: ok (decided by the static half)
```

The rehearsal re-creates production's event triggers on a throwaway copy. One of them refuses by the time of day. It refused the file for that reason alone, the exact install never ran, the hand-path guard never saw the file, and the verdict fell back to the static half and printed **ok**: a check that could not tell, reporting a pass (CLAUDE.md 10.86).

## What was already fixed, and what was not

#12625 (another lane, 09:46 Chicago) stopped arming the two release-freeze triggers it named and made the hand-path guard's error a refusal. The shape stayed open:

- **A refusal from any armed trigger the checker does not list still became "not-installable → static → ok".** Measured on main: a `fn_cash_rake_provenance_law_guard` refusal (a real content guard, armed on production since 2026-11-18) reads **ok**.
- **Three more state or session guards were armed on the copy:** `ca_release_freeze_refuses_mgmt_api_ddl` (the third release-freeze guard) and `ca_backup_export_refuses_ddl` / `_drops`. The mgmt-API guard was also listed as a *refusing* guard, so if the copy ever held an active freeze row, an overnight pull request would turn red because of the time of day.

## The fix (`scripts/ci/migration-guards-before-merge.mjs`)

- `NOT_REHEARSED` adds `ca_release_freeze_refuses_mgmt_api_ddl`, `ca_backup_export_refuses_ddl` and `ca_backup_export_refuses_drops`.
- `REFUSING_GUARDS` adds `fn_cash_rake_provenance_law_guard` and drops the mgmt-API freeze guard.
- New `NON_REFUSING_EVENT_FUNCTIONS` names the nine logging and rewriting functions that used to appear only in a comment.
- `classifyExact`: a RAISE from an armed function in **neither** list returns `unclassified-guard`, and `verdict` fails the file with "classify it". It no longer falls back to the static half.
- The job summary lists every armed trigger in neither list as **UNCLASSIFIED**.

All 24 of production's event triggers in `public` and `smarter_private` (read live, 2026-12-03) now classify.

## Hardening

`tests/a-ddl-guard-rehearsal-never-guesses.law.test.ts`:

- scans every migration for the event triggers it leaves defined, and requires each to be classified in the same pull request;
- requires every clock, session or state guard to be skipped;
- checks that no function sits in both lists;
- pins the three verdicts: an unclassified refusal fails, a known refusal fails, and a logger error stays not-installable.

The existing exact-list pin in `a-migration-passes-productions-ddl-guards-before-merge.law.test.ts` moves with the change.

## Noted, not changed

`smarter_private.fn_ca_release_freeze_refuses_mgmt_api_ddl` exists on production but no migration defines it, and it carries a hard-coded override for one custodian session (`ca.release_freeze_override = 'custodian-013U37bXHqy'`). It is a release control. Recording it byte-exact and retiring the session-specific override belongs to the release custodian's lane, inside a merge window.
