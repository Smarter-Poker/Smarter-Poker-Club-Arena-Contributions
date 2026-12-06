# An engine test pins the player-count guard by shape, not by spelling

**2026-12-06, engine cutover custody.**

## What broke

`server/src/engine/BombPotPersistenceSkipsNoopWrites.test.ts` read the client
file `src/services/TableService.ts` and required the exact text
`` .or(`current_players.is.null,current_players.neq.${count}`) ``.

#12814 (client hardening, merged 16:23 Chicago) correctly changed the value to
`${Math.trunc(count)}`. The guard was still there. The literal was not.

That test runs only in engine prequalification, which a client-only pull
request does not trigger, so #12814 was green. The next engine commit,
a1f3d4db964e (#12813), failed prequalification run 47711919989 on it, and so
would every engine build after it: no build could be certified for the 22:00
cutover or any later one.

## The fix

The engine test now cuts `updatePlayerCount` out of the client file and
requires the update and a `.or(...)` change filter on `current_players` that
uses `count`, however the value is wrapped. A missing guard still fails.

That every client `tables` update carries a change filter is already the root
law `tests/realtime-tables-updates-are-guarded.law.test.ts`, which runs on the
client pull request itself. The engine copy was a second, brittle pin of the
same thing with no reader on the pull request that could break it.

## Not changed

No engine or client behaviour. Test only.
