# A Probe Locked The Hand Save And Three Events Froze (2026-12-02)

Incidents: `77e30480` DatabaseWriteRetriesExhausted, `84a55549`
ClubArenaEngineKillStorm, `153d749a` PokerTablesFrozen, `816b36a9`
TableStoppedDealing. One cause, four alerts.

## What Happened (UTC)

| Time                 | Event                                                                                                                                                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 22:40:14             | A direct `postgres` session (Supavisor, pid 2409568) opens against production.                                                                                                                                                    |
| 22:40:25             | It runs an unmerged migration draft in one transaction: `CREATE OR REPLACE` of two functions, then `DROP TRIGGER` and `CREATE TRIGGER` on `smarter_private.hand_submission_dispositions`. The table is now held ACCESS EXCLUSIVE. |
| 22:40:26             | The first `fn_f06_retain_hand_continuation` call queues behind the lock. That function reads the table on every hand save.                                                                                                        |
| 22:40:30             | Still inside the transaction, the session starts a 35 s verification query (`fn_sp_daily_metrics_compute`). 323 hand saves queue; PostgREST cancels each at its 8 s statement timeout.                                            |
| 22:40:34             | Engines begin retrying (`retain retry attempt=2 sqlstate=unknown`). The budget is four attempts of 8 s, about 34.5 s.                                                                                                             |
| 22:41:01 to 22:41:06 | Every retry is spent. 63 tournament tables fence themselves (`hand_continuation_unproven`). KillStorm and DatabaseWriteRetriesExhausted fire.                                                                                     |
| 22:41:05             | The probe finishes and rolls back. The lock was held 38 s. The trigger never existed afterwards.                                                                                                                                  |
| 22:41:51 to 22:43:15 | Seven events are handed to successor generations and deal again.                                                                                                                                                                  |
| 22:41 to 23:00       | Afternoon Free Buy (511 players), Satellite Into 25 Chip Bankroll Builder #2 (35) and Evening Mystery Bounty PLO5 (26) deal nothing. PokerTablesFrozen and TableStoppedDealing fire.                                              |
| 23:00:53             | The fifteen minute dark event sweep retires the three managers.                                                                                                                                                                   |
| 23:02:28             | All three events are dealing again. No chips moved wrongly; every unfinished hand was replayed or disposed by its successor.                                                                                                      |

## Why It Broke

1. **A migration probe carried DDL against production.** DDL policy rule 7
   already forbids it. A rule in a document did not stop it.
2. **The guard built for exactly this looked at one schema.**
   `fn_ca_writer_lock_sentinel` (rule 9) cancels a direct session that keeps
   live requests waiting on a table lock for 15 s. Its candidate read was
   `n.nspname = 'public'`. The hand save's tables live in `smarter_private`,
   so it never looked. With the guard working, the probe is cancelled inside
   20 s and the engine's 34.5 s retry budget absorbs it: no table dies.
3. **The guard could not end an idle holder.** It only sent
   `pg_cancel_backend`, which a session idle in transaction ignores (the
   2026-09-08 shape). Not what happened here, but the same hole.
4. **A lost sequence zero save left a table alive and unresolvable.** A table
   that loses a mid hand batch is fenced by `HandContinuationLane` and a
   successor decides the hand. Six tables lost the first save of a hand that
   had not started. That refusal surfaced as an ordinary deal error: the
   engine kept running with a permit already `attempted`, a controller it may
   not start, and a save it can neither prove nor cancel.
5. **The successor drain waited on those tables for ever.** The manager asked
   for a successor and parked every live table. The drain completes only when
   every running table is at a hand boundary. The six tables were parked but
   never at a boundary, and a parked table is exempt from the no seat watchdog
   that would otherwise have fenced it a minute later. Only the dark event
   sweep (fifteen live minutes) broke the wait.

## The Fixes

| Layer    | Change                                                                                                                                              | Where                                                                                            |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Database | The sentinel guards every schema this project owns, chosen by schema owner and never by name.                                                       | `supabase/migrations/*_the_writer_lock_sentinel_guards_every_schema_and_ends_an_idle_holder.sql` |
| Database | A holder idle in transaction is terminated; an active one is cancelled.                                                                             | same                                                                                             |
| Engine   | An unanswered sequence zero save fences the table where it is refused, the same door a mid hand batch takes.                                        | `server/src/engine/ServerTableEngineDealing.ts`                                                  |
| Engine   | A successor drain held only by parked tables with no decision clock is rebuilt from durable state after three minutes, through the dark event door. | `server/src/tournament/unprovedHandSuccessor.ts`, `TournamentManagerBase.ts`, `GameServer.ts`    |

## Hardening

- `tests/the-writer-lock-sentinel-guards-every-schema.law.test.ts` pins the
  owner based schema test (a schema name comparison fails the law), the
  terminate branch, the unchanged 2026-10-22 contract and the unchanged job.
- `server/src/tournament/aSuccessorDrainIsNeverHeldByAParkedTable.law.test.ts`
  pins the fence at the sequence zero save, the three minute rule, that a hand
  still being played is never treated as a wedge, and the owner's rebuild
  path (outside a freeze, under the repeated recovery ledger).
- `server/src/engine/OriginalControllerRuntime.test.ts` runs the real
  controller path: an unanswered sequence zero save fences once with
  `hand_continuation_unproven:transport_error sqlstate=unknown` and starts
  nothing; an unclassified failure still goes to the dealing loop.
- DDL policy rule 9 in `CLAUDE.md` now says every project schema and names
  this incident.

## How To Recognise It Again

- Postgres log: `still waiting for AccessShareLock on relation <oid>` with
  `Process holding the lock: <pid>`; read that pid's statements.
- Engine log: `[HandContinuation] retain retry attempt=N sqlstate=unknown` on
  many tables in the same second.
- `public.ca_writer_lock_sentinel_cancels` should now hold a row for the
  offending session within 20 s. No row means the sentinel did not see it:
  start there.
