# A hand settlement row is written twice, not seven times (2026-12-05)

Supabase cost programme, round 2 (lane per-hand-money-writes).

## Measured (production, read-only)

`public.ca_settlements`: 40 GB; 39.2 M inserts and 235.4 M updates since the 2026-10-04 stats reset, 0 HOT. Every hand (cash, Lightning, tournament) goes through `fn_ca_settle_hand_stacks_absolute`, which inserts the row `open` and then moves it `locked_for_calculation -> calculated -> validated -> ledger_posted -> post_commit_verified -> final`, all inside the hand's own subtransaction. No other session can see an intermediate state; every reader reads `final` or `failed`.

## Changed

`supabase/migrations/20261205191108_a_hand_settlement_is_written_once_not_seven_times.sql`:

- `fn_ca_settle_hand_stacks_absolute` (pre-image md5 `23ca2aee...`, post `21d1cd23...`, substituted in place like 20261119232617): the six transitions become one update at the point `final` was written, guarded exactly as the chain was; the `calculated` totals are computed where they always were and written only where that step wrote them. Every other line is byte-identical.
- `fn_ca_settlement_transition_guard`: admits a forward jump to `final` only for the row named in the transaction-local `app.ca_settlement_one_write`, which only the settlement core sets around its single update. `final` stays immutable, `failed` still resumes only at or before `ledger_posted`, every other jump is refused as before.

Complements round 1's 20261205145717 (04:00 window): that makes the updates heap-only; this removes five of the six.

## Proof

`scripts/ci/test-a-hand-settlement-is-written-once.py` (workflow `a-hand-settlement-is-written-once.yml`): production text of both functions from the bootstrap dump, md5-checked, beside the shipped migration on two disposable clusters. Cash delta, rebased seat, departed seat (wallet settle), absolute, legacy roster, replay, conservation failure, failed-hand resume, tournament with a zero-stack vacate, and a final row whose receipt was lost: identical results, seats, tournament players, wallets, chip transactions, wallet keys, rebases, receipts, settlement rows and drift incidents. Settlement updates 47 -> 10 for the stream (7 settled hands), stream WAL 60,872 -> 35,752 bytes. The guard still refuses every jump it refused.

Horses: nothing reads horse identity. Tournament behaviour: unchanged (tournament branch untouched, proved).
