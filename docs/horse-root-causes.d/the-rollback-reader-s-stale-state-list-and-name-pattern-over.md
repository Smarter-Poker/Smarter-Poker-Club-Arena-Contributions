---
legacy-id: P10
group: Process Defects
options: []
guards: [server/src/engine/everyShadowOptionKnowsItsActedReceipts.law.test.ts]
kind: process
---

### P10. The rollback reader's stale state list and name-pattern over-match

- Symptom: the 1 AM rollback read (READ-0101CT) reported 27 "acted receipts while SHADOW" for the aces option; the lead ordered a hand-by-hand check; the double count of changed shadow counters read 51 instead of 30.
- Why (VAL2, `l12-val2/BUILD.md`): the reader matched receipts by a hand-written regex per option, and the aces regex also matched the base-engine receipt `omaha_reraise_by_position_aces_committed` (a pre-existing V94 rule); its changed-counter regex matched both `_changed` and `_changed_person`; it read switch states only for a hard-coded option list, with `updated_at` as the only transition (no history, no worker pickup lag).
- Fix (lane script `l12-val/rollback-read.mjs` with `state-attrib.mjs`): states and transitions from the switch audit, the pickup span from the workers' `option_switch_<opt>_<state>_seen` rows, acted names from `scripts/ops/horse-option-acted-receipts.json` (the ledger derivation), exact counter names with the person counters as subsets, and a self-check header.
- Guard: the reader is lane tooling; its acted names come from the table guarded by `server/src/engine/everyShadowOptionKnowsItsActedReceipts.law.test.ts`.
- Gap: the reader is not in the repository, so no repository test pins it. Committing it as an ops script with a fixture test is the closing step.
