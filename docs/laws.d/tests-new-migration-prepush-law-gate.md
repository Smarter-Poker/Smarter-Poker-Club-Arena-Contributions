# tests/new-migration-prepush-law-gate.law.test.ts

`scripts/ci/check-new-migration-law-invariants.mjs` runs in `.husky/pre-push` before `ca_heavy_slot()` to catch banned dashes and referencing migration-corpus law tests locally in seconds before waiting in `heavy-queue` or CI.

Since 2026-12-08 it also runs `migrationCostRisks` from `scripts/ci/migration-cost-shape.mjs` (the module CI's `tests/unit/aMigrationFitsTheInstallBudget.test.ts` and the applier use) on every new or modified migration and refuses the push with CI's exact reasons, so a probe that calls a watcher with `now()` is caught before the push instead of in the required check.
