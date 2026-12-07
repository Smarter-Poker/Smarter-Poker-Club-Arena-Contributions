---
group: Over-Folding In PLO
options: [omahaFlopRaiseIsPriced]
guards: [HorseOmahaFlopRaisePriced.realHands.law.test.ts, anOmahaFlopRaiseIsPriced.law.test.ts]
---

### omahaFlopRaiseIsPriced (PR #12240)

- Symptom: on 8 real heads-up flop raises against a person the first build priced the pot raise highest on all 8 and resized only 3; before 2026-11-27 the bettor's range was the pooled every-player table.
- Why: (1) the range came from `HorseOmahaMeasuredBettorRange`, every player's shown wagers (mostly Horse play), class K1; (2) every raise row that leaves a stack behind was multiplied by the flop realization factor, which shrank the difference between two sizes of one raise below the error margin (root cause D2 of the 2026-11-26 audit), class K5.
- How it got there: `HorseOmahaMeasuredBettorRange` came in with ad8d1e8f19c7 (#12085, 2026-11-26); the realization discount was applied to the size choice by the first build of #12240.
- Fix: the range is people-only (omahaFlopRaisePeopleRange) and sizes are compared without the realization discount and the margin.
- Guard: `HorseOmahaFlopRaisePriced.realHands.law.test.ts` "off keeps the raise; on decides the graded action kind" (bypass: fails); `anOmahaFlopRaiseIsPriced.law.test.ts` LAW 6 "the rule reads no pooled every-player table" and "which size: raise sizes are compared without the realization discount and without the margin".
- Gaps: none found.
