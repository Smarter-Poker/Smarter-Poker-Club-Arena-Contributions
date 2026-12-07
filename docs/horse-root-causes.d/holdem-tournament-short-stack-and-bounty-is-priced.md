---
group: NLH Tournament Parity, Short-Stack/PKO, Table-Shared ICM Cache And Aggression Registration (2026-12-06)
options: [holdemTournamentShortStackAndBountyIsPriced]
guards:
  [
    server/src/engine/aHoldemTournamentParityIsPriced.law.test.ts,
    server/src/engine/aHoldemTournamentParityIsFast.law.test.ts,
  ]
---

### holdemTournamentShortStackAndBountyIsPriced

- Symptom: in NLH tournaments at <=25bb facing a non-all-in raise, `HorsePreflop.ts` used a static `jamCallThresh` (`0.72` / `0.85`) blanket bar with no call branch, causing non-blind jam-best and flat-best errors; all-in calls omitted exact PKO bounty chip overlay and continuous tight-jammer range shrinkage; `payJumpBubbleFactor` and `postflopWagerPayoutPrice` returned `null` / `'unknown'` in PKO events; and a hard `!tightOpener` block stopped light 3-bets even against openers folding 96.5% to 3-bets.
- Why and how: legacy push/fold heuristics pre-dated the precomputed 169x169 equity table and `IcmModel.bountyChipEquivalence` (classes K6, K7), and tight-opener respect blocked all bluff 3-bets unconditionally instead of conditioning on `raiserFoldTo3Bet`.
- Fix (`server/src/engine/HorseHoldemTournamentShortStackBounty.ts`, wired into `HorsePreflop.ts`, `HorseHoldemTournamentAllInCall.ts`, and `HorseLogic.ts`, default OFF): deterministic all-seat <=25bb EV(fold, call, jam) retiring `jamCallThresh`; exact PKO bounty chip overlay, PKO-weighted bubble factors, and continuous tight-jammer range shrinkage; and deterministic EV-priced light 3-bets/squeezes conditioned on recency + lifetime `raiserFoldTo3Bet` (never firing when unread).
- Guard: `server/src/engine/aHoldemTournamentParityIsPriced.law.test.ts` and `server/src/engine/aHoldemTournamentParityIsFast.law.test.ts`.
- Gaps: ships dark at shadow cap pending live shadow & held-out replay grading.
