# server/src/tournament/aSuccessorDrainIsNeverHeldByAParkedTable.law.test.ts

A Successor Drain Is Never Held By A Parked Table: on 2026-12-02 from 22:40 UTC
a migration probe locked `smarter_private.hand_submission_dispositions` for 38
seconds. Six tournament tables lost the sequence-zero save of a hand that had
not started; the refusal surfaced as an ordinary deal error, the engines kept
running, the successor drain parked them, and three events (572 players) dealt
nothing for twenty minutes until the dark-event sweep rebuilt their managers.
This pins that an unanswered sequence-zero save fences the table where it is
refused (`hand_continuation_unproven`, the door a mid-hand batch takes), that a
successor drain held only by parked tables with no decision clock is reported
after three minutes and never while any table still plays a hand, and that
GameServer rebuilds such a manager through `retireTournamentManagerInDiscovery`
outside a maintenance freeze and under the repeated-recovery ledger.
