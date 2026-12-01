# My Stats: downline activity re-reads the rake panel at most once a minute (2026-11-29)

Found during Dan's 2026-11-29 sweep after Player Management "KEEPS RESETTING".

## Cause

The viewer's own Stats page (`PlayerStatsPage`, rake panel) listens to
`record_changed` on `member-record:<club>:<viewer>` through `StatsLiveRecords`
and `useStatsRefreshInputs.scheduleRakeRefresh`. The database sends that signal
for every hand of the viewer AND of every player below them in the agent chain
(`fn_publish_member_record_user`). For an owner at the top of a club with a
horse fleet that is about one a second, and the shared 2-second debounce turned
it into a rake re-read every two seconds while the page was visible: the same
storm measured tonight on the player record (23 reloads in 20 s) and Player
Statistics (59 reads in 20 s).

## Fix

`useStatsRefreshInputs`: a rake-only input waits for
`STATS_RAKE_REFRESH_FLOOR_MS` (60 s) since the last rake read. The viewer's own
results (a hero hand, a tournament entry) still re-read within the 2-second
debounce and bring a pending rake wait forward. A hidden page still reads
nothing and catches up once when seen.

## Pinned by

`tests/unit/myStatsRakeRefreshFloor.test.ts`: two minutes of one signal a
second cause at most three rake reads (about sixty before); a hero hand during
a long wait still reads within 2 s; a hidden page reads nothing. The first two
fail on the old hook.
