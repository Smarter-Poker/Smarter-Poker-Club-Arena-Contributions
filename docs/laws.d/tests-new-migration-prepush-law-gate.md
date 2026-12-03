# tests/new-migration-prepush-law-gate.law.test.ts

`scripts/ci/check-new-migration-law-invariants.mjs` runs in `.husky/pre-push` before `ca_heavy_slot()` to catch banned dashes and referencing migration-corpus law tests locally in seconds before waiting in `heavy-queue` or CI.
