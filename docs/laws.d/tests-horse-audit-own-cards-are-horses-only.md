# tests/horse-audit-own-cards-are-horses-only.law.test.ts

The PLO and Hold'em hand audits may read a Horse's own dealt cards (the private Horse dealt-cards table of migration 20261120014240) only through scripts/ops/horse-audit-own-cards.mjs, only when asked (--horse-own-cards), only for Horse seats (profiles.is_horse re-joined in the SQL, and the parser drops any seat the hand does not mark as a Horse), and only as the hero's cards in the grade of that Horse's own decision: they never become shown cards of the hand, so no other seat is priced or given hindsight with them. With the option a Horse preflop fold is graded exactly (cards_from own); without it the SQL does not name the table and the fold stays in the node tier.

Why (2026-12-01): the 96-hour WooWoo audit could not grade 4,402 Horse preflop folds, although the cards had been recorded for every hand since 2026-11-20 19:12Z; the audits read only showdown cards and fact-row cards, which are null unless chips went in.
