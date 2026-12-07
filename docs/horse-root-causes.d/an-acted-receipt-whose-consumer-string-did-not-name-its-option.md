---
legacy-id: P4
group: Process Defects
options: []
guards: [server/src/engine/everyShadowOptionKnowsItsActedReceipts.law.test.ts]
kind: process
---

### P4. An acted receipt whose consumer string did not name its option (PR #12454)

- Symptom: the generated acted-receipts table gave omahaFlopTurnBluffIsLinePriced source "unknown"; the lane's table had been hand-written as "ledger".
- Why: `HorseOptionActedReceipts.optionActedReceipts` attributes a receipt to an option only when the ledger receipt's consumer string names it; the new receipt's consumer did not.
- Guard: `server/src/engine/everyShadowOptionKnowsItsActedReceipts.law.test.ts` ("holds for every option the registry holds today"; "the watch's table is the ledger derivation") failed in the lane precheck before the push: the guard worked.
- Gaps: none. Never hand-edit `scripts/ops/horse-option-acted-receipts.json`; regenerate it (`npx tsx scripts/gen-horse-option-acted-receipts.ts` from server/).
