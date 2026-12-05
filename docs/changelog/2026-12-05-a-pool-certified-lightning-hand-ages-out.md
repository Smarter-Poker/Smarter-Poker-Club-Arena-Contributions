# A pool-certified Lightning hand ages out with the horse retention (2026-12-05)

Supabase cost reduction, round 2. Migration
`20261205145751_a_pool_certified_lightning_hand_ages_out.sql`.

## What was wrong, read from rows

Horse-only Lightning cash hands were never pruned by the eight-day horse
retention (CLAUDE.md 10.5 ruling 1). `lightning_hand` holds 3,626,175 settled
hands from 2026-10-15 to 2026-12-05; their `hand_history` and
`hand_atomic_commits` rows stayed, and the retention cursor
(`smarter_private.hand_history_prune_cursor`) had spent five days on one pass
(started 2026-11-30, at 2026-11-13 on 2026-12-05) re-reading them.

`sp_prune_hand_history` admits a horse cash hand only when
`smarter_private.horse_cash_retention_accounting_ready` says its accounting is
certified. That gate knew one basis: the dealt-chair manifest (receipt status
`captured`). A Lightning hand cannot have one, by design: its players hold pool
reservations, not chairs. `fn_lightning_settle_hand` builds its stacks without
`funding_manifest_id`, so `fn_cash_accept_hand_provenance` records the receipt
as `uncertified` / `["original_dealt_manifest_missing"]`, and the outcome row
as `blocked` (`accepted_cash_provenance_link_missing`). Both are the retained
original observation, not the certification.

The certification is a second, established basis: in the same settling
transaction `fn_lightning_record_original_pnl` writes a proven
`union_pnl_cash_outcome_link_resolutions` row (`roster_source
'lightning_pool'`, 20261019194126). The weekly union reader
(`fn_union_pnl_linked_cash_outcomes`) and
`smarter_private.cash_hand_certification` (20261119052600) already use it.

Measured on production, 2026-12-05:

| settled Lightning hands | with a lightning_pool resolution | without |
| --- | --- | --- |
| 2026-10-15 .. 10-25: 487,392 | 487,392 | 0 |
| 2026-10-26 .. 11-01: 1,131,184 | 1,131,184 | 0 |
| 2026-11-02 .. 11-08: 819,813 | 819,813 | 0 |
| 2026-11-09 .. 11-19: 824,602 | 824,602 | 0 |
| 2026-11-20 .. 12-05: 363,184 | 363,184 | 0 |

The only uncertified receipts without one in 2026-12-02..05 were 27 a day of
human, non-Lightning hands on private test tables (`game_asset_or_union_scope_unproven`).
So the union invoices and Club Data already counted every Lightning hand; the
claim that these hands were "uncertified for union P&L" was a reading of the raw
receipt column, which 20261119052600 documents is not certification. The
defect was only that the retention gate never learned the second basis.

## The fix

The gate routes a receipt of exactly the Lightning shape, for a Lightning hand,
to `smarter_private.horse_lightning_retention_accounting_ready`, which requires:

- every original guard of the dealt-chair path (no person dealt in, no
  tournament, original request, F06 cards and movement boundary, not reported,
  no BBJ payout, no projection outbox, no pending knockout);
- a settled, unvoided `lightning_hand` naming this history row;
- the exactly linked resolution (`fn_union_pnl_cash_outcome_link`: hand,
  payload hash, outcome evidence md5, proof md5), proven, ready,
  basis-certified, every player included;
- `fn_lightning_original_pnl_proof` re-run on the original rows reproducing the
  recorded proof md5 byte for byte;
- no participant whose result is booked to the union itself: for those hands
  (2026-10-26 about noon to 2026-11-01 about noon UTC, before
  20261101132936) `original_lightning_funding_owner_evidence` re-reads the
  hand's history row every time its week is read, so their history stays;
- a final settlement claim still carrying its request, and no sealed key
  certificate.

Anything else answers false and the hand stays. The dealt-chair path is the
captured production body byte for byte. Nothing is written by the migration or
the gate.

Read-only check on production before shipping, with the helper body as a
session-temporary function on 30 hands from each of nine dates: every sampled
hand from 10-16, 10-20, 10-24, 11-02, 11-08, 11-14, 11-20 and 11-26 is ready;
every sampled hand from 10-28 (the union-booked week) is kept.

## Backlog and closed weeks

No backfill is needed: every backlog hand is already certified through the
platform's own path, and the gate re-runs that path live before each hand
goes. The existing retention cron (`sp_prune_hand_history_10m`) ages them out
on its next passes. No union outcome, resolution, receipt, invoice or Club Data
row changes, and the weekly reader for the pruned hands reads only rows that
retention keeps (outcomes, resolutions, receipts, pool sessions, funding
receipts), so closed weeks read the same numbers. The Oct 26 - Nov 1 hands
(about 1.1M) stay until that reader stops needing their history row.

## Proof

- `scripts/ci/test-a-pool-certified-lightning-hand-ages-out-postgres.py`
  (workflow `a-pool-certified-lightning-hand-ages-out.yml`): production's
  captured gate, md5-pinned, is red for a certified Lightning hand; the
  migration applied byte for byte turns it green; 22 other shapes keep their
  hand; the dealt-chair path and receipt-less owners answer as before; no row
  changes.
- `tests/a-pool-certified-lightning-hand-ages-out.law.test.ts`, registered in
  `docs/laws.d/`.
