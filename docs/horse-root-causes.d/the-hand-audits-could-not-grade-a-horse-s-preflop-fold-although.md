---
legacy-id: P12
group: Process Defects
options: []
guards:
  [
    tests/horse-audit-own-cards-are-horses-only.law.test.ts,
    tests/horse-dealt-hole-cards-stay-private.law.test.ts,
  ]
kind: process
---

### P12. The hand audits could not grade a Horse's preflop fold although its cards were recorded

- Symptom: the 96-hour WooWoo audit (`l12-woo96`, 2026-12-01) left 4,402 Horse preflop folds ungraded ("no own cards stored"), and earlier audits graded folds only at node level ("no single fold can ever be called a mistake").
- Why (PREFLOP, `l12-preflop/BUILD.md`): the cards were never missing. Since 2026-11-20 19:12Z every Horse's dealt cards for every hand are kept in the private Horse dealt-cards table (migration 20261120014240, #11511), written after the hand is accepted, Horses only, service role only; on 2026-11-30 it held 1,051/1,051 NLH, 666/666 PLO4 and 3,871/3,871 PLO5 Horse seats of people-present cash hands. The PLO and Hold'em hand audits, and the lane extractors built on them, read only `hand_history.hole_cards` through the showdown list and `ca_hand_facts.hole_cards`, which is null unless chips went in. Only the Horse Decisions daily grade read the table, and the privacy law admitted only that reader, so nobody noticed the audits were the gap.
- Fix: `scripts/ops/horse-audit-own-cards.mjs` is the one opt-in reader (`--horse-own-cards` on both audit CLIs): its SQL re-joins `profiles.is_horse`, the parser keeps only seats the hand marks as Horses, and the cards are the hero's cards in the grade of that Horse's own decision only (never shown cards of the hand, never an opponent's range or hindsight); graded rows carry `cards_from` = `own` or `shown`. Re-grade of the 4,384 WOO96 folds: CORRECT 3,693, ACCEPTABLE-CLOSE 639, MISTAKE 52 (80 bb in all): the ungraded folds hid no material leak.
- Guard: `tests/horse-audit-own-cards-are-horses-only.law.test.ts` (no table name without the option; is_horse join; person entries dropped; own cards never become shown; a preflop fold is graded exactly with the option and stays node-tier without it; mutation-checked: dropping the join, the Horse-seat filter, or either audit's use of the own cards, or leaking own cards into shown, each fails it) and `tests/horse-dealt-hole-cards-stay-private.law.test.ts` (admits exactly this second reader, pinned to the read-only route).
- Lesson for every audit: before calling data missing, check the private Horse tables the engine already writes (`git grep` the migration names) and say which table and reader was checked.
