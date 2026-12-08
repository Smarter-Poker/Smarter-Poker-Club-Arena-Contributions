import { publicMemoryDomainFromRules } from '../engine/HorsePublicMemoryDomain.js';
/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  A HORSE DECIDES A LIGHTNING TURN IN THE SAME LANE AS AT A TABLE (2026-10-01)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * CLAUDE.md 10.5: a horse is a player, and "is it identical" is the test.
 * Phase 6 first decided a Lightning horse's turn with a fixed synchronous
 * `HorseLogic.decide(me, gs, 'balanced', {}, {mind: false})` on the main
 * loop: every horse played the same style, without its mods or its mind, and
 * the CPU-heavy brain ran inside the event loop the physical engine moved it
 * out of on 2026-09-08.
 *
 * This builds the decision snapshot the physical engine builds
 * (ServerTableEngineTurns.scheduleHorseAction) - the hero's own cards only,
 * every other seat public, the controller's chip rules, legal menu, live pots
 * and contestable pot, the variant rules, the horse's OWN style and mods from
 * its horse_profile - and asks the one process-wide live horse decision lane
 * (`getLiveHorseDecisionWorker().decideFast`) under the same deadline rule
 * (the turn clock less the engine's margin). A failed job gets the physical
 * engine's liveness answer (check, or fold facing a bet) and nothing else:
 * there is deliberately no synchronous brain fallback, here as there.
 *
 * The think time is mapped exactly as the physical engine maps it, including
 * the time-bank burn for a "tank" decision when the horse's bank is usable.
 */
import {
  opponentHudSnapshotField,
  opponentRecordSnapshotField,
} from '../services/OpponentHudStore.js';
import { horseOptionsOn, recordHorseError } from '../services/HorseErrorLog.js';
import { HorseLogic, type HorseGameStateV2 } from '../engine/HorseLogic.js';
import { riverNutsRaise } from '../engine/HorseRiverNuts.js';
import { omahaValueSizeBandHolds } from '../engine/HorseOmahaValueSizeBand.js';
import { omahaFallbackPricedCall } from '../engine/HorseOmahaFacingBetEquity.js';
import {
  noteFire,
  noteHorseLegalizerDegraded,
  noteHorseTelemetryOpportunity,
} from '../engine/BrainTelemetry.js';
import * as EngineMetrics from '../observability/engineInstruments.js';
import { horseDecisionFallbackReason } from '../engine/horseDecision/fallbackReason.js';
import { resolveHorseHybridProfile } from '../engine/HorseHybridProfile.js';
import { horseVariantRulesFor } from '../engine/VariantRules.js';
import {
  captureHorseHandJournalContext,
  type HorseHandJournalCoordinate,
} from '../engine/HorseDecisionHandBinding.js';
import {
  buildHorseDecisionKey,
  getLiveHorseDecisionWorker,
  type FastHorseDecisionResult,
  type LiveHorseDecisionLane,
  type LiveHorseDecisionSnapshot,
} from '../engine/horseDecision/index.js';
import { horseDecisionDeadlineMs } from '../engine/horseDecision/decisionDeadline.js';
import type { HandController } from '../engine/HandController.js';
import type { ActionType, HorseDecision, SeatPlayer } from '../types.js';
import type { LightningHorseVpipFloorInput } from './LightningHorseVpipLedger.js';
import type { LiveHorseDecideOpts } from '../engine/horseDecision/protocol.js';
import type { LightningFastFoldTuning } from '../engine/runtimeSettings/apply.js';
import {
  omahaMathCoreOwns,
  omahaMathCoreRecover,
} from '../engine/omahaMathCore/OmahaMathCoreAcceptance.js';
import {
  omahaMathCoreRecoverAdmission,
  omahaMathCoreSwitchOn,
} from '../engine/omahaMathCore/OmahaMathCoreSwitchState.js';

/**
 * The physical engine's ceiling on how far a horse's "tank" runs into its
 * bank (ServerTableEngineTurns.HORSE_MAX_BANK_BURN_MS). A test pins the two
 * equal so they cannot drift apart.
 */
export const LIGHTNING_HORSE_MAX_BANK_BURN_MS = 9000;

export interface LightningHorseTurn {
  hc: HandController;
  userId: string;
  seat: number;
  horseProfile: unknown;
  variant: string;
  bigBlind: number;
  smallBlind: number;
  ante: number;
  bigBlindAnte: boolean;
  allInOrFold: boolean;
  actionTimeSeconds: number | null | undefined;
  /** Prior accepted actions of this hand (the hand journal binding). */
  actions: readonly unknown[];
  handJournalCoordinate?: HorseHandJournalCoordinate | null;
  generation: number;
  fence: string;
  turnStartMs: number;
  now: number;
  /**
   * The early look (Dan 2026-10-24, "HORSES SHOULD FOLD RIGHT AWAY IF THEY
   * WERE ALREADY FOLDING"): the horse is not on the turn yet, and asks its
   * own policy what it does with the table exactly as it stands now, as a
   * person decides whether to press Lightning Fold. Read-only: the menu is
   * the one the seat would hold (HandController asIfToAct).
   */
  earlyLook?: boolean;
  /** PLO PRESUMPTION (2026-10-25): the participants a person plays. */
  humanUserIds?: readonly string[];
  savedProfileHumanIds?: readonly string[];
  sevenDeuceEnabled?: boolean;
  sevenDeuceBountyBB?: number;
  /**
   * A floored pool (owner 2026-11-18, "if a game requires a vpip horses must
   * always follow"): the game's floor, window and this Horse's own count
   * this sitting (LightningHorseVpipLedger). Null or absent: no floor.
   */
  vpipFloor?: LightningHorseVpipFloorInput | null;
  /** vpipFloorLimpFoldsToARaise (default OFF): this Horse's accepted limp of this hand was the pool floor's one
   *  action (remembered by the hand host from the decision's own mark). Absent or false: no field in the snapshot. */
  vpipFloorLimped?: boolean;
  /**
   * ENGINE RUNTIME SETTINGS (2026-11-19): the Horse parameters the hand pinned that differ from the compiled defaults
   * (horseDecideOptsFromRuntimeSettings). Absent at the defaults: the snapshot carries no options, as before.
   */
  horseOpts?: LiveHorseDecideOpts;
}

export interface LightningHorseDecision {
  action: string;
  amount?: number;
  /** The horse's requested think time (ms), before the table maps it. */
  thinkTime: number;
  /** The lane failed and this is the liveness answer, not a decision. */
  workerFallback: boolean;
  /** The lane's result, for committing plan effects once the wager lands. */
  fast: FastHorseDecisionResult | null;
  /** omahaValueSizeIsUnreadable (default off): the band stamp of the worker's decision, carried to the
   *  door (shapeLightningHorseAction); absent unless the option sized this wager. */
  valueSize?: HorseDecision['valueSize'];
  /** COREGUARD: the omahaMathCore receipt of a worker-failure answer the core's minimal computation priced
   *  (omahaMathCoreRecover); absent otherwise (the lane's own decision carries its receipt in `fast`). */
  omahaMathCore?: HorseDecision['omahaMathCore'];
}

/** The physical engine's snapshot of this turn, for this horse. */
export function buildLightningHorseSnapshot(turn: LightningHorseTurn): LiveHorseDecisionSnapshot {
  const hc = turn.hc;
  const state = hc.getState({ includeActionOrigins: true });
  const me = state.players.find((p) => p.seat === turn.seat);
  const auth = hc.getAuthoritativeActionState(turn.userId, { asIfToAct: turn.earlyLook === true });
  if (!me || !auth || !auth.canAct)
    throw new Error('horse seat has no authoritative decision state');
  const contestablePot = hc.getContestablePotForCall(turn.userId);
  if (contestablePot === null) throw new Error('horse seat has no contestable-pot state');
  // All-in-or-fold narrows the preflop menu, as applyAllInOrFoldActionState does.
  let legalActions: ActionType[] = [...auth.legalActions];
  let minRaiseTo = auth.minRaiseTo;
  let maxRaiseTo = auth.maxRaiseTo;
  if (turn.allInOrFold && state.stage === 'preflop') {
    const allowed = new Set<ActionType>(
      auth.toCall > 0.005 ? ['fold', 'all_in'] : ['check', 'all_in']
    );
    legalActions = legalActions.filter((a) => allowed.has(a));
    minRaiseTo = null;
    maxRaiseTo = null;
  }
  const { style, mods } = resolveHorseHybridProfile(turn.horseProfile, turn.userId, 'cash');
  const decisionPlayer: SeatPlayer = { ...me, cards: [...me.cards], knownDeadCards: [] };
  const publicPlayers: SeatPlayer[] = state.players.map((candidate) => {
    const { knownDeadCards: _private, ...pub } = candidate;
    // HIDDEN-INFORMATION FIREWALL: the hero's cards exist once, on decisionPlayer.
    return { ...pub, cards: [] };
  });
  const gameState = {
    stateSchemaVersion: 1,
    ...(turn.humanUserIds ? { humanUserIds: [...turn.humanUserIds] } : {}),
    dealtSeatIds: state.players
      .filter((c) => c.cards.length > 0)
      .map((c) => c.seat)
      .sort((a, b) => a - b),
    blindSeats: hc.getBlindSeatsSnapshot?.() ?? null,
    ...hc.getChipRulesSnapshot(),
    heroSeat: auth.heroSeat,
    currentPlayerSeat: auth.currentPlayerSeat,
    legalActions,
    toCall: auth.toCall,
    minRaiseTo,
    maxRaiseTo,
    bettingStructure: auth.structure,
    fixedBetSize: auth.fixedBetSize,
    fixedLimitSmallBet: hc.getFixedLimitSmallBet?.() ?? null,
    wagersCapped: auth.wagersCapped,
    commitmentCapRemaining: null,
    pots: hc
      .computeLivePots()
      .map((pot) => ({ ...pot, eligiblePlayers: [...pot.eligiblePlayers] })),
    contestablePot,
    rakeConfig: hc.getRakeConfigSnapshot(),
    variantRules: horseVariantRulesFor(turn.variant),
    players: publicPlayers,
    communityCards: [...state.communityCards],
    communityCards2: [...(state.communityCards2 ?? [])],
    communityCards3: [...(state.communityCards3 ?? [])],
    bombPot: false,
    boardCount: hc.getActiveBoardCount(),
    pot: state.pot,
    currentBet: state.currentBet,
    minRaise: state.minRaise,
    stage: state.stage,
    gameVariant: turn.variant,
    smallBlind: turn.smallBlind,
    bigBlind: turn.bigBlind,
    dealerSeat: state.dealerSeat,
    lastRaise: state.lastRaise,
    actionHistory: state.actionHistory.map((a) => ({ ...a })),
    gameMode: 'cash' as const,
    ante: turn.ante,
    publicMemoryDomain: publicMemoryDomainFromRules('lightning', turn.ante, turn.bigBlindAnte),
    bigBlindAnte: turn.bigBlindAnte,
    allInOrFold: turn.allInOrFold,
    straddleActive: false,
    // The pool's floor, in its own field: vpipFloor stays absent, so the table floor's widening
    // and call-down cannot fire here; only lightningVpipFloorLimpOnly reads this.
    ...(turn.vpipFloor
      ? {
          lightningVpipFloor: {
            floor: turn.vpipFloor.floor,
            windowHands: turn.vpipFloor.windowHands,
            own: {
              hands: turn.vpipFloor.own.hands,
              vpipHands: turn.vpipFloor.own.vpipHands,
              leavingEntered: turn.vpipFloor.own.leavingEntered === true,
              fromFirstHand: turn.vpipFloor.own.fromFirstHand === true,
            },
          },
        }
      : {}),
    ...(turn.vpipFloorLimped === true ? { ownVpipFloorLimpThisHand: true } : {}),
    ...(turn.sevenDeuceEnabled === true
      ? {
          sevenDeuceEnabled: true,
          sevenDeuceBountyBB: Number(turn.sevenDeuceBountyBB ?? 2) || 2,
        }
      : {}),
    format: 'cash' as const,
  } as unknown as HorseGameStateV2;
  // Receipt (#8065): this Lightning decision carries its original hand and lease.
  // A turn without a coordinate is counted too, so a missing binding is visible.
  if (turn.handJournalCoordinate) noteFire('lightning_original_hand_bound');
  else noteFire('lightning_original_hand_unbound');
  const snapshot: LiveHorseDecisionSnapshot = {
    savedProfileHumanIds: turn.savedProfileHumanIds ? [...turn.savedProfileHumanIds] : undefined,
    handJournalContext: captureHorseHandJournalContext(turn.actions),
    ...(turn.handJournalCoordinate ? { handJournalCoordinate: turn.handJournalCoordinate } : {}),
    generation: turn.generation,
    fence: turn.fence,
    decisionKey: '',
    decisionTimeMs: turn.now,
    player: decisionPlayer,
    gameState,
    style,
    mods,
    ...(turn.horseOpts ? { opts: { ...turn.horseOpts } } : {}),
    // OPPONENT HUD (2026-11-20, lane OPPONENT-HUD): the opponents' lifetime public profiles while armed; {} otherwise.
    ...opponentHudSnapshotField(gameState, decisionPlayer.user_id, turn.now),
    ...opponentRecordSnapshotField(gameState, decisionPlayer.user_id),
  };
  snapshot.decisionKey = buildHorseDecisionKey(snapshot);
  return snapshot;
}

/**
 * Ask the lane. Never rejects except on an abort (the turn moved on): a
 * failed job resolves to the liveness answer, exactly as at a table.
 */
export async function decideLightningHorse(
  turn: LightningHorseTurn,
  signal: AbortSignal,
  lane: () => LiveHorseDecisionLane = getLiveHorseDecisionWorker,
  onWorkerFailure?: (err: unknown) => void
): Promise<LightningHorseDecision> {
  const toCall =
    turn.hc.getAuthoritativeActionState(turn.userId, { asIfToAct: turn.earlyLook === true })
      ?.toCall ?? 0;
  let asked: LiveHorseDecisionSnapshot | null = null;
  try {
    if (!turn.earlyLook) {
      noteHorseTelemetryOpportunity(turn.variant, 'cash', 'decision_started');
      if (turn.sevenDeuceEnabled === true) noteFire('upgrade08_seven_deuce_seen');
    }
    const snapshot = buildLightningHorseSnapshot(turn);
    asked = snapshot;
    const fast = await lane().decideFast(snapshot, signal, {
      deadlineMs: horseDecisionDeadlineMs({
        actionTimeSeconds: turn.actionTimeSeconds,
        elapsedMs: turn.now - turn.turnStartMs,
      }),
    });
    return startedOnTurn(turn, {
      action: String(fast.decision.action),
      amount: fast.decision.amount,
      thinkTime: Number(fast.decision.thinkTime) || 0,
      workerFallback: false,
      fast,
      ...(fast.decision.valueSize !== undefined ? { valueSize: fast.decision.valueSize } : {}),
    });
  } catch (err) {
    if (signal.aborted) throw err;
    // TASK #8 (2026-11-20): seven Lightning turn folds (Nov 16-19) were worker-failure liveness answers whose
    // cause is in no database row: this path counted only a Prometheus metric and the legalizer's
    // `lightning_timeout`; the host prints the error to the engine log only (onWorkerFailure). The reason is
    // now a horse telemetry counter (horse_brain_telemetry, per reason and per street), so the next one can be
    // diagnosed from the database without the engine host's logs. A snapshot that could not be built is not a
    // lane failure and is named apart.
    const fallbackReason =
      asked === null ? 'snapshot_unavailable' : horseDecisionFallbackReason(err);
    try {
      EngineMetrics.horseDecisionFallbacksTotal.inc(1, {
        reason: horseDecisionFallbackReason(err),
      });
      if (!turn.earlyLook) {
        noteHorseLegalizerDegraded(turn.variant, 'cash', 'lightning_timeout');
      }
      noteLightningHorseFallback(turn, fallbackReason);
    } catch {
      /* metrics must never affect gameplay */
    }
    // THE HORSE ERROR LOG (2026-11-24): a turn decision that fell back is a durable public-context row
    // (services/HorseErrorLog.ts). An early look acts for no seat and is only counted above.
    if (!turn.earlyLook) {
      let street: string | null = null;
      try {
        street = String(turn.hc.getState().stage);
      } catch {
        street = null;
      }
      recordHorseError({
        type: 'lightning_fallback',
        reason: fallbackReason,
        error: err,
        horseId: turn.userId,
        tableId: turn.handJournalCoordinate?.tableId ?? null,
        handNumber: turn.handJournalCoordinate?.handNumber ?? null,
        variant: turn.variant,
        mode: 'cash',
        street,
        optionsOn: horseOptionsOn((asked as { opts?: unknown } | null)?.opts),
      });
    }
    onWorkerFailure?.(err);
    // COREGUARD (owner 2026-11-19 8:48 PM): a PLO4/PLO5 decision the core owns
    // (omahaMathCore on) never becomes a liveness fold: the bounded minimal
    // exact computation prices it (OmahaMathCoreAcceptance). Null outside the
    // core's scope or with the switch off: the liveness answer, as before.
    let recovered: HorseDecision | null = null;
    try {
      const snapshot = buildLightningHorseSnapshot(turn);
      recovered = omahaMathCoreRecover({
        player: snapshot.player,
        gs: { ...snapshot.gameState, toCall },
        on: omahaMathCoreSwitchOn(snapshot.opts as Readonly<Record<string, unknown>> | undefined),
        from: 'worker_failure',
        ...omahaMathCoreRecoverAdmission(
          snapshot.opts as Readonly<Record<string, unknown>> | undefined
        ),
        error: err,
        runCore: false,
        budgetMs: 15,
      });
    } catch {
      recovered = null;
    }
    if (recovered)
      return startedOnTurn(turn, {
        action: String(recovered.action),
        ...(recovered.amount !== undefined ? { amount: recovered.amount } : {}),
        thinkTime: 0,
        workerFallback: true,
        fast: null,
        omahaMathCore: recovered.omahaMathCore,
      });
    // 2026-11-19 (LIVEGRADE CR-1, hand 60117459): the liveness fold of a
    // PLO4/PLO5 seat facing a person's wager on its own turn is priced first;
    // a call that pays is taken. An early look keeps the liveness answer.
    const pricedCall =
      toCall > 0 && !turn.earlyLook && asked !== null
        ? omahaFallbackPricedCall(asked.player, asked.gameState)
        : null;
    if (pricedCall !== null) noteFire('horse_fallback_priced_call');
    return startedOnTurn(turn, {
      action: pricedCall !== null ? 'call' : toCall > 0 ? 'fold' : 'check',
      ...(pricedCall !== null ? { amount: pricedCall } : {}),
      thinkTime: 0,
      workerFallback: true,
      fast: null,
    });
  }
}

/**
 * The durable record of a Lightning worker-failure answer: one counter per reason and, on the seat's own turn,
 * one per street. Counters land in horse_brain_telemetry (BrainTelemetry flush), which is readable without the
 * engine host. Never throws.
 */
export function noteLightningHorseFallback(turn: LightningHorseTurn, reason: string): void {
  try {
    const safe = /^[a-z_]{1,40}$/.test(reason) ? reason : 'unknown';
    noteFire(`lightning_horse_fallback_${safe}_seen`);
    if (turn.earlyLook) {
      noteFire('lightning_horse_fallback_early_look_seen');
      return;
    }
    let stage: string | undefined;
    try {
      stage = turn.hc.getState().stage;
    } catch {
      stage = undefined;
    }
    noteFire(
      `lightning_horse_fallback_street_${stage === 'preflop' || stage === 'flop' || stage === 'turn' || stage === 'river' ? stage : 'unknown'}_seen`
    );
  } catch {
    /* telemetry must never affect gameplay */
  }
}

/**
 * The answers that were asked on the seat's own turn, each of which counted
 * one `decision_started`, with the variant it was counted under. An early
 * look counted no start and is never entered here.
 */
const startedOnTurnDecisions = new WeakMap<LightningHorseDecision, string>();

function startedOnTurn(
  turn: LightningHorseTurn,
  decision: LightningHorseDecision
): LightningHorseDecision {
  if (!turn.earlyLook) startedOnTurnDecisions.set(decision, turn.variant);
  return decision;
}

/**
 * The Lightning host's commit stage, the counterpart of the table engine's
 * `commit_evaluated` (ServerTableEngineTurns): the turn is still this seat's
 * and the answer is about to be submitted. Counted once per answer that
 * counted a `decision_started`, however many doors it is offered to (a fold
 * the Lightning Fold door refuses goes on to the ordinary turn path with the
 * same answer). An early look's answer counts nothing. Pass the answer
 * `decideLightningHorse` returned, not a reshaped copy.
 */
export function noteLightningHorseCommitEvaluated(decision: LightningHorseDecision): void {
  const variant = startedOnTurnDecisions.get(decision);
  if (variant === undefined) return;
  startedOnTurnDecisions.delete(decision);
  try {
    noteHorseTelemetryOpportunity(variant, 'cash', 'commit_evaluated');
  } catch {
    /* metrics must never affect gameplay */
  }
}

/**
 * The physical engine's think-time mapping, unchanged: a fallback acts at
 * once; a "tank" (THINK_TIMEBANK_SENTINEL) runs into a usable bank by at most
 * LIGHTNING_HORSE_MAX_BANK_BURN_MS, or stops 1.5 s short of the clock; any
 * other request is clamped inside the clock with the same tail.
 */
export function lightningHorseThinkTimeMs(input: {
  requested: number;
  actionTimeMs: number;
  workerFallback: boolean;
  bankUsable: boolean;
  random?: () => number;
}): number {
  const random = input.random ?? Math.random;
  const requested = input.requested || 2500;
  const actionTimeMs = input.actionTimeMs;
  if (input.workerFallback) return 0;
  if (requested >= HorseLogic.THINK_TIMEBANK_SENTINEL && input.bankUsable) {
    const intoBank = 2000 + (requested - HorseLogic.THINK_TIMEBANK_SENTINEL) * 0.55;
    return Math.round(actionTimeMs + Math.min(intoBank, LIGHTNING_HORSE_MAX_BANK_BURN_MS));
  }
  if (requested >= HorseLogic.THINK_TIMEBANK_SENTINEL)
    return Math.round(Math.max(2000, actionTimeMs - 1500));
  const cap = Math.max(2000, actionTimeMs - 1200);
  if (requested <= cap) return Math.round(Math.max(250, requested));
  const u = Math.max(1e-6, 1 - random());
  const backoff = Math.min(-Math.log(u) * 900, Math.max(0, cap - 2500));
  return Math.round(Math.max(250, cap - backoff));
}

/**
 * The physical engine's commit-side shaping of a horse's answer, unchanged
 * except that a Lightning hand has no table commitment cap: aliases, AoF,
 * check/call by what is owed, a fold with nothing owed is a check, a sized
 * wager is at least the minimum and becomes all-in at the stack, and a
 * capped fixed-limit street substitutes call/check.
 */
export function shapeLightningHorseAction(
  hc: HandController,
  userId: string,
  decision: {
    action: string;
    amount?: number;
    valueSize?: HorseDecision['valueSize'];
    omahaMathCore?: HorseDecision['omahaMathCore'];
    fast?: { decision?: Pick<HorseDecision, 'omahaMathCore'> } | null;
  },
  allInOrFold: boolean
): { action: ActionType; amount?: number } {
  const state = hc.getState();
  const me = state.players.find((p) => p.user_id === userId);
  const auth = hc.getAuthoritativeActionState(userId);
  let action = decision.action === 'allin' ? 'all_in' : decision.action;
  let amount = decision.amount;
  const toCall = Math.max(0, state.currentBet - (me?.bet ?? 0));
  if (allInOrFold && state.stage === 'preflop' && auth) {
    const allowed = new Set<ActionType>(toCall > 0.005 ? ['fold', 'all_in'] : ['check', 'all_in']);
    const legal = auth.legalActions.filter((a) => allowed.has(a));
    if (!legal.includes(action as ActionType)) {
      action =
        action !== 'fold' && legal.includes('all_in')
          ? 'all_in'
          : toCall > 0 && legal.includes('fold')
            ? 'fold'
            : legal.includes('check')
              ? 'check'
              : (legal[0] ?? 'fold');
      amount = undefined;
    }
  }
  if (action === 'check' && toCall > 0) action = 'call';
  if (action === 'call' && toCall === 0) action = 'check';
  if (action === 'call') amount = toCall;
  if (action === 'fold' && toCall === 0) action = 'check';
  if (action === 'raise' && state.currentBet === 0) action = 'bet';
  if (action === 'bet' && state.currentBet > 0) action = 'raise';
  // Acceptance-time authority withdrawal can restore a check/call from before
  // the worker's final wager rules. Classic tables reapply the exact-nuts rule
  // at this boundary; Lightning must use the same rule and fresh legal menu.
  // This does not reinstate a withdrawn strategy or its plan effects.
  // COREGUARD: an omahaMathCore choice is the size the core priced; the
  // exact-nuts rule never rewrites it (it is a reference-owner rule).
  const coreOwned = omahaMathCoreOwns(decision) || omahaMathCoreOwns(decision.fast?.decision);
  if (me && auth?.canAct && state.stage === 'river' && !coreOwned) {
    const nutState = {
      ...state,
      ...hc.getBlindSnapshot(),
      stateSchemaVersion: 1,
      gameVariant: hc.getGameVariant(),
      boardCount: hc.getActiveBoardCount(),
      legalActions: [...auth.legalActions],
      toCall: auth.toCall,
      minRaiseTo: auth.minRaiseTo,
      maxRaiseTo: auth.maxRaiseTo,
      bettingStructure: auth.structure,
      fixedBetSize: auth.fixedBetSize,
      wagersCapped: auth.wagersCapped,
    } as HorseGameStateV2;
    // omahaValueSizeIsUnreadable (default off): the nut wager the cell sized in the owner's
    // 80-95% band stays as sized while it is still the stamped wager, legal and in the band
    // on this fresh menu; the exact-nuts rule would only put the full pot back.
    const banded = omahaValueSizeBandHolds(
      {
        action: action as HorseDecision['action'],
        amount,
        thinkTime: 0,
        valueSize: decision.valueSize,
      },
      me,
      nutState
    );
    if (!banded) {
      const value = riverNutsRaise(
        { action: action as HorseDecision['action'], amount, thinkTime: 0 },
        me,
        nutState
      );
      action = value.action;
      amount = value.amount;
    }
  }
  const fixed = auth?.structure === 'fixed_limit';
  if (me && action === 'bet' && amount !== undefined) {
    amount = fixed ? (auth?.minRaiseTo ?? amount) : Math.max(state.minRaise, amount);
    if (amount >= me.stack && auth?.legalActions.includes('all_in')) {
      action = 'all_in';
      amount = undefined;
    }
  } else if (me && action === 'raise' && amount !== undefined) {
    const minRaiseTo = state.currentBet + state.minRaise;
    amount = fixed ? (auth?.minRaiseTo ?? amount) : Math.max(minRaiseTo, amount);
    if (amount >= me.stack + me.bet && auth?.legalActions.includes('all_in')) {
      action = 'all_in';
      amount = undefined;
    }
  }
  if (fixed && auth?.wagersCapped && (action === 'bet' || action === 'raise')) {
    action = toCall > 0.005 ? 'call' : 'check';
    amount = action === 'call' ? toCall : undefined;
  }
  return { action: action as ActionType, amount };
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  "ALREADY FOLDING" (Dan 2026-10-24, verbatim: "YES, HORSES SHOULD FOLD
 *  RIGHT AWAY IF THEY WERE ALREADY FOLDING.")
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Measured 2026-10-24: a Lightning horse folded only on its own turn (UTG
 * p50 6.3 s after the deal, the button 15.6 s), so its seat freed last and the
 * pool waited for it. A person in the same seat presses Lightning Fold the
 * moment they look at a hand they will not play.
 *
 * A horse is ALREADY FOLDING on a street when, at its FIRST look at that
 * street with a price to pay - the first moment the fast fold is open to it
 * with chips owed (preflop: the deal; a later street: the first bet it
 * faces), or its own turn if the action reaches it first - its own policy,
 * asked through the same live decision lane with its own style and mods,
 * answers FOLD, and every one of these holds:
 *
 *   1. it owes chips (toCall > 0) and its menu has no check. A free check is
 *      NEVER fast folded: the big blind in an unraised pot, any seat checked
 *      to on a later street. This is the human Check/Fold rule, and the door
 *      re-checks it at the moment of the fold;
 *   2. the answer is the policy's own (`workerFallback` false and no
 *      `policyFallback`): a worker failure or a brain exception folds a bet
 *      only to keep the table alive, and is not a decision to fold;
 *   3. it is the street's FIRST priced look. A horse whose first answer was
 *      anything else waits for its turn and decides afresh on everything that
 *      happened in between, on its ordinary clock, exactly as before. So a
 *      fold to a later raise is never rushed: only the fold it had already
 *      decided on before any of that action is.
 *
 * WHY NOT "FOLDS WHATEVER THE OTHERS DO". The policy is stochastic (a
 * strength jitter, an hourly mood, solver mixing) and deliberately not
 * monotone: the maniac call-down (HorseLogic.maniacCallDown) turns a fold
 * into a call against a seat read as a maniac, and the VPIP floor call-down
 * calls small raises on a floored table. No proof that one sampled fold stays
 * a fold under every continuation exists in that code, so none is claimed.
 * What is proven instead is the human's own contract: the fold is the
 * player's decision on the information it has at the moment the button is
 * open, it is final, and it is never a free check. (The VPIP floor
 * call-down cannot fire here at all: the Lightning snapshot carries no
 * `vpipFloor`, see buildLightningHorseSnapshot.)
 */
export function lightningHorseIsAlreadyFolding(input: {
  decision: Pick<LightningHorseDecision, 'action' | 'workerFallback'> & {
    fast?: { decision?: { policyFallback?: unknown } } | null;
  };
  /** The seat's menu and price right now (asIfToAct when off the turn). */
  legalActions: readonly string[];
  toCall: number;
}): boolean {
  const { decision } = input;
  if (decision.workerFallback) return false;
  if (decision.fast?.decision?.policyFallback) return false;
  if (String(decision.action).toLowerCase() !== 'fold') return false;
  if (!(input.toCall > 0.005)) return false;
  if (input.legalActions.includes('check')) return false;
  return input.legalActions.includes('fold');
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  AN ALREADY-FOLDING HORSE FOLDS AT A PERSON'S SPEED (Dan 2026-10-24,
 *  approving the fix: "GO AHEAD AND FULLY BUILD, FIX AND ENHANCE ALL OF THESE")
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * CLAUDE.md 10.5, "TIMING IS PART OF THE TREATMENT". #7958 made a horse that
 * is already folding fold through the Lightning Fold door with no delay but
 * the decision lane's compute time: every horse's seat emptied tens of
 * milliseconds after the deal, hand after hand, while a person's empties when
 * they have looked at their cards and pressed the button. That rhythm tells a
 * watching player which seats are horses.
 *
 * So the fold lands after a person's reaction time: a fresh draw for every
 * fold, from a SHIFTED LOGNORMAL - the standard model of human choice
 * reaction times (a fixed perceptual/motor floor plus a right-skewed decision
 * component). It is still "right away" in Dan's sense: a quick look-and-press,
 * never the ordinary think time (which is seconds, up to the turn clock).
 *
 *   delay = FLOOR + exp(ln(median * tempo) + SIGMA * z),  z ~ N(0, 1)
 *   FLOOR 450 ms, median 600 ms, SIGMA 0.5, tempo per horse in [0.8, 1.25]
 *   population: p05 ~0.71 s, p50 ~1.07 s, p95 ~1.9 s, p99 ~2.4 s
 *   bounded to [450 ms, 3000 ms] (a draw past the cap is redrawn; the cap
 *   itself is reached with probability well under 0.1%)
 *
 * WHY THESE NUMBERS, AND NOT A MEASUREMENT. Measured read-only on production
 * 2026-10-24: only 11 human Lightning fast folds exist, from 3 players, all on
 * one day, and folded_at - formed_at mixes in the formation-to-deal gap (about
 * 1.8 s: the horses' own fast folds start at p05 1.9 s from formed_at) and
 * later-street folds; humans read p05 4.0 s, p50 11.8 s on that clock. That
 * is not a reaction-time sample. The distribution above is built from the
 * human-factors floor instead: a simple visual reaction is about 250 ms, card
 * recognition and a fold/no-fold choice add a few hundred more, and the
 * press itself about 100-200 ms, so no person reliably folds a hand they
 * have to read in under ~0.5 s, and a practised fast-folder's typical press
 * lands around one second with a long slow tail. Re-measure when human
 * fast-fold volume exists (fold_type 'fast', non-horse, preflop, from the
 * deal frame rather than formed_at) and move the median and SIGMA to it.
 *
 * THE TEMPO. People differ: some are quick, some deliberate, and each is
 * consistent with themself. A horse's tempo is a stable factor derived from
 * its own id, so the population is a spread of individuals rather than one
 * curve every seat shares.
 */
export const LIGHTNING_HORSE_FAST_FOLD_FLOOR_MS = 450;
export const LIGHTNING_HORSE_FAST_FOLD_MEDIAN_MS = 600;
export const LIGHTNING_HORSE_FAST_FOLD_SIGMA = 0.5;
export const LIGHTNING_HORSE_FAST_FOLD_MAX_MS = 3000;
export const LIGHTNING_HORSE_FAST_FOLD_TEMPO_MIN = 0.8;
export const LIGHTNING_HORSE_FAST_FOLD_TEMPO_MAX = 1.25;

/** A horse's own, stable look-and-press tempo (FNV-1a of its id). */
/** The compiled fast-fold timing; a hand's pinned runtime settings can replace it (runtimeSettings/registry.ts). */
export const LIGHTNING_HORSE_FAST_FOLD_COMPILED_TUNING: LightningFastFoldTuning = Object.freeze({
  floorMs: LIGHTNING_HORSE_FAST_FOLD_FLOOR_MS,
  medianMs: LIGHTNING_HORSE_FAST_FOLD_MEDIAN_MS,
  sigma: LIGHTNING_HORSE_FAST_FOLD_SIGMA,
  maxMs: LIGHTNING_HORSE_FAST_FOLD_MAX_MS,
  tempoMin: LIGHTNING_HORSE_FAST_FOLD_TEMPO_MIN,
  tempoMax: LIGHTNING_HORSE_FAST_FOLD_TEMPO_MAX,
});

export function lightningHorseFastFoldTempo(
  userId: string,
  tuning: LightningFastFoldTuning = LIGHTNING_HORSE_FAST_FOLD_COMPILED_TUNING
): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < userId.length; i++) {
    h ^= userId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const unit = h / 0xffffffff;
  return tuning.tempoMin + unit * (tuning.tempoMax - tuning.tempoMin);
}

/**
 * The look-and-press time (ms) of one already-folding fold, measured from the
 * moment the horse first looked at the street. Deterministic for an injected
 * `random`; always inside [FLOOR, MAX].
 */
export function lightningHorseFastFoldReactionMs(input: {
  userId: string;
  random?: () => number;
  /** The hand's pinned timing (runtime settings); absent, the compiled values. */
  tuning?: LightningFastFoldTuning;
}): number {
  const random = input.random ?? Math.random;
  const t = input.tuning ?? LIGHTNING_HORSE_FAST_FOLD_COMPILED_TUNING;
  const median = t.medianMs * lightningHorseFastFoldTempo(input.userId, t);
  const span = t.maxMs - t.floorMs;
  let draw = span;
  for (let attempt = 0; attempt < 4; attempt++) {
    // Box-Muller: one standard normal from two uniforms.
    const u1 = Math.max(1e-9, 1 - random());
    const u2 = random();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const candidate = median * Math.exp(t.sigma * z);
    if (Number.isFinite(candidate) && candidate <= span) {
      draw = candidate;
      break;
    }
  }
  return Math.round(Math.min(t.maxMs, Math.max(t.floorMs, t.floorMs + draw)));
}
