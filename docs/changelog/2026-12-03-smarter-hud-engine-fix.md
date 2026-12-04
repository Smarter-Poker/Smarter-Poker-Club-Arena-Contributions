# The Smarter HUD: engine fixes and the rollout gate (lane ENGINE-FIX, 2026-12-03)

Owner order December 3, 2026: a built-in HUD for VIP card holders. Brief: `docs/player-hud/BRIEF.md`.
Nothing here is published, deployed, applied, merged or switched on. The HUD is OFF by default
(`playerHud.rollout` compiled default 0).

This lane took the hostile engine review of the HUD (3 High, 8 Medium, 9 Low), re-checked every finding
against the code on disk, fixed each cause at its line with a test that pins it, and replaced the on/off
environment switch with a three-position rollout.

## Per-finding table

"Already fixed" means the integration lane had fixed it before this lane read the code. Every other finding
was still present on disk exactly as the review describes.

| Finding                                                                     | Status                                              | The cause, and what changed                                                                                                                                                                                                                                                                                                                                                                                        | Pinned by                                                                                                              |
| --------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| H1 `/hud/player` never spends a trial hand                                  | fixed now                                           | The trial was spent by a request, and only the table route spent. It is now spent where a hand is ACCEPTED: one trial hand for each accepted hand the viewer was dealt into while the HUD is being served to him. Both routes mark him as served.                                                                                                                                                                  | `handlers/playerHud.test.ts` "REVIEW H1", `PlayerHudEntitlement.test.ts`, `PlayerHudEngineFix.test.ts` "REVIEW H1, M1" |
| H2 tournament plates throw away lifetime evidence                           | fixed now                                           | `preferFormat` shrank the format count toward the POPULATION. The format count is now shrunk toward the player's own lifetime rate: `(h + k * life) / (n + k)`; tone still against the population prior.                                                                                                                                                                                                           | `PlayerHudEngineIntegration.test.ts` "REVIEW H2", "NO DOUBLE COUNTING"                                                 |
| H3 migration refused by the cost-shape guard                                | already fixed                                       | The prune probe uses fixed literal cutoffs. Confirmed by importing and running the reviewer's guard modules (below).                                                                                                                                                                                                                                                                                               | guard run, below                                                                                                       |
| M1 trial metered per request                                                | fixed now                                           | Same cause and fix as H1.                                                                                                                                                                                                                                                                                                                                                                                          | as H1                                                                                                                  |
| M2 trial count saved last, failing save silent                              | fixed now                                           | Save steps (usage and trial counts) run FIRST on every save and at the graceful stop, and on their own 5-minute timer. Two failing saves in a row raise `OpponentHudPlayerHudSaveFailing` through the lifetime store's Production Alerts sink.                                                                                                                                                                     | `PlayerHudEngineFix.test.ts` "REVIEW M2, M3", "a save that keeps failing"                                              |
| M3 unsaved format hands gone for good                                       | fixed now for format profiles; NOT for versus pairs | Saves are oldest-unsaved first, 100 rows a call, 4 calls at a time, both tables at once. A restart is caught up from `hand_history` at the next arming (the sync point). Versus pairs are not caught up: see "Not fixed".                                                                                                                                                                                          | `PlayerHudEngineFix.test.ts` "REVIEW M3" (8 tests)                                                                     |
| M4 displayed rate is not the rate of the printed sample                     | fixed now                                           | `statPart` used the Horses' recency-blended count. The display rate is now made of LIFETIME counts with the population shrink; the recency layer feeds the trend only. With no population prior the raw rate prints from 20 opportunities, null below; never a shrink toward 50%.                                                                                                                                  | `PlayerHudBuilder.test.ts` "REVIEW M4(a)", "REVIEW M4(b)"                                                              |
| M5 HUD depends on a Horse switch and writes its telemetry                   | fixed now                                           | The lifetime store has a second arming reason that maintains profiles and turns on no decision consumer. HUD reads use their own event name and stay out of the readiness clock.                                                                                                                                                                                                                                   | `services/OpponentHudPlayerHudReason.test.ts` (9 tests)                                                                |
| M6 tournaments without a known contract never counted, polled every 15 s    | fixed now                                           | The recorder had its own classifier that refused a null or new contract. It now calls the read path's `playerHudFormatOf`. A row that was read is a definite answer; a failed read is retried with a doubling pause up to ten minutes.                                                                                                                                                                             | `PlayerHudFormatStore.test.ts` "REVIEW M6" (2 tests)                                                                   |
| M7 membership read has no timeout, a failed read makes a VIP a trial viewer | fixed now                                           | One read in flight per viewer, given up after 2 s. On failure the last good verdict stands for five minutes, otherwise `locked`. A failed read never answers `trial`, so it never spends.                                                                                                                                                                                                                          | `PlayerHudEntitlement.test.ts` "REVIEW M7" (3 tests)                                                                   |
| M8 second parse and whole-cache eviction on every hand                      | fixed now                                           | The recorder takes the record the lifetime store just parsed. Eviction happens on insert (64 entries looked at) and at the end of a save; unsaved work is never dropped.                                                                                                                                                                                                                                           | `PlayerHudEngineFix.test.ts` "REVIEW M8" (3 tests)                                                                     |
| L1 "Shove 100%" at n = 1                                                    | fixed now                                           | Raw-rate rows print from 20 opportunities; below that `pct` is null and `n` is still sent.                                                                                                                                                                                                                                                                                                                         | `PlayerHudBuilder.test.ts` "REVIEW L1"                                                                                 |
| L2 last trial hand flips to locked on a repeat                              | fixed now                                           | A hand is spent when it ENDS; a (table, hand) already granted on trial stands to the end of that hand.                                                                                                                                                                                                                                                                                                             | `handlers/playerHud.test.ts` "REVIEW L2"                                                                               |
| L3 eight tables remembered                                                  | fixed now                                           | A hand is metered by its own id. No per-table memory decides a charge.                                                                                                                                                                                                                                                                                                                                             | `handlers/playerHud.test.ts` "REVIEW L3"                                                                               |
| L4 limiter sweeps the whole map                                             | fixed now                                           | At most 16 entries looked at per request, from the oldest.                                                                                                                                                                                                                                                                                                                                                         | `handlers/playerHud.test.ts` "REVIEW L4"                                                                               |
| L5 Lightning 404, unsupported variants answer an empty `vip` packet         | fixed now                                           | Lightning rooms are served (the hand the room is shown). A game outside Hold'em, PLO4 and PLO5 answers 404 `This Game Has No HUD Yet` on all three routes.                                                                                                                                                                                                                                                         | `handlers/playerHud.test.ts` "a Lightning room", "a game outside the three families"                                   |
| L6 prune is a sequential scan; rows rewritten whole                         | not fixed, by decision                              | No index added: an index on `wm_ms` is rewritten by every save of every pair, which costs more write-ahead log than the scan it would save four times a day. Reasoning is in the migration header. The whole-row rewrite at each save is unchanged.                                                                                                                                                                | -                                                                                                                      |
| L7 usage probe and a poisoned batch                                         | partly fixed                                        | `fn_player_hud_usage_add` now skips, alone, a row the usage table itself refuses instead of failing its batch for ever; the engine does not send that batch again and reports the save as NOT clean, so a database that refuses the HUD's rows raises the save alert instead of quietly losing trial counts. The probe still writes for a real `profiles` row; the table's own DDL is still not in the repository. | `PlayerHudEngineIntegration.test.ts` "REVIEW L7"; SQL parse and guard run, below                                       |
| L8 versus and stack-band definitions                                        | fixed now                                           | Showdowns Won/Lost Vs You count only an OUTRIGHT win. Fold To Your C-Bet has no prior (the population has none for that event). A seat that never acted preflop stands in with a starting stack worked out from the public record, not its end-of-hand stack.                                                                                                                                                      | `PlayerHudVersusProfile.test.ts`, `PlayerHudFormatProfile.test.ts` "REVIEW L8" (3 tests)                               |
| L9 lapsed VIP and new account get a fresh trial                             | decided and built                                   | A trial is once per account, ever. A lapsed member is `locked`. A new account is a new account.                                                                                                                                                                                                                                                                                                                    | `PlayerHudEntitlement.test.ts` "THE TRIAL IS ONCE PER ACCOUNT"                                                         |

