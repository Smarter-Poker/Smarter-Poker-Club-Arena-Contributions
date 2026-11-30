# A wallet channel rejoin waits for the 180-second floor (2026-11-29)

Follow-up to `2026-11-29-player-management-is-not-restarted-by-a-tab-return.md`,
found while proving that fix live on KINGS CLUB Players.

## What was measured

With the page no longer rebuilt on a tab return, the next tab return still
sent 80 `ca_club_member_detail` reads inside one second: one per loaded
player. The page itself stayed put; every row's wallet figures were re-read
and re-painted one by one.

## The cause

A tab return revives the shared realtime socket (`realtimeLiveness`), so every
channel reports an error and rejoins. The Player Management wallet channel
marked itself degraded on the error and, on rejoin, called `wallets.refresh()`
with no player, which reads the wallet of every loaded player with
financial access, one RPC each, at once. Every other feed on the page answers
its rejoin through `scheduleStructuralRefresh`, which honours Dan's rule:
"STOP AUTO REFRESHING THE PLAYER MANAGEMENT PAGE. ONCE EVERY 180 SECONDS IS
FINE, NOTHING SOONER." (2026-10-25).

## The fix

The wallet rejoin now calls `scheduleStructuralRefresh()`: the same window is
re-read, wallets included, in one page read on the 180-second floor, and it
coalesces with the record feed's own rejoin refresh. Live wallet signals for
a single player (`wallet_changed`, `BALANCE_UPDATED` with a player) still
update that row at once, as before.

## Pinned by

`tests/components/playerCommandWalletUpdates.test.tsx` ("a wallet channel
reconnect waits for the 180-second floor instead of reading every wallet"):
red on the old line (5 detail reads), green now. A source pin in
`tests/player-management-is-not-restarted-by-a-tab-return.law.test.tsx`.
