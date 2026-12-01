# The player record's hooks name every value they read (2026-12-01)

**Why:** client ESLint runs only at commit, where a `react-hooks/exhaustive-deps` warning passes. The player record, Player Statistics, two record cards and the account carrier had collected six such warnings: the stale-closure class behind Player Management's refresh bugs.

**Fixed without behaviour change:**

- `MemberManagementPage`: the pure wallet-row helpers moved to module scope; `withdrawRecordAccess` is a callback keyed on the wallet scope and read through a ref by the read and authority lanes, so their dependencies are unchanged.
- `PlayerStatisticsPage`: a redundant `user?.id` dependency dropped (`scopeKey` carries it).
- `MemberAssignAgent`, `MemberCreditEditor`: the read counters bumped on cleanup are held in locals.
- `useProfileAccountSync`: `announceScope` is a callback keyed on the account.

**Hardened by:** `tests/unit/playerRecordHookDependenciesAreComplete.test.ts` runs ESLint on the five files in every CI build and fails on any hook-dependency warning (it flags all six originals). 581 tests touching these files pass unchanged.
