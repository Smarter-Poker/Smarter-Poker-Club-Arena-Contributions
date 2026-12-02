# A Signed Lightning Hand Can Be The Escrow Predecessor

Date: 2026-12-01. Migration `20261201163132`. Law `tests/a-lightning-hand-can-be-the-escrow-predecessor.law.test.ts`. Incidents 59818085 (weekly_pnl_precertify) and bbe8983c (union_accounting_scheduler, 95 firings).

## What Happened

The union book for the week 2026-11-23 to 2026-11-30 (union fade0000) was held by one hand: table 85c580c7, hand #61255040 (2026-11-28 16:58:47 UTC), reported as `accepted_cash_basis_incomplete`. The weekly close retried every tick and raised `union_pnl_basis_uncertified` each time.

Horse 13f916ec busted in Lightning hand #61254999 (400 to 0). Two doors then funded that bust: a pending 400 rebuy and a direct 400 add-on. The pending one was refunded in full after the hand, so the hand was dealt from 0 + 400 and the horse was never short. Prevention of the double funding is PR 12452 (`20261130134439`).

## Why It Could Not Be Certified

The pending-escrow proof (`fn_union_pnl_prove_posthand_escrow`) is the sanctioned owner of this exact shape. It refused with `original_direct_prehand_event_chain_required` because its predecessor lookup (`smarter_private.original_cash_hand_predecessor`) matches only receipts that carry the chair's `occupancy_id`. Lightning receipts name the chair by user, seat and `seat_joined_at` and carry no `occupancy_id` or manifest, so both Lightning hands the chair played were invisible. The proof fell back to the buy-in as the opening and then compared the direct add-on's seat event (before 0.00) with 406.00.

## The Fix

The proof first looks for the nearest signed hand of the chair in the Lightning shape. It is used only when it is the nearest signed hand of that chair, and only through its own immutable Lightning record (`union_pnl_cash_outcome_link_resolutions`, `roster_source = lightning_pool`): ready, certified, all players, same scope, the chair's earning club equal to the one the proof derives, a recorded stack delta equal to the signed stack change, signed request and native stack result carrying the chair at that stack, and no seat move in between. Every other path is unchanged.

The migration then records the one certificate through the sanctioned writer (`fn_union_pnl_certify_posthand_escrow`) with pinned proof and original digests. No balance, outcome, payout, ledger row or invoice is written; the weekly close reads the certificate on its next ordinary tick.

## Verification Before Writing

Run on production in a session-local `pg_temp` copy of the edited body (nothing persisted):

- #61255040: refused before, proven after (baseline `signed_original_lightning_predecessor`, direct chain event 155914991 +400, pending 3d3ff85b applied 0 refunded 400 on refund leg 4d45a83d).
- All 12 existing escrow certificates: identical proof text before and after (10 proven, 2 refused).
- Every uncertified blocked pending-escrow outcome of the last 35 days: only #61255040 changes.
- Local PostgreSQL 17 with the exact production body: the counted edit lands post-image `02713a367588a475f5ec1dbaca1f4392`; a second run refuses the changed pre-image.

## Re-Land

The first version (20261201122520, #12474) was refused by the applier at 16:20 UTC (57014 after 11.6 s) and reverted: its Lightning lookup scanned every receipt of the table since the chair joined, with a NOT EXISTS per candidate, and the in-migration re-proof of the 12 certificates exceeded the 10 s budget. It merged because nothing before merge timed the in-migration proof against production data. The lookup now reads only Lightning-shaped receipts after the occupancy predecessor the proof already found (index range on table_id, hand_number). Measured on production in a pg_temp copy: 10 certificates in 747 ms, the target hand in 97 ms, identical proof text.

## Safeguards

- Pre-image pin, counted edits and post-image pin; replay refused.
- Existing certificates are recomputed before and after the edit inside the migration and must be identical.
- The probe executes the changed branch before COMMIT.
- Original outcome, provenance, manifest and atomic rows are fingerprinted before and after certification and must not change.
