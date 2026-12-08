# The pre-push migration gate runs the install-budget check CI runs (2026-12-08)

## What broke

Migration `20261208134440_the_midway_free_buy_watch_expects_the_addon_rule_and_project.sql`
(first pushed at `6ec1bf30c`) passed the local pre-push hook, then failed the required
`Client Unit Tests (vitest)` check: `tests/unit/aMigrationFitsTheInstallBudget.test.ts`
("every migration from the cut-over on is free of the known budget killers") refused its
probe, which called `public.fn_sp_midway_free_buy_watch(now())` and so read the live
production window inside the install transaction. The fix was trivial (a 1970 fixture clock),
but the round trip through CI cost the migration its merge window.

## Why

`.husky/pre-push` runs `scripts/ci/check-new-migration-law-invariants.mjs` for new or
modified migrations. That gate checked banned dashes and ran the law tests that name the
touched functions, but never asked `scripts/ci/migration-cost-shape.mjs`, the module that
both CI's required test and the applier (`apply-recorded-migration.mjs`) use to refuse a
migration that cannot fit the install budget. The rule existed in two places that run after
the push and in none that run before it.

## Fix

The gate now imports `isCostChecked` and `migrationCostRisks` from
`scripts/ci/migration-cost-shape.mjs` (no re-implementation) and, for every new or modified
migration against `origin/main` (or `--files`), calls them exactly as the CI test does
(file name, whole SQL). Any reason blocks the push and is printed verbatim, which is the text
CI's assertion would show. It runs with `--no-vitest` too, since it is static.

Before (origin/main gate, the `6ec1bf30c` bytes):

```
[new-migration-law-gate] 1 new migration(s), 3 function(s), 7 referencing law test(s).
exit=0
```

After:

```
[new-migration-law-gate] BLOCKED: migration does not fit the install budget. ...
  20261208134440_...sql: calls background watcher/sweep routine public.fn_sp_midway_free_buy_watch(...) at install time with a live current/lookback clock argument ...
exit=1
```

The merged bytes (`1899d821a`, fixture clock) pass the new gate.

## Pinned

`tests/new-migration-prepush-law-gate.law.test.ts`: a fixture migration whose probe calls a
watcher with `now()` is refused by `installBudgetRefusals` with exactly
`migrationCostRisks`' reasons, the CLI exits 1 printing them (and passes the fixture-clock
version), and the gate is pinned to import the rule from the module CI uses. The three new
cases fail on the previous gate.
