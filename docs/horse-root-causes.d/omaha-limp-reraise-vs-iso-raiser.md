---
group: Preflop And The VPIP Floor
options: [omahaLimpReraiseVsIsoRaiser]
guards: [anOmahaLimpReraiseVsIsoRaiser.law.test.ts, aLimpReraiseIsAReferenceReturn.guard.test.ts]
---

### omahaLimpReraiseVsIsoRaiser (PR #12243)

- Symptom: people isolate a limp 65.5% of the time in PLO5 (1,137) and fold to a 3-bet 0 of 786; a zero-equity isolation raise over a Horse limp won +0.42 +/- 0.18 bb (n 734) and +1.26 +/- 0.36 (n 175).
- Why: after the floor ruling every limper folds to a raise, and no rule priced a strong limp's re-raise against a habitual isolator. Class K6.
- How it got there: a consequence of vpipFloorLimpFoldsToARaise (the owner ruling stands; this option does not touch the floor limp).
- Fix: `HorseOmahaLimpReraise.ts`: a strong first-in hand limps and re-raises the isolation, priced on his own isolation rate, in position or with a rundown.
- Guard: `anOmahaLimpReraiseVsIsoRaiser.law.test.ts`, `aLimpReraiseIsAReferenceReturn.guard.test.ts`. Bypass: 10 tests fail.
- Gaps: the law is synthetic plus seeded states; the real-node replay was vacuous (owed from live people reads). Not closed: no audited node exists yet.
