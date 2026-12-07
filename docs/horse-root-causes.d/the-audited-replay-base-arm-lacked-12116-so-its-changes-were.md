---
legacy-id: P11
group: Process Defects
options: []
guards: [none]
kind: process
---

### P11. The audited-replay base arm lacked #12116, so its changes were charged to another option

- Symptom: the repository replay rows of `omahaRiverBetPriorReadsHisFrequency` read "fixed 0 / newly wrong 1" on both sets, and the option was kept ON as Evidence NOT MET.
- Why (REGRADE, `l12-regrade/BUILD.md`): in the lane replay the base arm `off` was the OLD switch rows without `omahaFacingBetPriorIsPeopleMeasured` (#12116), and the scored arm added #12116 and the option together. The one newly wrong decision was #12116's change (receipt `omaha_people_prior_priced`); the option itself changed 0 audited decisions (arm with the option against arm with #12116 only: identical on every node of both sets, 869 and 2,697 decisions).
- Fix: re-graded as served (base = the live rows, which carry #12116) and the authority doc corrected on WIRING's docs branch.
- Guard: `server/scripts/audited-node-option-replay.ts` and the scorer declare each arm's option set (the README's replay rule); the scorer cannot tell whether the base arm is the serving set.
- Gap (open): no check compares a replay's base arm with the switch rows that were live at the time. Closing step: the replay reads the live switch snapshot as its base by default, and the row records the snapshot's audit id.
