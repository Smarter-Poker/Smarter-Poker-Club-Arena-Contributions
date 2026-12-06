# A Lightning pool is sized to its people (2026-12-05)

Round 2 of Dan's Supabase cost order. When one or two people sit in a Lightning
game the pool switched into Lightning mode and kept seating Horses with no
upper bound, dealing far more Horse hands than the people needed.

## What was wrong (production, read-only)

- Nothing bounds a pool's Horses. In pool mode `fn_cash_hourly_table_census`
  counts every table of the game as a human table while a person is in it or
  inside the human dwell, so the hourly cap never applies;
  `fn_lightning_horse_admit_paced` only spaces arrivals 70-90 s apart; and
  `fn_lightning_open_next_table` opens another table whenever every chair is
  taken and two Horses are buyers.
- Concurrent pool size (open `lightning_pool_session`, 15-minute samples):
  2026-11-06 to 11-13 averaged 40-50 players, peaking at 63-84. Since 11-14 the
  daily peak is 10-21. Today (12-05) no pool ran: every Lightning game is in
  must-move with no person.
- A person's own pace barely changes with the pool; the pool's hands grow with
  every Horse (human Lightning sessions over 5 minutes, last 30 days):

  | pool size | person's hands/h | pool hands/h |
  | --------- | ---------------- | ------------ |
  | 6-8       | 131-133          | 264-266      |
  | 8-12      | 140-157          | 457-526      |
  | 13-18     | 102-193          | 632-906      |
  | 20-30     | 136              | 1,420        |
  | 34-84     | 179              | 2,396        |

  Last 14 days, all 50 human sessions: 152 hands/h for the person, 436 for the
  pool (pools of 5.5-17.7).
- Wait for the next hand (`lightning_latency_window` idle_to_match, 10 days,
  median of window p50 / p95): 6-8 players 2.2 s / 19.6 s, 9-11 1.9 / 10.0,
  12-14 1.9 / 7.3, 15-17 1.7 / 6.0, 18-21 1.6 / 5.8. It stops improving at
  about three six-max rings.

## What changed (20261206000259, functions only)

- Target = ring x (people + 2), ring = the game's handedness (6): 12 with
  nobody in the pool (the human dwell; Dan's 2026-11-17 "Fill each to 10-12"),
  18 with one person (the plateau above, so the person's game is as full and
  fast as before), 24 with two, and one more ring per person.
- `fn_ca_horse_lightning_pool_room` / `fn_ca_horse_lightning_pool_full`
  (fleet plumbing) count every player holding a seat at the game's open
  tables, Horse or person, once.
- `fn_ca_horse_roster_seat_guard` (the trigger every Horse seat passes), in the
  branch for every Lightning game but c79d8ec2 (which keeps its own 10-player
  door): a Horse is refused at a full pool with `LIGHTNING_ADMISSION_DEMAND`,
  which the fleet already classifies as `lightning_demand`.
- `fn_lightning_open_next_table`: no table is opened for Horse buyers at a full
  pool (`pool_holds_its_players`). A person's Join still opens a table
  (`fn_cash_game_join` is untouched); a person is never refused.
- `fn_cash_hourly_table_admissions`: the fleet is not offered a full pool's
  chairs, so it does not try buy-ins the trigger would refuse.
- `fn_lightning_horse_admit_paced` keeps its exact bytes (md5 ba5d6df5), so its
  Lightning readiness law_10_5 recognition (20261112135242) still holds.

Nothing is taken from a seated Horse; a pool above target shrinks as Horses
leave on their own. Horses count as players and keep every rule, pace, rebuy,
chip and payout (CLAUDE.md 10.5). No engine change and no tournament change.

Expected effect: a one-person pool can no longer exceed 18 players (the 34-84
pools of early November dealt 2,396 hands/h for one person's 179), and a pool
with nobody left in it during the dwell holds 12, not 18.

## Proof

- `scripts/ci/test-a-lightning-pool-is-sized-to-its-people-postgres.py`
  (48 checks, chained from `scripts/ci/test-hourly-cash-caps-postgres.py`):
  production's exact bodies (md5-pinned fixtures in
  `scripts/ci/fixtures/lightning-pool-sized-to-its-people/`) with the seat
  guard installed as the real trigger; RED before (an 18-player one-person pool
  seats another Horse and opens a fourth table), GREEN after at 12/18/24,
  pending_off, 4-max rings, must-move and the heads-up rescue unchanged, the
  pace unchanged, a person seated at a full pool, grants, `@live-proof`, drift
  and replay fail closed.
- `tests/a-lightning-pool-is-sized-to-its-people.law.test.ts`.
