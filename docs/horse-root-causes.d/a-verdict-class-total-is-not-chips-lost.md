---
legacy-id: P15
group: Process Defects
options: []
guards: [none]
kind: process
---

### P15. A verdict class total is not chips lost (selection on the price's own error)

- Symptom: after the two-street price (P13), the PLO hand audit still claimed about 4 times more for its "missed bet" class than the same decisions realised against matched alternatives (96-hour WooWoo set: 50,051 bb claimed against +13,030 +- 2,083 realised; one-street 54,609 against +4,954 +- 2,142), "missed raise for value" and "called too light" had the wrong sign against realised chips, and lanes and handoffs quoted class totals (for example "+41k bb of missed bets") as chips the Horses lost.
- Why (SCORER2 job B, 2026-12-01, graded FAIL): a verdict class is a SELECTED set. A decision enters it when the best of four or five priced options beats the taken action by more than the tolerance, so every member was chosen partly on the price's own error (the maximum over options plus a threshold), and the alternative is never observed for that hand. The job measured the realisation of every branch from realised chips and priced the taken action with it: the LEVEL became right (the calibrated price of the taken action was within 2 SE of realised in 33 of 38 street x action x equity-band cells on the 96-hour set), yet every class stayed inflated on that set and on the held-out Nov 20-25 set (3,556 hands, 27,924 decisions: "missed bet" 32,185 bb claimed against +8,979 +- 1,396 realised). A per-branch calibration cannot remove a selection effect. The calibrated price was not shipped.
- Rule (lead-12 ruling, 2:00 PM CST Dec 1): a verdict class total is never quoted as chips lost; only a matched realised number is (the realised alternative-minus-taken in the same cell and equity band, with its SE). The audit's report says so at its top (owned by the noise-corrected-gap change that follows this one).
- Fix in progress (SCORER2 job C): each priced gap is reduced by its own standard error (equity sampling, measured fold cell, realisation cell) before the tolerance test, in new columns, graded on hands the build never saw (bars hashed before building).
- Guard: until job C passes its grading, class totals are information about where to look, not evidence; the accepted replay bars (verdict-only law; fold to call priced one-street 2x; check to bet priced two-street 2x plus the realised bars; no priced credit for call to raise or resizes) stand.
