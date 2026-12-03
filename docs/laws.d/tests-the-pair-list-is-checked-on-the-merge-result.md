# tests/the-pair-list-is-checked-on-the-merge-result.law.test.ts

The workflow .github/workflows/the-pair-list-matches-main-on-the-merge-result.yml runs on every pull request that touches a migration, scripts/ops/horse-option-switch-lib.mjs or the pair test, checks out the head, merges the current origin/main into it and only then runs tests/unit/horseOptionPairsMatchTheDatabase.test.ts, so a pair migration written on an old base cannot pass while main's pair list differs. Root cause and history: docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md P18 (#12509 after #12505, main red on 2026-12-02).
