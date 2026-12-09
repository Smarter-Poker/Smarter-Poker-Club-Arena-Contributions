import { ownTurnArmRefusal } from '../engine/PreActionOnOwnTurn.js';
import { confirmedHuman } from '../engine/HorseConfirmedSeatRole.js';
import { warmOpponentHudSeats } from '../services/OpponentHudStore.js';
import { horseSavedProfilePresence } from '../services/HorseSavedProfilePresence.js';
import { withoutValueSizeStamp } from '../engine/HorseOmahaValueSizeBand.js';
import { noteLightningHandForBankTheWin } from './LightningBankTheWin.js';
import { horseCashStackCeilingChips } from '../services/HorseCashStackCeiling.js';
import { horseCashStackCeilingBBFrom } from '../engine/runtimeSettings/apply.js';
import { priceLightningRunout } from './LightningRunoutEquity.js';
import { publicMemoryDomainFromRules } from '../engine/HorsePublicMemoryDomain.js';
import { recheckHorseFeaturesBeforeAcceptance } from '../engine/HorseFeatureAuthority.js';
import { recheckHorseQualifiedBeforeAcceptance } from '../engine/HorseQualifiedAcceptance.js';
import {
  keepOmahaMathCoreDecision,
  omahaMathCoreOwns,
  omahaMathCoreRecover,
} from '../engine/omahaMathCore/OmahaMathCoreAcceptance.js';
import {
  lightningOmahaRecoverState,
  type LightningOmahaRecoverInput,
} from './LightningOmahaRecoverState.js';

