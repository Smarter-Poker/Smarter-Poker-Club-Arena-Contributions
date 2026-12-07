import { WeeklyPauseClock } from './WeeklyPauseClock.js';
import { CooperativeHandTimers } from './CooperativeHandTimers.js';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * HAND CONTROLLER — Server-Side
 * ═══════════════════════════════════════════════════════════════════════════════
 * Manages the flow of a single poker hand: dealing, betting rounds, showdown.
 * Pure TypeScript, ZERO browser dependencies.
 */

import {
  Deck,
  evaluateHand,
  evaluateOmahaHand,
  evaluateOmahaLowHand,
  calculatePots,
  calculateContestablePot,
  calculateBettingState,
  validateAction,
  calculateRake,
  determineWinners,
  describeHand,
  compareHands,
  compareLowHands,
} from './PokerEngine.js';
import { snapshotDiamondCashFees } from '../domain/diamondCashFeeSnapshot.js';
import { priceDiamondCashRake } from '../domain/diamondCashRakeSchedule.js';
import { priceDiamondCashJackpotDrop } from '../domain/diamondCashJackpotSchedule.js';
import { wholeDiamondsContributed } from './diamondCashRakeFacts.js';
import {
  isFixedLimitVariant,
  isPotLimitVariant,
  fixedLimitBetSize,
  fixedLimitStreetBounds,
  potLimitBettingPot,
  isFixedLimitCapped,
  structureAllowsStraddle,
} from './BettingStructure.js';
import {
  deckSizeFor,
  holeCardCount,
  isHiLoVariant,
  isOmahaVariant,
  isShortDeckVariant,
} from './VariantRules.js';
import { isDiamondCashVariant } from '../domain/DiamondCashBoundary.js';
import { handFixedLimitSmallBet, type KillHandState } from './KillPot.js';

import type {
  Card,
  HandStage,
  SeatPlayer,
  AllInRunoutWitness,
  ActionType,
  GameVariant,
  HandConfig,
  GameState,
  ActionRecord,
  HandEvent,
  ShowdownResult,
  EvaluatedHand,
  Pot,
  Winner,
  PerPotAward,
  RakeConfig,
  BettingState,
  AuthoritativeActionState,
  AcceptedActionOrigin,
} from '../types.js';

import { reportError } from '../services/errorReporter.js';
import { raiseFinancialAlert } from '../services/financialAlerts.js';
import { createHandStateMachine, type HandFSMState } from './StateMachine.js';
import { retainRaiseLadder } from './RaiseLadderStamp.js';
import { bigBlindAnteTotal } from './AnteMath.js';
import { HAND_COMPLETION } from '../config/handCompletionSpec.js';
import {
  captureHorsePublicActionNode,
  unavailablePublicActionNode,
} from './HorsePublicActionNode.js';
import {
  scaleMultiBoardWinnerUnits,
  scaleWinnerCentsForRake,
  scaleWinnerUnitsForRake,
} from './WinnerUnitScaling.js';

// The pot-scaling helpers live in WinnerUnitScaling.ts (pure, no imports);
// re-exported so existing imports from this module keep working.
export { scaleMultiBoardWinnerUnits, scaleWinnerCentsForRake };

// ═══════════════════════════════════════════════════════════════════════════════
// HAND CONTROLLER
// ═══════════════════════════════════════════════════════════════════════════════

/** Private controller receipt for a Horse audit. Never attach this to HandEvent. */
export interface HorseDiscardControllerReceipt {
  readonly seat: number;
  readonly actorId: string;
  readonly chosenIndex: number;
  readonly originalCards: readonly Readonly<Card>[];
  readonly discardedCard: Readonly<Card>;
  readonly retainedCards: readonly Readonly<Card>[];
  readonly communityCards: readonly Readonly<Card>[];
  readonly acceptedRecord: Readonly<ActionRecord>;
}

export class HandController {
  private weeklyClock = new WeeklyPauseClock();
  private originalActuationAllowed: () => boolean = () => true;
  private pineappleTimerCustody = new CooperativeHandTimers();

  public pauseForWeeklyPayout(owner: string): void {
    this.weeklyClock.hold('hand', owner);
    this.pineappleTimerCustody.hold(owner);
  }

  public resumeFromWeeklyPayout(owner: string): void {
    this.weeklyClock.release('hand', owner);
    this.pineappleTimerCustody.release(owner);
  }

  public isParkedForWeeklyPayout(owner: string): boolean {
    return this.weeklyClock.has('hand', owner);
  }

  private config: HandConfig;
  private state: GameState;
  /**
   * CALLED HANDS ARE SHOWN (Dan 2026-10-25: "show the hand at call down").
   * Per seat, whether its LAST river decision was a call - a plain call, or an
   * all-in for no more than the bet it faced. applyShowdownRevealRules tables
   * every such hand: the player paid to see the bet, and the bettor gets to
   * see what called him. A checked-down loser may still muck.
   */
  private readonly riverCalled = new Map<number, boolean>();
  /**
   * RaiseLadderAlarm.ts (2026-11-18, MEASUREMENT ONLY): the run of consecutive minimum raises on one street, its
   * raisers in order. Read by nothing in this class: it only stamps accepted records for the engine's receipt. Not
   * snapshotted: a recovered hand restarts the count, which can only under-report.
   */
  private minimumRaiseRun: { stage: string; raisers: string[] } = { stage: '', raisers: [] };
  private eventHandlers: ((event: HandEvent) => void)[] = [];
  /** FIX 120: Crazy Pineapple — tracks seats that still need to discard after flop */
  private pineappleDiscardsRemaining: Set<number> = new Set();
  /** Private per-hand knowledge; deliberately absent from public GameState. */
  private pineappleKnownDeadCards = new Map<number, Card>();
  private pineappleDiscardObservers = new Map<
    number,
    (receipt: HorseDiscardControllerReceipt) => void
  >();

  /** One accepted discard, observed before its public action is emitted. */
  public observeNextPineappleDiscard(
    seat: number,
    observer: (receipt: HorseDiscardControllerReceipt) => void
  ): () => void {
    this.pineappleDiscardObservers.set(seat, observer);
    return () => {
      if (this.pineappleDiscardObservers.get(seat) === observer)
        this.pineappleDiscardObservers.delete(seat);
    };
  }

  private observeAcceptedPineappleDiscard(
    player: SeatPlayer,
    chosenIndex: number,
    originalCards: readonly Card[],
    discardedCard: Card,
    communityCards: readonly Card[],
    acceptedRecord: Readonly<ActionRecord>
  ): void {
    const observer = this.pineappleDiscardObservers.get(player.seat);
    if (!observer) return;
    this.pineappleDiscardObservers.delete(player.seat);
    const detach = (cards: readonly Card[]) =>
      Object.freeze(cards.map((card) => Object.freeze({ ...card })));
    const receipt: HorseDiscardControllerReceipt = Object.freeze({
      seat: player.seat,
      actorId: player.user_id,
      chosenIndex,
      originalCards: detach(originalCards),
      discardedCard: Object.freeze({ ...discardedCard }),
      retainedCards: detach(player.cards),
      communityCards: detach(communityCards),
      acceptedRecord: Object.freeze({ ...acceptedRecord }),
    });
    try {
      observer(receipt);
    } catch (error) {
      // An audit sink cannot interrupt an already accepted card mutation.
      reportError(error, 'HandController.horse_discard_observer');
    }
  }

  public getPineappleKnownDeadCards(seat: number): Card[] {
    const card = this.pineappleKnownDeadCards.get(seat);
    return card ? [{ ...card }] : [];
  }
  /**
   * All-in Pineapple has no player-action discard round, but showdown is still
   * a two-card game. The table engine computes those choices on the live horse
   * worker before it deals the flop and installs the result here. HandController
   * owns only validation and mutation: poker strategy must never run on the
   * authoritative event loop.
   */
  private preparedPineappleRunoutDiscards: {
    flopKey: string;
    decisions: Map<number, number>;
  } | null = null;
  private postedStraddles: Array<{ seat: number; amount: number }> = [];
  /**
   * DOUBLE-BOARD BOMB POT 2026-08-20 / TRIPLE-BOARD 2026-08-27: how many
   * boards THIS hand actually deals — 1, 2 or 3 — set in postBombPotAntes()
   * from the configured board count, downgraded stepwise (3 → 2 → 1) until
   * the deck can cover players × holeCards + 5 × boards cards. Every
   * dealing/showdown path consults this, never the raw config.
   */
  private activeBoardCount: 1 | 2 | 3 = 1;
  /** Convenience: at least two boards are live this hand. */
  private get multiBoardActive(): boolean {
    return this.activeBoardCount >= 2;
  }
  /** Round 2: per-board winner breakdown for the next WINNERS emit (multi-board only). */
  private pendingWinnersByBoard:
    | Array<{ board: 1 | 2 | 3; userId: string; amount: number; handName?: string; low?: boolean }>
    | undefined;
  /**
   * SHOWDOWN SYSTEM 2026-08-25 (Dan spec section 8): set the moment an all-in
   * ends all possible betting with cards to come. At such a showdown every
   * live hand is exposed and nobody may muck — cash, tournament, heads-up,
   * multiway, main pots and side pots alike. Per-hand: a HandController lives
   * for exactly one hand, so no reset is needed.
   */
  private allInShowdownLocked = false;
  private allInRunoutWitness: AllInRunoutWitness | null = null;
  /**
   * SHOWDOWN POLISH 2026-08-25: the unmerged per-pot(-half) award breakdown
   * collected by determineWinners for the WINNERS emit. Per-hand — a
   * HandController lives for exactly one hand.
   */
  private pendingPerPotAwards: PerPotAward[] = [];
  /** FIX-225: Bible V8 §1.6/§3.2 — Formal Hand State Machine */
  private handFSM = createHandStateMachine('idle');

