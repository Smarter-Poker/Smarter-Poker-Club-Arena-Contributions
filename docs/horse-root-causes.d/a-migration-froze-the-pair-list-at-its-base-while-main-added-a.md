---
legacy-id: P18
group: Process Defects
options: []
guards:
  [
    tests/unit/horseOptionPairsMatchTheDatabase.test.ts,
    tests/the-pair-list-is-checked-on-the-merge-result.law.test.ts,
  ]
kind: process
---

### P18. A migration froze the pair list at its base while main added a pair (#12509 after #12505; main red)

- Symptom: from 2026-12-02 22:10:37Z (4:10 PM CST), when #12509 merged, `tests/unit/horseOptionPairsMatchTheDatabase.test.ts` failed on main and on every pull request (Client Unit Tests shard 6). The database pair function `fn_ca_horse_option_pairs()` of migration 20261201194358 held five pairs; `PAIRED_OPTION_PARENTS` on main held six. A writer that calls the database directly (the delivery wrapper) could have switched `omahaTurnBetPriorIsPotTypeSplit` up with its leader `omahaFacingBetPriorIsPeopleMeasured` down. No such write happened (that option has no switch row).
- Why: #12509 (opened 2026-12-01 20:57Z, head 6251a191) copied `PAIRED_OPTION_PARENTS` into SQL as it stood on its base. #12505 merged at 2026-12-01 22:11:11Z and added the sixth pair to `PAIRED_OPTION_PARENTS`. Each PR was correct on its own base. CI checks out the pull request HEAD (`ci.yml`: `ref: github.event.pull_request.head.sha`), not the merge result, and #12509's checks had finished (21:31Z) before #12505 merged, so nothing ran the test on main plus #12509 until main itself. The lead's merge gate (lane tool `merge-gatecheck-l9.sh`) does merge main and the head locally, but it ran only seven server option-gate laws, not this root unit test. Class (K10): a migration freezes a repository list at its base, and the check that compares the two runs only on the base.
- How it got there: the pair list was made single-sourced in the repository (#12464) and then copied into the database (#12509) with a test that compares the copies; a test is only as current as the tree it runs on.
- Fix: #12561 (lead-13, migration 20261202223138, open at this writing): `fn_ca_horse_option_pairs()` returns all six rows; the set function reads the pairs through it.
- Guard (2026-12-02, lead-13 worker KIT): `.github/workflows/the-pair-list-matches-main-on-the-merge-result.yml` runs on every pull request that touches a migration or `scripts/ops/horse-option-switch-lib.mjs`: it checks out the head, merges the current `origin/main` into it and runs `horseOptionPairsMatchTheDatabase` on that merge result, so a PR whose pair migration differs from main's pair list fails before merge whichever of the two PRs merges first, provided its checks run after the other merged. `tests/the-pair-list-is-checked-on-the-merge-result.law.test.ts` pins the workflow (its paths, the merge of `origin/main` before the test, the test file); mutation-checked. For merge time the lead's merge jobs use the lane gate `plo-lead7-01TLQer8/l13-kit/merge-gatecheck-l13.sh` (the l9 gate plus `tests/unit/horseOptionPairsMatchTheDatabase.test.ts` on main + head).
- Gap (open): checks that ran before another PR changed the pair list stay green until they run again; only the merge-time gate (a lane tool) sees that case. The repository setting "require branches to be up to date before merging" would close it; it is a branch-protection setting, not changed here.
