# Per-hand storage: TOAST compression and duplicate copies, measured (2026-12-05)

Lane: Supabase cost reduction round 2, "hand storage". Goal: shrink what each
hand writes and stores without changing any stored meaning.

**Outcome: no schema or write-site change ships from this lane.** Every lever
was measured; none is both smaller and safe. This file records the numbers so
the next agent does not repeat the work, and so nobody flips the big per-hand
columns to lz4 (it would grow storage, see below).

## 1. What the per-hand tables store today (production, read-only, bounded samples)

`default_toast_compression` is `pglz`; every column has `attcompression` unset
(so pglz). Production is PostgreSQL 17.6 built with lz4.

| table (total)                               | heap / TOAST   | big columns, stored avg (raw text avg)                                                                                                                     |
| ------------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cash_hand_provenance_receipts` (137 GB)    | 16 GB / 118 GB | accepted_request 3,429 B (10,656), participants 2,396 B (8,979), atomic_receipt 1,437 B (2,315), stack_claim 1,324 B (2,210), stack_settlement 591 B (758) |
| `smarter_private.hand_submissions` (127 GB) | 8 GB / 114 GB  | request 4,328 B (11,696); about 20% of rows already compacted to `{}`                                                                                      |
| `hand_atomic_commits` (62 GB)               | 17 GB / 35 GB  | post_commit_payload 4,672 B (22,974; 21.9 KB of it is `accepted_hand_facts`), stack_result 1,412 B (2,510)                                                 |
| `hand_history` (56 GB)                      | 16 GB / 31 GB  | actions about 3.2 KB stored (14 KB raw)                                                                                                                    |
| `settlement_idempotency_keys` (97 GB)       | 87 GB / 147 MB | rows about 1.5 KB, stored inline and **uncompressed**                                                                                                      |
| `union_pnl_inventory_events` (140 GB)       | 115 GB / 8 KB  | rows about 800 B, before_row/after_row about 355 B each, inline and uncompressed                                                                           |
| `ca_hand_facts` (139 GB)                    | 58 GB / 8 KB   | fixed-width stat columns; no TOAST                                                                                                                         |

Write rates measured on 2026-12-05: `union_pnl_inventory_events` about 466K
events/day (table_seats UPDATE 391K/day, 85% of seat events are tournament
seats); `cash_hand_provenance_receipts` one row per cash hand (about 9.4 KB).

## 2. lz4 instead of pglz: rejected, lz4 is larger on every per-hand column

Measured on a disposable PostgreSQL 16 with payloads generated in the exact
production shapes (hand request with per-action `publicNode` and
`observationIdentity`, `accepted_hand_facts.stats_facts`, the actions array).
The generator was calibrated against production: its pglz ratio matched
production's within one point for all three families (request 28.8% vs 29.9%,
post_commit_payload 21.0% vs 20.3%, actions 21.9% vs 22.5%). 1,500 payloads
per family, best of three runs:

| family                                           | raw text | pglz stored | lz4 stored | lz4 vs pglz | insert pglz / lz4 | detoast pglz / lz4 |
| ------------------------------------------------ | -------- | ----------- | ---------- | ----------- | ----------------- | ------------------ |
| hand request (hs.request, chpr.accepted_request) | 25,807 B | 7,424 B     | 7,552 B    | +1.7%       | 1,023 / 490 ms    | 47 / 18 ms         |
| post_commit_payload                              | 13,839 B | 2,903 B     | 3,089 B    | +6.4%       | 315 / 139 ms      | 17 / 7 ms          |
| hand_history.actions                             | 18,035 B | 3,950 B     | 4,490 B    | +13.7%      | 679 / 333 ms      | 23 / 12 ms         |

lz4 halves compression CPU (about 0.35 ms per hand request, a few CPU-minutes a
day at today's volume) but stores 2-14% more bytes on every column that carries
the TOAST growth. The goal is storage and disk, so `SET COMPRESSION lz4` is not
applied anywhere. Do not apply it as a "cost" change.

## 3. Storage parameters cannot reach the uncompressed tables

`settlement_idempotency_keys` (1.5 KB rows) and `union_pnl_inventory_events`
(800 B rows) are stored uncompressed because PostgreSQL only invokes the
toaster when a row exceeds `TOAST_TUPLE_THRESHOLD` (about 2,032 B).
`toast_tuple_target` only lowers the target once toasting has started; it
cannot start it. Measured: 50,000 real-shaped inventory rows took 819 B/row
under pglz/lz4 with `toast_tuple_target` 2032, 256 and 128 alike. No storage
parameter shrinks these rows; only a narrower payload would, and the payloads
are proof inputs (below). `settlement_idempotency_keys` belongs to lane
wt2-keys-retention-ci in any case.

## 4. Duplicate per-hand copies: all are proof inputs, left in place

- `cash_hand_provenance_receipts.accepted_request` is the same request as
  `hand_submissions.request`, but `fn_cash_accept_hand_provenance` refuses it
  unless `sha256(p_request::text) = payload_hash`, and the receipt is the only
  copy that survives `compact_settled_horse_requests` for horse-only hands.
  `atomic_receipt`, `stack_claim` and `stack_settlement` are deliberate copies
  of `hand_atomic_commits`, `settlement_idempotency_keys` and `ca_settlements`
  ("keep original accounting proof independently of the seven-day game-history
  retention"). The table is guarded by `fn_cash_provenance_immutable` and read
  by 28 proof functions (union PnL evidence, horse cash retention digests,
  promo integrity, Lightning PnL proof). Left as is.
- `hand_submissions.request` for hands with a human is kept forever by owner
  ruling (10.5); horse-only requests are already compacted at the 8-day prune.
  Left as is.
- `hand_atomic_commits.post_commit_payload.accepted_hand_facts` (21.9 KB raw)
  feeds the `ca_hand_facts` projection and is hashed by
  `post_commit_payload_hash`; that column is lane per-hand-money-writes' to
  evaluate. Left as is.
- `union_pnl_inventory_events` tournament seat events are read by
  `fn_ca_tournament_felt_may_not_exceed_supply`, so they are not redundant and
  tournament plumbing stays unchanged.
- The four invalid `ca_club_bbj_only_*` GiST indexes on `hand_atomic_commits`
  are 8 KB each and deliberately preserved (`scripts/schema-rebuild/fidelity.py`,
  `scripts/ci/test-club-data-accounting-read-model.py`).

## 5. Production safety notes from the measurement

A first attempt to measure lz4 inside production with temporary tables was
refused by `smarter_private.fn_ca_live_tables_refuse_manual_ddl` because the
statement text named live tables; nothing ran or locked. The measurement moved
to a disposable local Postgres, as the DDL policy intends.
