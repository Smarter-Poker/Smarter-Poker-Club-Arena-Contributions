# The cost watch day reads only what it needs (2026-12-07)

`public.fn_sp_digest_cost_day`, added by 20261207170249 for the Daily Digest's
Cost Watch, walked every hand of the day and fetched each heap row to learn
whether it was a cash hand and whether a person was in it. Measured read-only
on production: 18.5 s, 28.9 s and 43.0 s for a day that is not in cache, and its
first install attempt was refused after 12,085 ms by the applier's transaction
timeout. Nothing was at risk for the digest (the nightly job that calls it runs
at 00:15 Chicago with a 1,500 s statement timeout and takes 22 to 40 s), but it
was database work nobody needed.

Migration 20261207192307 replaces only its body. Same signature, same keys,
same values:

- the day's hands come from `idx_hand_history_time_identity` (table and time,
  no heap row); a hand is a cash hand when its table is a cash table;
- "a person was dealt in" is read only from the hands that had one (the small
  partial index on `has_human`), once, and reused for cash and satellites;
- satellite hand counts stay index-only.

Proof on production, read-only, the new body run first and cold: 2,069 ms
against 43,047 ms (2026-12-01) and 1,917 ms against 18,541 ms (2026-12-03), every
figure identical. Native proof on PostgreSQL 16 over a three-day fixture:
`scripts/ci/test-cost-watch-day-reads-only-postgres.py` (preimage pin, replay
refusal, every key of every day equal to the old body, hand-counted figures,
grants).

Assumption the proof rests on: a hand is a cash hand exactly when its table's
`tournament_id` is null. On production the cash table hours were identical on
both measured days, so no cash hand there had a missing or tournament table.

Undo: re-run the `CREATE OR REPLACE FUNCTION public.fn_sp_digest_cost_day` of
20261207170249 (its md5 is `bca3e6bc687fb1d022779b198302ce6a`).
