# 2026-12-07 - a rehearsal witness whose seat left is not a failed build

## What happened

Backup run 47763676598 (commit 57494b1619bc) was refused certification with
`swap_rehearsal_failed_from_1046797c8b32`. The certificate's rehearsal detail
read `"cause":"unnamed"` and the job log ended with `Error: player snapshot
deadline`. The next build carrying the same change certified in both
directions, so the build was not at fault.

Measured:

- The forward swap itself passed. Its verdict line was written at 06:56:59Z
  with no reason, which is why the cause was reported as "unnamed".
- The failure was the player witness. `certified_player_swap` waited on it
  until its 50-minute budget ran out, and the job failed 43 minutes after the
  swap had already passed.
- The witness was the first horse seat by table id among tables that had dealt
  in the last five minutes. In production the lowest dealing table id at that
  moment was a full six-seat PLO4 0.10/0.25 cash table that production's own
  fleet closed at 06:50:58Z, about a minute after the pick: all six seats left
  in the same second.

The copy itself could not be read afterwards, so "the copy's fleet closed the
witness's table under it" is the most likely mechanism, not a proven one. The
fix therefore also makes the witness say what it saw.

## Cause

Three lines, each reasonable alone:

1. `start_player_witness` picked by lowest table id, with nothing about how
   steadily the table was dealing or whether it was already closing.
2. `certified_player_swap` did `trial_swap ... && wait "$witness_pid"`: once
   the swap passed, nothing asked whether the witness could still succeed.
3. `observe()` in `player-reconnect.mjs` had one deadline message for every
   way of not seeing the next hand.

## What changed

- `server/standby/standby-trials.sh`
  - `witness_seat_status` reads the witness's exact seat from the copy and
    answers `held`, `left` or `unknown`. An unreadable database is `unknown`;
    it is never counted as left and never as held.
  - `await_player_witness` replaces the blind wait. After the swap has passed
    and while the witness is still running, three `left` reads in a row (five
    seconds apart) stop the witness. A `held` read starts the count again. On
    `unknown` the witness is waited for exactly as before.
  - The trial then prints one verdict line: the passed swap's own line with
    the verdict turned to fail and `"reason":"witness_seat_left"`. A witness
    that fails with its seat held is named `player_witness_failed`, with the
    witness's own named failure beside it. The cause is no longer "unnamed".
  - `player_witness_pick` leaves out tables the database marks closed,
    breaking or deleted, and prefers the table with the most hands in the last
    five minutes, then the freshest hand, then table and seat. This lowers the
    odds only; it cannot see a closure the fleet has not decided yet.
- `server/standby/standby-engine.sh`
  - A direction whose only failure is `witness_seat_left`, with no database
    connection breach, is rehearsed exactly one more time with a freshly
    picked witness (`rehearse_once_more_with_a_new_witness`). The engine left
    serving is stopped with SIGTERM first, as a release stops it. There is no
    loop: a second failure of any kind refuses the build as before, with the
    cause named, the engine log printed and the copy marked spent. Any other
    cause is never rehearsed again.
  - The rollback reserve and the connection evidence are read from the attempt
    that passed. `rehearsal_failure_detail` also carries `swapItself`,
    `witness` and `witnessSeat`.
- `server/standby/player-reconnect.mjs`
  - Every deadline is `player snapshot deadline: <case>`: the engine sent no
    snapshot for the table; the player was not at the seat (N of M snapshots);
    the seat was recovered and then the player was no longer at it; the seat
    was recovered and the table dealt no further hand (with whether the table
    kept sending updates). Counts only: no bearer, no id, no snapshot content.
  - Only the witness's own named failures leave it. Anything else, such as a
    parse error that can quote the frame it choked on, is reduced to the
    error's class name.

## What this does not do

A lost witness is not treated as a pass, and nothing is retried in a loop. A
table can still be closed under a witness; when it is, the rehearsal now knows
within about fifteen seconds of the swap passing instead of 43 minutes later,
says so by name, and rehearses that direction once more.

## Proof

- `tests/a-rehearsal-witness-whose-seat-left-is-not-a-failed-build.law.test.ts`
  runs the real shell functions against command doubles: the seat read, the
  three answers, the confirmation, the single verdict line, the one extra
  rehearsal per direction and its limits, and the witness pick.
- `server/standby/player-reconnect.test.mjs` proves each deadline case over a
  real WebSocket and that no message carries what the witness was sent.

Not proved here: the real Docker and Postgres path on the Backup host. The pick
query was checked against the column names in the migrations
(`tables.status`, `tables.is_deleted`, `tables.lifecycle`), not run against the
copy.
