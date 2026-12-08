# opponentRecordIsOnePerPlayer: Authority For The Live Switch

**Evidence NOT MET for PLO4; Evidence NOT MET for PLO5; Evidence NOT MET for NLH (2026-12-05, stage 1 of 2: the store, the read and the load points are built and proven to change no decision; no decision reads the record yet, so nothing has been graded against the decision bars of `plo-lead7-01TLQer8/l14-seatjoin/BARS.md`, sha256 23e54e7557f0e3fe348ea45761bd1c8aec5c669875f0f228bd8463dd701990f8).** Default OFF (read `=== true`), switchable `off / shadow / on_shadow / on`; ships dark. Built by PLO-OWNER lead-15 lane SEATJOIN (session 01Gw7aDs) on the owner's rule of 2026-12-03 11:12-11:13 PM Chicago: "new players to the TABLE that already have an established history" and "Horses have a shared memory, and should be picked up from the very first hand".

**State: OFF** (release default: no switch row; never switched).

## What It Does (stage 1)

- ONE RECORD PER PLAYER: the lifetime HUD profile (one main-thread store keyed by player and family) gains per-context sections: cash or tournament, heads-up / short / full by seats dealt, table or Lightning. Each section holds integer lifetime counts of the exploit statistics and a canonical 64-hand ring. A section is a function of the SET of hands applied (never their order), so a crash rebuilt from hand_history is bit-identical. applyHudHand is the only writer: live hands, the load ring, the boot catch-up and the backfill.
- LOADED BEFORE HIS FIRST HAND: all of a player's family rows (PLO4, PLO5, NLH) load at sit, table move, Lightning pool entry, and at boot through the table re-seat. A decision never waits on a database. A cold opponent is counted (`opponent_record_cold`) and warmed.
- THE READ (`OpponentRecordRead`): his own cell in this context updates a prior made from his other contexts and games. Each is moved by people's measured offset and carried at the measured agreement (`rhoContext`, `rhoGame`), then shrunk at people's measured K. The answer is a Beta mean and sd with the evidence per level; there is no count floor. Constants are fitted on people only (Nov 4-20 2026, 19,846 hands; `scripts/opponent-record-fit.ts`).
- Every decision carries every opponent's read for its context (`opponentRecord`). The field is bound in the request key and never in the sampling key. In stage 1 no decision reads it.

## Grade

| Bar                             | Recorded                                                                                                            | Verdict    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------- |
| SJ1 flag-off                    | 0 differences in 28,000 (option absent), and 0 in 28,000 with `+raw:opponentRecordIsOnePerPlayer=true`              | PASS       |
| SJ0 stage 1 changes no decision | field outside the sampling key (test); flag-off with the option on 0                                                | PASS       |
| SJ3b crash between checkpoints  | 1 / 50 / 500 unpersisted hands rebuilt from history: bit-identical                                                  | PASS       |
| SJ2d other-game prior           | a player with PLO4 and NLH rows and no PLO5 row is read on his first PLO5 decision from the cache                   | PASS       |
| SJ5' no wait                    | law: no database call or await on the record decision path; no table/seat/shard/worker/fence key (mutation-checked) | PASS       |
| SJ5b boot read                  | root cause fixed with a test (see HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md)                                           | PASS       |
| SJ2-SJ17 decision bars          | stage 2 not built                                                                                                   | NOT GRADED |

## Replay

- Replay: NOT RUN (stage 1 of 2: no decision reads the record yet; the audited replay runs with the stage-2 grade)
