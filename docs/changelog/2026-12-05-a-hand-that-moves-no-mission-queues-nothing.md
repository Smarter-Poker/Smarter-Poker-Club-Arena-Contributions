# A hand that moves no mission queues nothing (2026-12-05)

Owner order (Supabase cost programme, round 2): "FULLY BUILD, FIX AND ENHANCE ALL OF THESE AND MAKE SURE THEY ARE FULLY WIRED IN AND TESTED BEFORE CLAIMING SUCCESS."

## What was measured (production, read-only, 2026-12-05 ~18:50 UTC)

- Every settled hand queues one `daily_challenge_event_outbox` row per player (`trg_enqueue_hand_daily_missions`). The four minute drains (`sp_drain_daily_challenge_event_outbox`) had 361,013 calls and 155.0 DB-hours since the 2026-10-04 stats reset, 1.55 s each.
- Per event the drain locks the player (advisory lock plus `profiles FOR NO KEY UPDATE`), inserts a permanent receipt into `daily_challenge_progress_events` (46 GB, 87.9 M live rows, 146.1 M inserted since the reset), runs three period assignments and the progress UPDATE, and deletes the outbox row.
- The progress UPDATE only touches an incomplete challenge whose type is in the event. In the ten minutes before 18:50 UTC, 5,783 of 8,790 booked hand events (65.8%) had no such challenge: the booking changed nothing. Over the stats period `user_daily_challenges` took 11.45 M updates against 146.1 M receipts.

## What changed

`supabase/migrations/20261205185159_a_hand_that_moves_no_mission_queues_no_mission_event.sql` redefines `fn_enqueue_hand_daily_missions()`. It skips a player's event only when the booking is a proven no-op:

1. the payload passes every check `record_daily_challenge_event` makes, and the hand's time is inside the booking's window;
2. the event's day, week and month are each fully assigned (5/3/2) with the right tier, so assignment would do nothing;
3. no challenge in those periods is incomplete with a type the event carries.

Otherwise the row is queued exactly as before. Any error while deciding falls back to queueing. The trigger never reads `is_horse` (CLAUDE.md 10.5); the same state gets the same decision for a horse and a human. No cron, sweep or repair is added (10.11, 10.12). The drains are unchanged.

The one state change that can land between a hand's commit and its old drain time is a reroll that turns an incomplete non-matching challenge into a matching one. Today that hand counts toward the new challenge only if the drain happens to run after the reroll; with the gate it counts toward the challenges the player held when the hand was played, which is the outcome the current system gives when the drain runs first.

## Proofs

- `scripts/ci/test-a-hand-that-moves-no-mission-queues-nothing.py`: two disposable clusters with the exact production booking chain (every function md5-checked against production), 2,011 real production hand events (every human who played in three hours and eight horses) replayed four times through `hand_history` inserts with the live shard drains. Identical `user_daily_challenges`, dashboard revisions and empty outbox after every pass. Gated cluster: 3,510 of 8,044 bookings skipped (43.6%; horses 3,147 of 7,140, humans 363 of 904), outbox writes 16,088 -> 9,068, receipts 8,044 -> 4,534, mission and revision writes identical (5,395 each).
- `scripts/ci/test-daily-missions-hand-trigger-postgres.py`: the newest trigger body, every gate edge (complete, incomplete daily/monthly match, other type, partly assigned period, wrong tier, unknown key, out-of-bounds amount, mismatched threshold values, old hand, mixed players in one hand).
- The trigger edge proof runs in `production-e2e-synthetic-hand-guard.yml`; the replay proof in `daily-mission-hand-gate.yml`.

Tournament hands use the same trigger; only mission bookings that change nothing are removed, so tournament behaviour is unchanged.