  constructor(
    config: HandConfig,
    players: SeatPlayer[],
    dealerSeat: number,
    private readonly readPublicTournamentStage?: import('./HorsePublicTournamentStage.js').HorsePublicTournamentReader
  ) {
    /* KILL POT (kill-v1): a kill hand needs a fixed-limit game and its killer
       dealt in. The engine guarantees both before it builds the config; if
       either is ever missing, the kill is dropped HERE, before any reader
       sizes from it, so posting, sizing and the published state agree that
       this is a base-limit hand. */
    if (config.killPot) {
      const kill = config.killPot;
      const killerDealt = players.some(
        (p) => p.seat === kill.killerSeat && p.user_id === kill.killerUserId && !p.is_sitting_out
      );
      if (!isFixedLimitVariant(config.gameVariant) || !killerDealt) {
        reportError(
          new Error(
            `[HandController] hand ${config.handNumber} dropped its kill: ` +
              (killerDealt
                ? `variant ${config.gameVariant} is not fixed limit`
                : 'killer not dealt in')
          ),
          'HandController.kill_pot_dropped'
        );
        config = { ...config, killPot: undefined };
      }
    }
    /* FIXED LIMIT REFUSES A STRADDLE (2026-11-15): a straddle is not counted
       as a fixed-limit wager, so posting one gave the preflop five levels
       instead of four. The dealer no longer collects one for a fixed-limit
       hand (BettingStructure.structureAllowsStraddle); if a config ever
       carries one anyway it is refused HERE, before any chip is posted. */
    if ((config.straddles?.length ?? 0) > 0 && !structureAllowsStraddle(config.gameVariant)) {
      reportError(
        new Error(
          `[HandController] hand ${config.handNumber} refused its straddle: ` +
            `variant ${config.gameVariant} is fixed limit`
        ),
        'HandController.fixed_limit_straddle_refused'
      );
      config = { ...config, straddles: undefined };
    }
    if (config.asset === 'diamonds') {
      const amounts = [
        config.smallBlind,
        config.bigBlind,
        ...(config.killPot ? [config.killPot.killBlind, config.killPot.bigBet] : []),
        config.ante ?? 0,
        ...players.map((player) => player.stack),
        ...(config.straddles ?? []).map((straddle) => straddle.amount),
      ];
      if (amounts.some((amount) => !Number.isSafeInteger(amount) || amount < 0)) {
        throw new Error('Diamond Hands Require Nonnegative Whole Units');
      }
      // Phase 6 certifies plain NLH cash. Later variants and paid deductions
      // stay closed until their own accounting and release gates are approved.
      //
      // RUN IT TWICE LEFT THIS LIST ON 2026-09-12. It was here because the RIT
      // runout cut every pot into integer CENTS, so a five Diamond pot over two
      // runs paid two and a half Diamonds a board and this guard would then
      // have refused the hand it had just dealt. The runout now cuts in the
      // table's own unit and tells determineWinners what that unit is, so both
      // the per-board slice and a tie chopped on one board are whole Diamonds.
      // BOMB POTS LEFT IT LATER THE SAME DAY. Their award breakdown rides the
      // p_units lane, which the accepted-hand commit refused outright for a
      // Diamond hand; it now requires every unit amount to be whole, the same
      // rule it already applied to every other amount on the hand. The ante is
      // rounded to the table's own unit below and the boundary refuses a row
      // whose ante could not be whole, so neither half can produce a fraction.
      /* A DIAMOND TOURNAMENT HAND IS A TOURNAMENT HAND (Phase 8, 2026-09-14).
         `config.isTournament` was refused here from Phase 6 until the
         tournament money doors existed. They do now - the entry is custody
         and the database pays the places from it - and a tournament hand
         already arrives with the deductions this guard refuses set to
         nothing: rakeConfig is zero and the BBJ fee off for every tournament
         table, so the same checks below hold it to the same rule. What a
         tournament hand deals is tournament chips, whole by construction. */
      if (
        /* 2026-09-12: the nine games the chip cash screen offers, not the one
           this arena opened with. Every place a pot is divided was already
           made unit-aware while it was NLH only, the hi-lo split included, so
           what this list changes is which deck is dealt rather than how the
           money is cut. See DIAMOND_CASH_VARIANTS for the full argument. */
        !isDiamondCashVariant(config.gameVariant) ||
        config.insuranceEnabled ||
        config.rakeConfig.percent !== 0 ||
        config.rakeConfig.cap !== 0 ||
        config.bbjConfig?.enabled
      ) {
        throw new Error('Diamond Certification Requires A Supported Game With No Deductions');
      }
    }
    this.config = config;

    const deck = new Deck();
    if (config.gameVariant === 'short_deck') {
      deck.removeCardsBelow('6');
    }

    this.state = {
      stage: 'preflop' as HandStage,
      deck: deck as any, // Internal only
      communityCards: [],
      communityCards2: [],
      communityCards3: [],
      pot: 0,
      currentBet: 0,
      // A kill hand's preflop wager unit is the kill blind (the effective
      // small bet), not the base big blind.
      lastRaise: isFixedLimitVariant(config.gameVariant)
        ? handFixedLimitSmallBet(config)
        : config.bigBlind,
      minRaise: isFixedLimitVariant(config.gameVariant)
        ? handFixedLimitSmallBet(config)
        : config.bigBlind,
      dealerSeat,
      currentPlayerSeat: -1,
      players: this.initializePlayers(players),
      pots: [],
      actionHistory: [],
      sawFlop: false,
      lastAggressorSeat: -1, // Bible V8 §4.21: Track for showdown reveal order
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Event System
  // ─────────────────────────────────────────────────────────────────────────

  onEvent(handler: (event: HandEvent) => void): () => void {
    this.eventHandlers.push(handler);
    return () => {
      this.eventHandlers = this.eventHandlers.filter((h) => h !== handler);
    };
  }

  private emit(event: HandEvent): void {
    // Late runout callbacks must not distribute an already completed pot again.
    if (event.type === 'HAND_COMPLETE') this.handCompleted = true;
    for (const handler of this.eventHandlers) {
      // 2026-08-22: per-listener guard. An unguarded throw here aborted the
      // remaining listeners AND unwound back into the middle of
      // performAction/completeHand — mid-settlement state corruption from a
      // subscriber bug. A listener failure is the listener's problem.
      try {
        handler(event);
      } catch (err) {
        console.error('[HandController] event listener threw on ' + event.type + ':', err);
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // FIX-225: Stage Transition with FSM Validation
  // ─────────────────────────────────────────────────────────────────────────

  /** Map HandStage strings to HandFSMState for validation */
  private static readonly STAGE_TO_FSM: Record<string, HandFSMState> = {
    preflop: 'preflop',
    flop: 'flop',
    pineapple_discard: 'pineapple_discard',
    turn: 'turn',
    river: 'river',
    showdown: 'showdown',
  };

  /**
   * Transition to a new hand stage with FSM validation.
   * The FSM validates the transition is legal per Bible V8 §3.2.
   * If invalid, logs warning but still sets stage (defensive — don't break game).
   */
  private transitionStage(newStage: HandStage): void {
    const fsmState = HandController.STAGE_TO_FSM[newStage];
    if (fsmState) {
      this.handFSM.transition(fsmState);
    }
    this.state.stage = newStage;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Initialization
  // ─────────────────────────────────────────────────────────────────────────

  private initializePlayers(players: SeatPlayer[]): SeatPlayer[] {
    return players.map((p) => ({
      ...p,
      bet: 0,
      totalInvested: 0,
      returnedUncalled: 0,
      deadInvested: 0,
      individualAnteInvested: 0,
      cards: [],
      is_folded: false,
      is_all_in: false,
    }));
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Start Hand
  // ─────────────────────────────────────────────────────────────────────────

  start(): void {
    if (this.handStarted) throw new Error('Hand Has Already Started');
    if (this.weeklyClock.has('hand') || !this.originalActuationAllowed()) return;
    /* ═══ A HAND THAT IS STARTING MUST BE A BLANK HAND (2026-08-31) ════════
       The rake-law alarm's no_flop_no_drop criticals were hands played inside
       a controller that a STALE runout continuation from the PREVIOUS hand
       had already driven to showdown - sawFlop true, phantom board dealt into
       the void - before start() ever ran. start() never reset the stage, so
       live betting proceeded inside the corpse: no street could ever deal
       (advanceStage has no 'showdown' case), big blinds were walked through
       folds on uncontested pots, and the fold-out settlement priced rake on
       sawFlop=true. The runout entry points now refuse an unstarted hand
       (refuseUnlessRunout below), so this cannot recur by that path - but if
       ANY path ever corrupts a pre-start controller again, say so loudly and
       deal a clean hand instead of a broken one. */
    if (
      this.state.stage !== 'preflop' ||
      this.state.sawFlop ||
      this.state.communityCards.length > 0
    ) {
      reportError(
        new Error(
          `[HandController] hand ${this.config.handNumber} is starting DIRTY: ` +
            `stage=${this.state.stage} sawFlop=${this.state.sawFlop} ` +
            `board=${this.state.communityCards.length} - reset to a blank preflop hand`
        ),
        'HandController.dirty_start'
      );
      this.state.stage = 'preflop';
      this.state.sawFlop = false;
      this.state.communityCards = [];
      this.state.communityCards2 = [];
      this.state.communityCards3 = [];
      this.boardDealtOutsideState = false;
    }
    // Heads-up has a live button/SB. An old button on an absent or sitting-out
    // seat must not post a blind, receive a hand, or be announced as the actor.
    // Multiway dead-button positions remain valid and are not changed here.
    const openingPlayers = this.getActivePlayers();
    if (
      openingPlayers.length === 2 &&
      !openingPlayers.some((p) => p.seat === this.state.dealerSeat)
    ) {
      this.state.dealerSeat = this.getNextActiveSeat(this.state.dealerSeat);
    }
    this.handStarted = true;
    // FIX-225: FSM transitions for hand start sequence
    this.handFSM.transition('posting_blinds');

    this.emit({
      type: 'HAND_START',
      handNumber: this.config.handNumber,
      players: this.state.players,
    });

    if (this.config.bombPot) {
      this.postBombPotAntes();
      this.handFSM.transition('dealing');
      this.dealHoleCards();
      // 2026-08-20 (chip-conservation property test, D24): this branch used to
      // go straight from 'dealing' into advanceStage(), which calls
      // transitionStage('flop') — and 'dealing' -> 'flop' is not a legal edge,
      // so the FSM REJECTED it and stayed parked on 'dealing' for the whole
      // hand. Every subsequent transition was then invalid too, so a single
      // bomb pot logged 'dealing -> flop', 'dealing -> showdown',
      // 'dealing -> settlement' and 'dealing -> idle' to reportError/error reporting.
      // state.stage was always correct (transitionStage sets it regardless),
      // so play was never affected — but the FSM, whose entire job is to make
      // an illegal hand flow detectable, was reporting a false positive on
      // every bomb pot and would have masked a real violation.
      //
      // A bomb pot IS at preflop; it simply has no preflop betting round. Say
      // so, and the existing preflop -> flop / preflop -> showdown edges cover
      // both the normal deal and the everyone-all-in-from-antes runout.
      this.handFSM.transition('preflop');
      // Bible V8 §4.22: Bomb pot skips preflop betting — deal directly to flop
      this.advanceStage(); // preflop → flop, deals 3 community cards, sets first postflop player
      return;
    }

    this.postBlinds();
    this.handFSM.transition('dealing');
    this.dealHoleCards();
    this.handFSM.transition('preflop');
    this.setNextPlayer();
    // AUDIT FIX 2026-07-19: if the blinds/antes put everyone all-in (e.g. HU
    // where both stacks <= their blind), no player can act. Previously
    // emitTurnChange() no-op'd on currentPlayerSeat === -1 and the hand hung
    // until the 10-minute safety void (blinds effectively refunded). Advance
    // straight into the runout instead.
    // A BLIND THAT ALREADY COVERS EVERY ALL-IN HAS NOTHING TO DECIDE (launch
    // audit 2026-10-05). Heads-up, blinds 0.5/1, big blind all-in for 0.2: the
    // small blind was put on the clock with fold, call and raise, though
    // nobody is left to call a raise and it cannot lose more than the 0.2 it
    // has already matched. A slow or disconnected seat was then auto-folded
    // out of a pot it had covered. When one seat alone can still act and its
    // posted money already meets every all-in stack, the hand is the same one
    // the all-everyone-in case above describes: run it out.
    if (this.state.currentPlayerSeat !== -1 && this.soleLiveSeatCoversEveryAllIn()) {
      this.state.currentPlayerSeat = -1;
    }
    if (this.state.currentPlayerSeat === -1) {
      this.advanceGame();
    } else {
      this.emitTurnChange();
    }
  }

  /**
   * Exactly one seat can still act, at least one opponent is all-in, and that
   * seat's money on this street is already at least every all-in opponent's.
   * Nothing it could do changes what it can win or lose, and its excess is
   * returned as uncalled when the hand completes. True at the deal (a blind
   * facing an all-in for less) and after the others fold to that same spot.
   */
  private soleLiveSeatCoversEveryAllIn(): boolean {
    const active = this.getActivePlayers();
    const live = active.filter((p) => !p.is_all_in);
    const allIn = active.filter((p) => p.is_all_in);
    if (live.length !== 1 || allIn.length === 0) return false;
    const mine = live[0].bet ?? 0;
    return allIn.every((p) => (p.bet ?? 0) <= mine + 0.005);
  }

  /**
   * The seats that post the blinds this hand. ONE derivation, read by
   * postBlinds and by the preflop first-to-act branch of setNextPlayer, which
   * used to be two copies of the same walk.
   *
   * THE DEAD BUTTON AT EVERY TABLE SIZE (2026-09-25, TDA Rule 30): a
   * tournament hand arrives with `config.blindSeats`, decided by the engine's
   * rotation, and those seats are used as given. The small blind there can be
   * DEAD (null: the seat that posted the big blind last hand has emptied, so
   * nobody posts it, returned here as -1 so no seat matches) and the button
   * can sit on an empty seat. Neither can be derived from the button, which
   * is why the hand is told. Without it, the walk: heads-up the button IS the
   * small blind, otherwise the small blind is the next active seat clockwise
   * and the big blind the one after.
   */
  private blindSeatsForHand(): { sbSeat: number; bbSeat: number } {
    const told = this.config.blindSeats;
    if (told && Number.isFinite(told.bigBlind) && told.bigBlind > 0) {
      const sbSeat =
        told.smallBlind !== null && Number.isFinite(told.smallBlind) && told.smallBlind > 0
          ? told.smallBlind
          : -1;
      return { sbSeat, bbSeat: told.bigBlind };
    }
    const isHeadsUp = this.getActivePlayers().length === 2;
    const sbSeat = isHeadsUp
      ? this.state.dealerSeat
      : this.getNextActiveSeat(this.state.dealerSeat);
    return { sbSeat, bbSeat: this.getNextActiveSeat(sbSeat) };
  }

  /**
   * The seats this hand posted its blinds from, recorded once by postBlinds:
   * the small blind seat (null when it is DEAD, or no seat holds it) and the
   * big blind seat. Null until the blinds are posted, and on a hand that posts
   * none (a bomb pot). blindSeatsForHand itself cannot be asked later: its
   * walk reads the active (unfolded) players, which change during the hand.
   */
  private postedBlindSeats: { smallBlind: number | null; bigBlind: number } | null = null;

  /** The posted blind seats for the decision state (HorseGameStateV2.blindSeats). */
  public getBlindSeatsSnapshot(): { smallBlind: number | null; bigBlind: number } | null {
    return this.postedBlindSeats ? { ...this.postedBlindSeats } : null;
  }

  private postBlinds(): void {
    const { smallBlind, bigBlind } = this.config;
    const activePlayers = this.getActivePlayers();
    if (activePlayers.length < 2) return;

    const { sbSeat, bbSeat } = this.blindSeatsForHand();
    // Seats, not who paid: a killer posting the kill blind in place of a blind,
    // or a short stack all-in for less, still holds that blind's position.
    if (this.state.players.some((p) => p.seat === bbSeat)) {
      this.postedBlindSeats = {
        smallBlind: sbSeat > 0 && this.state.players.some((p) => p.seat === sbSeat) ? sbSeat : null,
        bigBlind: bbSeat,
      };
    }

    // Individual antes precede live blinds. A short ante is all-in for that
    // contribution only; the table-wide BBA below keeps its BB-first policy.
    if (this.config.ante && !this.config.bigBlindAnte) {
      for (const player of this.state.players.filter((p) => !p.is_sitting_out)) {
        const amount = Math.min(this.config.ante, player.stack);
        player.totalInvested += amount;
        player.deadInvested = (player.deadInvested ?? 0) + amount;
        player.individualAnteInvested = amount;
        player.stack -= amount;
        this.state.pot += amount;
        if (player.stack === 0) player.is_all_in = true;
      }
    }

    /* KILL POT (kill-v1): the killer posts a LIVE kill blind. A killer who is
       already the small or big blind posts ONLY the kill blind, in place of
       that blind - one live contribution - so their ordinary blind is skipped
       below and the other blind posts normally. The constructor has already
       dropped a kill whose killer is not dealt in. */
    const kill = this.config.killPot;
    const killer = kill
      ? this.state.players.find(
          (p) => p.seat === kill.killerSeat && p.user_id === kill.killerUserId && !p.is_sitting_out
        )
      : undefined;
    const killerSeat = killer ? killer.seat : -1;

    const foundSbPlayer = this.state.players.find((p) => p.seat === sbSeat);
    const sbPlayer = foundSbPlayer && foundSbPlayer.seat !== killerSeat ? foundSbPlayer : undefined;
    if (sbPlayer) {
      const sbAmount = Math.min(smallBlind, sbPlayer.stack);
      sbPlayer.bet = sbAmount;
      sbPlayer.totalInvested += sbAmount;
      sbPlayer.stack -= sbAmount;
      this.state.pot += sbAmount;
      if (sbPlayer.stack === 0) sbPlayer.is_all_in = true;
    }

    const foundBbPlayer = this.state.players.find((p) => p.seat === bbSeat);
    const bbPlayer = foundBbPlayer && foundBbPlayer.seat !== killerSeat ? foundBbPlayer : undefined;
    if (bbPlayer) {
      const bbAmount = Math.min(bigBlind, bbPlayer.stack);
      bbPlayer.bet = bbAmount;
      bbPlayer.totalInvested += bbAmount;
      bbPlayer.stack -= bbAmount;
      this.state.pot += bbAmount;
      // Bible V8 §4.2 / §7.2 — the price to enter is the BIG BLIND, not what
      // the big blind could afford.
      //
      // This used to be `= bbAmount`, i.e. min(bigBlind, stack). A big blind
      // all-in for less than a full blind therefore made the hand cheaper for
      // everyone behind them: with a 1.00 BB and a 0.40 stack, currentBet
      // became 0.40 and the whole table entered for 0.40. The short blind is
      // all-in for less and can only win what they matched — that is what the
      // side pots are for — but the price for everyone else does not move.
      //
      // Worse, when the BB's stack was below the SMALL blind the bet level
      // ended up BELOW an already-posted live bet: SB posts 0.50, BB is all-in
      // for 0.20, currentBet = 0.20, so the SB's toCall is −0.30. `call` then
      // runs Math.min(negative, stack), which ADDS to the caller's stack and
      // SUBTRACTS from the pot — a call that mints chips.
      //
      // Math.max keeps this monotonic: the level can only ever be raised by a
      // blind, never lowered. The straddle block below deliberately raises it
      // further.
      this.state.currentBet = Math.max(this.state.currentBet, bigBlind);
      if (bbPlayer.stack === 0) bbPlayer.is_all_in = true;
    }

    // Record the normal blind deficit once, before extra posts and straddles.
    // This changes only the pot-limit wager ceiling, never pot or eligibility.
    // A DEAD small blind (sbSeat -1) is not a short post: no seat owes it, so
    // it adds nothing to the ceiling.
    const smallBlindDeficit = sbSeat > 0 ? smallBlind - (sbPlayer?.bet ?? 0) : 0;
    this.state.potLimitBlindAdjustment =
      Math.round((smallBlindDeficit + (bigBlind - (bbPlayer?.bet ?? 0))) * 100) / 100;

    // Bible V8 §4.2: Dead blinds — players returning from sit-out post SB+BB (SB is dead money)
    // ONE ENTRY CHARGE PER SEAT (2026-11-15, hand #59634000). A seat listed
    // under BOTH deadBlinds and bbOnlyPosts was billed twice: the dead-blind
    // block took a dead SB plus a live BB, then the post-to-enter block took a
    // second BB and OVERWROTE `bet` instead of adding to it. The player was
    // out 2.5 BB with only 1 BB counted toward the call. Whatever a caller
    // lists, a seat is billed ONE entry charge, a repeated entry included, and
    // a seat named on both lists is billed the entry post: it is posting to
    // enter, so it has never been dealt here and has missed nothing.
    const entryCharged = new Set<number>();
    const postingToEnter = new Set((this.config.bbOnlyPosts ?? []).map((b) => b.seat));
    if (this.config.deadBlinds && this.config.deadBlinds.length > 0) {
      for (const db of this.config.deadBlinds) {
        const dbPlayer = this.state.players.find((p) => p.seat === db.seat);
        if (
          dbPlayer &&
          !entryCharged.has(dbPlayer.seat) &&
          !postingToEnter.has(dbPlayer.seat) &&
          !dbPlayer.is_sitting_out &&
          dbPlayer.seat !== sbSeat &&
          dbPlayer.seat !== bbSeat &&
          dbPlayer.seat !== killerSeat
        ) {
          entryCharged.add(dbPlayer.seat);
          // Dead SB goes straight to pot (dead money, not a live bet)
          const deadSBAmount = Math.min(smallBlind, dbPlayer.stack);
          dbPlayer.totalInvested += deadSBAmount;
          dbPlayer.deadInvested = (dbPlayer.deadInvested ?? 0) + deadSBAmount;
          dbPlayer.stack -= deadSBAmount;
          this.state.pot += deadSBAmount;
          // Live BB — counts as their current bet
          if (dbPlayer.stack > 0) {
            const liveBBAmount = Math.min(bigBlind, dbPlayer.stack);
            dbPlayer.bet = liveBBAmount;
            dbPlayer.totalInvested += liveBBAmount;
            dbPlayer.stack -= liveBBAmount;
            this.state.pot += liveBBAmount;
          }
          if (dbPlayer.stack === 0) dbPlayer.is_all_in = true;
        }
      }
    }

    // AUDIT FIX 2026-07-19: "Post BB to enter" — new players post ONLY a live
    // BB (no dead SB). They act on it like a normal blind.
    if (this.config.bbOnlyPosts && this.config.bbOnlyPosts.length > 0) {
      for (const bp of this.config.bbOnlyPosts) {
        const p = this.state.players.find((pl) => pl.seat === bp.seat);
        if (
          p &&
          !entryCharged.has(p.seat) &&
          p.seat !== sbSeat &&
          p.seat !== bbSeat &&
          p.seat !== killerSeat &&
          !p.is_sitting_out
        ) {
          entryCharged.add(p.seat);
          const amt = Math.min(bigBlind, p.stack);
          p.bet = amt;
          p.totalInvested += amt;
          p.stack -= amt;
          this.state.pot += amt;
          if (p.stack === 0) p.is_all_in = true;
        }
      }
    }

    /* The kill blind itself. Live: it is the killer's bet, and it is the
       preflop bet level - currentBet = max(big blind, kill blind) - and the
       first preflop wager for the cap (fixedLimitStreetBounds starts the
       preflop level at the street bet, which on a kill hand IS the kill
       blind). A short killer is all in for their stack; the level stays the
       full kill blind, exactly as a short big blind leaves the level at the
       full big blind, so nobody else's price moves and no chips are made. */
    if (kill && killer) {
      const killAmount = Math.min(kill.killBlind, killer.stack);
      killer.bet = killAmount;
      killer.totalInvested += killAmount;
      killer.stack -= killAmount;
      this.state.pot += killAmount;
      if (killer.stack === 0) killer.is_all_in = true;
      this.state.currentBet = Math.max(this.state.currentBet, bigBlind, kill.killBlind);
      this.state.lastRaise = kill.smallBet;
      this.state.minRaise = kill.smallBet;
    }

    /**
     * FORCED MONEY, SNAPSHOT ONE OF THREE (2026-08-27).
     *
     * Everything posted above — small blind, big blind, dead blinds, "post BB
     * to enter" — went into the pot and into `totalInvested` and into NO
     * action record. Neither did the antes and straddles below. `actions` is
     * the only per-hand log that is persisted, so every consumer that tries to
     * rebuild a pot, an investment or a stack from `hand_history` is short by
     * exactly the forced money, on every hand that has any.
     *
     * That is not theoretical: reconstructing the 4,000 most recent live hands
     * lands on the stored `pot_size` on 99.18%, and every miss is a hand with
     * an ante or a straddle. Those are the hands where the rundown has to drop
     * its stack column rather than draw one that is wrong.
     *
     * Rather than instrument six separate posting branches — and miss the
     * seventh someone adds later — the totals are SNAPSHOT at three points and
     * differenced. `totalInvested` is zero at the top of the hand and nobody
     * has acted voluntarily yet, so at this line it is precisely the blind
     * money, after the ante block it is blinds + antes, and after the straddle
     * block it is all three. A new posting path lands in whichever bucket it
     * sits between and is recorded whether or not anyone remembered to.
     */
    const investedSnapshot = (): Map<number, { total: number; dead: number }> =>
      new Map(
        this.state.players.map((p) => [
          p.seat,
          {
            total: Math.round((p.totalInvested ?? 0) * 100) / 100,
            dead: Math.round((p.deadInvested ?? 0) * 100) / 100,
          },
        ])
      );
    const afterBlinds = investedSnapshot();
    // The history buckets remain blinds, then antes, regardless of payment
    // priority. Subtract the individual ante already paid from the blind bucket.
    for (const p of this.state.players) {
      const blind = afterBlinds.get(p.seat)!;
      const ante = p.individualAnteInvested ?? 0;
      blind.total = Math.round((blind.total - ante) * 100) / 100;
      blind.dead = Math.round((blind.dead - ante) * 100) / 100;
    }

    // The big-blind SEAT fronts the table ante. A killer in that seat posts the
    // kill blind in place of the blind, not in place of the ante.
    const bbaPlayer = bbPlayer ?? foundBbPlayer;
    if (this.config.ante && this.config.bigBlindAnte && bbaPlayer) {
      // The BB fronts the whole table. Unlike an individual ante, this stays
      // shared dead money and is paid from the stack remaining after the blind.
      const totalBBA = bigBlindAnteTotal(
        this.config.ante,
        activePlayers.length,
        this.config.bigBlind
      );
      const bbaAmount = Math.min(totalBBA, bbaPlayer.stack);
      bbaPlayer.totalInvested += bbaAmount;
      bbaPlayer.deadInvested = (bbaPlayer.deadInvested ?? 0) + bbaAmount;
      bbaPlayer.stack -= bbaAmount;
      this.state.pot += bbaAmount;
      if (bbaPlayer.stack === 0) bbaPlayer.is_all_in = true;
    }

    /** FORCED MONEY, SNAPSHOT TWO OF THREE: blinds + antes. */
    const afterAntes = investedSnapshot();

    // Bible V8 §4.4: Post straddles after blinds/antes
    this.postedStraddles = [];
    if (this.config.straddles && this.config.straddles.length > 0) {
      for (const straddle of this.config.straddles) {
        const straddler = this.state.players.find((p) => p.seat === straddle.seat);
        if (straddler && !straddler.is_sitting_out && straddler.stack >= straddle.amount) {
          const straddleAmount = Math.min(straddle.amount, straddler.stack);
          this.postedStraddles.push({ seat: straddler.seat, amount: straddleAmount });
          straddler.bet = straddleAmount;
          straddler.totalInvested += straddleAmount;
          straddler.stack -= straddleAmount;
          this.state.pot += straddleAmount;
          this.state.currentBet = straddleAmount;
          // AUDIT FIX 2026-07-19: the straddle is a live blind that raises the
          // BB — the minimum raise is to DOUBLE the straddle (4×BB for a 2×BB
          // straddle). Track lastRaise/minRaise = straddle amount so the raise
          // floor is currentBet + straddle (was left at BB → only 3×BB).
          this.state.lastRaise = straddleAmount;
          this.state.minRaise = straddleAmount;
          // Straddle is live — straddler can raise when action comes back (§4.4)
          if (straddler.stack === 0) straddler.is_all_in = true;

          // Phase X5 (2026-04-29) — Bible V8 §1.16 discrete event so the
          // client can render the "STRADDLE" tag + chip-to-pot animation
          // without inferring it from a state-snapshot diff.
          this.emit({
            type: 'STRADDLE_POSTED',
            seat: straddle.seat,
            amount: straddleAmount,
            user_id: straddler.user_id,
          } as never);
        }
      }
    }

    this.emit({ type: 'POT_UPDATE', pot: this.state.pot, pots: this.state.pots });

    // Bible V8 §1.16 (Real-Time Law) — emit a BLINDS_POSTED event so the
    // ServerTableEngine can re-emit it to the WS hub for the chip-to-pot
    // animation. The client must NOT need to diff the snapshot to discover
    // the SB/BB went into the pot.
    const blindsPostings: Array<{ seat: number; type: string; amount: number }> = [];
    if (sbPlayer) {
      const sbAmount = Math.min(smallBlind, sbPlayer.bet); // bet has been set to actual paid
      if (sbAmount > 0)
        blindsPostings.push({ seat: sbSeat, type: 'small_blind', amount: sbAmount });
    }
    if (bbPlayer) {
      const bbAmount = Math.min(bigBlind, bbPlayer.bet);
      if (bbAmount > 0) blindsPostings.push({ seat: bbSeat, type: 'big_blind', amount: bbAmount });
    }
    if (kill && killer) {
      const killAmount = Math.min(kill.killBlind, killer.bet);
      if (killAmount > 0)
        blindsPostings.push({ seat: killer.seat, type: 'kill_blind', amount: killAmount });
    }
    if (blindsPostings.length > 0) {
      this.emit({ type: 'BLINDS_POSTED', postings: blindsPostings } as any);
    }

    /**
     * FORCED MONEY, SNAPSHOT THREE OF THREE, and the event that records it.
     *
     * Separate from BLINDS_POSTED on purpose. That event drives the client's
     * chip-to-pot animation and carries only the SB and BB; adding nine ante
     * postings to it would change what every table animates. This one is for
     * the hand record and nothing else — ServerTableEngineHandEvents turns it
     * into `actions` entries and does not re-emit it to the hub.
     */
    const afterStraddles = investedSnapshot();
    const forced: Array<{
      seat: number;
      userId: string;
      kind: string;
      amount: number;
      /**
       * DEAD money is in the pot but is NOT part of the live bet level, so it
       * never counts toward a call and must never be differenced against a
       * raise-TO level. An ante is always dead; so is the small blind half of
       * a dead blind. Getting this wrong understates every raise made by a
       * player who posted an ante, which is every player in a tournament.
       */
      dead: boolean;
    }> = [];
    const straddleSeats = new Set((this.config.straddles ?? []).map((s) => s.seat));
    const round2 = (n: number) => Math.round(n * 100) / 100;
    const zero = { total: 0, dead: 0 };

    for (const p of this.state.players) {
      const b = afterBlinds.get(p.seat) ?? zero;
      const a = afterAntes.get(p.seat) ?? zero;
      const s = afterStraddles.get(p.seat) ?? zero;

      const push = (kind: string, amount: number, dead: boolean) => {
        if (amount > 0) forced.push({ seat: p.seat, userId: p.user_id, kind, amount, dead });
      };

      // Blind bucket. `post` covers a dead blind and a "post BB to enter" —
      // forced, but neither of the two named blinds.
      // The killer's live post is the kill blind, whichever seat they hold.
      const blindKind =
        p.seat === killerSeat
          ? 'kill_blind'
          : p.seat === sbSeat
            ? 'sb'
            : p.seat === bbSeat
              ? 'bb'
              : 'post';
      push(blindKind, round2(b.total - b.dead), false);
      push('post', b.dead, true);

      // Ante bucket. Dead by definition, live only if some future path puts
      // non-dead money here — in which case it is recorded rather than lost.
      push('ante', round2(a.dead - b.dead), true);
      push('ante', round2(a.total - b.total - (a.dead - b.dead)), false);

      // Straddle bucket. A straddle is a live blind: it raises the bet level.
      push(straddleSeats.has(p.seat) ? 'straddle' : 'post', round2(s.total - a.total), false);
    }

    if (forced.length > 0) {
      this.emit({ type: 'FORCED_BETS_POSTED', postings: forced });
    }

    // AUDIT V6: snap chips after all posting (blinds/dead blinds/straddles)
    this.snapChips();
  }

  private postBombPotAntes(): void {
    const { bigBlind, bombPot } = this.config;
    if (!bombPot) return;
    // BOMB POT STANDARDIZATION 2026-08-27 (spec §3): FIXED ante mode — a
    // positive anteFixed overrides the BB multiple. Both resolve to the same
    // equal forced contribution from every locked participant (BP-ANTE-01).
    /**
     * ROUNDED TO THE CENT BEFORE ANYBODY IS CHARGED (2026-08-29).
     *
     * This was `bigBlind * bombPot.anteMultiplier`, raw, and it is the only
     * forced-money path in the engine that did not round. Every sibling does:
     * postBlinds takes cent-granular blinds from the row and round2s the
     * recorder, the BBJ fee is `Math.round(bigBlind * feeBB * 100) / 100`, and
     * returnUncalledBet rounds every term it touches.
     *
     * Two things went wrong without it.
     *
     * The multiplier slider steps by 0.5 (min 1, max 10), so at micro stakes
     * the product is a fraction of a cent — a 0.05 big blind at 1.5x is 0.075.
     * snapChips() then rounds each player's stack and totalInvested
     * INDEPENDENTLY of state.pot, so N players each paying half a cent leaves
     * `pot != sum(totalInvested)` and the table's chips no longer conserve.
     * verifyStreetIntegrity would have caught it as a critical financial
     * alert, which is presumably why nobody has seen it yet — loud, but still
     * a hand that should never have been dealt.
     *
     * And even at cent-legal multiples, binary floats produce dust: 0.1 * 3 is
     * 0.30000000000000004. snapChips cleans the engine's own state but not the
     * number that ESCAPES — anteAmount and every posting are emitted raw in
     * BOMB_POT_TRIGGERED and FORCED_BETS_POSTED, so that dust landed verbatim
     * in the persisted actions log and in hand_history.bomb_pot.ante_amount.
     *
     * Rounding here fixes both, because this is the single value both the
     * charge and the announcement are derived from.
     */
    /* AND TO THE UNIT, NOT ONLY TO THE CENT (2026-09-12). A cent is the
       indivisible unit of a chip and half of a Diamond, and the multiplier
       slider steps by 0.5, so 1.5x a one Diamond blind is one and a half
       Diamonds - a forced bet the hand guard refuses, from a table that has
       already dealt. The boundary refuses a row whose ante could not be whole;
       this is the second half of the same rule, at the single value both the
       charge and the announcement are derived from. */
    const anteUnitCents = this.config.isTournament || this.config.asset === 'diamonds' ? 100 : 1;
    const anteAmount =
      (Math.round(
        ((bombPot.anteFixed && bombPot.anteFixed > 0
          ? bombPot.anteFixed
          : bigBlind * bombPot.anteMultiplier) *
          100) /
          anteUnitCents
      ) *
        anteUnitCents) /
      100;

    const dealtIn = this.state.players.filter((p) => !p.is_sitting_out);

    // DOUBLE-BOARD BOMB POT 2026-08-20 / TRIPLE-BOARD 2026-08-27: activate as
    // many boards as the deck can cover — every player's hole cards plus FIVE
    // board cards per board. Downgrade stepwise (3 → 2 → 1) rather than
    // exhausting the deck mid-hand: a 9-handed PLO5 table (45 hole cards)
    // quietly plays a single board; a 7-handed PLO6 table (42 hole cards)
    // plays two of a requested three. The short-deck 36-card deck is covered
    // by the same arithmetic.
    const requestedBoards: 1 | 2 | 3 = bombPot.boardCount ?? (bombPot.doubleBoard ? 2 : 1);
    if (requestedBoards >= 2) {
      // 2026-08-29: was `gameVariant === 'short_deck' ? 36 : 52`, a sixth copy
      // of a fact VariantRules owns. Currently equivalent, but the sibling
      // check in ServerTableEngineDealing already calls deckSizeFor and this
      // same file uses isShortDeckVariant two hundred lines below — one more
      // literal is one more place a new short-deck spelling gets a 52-card
      // deck and a bomb pot that exhausts it mid-hand.
      const deckSize = deckSizeFor(this.config.gameVariant);
      const holeCardsNeeded = dealtIn.length * this.getCardsPerPlayer();
      let boards = requestedBoards;
      while (boards > 1 && holeCardsNeeded + 5 * boards > deckSize) {
        boards = (boards - 1) as 1 | 2 | 3;
      }
      this.activeBoardCount = boards;
      if (boards < requestedBoards) {
        console.warn(
          `[HandController] ${requestedBoards}-board bomb pot downgraded to ${boards} board(s): ` +
            `${dealtIn.length} players × ${this.getCardsPerPlayer()} cards + ${5 * requestedBoards} board > ${deckSize}`
        );
      }
    } else {
      this.activeBoardCount = 1;
    }

    // Per-seat postings for the client's ante-chip presentation. Built as we
    // mutate so the amounts reflect what each player actually paid.
    const postings: Array<{ seat: number; userId: string; amount: number }> = [];

    for (const player of dealtIn) {
      // BP-ANTE-03 (spec §5.2): a stack shorter than the bomb ante posts
      // everything it has and is all-in — side pots come from the normal
      // contribution-layer algorithm, never a bespoke "partial participation".
      // A short stack pays what it has, and a stack is already cent-exact, so
      // rounding the min again costs nothing and closes the case where a
      // future change makes stacks fractional.
      const actualAnte = Math.round(Math.min(anteAmount, player.stack) * 100) / 100;
      player.totalInvested += actualAnte;
      player.stack -= actualAnte;
      this.state.pot += actualAnte;
      if (player.stack === 0) player.is_all_in = true;
      if (actualAnte > 0) {
        postings.push({ seat: player.seat, userId: player.user_id, amount: actualAnte });
      }
    }

    this.state.currentBet = 0;
    // AUDIT V6: snap chips after ante collection
    this.snapChips();
    // DEAD-WIRING FIX 2026-08-15: announce the bomb pot. Without this the only
    // thing the client saw was a POT_UPDATE — an unexplained ante off every
    // stack, then a hand that inexplicably began on the flop.
    this.emit({
      type: 'BOMB_POT_TRIGGERED',
      anteAmount,
      // POLISH 2026-08-28: in FIXED-ante mode the multiple did not set the
      // price, so reporting it made the overlay caption a lie — "Everyone
      // Antes 7 (2x BB)" on a 1/2 table. Zero here means "fixed amount" and
      // the caption shows the amount alone.
      bbMultiplier: bombPot.anteFixed && bombPot.anteFixed > 0 ? 0 : bombPot.anteMultiplier,
      doubleBoard: this.multiBoardActive,
      boardCount: this.activeBoardCount,
      triggerReason: bombPot.triggerReason,
      postings,
    });
    // FORCED MONEY ON THE RECORD (2026-08-27, extends #1477): bomb antes are
    // forced money like any blind or ante, and postBlinds' snapshot-diff
    // recorder never runs on a bomb hand — without this emit every bomb hand's
    // persisted `actions` log was short by the entire starting pot. Dead
    // money: a bomb ante is in the pot but there is no preflop bet level for
    // it to count toward.
    if (postings.length > 0) {
      this.emit({
        type: 'FORCED_BETS_POSTED',
        postings: postings.map((p) => ({
          seat: p.seat,
          userId: p.userId,
          kind: 'bomb_ante',
          amount: p.amount,
          dead: true,
        })),
      });
    }
    this.emit({ type: 'POT_UPDATE', pot: this.state.pot, pots: this.state.pots });
  }

  private dealHoleCards(): void {
    const cardsPerPlayer = this.getCardsPerPlayer();
    const deck = this.state.deck as unknown as Deck;

    for (const player of this.state.players.filter((p) => !p.is_sitting_out)) {
      player.cards = deck.deal(cardsPerPlayer);
      this.emit({ type: 'CARDS_DEALT', seat: player.seat, cards: player.cards });
      // Phase X5 (2026-04-29) — Bible V8 §1.16 hole_cards_dealt private event.
      // ServerTableEngine fans this through to the WS hub as a per-user
      // private message (NOT a public broadcast — only the holder sees the
      // values; spectators see a count-only mask).
      this.emit({
        type: 'HOLE_CARDS_DEALT',
        seat: player.seat,
        user_id: player.user_id,
        cards: player.cards,
        card_count: player.cards.length,
      } as never);
    }
  }

  private getCardsPerPlayer(): number {
    // 2026-08-23: this was a switch whose `default: return 2` silently made any
    // variant it had not been taught a Hold'em game. `flo8` is four cards and
    // would have been dealt two. VariantRules is the one table now — see the
    // header there for the five copies of this fact that used to exist.
    return holeCardCount(this.config.gameVariant);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Player Actions
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * AUDIT V6 (2026-07-24, Bible V8 §2.6): snap every chip value to exact
   * cents. Individual amounts are always whole cents by rule, but repeated
   * float += / -= accumulates IEEE 754 representation error (live example:
   * an all-in recorded as 171.64999999999998). Drift is ~1e-13 per op —
   * nine orders of magnitude below the half-cent snap threshold — so this
   * is lossless and preserves chip conservation by construction. Called at
   * every mutation choke point so stacks, bets, the pot, and every recorded
   * action amount stay clean for the DB, the clients, and the horse logic.
   */
  private snapChips(): void {
    const r = (n: number) => Math.round(n * 100) / 100;
    for (const p of this.state.players) {
      p.stack = r(p.stack);
      p.bet = r(p.bet);
      p.totalInvested = r(p.totalInvested ?? 0);
    }
    this.state.pot = r(this.state.pot);
    this.state.currentBet = r(this.state.currentBet);
  }

  performAction(
    seat: number,
    action: ActionType,
    amount?: number,
    origin: AcceptedActionOrigin = 'unknown',
    onAccepted?: (record: Readonly<ActionRecord>) => void,
    /** Why the engine made this action, on a forced row only (2026-12-06). */
    autoReason?: string
  ): boolean {
    if (this.weeklyClock.has('hand') || !this.originalActuationAllowed()) return false;
    return this.performBettingAction(seat, action, amount, origin, onAccepted, autoReason);
  }

  /** Only ordered actions advance the current decision identity. */
  getDecisionActionCount(): number {
    return this.state.actionHistory.length;
  }

  /** Compatibility door: a fold always belongs to the current actor. */
  performImmediateFold(
    seat: number,
    origin: AcceptedActionOrigin = 'player',
    onAccepted?: (record: Readonly<ActionRecord>) => void
  ): boolean {
    return this.performAction(seat, 'fold', undefined, origin, onAccepted);
  }

  private performBettingAction(
    seat: number,
    action: ActionType,
    amount?: number,
    origin: AcceptedActionOrigin = 'unknown',
    onAccepted?: (record: Readonly<ActionRecord>) => void,
    autoReason?: string
  ): boolean {
    /* A TOURNAMENT CHIP IS WHOLE, LIKE A DIAMOND (launch audit 2026-10-05).
       Every place this controller splits or rounds already treats a
       tournament chip as one unit (chipUnit, the ante unit, the odd-chip
       rule). Only this door did not, so a 2.5x preset facing 75 put 187.5 on
       the felt and stacks and pots carried half chips from then on. */
    if (
      (this.config.asset === 'diamonds' || this.config.isTournament) &&
      amount !== undefined &&
      !Number.isSafeInteger(amount)
    ) {
      return false;
    }
    // Crazy Pineapple's discard is a simultaneous, non-betting round. The
    // ordinary turn pointer is deliberately parked while it is open, but this
    // guard is the authoritative backstop: a late turn timer, delayed horse
    // callback, or reconnect re-arm must never turn a check/fold into a discard
    // or advance the hand with a live seat still holding three cards.
    if (this.state.stage === 'pineapple_discard') return false;
    const player = this.state.players.find((p) => p.seat === seat);
    if (!player || seat !== this.state.currentPlayerSeat) return false;
    // 2026-08-15 BACKSTOP: a folded, all-in or sitting-out seat can never act,
    // whatever currentPlayerSeat claims. Without this, any stale turn pointer
    // lets an automated path (watchdog force-action, disconnect auto-action, a
    // late horse timer) push a legal-looking check/fold from a player who is
    // not in the decision. This is the authoritative guard; every caller that
    // trusts currentPlayerSeat is now safe by construction.
    if (player.is_folded || player.is_all_in || player.is_sitting_out) return false;

    // ── ALL-IN-OR-FOLD (2026-08-22 parity) ──────────────────────────────────
    // Preflop the only actions are fold or all-in; the BB (or anyone owing
    // nothing) may check when unraised. Bet/raise/call are rejected outright —
    // this is the authoritative server enforcement, getAvailableActions is
    // only the menu. Postflop needs no restriction: with every live player
    // all-in or folded preflop, no postflop decision exists.
    if (this.config.allInOrFold && this.state.stage === 'preflop') {
      const owesNothing = this.state.currentBet - player.bet <= 0;
      const aofLegal =
        action === 'fold' || action === 'all_in' || (action === 'check' && owesNothing);
      if (!aofLegal) return false;
    }

    // Bible V8 §4.14: PLO variants use pot-limit betting; flh/flo8 use
    // fixed-limit (2026-08-23). `buildBettingState` is the one place that
    // decides which — the nine copies of `startsWith('plo')` are gone.
    const bettingState = this.buildBettingState(player);

    // Only the ALL-IN BUTTON gets the "counts as a call" treatment below. A
    // `raise`/`bet` with an explicit amount that is illegal stays rejected.
    const requestedAllIn = action === 'all_in';

    const clamped = this.clampToStructure(player, action, amount, bettingState);
    let effAction: ActionType = clamped.action;
    let effAmount = clamped.amount;

    // FIX-A1 2026-07-19 (Bible V8 §4.14 / TDA Rule 44): a `raise` that cannot
    // legally reopen betting is illegal — e.g. a player who already acted and
    // now faces only a sub-full-raise all-in may call or fold, not re-raise.
    // This is the authoritative server enforcement; getAvailableActions hides
    // the button. An all-in that exceeds the call is also a raise, never an
    // exemption.
    const isLegalWager = (a: ActionType, amt: number | undefined): boolean => {
      if (!validateAction(a, amt, player.stack, bettingState).valid) return false;
      const raisesBet =
        a === 'raise' || (a === 'all_in' && player.stack > bettingState.toCall + 0.005);
      return !(raisesBet && !this.canReopenBetting(player));
    };

    if (!isLegalWager(effAction, effAmount)) {
      // ── Owner ruling 2026-10-04 (live tournament play) ────────────────────
      // "IF A PLAYER IS FACING A LARGE BET, AND CLICKS 'ALL IN' INSTEAD OF CALL
      //  THE BET, (EVEN IF THEY ARE LAST ACTION) THE 'ALL IN' CLICK COUNTS AS A
      //  'CALL'. IT CURRENTLY SILENTLY FAILS, AND FORCES YOU TO CLICK CALL.
      //  EITHER ONE SHOULD WORK."
      //
      // This used to `return false`: a covered player who may not reopen
      // betting (TDA 44/47), or whose pot-limit shove clamps to a raise that
      // is below a full raise, pressed ALL IN and nothing happened. The shove
      // cannot be a raise there, so it is executed as the passive action the
      // seat is entitled to: a plain CALL of exactly min(toCall, stack) — or a
      // CHECK when nothing is owed. From here on it IS that action: the switch
      // below runs the ordinary call/check case, so the record, history,
      // PLAYER_ACTION broadcast and accepted-action receipt all say `call`,
      // the rest of the stack stays behind, betting is not reopened, and
      // lastRaise/minRaise/lastAggressorSeat are untouched. Fixed limit has
      // done exactly this inside clampToStructure since 2026-08-23.
      //
      // The MENU is deliberately unchanged (getAvailableActions still withholds
      // all_in here): this is tolerance for a button press, not a new legal
      // shove, so nothing that chooses from the menu changes its semantics.
      if (!requestedAllIn) return false;
      const passive: ActionType = bettingState.toCall > 0 ? 'call' : 'check';
      // All-in-or-fold preflop has no call; the degrade never widens what the
      // table's own rules permit.
      if (this.config.allInOrFold && this.state.stage === 'preflop' && passive !== 'check') {
        return false;
      }
      if (!validateAction(passive, undefined, player.stack, bettingState).valid) return false;
      effAction = passive;
      effAmount = undefined;
    }
    action = effAction;
    amount = effAmount;

    let publicNode;
    try {
      publicNode = captureHorsePublicActionNode(
        this.config,
        this.state,
        this.getAuthoritativeActionState(player.user_id),
        this.getActiveBoardCount(),
        this.readPublicTournamentStage
      );
    } catch {
      // Learning metadata cannot veto an already validated poker action.
      publicNode = unavailablePublicActionNode('invalid_public_state');
    }

    let actualAmount = 0;
    let isFullRaiseFlag: boolean | undefined;
    // RaiseLadderAlarm.ts, measurement only: set by the wager cases below, read once after the record exists.
    let minimumRaise = false;
    let raisedTheBet = false;
    /* Read BEFORE the switch moves any chips: an all-in is a call when the
       whole stack is no more than what this seat had to call. */
    const callsTheBet =
      action === 'call' || (action === 'all_in' && player.stack <= bettingState.toCall + 0.005);
    if (this.state.stage === 'river') this.riverCalled.set(seat, callsTheBet);

    switch (action) {
      case 'fold':
        player.is_folded = true;
        break;
      case 'check':
        break;
      case 'call':
        actualAmount = Math.min(bettingState.toCall, player.stack);
        player.bet += actualAmount;
        player.totalInvested += actualAmount;
        player.stack -= actualAmount;
        this.state.pot += actualAmount;
        if (player.stack === 0) player.is_all_in = true;
        break;
      case 'bet':
      case 'raise': {
        actualAmount = amount!;
        // FIX 157: Bible V8 §4.14 — raiseSize must be the INCREMENT over the current bet level,
        // NOT the increment over the player's personal bet. Old code used player.bet which was
        // wrong when the player hadn't called yet (e.g., CO raising preflop with bet=0).
        // Correct: raiseSize = newBetLevel - previousBetLevel
        const raiseSize = actualAmount - this.state.currentBet;
        isFullRaiseFlag = raiseSize >= bettingState.minRaise - 0.005;
        minimumRaise =
          action === 'raise' && isFullRaiseFlag && raiseSize <= bettingState.minRaise + 0.005;
        raisedTheBet = true;
        if (raiseSize > this.state.lastRaise) this.state.lastRaise = raiseSize;
        // Bible V8 §4.14: Keep minRaise in sync — must be at least lastRaise or BB
        this.state.minRaise = Math.max(this.wagerUnit(), this.state.lastRaise);
        const chipsAdded = actualAmount - player.bet;
        player.totalInvested += chipsAdded;
        player.stack -= chipsAdded;
        this.state.pot += chipsAdded;
        player.bet = actualAmount;
        // The level only ever rises. validateAction refuses a raise at or
        // under the bet; this keeps the state true even if a caller skips it.
        this.state.currentBet = Math.max(this.state.currentBet, actualAmount);
        // Bible V8 §4.21: Track last aggressor for showdown reveal order
        this.state.lastAggressorSeat = seat;
        if (player.stack === 0) player.is_all_in = true;
        break;
      }
      case 'all_in':
        actualAmount = player.stack + player.bet;
        player.totalInvested += player.stack;
        this.state.pot += player.stack;
        player.bet += player.stack;
        player.stack = 0;
        player.is_all_in = true;
        // Bible V8 §4.14: Track whether this all-in constitutes a full raise
        // A short all-in (raise increment < lastRaise) does NOT reopen betting
        if (player.bet > this.state.currentBet) {
          const rs = player.bet - this.state.currentBet;
          isFullRaiseFlag = rs >= bettingState.minRaise - 0.005;
          minimumRaise =
            this.state.currentBet > 0 && isFullRaiseFlag && rs <= bettingState.minRaise + 0.005;
          raisedTheBet = true;
          if (isFullRaiseFlag) {
            this.state.lastRaise = rs;
            // Bible V8 §4.14: Keep minRaise in sync for full-raise all-ins
            this.state.minRaise = Math.max(this.wagerUnit(), this.state.lastRaise);
            // Bible V8 §4.21: Full-raise all-in counts as aggression for showdown order
            this.state.lastAggressorSeat = seat;
          }
          this.state.currentBet = player.bet;
        }
        break;
    }

    // AUDIT V6: snap chips + the recorded amount to exact cents (Bible V8 §2.6)
    this.snapChips();
    // A seat whose last chip went in is all-in, decided on the SNAPPED stack.
    // A whole-stack call priced from two cent values (toCall = 180.88 - 41.77
    // = 139.10999999999999 against a stack of 139.11) leaves a 1e-14 residue
    // that the `stack === 0` checks above miss; snapChips then rounds it to 0,
    // and the hand used to ask a seat with no chips and no all-in flag to act
    // again on the next street (canAct false, so the hand stalled).
    if (player.stack === 0 && !player.is_folded) player.is_all_in = true;
    actualAmount = Math.round(actualAmount * 100) / 100;

    const record: Readonly<ActionRecord> = Object.freeze({
      seat,
      userId: player.user_id,
      action,
      amount: actualAmount,
      timestamp: Date.now(),
      stage: this.state.stage,
      isFullRaise: isFullRaiseFlag,
      publicNode,
    });
    // Only worker history needs decision provenance. The retained receipt and
    // nested public event record share the original public action shape.
    // WHY THE ENGINE ACTED (2026-12-06): a server-made row says so, so the
    // table and the Timeout Report can tell a player what happened.
    this.state.actionHistory.push(
      action === 'fold' || origin === 'forced'
        ? Object.freeze({
            ...record,
            origin,
            ...(origin === 'forced' && autoReason ? { autoReason } : {}),
          })
        : record
    );

    // RaiseLadderAlarm.ts (measurement only): a larger raise, a short all in or a new street ends the run of
    // minimum raises; a minimum raise extends it and stamps this record. Fixed limit is not counted (every raise is
    // the minimum there, and the street is capped). Nothing here reads back into play.
    if (raisedTheBet && !isFixedLimitVariant(this.config.gameVariant)) {
      const run =
        this.minimumRaiseRun.stage === this.state.stage
          ? this.minimumRaiseRun
          : (this.minimumRaiseRun = { stage: this.state.stage, raisers: [] });
      if (minimumRaise) {
        run.raisers.push(player.user_id);
        retainRaiseLadder(record, {
          run: run.raisers.length,
          raisers: run.raisers,
          variant: String(this.config.gameVariant ?? ''),
        });
      } else run.raisers = [];
    }

    // Observe the exact clamped, validated and cent-snapped action before
    // broadcasts/advanceGame can change the current street or turn. A receipt
    // consumer cannot undo an action or interrupt the existing game lifecycle.
    try {
      onAccepted?.(record);
    } catch {
      /* Optional accounting must not change gameplay. */
    }

    // The stage travels WITH the action. This is the same value just written
    // to actionHistory above, so the persisted hand history and the
    // controller's own record agree by construction rather than by timing.
    this.emit({
      type: 'PLAYER_ACTION',
      seat,
      action,
      amount: actualAmount,
      stage: this.state.stage,
      record,
      publicNode,
      origin: ['player', 'pre_action', 'horse_policy', 'horse_fallback', 'forced'].includes(origin)
        ? origin
        : 'unknown',
      ...(origin === 'forced' && autoReason ? { autoReason } : {}),
    });
    this.emit({ type: 'POT_UPDATE', pot: this.state.pot, pots: calculatePots(this.state.players) });
    this.advanceGame();
    return true;
  }

  /**
   * FIX 120: Crazy Pineapple — player discards one of their 3 hole cards after the flop.
   * Called by ServerTableEngine when a player submits a discard action.
   * @param seat - The seat number of the player discarding
   * @param cardIndex - The index (0, 1, or 2) of the card to discard from their hand
   * @returns true if discard was accepted
   */
  performDiscard(seat: number, cardIndex: number): boolean {
    if (this.weeklyClock.has('hand') || !this.originalActuationAllowed()) return false;
    if (this.state.stage !== 'pineapple_discard') {
      return false; // Not in discard phase
    }
    if (!this.pineappleDiscardsRemaining.has(seat)) {
      return false; // Already discarded or not eligible
    }

    const player = this.state.players.find((p) => p.seat === seat);
    if (!player || player.is_folded) {
      this.pineappleDiscardsRemaining.delete(seat);
      this.checkPineappleDiscardsComplete();
      return true;
    }

    if (!player.cards || player.cards.length !== 3) {
      return false; // Invalid state — should have 3 cards
    }
    if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= player.cards.length) {
      return false; // Invalid card index
    }

    const originalCards = player.cards.map((card) => ({ ...card }));
    // Remove the selected card from the player's hand
    const discarded = player.cards.splice(cardIndex, 1);
    this.pineappleDiscardsRemaining.delete(seat);

    const record: Readonly<ActionRecord> = Object.freeze({
      seat,
      userId: player.user_id,
      action: 'discard',
      amount: 0,
      timestamp: Date.now(),
      stage: this.state.stage,
    });
    this.state.actionHistory.push(record);
    this.observeAcceptedPineappleDiscard(
      player,
      cardIndex,
      originalCards,
      discarded[0],
      this.state.communityCards,
      record
    );

    /* PHASE 4 2026-09-01: the card itself, to the seat that threw it and to
       nobody else. This event is consumed by the engine and written to the
       RLS-protected hand_discards table; it is never forwarded to the hub.
       `discarded` was already computed here and thrown away - the splice
       result has been unused since the variant shipped, which is why the
       replay could say "Discard" but never which card. */
    if (discarded[0]) {
      this.pineappleKnownDeadCards.set(seat, { ...discarded[0] });
      this.emit({ type: 'PINEAPPLE_DISCARDED', seat, card: discarded[0] });
    }

    /* PHASE 3 FOLLOW-UP 2026-08-31 - the discard has to be IN the hand's own
       action history, not only on the wire.
       
       `currentHandActions` (what becomes hand_history.actions) is appended from
       the PLAYER_ACTION event below, so the PERSISTED record has always had
       discards. `state.actionHistory` did not: nothing in performDiscard ever
       wrote to it, because only processAction does, and a discard does not go
       through processAction.
       
       That gap was invisible until Phase 3 gave the discard something to
       render. `getTableState()` publishes this array as `action_history`, and
       the client derives every seat's on-felt action label from it
       (mapEngineSnapshot.derivePerSeatLastAction, keyed on the CURRENT stage).
       With no record here, the very next snapshot of the discard round told the
       client that nobody had acted: the seat's "Discard" label appeared on the
       event and was wiped a moment later, and `lastAction` fell back to
       'discard' again on the next event - a fall-then-rise that re-triggers the
       toss animation, so a seat could throw the same card twice.
       
       Recorded with the same shape and the same stage as any other action, so
       it survives exactly as long as the round it belongs to and disappears
       when the street changes, like a check or a fold does. Every consumer of
       this array filters on stage and on bet/raise/all_in
       (isFixedLimitCapped, canReopenBetting, readInitiative,
       isBettingRoundComplete), so a zero-amount 'discard' on a stage none of
       them bet in is inert to all of them - and it makes the in-memory history
       agree with the persisted one, which is what HorseMind hydrates from. */
    // Emit discard action for logging
    this.emit({
      type: 'PLAYER_ACTION',
      seat,
      action: 'discard',
      amount: 0,
      stage: this.state.stage,
      record,
      publicNode: unavailablePublicActionNode('private_discard_choice'),
    });
    // Send updated cards to the player (secure per-player)
    this.emit({ type: 'CARDS_DEALT', seat, cards: [...player.cards] });

    this.checkPineappleDiscardsComplete();
    return true;
  }

  /**
   * FIX 120: Auto-discard for players who didn't respond in time.
   * Discards the last (3rd) card by default.
   */
  /**
   * @deprecated Dan 2026-08-21 made a missed discard a FOLD, not a random
   * throw-away. Kept only because older call sites and tests reference it;
   * the live expiry path calls foldForMissedDiscard().
   */
  autoDiscard(seat: number): boolean {
    if (this.weeklyClock.has('hand') || !this.originalActuationAllowed()) return false;
    return this.performDiscard(seat, 2); // Discard last card
  }

  /**
   * Dan 2026-08-21: "FOR PINEAPPLE, THIS NEEDS TO BE A FULL ROUND OF DISCARDS.
   * IF A PLAYER DOESN'T DISCARD IN THE AMOUNT OF TIME GIVEN, THEIR HAND IS
   * FOLDED."
   *
   * The old expiry path auto-discarded the LAST card, which is a random
   * discard dressed up as a decision: it silently kept playing a hand the
   * player never chose, and on 103 pineapple tables that ran every hand. A
   * discard is an ACTION - miss it and you are out of the pot, exactly like
   * missing a turn.
   *
   * Returns true when this call folded the seat.
   */
  foldForMissedDiscard(seat: number): boolean {
    if (this.weeklyClock.has('hand') || !this.originalActuationAllowed()) return false;
    if (this.state.stage !== 'pineapple_discard') return false;
    if (!this.pineappleDiscardsRemaining.has(seat)) return false;
    const player = this.state.players.find((p) => p.seat === seat);
    if (!player || player.is_folded) {
      this.pineappleDiscardsRemaining.delete(seat);
      return false;
    }

    player.is_folded = true;
    this.pineappleDiscardsRemaining.delete(seat);

    const record: Readonly<ActionRecord> = Object.freeze({
      seat,
      userId: player.user_id,
      action: 'fold',
      amount: 0,
      timestamp: Date.now(),
      stage: this.state.stage,
    });
    this.state.actionHistory.push(record);

    // Announce it the same way any fold is announced, so seats grey out and
    // the hand history records a fold rather than a phantom discard.
    this.emit({
      type: 'PLAYER_ACTION',
      seat,
      playerId: player.user_id,
      action: 'fold',
      amount: 0,
      stage: this.state.stage,
      record,
      publicNode: unavailablePublicActionNode('timeout_discard_fold'),
    } as unknown as HandEvent);

    // Everyone else folding to one player ends the hand here - there is no
    // flop to deal and no betting round to open.
    if (this.getActivePlayers().length <= 1) {
      this.pineappleDiscardsRemaining.clear();
      this.completeHand();
      return true;
    }

    this.checkPineappleDiscardsComplete();
    return true;
  }

  /**
   * Does this seat still owe a discard? (2026-08-31)
   *
   * The engine keeps its own per-seat DEADLINE map so a time bank can extend
   * one player without touching anyone else. That map can only ever be a cache
   * of this set, and there are three ways a seat leaves the round WITHOUT
   * passing through `submitDiscard`, which is the only place the engine used to
   * prune it:
   *
   *   - a HORSE discards by calling performDiscard directly (HorseLogic picks
   *     the card, ServerTableEngineRunout submits it);
   *   - an all-in seat is resolved by resolvePendingPineappleDiscards when the
   *     flop lands, because the round never opens for it;
   *   - a seat folded for missing the round is already gone from here.
   *
   * So the deadline map is reconciled against THIS on every sweep and before
   * every publish, and the engine can never announce or enforce a deadline for
   * a seat that has nothing left to decide.
   */
  public owesPineappleDiscard(seat: number): boolean {
    return this.pineappleDiscardsRemaining.has(seat);
  }

  /**
   * PHASE 3 2026-08-31 - the ONE timer this class owns, and why.
   *
   * `checkPineappleDiscardsComplete` used to call `advanceStage()` on the same
   * synchronous tick as the last discard, so the flop's betting round opened
   * over the top of a card that was still in the air. Every other cadence on
   * this platform is a named beat in `handCompletionSpec.ts`; the discard had
   * none, which is why the felt read as a pause followed by a jump.
   *
   * Everything about this is written so it can never park a hand at
   * `pineapple_discard`, which is the one catastrophic failure available here
   * (three pineapple tables run in production, and a hand stuck in the discard
   * stage never deals again):
   *
   *   - a zero/negative beat, or an environment with no usable setTimeout,
   *     advances SYNCHRONOUSLY, exactly as before;
   *   - the callback re-reads the stage, so an advance that happened by any
   *     other route in the meantime is a no-op rather than a double-advance;
   *   - `cancelPineappleSettle()` is called from `completeHand` and by the
   *     engine when it drops a controller, so a superseded hand's beat cannot
   *     fire into a live one;
   *   - `unref()` where the runtime has it, so a pending beat never holds a
   *     test process (or the server) open.
   */
  private pineappleSettleTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Drop a pending discard beat. Safe to call at any time and any number of
   * times. Public because the engine has to be able to call it when it
   * replaces or discards this controller.
   */
  public cancelPineappleSettle(): void {
    if (this.pineappleSettleTimer) {
      this.pineappleTimerCustody.clear(this.pineappleSettleTimer);
      this.pineappleSettleTimer = null;
    }
  }

  /**
   * Collapse a pending discard beat to nothing and open the street NOW.
   *
   * The beat is measured in WALL CLOCK, and there are drivers that have no
   * clock at all - HandFuzzer walks a whole hand inside one synchronous loop,
   * and its LIVENESS check (`no player to act and hand is not complete`) is a
   * real law: outside this one deliberate beat, a HandController that is
   * neither complete nor waiting on somebody is a hung table. A driver with
   * no clock collapses the beat here rather than the class pretending it does
   * not have one.
   *
   * Returns true when there was a beat to collapse.
   */
  public flushPineappleSettle(): boolean {
    if (this.weeklyClock.has('hand') || !this.originalActuationAllowed()) return false;
    if (!this.pineappleSettleTimer) return false;
    this.cancelPineappleSettle();
    if (this.state.stage !== 'pineapple_discard') return false;
    this.advanceStage();
    return true;
  }

  /**
   * Has the discard round finished - i.e. is there nobody left who owes one?
   *
   * The engine used to answer this by re-reading `stage !== 'pineapple_discard'`
   * immediately after `performDiscard`, which was true only because the
   * advance was synchronous. With the beat above in place the stage is still
   * `pineapple_discard` for DISCARD_SETTLE_MS after the last card is in, so
   * that reading would re-arm the fold sweep against seats that have already
   * acted. This is the question the engine actually meant to ask.
   */
  public allPineappleDiscardsIn(): boolean {
    return this.pineappleDiscardsRemaining.size === 0;
  }

  /** FIX 120: Check if all players have discarded; if so, advance to flop betting */
  private checkPineappleDiscardsComplete(): void {
    if (this.pineappleDiscardsRemaining.size !== 0) return;
    // Already holding for the beat - do not schedule a second one.
    if (this.pineappleSettleTimer) return;

    const settleMs = HAND_COMPLETION.DISCARD_SETTLE_MS;
    if (!(settleMs > 0) || typeof setTimeout !== 'function') {
      this.advanceStage();
      return;
    }

    this.pineappleSettleTimer = this.pineappleTimerCustody.set(() => {
      this.pineappleSettleTimer = null;
      // Anything else that moved the hand on (a fold that ended it, a runout)
      // has already done this job.
      if (this.state.stage !== 'pineapple_discard') return;
      try {
        this.advanceStage(); // 'pineapple_discard' → 'flop', and betting opens
      } catch (err) {
        reportError(err, 'HandController.pineappleSettle');
      }
    }, settleMs);
    (this.pineappleSettleTimer as unknown as { unref?: () => void })?.unref?.();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Game Flow
  // ─────────────────────────────────────────────────────────────────────────

  private advanceGame(): void {
    const activePlayers = this.getActivePlayers();
    if (activePlayers.length === 1) {
      this.completeHand();
      return;
    }
    if (this.isBettingRoundComplete()) {
      this.advanceStage();
    } else {
      this.setNextPlayer();
      this.emitTurnChange();
    }
  }

  private isBettingRoundComplete(): boolean {
    const activePlayers = this.getActivePlayers();
    const playersToAct = activePlayers.filter((p) => !p.is_all_in);

    if (playersToAct.length === 0) return true;
    if (playersToAct.length === 1) {
      const stageActions = this.state.actionHistory.filter((a) => a.stage === this.state.stage);
      const hasActed = stageActions.some((a) => a.seat === playersToAct[0].seat);
      if (hasActed && playersToAct[0].bet >= this.state.currentBet) return true;
      // Nothing to decide: see soleLiveSeatCoversEveryAllIn.
      if (!hasActed && this.soleLiveSeatCoversEveryAllIn()) return true;
      if (!hasActed) return false;
    }

    const stageActions = this.state.actionHistory.filter((a) => a.stage === this.state.stage);

    // Bible V8 §4.14: Only full raises reopen betting.
    // A short all-in (raise increment < lastRaise) does NOT count as aggression.
    let lastAggressorSeat = -1;
    for (const action of stageActions) {
      if ((action.action === 'bet' || action.action === 'raise') && action.isFullRaise !== false) {
        // A short stack may express its all-in as a raise; it remains short.
        lastAggressorSeat = action.seat;
      } else if (action.action === 'all_in' && action.isFullRaise) {
        // All-in only reopens if it was a full raise
        lastAggressorSeat = action.seat;
      }
    }

    for (const player of playersToAct) {
      const playerActions = stageActions.filter((a) => a.seat === player.seat);
      if (playerActions.length === 0) return false;

      if (lastAggressorSeat !== -1 && lastAggressorSeat !== player.seat) {
        let lastAggressorActionIdx = -1;
        for (let i = stageActions.length - 1; i >= 0; i--) {
          const a = stageActions[i];
          if (
            a.seat === lastAggressorSeat &&
            (((a.action === 'bet' || a.action === 'raise') && a.isFullRaise !== false) ||
              (a.action === 'all_in' && a.isFullRaise))
          ) {
            lastAggressorActionIdx = i;
            break;
          }
        }
        let playerLastActionIdx = -1;
        for (let i = stageActions.length - 1; i >= 0; i--) {
          if (stageActions[i].seat === player.seat) {
            playerLastActionIdx = i;
            break;
          }
        }
        if (playerLastActionIdx < lastAggressorActionIdx) return false;
      }
    }

    const targetBet = this.state.currentBet;
    // AUDIT V2 (2026-07-23): strict === live-locked the betting round. A call
    // sets player.bet via `bet += (currentBet - bet)`, and IEEE 754 drift can
    // land it at e.g. 15.580000000000002 while currentBet is 15.58. Both
    // players then "match" the bet for all practical purposes, but === says no,
    // so the round never completes and TURN_CHANGE loops until the hand
    // timeout voids the hand. Compare with a half-cent tolerance instead —
    // chip amounts are whole cents per Bible V8 §2.6, so 0.005 can never mask
    // a genuinely unmatched bet.
    return playersToAct.every((p) => Math.abs(p.bet - targetBet) < 0.005);
  }

  private advanceStage(): void {
    for (const player of this.state.players) {
      player.bet = 0;
    }
    this.state.currentBet = 0;
    // 2026-08-23: on a fixed-limit table the street's wager is the reset value,
    // not the big blind — turn and river are played for the BIG bet. Leaving
    // this at bigBlind would have let a turn all-in of one small bet count as a
    // full raise and reopen betting, since canReopenBetting compares against
    // lastRaise. The stage has not moved yet, so ask about the one we are
    // moving INTO.
    const incomingStage = this.nextStageAfter(this.state.stage);
    const streetReset = isFixedLimitVariant(this.config.gameVariant)
      ? this.streetBetSize(incomingStage)
      : this.config.bigBlind;
    this.state.lastRaise = streetReset;
    this.state.minRaise = streetReset;

    const deck = this.state.deck as unknown as Deck;

    // RIT/INSURANCE PARITY FIX 2026-08-18: park BEFORE dealing the next
    // street. This check used to run AFTER the switch below, so one street
    // was already locked in by the time offers went out: a TURN all-in had
    // the river dealt (board=5) and could never be offered RIT or insurance
    // at all - the single most common RIT spot in real poker - and a FLOP
    // all-in ran only the river twice instead of turn+river. Live proof:
    // 48 eligible all-in runouts in one 20-minute window, all turn shoves,
    // zero offers. The ALL_IN_RUNOUT comment always said "pause before
    // dealing remaining community cards"; now the code agrees. A river
    // round completing has nothing to come and proceeds to showdown below.
    if (this.state.stage !== 'river') {
      const canStillAct = this.getActivePlayers().filter((p) => !p.is_all_in);
      if (canStillAct.length < 2) {
        this.state.currentPlayerSeat = -1;
        // SHOWDOWN SYSTEM 2026-08-25 (Dan spec section 8): an all-in ended all
        // possible betting with cards still to come. Every live hand must be
        // exposed at showdown — no muck option. completeHandInner reads this.
        this.allInShowdownLocked = true;
        // INSURANCE POT FIX 2026-08-28 (Dan's recording, hand #3158299): the
        // pot emitted here fed insurance pricing while still holding the
        // UNCALLED portion of the final bet. A shove over a micro all-in was
        // therefore "insured" against the shover's own returned chips: the
        // dialog priced a 62-chip contested pot as 317.61 (fee 75.62,
        // "For Winning: 241.99" — an amount the hand could never pay).
        // Betting is over the moment this branch is taken, so the textbook
        // refund is determinable NOW. returnUncalledBet() also decrements the
        // bettor's totalInvested, which fixes the offer's atRisk (Break Even
        // preset) in the same stroke. Idempotent: completeHand/RIT call it
        // again later and get 0.
        this.returnUncalledBet();
        // Capture the original obligation before async equity or further cards.
        // Includes callers and covering stacks, independently of equity success.
        if (!this.allInRunoutWitness) {
          this.allInRunoutWitness = Object.freeze({
            street: this.state.stage as 'preflop' | 'flop' | 'turn',
            playerIds: Object.freeze(this.getActivePlayers().map((p) => p.user_id)),
          });
        }
        this.emit({
          type: 'ALL_IN_RUNOUT',
          board: [...this.state.communityCards],
          board2: this.multiBoardActive ? [...this.state.communityCards2] : undefined,
          board3: this.activeBoardCount >= 3 ? [...this.state.communityCards3] : undefined,
          pot: this.state.pot,
          players: this.getActivePlayers().map((p) => ({ ...p })),
        });
        return;
      }
    }

    switch (this.state.stage) {
      case 'preflop': {
        this.transitionStage('flop');
        this.state.sawFlop = true;
        const flop = deck.deal(3);
        this.state.communityCards.push(...flop);
        // DOUBLE/TRIPLE-BOARD BOMB POT: each extra board gets its own flop,
        // dealt in stable board order (spec §7.2 — 1, then 2, then 3).
        let flop2: Card[] | undefined;
        let flop3: Card[] | undefined;
        if (this.multiBoardActive) {
          flop2 = deck.deal(3);
          this.state.communityCards2.push(...flop2);
        }
        if (this.activeBoardCount >= 3) {
          flop3 = deck.deal(3);
          this.state.communityCards3.push(...flop3);
        }
        this.emit({
          type: 'COMMUNITY_CARDS',
          stage: 'flop',
          cards: flop,
          cards2: flop2,
          cards3: flop3,
        });

        // FIX 120: Crazy Pineapple — after dealing flop, enter discard phase
        if (this.config.gameVariant === 'pineapple') {
          // There is no actor during the simultaneous discard round. Leaving
          // the final preflop seat here let an old ordinary action-clock expiry
          // pass its seat-identity guard and auto-check during
          // `pineapple_discard`, advancing to flop betting before that seat had
          // discarded. The first subsequent Horse snapshot then carried three
          // cards on the flop and terminal-failed the process-wide worker.
          this.state.currentPlayerSeat = -1;
          this.transitionStage('pineapple_discard');
          const activePlayers = this.getActivePlayers();
          this.pineappleDiscardsRemaining = new Set(activePlayers.map((p) => p.seat));
          this.emit({
            type: 'PINEAPPLE_DISCARD_REQUIRED',
            seats: [...this.pineappleDiscardsRemaining],
          });
          // Each player will call performDiscard() — no turn rotation needed,
          // all players discard simultaneously. Timer managed by ServerTableEngine.
          return;
        }
        break;
      }
      case 'pineapple_discard':
        // FIX 120: After all discards are in, proceed to flop betting
        this.transitionStage('flop');
        break;
      case 'flop': {
        this.transitionStage('turn');
        const turn = deck.deal(1);
        this.state.communityCards.push(...turn);
        let turn2: Card[] | undefined;
        let turn3: Card[] | undefined;
        if (this.multiBoardActive) {
          turn2 = deck.deal(1);
          this.state.communityCards2.push(...turn2);
        }
        if (this.activeBoardCount >= 3) {
          turn3 = deck.deal(1);
          this.state.communityCards3.push(...turn3);
        }
        this.emit({
          type: 'COMMUNITY_CARDS',
          stage: 'turn',
          cards: turn,
          cards2: turn2,
          cards3: turn3,
        });
        break;
      }
      case 'turn': {
        this.transitionStage('river');
        const river = deck.deal(1);
        this.state.communityCards.push(...river);
        let river2: Card[] | undefined;
        let river3: Card[] | undefined;
        if (this.multiBoardActive) {
          river2 = deck.deal(1);
          this.state.communityCards2.push(...river2);
        }
        if (this.activeBoardCount >= 3) {
          river3 = deck.deal(1);
          this.state.communityCards3.push(...river3);
        }
        this.emit({
          type: 'COMMUNITY_CARDS',
          stage: 'river',
          cards: river,
          cards2: river2,
          cards3: river3,
        });
        break;
      }
      case 'river':
        this.transitionStage('showdown');
        this.completeHand();
        return;
    }

    // (2026-08-18) The all-in-runout park moved ABOVE the switch - see the
    // parity fix comment there. Reaching this point means at least two
    // players can still act on the newly dealt street. The 2026-08-15
    // parked-turn-pointer fix lives on in the pre-deal block.
    //
    // SHOWDOWN SYSTEM 2026-08-25 (Dan spec sections 3 + 6, TDA): the player
    // who shows first is the last aggressor ON THE FINAL BETTING ROUND — not
    // the last aggressor anywhere in the hand. lastAggressorSeat used to be
    // set once and never cleared, so a preflop raiser who check-called the
    // whole way down was still forced to show first. A new betting round is
    // beginning here, so the previous street's aggression no longer counts
    // toward showdown order. If this street checks through (or every later
    // street does), the fallback in completeHandInner — first live player in
    // normal river action order — takes over. An all-in runout parks ABOVE
    // this line, deliberately preserving the aggressor of the final betting
    // round that actually completed.
    this.state.lastAggressorSeat = -1;
    this.state.currentPlayerSeat = this.getFirstPostflopPlayer();
    this.emitTurnChange();
  }

  /**
   * Bible V8 §4.19: Public method called by ServerTableEngine AFTER insurance/RIT
   * offers have been resolved. Deals remaining community cards and completes the hand.
   * This is the resumption point after the ALL_IN_RUNOUT pause.
   */
  /**
   * Resume full runout — deals all remaining cards and completes the hand.
   * Used by non-insurance tables for instant runout.
   */
  public continueRunout(): void {
    if (this.refuseUnlessRunout('continueRunout')) return;
    this.runOutCommunityCards();
  }

  /**
   * Deal exactly ONE street of community cards (flop=3, turn=1, river=1).
   * Returns the new board state. Does NOT complete the hand.
   * Used by insurance tables for per-street pause/offer flow.
   *
   * @returns { board: Card[], stage: string, complete: boolean }
   *   - board: current community cards after dealing
   *   - stage: 'flop' | 'turn' | 'river'
   *   - complete: true if all 5 cards are now dealt (caller should complete the hand)
   */
  public dealNextStreet(): { board: Card[]; stage: string; complete: boolean } {
    if (this.refuseUnlessRunout('dealNextStreet')) {
      // complete:false and an unchanged board: the paced loop sees no growth
      // and stops; nothing about this hand moves.
      return { board: [...this.state.communityCards], stage: this.state.stage, complete: false };
    }
    const deck = this.state.deck as unknown as Deck;
    const currentLength = this.state.communityCards.length;

    // A caller that reached the flop before worker preparation must park here.
    // Dealing the turn would make a stale or absent discard impossible to
    // distinguish from a legitimate two-card Pineapple hand at settlement.
    if (currentLength >= 3 && !this.resolvePendingPineappleDiscards()) {
      this.reportMissingPineappleRunoutDiscards('dealNextStreet');
      return { board: [...this.state.communityCards], stage: this.state.stage, complete: false };
    }

    if (currentLength >= 5) {
      return { board: [...this.state.communityCards], stage: 'river', complete: true };
    }

    const stage = currentLength < 3 ? 'flop' : currentLength < 4 ? 'turn' : 'river';
    const count = stage === 'flop' ? 3 - currentLength : 1;
    const cards = deck.deal(count);
    // RAKE LEAK FIX 2026-08-18: same as runOutCommunityCards - the insurance
    // per-street path deals the flop without marking it seen.
    if (stage === 'flop') this.state.sawFlop = true;
    // ANIMATION AUDIT 2026-08-19: unlike advanceStage, this path never moved
    // state.stage — during a paced all-in runout every broadcastCurrentState
    // still said 'preflop' while community_cards grew, so the client's
    // stage-derived board rendered ZERO cards (five placeholders) for the
    // whole runout. Advance the stage with the street.
    this.transitionStage(stage as HandStage);
    this.state.communityCards.push(...cards);
    // DOUBLE/TRIPLE-BOARD BOMB POT: boards 2 and 3 track board 1 street for
    // street through the per-street (insurance-paced) runout as well.
    let cards2: Card[] | undefined;
    let cards3: Card[] | undefined;
    if (this.multiBoardActive) {
      const count2 = stage === 'flop' ? 3 - this.state.communityCards2.length : 1;
      if (count2 > 0) {
        cards2 = deck.deal(count2);
        this.state.communityCards2.push(...cards2);
      }
    }
    if (this.activeBoardCount >= 3) {
      const count3 = stage === 'flop' ? 3 - this.state.communityCards3.length : 1;
      if (count3 > 0) {
        cards3 = deck.deal(count3);
        this.state.communityCards3.push(...cards3);
      }
    }
    this.emit({ type: 'COMMUNITY_CARDS', stage: stage as HandStage, cards, cards2, cards3 });

    /* ═══ A PINEAPPLE SHOWDOWN IS TWO HOLE CARDS ON *EVERY* RUNOUT PATH ═════
       2026-08-31. There are two ways an all-in hand runs out, and only one of
       them enforced this. `runOutCommunityCards` resolves outstanding discards
       the moment the flop lands (AUDIT V2, 2026-07-23, and the comment there
       names the exact failure: "players still held THREE hole cards at
       showdown and evaluateHand scored best-5-of-8, an illegal extra-card
       advantage"). This method - the per-street path taken whenever the table
       has insurance or run-it-twice on - never got the same line, and all
       three live pineapple tables have one or both switched on.

       So it was still happening, and paying out. Production hand #3831745,
       table 0be5fa47, board 2h 3c 5d Qc 4h: a seat held Jh Ah Kh and was
       awarded a FLUSH worth 22.57 of a 34.00 pot. The board has exactly two
       hearts. No legal two-card hold on that hand makes a flush - it needed
       all three of its cards, which is the illegal extra card, and it beat an
       honest straight (Ad Kc 5h) that should have scooped. Three more hands in
       the same twelve hours reached showdown with three cards.

       Same call, same place in the street, as the path that had it. */
    if (this.config.gameVariant === 'pineapple' && this.state.communityCards.length >= 3) {
      if (!this.resolvePendingPineappleDiscards()) {
        this.reportMissingPineappleRunoutDiscards('dealNextStreet');
        return { board: [...this.state.communityCards], stage, complete: false };
      }
    }

    const complete = this.state.communityCards.length >= 5;
    return { board: [...this.state.communityCards], stage, complete };
  }

  /**
   * Finalize the hand after all streets are dealt (showdown + settlement).
   * Called by ServerTableEngine after the last street in per-street insurance flow.
   *
   * FIX 117 (restored FIX 109): skipDistribution=true prevents double-money bug.
   * When RIT already distributed pots per-board, we must NOT call completeHand()
   * again because that would re-distribute all pots to winners a SECOND time.
   * Instead, emit HAND_COMPLETE with rake/BBJ fees but skip pot distribution.
   *
   * @param skipDistribution - true when caller (e.g. RIT) already distributed pots
   */
  public finalizeRunout(skipDistribution: boolean = false): void {
    if (this.refuseUnlessRunout('finalizeRunout')) return;
    if (
      this.config.gameVariant === 'pineapple' &&
      this.state.players.some((player) => !player.is_folded && player.cards.length === 3)
    ) {
      this.reportMissingPineappleRunoutDiscards('finalizeRunout');
      return;
    }
    this.transitionStage('showdown');
    if (skipDistribution) {
      // RIT or other caller already distributed pots — just emit completion
      // events. Priced by the ONE canonical helper (priceDeductions): this
      // path used to hand-copy the arithmetic and was missing the pot-overage
      // clamp entirely.
      const { rake, bbjFee } = this.priceDeductions(this.state.sawFlop, this.state.pot);
      this.emit({ type: 'WINNERS', winners: [] });
      this.handFSM.transition('settlement');
      this.emit({ type: 'HAND_COMPLETE', handNumber: this.config.handNumber, rake, bbjFee });
      this.emitBombPotCompleted();
      this.handFSM.transition('idle');
      return;
    }
    this.completeHand();
  }

  /**
   * Credit an externally-computed payout to the REAL hand state.
   *
   * Run It Twice computes its own distribution (one evaluation per board) and
   * then calls finalizeRunout(true) to skip the normal payout. Before
   * 2026-08-18 it applied that distribution by mutating the array returned by
   * getState() — which is a COPY (see getState: players are spread into new
   * objects). The real this.state.players were never credited.
   *
   * finalizeRunout(true) then emits WINNERS [], and that handler does
   * `localPlayer.stack = enginePlayer.stack` from a fresh (still uncredited)
   * getState(). So it overwrote the one real credit — the seated player's —
   * with the pre-payout stack, and the old hand writer persisted that. Both players in
   * an all-in RIT pot finished on their post-betting stack and the pot was
   * destroyed. 28,691 tables have run_it_twice_enabled.
   *
   * Crediting the real state here means the WINNERS sync propagates the
   * CORRECT number instead of clobbering it, so there is exactly one place
   * that owns the stack and one place that copies it outward.
   */
  /**
   * RAKE LEAK FIX 2026-08-18: the RIT path builds its boards OUTSIDE this
   * controller's state (dealAndResolveRIT), so no code path here ever marks
   * the flop as seen for a preflop all-in that runs it twice - rake and the
   * BBJ fee computed as 0 under noFlopNoDrop despite 2-3 full boards being
   * dealt. The engine calls this before computing rake for a RIT hand.
   */
  public markFlopSeen(): void {
    if (this.weeklyClock.has('hand') || !this.originalActuationAllowed()) return;
    if (this.refuseUnlessRunout('markFlopSeen')) return;
    this.state.sawFlop = true;
    this.boardDealtOutsideState = true;
  }

  /** True once start() has run. A controller that has not started has no
   *  blinds, no hole cards and no hand - nothing about it may be run out. */
  private handStarted = false;
  private handCompleted = false;

  /**
   * ═══ RUNOUT CALLS ARE ONLY LEGAL DURING A RUNOUT (2026-08-31) ═══════════
   *
   * continueRunout, dealNextStreet, finalizeRunout, markFlopSeen and
   * settleUncalledBet exist for exactly one situation: betting is over
   * because everyone live is all-in (at most one player can still bet), and
   * the board is being run out. They are called by the engine's insurance /
   * run-it-twice / paced-runout cascade - async flows full of sleeps and
   * 20-second offer windows whose catch handlers and safety timers can fire
   * AFTER their hand has died. One of those firing into the NEXT hand's
   * controller is what the rake-law alarm caught: a fresh preflop hand run
   * out into the void before start(), then played to a raked walk inside the
   * wreckage (32 live hands, docs/changelog/2026-08-31-a-stale-runout-
   * cannot-reach-the-next-hand.md).
   *
   * The engine's continuations are now anchored to their controller, but this
   * is the authoritative backstop: whatever the caller, a hand that is not in
   * an all-in runout refuses the call and reports it. Returns true when the
   * call must be refused.
   */
  private refuseUnlessRunout(op: string): boolean {
    if (this.weeklyClock.has('hand') || !this.originalActuationAllowed()) return true;
    if (this.handCompleted) return true;
    const live = this.state.players.filter((p) => !p.is_folded && !p.is_sitting_out);
    const canStillBet = live.filter((p) => !p.is_all_in);
    const inRunout = this.handStarted && (live.length <= 1 || canStillBet.length <= 1);
    if (inRunout) return false;
    reportError(
      new Error(
        `[HandController] ${op} refused on hand ${this.config.handNumber}: not an all-in ` +
          `runout (started=${this.handStarted}, stage=${this.state.stage}, ` +
          `${canStillBet.length} of ${live.length} live players can still bet). A stale ` +
          `continuation from a previous hand is the only known way to get here.`
      ),
      'HandController.stale_runout_refused'
    );
    return true;
  }

  /**
   * TRUE only when a real board exists that this controller's own
   * `state.communityCards` does not hold — which today means exactly one
   * thing: markFlopSeen() above, the RIT path. It is not a second copy of
   * `sawFlop`; it is the evidence that makes an empty board legitimate, and
   * the board-corroboration rule below is its only reader.
   */
  private boardDealtOutsideState = false;

  /**
   * THE EVIDENCE A FLOP LEAVES. Three community cards in this controller's own
   * state, or the RIT path's markFlopSeen(). Extracted so that
   * `priceDeductions` and `handSawFlopForMoney` read ONE definition rather
   * than two copies of the same expression — every time the flag and the board
   * have disagreed, the flag has been the wrong one, and a second copy of this
   * rule is how a third disagreement would get in.
   */
  private boardCorroboratesAFlop(): boolean {
    return this.state.communityCards.length >= 3 || this.boardDealtOutsideState;
  }

  /**
   * DID THIS HAND SEE A FLOP, FOR MONEY. Exactly the question
   * `priceDeductions` answers before it charges a rake or a jackpot drop: the
   * flag AND a board that corroborates it. Nothing here forecasts — a hand
   * that has not been dealt has no money fact.
   *
   * Read by the Diamond cash settlement payload as `hand_saw_flop`, which the
   * owner's `cash_rake_no_flop_no_drop` answer turns into a rake of zero. It
   * is the same number priceDeductions prices with, from the same expression,
   * so the engine cannot tell the database one thing and itself another.
   */
  public handSawFlopForMoney(): boolean {
    return this.state.sawFlop && this.boardCorroboratesAFlop();
  }

  public creditRunoutWinnings(distribution: Map<string, number>): void {
    if (this.weeklyClock.has('hand') || !this.originalActuationAllowed()) return;
    this.applyStackDeltas(distribution);
  }

  /**
   * Apply signed stack deltas to the ENGINE'S OWN players.
   *
   * Exists because getState() hands out copies:
   *
   *   players: this.state.players.map((p) => ({ ...p, cards: [...p.cards] }))
   *
   * so `getState().players.find(...).stack += x` mutates a throwaway object
   * and the authoritative state never moves. Every settlement adjustment that
   * lands AFTER the WINNERS event — run-it-twice payouts (PR #97), insurance
   * payouts and premiums, the 7-2 bounty transfer — has to come back through
   * here, or the engine keeps broadcasting the pre-adjustment stacks until the
   * next hand reloads seats from the database.
   *
   * Deltas are signed: positive credits, negative debits. Callers pass the
   * amount they ACTUALLY applied to the persisted seat row, so the engine and
   * the database move by the same number and cannot drift apart.
   */
  public applyStackDeltas(deltas: Map<string, number>): void {
    if (this.weeklyClock.has('hand') || !this.originalActuationAllowed()) return;
    if (this.config.asset === 'diamonds') {
      for (const [userId, amount] of deltas) {
        const player = this.state.players.find((p) => p.user_id === userId);
        if (
          !Number.isSafeInteger(amount) ||
          !player ||
          !Number.isSafeInteger(player.stack + amount) ||
          player.stack + amount < 0
        ) {
          throw new Error('Diamond Stack Deltas Must Preserve Nonnegative Whole Units');
        }
      }
    }
    for (const [userId, amount] of deltas) {
      if (!amount) continue;
      const player = this.state.players.find((p) => p.user_id === userId);
      if (player) player.stack += amount;
    }
    // Same reason completeHand() snaps after paying out: += on binary floats
    // is where cross-hand drift is born.
    this.snapChips();
  }

  private runOutCommunityCards(): void {
    const deck = this.state.deck as unknown as Deck;
    if (this.state.communityCards.length >= 3 && !this.resolvePendingPineappleDiscards()) {
      this.reportMissingPineappleRunoutDiscards('continueRunout');
      return;
    }
    // CORRECTION 2026-08-19 (Dan: "YOU CAN'T HAVE 8 MAX PLO6"). An earlier
    // version of this comment justified the bound below with a short-deck
    // scenario that CANNOT HAPPEN, and the claim was wrong twice over:
    //
    //   1. Seat caps make it unreachable. PLO6 is 6-max and PLO5 is 7-max, so
    //      the worst real case is plo5 at 7 seats = 35 + 5 = 40 of 52.
    //   2. `PokerEngine.deal()` THROWS 'Not enough cards in deck' rather than
    //      returning a short array, so the board can never quietly stop
    //      growing — the loop would exit by exception, not spin.
    //
    // The bound is kept because it is free and it makes the exit structural
    // rather than dependent on deal() continuing to throw: a board needs at
    // most three more streets, so three turns of this loop is all it may ever
    // take. It is not load-bearing today, and it is not a fix for anything
    // observed. showdown/completeHand below still runs on every path.
    let guard = 3;
    while (this.state.communityCards.length < 5 && guard-- > 0) {
      const lengthBefore = this.state.communityCards.length;
      const stage =
        this.state.communityCards.length < 3
          ? 'flop'
          : this.state.communityCards.length < 4
            ? 'turn'
            : 'river';
      const count = stage === 'flop' ? 3 - this.state.communityCards.length : 1;
      const cards = deck.deal(count);
      // RAKE LEAK FIX 2026-08-18: only advanceStage() ever set sawFlop, so a
      // PREFLOP all-in runout dealt a full board with sawFlop still false -
      // and with noFlopNoDrop always true on live tables, calculateRake()
      // and the BBJ fee both returned 0. Every preflop all-in hand paid no
      // rake and funded no jackpot. "No flop, no drop" means no rake when
      // the hand ENDS preflop - a runout that deals the flop IS a flop.
      if (stage === 'flop') this.state.sawFlop = true;
      this.state.communityCards.push(...cards);
      // DOUBLE/TRIPLE-BOARD BOMB POT: fill boards 2 and 3 in lockstep during
      // a full runout. Feasibility was checked at ante time, so the deck holds.
      let cards2: Card[] | undefined;
      let cards3: Card[] | undefined;
      if (this.multiBoardActive && this.state.communityCards2.length < 5) {
        const count2 = stage === 'flop' ? Math.max(0, 3 - this.state.communityCards2.length) : 1;
        if (count2 > 0) {
          cards2 = deck.deal(count2);
          this.state.communityCards2.push(...cards2);
        }
      }
      if (this.activeBoardCount >= 3 && this.state.communityCards3.length < 5) {
        const count3 = stage === 'flop' ? Math.max(0, 3 - this.state.communityCards3.length) : 1;
        if (count3 > 0) {
          cards3 = deck.deal(count3);
          this.state.communityCards3.push(...cards3);
        }
      }
      this.emit({ type: 'COMMUNITY_CARDS', stage: stage as HandStage, cards, cards2, cards3 });
      // AUDIT V2 (2026-07-23): Crazy Pineapple all-in runout — the discard
      // phase is skipped when everyone is all-in, so players still held THREE
      // hole cards at showdown and evaluateHand scored best-5-of-8, an illegal
      // extra-card advantage. Resolve pending discards as soon as the flop is
      // on the board, exactly where the discard belongs in the hand flow.
      if (this.config.gameVariant === 'pineapple' && this.state.communityCards.length >= 3) {
        if (!this.resolvePendingPineappleDiscards()) {
          this.reportMissingPineappleRunoutDiscards('continueRunout');
          return;
        }
      }
      if (this.state.communityCards.length === lengthBefore) {
        // The deck gave us nothing. Another turn of this loop would give us
        // nothing again, forever.
        break;
      }
    }
    this.transitionStage('showdown');
    this.completeHand();
  }

  /** Stable identity for the exact flop a worker priced. */
  private pineappleFlopKey(cards: readonly Card[]): string {
    return cards.map((card) => `${card.rank}:${card.suit}`).join('|');
  }

  /**
   * Immutable worker input for an all-in Pineapple discard. Before the flop is
   * dealt, the next three cards are already fixed by this controller's shuffled
   * deck; pricing that exact snapshot off-thread lets the existing synchronous
   * deal/event order remain unchanged.
   */
  public getPineappleRunoutDiscardSnapshot(): {
    flop: Card[];
    players: Array<{ seat: number; cards: Card[] }>;
  } | null {
    if (this.config.gameVariant !== 'pineapple' || !this.handStarted) return null;
    const players = this.state.players
      .filter((player) => !player.is_folded && player.cards.length === 3)
      .map((player) => ({ seat: player.seat, cards: [...player.cards] }));
    if (players.length === 0) return null;

    const existingFlop = this.state.communityCards.slice(0, 3);
    const missing = 3 - existingFlop.length;
    const flop =
      missing > 0 ? [...existingFlop, ...this.getRemainingDeck().slice(0, missing)] : existingFlop;
    if (flop.length !== 3) return null;
    return { flop, players };
  }

  /**
   * Install one complete off-thread result set. Partial, stale, mismatched-flop
   * and invalid-index sets are rejected as a unit, so a later deal can never
   * combine decisions from different hands or leave half the seats resolved.
   */
  public preparePineappleRunoutDiscards(
    flop: readonly Card[],
    decisions: ReadonlyMap<number, number>
  ): boolean {
    const snapshot = this.getPineappleRunoutDiscardSnapshot();
    if (!snapshot || this.pineappleFlopKey(snapshot.flop) !== this.pineappleFlopKey(flop)) {
      return false;
    }
    if (decisions.size !== snapshot.players.length) return false;
    for (const player of snapshot.players) {
      const index = decisions.get(player.seat);
      if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= 3) {
        return false;
      }
    }
    this.preparedPineappleRunoutDiscards = {
      flopKey: this.pineappleFlopKey(flop),
      decisions: new Map(decisions),
    };
    return true;
  }

  /**
   * Consume an already-computed all-in discard set. Returns false rather than
   * choosing on the main thread when preparation is absent or stale; callers
   * must not deal another street or settle until the live worker answers.
   */
  public commitPreparedPineappleRunoutDiscards(flop: readonly Card[]): boolean {
    if (this.weeklyClock.has('hand') || !this.originalActuationAllowed()) return false;
    if (this.config.gameVariant !== 'pineapple') return true;
    const pending = this.state.players.filter(
      (player) => !player.is_folded && player.cards.length === 3
    );
    if (pending.length === 0) {
      this.preparedPineappleRunoutDiscards = null;
      return true;
    }
    if (flop.length < 3) return false;

    const prepared = this.preparedPineappleRunoutDiscards;
    const flopKey = this.pineappleFlopKey(flop.slice(0, 3));
    if (!prepared || prepared.flopKey !== flopKey || prepared.decisions.size !== pending.length) {
      return false;
    }
    for (const player of pending) {
      const index = prepared.decisions.get(player.seat);
      if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= 3) {
        return false;
      }
    }

    // Clear before emitting. Listeners are isolated, but a re-entrant snapshot
    // must never expose a reusable decision set after its cards have changed.
    this.preparedPineappleRunoutDiscards = null;
    const discardStage: HandStage =
      this.state.communityCards.length >= 3 ? this.state.stage : ('flop' as HandStage);
    for (const player of pending) {
      const bestIdx = prepared.decisions.get(player.seat) as number;
      const originalCards = player.cards.map((card) => ({ ...card }));
      const forced = player.cards.splice(bestIdx, 1);
      this.pineappleDiscardsRemaining.delete(player.seat);

      const record: Readonly<ActionRecord> = Object.freeze({
        seat: player.seat,
        userId: player.user_id,
        action: 'discard',
        amount: 0,
        timestamp: Date.now(),
        stage: discardStage,
      });
      this.state.actionHistory.push(record);
      this.observeAcceptedPineappleDiscard(
        player,
        bestIdx,
        originalCards,
        forced[0],
        flop.slice(0, 3),
        record
      );

      /* PHASE 4 2026-09-01: an all-in seat never chose, but the card still
         left their hand and it is still theirs to review. Same private event,
         same RLS-protected destination. */
      if (forced[0]) {
        this.pineappleKnownDeadCards.set(player.seat, { ...forced[0] });
        this.emit({ type: 'PINEAPPLE_DISCARDED', seat: player.seat, card: forced[0] });
      }

      /* PHASE 3 AUDIT 2026-08-31 - this discard was SILENT, on every layer.
         
         `performDiscard` announces itself with a PLAYER_ACTION; this path
         never did. It is the same act - a card genuinely leaves a hand - and
         the only difference is that the seat was already all-in when the flop
         landed, so the round never opened and the engine chose for them.
         Without the announcement:
         
           - the seat drew no toss, made no sound, and kept three backs on the
             felt for the rest of the hand, which is exactly the Phase 3 bug
             still alive on one path;
           - `currentHandActions` never saw it, so the discard is missing from
             hand_history.actions and would be missing from the replay too;
           - the action history disagreed with the cards, on a hand that is by
             definition heading to showdown.
         
         CLAUDE.md 10.6 says an animation is owed every time it is owed, not
         on the paths that happen to be convenient. Announced identically here,
         BEFORE the cards go out, so ordering matches performDiscard. */
      this.emit({
        type: 'PLAYER_ACTION',
        seat: player.seat,
        action: 'discard',
        amount: 0,
        stage: discardStage,
        record,
        publicNode: unavailablePublicActionNode('forced_discard'),
      });

      this.emit({ type: 'CARDS_DEALT', seat: player.seat, cards: [...player.cards] });
    }
    return true;
  }

  private resolvePendingPineappleDiscards(): boolean {
    return this.commitPreparedPineappleRunoutDiscards(this.state.communityCards.slice(0, 3));
  }

  private reportMissingPineappleRunoutDiscards(operation: string): void {
    reportError(
      new Error(
        `[HandController] ${operation} refused on Pineapple hand ${this.config.handNumber}: ` +
          'all-in discard decisions were not prepared for this exact flop'
      ),
      'HandController.pineapple_runout_discard_not_prepared'
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Hand Completion
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * AUDIT FIX 2026-07-19: Return the uncalled portion of the final bet to the
   * bettor BEFORE forming pots / taking rake — the textbook rule. Previously
   * the excess stayed in `state.pot`, so rake and the BBJ fee were charged on
   * the bettor's own returned chips (e.g. bet 100 into a 20 pot, all fold →
   * rake was taken on 120, not 20), and the proportional payout scaling shaved
   * rake off the refund. Refunding here makes rake, side pots, and chips-in-
   * front all correct at once. Returns the amount refunded (0 if none).
   */
  private returnUncalledBet(): number {
    /*
     * UNCALLED MONEY IS MEASURED IN MATCHED CONTRIBUTION (2026-10-03).
     *
     * The uncalled excess is the top contributor's MATCHED contribution minus
     * the next one's, where matched contribution is exactly what
     * calculatePots builds its levels from: totalInvested minus SHARED dead
     * money (a Big Blind Ante fronted for the table, a dead small blind) plus
     * the INDIVIDUAL ante. Shared dead money is never refundable - the BB who
     * fronts a BBA is not refunded the table's ante for being the unique top
     * contributor - and that rule is unchanged.
     *
     * This used to compare LIVE investment only (totalInvested minus every
     * kind of dead money, individual antes included) while calculatePots
     * counted the individual ante as a matched contribution. The two
     * disagreed whenever the other players still in the hand had matched only
     * an ante. Hand 0e68afa3 (natural-evidence bad804ab1731, PLO6 run three
     * times, heads-up, 2026-09-30): the BB posted 2.00 plus a 1.00 ante, the
     * button was all-in for a 0.70 ante. Live investment saw ONE contributor,
     * returned nothing, and calculatePots then built 1.40 [both] plus a 2.30
     * pot only the BB could win - and the hand raked all 3.70 (0.19) instead
     * of the contested 1.40 (0.07). The same mismatch let a short individual
     * ante leave the unmatched part of a full ante in a private pot.
     *
     * The refund comes from the live portion first and only then from the
     * individual ante, so a refunded ante leaves deadInvested and
     * individualAnteInvested consistent with what stays in the pot.
     */
    const cents = (value: number): number => Math.round(value * 100) / 100;
    const invAll = this.state.players.map((p) => {
      const dead = p.deadInvested ?? 0;
      const ante = Math.min(p.individualAnteInvested ?? 0, dead);
      const total = p.totalInvested ?? p.bet ?? 0;
      return {
        p,
        live: Math.max(0, cents(total - dead)),
        ante,
        matched: Math.max(0, cents(total - dead + ante)),
      };
    });
    const withMoney = invAll.filter((x) => x.matched > 0);
    if (withMoney.length < 2) {
      // Nobody, or a single contributor of any kind: nothing was "called",
      // but there's also no contest, so leave it for the award path.
      return 0;
    }
    const sorted = [...withMoney].sort((a, b) => b.matched - a.matched);
    const top = sorted[0];
    const second = sorted[1];
    // Only a UNIQUE highest contributor can have an uncalled bet.
    if (top.matched <= second.matched) return 0;
    /*
     * FOLDED OR NOT (launch audit 2026-10-05). This returned 0 when the unique
     * top contributor had folded, on the reasoning that a folded player's
     * chips are forfeit. The part of a contribution nobody matched was never
     * at risk to anyone: no other player put in a chip against it, so there is
     * no pot it can belong to. The only way a folded seat is the unique top
     * contributor is a forced bet larger than every stack still in the hand
     * (a blind facing an all-in for less). Probe on the old code, heads-up,
     * blinds 0.5/1, BB all-in for 0.2: the SB folds and the BB is paid 0.7,
     * having matched 0.4. The SB's unmatched 0.3 now goes back to the SB, as
     * it already did when the SB called instead. Money a folded player put in
     * that WAS matched (two players who bet level and both folded) is tied at
     * the top, returns nothing above, and stays in the pot as before.
     */
    const uncalled = cents(top.matched - second.matched);
    if (uncalled <= 0) return 0;
    const fromLive = Math.min(uncalled, top.live);
    const fromAnte = cents(uncalled - fromLive);

    top.p.stack += uncalled;
    top.p.totalInvested = Math.round(((top.p.totalInvested ?? 0) - uncalled) * 100) / 100;
    // WEIGHTED CONTRIBUTED RAKE (Dan 2026-08-29): keep the returned amount as
    // first-class state — it is excluded from eligible contribution (the
    // decrement above) and persisted for audit (rake_records.returned_uncalled,
    // rake_attributions.returned_uncalled). Accumulate: this function can run
    // on both the fast-fold path and completeHand, and only refunds once.
    top.p.returnedUncalled = Math.round(((top.p.returnedUncalled ?? 0) + uncalled) * 100) / 100;
    // The ante never sat in `bet` (the live street wager), so only the live
    // part of the refund comes off it.
    top.p.bet = Math.max(0, cents(top.p.bet - fromLive));
    if (fromAnte > 0) {
      top.p.deadInvested = cents((top.p.deadInvested ?? 0) - fromAnte);
      top.p.individualAnteInvested = cents((top.p.individualAnteInvested ?? 0) - fromAnte);
    }
    this.state.pot = Math.max(0, Math.round((this.state.pot - uncalled) * 100) / 100);
    this.emit({
      type: 'UNCALLED_BET_RETURNED',
      seat: top.p.seat,
      userId: top.p.user_id,
      amount: uncalled,
    });
    return uncalled;
  }

  /**
   * 2026-08-15: completeHand mutates before it can fail — returnUncalledBet()
   * moves chips, SHOWDOWN is emitted, and only then does determineWinners()
   * run (which evaluates every non-folded player, including any with an empty
   * card array). A throw there left the pot refunded-but-undistributed with
   * HAND_COMPLETE never emitted, so dealHand's promise hung for the full
   * 10-minute safety timeout and the table stopped dealing.
   *
   * A hand that cannot be settled must still END. Emitting HAND_COMPLETE
   * releases the dealing loop; the error is reported for manual reconciliation
   * and players keep the chips they had going in (table_seats.stack is only
   * written at settlement, so an aborted settlement is a no-op on balances).
   */
  /**
   * DOUBLE-BOARD BOMB POT 2026-08-20: BOMB_POT_COMPLETED finally has an
   * emitter — fired after every HAND_COMPLETE of a bomb-pot hand so the
   * client overlay dismisses with the hand. No-op on ordinary hands.
   */
  private emitBombPotCompleted(): void {
    if (!this.config.bombPot) return;
    this.emit({ type: 'BOMB_POT_COMPLETED', handNumber: this.config.handNumber });
  }

  /**
   * Odd-chip order for a settlement tie: clockwise distance from the button,
   * the button itself LAST - exactly distributePot's rule (FIX 169 / Bible V8
   * 2.7). Lower ranks receive an indivisible unit first. A user not seated in
   * this hand sorts after everyone.
   */
  private oddChipRank(userId: string): number {
    const player = this.state.players.find((p) => p.user_id === userId);
    if (!player) return Number.MAX_SAFE_INTEGER;
    const dealerSeat = this.state.dealerSeat;
    const maxSeat = Math.max(...this.state.players.map((p) => p.seat), dealerSeat) + 1;
    const distance = (player.seat - dealerSeat + maxSeat * 10) % maxSeat;
    return distance === 0 ? maxSeat : distance;
  }

  private completeHand(): void {
    // A hand that is over does not owe anybody a flop. PHASE 3 2026-08-31.
    this.cancelPineappleSettle();
    try {
      this.completeHandInner();
    } catch (err) {
      console.error('[HandController] completeHand threw - force-ending hand:', err);
      try {
        this.emit({ type: 'WINNERS', winners: [] } as never);
      } catch {
        /* keep going — the HAND_COMPLETE below is the load-bearing emit */
      }
      this.emit({
        type: 'HAND_COMPLETE',
        handNumber: this.config.handNumber,
        rake: 0,
        bbjFee: 0,
      } as never);
      this.emitBombPotCompleted();
    }
  }

  private completeHandInner(): void {
    // Return any uncalled bet to the bettor before rake / pot formation.
    this.returnUncalledBet();

    const pots = calculatePots(this.state.players);
    this.state.pots = pots;
    const activePlayers = this.getActivePlayers();

    if (activePlayers.length > 1) {
      // FIX 122: Pass shortDeck flag so showdown display uses correct hand rankings
      const isShortDeck = isShortDeckVariant(this.config.gameVariant);
      // 2026-08-23: was `startsWith('plo')`, which reads `flo8` — Fixed Limit
      // Omaha Hi-Lo — as a Hold'em game and evaluates it with any five of
      // seven instead of exactly two from hand.
      const isOmaha = isOmahaVariant(this.config.gameVariant);
      const evaluator = isOmaha
        ? evaluateOmahaHand
        : (h: Card[], c: Card[]) => evaluateHand(h, c, isShortDeck);
      const playersWithCards = activePlayers.filter((p) => p.cards && p.cards.length > 0);
      // DOUBLE/TRIPLE-BOARD BOMB POT: each shown hand also carries its
      // board-2 (and board-3) evaluation so clients can label every board.
      const showBoard2 = this.multiBoardActive && this.state.communityCards2.length === 5;
      const showBoard3 = this.activeBoardCount >= 3 && this.state.communityCards3.length === 5;
      const showdownResults: ShowdownResult[] = playersWithCards.map((p) => ({
        seat: p.seat,
        userId: p.user_id,
        cards: p.cards,
        hand: evaluator(p.cards, this.state.communityCards),
        hand2: showBoard2 ? evaluator(p.cards, this.state.communityCards2) : undefined,
        hand3: showBoard3 ? evaluator(p.cards, this.state.communityCards3) : undefined,
      }));

      // Bible V8 §4.21 + Dan spec sections 3/6/7: sort showdown results — the
      // FINAL betting round's last aggressor shows first, then clockwise. If
      // that street checked through (no aggressor), the first LIVE player in
      // normal river action order shows first — heads-up that is the Big
      // Blind, since the BB acts first postflop. getFirstShowdownSeat differs
      // from getFirstPostflopPlayer in that an all-in player is still a live
      // hand at showdown and must not be skipped over.
      const firstToShow =
        this.state.lastAggressorSeat >= 0
          ? this.state.lastAggressorSeat
          : this.getFirstShowdownSeat();
      if (firstToShow >= 0) {
        // FIX 165: Use max physical seat + 1 for modular distance, not player count.
        // Players may have non-contiguous seats (e.g., seats 1,3,5,7 at a 9-seat table).
        // Using players.length would give wrong clockwise distances.
        const maxSeatNum = Math.max(...this.state.players.map((p) => p.seat), firstToShow) + 1;
        showdownResults.sort((a, b) => {
          const aDist = (a.seat - firstToShow + maxSeatNum * 10) % maxSeatNum;
          const bDist = (b.seat - firstToShow + maxSeatNum * 10) % maxSeatNum;
          return aDist - bDist;
        });
      }

      this.applyShowdownRevealRules(showdownResults, pots);

      this.emit({ type: 'SHOWDOWN', results: showdownResults });
    }

    // FIX 226: Pass dealerSeat so odd chip allocation is clockwise from dealer
    //
    // DOUBLE-BOARD BOMB POT 2026-08-20 / TRIPLE-BOARD 2026-08-27 (spec §8/§9):
    // with N full boards, EVERY pot layer (main and each side pot) is split in
    // configured chip units into N board shares — indivisible remainder units go to
    // the lowest board numbers first (Board 1, then Board 2, then Board 3;
    // spec's LOWEST_BOARD_NUMBER policy) — and each share is awarded
    // independently on its own board among that pot layer's eligible players.
    // The merged winner list sums to exactly the original pot cents, so rake
    // scaling and chip conservation downstream are untouched.
    let winners: Winner[];
    // Multi-board awards are scaled for rake by largest remainder (F2 below).
    let multiBoardSettlement = false;
    const settlementBoards: Card[][] = [this.state.communityCards];
    if (this.multiBoardActive && this.state.communityCards2.length === 5) {
      settlementBoards.push(this.state.communityCards2);
    }
    if (this.activeBoardCount >= 3 && this.state.communityCards3.length === 5) {
      settlementBoards.push(this.state.communityCards3);
    }
    if (settlementBoards.length >= 2) {
      multiBoardSettlement = true;
      const boardCount = settlementBoards.length;
      // Per-board pot arrays: potsByBoard[b][p] is pot layer p's share on
      // board b. splitAcrossBoards (spec §18.1): floor division, remainder
      // units to ascending board order. Tournament/diamond chips must stay
      // whole before any high/low or tied-winner split, not only afterwards.
      const potsByBoard: Pot[][] = Array.from({ length: boardCount }, () => []);
      for (const pot of pots) {
        const cents = Math.round(pot.amount * 100);
        const unitCents = this.config.isTournament || this.config.asset === 'diamonds' ? 100 : 1;
        const units = Math.floor(cents / unitCents);
        const subUnitCents = cents - units * unitCents;
        const base = Math.floor(units / boardCount);
        const remainder = units % boardCount;
        for (let b = 0; b < boardCount; b++) {
          // Preserve legacy sub-unit residue once, on the first board, using
          // the same conservation contract as determineWinners.
          const shareCents =
            (base + (b < remainder ? 1 : 0)) * unitCents + (b === 0 ? subUnitCents : 0);
          potsByBoard[b].push({
            amount: shareCents / 100,
            eligiblePlayers: [...pot.eligiblePlayers],
          });
        }
      }
      // SHOWDOWN POLISH 2026-08-25: collect the unmerged per-pot(-share)
      // breakdown for each board so the award sequence can play the boards in
      // board-major order (spec §11.2), each pot with its exact share.
      const winnersPerBoard: Winner[][] = [];
      this.pendingPerPotAwards = [];
      for (let b = 0; b < boardCount; b++) {
        const perPot: PerPotAward[] = [];
        const boardWinners = determineWinners(
          this.state.players,
          settlementBoards[b],
          potsByBoard[b],
          this.config.gameVariant,
          this.state.dealerSeat,
          perPot,
          undefined,
          // A tournament chip does not divide (2026-09-08).
          this.config.isTournament || this.config.asset === 'diamonds' ? 1 : 0.01
        );
        winnersPerBoard.push(boardWinners);
        this.pendingPerPotAwards.push(
          ...perPot.map((a) => ({ ...a, board: (b + 1) as 1 | 2 | 3 }))
        );
      }
      // Merge by user, integer cents throughout so the sum stays exact.
      const byUser = new Map<string, number>();
      // Keep the evaluated hand alongside the money. Rebuilding these entries as
      // { userId, amount } alone dropped `hand`, so on every multi-board hand
      // the merged winners carried no hand name and no cards — the board could
      // neither name the winning hand nor light the cards that made it. Where a
      // user won several boards, the higher-ranking hand is the one shown.
      const handByUser = new Map<string, Winner['hand']>();
      for (const w of winnersPerBoard.flat()) {
        byUser.set(w.userId, (byUser.get(w.userId) ?? 0) + Math.round(w.amount * 100));
        const held = handByUser.get(w.userId);
        if (w.hand && (!held || (w.hand.ranking ?? 0) > (held.ranking ?? 0))) {
          handByUser.set(w.userId, w.hand);
        }
      }
      winners = Array.from(byUser.entries()).map(([userId, cents]) => ({
        userId,
        amount: cents / 100,
        hand: handByUser.get(userId),
      }));
      // Round 2: keep the per-board story for the WINNERS emit below —
      // clients label each board with its own winner + hand name.
      this.pendingWinnersByBoard = [
        ...winnersPerBoard.flatMap((boardWinners, b) =>
          boardWinners.map((w) => ({
            board: (b + 1) as 1 | 2 | 3,
            userId: w.userId,
            amount: w.amount,
            handName: w.hand?.name,
          }))
        ),
      ];
    } else {
      const perPot: PerPotAward[] = [];
      winners = determineWinners(
        this.state.players,
        this.state.communityCards,
        pots,
        this.config.gameVariant,
        this.state.dealerSeat,
        perPot,
        // A pot whose eligibility snapshot matched nobody is still awarded -
        // to the contenders - but we want to know it happened, because a bad
        // snapshot means a side pot was built from state that has since moved.
        (info) =>
          reportError(
            new Error(
              `[HandController] pot ${info.potIndex} eligibility snapshot matched no contender ` +
                `(${info.snapshotEligible} listed, ${info.contenders} in the hand, ${info.potAmount} chips) - ` +
                `awarded to the contenders instead`
            ),
            'HandController.pot_eligibility_snapshot_stale'
          ),
        // A tournament chip does not divide (2026-09-08).
        this.config.isTournament || this.config.asset === 'diamonds' ? 1 : 0.01
      );
      this.pendingPerPotAwards = perPot;
    }

    /**
     * A HAND ALWAYS HAS A WINNER (Dan 2026-08-26, binding).
     *
     * Verbatim: "a hand must ALWAYS have a winner, no matter what, that can
     * never happen, you must trigger a RE-CHECK or re-verification because it
     * is impossible for there to not be a winner ever."
     *
     * This used to read: award the pot to `activePlayers[0]`. That is not a
     * fallback, it is a coin toss dressed as one - the first entry of an array
     * has no relationship to who held the best hand, and the pot is real money.
     *
     * Empty winners never means "nobody won". It means the EVALUATION failed,
     * and the answer to a failed evaluation is to evaluate again, properly.
     * determineWinners no longer drops a pot on a stale eligibility snapshot,
     * so reaching here at all is close to impossible - but "close to" is not a
     * thing to settle a pot on.
     *
     * The re-check, in order, and every step decides on MERIT:
     *
     *   1. Re-run every original pot layer with every contender eligible. This
     *      is the same showdown with only the stale snapshot removed from the
     *      question; preserving the layers also keeps the settlement and Daily
     *      Mission per-pot evidence exact.
     *   2. If exactly one contender remains, that player wins uncontested.
     *      This is a legitimate outcome, not a guess.
     *   3. If the evaluator still cannot separate them, split the pot equally
     *      among the contenders. Nobody is favoured by list position, and the
     *      money stays with the people who were still in the hand.
     *
     * Every branch past step 1 is a critical alarm, because reaching them means
     * the evaluator failed on a real hand and somebody has to look at it.
     */
    if (winners.length === 0) {
      const contenders = this.state.players.filter(
        (p) => !p.is_folded && Array.isArray(p.cards) && p.cards.length > 0
      );
      const totalPot = pots.reduce((sum, p) => sum + p.amount, 0);

      reportError(
        new Error(
          `[HandController] determineWinners returned no winners for a ${totalPot} chip pot ` +
            `with ${contenders.length} contender(s) - re-verifying`
        ),
        'HandController.no_winners_recheck'
      );

      // 1. Re-evaluate with the eligibility question removed.
      if (contenders.length > 0 && totalPot > 0) {
        const recoveredPerPot: PerPotAward[] = [];
        winners = determineWinners(
          this.state.players,
          this.state.communityCards,
          pots.map((pot) => ({
            ...pot,
            eligiblePlayers: contenders.map((p) => p.user_id),
          })),
          this.config.gameVariant,
          this.state.dealerSeat,
          recoveredPerPot,
          undefined,
          // A tournament chip does not divide (2026-09-08).
          this.config.isTournament || this.config.asset === 'diamonds' ? 1 : 0.01
        );
        if (winners.length > 0) this.pendingPerPotAwards = recoveredPerPot;
      }

      // 2. One contender left is a winner, not a guess.
      if (winners.length === 0 && contenders.length === 1) {
        winners = [{ userId: contenders[0].user_id, amount: totalPot }];
        reportError(
          new Error(
            `[HandController] re-check settled a ${totalPot} chip pot on the single remaining contender`
          ),
          'HandController.no_winners_single_contender'
        );
      }

      // 3. Still nothing: split among the contenders. Never by list position.
      if (winners.length === 0 && contenders.length > 0) {
        const unitsPerAmount = this.config.asset === 'diamonds' ? 1 : 100;
        const cents = Math.round(totalPot * unitsPerAmount);
        const share = Math.floor(cents / contenders.length);
        const remainder = cents - share * contenders.length;
        winners = contenders.map((p, i) => ({
          userId: p.user_id,
          // The odd cents go to the earliest seats, the same rule the split-pot
          // path uses, so the total is exact and the choice is not arbitrary.
          amount: (share + (i < remainder ? 1 : 0)) / unitsPerAmount,
        }));
        reportError(
          new Error(
            `[HandController] EVALUATOR FAILED on a real showdown - split a ${totalPot} chip pot ` +
              `equally among ${contenders.length} contenders. This needs a human.`
          ),
          'HandController.no_winners_evaluator_failed'
        );
      }

      // 4. No contenders at all and money on the table is a state we must not
      //    settle silently. Leaving winners empty lets the caller's own
      //    conservation checks refuse the hand rather than invent a recipient.
      if (winners.length === 0 && totalPot > 0) {
        reportError(
          new Error(
            `[HandController] ${totalPot} chips with NO contender in the hand - refusing to invent a winner`
          ),
          'HandController.no_winners_no_contenders'
        );
      }
    }

    // Bible V8 §1.9 / Appendix A: BBJ fee deducted SIMULTANEOUSLY with rake
    // before distribution. Priced by the ONE canonical helper
    // (priceDeductions), which owns the collection rule AND the pot-overage
    // clamp. Do not inline this arithmetic again — every copy of it drifted.
    const { rake, bbjFee } = this.priceDeductions(this.state.sawFlop, this.state.pot);
    const totalWinnings = this.state.pot - rake - bbjFee;
    const totalWinnerAmount = winners.reduce((sum, w) => sum + w.amount, 0);

    // If still no winners (impossible edge case), skip distribution to prevent chip loss
    if (winners.length === 0 || totalWinnerAmount === 0) {
      reportError(
        new Error(
          `[HandController] CRITICAL: No winners and no active players - pot of ${this.state.pot} cannot be distributed`
        ),
        'HandController.CRITICAL'
      );
      this.emit({ type: 'WINNERS', winners: [] });
      this.handFSM.transition('settlement');
      this.emit({ type: 'HAND_COMPLETE', handNumber: this.config.handNumber, rake: 0, bbjFee: 0 });
      this.emitBombPotCompleted();
      this.handFSM.transition('idle');
      return;
    }

    // Round 40 audit Pass 3 fix: Integer-cents arithmetic. Use Math.round
    // (NOT Math.trunc) for the float→cents conversion — IEEE 754 drift can
    // make state.pot of "$140.30" actually be 140.29999..., so
    // Math.trunc(140.299... * 100) = 13479, not 13480, leaking exactly 1¢
    // per chop pot whose total had any drift. distributePot already uses
    // Math.round (FIX 179, PokerEngine.ts:652); completeHand was the
    // outlier still on Math.trunc. Verified live: hand 254 (chop pot
    // $134.80 → recorded as 67.40 + 67.39 = $134.79, missing 1¢) is
    // exactly this case.
    //
    // After Math.round, adjustedCents.sum may be over OR under totalCents.
    // Two separate distribute loops handle both directions so the post
    // condition `sum(adjustedCents) === totalCents` always holds.
    //
    // MULTI-BOARD (natural-evidence F2, 2026-10-03): the merged winners of a
    // double/triple-board hand are scaled by largest remainder with the
    // odd-chip seat order breaking ties, so a sole board winner keeps an
    // exact share instead of funding two rounded-up split halves. Single-board
    // and run-it-N hands keep scaleWinnerUnitsForRake, byte for byte.
    const adjustedCents = multiBoardSettlement
      ? scaleMultiBoardWinnerUnits(
          winners.map((w) => w.amount),
          totalWinnings,
          this.config.asset === 'diamonds' ? 1 : 100,
          winners.map((w) => this.oddChipRank(w.userId))
        )
      : scaleWinnerUnitsForRake(
          winners.map((w) => w.amount),
          totalWinnings,
          this.config.asset === 'diamonds' ? 1 : 100
        );
    const adjustedAmounts = adjustedCents.map(
      (c) => c / (this.config.asset === 'diamonds' ? 1 : 100)
    );
    const adjustedWinners = winners.map((w, i) => ({ ...w, amount: adjustedAmounts[i] }));

    for (const winner of adjustedWinners) {
      const player = this.state.players.find((p) => p.user_id === winner.userId);
      if (player) player.stack += winner.amount;
    }
    // AUDIT V6: snap stacks after settlement — the payout cents are exact,
    // but += on binary floats is where cross-hand drift was born.
    this.snapChips();

    // SHOWDOWN POLISH 2026-08-25 (review fix): scale the per-pot display
    // shares by the same global rake ratio the merged winners were scaled
    // by, then REPAIR each user's rounding pennies against the amount they
    // were actually credited — independent Math.round per entry could drift
    // a user's displayed shares cents away from their real credit, and the
    // "+N" floats are the numbers players read (this repo's own history —
    // the hand-254 one-cent chop — treats displayed penny drift as a bug).
    // The repair walks a user's entries largest-first, adjusting the last
    // one so the sum matches the credit EXACTLY. Display only — credited
    // money came exclusively from adjustedWinners above.
    //
    // Each entry also carries its own engine-generated hand description —
    // board-2 groups previously inherited the BOARD-1 description from the
    // showdown results, pairing e.g. a board-2 "Flush" name with a board-1
    // "Two Pair" description.
    const rakeRatio = totalWinnerAmount > 0 ? totalWinnings / totalWinnerAmount : 1;
    const scaledPerPot = this.pendingPerPotAwards.map((a) => ({
      ...a,
      amount: Math.round(a.amount * rakeRatio * 100) / 100,
      handDescription: a.low ? (a.hand?.name ?? '') : a.hand ? describeHand(a.hand) : '',
    }));
    const creditByUser = new Map(
      adjustedWinners.map((w) => [w.userId, Math.round(w.amount * 100)])
    );
    const entriesByUser = new Map<string, typeof scaledPerPot>();
    for (const a of scaledPerPot) {
      const g = entriesByUser.get(a.userId);
      if (g) g.push(a);
      else entriesByUser.set(a.userId, [a]);
    }
    for (const [userId, entries] of entriesByUser) {
      const credit = creditByUser.get(userId);
      if (credit === undefined) continue;
      const summed = entries.reduce((s, e) => s + Math.round(e.amount * 100), 0);
      const diff = credit - summed;
      if (diff !== 0 && entries.length > 0) {
        // Put the penny difference on the user's largest entry, floored at 0.
        const target = entries.reduce((m, e) => (e.amount > m.amount ? e : m), entries[0]);
        target.amount = Math.max(0, (Math.round(target.amount * 100) + diff) / 100);
      }
    }

    /* POST-RAKE, LIKE EVERYTHING ELSE ON THIS EVENT (2026-09-04 second
       sweep). pendingWinnersByBoard was built above from the PRE-rake board
       winners and emitted raw beside post-rake `winners` and `perPotAwards`,
       then persisted verbatim into hand_history.winners_by_board - so on a
       double/triple-board bomb pot the per-board shares summed to MORE than
       the paid total, while on a run-it-twice hand (built from the penny-
       repaired awards in ServerTableEngineRunout) they summed exactly. One
       column, two meanings. Rebuilt here from the repaired awards, grouped
       by board and winner, the same way the RIT path does it. */
    /* HI-LO (2026-09-04, Previous Hand second sweep): the per-board record is
       ALSO written for a split-pot hand on a single board, one entry per
       (board, winner, half), because `winners` merges a scooper's halves into
       one amount under the HIGH hand's name and files a low-only winner under
       their high hand too ("High Card"). Nothing downstream could say who took
       the low or with what. */
    const anyLowAward = scaledPerPot.some((a) => a.low);
    const winnersByBoardPostRake =
      this.pendingWinnersByBoard || anyLowAward
        ? (() => {
            const byKey = new Map<
              string,
              {
                board: 1 | 2 | 3;
                userId: string;
                amount: number;
                handName?: string;
                low?: boolean;
                pots: Array<{ index: number; amount: number }>;
              }
            >();
            for (const a of scaledPerPot) {
              const board = ((a.board ?? 1) as 1 | 2 | 3) || 1;
              const low = a.low === true;
              const key = `${board}|${a.userId}|${low ? 'lo' : 'hi'}`;
              const existing = byKey.get(key);
              if (existing) {
                existing.amount = Math.round((existing.amount + a.amount) * 100) / 100;
                const slice = existing.pots.find((p) => p.index === a.potIndex);
                if (slice) slice.amount = Math.round((slice.amount + a.amount) * 100) / 100;
                else existing.pots.push({ index: a.potIndex, amount: a.amount });
              } else
                byKey.set(key, {
                  board,
                  userId: a.userId,
                  amount: a.amount,
                  handName: a.hand?.name,
                  pots: [{ index: a.potIndex, amount: a.amount }],
                  ...(low ? { low: true } : {}),
                });
            }
            return [...byKey.values()]
              .map((w) => ({
                ...w,
                pots: w.pots.sort((x, y) => x.index - y.index),
              }))
              .sort((x, y) => x.board - y.board);
          })()
        : undefined;

    this.emit({
      type: 'WINNERS',
      winners: adjustedWinners,
      winnersByBoard: winnersByBoardPostRake,
      perPotAwards: scaledPerPot,
    });
    this.handFSM.transition('settlement');
    this.emit({ type: 'HAND_COMPLETE', handNumber: this.config.handNumber, rake, bbjFee });
    this.emitBombPotCompleted();
    this.handFSM.transition('idle');
  }

  /**
   * SHOWDOWN SYSTEM 2026-08-25 (Dan spec sections 3-11): annotate the sorted
   * showdown results with reveal order, muck eligibility, and the descriptive
   * hand line. The ENGINE decides who may muck — never the client.
   *
   * The rules, walking the results in reveal order (last final-street
   * aggressor first, else first player in normal river action order):
   *
   *   - The first player to show always tables their hand.
   *   - Each later player must show if, in ANY pot they are eligible for,
   *     their hand beats OR TIES the best hand already required to show for
   *     that pot — on either board of a double-board hand, and on either the
   *     high or the qualifying low half of a hi-lo hand. This is also the
   *     accidental-muck protection: a hand that wins or ties any available
   *     pot is automatically tabled and can never be mucked (spec section 5).
   *   - A player whose hand cannot win or tie anything may muck: their hole
   *     cards stay private and the seat renders MUCKED (spec section 4).
   *   - When an all-in ended all possible betting (allInShowdownLocked),
   *     EVERY live hand is exposed and nobody may muck (spec section 8) —
   *     cash and tournament, heads-up and multiway, main and side pots.
   *
   * Because a mucked hand strictly loses to a shown, pot-eligible hand in
   * every pot it could contest, determineWinners can never award a mucked
   * hand anything — the muck decision and the payout stay consistent by
   * construction.
   */
  private applyShowdownRevealRules(results: ShowdownResult[], pots: Pot[]): void {
    results.forEach((r, i) => {
      r.revealOrder = i;
      r.handDescription = describeHand(r.hand);
      r.mucked = false;
    });

    /**
     * A TOURNAMENT SHOWDOWN IS ALWAYS FACE UP (Dan 2026-08-28, binding).
     *
     * "IN SPINS, ITS A TOURNAMENT, SO THE 'SHOW CARDS' POP UP SHOULD NEVER
     * EVER APPEAR, ALL CARDS ARE ALWAYS SHOWN AT SHOWDOWN."
     *
     * The rules below are the cash-game courtesy: a hand that cannot win or
     * tie any pot may keep its cards private. A tournament does not grant
     * that — every hand that reaches showdown is tabled, which is also what
     * makes the hand history and the rail honest about how a player busted.
     *
     * Placed beside the all-in lock because it is the same shape of rule:
     * an early return leaves every `r.mucked = false` from the loop above
     * standing, so nothing downstream has to special-case it. `is_mucked`
     * in the snapshot, the MUCKED seat label, the withheld hole cards and
     * the persisted showdown set all key off that one flag.
     */
    if (this.config.isTournament) return;

    // Spec section 8: all-in with no further betting possible — expose all.
    if (this.allInShowdownLocked) return;

    // AUDIT FIX 2026-08-25 (spec sections 8/10, "River all-ins" included): the
    // runout park only catches an all-in with CARDS TO COME. A river all-in
    // that gets called, or a multiway pot where the last live stacks went in
    // on the final street, reaches here without the lock — yet at most one
    // live player could still have bet, so this too is an all-in showdown and
    // every live hand is tabled. When two or more live players still have
    // chips behind (spec section 9's shape), normal muck rules apply.
    const liveCanStillBet = results.filter((r) => {
      const p = this.state.players.find((pp) => pp.seat === r.seat);
      return p ? !p.is_all_in : false;
    }).length;
    if (liveCanStillBet <= 1) return;

    const isHiLo = isHiLoVariant(this.config.gameVariant);
    const lowByUser = new Map<string, number[] | null>();
    // AUDIT FIX 2026-08-25 (double-board hi-lo): each board settles its own
    // hi AND lo half, so muck eligibility must consider the board-2 low too —
    // without lowByUser2/bestShownLo2, a hand winning ONLY board-2's low was
    // ruled muckable and then paid, breaking the mucked-hands-never-win
    // invariant.
    const board2Live = results.some((r) => r.hand2 !== undefined);
    // TRIPLE-BOARD 2026-08-27: board 3's hi and lo halves compete for muck
    // eligibility exactly like board 2's — a hand winning ONLY a board-3
    // share must never be ruled muckable and then paid.
    const board3Live = results.some((r) => r.hand3 !== undefined);
    const lowByUser2 = new Map<string, number[] | null>();
    const lowByUser3 = new Map<string, number[] | null>();
    if (isHiLo) {
      for (const r of results) {
        const low = evaluateOmahaLowHand(r.cards, this.state.communityCards);
        lowByUser.set(r.userId, low ? low.kickers : null);
        if (board2Live) {
          const low2 = evaluateOmahaLowHand(r.cards, this.state.communityCards2);
          lowByUser2.set(r.userId, low2 ? low2.kickers : null);
        }
        if (board3Live) {
          const low3 = evaluateOmahaLowHand(r.cards, this.state.communityCards3);
          lowByUser3.set(r.userId, low3 ? low3.kickers : null);
        }
      }
    }
    // SHOWDOWN POLISH 2026-08-25 (hygiene): the low comparator is the SAME
    // exported function the payout path uses (PokerEngine.compareLowHands) —
    // the previous local duplicate could have drifted from the function that
    // actually awards the low half.
    const compareLowKickers = compareLowHands;

    // Per pot index: the best hand among players already required to show.
    const bestShownHi: (EvaluatedHand | null)[] = pots.map(() => null);
    const bestShownLo: (number[] | null)[] = pots.map(() => null);
    const bestShownHi2: (EvaluatedHand | null)[] = pots.map(() => null);
    const bestShownLo2: (number[] | null)[] = pots.map(() => null);
    const bestShownHi3: (EvaluatedHand | null)[] = pots.map(() => null);
    const bestShownLo3: (number[] | null)[] = pots.map(() => null);

    for (const r of results) {
      let eligibleAnywhere = false;
      let mustShow = false;
      // AUDIT FIX 2026-08-25 (BBJ integrity): a hand of four of a kind or
      // better is ALWAYS tabled, win or lose. The Bad Beat Jackpot pays the
      // LOSER of exactly such a hand, and bbj_hit broadcasts that hand's
      // identity — a jackpot paid on a hand the table never saw is a
      // contradiction, and every cardroom tables jackpot hands. Ranking 8 is
      // FOUR_OF_A_KIND in both standard and short-deck orderings.
      if (
        r.hand.ranking >= 8 ||
        (r.hand2 && r.hand2.ranking >= 8) ||
        (r.hand3 && r.hand3.ranking >= 8)
      ) {
        mustShow = true;
      }
      // CALLED HANDS ARE SHOWN (Dan 2026-10-25: "show the hand at call
      // down"). A hand whose last river decision was a call - including an
      // all-in for no more than the bet - is tabled win or lose. It joins the
      // shown set below like any other tabled hand, so later players are
      // measured against it exactly as before.
      if (this.riverCalled.get(r.seat) === true) mustShow = true;
      for (let potIdx = 0; !mustShow && potIdx < pots.length; potIdx++) {
        if (!pots[potIdx].eligiblePlayers.includes(r.userId)) continue;
        eligibleAnywhere = true;
        const hi = bestShownHi[potIdx];
        if (hi === null || compareHands(r.hand, hi) >= 0) {
          mustShow = true;
          break;
        }
        if (r.hand2) {
          const hi2 = bestShownHi2[potIdx];
          if (hi2 === null || compareHands(r.hand2, hi2) >= 0) {
            mustShow = true;
            break;
          }
        }
        if (r.hand3) {
          const hi3 = bestShownHi3[potIdx];
          if (hi3 === null || compareHands(r.hand3, hi3) >= 0) {
            mustShow = true;
            break;
          }
        }
        if (isHiLo) {
          const myLow = lowByUser.get(r.userId) ?? null;
          if (myLow) {
            const lo = bestShownLo[potIdx];
            if (lo === null || compareLowKickers(myLow, lo) <= 0) {
              mustShow = true;
              break;
            }
          }
          // AUDIT FIX 2026-08-25: board-2's low half competes too.
          const myLow2 = board2Live ? (lowByUser2.get(r.userId) ?? null) : null;
          if (myLow2) {
            const lo2 = bestShownLo2[potIdx];
            if (lo2 === null || compareLowKickers(myLow2, lo2) <= 0) {
              mustShow = true;
              break;
            }
          }
          const myLow3 = board3Live ? (lowByUser3.get(r.userId) ?? null) : null;
          if (myLow3) {
            const lo3 = bestShownLo3[potIdx];
            if (lo3 === null || compareLowKickers(myLow3, lo3) <= 0) {
              mustShow = true;
              break;
            }
          }
        }
      }
      // Defensive: a live hand that somehow appears in no pot still shows.
      // (eligibleAnywhere is only meaningful when the pot loop actually ran —
      // a hand force-shown by the jackpot rule above skips the loop and is
      // already showing, which is the safe direction.)
      if (!eligibleAnywhere && !mustShow) mustShow = true;

      if (!mustShow) {
        r.mucked = true;
        continue;
      }
      for (let potIdx = 0; potIdx < pots.length; potIdx++) {
        if (!pots[potIdx].eligiblePlayers.includes(r.userId)) continue;
        const hi = bestShownHi[potIdx];
        if (hi === null || compareHands(r.hand, hi) > 0) bestShownHi[potIdx] = r.hand;
        if (r.hand2) {
          const hi2 = bestShownHi2[potIdx];
          if (hi2 === null || compareHands(r.hand2, hi2) > 0) bestShownHi2[potIdx] = r.hand2;
        }
        if (r.hand3) {
          const hi3 = bestShownHi3[potIdx];
          if (hi3 === null || compareHands(r.hand3, hi3) > 0) bestShownHi3[potIdx] = r.hand3;
        }
        if (isHiLo) {
          const myLow = lowByUser.get(r.userId) ?? null;
          if (myLow) {
            const lo = bestShownLo[potIdx];
            if (lo === null || compareLowKickers(myLow, lo) < 0) bestShownLo[potIdx] = myLow;
          }
          const myLow2 = board2Live ? (lowByUser2.get(r.userId) ?? null) : null;
          if (myLow2) {
            const lo2 = bestShownLo2[potIdx];
            if (lo2 === null || compareLowKickers(myLow2, lo2) < 0) bestShownLo2[potIdx] = myLow2;
          }
          const myLow3 = board3Live ? (lowByUser3.get(r.userId) ?? null) : null;
          if (myLow3) {
            const lo3 = bestShownLo3[potIdx];
            if (lo3 === null || compareLowKickers(myLow3, lo3) < 0) bestShownLo3[potIdx] = myLow3;
          }
        }
      }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Helper Methods
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * DOUBLE-BOARD BOMB POT 2026-08-20: exposed so ServerTableEngine can skip
   * RIT and insurance offers — a hand that already runs two boards neither
   * needs a second runout nor has a single-board equity to insure.
   *
   * TRIPLE-BOARD 2026-08-27: true for ANY multi-board hand (2 or 3 boards) —
   * every caller uses this as "is this a multi-board hand", and the RIT and
   * insurance suppressions apply equally to three boards (spec §19).
   */
  public isDoubleBoardActive(): boolean {
    return this.multiBoardActive;
  }

  /**
   * Whether THIS hand was dealt as a bomb pot. Read from the hand's own
   * config, the one fact that exists for the whole life of the hand - from the
   * first decision on the flop through a reconnect or an engine rebuild that
   * re-arms the clock - so the 25 second bomb pot clock cannot depend on a
   * bookkeeping field having been set first.
   */
  public isBombPotHand(): boolean {
    return this.config.bombPot != null;
  }

  /** TRIPLE-BOARD 2026-08-27: how many boards this hand actually deals (1-3). */
  public getActiveBoardCount(): number {
    return this.activeBoardCount;
  }

  /**
   * VARIANT OVERRIDE 2026-08-28 (spec §10.1): the variant THIS hand is being
   * played under. Identical to the table's variant on every normal hand; on a
   * variant-override bomb pot it is the bomb variant, and every consumer that
   * asks "what game is this hand" — betting structure, legal-action clamps,
   * horse evaluation, hand history — must read it from here rather than from
   * the table row. See ServerTableEngineBase.activeHandVariant().
   */
  public getGameVariant(): string {
    return this.config.gameVariant;
  }

  private getActivePlayers(): SeatPlayer[] {
    return this.state.players.filter((p) => !p.is_folded && !p.is_sitting_out);
  }

  private getNextActiveSeat(fromSeat: number): number {
    const seats = this.state.players
      .filter((p) => !p.is_sitting_out)
      .map((p) => p.seat)
      .sort((a, b) => a - b);
    if (seats.length === 0) return -1;
    for (const seat of seats) {
      if (seat > fromSeat) return seat;
    }
    return seats[0];
  }

  private getFirstPostflopPlayer(): number {
    const activePlayers = this.getActivePlayers().filter((p) => !p.is_all_in);
    if (activePlayers.length === 0) return -1;

    let seat = this.getNextActiveSeat(this.state.dealerSeat);
    let iterations = 0;
    const maxIterations = this.state.players.length;

    while (iterations < maxIterations) {
      const player = this.state.players.find((p) => p.seat === seat);
      if (player && !player.is_folded && !player.is_all_in && !player.is_sitting_out) {
        return seat;
      }
      seat = this.getNextActiveSeat(seat);
      iterations++;
    }
    return activePlayers[0]?.seat ?? -1;
  }

  /**
   * SHOWDOWN SYSTEM 2026-08-25: first LIVE hand in normal river action order
   * — the seat that tables first when the final street checked through.
   * Unlike getFirstPostflopPlayer this does NOT skip all-in players: an
   * all-in hand cannot act in a betting round but is very much live at
   * showdown and holds its place in the reveal order.
   */
  private getFirstShowdownSeat(): number {
    const live = this.getActivePlayers();
    if (live.length === 0) return -1;
    let seat = this.getNextActiveSeat(this.state.dealerSeat);
    for (let i = 0; i < this.state.players.length; i++) {
      const p = this.state.players.find((pp) => pp.seat === seat);
      if (p && !p.is_folded && !p.is_sitting_out) return seat;
      seat = this.getNextActiveSeat(seat);
    }
    return live[0]?.seat ?? -1;
  }

  /** Is this seat currently able to act (not folded, all-in, or sitting out)? */
  private isSeatActionable(seat: number): boolean {
    const p = this.state.players.find((x) => x.seat === seat);
    return !!(p && !p.is_folded && !p.is_all_in && !p.is_sitting_out);
  }

  /**
   * Walk clockwise from `fromSeat` to the next seat that can act. If `inclusive`
   * and `fromSeat` itself can act, returns it unchanged. Returns -1 if no seat
   * can act (everyone remaining is all-in / folded / sitting out).
   *
   * AUDIT FIX 2026-07-19: the preflop first-actor branch previously skipped
   * this normalization, so a player who posted an all-in blind (short SB/BB)
   * could be handed the turn and then auto-folded on timeout — forfeiting their
   * pot equity. All turn assignment now flows through here.
   */
  private nextActionableSeat(fromSeat: number, inclusive = false): number {
    if (inclusive && this.isSeatActionable(fromSeat)) return fromSeat;
    let seat = this.getNextActiveSeat(fromSeat);
    let iterations = 0;
    const maxIterations = this.state.players.length + 1;
    while (iterations < maxIterations) {
      if (this.isSeatActionable(seat)) return seat;
      const next = this.getNextActiveSeat(seat);
      if (next === seat) break; // no progress possible
      seat = next;
      iterations++;
      if (seat === fromSeat) break; // full loop, no actionable seat
    }
    return this.isSeatActionable(seat) ? seat : -1;
  }

  private setNextPlayer(): void {
    const activePlayers = this.getActivePlayers().filter((p) => !p.is_all_in);
    if (activePlayers.length === 0) {
      this.state.currentPlayerSeat = -1;
      return;
    }

    const allActive = this.getActivePlayers();
    const isHeadsUp = allActive.length === 2;

    if (this.state.stage === 'preflop' && this.state.actionHistory.length === 0) {
      let candidate: number;
      if (isHeadsUp) {
        candidate = this.state.dealerSeat;
      } else {
        const { bbSeat } = this.blindSeatsForHand();
        // Bible V8 §4.4: If straddles are posted, first to act is left of last straddler
        if (this.postedStraddles.length > 0) {
          const lastStraddleSeat = this.postedStraddles[this.postedStraddles.length - 1].seat;
          candidate = this.getNextActiveSeat(lastStraddleSeat);
        } else {
          candidate = this.getNextActiveSeat(bbSeat);
        }
      }
      // Skip past any all-in/folded blind poster to the first player who can act.
      this.state.currentPlayerSeat = this.nextActionableSeat(candidate, true);
      return;
    }

    this.state.currentPlayerSeat = this.nextActionableSeat(this.state.currentPlayerSeat, false);
  }

  private emitTurnChange(): void {
    const player = this.state.players.find((p) => p.seat === this.state.currentPlayerSeat);
    if (!player) {
      // 2026-08-15 FREEZE FIX. setNextPlayer/nextActionableSeat can return -1,
      // and this silently returned — leaving the hand with no current player,
      // no TURN_CHANGE event and therefore no clock, until the 10-minute hand
      // safety void. start() already guards this exact case (AUDIT FIX
      // 2026-07-19); the two mid-hand call sites (advanceGame, advanceStage)
      // did not. If there is no actionable seat, the street is over — run it
      // out rather than hang.
      console.warn(
        '[HandController] No actionable seat at stage ' + this.state.stage + ' - advancing stage'
      );
      this.advanceStage();
      return;
    }
    const availableActions = this.getAvailableActions(player);
    this.emit({ type: 'TURN_CHANGE', seat: this.state.currentPlayerSeat, availableActions });
  }

  private getAvailableActions(player: SeatPlayer): ActionType[] {
    // ── ALL-IN-OR-FOLD (2026-08-22 parity) ──────────────────────────────────
    // The menu mirrors the performAction gate exactly: preflop offers fold,
    // all-in (stack permitting), and check only when nothing is owed.
    if (this.config.allInOrFold && this.state.stage === 'preflop') {
      const aofActions: ActionType[] = ['fold'];
      if (this.state.currentBet - player.bet <= 0) aofActions.push('check');
      if (player.stack > 0) aofActions.push('all_in');
      return aofActions;
    }
    const actions: ActionType[] = ['fold'];
    const toCall = this.state.currentBet - player.bet;
    // 2026-08-23 (fixed limit): once a street has taken its bet and three
    // raises the round is capped — fold and call are the only moves. Withheld
    // here as well as rejected in validateAction so the button never appears.
    const isFixed = isFixedLimitVariant(this.config.gameVariant);
    const wagersCapped =
      isFixed &&
      isFixedLimitCapped(this.state.actionHistory, this.state.stage, this.streetBetSize());
    // 2026-11-15 (fixed limit): a raise needs someone to answer it. When every
    // other live player is already all in, a fixed-limit raise is only an
    // uncalled excess returned at once, so it is not offered. performAction
    // still accepts it (the excess comes back exactly as before); only the
    // menu stops advertising a move nobody can respond to. No-limit and
    // pot-limit menus are unchanged.
    const noOpponentCanRespond =
      isFixed && !this.getActivePlayers().some((p) => p.seat !== player.seat && !p.is_all_in);
    if (toCall === 0) {
      actions.push('check');

      // FIX-A1 2026-07-19: when there is no bet to call, an opening wager is a
      // `bet` (currentBet===0, e.g. post-flop checked to this player). But when a
      // bet already exists and this player owes nothing — the BB or straddler
      // exercising their option preflop — the legal move is a `raise`, not a
      // `bet` (validateAction rejects `bet` while currentBet>0). Offering `bet`
      // there left the option un-actionable from the menu.
      if (player.stack > 0 && !wagersCapped && !noOpponentCanRespond) {
        if (this.state.currentBet === 0) actions.push('bet');
        else if (this.canReopenBetting(player)) actions.push('raise');
      }
    } else {
      actions.push('call');
      // FIX-A1 2026-07-19 (Bible V8 §4.14 / TDA Rule 44): only offer `raise`
      // when the player can legally REOPEN betting. A sub-full-raise all-in does
      // not reopen action for a player who has already voluntarily acted this
      // street and is not now facing a full raise since their last action.
      if (
        player.stack > toCall &&
        !wagersCapped &&
        !noOpponentCanRespond &&
        this.canReopenBetting(player)
      )
        actions.push('raise');
    }

    // ── Dan 2026-08-21 (fuzzer INV-LEGALITY) ──────────────────────────────
    // all_in used to be pushed UNCONDITIONALLY, and in pot-limit that made the
    // menu lie. performAction clamps a pot-limit shove down to the pot cap and
    // re-validates it as a raise; when the cap is below a full raise (which
    // antes and the big-blind ante make reachable) that clamped raise is
    // ILLEGAL, so the engine offered all_in and then refused it. The property
    // fuzzer found it on two independent seeds, and its note is the point:
    // "a player pressing that button gets the same rejection."
    //
    // Offer it only when it would actually be accepted, using the same
    // betting state and the same clamp performAction uses - so the menu and
    // the rule can never disagree again. Calling all-in with a stack of zero
    // is likewise not an action.
    //
    // 2026-10-04 (owner ruling, "the ALL IN click counts as a CALL"):
    // performAction now ACCEPTS an all_in that cannot be a legal raise and
    // executes it as a call/check. The menu is deliberately NOT widened to
    // match: all_in is advertised only where it is a real shove, so anything
    // that chooses from this list (horses, solvers, the fuzzer) never picks
    // "all in" and gets a call. Everything offered here is still accepted.
    //
    // 2026-11-15 (fixed limit): that sentence was not true for fixed limit.
    // The probe below accepted the press because the CLAMPED action (a call)
    // validates, so a capped street and a deep stack that may not reopen
    // both listed all_in where pressing it only calls. On fixed limit the
    // button is now listed only where the clamp leaves it something other
    // than a call or check. It is deliberately still listed where it executes
    // as a wager (a deep stack's one bet or raise to the street's ceiling,
    // including into opponents who are all all in, where the excess is
    // returned): an absent all_in must mean the press is passive, which is
    // what HandFuzzer INV-ALLIN-IS-CALL holds every structure to. Pot-limit
    // and no-limit are unchanged, and performAction still executes a pressed
    // ALL IN exactly as before.
    if (player.stack > 0) {
      // 2026-08-23: probe through the SAME clamp performAction uses, so the
      // menu and the rule cannot drift apart — that drift is exactly what the
      // fuzzer caught in pot-limit, and fixed limit has three ceilings (small
      // bet, big bet, capped round) for it to drift against.
      const bettingState = this.buildBettingState(player);
      const probe = this.clampToStructure(player, 'all_in', undefined, bettingState);
      const raisesBet =
        probe.action === 'raise' ||
        (probe.action === 'all_in' && player.stack > bettingState.toCall + 0.005);
      const legal =
        validateAction(probe.action, probe.amount, player.stack, bettingState).valid &&
        (!raisesBet || this.canReopenBetting(player));
      const fixedLimitButtonOnlyCalls =
        isFixed && (probe.action === 'call' || probe.action === 'check');
      if (legal && !fixedLimitButtonOnlyCalls) {
        actions.push('all_in');
      }
    }
    return actions;
  }

  /**
   * Bible V8 §4.14 / TDA Rule 44 — may this player legally REOPEN betting (i.e.
   * make a `raise`)? A raise or all-in of less than a full raise does NOT reopen
   * betting to a player who has already voluntarily acted this street and is not
   * currently facing a full raise made since their last action. This mirrors the
   * full-aggressor logic used by isBettingRoundComplete so both agree.
   *
   * An all-in exceeding the call obeys the same reopening rule. A short
   * all-in call remains legal. Cumulative short raises are relative to each
   * player's last matched wager, not just the last aggressor's identity.
   */
  /**
   * The street `advanceStage` is about to move into. Mirrors the order its own
   * switch already hardcodes; it exists only so the fixed-limit bet size can be
   * reset for the INCOMING street before the transition happens.
   */
  private nextStageAfter(stage: HandStage): HandStage {
    switch (stage) {
      case 'preflop':
        return 'flop';
      case 'flop':
        // Crazy Pineapple inserts its discard between flop and turn; both are
        // small-bet streets, so either answer sizes the same, but name the one
        // advanceStage actually goes to.
        return this.config.gameVariant === 'pineapple' ? 'pineapple_discard' : 'turn';
      case 'pineapple_discard':
        return 'turn';
      case 'turn':
        return 'river';
      default:
        return 'showdown';
    }
  }

  /**
   * KILL POT (kill-v1): the fixed-limit wager for a street, sized from the
   * hand's EFFECTIVE small bet - the kill's on a kill hand, the big blind
   * otherwise. Every fixed-limit reader in this controller goes through here.
   */
  private streetBetSize(stage: HandStage = this.state.stage): number {
    return fixedLimitBetSize(handFixedLimitSmallBet(this.config), stage);
  }

  /** The minimum wager unit: the effective small bet on fixed limit, else the big blind. */
  private wagerUnit(): number {
    return isFixedLimitVariant(this.config.gameVariant)
      ? handFixedLimitSmallBet(this.config)
      : this.config.bigBlind;
  }

  /** The hand's effective fixed-limit small bet, or null on any other structure. */
  public getFixedLimitSmallBet(): number | null {
    return isFixedLimitVariant(this.config.gameVariant)
      ? handFixedLimitSmallBet(this.config)
      : null;
  }

  /** This hand's frozen kill state, or null on a base-limit hand. */
  public getKillHandState(): KillHandState | null {
    return this.config.killPot ?? null;
  }

  /** Seat number of the active last posted straddle for this hand, or null when unstraddled. */
  public getLastStraddleSeat(): number | null {
    return this.getPostedStraddleSnapshot().seat;
  }

  /**
   * The legal betting bounds for a player about to act, under whichever
   * structure this table's variant uses.
   *
   * 2026-08-23: this replaces `gameVariant.startsWith('plo')`, which was
   * duplicated at both call sites here and twice more in ServerTableEngineTurns.
   * Four copies of a two-way test is exactly how a third structure gets
   * silently treated as no-limit — which is what would have happened to `flh`.
   */
  private buildBettingState(player: SeatPlayer): BettingState {
    const variant = this.config.gameVariant;

    if (isFixedLimitVariant(variant)) {
      return calculateBettingState(
        this.state.pot,
        this.state.currentBet,
        player.bet,
        this.wagerUnit(),
        this.state.lastRaise,
        false,
        {
          // Small bet preflop and flop, big bet turn and river.
          betSize: this.streetBetSize(),
          raiseSize: fixedLimitStreetBounds(
            this.state.actionHistory,
            this.state.stage,
            this.streetBetSize(),
            this.state.currentBet
          ).raiseSize,
          capped: isFixedLimitCapped(
            this.state.actionHistory,
            this.state.stage,
            this.streetBetSize()
          ),
        }
      );
    }

    return calculateBettingState(
      isPotLimitVariant(variant) ? potLimitBettingPot(this.state) : this.state.pot,
      this.state.currentBet,
      player.bet,
      this.config.bigBlind,
      this.state.lastRaise,
      isPotLimitVariant(variant)
    );
  }

  /**
   * Rewrite an action the structure's ceiling forbids into the largest thing
   * it does allow.
   *
   * ── Dan 2026-08-21 (PLO hard cap) ──
   * In pot-limit the maximum is the pot, so a stack bigger than the cap CANNOT
   * shove. validateAction rejects that (PokerEngine.ts) — the rule truth — but
   * a bare rejection would freeze the table when the shove came from an
   * automated path (horse decision, disconnect auto-action, watchdog force).
   * Pot-limit "all in" means "bet the legal maximum", so clamp.
   *
   * ── 2026-08-23 (fixed limit) ──
   * Fixed limit has the same problem, harder: the ceiling is the street's bet
   * and it drops to the standing bet once the round is capped, so a deep
   * stack's shove has to become a plain call. And unlike pot-limit, a clamped
   * fixed-limit raise can land on a player who may not reopen betting — so
   * that case degrades to a call rather than returning false and stalling the
   * seat. Pot-limit behaviour below is deliberately left byte-identical to
   * what it was; only the fixed-limit branch is new.
   */
  private clampToStructure(
    player: SeatPlayer,
    action: ActionType,
    amount: number | undefined,
    bs: BettingState
  ): { action: ActionType; amount?: number } {
    if (action !== 'all_in' || bs.maxRaise === undefined) return { action, amount };

    const allInTo = player.bet + player.stack;
    const isFixed = bs.structure === 'fixed_limit';
    // A capped street admits no wager at all, so the ceiling is the bet already
    // standing — the shove can only ever be a call.
    const capTo =
      isFixed && bs.wagersCapped ? this.state.currentBet : this.state.currentBet + bs.maxRaise;

    if (allInTo <= capTo + 0.005) return { action, amount };

    const wholeChip = this.config.isTournament === true || this.config.asset === 'diamonds';
    const snapCap = (v: number): number =>
      wholeChip ? Math.floor(v + 1e-6) : Math.round(v * 100) / 100;

    if (!isFixed) {
      return {
        action: this.state.currentBet > 0 ? 'raise' : 'bet',
        amount: snapCap(capTo),
      };
    }

    // Already at or past the ceiling with nothing owed: there is no wager left
    // to make, so this is a check (or a call if a bet still stands).
    if (capTo <= player.bet + 0.005) {
      return {
        action: this.state.currentBet > player.bet + 0.005 ? 'call' : 'check',
        amount: undefined,
      };
    }
    // Capped street with chips behind: matching the bet is all that is left.
    if (capTo <= this.state.currentBet + 0.005) {
      return { action: 'call', amount: undefined };
    }
    const wager: ActionType = this.state.currentBet > 0 ? 'raise' : 'bet';
    // TDA 44 / Bible V8 §4.14: the clamp has rewritten this into a raise, so it
    // must now satisfy the reopen rule the raise path enforces. A player who
    // cannot reopen may call or fold, never raise.
    if (wager === 'raise' && !this.canReopenBetting(player)) {
      return { action: 'call', amount: undefined };
    }
    return { action: wager, amount: snapCap(capTo) };
  }

  private canReopenBetting(player: SeatPlayer): boolean {
    const stageActions = this.state.actionHistory.filter((a) => a.stage === this.state.stage);

    // Index of the last FULL aggression this street: a normal bet/raise, or an
    // all-in flagged isFullRaise. Short all-ins carry isFullRaise=false and are
    // never counted, so they cannot reopen betting.
    let lastFullAggressorSeat = -1;
    let lastFullAggressorIdx = -1;
    for (let i = 0; i < stageActions.length; i++) {
      const a = stageActions[i];
      if (
        ((a.action === 'bet' || a.action === 'raise') && a.isFullRaise !== false) ||
        (a.action === 'all_in' && a.isFullRaise)
      ) {
        lastFullAggressorSeat = a.seat;
        lastFullAggressorIdx = i;
      }
    }

    // The player's own last voluntary action index this street. Forced blind and
    // straddle posts are NOT recorded in actionHistory, so a yet-to-act BB or
    // straddler reads as -1 here and correctly retains the option to raise.
    let playerLastIdx = -1;
    for (let i = stageActions.length - 1; i >= 0; i--) {
      if (stageActions[i].seat === player.seat) {
        playerLastIdx = i;
        break;
      }
    }

    // TDA 47: reopening is measured from this player's last wager. No-limit
    // and pot-limit require a full increment; fixed-limit requires half the
    // street's fixed bet. An intervening caller does not inherit another
    // player's rights, and turn/river use the big bet rather than the blind.
    const reopenIncrement = isFixedLimitVariant(this.config.gameVariant)
      ? this.streetBetSize() / 2
      : Math.max(this.config.bigBlind, this.state.lastRaise);
    if (playerLastIdx !== -1 && this.state.currentBet - player.bet >= reopenIncrement - 0.005) {
      return true;
    }

    if (lastFullAggressorSeat !== -1 && lastFullAggressorSeat !== player.seat) {
      // Reopened only if the full raise landed AFTER the player's last action.
      return playerLastIdx < lastFullAggressorIdx;
    }

    // No full aggression this street (only limps / short all-ins), or the player
    // is themselves the last full aggressor: they may raise only if they have not
    // yet voluntarily acted (an open-raise or the blind/straddle option).
    return playerLastIdx === -1;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Getters
  // ─────────────────────────────────────────────────────────────────────────

  /** Private stats input owned by this controller, never a reconstructed action. */
  getAllInRunoutWitness(): AllInRunoutWitness | null {
    return this.allInRunoutWitness;
  }

  /** Private durable continuation. Never attach this string to a public frame. */
  private riverRecoveryWithoutDeck = false;

  /** Lifecycle facts only; this is not a private continuation or a receipt. */
  getLifecyclePhase(): Readonly<{ handStarted: boolean; handCompleted: boolean }> {
    return { handStarted: this.handStarted, handCompleted: this.handCompleted };
  }

  /**
   * Capture detached public continuation metadata (`handStarted` and `publicState`
   * with `deck: []`) synchronously alongside `serializeRecoveryState()` so live
   * F06 retention skips `JSON.parse(batch.controller)` on the main thread while
   * keeping durable retained bytes identical (incident 1e532243 Phase 5).
   */
  capturePublicContinuationMetadata(): { handStarted: boolean; publicState: GameState } {
    const { deck: _deck, ...state } = this.state;
    return {
      handStarted: this.handStarted,
      publicState: {
        ...state,
        deck: [],
        players: state.players.map((p) => ({
          ...p,
          cards: p.cards.map((c) => ({ ...c })),
          ...(p.knownDeadCards ? { knownDeadCards: p.knownDeadCards.map((c) => ({ ...c })) } : {}),
        })),
        communityCards: state.communityCards.map((c) => ({ ...c })),
        communityCards2: state.communityCards2
          ? state.communityCards2.map((c) => ({ ...c }))
          : state.communityCards2,
        communityCards3: state.communityCards3
          ? state.communityCards3.map((c) => ({ ...c }))
          : state.communityCards3,
        pots: state.pots.map((p) => ({ ...p, eligiblePlayers: [...p.eligiblePlayers] })),
        actionHistory: state.actionHistory.map((a) =>
          a.publicNode ? { ...a, publicNode: structuredClone(a.publicNode) } : { ...a }
        ),
      } as GameState,
    };
  }

  serializeRecoveryState(): string {
    if (this.boardDealtOutsideState)
      throw new Error('Hand Recovery Requires The External Runout Original');
    const { deck: _deck, ...state } = this.state;
    return JSON.stringify(
      {
        version: 1,
        handStarted: this.handStarted,
        handCompleted: this.handCompleted,
        config: this.config,
        state,
        deck: this.getRemainingDeck(),
        deckAvailability: this.riverRecoveryWithoutDeck ? 'unused_after_river' : 'complete',
        riverCalled: [...this.riverCalled],
        pineappleDiscardsRemaining: [...this.pineappleDiscardsRemaining],
        pineappleKnownDeadCards: [...this.pineappleKnownDeadCards],
        preparedPineappleRunoutDiscards: this.preparedPineappleRunoutDiscards
          ? {
              flopKey: this.preparedPineappleRunoutDiscards.flopKey,
              decisions: [...this.preparedPineappleRunoutDiscards.decisions],
            }
          : null,
        activeBoardCount: this.activeBoardCount,
        allInShowdownLocked: this.allInShowdownLocked,
        allInRunoutWitness: this.allInRunoutWitness,
        postedBlindSeats: this.postedBlindSeats,
        pendingWinnersByBoard: this.pendingWinnersByBoard,
        pendingPerPotAwards: this.pendingPerPotAwards,
        handFsm: this.handFSM.state,
      },
      (_key, value) => (typeof value === 'bigint' ? { recoveryBigInt: value.toString() } : value)
    );
  }

  static fromRecoveryState(
    encoded: string,
    tableId: string,
    handNumber: number,
    readPublicTournamentStage?: import('./HorsePublicTournamentStage.js').HorsePublicTournamentReader,
    originalActuationAllowed: () => boolean = () => true
  ): HandController {
    const refuse = (): never => {
      throw new Error('Hand Recovery State Is Invalid');
    };
    if (typeof encoded !== 'string' || Buffer.byteLength(encoded) > 262144) refuse();
    const input = JSON.parse(encoded, (_key, value) => {
      if (value && typeof value === 'object' && 'recoveryBigInt' in value) {
        if (
          Object.keys(value).length !== 1 ||
          typeof value.recoveryBigInt !== 'string' ||
          !/^(0|[1-9][0-9]{0,30})$/.test(value.recoveryBigInt)
        )
          refuse();
        return BigInt(value.recoveryBigInt);
      }
      return value;
    });
    if (
      !input ||
      input.version !== 1 ||
      input.config?.tableId !== tableId ||
      input.config?.handNumber !== handNumber ||
      !Number.isSafeInteger(handNumber) ||
      handNumber < 1 ||
      !input.state ||
      !Array.isArray(input.deck)
    )
      refuse();
    const state = input.state as Omit<GameState, 'deck'>;
    if (
      !['preflop', 'flop', 'pineapple_discard', 'turn', 'river', 'showdown'].includes(
        state.stage
      ) ||
      typeof input.handStarted !== 'boolean' ||
      typeof input.handCompleted !== 'boolean' ||
      (input.handCompleted && !input.handStarted) ||
      (!input.handStarted && (state.stage !== 'preflop' || input.handFsm !== 'idle')) ||
      !Array.isArray(state.players) ||
      state.players.length < 2 ||
      state.players.length > 9 ||
      !Array.isArray(state.actionHistory) ||
      state.actionHistory.length > 1000 ||
      !Array.isArray(state.pots) ||
      state.pots.length > 30 ||
      typeof state.sawFlop !== 'boolean' ||
      !Number.isInteger(state.currentPlayerSeat) ||
      !Number.isInteger(state.dealerSeat) ||
      !Number.isInteger(state.lastAggressorSeat) ||
      'deck' in state ||
      ![1, 2, 3].includes(input.activeBoardCount) ||
      typeof input.allInShowdownLocked !== 'boolean' ||
      (input.handStarted && !input.handCompleted && input.handFsm !== state.stage) ||
      (input.handCompleted && input.handFsm !== 'idle' && input.handFsm !== 'settlement')
    )
      refuse();
    const nonnegative = (value: unknown) =>
      typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= 0 &&
      value <= Number.MAX_SAFE_INTEGER;
    for (const amount of [
      state.pot,
      state.currentBet,
      state.lastRaise,
      state.minRaise,
      input.config.smallBlind,
      input.config.bigBlind,
    ])
      if (!nonnegative(amount)) refuse();
    const seats = new Set<number>(),
      users = new Set<string>();
    for (const p of state.players) {
      if (
        !p ||
        !Number.isInteger(p.seat) ||
        p.seat < 1 ||
        p.seat > 9 ||
        seats.has(p.seat) ||
        typeof p.user_id !== 'string' ||
        !p.user_id ||
        users.has(p.user_id) ||
        !Array.isArray(p.cards) ||
        p.cards.length > 6 ||
        ![p.stack, p.bet, p.totalInvested, p.deadInvested ?? 0, p.returnedUncalled ?? 0].every(
          nonnegative
        ) ||
        ![p.is_all_in, p.is_folded, p.is_sitting_out].every((v) => typeof v === 'boolean')
      )
        refuse();
      seats.add(p.seat);
      users.add(p.user_id);
    }
    if (state.currentPlayerSeat !== -1 && !seats.has(state.currentPlayerSeat)) refuse();
    const seatEntries = (value: unknown): value is Array<[number, unknown]> =>
      Array.isArray(value) &&
      value.length <= 9 &&
      value.every((e) => Array.isArray(e) && e.length === 2 && seats.has(e[0])) &&
      new Set(value.map((e) => e[0])).size === value.length;
    if (
      !seatEntries(input.riverCalled) ||
      input.riverCalled.some((e: [number, unknown]) => typeof e[1] !== 'boolean') ||
      !seatEntries(input.pineappleKnownDeadCards) ||
      !Array.isArray(input.pineappleDiscardsRemaining) ||
      input.pineappleDiscardsRemaining.length > 9 ||
      input.pineappleDiscardsRemaining.some((s: number) => !seats.has(s))
    )
      refuse();
    const prepared = input.preparedPineappleRunoutDiscards;
    if (
      prepared !== null &&
      (!prepared ||
        typeof prepared.flopKey !== 'string' ||
        prepared.flopKey.length > 100 ||
        !seatEntries(prepared.decisions) ||
        prepared.decisions.some(
          (e: [number, unknown]) => !Number.isInteger(e[1]) || Number(e[1]) < 0 || Number(e[1]) > 2
        ))
    )
      refuse();
    const boards = [state.communityCards, state.communityCards2, state.communityCards3];
    if (boards.some((b) => !Array.isArray(b) || b.length > 5)) refuse();
    const allCards = [
      ...input.deck,
      ...state.players.flatMap((p) => p.cards),
      ...boards.flat(),
      ...input.pineappleKnownDeadCards.map((e: [number, Card]) => e[1]),
    ];
    // Validates every card and every duplicate, including across private holes
    // and the future deck. No reshuffle can repair missing original evidence.
    new Deck(allCards);
    const unusedAfterRiver = input.deckAvailability === 'unused_after_river';
    if (unusedAfterRiver) {
      // A legacy single-board tournament river never draws another card.
      // Missing unused cards stay missing: an empty deck cannot manufacture
      // a later street or a second board, and is never shuffled on recovery.
      if (
        input.config.isTournament !== true ||
        input.deck.length !== 0 ||
        (state.stage !== 'river' && !(input.handCompleted && state.stage === 'showdown')) ||
        state.communityCards.length !== 5 ||
        state.communityCards2.length !== 0 ||
        state.communityCards3.length !== 0 ||
        input.activeBoardCount !== 1 ||
        input.config.bombPot ||
        input.config.insuranceEnabled
      )
        refuse();
    } else if (
      (input.deckAvailability !== undefined && input.deckAvailability !== 'complete') ||
      allCards.length !== deckSizeFor(input.config.gameVariant)
    )
      refuse();
    if (Math.abs(state.players.reduce((n, p) => n + p.totalInvested, 0) - state.pot) > 0.005)
      refuse();
    const controller = new HandController(
      input.config,
      state.players,
      state.dealerSeat,
      readPublicTournamentStage
    );
    controller.state = { ...structuredClone(state), deck: new Deck(input.deck) };
    controller.handStarted = input.handStarted;
    controller.handCompleted = input.handCompleted;
    controller.handFSM = createHandStateMachine(input.handFsm);
    for (const [seat, called] of input.riverCalled) controller.riverCalled.set(seat, called);
    controller.pineappleDiscardsRemaining = new Set(input.pineappleDiscardsRemaining);
    controller.pineappleKnownDeadCards = new Map(input.pineappleKnownDeadCards);
    controller.preparedPineappleRunoutDiscards = prepared
      ? { flopKey: prepared.flopKey, decisions: new Map(prepared.decisions) }
      : null;
    controller.activeBoardCount = input.activeBoardCount;
    controller.allInShowdownLocked = input.allInShowdownLocked;
    controller.allInRunoutWitness = input.allInRunoutWitness;
    controller.postedBlindSeats = input.postedBlindSeats;
    controller.riverRecoveryWithoutDeck = unusedAfterRiver;
    controller.pendingWinnersByBoard = input.pendingWinnersByBoard;
    controller.pendingPerPotAwards = input.pendingPerPotAwards;
    controller.originalActuationAllowed = originalActuationAllowed;
    controller.recoveryAwaitingResume = true;
    return controller;
  }

  /**
   * Narrow legacy admission: the full board is durable and river betting has
   * not begun. Call only after SQL proves the exact reserved original, current
   * lease, unchanged seat generations, stakes and original table contract.
   * A pre-river snapshot cannot enter this path without its missing deck.
   */
  static fromLegacyUnactedRiver(
    config: HandConfig,
    saved: Omit<GameState, 'deck'>,
    postedBlinds: { smallBlind: number | null; bigBlind: number },
    readPublicTournamentStage?: import('./HorsePublicTournamentStage.js').HorsePublicTournamentReader
  ): HandController {
    const refuse = (): never => {
      throw new Error('Legacy River Original Is Unproven');
    };
    if (
      config.isTournament !== true ||
      config.gameVariant === 'pineapple' ||
      config.bombPot ||
      config.killPot ||
      config.allInOrFold ||
      config.insuranceEnabled ||
      config.rakeConfig.percent !== 0 ||
      config.rakeConfig.cap !== 0 ||
      config.bbjConfig?.enabled ||
      saved.stage !== 'river' ||
      saved.currentBet !== 0 ||
      saved.communityCards.length !== 5 ||
      saved.communityCards2.length !== 0 ||
      saved.communityCards3.length !== 0 ||
      !saved.sawFlop ||
      saved.actionHistory.some((a) => a.stage === 'river') ||
      saved.players.some((p) => p.bet !== 0 || p.is_all_in) ||
      saved.players.filter((p) => !p.is_folded && !p.is_sitting_out).length !== 2 ||
      !saved.players.some(
        (p) => p.seat === saved.currentPlayerSeat && !p.is_folded && !p.is_sitting_out
      )
    )
      refuse();
    const payload = JSON.stringify({
      version: 1,
      config,
      state: saved,
      deck: [],
      deckAvailability: 'unused_after_river',
      handStarted: true,
      handCompleted: false,
      riverCalled: [],
      pineappleDiscardsRemaining: [],
      pineappleKnownDeadCards: [],
      preparedPineappleRunoutDiscards: null,
      activeBoardCount: 1,
      allInShowdownLocked: false,
      allInRunoutWitness: null,
      postedBlindSeats: postedBlinds,
      pendingPerPotAwards: [],
      handFsm: 'river',
    });
    return HandController.fromRecoveryState(
      payload,
      config.tableId,
      config.handNumber,
      readPublicTournamentStage
    );
  }

  private recoveryAwaitingResume = false;

  /** The owner wires the normal event sink before opening this continuation. */
  resumeRecoveredHand(): void {
    if (!this.originalActuationAllowed()) return;
    if (!this.recoveryAwaitingResume) return;
    this.recoveryAwaitingResume = false;
    // Terminal events belong to the durable outbox; replaying them is the
    // engine's job. Never evaluate or credit this controller a second time.
    if (this.handCompleted) return;
    if (!this.handStarted) {
      this.start();
      return;
    }
    if (this.state.stage === 'pineapple_discard') {
      if (this.pineappleDiscardsRemaining.size === 0) this.checkPineappleDiscardsComplete();
      else
        this.emit({
          type: 'PINEAPPLE_DISCARD_REQUIRED',
          seats: [...this.pineappleDiscardsRemaining],
        });
    } else if (this.state.currentPlayerSeat >= 0) this.emitTurnChange();
    else
      this.emit({
        type: 'ALL_IN_RUNOUT',
        board: [...this.state.communityCards],
        board2: this.multiBoardActive ? [...this.state.communityCards2] : undefined,
        board3: this.activeBoardCount >= 3 ? [...this.state.communityCards3] : undefined,
        pot: this.state.pot,
        players: this.getActivePlayers().map((p) => ({ ...p })),
      });
  }

  /** O(1) scalar accessors for hot-path fences that do not need a cloned GameState (1e532243). */
  getCurrentPlayerSeat(): number {
    return this.state.currentPlayerSeat;
  }

  getStage(): HandStage {
    return this.state.stage;
  }

  getState(options?: { includeActionOrigins?: boolean }): GameState {
    return {
      ...this.state,
      players: this.state.players.map((p) => ({ ...p, cards: [...p.cards] })),
      communityCards: [...this.state.communityCards],
      pots: this.state.pots.map((p) => ({ ...p, eligiblePlayers: [...p.eligiblePlayers] })),
      // Decision workers need accepted provenance to exclude automatic actions.
      // Public state continues to expose the hand action without its executor.
      actionHistory: options?.includeActionOrigins
        ? [...this.state.actionHistory]
        : this.state.actionHistory.map((entry) => {
            if (entry.origin === undefined) return entry;
            const { origin: _origin, ...publicAction } = entry;
            return publicAction;
          }),
    };
  }

  /**
   * Phase 5 Round 1: one authoritative legality contract for clients and the
   * live horse worker. This deliberately calls the same private rule functions
   * as performAction(), rather than asking either consumer to infer reopening,
   * fixed-limit or pot-limit rights from a reduced state object.
   */
  public getAuthoritativeActionState(
    userId: string,
    opts: { asIfToAct?: boolean } = {}
  ): AuthoritativeActionState | null {
    const player = this.state.players.find((p) => p.user_id === userId);
    if (!player) return null;

    // `asIfToAct` (read-only): the menu this seat would hold if the action
    // reached it with the table exactly as it stands now. Lightning's early
    // fold asks it for a horse that is not yet on the turn; nothing here can
    // act on it, and performAction still demands the real turn.
    const asIfToAct = opts.asIfToAct === true;
    const bettingState = this.buildBettingState(player);
    const canAct =
      (asIfToAct || this.state.currentPlayerSeat === player.seat) &&
      !player.is_folded &&
      !player.is_all_in &&
      !player.is_sitting_out &&
      player.stack > 0;
    let legalActions = canAct ? this.getAvailableActions(player) : [];
    const hasBet = legalActions.includes('bet');
    const hasRaise = legalActions.includes('raise');
    const hasSizedWager = hasBet || hasRaise;
    const wholeChip = this.config.isTournament === true || this.config.asset === 'diamonds';
    const cents = (value: number): number => Math.round(value * 100) / 100;
    const snapMin = (value: number): number => (wholeChip ? Math.ceil(value - 1e-6) : cents(value));
    const snapMax = (value: number): number =>
      wholeChip ? Math.floor(value + 1e-6) : cents(value);
    const snapCall = (value: number): number => (wholeChip ? Math.round(value) : cents(value));

    let minRaiseTo: number | null = null;
    let maxRaiseTo: number | null = null;
    if (hasSizedWager) {
      minRaiseTo = snapMin(
        hasRaise ? this.state.currentBet + bettingState.minRaise : bettingState.minRaise
      );
      const stackBound = hasRaise ? player.bet + player.stack : player.stack;
      const structureBound =
        bettingState.maxRaise === undefined
          ? Infinity
          : hasRaise
            ? this.state.currentBet + bettingState.maxRaise
            : bettingState.maxRaise;
      maxRaiseTo = snapMax(Math.min(stackBound, structureBound));
      // A stack below the ordinary minimum can still act through the explicit
      // all_in action, but there is no legal sized bet/raise interval. Do not
      // advertise an impossible range with min > max.
      if (maxRaiseTo < minRaiseTo - 0.005) {
        legalActions = legalActions.filter((action) => action !== (hasRaise ? 'raise' : 'bet'));
        minRaiseTo = null;
        maxRaiseTo = null;
      }
    }

    return {
      schemaVersion: 1,
      heroSeat: player.seat,
      currentPlayerSeat: asIfToAct ? player.seat : this.state.currentPlayerSeat,
      canAct,
      legalActions,
      toCall: snapCall(Math.max(0, bettingState.toCall)),
      minRaiseTo,
      maxRaiseTo,
      structure: bettingState.structure ?? 'no_limit',
      fixedBetSize: isFixedLimitVariant(this.config.gameVariant) ? this.streetBetSize() : null,
      wagersCapped: bettingState.wagersCapped === true,
    };
  }

  /** Exact per-hand rake rules; cloned so a decision cannot mutate settlement. */
  /** The owner's Diamond schedule this hand was dealt under, or null. */
  public getDiamondRakeScheduleSnapshot(): HandConfig['diamondRakeSchedule'] {
    return this.config.diamondRakeSchedule ?? null;
  }

  public getRakeConfigSnapshot(): RakeConfig {
    return {
      ...this.config.rakeConfig,
      ...(this.config.asset === 'diamonds' &&
      !this.config.isTournament &&
      this.config.diamondRakeSchedule
        ? {
            diamondCashFees: {
              schedule: snapshotDiamondCashFees(this.config.diamondRakeSchedule),
              variant: this.config.gameVariant,
              doubleBoard: this.multiBoardActive,
            },
          }
        : {}),
      playerCountCaps: this.config.rakeConfig.playerCountCaps?.map((tier) => ({ ...tier })),
      timedRake: this.config.rakeConfig.timedRake
        ? { ...this.config.rakeConfig.timedRake }
        : undefined,
    };
  }

  /** Identity of the hand whose configuration owns the displayed stakes. */
  public getHandNumber(): number {
    return this.config.handNumber;
  }

  /** Dealt stakes stay fixed even when the table advances to its next level. */
  public getBlindSnapshot(): {
    smallBlind: number;
    bigBlind: number;
    ante: number;
    bigBlindAnte: boolean;
  } {
    return {
      smallBlind: this.config.smallBlind,
      bigBlind: this.config.bigBlind,
      ante: this.config.ante ?? 0,
      bigBlindAnte: this.config.bigBlindAnte === true,
    };
  }

  /** Actual live straddle posted at the deal of THIS hand (0 when unstraddled). */
  public getPostedStraddleSnapshot(): {
    amount: number;
    seat: number | null;
  } {
    if (this.postedStraddles.length === 0) {
      return { amount: 0, seat: null };
    }
    const last = this.postedStraddles[this.postedStraddles.length - 1]!;
    return { amount: last.amount, seat: last.seat };
  }

  public getChipRulesSnapshot(): {
    asset: 'chips' | 'diamonds';
    chipUnit: 0.01 | 1;
    bbjConfig: HandConfig['bbjConfig'] | null;
  } {
    return {
      asset: this.config.asset === 'diamonds' ? 'diamonds' : 'chips',
      chipUnit: this.config.isTournament || this.config.asset === 'diamonds' ? 1 : 0.01,
      bbjConfig: this.config.bbjConfig ? { ...this.config.bbjConfig } : null,
    };
  }

  getCurrentPlayer(): SeatPlayer | undefined {
    return this.state.players.find((p) => p.seat === this.state.currentPlayerSeat);
  }

  getCommunityCards(): Card[] {
    return [...this.state.communityCards];
  }

  getPot(): number {
    return this.state.pot;
  }

  /**
   * FIX 97: Get remaining deck cards for RIT dual/triple board dealing.
   * Returns a copy of the remaining cards without modifying the deck.
   */
  getRemainingDeck(): import('../types.js').Card[] {
    const deck = this.state.deck as unknown as import('./PokerEngine.js').Deck;
    return deck.getRemainingCards();
  }

  /**
   * FIX 97: Get current pots structure for RIT per-pot resolution.
   */
  getPots(): import('../types.js').Pot[] {
    return this.state.pots.map((p) => ({ ...p, eligiblePlayers: [...p.eligiblePlayers] }));
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Runout-settlement helpers (shared by ServerTableEngine's RIT path so it
  // uses the SAME uncalled-bet / pot / rake logic as completeHand). AUDIT FIX
  // 2026-07-19: RIT previously read getPots() (empty before completeHand) and
  // distributed the FULL pot with no rake — destroying the pot and minting
  // rake. These expose the canonical pieces.
  // ─────────────────────────────────────────────────────────────────────────

  /** Return the uncalled bet to its bettor (idempotent-ish; call once). */
  public settleUncalledBet(): number {
    if (this.refuseUnlessRunout('settleUncalledBet')) return 0;
    return this.returnUncalledBet();
  }

  /** Live side pots computed from current contributions (not the cached ones). */
  public computeLivePots(): import('../types.js').Pot[] {
    return calculatePots(this.state.players);
  }

  /**
   * Pot already in the middle that this player can win after matching the
   * current wager, excluding the player's own not-yet-committed call.
   */
  public getContestablePotForCall(userId: string): number | null {
    const player = this.state.players.find((candidate) => candidate.user_id === userId);
    if (!player) return null;
    return calculateContestablePot(
      this.state.players,
      userId,
      this.buildBettingState(player).toCall
    );
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════
   * THE ONE PLACE RAKE AND THE BBJ DROP ARE PRICED (Dan 2026-08-29)
   * ═══════════════════════════════════════════════════════════════════════
   *
   * Every settlement path — completeHand, finalizeRunout (RIT / skip-
   * distribution), and the insurance/EV pricing path — MUST call this.
   * Three hand-copied versions of this arithmetic existed and had already
   * drifted apart twice:
   *
   *   1. all three carried `potInBB >= minPotBB` on the FEE, which is the
   *      PAYOUT rule — 49% of raked hands fed the jackpot nothing until
   *      2026-08-29;
   *   2. finalizeRunout was missing the pot-overage clamp the other two had,
   *      so a small RIT pot could be charged more than it held and mint
   *      chips. Caught by the post-fix hardening sweep before it bit.
   *
   * COLLECTION RULE (Dan, verbatim): "IF THERE IS A FLOP, BBJ SHOULD BE
   * RAKED (3 OR MORE PLAYERS DEALT INTO THE HAND)... BAD BEAT JACKPOT IS
   * ONLY PAID OUT IF THERE IS MORE THEN 10 BB IN THE POT." Pot size never
   * gates the drop; BBJ_RULES.minPotBB gates detectBBJHit only.
   *
   * INVARIANT, enforced here and nowhere else: rake + bbjFee <= pot, with
   * the BBJ drop yielding first (the pot is the only source of both).
   */
  public priceDeductions(
    flopSeen: boolean,
    pot: number,
    opts: { forecast?: boolean } = {}
  ): { rake: number; bbjFee: number } {
    /* ═══ NO FLOP, NO DROP IS SETTLED BY THE BOARD, NOT BY A FLAG ══════════
       2026-08-31. `sawFlop` is a mutable flag written in five places; the
       board is the evidence. Every time the two have disagreed, the flag has
       been the wrong one — HandFuzzer has asserted
       `sawFlop === board.length >= 3` since the 2026-08-18 rake-leak fix, and
       on 2026-08-31 the rake-law alarm (migration 20260831140000) caught the
       same disagreement in production, which the fuzzer's seeded hands never
       reach: 20 live cash hands that ended PREFLOP were charged the full 10%
       (5% heads-up) of a pot no card was ever dealt to.

       They are not ambiguous. Hand 3900820, NLH 2/4 heads-up: SB posts 2, BB
       posts 4, SB folds, 2 returned — a walk, pot 4.00, raked 0.20, winner
       paid 3.80. Hand 3805102, 1/2 seven-handed: one raise, everyone folds,
       pot 5.00, raked 0.50. Board empty, no showdown, nothing to drop on.
       9.15 chips across 20 hands, taken from players who folded before the
       flop. Small money; the wrong money.

       So the flag alone no longer authorises a drop. A drop needs a board:
       three community cards in this controller's own state, or markFlopSeen()
       — the RIT path, which builds its boards outside this state and is the
       ONE legitimate way a fully-dealt hand has no board here. Anything else
       is priced as what the record shows: no flop, no drop. The disagreement
       is REPORTED rather than swallowed, because the flag going wrong is a
       real bug that still needs finding, and this refuses its money without
       hiding it.

       `forecast` is the insurance dialog pricing a runout that has not been
       dealt yet (computeRakeAndBBJ(true)). It moves no chips and must keep
       quoting what the completed hand will pay, so it is exempt. */
    const boardDealt = this.boardCorroboratesAFlop();
    let flopCounts = flopSeen;
    if (flopSeen && !boardDealt && !opts.forecast) {
      flopCounts = false;
      reportError(
        new Error(
          `[HandController] sawFlop was true with NO board on hand ` +
            `${this.config.handNumber} (stage ${this.state.stage}, pot ${pot}, ` +
            `${this.state.players.length} seats) - priced as no flop, no drop. ` +
            `The rake and BBJ drop were refused; the flag is what needs fixing.`
        ),
        'HandController.saw_flop_without_board'
      );
      /* And durably, where it can be READ. error reporting is where the first version
         of this sent the finding, and error reporting is not queryable from the place
         the rake-law alarm lives, so the two halves of the same incident sat
         in two systems and only one of them could be joined to a hand id.
         financial_alerts is the server's durable money-alarm table and takes
         a structured context; this is a money path refusing to pay, which is
         exactly what it is for. Fire-and-forget on the settlement hot path —
         raiseFinancialAlert never throws and never rejects (and re-escalates
         a throttled critical to error reporting by itself). */
      void raiseFinancialAlert(
        'critical',
        'HandController.saw_flop_without_board',
        `Hand ${this.config.handNumber} asked for rake on a board that does not exist - refused`,
        {
          tableId: this.config.tableId,
          handNumber: this.config.handNumber,
          stage: this.state.stage,
          pot,
          seats: this.state.players.length,
          boardLength: this.state.communityCards.length,
          board: this.state.communityCards.map((c) => `${c.rank}${c.suit}`),
          board2Length: this.state.communityCards2.length,
          gameVariant: this.config.gameVariant,
          bombPot: Boolean(this.config.bombPot),
          // The last few actions say what the hand was actually doing when the
          // flag went wrong. The live evidence is that these hands record a
          // stage of 'showdown' on ordinary preflop folds, so the stage each
          // action was taken at is the thread to pull.
          recentActions: this.state.actionHistory.slice(-6).map((a) => ({
            seat: a.seat,
            action: a.action,
            amount: a.amount,
            stage: a.stage,
          })),
        }
      );
    }

    const playerCount = this.state.players.filter((p) => !p.is_sitting_out).length;
    /* ═══ A DIAMOND CASH HAND IS PRICED BY ITS SETTINGS (2026-10-06) ══════
       The chip ladder cannot price this hand and must not be asked to: a
       Diamond table's `rake_percent` and `rake_cap_bb` are required to be
       EXPLICITLY ZERO by DiamondCashBoundary, so `calculateRake` answers zero
       on every Diamond hand - which is exactly the defect this replaces. The
       owner's published Diamond schedule arrives on the hand config, read
       once at the deal, and prices it here, where the rake is taken out of
       the pot before anyone is paid.

       THE POT IS THE SETTLER'S POT. `fn_poker_diamond_settle_cash_hand`
       recomputes from `sum(contributed)` over the roster the engine sends,
       and `contributed` is each seat's `totalInvested` net of a returned
       uncalled bet - already returned, a few lines into completeHandInner,
       before this runs. Summing that here rather than reading `state.pot` a
       second time is what makes the engine's number and the settler's number
       the same number instead of two numbers that usually agree.

       AND THE SAME DEALT COUNT. The bracket is `count(*) FILTER (WHERE
       dealt_in)`, and this controller's roster IS the hand's dealt roster, so
       it is counted and not filtered by anything else - `playerCount` above
       filters sitting-out seats for the chip ladder and is a different
       question. HORSES ARE PLAYERS (CLAUDE.md 10.5): there is no seat
       identity in any of these three numbers. */
    const diamondSchedule = this.config.diamondRakeSchedule;
    if (diamondSchedule) {
      const diamondRake = priceDiamondCashRake(diamondSchedule, {
        pot: this.state.players.reduce(
          (total, player) => total + wholeDiamondsContributed(player.totalInvested ?? 0),
          0
        ),
        dealtIn: this.state.players.length,
        /* The hand's own money-facing flop fact: `flopCounts` is
           `state.sawFlop` AND a board that corroborates it, which is
           `handSawFlopForMoney()` by construction on every path that moves
           money. The settler reads that same expression as `hand_saw_flop`. */
        sawFlop: flopCounts,
      });
      /* Rake and jackpot drops share the independent whole-Diamond schedule.
         Refuse an impossible combined deduction rather than clipping a fee. */
      const bbjFee = diamondSchedule.jackpot
        ? priceDiamondCashJackpotDrop(diamondSchedule.jackpot, {
            pot: this.state.players.reduce(
              (total, player) => total + wholeDiamondsContributed(player.totalInvested ?? 0),
              0
            ),
            dealtIn: this.state.players.length,
            sawFlop: flopCounts,
            variant: this.config.gameVariant,
            doubleBoard:
              this.state.communityCards2.length > 0 || this.state.communityCards3.length > 0,
          })
        : 0;
      if (diamondRake + bbjFee > pot) throw new Error('diamond_jackpot_deductions_exceed_pot');
      return { rake: diamondRake, bbjFee };
    }
    const rake = calculateRake(pot, flopCounts, this.config.rakeConfig, playerCount);

    let bbjFee = 0;
    const bbjCfg = this.config.bbjConfig;
    if (bbjCfg && bbjCfg.enabled && flopCounts && playerCount >= bbjCfg.minPlayersDealt) {
      bbjFee = Math.round(this.config.bigBlind * bbjCfg.feeBB * 100) / 100;
    }

    // Total deductions can never exceed the pot. BBJ yields first, then rake.
    if (rake + bbjFee > pot) {
      const overage = Math.round((rake + bbjFee - pot) * 100) / 100;
      if (overage <= bbjFee) {
        bbjFee = Math.round((bbjFee - overage) * 100) / 100;
      } else {
        bbjFee = 0;
        return { rake: Math.max(0, Math.min(rake, pot)), bbjFee: 0 };
      }
    }
    return { rake, bbjFee };
  }

  /** Rake + BBJ fee for the current pot, using the same rules as completeHand.
   *
   * PREFLOP INSURANCE FIX 2026-08-28: `assumeFlop` prices the deductions as
   * if the flop is already seen. An all-in runout ALWAYS deals to the river,
   * so a PREFLOP insurance offer priced on sawFlop=false claimed zero rake
   * and overstated "For Winning" by the full rake + BBJ drop. Default false
   * keeps every other caller (RIT settlement, etc.) exactly as before. */
  public computeRakeAndBBJ(assumeFlop: boolean = false): { rake: number; bbjFee: number } {
    // `assumeFlop` is a FORECAST of a runout that has not been dealt yet, so
    // it is exempt from the board-corroboration rule priceDeductions applies
    // to money that is actually leaving a pot.
    return this.priceDeductions(this.state.sawFlop || assumeFlop, this.state.pot, {
      forecast: assumeFlop,
    });
  }

  /** Dealer seat (for odd-chip allocation in RIT). */
  public getDealerSeat(): number {
    return this.state.dealerSeat;
  }

  /** Variant for this hand. */
  public getVariant(): import('../types.js').GameVariant {
    return this.config.gameVariant;
  }
}
