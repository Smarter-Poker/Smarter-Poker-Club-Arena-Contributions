---
group: Opponent Memory
options: [opponentRecordIsOnePerPlayer]
guards:
  [
    server/src/engine/opponentRecord/anOpponentIsReadFromHisOneRecord.law.test.ts,
    server/src/engine/opponentRecord/anOpponentIsReadFromHisOneRecordOnHandOne.law.test.ts,
    server/src/engine/opponentRecord/aRecordStyleIsReadFromTheOneRecord.law.test.ts,
    server/src/engine/opponentRecord/aRecordFieldNeverMovesTheStrategyDraw.test.ts,
    server/src/engine/opponentRecord/anOpponentRecordLearnsOnlyShownCards.law.test.ts,
    server/src/engine/opponentRecord/theOneRecordIsEngineOnly.law.test.ts,
    server/src/services/OpponentRecordStore.test.ts,
    server/src/engine/aForensicHardeningCoActivation.law.test.ts,
  ]
---

### opponentRecordIsOnePerPlayer (lead-15 lane SEATJOIN, 2026-12-05, ships dark)

- Symptom: owner, Dec 3 11:12-11:13 PM: a player new to the TABLE, with an established history, must be played from his full shared record on his first hand ("Horses have a shared memory, and should be picked up from the very first hand").
- Why: every opponent read was filed by context or kept per decision worker (audit `plo-lead7-01TLQer8/l14-seatjoin/A-TRACE.md`):
  - the durable rows are keyed game x cash/tournament x table size x speed/ante, so a new size (heads-up always), game or speed started empty;
  - the style postflop maps and the bet reads lived in each worker for 72 hours, fed by a mirror that sheds;
  - the one lifetime per-player store (the HUD) had no decision reader.
    On top of that, every consumer waited on 8-40-hand steps.
- How it got there: each read was added for one context. "A new table is not a new player" was patched with a 0.6-weight donor for short<->full only, never as one record.
- Fix: ONE record per player, the per-context sections of the lifetime HUD profile, written only by applyHudHand. The sections are set-determined (crash rebuilds are bit-identical) and all families load at sit, Lightning entry and boot. The read (`OpponentRecordRead`) carries his other contexts and games as a prior at people's measured agreement, with mean and sd and no count floor. Decision consumers (exploit counters, style reads, Omaha and Hold'em shown-bet reads) read from the decision's installed record packet when `opponentRecordIsOnePerPlayer === true`.
- Forensic hardening on main port:
  - `workerRuntime.ts` clears `clearDecisionRecord()` inside every `finally` block (`executeFast`, `runOptionShadowStage`, `executeDeep`) so thrown or early-returned decisions can never leak `installed` or `recordRows` onto the next hand.
  - `HorseOmahaBetRead.ts` bumps `betReadEpoch` on `omahaBetReadSetRecordRows` / `omahaBetReadWithRecordRows` / `omahaBetReadWithoutRecordRows`, fixes leave-one-out subtraction against `pop` in `omahaOwnRecordOf` to subtract the store's own row (`ownRow`) rather than `recordRows`, and saves/restores `fastRows`, `activeRecency`, `activeRecencyAtMs`, and `omahaRecordOwnCellReadPending` in `omahaBetReadRecordRowsOf`.
  - `HorseHoldemBetRead.ts` preserves the 166-slot row layout (`HOLDEM_BET_READ_ROW_SLOTS === SLOTS`) and the isolated `'tournament'` partition (`rowGet` never serves cash `recordRows` into `mode === 'tournament'`), and `holdemBetReadRecordRowsOf` uses `holdemBetReadNewStore()` with `finally` restoration of `activeRecency`/`activeRecencyAtMs`.
  - `HorseLogic.decide` masks `recordRows` via `omahaBetReadWithoutRecordRows` / `holdemBetReadWithoutRecordRows` whenever `opts.opponentRecordIsOnePerPlayer !== true || opts.mind === false`, preventing `packet.bet` leakage in shadow mode, split-trial before-arms, or OWF-only decisions, and keys `omahaFacingBetEvCountMemo` on `owfOn`, `recordId`, and `betReadVer`.
  - `OpponentHudStore.ts` preserves all six HUD consumer lists, trial-aware arming, `setRecordReason` ordering before `setArmed`, `'nlh'` prewarm when `recordOn()`, and N-1 RPC fallback from `fn_opponent_hud_hands_page_v2` to `fn_opponent_hud_hands_page`.
- Guard: `server/src/engine/opponentRecord/anOpponentIsReadFromHisOneRecord.law.test.ts` (no database call or await on the record's decision path; no table/seat/shard/worker/fence key; every family loads at sit; mutation-checked), `server/src/engine/opponentRecord/anOpponentIsReadFromHisOneRecordOnHandOne.law.test.ts`, `server/src/engine/opponentRecord/aRecordStyleIsReadFromTheOneRecord.law.test.ts`, `server/src/engine/opponentRecord/anOpponentRecordLearnsOnlyShownCards.law.test.ts`, `server/src/engine/opponentRecord/theOneRecordIsEngineOnly.law.test.ts`, `server/src/services/OpponentRecordStore.test.ts` (crash rebuild bit-identical; the other-game prior from the cache), `server/src/engine/opponentRecord/aRecordFieldNeverMovesTheStrategyDraw.test.ts`, and `server/src/engine/aForensicHardeningCoActivation.law.test.ts`.
- Gap (open): tournaments have no fitted cells yet; a tournament registration is not seen by the engine, so the record loads at table assignment.