## What changed, by task letter

**A. Trial metering.** `PlayerHudEntitlement.onAcceptedHand(handId, dealtUserIds)` is told every accepted hand
by the recorder (`PlayerHudFormatStore.setHandListener`). A viewer is "being served" for ten minutes after a
packet with a seat (`/hud/table`) or with groups (`/hud/player`). `/hud/me` marks nothing: a player's own
numbers are free. The usage feature `player_hud` is metered by the same event, so
`docs/player-hud/MEASUREMENT.md`'s count now means "accepted hands he was dealt while the HUD was served to
him", not "packets".

**B. Format numbers.** `PlayerHudFormatBuilder.towardOwnLifetime`. The printed `n` is the larger of the
lifetime and the format opportunities: every lifetime opportunity is in the rate (through the lifetime rate
it is shrunk toward) and the format's are among them. The two are never added.

**C. Display rates.** `PlayerHudBuilder.buildPlayerHudStatDetail`. `PLAYER_HUD_RAW_RATE_MIN_N = 20`.

**D. Saving.** `PlayerHudFormatStore`: steps first; `PLAYER_HUD_PERSIST_BATCH = 100`,
`PLAYER_HUD_PERSIST_PARALLEL = 4`; a closing save first finishes the reads of profiles still loading. The
sync point is ONE row of the format table (`nlh|cash|#sync`), written at a save, never per hand. The
catch-up runs once per arming, at the first hand the process accepts, reads `fn_opponent_hud_hands_page`
(the function the lifetime store's own catch-up already reads), is bounded to a four-hour gap and 400
pages, is tried three times, and has no timer and no database function of its own. It waits while another
process may still be saving (an OPEN sync point not yet 35 minutes old).

**E. The second arming reason.** `OpponentHudStore.setPlayerHudReason`. `armed()` now means "armed for Horse
decisions"; `maintaining()` is "either reason". `packetFor`, the snapshot field and the two NLH consumers
read the Horse reason only. With the Horse reason on, a HUD read does nothing in the store at all.

**F. One classifier.** `playerHudGroupForTournamentRow` calls `PlayerHudTable.playerHudFormatOf`. The engine's
own tournament row is used when it holds it (`GameServer.playerHudTournamentRow`), otherwise one database
read of `format_contract, variant, tournament_type, satellite_target_id`.

**G. Membership read.** `PlayerHudEntitlement.viewer`. `PLAYER_HUD_MEMBERSHIP_READ_TIMEOUT_MS = 2000`,
`PLAYER_HUD_MEMBERSHIP_GRACE_MS = 5 minutes`, `PLAYER_HUD_MEMBERSHIP_RETRY_MS = 5 s`.

**H.** See M8, L4, L5, L8, L9 above.

**I. Migration.** No table, function, column or index added. Guards run on the file as it now stands:
`migrationCostRisks`, `unboundedInstallTimeFunctionCalls`, `overBudgetCalls`, `overBudgetRelationReads`,
`wallClockLatencyGates`, `wideLiveTableScans`, `overBudgetStatementTimeouts`, `correlatedHotTableSubqueries`,
`operationalAlertTriggerDoubleIngest` (`scripts/ci/migration-cost-shape.mjs`), `missingProbes`
(`migration-function-probes.mjs`), `migrationTransactionShape` (`migration-transaction-shape.mjs`) and
`installerClaimRisks` (`migration-installer-claim-shape.mjs`): every list empty, transaction shape ok. The
file parses with pglast (26 statements, 14 PL/pgSQL bodies). It has still not been executed on a PostgreSQL.

**J. The dollar sign.** The plate label of stat id `wsd` is `Won At SD` (was `W$SD`; the arena strips dollar
signs from display copy). Every label the engine can send was collected from built packets on every format
and passed through `titleCaseText` of `scripts/ci/check-title-case.mjs`: unchanged, no em dash, no currency
sign.

**K. The rollout.** `server/src/services/playerHud/PlayerHudRollout.ts`, runtime setting
`playerHud.rollout`. Truth table and the exact text that sets it: `docs/player-hud/OWNER-VERIFICATION.md`
section 4. `PLAYER_VIP_HUD` no longer turns anything on; its one meaning is the hard off (`off`).

## Files outside the HUD directories

- `server/src/services/OpponentHudStore.ts`: the second arming reason, the `hud` event, the parsed-hand
  handover, the alert passthrough.
- `server/src/engine/runtimeSettings/registry.ts`: the key `playerHud.rollout` and its consumer name.
- `server/src/engine/runtimeSettings/compiledDefaultsMatchTheCode.law.test.ts`: the key's default and reader.
- `server/src/GameServer.ts`: `playerHudTable` answers a Lightning room; `playerHudTournamentRow`.
- `server/src/lightning/LightningHandHost.ts`: one read-only getter, `handVariant`.
- `server/src/index.ts`, `server/src/router.ts`, `server/src/services/supabase/handHistory.ts`,
  `server/src/lightning/LightningHandBackend.ts`: NOT changed.

## Not fixed, and why

- **Versus pairs are not caught up after a restart.** Which viewers held HUD access when a past hand was
  dealt is not in the hand record, so the versus counts of hands a stop cut off stay uncounted. Format
  profiles are caught up.
- **A gap older than four hours is not read back** (counted in `catchUpSkippedOld`).
- **Hands dealt while recording was off are not in the format profiles.** That includes everything before
  the first arming, and at rollout 1 everything outside a staff viewer's session. The format numbers are
  shrunk toward each player's own lifetime rate, so they read as his lifetime figure until evidence builds.
- **The printed `n` on a tournament plate is his lifetime sample**, not the format's. Printing both needs a
  new field in the contract, which is the client lane's file as well; not changed here.
- **The lapsed-member rule reads the membership row.** If billing clears both `is_vip` and
  `vip_expires_at` when a membership ends, that account reads as never a member. Not checked against the
  database.
- **L6 and the rest of L7**, as in the table.
- **Lightning between two hands** answers `Table Not Ready` (404), which the client treats as "not available
  for this table" and backs off from for a minute.
- **`trialHandsLeft` can now be 0 with access `trial`** (the hand in progress when the trial ran out).

## Risks to know before merging

- **A settings version naming `playerHud.rollout` is refused whole by an engine that does not register the
  key.** Publish only after this release is sealed and serving, and publish a version without the key before
  rolling the engine back below it (`docs/player-hud/OWNER-VERIFICATION.md`, section 4).
- **With the Horse option off in production and the HUD recording**, the lifetime store activates for the
  first time under the HUD's reason: it reads the priors, prewarms, and catches up from its sync point. With
  no sync point, or one older than 48 hours, it raises `OpponentHudSyncHeld` until the backfill runs. The
  production state of that option was not checked.
- **Nothing here has run against a real database, a real settings row, a real engine or a real phone.**

## Verification

Run on the branch checkout, 2026-12-03:

- `cd server && NODE_OPTIONS=--max-old-space-size=5200 npx tsc --noEmit`: exit 0, no output.
- `cd server && npx vitest run src/services/playerHud src/handlers src/lightning src/engine/opponentHud src/services/OpponentHudStore.test.ts`:
  121 files passed, 1831 tests passed, 2 skipped (the last run, after every edit).
- The 54 other server test files that reference `OpponentHudStore`, the runtime settings or the HUD
  (`src/benchmark`, `src/engine` Horse laws, `src/engine/runtimeSettings`, `src/engine/horseDecision/lane.test.ts`,
  `src/observability`, `src/services/OpponentHud*.test.ts`, `src/services/HorseCashStackCeiling.law.test.ts`,
  `src/services/HorseUnrootedReadersAuthority.test.ts`, `src/testing`): 54 files passed, 642 tests passed. (Run
  before the last two edits, which touched only `server/src/services/playerHud` and one comment in
  `OpponentHudStore.ts`.)
- `npx vitest run src/services/playerHud src/handlers/playerHud.test.ts src/services/OpponentHudStore.test.ts src/services/OpponentHudPlayerHudReason.test.ts src/engine/runtimeSettings`
  (after every edit): 20 files passed, 455 tests passed.
- Root: `npx vitest run tests/law-registry.law.test.ts` with the migration scan tests
  (`a-migration-proves-its-functions-before-commit`, `a-migration-version-is-reserved-not-guessed`,
  `unit/migrationVersionUniqueness`, `unit/aMigrationFitsTheInstallBudget`, `unit/aMergedMigrationIsInstallable`,
  `unit/migrationCatalogLiterals`, `unit/migrationInstallBudget`) and the copy laws
  (`the-club-arena-shows-no-dollar-sign`, `the-local-gate-runs-the-title-case-check-on-server-copy`,
  `a-unit-suffix-is-not-a-word`): 11 files passed, 4857 tests passed.
- Root: `tests/the-opponent-hud-renders-only-for-an-entitled-viewer.law.test.tsx`,
  `tests/opponent-hud-is-never-rendered.law.test.ts`, `tests/unit/holdemBlanketScoreboard.test.ts`,
  `tests/the-runbook-names-what-it-cites.law.test.ts`: 4 files passed, 314 tests passed.
- `node scripts/ci/check-ui-text.mjs`: "check-ui-dollar: OK - no dollar sign in UI text (8930 files)" and
  "check-ui-text: OK - no em dashes in UI text."
- `node scripts/ci/check-title-case.mjs`: "OK - every static word on every page starts with a capital."

Not run: the whole server suite, the whole root suite, the client lane's tests and the render harness.

## Lane STORE-FIX: the Horse store review's named changes 1, 2 and 4

From the independent review of the lifetime store's second arming reason (verdict: safe with named changes).

1. **`takeParsedHand` hands over an immutable view.** `onAcceptedHand` deep-freezes the parsed record (seats,
   actions, board, showdown, winners) before the ring keeps it, and the per-player deltas (objects and arrays)
   before `lastParsed` holds them (`deepFreezeParsed` in `server/src/services/OpponentHudStore.ts`). Every
   lifetime-store path was checked for writes first: `handRecordFromRow` builds them, `extractHandDeltas` only reads
   the record (`positionsOf` sorts a copy), `applyHudHand` only reads both (a new tuple per stat, instances spread
   into `profile.last`), the ring only pushes references, and the player HUD's recorder only reads. So freezing breaks
   no path, and a write by a second consumer now throws instead of changing what the ring later replays. The deltas'
   `stats`/`xc` Maps cannot be frozen; the store never reads a hand's deltas again after `onAcceptedHand` returns.
2. **Horse-graded telemetry is Horse-only.** While the Horse reason (`omahaOpponentLifetimeHud`) is off and the HUD
   reason keeps the store maintaining, seat, move, lightning, hand and boot events no longer enter `asked`, the
   ready-latency record or the `opponent_hud_event_*` / `opponent_hud_ready_*` counters. They are counted as
   `opponent_hud_maintain_event_*` and `opponent_hud_maintain_ready_ms_*`, and their first-asked time is kept in a
   separate `maintainAsked` map that feeds only the load-gap catch-up check (so no hand is lost). Switching the Horse
   reason off moves the players still waiting from `asked` to `maintainAsked`. With the Horse reason on, `maintainAsked`
   stays empty and every counter is the same as before (proved by running the new Horse-on test against the
   pre-change store too).
3. **Stale comments fixed** in `handHistory.ts`, `LightningHandBackend.ts`, `router.ts` (x2) and `index.ts`: the switch
   is the runtime setting `playerHud.rollout` (0 off, 1 platform staff, 2 every entitled seated player), and the env
   `PLAYER_VIP_HUD=off` is a hard off.

Tests: four new cases in `server/src/services/OpponentHudPlayerHudReason.test.ts` (Horse off + HUD on: no Horse
counter, no latency, maintenance names fire, boot included; Horse on: Horse telemetry identical with the HUD reason
on or off, no maintenance name; Horse switched off during an in-flight load: no Horse latency; the frozen hand-over
and an untouched ring replay). The three telemetry/freeze cases fail on the pre-change store. Verified:
`OpponentHudPlayerHudReason`, `OpponentHudStore`, `src/engine/opponentHud` and every test that reads the store's
source or counter names: 19 files, 417 tests passed. Server `tsc --noEmit`: no error outside `src/integrity/`
(another lane's in-flight work).

## Lane BETA-LIST: rollout 1 is an explicit beta list, not platform staff (2026-12-03)

Owner order, December 3, 2026: "ONLY ACTIVATE FOR ME AT THE MOMENT, I'LL BETA TEST EVERYTHING ... THEN WE WILL
LAUNCH IT TO A FEW MORE PLAYERS, BEFORE OPENING IT UP TO EVERYONE." Rollout 1 meant `profiles.role` in
`admin`, `superadmin`, `god` (three accounts). It now means the beta list.

- **Migration** (`supabase/migrations/20261203195942_player_hud_format_and_versus_profiles.sql`, same file, same
  single transaction): table `player_hud_beta_users (user_id uuid primary key, added_at, note)`, row level
  security on with no policy, revoked from PUBLIC, anon, authenticated, no foreign key; service-role read
  `fn_player_hud_beta_users()` returning `uuid[]` (at most 1000, never NULL); one seeded row,
  `47965354-0e56-43ef-931c-ddaab82af765`, note `Owner beta (KingFish), 2026-12-03`; a probe (owner on the list,
  an added id read back, unwound). Schema manifest fragment and `PlayerHudFormatVersus.law.test.ts` now count
  four tables and eleven functions and pin the one seed row.
- **Engine:** `server/src/services/playerHud/PlayerHudBetaList.ts` holds the list in memory, reads it at most
  once a minute, one read at a time, given up after 2 s; a failed or malformed read keeps the last good list,
  and with none ever read nobody is served. `admit` (`server/src/handlers/playerHud.ts`) at rollout 1 asks the
  list for the token's user; anyone not on it (platform staff included) gets the bytes of rollout 0 and nothing
  else is done for him, not even a membership read. A listed caller is then served by his entitlement as at
  rollout 2. Recording at rollout 1 is unchanged except for the name: only inside a served beta viewer's
  15-minute session. Renamed `PLAYER_HUD_ROLLOUT_STAFF` -> `PLAYER_HUD_ROLLOUT_BETA`,
  `PLAYER_HUD_STAFF_SESSION_MS` -> `PLAYER_HUD_BETA_SESSION_MS`, `notePlayerHudStaffServed` ->
  `notePlayerHudBetaServed`, dep `noteStaffServed` -> `noteBetaServed`, new dep `betaList`. Removed the
  staff-role check entirely: `PLAYER_HUD_STAFF_ROLES`, `isPlayerHudStaffRole`, the verdict's `staffRole` and
  the `role` column of the membership read (nothing else used them). Registry description of
  `playerHud.rollout`: `1 = Beta List Only`; key and 0/1/2 meaning unchanged.
- **Docs:** `docs/player-hud/OWNER-VERIFICATION.md` section 4 describes rollout 1 as the beta list and carries
  the exact migration template for adding (or removing) a player; the release-order section is unchanged.
- **Tests:** new `server/src/services/playerHud/PlayerHudBetaList.test.ts`; `playerHud.test.ts` "THE ROLLOUT
  GATE" rewritten (a staff account NOT on the list gets the bytes of rollout 0; listed caller served by
  entitlement, locked when his trial is spent; a list that cannot be read serves nobody);
  `thePlayerHudReadsNoCards.law.test.ts` pins the list's one `rpc` and the membership select without `role`.

Verified on this worktree: server `tsc --noEmit` exit 0; server vitest `src/services/playerHud`,
`src/handlers/playerHud.test.ts`, `src/engine/runtimeSettings`; root vitest `tests/law-registry.law.test.ts`,
`tests/unit/migrationVersionUniqueness.test.ts`, `tests/unit/aMigrationFitsTheInstallBudget.test.ts`,
`tests/unit/aMergedMigrationIsInstallable.test.ts`, `tests/a-migration-proves-its-functions-before-commit.law.test.ts`,
`tests/every-rpc-the-engine-calls-is-one-the-engine-may-execute.law.test.ts`,
`tests/a-migration-passes-productions-ddl-guards-before-merge.law.test.ts`; guard modules (`migrationCostRisks`,
`unboundedInstallTimeFunctionCalls`, `overBudgetCalls`, `overBudgetRelationReads`, `wallClockLatencyGates`,
`wideLiveTableScans`, `overBudgetStatementTimeouts`, `correlatedHotTableSubqueries`,
`operationalAlertTriggerDoubleIngest`, `missingProbes`, `migrationTransactionShape`, `installerClaimRisks`): every
list empty, transaction shape ok; pglast parses the file (48 statements). Not run on a PostgreSQL; no database
touched; whether the seeded id is the owner's playing account in production was not read.