import { publicHandStatsFrame } from '../engine/presentation/publicHandStats.js';
import {
  recheckHorsePhase14BeforeAcceptance,
  observeHorsePhase14Execution,
} from '../engine/HorsePhase14Acceptance.js';
import { bindLightningHorseObservationIdentity } from '../engine/HorseObservationIdentity.js';
import { captureLightningHorseJournalCoordinate } from '../engine/HorseDecisionHandBinding.js';
import { cashRakeScope } from '../config/cashRakePolicy.js';
import { handRowEngineBuild } from '../releaseIdentity.js';
/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  ONE LIGHTNING HAND, DEALT (Lightning Phase 6, 2026-09-27)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The engine's second dealing path. A Lightning hand is formed by the SQL
 * barrier across players whose chips sit on DIFFERENT physical anchor seats,
 * so no ServerTableEngine owns it. This host deals it, one host per formed
 * hand, by REUSING the hand engine rather than copying it:
 *
 *   - the poker is HandController's, untouched: blinds, betting, side pots,
 *     showdown, rake and BBJ are computed exactly as at a physical table;
 *   - what clients see is the shared presentation the physical engine now
 *     publishes through (src/engine/presentation): projectLiveHandState for
 *     the room snapshot and the handEventFrames builders for every frame, so
 *     the events a Lightning client animates from are the physical ones
 *     (Animation Law, CLAUDE.md 10.6);
 *   - the clock is PreciseActionTimer and TimeBankEngine, presence is
 *     DisconnectEngine, keyed by this hand alone (`lightning:<hand_id>`), so
 *     no timer can outlive the hand or be carried into another;
 *   - a horse acts through the same turn timer and the same action door as a
 *     human, its decision from the same live horse decision lane a physical
 *     table asks, with its own style, mods and mind (CLAUDE.md 10.5);
 *   - a qualifying bad beat pays the Bad Beat Jackpot exactly as at a
 *     physical table, after settlement (LightningJackpot).
 *
 * THE SEQUENCE. begin_dealing -> fn_next_hand_number -> bind_hand_number ->
 * the host table's rules -> HandController with the formation's seats (the
 * dealer is the 'btn' seat; the blinds are the barrier's, passed as
 * `blindSeats` and never re-derived) -> start -> hole cards to their owners
 * and insert_hole_cards -> play -> settle -> post-commit obligations.
 *
 * MONEY MOVES ONLY THROUGH SETTLEMENT. Nothing before fn_lightning_settle_hand
 * writes a chip. Any failure before it abandons the instance with a reason
 * (the reaper's void path: nothing moved). Settlement is retried with ONE
 * request id per hand, so a retry can never settle twice; an outcome that is
 * still unknown after the retries is left to the reaper, which voids only an
 * instance that never completed.
 *
 * CARDS REACH ONLY THEIR OWNERS. Each participant is shown the hand in their
 * own room, keyed by their pool_session_id (never the instance id). The room
 * snapshot is the physical live payload - nobody's hole cards before
 * showdown - and a player's own cards travel only in the private `hole_cards`
 * frame, sent to that player's room for that player's sockets.
 *
 * FOLDS. Every explicit fold is final in HandController before the original
 * fn_lightning_fast_fold door releases the reservation. An early fold never
 * moves past another player's owed decision. Legacy fold_watch requests use
 * the same immediate release; committed exposure and any later unmatched-bet
 * refund remain under the original settlement's delta accounting.
 *
 * Live fast-fold feature pauses still refuse early folds; the legacy watch
 * flag additionally refuses legacy watch requests. Ordinary turn folds remain
 * available. Authentication, hand context and betting-stage guards apply to
 * every request identically for horses and humans.

 */
import { createHash } from 'node:crypto';
import {
  PostCommitStallEpisodes,
  classifyPostCommitAnswer,
  classifyPostCommitError,
  oldestPendingAgeMs,
  processPostCommitStallEpisodes,
  type PostCommitStallEpisode,
} from './LightningPostCommitStall.js';
import { HandController } from '../engine/HandController.js';
import { PreciseActionTimer } from '../engine/PreciseActionTimer.js';
import {
  horsePlanAcceptanceFromController,
  horsePlanWagerAcceptedExactly,
} from '../engine/HorsePlanEffectReceipt.js';
import {
  retireHorseExecutionWitness,
  settleHorseExecutionWitness,
  type HorseAcceptedAction,
} from '../engine/HorseExecutionWitness.js';
import { noteFire } from '../engine/BrainTelemetry.js';
import {
  horseUpgradeEvidenceArmed,
  noteHorseUpgradeEvent,
} from '../engine/HorseUpgradeEvidence.js';
import { TimeBankEngine, type TimeBankEvent } from '../engine/TimeBankEngine.js';
import { DisconnectEngine } from '../engine/DisconnectEngine.js';
import { playerActionContext } from '../engine/PlayerActionContext.js';
import { PreActionEngine, type PreActionType } from '../engine/PreActionEngine.js';
import {
  getLiveHorseDecisionWorker,
  type LiveHorseDecisionLane,
} from '../engine/horseDecision/index.js';
import { raiseFinancialAlert } from '../services/financialAlerts.js';
import { describeError, reportError } from '../services/errorReporter.js';
import { getFullRakeConfig, getPlayerCountCaps } from '../config/RakeConfig.js';
import { HAND_COMPLETION, handCompletionHoldMs } from '../config/handCompletionSpec.js';
import {
  bettingStructureFor,
  fixedLimitBetSize,
  fixedLimitStreetBounds,
  isFixedLimitCapped,
  potLimitBettingPot,
} from '../engine/BettingStructure.js';
import { projectLiveHandState } from '../engine/presentation/projectHandState.js';
import {
  accumulateBoard,
  antesPostedFrame,
  blindsPostedFrame,
  communityCardsDealtFrame,
  handStartedFrame,
  isAllInShowdown,
  normalizeShowdownResults,
  normalizeWinners,
  playerActionFrame,
  potDistributedFrame,
  potWinFrame,
  showdownCardsRevealedFrame,
  showdownFrame,
  turnChangeFrame,
  type ShowdownRecord,
  type WinnerRecord,
} from '../engine/presentation/handEventFrames.js';
import { buildDailyMissionHandEvents } from '../engine/dailyMissionEvents.js';
import type {
  AcceptedActionOrigin,
  ActionRecord,
  ActionType,
  Card,
  GameState,
  GameVariant,
  HandConfig,
  HandEvent,
  HandStage,
  SeatPlayer,
} from '../types.js';
import type {
  LightningFoldType,
  LightningOldestPendingPostCommit,
  LightningHandBackend,
  LightningHostRules,
  LightningParticipant,
  LightningSettleResult,
} from './LightningHandBackend.js';
import { lightningMetrics, type LightningMetrics } from './LightningMetrics.js';
import { traceLightningFold } from './LightningFoldTiming.js';
import { beginLightningStartTiming, type LightningStartSpan } from './LightningStartTiming.js';
import { lightningArrivalMs, lightningDealPresentationMs } from './LightningDealPresentation.js';
import { lightningTelemetry, type LightningTelemetry } from './LightningTelemetry.js';
import {
  lightningPreActionRecorder,
  type LightningPreActionEvent,
} from './LightningPreActionRecord.js';
import type { LightningDecision } from './LightningRegistry.js';
import type { LightningWorkerLogger } from './LightningClusterWorker.js';
import { settleLightningJackpot, type LightningJackpotDeps } from './LightningJackpot.js';
import {
  decideLightningHorse,
  noteLightningHorseCommitEvaluated,
  LIGHTNING_HORSE_MAX_BANK_BURN_MS,
  lightningHorseFastFoldReactionMs,
  lightningHorseIsAlreadyFolding,
  lightningHorseThinkTimeMs,
  shapeLightningHorseAction,
  type LightningHorseDecision,
} from './LightningHorse.js';
import {
  observeLightningHand,
  type LightningObservationDeps,
} from './LightningHorseObservation.js';
import { recordLightningHorseResults } from './LightningHorseResults.js';
import { buildLightningStatsFacts, type LightningFactsBuilder } from './LightningHandFacts.js';
import { horseDailyRollupContract } from '../services/HorseDailyRollupContract.js';
import { horseHoleCardsBasisContract } from '../services/HorseStatsBasisContract.js';
import { writeHandFacts } from '../services/supabase/handFacts.js';
import { handWritesOptionReceipts, writeHorseHandReceipts } from '../services/HorseHandReceipts.js';
import {
  countHandOptionReceipts,
  handOptionReceiptCounts,
} from '../engine/HorseHandOptionReceipts.js';
import { lightningVpipFloor } from './LightningHorseResults.js';
import {
  lightningHorseVpipFloorInput,
  lightningHorseVpipLedger,
  type LightningHorseVpipLedger,
} from './LightningHorseVpipLedger.js';
import {
  classifyLightningPreflopParticipation,
  lightningPoolVpipJudge,
  resolveLightningPoolVpipPolicy,
  type LightningPoolVpipJudge,
} from './LightningPoolVpipJudge.js';
import type { HorseReviewInput } from '../services/HorseHandReview.js';
import type { LiveHorseDecideOpts } from '../engine/horseDecision/protocol.js';
import { anonymousHandRoster, anonymousSeatName } from '../engine/presentation/anonymousSeat.js';
import {
  horseDecideOptsFromRuntimeSettings,
  lightningFastFoldTuningFrom,
  pinEngineRuntimeSettings,
  type LightningFastFoldTuning,
  type RuntimeSettingsSnapshot,
} from '../engine/runtimeSettings/index.js';
import {
  horseOpponentMemorySchema,
  readHorseOpponentProfiles,
} from '../services/HorseOpponentMemory.js';

/** One hand as fn_lightning_match_and_form returned it. */
export interface LightningFormedHand {
  clusterId: string;
  instanceId: string;
  handId: string;
  bb: string;
  sb: string;
  btn: string;
  /** The matcher order: big blind, small blind, seat 3 onward, button last. */
  players: string[];
  /** When the pass that formed it returned (for latency telemetry). */
  formedAtMs: number;
  /**
   * The Cluster's front table as the supervisor last read it (the host table
   * every hand binds to), when it knows one. Only a HINT: it lets the host
   * table's rules be read alongside begin_dealing, and is checked against the
   * table bind_hand_number names - the bind stays the authority.
   */
  hostTableHint?: string | null;
}

/** The slice of TableStateHub a host publishes through. */
export interface LightningHub {
  publish(roomId: string, payload: Record<string, unknown>): unknown;
  emitEvent(roomId: string, payload: Record<string, unknown>): void;
  sendToUser(roomId: string, userId: string, payload: Record<string, unknown>): number;
  /** Anonymous pool: open the room's alias book and register this hand's players (F4.3). */
  registerSeatUsers?(roomId: string, userIds: Iterable<unknown>, anonymousRoom?: boolean): void;
}

/** The host table's engine lease, which settlement fences on. */
export interface LightningLease {
  instance: string;
  generation: string;
}

/**
 * A player's time bank across Lightning hands (one per Cluster worker).
 *
 * TWO HANDS AT ONCE (2026-10-01 remediation). A player can be in two hands
 * (a fold frees them before the first settles), and each hand reads its bank
 * from here when it starts. So a record keeps the MINIMUM remaining it has
 * been told, never the last one written, and a folder's bank is recorded at
 * the fold (finish() skips anyone already recorded). Paid seconds are debited
 * under a deterministic request id per (hand, player), awaited with retry, so
 * a lost answer is asked again and can never charge twice.
 *
 * A RESTART DOES NOT REFILL. A bank first seen by this worker is seeded from
 * the durable bank: the paid allowance is already net of every debit
 * (fn_time_bank_allowance_v2), and the free part is capped by what the
 * player's anchor seat last persisted.
 */
export class LightningTimeBankLedger {
  static readonly BASE_SECONDS = 40;
  private readonly banks = new Map<
    string,
    {
      remainingSeconds: number;
      usesRemaining: number;
      unlimited: boolean;
      initialSeconds: number;
      consumedSeconds: number;
    }
  >();

  constructor(
    private readonly backend: Pick<
      LightningHandBackend,
      'timeBankAllowance' | 'consumeTimeBank' | 'durableTimeBanks'
    >,
    private readonly clusterId: string | null = null,
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((r) => {
        const t = setTimeout(r, ms);
        (t as { unref?: () => void }).unref?.();
      }),
    private readonly logger: LightningWorkerLogger = defaultLogger
  ) {}

  /** Make sure every player has a bank; unknown allowances fall back to the base. */
  async ensure(userIds: string[]): Promise<void> {
    const missing = userIds.filter((u) => !this.banks.has(u));
    if (missing.length === 0) return;
    // A NEW PLAYER'S FIRST HAND (2026-10-26): the allowance and the durable
    // bank answer different questions and neither needs the other, so they
    // are asked together - one round trip on the first-hand path, not two.
    // Each keeps its own fallback exactly as before.
    const noAllowance = new Map<string, { extraSeconds: number; unlimitedActivations: boolean }>();
    const noDurable = new Map<
      string,
      { remainingSeconds: number | null; usesRemaining: number | null }
    >();
    const clusterId = this.clusterId;
    const [allowance, durable] = await Promise.all([
      (async () => {
        try {
          return await this.backend.timeBankAllowance(missing);
        } catch {
          /* the approved fallback: the base allowance, exactly as the engine */
          return noAllowance;
        }
      })(),
      (async () => {
        if (!clusterId || !this.backend.durableTimeBanks) return noDurable;
        try {
          return await this.backend.durableTimeBanks(clusterId, missing);
        } catch (err) {
          this.logger.warn(
            `[LightningTimeBank:${clusterId}] durable bank unreadable; seeding from the allowance (${describeError(err)})`
          );
          return noDurable;
        }
      })(),
    ]);
    for (const u of missing) {
      if (this.banks.has(u)) continue;
      const a = allowance.get(u);
      const total = LightningTimeBankLedger.BASE_SECONDS + (a?.extraSeconds ?? 0);
      const seed = durable.get(u);
      const uses = Math.ceil(total / 20);
      this.banks.set(u, {
        remainingSeconds:
          seed?.remainingSeconds != null ? Math.min(total, seed.remainingSeconds) : total,
        usesRemaining: seed?.usesRemaining != null ? Math.min(uses, seed.usesRemaining) : uses,
        unlimited: a?.unlimitedActivations === true,
        initialSeconds: total,
        consumedSeconds: 0,
      });
    }
  }

  get(userId: string) {
    return this.banks.get(userId) ?? null;
  }

  /**
   * A hand is done with this player's bank (`remainingSeconds` left). The
   * smaller figure wins: another hand may already have spent more. Seconds
   * spent beyond the base are paid ones, consumed exactly as the engine does.
   */
  async record(
    userId: string,
    remainingSeconds: number,
    usesRemaining: number,
    handId: string,
    unlimitedSpent = 0
  ): Promise<void> {
    const bank = this.banks.get(userId);
    if (!bank) return;
    bank.remainingSeconds = Math.min(bank.remainingSeconds, remainingSeconds);
    bank.usesRemaining = Math.min(bank.usesRemaining, usesRemaining);
    const owed = bank.unlimited
      ? unlimitedSpent
      : Math.max(
          0,
          bank.initialSeconds - bank.remainingSeconds - LightningTimeBankLedger.BASE_SECONDS
        ) - bank.consumedSeconds;
    if (owed <= 0) return;
    if (!bank.unlimited) bank.consumedSeconds += owed;
    const requestId = lightningRequestId(handId, `tb/${userId}`);
    for (let attempt = 1; attempt <= RPC_RETRY_ATTEMPTS; attempt++) {
      try {
        await this.backend.consumeTimeBank(userId, owed, requestId);
        return;
      } catch (err) {
        if (attempt === RPC_RETRY_ATTEMPTS) {
          // Unanswered: owed again, so the next record carries it (under its
          // own hand's id) rather than the debit being lost.
          if (!bank.unlimited) bank.consumedSeconds -= owed;
          this.logger.error(
            `[LightningTimeBank] debit of ${owed}s for ${userId} unconfirmed after ${attempt} attempts (request ${requestId})`,
            err
          );
          return;
        }
        await this.sleep(150 * attempt);
      }
    }
  }
}

export interface LightningHandHostDeps {
  /**
   * ENGINE RUNTIME SETTINGS (2026-11-19): the settings this hand reads to its end. Absent: pinned from the process
   * channel when the host is built (runtimeSettings/index.ts pinEngineRuntimeSettings, scope the Cluster).
   */
  runtimeSettings?: RuntimeSettingsSnapshot;
  backend: LightningHandBackend;
  hub: LightningHub;
  /** The verified cash lease on the host table, if this process holds it. */
  leaseFor(hostTableId: string): LightningLease | null;
  keepaliveIntervalMs: number;
  dealWindowMs: number;
  timeBanks: LightningTimeBankLedger;
  metrics?: LightningMetrics;
  /**
   * LIGHTNING PHASE 11: decision timing for the integrity telemetry (the
   * process-wide intake otherwise; it records nothing for a Cluster whose
   * telemetry is off). Timing only - never a card, an amount or an action.
   */
  telemetry?: LightningTelemetry;
  /**
   * What the engine did with each pre-action (LightningPreActionRecord): the
   * process-wide recorder otherwise. Never awaited, never on the action path.
   */
  recordPreAction?: (event: LightningPreActionEvent) => void;
  logger?: LightningWorkerLogger;
  /** Injected for tests; one per host otherwise. */
  timer?: PreciseActionTimer;
  /** Pacing waits (a turn's settle, a runout street, the showdown read). */
  sleep?: (ms: number) => Promise<void>;
  /**
   * The horses' timing draws (a think time's back-off, an already-folding
   * fold's look-and-press time). Injected for tests; Math.random otherwise.
   */
  random?: () => number;
  /** A live socket in the player's room (the registry's presence). */
  isConnected?(playerId: string, roomId: string): boolean;
  /**
   * HIT AND RUN (owner 2026-11-06): the players, of these pool sessions, whose
   * confirmed early leave is being blinded off (fn_lightning_blind_off_players).
   * Their seats are checked or folded on their turn. Absent or failing: none.
   */
  blindOffPlayers?(poolSessionIds: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * The player's own authenticated client is controlling their seat (a live
   * socket in their room plus a client claim; LightningRegistry). For a
   * horse account this keeps the brain off the seat's turns. Absent: never.
   */
  isClientControlling?(playerId: string, roomId: string): boolean;
  /** The player may be matched again (worker wake). */
  onPlayerReleased?(playerId: string, foldType: LightningFoldType | 'hand_end'): void;
  /** The participants and rooms are known and the deal is about to start. */
  onDealing?(host: LightningHandHost): void;
  /** Shared presentation only; never personal Lightning blocks or hole cards. */
  onPublicState?(host: LightningHandHost, state: Record<string, unknown>): void;
  onPublicEvent?(host: LightningHandHost, event: Record<string, unknown>): void;
  observedHands?(
    host: LightningHandHost,
    handNumber: number
  ): import('../transport/ObservedHands.js').ObservedHandReceipt[];
  /**
   * LIGHTNING PHASE 12: the hand's first frame was sent to this player's room
   * at `atMs` (engine clock). The registry closes it on that room's RENDER_ACK
   * (hand_to_first_render). Every seat is reported alike; a room with no
   * socket simply never acks.
   */
  onFirstFrame?(playerId: string, roomId: string, handId: string, atMs: number): void;
  /** The host is done, whatever the outcome. */
  onFinished?(host: LightningHandHost): void;
  /**
   * LIGHTNING PHASE 13: the Cluster's fold flags, read live at the action door.
   * Absent is today's behaviour: both folds offered.
   */
  foldFlags?(): { fastFold: boolean; foldWatch: boolean };
  /** Settlement found a conservation disagreement and FROZE the Cluster. */
  onClusterFrozen?(clusterId: string): void;
  /**
   * LIGHTNING PHASE 8: a human player owes a decision in this hand (with the
   * engine's deadline), or no longer does (`null`, with why). Horses owe no
   * one a queue entry: they have no browser.
   */
  onDecision?(playerId: string, decision: LightningDecision | null, reason?: string): void;
  /**
   * LIGHTNING PHASE 10: the hand has SETTLED (the money is committed) and
   * these players are about to be handed back to the matcher - the one legal
   * auto-rebuy moment. Only the players this boundary releases are named: a
   * LIGHTNING fold or a normal fold released its player mid-hand, and they
   * may already be in another live hand. Awaited before `finish()`, so the
   * ask is in flight before anyone is matched again; the executor behind it
   * never throws and never retries.
   */
  onHandSettled?(settled: {
    handId: string;
    bigBlind: number;
    smallBlind?: number;
    players: Array<{ playerId: string; stackAfter: number }>;
    horsePlayers?: Array<{ playerId: string }>;
  }): Promise<void> | void;
  now?: () => number;
  /** The live horse decision lane (injected for tests; the process lane otherwise). */
  horseLane?: () => LiveHorseDecisionLane;
  /**
   * How a committed hand teaches the horse mind (LightningHorseObservation):
   * the durable-schema probe, the profile read and the error sink. Injected
   * for tests; the physical path's own doors otherwise.
   */
  horseObservation?: Partial<Pick<LightningObservationDeps, 'schema' | 'readProfiles' | 'report'>>;
  /** Files the settled hand on the horse scoreboard (LightningHorseResults). Injected for tests. */
  recordHorseResults?: (input: HorseReviewInput) => Promise<void>;
  /** The Horses' own VPIP count per pool sitting (the process-wide ledger otherwise). */
  horseVpipLedger?: LightningHorseVpipLedger;
  /** The pool VPIP floor judge (the process-wide judge otherwise; null disables for this host). */
  vpipJudge?: LightningPoolVpipJudge | null;
  /** Builds the hand's private stats facts (LightningHandFacts). Injected for tests. */
  statsFacts?: LightningFactsBuilder;
  /** The jackpot payout doors (injected for tests; the physical ones otherwise). */
  jackpot?: Pick<LightningJackpotDeps, 'payMain' | 'payMini'>;
  /** How long the post-commit drain may keep trying while the lease is held. */
  postCommitBudgetMs?: number;
  /** Which post-commit stall episodes are alerted (the process registry otherwise). */
  postCommitStalls?: PostCommitStallEpisodes;
  /**
   * The settlement COMMITTED: the database has released this hand's pool
   * reservations, the players this boundary frees are released here, and the
   * Cluster may match them again now (2026-10-26). Called once, right after
   * the commit and before the post-commit drain, the settled-boundary report
   * (auto-rebuy and horse top-up asks) and the hand-history receipt.
   */
  onSettled?(host: LightningHandHost): void;
  /** Per-step start timing (LightningStartTiming); injected for tests. */
  startTiming?: (handId: string, formedAtMs: number) => LightningStartSpan;
}

const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuidLike = (v: unknown): v is string => typeof v === 'string' && UUID_LIKE.test(v);

export type LightningHostState =
  | 'created'
  | 'starting'
  | 'dealing'
  | 'settling'
  | 'complete'
  | 'abandoned'
  | 'settlement_unknown'
  | 'frozen';

const BETTING_STAGES = new Set<string>(['preflop', 'flop', 'turn', 'river']);
const SETTLE_ATTEMPTS = 5;
const RPC_RETRY_ATTEMPTS = 3;
/**
 * The post-commit drain (the physical engine's, ServerTableEngineSettlement):
 * retried with backoff while the host lease is held, up to this budget, then
 * a five-second handover once it is not. The outbox row stays authoritative
 * and the projection worker is the successor either way.
 */
const POST_COMMIT_BUDGET_MS = 15_000;
const POST_COMMIT_HANDOVER_MS = 5_000;

/** LIGHTNING PHASE 13: the action door's refusal codes for a fold the operator switched off. */
export const LIGHTNING_FOLD_DISABLED_CODE = 'LIGHTNING_FOLD_DISABLED';
/**
 * The barrier's blind_role for a newcomer who posts a live entry big blind
 * (20261025050528): "NEW PLAYERS SHOULD ALWAYS BE BB FIRST" (Dan 2026-10-24).
 */
export const LIGHTNING_ENTRY_BIG_BLIND_ROLE = 'entry_bb';
export const LIGHTNING_FOLD_WATCH_DISABLED_CODE = 'FOLD_WATCH_DISABLED';

/** A request id that is the same for the same (hand, purpose) on every retry. */
export function lightningRequestId(handId: string, purpose: string): string {
  const h = createHash('md5').update(`${handId}/${purpose}`).digest('hex');
  // RFC 4122 shape, version 4 / variant 10, so every uuid check accepts it.
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const cents = (n: number) => Math.round(n * 100) / 100;

const defaultLogger: LightningWorkerLogger = {
  log: (m) => console.log(m),
  warn: (m) => console.warn(m),
  error: (m, err) => console.error(m, err ?? ''),
};

export class LightningHandHost {
  /** vpipFloorLimpFoldsToARaise (default OFF): the Horses whose accepted limp this hand was the pool floor's one
   *  action (one host is one hand). Empty with the option off. */
  private readonly horseVpipFloorLimps = new Set<string>();
  readonly instanceId: string;
  readonly clusterId: string;
  private state: LightningHostState = 'created';
  private handId: string;
  private handNumber = 0;
  /**
   * PER-HAND OPTION RECEIPTS (2026-11-25, engine/HorseHandOptionReceipts.ts): how many executed Horse decisions
   * of this hand each listed option changed (action kinds only, never a card). One host plays one hand. Counted
   * in memory when a Horse's action lands, written after the settlement commit. Nothing reads it to act.
   */
  private readonly optionReceipts: Map<string, number> = new Map();
  /** The first all-in runout's equity for runoutEquityHand (LightningRunoutEquity). */
  private runoutEquity: import('./LightningRunoutEquity.js').RunoutEquity | null = null;
  private runoutEquityHand: number | null = null;
  private runoutEquityToken = 0;
  private hostTableId = '';
  private rules: LightningHostRules | null = null;
  private hc: HandController | null = null;
  private participants = new Map<string, LightningParticipant>();
  /** Rooms still receiving this hand: player id -> room id. */
  private watching = new Map<string, string>();
  private foldTypes = new Map<string, LightningFoldType>();
  private holeCards = new Map<string, { seat: number; cards: Card[] }>();
  /** The seats posting a live entry big blind this hand (blind_role 'entry_bb'). */
  private entryBigBlindSeats: number[] = [];
  private actions: Array<Record<string, unknown>> = [];
  private boards: [string[], string[], string[]] = [[], [], []];
  private showdown: ShowdownRecord[] = [];
  private allInShowdown = false;
  private winners: WinnerRecord[] = [];
  private winnersByBoard: Array<{
    board: number;
    userId: string;
    amount: number;
    handName?: string;
  }> = [];
  private perPotAwards: unknown[] = [];
  private runoutRevealActive = false;
  private turnStartMs = 0;
  private turnDurationSec = 0;
  private turnUser: string | null = null;
  /** The player whose owed decision was announced (Lightning Phase 8), until retracted. */
  private decisionOpenFor: string | null = null;
  private timeBankActive = false;
  private lastStreetAtMs = 0;
  private handStartAtMs = 0;
  /** Engine clock: when the client's deal presentation of this hand is over. */
  private dealShownAtMs = 0;
  /** The new table's arrival window this hand waited before its deal (2026-11-10). */
  private arrivalMs = 0;
  private startedAtMs = 0;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private horseTimer: ReturnType<typeof setTimeout> | null = null;
  /** The horse turn in flight: aborted when the turn moves on (one lane job per turn). */
  private horseAbort: AbortController | null = null;
  private horseGeneration = 0;
  /**
   * EARLY LOOKS (Dan 2026-10-24, "HORSES SHOULD FOLD RIGHT AWAY IF THEY WERE
   * ALREADY FOLDING"): per horse, the street of its first priced look and,
   * while that look is still with the lane, its abort. One look per street.
   * See lightningHorseIsAlreadyFolding for the rule.
   *
   * A look stays OPEN (abort set) while it is with the lane AND while an
   * already-folding answer waits out the horse's look-and-press time
   * (lightningHorseFastFoldReactionMs): the turn arriving first claims it, the
   * street or hand moving on cancels it. `startedAt` + `reactionMs` is when a
   * person who looked at that moment would have pressed the button; drawn
   * once per look, so a refreshed or taken-over decision never re-rolls it.
   */
  private readonly horseLooks = new Map<
    string,
    { stage: string; abort: AbortController | null; startedAt: number; reactionMs: number }
  >();
  /** The horse whose CURRENT turn is its street's first priced look, if any. */
  private turnLookFirst: string | null = null;
  /** Players whose time bank this hand has already recorded (at a fold). */
  private readonly bankRecorded = new Set<string>();
  private readonly timerKey: string;
  private readonly timer: PreciseActionTimer;
  private readonly timeBank: TimeBankEngine;
  private readonly disconnect: DisconnectEngine;
  /** Pre-actions, bound to THIS hand: a new hand is a new host, with none. */
  private readonly preActions = new PreActionEngine();
  private readonly metrics: LightningMetrics;
  private readonly telemetry: LightningTelemetry;
  private readonly recordPreActionSink: (event: LightningPreActionEvent) => void;
  /**
   * Players whose held fold request came through the pre-action door (an
   * auto_fold, or a Check/Fold that was already priced): its release on a
   * bet and its publication at the turn belong to that pre-action's record.
   */
  private readonly preActionFolds = new Set<string>();
  /** True while a pre-action's own fold request is in flight (its clear is not a separate fact). */
  private foldFromPreAction = false;
  private readonly logger: LightningWorkerLogger;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly random: () => number;
  /** ENGINE RUNTIME SETTINGS (2026-11-19): pinned at construction, the hand boundary; read for the whole hand. */
  private readonly runtimeSettings: RuntimeSettingsSnapshot;
  private readonly fastFoldTuning: LightningFastFoldTuning;
  private readonly runtimeHorseOpts: LiveHorseDecideOpts | undefined;
  private actionLock = false;
  private finished: Promise<void>;
  private resolveFinished!: () => void;

  constructor(
    private readonly formed: LightningFormedHand,
    private readonly deps: LightningHandHostDeps
  ) {
    this.instanceId = formed.instanceId;
    this.clusterId = formed.clusterId;
    this.handId = formed.handId;
    this.timerKey = `lightning:${formed.handId}`;
    this.timer = deps.timer ?? new PreciseActionTimer();
    this.timeBank = new TimeBankEngine(this.timer, (e) => this.onTimeBankEvent(e));
    this.disconnect = new DisconnectEngine(this.timer);
    this.metrics = deps.metrics ?? lightningMetrics;
    this.telemetry = deps.telemetry ?? lightningTelemetry;
    this.recordPreActionSink =
      deps.recordPreAction ?? ((e) => lightningPreActionRecorder.record(e));
    this.logger = deps.logger ?? defaultLogger;
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? Math.random;
    this.runtimeSettings =
      deps.runtimeSettings ??
      pinEngineRuntimeSettings(`lightning:${formed.clusterId}`, formed.handId);
    this.fastFoldTuning = lightningFastFoldTuningFrom(this.runtimeSettings);
    this.runtimeHorseOpts = horseDecideOptsFromRuntimeSettings(this.runtimeSettings);
    this.sleep =
      deps.sleep ??
      ((ms) =>
        new Promise((r) => {
          const t = setTimeout(r, ms);
          (t as { unref?: () => void }).unref?.();
        }));
    this.finished = new Promise((r) => (this.resolveFinished = r));
  }

  get lifecycle(): LightningHostState {
    return this.state;
  }

  get currentHandId(): string {
    return this.handId;
  }

  /**
   * THE SMARTER HUD (GameServer.playerHudTable): the ruleset this hand is being dealt as, and nothing else of the
   * hand. Null before the hand's rules are known. Read-only; no card, stack or action is exposed by it.
   */
  get handVariant(): string | null {
    const variant = this.hc?.getGameVariant?.() || this.rules?.game_variant;
    return typeof variant === 'string' && variant ? variant : null;
  }

  /**
   * THE SMARTER HUD (GameServer.playerHudTable): whether this hand's cluster deals anonymous seats
   * (`rules.is_anonymous === true`), so `/hud/table` and `/hud/player` never reveal seated user IDs or lifetime stats.
   */
  get isAnonymous(): boolean {
    return this.rules?.is_anonymous === true;
  }

  /** Resolves when the host has settled, abandoned or given up. */
  whenFinished(): Promise<void> {
    return this.finished;
  }

  /** The room each player is shown this hand in. */
  roomOf(playerId: string): string | null {
    return this.participants.get(playerId)?.poolSessionId ?? null;
  }

  /** Is this player still being shown (and acting in) this hand? */
  isWatching(playerId: string): boolean {
    return this.watching.has(playerId);
  }

  participantIds(): string[] {
    return [...this.participants.keys()];
  }

  /**
   * Read-only identification of horse participants holding chips in this hand
   * (CLAUDE.md 10.5: counts, decides nothing, zero side effects). Used by
   * `GameServer.getPrometheusMetrics()` for `poker_horses_seated`.
   */
  seatedHorseParticipants(): Array<{ playerId: string; poolSessionId: string }> {
    const out: Array<{ playerId: string; poolSessionId: string }> = [];
    for (const p of this.participants.values()) {
      if (p.isHorse === true && p.stackBefore > 0) {
        out.push({ playerId: p.playerId, poolSessionId: p.poolSessionId });
      }
    }
    return out;
  }

  // ─── LIFECYCLE ──────────────────────────────────────────────────────────

  /** Deal the hand. Never throws; any failure abandons the instance. */
  async start(): Promise<void> {
    if (this.state !== 'created') return;
    this.state = 'starting';
    // Per-step marks (2026-10-26): the next measurement of match_to_hand can
    // tell this process's event-loop delay from the database's time.
    const timing = (this.deps.startTiming ?? beginLightningStartTiming)(
      this.handId,
      this.formed.formedAtMs
    );
    let outcome = 'failed';
    try {
      // FIRST-HAND PATH (Lightning Phase 12): the reads that do not depend on
      // each other go out together. The hand number and the formation's
      // participants (written by the barrier) are asked for alongside
      // begin_dealing. Refusals are still judged in the same order, and
      // nothing is written before begin_dealing has answered.
      //
      // 2026-10-26: two more go out at the top. The host table's rules, for
      // the front table the supervisor already knows (`hostTableHint`), and
      // the formation's time banks (the matcher's own player list, which the
      // formation check below must match exactly). Both are reads. The bind
      // stays the authority on the host table: a hint it does not confirm is
      // discarded and the rules are read again for the table it names.
      const handNumberP = this.deps.backend.nextHandNumber();
      const participantsP = this.deps.backend.loadParticipants(this.handId, this.formed.players);
      handNumberP.catch(() => undefined);
      participantsP.catch(() => undefined);
      // HIT AND RUN: who of these is being blinded off. Chain directly off
      // participantsP so fn_lightning_blind_off_players runs in parallel with
      // beginDealing / bindHandNumber instead of adding a third sequential DB
      // round-trip to every Lightning hand's match_to_hand.
      const blindOffP = participantsP.then((ps) =>
        this.fetchBlindOff(ps.map((p) => p.poolSessionId))
      );
      blindOffP.catch(() => undefined);
      const hint = isUuidLike(this.formed.hostTableHint) ? this.formed.hostTableHint : null;
      const hintedRulesP = hint ? this.deps.backend.loadHostRules(hint) : null;
      hintedRulesP?.catch(() => undefined);
      const banksP = this.deps.timeBanks.ensure([...this.formed.players]);
      banksP.catch(() => undefined);
      const begun = await this.deps.backend.beginDealing(
        this.instanceId,
        this.deps.dealWindowMs,
        new Date(this.now())
      );
      timing.mark('begin_dealing');
      if (!begun.ok) {
        outcome = 'begin_dealing_refused';
        return void (await this.abandon(`begin_dealing_refused:${begun.reason}`));
      }
      if (begun.value.handId && begun.value.handId !== this.handId) {
        outcome = 'begin_dealing_hand_mismatch';
        return void (await this.abandon('begin_dealing_hand_mismatch'));
      }

      this.handNumber = await handNumberP;
      timing.mark('hand_number');
      const bound = await this.deps.backend.bindHandNumber(this.instanceId, this.handNumber);
      timing.mark('bind');
      if (!bound.ok) {
        outcome = 'bind_refused';
        return void (await this.abandon(`bind_refused:${bound.reason}`));
      }
      if (bound.value.handId !== this.handId) {
        outcome = 'bind_hand_mismatch';
        return void (await this.abandon('bind_hand_mismatch'));
      }
      this.hostTableId = bound.value.hostTableId;
      if (!this.deps.leaseFor(this.hostTableId)) {
        outcome = 'host_lease_not_held';
        return void (await this.abandon('host_lease_not_held'));
      }

      // The hint read only stands for the table the bind named.
      const rulesP =
        hintedRulesP && hint === this.hostTableId
          ? hintedRulesP
          : this.deps.backend.loadHostRules(this.hostTableId);
      rulesP.catch(() => undefined);
      const participants = await participantsP;
      timing.mark('participants');
      const refusal = this.checkFormation(participants);
      if (refusal) {
        outcome = refusal;
        return void (await this.abandon(refusal));
      }
      for (const p of participants) {
        this.participants.set(p.playerId, p);
        this.watching.set(p.playerId, p.poolSessionId);
      }
      this.rules = await rulesP;
      timing.mark('rules');
      // OPPONENT HUD (2026-11-20, lane OPPONENT-HUD): a Lightning hand is a new table: every participant's lifetime
      // profile is warmed for every Horse dealt here, before the deal (fire and forget; PLO4/PLO5 only).
      warmOpponentHudSeats(
        [...this.participants.keys()],
        this.rules?.game_variant,
        false,
        'lightning'
      );
      const variantRefusal = this.checkVariant(this.rules);
      if (variantRefusal) {
        outcome = variantRefusal;
        return void (await this.abandon(variantRefusal));
      }
      const lease = this.deps.leaseFor(this.hostTableId);
      const ante = (this.rules.ante_enabled ?? true) ? Number(this.rules.ante ?? 0) || 0 : 0;
      const domain = publicMemoryDomainFromRules(
        'lightning',
        ante,
        this.rules.big_blind_ante_enabled === true
      );
      if (
        lease &&
        domain &&
        participants.some(confirmedHuman) &&
        participants.every((p) => typeof p.isHorse === 'boolean')
      ) {
        horseSavedProfilePresence.prime({
          tableId: this.hostTableId,
          handNumber: this.handNumber,
          lease: lease.generation,
          variant: String(this.rules.game_variant || 'nlh'),
          mode: 'cash',
          domain,
          roster: participants.map((p) => ({
            seat: p.seat,
            id: p.playerId,
            human: confirmedHuman(p),
          })),
        });
      }
      // Asked above for the matcher's list, which the formation check has
      // just proved is exactly these participants.
      const [, blindOffIds] = await Promise.all([banksP, blindOffP]);
      timing.mark('time_banks');
      if (this.state !== 'starting') {
        outcome = 'aborted_while_reading';
        return; // aborted while reading
      }
      for (const id of blindOffIds) if (this.participants.has(id)) this.blindOff.add(id);

      this.configureClocks(this.rules);
      const btn = participants.find((p) => p.position === 'btn')!;
      const sb = participants.find((p) => p.playerId === this.formed.sb)!;
      const bb = participants.find((p) => p.playerId === this.formed.bb)!;
      const seats: SeatPlayer[] = [...participants]
        .sort((a, b) => a.seat - b.seat)
        .map((p) => ({
          seat: p.seat,
          user_id: p.playerId,
          username: p.username,
          stack: p.stackBefore,
          bet: 0,
          totalInvested: 0,
          cards: [],
          is_folded: false,
          is_all_in: false,
          is_sitting_out: false,
          is_horse: p.isHorse,
        }));
      // ENTRY BIG BLIND (20261025050528): every participant the barrier
      // recorded as 'entry_bb' posts one live big blind from their seat
      // (HandController bbOnlyPosts: counted toward their call, with the
      // option). An entry poster holding seat 1 posts that instead of the
      // small blind, which is then dead.
      this.entryBigBlindSeats = participants
        .filter((p) => p.blindRole === LIGHTNING_ENTRY_BIG_BLIND_ROLE)
        .map((p) => p.seat)
        .sort((a, b) => a - b);
      this.hc = new HandController(
        this.buildHandConfig(
          this.rules,
          sb.blindRole === 'sb' ? sb.seat : null,
          bb.seat,
          this.entryBigBlindSeats
        ),
        seats,
        btn.seat
      );
      this.hc.onEvent((e) => this.onHandEvent(e));
      this.state = 'dealing';
      this.deps.onDealing?.(this);
      this.startedAtMs = this.now();
      this.metrics.observeLatency(
        'match_to_hand',
        this.startedAtMs - this.formed.formedAtMs,
        this.clusterId
      );
      this.keepaliveTimer = setInterval(() => void this.keepalive(), this.deps.keepaliveIntervalMs);
      (this.keepaliveTimer as { unref?: () => void }).unref?.();
      this.hc.start();
      timing.mark('dealt');
      outcome = 'dealt';
      this.metrics.noteDealt([...this.participants.keys()], this.now(), this.clusterId);
      this.telemetry.handDealt(
        this.clusterId,
        this.handId,
        [...this.participants.keys()],
        this.now()
      );
      // Hole cards went to their owners synchronously at CARDS_DEALT; the
      // durable row the client re-reads goes in one batch, as the engine does.
      const rows = [...this.holeCards].map(([userId, h]) => ({
        user_id: userId,
        seat_number: h.seat,
        cards: h.cards,
      }));
      // The deal is out; the durable hole-card row follows and is not part
      // of match_to_hand, so the timing closes here.
      timing.finish(outcome);
      await this.withRetry(() =>
        this.deps.backend.insertHoleCards(this.hostTableId, this.handNumber, rows)
      );
    } catch (err) {
      this.logger.error(`[LightningHost:${this.instanceId}] could not deal`, err);
      await this.abandon('deal_failed');
    } finally {
      timing.finish(outcome);
    }
  }

  /** Leadership or lease lost: abandon unless settlement already started. */
  async abort(reason: string): Promise<void> {
    if (this.state === 'settling') return this.finished;
    await this.abandon(reason);
  }

  private checkFormation(participants: LightningParticipant[]): string | null {
    const ids = new Set(participants.map((p) => p.playerId));
    if (ids.size !== participants.length) return 'formation_player_repeated';
    if (ids.size !== this.formed.players.length || !this.formed.players.every((p) => ids.has(p)))
      return 'formation_participants_disagree';
    const seatsTaken = new Set(participants.map((p) => p.seat));
    if (seatsTaken.size !== participants.length) return 'formation_seat_repeated';
    const btn = participants.filter((p) => p.position === 'btn');
    if (btn.length !== 1 || btn[0].playerId !== this.formed.btn)
      return 'formation_button_disagrees';
    const sb = participants.find((p) => p.playerId === this.formed.sb);
    const bb = participants.find((p) => p.playerId === this.formed.bb);
    if (!sb || !bb || bb.blindRole !== 'bb') return 'formation_blinds_disagree';
    // The small blind posts the small blind, or - an entry poster in seat 1,
    // when nobody else could hold it - an entry big blind with the small
    // blind dead. Everyone else posts nothing or an entry big blind. Any role
    // this host does not deal is refused, never dealt as a free hand.
    if (sb.blindRole !== 'sb' && sb.blindRole !== LIGHTNING_ENTRY_BIG_BLIND_ROLE)
      return 'formation_blinds_disagree';
    if (
      participants.some(
        (p) =>
          p !== sb &&
          p !== bb &&
          p.blindRole !== 'none' &&
          p.blindRole !== LIGHTNING_ENTRY_BIG_BLIND_ROLE
      )
    )
      return 'formation_blinds_disagree';
    if (participants.some((p) => !(p.stackBefore > 0))) return 'formation_stack_invalid';
    return null;
  }

  private checkVariant(rules: LightningHostRules): string | null {
    // Pineapple's discard round needs the physical discard pipeline (the live
    // horse-decision worker and the discard door); a Lightning Cluster of
    // those games is not dealt here, and the instance is voided unplayed.
    if (rules.game_variant === 'pineapple' || rules.pineapple_holdem === true)
      return 'variant_not_dealt_by_lightning_host';
    return null;
  }

  private buildHandConfig(
    rules: LightningHostRules,
    sbSeat: number | null,
    bbSeat: number,
    entryBigBlindSeats: readonly number[]
  ): HandConfig {
    const sb = Number(rules.small_blind);
    const bb = Number(rules.big_blind);
    const variant = String(rules.game_variant || 'nlh');
    const pick = (a: unknown, b: unknown) => {
      const na = a === null || a === undefined ? NaN : Number(a);
      if (Number.isFinite(na) && na >= 0) return na;
      const nb = b === null || b === undefined ? NaN : Number(b);
      if (Number.isFinite(nb) && nb >= 0) return nb;
      return undefined;
    };
    const club = rules.club_rake_defaults as {
      rakePercent: number | null;
      rakeCapBB: number | null;
      unionId?: string | null;
    } | null;
    const rakePercent = pick(rules.rake_percent, club?.rakePercent);
    const rakeCapBB = pick(rules.rake_cap_bb, club?.rakeCapBB);
    const full = getFullRakeConfig(sb, bb, variant, {
      rakePercent,
      rakeCapBB,
      scope: cashRakeScope(rules.union_id, club?.unionId),
    });
    return {
      asset: rules.arena?.asset ?? 'chips',
      tableId: this.hostTableId,
      handNumber: this.handNumber,
      isTournament: false,
      gameVariant: variant as GameVariant,
      smallBlind: sb,
      bigBlind: bb,
      // A cash table's ante follows its toggle, exactly as the engine's.
      ante: (rules.ante_enabled ?? true) ? rules.ante : undefined,
      bigBlindAnte: rules.big_blind_ante_enabled ?? false,
      allInOrFold: rules.all_in_or_fold ?? false,
      // OFF in Lightning: bomb pots, kill pots, straddles, run it twice, insurance.
      bombPot: undefined,
      killPot: undefined,
      straddles: undefined,
      ritEnabled: false,
      insuranceEnabled: false,
      // THE BARRIER'S BLINDS, never re-derived from the button. A null small
      // blind is dead (seat 1 holds an entry poster).
      blindSeats: { smallBlind: sbSeat, bigBlind: bbSeat },
      // THE BARRIER'S ENTRY BIG BLINDS: one live big blind each.
      bbOnlyPosts:
        entryBigBlindSeats.length > 0 ? entryBigBlindSeats.map((seat) => ({ seat })) : undefined,
      rakeConfig: {
        cashPolicy: { version: 1, scope: cashRakeScope(rules.union_id, club?.unionId) },
        percent: full.rakePercent,
        cap: full.rakeCap,
        noFlopNoDrop: true,
        playerCountCaps: getPlayerCountCaps(full.rakeCap, Number(rules.max_players) || null),
      },
      bbjConfig: {
        enabled: full.bbjEnabled && (rules.bbj_percent ?? 100) > 0,
        feeBB: full.bbjFeeBB,
        minPotBB: full.rules.minPotBB,
        minPlayersDealt: full.rules.minPlayersDealt,
      },
    };
  }

  private configureClocks(rules: LightningHostRules): void {
    this.timeBank.configure(this.timerKey, {
      totalBankSeconds: (rules.time_bank_max_uses ?? 120) * 20,
      maxUses: rules.time_bank_max_uses ?? 120,
      secondsPerUse: 20,
      autoActivate: rules.time_bank_enabled ?? true,
    });
    this.disconnect.configure(this.timerKey, {
      disconnectTimeoutSeconds: rules.disconnect_timeout_seconds ?? 30,
      maxConsecutiveTimeouts: rules.max_consecutive_timeouts ?? 3,
      preferCheckOverFold: rules.prefer_check_over_fold ?? true,
      reconnectGraceSeconds: 5,
    });
    for (const p of this.participants.values()) {
      const bank = this.deps.timeBanks.get(p.playerId);
      this.timeBank.initializePlayer(this.timerKey, p.playerId, {
        remainingSeconds: bank?.remainingSeconds,
        usesRemaining: bank?.usesRemaining,
        unlimitedActivations: bank?.unlimited === true,
      });
      this.disconnect.registerPlayer(this.timerKey, p.playerId);
      if (this.connected(p.playerId)) this.disconnect.heartbeat(this.timerKey, p.playerId);
    }
  }

  private connected(playerId: string): boolean {
    const p = this.participants.get(playerId);
    if (!p) return false;
    if (p.isHorse) return true; // the engine heartbeats a horse; a horse has no browser
    return this.deps.isConnected?.(playerId, p.poolSessionId) ?? false;
  }

  /**
   * A HORSE ACCOUNT'S OWN CLIENT DRIVES ITS SEAT (2026-10-22). Lightning pilot
   * witnesses play pilot horse accounts through the ordinary client; the brain
   * answering those turns within seconds meant the client's Time Bank never
   * activated and its actions raced the brain. While the account's own client
   * controls the seat, its turns run on the human clock (action timer, time
   * bank, timeout) and the decision is announced like any player's.
   */
  private clientControls(userId: string): boolean {
    const p = this.participants.get(userId);
    if (!p?.isHorse) return false;
    try {
      return this.deps.isClientControlling?.(userId, p.poolSessionId) === true;
    } catch {
      return false; // an unreadable claim leaves the seat with its brain
    }
  }

  /** The client just took control: a brain decision in flight for its turn stops. */
  noteClientControl(userId: string): void {
    if (this.isTerminal() || this.turnUser !== userId) return;
    if (!this.participants.get(userId)?.isHorse) return;
    if (this.horseTimer) clearTimeout(this.horseTimer);
    this.horseTimer = null;
    this.horseAbort?.abort();
    this.horseAbort = null;
    this.announceDecision(userId);
  }

  /** The client's last socket closed: the brain takes the seat back, on this turn too. */
  noteClientReleased(userId: string): void {
    const hc = this.hc;
    if (this.isTerminal() || !hc || this.turnUser !== userId) return;
    if (!this.participants.get(userId)?.isHorse || this.clientControls(userId)) return;
    if (this.decisionOpenFor === userId) this.retractDecision('client_released');
    this.scheduleHorse(userId, playerActionContext(hc), this.turnLookFirst === userId);
  }

  /** The registry saw a socket arrive or leave in this player's room. */
  notePresence(playerId: string, connected: boolean): void {
    if (!this.participants.has(playerId) || this.isTerminal()) return;
    if (connected) this.disconnect.heartbeat(this.timerKey, playerId);
    else this.disconnect.markTransportGone(this.timerKey, playerId);
    this.noteArmHeld(playerId, connected ? 'socket_connected' : 'socket_dropped');
  }

  /** A reconnect while an arm is held: the record shows the arm persisting. */
  private noteArmHeld(playerId: string, why: string): void {
    const armed = this.preActions.getPreAction(this.timerKey, playerId)?.action;
    if (armed) this.notePreAction(playerId, 'held', armed, why);
  }

  private isTerminal(): boolean {
    return (
      this.state === 'complete' ||
      this.state === 'abandoned' ||
      this.state === 'settlement_unknown' ||
      this.state === 'frozen'
    );
  }

  // ─── PUBLISHING ─────────────────────────────────────────────────────────

  /** Every room still shown this hand, with its owner. */
  private rooms(): Array<[string, string]> {
    return [...this.watching];
  }

  private emitAll(frame: Record<string, unknown> | null): void {
    if (!frame) return;
    this.deps.onPublicEvent?.(this, frame);
    // Anonymous pool (review F4.3): this hand's players are registered with each
    // room's alias book before the first frame that could name them.
    const anonymousIds =
      this.rules?.is_anonymous === true
        ? (this.hc?.getState().players ?? []).map((p) => p.user_id)
        : null;
    for (const [, room] of this.rooms()) {
      if (anonymousIds) this.deps.hub.registerSeatUsers?.(room, anonymousIds, true);
      this.deps.hub.emitEvent(room, { ...frame, table_id: room });
    }
  }

  private publishState(): void {
    const hc = this.hc;
    if (!hc || !this.rules) return;
    const state = hc.getState();
    const anonymous = this.rules.is_anonymous === true;
    const base = projectLiveHandState(state, {
      table_id: '',
      hand_number: this.handNumber,
      dealerSeatFallback: state.dealerSeat,
      hand_variant: String(this.rules.game_variant || 'nlh'),
      boardExtras: this.anteFields(),
      winnerIds: this.winners.map((w) => w.userId),
      winners: this.winners,
      bettingStructure: this.bettingFields(state),
      action_context: playerActionContext(hc),
      turn_start_time_ms: this.turnStartMs,
      turnDurationSeconds: this.turnDurationSec,
      server_time_ms: this.now(),
      pineappleFields: { discard_deadline_ms: null, discard_deadlines: {}, discard_duration_ms: 0 },
      time_bank_active: this.timeBankActive,
      disconnect_states: this.disconnect.getFsmStatesForTable(this.timerKey),
      max_seats: Number(this.rules.max_players) || 0,
      is_anonymous: anonymous,
      waitingForBB: new Set(),
      postBBWhenClear: new Set(),
      postingBBToEnter: new Set(),
      showdownResults: this.showdown,
      seats: {
        seatIdentity: (p) => {
          const part = this.participants.get(p.user_id);
          if (anonymous)
            return {
              username: anonymousSeatName(p.seat),
              avatar_url: '',
              equipped_frame: '',
              equipped_aura: '',
            };
          return {
            username: part?.username ?? p.username ?? '',
            avatar_url: part?.avatarUrl ?? '',
            equipped_frame: part?.equippedFrame ?? '',
            equipped_aura: part?.equippedAura ?? '',
          };
        },
        seatPresence: (p) => ({
          is_sitting_out: false,
          is_disconnected: !this.disconnect.isConnected(this.timerKey, p.user_id),
          time_bank_remaining: this.timeBank.getRemainingSeconds(this.timerKey, p.user_id),
          time_bank_uses_remaining: this.timeBank.getUsesRemaining(this.timerKey, p.user_id),
        }),
        seatContinuity: () => ({}),
      },
      reveal: {
        runoutRevealActive: this.runoutRevealActive,
        isMuckedAtShowdown: (userId) => this.isMucked(userId),
        showHandCards: null,
        handHasWinners: this.winners.length > 0,
      },
    });
    this.deps.onPublicState?.(this, { ...base, hand_id: this.handId });
    for (const [playerId, room] of this.rooms()) {
      this.deps.hub.publish(room, {
        ...base,
        lightning_original_top_up: true,
        table_id: room,
        hand_id: this.handId,
        lightning: this.lightningBlock(playerId, state),
      });
    }
  }

  /**
   * The client's Lightning block (phase 6 client contract). Never the
   * instance id. `fast_fold_available` is the host's own rule: whenever fold
   * is legal on the player's turn, or before it while they face a bet.
   */
  private lightningBlock(playerId: string, state: GameState | null): Record<string, unknown> {
    const rules = this.rules!;
    return {
      hand_id: this.handId,
      cluster_id: this.clusterId,
      name: rules.name ?? null,
      small_blind: Number(rules.small_blind),
      big_blind: Number(rules.big_blind),
      variant: String(rules.game_variant || 'nlh'),
      fast_fold_available: state ? this.foldAvailable(playerId, state) : false,
      fold_on_turn: true,
      // An armed Check/Fold carries across streets and releases its player the
      // moment a bet prices it, without waiting for the turn (2026-11-09).
      check_fold_carries: true,
      // 2026-11-10: this hand's arrival window (see lightning_arrival_ms).
      arrival_ms: this.arrivalMs,
      // LIGHTNING PHASE 13: which of the two controls the Cluster offers at all.
      ...this.foldFlagFields(),
    };
  }

  /** LIGHTNING PHASE 13: the fold flags, read live; unreadable is today's behaviour. */
  private foldFlagsNow(): { fastFold: boolean; foldWatch: boolean } {
    try {
      const f = this.deps.foldFlags?.();
      return { fastFold: f?.fastFold !== false, foldWatch: f?.foldWatch !== false };
    } catch {
      return { fastFold: true, foldWatch: true };
    }
  }

  private foldFlagFields(): { fast_fold_enabled: boolean; fold_watch_enabled: boolean } {
    const f = this.foldFlagsNow();
    return { fast_fold_enabled: f.fastFold, fold_watch_enabled: f.fastFold && f.foldWatch };
  }

  /** May this live player explicitly fold and leave for the next hand now? */
  foldAvailable(playerId: string, state: GameState): boolean {
    if (this.state !== 'dealing' || !this.hc) return false;
    const me = state.players.find((p) => p.user_id === playerId);
    if (!me || me.is_folded || me.is_all_in) return false;
    if (!this.watching.has(playerId) || !BETTING_STAGES.has(state.stage)) return false;
    if (state.currentPlayerSeat === me.seat) {
      return this.hc.getAuthoritativeActionState(playerId)?.legalActions.includes('fold') === true;
    }
    return true;
  }

  /**
   * The idle shape: no hand in this room. Sent to a room this hand stops
   * publishing to - every room on an abandon, and a folder's room at the
   * fold - so the client shows the next-hand state rather than a frozen felt.
   *
   * THE ROOM CARRIES ITS PLAYER'S BALANCE (Dan 2026-10-24: "IT SHOULD 100%
   * ALWAYS SHOW YOUR BALANCE AT ALL TIMES, IT SHOULD NEVER SAY 0.00"). The idle
   * shape has no players, so it used to leave the client to reconstruct the
   * hero's chips from an older roster and a database read. `owner` is the
   * room's own player (rooms are per player: roomOf), and `stack` the chips
   * behind them as this hand leaves them: at a fold, their seat's stack in the
   * hand; on an abandon, the stack they brought, since the hand is voided.
   * Only the room's owner is ever named; no other player's balance is sent.
   * Additive: an older client ignores `lightning.player_balance`.
   */
  private idleShape(
    room: string,
    owner?: { userId: string; stack: number } | null
  ): Record<string, unknown> {
    const rules = this.rules!;
    const balance =
      owner && Number.isFinite(owner.stack) && owner.stack >= 0
        ? { user_id: owner.userId, stack: cents(owner.stack) }
        : null;
    return {
      table_id: room,
      lightning_original_top_up: true,
      hand_id: null,
      lightning: {
        hand_id: null,
        cluster_id: this.clusterId,
        name: rules.name ?? null,
        small_blind: Number(rules.small_blind),
        big_blind: Number(rules.big_blind),
        variant: String(rules.game_variant || 'nlh'),
        fast_fold_available: false,
        ...(balance ? { player_balance: balance } : {}),
      },
      hand_number: this.handNumber,
      pot: 0,
      community_cards: [],
      community_cards2: [],
      community_cards3: [],
      hand_variant: String(rules.game_variant || 'nlh'),
      current_bet: 0,
      current_player: null,
      dealer_seat: 0,
      stage: 'waiting',
      winner_ids: [],
      winners: [],
      min_raise: 0,
      last_raise: 0,
      turn_start_time_ms: 0,
      turn_duration_ms: 0,
      server_time_ms: this.now(),
      turn_deadline_ms: 0,
      discard_deadline_ms: null,
      discard_deadlines: {},
      discard_duration_ms: 0,
      time_bank_active: false,
      disconnect_states: {},
      max_seats: Number(rules.max_players) || 0,
      is_anonymous: rules.is_anonymous === true,
      waiting_for_bb_user_ids: [],
      post_bb_deferred_user_ids: [],
      posting_bb_user_ids: [],
      pots: [],
      action_history: [],
      players: [],
    };
  }

  /** After an abandon: every room still shown the hand is told the felt is empty. */
  private publishIdle(): void {
    if (!this.rules) return;
    for (const [playerId, room] of this.rooms()) {
      // The hand is voided: the owner holds what they brought to it.
      const before = this.participants.get(playerId)?.stackBefore;
      const owner = typeof before === 'number' ? { userId: playerId, stack: before } : null;
      this.deps.hub.publish(room, this.idleShape(room, owner));
    }
  }

  private anteFields(): Record<string, unknown> {
    const rules = this.rules!;
    const on = rules.ante_enabled ?? true;
    const ante = on ? Number(rules.ante ?? 0) : 0;
    if (!(ante > 0)) return { ante: 0, ante_mode: null };
    return { ante, ante_mode: rules.big_blind_ante_enabled === true ? 'big_blind' : 'per_player' };
  }

  /** The engine's bettingStructureFields, for this hand's variant. */
  private bettingFields(state: GameState): Record<string, unknown> {
    const structure = bettingStructureFor(String(this.rules?.game_variant || 'nlh'));
    if (structure === 'pot_limit') {
      return { betting_structure: structure, pot_limit_pot: potLimitBettingPot(state) };
    }
    if (structure !== 'fixed_limit') return { betting_structure: structure };
    const stage = state.stage ?? 'preflop';
    const streetBet = fixedLimitBetSize(
      this.hc?.getFixedLimitSmallBet?.() ?? (Number(this.rules?.big_blind) || 2),
      stage
    );
    return {
      betting_structure: structure,
      fixed_bet_size: streetBet,
      fixed_raise_size: fixedLimitStreetBounds(
        state.actionHistory ?? [],
        stage,
        streetBet,
        state.currentBet
      ).raiseSize,
      wagers_capped: isFixedLimitCapped(state.actionHistory ?? [], stage, streetBet),
    };
  }

  /** The player's private copy of their cards, again (resync / reconnect). */
  rePushHoleCards(playerId: string): void {
    const h = this.holeCards.get(playerId);
    const room = this.watching.get(playerId);
    if (!h || !room || this.isTerminal()) return;
    this.sendHoleCards(playerId, room, h.seat, h.cards);
    this.noteArmHeld(playerId, 'resync');
  }

  private sendHoleCards(playerId: string, room: string, seat: number, cards: Card[]): void {
    this.deps.hub.sendToUser(room, playerId, {
      kind: 'hole_cards',
      row: {
        table_id: room,
        user_id: playerId,
        seat_number: seat,
        hand_number: this.handNumber,
        cards,
      },
    });
  }

  // ─── HAND EVENTS ────────────────────────────────────────────────────────

  /**
   * The live entry big blinds as blinds_posted postings, read from the hand
   * at the moment the blinds post (HandController posts them before it
   * emits BLINDS_POSTED, and nobody has acted yet, so each seat's bet is
   * exactly what it posted). A short stack posts all in for less.
   */
  private entryBigBlindPostings(
    hc: HandController
  ): Array<{ seat: number; type: string; amount: number }> {
    if (this.entryBigBlindSeats.length === 0) return [];
    const players = hc.getState().players;
    const out: Array<{ seat: number; type: string; amount: number }> = [];
    for (const seat of this.entryBigBlindSeats) {
      const amount = players.find((p) => p.seat === seat)?.bet ?? 0;
      if (amount > 0) out.push({ seat, type: 'entry_big_blind', amount });
    }
    return out;
  }

  private onHandEvent(event: HandEvent): void {
    if (this.isTerminal()) return;
    const hc = this.hc!;
    const now = this.now();
    switch (event.type) {
      case 'HAND_START':
        this.handStartAtMs = now;
        // The client holds every action panel until its deal has been shown
        // (LightningDealPresentation): no turn clock starts before that.
        // 2026-11-10: the opponents arrive first, then the deal; the clock
        // waits for both (LightningDealPresentation, lightningArrivalMs).
        this.arrivalMs = lightningArrivalMs(hc.getState().players.length);
        this.dealShownAtMs =
          now + this.arrivalMs + lightningDealPresentationMs(hc.getState().players.length);
        // LIGHTNING PHASE 12: the hand's first frame goes to every room now -
        // the hand_to_first_render leg starts here, on the engine's clock.
        for (const [playerId, room] of this.rooms()) {
          try {
            this.deps.onFirstFrame?.(playerId, room, this.handId, now);
          } catch {
            // Telemetry never reaches back into a hand.
          }
        }
        this.emitAll({
          ...handStartedFrame({
            tableId: '',
            handNumber: this.handNumber,
            dealerSeat: hc.getState().dealerSeat ?? 0,
            timestamp: now,
          }),
          // The arrival window the first clock waits for: the client seats
          // the new table's opponents inside it, then deals.
          lightning_arrival_ms: this.arrivalMs,
        });
        this.publishState();
        break;
      case 'BLINDS_POSTED' as any: {
        const posted = (
          event as unknown as { postings?: Array<{ seat: number; type: string; amount: number }> }
        ).postings;
        // The entry big blinds sit in front of their seats like the big
        // blind's, and are swept with the street (Animation Law, 10.6).
        const postings = [...(posted ?? []), ...this.entryBigBlindPostings(hc)];
        this.emitAll(
          blindsPostedFrame({ tableId: '', handNumber: this.handNumber, postings, timestamp: now })
        );
        break;
      }
      case 'FORCED_BETS_POSTED':
        if (Array.isArray(event.postings)) {
          this.emitAll(
            antesPostedFrame({
              tableId: '',
              handNumber: this.handNumber,
              postings: event.postings,
              timestamp: now,
            })
          );
          for (const p of event.postings) {
            if (!p || !(p.amount > 0)) continue;
            this.actions.push({
              seat: p.seat,
              userId: p.userId ?? '',
              action: p.kind,
              amount: p.amount,
              timestamp: now,
              stage: 'preflop',
              origin: 'forced',
              dead: p.dead === true,
            });
          }
        }
        break;
      case 'UNCALLED_BET_RETURNED':
        if (event.amount > 0) {
          this.actions.push({
            seat: event.seat,
            userId: event.userId,
            action: 'return',
            historyEvent: 'uncalled_bet_returned',
            amount: event.amount,
            timestamp: now,
            stage: hc.getState().stage,
          });
        }
        break;
      case 'CARDS_DEALT': {
        const player = hc.getState().players.find((p) => p.seat === event.seat);
        if (!player) break;
        this.holeCards.set(player.user_id, { seat: player.seat, cards: event.cards });
        const room = this.watching.get(player.user_id);
        // To this player's room, for this player's sockets. Never a hub event.
        if (room) this.sendHoleCards(player.user_id, room, player.seat, event.cards);
        break;
      }
      case 'TURN_CHANGE':
        void this.onTurn(event.seat);
        break;
      case 'PLAYER_ACTION': {
        const st = hc.getState();
        const stage = event.stage ?? st.stage;
        const actor =
          event.record?.userId ?? st.players.find((p) => p.seat === event.seat)?.user_id ?? '';
        this.actions.push({
          seat: event.seat,
          userId: actor,
          action: event.action,
          amount: event.amount,
          timestamp: event.record?.timestamp ?? now,
          stage,
          // THE PRICE OF EVERY ACTION (2026-10-24): the controller's public
          // action node (pot, current bet, every seat's street bet), carried as
          // the physical engine carries it. HorseMind.bandFor and
          // initialPublicMoney rebuild a player's range from the exact price
          // they faced; without the node a Lightning hand fell back to the
          // approximate replay.
          ...(event.publicNode ? { publicNode: event.publicNode } : {}),
          ...(event.origin ? { origin: event.origin } : {}),
          // A SHOVE IS AGGRESSION (2026-10-24). The physical engine carries the
          // controller's full-raise flag into the accepted action (V12.3,
          // ServerTableEngineHandEvents); this record dropped it, so 0 of 115
          // Lightning all-ins in an hour of production carried it. Both
          // learners (HorseMind.observe and the durable SQL increments) count
          // an all-in as aggression only when the flag is true, so every
          // Lightning shove and all-in 3-bet read as neither aggressive nor
          // passive: a player who jams every hand looked like a nit. Absent on
          // a check, call or fold is final, exactly as at a table.
          isFullRaise: event.record
            ? event.record.isFullRaise
            : st.actionHistory[st.actionHistory.length - 1]?.isFullRaise,
        });
        this.emitAll(
          playerActionFrame({
            tableId: '',
            handNumber: this.handNumber,
            seat: event.seat,
            userId: actor,
            action: event.action,
            amount: event.amount,
            stage,
            timestamp: event.record?.timestamp ?? now,
          })
        );
        this.publishState();
        if (event.action === 'bet' || event.action === 'raise' || event.action === 'all_in') {
          // The shared engine drops every other player's armed Check on a bet:
          // recorded first, since the engine does not say whose it dropped.
          for (const p of this.hc?.getState().players ?? []) {
            if (
              p.user_id !== actor &&
              this.preActions.getPreAction(this.timerKey, p.user_id)?.action === 'auto_check'
            )
              this.notePreAction(p.user_id, 'cleared', 'auto_check', 'invalidated_by_bet');
          }
          this.preActions.onBetPlaced(this.timerKey, actor);
        }
        if (event.action === 'fold') this.afterFold(actor);
        break;
      }
      case 'COMMUNITY_CARDS': {
        this.lastStreetAtMs = now;
        this.timeBank.resetStreetActivations(this.timerKey);
        this.boards[0] = accumulateBoard(this.boards[0], event.stage, event.cards ?? []);
        if (event.cards2?.length)
          this.boards[1] = accumulateBoard(this.boards[1], event.stage, event.cards2);
        if (event.cards3?.length)
          this.boards[2] = accumulateBoard(this.boards[2], event.stage, event.cards3);
        this.emitAll(
          communityCardsDealtFrame({
            tableId: '',
            handNumber: this.handNumber,
            stage: event.stage,
            newCards: event.cards ?? [],
            board: this.boards[0],
            newCards2: event.cards2 ?? [],
            board2: this.boards[1],
            newCards3: event.cards3 ?? [],
            board3: this.boards[2],
            timestamp: now,
          })
        );
        this.publishState();
        break;
      }
      case 'ALL_IN_RUNOUT':
        this.clearTurn();
        this.priceRunoutEquity(event);
        this.runoutRevealActive = true;
        this.publishState();
        void this.runOut();
        break;
      case 'SHOWDOWN':
        this.showdown = normalizeShowdownResults(event.results);
        this.allInShowdown = isAllInShowdown(this.showdown, this.hc?.getState().players);
        this.emitAll(
          showdownFrame({
            tableId: '',
            handNumber: this.handNumber,
            results: this.showdown,
            isMuckedAtShowdown: (u) => this.isMucked(u),
          })
        );
        this.publishState();
        break;
      case 'WINNERS': {
        if ((event.winners ?? []).length > 0) {
          this.winners = normalizeWinners(event.winners);
          this.winnersByBoard = (event.winnersByBoard ?? []) as typeof this.winnersByBoard;
          this.perPotAwards = event.perPotAwards ?? [];
        }
        this.publishState();
        break;
      }
      case 'HAND_COMPLETE':
        this.clearTurn();
        this.abortHorseLooks();
        void this.complete(event.rake ?? 0, event.bbjFee ?? 0);
        break;
      default:
        break;
    }
  }

  /**
   * A LIGHTNING RUNOUT CARRIES ITS EQUITY (2026-11-18). The first all-in point
   * of the hand is priced on the shared equity worker pool, exactly as a
   * Classic table prices it, and kept for this hand's stats facts. Never
   * awaited and never throws: the runout and the settlement do not wait for
   * it, and a result for a hand that is no longer this host's current hand is
   * dropped. A price still running when the hand completes is simply absent.
   */
  private priceRunoutEquity(event: {
    board: Card[];
    board2?: Card[];
    board3?: Card[];
    players: SeatPlayer[];
  }): void {
    try {
      if (this.runoutEquityHand === this.handNumber) return; // first all-in point only
      const hand = this.handNumber;
      const hc = this.hc;
      const token = ++this.runoutEquityToken;
      this.runoutEquityHand = hand;
      this.runoutEquity = null;
      const boards = [
        event.board ?? [],
        ...[event.board2, event.board3].filter(
          (b): b is Card[] => Array.isArray(b) && b.length > 0
        ),
      ];
      void priceLightningRunout({
        players: event.players ?? [],
        boards,
        variant: hc?.getGameVariant?.() || String(this.rules?.game_variant || 'nlh'),
        pots: hc?.computeLivePots?.() ?? null,
      })
        .then((equity) => {
          if (token === this.runoutEquityToken && this.handNumber === hand && this.hc === hc) {
            this.runoutEquity = equity;
          }
        })
        .catch((err: unknown) => {
          // priceLightningRunout resolves null rather than rejecting; this catch
          // is the guarantee, so a broken pricer can never reject unhandled.
          reportError(err, 'LightningHandHost.runout_equity_failed');
        });
    } catch (err) {
      reportError(err, 'LightningHandHost.runout_equity_failed');
    }
  }

  private isMucked(userId: string): boolean {
    return this.showdown.some((r) => r.userId === userId && r.mucked === true);
  }

  // ─── TURNS, CLOCKS AND HORSES ───────────────────────────────────────────

  /** Announce the decision the turn's player owes, with the engine's clock. */
  private announceDecision(userId: string): void {
    const p = this.participants.get(userId);
    if (
      !p ||
      (p.isHorse && !this.clientControls(userId)) ||
      !this.deps.onDecision ||
      this.turnUser !== userId
    )
      return;
    try {
      this.deps.onDecision(userId, {
        poolSessionId: p.poolSessionId,
        handId: this.handId,
        street: this.hc?.getState().stage ?? 'preflop',
        deadlineAt: this.turnStartMs + this.turnDurationSec * 1000,
      });
      this.decisionOpenFor = userId;
    } catch (err) {
      this.logger.error(`[LightningHost:${this.instanceId}] decision announce failed`, err);
    }
  }

  /** The announced decision is no longer owed: retract it, once. */
  private retractDecision(reason: string): void {
    const userId = this.decisionOpenFor;
    if (!userId) return;
    this.decisionOpenFor = null;
    try {
      this.deps.onDecision?.(userId, null, reason);
    } catch (err) {
      this.logger.error(`[LightningHost:${this.instanceId}] decision retract failed`, err);
    }
  }

  private clearTurn(): void {
    this.retractDecision('turn_moved');
    if (this.turnUser) {
      this.timer.cancelTimer(this.timerKey, this.turnUser);
      this.timeBank.disarm(this.timerKey, this.turnUser);
    }
    if (this.horseTimer) clearTimeout(this.horseTimer);
    this.horseTimer = null;
    this.horseAbort?.abort();
    this.horseAbort = null;
    this.turnUser = null;
    this.turnLookFirst = null;
    this.turnStartMs = 0;
    this.turnDurationSec = 0;
    this.timeBankActive = false;
  }

  private async onTurn(seat: number): Promise<void> {
    const hc = this.hc;
    if (!hc) return;
    const contextAtTurn = playerActionContext(hc);
    const player = hc.getState().players.find((p) => p.seat === seat);
    if (!player) return;
    // The turn reached a horse before its early fold: the brain decides now.
    this.clearTurn();
    // The physical turn settle: a just-dealt hand or street gets its beat first.
    // THE DEAL IS SHOWN FIRST (2026-10-26): no clock starts while the client
    // is still presenting the deal and holding the action panel, so the first
    // player to act gets the whole of their clock. The same wait for every
    // seat - a horse's decision is scheduled from this turn, so it waits too.
    const now = this.now();
    const settle = Math.max(
      now - this.handStartAtMs < 1000 ? 400 : now - this.lastStreetAtMs < 1000 ? 500 : 0,
      this.dealShownAtMs - now
    );
    // Always yields: the turn is never handled inside HandController's own emit.
    await this.sleep(settle);
    if (this.isTerminal() || this.hc !== hc || playerActionContext(hc) !== contextAtTurn) return;

    const userId = player.user_id;
    // Every horse still to act that now owes chips takes its first look at
    // this street the moment the fast fold is open to it.
    const pending = this.pendingFolds.get(userId);
    if (pending) {
      // This is the first moment the old hand may expose the private intent.
      // The player may already be in a different hand; this controller still
      // owns the old seat, cards, pot and ordered action record.
      const folded = this.applyAction(
        userId,
        'fold',
        undefined,
        pending.origin,
        'fast',
        pending.onAccepted
      );
      if (folded.success) {
        this.pendingFolds.delete(userId);
        if (this.preActionFolds.has(userId))
          this.notePreAction(userId, 'executed', 'fast_fold', 'held_fold_published');
        return;
      }
      this.logger.error(
        `[LightningHost:${this.instanceId}] queued fold rejected for ${userId}`,
        folded
      );
    }
    this.offerHorseEarlyLooks(userId);
    // HIT AND RUN: a blinded-off seat checks when it can and folds otherwise,
    // on the same readable beat a pre-action gets.
    if (this.blindOff.has(userId)) {
      await this.sleep(350);
      if (this.isTerminal() || this.hc !== hc || playerActionContext(hc) !== contextAtTurn) return;
      if (this.actBlindOff(userId)) return;
    }
    const serverOwnedHorse =
      this.participants.get(userId)?.isHorse === true && !this.clientControls(userId);
    if (this.preActions.hasPreAction(this.timerKey, userId)) {
      if (serverOwnedHorse) {
        const stale = this.preActions.getPreAction(this.timerKey, userId)?.action;
        this.preActions.clearPreAction(this.timerKey, userId);
        if (stale) {
          this.notePreAction(userId, 'cleared', stale, 'horse_live_turn');
          // Evidence only: upgrade 09 is a GUARD (HorseUpgradeEvidence
          // PER_HORSE_GUARD_UPGRADES). An armed pre-action here is its
          // opportunity; it fired when the pre-action is gone after the clear.
          noteFire('upgrade09_preaction_purge_opportunity_lightning_seen');
          const purged = !this.preActions.hasPreAction(this.timerKey, userId);
          if (purged) noteFire('upgrade09_preaction_purge_lightning_seen');
          // Per-Horse evidence only (serverOwnedHorse: never a person's client). Lightning is cash.
          if (horseUpgradeEvidenceArmed())
            noteHorseUpgradeEvent(
              userId,
              String(this.rules?.game_variant || 'nlh'),
              'cash',
              'upgrade_09_preaction_purge',
              purged
            );
        }
      } else {
        // The seat lights up for a readable beat (the engine's 250 ms), then the
        // pre-action lands - armed for THIS hand only.
        await this.sleep(250);
        if (this.isTerminal() || this.hc !== hc || playerActionContext(hc) !== contextAtTurn)
          return;
        if (this.runPreAction(userId)) return;
      }
    }
    const baseSec = Number(this.rules?.action_time_seconds) || 15;
    const grace = this.disconnect.isInReconnectGrace(this.timerKey, userId) ? 5 : 0;
    this.turnUser = userId;
    this.turnStartMs = this.now();
    this.turnDurationSec = baseSec + grace;
    this.timer.startTimer(this.timerKey, userId, this.turnDurationSec * 1000, () =>
      this.onClockExpired(userId, contextAtTurn)
    );
    this.publishState();
    this.emitAll(
      turnChangeFrame({
        actionContext: contextAtTurn,
        tableId: '',
        handNumber: this.handNumber,
        seat,
        userId,
        deadlineMs: this.turnStartMs + this.turnDurationSec * 1000,
        timestamp: this.now(),
      })
    );
    if (this.participants.get(userId)?.isHorse && !this.clientControls(userId)) {
      this.turnLookFirst = this.claimTurnLook(userId) ? userId : null;
      this.scheduleHorse(userId, contextAtTurn, this.turnLookFirst === userId);
    } else this.announceDecision(userId);
  }

  /**
   * Is this turn the horse's FIRST priced look at the street? True when it
   * owes chips and has not looked yet (an early look still with the lane is
   * superseded: the turn's own decision is that look). A look already
   * answered this street makes the turn an ordinary one.
   */
  private claimTurnLook(userId: string): boolean {
    const hc = this.hc;
    if (!hc) return false;
    const stage = hc.getState().stage;
    const prior = this.horseLooks.get(userId);
    if (prior && prior.stage === stage && prior.abort === null) return false;
    // An open early look (with the lane, or a fold waiting out its press) is
    // superseded: the turn's own decision is that look, and it keeps the
    // moment the horse started looking and its press time.
    prior?.abort?.abort();
    const toCall = hc.getAuthoritativeActionState(userId)?.toCall ?? 0;
    if (!(toCall > 0.005)) {
      if (prior) this.horseLooks.delete(userId);
      return false;
    }
    const carried = prior && prior.stage === stage ? prior : null;
    this.horseLooks.set(userId, {
      stage,
      abort: null,
      startedAt: carried?.startedAt ?? this.now(),
      reactionMs:
        carried?.reactionMs ??
        lightningHorseFastFoldReactionMs({
          userId,
          random: this.random,
          tuning: this.fastFoldTuning,
        }),
    });
    return true;
  }

  /**
   * Start the first priced look of this street for every horse the fast fold
   * is open to: dealt in, still watching, off the turn, owing chips (so never
   * a free check), with its brain on the seat and the fast fold switched on.
   */
  private offerHorseEarlyLooks(turnUserId: string): void {
    const hc = this.hc;
    if (!hc || this.state !== 'dealing' || !this.foldFlagsNow().fastFold) return;
    const st = hc.getState();
    if (!BETTING_STAGES.has(st.stage)) return;
    for (const p of st.players) {
      const userId = p.user_id;
      if (userId === turnUserId || p.seat === st.currentPlayerSeat) continue;
      const part = this.participants.get(userId);
      if (!part?.isHorse || this.clientControls(userId)) continue;
      const prior = this.horseLooks.get(userId);
      if (prior && prior.stage === st.stage) continue;
      if (!this.foldAvailable(userId, st)) continue;
      const auth = hc.getAuthoritativeActionState(userId, { asIfToAct: true });
      if (!auth?.canAct || !(auth.toCall > 0.005) || auth.legalActions.includes('check')) continue;
      // THE BIG BLIND WAITS FOR ITS PRICE (2026-11-15, L-017). Preflop, the big
      // blind closes the action: while a live seat still owes chips to the
      // current bet, callers can still come in and improve its price, and an
      // early fold priced "as if to act now" is final (the held fold is
      // published at its turn without asking again). It decides once, on its
      // own turn. Every other early look is unchanged.
      if (
        st.stage === 'preflop' &&
        userId === this.formed.bb &&
        st.players.some(
          (o) =>
            o.user_id !== userId && !o.is_folded && !o.is_all_in && o.bet < st.currentBet - 0.005
        )
      )
        continue;
      this.startHorseEarlyLook(userId, st.stage);
    }
  }

  /** One early look: the horse's own policy on the table as it stands now. */
  private startHorseEarlyLook(userId: string, stage: string): void {
    const hc = this.hc!;
    const rules = this.rules!;
    const me = hc.getState().players.find((p) => p.user_id === userId);
    if (!me) return;
    const abort = new AbortController();
    this.horseLooks.get(userId)?.abort?.abort();
    const decisionAt = this.now();
    const reactionMs = lightningHorseFastFoldReactionMs({
      userId,
      random: this.random,
      tuning: this.fastFoldTuning,
    });
    this.horseLooks.set(userId, { stage, abort, startedAt: decisionAt, reactionMs });
    const generation = ++this.horseGeneration;
    const lane = this.deps.horseLane ?? getLiveHorseDecisionWorker;
    const allInOrFold = rules.all_in_or_fold === true;
    const stillLooking = () =>
      !abort.signal.aborted &&
      !this.isTerminal() &&
      this.state === 'dealing' &&
      this.hc === hc &&
      hc.getState().stage === stage &&
      this.turnUser !== userId &&
      // The account's own client took the seat meanwhile: its person decides.
      !this.clientControls(userId) &&
      this.horseLooks.get(userId)?.abort === abort;
    void decideLightningHorse(
      {
        hc,
        userId,
        seat: me.seat,
        horseProfile: this.participants.get(userId)?.horseProfile,
        vpipFloor: this.horseVpipFloorFor(userId),
        vpipFloorLimped: this.horseVpipFloorLimps.has(userId),
        savedProfileHumanIds: [...this.participants.values()]
          .filter(confirmedHuman)
          .map((p) => p.playerId),
        humanUserIds: [...this.participants.entries()]
          .filter(([, participant]) => participant.isHorse === false)
          .map(([id]) => id),
        variant: String(rules.game_variant || 'nlh'),
        bigBlind: Number(rules.big_blind) || 2,
        smallBlind: Number(rules.small_blind) || 1,
        ante: (rules.ante_enabled ?? true) ? Number(rules.ante ?? 0) || 0 : 0,
        bigBlindAnte: rules.big_blind_ante_enabled === true,
        allInOrFold,
        actionTimeSeconds: Number(rules.action_time_seconds) || undefined,
        actions: this.actions,
        generation,
        fence: [this.hostTableId, this.handNumber, me.seat, generation, 'early'].join(':'),
        handJournalCoordinate: captureLightningHorseJournalCoordinate({
          tableId: this.hostTableId,
          handNumber: this.handNumber,
          leaseGeneration: this.deps.leaseFor(this.hostTableId)?.generation,
          earlyLook: true,
        }),
        turnStartMs: decisionAt,
        now: decisionAt,
        ...(this.runtimeHorseOpts ? { horseOpts: this.runtimeHorseOpts } : {}),
        earlyLook: true,
      },
      abort.signal,
      lane,
      (err) => this.logger.error(`[LightningHost:${this.instanceId}] horse early look failed`, err)
    )
      .then((decision) => {
        const witness = decision.fast?.decision.executionWitness;
        if (!stillLooking() || !this.hc) {
          retireHorseExecutionWitness(witness, 'response_fence');
          return;
        }
        const spent = () =>
          this.horseLooks.set(userId, { stage, abort: null, startedAt: decisionAt, reactionMs });
        const foldingNow = () => {
          const auth = this.hc?.getAuthoritativeActionState(userId, { asIfToAct: true });
          return lightningHorseIsAlreadyFolding({
            decision,
            legalActions: auth?.legalActions ?? [],
            toCall: auth?.toCall ?? 0,
          });
        };
        if (!foldingNow()) {
          // The look is answered and it is this street's one look. Not
          // already folding: it waits for its turn and decides afresh.
          spent();
          retireHorseExecutionWitness(witness, 'turn_abandoned');
          // Receipt (#7958, #7993): the early look was priced and did not fold.
          noteFire('lightning_horse_fast_fold_considered');
          return;
        }
        // Already folding: the fold lands when a person who looked at the
        // deal would have pressed the button, not the instant the lane
        // answered (10.5, timing is part of the treatment). Until then the
        // look stays open: the turn arriving first claims it, and the street
        // or hand moving on cancels it.
        let pressTimer: ReturnType<typeof setTimeout> | null = null;
        const cancel = () => {
          if (pressTimer) clearTimeout(pressTimer);
          pressTimer = null;
          retireHorseExecutionWitness(witness, 'turn_abandoned');
        };
        abort.signal.addEventListener('abort', cancel, { once: true });
        const press = () => {
          pressTimer = null;
          abort.signal.removeEventListener('abort', cancel);
          if (!stillLooking() || !this.hc) {
            retireHorseExecutionWitness(witness, 'response_fence');
            return;
          }
          spent();
          // Legality at the moment it lands: owing chips, no free check.
          if (!foldingNow()) {
            retireHorseExecutionWitness(witness, 'turn_abandoned');
            return;
          }
          let transferred = false;
          const run = () => (transferred = this.executeHorseFastFold(userId, decision));
          try {
            const landed = decision.fast ? lane().runWithDispatchBarrier(run) : run();
            if (!landed) retireHorseExecutionWitness(witness, 'action_rejected');
          } catch (error) {
            if (!transferred) retireHorseExecutionWitness(witness, 'turn_abandoned');
            throw error;
          }
        };
        pressTimer = setTimeout(press, Math.max(0, decisionAt + reactionMs - this.now()));
        (pressTimer as { unref?: () => void }).unref?.();
      })
      .catch(() => undefined /* aborted: the look was superseded */);
  }

  /**
   * A horse's fold that it was already making, through the SAME door a
   * person's Lightning Fold uses (handlePlayerAction 'fast_fold': the hand
   * context, the operator's fast-fold switch, foldAvailable, then
   * private intent off the turn or the ordered turn fold on it), recorded as
   * the horse's own decision ('horse_policy') with fold_type 'fast'. Its
   * receipts settle against the controller record, as every horse action's
   * do. True when the fold landed.
   */
  private executeHorseFastFold(userId: string, decision: LightningHorseDecision): boolean {
    if (decision.fast) {
      const result = this.recheckHorseDecisionAtDoor(userId, decision, true);
      if (!result || result.checked.action !== 'fold') return false;
    }
    noteLightningHorseCommitEvaluated(decision);
    const acceptedActions: HorseAcceptedAction[] = [];
    const out = this.handlePlayerAction(
      userId,
      'fast_fold',
      undefined,
      `lightning-hand:${this.handId}`,
      {
        origin: 'horse_policy',
        onAccepted: (record) => {
          acceptedActions.push({ record, intended: true });
          settleHorseExecutionWitness(decision.fast?.decision.executionWitness, {
            applied: true,
            acceptedActions,
          });
        },
        onAbandoned: () =>
          retireHorseExecutionWitness(decision.fast?.decision.executionWitness, 'turn_abandoned'),
      }
    );
    if (!out.success) return false;
    // PER-HAND OPTION RECEIPTS: this decision's fold landed. An in-memory count, total.
    countHandOptionReceipts(this.optionReceipts, decision.fast?.optionReceipts);
    // Receipt (#7958, #7993): an already-folding horse pressed Lightning Fold
    // at a person's look-and-press time.
    noteFire('lightning_horse_fast_fold');
    return true;
  }

  /** The hand is over: no early look may act on it. */
  private abortHorseLooks(): void {
    for (const look of this.horseLooks.values()) look.abort?.abort();
    this.horseLooks.clear();
  }

  /** Execute a queued pre-action now; true when it landed. */
  /** HIT AND RUN: players whose seats this hand blinds off. */
  private readonly blindOff = new Set<string>();

  private async fetchBlindOff(poolSessionIds: readonly string[]): Promise<ReadonlySet<string>> {
    const read = this.deps.blindOffPlayers;
    if (!read || poolSessionIds.length === 0) return new Set();
    return await read(poolSessionIds);
  }

  /** Check if free, fold otherwise. True when the action landed. */
  private actBlindOff(userId: string): boolean {
    const st = this.hc?.getState();
    const me = st?.players.find((p) => p.user_id === userId);
    if (!st || !me) return false;
    const toCall = Math.max(0, st.currentBet - me.bet);
    const action = toCall > 0.005 ? 'fold' : 'check';
    return this.applyAction(
      userId,
      action,
      undefined,
      'forced',
      action === 'fold' ? 'normal' : undefined
    ).success;
  }

  /** One fact for the pre-action record (LightningPreActionRecord). Never throws. */
  private notePreAction(
    userId: string,
    kind: LightningPreActionEvent['kind'],
    action: string | null,
    detail: string | null,
    requestedHandId: string | null = null
  ): void {
    try {
      const st = this.hc?.getState();
      const me = st?.players.find((p) => p.user_id === userId);
      this.recordPreActionSink({
        kind,
        playerId: userId,
        handId: this.handId,
        clusterId: this.clusterId,
        requestedHandId,
        roomId: this.roomOf(userId),
        action,
        detail,
        toCall: st && me ? Math.max(0, st.currentBet - me.bet) : null,
        stage: st?.stage ?? null,
        actionSeq: st ? (st.actionHistory?.length ?? 0) : null,
        atMs: this.now(),
      });
    } catch {
      /* the record never reaches into the action path */
    }
  }

  private runPreAction(userId: string): boolean {
    const st = this.hc?.getState();
    const me = st?.players.find((p) => p.user_id === userId);
    if (!st || !me) return false;
    const toCall = Math.max(0, st.currentBet - me.bet);
    const armed = this.preActions.getPreAction(this.timerKey, userId)?.action;
    const r = this.preActions.executePreAction(
      this.timerKey,
      userId,
      toCall === 0,
      toCall,
      me.stack
    );
    if (!r.executed || !r.action) {
      if (armed) this.notePreAction(userId, 'cleared', armed, 'invalidated_at_turn');
      return false;
    }
    const hc = this.hc;
    const done = this.applyAction(
      userId,
      r.action,
      r.amount,
      'pre_action',
      r.action === 'fold' ? 'normal' : undefined
    ).success;
    this.notePreAction(userId, 'executed', armed ?? null, done ? r.action : `${r.action}_rejected`);
    // CHECK/FOLD CARRIES (Dan 2026-11-09, Lightning only): "the check/fold
    // stays active for all streets until someone bets, or the player reaches
    // showdown ... they do not have to re select check/fold on any other
    // streets". The shared engine spends every pre-action once; this host
    // arms the same choice again after its free check, for this hand only.
    if (
      done &&
      armed === 'auto_check_fold' &&
      r.action === 'check' &&
      this.hc === hc &&
      this.state === 'dealing' &&
      this.watching.has(userId) &&
      !this.pendingFolds.has(userId)
    ) {
      this.preActions.setPreAction(this.timerKey, userId, 'auto_check_fold', undefined, 0);
      this.notePreAction(userId, 'rearmed', 'auto_check_fold', 'after_free_check');
    }
    return done;
  }

  /**
   * CHECK/FOLD RELEASES ON THE BET, NOT ON THE TURN (Dan 2026-11-09, Lightning
   * only): "it should fold you in that hand right away, even though the action
   * and avatar doesn't change or remove until the action is on you". A player
   * holding an armed Check/Fold who now owes chips has already answered: the
   * existing private fold request releases them to their next hand now, and
   * this controller still publishes their fold in turn order. The seat about
   * to act is left to its own turn, where the same pre-action folds it.
   */
  private releasePricedCheckFolds(): void {
    const hc = this.hc;
    if (!hc || this.state !== 'dealing' || this.actionLock) return;
    if (!this.foldFlagsNow().fastFold) return;
    const st = hc.getState();
    if (!BETTING_STAGES.has(st.stage)) return;
    for (const me of st.players) {
      const userId = me.user_id;
      if (me.is_folded || me.is_all_in || me.seat === st.currentPlayerSeat) continue;
      if (!(st.currentBet - me.bet > 0.005)) continue;
      if (!this.watching.has(userId)) continue;
      // A FOLD ALREADY ASKED FOR ON A FREE SEAT IS PRICED NOW (2026-11-10, Dan
      // in the big blind: "it didn't move me ... it made me hit fold again").
      // A fast fold requested while the seat owed nothing was kept reserved
      // until its turn, so a later raise left the player sitting in a hand
      // they had already left. Its exposure is fixed the moment it owes chips:
      // release it now, exactly as a priced request is released, and the
      // controller still publishes the fold in turn order.
      if (this.pendingFolds.has(userId)) {
        if (!this.releasedOrRecorded.has(userId)) {
          this.afterFold(userId, 'fast');
          if (this.preActionFolds.has(userId))
            this.notePreAction(userId, 'released', 'fast_fold', 'held_fold_priced_by_bet');
        }
        continue;
      }
      if (this.preActions.getPreAction(this.timerKey, userId)?.action !== 'auto_check_fold')
        continue;
      const had = this.foldRequestedAt.has(userId);
      if (!had) this.foldRequestedAt.set(userId, this.now());
      // A refusal leaves the armed choice in place for the ordinary turn.
      this.foldFromPreAction = true;
      let out: { success: boolean; error?: string; code?: string };
      try {
        out = this.requestFold(userId, 'fast');
      } finally {
        this.foldFromPreAction = false;
      }
      if (out.success) {
        this.preActionFolds.add(userId);
        this.notePreAction(userId, 'released', 'auto_check_fold', 'armed_check_fold_priced_by_bet');
      } else {
        if (!had) this.foldRequestedAt.delete(userId);
        this.notePreAction(
          userId,
          'refused',
          'auto_check_fold',
          `release_on_bet_refused:${out.code ?? out.error ?? 'unknown'}`
        );
      }
    }
  }

  /**
   * POST /preaction from a Lightning room. An arm names the hand it is for;
   * an arm for any other hand is refused, and a new hand starts with none.
   */
  setPreAction(
    userId: string,
    action: string,
    maxCallAmount?: number,
    handId?: string,
    /** The decision the browser was showing when the player armed this. */
    seenActionContext?: string
  ): { success: boolean; error?: string; code?: string } {
    const refuse = (
      detail: string,
      out: { success: false; error: string; code?: string }
    ): { success: false; error: string; code?: string } => {
      this.notePreAction(userId, 'refused', action, detail, handId ?? null);
      return out;
    };
    if (this.state !== 'dealing' || !this.hc)
      return refuse('no_active_hand', { success: false, error: 'No active hand' });
    if (!this.watching.has(userId))
      return refuse('left_hand', { success: false, error: 'You have left this hand' });
    if (this.pendingFolds.has(userId))
      return refuse('fold_pending', { success: false, error: 'You have left this hand' });
    if (action === 'clear') {
      const armed = this.preActions.getPreAction(this.timerKey, userId)?.action ?? null;
      this.preActions.clearPreAction(this.timerKey, userId);
      if (armed) this.notePreAction(userId, 'cleared', armed, 'by_player');
      return { success: true };
    }
    if (this.participants.get(userId)?.isHorse === true && !this.clientControls(userId)) {
      return refuse('horse_live_turn', { success: false, error: 'Pre-action unavailable' });
    }
    if (handId !== this.handId) {
      return refuse('stale_hand', {
        success: false,
        error: 'That hand is over',
        code: 'STALE_HAND',
      });
    }
    const valid = ['auto_fold', 'auto_check_fold', 'auto_check', 'auto_call', 'auto_call_any'];
    if (!valid.includes(action))
      return refuse('invalid_action', { success: false, error: `Invalid pre-action: ${action}` });
    const st = this.hc.getState();
    const me = st.players.find((p) => p.user_id === userId);
    if (!me || me.is_folded)
      return refuse('not_in_hand', { success: false, error: 'Player not found at this table' });
    if (action === 'auto_fold') return this.preActionFold(userId, action, handId);
    // A Check/Fold armed while the player already owes chips is a fold: the
    // small blind, or a big blind facing a raise, leaves for the next hand now.
    // With the fast fold switched off it stays an ordinary turn-bound arm.
    if (
      action === 'auto_check_fold' &&
      st.currentBet - me.bet > 0.005 &&
      st.currentPlayerSeat !== me.seat &&
      !me.is_all_in &&
      this.foldFlagsNow().fastFold
    ) {
      const released = this.preActionFold(userId, action, handId);
      if (released.success) return released;
    }
    // On the player's own turn an arm is an action: one that can put chips in
    // must have seen this decision (PreActionOnOwnTurn, CoachTim68 2026-11-24).
    if (st.currentPlayerSeat === me.seat && this.turnUser === userId) {
      const stale = ownTurnArmRefusal(action, seenActionContext, playerActionContext(this.hc));
      if (stale) return refuse('stale_decision', { ...stale });
    }
    this.preActions.setPreAction(
      this.timerKey,
      userId,
      action as PreActionType,
      maxCallAmount,
      Math.max(0, st.currentBet - me.bet)
    );
    this.notePreAction(userId, 'set', action, null);
    // Armed during the player's own turn: it acts now, as at a physical table.
    if (st.currentPlayerSeat === me.seat && this.turnUser === userId) this.runPreAction(userId);
    return { success: true };
  }

  /**
   * An arm that is a fold now (auto_fold, or a Check/Fold already priced):
   * the same fast fold request as the LIGHTNING FOLD button, recorded as what
   * it became - released now, held until the seat's turn, or refused.
   */
  private preActionFold(
    userId: string,
    action: string,
    handId: string | undefined
  ): { success: boolean; error?: string; code?: string } {
    this.foldFromPreAction = true;
    let out: { success: boolean; error?: string; code?: string };
    try {
      out = this.handlePlayerAction(userId, 'fast_fold', undefined, `lightning-hand:${handId}`);
    } finally {
      this.foldFromPreAction = false;
    }
    if (!out.success) {
      this.notePreAction(
        userId,
        'refused',
        action,
        `fold_refused:${out.code ?? out.error ?? 'unknown'}`
      );
    } else {
      this.preActionFolds.add(userId);
      if (this.releasedOrRecorded.has(userId))
        this.notePreAction(userId, 'released', action, 'on_arm');
      else this.notePreAction(userId, 'pending', action, 'held_until_turn');
    }
    return out;
  }

  /** A manual request belongs to exactly one authenticated player's live decision. */
  async activateTimeBank(
    userId: string,
    actionContext?: string,
    handId?: string
  ): Promise<{
    success: boolean;
    armed?: boolean;
    error?: string;
  }> {
    const current = () =>
      this.state === 'dealing' &&
      !!this.hc &&
      this.watching.has(userId) &&
      this.turnUser === userId &&
      handId === this.handId &&
      typeof actionContext === 'string' &&
      playerActionContext(this.hc) === actionContext;
    if (!current()) return { success: false, error: 'That decision is no longer active' };
    if (this.timeBank.getPlayerBank(this.timerKey, userId)?.isActive) {
      return { success: false, error: 'Your Time Bank Is Already Running' };
    }
    // As at a physical table, cached Lifetime status is never authority for a
    // manual grant. Finite seconds retain the original hand ledger/debit owner.
    if (this.timeBank.isUnlimited(this.timerKey, userId)) {
      let unlimited = false;
      try {
        const allowance = await this.deps.backend.timeBankAllowance([userId]);
        unlimited = allowance.get(userId)?.unlimitedActivations === true;
      } catch {
        /* Unknown entitlement cannot grant unlimited time. */
      }
      if (!current()) return { success: false, error: 'That decision is no longer active' };
      this.timeBank.setUnlimitedActivations(this.timerKey, userId, unlimited);
    }
    if (!current()) return { success: false, error: 'That decision is no longer active' };
    if (this.timeBank.getPlayerBank(this.timerKey, userId)?.isActive) {
      return { success: false, error: 'Your Time Bank Is Already Running' };
    }
    const remaining = Math.max(0, this.turnDurationSec - (this.now() - this.turnStartMs) / 1000);
    if (remaining > TimeBankEngine.CLOCK_EXHAUSTED_EPSILON_SECONDS) {
      return this.timeBank.arm(this.timerKey, userId)
        ? { success: true, armed: true }
        : { success: false, error: 'No Time Bank available' };
    }
    const previousStart = this.turnStartMs;
    const previousDuration = this.turnDurationSec;
    // TIME_BANK_ACTIVATED adds the granted allocation and announces this exact
    // new deadline. The existing bank countdown remains the sole expiry owner.
    this.turnStartMs = this.now();
    this.turnDurationSec = 0;
    const result = this.timeBank.tryActivate(
      this.timerKey,
      userId,
      () => this.timeoutAct(userId, actionContext!),
      remaining
    );
    if (result !== 'activated') {
      this.turnStartMs = previousStart;
      this.turnDurationSec = previousDuration;
      return { success: false, error: 'No Time Bank available' };
    }
    this.timer.cancelTimer(this.timerKey, userId);
    return { success: true };
  }

  private onClockExpired(userId: string, context: string | null): void {
    if (this.isTerminal() || !this.hc || playerActionContext(this.hc) !== context) return;
    const banked = this.timeBank.onPrimaryTimerExpired(this.timerKey, userId, () =>
      this.timeoutAct(userId, context)
    );
    if (!banked) this.timeoutAct(userId, context);
  }

  private timeoutAct(userId: string, context: string | null): void {
    if (this.isTerminal() || !this.hc || playerActionContext(this.hc) !== context) return;
    if (this.decisionOpenFor === userId) this.retractDecision('timed_out');
    const auth = this.hc.getAuthoritativeActionState(userId);
    this.disconnect.recordConnectedTimeout(this.timerKey, userId);
    this.telemetry.timeout(this.clusterId, this.handId, userId, this.now());
    if (auth?.legalActions.includes('check'))
      this.applyAction(userId, 'check', undefined, 'forced');
    else this.applyAction(userId, 'fold', undefined, 'forced', 'normal');
  }

  private onTimeBankEvent(e: TimeBankEvent): void {
    if (e.type === 'TIME_BANK_ACTIVATED') {
      this.timeBankActive = true;
      const secs = Number(e.secondsGranted) || 0;
      this.turnDurationSec += secs;
      this.publishState();
      // The decision's deadline moved: every room hears the new one.
      if (this.decisionOpenFor === e.playerId) this.announceDecision(e.playerId);
    }
    const room = this.watching.get(e.playerId);
    if (!room) return;
    if (
      e.type === 'TIME_BANK_ACTIVATED' ||
      e.type === 'TIME_BANK_STOPPED' ||
      e.type === 'TIME_BANK_EXPIRED' ||
      e.type === 'TIME_BANK_DEPLETED'
    ) {
      // The engine's narrowed time-bank frame, to every room still shown the hand.
      for (const [, r] of this.rooms()) {
        this.deps.hub.emitEvent(r, {
          type: e.type,
          tableId: r,
          playerId: e.playerId,
          secondsGranted: e.secondsGranted,
          unlimitedActivations: e.unlimitedActivations,
          secondsUsed: e.secondsUsed,
          remainingSeconds: e.remainingSeconds,
          usesRemaining: e.usesRemaining,
        });
      }
    }
  }

  /**
   * A horse decides in the live horse decision lane (the physical tables'
   * own lane, with its own style, mods and mind) and acts inside the same
   * turn clock, through the same action door, after the physical engine's
   * think time. A failed job gets the liveness answer; an abort (the turn
   * moved on) does nothing.
   */
  private scheduleHorse(userId: string, context: string | null, firstLook = false): void {
    const hc = this.hc!;
    const rules = this.rules!;
    const me = hc.getState().players.find((p) => p.user_id === userId);
    if (!me) return;
    this.horseAbort?.abort();
    const abort = new AbortController();
    this.horseAbort = abort;
    const generation = ++this.horseGeneration;
    const lane = this.deps.horseLane ?? getLiveHorseDecisionWorker;
    const decisionAt = this.now();
    const allInOrFold = rules.all_in_or_fold === true;
    const current = () =>
      !abort.signal.aborted &&
      !this.isTerminal() &&
      this.hc === hc &&
      this.turnUser === userId &&
      playerActionContext(hc) === context;
    // The ordinary turn: the physical engine's think time, then the action door.
    const ordinary = (decision: LightningHorseDecision, abandon: () => void): void => {
      const actionTimeMs = (Number(rules.action_time_seconds) || 15) * 1000;
      const bankSeconds = this.timeBank.getRemainingSeconds(this.timerKey, userId);
      const bankUses = this.timeBank.getUsesRemaining(this.timerKey, userId);
      const bankUsable =
        rules.time_bank_enabled !== false &&
        bankUses !== 0 &&
        bankSeconds * 1000 > LIGHTNING_HORSE_MAX_BANK_BURN_MS + 2000;
      const think = lightningHorseThinkTimeMs({
        requested: decision.thinkTime,
        actionTimeMs,
        workerFallback: decision.workerFallback,
        bankUsable,
        random: this.random,
      });
      const delay = Math.max(0, think - (this.now() - decisionAt));
      if (this.horseTimer) clearTimeout(this.horseTimer);
      this.horseTimer = setTimeout(() => {
        this.horseTimer = null;
        if (!current() || !this.hc) {
          abandon();
          return;
        }
        // The action is now authoritative: the executor owns the receipts.
        abort.signal.removeEventListener('abort', abandon);
        const execute = () => this.executeHorseDecision(userId, decision, allInOrFold, lane);
        // As at a physical table, the plan commit enters the lane's effect
        // lane, ahead of older unposted work and of any decision the next
        // turn enqueues.
        try {
          if (decision.fast) lane().runWithDispatchBarrier(execute);
          else execute();
        } catch (error) {
          retireHorseExecutionWitness(decision.fast?.decision.executionWitness, 'turn_abandoned');
          throw error;
        }
      }, delay);
      (this.horseTimer as { unref?: () => void }).unref?.();
    };
    void decideLightningHorse(
      {
        hc,
        userId,
        seat: me.seat,
        horseProfile: this.participants.get(userId)?.horseProfile,
        vpipFloor: this.horseVpipFloorFor(userId),
        vpipFloorLimped: this.horseVpipFloorLimps.has(userId),
        savedProfileHumanIds: [...this.participants.values()]
          .filter(confirmedHuman)
          .map((p) => p.playerId),
        humanUserIds: [...this.participants.entries()]
          .filter(([, participant]) => participant.isHorse === false)
          .map(([id]) => id),
        variant: String(rules.game_variant || 'nlh'),
        bigBlind: Number(rules.big_blind) || 2,
        smallBlind: Number(rules.small_blind) || 1,
        ante: (rules.ante_enabled ?? true) ? Number(rules.ante ?? 0) || 0 : 0,
        bigBlindAnte: rules.big_blind_ante_enabled === true,
        allInOrFold,
        actionTimeSeconds: Number(rules.action_time_seconds) || undefined,
        actions: this.actions,
        generation,
        fence: [this.hostTableId, this.handNumber, me.seat, generation].join(':'),
        handJournalCoordinate: captureLightningHorseJournalCoordinate({
          tableId: this.hostTableId,
          handNumber: this.handNumber,
          leaseGeneration: this.deps.leaseFor(this.hostTableId)?.generation,
        }),
        turnStartMs: this.turnStartMs,
        now: decisionAt,
        ...(this.runtimeHorseOpts ? { horseOpts: this.runtimeHorseOpts } : {}),
      },
      abort.signal,
      lane,
      (err) =>
        this.logger.error(`[LightningHost:${this.instanceId}] horse decision worker failed`, err)
    )
      .then((decision) => {
        const witness = decision.fast?.decision.executionWitness;
        // The physical engine's response fence: an answer for a turn that
        // moved on never acts, and its receipts are retired, not left pending.
        if (!current()) {
          retireHorseExecutionWitness(witness, 'response_fence');
          return;
        }
        // The turn owns the receipts until cancellation or until the executor
        // takes them below (ServerTableEngineTurns.markPendingUtilityNotExecuted).
        const abandon = () => retireHorseExecutionWitness(witness, 'turn_abandoned');
        abort.signal.addEventListener('abort', abandon, { once: true });
        // ALREADY FOLDING, ON THE TURN (Dan 2026-10-24): the street's first
        // priced look reached the horse on its own turn and its policy folds.
        // It folds right away through the Lightning Fold door - at a person's
        // look-and-press time from when it started looking (the look's own
        // draw, carried over from an early look the turn superseded), not
        // after a think time. Legality is re-read when it lands; a refused
        // door, or a fold no longer open, leaves the ordinary turn path.
        const foldingOnTurn = () => {
          const auth = this.hc?.getAuthoritativeActionState(userId);
          return lightningHorseIsAlreadyFolding({
            decision,
            legalActions: auth?.legalActions ?? [],
            toCall: auth?.toCall ?? 0,
          });
        };
        const look = this.horseLooks.get(userId);
        if (firstLook && look && foldingOnTurn()) {
          if (this.horseTimer) clearTimeout(this.horseTimer);
          this.horseTimer = setTimeout(
            () => {
              this.horseTimer = null;
              if (!current() || !this.hc) {
                abandon();
                return;
              }
              if (foldingOnTurn()) {
                abort.signal.removeEventListener('abort', abandon);
                let transferred = false;
                const run = () => (transferred = this.executeHorseFastFold(userId, decision));
                try {
                  if (decision.fast ? lane().runWithDispatchBarrier(run) : run()) return;
                } catch (error) {
                  if (!transferred) abandon();
                  throw error;
                }
                if (!current()) {
                  abandon();
                  return;
                }
                abort.signal.addEventListener('abort', abandon, { once: true });
              }
              ordinary(decision, abandon);
            },
            Math.max(0, look.startedAt + look.reactionMs - this.now())
          );
          (this.horseTimer as { unref?: () => void }).unref?.();
          return;
        }
        ordinary(decision, abandon);
      })
      .catch(() => undefined /* aborted: the turn moved on */);
  }

  private recheckHorseDecisionAtDoor(
    userId: string,
    decision: LightningHorseDecision,
    asIfToAct = false
  ) {
    if (!decision.fast || !this.hc) return null;
    const hc = this.hc;
    const current = hc.getState();
    const hero = current.players.find((p) => p.user_id === userId);
    const auth = hc.getAuthoritativeActionState(userId, { asIfToAct });
    if (!hero || !auth?.canAct) {
      retireHorseExecutionWitness(decision.fast.decision.executionWitness, 'turn_abandoned');
      return null;
    }
    // COREGUARD (owner 2026-11-19 8:48 PM): the decision as the core issued it.
    // The rechecks below record their verdicts; an applied omahaMathCore choice
    // is never reverted to a pack baseline nor folded by a feature withdrawal.
    const coreIssued = decision.fast.decision;
    const qualified = recheckHorseQualifiedBeforeAcceptance(decision.fast.decision, {
      player: hero,
      gameState: {
        players: current.players,
        communityCards: current.communityCards,
        communityCards2: current.communityCards2,
        communityCards3: current.communityCards3,
        stage: current.stage,
        currentBet: current.currentBet,
        pot: current.pot,
        minRaise: current.minRaise,
        ...hc.getBlindSnapshot(),
        gameMode: 'cash',
        gameVariant: String(this.rules?.game_variant ?? 'nlh'),
        toCall: auth.toCall,
      } as import('../engine/HorseLogic.js').HorseGameStateV2,
    });
    const beforeFeatureCheck = recheckHorsePhase14BeforeAcceptance(qualified);
    const featureChecked = recheckHorseFeaturesBeforeAcceptance(beforeFeatureCheck, auth.toCall);
    const coreOwned = omahaMathCoreOwns(coreIssued);
    const checked = keepOmahaMathCoreDecision(coreIssued, featureChecked, 'lightning_door');
    const featureRefused =
      !coreOwned && featureChecked !== beforeFeatureCheck && !!featureChecked.featureAuthority;
    decision.fast.decision = checked;
    return { checked, featureRefused };
  }

  /**
   * Execute a horse's answer through the action door, then settle its
   * receipts exactly as the physical engine does
   * (ServerTableEngineTurns.scheduleHorseAction).
   *
   * Phase 15 preserved boundary: the decision's plan effects are committed
   * only when the controller accepted exactly the wager the decision issued
   * (horsePlanWagerAcceptedExactly, the one owner both hosts call). Lightning
   * reshapes a wager for its table (shapeLightningHorseAction and the action
   * door: bet/raise aliasing, a lift to the minimum, the fixed-limit size, a
   * whole-stack all-in, a capped street's call or check, the all-in-or-fold
   * menu) and the controller can refuse it (the check/fold degradation). In
   * every such case no commit is posted, and settling the execution witness
   * retires the issued batch unapplied through the client's witness finalizer,
   * the physical engine's own retirement. The chips, the pot and the action
   * taken are decided before this gate and are not changed by it.
   */
  private executeHorseDecision(
    userId: string,
    decision: LightningHorseDecision,
    allInOrFold: boolean,
    lane: () => LiveHorseDecisionLane
  ): void {
    const acceptedActions: HorseAcceptedAction[] = [];
    let applied = false;
    try {
      const hc = this.hc!;
      let featureRefused = false;
      // The answer as the lane returned it: the reshaped copy below is a new
      // object and would not be recognized as the one that counted a start.
      const issued = decision;
      if (decision.fast) {
        const result = this.recheckHorseDecisionAtDoor(userId, decision);
        if (!result) return;
        featureRefused = result.featureRefused;
        const replaced =
          result.checked.action !== decision.action || result.checked.amount !== decision.amount;
        decision = {
          ...decision,
          action: result.checked.action,
          amount: result.checked.amount,
          workerFallback: decision.workerFallback || featureRefused,
        };
        // omahaValueSizeIsUnreadable: a door that replaced the wager keeps no band stamp.
        if (replaced) decision = withoutValueSizeStamp(decision);
      }
      noteLightningHorseCommitEvaluated(issued);
      // A rejected candidate has no qualified aggressive substitute. Do not let
      // AoF shaping convert its free check into an all-in wager.
      const shaped = featureRefused
        ? { action: decision.action, amount: undefined }
        : shapeLightningHorseAction(hc, userId, decision, allInOrFold);
      const fast = decision.fast;
      let intended = true;
      // Always observed: the controller record, not the submission or the
      // boolean, says what landed.
      const observe = (record: Readonly<ActionRecord>) =>
        acceptedActions.push({ record, intended });
      const r = this.applyAction(
        userId,
        shaped.action,
        shaped.amount,
        decision.workerFallback ? 'horse_fallback' : 'horse_policy',
        undefined,
        observe
      );
      // vpipFloorLimpFoldsToARaise (default OFF): the accepted call was the pool floor's limp; this hand remembers
      // it. The mark is set by the worker only with the option on.
      if (r.success && shaped.action === 'call' && fast?.decision.vpipFloorLimp === true)
        this.horseVpipFloorLimps.add(userId);
      if (
        r.success &&
        fast &&
        fast.planBinding !== null &&
        fast.planIssueDisposition === 'issued' &&
        fast.effects.length > 0
      ) {
        const submitted = { action: shaped.action, amount: shaped.amount ?? null };
        const exact =
          (shaped.action === 'bet' || shaped.action === 'raise') &&
          horsePlanWagerAcceptedExactly({
            issued: fast.decision,
            submitted,
            acceptedActions,
            witness: fast.decision.executionWitness,
          });
        if (exact) {
          noteFire('lightning_phase15_plan_accepted_exact');
          void lane()
            .commitDecisionEffects(
              fast,
              // Phase 15.1: the exact accepted wager joins the durable receipt.
              horsePlanAcceptanceFromController(
                acceptedActions[0]?.record,
                submitted,
                fast.decision.executionWitness?.identity
              )
            )
            .catch((err) =>
              this.logger.error(
                `[LightningHost:${this.instanceId}] horse decision effects not committed`,
                err
              )
            );
        } else noteFire('lightning_phase15_plan_retired_inexact');
      }
      applied = r.success;
      // PER-HAND OPTION RECEIPTS: this decision's action landed. An in-memory count, total.
      if (r.success) countHandOptionReceipts(this.optionReceipts, fast?.optionReceipts);
      if (!r.success && this.hc) {
        intended = false;
        const auth = this.hc.getAuthoritativeActionState(userId);
        // COREGUARD: a refused core choice facing a bet is priced by the minimal
        // exact computation on the fresh price (call when the equity beats it),
        // never an automatic fold; then check, then fold, as before.
        const coreChoice = fast?.decision ?? decision;
        let coreCall: { action: ActionType; amount?: number } | null = null;
        if (
          omahaMathCoreOwns(coreChoice) &&
          auth?.canAct &&
          !auth.legalActions.includes('check') &&
          (auth.toCall ?? 0) > 0
        ) {
          const st = this.hc.getState();
          const me = st.players.find((p) => p.user_id === userId);
          const priced = me
            ? omahaMathCoreRecover({
                player: me as unknown as import('../types.js').SeatPlayer,
                // lane CORE-FIX-1 (AUDIT-A item 16): the whole fresh state, so the scope gate re-checks Diamond,
                // the board count, all-in-or-fold and a capped street here and the price nets the table's rake
                gs: lightningOmahaRecoverState({
                  state: st as unknown as LightningOmahaRecoverInput['state'],
                  heroUserId: userId,
                  blinds: this.hc.getBlindSnapshot() as unknown as Record<string, unknown>,
                  variant: String(this.hc.getGameVariant?.() || this.rules?.game_variant || 'nlh'),
                  boardCount: this.hc.getActiveBoardCount(),
                  asset: (this.rules?.arena?.asset as string | undefined) ?? null,
                  allInOrFold,
                  rakeConfig: this.hc.getRakeConfigSnapshot(),
                  auth,
                }),
                on: true,
                from: 'controller_refused',
                error: 'controller_refused',
                runCore: false,
                budgetMs: 15,
              })
            : null;
          if (priced && (priced.action === 'call' || priced.action === 'all_in'))
            coreCall = {
              action: priced.action,
              ...(priced.action === 'call' ? { amount: auth.toCall } : {}),
            };
        }
        if (coreCall) {
          applied = this.applyAction(
            userId,
            coreCall.action,
            coreCall.amount,
            'horse_fallback',
            undefined,
            observe
          ).success;
          if (applied) noteFire('omaha_math_core_refused_choice_priced_call');
        }
        if (!applied)
          applied = this.applyAction(
            userId,
            auth?.legalActions.includes('check') ? 'check' : 'fold',
            undefined,
            'horse_fallback',
            undefined,
            observe
          ).success;
      }
      // After the commit decision, so an accepted batch is already committing
      // and only a non-exact one is retired by the finalizer.
      settleHorseExecutionWitness(fast?.decision.executionWitness, { applied, acceptedActions });
      if (fast) observeHorsePhase14Execution(fast.decision);
    } finally {
      settleHorseExecutionWitness(decision.fast?.decision.executionWitness, {
        applied,
        acceptedActions,
      });
    }
  }

  // ─── ACTIONS ────────────────────────────────────────────────────────────

  /**
   * The action door for a player (LightningSeatProxy). Same contract as the
   * engine's: the action context the client saw must still be current.
   */
  handlePlayerAction(
    userId: string,
    action: string,
    amount?: number,
    actionContext?: string | null,
    /**
     * Internal only (the room's proxy never passes it): who decided, for the
     * record. A horse's own fast fold is 'horse_policy'; every rule below is
     * the same for it as for a person.
     */
    as?: {
      origin: 'horse_policy';
      onAccepted?: (record: Readonly<ActionRecord>) => void;
      onAbandoned?: () => void;
    }
  ): { success: boolean; error?: string; code?: string } {
    const receivedAt = this.now();
    if (this.state !== 'dealing' || !this.hc)
      return { success: false, error: 'No active hand', code: 'NO_ACTIVE_HAND' };
    if (!this.participants.has(userId))
      return { success: false, error: 'Player not found at this table' };
    const normalized = String(action ?? '').toLowerCase();
    if (normalized === 'fast_fold' || normalized === 'fold_watch') {
      // A pool room survives many hands. A delayed first delivery must never
      // fold the hand that replaced the one the player actually saw. This is
      // hand-only intent: early folds remain valid while other turns advance.
      if (actionContext !== `lightning-hand:${this.handId}`) {
        return {
          success: false,
          code: actionContext == null ? 'ACTION_CONTEXT_REQUIRED' : 'STALE_ACTION',
          error:
            actionContext == null
              ? 'The table view is out of date. Reload to continue.'
              : 'That hand has ended. Review the current hand before folding.',
        };
      }
      // LIGHTNING PHASE 13: an operator switched this control off. Refused
      // before anything is marked or moved; the ordinary fold still stands.
      const flags = this.foldFlagsNow();
      if (normalized === 'fold_watch' && !flags.foldWatch)
        return {
          success: false,
          code: LIGHTNING_FOLD_WATCH_DISABLED_CODE,
          error: 'Fold & Watch Is Not Available Right Now',
        };
      if (!flags.fastFold)
        return {
          success: false,
          code: LIGHTNING_FOLD_DISABLED_CODE,
          error: 'Lightning Fold Is Not Available Right Now',
        };
      const had = this.foldRequestedAt.has(userId);
      if (!had) this.foldRequestedAt.set(userId, receivedAt);
      const out = this.requestFold(userId, 'fast', as);
      if (out.success)
        this.metrics.observeLatency('fold_ack', this.now() - receivedAt, this.clusterId);
      else if (!had) this.foldRequestedAt.delete(userId);
      return out;
    }
    if (!this.watching.has(userId) || this.pendingFolds.has(userId))
      return { success: false, error: 'You have left this hand' };
    if (
      actionContext !== undefined &&
      (typeof actionContext !== 'string' || actionContext !== playerActionContext(this.hc))
    ) {
      return {
        success: false,
        code: actionContext === null ? 'ACTION_CONTEXT_REQUIRED' : 'STALE_ACTION',
        error:
          actionContext === null
            ? 'The table view is out of date. Reload to continue.'
            : 'The turn has changed. Review the table before acting again.',
      };
    }
    const marks = normalized === 'fold' && !this.foldRequestedAt.has(userId);
    if (marks) this.foldRequestedAt.set(userId, receivedAt);
    const out = this.applyAction(
      userId,
      normalized,
      amount,
      'player',
      normalized === 'fold' ? 'normal' : undefined
    );
    if (marks && !out.success) this.foldRequestedAt.delete(userId);
    return out;
  }

  /** Private intent is separate from the hand's ordered fold action. */
  private pendingFolds = new Map<
    string,
    {
      origin: 'player' | 'pre_action' | 'horse_policy';
      onAccepted?: (record: Readonly<ActionRecord>) => void;
      onAbandoned?: () => void;
    }
  >();

  private requestFold(
    userId: string,
    type: 'fast',
    as?: {
      origin: 'horse_policy';
      onAccepted?: (record: Readonly<ActionRecord>) => void;
      onAbandoned?: () => void;
    }
  ): { success: boolean; error?: string; code?: string } {
    const hc = this.hc!;
    const st = hc.getState();
    const me = st.players.find((p) => p.user_id === userId);
    if (!me || !this.watching.has(userId) || this.pendingFolds.has(userId))
      return { success: false, error: 'You have left this hand' };
    if (me.is_folded) return { success: false, error: 'Already folded' };
    if (me.is_all_in || !BETTING_STAGES.has(st.stage) || !this.foldAvailable(userId, st))
      return { success: false, error: 'Fold is not available' };
    const origin = as?.origin ?? (this.foldFromPreAction ? 'pre_action' : 'player');
    if (st.currentPlayerSeat === me.seat)
      return this.applyAction(userId, 'fold', undefined, origin, type, as?.onAccepted);
    if (this.actionLock)
      return { success: false, error: 'Action already being processed - try again' };
    this.pendingFolds.set(userId, {
      origin,
      onAccepted: as?.onAccepted,
      onAbandoned: as?.onAbandoned,
    });
    const armedBefore = this.foldFromPreAction
      ? null
      : (this.preActions.getPreAction(this.timerKey, userId)?.action ?? null);
    this.preActions.clearPreAction(this.timerKey, userId);
    if (armedBefore) this.notePreAction(userId, 'cleared', armedBefore, 'fold_requested');
    // A priced fold cannot win a walk: the live bettor must still remain.
    // Its committed exposure is fixed, so the existing reservation door can
    // release it now without changing the controller or opponents' views.
    // A free-check seat stays reserved until its turn (or a legitimate walk),
    // avoiding an early reservation release followed by a pot award.
    if (st.currentBet > me.bet) this.afterFold(userId, type);
    return { success: true };
  }

  private applyAction(
    userId: string,
    action: string,
    amount: number | undefined,
    origin: AcceptedActionOrigin,
    foldType?: LightningFoldType,
    onAccepted?: (record: Readonly<ActionRecord>) => void
  ): { success: boolean; error?: string; code?: string } {
    const hc = this.hc;
    if (!hc || this.state !== 'dealing') return { success: false, error: 'No active hand' };
    if (this.actionLock)
      return { success: false, error: 'Action already being processed - try again' };
    const st = hc.getState();
    const player = st.players.find((p) => p.user_id === userId);
    if (!player) return { success: false, error: 'Player not found at this table' };
    if (st.currentPlayerSeat !== player.seat) return { success: false, error: 'Not your turn' };
    const toCall = Math.max(0, st.currentBet - player.bet);
    let a = action;
    if (a === 'allin' || a === 'all-in') a = 'all_in';
    if (a === 'check' && toCall > 0) a = 'call';
    if (a === 'call' && toCall === 0) a = 'check';
    if (a === 'raise' && st.currentBet === 0) a = 'bet';
    if (a === 'bet' && st.currentBet > 0) a = 'raise';
    // A wager of the whole stack is an all-in, as it is at every other table
    // door: the controller sizes it from the seat, not from the request.
    if (
      (a === 'raise' || a === 'bet') &&
      typeof amount === 'number' &&
      amount >= player.bet + player.stack - 0.005
    ) {
      // The controller's explicit ALL IN tolerance may become a call when
      // betting cannot reopen. A sized wager did not choose that call: refuse
      // it before timers or chips change, matching the Classic action door.
      if (!hc.getAuthoritativeActionState(userId)?.legalActions.includes('all_in')) {
        return { success: false, error: 'Sized wager cannot be a legal all-in' };
      }
      a = 'all_in';
      amount = undefined;
    }
    if (a === 'call') amount = toCall;
    if (a === 'fold' && foldType) this.foldTypes.set(userId, foldType);
    // LIGHTNING PHASE 11: the decision's latency, read before the action can
    // move the turn. A pre-action is queued ahead (no decision time) and a
    // timeout is recorded as one (timeoutAct); every other actor - human or
    // horse alike, never asked which - is timed the same way.
    const decisionMs =
      origin !== 'forced' &&
      origin !== 'pre_action' &&
      origin !== 'unknown' &&
      this.turnUser === userId &&
      this.turnStartMs > 0
        ? this.now() - this.turnStartMs
        : null;
    this.actionLock = true;
    let ok = false;
    let accepted = false;
    const observeAccepted = (record: Readonly<ActionRecord>) => {
      accepted = true;
      onAccepted?.(record);
    };
    try {
      this.disconnect.recordPlayerActed(this.timerKey, userId);
      if (this.timeBankActive || this.timeBank.isArmed(this.timerKey, userId)) {
        this.timeBank.playerActed(this.timerKey, userId);
      }
      this.timer.cancelTimer(this.timerKey, userId);
      ok = hc.performAction(player.seat, a as ActionType, amount, origin, observeAccepted);
    } catch (error) {
      reportError(error, 'LightningHandHost.acceptedAction');
    } finally {
      this.actionLock = false;
    }
    // An accepted chip mutation survives a later event/advance exception or
    // contradictory return. Never submit a second action for that mutation.
    ok = ok || accepted;
    if (!ok) {
      if (a === 'fold' && foldType) this.foldTypes.delete(userId);
      // The clock keeps running for the decision that is still owed.
      if (this.turnUser === userId && !this.timer.getDeadline(this.timerKey, userId)) {
        const remaining = this.turnStartMs + this.turnDurationSec * 1000 - this.now();
        const context = playerActionContext(hc);
        this.timer.startTimer(this.timerKey, userId, Math.max(0, remaining), () =>
          this.onClockExpired(userId, context)
        );
      }
      return { success: false, error: 'Action rejected by engine', code: 'INVALID_ACTION' };
    }
    if (decisionMs !== null)
      this.telemetry.decision(this.clusterId, this.handId, userId, decisionMs, this.now());
    if (this.decisionOpenFor === userId) this.retractDecision(a === 'fold' ? 'folded' : 'acted');
    if (a === 'bet' || a === 'raise' || a === 'all_in') this.releasePricedCheckFolds();
    return { success: true };
  }

  /**
   * After a committed fold, record it and release the player. Historic watch
   * records remain readable, but new player requests never create one.
   */
  private afterFold(userId: string, requestedType?: LightningFoldType): void {
    const type = requestedType ?? this.foldTypes.get(userId) ?? 'normal';
    this.foldTypes.set(userId, type);
    if (this.releasedOrRecorded.has(userId)) return;
    this.releasedOrRecorded.add(userId);
    // The hand is over for them: it counts on their sitting now, in deal order, before the fast
    // fold deals them the next one (LightningHorseVpipLedger, review F1).
    this.recordVpipHand([userId]);
    // Their bank can change no further in this hand: record it now, so a
    // second hand they are dealt meanwhile reads what this one left.
    this.recordBank(userId);
    if (type !== 'fold_watch') {
      // The room stops hearing this hand: tell it so first (the idle shape),
      // or the client keeps the folded hand's felt until the next one deals.
      const room = this.watching.get(userId);
      // The folder's chips behind them: no more can leave their stack this hand.
      const behind = this.hc?.getState().players.find((p) => p.user_id === userId)?.stack;
      const owner = typeof behind === 'number' ? { userId, stack: behind } : null;
      if (room && this.rules) this.deps.hub.publish(room, this.idleShape(room, owner));
      this.watching.delete(userId);
    }
    const ackAt = this.now();
    // The fold REQUEST's moment: the player's own request when one came
    // through the action door, else this fold itself (a turn fold, a horse's
    // decision or a timeout - each happens here). Every *_to_next_hand leg
    // starts here (Phase 11 remediation), not at the idle after the ack.
    const foldAt = this.foldRequestedAt.get(userId) ?? ackAt;
    this.foldRequestedAt.set(userId, foldAt);
    // What the folder has put in the pot: no more can follow a fold.
    const committed = cents(
      this.hc?.getState().players.find((p) => p.user_id === userId)?.totalInvested ?? 0
    );
    const foldRequestId = lightningRequestId(this.handId, `fold/${userId}`);
    void traceLightningFold(foldRequestId, () =>
      this.withRetry(async () => {
        const out = await this.deps.backend.fastFold(
          this.handId,
          userId,
          foldRequestId,
          type,
          committed
        );
        if (!out.ok && out.transport && out.retryable !== false) throw new Error(out.reason);
        if (!out.ok && out.transport && out.retryable === false)
          this.logger.error(
            `[LightningHost:${this.instanceId}] original fold outcome unknown; not replayed`
          );
        return out;
      })
    )
      .then((out) => {
        if (!out?.ok) return;
        this.metrics.recordFold(type);
        if (type !== 'fold_watch') {
          this.metrics.observeLatency('ack_to_idle_pool', this.now() - ackAt, this.clusterId);
          this.metrics.noteIdle(userId, this.now(), type, this.clusterId, foldAt);
          this.deps.onPlayerReleased?.(userId, type);
        }
      })
      .catch((err) =>
        this.logger.error(
          `[LightningHost:${this.instanceId}] fast fold not recorded for ${userId}`,
          err
        )
      );
  }
  private releasedOrRecorded = new Set<string>();
  /** When each player asked to fold this hand (engine clock): the fold-to-next-hand legs start here. */
  private foldRequestedAt = new Map<string, number>();

  // ─── RUNOUT, COMPLETION AND SETTLEMENT ──────────────────────────────────

  private async runOut(): Promise<void> {
    const hc = this.hc!;
    const pace = HAND_COMPLETION.ALL_IN_STREET_REVEAL_MS + HAND_COMPLETION.ALL_IN_STREET_PAUSE_MS;
    for (let street = 0; street < 4; street++) {
      await this.sleep(pace);
      if (this.isTerminal() || this.hc !== hc) return;
      const before = hc.getState().communityCards.length;
      const r = hc.dealNextStreet();
      if (r.complete) {
        hc.finalizeRunout(false);
        return;
      }
      if (r.board.length === before) return void (await this.abandon('runout_stalled'));
    }
    if (!this.isTerminal() && this.hc === hc && this.state === 'dealing') hc.finalizeRunout(false);
  }

  private async complete(rake: number, bbj: number): Promise<void> {
    if (this.state !== 'dealing' || !this.hc) return;
    this.state = 'settling';
    const hc = this.hc;
    const state = hc.getState();
    const now = this.now();
    this.emitAll({
      type: 'table_locked',
      table_id: '',
      hand_number: this.handNumber,
      reason: 'settlement',
      timestamp: now,
    });
    this.emitAll({
      type: 'hand_complete',
      table_id: '',
      hand_number: this.handNumber,
      winner_ids: this.winners.map((w) => w.userId),
      timestamp: now,
    });
    const reveal = showdownCardsRevealedFrame({
      tableId: '',
      handNumber: this.handNumber,
      results: this.showdown,
      isMuckedAtShowdown: (u) => this.isMucked(u),
      timestamp: now,
    });
    this.emitAll(reveal);
    if (this.winners.length > 0) {
      if (this.showdown.length >= 2) await this.sleep(HAND_COMPLETION.SHOWDOWN_READ_BASE_MS);
      const capturedPots = state.pots.map((p) => ({
        amount: p.amount,
        eligiblePlayers: p.eligiblePlayers,
      }));
      this.emitAll(
        potWinFrame({
          tableId: '',
          emitHandNumber: this.handNumber,
          capturedWinnerIds: this.winners.map((w) => w.userId),
          capturedPotSize: state.pot,
          capturedBoard: state.communityCards,
          capturedWinners: this.winners,
          capturedShowdownResults: this.showdown,
          capturedWinnersByBoard: this.winnersByBoard,
          capturedPotAwards: this.perPotAwards,
        })
      );
      this.emitAll(
        potDistributedFrame({
          tableId: '',
          emitHandNumber: this.handNumber,
          capturedPotSize: state.pot,
          capturedPots,
          capturedWinners: this.winners,
          timestamp: this.now(),
        })
      );
    }
    if (this.showdown.length >= 2) {
      // EVERY SHOWDOWN HOLDS (2026-10-26; all-in showdowns since 2026-10-24).
      // Settlement releases the pool reservations atomically, and a released
      // player can be dealt their next hand at once. Hold BEFORE it, for the
      // physical tables' own end-of-hand hold (handCompletionHoldMs, the
      // ServerTableEngineDealing resultDisplayMs arithmetic: the showdown
      // read, the sweep, the pot push with its total, the muck, the pause),
      // or the next deal cuts off the winner's pot push on the client
      // (Animation Law, CLAUDE.md 10.6). The same two-hands-shown test the
      // physical engine uses (wentToShowdown = showdownHands >= 2). The
      // pre-award showdown read above has already elapsed. A hand won without
      // a showdown is not held here, as before.
      const awardGroups = new Set(
        (
          this.perPotAwards as Array<{
            board?: number;
            potIndex: number;
            low: boolean;
            amount: number;
          }>
        )
          .filter((a) => a.amount > 0)
          .map((a) => `${a.board ?? 1}:${a.potIndex}:${a.low ? 'lo' : 'hi'}`)
      ).size;
      await this.sleep(
        handCompletionHoldMs({
          wentToShowdown: true,
          showdownHands: this.showdown.length,
          potAwardGroups: Math.max(1, awardGroups),
          allInShowdown: this.allInShowdown,
        }) - HAND_COMPLETION.SHOWDOWN_READ_BASE_MS
      );
    }
    await this.settle(state, rake, bbj);
  }

  /** The per-player results, proved to conserve chips before anything is sent. */
  buildResults(state: GameState, rake: number, bbj: number): LightningSettleResult[] | null {
    const wonBy = new Map<string, number>();
    for (const w of this.winners) wonBy.set(w.userId, cents((wonBy.get(w.userId) ?? 0) + w.amount));
    let before = 0;
    let after = 0;
    const results: LightningSettleResult[] = [];
    for (const p of state.players) {
      const part = this.participants.get(p.user_id);
      if (!part) return null;
      const contributed = cents(p.totalInvested ?? 0);
      const won = wonBy.get(p.user_id) ?? 0;
      if (Math.abs(cents(part.stackBefore - contributed + won) - cents(p.stack)) > 0.005)
        return null;
      before += part.stackBefore;
      after += p.stack;
      const shown = this.showdown.find((r) => r.userId === p.user_id);
      results.push({
        playerId: p.user_id,
        stackAfter: cents(p.stack),
        contributed,
        won,
        foldType: p.is_folded ? (this.foldTypes.get(p.user_id) ?? 'normal') : 'none',
        showed: !!shown && !this.isMucked(p.user_id),
      });
    }
    if (results.length !== this.participants.size) return null;
    if (Math.abs(cents(after + rake + bbj) - cents(before)) > 0.005) return null;
    return results;
  }

  private handRow(state: GameState, rake: number, bbj: number): Record<string, unknown> {
    const rules = this.rules!;
    const holeCardsByUser: Record<string, Array<{ rank: string; suit: string }>> = {};
    for (const sd of this.showdown) {
      if (!this.isMucked(sd.userId) && sd.holeCards?.length)
        holeCardsByUser[sd.userId] = sd.holeCards;
    }
    const btn = [...this.participants.values()].find((p) => p.position === 'btn');
    const pots = state.pots.map((p, index) => ({
      index,
      amount: cents(p.amount),
      eligible: p.eligiblePlayers,
    }));
    /* A LIGHTNING HAND IS A HAND (2026-10-19). This row used to carry
       `daily_mission_events: null`, so not one fast-fold hand ever reached
       Daily Missions or the Royal Flush achievement (both read this column):
       25,485 hands in the 24 hours before the fix, every one of them. The
       facts are built by the same function, from the same settled winners,
       showdown, pots and per-pot awards, as a hand at a physical table, for
       every participant dealt in - folded, fast-folded, horse or human
       (CLAUDE.md 10.5). */
    const participants = [...this.participants.values()];
    const dailyMissionEvents = buildDailyMissionHandEvents({
      dealtPlayerIds: this.participants.keys(),
      roster: participants.map((p) => ({ userId: p.playerId, isHorse: p.isHorse })),
      winners: this.winners,
      showdownResults: this.showdown,
      pots,
      perPotAwards: this.perPotAwards as Parameters<
        typeof buildDailyMissionHandEvents
      >[0]['perPotAwards'],
    });
    return {
      /* A LIGHTNING HAND NAMES ITS BUILD (2026-11-21). hand_history.engine_build
         (20261118073245) was stamped only by logHandHistory, which a Lightning
         row never passes through, so every Lightning hand stored NULL (25,725
         of 25,725 in the 20 hours after the 2026-11-20 19:12 UTC cutover,
         against 0 unstamped physical hands) and could not be split by the
         build that played it. Same helper, same rule as a physical hand; it
         rides fn_lightning_settle_hand's row into fn_ca_commit_hand_settlement
         unchanged. Built once per hand, so every settle retry is identical. */
      ...handRowEngineBuild(),
      horse_exploit_dealt_count: participants.length,
      public_memory_domain: publicMemoryDomainFromRules(
        'lightning',
        this.hc?.getBlindSnapshot().ante,
        this.hc?.getBlindSnapshot().bigBlindAnte
      ),
      table_id: this.hostTableId,
      tournament_id: null,
      hand_number: this.handNumber,
      game_variant: rules.game_variant,
      small_blind: Number(rules.small_blind),
      big_blind: Number(rules.big_blind),
      pot_size: state.pot,
      rake_amount: rake,
      cash_rake_policy: this.hc?.getRakeConfigSnapshot(),
      bbj_amount: bbj,
      community_cards: this.boards[0],
      community_cards2: null,
      community_cards3: null,
      bomb_pot: null,
      rit_boards: null,
      started_at: new Date(this.startedAtMs).toISOString(),
      ended_at: new Date(this.now()).toISOString(),
      winners: this.winners.map((w) => ({
        userId: w.userId,
        amount: w.amount,
        potIndex: w.potIndex ?? 0,
        ...(w.hand ? { hand: { name: w.hand.name, ranking: w.hand.ranking } } : {}),
      })),
      winners_by_board: null,
      pots,
      // Never a hole card here: the record keeps names and stacks only. At an
      // anonymous pool the stored name is the seat name the felt showed and
      // the roster carries the hand's anonymous stamp (anonymousHandRoster).
      players: anonymousHandRoster(
        state.players.map((p) => ({
          userId: p.user_id,
          username: this.participants.get(p.user_id)?.username ?? '',
          seat: p.seat,
          stack: p.stack,
          cards: [] as string[],
        })),
        rules.is_anonymous === true
      ),
      actions: this.actions,
      hole_cards: Object.keys(holeCardsByUser).length > 0 ? holeCardsByUser : null,
      board: this.boards[0].length ? this.boards[0] : null,
      button_seat: btn?.seat ?? null,
      showdown: this.showdown.length
        ? this.showdown.map((r) => ({
            user_id: r.userId,
            seat: r.seat ?? -1,
            reveal_order: r.revealOrder ?? 0,
            mucked: this.isMucked(r.userId),
            hand_name: this.isMucked(r.userId) ? undefined : r.handName,
            hand_description: this.isMucked(r.userId) ? undefined : r.handDescription,
          }))
        : null,
      daily_mission_events: dailyMissionEvents.length > 0 ? dailyMissionEvents : null,
      // Weighted contributed rake: the uncalled amounts returned, by player.
      returned_uncalled: Object.fromEntries(
        state.players
          .filter((p) => (p.returnedUncalled ?? 0) > 0)
          .map((p) => [p.user_id, cents(p.returnedUncalled ?? 0)])
      ),
      has_human: this.hasHumanParticipant(),
    };
  }

  /** One definition of "a human is dealt in": the persisted has_human flag and the style learner read the same value. */
  private hasHumanParticipant(): boolean {
    return [...this.participants.values()].some((p) => !p.isHorse);
  }

  /** LightningHandFacts: the accepted-hand stats payload, keyed by this hand's id. */
  private async statsFactsFor(
    state: GameState,
    rake: number,
    bbj: number,
    handRow: Record<string, unknown>
  ) {
    const participants = [...this.participants.values()];
    return buildLightningStatsFacts(
      {
        handId: this.handId,
        hostTableId: this.hostTableId,
        rules: (this.rules ?? {}) as Record<string, unknown>,
        handNumber: this.handNumber,
        playedAtIso: String(handRow.ended_at ?? new Date(this.now()).toISOString()),
        buttonSeat: participants.find((p) => p.position === 'btn')?.seat ?? null,
        rake,
        bbj,
        dailyRollups:
          process.env.HORSE_NET_ROLLUP_ENABLED !== 'false' &&
          process.env.HORSE_PLAY_ROLLUP_ENABLED !== 'false' &&
          (await horseDailyRollupContract()),
        horseHoleCardsAccepted: await horseHoleCardsBasisContract(),
        board: this.boards[0] ?? [],
        holeCards: this.holeCards,
        players: state.players,
        stacksBefore: new Map(participants.map((p) => [p.playerId, p.stackBefore])),
        allInRunoutWitness: this.hc?.getAllInRunoutWitness() ?? null,
        allInEquity: this.runoutEquityHand === this.handNumber ? this.runoutEquity : null,
        winners: this.winners,
        actions: this.actions,
        participants,
      },
      this.deps.statsFacts ?? writeHandFacts,
      (err, where) => reportError(err, where)
    );
  }

  /** LightningBankTheWin: a horse books its win between pool hands. Never throws. */
  private noteForBankTheWin(results: ReadonlyArray<LightningSettleResult>): void {
    try {
      const bb = Number(this.rules?.big_blind) || 0;
      const max = Number((this.rules as Record<string, unknown> | null)?.max_buy_in);
      noteLightningHandForBankTheWin({
        clusterId: this.clusterId,
        maxBuyIn: Number.isFinite(max) && max > 0 ? max : bb * 200,
        // HorseCashStackCeiling (horse.cashStackCeilingBB, 0 = off): PLO4/PLO5 cash pools only, else null.
        stackCeiling: horseCashStackCeilingChips({
          ceilingBB: horseCashStackCeilingBBFrom(this.runtimeSettings),
          variant: this.rules?.game_variant,
          bigBlind: bb,
          maxBuyIn: max,
        }),
        participants: [...this.participants.values()],
        stacksAfter: new Map(results.map((r) => [r.playerId, Number(r.stackAfter)])),
      });
    } catch (err) {
      reportError(err, 'LightningHandHost.bank_the_win');
    }
  }

  /** The pool's floor and this Horse's last hands this sitting (its window), or null in an unfloored pool. */
  private horseVpipFloorFor(userId: string) {
    try {
      const ledger = this.deps.horseVpipLedger ?? lightningHorseVpipLedger;
      const sitting = this.participants.get(userId)?.poolSessionId;
      return lightningHorseVpipFloorInput(this.rules, (hands) => ledger.readWindow(sitting, hands));
    } catch {
      return null;
    }
  }

  /** These players' hand is over: one dealt hand each on their sitting, once per hand number. */
  private recordVpipHand(userIds: readonly string[]): void {
    try {
      const who = userIds
        .map((id) => this.participants.get(id))
        .filter((p): p is NonNullable<typeof p> => !!p);
      (this.deps.horseVpipLedger ?? lightningHorseVpipLedger).record(
        who,
        this.actions as ReadonlyArray<Record<string, unknown>>,
        this.handNumber
      );
    } catch {
      /* the count never affects the hand */
    }
  }

  /** LightningHorseResults: the settled hand's exact horse nets, play and reviews. */
  private recordForHorseScoreboard(
    state: GameState,
    results: LightningSettleResult[],
    rake: number,
    bbj: number,
    handHistoryId: string,
    rollupsInAcceptedFacts = false,
    playedAtMs = this.now()
  ) {
    const participants = [...this.participants.values()];
    // The settled hand counts once for every player dealt in; a folder was counted at its fold.
    this.recordVpipHand(participants.map((p) => p.playerId));
    void recordLightningHorseResults(
      {
        handHistoryId,
        hostTableId: this.hostTableId,
        rules: this.rules ?? {},
        playedAtMs,
        rollupsInAcceptedFacts,
        potSize: state.pot,
        board: this.boards[0],
        holeCards: this.holeCards,
        results,
        winners: this.winners,
        actions: this.actions,
        participants,
        rake,
        bbj,
        buttonSeat: participants.find((p) => p.position === 'btn')?.seat ?? null,
      },
      this.deps.recordHorseResults,
      this.deps.horseObservation?.report ?? reportError
    );
  }

  /** omahaBetReadIsPerOpponent's learner: the holdings revealed at showdown (not mucked; the same ones the hand row
   *  stores as hole_cards) and the board, or nothing when none was revealed. */
  private betReadReveal(): {
    betReadShown?: Record<string, Array<{ rank: string; suit: string }>>;
    betReadBoard?: string[];
  } {
    const shown: Record<string, Array<{ rank: string; suit: string }>> = {};
    for (const sd of this.showdown)
      if (!this.isMucked(sd.userId) && sd.holeCards?.length) shown[sd.userId] = sd.holeCards;
    const board = this.boards[0] ?? [];
    return Object.keys(shown).length > 0 && board.length > 0
      ? { betReadShown: shown, betReadBoard: [...board] }
      : {};
  }

  /** LightningHorseObservation: teach the live horse lane this committed hand. */
  private observeForHorses(
    state: GameState,
    leaseGeneration: string | null,
    handHistoryId: string,
    results?: LightningSettleResult[],
    acceptedActions: ReadonlyArray<Record<string, unknown>> = this.actions
  ) {
    const rules = this.rules!;
    const lane = this.deps.horseLane ?? getLiveHorseDecisionWorker;
    const custom = this.deps.horseObservation ?? {};
    void observeLightningHand(
      {
        hostTableId: this.hostTableId,
        handNumber: this.handNumber,
        leaseGeneration,
        handHistoryId,
        publicMemoryDomain: publicMemoryDomainFromRules(
          'lightning',
          this.hc?.getBlindSnapshot().ante,
          this.hc?.getBlindSnapshot().bigBlindAnte
        ),
        variant: String(rules.game_variant || 'nlh'),
        bigBlind: Number(rules.big_blind) || 2,
        dealtCount: state.players.length,
        hasHuman: this.hasHumanParticipant(),
        actions: acceptedActions,
        showdown: this.showdown,
        ...this.betReadReveal(),
        ...(results ? { results } : {}),
      },
      {
        lane,
        schema: custom.schema ?? horseOpponentMemorySchema,
        readProfiles: custom.readProfiles ?? readHorseOpponentProfiles,
        report: custom.report ?? reportError,
      }
    );
  }

  private async settle(state: GameState, rake: number, bbj: number): Promise<void> {
    const results = this.buildResults(state, rake, bbj);
    if (!results) {
      this.state = 'dealing'; // let abandon() run: no settlement was attempted
      return void (await this.abandon('conservation_check_failed'));
    }
    const requestId = lightningRequestId(this.handId, 'settle');
    const handRow = this.handRow(state, rake, bbj);
    const observedHands = this.deps.observedHands?.(this, this.handNumber);
    if (observedHands?.length) handRow._observed_hands = observedHands;
    // A LIGHTNING HAND IS A HAND IN THE STATS (2026-10-24): the physical
    // hand's private per-hand facts, built once so every retry sends the same
    // request. Without them the hand settles exactly as before.
    const statsFacts = await this.statsFactsFor(state, rake, bbj, handRow);
    if (statsFacts) handRow._accepted_post_commit_facts = { stats_facts: statsFacts };
    // The sole accepted producer stamps original formation-session lineage
    // before persistence. Supplied identities and later receipt UUIDs cannot
    // retroactively manufacture the identity of an old/no-facts hand.
    handRow.actions = this.actions.map((action, ordinal) => {
      const { observationIdentity: _supplied, ...record } = action;
      return action.publicNode
        ? {
            ...record,
            observationIdentity: bindLightningHorseObservationIdentity(action as never, ordinal, {
              handId: statsFacts ? this.handId : undefined,
              tableId: this.hostTableId,
              poolSessionId:
                typeof action.userId === 'string'
                  ? this.participants.get(action.userId)?.poolSessionId
                  : undefined,
            }),
          }
        : record;
    });
    for (let attempt = 1; attempt <= SETTLE_ATTEMPTS; attempt++) {
      const lease = this.deps.leaseFor(this.hostTableId);
      if (!lease) {
        this.state = 'dealing';
        return void (await this.abandon('host_lease_lost_before_settlement'));
      }
      const out = await this.deps.backend.settle({
        handId: this.handId,
        requestId,
        hostTableId: this.hostTableId,
        leaseInstance: lease.instance,
        leaseGeneration: lease.generation,
        results,
        rake,
        bbj,
        handRow,
      });
      if (out.ok) {
        this.state = 'complete';
        const publicFrame = publicHandStatsFrame({
          tableId: '',
          handNumber: this.handNumber,
          handId: out.value.handHistoryId,
          facts: statsFacts?.facts,
          timestamp: this.now(),
          actions: handRow.actions as ReadonlyArray<Record<string, unknown>>,
          bigBlind: Number(this.rules?.big_blind) || 2,
        });
        if (publicFrame) {
          this.emitAll(publicFrame);
          // A player who folded early still receives the original hand's
          // committed public result, even if their room has advanced already.
          for (const participant of this.participants.values())
            if (!this.watching.has(participant.playerId))
              this.deps.hub.emitEvent(participant.poolSessionId, {
                ...publicFrame,
                table_id: participant.poolSessionId,
              });
        }
        // EVERY LIGHTNING HAND TEACHES THE HORSES (2026-10-24): the physical
        // path's observeCompletedHand, sent the moment the money is committed
        // and before anyone is released, so the next hand any of these players
        // is matched into is read with this one already in it. Not awaited:
        // it can never hold or endanger the settled hand.
        // The immutable first acceptance, including after a lost ACK/replay.
        // Old receipts still teach ordinary learning under explicit unknown
        // capture identity; the latest table lease is never historical proof.
        const originalGeneration = out.value.acceptedLeaseGeneration ?? null;
        if (originalGeneration === null || !statsFacts || out.value.handHistoryId !== this.handId)
          reportError(
            new Error('Lightning original journal identity unavailable'),
            'lightning.horseObservation.identity'
          );
        this.observeForHorses(
          state,
          originalGeneration,
          out.value.handHistoryId,
          results,
          handRow.actions as ReadonlyArray<Record<string, unknown>>
        );
        // PER-HAND OPTION RECEIPTS (2026-11-25): one row per receipt for a committed hand a person was dealt
        // into, as the table engine's hand save does. Not awaited: it can never hold the settled hand.
        const optionReceipts = handOptionReceiptCounts(this.optionReceipts);
        if (handWritesOptionReceipts(this.hasHumanParticipant(), optionReceipts))
          void writeHorseHandReceipts(out.value.handHistoryId, optionReceipts);
        // BANK THE WIN ON LIGHTNING (owner 2026-11-10): the committed pool
        // hand feeds the same 4-6x / one orbit / before the big blind rule
        // the Classic settlement applies (LightningBankTheWin).
        this.noteForBankTheWin(results);
        // A LIGHTNING HAND IS ON THE HORSE SCOREBOARD (2026-10-24): the
        // physical path's recordHorseHandReviews, filed under lightning_<bb>bb.
        this.recordForHorseScoreboard(
          state,
          results,
          rake,
          bbj,
          out.value.handHistoryId,
          Boolean(statsFacts?.horse_rollups) && out.value.handHistoryId === this.handId,
          Date.parse(String(handRow.ended_at))
        );
        // THE RECEIPT GOES OUT AT THE COMMIT (2026-10-26). This is the committed
        // hand's receipt, to every participant's room, including a player
        // freed by an earlier fold (gameplay frames still go only to watching
        // rooms). It names the hand_history row, which exists from the commit
        // on. It is also a person's input-device moment: their client sends its
        // seat Auto Top Up on it (useLightningAutoTopUp), exactly as the engine
        // sends a horse's below. So it goes out BEFORE the boundary is reported
        // and before anyone is released, and a person's top-up request is in
        // flight beside a horse's before either can be matched again
        // (CLAUDE.md 10.5: timing is part of the treatment).
        const savedAt = this.now();
        for (const participant of this.participants.values())
          this.deps.hub.emitEvent(participant.poolSessionId, {
            type: 'hand_history_saved',
            table_id: participant.poolSessionId,
            hand_number: this.handNumber,
            hand_id: out.value.handHistoryId,
            lightning_hand_id: this.handId,
            pool_session_id: participant.poolSessionId,
            player_id: participant.playerId,
            timestamp: savedAt,
          });
        // Public physical observers watched this same completed deal. Their
        // transport receipt is bound to its archive id, never a player's room.
        this.deps.onPublicEvent?.(this, {
          type: 'hand_history_saved',
          table_id: this.hostTableId,
          hand_number: this.handNumber,
          hand_id: out.value.handHistoryId,
          timestamp: savedAt,
        });
        // LIGHTNING PHASE 10: the settled boundary, before anyone is released:
        // every auto-rebuy and horse top-up ask of this boundary has been
        // answered before its players can be matched again (the database
        // refuses a rebuy IN_HAND, and one attempt is all a boundary gets).
        await this.reportSettledBoundary(results);
        // LIGHTNING POOL VPIP FLOOR JUDGE: committed hands only, humans and
        // Horses alike, warn before boot, between-hands eviction before
        // releasing players back to the matcher.
        const vpipEvicted = await this.evaluatePoolVpipFloor();
        // SETTLED IS FREE (2026-10-26). The commit released this hand's pool
        // reservations, so the players it frees are freed HERE - their banks
        // handed back first, so a hand they are dealt next reads what this one
        // left - and the Cluster is woken now, not after the post-commit drain
        // (which may retry for up to POST_COMMIT_BUDGET_MS). The drain resolves
        // the host table's pending add-ons and records the hand's BBJ
        // contributions; neither is a condition of matching (a Lightning top-up
        // is its own intent, applied by the settlement's own trigger).
        this.releaseAtHandEnd(vpipEvicted);
        try {
          this.deps.onSettled?.(this);
        } catch (err) {
          this.logger.error(`[LightningHost:${this.instanceId}] settled wake failed`, err);
        }
        await this.drainPostCommit(out.value.handHistoryId);
        this.metrics.recordHand('settled');
        // Captured before finish() clears who is watching: the jackpot is
        // every participant's, folded or not (the table share is the dealt-in).
        const jackpotHand = this.jackpotHand(state);
        this.finish('hand_end');
        await settleLightningJackpot(jackpotHand, {
          emit: (room, payload) => this.deps.hub.emitEvent(room, payload),
          logger: this.logger,
          now: this.now,
          ...(this.deps.jackpot ?? {}),
        });
        return;
      }
      if (out.reason === 'cluster_frozen') {
        // The Cluster was ALREADY frozen (by another hand's settlement): this
        // one moved nothing. Void the instance, and make sure the worker stops.
        this.state = 'dealing';
        await this.abandon('cluster_frozen');
        this.deps.onClusterFrozen?.(this.clusterId);
        return;
      }
      if (out.frozen) {
        // A conservation disagreement: the database FROZE the Cluster. Terminal:
        // never retried, never abandoned; the worker for the Cluster stops.
        this.state = 'frozen';
        this.metrics.recordHand('frozen');
        this.logger.error(
          `[LightningHost:${this.instanceId}] settlement froze the Cluster (${out.reason}); stopping its worker`
        );
        this.deps.onClusterFrozen?.(this.clusterId);
        this.finish('hand_end');
        return;
      }
      if (!out.transport) {
        // A definite refusal moved nothing: void the instance.
        this.state = 'dealing';
        return void (await this.abandon(`settlement_refused:${out.reason}`));
      }
      if (attempt < SETTLE_ATTEMPTS) await this.sleep(250 * attempt);
    }
    // UNKNOWN: it may have committed. Never abandon and never settle again
    // under another id; the reaper voids the instance only if it did not.
    this.state = 'settlement_unknown';
    this.metrics.recordHand('settlement_unknown');
    this.logger.error(
      `[LightningHost:${this.instanceId}] settlement outcome unknown; left to the reaper`
    );
    this.finish('hand_end');
  }

  /**
   * The bounded post-commit drain (LightningPostCommitStall says why).
   *
   * Applied: done. A DEFINITE refusal (a closed list: the envelope is missing
   * or refused its own payload) is alerted at once for this hand. Anything
   * else is QUEUED (behind the table's oldest open envelope, which the chain
   * helper owns, or behind an overloaded database): retried with backoff while
   * the host lease is held, up to the budget, then for a short handover once
   * it is not. A budget spent while queued reports to the table's stall
   * episode; only the hand that opens the episode files the alert. The outbox
   * row stays authoritative and the projection worker finishes it.
   */
  private async drainPostCommit(handHistoryId: string): Promise<boolean> {
    const started = this.now();
    const budget = this.deps.postCommitBudgetMs ?? POST_COMMIT_BUDGET_MS;
    const stalls = this.deps.postCommitStalls ?? processPostCommitStallEpisodes;
    let handoverEnds: number | null = null;
    let attempt = 0;
    let lastReason = 'unknown';
    let lastError: unknown = null;
    let oldest: LightningOldestPendingPostCommit | null = null;
    let wasQueued = false;
    let limit = started + budget;
    for (;;) {
      attempt++;
      let failure: string | null = null;
      try {
        const out = await this.deps.backend.postCommit(handHistoryId, {
          // The single-flight chain walk never holds this hand past its budget,
          // and stops when this host is no longer the table's holder.
          waitAtMostMs: Math.max(0, limit - this.now()),
          shouldContinue: () => Boolean(this.deps.leaseFor(this.hostTableId)),
        });
        const kind = classifyPostCommitAnswer(out);
        if (kind === 'applied') {
          stalls.applied(this.hostTableId, wasQueued);
          return true;
        }
        lastReason = out?.reason ?? 'unknown';
        lastError = new Error(`post-commit obligations refused (${lastReason})`);
        if (out?.oldest) oldest = out.oldest;
        if (kind === 'failed') failure = lastReason;
      } catch (err) {
        lastError = err;
        lastReason = describeError(err);
        if (classifyPostCommitError(lastReason) === 'failed') failure = lastReason;
      }
      if (failure !== null) {
        this.filePostCommitAlert(handHistoryId, attempt, lastError, {
          kind: 'refused',
          reason: failure,
        });
        return false;
      }
      wasQueued = true;
      if (attempt === 1 || attempt % 10 === 0)
        this.logger.warn(
          `[LightningHost:${this.instanceId}] post-commit obligations queued (attempt ${attempt}): ${lastReason}`
        );
      const now = this.now();
      if (!this.deps.leaseFor(this.hostTableId) && handoverEnds === null)
        handoverEnds = now + POST_COMMIT_HANDOVER_MS;
      limit = Math.min(started + budget, handoverEnds ?? Infinity);
      if (now >= limit) break;
      const backoffMs = Math.min(150 * 2 ** Math.min(attempt - 1, 5), 5_000);
      await this.sleep(Math.min(backoffMs, Math.max(0, limit - now)));
    }
    // Queued past the budget. Name the table's oldest open hand, read fresh
    // when the backend can (an envelope older than 20261118073646 does not
    // name it); unknown means this hand.
    try {
      const fresh = await this.deps.backend.oldestPendingPostCommit?.(this.hostTableId);
      if (fresh) oldest = fresh;
    } catch {
      /* the last answer's oldest (or this hand) still names it */
    }
    const oldestHandId = oldest?.handId ?? handHistoryId;
    const ageMs = oldestPendingAgeMs(oldest, this.now());
    const { opened, episode } = stalls.stalled(this.hostTableId, oldestHandId, ageMs, this.now());
    if (!opened) {
      this.logger.warn(
        `[LightningHost:${this.instanceId}] post-commit still queued behind ${oldestHandId} after ${attempt} attempt(s); ` +
          `the table's stall is already alerted (${episode.stalledHands} stalled hand(s) since ${episode.firstOldestHandId})`
      );
      return false;
    }
    this.filePostCommitAlert(handHistoryId, attempt, lastError, {
      kind: 'stalled',
      reason: lastReason,
      oldest: oldest ?? null,
      oldestHandId,
      episode,
    });
    return false;
  }

  private filePostCommitAlert(
    handHistoryId: string,
    attempts: number,
    lastError: unknown,
    why:
      | { kind: 'refused'; reason: string }
      | {
          kind: 'stalled';
          reason: string;
          oldest: LightningOldestPendingPostCommit | null;
          oldestHandId: string;
          episode: PostCommitStallEpisode;
        }
  ): void {
    const ageMs = why.kind === 'stalled' ? oldestPendingAgeMs(why.oldest, this.now()) : null;
    const message =
      why.kind === 'stalled'
        ? `Lightning host table ${this.hostTableId} is stalled behind post-commit envelope ${why.oldestHandId}` +
          (ageMs !== null ? ` (open ${Math.round(ageMs / 1000)} s)` : '') +
          `; hand #${this.handNumber} waited ${attempts} attempt(s). One alert per table stall episode; ` +
          'the outbox row remains authoritative and the projection worker is its successor'
        : `Lightning hand ${this.hostTableId}#${this.handNumber} committed, but its post-commit envelope was refused (${why.reason}); the outbox row remains authoritative and the projection worker is its successor`;
    void raiseFinancialAlert(
      'critical',
      'LightningHandHost.post_commit_obligations_pending',
      message,
      {
        table_id: this.hostTableId,
        hand_number: this.handNumber,
        hand_id: handHistoryId,
        lightning_hand_id: this.handId,
        attempts,
        error: describeError(lastError),
        outcome: why.kind,
        last_reason: why.reason,
        ...(why.kind === 'stalled'
          ? {
              episode_key: `${this.hostTableId}:${why.episode.firstOldestHandId}`,
              first_seen_oldest_hand_id: why.episode.firstOldestHandId,
              oldest_pending_hand_id: why.oldestHandId,
              oldest_pending_hand_number: why.oldest?.handNumber ?? null,
              oldest_pending_committed_at: why.oldest?.committedAt ?? null,
              oldest_pending_age_ms: ageMs,
              stalled_hands: why.episode.stalledHands,
              oldest_pending_max_age_ms: why.episode.maxOldestAgeMs,
            }
          : {}),
      }
    ).catch((alertError) =>
      this.logger.error(
        `[LightningHost:${this.instanceId}] post-commit alert not filed`,
        alertError
      )
    );
  }

  /**
   * LIGHTNING PHASE 10: tell the auto-rebuy executor which players this
   * settled boundary releases, with the stack settlement left them. Players
   * a 'fast' or 'normal' fold already freed are not this boundary's: their
   * next boundary is whichever hand they are in next. Never throws; a rebuy
   * that cannot be asked must not disturb a settlement that committed.
   */
  private async reportSettledBoundary(results: LightningSettleResult[]): Promise<void> {
    if (!this.deps.onHandSettled || !this.rules) return;
    const players = results
      .filter((r) => r.foldType !== 'fast' && r.foldType !== 'normal')
      .map((r) => ({ playerId: r.playerId, stackAfter: r.stackAfter }));
    const horsePlayers = [...this.participants.values()]
      .filter((p) => p.isHorse)
      .map((p) => ({ playerId: p.playerId }));
    if (players.length === 0 && horsePlayers.length === 0) return;
    try {
      await this.deps.onHandSettled({
        handId: this.handId,
        bigBlind: Number(this.rules.big_blind) || 0,
        smallBlind: Number(this.rules.small_blind) || 0,
        players,
        horsePlayers,
      });
    } catch (err) {
      this.logger.error(`[LightningHost:${this.instanceId}] settled boundary report failed`, err);
    }
  }

  /** What the jackpot check reads: the settled hand's facts, every participant's room. */
  private jackpotHand(state: GameState) {
    const rules = this.rules!;
    return {
      hostTableId: this.hostTableId,
      clubId: (rules.club_id as string | null | undefined) ?? null,
      asset: (rules.arena?.asset as string | undefined) ?? null,
      bbjPercent: rules.bbj_percent as number | null | undefined,
      handNumber: this.handNumber,
      variant: String(rules.game_variant || 'nlh'),
      smallBlind: Number(rules.small_blind),
      bigBlind: Number(rules.big_blind),
      showdown: this.showdown,
      winnerIds: this.winners.map((w) => w.userId),
      potSize: state.pot,
      dealtInPlayerIds: state.players.map((p) => p.user_id),
      board: [...this.boards[0]],
      rooms: [...this.participants.values()].map(
        (p) => [p.playerId, p.poolSessionId] as [string, string]
      ),
      stacks: state.players.map((p) => ({ userId: p.user_id, stack: p.stack })),
    };
  }

  private async keepalive(): Promise<void> {
    if (this.state !== 'dealing') return;
    if (!this.deps.leaseFor(this.hostTableId)) return void (await this.abandon('host_lease_lost'));
    const out = await this.deps.backend.keepalive(
      this.instanceId,
      this.deps.keepaliveIntervalMs * 3,
      new Date(this.now())
    );
    if (!out.ok && !out.transport && this.state === 'dealing')
      await this.abandon(`keepalive_refused:${out.reason}`);
  }

  private async abandon(reason: string): Promise<void> {
    if (this.isTerminal() || this.state === 'settling') return;
    this.state = 'abandoned';
    this.clearTurn();
    this.abortHorseLooks();
    this.metrics.recordHand('abandoned');
    this.logger.warn(`[LightningHost:${this.instanceId}] abandoned: ${reason}`);
    try {
      await this.withRetry(async () => {
        const out = await this.deps.backend.abandon(this.instanceId, reason, new Date(this.now()));
        if (!out.ok && out.transport) throw new Error(out.reason);
        return out;
      });
    } catch (err) {
      this.logger.error(
        `[LightningHost:${this.instanceId}] abandon not recorded; the reaper will void it`,
        err
      );
    }
    this.publishIdle();
    this.finish('hand_end');
  }

  private finish(_why: 'hand_end'): void {
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    this.keepaliveTimer = null;
    this.clearTurn();
    for (const pending of this.pendingFolds.values()) pending.onAbandoned?.();
    this.pendingFolds.clear();
    for (const p of this.participants.values()) {
      this.recordBank(p.playerId);
      this.timer.cancelTimer(this.timerKey, p.playerId);
    }
    // Everyone not already freed (by a fold, or at the committed settlement)
    // is free now: the instance ended.
    this.releaseAtHandEnd();
    this.timeBank.dispose(this.timerKey);
    this.disconnect.dispose(this.timerKey);
    for (const p of this.participants.values()) {
      const armed = this.preActions.getPreAction(this.timerKey, p.playerId)?.action;
      if (armed) this.notePreAction(p.playerId, 'cleared', armed, 'hand_end');
    }
    this.preActions.dispose(this.timerKey);
    this.watching.clear();
    this.telemetry.handEnded(this.clusterId, this.handId, this.now());
    this.resolveFinished();
    this.deps.onFinished?.(this);
  }

  /**
   * LIGHTNING POOL VPIP FLOOR JUDGE: evaluate every committed hand participant
   * (humans and Horses identically) against the rolling VPIP floor at the
   * settled hand boundary, before players are handed back to the matcher.
   * Never throws and never disturbs a committed settlement.
   */
  private async evaluatePoolVpipFloor(): Promise<Set<string>> {
    const evicted = new Set<string>();
    if (this.deps.vpipJudge === null) return evicted;
    try {
      const policy = resolveLightningPoolVpipPolicy(this.rules);
      if (!policy) return evicted;
      const judge = this.deps.vpipJudge ?? lightningPoolVpipJudge;
      const actions = this.actions as ReadonlyArray<Record<string, unknown>>;
      const evictTasks: Promise<void>[] = [];
      for (const participant of this.participants.values()) {
        const { hadOpportunity, entered } = classifyLightningPreflopParticipation(
          participant.playerId,
          actions
        );
        const evaluation = judge.recordHand({
          clusterId: this.clusterId,
          poolSessionId: participant.poolSessionId,
          playerId: participant.playerId,
          handNumber: this.handNumber,
          hadOpportunity,
          entered,
          policy,
        });
        if (evaluation.verdict === 'warn') {
          this.deps.hub.emitEvent(participant.poolSessionId, {
            type: 'lightning_vpip_warning',
            table_id: participant.poolSessionId,
            cluster_id: this.clusterId,
            pool_session_id: participant.poolSessionId,
            player_id: participant.playerId,
            hand_number: this.handNumber,
            vpip: evaluation.vpipPct,
            required: evaluation.requiredPct,
            hands: evaluation.hands,
            window_hands: evaluation.windowHands,
            grace_hands: evaluation.graceHands,
            grace_remaining: evaluation.graceRemaining,
            warning_opened: evaluation.warningOpened,
            timestamp: this.now(),
          });
        } else if (evaluation.verdict === 'recovered') {
          this.deps.hub.emitEvent(participant.poolSessionId, {
            type: 'lightning_vpip_recovered',
            table_id: participant.poolSessionId,
            cluster_id: this.clusterId,
            pool_session_id: participant.poolSessionId,
            player_id: participant.playerId,
            hand_number: this.handNumber,
            vpip: evaluation.vpipPct,
            required: evaluation.requiredPct,
            hands: evaluation.hands,
            window_hands: evaluation.windowHands,
            timestamp: this.now(),
          });
        } else if (evaluation.verdict === 'evict') {
          evictTasks.push(
            judge
              .requestEviction({
                clusterId: this.clusterId,
                hostTableId: this.hostTableId,
                poolSessionId: participant.poolSessionId,
                playerId: participant.playerId,
                vpip: evaluation.vpipPct ?? 0,
                required: evaluation.requiredPct,
                hands: evaluation.hands,
                windowHands: evaluation.windowHands,
                graceHands: evaluation.graceHands,
              })
              .then((outcome) => {
                if (outcome === 'evicted' || outcome === 'not_seated') {
                  evicted.add(participant.playerId);
                }
              })
          );
        }
      }
      if (evictTasks.length > 0) await Promise.allSettled(evictTasks);
    } catch (err) {
      reportError(err, 'LightningHandHost.vpip_floor_judge');
    }
    return evicted;
  }

  /**
   * The players this hand still holds are free (once per hand): their banks
   * go back to the ledger, then each is released to the matcher, exactly as
   * the instance's end has always released them. A player a fold already
   * freed is not released twice. Called at the committed settlement and again
   * (a no-op by then) from finish().
   */
  private releaseAtHandEnd(skipUsers?: ReadonlySet<string>): void {
    if (this.handEndReleased) return;
    this.handEndReleased = true;
    for (const p of this.participants.values()) this.recordBank(p.playerId);
    for (const p of this.participants.values()) {
      if (skipUsers?.has(p.playerId)) continue;
      const type = this.foldTypes.get(p.playerId);
      if (type === 'fast' || type === 'normal') continue;
      this.metrics.noteIdle(
        p.playerId,
        this.now(),
        type === 'fold_watch' ? 'fold_watch' : 'hand_end',
        this.clusterId,
        type === 'fold_watch' ? this.foldRequestedAt.get(p.playerId) : null
      );
      this.deps.onPlayerReleased?.(p.playerId, 'hand_end');
    }
  }
  private handEndReleased = false;

  /** This hand is done with the player's bank: hand it back to the ledger, once. */
  private recordBank(playerId: string): void {
    if (!this.hc || this.bankRecorded.has(playerId)) return;
    this.bankRecorded.add(playerId);
    const remaining = this.timeBank.getRemainingSeconds(this.timerKey, playerId);
    const uses = this.timeBank.getUsesRemaining(this.timerKey, playerId);
    void this.deps.timeBanks
      .record(playerId, remaining, uses, this.handId)
      .catch((err) =>
        this.logger.error(`[LightningHost:${this.instanceId}] time bank not recorded`, err)
      );
  }

  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    let last: unknown;
    for (let attempt = 1; attempt <= RPC_RETRY_ATTEMPTS; attempt++) {
      try {
        return await fn();
      } catch (err) {
        last = err;
        if (attempt < RPC_RETRY_ATTEMPTS) await this.sleep(150 * attempt);
      }
    }
    throw last;
  }

  /** For the law test and diagnostics: what the hand would settle right now. */
  peekState(): GameState | null {
    return this.hc?.getState() ?? null;
  }

  get stageName(): HandStage | null {
    return this.hc?.getState().stage ?? null;
  }
}
