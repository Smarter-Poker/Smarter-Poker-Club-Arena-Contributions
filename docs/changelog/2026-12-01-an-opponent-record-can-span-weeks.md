# An opponent's bet record can span weeks (2026-12-01)

Default OFF. No decision changes until the window setting is raised, the migration is installed and an option is switched on.

- **What was wrong.** The per-opponent bet records the Horses read (`HorseOmahaBetRead`, `HorseHoldemBetRead`) are rebuilt at each worker boot from the last 72 hours of hands a person was dealt into. A person who makes a given bet a few times a month never has an own record. Measured Nov 24 - Dec 1: 134 Horse decisions a day facing a person's first bet read an empty own cell; a 30-day window fills 44 a day (90 days: 46).
- **The long layer.** Each hand's learner increments are kept in `horse_own_record_hands` (migration `20261201164409`, service_role only; written by the worker that owns the hand once `horse.opponentRecordWindowDays` is above 3; `server/scripts/horse-own-record-backfill.ts` fills past days). Each worker loads the hands older than its boot read, weights each by 2^(-age / `horse.opponentRecordHalfLifeDays`), and keeps them apart from the recent record.
- **The options.** `omahaOwnRecordReadsLongWindow` (PLO4/PLO5, game-scopable) and `holdemOwnRecordReadsLongWindow` (NLH): with the option on, a read of the record adds the long layer cell by cell and states its window. Off, or no layer loaded: the read of before, value for value.
- **Proof.** `anOpponentRecordLongWindow.law.test.ts`, `anOwnRecordLongWindowReadIsFast.law.test.ts` (cost ratio about 1.0), flag-off in the pull request.
