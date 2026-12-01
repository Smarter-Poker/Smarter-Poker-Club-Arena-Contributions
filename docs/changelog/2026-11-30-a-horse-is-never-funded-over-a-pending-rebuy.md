# A Horse Is Never Funded Over A Pending Rebuy

Date: 2026-11-30. Migration `20261130134439`. Law `tests/a-horse-is-never-funded-over-a-pending-rebuy.law.test.ts`. Incident 59818085 (weekly_pnl_precertify).

## What Happened

The union P&L for the week ending 2026-11-30 08:00 UTC is blocked on one hand: table 85c580c7, hand #61255040 (2026-11-28 16:58:47 UTC). Horse 13f916ec busted in #61254999 and was funded twice for that bust: a pending 400 rebuy at 16:58:18 and a direct 400 from `fn_horse_fund_from_treasury` at 16:58:19. The pending rebuy was refunded in full at 16:58:47, so the horse's wallet is correct. But the hand's evidence now combines a pending application with a direct pre-hand credit on one seat, which the original-funding proof cannot certify, so the union square-up statements wait.

The Lightning top-up door closed this same race on 2026-11-19; the ordinary horse funding door did not.

## The Fix

`fn_horse_fund_from_treasury` locks the treasury and seat rows (the order its body already uses) and refuses with `rebuy_already_pending` while the seat has an unresolved pending row, before any debit. The engine maps the answer to `pending`, keeps the seat and asks the ledger sweep to deliver the pending rebuy. One rebuy in flight per seat, for every player.
