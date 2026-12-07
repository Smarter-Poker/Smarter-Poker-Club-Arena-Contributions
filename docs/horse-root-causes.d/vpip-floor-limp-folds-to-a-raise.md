---
group: Preflop And The VPIP Floor
options: [vpipFloorLimpFoldsToARaise]
guards: [aVpipFloorLimpFoldsToARaise.law.test.ts]
---

### vpipFloorLimpFoldsToARaise

- Symptom: PLO5 thirty-hand tables: of 2,144 floor limps that faced a raise, 306 called (14.3%) and 1 re-raised, with hands the unfloored brain folds.
- Why: `vpipFloorLimpOnly` made the limp (`vpipFloorLimpOnlyStep`) and kept no memory of it; when the pot was raised the whole preflop brain ran again on a hand it had just folded for one big blind. Class K8.
- How it got there: dac0fbe7b1b8 (#11290, 2026-11-18) built the limp-only floor as a stateless step.
- Fix: the hand remembers its own floor limp (`ownVpipFloorLimpThisHand`, set by the table engine and the Lightning host) and that limp folds to any raise.
- Guard: `aVpipFloorLimpFoldsToARaise.law.test.ts` (real production nodes): "the limp itself: on, the floor's limp carries the mark; off it never does". Bypass: fails.
- Gaps: none found.
