# Wallet ledger and Player Management wallet signal: refresh without losing work (2026-11-29)

Found during Dan's 2026-11-29 sweep after Player Management "KEEPS RESETTING".
Two more pages had the same shape as that bug: a background signal that should
have added one fact rebuilt or re-read far more than it needed to.

## 1. The Transactions page dropped every loaded page on a wallet change

### Cause

`TransactionHistoryPage` refreshed the chip statement by bumping a React `key`
on `ChipStatement`. A new key unmounts the component, so any balance change
elsewhere (a buy-in at a table, a prize, a transfer) threw away every page the
player had brought in with Load Earlier Movements, and the scroll with it. A
player reading last week's movements was put back at the top mid-read.

### Fix

`ChipStatement` takes a `refreshKey` prop. A changed value re-reads the newest
page in place: new movements join the top, every page already loaded stays,
and the balance and audit take the fresh answer. The read has its own request
counter, so a Load More tapped while it is on its way keeps both answers; a
full read from the top (first load, scope change) still supersedes it. If the
fresh page does not reach the rows on screen (more new movements than one
page), the statement is read again from the top, so no movement is skipped. A
failed refresh keeps the last verified statement on screen.

## 2. A Player Management wallet signal read a member's all-history totals

### Cause

`useRosterWalletUpdates` re-read a changed member's detail with the overall
range to learn one balance. The wallet balance does not depend on the range,
but the overall range makes the server total that member's entire history, on
every chip movement of every member on the roster.

### Fix

It reads one day (`lastDaysRange(1)`). The balance is the same; the server no
longer totals a lifetime per signal.

## Pinned by

- `tests/components/TransactionHistoryRefresh.test.tsx`: a wallet change keeps
  every loaded page and adds the new movement (fails on the remount); a Load
  More during the fresh read keeps both answers, each movement once (fails if
  the two reads share a counter); more new movements than one page restarts
  from the top.
- `tests/components/playerCommandWalletUpdates.test.tsx`: a wallet signal reads
  one day, never the all-history totals.
