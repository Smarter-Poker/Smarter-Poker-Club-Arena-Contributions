---
group: Preflop And The VPIP Floor
options: [omahaAcesReraiseWhenCommitted]
guards: [anOmahaAcesReraiseWhenCommitted.law.test.ts]
---

### omahaAcesReraiseWhenCommitted (PR #12423)

- Symptom: aces facing a 3-bet or more in the commit zone (the pot re-raise leaves at most the pot behind) were flat-called 22.7% +/- 2.3 (PLO4, n 321) and 24.0% +/- 2.1 (PLO5, n 417); 69 commit-zone calls in the 7.8 hours before the switch-on, 0 in the first hour after it.
- Why: no rule asked whether a call of aces leaves a stack that can be played behind; the preflop chain kept the call where the re-raise commits the stack. Class K6.
- How it got there: the measured aces re-raise (`omahaAcesReraiseMeasuredRule`) prices the raise against the call by frequency, not by commitment.
- Fix: `HorseOmahaAcesCommittedReraise.ts`: a final call of aces in the commit zone becomes the pot re-raise (the all-in when it is the stack).
- Guard: `anOmahaAcesReraiseWhenCommitted.law.test.ts` "in the decision (seeded census): every call of aces that the committing re-raise replaces becomes a re-raise the validator admits". Bypass: fails.
- Gaps: the census is seeded synthetic states, not recorded nodes; it reaches the decision, so it is kept as is.
