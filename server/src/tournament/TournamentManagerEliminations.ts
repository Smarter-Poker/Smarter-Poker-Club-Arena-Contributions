/**
 * TournamentManager, layer 2/3 — eliminations, bounties, payouts.
 *
 * Split out of the 4,096-line `src/GameServer.ts` monolith on 2026-07-28
 * (engine audit D21 — god-class decomposition). Behavior is preserved
 * line-for-line: the only edits are module boundaries, `private` widened to
 * `protected` where a member is reached across the split, and `abstract`
 * declarations for the hooks each layer calls on the layer below.
 */

import nodeCrypto from 'node:crypto';
import { tableStateHub } from '../transport/TableStateHub.js';
import {
  readDurableTerminalRequest,
  adoptDurableTerminalRequest,
  TerminalPrepareBusyError,
} from './terminalDurableRequest.js';
import { UUID_SHAPE as UUID } from '../lib/uuidShape.js';
import { isMaintenanceFrozen, isTerminalSettlementFrozen } from '../maintenance/freezeState.js';
import { supabase } from '../services/supabase.js';
import { fetchAllRows } from '../services/supabase/pagination.js';
import { raiseFinancialAlert } from '../services/financialAlerts.js';
import { describeError, reportError, reportWarning } from '../services/errorReporter.js';
import {
  mysteryChestHoldMs,
  mysteryChestPostRevealMs,
  MYSTERY_BOUNTY_QUEUE_COALESCE_MS,
} from '../config/mysteryChestSpec.js';
import { MYSTERY_BOUNTY_REVEAL_DELAY_MS, formatBountyTier } from '../config/mysteryBountySpec.js';
import { buildRecipientClaims } from './mysteryBountyDraw.js';
import { buildPrizeLadder, prizeRankOf } from './mysteryPrizeLadder.js';
import {
  acceptedZeroStackSettlement,
  persistedKnockoutEvidence,
  type PersistedKnockoutEvidence,
  type StackSettlementResult,
} from './bountyAttributionGate.js';
import { TournamentManagerBase, type SatelliteBoundaryBlocker } from './TournamentManagerBase.js';
import {
  eliminationSweepMs,
  eliminationSweepsInflight,
  tournamentFinishRefusalsTotal,
  classifyFinishRefusal,
} from '../observability/engineInstruments.js';
import { computePlacePrize, prizePoolAvailableToPlaces } from './payoutMath.js';
import { UNIT_CENTS_ASSET_NOT_READ } from './tournamentUnit.js';
import { resolvePayoutStructure, parsePayoutStructure } from './payoutStructure.js';
import type { ServerTableEngine } from '../engine/ServerTableEngine.js';
import type { VerifiedTournamentCompletionReceipt } from './completionSettlementReceipt.js';
import {
  resolveOriginalTerminalOutcome,
  readCommittedTournamentTerminalReceipt,
  requestTournamentTerminalReceipt,
  TerminalSettlementDisagreementError,
  TerminalSettlementNotSentError,
  TerminalSettlementOutcomeUnknownError,
  TerminalSettlementRefusedError,
} from './terminalSettlementRpc.js';
import type { VerifiedSatelliteSettlementReceipt } from './satelliteSettlementReceipt.js';
import type { VerifiedSatelliteQualifierReceipt } from './satelliteQualifierReceipt.js';
import { satelliteBubbleLines, type SatelliteBubbleLines } from './satelliteBubbleLine.js';

/**
 * A tournament chip purchase refused before it wrote anything, because a lock
 * it needed was busy (55P03 TOURNAMENT_PURCHASE_PLAYER_BUSY: the player's keys,
 * or a bounty settle past its 500 ms bound, 20261119013430). The same request
 * is idempotent, so the caller may send it again.
 *
 * ANY 55P03 IS BUSY (2026-11-26). process_tournament_rebuy also takes the
 * player's profiles row FOR NO KEY UPDATE NOWAIT, and that NOWAIT raises the
 * bare Postgres text "could not obtain lock on row in relation "profiles""
 * with no PLAYER_BUSY marker. Seven horse rebuys in the 24 hours to
 * 2026-11-26 21:45 UTC ended "purchase_unproven" on that text and waited a
 * whole re-ask cycle. A 55P03 is a database error: the RPC's transaction rolled
 * back and nothing was written, whichever lock refused, so the same idempotent
 * request is safe to send again exactly as the marked refusal is.
 */
export function isTournamentPurchasePlayerBusy(
  error: { code?: string; message?: string } | null | undefined
): boolean {
  return !!error && error.code === '55P03';
}

/**
 * A tournament chip purchase refused by a rule that the same request cannot
 * pass on a resend inside the decision window: 23514 check_violation, raised by
 * the booking cap trigger (fn_enforce_booking_game_cap, "FOUR TABLE LIMIT") or
 * a balance CHECK. The transaction rolled back, so nothing was bought. On
 * 2026-11-26 05:36:58-05:37:17 one horse's rebuy was refused FOUR TABLE LIMIT
 * twelve times because the input device re-asked the unanswered offer every
 * two seconds. A human shown that refusal does not click again; the horse
 * takes it as its final no.
 */
export function isFinalTournamentPurchaseRefusal(
  error: { code?: string; message?: string } | null | undefined
): boolean {
  return !!error && error.code === '23514';
}
/**
 * Sends a purchase refused TOURNAMENT_PURCHASE_PLAYER_BUSY again, at most
 * `retries` times with a short growing pause, asking `mayResend` before every
 * attempt so a freeze or a closed decision window ends it at once.
 */
export async function resendBusyTournamentPurchase<
  D,
  E extends { code?: string; message?: string },
>(
  first: { data: D; error: E | null },
  send: () => PromiseLike<{ data: D; error: E | null }>,
  mayResend: () => boolean,
  retries: number,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
): Promise<{ data: D; error: E | null }> {
  let result = first;
  for (
    let attempt = 1;
    attempt <= retries && isTournamentPurchasePlayerBusy(result.error) && mayResend();
    attempt++
  ) {
    await pause(150 * attempt);
    if (!mayResend()) break;
    const next = await send();
    result = { data: next.data, error: next.error };
  }
  return result;
}
import {
  resolveOriginalSatelliteQualifierOutcome,
  readSatelliteQualifierState,
  requestSatelliteQualifierReceipt,
} from './satelliteQualifierRpc.js';
import { TournamentSweepWorkCursor } from './TournamentSweepWorkCursor.js';
import { isBudgetYieldedRetirement } from './retirementYield.js';
import {
  reconcileTournamentManagerWakeAcknowledgement,
  type TournamentManagerWakeReceipt,
} from './TournamentManagerWakeProtocol.js';
import {
  resolveOriginalSatelliteOutcome,
  requestSatelliteSettlementReceipt,
  SatelliteSettlementOutcomeUnknownError,
  SatelliteSettlementRefusedError,
} from './satelliteSettlementRpc.js';
import { horseRebuyAllowance } from '../services/FreeBuy.js';
import {
  horseChoosesTournamentRebuy,
  horseTournamentRebuyShareFor,
} from './horseTournamentRebuyChoice.js';
import {
  reportHorseRebuyDecision,
  shouldEmitHorseRebuyDiagnostic,
} from './horseTournamentRebuyDiagnostic.js';
import {
  horseRebuyAnswerDueAtMs,
  horseRebuyOfferTimingOf,
  type HorseRebuyOfferTiming,
} from './horseTournamentRebuyTiming.js';
import { bindLatestKnockoutCandidates, knockoutCandidateReadIsComplete } from './bustOrder.js';
import {
  BOUNTY_ONLY_FINAL_TWO_PARK_MS,
  bountyOnlyFinalTwoCloseIsOwed,
  closeBountyOnlyPkoAtTwo,
  isBountyOnlyPkoRow,
  noteBountyOnlyFinalTwoField,
  type FinalTwoState,
} from './bountyOnlyFinalTwo.js';

/** Distinguish a receipted retirement, completed planning and an unfinished pass. */
export type TournamentBalanceProgress =
  | { kind: 'table-retired'; tableId: string }
  | { kind: 'planning-complete' }
  | { kind: 'park-continuation' };

interface FinalTableDealConsensus {
  reviewId: string | null;
  reviewState: 'none' | 'requested' | 'reviewing' | 'completed' | 'cancelled' | 'expired';
  reviewExpiresAt: number | null;
  stale: boolean;
  proposalId: string | null;
  revision: string | null;
  voters: Set<string>;
  required: number;
  ready: boolean;
}

interface QueuedBountyReveal {
  awardId: string;
  tableId: string | null;
  eliminatedUserId: string;
  designatedRevealer: string;
  recipientUserIds: string[];
}

interface TableRevealQueue {
  /** Chests reserved and not yet on screen, in reserve order. */
  waiting: QueuedBountyReveal[];
  /** The chest currently owning the table, or null between chests. */
  active: QueuedBountyReveal | null;
  /** How many of this burst have been presented — the "1" in "1 OF 3". */
  presented: number;
  /** Open only until the first chest of a burst is presented. */
  coalesceTimer: ReturnType<typeof setTimeout> | null;
}

interface CandidateBackedKnockoutEvidence extends PersistedKnockoutEvidence {
  candidateId: string;
  seatId: string;
  seatJoinedAt: string;
  eliminatedName?: string;
  eliminatedSeat?: number;
  /**
   * A PLACE IS NOT A BOUNTY (2026-09-10). True when the bust itself is fully
   * proven - accepted zero-stack settlement, matching atomic receipt, the
   * player at zero in the history roster - but the hand cannot name who won
   * the pot holding their last chips. The elimination is still recorded and
   * the place still assigned; the head is left in the pool for
   * fn_finalize_bounty_pool to resolve as residual, and no obligation is
   * written. `attribution` is the empty 'none' attribution in this case, so
   * nothing downstream can mistake it for a payable claim.
   */
  attributionUnavailable?: boolean;
}

/**
 * The settlement door refused because a table break still names one of this
 * event's tables as its source (`f06_source_guard`). Only the balance stage
 * can finish that break, so the refusal must not keep the sweep from it.
 */
/** How long after a rebuy deadline the next elimination pass is asked for. */
export const REBUY_DEADLINE_MARGIN_MS = 250;

/**
 * The open rebuy deadline of every row fn_open_tournament_rebuy_decisions
 * returned, in epoch ms. A row with no deadline, an unreadable one, or one
 * whose decision is closed is left out.
 */
/**
 * The pending-bounty-work gate (migration 20261106034328) is not installed
 * yet: PostgREST answers PGRST202 for an unknown function, Postgres 42883.
 * Only that answer falls back to the full re-proof; every other error is a
 * real refusal and is reported as before.
 */
export function pendingWorkGateIsNotInstalled(error: unknown): boolean {
  const e = (error ?? {}) as { code?: unknown; message?: unknown };
  const code = String(e.code ?? '');
  if (code === 'PGRST202' || code === '42883') return true;
  return (
    /fn_tournament_has_pending_bounty_work/.test(String(e.message ?? '')) &&
    /(could not find|does not exist)/i.test(String(e.message ?? ''))
  );
}

export function rebuyDecisionDeadlines(rows: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (!Array.isArray(rows)) return out;
  for (const raw of rows) {
    const row = (raw ?? {}) as {
      user_id?: unknown;
      decision_open?: unknown;
      rebuy_prompt_until?: unknown;
    };
    if (row.decision_open !== true || typeof row.user_id !== 'string') continue;
    const ms =
      typeof row.rebuy_prompt_until === 'string' ? Date.parse(row.rebuy_prompt_until) : NaN;
    if (Number.isFinite(ms)) out.set(row.user_id, ms);
  }
  return out;
}

export function isTableBreakExclusion(error: unknown): boolean {
  return error instanceof Error && /\bF06_SOURCE_EXCLUDED\b/.test(error.message);
}

/**
 * The money threshold is a finishing place, not the number of rows in a
 * payout ladder. A valid stored ladder may be sparse (for example 1, 2, 3,
 * and 5), so hand-for-hand must begin with six players rather than five.
 * Terminal SQL independently derives the same maximum from its locked ladder
 * before it prices the pool-funded Bubble Promise.
 */
function deepestCanonicalPaidPlace(
  payouts: ReadonlyArray<{ place?: number }> | null | undefined
): number {
  if (!Array.isArray(payouts)) return 0;
  return payouts.reduce((deepest, payout) => {
    const place = Number(payout?.place);
    return Number.isInteger(place) && place > deepest ? place : deepest;
  }, 0);
}

/** A receipt committed, but the pre-commit display snapshot raced its result. */
class TerminalSettlementCommittedError extends Error {
  constructor(
    readonly receipt: VerifiedTournamentCompletionReceipt,
    message: string
  ) {
    super(message);
    this.name = 'TerminalSettlementCommittedError';
  }
}

/** The sweep stage that asks the terminal authority to finish the event (see finishStage). */
export const FINISH_STAGE = 2;

export abstract class TournamentManagerEliminations extends TournamentManagerBase {
  /**
   * Cooperative continuation through the bounded manager work unit. A slow
   * but successful database request advances this cursor before yielding, so
   * the next admission never restarts the same prefix forever.
   */
  private readonly eliminationSweepCursor = new TournamentSweepWorkCursor();

  protected override currentEliminationSweepStage(): number {
    return this.eliminationSweepCursor.nextStage;
  }
  /** Exposed for the law test only: where the sweep cursor will resume. */
  get eliminationSweepNextStage(): number {
    return this.eliminationSweepCursor.nextStage;
  }
  /** A queued continuation can finish later stages without revisiting these busts. */
  private unresolvedBustsInSweepCycle = false;
  /** A hand arriving during a bust read/assignment is outside that snapshot. */
  private bustObservationInFlight: { firstNewBustAt: number | null } | null = null;

  /**
   * A BUST IS RECORDED BEFORE THE BREAK IT BLOCKS IS RETRIED (2026-09-29).
   *
   * A busted player keeps a `playing` registration with 0 chips and no live
   * seat until the bust stage (1) records the elimination. The table break
   * door counts that registration, so no break of that player's last table can
   * begin until then. The recovery stage (0) settles earlier bounty
   * obligations before any bust is admitted, so the rewind is to 0. The
   * cursor applies it at the next admission and never twice in a row (see
   * TournamentSweepWorkCursor), so the balance stage keeps its turn too.
   */
  protected override bustAwaitsItsStage(): void {
    const observation = this.bustObservationInFlight;
    if (observation && observation.firstNewBustAt === null) {
      observation.firstNewBustAt = Date.now();
    }
    this.eliminationSweepCursor.rewindTo(0);
  }
  /** Latest level-triggered generation observed for each durable wake identity. */
  private readonly pendingManagerWakeGenerations = new Map<number, number>();
  /**
   * Retry order for an exact tie only: same accepted hand and same starting
   * stack. Hand number and hand-start stack always sort before this map, so a
   * refusal can never advance a PKO watermark past an earlier bust or change a
   * standings tie that the accepted hand can distinguish.
   */
  private readonly bustRefusalStreak = new Map<string, number>();
  /** The close of a bounty only PKO at two players; see bountyOnlyFinalTwo.ts. */
  private readonly bountyOnlyFinalTwo: FinalTwoState = {
    parked: false,
    refused: false,
    retryCount: 0,
    firstRetryAt: null,
  };

  /**
   * ONE FORMAT TEST FOR EVERY DECISION ABOUT THE FINAL TWO.
   *
   * The bust pass (which latches the field decided), the finish stage (which
   * enters the close) and the hand boundary (which refuses to deal on) must
   * agree about whether this event ends at two, or one of them hands a head
   * to the wrong player. All three read it here, from the cached row, exactly
   * as the close's own gate always did.
   */
  private bountyOnlyPkoClosesAtTwo(): boolean {
    return this.prizePoolFinalized && isBountyOnlyPkoRow(this.tournamentCache);
  }

  /**
   * DID THE BATCH THIS PASS JUST RECORDED DECIDE THE FIELD?
   *
   * A decided field does not yield on the work budget before its finish stage
   * (see completedStage), so this answer is what carries a bust straight into
   * the close and the finish in ONE admission. Ordinarily a field is decided
   * when one player is left; a bounty only PKO is decided at TWO, because its
   * last deal is the hand that leaves two and the close at two is the whole
   * remaining money decision.
   *
   * Measured on 2026-10-02: deferring a decided field's finish stage to a
   * later admission cost a median 221 s (3 of 896 inside 15 s). The field at
   * two in a bounty only PKO lasted 43.6 s on a turbo table dealing every
   * ~10 s, so the close was never once reached in time - ca_bounty_only_final_two
   * held zero rows for all time and all six completed events in the seven days
   * to 2026-11-07 handed the runner-up's own head to the winner (105.87 chips).
   *
   * Rebought players were never in the batch, so they still count as playing.
   */
  protected bustPassDecidedTheField(playingCount: number, committedThisPass: number): boolean {
    if (!(committedThisPass > 0)) return false;
    const decidedAtOrBelow = this.bountyOnlyPkoClosesAtTwo() ? 2 : 1;
    return playingCount - committedThisPass <= decidedAtOrBelow;
  }

  /**
   * The close at two owns the park it armed until it gives it back itself (a
   * rule refusal, or retries that outlasted their budget: both call release()).
   * See releaseManagedTablePauseIfUnowned, which used to hand that claim back
   * in the same tick the close armed it.
   */
  protected override bountyOnlyFinalTwoOwnsPause(): boolean {
    return this.bountyOnlyFinalTwo.parked === true && this.bountyOnlyFinalTwo.refused !== true;
  }

  /**
   * A BOUNTY ONLY PKO DEALS NO FURTHER HAND AT TWO PLAYERS (2026-11-07).
   *
   * The money protection, and the reason the two fixes above are not enough
   * on their own: the close is reached by a scheduled sweep, and a sweep can
   * always be late. A hand dealt while it is late ends the event at ONE
   * player, and the runner-up's own head - which Dan's rule says he keeps -
   * is moved onto the winner's head and paid to him by the terminal. That is
   * what happened to all six completed bounty only PKOs in the seven days to
   * 2026-11-07, 105.87 chips in all.
   *
   * So the hand boundary itself refuses the next deal: the hand that leaves
   * two live stacks parks its table, and no later hand may start until the
   * close has been recorded or refused. A scheduling miss can no longer cost
   * a head.
   *
   * THE PARK IS BOUNDED, because a tournament must never freeze (owner rule).
   * This is deliberately NOT the `untilResumed` claim that
   * closeBountyOnlyPkoAtTwo arms once every table is parked and the authority
   * is about to be asked: this hold carries the engine's own safety budget
   * (BOUNTY_ONLY_FINAL_TWO_PARK_MS), so if the close is never reached at all
   * the table resumes by itself and the event plays on heads up exactly as it
   * did before this rule. The observed window at two was 43.6 s; the budget
   * is 60 s, and the sweep is asked for through the decided lane immediately.
   */
  protected override holdBountyOnlyFinalTwoBoundary(
    engine: ServerTableEngine,
    finalStacks: readonly { user_id: string; stack: number }[]
  ): void {
    // A scheduling hint and a park: nothing here may ever stop the wake that
    // follows it in the caller.
    try {
      if (!this.bountyOnlyPkoClosesAtTwo()) return;
      if (this.bountyOnlyFinalTwo.closed === true || this.bountyOnlyFinalTwo.refused === true) {
        return; // closed, or refused so the final two legitimately play on
      }
      // One table, and the stacks must describe the whole of it: a partial
      // bust list cannot be read as the size of the field.
      if (this.tableEngines.size !== 1) return;
      if (finalStacks.length < engine.getOccupiedSeatNumbers().length) return;
      if (finalStacks.filter((player) => Number(player.stack) > 0).length !== 2) return;
      engine.pauseAfterHand(BOUNTY_ONLY_FINAL_TWO_PARK_MS, { beforeNextHand: true });
      // The field is decided at two in this format, so the close and the
      // finish are served from the decided lane in one admission.
      this.requestDecidedEliminationSweep('bounty_only_pko_at_two');
    } catch {
      /* unknown shape: the ordinary bust wake still runs */
    }
  }

  /**
   * ═════════════════════════════════════════════════════════════════════════
   *  THE UNIT THIS MANAGER PRICES PLACES IN - ONE ANSWER, TWO CALL SITES
   * ═════════════════════════════════════════════════════════════════════════
   *
   * Both places this file prices a finishing position - `eliminatePlayer` for
   * places 2..N and the late-registration reprice for all of them - ask here
   * rather than each naming a unit of their own. That is the shape the rest of
   * Phase 8 was about: the ladder rule had four spellings and nothing held
   * them together, so the unit gets one spelling from the start.
   *
   * DIAMOND-AWARE SINCE 2026-09-14. The 2026-09-13 note here held this at the
   * chip unit because `fn_prepare_tournament_place_obligations` priced the
   * ladder to the cent and demanded `tournament_players.prize` agree with it.
   * Read again against the live estate before the payout migration: that
   * function has no caller in the database or in this engine (it belongs to
   * the ruling path the server does not call). The path the engine DOES call
   * - fn_complete_tournament_terminal -> fn_settle_tournament_places - derives
   * its ladder from fn_ca_tournament_place_amounts, which knows the unit, and
   * stamps `tournament_players.prize` from that ladder in the same
   * transaction; it never compares the engine's provisional figure with its
   * own until the event is COMPLETED and the stamp is its own. So the number
   * computed here is presentation, and the only wrong thing it can do is show
   * a Diamond finisher 122.10 for a bust the database will settle at 122.
   *
   * The unit comes from the club read beside the tournament row
   * (`readTournamentClub`). When that read failed, the named admission is
   * passed and the failure was already reported there - never a bare cent.
   */
  private placeLadderUnitCents(): number {
    return this.tournamentUnit() ?? UNIT_CENTS_ASSET_NOT_READ;
  }

  override requestEliminationSweep(
    reason?: string,
    durableWakeId?: number,
    durableWakeGeneration?: number
  ): boolean {
    // Retain the generation before the base can admit a scheduler callback,
    // including a temporary refusal while registration is being established.
    if (
      Number.isSafeInteger(durableWakeId) &&
      Number(durableWakeId) > 0 &&
      Number.isSafeInteger(durableWakeGeneration) &&
      Number(durableWakeGeneration) > 0
    ) {
      const id = Number(durableWakeId);
      const generation = Number(durableWakeGeneration);
      this.pendingManagerWakeGenerations.set(
        id,
        Math.max(this.pendingManagerWakeGenerations.get(id) ?? 0, generation)
      );
    }
    return super.requestEliminationSweep(reason, durableWakeId);
  }
  /** One signal per unresolved bounty hand, cleared when its exact row lands. */
  protected bountyEvidenceDeferred = new Set<string>();
  /**
   * THE NEXT BUST'S EVIDENCE IS READ WHILE THIS ONE IS PAID (2026-11-14,
   * incident b6d94533). PKO busts are recorded one at a time in hand order,
   * so the event's ceiling is one bust per serial round trip chain. The
   * assignment pass starts the next bust's read-only knockout evidence when
   * the current bust starts; `eliminatePlayer` takes it only if it is ready
   * evidence, and a door refusal on prefetched evidence discards it and
   * reads again once (see the assignment pass). Mutations stay strictly in
   * hand order and the door re-proves the candidate, receipt, seat and
   * rebuy window under its own lock.
   */
  private bustEvidencePrefetchMap?: Map<
    string,
    { evidence: Promise<CandidateBackedKnockoutEvidence | null>; used: boolean }
  >;

  // Lazy so a manager built without its constructor (the test harnesses)
  // still has the map; a real manager gets one on first use.
  protected get bustEvidencePrefetch(): Map<
    string,
    { evidence: Promise<CandidateBackedKnockoutEvidence | null>; used: boolean }
  > {
    return (this.bustEvidencePrefetchMap ??= new Map());
  }
  /**
   * WHAT A BUST SAYS IS SENT IN ORDER, BEHIND ITS MONEY (2026-11-14). The
   * knockout broadcast, the cosmetic place/name read and the elimination
   * broadcast are presentation of a bust whose money has already committed
   * and been proved. Inside the assignment pass they run on one ordered
   * queue instead of in front of the next bust's door, and the pass drains
   * the queue before it closes, so their order against each other and
   * against every later broadcast of the sweep is unchanged. Outside a pass
   * (null) they run inline, exactly as before.
   */
  protected bustPresentation?: Promise<void> | null;

  /** A comprehensive durable-outbox drain runs once after every manager restore. */
  protected bountyRecoveryAudited = false;
  /** Report a broken immutable satellite award plan once, while exact retries continue. */
  private satelliteEntitlementUnreadableReported = false;
  /**
   * The satellite's bubble lines (last seat, left-over place), read once from
   * its frozen award plan. The plan never changes after entry closes, so one
   * read per manager is the whole job.
   */
  private satelliteBubble: SatelliteBubbleLines | null = null;
  /** The "All Seats Awarded" announcement went out from this manager. */
  private satelliteSeatsAwardedAnnounced = false;
  /** Bound outbox work per admission so one damaged event cannot own a slot. */
  protected static readonly BOUNTY_RECOVERY_BATCH = 4;

  /** Epoch-ms of the last chip-cap input refresh; 0 = never. */
  protected lastChipCapRefreshAt = 0;

  /**
   * Refresh the inputs `capLevelToTournamentChips` measures a blind against:
   * how many players ever entered, and how many rebuys and add-ons have been
   * granted. Both raise the chip supply and therefore RELAX the cap.
   *
   * Every value is a high-water mark. An unreadable count leaves the previous
   * one in place rather than lowering it — a cap computed from a chip supply
   * that shrank would throttle the blinds mid-event, which is a worse failure
   * than not capping at all.
   */
  protected async refreshChipCapInputs(): Promise<void> {
    const now = Date.now();
    if (now - this.lastChipCapRefreshAt < 60_000) return;
    this.lastChipCapRefreshAt = now;

    /**
     * THREE COUNTS, ONE ROUND TRIP (2026-09-11).
     *
     * These were three awaited reads in a row at the head of every full
     * sweep. The once-a-minute throttle is per manager, and in a backlog a
     * manager is admitted far less often than once a minute - after the 06:57
     * boot on 2026-09-11 the scheduler held 553 of 597 managers in its queue
     * and its oldest entry waited up to 24 minutes - so in practice every
     * sweep paid all three trips, each one also waiting out a main event-loop
     * delay that read 142 ms p50 at 07:22 and 490 ms at 07:51, before it
     * looked at a single bust. The counts are independent high-water marks, so
     * they are read together; each one still only ever raises its mark, and a
     * failed one still leaves its previous value in place.
     */
    try {
      const [entrantsRead, rebuysRead, addonsRead, fundedRebuysRead, fundedAddonsRead] =
        await Promise.allSettled([
          supabase
            .from('tournament_players')
            .select('*', { count: 'exact', head: true })
            .eq('tournament_id', this.tournamentId),
          supabase
            .from('wallet_transactions')
            .select('*', { count: 'exact', head: true })
            .eq('related_entity_id', this.tournamentId)
            .in('category', ['rebuy', 'reentry']),
          supabase
            .from('wallet_transactions')
            .select('*', { count: 'exact', head: true })
            .eq('related_entity_id', this.tournamentId)
            .eq('category', 'addon'),
          // Funding receipts describe granted chips for both payment assets,
          // including free grants. Diamond purchases have no chip-wallet leg.
          // Retain legacy wallet evidence; take the larger count rather than
          // counting one modern purchase once in each of its two records.
          supabase
            .from('tournament_participant_funding_receipts')
            .select('*', { count: 'exact', head: true })
            .eq('tournament_id', this.tournamentId)
            .in('operation', ['rebuy', 'reentry']),
          supabase
            .from('tournament_participant_funding_receipts')
            .select('*', { count: 'exact', head: true })
            .eq('tournament_id', this.tournamentId)
            .eq('operation', 'addon'),
        ]);
      const settledCount = (read: typeof entrantsRead): number | null => {
        if (read.status === 'rejected') {
          reportError(read.reason, 'Tournament.refresh_chip_cap_inputs');
          return null;
        }
        const { count, error } = read.value;
        return !error && typeof count === 'number' ? count : null;
      };
      const largestKnownCount = (...reads: Array<typeof entrantsRead>): number | null => {
        const known = reads.map(settledCount).filter((count): count is number => count !== null);
        return known.length > 0 ? Math.max(...known) : null;
      };

      const entrants = settledCount(entrantsRead);
      if (entrants !== null && entrants > this.entrantCountForChipCap) {
        this.entrantCountForChipCap = entrants;
      }
      const rebuys = largestKnownCount(rebuysRead, fundedRebuysRead);
      if (rebuys !== null && rebuys > this.rebuysGrantedForChipCap) {
        this.rebuysGrantedForChipCap = rebuys;
      }
      const addons = largestKnownCount(addonsRead, fundedAddonsRead);
      if (addons !== null && addons > this.addonsGrantedForChipCap) {
        this.addonsGrantedForChipCap = addons;
      }
    } catch (err) {
      // Never let the cap's bookkeeping break the sweep that pays people.
      reportError(err, 'Tournament.refresh_chip_cap_inputs');
    }
  }

  /**
   * One reveal queue per table (sections 22 and 61 — only the affected table
   * pauses). Keyed by table id; the empty string is the degenerate "knockout
   * with no table" case, which still needs ordering so its broadcasts do not
   * interleave.
   */
  private bountyRevealQueues: Map<string, TableRevealQueue> = new Map();
  /**
   * Every award this manager has already put in a queue.
   *
   * `fn_mystery_bounty_reserve` is idempotent by design: a re-swept
   * elimination gets the SAME award id back with `already: true`. Without
   * this set, that reply would queue a second presentation of a chest that is
   * already on screen — and, in the worst case, a second `fn_mystery_bounty_pay`
   * for it. The RPC's own key makes the payment safe; this makes the
   * PRESENTATION safe (section 80/33).
   */
  private dispatchedBountyAwards: Set<string> = new Set();

  /**
   * The size of the field, once it can no longer grow.
   *
   * SHORT-FIELD RESIDUAL 2026-08-27. computePlacePrize gives the LAST place in
   * the structure the leftover, so the paid places sum to the pool exactly.
   * When fewer players entered than the structure pays, that place has no
   * finisher and the leftover was never awarded: a 9-place structure with 8
   * entrants stranded 250.00 of a 10,000.00 pool, and eight events did it in
   * thirty days. Trimming the structure to the field moves the residual onto
   * the last place that a player actually reached.
   *
   * TWO RULES MAKE THIS SAFE, and both are about the direction that overpays.
   *
   *   1. UNDEFINED UNTIL ENTRY IS CLOSED. While late registration is open the
   *      field can still grow, and a structure trimmed to a field that then
   *      grows would have promoted an earlier place to residual holder and
   *      overpaid it. Before prize_pool_finalized this returns undefined and
   *      every caller keeps today's behaviour exactly. Nothing is lost:
   *      recalculateEliminatedPrizes re-prices eliminated players through the
   *      same resolver after finalisation and tops up the difference.
   *
   *   2. EVERYONE WHO EVER ENTERED, never a live seat count. tournament_players
   *      rows are not deleted on elimination, only on an unregistration while
   *      registration is still open, so count(*) is the entrant count. A
   *      draining counter like current_players would shrink toward 1 and hand
   *      the whole pool to whoever busted next; that exact defect is why
   *      fn_spin_sweep_unbooked under-books its rake.
   *
   * Cached once resolved, because after finalisation the answer cannot change.
   * A failed count returns undefined rather than a guess.
   */
  private finalFieldSizeCache: number | undefined;

  /** undefined = entry still open; null = finalized but authoritative count unreadable. */
  protected async finalFieldSize(): Promise<number | null | undefined> {
    if (!this.prizePoolFinalized) return undefined;
    if (this.finalFieldSizeCache !== undefined) return this.finalFieldSizeCache;

    const { count, error } = await supabase
      .from('tournament_players')
      .select('id', { count: 'exact', head: true })
      .eq('tournament_id', this.tournamentId);

    if (error || typeof count !== 'number' || count < 1) return null;
    this.finalFieldSizeCache = count;
    return count;
  }

  protected startEliminationChecker(): void {
    this.registerEliminationScheduler((signal) => this.runEliminationSweep(signal));
  }

  /** The settlement/elimination body is unchanged; only its admission moved. */
  private async runEliminationSweep(signal: AbortSignal): Promise<void> {
    let budgetRequeued = false;
    let completedWholeSweep = false;
    /** This pass recorded the bust that left at most one player standing. */
    let lastBustRecordedThisPass = false;
    const durableWakes = new Map<number, string>();
    const durableWakeReceipts: TournamentManagerWakeReceipt[] = [];
    const acknowledgeCapturedWakes = async (): Promise<void> => {
      if (durableWakeReceipts.length === 0) return;
      const acknowledgement = await this.gameServer.acknowledgeTournamentManagerWakes(
        this.tournamentId,
        durableWakeReceipts
      );
      if (!acknowledgement.ok) {
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
        return;
      }
      const stillPending = reconcileTournamentManagerWakeAcknowledgement(
        durableWakeReceipts,
        acknowledgement.current
      );
      if (!stillPending) {
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] durable manager wake acknowledgement did not describe the exact captured generations`
          ),
          'Tournament.manager_wake_ack_contract_invalid'
        );
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
        return;
      }

      let newerGenerationRemains = false;
      for (const receipt of durableWakeReceipts) {
        const observedAfterSweep = this.pendingManagerWakeGenerations.get(receipt.id) ?? 1;
        const databaseGeneration = stillPending.get(receipt.id);
        if (databaseGeneration !== undefined) {
          this.pendingManagerWakeGenerations.set(
            receipt.id,
            Math.max(observedAfterSweep, databaseGeneration)
          );
          newerGenerationRemains = true;
          continue;
        }
        if (observedAfterSweep === receipt.generation) {
          this.pendingManagerWakes.delete(receipt.id);
          this.pendingManagerWakeGenerations.delete(receipt.id);
        } else {
          // Realtime delivered a newer generation after the database ack
          // statement began. It was not part of this sweep and stays pending.
          newerGenerationRemains = true;
        }
      }
      if (newerGenerationRemains) this.requestEliminationSweep('manager_wake_generation_advanced');
    };
    const sweepStopped = (): boolean => !this.running || signal.aborted;
    const completedStage = (nextStage: number): boolean => {
      this.eliminationSweepCursor.advanceTo(nextStage);
      if (!this.eliminationWorkBudgetExpired()) return false;
      /**
       * A DECIDED GAME IS PAID IN THE ADMISSION THAT RECORDS ITS LAST BUST
       * (2026-10-02).
       *
       * Read on production 16:17-16:32 UTC on 2026-10-02, engine 1-b4b20b86:
       * 271 managers registered, 220 queued, the decided lane 119 deep and its
       * oldest waiter 516 s. Of 896 Spins and Sit & Gos completed in the hour
       * before, the admission that recorded the final bust waited a median
       * 221 s for its slot (3 of 896 inside 15 s), and 410 of them (46%) were
       * then sent to the BACK of that queue by this budget check, between the
       * bust stage and the finish stage, and paid a median 549 s later. Spin
       * 9ed8878f dealt its last hand at 16:18:14, recorded both busts at
       * 16:24:46 and paid at 16:31:44; the work itself took four seconds.
       *
       * The budget exists so one tournament cannot hold a slot while others
       * wait. A decided field has nothing left to share a slot for: no table
       * can deal, the remaining work is bounded (the busts of one table, then
       * the one terminal settlement), and every extra admission it is made to
       * queue for is a full cycle of the whole platform's queue plus another
       * slot spent re-reading what this pass already knows. So a decided field
       * does not yield on the clock before its finish stage; it yields as
       * usual after it. Manager stop and the scheduler's abort still end the
       * pass at once.
       */
      if (nextStage <= FINISH_STAGE && (lastBustRecordedThisPass || this.fieldIsDecided()))
        return false;
      if (!budgetRequeued) {
        budgetRequeued = true;
        this.requestEliminationSweep();
      }
      return true;
    };
    if (sweepStopped()) return;

    // The process scheduler never admits the same tournament while its
    // physical promise is live. Do not "force release" this local guard: it
    // would create the concurrent writes the scheduler cap is designed to
    // prevent. Stalled work remains counted/alerted until it really settles.
    if (this.isProcessingEliminations) return;
    // A gap-balance move is being made at a source's own boundary. It plans
    // and moves seats; this sweep may too, so it yields and is owed again the
    // moment that move settles (claimGapBalanceAtBoundary).
    if (this.boundaryBalanceInFlight) {
      this.boundaryBalanceOwesSweep = true;
      return;
    }

    this.isProcessingEliminations = true;
    // A sweep may move, break, seat or eliminate: no plan read before it holds.
    this.balanceBoardEpoch++;
    this.eliminationSweepStartedAt = Date.now();
    this.noteEliminationSweepStep('admitted');
    // A bust that arrived while a later stage held the continuation takes its
    // turn here, before that stage is admitted again (see bustAwaitsItsStage).
    this.eliminationSweepCursor.beginAdmission();
    this.eliminationSweepSignal = signal;
    this.eliminationSweepDeadlineAt = Date.now() + TournamentManagerBase.SWEEP_WORK_BUDGET_MS;
    // The bust batch window is opened by the assignment pass alone and closed
    // with it. Reset with the deadline, never carried between sweeps.
    this.closeEliminationMutationBatch();
    // How many of these the single JS thread is carrying at once, and how
    // long one takes. Both are measurement only - see engineInstruments.
    const sweepStartedAt = Date.now();
    eliminationSweepsInflight.inc();

    try {
      // A terminal receipt is already the complete money verdict. Its process
      // tail must outrank every ordinary sweep stage and every completion
      // latch: a prior engine/channel cleanup failure left tournamentFinished
      // true, so falling through to checkFinalTableDeal would otherwise return
      // forever without retrying the retained normal or satellite receipt.
      this.noteEliminationSweepStep('resumeCommittedTerminalCleanup');
      if (await this.resumeCommittedTerminalCleanup()) return;
      if (sweepStopped()) return;

      // Realtime is a delivery hint, not custody of committed work. Read the
      // original event's pending receipts in its existing business admission,
      // before taking the exact-generation snapshot. No new scheduler exists.
      if (!isMaintenanceFrozen()) {
        try {
          const { data, error } = await supabase
            .from('tournament_manager_wakes')
            .select('id, reason, generation')
            .eq('tournament_id', this.tournamentId)
            .is('consumed_at', null)
            .order('id', { ascending: true })
            .limit(TournamentManagerBase.SWEEP_MUTATION_BATCH_SIZE);
          if (error) throw error;
          const reasons = new Set([
            'rebuy',
            'reentry',
            'addon',
            'late_registration',
            'deal_vote',
            'bounty_settled',
          ]);
          if (
            !Array.isArray(data) ||
            data.some(
              (row) =>
                !Number.isSafeInteger(row.id) ||
                row.id <= 0 ||
                !Number.isSafeInteger(row.generation) ||
                row.generation <= 0 ||
                !reasons.has(row.reason)
            )
          )
            throw new Error('Pending manager wake read has an invalid receipt');
          if (sweepStopped()) return;
          if (!isMaintenanceFrozen()) {
            for (const row of data) {
              this.pendingManagerWakes.set(row.id, row.reason);
              this.pendingManagerWakeGenerations.set(
                row.id,
                Math.max(this.pendingManagerWakeGenerations.get(row.id) ?? 0, row.generation)
              );
              if (row.reason === 'deal_vote') this.forceFinalTableDealCheck = true;
            }
          }
        } catch (err) {
          // UNKNOWN is not an empty inbox. Keep known receipts and allow the
          // existing terminal-authority path to run; retry this causal failure.
          reportError(err, 'Tournament.manager_wake_admission_read_unknown');
          if (!sweepStopped()) {
            this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
          }
        }
      }
      if (sweepStopped()) return;
      for (const [id, reason] of this.pendingManagerWakes) durableWakes.set(id, reason);
      durableWakeReceipts.push(
        ...[...durableWakes.keys()].map((id) => ({
          id,
          generation: this.pendingManagerWakeGenerations.get(id) ?? 1,
        }))
      );

      /*
       * AN OPEN ADD-ON WINDOW IS SERVED BEFORE THE STAGES A BUST REWINDS
       * (2026-10-25).
       *
       * The add-on window is a deadline: when it closes, a horse that was never
       * offered has lost its add-on for good. The offer lived only in stage 4,
       * and every bust rewinds the cursor to stage 0. On 2026-10-25 83% of
       * sweep admissions (14,182 of 17,047) overran the 5-second work budget,
       * so on a busy field stage 4 was effectively never reached inside the
       * window: Sunday Funday Happy Hour (Midway Union) 0 of 135 horses added
       * on, Bounty Builder 0 of 192, PLO Classic 0 of 132, PLO PKO 4 of 201,
       * while quiet satellites reached 89-92%. Dan: 70% of horses add on,
       * "NOT ZERO EVER".
       *
       * Serving it here is safe by construction (see the stage-4 comment): the
       * RPC is idempotent per player, refuses a player with no live seat, and
       * tryTournamentAddOns offers only players holding chips. The same 20 s
       * cadence applies, so the stage-4 call below never doubles an offer.
       *
       * It runs before the late-registration branch too: when the entry window
       * closes (exactly when the add-on opens) that branch may end the
       * admission early while early finishers are repriced.
       *
       * Only OFFERS move here. Closing the window (the persisted deadline has
       * passed, or a Free Buy closing drain is pending) finalizes the prize
       * pool, and that must still follow the bust stage so a bust recorded in
       * this pass keeps its rebuy. Those branches stay in stage 4.
       */
      const addOnNowMs = Date.now();
      if (this.addOnOfferWindowOpen(addOnNowMs) && !isMaintenanceFrozen()) {
        if (addOnNowMs - this.lastAddOnOfferAt >= TournamentManagerBase.ADD_ON_RETRY_MS) {
          this.noteEliminationSweepStep('tryTournamentAddOns');
          // Keep offering, batch after batch, while this admission still has
          // budget. Each purchase locks the tournament row, so offers are
          // serial per event and the loss was the wait BETWEEN admissions:
          // one 20-player batch, then back to the queue. A 165-entry field in
          // a sixty-second window needs the whole budget of each admission.
          for (let pass = 0; pass < 10; pass++) {
            this.lastAddOnOfferAt = Date.now();
            await this.tryTournamentAddOns();
            if (sweepStopped()) return;
            const { offered, more } = this.lastAddOnOfferPass;
            if (
              !more ||
              offered === 0 ||
              this.eliminationWorkBudgetExpired() ||
              isMaintenanceFrozen() ||
              !this.addOnOfferWindowOpen(Date.now())
            ) {
              break;
            }
          }
        }
        this.scheduleAddOnRetry();
      }

      // A close commits its durable receipt and a `late_registration` wake in
      // one database transaction. Registration uses the same reason while the
      // window is open; asking the authoritative RPC then is a cheap no-op.
      // Crucially, a pending receipt returns false until the database proves
      // every early finisher was repriced, so the captured wake cannot be
      // acknowledged after a lost response or process crash.
      const lateRegistrationWake = [...durableWakes.values()].some(
        (reason) => reason === 'late_registration'
      );
      if (this.tournamentEntryRepricePending || lateRegistrationWake) {
        this.noteEliminationSweepStep('reconcileTournamentEntryWindow');
        if (!(await this.reconcileTournamentEntryWindow('engine.manager_wake'))) return;
        if (sweepStopped()) return;
      }

      /*
       * A LATE-REGISTRATION TABLE STARTS DEALING ON THE WAKE THAT OPENED IT,
       * AND THE SWEEP BUDGET NEVER DECIDES IT (2026-10-25, hardened
       * 2026-10-26).
       *
       * Every capacity table is committed together with a `late_registration`
       * wake, but its dealer was only started by the expansion stage (6). Each
       * new bust rewinds the cursor to stage 0, so on a busy field stage 6 was
       * reached only when busting stopped: at the :55 break. Production
       * 2026-10-25: 99 of 132 capacity tables waited over a minute (median
       * 12.0, max 53.8) seated with no dealer.
       *
       * The 2026-10-25 fix moved admission ahead of the stages, but behind the
       * seating read, only on a pass that had captured the wake, and inside
       * the 5 s work budget that the add-on offer loop above spends first. On
       * 2026-10-26 13:28-13:55 UTC (engine 4dfd07ef) every pass of four busy
       * events reached it with the budget gone: seven tables (Sunrise Bounty
       * table 22 among them) sat seated with no dealer for up to 27 minutes,
       * then were all admitted at 13:55:41 when the break stopped the busting.
       *
       * So, two rules, each closing one way a seated table can wait:
       *   1. It runs after the entry-window reconcile (which adopts an
       *      external terminal outcome first and is not budget-fenced) and
       *      before the seating read, which can end the pass.
       *   2. admitCommittedCapacityTables is fenced only by stop, abort, the
       *      freeze and a finished event - never by the work budget.
       * The wake that carries it is durable: it stays pending until a whole
       * sweep completes, so every pass until then admits, and a lost Realtime
       * frame is re-read by the wake drain on reconnect and at boot.
       *
       * Only ADMISSION happens here: it starts dealers for receipts already
       * committed with seated entrants and acknowledges them. It creates no
       * table, moves no seat and runs no rebalance; creation and the
       * post-expansion rebalance stay in stage 6, after balancing, as the
       * freeze law requires. The engine preparation arms every break /
       * hand-for-hand hold before the dealer starts.
       */
      if (lateRegistrationWake && !isMaintenanceFrozen()) {
        this.noteEliminationSweepStep('admitCommittedCapacityTables');
        await this.admitCommittedCapacityTables();
        if (sweepStopped()) return;
      }

      // The same wake carries entries accepted after a launch cohort was
      // captured. Keep it pending until every one of them holds a chair.
      if (lateRegistrationWake) {
        this.noteEliminationSweepStep('seatAcceptedEntrantsAwaitingChairs');
        if (!(await this.seatAcceptedEntrantsAwaitingChairs('engine.manager_wake'))) return;
        if (sweepStopped()) return;
      }

      recoveryStage: {
        if (this.eliminationSweepCursor.nextStage > 0) break recoveryStage;
        // CHIP-CAP INPUTS (2026-08-31): entrants + rebuys/add-ons granted, so
        // capLevelToTournamentChips knows how many chips the event has issued.
        // Throttled to once a minute — the cap only needs to be roughly right,
        // and it is a high-water mark so a slow refresh can never tighten it.
        this.noteEliminationSweepStep('refreshChipCapInputs');
        await this.refreshChipCapInputs();
        if (sweepStopped()) return;

        // Settle earlier durable obligations before admitting another bust.
        // In a PKO an earlier collection can add value to the next busted
        // player's head, so proceeding on a failed recovery would underpay it.
        this.noteEliminationSweepStep('recoverPendingBountyObligations');
        if (!(await this.recoverPendingBountyObligations(this.tournamentCache))) return;
        if (sweepStopped()) return;

        // A persisted chop owns the COMPLETING tail. Resume it before the
        // generic remaining-player logic can see only its already-stamped
        // winner and incorrectly enter the normal payout-structure finish.
        this.noteEliminationSweepStep('checkFinalTableDeal');
        if (!(await this.checkFinalTableDeal())) return;
        if (sweepStopped()) return;
        if (this.finalTableDealHandled || this.tournamentFinished) {
          this.bustAwaitingSinceMs = 0;
          await acknowledgeCapturedWakes();
          return;
        }

        if (completedStage(1)) return;
      }

      bustStage: {
        if (this.eliminationSweepCursor.nextStage > 1) break bustStage;
        // A table parked for a balance move is served before this stage's
        // reads, not after the whole sweep (see serveParkedBoundaryBalanceWithinSweep).
        await this.serveParkedBoundaryBalanceWithinSweep();
        if (sweepStopped()) return;
        const bustObservation = { firstNewBustAt: null as number | null };
        this.bustObservationInFlight = bustObservation;
        // Both the zero-field guard and knockout ordering need the complete
        // roster. A capped prefix cannot establish either fact.
        this.noteEliminationSweepStep('db:tournament_players');
        const bustedRead = await fetchAllRows<{ id: string; user_id: string; chips: number }>(
          (cursor, pageSize) => {
            let query = supabase
              .from('tournament_players')
              .select('id, user_id, chips')
              .eq('tournament_id', this.tournamentId)
              .eq('status', 'playing')
              .lte('chips', 0)
              .order('id', { ascending: true })
              .limit(pageSize);
            if (cursor) query = query.gt('id', cursor);
            return query;
          },
          {
            label: 'Tournament.bustedField',
            pageAttempts: 1,
            shouldContinue: () => !sweepStopped(),
          }
        );
        let busted = bustedRead.complete ? bustedRead.rows : null;
        const bustedErr = bustedRead.complete ? null : new Error('incomplete bust roster');
        let bustBatchHasMore = false;
        let preserveBustWait = false;
        if (sweepStopped()) return;

        // PAYOUT-INTEGRITY 2026-08-25: an unreadable bust list is UNKNOWN. The
        // error was discarded, so a failed read looked exactly like "nobody
        // busted" — and the sweep then fell straight through to the finish
        // check below and could complete the tournament on the strength of it.
        if (bustedErr || !Array.isArray(busted)) {
          reportError(
            new Error(
              `[Tournament:${this.tournamentId.slice(0, 8)}] bust list unreadable (${bustedErr?.message ?? 'authoritative rows missing'}) - skipping this sweep entirely`
            ),
            'Tournament.busted_list_unavailable'
          );
          this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
          return; // the finally block clears isProcessingEliminations
        }

        // Consume only authoritative receipts from this captured roster. The
        // input array still contains players after eliminatePlayer succeeds;
        // its length is not a pending-bust count. A newer hand observed while
        // awaiting I/O keeps the exact first new hand's observation time.
        const pendingBustIds = new Set(busted.map((player) => player.user_id));
        const recordBustProgress = (): void => {
          this.bustAwaitingSinceMs =
            pendingBustIds.size > 0 ? Date.now() : (bustObservation.firstNewBustAt ?? 0);
        };

        this.unresolvedBustsInSweepCycle = (busted?.length ?? 0) > 0;

        // Re-drive only tournaments that currently contain an unresolved
        // zero-stack player. The retired five-second interval also retried a
        // transient count/position read, human rebuy decision, accepted rebuy
        // reseating, and deferred Spin credit on this cadence. One coalesced
        // delayed scheduler wake preserves those semantics without polling
        // every healthy tournament. Every retry re-arms only while a bust is
        // still visible; after elimination/reseat, one harmless tail pass runs
        // and stops.
        if (busted && busted.length > 0) {
          this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
        }

        /**
         * ═══════════════════════════════════════════════════════════════════
         *  A ZERO-CHIP FIELD IS NEVER A RESULT (2026-08-23)
         * ═══════════════════════════════════════════════════════════════════
         *
         * THE INVARIANT — the whole field reads zero. Chips are conserved: every
         * chip one player loses another player gains, so the sum of live
         * stacks is a constant and cannot be zero while anybody is still
         * playing. "every remaining player has <= 0" is therefore not a state
         * poker can produce. It means the stacks were never written, or the
         * seat sync failed, and the only correct response is to bust NOBODY
         * and let the next sweep read real numbers.
         *
         * What the old code did instead: spare the arbitrary largest of the
         * zeroes, eliminate the rest, and hand that player first prize. Buy-ins
         * collected, prize paid, not one card dealt.
         *
         * Paid seats are now required to hold their exact positive starting
         * stack in the database transaction that creates them. This check is
         * defence in depth against corruption; it is not a delayed-credit gate.
         */
        // Resolving or awaiting a rebuy ends this batch, not the sweep. The
        // cursor must still advance so the same event reaches table balance.
        bustedBatch: if (busted && busted.length > 0) {
          /**
           * ONE QUESTION, ONE ROUND TRIP (2026-09-11).
           *
           * This guard and the ladder seed below each read the same
           * `status='playing'` count, back to back, with nothing written in
           * between. A sweep is a chain of awaited PostgREST calls, and on
           * 2026-09-11 each link cost the network trip plus a main event-loop
           * delay of 142 ms p50 at 07:22 and 490 ms at 07:51; a sweep with a
           * bust to record spent its whole 5 s budget on reads before its first
           * elimination 161 times in the 38 minutes after the 06:57 boot. So
           * the count is read once and answers both questions. A failed read
           * now defers the batch instead of skipping the guard and reading
           * again - the fail-closed direction the second read already took.
           */
          /* THE COUNT AND THE BUST ORDER TRAVEL TOGETHER (2026-11-05). The
             guard below needs the playing count and the bust order needs the
             knockout history of the busted players; neither waits on the
             other, so the first history chunk leaves with the count and a
             bust reaches its knockout door one round trip sooner. Both are
             reads; the guard still decides before the history is used, and a
             refused field simply discards it. */
          const readBustHistoryChunk = (userIds: string[]) =>
            fetchAllRows<Record<string, unknown>>(
              async (cursor, pageSize) => {
                let query = supabase
                  .from('tournament_knockout_candidates')
                  .select(
                    'id, eliminated_user_id, hand_number, stack_before, state, created_at, rebuy_prompt_until',
                    { count: 'exact' }
                  )
                  .eq('tournament_id', this.tournamentId)
                  .in('eliminated_user_id', userIds)
                  .order('id', { ascending: true })
                  .limit(pageSize);
                if (cursor) query = query.gt('id', cursor);
                const { data, error, count } = await query;
                const expected =
                  typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
                    ? Math.min(count, pageSize)
                    : null;
                return {
                  data,
                  error:
                    error ??
                    (knockoutCandidateReadIsComplete(data, expected)
                      ? null
                      : new Error('incomplete knockout history page')),
                };
              },
              {
                label: 'Tournament.bustOrder',
                pageAttempts: 1,
                shouldContinue: () => !sweepStopped(),
              }
            );
          const bustOrderLookupSize = 40;
          const firstBustHistoryChunk = readBustHistoryChunk(
            busted.slice(0, bustOrderLookupSize).map((player) => player.user_id)
          );
          // Settled even when the guard below returns before reading it.
          firstBustHistoryChunk.catch(() => undefined);
          // Get current remaining count BEFORE processing any eliminations
          this.noteEliminationSweepStep('db:tournament_players');
          const { count: playingCount, error: playingErr } = await supabase
            .from('tournament_players')
            .select('*', { count: 'exact', head: true })
            .eq('tournament_id', this.tournamentId)
            .eq('status', 'playing');
          if (sweepStopped()) return;
          if (
            !playingErr &&
            typeof playingCount === 'number' &&
            playingCount > 0 &&
            busted.length >= playingCount
          ) {
            reportError(
              new Error(
                `[Tournament:${this.tournamentId.slice(0, 8)}] all ${playingCount} live player(s) read 0 chips - uncredited stacks, not a bust. Eliminating nobody this sweep.`
              ),
              'Tournament.zero_chip_field_refused'
            );
            return; // the finally block clears isProcessingEliminations
          }

          // PAYOUT-INTEGRITY 2026-08-20: finishing positions are derived from
          // this count, and a wrong count produces COLLIDING positions (see
          // the basePosition note below) which pay the same place twice. If we
          // could not read it, assign nothing this cycle.
          if (playingErr || playingCount === null || playingCount === undefined) {
            reportError(
              new Error(
                `[Tournament:${this.tournamentId.slice(0, 8)}] playing count unavailable (${playingErr?.message ?? 'null count'}) - deferring ${busted.length} elimination(s)`
              ),
              'Tournament.playing_count_unavailable'
            );
            return; // the finally block clears isProcessingEliminations
          }

          // FIX-B2 2026-07-19: assign DISTINCT finishing places to players busted
          // in the same sweep. The old code gave them all one shared position, so
          // eliminatePlayer (which pays payouts.find(place === position)) paid that
          // one place multiple times and never paid the place(s) between — a
          // prize-pool leak + double-pay + wrong standings. Standard rule: a larger
          // stack finishes higher, so order the busted set by chip count and hand
          // out places from the bottom up (worst = smallest stack = lowest place).
          // basePosition = players still 'playing' (busted included); the worst
          // finisher takes basePosition, the next takes basePosition-1, etc. With
          // >=1 survivor these are all >= 2, leaving 1st for finishTournament.
          // (Exact-tie ordering by hand-start stack for a genuine same-hand double
          // bust is a documented follow-up; distinct places is money-correct now.)
          // TOURNAMENT REBUYS 2026-08-20: a busted player who is entitled to a
          // rebuy is not out yet. Before anyone is assigned a finishing place,
          // give the eligible ones the chance to buy back in; whoever does is
          // removed from this sweep and keeps playing.
          //
          // Until now NOTHING triggered a tournament rebuy or add-on. The
          // engine has auto-rebuy for CASH tables only, and
          // process_tournament_rebuy's sole caller was the SPA, which needs a
          // human at a keyboard. With no humans the feature had never executed
          // once: zero 'addon' wallet rows in all of history and the last
          // 'rebuy' row dated 2026-04-19, while events were being scheduled
          // with rebuy_cost, rebuy_levels 6 and max_rebuys 2 configured and
          // ready. The money path was correct and simply unreachable.
          /**
           * ═══════════════════════════════════════════════════════════════════
           *  THE BATCH IS TAKEN BEFORE THE RPC, NOT FORTY LINES AFTER IT
           *  (2026-09-09, from 714 knockouts that sat pending for hours)
           * ═══════════════════════════════════════════════════════════════════
           *
           * `fn_open_tournament_rebuy_decisions` REFUSES a candidate set larger
           * than fifty - `cardinality(p_user_ids)>50` raises
           * `invalid rebuy-decision candidate set`. The whole `busted` array was
           * handed to it below, and the `SWEEP_MUTATION_BATCH_SIZE` slice that
           * was supposed to bound this work did not happen until after the
           * decision filter. So a tournament that ever accumulated fifty-one
           * simultaneous zero-chip `playing` players raised inside the RPC, took
           * the `decisionsErr` return, re-armed the five-second retry, and
           * arrived at the next sweep with the SAME oversized list.
           *
           * It cannot recover on its own, because nothing in that loop
           * eliminates anybody, so the backlog only grows. Measured on
           * production 2026-09-09: 907 knockout candidates `pending` for more
           * than two hours, 714 of them in RUNNING tournaments whose players
           * still read `playing` at 0 chips, while the engine's own ghost-seat
           * detector logged "the elimination sweep is not reaching this table"
           * 433 times in fifteen minutes.
           *
           * The batch is the bound on ALL the work in this stage, so it is taken
           * here, before the first call that has an input cap. `bustedTotal`
           * keeps the whole-field comparison below honest, and
           * `bustBatchHasMore` re-arms the sweep exactly as it did before.
           */
          // The global hand order must be known BEFORE taking the bounded
          // mutation batch. Slicing the zero-chip rows first would choose an
          // arbitrary twenty-player subset, then allow a later hand in that
          // subset to advance the PKO watermark past an earlier hand left for
          // the next pass. Chunk the id predicate so a backlog cannot exceed
          // an HTTP request-line limit; any unreadable chunk fails the whole
          // pass closed because partial order evidence is not an order.
          const bustHandNumbers = new Map<string, number>();
          const bustStartingStacks = new Map<string, number>();
          const bustOfferTimings = new Map<string, HorseRebuyOfferTiming>();
          for (let offset = 0; offset < busted.length; offset += bustOrderLookupSize) {
            const userIds = busted
              .slice(offset, offset + bustOrderLookupSize)
              .map((player) => player.user_id);
            // Every generation of these players, not only the pending ones: the
            // order must come from the generation the door binds, which is the
            // LATEST whatever its state (bustOrder.ts). Keeping the earliest
            // pending hand ranked a player by an orphan the 2026-09-08/09 rebuy
            // chain left behind, a day before the bust the door records.
            // Rebuys have no generation ceiling. Page the complete history by
            // immutable id, then bind by hand number below. Exact per-page
            // counts also refuse a silently shortened transport response.
            const bustHistory = await (offset === 0
              ? firstBustHistoryChunk
              : readBustHistoryChunk(userIds));
            if (sweepStopped()) return;
            if (!bustHistory.complete) {
              reportError(
                new Error(
                  `[Tournament:${this.tournamentId.slice(0, 8)}] knockout history is incomplete; the bust order is not known`
                ),
                'Tournament.bust_order_unreadable'
              );
              this.requestUrgentEliminationSweepAfter(
                TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
              );
              return;
            }
            const bustHands = bustHistory.rows;
            for (const [uid, bust] of bindLatestKnockoutCandidates(bustHands ?? [])) {
              bustHandNumbers.set(uid, bust.handNumber);
              bustStartingStacks.set(uid, bust.stackBefore);
            }
            // The bound generation's bust moment and deadline: a horse's
            // answer is due a human think time after the bust (see
            // horseTournamentRebuyTiming.ts), on this path as on the device.
            for (const row of bustHands ?? []) {
              const uid = String(row.eliminated_user_id ?? '');
              const timing = horseRebuyOfferTimingOf(row);
              if (!timing || bustHandNumbers.get(uid) !== timing.handNumber) continue;
              if (!bustOfferTimings.has(uid)) bustOfferTimings.set(uid, timing);
            }
          }

          // UNKNOWN sorts LAST. A missing candidate must never claim it busted
          // first and take a place that belongs to somebody the engine watched.
          const bustRank = (userId: string): number =>
            bustHandNumbers.get(userId) ?? Number.MAX_SAFE_INTEGER;
          const bustStartingStack = (userId: string): number =>
            bustStartingStacks.get(userId) ?? Number.MAX_SAFE_INTEGER;
          type BustedPlayer = NonNullable<typeof busted>[number];
          const compareBusted = (a: BustedPlayer, b: BustedPlayer): number =>
            bustRank(a.user_id) - bustRank(b.user_id) ||
            bustStartingStack(a.user_id) - bustStartingStack(b.user_id) ||
            (this.bustRefusalStreak.get(a.user_id) ?? 0) -
              (this.bustRefusalStreak.get(b.user_id) ?? 0) ||
            a.user_id.localeCompare(b.user_id);

          const bustedTotal = busted.length;
          if (busted.length > TournamentManagerBase.SWEEP_MUTATION_BATCH_SIZE) {
            busted = [...busted]
              .sort(compareBusted)
              .slice(0, TournamentManagerBase.SWEEP_MUTATION_BATCH_SIZE);
            bustBatchHasMore = true;
          }

          this.noteEliminationSweepStep('tryTournamentRebuys');
          const { rebought, deferredUntil } = await this.tryTournamentRebuys(
            busted.map((b) => b.user_id),
            bustHandNumbers,
            bustOfferTimings
          );
          // A willing horse whose think time has not passed keeps its decision
          // grace below; the input device is woken exactly when it is due.
          if (deferredUntil.size > 0) {
            this.armHorseRebuyInput(Math.min(...deferredUntil.values()), 0);
          }
          if (sweepStopped()) return;
          if (rebought.size > 0) {
            for (const userId of rebought) pendingBustIds.delete(userId);
            busted = busted.filter((b) => !rebought.has(b.user_id));
            if (busted.length === 0) {
              // The rebuy transaction owns its exact playable chair and stack.
              // This process consumes only the success receipt; it never scans
              // for a seatless roster or performs a later compensating write.
              // These busts have been resolved, so their old wait cannot
              // trigger a successor. Any untouched batch keeps a fresh clock.
              recordBustProgress();
              break bustedBatch; // everyone bought back in; continue toward balance
            }
          }

          /**
           * THE REBUY DECISION WINDOW (Dan, 2026-08-30, verbatim): "REBUYS IN
           * A TOURNAMENT SHOULD NOT PAUSE THE ACTION, IT SHOUD TRIGGER THE
           * REBUY OFFER, THEN SIT THE PLAYER REBUYING AT ANY TABLE THAT NEEDS
           * TO BE BALANCED, OR AT ANY SEAT THAT IS OPEN OR WHERE A PLAYER IS
           * NEEDED FIRST, IF THEY TRULY SHOULD BE IN THE SAME TABLE, SAME
           * SEAT, ITS ALLOWED."
           *
           * The table no longer pauses (ServerTableEngineDealing skips the
           * rebuy pause on tournament tables), so the WINDOW moves here: a
           * busted player whose rebuy offer is still open is not eliminated
           * until they answer or the grace expires. Horses answer through
           * tryTournamentRebuys (this pass or the input device), so the window
           * is identical for everyone - and since 2026-10-24 a willing horse
           * answers a human think time after its bust, not instantly
           * (horseTournamentRebuyTiming.ts). A rebuy that
           * lands mid-grace raises chips above zero, drops the player out of
           * the next bust snapshot. The rebuy transaction itself restores the
           * exact playable chair — same table and seat whenever still legal —
           * rather than depending on a periodic manager repair.
           *
           * The deadline is database-owned. A manager restart, pod handoff or
           * delayed event loop therefore cannot grant another window or make
           * an expired one look open. The row-locked RPC also opens a missing
           * deadline for a zero written by an old pod during rolling deploy.
           */
          {
            /* A FREEZEOUT HAS NO REBUY DECISION TO OPEN (2026-11-05). This
               RPC can only open a 30 second prompt when the event allows a
               rebuy or a re-entry; for a freezeout every row it returns is
               closed. tryTournamentRebuys above already skips on the same
               immutable flags, so a freezeout bust skips this round trip too
               and goes straight to its place. The knockout door still
               re-proves the bust under its own lock. An unread row (no cache)
               keeps the RPC. */
            const cachedFormat = this.tournamentCache as
              | { is_rebuy?: unknown; is_reentry?: unknown }
              | null
              | undefined;
            const freezeout =
              !!cachedFormat &&
              cachedFormat.is_rebuy === false &&
              cachedFormat.is_reentry === false;
            this.noteEliminationSweepStep('db:fn_open_tournament_rebuy_decisions');
            const { data: decisionsRaw, error: decisionsErr } = freezeout
              ? {
                  data: busted.map((b) => ({
                    user_id: b.user_id,
                    rebuy_prompt_until: null,
                    decision_open: false,
                  })),
                  error: null,
                }
              : await supabase.rpc('fn_open_tournament_rebuy_decisions', {
                  p_tournament_id: this.tournamentId,
                  p_user_ids: busted.map((b) => b.user_id),
                });
            if (sweepStopped()) return;
            if (decisionsErr || !Array.isArray(decisionsRaw)) {
              reportError(
                decisionsErr ?? new Error('rebuy-decision RPC returned no authoritative rows'),
                'Tournament.rebuy_decisions_unavailable'
              );
              this.requestUrgentEliminationSweepAfter(
                TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
              );
              return;
            }
            const decisions = new Map(
              decisionsRaw.map((row: { user_id: string; decision_open?: boolean }) => [
                String(row.user_id),
                row.decision_open === true,
              ])
            );
            /* A DECLINE DOES NOT CLOSE THE WINDOW, SO IT WAITS IT OUT
               (2026-10-09). This let an `answered` horse through to the knockout
               door the moment it declined. The door refuses any bust whose
               knockout generation still has an open rebuy deadline
               (`rebuy_decision_open`), and nothing here closes that deadline,
               so every declining horse was refused on every pass for the rest
               of its 30 seconds: 345 refusals in three hours on two Free Buy
               events, each one reported as Tournament.elimination_write_failed,
               counted toward the bust-refusal streak, and ending the assignment
               pass for everybody busted after it. A player whose decision is
               still open, human or horse, is now left for the pass that runs
               when the deadline it was given has passed. */
            const openUntilMs = rebuyDecisionDeadlines(decisionsRaw);
            const nowMs = Date.now();
            for (const player of busted) {
              if (!decisions.has(player.user_id)) pendingBustIds.delete(player.user_id);
            }
            busted = busted.filter((b) => {
              // Omitted means the locked row was no longer a playing zero -
              // most commonly a concurrent rebuy. Never eliminate from the
              // stale snapshot captured before that transaction committed.
              if (!decisions.has(b.user_id)) return false;
              return decisions.get(b.user_id) !== true;
            });
            const nextDeadline = [...openUntilMs.values()].filter((ms) => ms > nowMs);
            if (nextDeadline.length > 0) {
              this.requestUrgentEliminationSweepAfter(
                Math.min(...nextDeadline) - nowMs + REBUY_DEADLINE_MARGIN_MS
              );
            }
            if (busted.length === 0) {
              // A locked decision read proved either an open rebuy window or
              // a concurrent rebuy. Neither is an elimination stalled since
              // the original bust. Keep the clock only for still-pending work;
              // unreadable/refused decisions above retain the original age.
              const openDecisions = [...decisions].filter(([, open]) => open);
              if (openDecisions.every(([userId]) => (openUntilMs.get(userId) ?? 0) > nowMs)) {
                recordBustProgress();
              } else {
                // A malformed/expired open-decision receipt proves no
                // progress. Balancing may continue, but retain its stall age.
                preserveBustWait = true;
              }
              /* A REBUY WINDOW DOES NOT STARVE THE BALANCER (Dan, 2026-10-26:
                 "TABLES NEED TO ALWAYS BE BALANCED 100% OF THE TIME NO MATTER
                 WHAT"). This was `return`: the whole sweep ended here, the
                 cursor stayed at the bust stage, and balanceStage - the only
                 caller of checkTableBalance - never ran. In a rebuy or Free Buy
                 event busts arrive every few seconds and each one holds a
                 30-second rebuy window, so almost every sweep found nothing but
                 open windows and stopped here. Production 2026-10-26: Diamond
                 Arena Sunrise Bounty a5741141 sat 3-4 players apart for half an
                 hour (13:00-13:28 UTC), the Midway twin 3675640e was unbalanced
                 in 98% of 10-second samples, and only 9 balance moves were made
                 platform wide in 75 minutes. The open windows stay open (the
                 delayed wake above re-reads them when they close); the pass goes
                 on to its later stages, exactly as it already did when some of
                 the batch was recorded and the rest was still deciding. Players
                 deciding a rebuy still count as playing, so the finish stage
                 cannot end the event on them. Same class of defect as the
                 2026-09-12 backlog return below. */
              break bustedBatch;
            }
          }

          /**
           * ═══════════════════════════════════════════════════════════════════
           *  BUSTS ARE PROCESSED IN THE ORDER THEY HAPPENED (2026-09-09)
           * ═══════════════════════════════════════════════════════════════════
           *
           * This sorted by chips, and every candidate here holds ZERO, so the
           * order was whatever the database happened to return. That is wrong
           * twice over.
           *
           * It is wrong for the STANDINGS, because the first entry takes the
           * worst remaining place, and the player who busted first is the player
           * who finished last. Chips cannot say who that was; the hand number
           * can, and it is the witness that was actually there (10.9).
           *
           * And it is wrong for PKO MONEY. `fn_claim_bounty_legacy_candidate`
           * keeps a per-tournament settlement watermark and refuses any claim
           * for a hand BEFORE it - `pko_order_already_advanced` - because a
           * progressive bounty's halves must settle in hand order. Out-of-order
           * processing therefore does not merely reorder: it STRANDS. Measured
           * on production 2026-09-09, as the elimination backlog from #3912
           * began draining: 79 refusals in six minutes and 49 knockout
           * candidates left permanently behind the watermark across ALL THREE
           * live PKO events - 49 players who could never be eliminated and whose
           * bounties could never be paid.
           *
           * The whole zero-stack field is ordered BEFORE the bounded batch is
           * cut. Hand number comes first, then the accepted hand's starting
           * stack for a same-hand tie. That makes the watermark monotonic and
           * gives the smaller starting stack the worse finishing place. A
           * refusal may rotate only an otherwise exact tie; it can never let a
           * later hand pass an earlier one. Missing evidence sorts last.
           *
           * The place handed out in this order is PROVISIONAL (2026-09-11).
           * Hand number is the deal order, which the PKO watermark needs; the
           * finish, fn_settle_tournament_places, ranks every bust by the
           * COMMIT time of its hand before it pays, and for busts at different
           * tables the two orders can disagree (bustOrder.ts).
           */
          let bustedOrdered = [...busted].sort(compareBusted);

          // TOURNEY-AUDIT 2026-07-24 [double-pay guard]: if EVERY remaining
          // player busted in the same sweep, the old loop handed position 1 to
          // the largest stack via eliminatePlayer (paying the 1st-place prize)
          // and then the remainingCount===0 branch ALSO paid the winner via
          // finishTournament — 1st place paid twice. Spare the top stack from
          // elimination; the winner path below then pays them exactly once.
          // `bustedTotal`, not `busted.length`: the batch above may already have
          // narrowed this pass, and the spare-the-top-stack rule is about the
          // WHOLE field busting at once, not about the slice we happen to hold.
          if (playingCount === bustedTotal && bustedOrdered.length > 0) {
            bustedOrdered = bustedOrdered.slice(0, -1);
          }
          bustBatchHasMore =
            bustBatchHasMore ||
            bustedOrdered.length > TournamentManagerBase.SWEEP_MUTATION_BATCH_SIZE;
          bustedOrdered = bustedOrdered.slice(0, TournamentManagerBase.SWEEP_MUTATION_BATCH_SIZE);

          // PAYOUT-INTEGRITY 2026-08-20: positions MUST be distinct. This was
          //     const position = Math.max(2, basePosition - i);
          // and the clamp is a double-pay generator: whenever basePosition was
          // smaller than the number of players being eliminated, every position
          // that computed below 2 collapsed onto 2, so several players were
          // stamped place 2 and EACH collected a full 2nd-place prize. The
          // wallet idempotency key is `tourney:{id}:prize:{user}:{place}` --
          // it dedupes a repeated user, not a repeated PLACE -- so nothing
          // downstream caught it. Observed in 11 tournaments (12 extra
          // payments); e.g. Early Bird Freeroll ad750179 paid place 2 to two
          // different players and disbursed 93.75 against a 75.00 pool.
          //
          // Flooring basePosition at bustedOrdered.length + 1 makes the run
          // basePosition .. basePosition-(n-1) strictly decreasing and always
          // >= 2, so places are distinct by construction and place 1 stays
          // reserved for the winner. No clamp required.
          // PAYOUT-INTEGRITY 2026-08-27: distinct WITHIN a sweep was not
          // enough. `playingCount` is a live count and is NOT monotonic —
          // atomic late registration can promote a `registered` entrant to
          // `playing` after eliminations have begun — so a later sweep could compute a
          // basePosition at or above a place an earlier sweep already paid,
          // and the wallet key (`...:prize:{user}:{place}`) dedupes a repeated
          // USER, not a repeated PLACE. Confirmed live: 206 duplicated places
          // across 138 tournaments, e.g. Late Night Grind 03b76a64 paid place
          // 2 to two players and disbursed 107% of its pool.
          //
          // Places are now taken from the set that is actually still FREE,
          // walking down, so a collision is impossible by construction rather
          // than by arithmetic that assumed a stable count.
          /**
           * ═══════════════════════════════════════════════════════════════
           *  THE LADDER IS COUNTED FROM UNPLACED PLAYERS, AND IT NEVER
           *  RUNS OUT (2026-08-28)
           * ═══════════════════════════════════════════════════════════════
           *
           * Union PKO Afternoon (PLO4) 4f42d847 deadlocked heads-up and sat
           * there: 39 entrants, places 2..38 handed out with no gap and no
           * duplicate, place 39 never used, one player at 0 chips left
           * `status='playing'` forever. Blinds kept escalating through four
           * levels, the table stopped dealing after the final hand, the
           * champion was never crowned and nobody was paid first prize.
           *
           * TWO DEFECTS, and it takes both to hang an event.
           *
           * (a) THE SEED WAS A LIVE `playing` COUNT. `playingCount` reads
           *     `status='playing'`, and an entrant who has not yet been
           *     atomically promoted out of `registered` is not in it. On
           *     4f42d847 the first bust was seeded at 38 while 39
           *     players were in the event, so the WHOLE ladder was short by
           *     one from that moment on. Nothing detected it, because a
           *     ladder that is uniformly one place high is gapless and
           *     collision-free — it looks perfect right up until the last
           *     busted player asks for a place and there is none left.
           *
           *     The count that cannot drift is the number of players who
           *     hold NO place yet: exactly the field still in contention
           *     plus the ones busting in this sweep, `registered` entrants
           *     included. If the ladder is healthy the free places are
           *     precisely 1..unplaced, so the worst finisher takes
           *     `unplaced`. Over-counting (a withdrawn row that keeps
           *     position NULL) is the SAFE direction: it leaves an unclaimed
           *     gap, which the payout trim already handles, instead of a
           *     collision that pays a place twice.
           *
           * (b) EXHAUSTION WAS A `break`. When the walk down found nothing
           *     free it logged and abandoned the player MID-SWEEP, leaving
           *     them `status='playing'` at 0 chips. `remainingCount` can then
           *     never reach 1, so finishTournament is unreachable — for the
           *     rest of the process's life, every 5 seconds, forever. One
           *     mislabelled place is a bookkeeping error a human can renumber.
           *     Refusing to eliminate anybody strands the entire field's
           *     money, the champion's included. So a busted player is ALWAYS
           *     eliminated: if no place is free at or below the seed, take
           *     the lowest free place above it and shout about it.
           *
           * (c) THE TAKEN-PLACES READ WAS UNCHECKED. `takenRows || []` turned
           *     a failed query into "every place is free", which is the
           *     collision this block exists to prevent. An unreadable list is
           *     UNKNOWN — defer the eliminations to the next sweep.
           *
           * The two ladder inputs are independent reads, so they share one
           * round trip (2026-09-11, see ONE QUESTION, ONE ROUND TRIP above).
           * Both are still checked, in the same order, before anybody is
           * placed; sequential reads were never a consistent snapshot either.
           */
          this.noteEliminationSweepStep('db:tournament_players');
          const [takenRead, unplacedRead] = await Promise.all([
            fetchAllRows<{ id: string; position: number }>(
              (cursor, pageSize) => {
                let query = supabase
                  .from('tournament_players')
                  .select('id, position')
                  .eq('tournament_id', this.tournamentId)
                  .not('position', 'is', null)
                  .order('id', { ascending: true })
                  .limit(pageSize);
                if (cursor) query = query.gt('id', cursor);
                return query;
              },
              {
                label: 'Tournament.takenPlaces',
                pageAttempts: 1,
                shouldContinue: () => !sweepStopped(),
              }
            ),
            // Players who hold no finishing place yet. Monotonic, and immune to
            // the late-reg promotion that made `playingCount` drift.
            supabase
              .from('tournament_players')
              .select('*', { count: 'exact', head: true })
              .eq('tournament_id', this.tournamentId)
              .is('position', null),
          ]);
          const takenRows = takenRead.complete ? takenRead.rows : null;
          const takenErr = takenRead.complete ? null : new Error('incomplete taken places');
          const { count: unplacedCount, error: unplacedErr } = unplacedRead;
          if (sweepStopped()) return;

          if (takenErr || !takenRows) {
            reportError(
              new Error(
                `[Tournament:${this.tournamentId.slice(0, 8)}] taken-places list unreadable (${takenErr?.message ?? 'null rows'}) - deferring ${bustedOrdered.length} elimination(s) rather than assigning a place that may already be paid`
              ),
              'Tournament.taken_places_unavailable'
            );
            return; // the finally block clears isProcessingEliminations
          }

          const takenPositions = new Set<number>(
            takenRows
              .map((r) => Number((r as { position: unknown }).position))
              .filter((n) => Number.isFinite(n))
          );

          if (unplacedErr || unplacedCount === null || unplacedCount === undefined) {
            reportError(
              new Error(
                `[Tournament:${this.tournamentId.slice(0, 8)}] unplaced-player count unavailable (${unplacedErr?.message ?? 'null count'}) - deferring ${bustedOrdered.length} elimination(s)`
              ),
              'Tournament.unplaced_count_unavailable'
            );
            return; // the finally block clears isProcessingEliminations
          }

          let nextPosition = Math.max(unplacedCount, playingCount, bustedOrdered.length + 1);
          let committedThisPass = 0;

          /**
           * THE BATCH THE SWEEP PREPARED IS THE BATCH IT RECORDS (2026-09-27).
           *
           * Everything above this line is READS, and on a large backlog they
           * spend the whole work budget: the zero-stack roster, two field
           * counts, the chunked knockout-order lookup (six chunks for 213
           * busts), the rebuy offers, the rebuy-decision RPC, the taken-places
           * list and the unplaced count. Every mutation below asks
           * `eliminationMutationAllowed()`. On 2026-09-10 that refused the
           * first finish silently (the livelock), and the answer was a grace:
           * extend once, commit one, yield. Measured on 2026-09-27 that grace
           * was the whole throughput. The process-wide scheduler admitted a
           * large MTT about every six minutes (317 registered, 275 queued,
           * oldest wait 333 s), each admission logged the one-finish grace
           * and exactly one `Eliminated:` line, and 618741a5 sat with 213
           * busted players still `playing` at 0 chips while its 38 tables held
           * one player each; ac10f59a held 96 and c775d008 100 the same way.
           * Their roster rows kept their chairs, the balancer could place
           * nobody, and nothing dealt.
           *
           * So the budget decides whether this pass may START recording, and
           * nothing else. The batch here is already bounded
           * (SWEEP_MUTATION_BATCH_SIZE) and ordered; it is recorded whole, and
           * the yield to other tournaments comes after it. A refusal still ends
           * the pass in hand order exactly as before; manager stop and the
           * sweep's abort signal still end it at once. Only the clock lost its
           * vote inside the batch.
           */
          if (this.eliminationWorkBudgetExpired()) {
            reportError(
              new Error(
                `[Tournament:${this.tournamentId.slice(0, 8)}] bust preparation spent the whole ${TournamentManagerBase.SWEEP_WORK_BUDGET_MS}ms budget with ${bustedOrdered.length} player(s) to record; the prepared batch is recorded whole before this sweep yields`
              ),
              'Tournament.bust_batch_recorded_past_budget'
            );
          }
          this.openEliminationMutationBatch();
          this.openBustPresentation();
          try {
            for (let i = 0; i < bustedOrdered.length; i++) {
              if (!this.running || signal.aborted) return;
              // A source that parked while the previous bust was recorded is
              // moved now. On a 60-table field this batch is up to 20 busts at
              // ~1.4 s each, and the parked table used to sit through all of
              // them (incident 5dce66d5, 2026-12-01).
              if (i > 0) {
                await this.serveParkedBoundaryBalanceWithinSweep();
                if (sweepStopped()) return;
              }

              // Place 1 belongs to the winner and is never handed out here.
              let place = nextPosition;
              while (place >= 2 && takenPositions.has(place)) place--;

              if (place < 2) {
                // The ladder is already corrupt - every place from the seed down
                // to 2 is spoken for. Do NOT abandon the player: that is the
                // deadlock. Take the lowest place above the seed that is free.
                let up = nextPosition + 1;
                const ceiling = nextPosition + takenPositions.size + 2;
                while (up <= ceiling && takenPositions.has(up)) up++;
                if (up > ceiling) {
                  reportError(
                    new Error(
                      `[Tournament:${this.tournamentId.slice(0, 8)}] CRITICAL: no finishing place free in [2, ${ceiling}] for ${bustedOrdered[i].user_id.slice(0, 8)} - cannot eliminate, tournament will not finish without intervention`
                    ),
                    'TournamentManager.no_free_finishing_place'
                  );
                  break;
                }
                place = up;
                /* A LADDER THAT RUNS OUT DOWNWARD IS A FIELD THAT GREW
                   (2026-10-11). Places are unique, and the seed is the count of
                   players who hold none, so every place from the seed down to 2
                   can only be taken when places were handed out while the field
                   was smaller: a bust recorded during late registration took the
                   place the field had then, and every later entrant moved its
                   true place up by one. Coffee Break Freeroll 7aace408: 178
                   entrants, busts from 17:44 while late registration ran to
                   17:51, so the ladder ran 15 places low and ran out at seed 16
                   at 18:06; this was reported 15 times as an error asking for a
                   renumbering. Nobody has to renumber anything: every place
                   handed out here is provisional, and the finish
                   (fn_settle_tournament_places for a cash ladder, and through
                   fn_ca_tournament_bust_at the satellite cohort, the final table
                   deal and the bubble) derives every place again from when each
                   bust happened before a chip is paid. 7aace408 finished with 178
                   distinct places in bust order and its 18 prizes paid at the
                   finish. So this is a line in the log, not an error report; a
                   ladder with no free place at all is still critical above. */
                console.log(
                  `[Tournament:${this.tournamentId.slice(0, 8)}] [TournamentManager.finishing_ladder_exhausted] provisional place ${place} for ${bustedOrdered[i].user_id.slice(0, 8)} (seed ${nextPosition}): places handed out while late registration grew the field fill the ladder below the seed; the finish ranks every bust again by when it happened`
                );
              }

              this.noteEliminationSweepStep('eliminatePlayer');
              // This bust's evidence was started with the previous bust; the
              // next bust's starts now, read-only, while this one is paid.
              const prefetched = this.bustEvidencePrefetch.get(bustedOrdered[i].user_id);
              this.prefetchBustEvidence(bustedOrdered[i + 1]?.user_id);
              this.nextBustUserId = bustedOrdered[i + 1]?.user_id;
              // Evidence read before the previous bust committed may be stale
              // by the time its door runs. A refusal on it is not yet a
              // refusal: the second attempt reads the evidence again (the
              // prefetch was consumed) and asks the door once more, in the
              // same place, before the pass treats it as one.
              let recorded = false;
              for (let attempt = 0; attempt < 2; attempt++) {
                const eliminated = await this.eliminatePlayer(bustedOrdered[i].user_id, place);
                if (sweepStopped()) return;
                recorded = eliminated;
                if (eliminated || prefetched?.used !== true) break;
              }
              // False includes both a deliberate evidence defer and a CAS miss
              // because another generation/process got there first. In either
              // case takenPositions is now stale. Abort the assignment pass;
              // the already-armed unresolved-bust retry rebuilds the ladder
              // from persisted positions before it writes anybody else.
              if (!recorded) {
                // Remember WHO refused only as the last tiebreak for the same
                // hand and same starting stack. Hand order must never be skipped:
                // doing so would advance a PKO watermark past unpaid money.
                const refusedId = bustedOrdered[i].user_id;
                const streak = (this.bustRefusalStreak.get(refusedId) ?? 0) + 1;
                this.bustRefusalStreak.set(refusedId, streak);

                /**
                 * ONE PLAYER THE DOOR CANNOT ACCEPT IS NOT A REASON TO STOP THE
                 * WHOLE EVENT (2026-09-10).
                 *
                 * Aborting the pass is right for a TRANSIENT refusal - a CAS miss
                 * or an evidence defer clears itself in seconds, and retrying in
                 * hand order costs nothing. It is wrong for a PERMANENT one. The
                 * door refuses deterministically for several real reasons
                 * (`unresolved_knockout_generation_chain`,
                 * `pko_order_already_advanced`,
                 * `knockout_generation_has_new_live_seat`), and every one of them
                 * used to freeze the event: no other bust could be recorded, the
                 * field never shrank, the event never finished, and its escrow
                 * was never paid to anybody. Measured today: seven events stuck
                 * that way for up to eighteen hours, one refusing the same player
                 * every fifteen seconds since 2026-09-08, together holding
                 * thousands of chips no player could be given.
                 *
                 * So the abort stands for the first two refusals of the same
                 * player, and after that this pass records the rest of the field
                 * and says out loud who it could not record. Skipping is the
                 * lesser harm and it is bounded: hand order is preserved for
                 * everyone the door accepts, the blocked player is stamped with
                 * the commit time of the hand that busted them when they are
                 * finally recorded, and fn_settle_tournament_places - the
                 * engine's terminal cash authority - ranks every bust by that
                 * hand's commit time before it pays, not by when it was recorded
                 * (20260911062048). A skipped player recorded late therefore
                 * finishes where they busted - in a cash ladder; a satellite or
                 * a final-table deal still pays the recording order
                 * (bustOrder.ts). For the two refusals that can never clear by
                 * themselves - `unresolved_knockout_generation_chain`, and
                 * `knockout_bust_time_unproven` for a generation the player
                 * played on from - the door also writes one critical
                 * financial_alerts row per player
                 * (`knockout_door.payout_blocked_by_unrecordable_bust`), so the
                 * stuck event reaches the money board and not only this log
                 * line.
                 */
                if (streak < TournamentManagerBase.BUST_REFUSAL_SKIP_AFTER) {
                  /* A REFUSAL ENDS THE ASSIGNMENT PASS, NEVER THE SWEEP
                     (2026-09-12, drift incident 7ab0dcbe). The abort itself is
                     deliberate and stays: takenPositions is stale the moment the
                     door refuses, so no further place may be handed out from this
                     snapshot. What was wrong was returning from the SWEEP -
                     eliminationSweepCursor stayed at stage 1, balanceStage never
                     ran, and one player the door would not accept stopped the
                     whole field consolidating until its tables drained to one
                     player each and could no longer deal. All 10 RUNNING events
                     with a >20 zero-chip backlog were stuck this way; event
                     05e104c7 dealt 22 hands in 12 minutes while resolving 0
                     busts. The already-armed unresolved-bust retry rebuilds the
                     ladder from persisted positions before it writes anybody
                     else. */
                  bustBatchHasMore = true;
                  this.requestUrgentEliminationSweepAfter(
                    TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
                  );
                  break;
                }
                reportError(
                  new Error(
                    `[Tournament:${this.tournamentId.slice(0, 8)}] the knockout door has refused ${refusedId.slice(0, 8)} ${streak} times running; recording the rest of the field and leaving that bust for the door to accept. The event no longer waits on one player it cannot record.`
                  ),
                  'Tournament.bust_blocked_player_skipped'
                );
                this.requestUrgentEliminationSweepAfter(
                  TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
                );
                continue;
              }
              this.bustRefusalStreak.delete(bustedOrdered[i].user_id);
              pendingBustIds.delete(bustedOrdered[i].user_id);
              recordBustProgress();
              committedThisPass++;
              takenPositions.add(place);
              nextPosition = Math.min(nextPosition, place) - 1;
            }
          } finally {
            this.closeEliminationMutationBatch();
            this.bustEvidencePrefetch.clear();
            this.bustGuardPrefetch.clear();
            this.nextBustUserId = undefined;
            await this.drainBustPresentation();
          }
          // The bust that decided the field - one player left, or TWO in a
          // bounty only PKO, which ends there (Dan 2026-11-05). The finish
          // stage, and with it the close at two, is reached in this admission
          // (see completedStage and bustPassDecidedTheField), and any later
          // wake this manager receives is served from the decided lane.
          if (this.bustPassDecidedTheField(playingCount, committedThisPass)) {
            lastBustRecordedThisPass = true;
            this.declareFieldDecided();
          }
          // The pass recorded what it prepared; the clock decides the yield
          // from here, exactly as for every other stage.
          if (committedThisPass > 0 && this.eliminationWorkBudgetExpired()) {
            this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
          }
        }

        if (bustBatchHasMore) {
          /* A BACKLOG IS NOT A REASON TO SKIP THE REST OF THE SWEEP (2026-09-12,
             drift incident 7ab0dcbe). This `return` left eliminationSweepCursor
             at stage 1, so every later stage was unreachable for as long as more
             than SWEEP_MUTATION_BATCH_SIZE zero-chip players existed - including
             balanceStage, the ONLY caller of checkTableBalance. On a 200 runner
             field that is the whole event, and it is self-reinforcing: no
             consolidation means tables drain to one player, a table of one
             cannot deal, and the busts that caused the backlog are never
             recorded. Afternoon Free Buy 94b24ce3 wrote 200 seat rows for 199
             players and NOT ONE balancer move, stopped dealing at 22:09Z on 23
             tables holding one player each, and left 151 players unranked and
             250.90 in escrow payable to nobody. Platform-wide when this was
             found: 45 events in that state, 243 unranked players, 5,430.90
             pinned. The backlog still re-arms the next sweep - it just no
             longer holds the cursor hostage, so the remaining busts are taken
             one batch per full cycle while the field actually consolidates. */
          this.requestEliminationSweep();
        }

        // Later stages retire only proven progress, never an unknown deadline.
        if (!preserveBustWait) recordBustProgress();
        if (completedStage(2)) return;
      }

      finishStage: {
        if (this.eliminationSweepCursor.nextStage > FINISH_STAGE) break finishStage;
        await this.serveParkedBoundaryBalanceWithinSweep();
        if (sweepStopped()) return;
        this.noteEliminationSweepStep('checkSatelliteQualifierCompletion');
        const satelliteFinish = await this.checkSatelliteQualifierCompletion();
        if (sweepStopped() || satelliteFinish === 'complete') return;
        if (satelliteFinish === 'pending') {
          // A second hand may have committed while the first bust was being
          // resolved. Re-enter the causal elimination stage, not just finish.
          this.eliminationSweepCursor.reset();
          this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
          return;
        }
        if (satelliteFinish === 'continue') {
          if (completedStage(3)) return;
          break finishStage;
        }
        // Check remaining players AFTER all eliminations processed
        this.noteEliminationSweepStep('db:tournament_players');
        const { count: remainingRead, error: remainingErr } = await supabase
          .from('tournament_players')
          .select('*', { count: 'exact', head: true })
          .eq('tournament_id', this.tournamentId)
          .eq('status', 'playing');
        if (sweepStopped()) return;
        let remainingCount = remainingRead;

        // A BOUNTY ONLY PKO ENDS WITH TWO PLAYERS (Dan 2026-11-05): both keep
        // the bounty on their own head. Once the bust that left two has
        // settled, park the tables and let fn_ca_bounty_only_pko_final_two
        // pay the second player his head and record second place; the one
        // player left then finishes below exactly like any other winner, and
        // the terminal pays him his own head. See bountyOnlyFinalTwo.ts.
        //
        // The field at two is a LATCH, not this one read: see
        // noteBountyOnlyFinalTwoField. A read that says 3 and then 1, with the
        // hand that went through two in between, used to slip past this gate
        // for ever.
        const closesAtTwo = this.bountyOnlyPkoClosesAtTwo();
        if (closesAtTwo && !remainingErr) {
          noteBountyOnlyFinalTwoField(this.bountyOnlyFinalTwo, remainingCount);
        }
        if (closesAtTwo && bountyOnlyFinalTwoCloseIsOwed(this.bountyOnlyFinalTwo)) {
          this.noteEliminationSweepStep('db:fn_ca_bounty_only_pko_final_two');
          const finalTwo = await closeBountyOnlyPkoAtTwo({
            tournamentId: this.tournamentId,
            tables: [...this.tableEngines.values()],
            state: this.bountyOnlyFinalTwo,
            rpc: (fn, args) => supabase.rpc(fn, args),
            recheckAfter: (delayMs) => this.requestUrgentEliminationSweepAfter(delayMs),
            release: () => {
              // A break or a successor drain owns its own pause.
              if (this.isOnBreak() || this.successorDrainRequested) return;
              for (const engine of this.tableEngines.values()) engine.resumeDealing();
            },
            report: (error, tag) => reportError(error, tag),
            // The watch (fn_ca_bounty_only_final_two_watch) reads this so a
            // refused close is not raised as a missed one.
            recordRefusal: async (reason) => {
              const { error } = await supabase
                .from('ca_bounty_only_final_two_refusals')
                .upsert(
                  { tournament_id: this.tournamentId, reason: reason.slice(0, 500) },
                  { onConflict: 'tournament_id' }
                );
              if (error) throw new Error(error.message);
            },
          });
          if (sweepStopped()) return;
          if (finalTwo === 'closed') remainingCount = 1;
          else if (finalTwo !== 'refused') return;
        }

        // PAYOUT-INTEGRITY 2026-08-20: a FAILED count must never read as
        // "nobody is left". This line used to be `(remainingCount || 0) <= 1`,
        // and on a supabase timeout `count` comes back null -> `|| 0` -> 0 ->
        // "<= 1" is true -> the tournament finishes while players are still
        // seated and playing. That is exactly how Afternoon Bounty (NLH) and
        // Union PKO Afternoon (PLO4) ended on 2026-08-20 with 5 and 4 players
        // still status='playing' and position=NULL: the survivors were the
        // paid places, so their prize money (289.80 + 346.50) was never
        // emitted and became unattributable. The same shape is visible across
        // history in 113 multi-place tournaments.
        //
        // A count we could not read is UNKNOWN, not zero. Skip this cycle and
        // re-check on the next one; the tournament stays live and no money
        // moves on the strength of a failed query.
        if (remainingErr || remainingCount === null || remainingCount === undefined) {
          reportError(
            new Error(
              `[Tournament:${this.tournamentId.slice(0, 8)}] remaining-player count unavailable (${remainingErr?.message ?? 'null count'}) - skipping finish check this cycle`
            ),
            'Tournament.remaining_count_unavailable'
          );
          this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
        } else if (remainingCount > 1) {
          // A hand may complete while this read is in flight. A closed field
          // cannot grow; never overwrite a newer synchronous bust hint upward.
          this.mysteryPlayersRemainingHint = this.prizePoolFinalized
            ? Math.min(this.mysteryPlayersRemainingHint ?? remainingCount, remainingCount)
            : remainingCount;
          // MYSTERY BOUNTY ACTIVATION (2026-08-25). This is the only place in
          // the engine that knows, between hands and from a count it has just
          // verified, how many players can still be knocked out — which is
          // both halves of the activation predicate and the size of the chest
          // inventory. Guarded on `> 1` so the phase can never open on the
          // heads-up hand that ends the event.
          try {
            this.noteEliminationSweepStep('maybeActivateMysteryBounty');
            const awaitingBoundary = await this.maybeActivateMysteryBounty(remainingCount);
            if (sweepStopped()) return;
            // Unknown/unfinished activation retains custody; only a confirmed
            // activation or a definitive ineligible answer releases the deal.
            if (awaitingBoundary !== true) this.releaseMysteryActivationBoundary();
            else if (this.mysteryActivationBoundaryPending) {
              // Continue this exact held transition after an unavailable RPC.
              // Park edges also wake it; no independent repair job owns it.
              this.requestUrgentEliminationSweepAfter(
                TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
              );
            }
          } catch (mbErr) {
            reportError(mbErr, 'Tournament.mystery_bounty_activation_sweep');
            this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
            return;
          }
        }

        if (
          !remainingErr &&
          remainingCount !== null &&
          remainingCount !== undefined &&
          remainingCount <= 1
        ) {
          try {
            // Use maybeSingle to handle edge case where 0 players remain
            this.noteEliminationSweepStep('db:tournament_players');
            const { data: winner, error: winnerErr } = await supabase
              .from('tournament_players')
              .select('user_id')
              .eq('tournament_id', this.tournamentId)
              .eq('status', 'playing')
              .maybeSingle();
            if (sweepStopped()) return;

            if (winnerErr) {
              reportError(winnerErr, 'Tournament.finish_winner_unreadable');
              this.requestUrgentEliminationSweepAfter(
                TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
              );
              return;
            }

            if (winner) {
              this.noteEliminationSweepStep('finishTournament');
              await this.finishTournament(winner.user_id);
              if (sweepStopped()) return;
              this.rearmIfTheFinishWasRefused();
            } else if ((remainingCount || 0) === 0) {
              // THE DURABLE WINNER OUTRANKS THE LAST BUST (2026-09-10). Once the
              // terminal authority has settled the event, the champion is no
              // longer 'playing' but 'winner'; a manager that reads the field
              // only now (re-admitted after a lease loss, or a second engine)
              // used to see zero live players and hand the runner-up in as its
              // observed winner. The database then refused every replay of that
              // contradiction. Ask for the witness that was there first.
              this.noteEliminationSweepStep('db:tournament_players');
              const { data: durableWinner, error: durableWinnerErr } = await supabase
                .from('tournament_players')
                .select('user_id')
                .eq('tournament_id', this.tournamentId)
                .eq('status', 'winner')
                .eq('position', 1)
                .maybeSingle();
              if (sweepStopped()) return;
              if (durableWinnerErr) {
                reportError(durableWinnerErr, 'Tournament.finish_durable_winner_unreadable');
                this.requestUrgentEliminationSweepAfter(
                  TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
                );
                return;
              }
              if (durableWinner) {
                this.noteEliminationSweepStep('finishTournament');
                await this.finishTournament(durableWinner.user_id);
                if (sweepStopped()) return;
                this.rearmIfTheFinishWasRefused();
              } else {
                // Without a committed winner, use the durable elimination sequence.
                // Timestamp ties and out-of-order callbacks cannot nominate a winner.
                /* AN UNSEQUENCED BUST MAKES THE LAST BUST UNKNOWABLE (2026-10-07).
                   The "last sequenced elimination" is only the last elimination
                   when EVERY elimination carries a sequence. On 2026-10-06 at
                   15:33 a platform retirement marked tournament 62a15104's two
                   live players eliminated with no sequence; this branch then
                   read the only sequenced row - ca905025, the FIRST player out
                   (15:29, third place) - and submitted them as the winner. The
                   database refused it (fn_settle_tournament_places voids the
                   witness whenever any eliminated row has a NULL or later
                   sequence), and the refusal ran for ten and a half hours.
                   A row without a sequence could have gone out before or after
                   every sequenced one, so no bust can be named. Ask the same
                   question the database asks, and name nobody. The field only
                   changes when a recovery restores or sequences those rows, so
                   the re-check runs at a slow cadence instead of every 5 s. */
                this.noteEliminationSweepStep('db:tournament_players');
                const { count: unsequencedCount, error: unsequencedErr } = await supabase
                  .from('tournament_players')
                  .select('*', { count: 'exact', head: true })
                  .eq('tournament_id', this.tournamentId)
                  .eq('status', 'eliminated')
                  .is('elimination_sequence', null);
                if (sweepStopped()) return;
                if (unsequencedErr || unsequencedCount === null || unsequencedCount === undefined) {
                  reportError(
                    unsequencedErr ??
                      new Error(
                        `[Tournament:${this.tournamentId.slice(0, 8)}] unsequenced-elimination count unavailable`
                      ),
                    'Tournament.unsequenced_elimination_count_unreadable'
                  );
                  this.requestUrgentEliminationSweepAfter(
                    TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
                  );
                  return;
                }
                if (unsequencedCount > 0) {
                  reportError(
                    new Error(
                      `[Tournament:${this.tournamentId.slice(0, 8)}] No survivor and ${unsequencedCount} elimination(s) without a durable sequence - no final elimination can be named`
                    ),
                    'Tournament.finish_elimination_witness_unsequenced'
                  );
                  this.requestUrgentEliminationSweepAfter(
                    TournamentManagerBase.UNSEQUENCED_WITNESS_RETRY_MS
                  );
                  return;
                }
                this.noteEliminationSweepStep('db:tournament_players');
                const { data: lastEliminated, error: lastEliminatedErr } = await supabase
                  .from('tournament_players')
                  .select('user_id')
                  .eq('tournament_id', this.tournamentId)
                  .eq('status', 'eliminated')
                  .not('elimination_sequence', 'is', null)
                  .order('elimination_sequence', { ascending: false })
                  .limit(1)
                  .maybeSingle();

                if (sweepStopped()) return;
                if (lastEliminatedErr) {
                  reportError(lastEliminatedErr, 'Tournament.last_eliminated_unreadable');
                  this.requestUrgentEliminationSweepAfter(
                    TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
                  );
                  return;
                }

                if (lastEliminated) {
                  console.log(
                    `[Tournament:${this.tournamentId.slice(0, 8)}] No survivor - final durable elimination submitted to terminal authority`
                  );
                  this.noteEliminationSweepStep('finishTournament');
                  await this.finishTournament(lastEliminated.user_id);
                  if (sweepStopped()) return;
                  this.rearmIfTheFinishWasRefused();
                } else {
                  reportError(
                    new Error(
                      `[Tournament:${this.tournamentId.slice(0, 8)}] No survivor or durable final elimination witness`
                    ),
                    'Tournament.finish_elimination_witness_unavailable'
                  );
                  this.requestUrgentEliminationSweepAfter(
                    TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
                  );
                  return;
                }
              }
            }
          } catch (finishErr) {
            reportError(finishErr, 'Tournament.finish_tournament_error_will_retry');
            this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
            return;
          }
        }

        if (completedStage(3)) return;
      }

      finalDealStage: {
        if (this.eliminationSweepCursor.nextStage > 3) break finalDealStage;
        await this.serveParkedBoundaryBalanceWithinSweep();
        if (sweepStopped()) return;
        // FINAL TABLE DEAL (2026-08-22 parity): while the field is down to one
        // table and the feature is on, an explicit review parks the dealer.
        // Consent then refers to the stable post-hand proposal; the shared
        // scheduler keeps that bounded review reachable until it closes.
        this.noteEliminationSweepStep('checkFinalTableDeal');
        if (!(await this.checkFinalTableDeal())) return;
        if (sweepStopped()) return;
        if (completedStage(4)) return;
      }

      addOnStage: {
        if (this.eliminationSweepCursor.nextStage > 4) break addOnStage;
        await this.serveParkedBoundaryBalanceWithinSweep();
        if (sweepStopped()) return;
        // ADD-ONS MUST ALWAYS LAND 2026-08-20. Dan: an add-on must always
        // award its chips to the stack when purchased.
        //
        // process_tournament_rebuy now refuses to charge a player who has no
        // live seat, because granting chips to a seatless player is what let
        // the seat sync erase them (103 add-ons charged on the first window
        // ever run, ~91 delivering nothing). That closes the money hole, but
        // on its own it would COST those players their add-on: the offer used
        // to be made exactly once, when the window opened, and a player who
        // happened to be mid-table-move at that instant was simply skipped
        // forever.
        //
        // So the offer repeats for as long as the window is open. Anyone who
        // was between seats gets theirs on a later pass, the moment they are
        // seated again. Re-offering is safe by construction: the add-on
        // carries a wallet idempotency key of
        // `tourney:{id}:addon:{user}` and the RPC also rejects a second one
        // with 'Add-on already taken', so nobody can buy twice.
        //
        // Keep repeated bust/late-registration wakes from re-offering more than
        // once every 20 seconds.
        if (this.addOnPeriodTriggered && !this.prizePoolFinalized) {
          const nowMs = Date.now();
          if (nowMs - this.lastAddOnOfferAt >= TournamentManagerBase.ADD_ON_RETRY_MS) {
            this.lastAddOnOfferAt = nowMs;
            this.noteEliminationSweepStep('tryTournamentAddOns');
            await this.tryTournamentAddOns();
            if (sweepStopped()) return;
          }
          this.scheduleAddOnRetry();
        }
        if (completedStage(5)) return;
      }

      balanceStage: {
        if (this.eliminationSweepCursor.nextStage > 5) break balanceStage;
        // A tournament break freezes seat movement as well as dealing. A
        // balance operation closes one live seat and opens another, so it may
        // only run after the same maintenance predicate used by the table
        // engines has proved the platform thawed.
        // A retry asked for inside the balancer is a break or a seat move
        // that is not finished. While one is outstanding, every sweep this
        // manager is owed comes from the scheduler's consolidation lane,
        // because a field spread one player to a table cannot deal until
        // this stage has merged it (DEFAULT_CONSOLIDATION_SLOTS).
        const redrivesBeforeBalance = this.urgentRedrivesRequested;
        this.noteEliminationSweepStep('checkTableBalance');
        if (!isMaintenanceFrozen()) {
          let progress: TournamentBalanceProgress | void;
          do {
            progress = await this.checkTableBalance();
            if (sweepStopped()) return;
            // A slow move/read retains its physical operation, not exclusive use of the sweep cursor.
            if (
              progress?.kind === 'park-continuation' ||
              (this.eliminationWorkBudgetExpired() && progress?.kind !== 'planning-complete')
            ) {
              this.declareConsolidationOutstanding(true);
              // The pending physical operation remains owned by the balancer.
              // It must not also own every future sweep: new busts can reserve
              // the very chairs that its next move needs. Finish this cycle
              // before returning to the same exact park/move on the next one.
              if (!completedStage(6)) this.requestEliminationSweep();
              return;
            }
            // Only a fully receipted retirement permits another fresh plan
            // inside this admission. Unknown/blocked work returns through the
            // remaining stages, so the next sweep can process new busts and
            // release their reserved roster chairs. Each success removes one
            // table; the existing deadline bounds even a changing field.
          } while (progress?.kind === 'table-retired' && !isMaintenanceFrozen());
          // A held qualifier boundary keeps the lane: its tables are parked
          // until the satellite stage releases them.
          this.declareConsolidationOutstanding(
            this.satelliteQualifierBoundaryPending ||
              this.urgentRedrivesRequested !== redrivesBeforeBalance ||
              progress?.kind === 'table-retired'
          );

          // The old five-second manager interval also happened to poll final
          // table deal votes. Preserve the feature's intended ten-second
          // cadence only after table balancing has proved the field is on one
          // live final table and the feature is enabled. This delayed wake uses
          // the scheduler's one process timer and stops naturally when the deal
          // is handled, the tournament finishes, or the manager unregisters.
          if (
            this.isFinalTable &&
            this.tournamentCache?.final_table_deal_enabled === true &&
            !this.finalTableDealHandled &&
            !this.tournamentFinished
          ) {
            const dueIn = Math.max(
              0,
              this.lastDealPollAt + TournamentManagerBase.FINAL_TABLE_DEAL_POLL_MS - Date.now()
            );
            this.requestUrgentEliminationSweepAfter(dueIn);
          }
        }
        if (completedStage(6)) return;
        // A fenced gap-balance source already parked waiting for this sweep to
        // settle is sitting idle between hands. Yield now (the cursor is
        // already at stage 6) so finally() calls onEliminationSweepSettled() ->
        // drainBoundaryBalance() immediately instead of holding the parked
        // table behind expansionStage, handForHandStage, and wake acks. The
        // requeued sweep resumes directly at stage 6 without re-entering
        // balanceStage (incident 1e532243).
        if (!sweepStopped() && this.shouldYieldSweepForParkedBoundaryBalance()) {
          if (!budgetRequeued) {
            budgetRequeued = true;
            this.requestEliminationSweep();
          }
          return;
        }
      }

      expansionStage: {
        if (this.eliminationSweepCursor.nextStage > 6) break expansionStage;
        // FIX 155: Check if new tables need to be created during rebuy/late-reg period
        this.noteEliminationSweepStep('checkDynamicTableExpansion');
        if (!isMaintenanceFrozen() && !(await this.checkDynamicTableExpansion())) return;
        if (sweepStopped()) return;
        if (completedStage(7)) return;
      }

      handForHandStage: {
        if (this.eliminationSweepCursor.nextStage > 7) break handForHandStage;
        // ── HAND-FOR-HAND BUBBLE MODE ──
        // Multi-table tournaments only (not Spin/SNG single-table)
        if (this.tableEngines.size > 1 && this.tournamentCache) {
          const isSpin =
            this.tournamentCache.variant === 'spin' ||
            this.tournamentCache.tournament_type === 'SPIN';
          if (!isSpin) {
            const isSatellite =
              String(this.tournamentCache.variant ?? '').toLowerCase() === 'satellite' ||
              String(this.tournamentCache.tournament_type ?? '').toUpperCase() === 'SATELLITE' ||
              Boolean(this.tournamentCache.satellite_target_id);
            // A satellite's bubble is its immutable award plan created only
            // once entry closes (prizePoolFinalized). Skipping before the
            // playing-count query avoids an unused PostgREST RTT on every
            // open-registration satellite sweep (incident 1e532243 Phase 6).
            if (isSatellite && !this.prizePoolFinalized) break handForHandStage;

            this.noteEliminationSweepStep('db:tournament_players');
            const { count: playingNow, error: playingNowErr } = await supabase
              .from('tournament_players')
              .select('*', { count: 'exact', head: true })
              .eq('tournament_id', this.tournamentId)
              .eq('status', 'playing');
            if (sweepStopped()) return;

            // PAYOUT-INTEGRITY 2026-08-25: the third `(count || 0)` in this
            // file, and the last one. On a failed count `|| 0` reads as zero
            // players remaining, which satisfies `playingNow <= payoutCount`
            // and BURSTS THE BUBBLE — hand-for-hand is cancelled and every
            // engine resumes dealing while the field is still one elimination
            // from the money. Hand-for-hand exists precisely so that a player
            // on a slow table is not busted into the bubble by a fast one; a
            // supabase timeout must not be able to switch it off. An
            // unreadable count is UNKNOWN: leave the bubble state exactly as
            // it is and re-check on the next sweep.
            if (playingNowErr || playingNow === null || playingNow === undefined) {
              reportError(
                new Error(
                  `[Tournament:${this.tournamentId.slice(0, 8)}] hand-for-hand: playing count unavailable (${playingNowErr?.message ?? 'null count'}) - bubble state left unchanged this cycle`
                ),
                'Tournament.hand_for_hand_count_unavailable'
              );
              this.requestUrgentEliminationSweepAfter(
                TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
              );
              return; // the finally block clears isProcessingEliminations
            }

            let payoutCount = 0;
            // The place hand-for-hand protects. For every event but a
            // satellite with a big left over it is the paid line itself.
            let handForHandLine = 0;

            if (isSatellite) {
              // A satellite does not pay the generic percentage ladder stored
              // for display. Its bubble is the immutable award plan created
              // from the final funded pool: seat, noncash ticket, or cash
              // entitlements plus a distinct remainder recipient when one exists. Before entry
              // closes that plan quite correctly does not exist yet; the exact
              // DB-relative entry-close timer/wake owns the next admission, so
              // do not turn the whole open window into a polling loop.
              if (!this.prizePoolFinalized) break handForHandStage;

              this.noteEliminationSweepStep('db:fn_get_tournament_satellite_entitlement_depth');
              const { data: entitlementRaw, error: entitlementErr } = await supabase.rpc(
                'fn_get_tournament_satellite_entitlement_depth',
                { p_tournament_id: this.tournamentId }
              );
              if (sweepStopped()) return;
              const entitlement = (
                Array.isArray(entitlementRaw) ? entitlementRaw[0] : entitlementRaw
              ) as {
                ok?: boolean;
                is_satellite?: boolean;
                ready?: boolean;
                award_depth?: number | string;
                reason?: string;
              } | null;
              const awardDepth = Number(entitlement?.award_depth);
              if (
                entitlementErr ||
                entitlement?.ok !== true ||
                entitlement?.is_satellite !== true ||
                entitlement?.ready !== true ||
                !Number.isSafeInteger(awardDepth) ||
                awardDepth < 0
              ) {
                if (!this.satelliteEntitlementUnreadableReported) {
                  this.satelliteEntitlementUnreadableReported = true;
                  reportError(
                    new Error(
                      `[Tournament:${this.tournamentId.slice(0, 8)}] hand-for-hand: immutable satellite entitlement depth unavailable (${entitlementErr?.message ?? entitlement?.reason ?? 'unreadable result'}) - bubble state left unchanged`
                    ),
                    'Tournament.satellite_entitlement_depth_unavailable'
                  );
                }
                this.requestUrgentEliminationSweepAfter(
                  TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
                );
                return;
              }
              this.satelliteEntitlementUnreadableReported = false;
              // A finalized zero-pool/zero-seat satellite has no award
              // boundary. Zero is a complete plan, not a broken one. Clear a
              // stale pre-deploy H4H latch if this manager inherited one, and
              // never schedule error retries for an intentionally empty plan.
              if (awardDepth === 0) {
                if (this.handForHandActive) {
                  this.handForHandActive = false;
                  this.stopHandForHandSync();
                  if (!this.isOnBreak() && !this.successorDrainRequested) {
                    for (const engine of this.tableEngines.values()) engine.resumeDealing();
                  }
                  this.noteEliminationSweepStep('broadcast');
                  await this.broadcast('bubble_burst', {
                    playersRemaining: playingNow,
                    paidPositions: 0,
                    reason: 'satellite_has_no_awards',
                  });
                  if (sweepStopped()) return;
                }
                break handForHandStage;
              }
              /*
               * THE SATELLITE BUBBLE IS THE LAST SEAT (Dan 2026-12-08).
               *
               * Satellite 414b178c froze 19 seats at 25 and a 2-chip left over
               * for 20th. Hand-for-hand used the award depth (20, seats plus the
               * left-over place), so it started at 21 left and at 20 it
               * announced "Bubble Burst" and resumed open dealing: Dan, 20th,
               * was told he was in the money and was paid 2 chips. "We weren't
               * truly on the bubble." The bubble a satellite plays for is the
               * last seat, so hand-for-hand starts one off the seats; and once
               * the field is inside the seats nothing reopens the deal: the
               * satellite finish (checkSatelliteQualifierCompletion) awards every
               * seat and no hand is dealt after it (Dan: "there should be ZERO
               * HANDS DEALT AFTER").
               */
              /*
               * A BIG LEFT OVER IS PLAYED HAND FOR HAND TOO (Dan 2026-12-08).
               * The frozen plan rows give both lines (satelliteBubbleLines):
               * the seat line is the bubble, and a left over worth
               * SATELLITE_LEFT_OVER_HAND_FOR_HAND_SHARE of a ticket moves the
               * start of hand-for-hand one place out, so the left-over place
               * is decided hand for hand as well. Inside the left-over place
               * the deal stays synchronized: nothing bursts until the seats.
               */
              let bubble = this.satelliteBubble;
              if (bubble === null || bubble === undefined) {
                this.noteEliminationSweepStep('db:tournament_satellite_entitlements');
                const { data: planRows, error: seatErr } = await supabase
                  .from('tournament_satellite_entitlements')
                  .select('position, award_kind, ticket_value, remainder_value')
                  .eq('tournament_id', this.tournamentId);
                if (sweepStopped()) return;
                const lines = seatErr ? null : satelliteBubbleLines(planRows);
                if (!lines || lines.awardDepth !== awardDepth) {
                  if (!this.satelliteEntitlementUnreadableReported) {
                    this.satelliteEntitlementUnreadableReported = true;
                    reportError(
                      new Error(
                        `[Tournament:${this.tournamentId.slice(0, 8)}] hand-for-hand: satellite seat plan unavailable (${seatErr?.message ?? `plan rows ${Array.isArray(planRows) ? planRows.length : String(planRows)} unreadable against award depth ${awardDepth}`}) - bubble state left unchanged`
                      ),
                      'Tournament.satellite_seat_line_unavailable'
                    );
                  }
                  this.requestUrgentEliminationSweepAfter(
                    TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
                  );
                  return;
                }
                bubble = lines;
                this.satelliteBubble = bubble;
              }
              // No seat at all (a pool smaller than one ticket) pays one cash
              // place: its paid line is that place.
              payoutCount = bubble.paidLine;
              handForHandLine = bubble.handForHandLine;
            } else {
              // A bounty-only PKO (free entry, no guarantee, zero place pool)
              // pays nothing for finishing position, so it has no money bubble.
              // Its lifecycle ladder must never start hand-for-hand; clear any
              // latch an earlier manager left behind and keep tables dealing.
              // Same definition as pkoPaysNoFinishingPlaces (kept inline: this
              // stage is executed verbatim by BountyOnlyPkoHasNoBubble.test.ts).
              // NOT isBountyOnlyPkoRow, which also requires an open bounty pool
              // because the close at two has heads to pay: an event with no
              // bounty pool still has no money bubble. A
              // mystery bounty event is never bounty only: its chests pay in
              // the money, so its bubble keeps hand-for-hand.
              const pkoRow = this.tournamentCache as Record<string, unknown> | null;
              const pkoNum = (v: unknown) => {
                const x = Number(v);
                return Number.isFinite(x) ? x : 0;
              };
              const bountyOnlyPko =
                pkoRow?.is_pko === true &&
                pkoRow.is_mystery_bounty !== true &&
                pkoNum(pkoRow.buy_in_amount) <= 0 &&
                pkoNum(pkoRow.guaranteed_prize) <= 0 &&
                pkoNum(pkoRow.prize_pool) <= 0;
              if (this.prizePoolFinalized && bountyOnlyPko) {
                if (this.handForHandActive) {
                  this.handForHandActive = false;
                  this.stopHandForHandSync();
                  if (!this.isOnBreak() && !this.successorDrainRequested) {
                    for (const engine of this.tableEngines.values()) engine.resumeDealing();
                  }
                  this.noteEliminationSweepStep('broadcast');
                  await this.broadcast('bubble_burst', {
                    playersRemaining: playingNow,
                    paidPositions: 0,
                    reason: 'bounty_only_pko_pays_no_places',
                  });
                  if (sweepStopped()) return;
                }
                break handForHandStage;
              }
              // PAYOUT-INTEGRITY 2026-08-28: an unparseable column is UNKNOWN,
              // never the zero-place answer. Every ordinary MTT reader uses
              // the same strict parser, and final entry closure is the only
              // authority allowed to repair and persist its field-sized ladder.
              let paidPlaces = parsePayoutStructure(this.tournamentCache.payout_structure);
              if (this.tournamentCache.payout_structure != null && paidPlaces === null) {
                if (!this.payoutStructureUnreadableReported) {
                  this.payoutStructureUnreadableReported = true;
                  reportError(
                    new Error(
                      `[Tournament:${this.tournamentId.slice(0, 8)}] hand-for-hand: payout_structure is present but unusable - bubble state left unchanged`
                    ),
                    'Tournament.payout_structure_unusable'
                  );
                }
              }
              if (this.prizePoolFinalized && paidPlaces === null) {
                this.noteEliminationSweepStep('reconcileTournamentEntryWindow');
                const repaired = await this.reconcileTournamentEntryWindow(
                  'engine.payout_structure_repair'
                );
                if (sweepStopped()) return;
                if (!repaired) return;
                paidPlaces = parsePayoutStructure(this.tournamentCache.payout_structure);
                if (paidPlaces === null) {
                  reportError(
                    new Error(
                      `[Tournament:${this.tournamentId.slice(0, 8)}] atomic entry-close replay returned no usable payout structure`
                    ),
                    'Tournament.payout_structure_repair_unproven'
                  );
                  this.requestUrgentEliminationSweepAfter(
                    TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
                  );
                  return;
                }
              }
              payoutCount = deepestCanonicalPaidPlace(paidPlaces);
              handForHandLine = payoutCount;
            }

            // A satellite enters hand-for-hand anywhere between its protected
            // place and its seats: a hand that busts two players at once must
            // not skip the start, and inside a left-over place the deal stays
            // synchronized until the seats are reached.
            const entersHandForHand = isSatellite
              ? playingNow > payoutCount && playingNow <= handForHandLine + 1
              : playingNow === payoutCount + 1;
            if (payoutCount > 0 && entersHandForHand && !this.handForHandActive) {
              this.handForHandActive = true;
              if (!this.handForHandAnnounced) {
                this.handForHandAnnounced = true;
                console.log(
                  `[Tournament:${this.tournamentId.slice(0, 8)}] HAND-FOR-HAND - ${playingNow} players, paid through place ${handForHandLine}`
                );
                // A current break already parks these tables with its longer budget.
                if (!this.isOnBreak()) {
                  for (const engine of this.tableEngines.values()) {
                    engine.pauseAfterHand();
                  }
                }
                // Start hand-for-hand sync check
                this.startHandForHandSync();
                // Gameplay custody is synchronous; announcement transport cannot
                // leave fast tables dealing while the bubble waits for delivery.
                this.noteEliminationSweepStep('broadcast');
                await this.broadcast('hand_for_hand', {
                  active: true,
                  playersRemaining: playingNow,
                  paidPositions: handForHandLine,
                });
                if (sweepStopped()) return;
              }
            } else if (this.handForHandActive && playingNow <= payoutCount) {
              // Inside a satellite's seats there is no money to play into: the
              // satellite finish awards every seat. Keep the tables parked and
              // announce nothing; reopening the deal here is the hand dealt
              // after the seats that Dan ruled out (2026-12-08).
              if (isSatellite) break handForHandStage;
              // Bubble burst — resume normal play
              this.handForHandActive = false;
              this.stopHandForHandSync();
              console.log(
                `[Tournament:${this.tournamentId.slice(0, 8)}] BUBBLE BURST - ${playingNow} players ITM`
              );
              // The bubble does not own an overlapping mystery activation.
              // Keep every table parked until its chest inventory is sealed.
              if (
                !this.isOnBreak() &&
                !this.successorDrainRequested &&
                !this.mysteryActivationBoundaryPending
              ) {
                for (const engine of this.tableEngines.values()) {
                  engine.resumeDealing();
                }
              }
              this.noteEliminationSweepStep('broadcast');
              await this.broadcast('bubble_burst', { playersRemaining: playingNow });
              if (sweepStopped()) return;
            }
          }
        }
        if (completedStage(8)) return;
      }
      this.eliminationSweepCursor.reset();
      // A shared slot may admit peers before this cursor resumes. Both the
      // immediate and delayed bust wakes can then coalesce into that same
      // queued continuation, which skips the already completed bust stage.
      // Retain the known obligation until a fresh bust read proves it empty.
      if (!sweepStopped()) {
        // An immediate cursor continuation can consume the balance owner's
        // delayed wake. Keep its exact pending work owed after the full cycle,
        // just as unresolved busts remain owed until an authoritative read.
        if (this.consolidationDeclared)
          this.requestUrgentEliminationSweepAfter(TournamentManagerBase.BALANCE_REDRIVE_MS);
        else if (this.unresolvedBustsInSweepCycle)
          this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
      }
      completedWholeSweep = true;
    } catch (err) {
      /* A BREAK RETIREMENT THAT RAN OUT OF SWEEP BUDGET HAS YIELDED, NOT FAILED
         (2026-10-11). The retirement custody's `current()` includes
         eliminationMutationAllowed(), so when a slow RPC spends the sweep's
         work budget mid-retirement, assertCurrent throws
         retirement_custody_stale (or admission_revision_stale). The custody
         keeps its reservation for this generation to replay, and the finally
         block below requeues the sweep because the budget expired: that is
         the designed yield, and it was reported as
         Tournament.elimination_check_error (18:00:43 UTC on 2026-10-11, the
         first sweep after the thaw). Only that case is quiet here: any other
         failure, such as the 56 fn_f06_discover_breaks timeouts of the
         18:15-18:53 database slowdown, and a stale custody while the budget
         still had time (a lost lease, a replaced lifecycle), is still
         reported. */
      if (isBudgetYieldedRetirement(err, this.running && this.eliminationWorkBudgetExpired())) {
        console.log(
          `[Tournament:${this.tournamentId.slice(0, 8)}] break retirement yielded at the end of the sweep budget (${(err as Error).message}); the custody reservation is kept and the next sweep replays it`
        );
      } else {
        reportError(err, 'Tournament.elimination_check_error');
      }
      // A detached/event wake is consumable: once this invocation throws,
      // the causal work is still unresolved. Re-drive only this manager after
      // a short bounded delay. Healthy tournaments do not poll; a known failed
      // attempt retains responsibility until a clean pass proves completion.
      if (!sweepStopped()) {
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
      }
    } finally {
      // Helpers may yield inside a stage after a slow RPC consumes the work
      // budget. They have not reached completedStage(), so the cursor and its
      // causal wake still belong to this manager. Preserve that continuation
      // without rearming a stopped or replaced lifecycle.
      if (
        !completedWholeSweep &&
        !budgetRequeued &&
        !sweepStopped() &&
        this.eliminationWorkBudgetExpired()
      ) {
        this.requestEliminationSweep();
      }
      if (completedWholeSweep && this.running && !signal.aborted) {
        try {
          await acknowledgeCapturedWakes();
        } catch (ackErr) {
          // The row remains pending; never let an acknowledgement failure
          // strand the scheduler lock or turn an executed action into loss.
          reportError(ackErr, 'Tournament.manager_wake_ack_threw');
        }
      }
      if (this.eliminationSweepSignal === signal) this.eliminationSweepSignal = null;
      this.bustObservationInFlight = null;
      this.eliminationSweepDeadlineAt = 0;
      this.isProcessingEliminations = false;
      this.eliminationSweepStartedAt = 0;
      this.closeEliminationSweepStep();
      this.eliminationSweepStep = null;
      eliminationSweepsInflight.dec();
      eliminationSweepMs.observe(Date.now() - sweepStartedAt);
      // Multi-day: busts in the day's final hands are recorded before the
      // bag. A finished sweep is the edge the stage-end barrier waits for.
      if (completedWholeSweep && this.stageEndPause && this.running && !signal.aborted) {
        this.advanceStageEndBarrier();
      }
      // A source that parked while this sweep held the manager is moved now.
      this.onEliminationSweepSettled();
    }
  }

  /**
   * Give busted HORSES their configured recovery, subject to the event and
   * deterministic horse policy.
   *
   * Every eligibility rule (the configured product, its level window,
   * database cap, stack state and funding) is enforced inside
   * process_tournament_rebuy, which also does the chip debit, the prize-pool
   * increment and the single rake booking in one transaction. So this asks
   * and lets the database say no -- the refusals ('Rebuy limit reached',
   * 'Insufficient club chips', 'Rebuy period has closed') are all NORMAL and
   * are counted, not reported as errors.
   *
   * Horses only. A real player's rebuy is their own decision and is taken
   * through the client.
   *
   * Bounded by construction: the database event cap/window plus the Free Buy
   * horse's deterministic 0-5 allowance, so this cannot loop indefinitely.
   */
  /**
   * A POLICY THE ENGINE CANNOT READ SAYS SO, ONCE (2026-09-27).
   *
   * An errored window read keeps the purchase path, by design: the door
   * re-checks everything under its own lock, so asking it is never wrong,
   * only slow. What was wrong is that it said nothing. From 20:56 to 22:15 UTC
   * on 2026-09-27 every read answered 42501 (the function had never been
   * granted to service_role), every closed-window Free Buy sweep went back to
   * asking the door horse by horse, and the only sign was three fields
   * draining to one player per table. Name the refusal the first time this
   * manager sees each code (CLAUDE.md 10.86 rule 1); count nothing, change
   * nothing else.
   */
  private rebuyWindowUnreadableCodes?: Set<string>;

  private noteRebuyWindowUnreadable(error: { code?: unknown; message?: unknown }): void {
    const code = typeof error?.code === 'string' && error.code ? error.code : 'no_sqlstate';
    const seen = (this.rebuyWindowUnreadableCodes ??= new Set<string>());
    if (seen.has(code)) return;
    seen.add(code);
    const message = typeof error?.message === 'string' ? error.message.slice(0, 200) : '';
    reportError(
      new Error(
        `[Tournament:${this.tournamentId.slice(0, 8)}] the rebuy-window policy could not be read (${code}${message ? `: ${message}` : ''}); this batch keeps the purchase door`
      ),
      'Tournament.rebuy_window_unreadable',
      { tournamentId: this.tournamentId, code }
    );
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  A HORSE ANSWERS ITS REBUY OFFER LIKE A CLICK (2026-10-24)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * Dan, 2026-10-24: a 276-entry PKO showed 9 rebuys - "THIS LOOKS FAKE". With
   * the place collision fixed and the share at 75%, a 149-player freeroll the
   * same morning still showed 85 horses choosing to rebuy and 19 getting in.
   *
   * The offer is a database deadline written with the bust (30 seconds). A
   * human's answer is a click that goes straight to process_tournament_rebuy.
   * A horse's answer was only ever given inside the elimination sweep, and
   * every tournament's sweep shares one process-wide scheduler (four slots,
   * ~300 managers registered at peak, a five-second work budget per pass, and
   * an event loop measured at p50 204 ms / p99 448 ms that day). So on a busy
   * engine the horse's "click" arrived after its offer had expired: 160
   * "Rebuy or re-entry decision window has closed" refusals in six hours, and
   * busts in that freeroll waited 150-230 s for their pass. That is the same
   * offer with a different answer window, which CLAUDE.md 10.5 forbids.
   *
   * So a hand that leaves a zero stack now also wakes this input device, which
   * answers every open horse offer of this event directly, outside the
   * scheduler and its budget: one read of the open offers, then the same
   * tryTournamentRebuys the sweep uses (same window policy, same draw, same
   * free-buy allowance, same atomic purchase door). It answers only to manager
   * stop and the maintenance freeze, as a click does. The sweep's own call
   * stays as it was; the purchase receipt is keyed by the knockout generation,
   * so whichever arrives second replays the first. An offer whose bust row has
   * not landed yet, or whose purchase hit a transient error, is asked again
   * every two seconds until its own deadline - never after it.
   *
   * A HORSE TAKES A HUMAN MOMENT TO REBUY (2026-10-24). "Immediately" was its
   * own tell: horses were back in at p50 2.3 s, while every human rebuy ever
   * recorded inside the window took 9-15 s. A willing horse's answer is now
   * due a deterministic think time after its bust (horseTournamentRebuyTiming:
   * 3.5-16 s, never later than 8 s before its deadline). Until then it is not
   * answered and keeps its grace like an undecided human; the device is woken
   * exactly at the earliest due moment instead of polling, and a wait for a
   * due moment does not spend one of the sixteen retry passes.
   */
  private horseRebuyInputInFlight = false;
  protected override tournamentAbortBusinessTailsDrained(): boolean {
    if (!super.tournamentAbortBusinessTailsDrained() || this.horseRebuyInputInFlight) return false;
    if (this.horseRebuyPending !== undefined && this.horseRebuyPending.size !== 0) return false;
    for (const queue of this.bountyRevealQueues.values())
      if (queue.active !== null || queue.waiting.length !== 0 || queue.coalesceTimer !== null)
        return false;
    return true;
  }
  /** Retain physical purchases until their responses settle; never cancel an unknown money outcome. */
  private horseRebuyPending?: Map<string, Promise<void>>;
  private horseRebuyDiagnosticSeen?: Set<string>;
  private horseRebuyInputAgain = false;
  private horseRebuyInputTimer: ReturnType<typeof setTimeout> | null = null;
  private horseRebuyInputTimerAtMs = Number.POSITIVE_INFINITY;
  /** The earliest due moment a pass of the device saw deferred, epoch ms. */
  private horseRebuyInputNextDueAtMs: number | null = null;
  static readonly HORSE_REBUY_INPUT_RETRY_MS = 2_000;
  static readonly HORSE_REBUY_INPUT_MAX_PASSES = 16;
  static readonly HORSE_REBUY_INPUT_CONCURRENCY = 4;
  /** In-place retries of a purchase refused 55P03 TOURNAMENT_PURCHASE_PLAYER_BUSY. */
  static readonly HORSE_REBUY_BUSY_RETRIES = 3;

  protected override horseRebuyOfferMayHaveOpened(): void {
    this.answerHorseRebuyOffersNow(0);
  }

  /**
   * Wake the input device at `atMs` (epoch ms). An earlier wake already armed
   * is kept: every pass re-reads all open offers and re-arms for the earliest
   * moment still pending, so a later one is never lost.
   */
  private armHorseRebuyInput(atMs: number, pass: number): void {
    if (!this.running || !Number.isFinite(atMs)) return;
    if (this.horseRebuyInputTimer) {
      if (this.horseRebuyInputTimerAtMs <= atMs) return;
      clearTimeout(this.horseRebuyInputTimer);
    }
    this.horseRebuyInputTimerAtMs = atMs;
    this.horseRebuyInputTimer = setTimeout(
      () => {
        this.horseRebuyInputTimer = null;
        this.horseRebuyInputTimerAtMs = Number.POSITIVE_INFINITY;
        this.answerHorseRebuyOffersNow(pass);
      },
      Math.max(0, atMs - Date.now())
    );
    this.horseRebuyInputTimer.unref?.();
  }

  private answerHorseRebuyOffersNow(pass: number): void {
    if (!this.running) return;
    if (this.horseRebuyInputInFlight) {
      this.horseRebuyInputAgain = true;
      return;
    }
    this.horseRebuyInputInFlight = true;
    void (async () => {
      let retryPass: number | null = null;
      let current = pass;
      let nextDueAtMs: number | null = null;
      try {
        do {
          this.horseRebuyInputAgain = false;
          const unanswered = await this.answerOpenHorseRebuyOffers(false);
          nextDueAtMs = this.horseRebuyInputNextDueAtMs;
          if (this.horseRebuyInputAgain) current = 0;
          else if (
            unanswered &&
            current + 1 < TournamentManagerEliminations.HORSE_REBUY_INPUT_MAX_PASSES
          )
            retryPass = current + 1;
        } while (this.horseRebuyInputAgain && this.running);
      } catch (error) {
        reportError(error, 'Tournament.horse_rebuy_input_failed', {
          tournamentId: this.tournamentId,
        });
        if (pass + 1 < TournamentManagerEliminations.HORSE_REBUY_INPUT_MAX_PASSES)
          retryPass = pass + 1;
      } finally {
        this.horseRebuyInputInFlight = false;
      }
      if (!this.running) return;
      // A failed answer is asked again in two seconds; a willing horse whose
      // think time has not passed is asked exactly when it is due, and that
      // wait does not spend a retry pass. The earlier of the two wins; the
      // pass it runs re-arms for whatever is still pending.
      if (retryPass !== null) {
        this.armHorseRebuyInput(
          Date.now() + TournamentManagerEliminations.HORSE_REBUY_INPUT_RETRY_MS,
          retryPass
        );
      }
      if (nextDueAtMs !== null) this.armHorseRebuyInput(nextDueAtMs, current);
    })();
  }

  /**
   * One pass of the horse input device. Returns true while a horse that chose
   * to rebuy, and whose answer is due, still holds an open, unanswered offer
   * (worth asking again). A horse that is not due yet is not "unanswered": its
   * due moment is left in horseRebuyInputNextDueAtMs for the device to wake at.
   */
  private async answerOpenHorseRebuyOffers(waitForPurchases = true): Promise<boolean> {
    this.horseRebuyInputNextDueAtMs = null;
    if (!this.running || isMaintenanceFrozen()) return false;
    const t = this.tournamentCache as { is_rebuy?: boolean; is_reentry?: boolean } | undefined;
    if (!t?.is_rebuy && !t?.is_reentry) return false;
    const nowIso = new Date().toISOString();
    const mayAnswer = () => this.running && !isMaintenanceFrozen();
    // An unanswered prefix (including human offers) must not hide a later
    // horse's input. Read the complete open board before making decisions.
    const offerRead = await fetchAllRows<{
      id: string;
      eliminated_user_id: string;
      hand_number: unknown;
      created_at?: unknown;
      rebuy_prompt_until?: unknown;
    }>(
      (cursor, pageSize) => {
        let query = supabase
          .from('tournament_knockout_candidates')
          .select('id, eliminated_user_id, hand_number, created_at, rebuy_prompt_until')
          .eq('tournament_id', this.tournamentId)
          .eq('state', 'pending')
          .gt('rebuy_prompt_until', nowIso)
          .order('id', { ascending: true })
          .limit(pageSize);
        if (cursor) query = query.gt('id', cursor);
        return query;
      },
      { label: 'Tournament.horseRebuyOffers', pageAttempts: 1, shouldContinue: mayAnswer }
    );
    if (!mayAnswer()) return false;
    if (!offerRead.complete) return true;
    const offers = offerRead.rows.sort((a, b) => Number(a.hand_number) - Number(b.hand_number));
    if (offers.length === 0) return false;

    const handNumbers = new Map<string, number>();
    const timings = new Map<string, HorseRebuyOfferTiming>();
    for (const offer of offers as {
      eliminated_user_id: string;
      hand_number: unknown;
      created_at?: unknown;
      rebuy_prompt_until?: unknown;
    }[]) {
      const timing = horseRebuyOfferTimingOf(offer);
      if (!timing) continue;
      const prior = handNumbers.get(offer.eliminated_user_id);
      if (prior === undefined || timing.handNumber > prior) {
        handNumbers.set(offer.eliminated_user_id, timing.handNumber);
        timings.set(offer.eliminated_user_id, timing);
      }
    }
    const userIds = [...handNumbers.keys()];
    if (userIds.length === 0) return false;

    let stillOpen = false;
    let nextDueAtMs: number | null = null;
    for (let i = 0; i < userIds.length; i += TournamentManagerBase.SWEEP_MUTATION_BATCH_SIZE) {
      if (!mayAnswer()) return false;
      const batch = userIds.slice(i, i + TournamentManagerBase.SWEEP_MUTATION_BATCH_SIZE);
      const { answered, horses, deferredUntil, identificationUnproven } =
        await this.tryTournamentRebuys(batch, handNumbers, timings, mayAnswer, waitForPurchases);
      if (identificationUnproven) stillOpen = true;
      for (const due of deferredUntil.values()) {
        if (nextDueAtMs === null || due < nextDueAtMs) nextDueAtMs = due;
      }
      // A human's click is their own; only a horse that chose to rebuy, is
      // due, and was not answered yet is worth asking again.
      // Midway Free Buys draw at 90% (2026-11-04); every other event at 70%.
      const rebuyShare = horseTournamentRebuyShareFor(this.tournamentCache);
      for (const userId of batch) {
        if (!horses.has(userId) || answered.has(userId) || deferredUntil.has(userId)) continue;
        const hand = handNumbers.get(userId);
        if (horseChoosesTournamentRebuy(this.tournamentId, userId, hand, rebuyShare)) {
          stillOpen = true;
        }
      }
    }
    this.horseRebuyInputNextDueAtMs = nextDueAtMs;
    return stillOpen;
  }

  /** Persist a final no through the ordinary locked decline door before
   *  another player's purchase can hold the batch. A lost/refused response
   *  leaves the original expiry in charge; this never purchases or retries. */
  private async declineHorseRebuyOffer(userId: string, mayMutate: () => boolean): Promise<void> {
    if (!mayMutate() || isMaintenanceFrozen()) return;
    try {
      const { data, error } = await supabase.rpc('fn_decline_tournament_rebuy', {
        p_tournament_id: this.tournamentId,
        p_user_id: userId,
      });
      if (error || (data as { ok?: boolean } | null)?.ok !== true) {
        reportWarning('horse rebuy decline was not persisted', 'Tournament.horse_rebuy_decline', {
          tournamentId: this.tournamentId,
          userId,
          reason: error?.message ?? 'database refused the decision',
        });
      }
    } catch (err) {
      reportError(err, 'Tournament.horse_rebuy_decline_threw');
    }
  }

  private async tryTournamentRebuys(
    bustedUserIds: string[],
    bustHandNumbers: ReadonlyMap<string, number>,
    // The bust moment and offer deadline of each player's bound generation
    // (horseTournamentRebuyTiming.ts). A horse that chooses to rebuy is not
    // answered before its human think time has passed; without its timing it
    // is not answered at all this pass.
    offerTimings: ReadonlyMap<string, HorseRebuyOfferTiming>,
    // The sweep passes its own work-budget fence. The horse input device
    // (answerHorseRebuyOffersNow) is not a sweep and answers to manager stop
    // and the maintenance freeze only, exactly as a human's click does.
    mayMutate: () => boolean = () => this.eliminationMutationAllowed(),
    waitForPurchases = true
  ): Promise<{
    rebought: Set<string>;
    answered: Set<string>;
    horses: Set<string>;
    deferredUntil: Map<string, number>;
    identificationUnproven?: boolean;
  }> {
    const rebought = new Set<string>();
    /** Horses that chose to rebuy but whose answer is not due yet, with the
     *  epoch ms it is due. NOT answered: they keep the decision grace exactly
     *  like an undecided human, and the caller wakes the input device then. */
    const deferredUntil = new Map<string, number>();
    /** Players whose rebuy decision is FINAL this pass: horses that were asked
     *  (the RPC either granted or refused). Everyone else — humans, and any
     *  horse the profile read could not identify — still holds an open
     *  decision window and gets the elimination grace below instead. */
    const answered = new Set<string>();
    /** The ids in this batch the profile read identified as horses. */
    const horses = new Set<string>();
    // The database maintenance trigger intentionally exempts service_role.
    // This manager uses that role, so the application boundary must freeze
    // before even identifying horses to charge. The durable decision deadline
    // is database-owned, so maintenance never advances or reconstructs it in
    // process memory; thaw emits the causal sweep that re-reads the same offer.
    if (isMaintenanceFrozen()) {
      return { rebought, answered, horses, deferredUntil };
    }
    const t = this.tournamentCache as
      | {
          is_rebuy?: boolean;
          is_reentry?: boolean;
          free_buy?: boolean;
          rebuy_levels?: number | null;
          late_reg_levels?: number | null;
        }
      | undefined;
    if ((!t?.is_rebuy && !t?.is_reentry) || bustedUserIds.length === 0) {
      return { rebought, answered, horses, deferredUntil };
    }
    // The horse input device follows the event's executable recovery product.
    // Prefer a rebuy when both legacy flags are present; a re-entry-only event
    // must not silently eliminate every horse while humans retain the option.
    const recoveryType = t.is_rebuy ? 'rebuy' : 'reentry';
    if (!mayMutate()) return { rebought, answered, horses, deferredUntil };
    const batch = bustedUserIds.slice(0, TournamentManagerBase.SWEEP_MUTATION_BATCH_SIZE);
    if (bustedUserIds.length > batch.length) this.requestEliminationSweep();

    try {
      // Ask the same policy the purchase door uses, once for this input batch.
      // A finalized/closed event cannot accept a new purchase. Repeatedly
      // asking its money door for every horse acquires the settlement lane
      // and burns the bust budget before ordinary eliminations can run.
      // This is not an elimination decision or a replacement receipt: the
      // caller still reads durable prompts and the atomic elimination door.
      let closedWindow = false;
      try {
        const { data: window, error: windowError } = await supabase.rpc(
          'fn_ca_tournament_rebuy_window',
          { p_tournament_id: this.tournamentId }
        );
        closedWindow =
          !windowError &&
          window?.open === false &&
          ['tournament_not_rebuyable', 'rebuy_window_closed'].includes(window.reason);
        if (windowError) this.noteRebuyWindowUnreadable(windowError);
      } catch (error) {
        reportError(error, 'Tournament.rebuy_window_read_failed');
      }
      if (!mayMutate()) return { rebought, answered, horses, deferredUntil };
      if (closedWindow) return { rebought, answered, horses, deferredUntil };
      // Open, malformed or unreadable policy retains the original purchase
      // authority, including its exact receipt replay and fresh locked checks.
      let horseRows: Array<{ id: string }>;
      try {
        const { data, error } = await supabase
          .from('profiles')
          .select('id')
          .in('id', batch)
          .eq('is_horse', true);
        if (!mayMutate()) return { rebought, answered, horses, deferredUntil };
        if (error || !Array.isArray(data)) throw error ?? new Error('Horse profiles unreadable');
        horseRows = data;
      } catch (error) {
        reportError(error, 'Tournament.rebuy_profile_identification_unproven', {
          tournamentId: this.tournamentId,
        });
        // Unknown identity is not an empty human-only batch. Preserve the
        // original input device's bounded continuation; never infer a choice,
        // purchase, or decline while the profile read is unavailable.
        return { rebought, answered, horses, deferredUntil, identificationUnproven: true };
      }
      if (horseRows.length === 0) return { rebought, answered, horses, deferredUntil };
      for (const horse of horseRows) horses.add(String(horse.id));

      const declined = new Map<string, number>();
      let freeBuyReloads: Map<string, number> | null = null;
      if (t.free_buy === true) {
        const horseIds = horseRows.map((horse) => String(horse.id));
        const { data: reloadRows, error: reloadErr } = await supabase
          .from('tournament_players')
          .select('user_id, rebuys')
          .eq('tournament_id', this.tournamentId)
          .in('user_id', horseIds);
        if (!mayMutate()) return { rebought, answered, horses, deferredUntil };
        if (reloadErr || !Array.isArray(reloadRows)) {
          // Unknown allowance state is not a decline. Preserve the decision
          // window and retry rather than either charging or eliminating.
          this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
          return { rebought, answered, horses, deferredUntil };
        }
        freeBuyReloads = new Map(
          reloadRows.map((row) => [
            String(row.user_id),
            Math.max(0, Math.floor(Number(row.rebuys) || 0)),
          ])
        );
      }
      // Each horse supplies an independent input. A delayed transport response
      // must not spend a different player's decision window. Bound in-flight
      // requests; the unchanged database transaction serializes money/seat locks.
      let nextHorse = 0;
      const answer = async (h: { id: string }): Promise<void> => {
        if (!mayMutate()) return;
        const bustHandNumber = bustHandNumbers.get(h.id);
        if (!Number.isSafeInteger(bustHandNumber) || Number(bustHandNumber) <= 0) {
          // Unknown identity is not a decline or permission to charge. Keep
          // the normal durable decision grace until the bust can be read.
          this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
          return;
        }
        // Midway Free Buys draw at 90% (2026-11-04); every other event at 70%.
        const choiceShare = horseTournamentRebuyShareFor(t);
        const choice = horseChoosesTournamentRebuy(
          this.tournamentId,
          h.id,
          bustHandNumber,
          choiceShare
        );
        const timing = offerTimings.get(h.id);
        let dueAtMs: number | null = null;
        const diagnosticSeen = (this.horseRebuyDiagnosticSeen ??= new Set());
        const diagnostic = (
          phase: Parameters<typeof reportHorseRebuyDecision>[0]['phase'],
          error?: unknown,
          startedAtMs?: number
        ) => {
          if (!shouldEmitHorseRebuyDiagnostic(diagnosticSeen, h.id, bustHandNumber, phase)) return;
          reportHorseRebuyDecision({
            tournamentId: this.tournamentId,
            userId: h.id,
            handNumber: Number(bustHandNumber),
            choice,
            choiceShare,
            phase,
            bustAtMs: timing?.bustAtMs ?? null,
            promptUntilMs: timing?.promptUntilMs ?? null,
            startedAtMs,
            dueAtMs,
            error,
          });
        };
        diagnostic('choice');
        if (!choice) {
          await this.declineHorseRebuyOffer(h.id, mayMutate);
          answered.add(h.id);
          return;
        }
        if (freeBuyReloads) {
          const used = freeBuyReloads.get(h.id);
          if (used === undefined) {
            this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
            return;
          }
          // Midway Free Buys (2026-11-04): the 90% per-bust draw above is the
          // whole decision; the hashed 0..5 allowance would silently cut it
          // (an allowance-0 horse would never rebuy). Keep only the 5 upper
          // bound there when the event sets no max_rebuys, to bound drain.
          if (used >= horseRebuyAllowance(h.id, this.tournamentId, t)) {
            await this.declineHorseRebuyOffer(h.id, mayMutate);
            answered.add(h.id);
            return;
          }
        }
        // A HORSE TAKES A HUMAN MOMENT TO REBUY (2026-10-24, CLAUDE.md 10.5).
        // Never before bust + its deterministic think time, never past the
        // window's safety margin. Both answering paths pass through here.
        dueAtMs =
          timing && timing.handNumber === Number(bustHandNumber)
            ? horseRebuyAnswerDueAtMs(
                this.tournamentId,
                h.id,
                Number(bustHandNumber),
                timing.bustAtMs,
                timing.promptUntilMs
              )
            : null;
        if (dueAtMs === null) {
          // The bust moment is unknown, so "due" is unknown: keep the grace
          // and read the generation again rather than answer early.
          this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
          return;
        }
        if (Date.now() < dueAtMs) {
          diagnostic('deferred');
          deferredUntil.set(h.id, dueAtMs);
          return;
        }
        if (
          timing?.promptUntilMs !== null &&
          timing?.promptUntilMs !== undefined &&
          Date.now() >= timing.promptUntilMs
        ) {
          diagnostic('expired');
          return;
        }
        const pending = (this.horseRebuyPending ??= new Map());
        const key = JSON.stringify([h.id, bustHandNumber]);
        const prior = pending.get(key);
        if (prior) {
          diagnostic('purchase_pending');
          if (waitForPurchases) await prior;
          return;
        }
        if (pending.size >= TournamentManagerEliminations.HORSE_REBUY_INPUT_CONCURRENCY) {
          diagnostic('capacity_deferred');
          return;
        }
        let startedAtMs: number | undefined;
        let purchase!: Promise<void>;
        purchase = this.trackLifecycleJob(
          Promise.resolve().then(async () => {
            try {
              // State can change between reservation and this queued callback.
              // service_role is not protected by the ordinary database freeze trigger.
              if (!mayMutate() || isMaintenanceFrozen()) return;
              if (
                timing?.promptUntilMs !== null &&
                timing?.promptUntilMs !== undefined &&
                Date.now() >= timing.promptUntilMs
              ) {
                diagnostic('expired');
                return;
              }
              startedAtMs = Date.now();
              diagnostic('purchase_started', undefined, startedAtMs);
              const request = {
                p_tournament_id: this.tournamentId,
                p_user_id: h.id,
                p_rebuy_type: recoveryType,
                // null: let the server price it. Passing a client-side quote here
                // would only risk a spurious 'Price mismatch'.
                p_cost: null,
                p_chips: null,
                p_current_level: this.currentLevel,
              };
              let { data, error } = await supabase.rpc('process_tournament_rebuy', request);
              // 20261119013430: a purchase whose bounty settle waited over its
              // 500 ms lock bound (or whose player keys were busy) is refused
              // with 55P03 TOURNAMENT_PURCHASE_PLAYER_BUSY before anything is
              // written. It is the same idempotent request, so it is sent again
              // in place, bounded, and only while the freeze gate, the
              // mutation gate and the decision window still allow a purchase.
              if (isTournamentPurchasePlayerBusy(error)) {
                ({ data, error } = await resendBusyTournamentPurchase(
                  { data, error },
                  () => supabase.rpc('process_tournament_rebuy', request),
                  () =>
                    mayMutate() &&
                    !isMaintenanceFrozen() &&
                    !(
                      timing?.promptUntilMs !== null &&
                      timing?.promptUntilMs !== undefined &&
                      Date.now() >= timing.promptUntilMs
                    ),
                  TournamentManagerEliminations.HORSE_REBUY_BUSY_RETRIES
                ));
              }
              diagnostic(
                error || (data as { success?: boolean } | null)?.success !== true
                  ? 'purchase_unproven'
                  : 'purchased',
                error,
                startedAtMs
              );
              if (!mayMutate()) return;
              if (error || (data as { success?: boolean } | null)?.success !== true) {
                const message = error?.message ?? 'purchase response unproven';
                declined.set(message, (declined.get(message) || 0) + 1);
                // A refusal the same request cannot pass (23514, rolled back,
                // nothing bought) is the horse's final no, persisted through the
                // ordinary decline door, exactly as a human who reads the
                // refusal and does not click again (2026-11-26).
                if (isFinalTournamentPurchaseRefusal(error)) {
                  await this.declineHorseRebuyOffer(h.id, mayMutate);
                  answered.add(h.id);
                  return;
                }
                // A transport error can follow a committed purchase. Keep the
                // decision grace open and re-read chips next pass; never eliminate
                // this horse from a stale pre-rebuy snapshot.
                this.requestUrgentEliminationSweepAfter(
                  TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
                );
                return;
              }
              answered.add(h.id);
              rebought.add(h.id);
            } catch (error) {
              diagnostic('purchase_unproven', error, startedAtMs);
              this.requestUrgentEliminationSweepAfter(
                TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
              );
            } finally {
              if (pending.get(key) === purchase) pending.delete(key);
            }
          })
        );
        pending.set(key, purchase);
        // The direct input must return to arm other horses' due moments even
        // while this response is slow. Existing bounded passes re-read the
        // authoritative offer/receipt; the sweep may still await the response.
        if (waitForPurchases) await purchase;
      };
      const worker = async (): Promise<void> => {
        while (nextHorse < horseRows.length) {
          const horse = horseRows[nextHorse++];
          await answer(horse);
        }
      };
      await Promise.all(
        Array.from(
          {
            length: Math.min(
              TournamentManagerEliminations.HORSE_REBUY_INPUT_CONCURRENCY,
              horseRows.length
            ),
          },
          () => worker()
        )
      );

      if (rebought.size > 0) {
        console.log(
          `[Tournament:${this.tournamentId.slice(0, 8)}] ${rebought.size} rebuy(s) taken at level ${this.currentLevel}`
        );
      }
      if (declined.size > 0) {
        console.log(
          `[Tournament:${this.tournamentId.slice(0, 8)}] rebuys declined - ` +
            [...declined.entries()].map(([m, n]) => `${m} x${n}`).join(', ')
        );
      }
    } catch (err) {
      reportError(err, 'Tournament.tournament_rebuy_threw');
    }
    return { rebought, answered, horses, deferredUntil };
  }

  /**
   * Load the one hand that is allowed to authorize a bounty elimination.
   *
   * The accepted-hand transaction freezes a `tournament_knockout_candidates`
   * row before it writes the matching `hand_atomic_commits` receipt. A seat is
   * operational state: the physical row may already be closed, moved or reused
   * by a rebuy. It may veto a stale candidate, but it must never choose the
   * table, generation or hand that receives money.
   *
   * Query every candidate state, newest hand first, and THEN require `pending`.
   * Filtering to pending in SQL would let an older unresolved bust leap over a
   * newer rebought/eliminated generation. The exact atomic receipt and history
   * row independently prove the candidate's table, hand id, hand number, zero
   * stack and pot claimant before the bounty RPC can mutate anything.
   */
  protected async loadPersistedBountyEvidence(
    userId: string
  ): Promise<CandidateBackedKnockoutEvidence | null> {
    const defer = (reason: string, cause?: unknown): null => {
      if (!this.bountyEvidenceDeferred.has(userId)) {
        this.bountyEvidenceDeferred.add(userId);
        const detail =
          cause && typeof cause === 'object' && 'message' in cause
            ? String((cause as { message?: unknown }).message ?? cause)
            : cause
              ? String(cause)
              : reason;
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] bounty elimination for ${userId.slice(0, 8)} deferred before status mutation: ${reason} (${detail})`
          ),
          'Tournament.bounty_attribution_deferred'
        );
      }
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
      return null;
    };

    try {
      /* TWO TRIPS FOR FOUR READS (2026-11-14, incident b6d94533). A PKO bust
         is recorded one at a time, in hand order, and every round trip in
         this method is paid once per bust in series: on the Midnight Free
         Buy PKO (496 entries) eliminatePlayer held 886 ms of every second of
         the sweep lane at a 3.9 s mean, about 13.5 busts a minute, while 20-34
         a minute arrived and 110 waited a median 440 s. Database execution
         was a small part of it (the claim 127 ms, the collect 200 ms mean);
         the rest was sequential trips. The live-seat veto needs only the user
         id, so it travels with the candidate read; the atomic receipt and the
         hand both need only the candidate's identity, so they travel
         together. Every check below runs in the same order on the same rows,
         nothing is written, and the knockout door still re-proves the
         candidate, receipt and seat under its own lock. */
      const [candidateRead, liveSeatRead] = await Promise.all([
        supabase
          .from('tournament_knockout_candidates')
          .select(
            'id,table_id,seat_id,seat_joined_at,hand_id,hand_number,stack_before,stack_after,state'
          )
          .eq('tournament_id', this.tournamentId)
          .eq('eliminated_user_id', userId)
          .order('hand_number', { ascending: false })
          .order('id', { ascending: false })
          .limit(1)
          .maybeSingle(),
        supabase
          .from('table_seats')
          .select(
            'id,table_id,joined_at,stack,tables!table_seats_table_id_fkey!inner(tournament_id)'
          )
          .eq('user_id', userId)
          .eq('tables.tournament_id', this.tournamentId)
          .is('left_at', null)
          .limit(2),
      ]);
      const { data: candidateRow, error: candidateErr } = candidateRead;
      if (candidateErr) return defer('latest knockout candidate is unreadable', candidateErr);

      const candidate = candidateRow as {
        id?: unknown;
        table_id?: unknown;
        seat_id?: unknown;
        seat_joined_at?: unknown;
        hand_id?: unknown;
        hand_number?: unknown;
        stack_before?: unknown;
        stack_after?: unknown;
        state?: unknown;
      } | null;
      const candidateId = String(candidate?.id ?? '').trim();
      const tableId = String(candidate?.table_id ?? '').trim();
      const seatId = String(candidate?.seat_id ?? '').trim();
      const seatJoinedAt = String(candidate?.seat_joined_at ?? '').trim();
      const handId = String(candidate?.hand_id ?? '').trim();
      const handNumber = Number(candidate?.hand_number);
      const stackBefore = Number(candidate?.stack_before);
      const stackAfter = Number(candidate?.stack_after);
      if (
        !candidateId ||
        !tableId ||
        !seatId ||
        !seatJoinedAt ||
        !handId ||
        !Number.isSafeInteger(handNumber) ||
        !Number.isFinite(stackBefore) ||
        stackBefore <= 0 ||
        !Number.isFinite(stackAfter) ||
        stackAfter !== 0 ||
        !Number.isFinite(Date.parse(seatJoinedAt))
      ) {
        return defer('latest knockout candidate has an invalid immutable identity');
      }
      if (candidate?.state !== 'pending') {
        return defer(`latest knockout candidate is ${String(candidate?.state ?? 'invalid')}`);
      }

      // A live seat is never positive authorization. The accepted hand closes
      // the zero-stack seat, so no row is normal. One exact zero-stack legacy
      // row is tolerated until the RPC closes it; every other live shape proves
      // the candidate is stale or the player has already entered a new generation.
      const { data: liveSeatRows, error: liveSeatErr } = liveSeatRead;
      if (liveSeatErr) return defer('live-seat safety veto is unreadable', liveSeatErr);
      const liveSeats = (liveSeatRows ?? []) as Array<{
        id?: unknown;
        table_id?: unknown;
        joined_at?: unknown;
        stack?: unknown;
      }>;
      if (liveSeats.length > 1) return defer('multiple live tournament seats veto the candidate');
      if (liveSeats.length === 1) {
        const live = liveSeats[0];
        if (
          String(live.id ?? '') !== seatId ||
          String(live.table_id ?? '') !== tableId ||
          Date.parse(String(live.joined_at ?? '')) !== Date.parse(seatJoinedAt) ||
          !Number.isFinite(Number(live.stack)) ||
          Number(live.stack) !== 0
        ) {
          return defer('a different or funded live seat generation vetoes the candidate');
        }
      }

      const [atomicRead, handRead] = await Promise.all([
        supabase
          .from('hand_atomic_commits')
          .select('table_id,hand_id,hand_number,stack_result,committed_at')
          .eq('table_id', tableId)
          .eq('hand_number', handNumber)
          .eq('hand_id', handId)
          // The immutable candidate chooses the exact hand. This additional
          // range bound makes a malformed pre-rebuy receipt impossible to read
          // as evidence for the candidate's newer seat generation.
          .gte('committed_at', seatJoinedAt)
          .maybeSingle(),
        supabase
          .from('hand_history')
          .select('id, table_id, hand_number, winners, players, pots')
          .eq('id', handId)
          .eq('table_id', tableId)
          .eq('hand_number', handNumber)
          .maybeSingle(),
      ]);
      const { data: atomicRow, error: atomicErr } = atomicRead;
      if (atomicErr)
        return defer(`atomic receipt for hand #${handNumber} is unreadable`, atomicErr);
      const atomic = atomicRow as {
        table_id?: unknown;
        hand_id?: unknown;
        hand_number?: unknown;
        stack_result?: StackSettlementResult;
        committed_at?: unknown;
      } | null;
      if (
        String(atomic?.table_id ?? '') !== tableId ||
        String(atomic?.hand_id ?? '') !== handId ||
        Number(atomic?.hand_number) !== handNumber ||
        !Number.isFinite(Date.parse(String(atomic?.committed_at ?? ''))) ||
        Date.parse(String(atomic?.committed_at ?? '')) < Date.parse(seatJoinedAt)
      ) {
        return defer(`atomic receipt for hand #${handNumber} does not match its candidate`);
      }
      const settlement = atomic?.stack_result;
      const identity = acceptedZeroStackSettlement(settlement, userId);
      if (identity?.tableId !== tableId || identity.handNumber !== handNumber) {
        return defer(
          `atomic receipt for hand #${handNumber} is not an exact zero-stack settlement`
        );
      }

      const { data: hand, error: handErr } = handRead;
      if (handErr) return defer(`knockout hand #${handNumber} is unreadable`, handErr);

      const victim = Array.isArray(hand?.players)
        ? hand.players.find(
            (p: { userId?: string; user_id?: string }) => (p?.userId ?? p?.user_id) === userId
          )
        : undefined;
      const seat = Number(victim?.seat);
      const presentation = {
        eliminatedSeat: Number.isInteger(seat) && seat > 0 ? seat : undefined,
        eliminatedName: victim?.username,
      };
      const evidence = persistedKnockoutEvidence(settlement, hand, userId);
      if (!evidence.ready) {
        /* A PLACE IS NOT A BOUNTY (2026-09-10).
           `knocker_not_attributable` is the ONE deferral reason that says
           nothing about whether the player busted. Everything above it - the
           accepted zero-stack settlement, the matching atomic receipt, the
           player at zero in the history roster - has already passed, so the
           bust is proven; what is missing is only the pot ledger that would
           name who takes the head. Deferring on it withheld the finishing
           place too, and an unranked player keeps the event from finishing:
           27 busts across nine events sat unrecorded for up to 44 hours,
           holding prize escrow that had nothing to do with bounties.

           Admit the elimination on the candidate's own evidence and mark the
           attribution unavailable. The door records the place, writes no
           obligation, and leaves the head in the pool as residual. Every
           other reason still defers, because every other reason means the
           bust itself is not proven. */
        if (evidence.reason !== 'knocker_not_attributable') {
          return defer(`knockout hand #${handNumber} is not authoritative (${evidence.reason})`);
        }
        this.bountyEvidenceDeferred.delete(userId);
        return {
          ready: true,
          tableId,
          handId,
          handNumber,
          settledAt: String(atomic?.committed_at ?? ''),
          candidateId,
          seatId,
          seatJoinedAt,
          attribution: { knockerUserId: null, claimants: [], basis: 'none', potIndex: null },
          ...presentation,
          attributionUnavailable: true,
        };
      }
      if (evidence.handId !== handId) {
        return defer(`knockout hand #${handNumber} does not match its candidate hand id`);
      }

      this.bountyEvidenceDeferred.delete(userId);
      return {
        ...evidence,
        ...presentation,
        settledAt: String(atomic?.committed_at ?? ''),
        candidateId,
        seatId,
        seatJoinedAt,
      };
    } catch (err) {
      return defer('authoritative knockout lookup threw', err);
    }
  }

  /**
   * Drain the explicit, atomic knockout outbox.
   *
   * New eliminations create `tournament_bounty_obligations` in the SAME RPC
   * transaction as the playing/chips<=0 status CAS. The bounty-ledger insert
   * or completed mystery-award update acknowledges it by trigger in the SAME
   * payout transaction, so a lost HTTP response is already durable success.
   * The bounded database sweeper handles ordinary retry and managerless
   * COMPLETING recovery. Missing obligations are invariant failures in the
   * write path; recovery never manufactures them from mutable history.
   */
  protected async recoverPendingBountyObligations(
    tournament: any,
    comprehensive = false
  ): Promise<boolean> {
    const isBounty = Boolean(
      tournament?.is_bounty || tournament?.is_pko || tournament?.is_mystery_bounty
    );
    if (!isBounty) {
      this.bountyRecoveryAudited = true;
      return true;
    }

    try {
      if (comprehensive) {
        // One bounded database operation settles only durable pending outboxes.
        // SQL holds the tournament lock and limits each admission; it does not
        // scan eliminated players or reconstruct missing financial work.
        const { data: sweepData, error: sweepErr } = await supabase.rpc(
          'fn_sweep_pending_tournament_bounties',
          {
            p_tournament_id: this.tournamentId,
            p_limit: TournamentManagerEliminations.BOUNTY_RECOVERY_BATCH,
          }
        );
        const sweep = (sweepData ?? {}) as {
          ok?: boolean;
          pending?: number;
          failed?: number;
        };
        if (
          sweepErr ||
          sweep.ok !== true ||
          Number(sweep.failed || 0) > 0 ||
          Number(sweep.pending || 0) > 0
        ) {
          if (sweepErr || sweep.ok !== true) {
            reportError(
              sweepErr ?? new Error('bounded bounty recovery refused'),
              'Tournament.bounty_recovery_sweep_failed'
            );
          }
          this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
          return false;
        }
        this.bountyRecoveryAudited = true;
        return true;
      }

      /* THE GATE ASKS FOR PENDING WORK, NOT FOR EVERY MARKER (2026-11-06).
         fn_tournament_has_unsettled_bounties re-proves the complete marker of
         every settled obligation in the event, so its cost grew with every
         knockout already paid: 2.4 s for the 402 obligations of the Afternoon
         Free Buy PKO, 272,041 engine calls at a 262 ms mean (about 20 hours
         of database time), paid before every bust was recorded. This gate
         only needs to know whether bounty work is still open;
         fn_tournament_has_pending_bounty_work answers that with indexed reads
         (1.3 ms on the same event) and still catches fresh marker drift. The
         full re-proof stays at every finish. Until its migration is
         installed the old verdict answers, unchanged. */
      let { data: hasPending, error: pendingErr } = await supabase.rpc(
        'fn_tournament_has_pending_bounty_work',
        { p_tournament_id: this.tournamentId }
      );
      if (pendingErr && pendingWorkGateIsNotInstalled(pendingErr)) {
        ({ data: hasPending, error: pendingErr } = await supabase.rpc(
          'fn_tournament_has_unsettled_bounties',
          { p_tournament_id: this.tournamentId }
        ));
      }
      if (pendingErr) {
        reportError(pendingErr, 'Tournament.bounty_outbox_verdict_failed');
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
        return false;
      }
      // A committed pending row owns its own event-driven recovery signal.
      // Do not turn every manager sweep into a five-second correctness loop;
      // the settled UPDATE (plus the sweeper's direct same-process wake) will
      // re-admit this manager when its money path has actually completed.
      if (hasPending !== false) return false;
      return true;
    } catch (err) {
      reportError(err, 'Tournament.bounty_recovery_threw');
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
      return false;
    }
  }

  protected presentBust(work: () => Promise<void>): Promise<void> {
    const run = async () => {
      try {
        await work();
      } catch (error) {
        reportError(error, 'Tournament.bust_presentation_failed');
      }
    };
    if (!this.bustPresentation) return run();
    this.bustPresentation = this.bustPresentation.then(run);
    return Promise.resolve();
  }

  protected openBustPresentation(): void {
    this.bustPresentation = Promise.resolve();
  }

  protected async drainBustPresentation(): Promise<void> {
    const queued = this.bustPresentation;
    this.bustPresentation = null;
    if (queued) await queued;
  }

  protected bountyEventFromCache(): boolean {
    const cached = this.tournamentCache as
      | { is_bounty?: unknown; is_pko?: unknown; is_mystery_bounty?: unknown }
      | null
      | undefined;
    return !!cached && !!(cached.is_bounty || cached.is_pko || cached.is_mystery_bounty);
  }

  protected prefetchBustEvidence(userId: string | undefined): void {
    if (!userId || !this.bountyEventFromCache() || this.bustEvidencePrefetch.has(userId)) return;
    const evidence = this.loadPersistedBountyEvidence(userId).catch(() => null);
    this.bustEvidencePrefetch.set(userId, { evidence, used: false });
  }

  /** The replay guard and the pricing row: two independent reads, one trip. */
  protected readBustGuard(userId: string) {
    return Promise.all([
      // Guard: check if already eliminated (prevents double-processing)
      supabase
        .from('tournament_players')
        .select('status')
        .eq('tournament_id', this.tournamentId)
        .eq('user_id', userId)
        .maybeSingle(),
      supabase
        .from('tournaments')
        .select(
          // spin_multiplier + tournament_type: a Spin's payout split is a pure
          // function of its multiplier, so the spec can rebuild the structure
          // when the stored column is unreadable. See payoutStructure.ts.
          'format_contract, payout_structure, prize_pool, bubble_protection, buy_in_amount, is_bounty, is_pko, is_mystery_bounty, bounty_amount, mystery_bounty_min, mystery_bounty_max, variant, tournament_type, satellite_target_id, spin_multiplier'
        )
        .eq('id', this.tournamentId)
        .maybeSingle(), // FIX 168: Bible safety rule — use maybeSingle over single
    ]);
  }

  private bustGuardPrefetchMap?: Map<
    string,
    ReturnType<TournamentManagerEliminations['readBustGuard']>
  >;
  protected get bustGuardPrefetch() {
    return (this.bustGuardPrefetchMap ??= new Map());
  }
  /** The bust the assignment pass will record next, while one is being recorded. */
  protected nextBustUserId?: string;

  /**
   * THE NEXT GUARD TRAVELS WITH THIS BUST'S MARKER READ (2026-11-14). Called
   * the moment this bust's payer has answered, so both of its money writes
   * (the door and the payer) have committed. The next bust's replay guard and
   * pricing row are read-only and are read after those commits; the next
   * door still waits for this bust's settled-marker proof, because the
   * assignment pass only advances when eliminatePlayer returns.
   */
  protected startNextBustGuard(): void {
    const next = this.nextBustUserId;
    if (!next || this.bustGuardPrefetch.has(next)) return;
    const read = this.readBustGuard(next);
    read.catch(() => undefined);
    this.bustGuardPrefetch.set(next, read);
  }

  protected async eliminatePlayer(
    userId: string,
    position: number,
    allowCompletingClaim = false
  ): Promise<boolean> {
    if (!this.eliminationMutationAllowed()) return false;
    /* ONE TRIP FOR TWO INDEPENDENT READS (2026-11-05). The replay guard and
       the pricing row answer different questions and neither waits on the
       other, so they travel together: a bust reaches its knockout door one
       round trip sooner (aBustReachesItsBountyInFewerTrips). A replay discards
       the row it did not need; nothing is written by either read. */
    // The guard and the pricing row may already be in flight: the previous
    // bust started them the moment its payment committed (readBustGuard).
    const guardRead = this.bustGuardPrefetch.get(userId) ?? this.readBustGuard(userId);
    this.bustGuardPrefetch.delete(userId);
    const [playerCheckRead, tournamentRead] = await guardRead;
    const { data: playerCheck, error: checkErr } = playerCheckRead;
    if (!this.eliminationMutationAllowed()) return false;

    if (
      checkErr ||
      !playerCheck ||
      playerCheck.status === 'eliminated' ||
      playerCheck.status === 'winner'
    ) {
      // Both elimination functions release the exact locked seat generation
      // in their database transaction. A later user-scoped cleanup would be
      // able to close a legitimate rebuy seat, so replay stops here.
      return false; // Already processed
    }

    const { data: tournament, error: tournamentErr } = tournamentRead;

    /**
     * PAYOUT-INTEGRITY 2026-08-25: THE PRIZE IS COMPUTED FROM THIS ROW, SO A
     * ROW WE COULD NOT READ IS NOT A PRIZE OF ZERO.
     *
     * The error was discarded and `if (tournament)` then skipped the prize
     * calculation entirely, so a single failed read stamped the player
     * `eliminated`, position N, prize 0 — and everything downstream treats
     * that as settled. The early-return guard at the top of this method sees
     * status 'eliminated' and returns, so the normal path never revisits it;
     * the bounty is skipped for the same reason (`hasBounty` reads flags off
     * the same null row). The terminal atomic settlement derives any Bubble
     * Protection promise later from the complete finalized field.
     *
     * Not stamping anything is strictly recoverable: the player still has 0
     * chips and the next scheduled or event-driven sweep retries with a readable row.
     */
    if (tournamentErr || !tournament) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] cannot price place ${position} for ${userId.slice(0, 8)} - tournament row unreadable (${tournamentErr?.message ?? 'no row'}). Eliminating nobody; the next sweep retries.`
        ),
        'Tournament.elimination_tournament_unreadable'
      );
      return false;
    }

    const hasBounty = Boolean(
      tournament.is_bounty || tournament.is_pko || tournament.is_mystery_bounty
    );
    // Prove the immutable candidate and its exact accepted hand BEFORE the
    // status CAS. A live or historical seat never selects bounty identity.
    // Ready prefetched evidence is used once; anything else (none, a defer,
    // a failed read) is read again now, so a prefetch can never refuse a bust
    // that a fresh read would admit.
    const prefetched = this.bustEvidencePrefetch.get(userId);
    this.bustEvidencePrefetch.delete(userId);
    let bountyEvidence: CandidateBackedKnockoutEvidence | null = null;
    if (hasBounty) {
      const early = prefetched ? await prefetched.evidence : null;
      if (early) prefetched!.used = true;
      bountyEvidence = early ?? (await this.loadPersistedBountyEvidence(userId));
    }
    if (!this.eliminationMutationAllowed()) return false;
    if (hasBounty && !bountyEvidence) {
      return false;
    }

    let prize = 0;
    // TOURNEY-AUDIT 2026-07-24 (sweep 6): SATELLITES pay SEATS, not cash — the
    // award happens once at finishTournament (top finishers are registered
    // into the target tournament). Per-elimination cash would double-dip.
    /* EVERY SPELLING OF A SATELLITE, NOT JUST THE VARIANT (2026-09-03).
       This read `variant === 'satellite'` alone while the finish path 1,860
       lines below reads `variant === 'satellite' || tournament_type ===
       'SATELLITE'`. The two halves of the same rule disagreed, and the whole
       point of the flag is that they must not: place 2..N is priced as CASH
       here, and processSatelliteAwards pays the remainder there. A row the
       first half misses and the second half catches is paid twice.

       Nothing had been paid twice yet, and only by luck of a constant: the
       satellite heads-up added today carries HEADS_UP_PAYOUTS, which is 100%
       to place 1, so place 2 priced to exactly 0. A two-place structure on
       any satellite would have turned that into live money.

       satellite_target_id is the column that actually means "this pays a
       seat" - it is what fn_award_satellite_seat, fn_satellite_conservation_audit
       and fn_tournament_conservation_delta all key on - so it is included
       here as the third and most durable spelling. */
    const isSatellite =
      String((tournament as any)?.variant ?? '').toLowerCase() === 'satellite' ||
      String((tournament as any)?.tournament_type ?? '').toUpperCase() === 'SATELLITE' ||
      !!(tournament as any)?.satellite_target_id;
    if (!isSatellite && tournament) {
      // resolvePayoutStructure parses the stored column and, for a Spin whose
      // column is missing or malformed, rebuilds it from the canonical spec.
      // Places 2..N are priced HERE and recorded as result facts; the terminal
      // atomic batch pays them later. Both stages resolve the same contract, so
      // a Spin that can reconstruct its exact split keeps the reads aligned.
      // SHORT-FIELD RESIDUAL 2026-08-27: pay by a structure the field can
      // actually fill, so the leftover lands on a place somebody reached. The
      // second belt, on top of finalFieldSize's own two: never trim below the
      // place being priced right now. A field smaller than the position being
      // paid could only mean the count is wrong, and acting on it would
      // promote this player to residual holder and overpay them.
      const field = await this.finalFieldSize();
      if (!this.eliminationMutationAllowed()) return false;
      if (field === null) {
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] finalized field size is unreadable; refusing to price place ${position}`
          ),
          'Tournament.final_field_size_unreadable'
        );
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
        return false;
      }
      const safeField = field !== undefined && field >= position ? field : undefined;
      const payouts = resolvePayoutStructure(tournament as any, safeField);
      if (payouts) {
        // Once entry is closed, result facts and the elimination broadcast
        // must price the same pool-funded Bubble Promise as terminal SQL.
        // Before that cutoff the field and ladder remain provisional.
        const ladderPool = prizePoolAvailableToPlaces(
          Number(tournament.prize_pool || 0),
          payouts,
          safeField ?? deepestCanonicalPaidPlace(payouts),
          tournament.bubble_protection === true,
          Number(tournament.buy_in_amount)
        );
        if (ladderPool === null) {
          reportError(
            new Error('Cannot price an unfunded or malformed Bubble Promise'),
            'Tournament.elimination_ladder_pool_invalid'
          );
          return false;
        }
        prize = computePlacePrize(ladderPool, payouts, position, this.placeLadderUnitCents());
      }
    }

    // Elimination records a provisional result, never a Bubble payment. The
    // terminal database batch derives the one canonical stone-bubble holder
    // from finalized standings and the frozen buy-in contract, then pays that
    // refund together with every place or rolls the whole settlement back.
    const bubbleRefund = 0;

    let bountyMode: string | null = null;
    let durableBountyKnocker: string | null = null;
    let durableBountyClaimants: Array<{ userId: string; weight: number }> = [];
    /** The door recorded this bust and, by design, wrote no bounty obligation. */
    let doorWroteNoBountyObligation = false;
    let verifiedDoorObligationId: string | null = null;
    if (hasBounty) {
      if (!this.eliminationMutationAllowed()) return false;
      const attribution = bountyEvidence!.attribution;
      /* A PLACE IS NOT A BOUNTY (2026-09-10). With no attribution there is no
         claimant to propose. NULL means "you work it out"; an EMPTY ARRAY is
         refused by the door as `invalid_claimants`, which is the freeze this
         change exists to end. */
      const headNotAttributable = bountyEvidence!.attributionUnavailable === true;
      const { data: claimData, error: claimErr } = await supabase.rpc(
        'fn_claim_tournament_bounty_elimination',
        {
          p_tournament_id: this.tournamentId,
          p_eliminated_user_id: userId,
          p_position: position,
          p_prize: prize,
          p_table_id: bountyEvidence!.tableId,
          p_hand_id: bountyEvidence!.handId,
          p_hand_number: bountyEvidence!.handNumber,
          p_seat_joined_at: bountyEvidence!.seatJoinedAt,
          p_knocker_user_id: headNotAttributable ? null : attribution.knockerUserId!,
          p_claimants: headNotAttributable
            ? null
            : attribution.claimants.map((claimant) => ({
                user_id: claimant.userId,
                weight: claimant.weight,
              })),
          p_bubble_refund: bubbleRefund,
          // The ordinary sweep claims only RUNNING. finishTournament already
          // owns RUNNING->COMPLETING and may discover a zero survivor whose
          // claim queued behind that lock; its explicit fallback is allowed to
          // create the same exact-evidence outbox while COMPLETING.
          p_allow_existing_eliminated: allowCompletingClaim,
        }
      );
      const claim = (claimData ?? {}) as {
        ok?: boolean;
        claimed?: boolean;
        already?: boolean;
        mode?: string;
        reason?: string;
        /** Set by the door when it placed the player but could not settle the head. */
        bounty_blocked?: string | null;
      };
      const semanticClaimAccepted =
        !claimErr && claim.ok === true && (claim.claimed === true || claim.already === true);
      /* A PLACE IS NOT A BOUNTY (2026-09-10). The door reports, in the same
         accepted response, that it recorded the elimination and deliberately
         wrote NO obligation because the head could not be settled. There is
         therefore no obligation row to reconcile against, and demanding one
         would reject a commit that already happened. */
      const bountyHeadNotAttributed =
        semanticClaimAccepted &&
        typeof claim.bounty_blocked === 'string' &&
        claim.bounty_blocked.length > 0;

      // Every continuation, including an HTTP response-loss recovery, reloads
      // the exact generation-bound record. The local attribution is only a
      // proposal to fn_claim; durable canonical claimants, knocker, placement
      // and mode are the sole authority after that RPC returns.
      const { data: existing, error: existingErr } = await supabase
        .from('tournament_bounty_obligations')
        .select(
          'id,table_id,hand_id,hand_number,mode,state,knocker_user_id,claimants,position,prize,bubble_refund'
        )
        .eq('tournament_id', this.tournamentId)
        .eq('eliminated_user_id', userId)
        .eq('table_id', bountyEvidence!.tableId)
        .eq('hand_number', bountyEvidence!.handNumber)
        .eq('hand_id', bountyEvidence!.handId)
        .maybeSingle();
      const row = existing as {
        id?: string;
        table_id?: string;
        hand_id?: string;
        hand_number?: number;
        mode?: string;
        state?: string;
        knocker_user_id?: string;
        claimants?: unknown;
        position?: number;
        prize?: number;
        bubble_refund?: number;
      } | null;
      const canonicalClaims = Array.isArray(row?.claimants)
        ? row!.claimants
            .map((entry: unknown) => {
              const item = entry as { user_id?: unknown; weight?: unknown };
              return { userId: String(item?.user_id ?? ''), weight: Number(item?.weight) };
            })
            .filter((entry) => entry.userId && Number.isFinite(entry.weight) && entry.weight > 0)
        : [];
      const durableRecordMatches =
        !existingErr &&
        !!row?.id &&
        row.table_id === bountyEvidence!.tableId &&
        row.hand_id === bountyEvidence!.handId &&
        Number(row.hand_number) === bountyEvidence!.handNumber &&
        Number(row.position) === position &&
        Math.round(Number(row.prize) * 100) === Math.round(prize * 100) &&
        Math.round(Number(row.bubble_refund) * 100) === Math.round(bubbleRefund * 100) &&
        !!row.knocker_user_id &&
        canonicalClaims.length > 0;

      // A logical `{ok:false}` is an authoritative refusal, not an ambiguous
      // response. Only a transport error may be recovered from a matching
      // durable commit marker.
      const durableClaim = bountyHeadNotAttributed
        ? true
        : semanticClaimAccepted
          ? durableRecordMatches
          : !!claimErr && durableRecordMatches;
      if (!durableClaim) {
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] atomic bounty elimination claim FAILED for ${userId.slice(0, 8)} at place ${position}: ${claimErr?.message ?? claim.reason ?? 'CAS missed'}`
          ),
          'Tournament.bounty_elimination_claim_failed'
        );
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
        return false;
      }
      if (bountyHeadNotAttributed) {
        // There is no obligation, by design, and therefore no knocker and no
        // claimants. The head stays in the pool; nothing here may pay it.
        bountyMode = String(claim.mode || '');
        durableBountyKnocker = null;
        durableBountyClaimants = [];
        /* EVERY BOUNTY_BLOCKED IS A RECORDED BUST, NOT A FAILED ONE
           (2026-10-25). The collection block below was skipped only for an
           unattributable knocker. The door has other reasons to place a bust
           and write no obligation - since 2026-10-22 the commonest is
           `mystery_bounties_start_in_the_money`, every pre-money bust of a
           chests-only mystery event - and for those the engine went on to
           collect anyway, found no settled obligation (there is none to
           find), and returned false for a bust that had already committed.
           The assignment pass reads false as a refusal and ends, so each
           admission recorded ONE bust and waited five seconds: the two
           Sunday Funday PLO5 Mystery events (0fed81b3, 11b1db64) recorded
           one bust every 10-35 s while their fields busted faster, fell 24
           minutes behind, and tripped fn_ca_absent_tournament_players. */
        doorWroteNoBountyObligation = true;
      } else {
        bountyMode = String(row!.mode || '');
        durableBountyKnocker = String(row!.knocker_user_id || '');
        durableBountyClaimants = canonicalClaims;
        // The exact-hand obligation just proved above; the payer reuses it
        // instead of reading the same row again. A chest is never paid here.
        if (row!.mode !== 'mystery_chest' && row!.hand_id === bountyEvidence!.handId)
          verifiedDoorObligationId = String(row!.id);
      }
      // This is the committed elimination, before an independent bounty or
      // chest can delay its presentation. Never retry a payment for a UI error.
      try {
        tableStateHub.emitEvent(bountyEvidence!.tableId, {
          type: 'seat_knockout',
          obligationId: row?.id || `${bountyEvidence!.handId}:${userId}`,
          handId: bountyEvidence!.handId,
          tableId: bountyEvidence!.tableId,
          eliminatedUserId: userId,
          eliminatedName: bountyEvidence!.eliminatedName,
          eliminatedSeat: bountyEvidence!.eliminatedSeat,
          knockerUserId: durableBountyKnocker,
          shares: durableBountyClaimants,
          replay_until: Date.now() + 60_000,
        });
      } catch (error) {
        reportError(error, 'Tournament.seat_knockout_delivery_failed');
      }
      // An `already` row is the replay of that exact generation, not permission
      // to run a place or Bubble payer here.
    } else {
      if (!this.eliminationMutationAllowed()) return false;
      // Result, exact status CAS and tournament-scoped seat release are one
      // transaction, and its commit pays the place in real time once the pool
      // is finalized (zzz_pay_finisher_at_bust). A transport failure is ambiguous, so replay the same idempotent
      // RPC once; its locked exact-position/prize and knockout-generation
      // checks turn a lost successful response into `{ already: true }`.
      const eliminationRequest = {
        p_tournament_id: this.tournamentId,
        p_user_id: userId,
        p_position: position,
        p_prize: prize,
        p_bubble_refund: bubbleRefund,
      };
      let eliminationResponse = await supabase.rpc(
        'fn_eliminate_tournament_player_atomic',
        eliminationRequest
      );
      if (eliminationResponse.error) {
        eliminationResponse = await supabase.rpc(
          'fn_eliminate_tournament_player_atomic',
          eliminationRequest
        );
      }
      const { data: updateData, error: updateErr } = eliminationResponse;
      const update = (updateData ?? {}) as {
        ok?: boolean;
        claimed?: boolean;
        already?: boolean;
        reason?: string;
      };
      const eliminationReceiptAccepted =
        !updateErr && update.ok === true && (update.claimed === true || update.already === true);
      if (!eliminationReceiptAccepted) {
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] atomic elimination FAILED for ${userId.slice(0, 8)} at place ${position} after exact transport replay: ${updateErr?.message ?? update.reason ?? 'no accepted commit receipt'}`
          ),
          'Tournament.elimination_write_failed'
        );
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
        return false;
      }
    }

    /* Dan 2026-08-23: "they must be removed from the table... it currently
       doesn't remove them."

       The seat release used to sit at the very BOTTOM of this method, behind
       the bounty block — a knocker lookup, a 10-row hand_history scan and an
       RPC, every one of them an awaited round-trip, all wrapped in a try that
       swallows. A player whose bust triggered any of that stayed visibly
       seated for the duration, and the former polling sweep could already lag the bust by
       hands. The seat is not payment and it is not attribution: it is the one
       thing another player is waiting on. Release it the instant the status
       write commits.

       BOUNTY-INTEGRITY 2026-08-27: but READ THE SEAT FIRST. Moving the release
       up here (2026-08-23) silently killed every bounty on the platform. The
       bounty block below finds the knocker by looking up the busted player's
       table with `.is('left_at', null)` — and this call has just stamped
       `left_at` on that exact row, so the lookup returned null on every single
       knockout from 2026-08-24 onward. `knockerId` stayed null, the warn at
       the bottom of the bounty block fired instead, and 100% of every bounty
       pool was swept to the champion by fn_finalize_bounty_pool. Production
       confirms it: `tournament_bounties` has 0 rows since 2026-08-25 and
       `tournament_bounty_awards` has never had one.

       The seat still gets released here — that part was right. The table id is
       simply captured before it goes, so attribution survives the release. */
    // Bounty claims release the exact table+joined_at generation atomically.
    // A broad post-response release is unsafe: the response can be delayed
    // until after a settled player re-enters, at which point it would close
    // the new live seat. Both atomic elimination RPCs already release the
    // tournament-scoped seat they locked; no second application write follows.

    /* RESULT, SEAT RELEASE AND BOUNTY OUTBOX SHARE THE ELIMINATION COMMIT.
       The atomic elimination RPC records the provisional place, releases the
       locked seat, and, for bounty events, records the exact knockout outbox.
       Dan 2026-10-21: the same commit pays the place. A deferred trigger runs
       fn_ca_pay_tournament_finishers_now at that commit: once the pool is
       finalized it restamps the true place and credits every finisher in the
       money (and the Bubble) through the idempotent obligation door. Tournament
       completion still settles the whole plan in one all-or-none transaction,
       and finds these places already exactly paid. */

    // ── BOUNTY / PKO / MYSTERY BOUNTY COLLECTION ──
    // Determine who knocked this player out by finding the last hand winner at their table
    /* A PLACE IS NOT A BOUNTY (2026-09-10). An unattributable head has no
       knocker to pay and no obligation to settle, and processBountyCollection
       requires both. The place is already recorded; the head stays in the pool
       for fn_finalize_bounty_pool to resolve as residual. */
    if (
      bountyEvidence &&
      bountyEvidence.attributionUnavailable !== true &&
      !doorWroteNoBountyObligation
    ) {
      try {
        const { attribution } = bountyEvidence;
        if (attribution.basis === 'largest_winner') {
          console.warn(
            `[Tournament:${this.tournamentId.slice(0, 8)}] knockout attribution used the legacy ` +
              `largest-winner fallback for ${userId.slice(0, 8)} (hand ${bountyEvidence.handId})`
          );
        }
        const bountySettled = await this.processBountyCollection(
          tournament,
          userId,
          durableBountyKnocker || attribution.knockerUserId!,
          bountyEvidence.tableId,
          durableBountyClaimants.length > 0
            ? durableBountyClaimants
            : attribution.claimants.map((claimant) => ({ ...claimant })),
          bountyEvidence.handId,
          bountyMode,
          verifiedDoorObligationId,
          bountyEvidence.eliminatedSeat
        );
        if (!bountySettled) {
          this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
          return false;
        }
      } catch (bountyErr) {
        reportError(bountyErr, 'Tournament.bounty_processing_error');
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
        return false;
      }
    }

    // 2026-08-18: this UPDATE used to be scoped by user_id alone, so busting a
    // player out of a tournament stamped left_at on EVERY open seat they had —
    // including cash tables. Players are not confined to one context here
    // (HorseFleetManager explicitly allows multi-tabling, and registerHorses
    // only excludes horses busy in another TOURNAMENT), so a bustout could
    // silently eject someone from a cash game they were winning, stranding the
    // stack in a left_at row that atomicCashout never sees. Scope it to the
    // tables that belong to this tournament.
    // Seat release happens inside the atomic status/settlement transaction.

    // Broadcast player_eliminated event to all table pages
    // The elimination toast in TournamentDetails/TournamentPage needs a name;
    // the payload previously carried only ids, so the toast could never render
    // even once the payload-key bug was fixed.
    /* PAID AT THE BUST (Dan, 2026-10-21). Once the pool is finalized the
       commit that recorded this bust also paid it
       (fn_ca_pay_tournament_finishers_now, run at that commit), and restamped
       the place and prize from the locked ladder. The place this sweep
       proposed is provisional, so the toast reads the row the commit left:
       the place the player finished in and the amount already credited. */
    await this.presentBust(async () => {
      let eliminatedName = 'Player';
      let finishedPosition = position;
      let finishedPrize = prize;
      try {
        const { data: nameRow } = await supabase
          .from('tournament_players')
          .select('username, position, prize')
          .eq('tournament_id', this.tournamentId)
          .eq('user_id', userId)
          .maybeSingle();
        eliminatedName = nameRow?.username || 'Player';
        const storedPosition = Number(nameRow?.position);
        if (Number.isInteger(storedPosition) && storedPosition >= 2) {
          finishedPosition = storedPosition;
          const storedPrize = Number(nameRow?.prize);
          if (Number.isFinite(storedPrize) && storedPrize >= 0) finishedPrize = storedPrize;
        }
      } catch {
        /* the lookup is cosmetic; the proposed place still announces the bust */
      }
      await this.broadcast('player_eliminated', {
        userId,
        position: finishedPosition,
        prize: finishedPrize,
        playerName: eliminatedName,
      });

      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] Eliminated: ${userId.slice(0, 8)} at position ${finishedPosition} (prize: ${finishedPrize})`
      );
    });
    return true;
  }

  /**
   * Process bounty collection: fixed, progressive (PKO), or mystery bounty
   */
  protected async processBountyCollection(
    tournament: any,
    eliminatedUserId: string,
    knockerUserId: string,
    /**
     * The table the knockout happened at. The reveal broadcast goes out on the
     * TOURNAMENT channel (t-break-<id>), which every table in the event is
     * subscribed to — so without this every table in a multi-table tournament
     * played the chest for a knockout that happened somewhere else. Clients
     * match on it and ignore knockouts that are not theirs.
     */
    tableId: string | null = null,
    /**
     * Everyone with a claim on this knockout and the weight of that claim.
     * Sections 27/28: the winners of the pot that held the busted player's
     * last chips, equally weighted when that pot was tied. Empty (or a single
     * entry) is the ordinary case: one knocker takes the whole bounty.
     */
    claimants: Array<{ userId: string; weight: number }> = [],
    /** The hand_history row this knockout happened in, for the audit link. */
    handId: string | null = null,
    /** Persisted by the atomic elimination RPC; never re-derived from stage. */
    persistedMode: string | null = null,
    /**
     * The exact-hand obligation the knockout door just returned and the
     * caller already proved against this hand (eliminatePlayer reads it to
     * verify the claim). Passing it spares the payer a second read of the same
     * row; null keeps the lookup below.
     */
    knownObligationId: string | null = null,
    eliminatedSeat?: number
  ): Promise<boolean> {
    // ── MYSTERY PHASE ──────────────────────────────────────────────────────
    // Once the chests are open, this knockout draws one. fn_collect_bounty
    // refuses in that state ('mystery_phase_active'), so this is not an
    // optimisation — it is the only path that pays.
    if (
      (persistedMode === 'mystery_chest' ||
        (persistedMode === null && this.mysteryBountyStage === 'active')) &&
      tournament?.is_mystery_bounty
    ) {
      return this.processMysteryBountyKnockout(
        eliminatedUserId,
        knockerUserId,
        tableId,
        claimants,
        handId
      );
    }

    // DAN'S SPEC 2026-08-15: bounties are FUNDED (registration splits the
    // buy-in into rake / bounty_pool / prize_pool) and paid out of that pool
    // by a single atomic RPC. This replaces four separate writes here
    // (read knocker -> update stats -> credit wallet -> insert record) that
    // were a non-atomic read-modify-write: two knockouts landing together lost
    // a head increment, and nothing ever checked the pool balance.
    //
    // fn_collect_bounty resolves the mode (regular / pko / mystery) from the
    // tournament's own flags, caps the payout at the unpaid pool, credits the
    // wallet idempotently, writes the 'bounty' ledger row, moves the PKO half
    // onto the knocker's head, and records tournament_bounties — all in one
    // transaction. Any residual is settled to the champion by
    // fn_finalize_bounty_pool at completion.
    /**
     * ═══════════════════════════════════════════════════════════════════════
     *  A SPLIT POT SHARES THE CHEST BUT NOT THE BOUNTY (2026-08-29)
     * ═══════════════════════════════════════════════════════════════════════
     *
     * `claimants` carries everyone with a claim on this knockout and the
     * weight of that claim -- the winners of the pot that held the busted
     * player's last chips, equally weighted when that pot was tied. The
     * mystery path honours it (buildRecipientClaims splits the chest by
     * weight). This path does not: `fn_collect_bounty` takes ONE
     * `p_collector_user_id`, so on a tied pot one of the tied winners takes
     * the whole head -- the cash bounty AND, in a PKO, the half that
     * accumulates onto their own head -- and the other takes nothing.
     *
     * It is NOT fixed here, deliberately. Splitting a PKO head is not
     * arithmetic, it is a rule: whether each winner takes half the cash and
     * half the head increment, or the head passes whole to one of them, is a
     * decision about how the game plays and it belongs to Dan. Improvising it
     * inside a money RPC would be the same mistake as inventing the
     * horses-earn-nothing rule.
     *
     * What IS fixed is that it was silent. A tied pot on a bounty event now
     * says so, with the players and the weights, so the frequency is
     * measurable and the ruling can be made against real numbers instead of a
     * guess.
     */
    /* RULING MADE (2026-08-31, zero-drift phase 5): a tied pot splits the
       bounty BY CLAIM WEIGHT - cents, largest remainder, shares always sum to
       the payable bounty exactly; in a PKO each winner's share halves onto
       their own head as usual. fn_collect_bounty now takes the claimant list
       and does the split in one idempotent transaction; a single (or empty)
       list is byte-for-byte the old single-collector behaviour. The comment
       block above records why this waited for a ruling. */
    if (claimants.length > 1) {
      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] Split-pot knockout: ${claimants.length} winners share the bounty for ${eliminatedUserId.slice(0, 8)} by weight (${claimants
          .map((c) => `${c.userId.slice(0, 8)}:${c.weight}`)
          .join(', ')})`
      );
    }

    /**
     * COLLECT THE EXACT HAND'S OBLIGATION BY ID (2026-10-22).
     *
     * A player who busts, rebuys and busts again holds one bounty obligation
     * per bust, and fn_collect_bounty - which names the player, not the hand -
     * then refuses with bounty_generation_identity_required rather than guess.
     * Union PKO Afternoon (PLO4) b5b75469 and 8ac85cdd, 20:45-20:53 UTC: every
     * such bust paid that refusal plus the proof reads after it, each bust
     * stage spent its whole 5 s budget recording 20 players, and 35 zero-chip
     * players per event waited up to 7 minutes while every table break was
     * refused on unrecorded busts. fn_collect_bounty_obligation collects one
     * obligation by id with the knocker and claimants stored on it at the
     * bust; it is idempotent and returns fn_collect_bounty's own answer.
     */
    let exactObligationId: string | null = knownObligationId;
    if (handId && !exactObligationId) {
      const { data: exactObligation, error: exactObligationErr } = await supabase
        .from('tournament_bounty_obligations')
        .select('id')
        .eq('tournament_id', this.tournamentId)
        .eq('eliminated_user_id', eliminatedUserId)
        .eq('hand_id', handId)
        .neq('mode', 'mystery_chest')
        .maybeSingle();
      if (!exactObligationErr && exactObligation?.id)
        exactObligationId = String(exactObligation.id);
    }
    /* THE NAMES TRAVEL WITH THE PAYMENT (2026-11-05). The broadcast needs a
       display name for the busted player and every winner of the pot. Every
       winner the payer can report is the knocker or one of the claimants, so
       the names are read in the same round trip as the payment instead of
       after it, and the knockout reaches the table one trip sooner. The read
       writes nothing and a failed read only falls back to "Player". */
    const prefetchNameIds = Array.from(
      new Set<string>(
        [eliminatedUserId, knockerUserId, ...claimants.map((c) => c.userId)].filter(Boolean)
      )
    );
    const [collectRead, prefetchedNames] = await Promise.all([
      exactObligationId
        ? supabase.rpc('fn_collect_bounty_obligation', { p_obligation_id: exactObligationId })
        : supabase.rpc('fn_collect_bounty', {
            p_tournament_id: this.tournamentId,
            p_eliminated_user_id: eliminatedUserId,
            p_collector_user_id: knockerUserId,
            p_claimants: claimants.map((c) => ({ user_id: c.userId, weight: c.weight })),
          }),
      supabase
        .from('tournament_players')
        .select('user_id, username')
        .eq('tournament_id', this.tournamentId)
        .in('user_id', prefetchNameIds)
        .then(
          (read: { data: unknown }) => read,
          () => ({ data: null })
        ),
    ]);
    const { data: result, error } = collectRead;
    this.startNextBustGuard();

    let res = (result ?? {}) as {
      ok?: boolean;
      reason?: string;
      mode?: string;
      head?: number;
      paid_cash?: number;
      added_to_head?: number;
      capped?: boolean;
      pool_remaining?: number;
      /** True when a tied pot split this head between several winners. */
      split?: boolean;
      /** One entry per winner of the pot: what they were paid and, in a PKO,
       *  what went onto their own head. Sums to paid_cash / added_to_head. */
      shares?: Array<{ user_id: string; cash: number; to_head: number }>;
      marker_verified?: boolean;
      obligation_id?: string;
    };

    // An RPC response can be lost after PostgreSQL committed. Read the exact
    // generation marker before classifying a transport error; a semantic
    // `{ok:false}` remains an authoritative refusal and is never overridden.
    const { data: settledObligation, error: settledObligationErr } = await supabase
      .from('tournament_bounty_obligations')
      .select('id,state,mode,head_amount')
      .eq('tournament_id', this.tournamentId)
      .eq('eliminated_user_id', eliminatedUserId)
      .eq('hand_id', handId)
      .maybeSingle();

    /**
     * The exact-hand obligation is the money record. When it is already
     * settled with its complete marker, the knockout is paid whatever this
     * call's own answer was: a lost response (transport error), or
     * `bounty_generation_identity_required` - a player who busted, rebought
     * and busted again holds one obligation per bust, and this call names the
     * player rather than the hand, so the database will not guess which one
     * it means (2026-10-22: 342 such refusals in nine hours on the PKOs,
     * every one of them already settled on its first attempt).
     */
    const proveSettledExactHandObligation = async (): Promise<void> => {
      if (!settledObligationErr && settledObligation?.state === 'settled') {
        const { data: markerComplete, error: markerCompleteErr } = await supabase.rpc(
          'fn_bounty_obligation_has_complete_marker',
          { p_obligation_id: settledObligation.id }
        );
        const { data: markerRows, error: markerErr } = await supabase
          .from('tournament_bounties')
          .select('collector_player_id,bounty_amount,added_to_collector_bounty')
          .eq('bounty_obligation_id', settledObligation.id);
        if (
          !markerCompleteErr &&
          markerComplete === true &&
          !markerErr &&
          markerRows &&
          markerRows.length > 0
        ) {
          const shares = markerRows.map((row) => ({
            user_id: String(row.collector_player_id),
            // tournament_bounties.bounty_amount is the full claimant share;
            // PKO's head increment is a component of it, not extra money.
            cash: Math.max(
              0,
              (Number(row.bounty_amount) || 0) - (Number(row.added_to_collector_bounty) || 0)
            ),
            to_head: Number(row.added_to_collector_bounty) || 0,
          }));
          res = {
            ok: true,
            mode: String(settledObligation.mode || persistedMode || ''),
            head: Number(settledObligation.head_amount) || 0,
            paid_cash: shares.reduce((sum, share) => sum + share.cash, 0),
            added_to_head: shares.reduce((sum, share) => sum + share.to_head, 0),
            shares,
            split: shares.length > 1,
            marker_verified: true,
            obligation_id: String(settledObligation.id),
          };
        }
      }
    };

    if (error) {
      await proveSettledExactHandObligation();
      if (res.ok !== true) {
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] CRITICAL: bounty collection FAILED for knocker ${knockerUserId.slice(0, 8)} over ${eliminatedUserId.slice(0, 8)}: ${error.message}`
          ),
          'Tournament.bounty_collection_failed'
        );
        return false;
      }
    }

    if (!error && !res.ok && res.reason === 'bounty_generation_identity_required') {
      await proveSettledExactHandObligation();
    }

    if (!res.ok) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Bounty not collected (${res.reason}) for ${eliminatedUserId.slice(0, 8)}`
        ),
        'Tournament.bounty_not_collected'
      );
      return false;
    }

    // An RPC answer is not a money marker. The wrapper/ledger transaction
    // settles the exact generation outbox only after every canonical share
    // and the full head amount are durable; reread that state before any
    // success broadcast or before allowing the placement loop to advance.
    if (
      settledObligationErr ||
      settledObligation?.state !== 'settled' ||
      res.marker_verified !== true
    ) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Bounty payer returned without a settled exact-generation marker for ${eliminatedUserId.slice(0, 8)} hand ${String(handId).slice(0, 8)}`
        ),
        'Tournament.bounty_marker_not_settled'
      );
      return false;
    }

    if (res.capped) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Bounty CAPPED by pool: head ${res.head}, paid ${res.paid_cash}. Check the funding split.`
        ),
        'Tournament.bounty_capped_by_pool'
      );
    }

    // Reveal / knockout broadcast. The eliminated player's name is what the
    // reveal overlay must show (the old code sent the KNOCKER's name), and the
    // knocker's name drives the "X knocked out Y" feed line.
    //
    // `eliminatedAvatar` used to ride along here (one `profiles` query per
    // knockout) for the full-screen KnockoutAnimation's falling head. That
    // overlay was deleted on 2026-08-28; the seat knockout that replaced it
    // draws on the busted player's own chair and never reads an avatar URL.
    // Removed 2026-09-04 (knockout audit): a query per knockout for a field
    // nothing consumes.
    await this.presentBust(async () => {
      try {
        /* Every winner of the pot gets a name, not just the first. On a tied pot
           `fn_collect_bounty` splits the head by claim weight and reports each
           winner's share; the client draws one bounty stream per winner, so it
           needs each one's name for the feed line and the accessibility label. */
        const shareRows = Array.isArray(res.shares) ? res.shares : [];
        const nameIds = Array.from(
          new Set<string>([
            eliminatedUserId,
            knockerUserId,
            ...shareRows.map((s) => String(s.user_id || '')).filter(Boolean),
          ])
        );
        // Read with the payment above; only a winner the prefetch could not
        // have named (none today) costs a trip of its own here.
        let names = (Array.isArray(prefetchedNames.data) ? prefetchedNames.data : null) as Array<{
          user_id: string;
          username: string;
        }> | null;
        const unnamed = nameIds.filter((id) => !prefetchNameIds.includes(id));
        if (!names || unnamed.length > 0) {
          const { data: read } = await supabase
            .from('tournament_players')
            .select('user_id, username')
            .eq('tournament_id', this.tournamentId)
            .in('user_id', nameIds);
          names = read as typeof names;
        }
        const nameOf = (id: string) =>
          (names || []).find((n: any) => n.user_id === id)?.username || 'Player';

        /* ── THE SHARES, ON THE WIRE (knockout audit 2026-09-04) ───────────────
           The 2026-08-31 split-pot ruling made the MONEY right — a tied pot pays
           each winner their weighted share and halves each share onto its own
           head in a PKO — but this broadcast kept sending the TOTAL under ONE
           `knockerUserId`. TablePage therefore flew the whole bounty to one of
           the two winners and showed the other nothing; in a PKO it also added
           the whole `addedToHead` to one head badge. Measured against
           production: 55 split knockouts between 08-30 and 09-04, every one
           animated for the wrong amount at one seat and not at all at the other.

           `shares` carries one row per winner. `amount`, `addedToHead`,
           `knockerUserId` and `knockerName` are UNCHANGED for the single-winner
           case and stay on the wire for it, so an older bundle that never reads
           `shares` behaves exactly as before. */
        const shares =
          shareRows.length > 1
            ? shareRows.map((s) => ({
                userId: String(s.user_id),
                name: nameOf(String(s.user_id)),
                amount: Number(s.cash) || 0,
                addedToHead: Number(s.to_head) || 0,
              }))
            : undefined;

        /* NO RANK ON A HEAD (2026-10-05). A `bounty_collected` knockout is a
           head - a pko half, a regular head, or a mystery event's flat
           pre-phase head (`mystery_pre`). None of them is a draw from a prize
           ladder: the pre-phase heads were all the same flat figure, so ranking
           one against the others made every routine knockout "rank 1", and the
           table announced "X Just Pulled The Top Mystery Bounty" for the
           ordinary bounty on every bust before the chests opened. A rank
           belongs to the chest (settleMysteryBountyAward / chestPrizeRank), and
           only there. */

        // ── THE EVENT NAME IS A CONSTANT, AND THAT IS THE FIX ────────────────
        //
        // This used to read:
        //
        //     res.mode === 'mystery' ? 'mystery_bounty_revealed' : 'bounty_collected'
        //
        // `fn_collect_bounty` never returns 'mystery' — it returns 'pko',
        // 'mystery_pre' or 'regular' (see mysteryPrizeLadder.ts, which quotes the
        // live CASE). So the ternary was dead in both directions, and worse: had
        // it ever fired it would have sent the CHEST event under a payload the
        // chest cannot read. `mystery_bounty_revealed` belongs to
        // settleMysteryBountyAward below and carries awardId / amountCents /
        // tier / recipients; TablePage feeds it straight into the chest queue and
        // useMysteryBounty refetches the mystery RPCs on it. A pre-phase knockout
        // has no award and no chest, so borrowing that name would have played a
        // full-screen reveal for a chest that does not exist.
        //
        // The celebration banner accepts `bounty_collected` and gates on the mode
        // — which is why it works at all today — so this name is the correct one
        // and the only one this path may send.
        await this.broadcast('bounty_collected', {
          obligationId: settledObligation.id,
          handId,
          eliminatedSeat,
          mode: res.mode,
          amount: res.paid_cash,
          addedToHead: res.added_to_head,
          // playerName = whose head was revealed/claimed
          playerName: nameOf(eliminatedUserId),
          eliminatedName: nameOf(eliminatedUserId),
          eliminatedUserId,
          knockerName: nameOf(knockerUserId),
          knockerUserId,
          // Present ONLY on a split knockout (two or more winners of the pot).
          // Undefined drops off the wire for the ordinary single-winner case.
          shares,
          avgBounty: tournament?.bounty_amount || undefined,
          poolRemaining: res.pool_remaining,
          // Which table this happened at — see the tableId parameter.
          tableId,
        });
        // The heads just moved in the ledger: put them on the felt now, on the
        // table state itself, not only on this broadcast.
        this.requestSeatHeads();

        // NO DEAL HOLD ON THIS PATH, DELIBERATELY (corrected 2026-08-26).
        //
        // A `holdDealingUntil(now + mysteryChestHoldMs())` used to sit here under
        // `res.mode === 'mystery'`. Like the event name above, that test could
        // never be true, so the hold never ran — and reviving it for the real
        // value ('mystery_pre') would have been the wrong fix twice over:
        //
        //   - the hold exists so a table does not deal a hand under a live CHEST
        //     sequence, and there is no chest before the mystery phase opens.
        //     Pausing every mystery event's tables for the length of an animation
        //     that never plays is a stall, not a fix;
        //   - the chest path already holds correctly and by a better mechanism.
        //     openBountyGate() calls beginBountyReveal() (a COUNT-based gate, so
        //     three chests in one hand hold for all three) plus holdDealingUntil()
        //     as the wall-clock failsafe. See ServerTableEngineBase's note on why
        //     a deadline alone is wrong here.
      } catch {
        /* the reveal broadcast is cosmetic — never block the payout path */
      }

      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] BOUNTY (${res.mode}): ${knockerUserId.slice(0, 8)} collected ${res.paid_cash} from ${eliminatedUserId.slice(0, 8)}${res.added_to_head ? ` (+${res.added_to_head} to own head)` : ''}`
      );
    });
    return true;
  }

  /**
   * ═════════════════════════════════════════════════════════════════════════
   *  MYSTERY BOUNTY KNOCKOUT — reserve, hold the deal, reveal, pay
   * ═════════════════════════════════════════════════════════════════════════
   *
   * Four steps, in this order, and the order is the point.
   *
   * 1. RESERVE. `fn_mystery_bounty_reserve` takes the next chest atomically
   *    and writes the award and the recipient split. It deliberately does NOT
   *    return the amount: the surest way to keep a number out of a broadcast
   *    is for the code that builds the broadcast never to have seen it
   *    (section 19).
   *
   * 2. HOLD THE DEAL. The chest owns the screen for the length of its
   *    sequence, so the table must not deal a hand underneath it. Same
   *    mechanism the spin wheel uses, and only the knockout's own table
   *    pauses — a bustout on table 3 must not stall tables 1 and 2.
   *
   * 3. REVEAL, on a timer. The winner's client opens the chest at
   *    CHEST_AUTO_OPEN_MS whether they tap or not. A tap before then calls
   *    `fn_mystery_bounty_reveal` from the browser and shows THEM the number
   *    first, which is the whole reason there is a tap; the engine's call
   *    below is idempotent and returns the identical payload, so the private
   *    reveal and the table broadcast can never disagree.
   *
   * 4. PAY. Only after the reveal, and only through `fn_mystery_bounty_pay`,
   *    which credits every recipient through `fn_credit_and_log` under the key
   *    `mb:{award}:{user}` and moves `bounty_pool_paid`.
   *
   * NOTHING HERE THROWS INTO THE ELIMINATION SWEEP. A reveal that fails to
   * broadcast is a knockout with no animation; a reserve that throws would
   * stop the sweep processing every other bustout in the event.
   */
  private async mysteryAwardSettlementProven(awardId: string): Promise<boolean> {
    const { data: award, error: awardErr } = await supabase
      .from('tournament_bounty_awards')
      .select('status,bounty_obligation_id')
      .eq('id', awardId)
      .maybeSingle();
    if (awardErr || award?.status !== 'completed' || !award?.bounty_obligation_id) {
      return false;
    }
    const { data: obligation, error: obligationErr } = await supabase
      .from('tournament_bounty_obligations')
      .select('state')
      .eq('id', award.bounty_obligation_id)
      .maybeSingle();
    if (obligationErr || obligation?.state !== 'settled') return false;
    const { data: marker, error: markerErr } = await supabase.rpc(
      'fn_bounty_obligation_has_complete_marker',
      { p_obligation_id: award.bounty_obligation_id }
    );
    const markerValue = Array.isArray(marker) ? marker[0] : marker;
    return !markerErr && markerValue === true;
  }

  protected async processMysteryBountyKnockout(
    eliminatedUserId: string,
    knockerUserId: string,
    tableId: string | null,
    claimants: Array<{ userId: string; weight: number }>,
    handId: string | null = null
  ): Promise<boolean> {
    const recipients = buildRecipientClaims(knockerUserId, claimants);
    if (recipients.length === 0) return false;

    // op_id makes THIS call idempotent; the award's unique
    // (tournament, eliminated) key makes the whole knockout idempotent. The
    // op id is derived from the knockout rather than random so that a retry of
    // the same sweep pass presents the same id.
    const opId = nodeCrypto
      .createHash('sha256')
      .update(`mb:${this.tournamentId}:${eliminatedUserId}:${handId ?? 'legacy'}`)
      .digest('hex');
    const opUuid = [
      opId.slice(0, 8),
      opId.slice(8, 12),
      // Version 4 nibble and variant bits, so the value is a legal UUID and
      // Postgres accepts it. It is a name, not entropy — the entropy that
      // matters was spent on the inventory shuffle.
      '4' + opId.slice(13, 16),
      ((parseInt(opId.slice(16, 17), 16) & 0x3) | 0x8).toString(16) + opId.slice(17, 20),
      opId.slice(20, 32),
    ].join('-');

    const { data: reserved, error: reserveErr } = await supabase.rpc('fn_mystery_bounty_reserve', {
      p_tournament_id: this.tournamentId,
      p_eliminated_user_id: eliminatedUserId,
      p_recipients: recipients,
      p_table_id: tableId,
      // AUDIT LINK 2026-08-25: this was hard-coded null, so
      // `tournament_bounty_awards.hand_id` — the only pointer from an award
      // back to the hand that earned it — was empty on every row ever
      // written. The eliminations sweep reads that hand three lines earlier;
      // it simply was not being selected or passed.
      p_hand_id: handId,
      p_op_id: opUuid,
      p_reveal_ms: MYSTERY_BOUNTY_REVEAL_DELAY_MS,
    });

    let res = (reserved ?? {}) as {
      ok?: boolean;
      reason?: string;
      already?: boolean;
      status?: string;
      award_id?: string;
      queue_index?: number;
      queue_total?: number;
      designated_revealer?: string;
      recipient_user_ids?: string[];
    };

    // Reserve is atomic with its obligation-bound award. If the HTTP response
    // is lost, recover only from that exact hand's durable outbox+award; never
    // infer success from a user-level historical chest.
    if (reserveErr) {
      const { data: obligation, error: obligationErr } = await supabase
        .from('tournament_bounty_obligations')
        .select('id,mode')
        .eq('tournament_id', this.tournamentId)
        .eq('eliminated_user_id', eliminatedUserId)
        .eq('hand_id', handId)
        .maybeSingle();
      if (!obligationErr && obligation?.mode === 'mystery_chest') {
        const { data: award, error: awardErr } = await supabase
          .from('tournament_bounty_awards')
          .select('id,status')
          .eq('bounty_obligation_id', obligation.id)
          .maybeSingle();
        if (!awardErr && award?.id) {
          const { data: recipientRows, error: recipientsErr } = await supabase
            .from('tournament_bounty_award_recipients')
            .select('user_id,is_designated_revealer')
            .eq('award_id', award.id);
          if (!recipientsErr && recipientRows && recipientRows.length > 0) {
            const designated = recipientRows.find(
              (recipient) => recipient.is_designated_revealer === true
            );
            res = {
              ok: true,
              already: true,
              status: String(award.status || ''),
              award_id: String(award.id),
              designated_revealer: String(designated?.user_id || knockerUserId),
              recipient_user_ids: recipientRows.map((recipient) => String(recipient.user_id)),
            };
          }
        }
      }
      if (res.ok !== true || !res.award_id) {
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] CRITICAL: mystery bounty reserve FAILED for ${eliminatedUserId.slice(0, 8)}: ${reserveErr.message}`
          ),
          'Tournament.mystery_bounty_reserve_failed'
        );
        return false;
      }
    }

    if (!res.ok || !res.award_id) {
      if (res.reason === 'inventory_exhausted') {
        // Every chest is spoken for and a player was still knocked out. That
        // is a real accounting event, not a hiccup: the inventory is sized to
        // the field at activation, so it means more knockouts happened than
        // there were players.
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] mystery bounty INVENTORY EXHAUSTED at knockout of ${eliminatedUserId.slice(0, 8)}`
          ),
          'Tournament.mystery_bounty_inventory_exhausted'
        );
      } else if (res.reason !== 'mystery_phase_not_active') {
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] mystery bounty not reserved (${res.reason}) for ${eliminatedUserId.slice(0, 8)}`
          ),
          'Tournament.mystery_bounty_not_reserved'
        );
      }
      return false;
    }

    // Already completed on an earlier pass — nothing to re-announce.
    if (res.already && res.status === 'completed') {
      return this.mysteryAwardSettlementProven(res.award_id);
    }

    // 2, 3 and 4 are the queue's job from here. Enqueueing CLOSES THE TABLE'S
    // REVEAL GATE IMMEDIATELY (sections 21-26): the table stops before the
    // first chest is even on screen, so a second knockout discovered a moment
    // later cannot find that a hand has already been dealt over it.
    this.enqueueBountyReveal({
      awardId: res.award_id,
      tableId,
      eliminatedUserId,
      designatedRevealer: res.designated_revealer ?? knockerUserId,
      recipientUserIds: res.recipient_user_ids ?? [],
    });
    return false;
  }

  /**
   * ═════════════════════════════════════════════════════════════════════════
   *  THE TABLE'S REVEAL QUEUE (Dan sections 21-26, 51-57, 61-65)
   * ═════════════════════════════════════════════════════════════════════════
   *
   * ONE CHEST AT A TIME, PER TABLE, IN ORDER.
   *
   * Three knockouts in one hand are three chests, shown as "MYSTERY BOUNTY
   * 1 OF 3", then 2 of 3, then 3 of 3 — and the dealer button may not move
   * until the last of them is finished (sections 25 and 64).
   *
   * WHAT THIS REPLACES. The reserve path used to fire a bare
   * `setTimeout(..., 9700)` per award. Three simultaneous knockouts therefore
   * revealed three chests AT THE SAME INSTANT, on top of each other, each
   * labelled with a queue counter the SQL had computed independently — the
   * first one reserved says "1 of 1", the second "2 of 2", the third "3 of 3",
   * because `fn_mystery_bounty_reserve` counts what is open at the moment IT
   * runs and cannot know about the two knockouts the sweep has not reached
   * yet. Right numbers to a question nobody asked.
   *
   * The counter is therefore computed HERE, where the whole burst is visible,
   * after a short coalescing window (MYSTERY_BOUNTY_QUEUE_COALESCE_MS). The
   * queue is keyed by table because section 22 and section 61 are explicit
   * that only the affected table pauses: the tournament clock, the blind-level
   * clock and every other table keep running, and they do not consult this.
   *
   * IDEMPOTENCE. `dispatchedBountyAwards` means a re-swept elimination (which
   * `fn_mystery_bounty_reserve` answers with the SAME award id) cannot enqueue
   * the same chest twice — section 80/33: a duplicate event cannot double-pay.
   */
  private enqueueBountyReveal(item: {
    awardId: string;
    tableId: string | null;
    eliminatedUserId: string;
    designatedRevealer: string;
    recipientUserIds: string[];
  }): void {
    if (this.dispatchedBountyAwards.has(item.awardId)) return;
    this.dispatchedBountyAwards.add(item.awardId);

    const key = item.tableId ?? '';
    let q = this.bountyRevealQueues.get(key);
    if (!q) {
      q = { waiting: [], active: null, presented: 0, coalesceTimer: null };
      this.bountyRevealQueues.set(key, q);
    }
    q.waiting.push(item);

    // CLOSE THE GATE NOW, not at presentation. The award exists and the money
    // is reserved; the table must not deal another hand in the seconds between
    // the reserve and the chest appearing.
    //
    // The deadline is a failsafe only — the gate is normally closed by
    // `finishBountyReveal` — so it is sized for this award's worst case: it
    // may have to wait out every chest queued ahead of it.
    const depth = q.waiting.length + (q.active ? 1 : 0);
    this.openBountyGate(
      item.tableId,
      item.awardId,
      Date.now() + MYSTERY_BOUNTY_QUEUE_COALESCE_MS + depth * mysteryChestHoldMs() + 15000
    );

    if (!q.active && !q.coalesceTimer) {
      q.coalesceTimer = this.setLifecycleTimeout(() => {
        const live = this.bountyRevealQueues.get(key);
        if (live) live.coalesceTimer = null;
        return this.pumpBountyRevealQueue(key);
      }, MYSTERY_BOUNTY_QUEUE_COALESCE_MS);
      // A queue timer must never keep the process alive on its own.
      (q.coalesceTimer as unknown as { unref?: () => void }).unref?.();
    }
  }

  /**
   * The latest wall-clock failsafe the reveal gates placed on each table, so
   * the table's last finished chest gives back exactly that hold.
   */
  private readonly bountyGateFailsafeHolds = new Map<string, number>();

  /** Close the table's dealing gate for one award. Never throws. */
  private openBountyGate(tableId: string | null, awardId: string, deadlineMs: number): void {
    if (!tableId) return;
    const engine = this.tableEngines.get(tableId);
    if (!engine) return;
    try {
      engine.beginBountyReveal(awardId, deadlineMs);
      // The time-based hold as well, belt and braces: an older engine build
      // that predates the gate still stops on this one, and it is what the
      // spin wheel already uses so the two cannot fight.
      engine.holdDealingUntil(deadlineMs);
      this.bountyGateFailsafeHolds.set(
        tableId,
        Math.max(this.bountyGateFailsafeHolds.get(tableId) ?? 0, deadlineMs)
      );
    } catch {
      /* the hold is presentation; never let it break the payout path */
    }
  }

  /**
   * Re-open the table's dealing gate.
   *
   * A CHEST THAT HAS FINISHED HOLDS NOTHING (Dan 2026-11-06, "I ONLY CARE HOW
   * LONG IT TAKES TO START THE NEXT HAND DEAL AFTER THE POT IS PUSHED"). This
   * used to release only the count gate. The failsafe deadline above stood
   * until it expired on its own: coalesce + chest + 15 s, about 30 s, while the
   * chest itself is about 15 s. Production 2026-11-06: every knockout at the
   * Union and Evening Mystery Bounty final tables waited 34-35 s for its next
   * hand. The failsafe is now given back with its gate. releaseDealingHold
   * only clears the deadline still in force, so a later award's deadline, the
   * spin wheel, a booked start or an add-on break is never shortened, and an
   * award whose settle path died still has its failsafe.
   */
  private closeBountyGate(tableId: string | null, awardId: string): void {
    if (!tableId) return;
    const engine = this.tableEngines.get(tableId);
    if (!engine) return;
    try {
      engine.endBountyReveal(awardId);
      // Only once no other chest still holds this table, and only the latest
      // deadline any of its chests placed, whatever order they finished in.
      const failsafe = this.bountyGateFailsafeHolds.get(tableId);
      if (failsafe !== undefined && !engine.hasOpenBountyReveal()) {
        this.bountyGateFailsafeHolds.delete(tableId);
        engine.releaseDealingHold(failsafe);
      }
    } catch {
      /* nothing to release */
    }
  }

  /**
   * Put the next chest on screen, or declare the table's queue empty.
   *
   * Nothing in here is allowed to throw: it runs detached from the elimination
   * sweep (deliberately — the sweep must not sit for seventeen seconds holding
   * `isProcessingEliminations` while an animation plays, or every other bustout
   * in the event waits behind it), so an unhandled rejection here would be an
   * unhandled rejection in the engine process.
   */
  protected async pumpBountyRevealQueue(key: string): Promise<void> {
    const lifecycle = this.captureLifecycleToken();
    if (!this.lifecycleIsCurrent(lifecycle)) return;
    const q = this.bountyRevealQueues.get(key);
    if (!q || q.active) return;

    const next = q.waiting.shift();
    if (!next) {
      // SECTION 63: the queue is empty, the overlay may clear, the button may
      // move, the next hand may deal. The gate is already open by now (each
      // award released its own on completion); this event is what tells the
      // clients the sequence is over.
      this.bountyRevealQueues.delete(key);
      q.presented = 0;
      try {
        await this.broadcast('mystery_bounty_complete', { tableId: key || null });
        if (!this.lifecycleIsCurrent(lifecycle)) return;
      } catch {
        /* the all-clear is cosmetic; the gate has already re-opened */
      }
      return;
    }

    q.active = next;
    q.presented += 1;
    const queueIndex = q.presented;
    const queueTotal = q.presented + q.waiting.length;

    // Re-arm this award's own failsafe from the moment it actually starts, so
    // a chest that waited a long time behind others still gets a full window.
    this.openBountyGate(
      next.tableId,
      next.awardId,
      Date.now() + mysteryChestHoldMs() + mysteryChestPostRevealMs()
    );

    // The pending broadcast. NO AMOUNT (section 19) — the number does not
    // leave the database until the chest is opened.
    try {
      const names = await this.resolveBountyNames([next.eliminatedUserId, next.designatedRevealer]);
      if (!this.lifecycleIsCurrent(lifecycle)) return;
      await this.broadcast('mystery_bounty_pending', {
        tableId: next.tableId,
        awardId: next.awardId,
        recipientUserIds: next.recipientUserIds,
        designatedRevealer: next.designatedRevealer,
        designatedRevealerName: names(next.designatedRevealer),
        eliminatedUserId: next.eliminatedUserId,
        eliminatedName: names(next.eliminatedUserId),
        queueIndex,
        queueTotal,
        deadlineMs: MYSTERY_BOUNTY_REVEAL_DELAY_MS,
      });
      if (!this.lifecycleIsCurrent(lifecycle)) return;
    } catch (err) {
      reportError(err, 'Tournament.mystery_bounty_pending_broadcast_failed');
    }

    // A HORSE PICKS LIKE A PERSON (Dan's law 10.5, 2026-10-22). A horse has no
    // browser, so without this its chest always sat locked until the deadline
    // while a person taps within seconds: the rhythm told the table which seat
    // was a horse. The engine supplies the tap a browser would: a human-like
    // wait, one of the offered chests, and the same open broadcast.
    void this.horseMysteryChestTap(next.awardId, next.tableId, next.designatedRevealer);

    // The reveal, on the deadline. The designated revealer's own tap normally
    // gets there first (from the browser, which is the drama); this call is
    // idempotent and returns the identical payload, so section 54's "auto
    // reveal so a table can never wedge" costs nothing when they did tap and
    // saves the table when they did not.
    const timer = this.setLifecycleTimeout(() => {
      return (async () => {
        let settled = false;
        try {
          settled = await this.settleMysteryBountyAward(
            next.awardId,
            next.tableId,
            next.eliminatedUserId,
            queueIndex,
            queueTotal
          );
        } catch (err) {
          reportError(err, 'Tournament.mystery_bounty_settle_threw');
        } finally {
          if (this.lifecycleIsCurrent(lifecycle)) {
            if (!settled) {
              // Keep the exact same durable award in this table's queue. The
              // dedupe remains set while queued, so another sweep cannot add a
              // second presentation; the retry starts only after this reveal
              // gate is released by finishBountyReveal.
              const live = this.bountyRevealQueues.get(key);
              if (live && !live.waiting.some((item) => item.awardId === next.awardId)) {
                live.waiting.push(next);
              }
              this.requestUrgentEliminationSweepAfter(
                TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
              );
            }
            this.finishBountyReveal(key, next);
          }
        }
      })();
    }, MYSTERY_BOUNTY_REVEAL_DELAY_MS);
    (timer as unknown as { unref?: () => void }).unref?.();
  }

  /**
   * The designated revealer is a horse: pick and open its chest the way a
   * browser does (fn_mystery_bounty_pick, then `mystery_chest_opened` on the
   * table's chest channel). The engine's own deadline reveal still settles and
   * pays the award exactly as for a person, so nothing here touches money.
   */
  protected async horseMysteryChestTap(
    awardId: string,
    tableId: string | null,
    revealerId: string | null | undefined
  ): Promise<void> {
    if (!awardId || !tableId || !revealerId) return;
    try {
      const { data: horse } = await supabase
        .from('profiles')
        .select('is_horse')
        .eq('id', revealerId)
        .maybeSingle();
      if (!(horse as { is_horse?: boolean } | null)?.is_horse) return;
      // Inside the five-second window a person has (Dan 2026-10-25).
      const waitMs = 1500 + nodeCrypto.randomInt(0, 3500);
      const timer = this.setLifecycleTimeout(() => {
        // setLifecycleTimeout drops this if the tournament's lifecycle moved on.
        return (async () => {
          const { data: offer } = await supabase.rpc('fn_mystery_bounty_offer', {
            p_award_id: awardId,
          });
          const slots = Math.max(
            1,
            Math.min(3, Math.floor(Number((offer as { slots?: unknown } | null)?.slots) || 1))
          );
          const slot = 1 + nodeCrypto.randomInt(0, slots);
          /* ALWAYS pick, even a single chest (2026-10-26 audit). The engine's
             pick is the horse's tap, and it opens the award the way a person's
             tap does (fn_mystery_bounty_pick, 20261026045104). Skipping it on
             a single chest left every seat counting up to 0 on the last
             knockouts of an event. */
          const { error: pickErr } = await supabase.rpc('fn_mystery_bounty_pick', {
            p_award_id: awardId,
            p_slot: slot,
          });
          if (pickErr) reportError(pickErr, 'Tournament.mystery_horse_chest_pick_failed');
          let channel: ReturnType<typeof supabase.channel> | undefined;
          try {
            channel = supabase.channel(`mystery-chest-${tableId}`);
            await channel.httpSend('mystery_chest_opened', {
              tableId,
              at: Date.now(),
              slot: slots > 1 ? slot : null,
              awardId,
            });
          } finally {
            if (channel) {
              try {
                await supabase.removeChannel(channel);
              } catch {
                /* never joined; nothing to release */
              }
            }
          }
        })().catch((err) => reportError(err, 'Tournament.mystery_horse_chest_tap_failed'));
      }, waitMs);
      (timer as unknown as { unref?: () => void }).unref?.();
    } catch (err) {
      reportError(err, 'Tournament.mystery_horse_chest_tap_failed');
    }
  }

  /**
   * One chest is done. Let its animation finish, THEN release the table and
   * start the next one.
   *
   * Section 63, in order: reveal, animation done, UI clears, button moves,
   * next hand. The reveal broadcast has just gone out; the clients are only
   * now playing the lid, the explosion and the count-up. Releasing the gate on
   * the broadcast would deal the next hand underneath all of that.
   */
  private finishBountyReveal(key: string, item: { awardId: string; tableId: string | null }): void {
    const settle = this.setLifecycleTimeout(() => {
      this.closeBountyGate(item.tableId, item.awardId);
      const q = this.bountyRevealQueues.get(key);
      if (q && q.active?.awardId === item.awardId) q.active = null;
      return this.pumpBountyRevealQueue(key);
    }, mysteryChestPostRevealMs());
    (settle as unknown as { unref?: () => void }).unref?.();
  }

  /**
   * Usernames for a knockout, as one lookup.
   *
   * The chest names both players ("Alice Eliminated Bob"), and the pending
   * broadcast is the only chance to supply them — the reveal payload from
   * `fn_mystery_bounty_reveal` carries ids and money, deliberately, because it
   * is a money function. Failure returns 'Player' for everyone rather than
   * throwing: a nameless chest is a cosmetic loss, a thrown lookup is a
   * knockout with no bounty.
   */
  protected async resolveBountyNames(
    userIds: Array<string | null | undefined>
  ): Promise<(id: string) => string> {
    const ids = Array.from(new Set(userIds.filter((u): u is string => !!u)));
    if (ids.length === 0) return () => 'Player';
    try {
      const { data } = await supabase
        .from('tournament_players')
        .select('user_id, username')
        .eq('tournament_id', this.tournamentId)
        .in('user_id', ids);
      const map = new Map<string, string>(
        (data ?? []).map((r: any) => [String(r.user_id), String(r.username || 'Player')])
      );
      return (id: string) => map.get(id) || 'Player';
    } catch {
      return () => 'Player';
    }
  }

  /**
   * ═════════════════════════════════════════════════════════════════════════
   *  HOW BIG WAS THAT, COMPARED TO EVERYTHING ELSE IN THE EVENT
   * ═════════════════════════════════════════════════════════════════════════
   *
   * Only a chest has a rung. Before the mystery phase opens a knockout pays
   * the flat head, and a flat head ranked against a ladder of flat heads is
   * "rank 1" every time, which is how every routine pre-phase knockout was
   * announced as the top mystery bounty. The pre-phase ladder was removed on
   * 2026-10-05; `bounty_collected` carries no rank.
   *
   * Read the complete tier aggregate, not a slice of individual chests:
   * duplicate top amounts can fill that slice and hide lower distinct rungs.
   * The existing inventory RPC aggregates all statuses in one snapshot.
   *
   * The chest's rung, in CENTS, against the inventory seeded at activation.
   *
   * The inventory is immutable once seeded — `fn_mystery_bounty_reserve` only
   * ever moves a chest's `status` — so this ladder is the same on every call
   * and is deliberately not cached: a knockout is a rare event, and a cache
   * that survives a manager restart or a re-seeded event is a wrong answer
   * that nothing would ever notice.
   */
  private async chestPrizeRank(amountCents: number | undefined): Promise<number | undefined> {
    try {
      const { data, error } = await supabase.rpc('fn_mystery_bounty_inventory', {
        p_tournament_id: this.tournamentId,
      });
      const tiers = (data as { tiers?: unknown } | null)?.tiers;
      if (error || !Array.isArray(tiers)) return undefined;
      const amounts: number[] = [];
      for (const tier of tiers) {
        const amount = (tier as { amount_cents?: unknown } | null)?.amount_cents;
        if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0)
          return undefined;
        amounts.push(amount);
      }
      const ladder = buildPrizeLadder(amounts);
      const rank = prizeRankOf(amountCents, ladder);
      return rank > 0 ? rank : undefined;
    } catch {
      return undefined;
    }
  }

  /** Reveal (idempotently), pay, and tell the table what was in the chest. */
  protected async settleMysteryBountyAward(
    awardId: string,
    tableId: string | null,
    eliminatedUserId: string,
    queueIndex: number,
    queueTotal: number
  ): Promise<boolean> {
    try {
      /* NOBODY PICKED: PICK AT RANDOM (Dan 2026-10-25). A revealer whose
         screen never answered (dropped, closed the app) still gets a real
         chest chosen for them, at random, recorded before the reveal so every
         seat shows the prize in that chest and the other two beside it. A
         refused pick (already picked, single chest) changes nothing. */
      try {
        const { data: offer } = await supabase.rpc('fn_mystery_bounty_offer', {
          p_award_id: awardId,
        });
        const o = (offer ?? {}) as { slots?: unknown; picked_slot?: unknown; revealed?: unknown };
        const slots = Math.max(1, Math.min(3, Math.floor(Number(o.slots) || 1)));
        if (slots > 1 && o.picked_slot == null && o.revealed !== true) {
          const slot = 1 + nodeCrypto.randomInt(0, slots);
          const { data: picked, error: pickErr } = await supabase.rpc('fn_mystery_bounty_pick', {
            p_award_id: awardId,
            p_slot: slot,
          });
          if (pickErr) {
            reportError(pickErr, 'Tournament.mystery_bounty_random_pick_failed');
          } else if ((picked as { ok?: boolean } | null)?.ok === true && tableId) {
            /* Tell the table the slot was drawn at random (2026-10-26 audit),
               on the same channel and shape a browser's timeout uses, so every
               seat says "Time Ran Out - Chest N Was Picked At Random" rather
               than "<Name> Picked Chest N" for a player who never picked. */
            let channel: ReturnType<typeof supabase.channel> | undefined;
            try {
              channel = supabase.channel(`mystery-chest-${tableId}`);
              await channel.httpSend('mystery_chest_opened', {
                tableId,
                at: Date.now(),
                slot,
                awardId,
                auto: true,
              });
            } finally {
              if (channel) {
                try {
                  await supabase.removeChannel(channel);
                } catch {
                  /* never joined; nothing to release */
                }
              }
            }
          }
        }
      } catch (err) {
        reportError(err, 'Tournament.mystery_bounty_random_pick_failed');
      }
      const { data: revealed, error: revealErr } = await supabase.rpc('fn_mystery_bounty_reveal', {
        p_award_id: awardId,
        p_actor_user_id: null,
        p_auto: true,
      });
      if (revealErr || !(revealed as { ok?: boolean } | null)?.ok) {
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] CRITICAL: mystery bounty reveal FAILED for award ${awardId}: ${revealErr?.message ?? 'refused'}`
          ),
          'Tournament.mystery_bounty_reveal_failed'
        );
        return false;
      }
      const rev = revealed as {
        amount_cents: number;
        tier: string;
        is_jackpot: boolean;
        recipients: Array<{ user_id: string; amount_cents: number }>;
      };

      // PAY BEFORE BROADCASTING. If the credit fails, nobody should have been
      // shown a number they are not going to receive.
      const { data: paid, error: payErr } = await supabase.rpc('fn_mystery_bounty_pay', {
        p_award_id: awardId,
      });
      const pay = (paid ?? {}) as { ok?: boolean; refused_recipients?: number };

      // Read the durable state even when the transport says the call failed:
      // PostgreSQL may have committed immediately before the response was
      // lost. A semantic `{ok:false}` is still authoritative; only a transport
      // ambiguity may be recovered from an exact completed award marker.
      const { data: award, error: awardErr } = await supabase
        .from('tournament_bounty_awards')
        .select('status,bounty_obligation_id')
        .eq('id', awardId)
        .maybeSingle();
      const settlementProven =
        !awardErr && award?.status === 'completed'
          ? await this.mysteryAwardSettlementProven(awardId)
          : false;
      const recoveredLostPayResponse = !!payErr && settlementProven;
      if (
        (payErr && !recoveredLostPayResponse) ||
        (!payErr && (pay.ok !== true || Number(pay.refused_recipients ?? 0) > 0))
      ) {
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] CRITICAL: mystery bounty PAY FAILED for award ${awardId} (${rev.amount_cents}c): ${payErr?.message ?? `${Number(pay.refused_recipients ?? 0)} recipient(s) refused`}`
          ),
          'Tournament.mystery_bounty_pay_failed'
        );
        return false;
      }

      // `ok` means the payer ran. A refused recipient deliberately keeps the
      // award retryable, so only the durable completed marker may authorize
      // the reveal broadcast and release the outbox.
      if (awardErr || award?.status !== 'completed' || !settlementProven) {
        reportError(
          awardErr ??
            new Error(
              `award ${awardId} remained ${award?.status ?? 'missing'} or its exact obligation marker was not settled`
            ),
          'Tournament.mystery_bounty_pay_not_completed'
        );
        return false;
      }

      const recipients = (rev.recipients ?? []).map((r) => ({
        userId: r.user_id,
        amountCents: r.amount_cents,
      }));
      // The names the chest displays. The reveal RPC returns ids and money —
      // correctly, it is a money function — so they are resolved here.
      const names = await this.resolveBountyNames([
        eliminatedUserId,
        ...recipients.map((r) => r.userId),
      ]);

      // THE RANK OF THIS CHEST among the event's sealed inventory. This is the
      // path Dan's requirement is actually about: the top prizes in a mystery
      // bounty pool are drawn from the chests, not from the pre-phase heads.
      const prizeRank = await this.chestPrizeRank(rev.amount_cents);

      await this.broadcast('mystery_bounty_revealed', {
        tableId,
        awardId,
        amountCents: rev.amount_cents,
        /**
         * THE SAME FIGURE IN WHOLE CURRENCY (added 2026-08-26).
         *
         * Every other bounty payload on this channel calls the money `amount`,
         * and this one carried only `amountCents`. That is the whole reason the
         * celebration banner could never fire for its intended case: it reads
         * `amount`, got undefined, and bailed on `amount <= 0` before it ever
         * looked at the rank. The top prizes in the event are pulled here, so
         * "the top 3 prizes are pulled" was the one moment it stayed silent.
         *
         * Additive, and it cannot disturb anything: TablePage prefers
         * `amountCents` whenever it is a number and only falls back to `amount`
         * for engine builds older than 2026-08-25, so the chest reads exactly
         * what it read before.
         */
        amount: Math.round(rev.amount_cents) / 100,
        /** 1-based rung on the chest ladder, largest first. See the helper. */
        prizeRank,
        // SECTION 50: the tier is the SERVER'S, from the chest that was drawn.
        // The client used to infer it from `amount / avgBounty`, which meant
        // the same chest could be called a Mega Prize on one screen and a Huge
        // Prize on another as the average moved during the event.
        tier: rev.tier,
        tierLabel: formatBountyTier(rev.tier),
        isJackpot: rev.is_jackpot,
        recipients: recipients.map((r) => ({ ...r, name: names(r.userId) })),
        eliminatedUserId,
        eliminatedName: names(eliminatedUserId),
        knockerUserId: recipients[0]?.userId ?? null,
        knockerName: recipients[0] ? names(recipients[0].userId) : 'Player',
        queueIndex,
        queueTotal,
      });

      // NOTE: `mystery_bounty_complete` is NOT sent here. It belongs to the
      // table's reveal queue, which knows whether another chest is waiting
      // behind this one; a per-award count of open awards across the whole
      // TOURNAMENT (which is what used to run here) declared the sequence over
      // on table 1 whenever table 4 happened to be idle, and never declared it
      // over at all while any other table had a knockout in flight.

      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] MYSTERY CHEST ${rev.tier} ${rev.amount_cents}c over ${eliminatedUserId.slice(0, 8)}`
      );
      return true;
    } catch (err) {
      reportError(err, 'Tournament.mystery_bounty_settle_threw');
      return false;
    }
  }

  /* DEAD CODE REMOVED 2026-08-25: `creditBountyToWallet`.
   *
   * It was the client-side bounty payment path — credit the knocker, then
   * write the dedupe row — and DAN'S SPEC 2026-08-15 replaced it with
   * `fn_collect_bounty`, which does the whole thing in one transaction (see
   * processBountyCollection above). The method was left behind with ZERO
   * callers, verified across all of server/src.
   *
   * It is deleted rather than left "just in case" because a second, unused
   * money path is a live hazard: it credits `tourney:{id}:bounty:{e}:{k}` on
   * its own, outside fn_collect_bounty's pool cap and outside its
   * tournament_bounties accounting, so anything that ever called it again
   * would pay a bounty the funded pool has no record of. If a caller is ever
   * needed, call the RPC. */

  /**
   * Recalculate prizes for players eliminated during late reg.
   * When the prize pool grows during late reg, early eliminations recorded
   * smaller prizes. This rewrites every paid-place entitlement now that the
   * final pool is known; the atomic finish moves the money later.
   */
  protected async recalculateEliminatedPrizes(finalPrizePool: number): Promise<boolean> {
    const lifecycle = this.captureLifecycleToken();
    const current = () =>
      Boolean(lifecycle && this.lifecycleIsCurrent(lifecycle) && this.eliminationMutationAllowed());
    if (!current()) return false;
    const field = await fetchAllRows<{
      id: string;
      user_id: string;
      position: number | null;
      prize: number | null;
    }>(
      (cursor, pageSize) => {
        let query = supabase
          .from('tournament_players')
          .select('id, user_id, position, prize')
          .eq('tournament_id', this.tournamentId)
          .eq('status', 'eliminated')
          .order('id', { ascending: true })
          .limit(pageSize);
        if (cursor !== null) query = query.gt('id', cursor);
        return query;
      },
      { label: 'Tournament.reprice_field', shouldContinue: current }
    );
    if (!current()) return false;
    const eliminated = field.rows;
    const eliminatedErr = field.complete ? null : new Error('eliminated field read incomplete');

    /* Zero cannot be used as the ITM filter. A guaranteed freeroll that ends
       before its usual funding point records every early prize as zero; those
       are precisely the rows this final reprice must promote after the funded
       pool arrives. The published structure below selects the paid places. */

    // PAYOUT-INTEGRITY 2026-08-25: this runs exactly ONCE, when the pool is
    // finalised at the close of late registration. `!eliminated` swallowed a
    // read error as "no ITM players to adjust" and there is no second pass —
    // every early finisher simply keeps the prize computed against the smaller
    // pool, and nothing anywhere says why.
    if (eliminatedErr) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] prize recalc ABORTED - could not read ITM finishers (${eliminatedErr.message}); early busts keep their pre-late-reg prizes`
        ),
        'Tournament.prize_recalc_read_failed'
      );
      return false;
    }
    if (!eliminated || eliminated.length === 0) return true;

    // PAYOUT-INTEGRITY 2026-08-25: use the SHARED structure resolver, not a
    // bare parse of the cached column. resolvePayoutStructure rebuilds a
    // Spin's split from its multiplier when the stored column is unusable,
    // which is the same rule both live payout sites follow — parsing the
    // column here meant a top-up computed from a DIFFERENT structure than the
    // payment it is topping up.
    const finalField = await this.finalFieldSize();
    if (!current()) return false;
    if (typeof finalField !== 'number') {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] prize recalc ABORTED - finalized field size is unreadable`
        ),
        'Tournament.prize_recalc_field_unreadable'
      );
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
      return false;
    }
    const payouts = resolvePayoutStructure(this.tournamentCache as any, finalField);
    if (!payouts || payouts.length === 0) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] prize recalc ABORTED - final payout structure is unreadable`
        ),
        'Tournament.prize_recalc_structure_unreadable'
      );
      return false;
    }

    const isSatellite =
      String(this.tournamentCache?.variant ?? '').toLowerCase() === 'satellite' ||
      String(this.tournamentCache?.tournament_type ?? '').toUpperCase() === 'SATELLITE' ||
      Boolean(this.tournamentCache?.satellite_target_id);
    const ladderPool = prizePoolAvailableToPlaces(
      finalPrizePool,
      payouts,
      finalField,
      !isSatellite && this.tournamentCache?.bubble_protection === true,
      Number(this.tournamentCache?.buy_in_amount)
    );
    if (ladderPool === null) {
      reportError(
        new Error('Cannot reprice an unfunded or malformed Bubble Promise'),
        'Tournament.prize_recalc_ladder_pool_invalid'
      );
      return false;
    }

    let complete = true;
    let mutations = 0;
    for (const player of eliminated) {
      if (!current()) return false;
      const payoutEntry = payouts.find((p: any) => Number(p.place) === Number(player.position));
      const correctPrize = payoutEntry
        ? computePlacePrize(
            ladderPool,
            payouts,
            Number(player.position),
            this.placeLadderUnitCents()
          )
        : 0;

      /**
       * PAYOUT-INTEGRITY 2026-08-25: A FOURTH INDEPENDENT PRIZE FORMULA.
       *
       * This was `Math.round(((finalPrizePool * percentage) / 100) * 100) / 100`
       * — every place rounded on its own, which is exactly the scheme
       * computePlacePrize was written to replace (see payoutMath.ts). Two
       * consequences, both real money:
       *
       *   1. It DISAGREES with the payment it is adjusting. eliminatePlayer
       *      pays the last paid place the residual; this recomputed that same
       *      place as a raw rounded percentage, credited the difference, and
       *      then wrote its own number into `prize`. On the 9-place structure
       *      over a 483.00 pool the independent rounding sums to 483.01, so
       *      the pool pays out a cent more than it holds.
       *   2. It puts the row permanently at odds with
       *      fn_tournament_payout_reconcile, which implements the residual
       *      rule — so the reconciler reports a false overpay and raises a
       *      critical alert on a tournament that is fine.
       *
       * One rule, one helper, every site.
       */
      const difference = Math.round((correctPrize - (player.prize || 0)) * 100) / 100;

      if (Math.abs(difference) >= 0.005) {
        if (
          mutations >= TournamentManagerBase.SWEEP_MUTATION_BATCH_SIZE ||
          this.eliminationWorkBudgetExpired()
        ) {
          complete = false;
          break;
        }
        console.log(
          `[Tournament:${this.tournamentId.slice(0, 8)}] Prize recalc: ${player.user_id.slice(0, 8)} pos ${player.position} - old: ${player.prize}, new: ${correctPrize}, diff: ${difference >= 0 ? '+' : ''}${difference}`
        );

        /* Repricing changes the durable entitlement only. Raw service-role
           UPDATE on tournament_players is deliberately revoked: the database
           RPC locks the event and exact roster row, proves that no terminal
           batch or paid-place evidence exists, compares the old amount, and
           commits the new amount as one bounded operation. */
        const expectedPrize = Number(player.prize || 0);
        const { data: recordRaw, error: recordErr } = await supabase.rpc(
          'fn_ca_reprice_unpaid_tournament_place',
          {
            p_tournament_id: this.tournamentId,
            p_user_id: player.user_id,
            p_expected_prize: expectedPrize,
            p_new_prize: correctPrize,
          }
        );
        if (!current()) return false;
        const record = recordRaw as {
          ok?: boolean;
          tournament_id?: string;
          user_id?: string;
          prize?: number | string;
        } | null;
        const recordInvalid =
          !record ||
          record.ok !== true ||
          record.tournament_id !== this.tournamentId ||
          record.user_id !== player.user_id ||
          !Number.isFinite(Number(record.prize)) ||
          Math.abs(Number(record.prize) - correctPrize) >= 0.005;
        if (recordErr || recordInvalid) {
          complete = false;
          reportError(
            new Error(
              `[Tournament:${this.tournamentId.slice(0, 8)}] prize recalc could not certify prize=${correctPrize} for ${player.user_id.slice(0, 8)}: ${recordErr?.message ?? 'invalid database receipt'}; atomic completion will refuse an incomplete prize set`
            ),
            'Tournament.prize_recalc_record_failed'
          );
        } else {
          mutations++;
        }
      }
    }
    if (!complete) {
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
    }
    return complete;
  }

  protected tournamentFinished = false;

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  A REFUSED FINISH ASKS FOR ANOTHER PASS. SOMEBODY HAS TO HEAR IT.
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * `finishTournament` has about thirty-five fail-closed exits and every one of
   * them ends `this.tournamentFinished = false`, under a comment that says the
   * flag is released "so the next elimination sweep can resume the durable
   * COMPLETING claim and prepared obligations."
   *
   * THERE IS NO NEXT SWEEP. A sweep is woken by an elimination, and this method
   * is only ever reached once the field is down to its last player - so there
   * is no hand left to deal, nobody left to bust, and nothing left to wake it.
   * The release was a request that nothing was listening for, and the refusal
   * was therefore terminal: whatever the reason (the maintenance freeze, a
   * refused claim, an unreadable row, a transport blip) the event simply stopped
   * where it stood, with its winner unpaid and its status still RUNNING.
   *
   * This was found by reading the control flow, and no production incident is
   * attributed to it: a first pass DID read ten tournaments sitting at one
   * player and called them wedged, and a re-read seven minutes later found nine
   * of the ten already finished. That sample is retracted in the changelog. The
   * defect is the missing listener, which is visible without it.
   *
   * So the flag is read where the call was made. It is not a repair job (10.12)
   * and nothing here back-fills or compensates anything: the finish has not
   * happened yet, and this is the same work being asked for again the moment it
   * can succeed. The scheduler keeps one pending wake per tournament, so an
   * exit that already re-armed (the freeze branch does) coalesces with this.
   */
  private rearmIfTheFinishWasRefused(): void {
    if (this.tournamentFinished) return;
    /* THE RETRY GOES STRAIGHT BACK TO THE FINISH (2026-10-01).
       A refused finish has already spent this admission's budget (five
       attempts and the resolver against the finish lane, ~48 s), so
       completedStage(3) below advances the cursor PAST the finish stage.
       Without this rewind the re-armed admission ran stages 3..8, reset the
       cursor, and the finish was only asked again on the admission after
       that - two trips through a scheduler queue whose oldest wait was
       measured at 589-1,121 s between 14:30 and 14:52 UTC on 2026-10-01.
       Tournament 028268d1 was refused at 14:36:56 and paid at 15:04:23. The
       winner is owed the next admission, not the one after. The cursor's
       own fairness rule still holds: a rewind is applied once, and the
       interrupted stage gets the admission after it. */
    this.eliminationSweepCursor.rewindTo(FINISH_STAGE);
    /* THE RE-ARM KEEPS THE REFUSAL'S OWN DELAY (2026-10-07).
       This line used the fixed five seconds. The scheduler keeps the EARLIEST
       pending wake per tournament, so it overrode the doubled delay
       releaseFinishGuard had just asked for (2026-09-18,
       aRuleRefusalStopsAskingEveryFiveSeconds): every rule refusal went back
       to a five-second clock. Measured 2026-10-07: four Spins whose field can
       never settle (P0404 "no complete durable elimination sequence") asked
       about 2,900 times an hour for eighteen hours, ~313 ms of roster locks
       each. finishRetryDelayMs() is still the base five seconds for a
       transient refusal (deadlock, timeout) and for the first refusal of any
       kind, so the winner owed the next admission still gets it. */
    this.requestUrgentEliminationSweepAfter(this.finishRetryDelayMs());
  }

  // ── FINAL TABLE DEAL (2026-08-22 parity) ─────────────────────────────────
  protected finalTableDealHandled = false;
  /**
   * A durable deal commit whose operational tail still needs to finish.
   *
   * This is deliberately checked before finalTableDealHandled and
   * tournamentFinished. Those latches prevent a second money attempt; this
   * one keeps the non-money tail reachable until tables and seats are closed.
   */
  private committedFinalTableDealCleanupPending = false;
  private committedFinalTableDealReceipt: VerifiedTournamentCompletionReceipt | null = null;
  private committedFinishReceipt: VerifiedTournamentCompletionReceipt | null = null;
  private committedSatelliteReceipt: VerifiedSatelliteSettlementReceipt | null = null;
  private committedSatelliteQualifierReceipt: VerifiedSatelliteQualifierReceipt | null = null;
  /** A terminal result is important, but it may never hold seats/tables open. */
  private static readonly COMMITTED_BROADCAST_ATTEMPTS = 3;
  /** Long enough for a full live hand plus the guarantee and settlement calls. */
  private static readonly FINAL_TABLE_DEAL_PAUSE_MS = 15 * 60_000;
  private lastDealPollAt = 0;
  private proposalAuthorityObserved = false;
  private lastDealVoteCount = -1;
  private finalTableDealReview: {
    reviewId: string;
    tableId: string;
    engine: ServerTableEngine;
    proposalId: string | null;
    revision: string | null;
    closingReason?: 'stale' | 'expired' | 'cancelled';
    /** When this manager opened the review and parked its dealer. */
    openedAtMs?: number;
  } | null = null;

  /**
   * An open final-table deal review is a deliberate hold, by its own
   * authority and inside its own bound (2026-10-12). The review parks the
   * dealer for at most FINAL_TABLE_DEAL_PAUSE_MS while players read and vote;
   * past that bound plus the last-hand grace, or once it is closing, it is no
   * longer a reason to deal nothing. See TournamentManagerBase.
   */
  override deliberateDealingHold(nowMs: number): string | null {
    const inherited = super.deliberateDealingHold(nowMs);
    if (inherited) return inherited;
    const review = this.finalTableDealReview;
    if (
      review &&
      !review.closingReason &&
      review.openedAtMs !== undefined &&
      nowMs - review.openedAtMs <
        TournamentManagerEliminations.FINAL_TABLE_DEAL_PAUSE_MS +
          TournamentManagerBase.LAST_HAND_GRACE_MS
    ) {
      return 'final_table_deal_review';
    }
    return null;
  }

  protected override async continueOriginalTerminalRequest(): Promise<boolean> {
    const original = await readDurableTerminalRequest(this.tournamentId);
    if (!original) return false;
    // No table engine has been admitted yet. Retain the original request and
    // transfer only its generation, never reconstruct winners from new state.
    const request = await adoptDurableTerminalRequest(original);
    if (request.phase === 'closed') return false;
    const identity = request.identity;
    this.tournamentFinished = true;
    try {
      let cleaned: boolean;
      if (identity.kind === 'satellite_qualifiers') {
        const outcome = await resolveOriginalSatelliteQualifierOutcome(identity, request);
        if (outcome.kind === 'unreadable') throw new Error(outcome.failure);
        const receipt =
          outcome.kind === 'committed'
            ? outcome.receipt
            : await requestSatelliteQualifierReceipt(this.tournamentId, [...identity.qualifierIds]);
        cleaned = await this.cleanupCommittedSatelliteQualifiers(receipt);
      } else if (identity.kind === 'satellite') {
        const outcome = await resolveOriginalSatelliteOutcome(identity, request);
        if (outcome.state === 'unknown') throw new Error(outcome.reason);
        const receipt =
          outcome.state === 'committed'
            ? outcome.receipt
            : await requestSatelliteSettlementReceipt(
                this.tournamentId,
                identity.observedWinnerId!
              );
        cleaned = await this.cleanupCommittedSatellite(receipt);
      } else {
        const outcome = await resolveOriginalTerminalOutcome(identity, request);
        if (outcome.state === 'unknown') throw new Error(outcome.reason);
        const receipt =
          outcome.state === 'committed'
            ? outcome.receipt
            : await requestTournamentTerminalReceipt(
                this.tournamentId,
                identity.kind === 'places' ? 'places' : 'final_table_deal',
                identity.observedWinnerId,
                identity.kind === 'proposal_deal'
                  ? {
                      dealProposal: {
                        proposalId: identity.proposalId,
                        revision: identity.revision,
                      },
                    }
                  : identity.kind === 'legacy_deal'
                    ? { legacyDealAuthority: 'proposal_authority_not_active' }
                    : {}
              );
        cleaned =
          receipt.settlementMode === 'final_table_deal'
            ? await this.settleFinalTableDeal(receipt)
            : await this.cleanupCommittedTournament(receipt);
      }
      if (!cleaned && this.running) {
        // Startup has not registered the ordinary sweep yet. Only after a
        // verified committed receipt may its retained non-money tail enter
        // the existing scheduler; unknown settlement never admits gameplay.
        this.startEliminationChecker();
        this.requestUrgentEliminationSweepAfter(0);
      }
    } catch (error) {
      // A definite refusal has closed the original request under its lock.
      // The next admission may then rebuild gameplay; unknown stays durable.
      this.fenceUnknownTerminalOutcome('Tournament.original_terminal_continuation_stop_failed');
      reportError(error, 'Tournament.original_terminal_continuation_failed');
    }
    return true;
  }

  protected override async adoptCommittedTerminalOutcome(): Promise<boolean> {
    const lifecycle = this.captureLifecycleToken();
    if (!lifecycle || !this.lifecycleIsCurrent(lifecycle)) return false;
    try {
      const receipt = await readCommittedTournamentTerminalReceipt(this.tournamentId);
      if (!this.lifecycleIsCurrent(lifecycle) || !receipt) return false;
      const cleaned =
        receipt.settlementMode === 'final_table_deal'
          ? await this.settleFinalTableDeal(receipt)
          : await this.cleanupCommittedTournament(receipt);
      if (!cleaned && this.running)
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
      return true;
    } catch (error) {
      reportError(error, 'Tournament.external_terminal_receipt_unproven');
      return false;
    }
  }

  /**
   * Resume only the non-money tail of an already committed terminal receipt.
   *
   * Returning true means this admission belonged exclusively to terminal
   * cleanup. A failed attempt keeps the receipt in memory and schedules the
   * same manager through the shared causal scheduler; no payout RPC is called
   * again and no fleet watcher or reconciler is introduced.
   */
  private async resumeCommittedTerminalCleanup(): Promise<boolean> {
    let cleaned: boolean;
    if (this.committedFinalTableDealCleanupPending && this.committedFinalTableDealReceipt) {
      cleaned = await this.settleFinalTableDeal(this.committedFinalTableDealReceipt);
    } else if (this.committedFinishReceipt) {
      cleaned = await this.cleanupCommittedTournament(this.committedFinishReceipt);
    } else if (this.committedSatelliteReceipt) {
      cleaned = await this.cleanupCommittedSatellite(this.committedSatelliteReceipt);
    } else if (this.committedSatelliteQualifierReceipt) {
      cleaned = await this.cleanupCommittedSatelliteQualifiers(
        this.committedSatelliteQualifierReceipt
      );
    } else {
      return false;
    }

    if (!cleaned && this.running) {
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
    }
    return true;
  }

  /**
   * Deliver a committed, non-money outcome before terminal teardown.
   *
   * Realtime REST can fail transiently and `broadcast()` reports that as
   * `false`; ignoring the receipt permanently stranded the result card after
   * the manager stopped. Retry a small bounded number of times here. If every
   * attempt fails, physical cleanup still proceeds and TablePage reconstructs
   * the same result from the durable COMPLETED/player rows.
   */
  private async broadcastCommittedOutcome(eventType: string, payload: unknown): Promise<boolean> {
    for (
      let attempt = 1;
      attempt <= TournamentManagerEliminations.COMMITTED_BROADCAST_ATTEMPTS;
      attempt++
    ) {
      try {
        if (await this.broadcast(eventType, payload)) return true;
      } catch (error) {
        reportError(error, 'Tournament.committed_outcome_broadcast_threw', {
          tournamentId: this.tournamentId,
          eventType,
          attempt,
        });
      }
      if (attempt < TournamentManagerEliminations.COMMITTED_BROADCAST_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
      }
    }
    reportError(
      new Error(
        `[Tournament:${this.tournamentId.slice(0, 8)}] committed ${eventType} announcement exhausted ${TournamentManagerEliminations.COMMITTED_BROADCAST_ATTEMPTS} attempts; durable client recovery remains authoritative`
      ),
      'Tournament.committed_outcome_broadcast_exhausted',
      { tournamentId: this.tournamentId, eventType }
    );
    return false;
  }

  /**
   * The single non-money terminal tail for every durably committed finish.
   *
   * The immutable receipt already proves every database mutation. A transient
   * process-cleanup failure returns false with the manager alive and every
   * unresolved engine handle retained, allowing the cleanup-only branch to
   * retry without touching a payout function.
   */
  private async cleanupCommittedTablesAndManager(
    closedTableIds: readonly string[]
  ): Promise<boolean> {
    const tableIds = [...closedTableIds];
    const receiptTableIds = new Set(tableIds);
    if (
      receiptTableIds.size !== tableIds.length ||
      tableIds.some((tableId) => typeof tableId !== 'string' || tableId.length === 0)
    ) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] terminal receipt carried duplicate or empty table identity`
        ),
        'Tournament.committed_cleanup_receipt_table_identity_invalid'
      );
      return false;
    }

    let cleanupComplete = true;
    for (const tableId of this.tableEngines.keys()) {
      if (receiptTableIds.has(tableId)) continue;
      cleanupComplete = false;
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] retained manager-only engine ${tableId.slice(0, 8)} because the immutable terminal receipt does not own it`
        ),
        'Tournament.committed_cleanup_engine_provenance_missing'
      );
    }

    for (const tableId of tableIds) {
      const managerEngine = this.tableEngines.get(tableId);
      let released = false;
      if (managerEngine) {
        try {
          await managerEngine.stop();
          released = this.gameServer.unregisterTableEngine(tableId, managerEngine);
        } catch (error) {
          if (!managerEngine.hasReleasedProcessOwnership()) {
            reportError(error, 'Tournament.committed_cleanup_engine_stop_failed', { tableId });
          } else {
            // The immutable receipt makes the snapshot recovery-only, but a
            // rejected cleanup certificate must still be reported. Retire
            // only this exact generation after its process ownership is gone.
            reportError(error, 'Tournament.committed_cleanup_engine_stop_cleanup_failed', {
              tableId,
            });
            released = this.gameServer.unregisterTableEngine(tableId, managerEngine);
          }
        }
      }

      if (!released) {
        try {
          released = await this.gameServer.stopClosedTournamentTableEngine(tableId);
        } catch (error) {
          reportError(error, 'Tournament.committed_cleanup_engine_unregister_threw', { tableId });
        }
      }
      if (!released) {
        cleanupComplete = false;
        reportError(
          new Error(
            `[Tournament:${this.tournamentId.slice(0, 8)}] could not release the exact terminal engine owner for receipt table ${tableId.slice(0, 8)}`
          ),
          'Tournament.committed_cleanup_engine_unregister_failed'
        );
      }
    }

    if (!cleanupComplete) return false;

    try {
      await this.cleanupBroadcastChannel();
    } catch (error) {
      reportError(error, 'Tournament.committed_cleanup_channel_failed', {
        tournamentId: this.tournamentId,
      });
      return false;
    }
    this.tableEngines.clear();
    try {
      // This helper normally runs inside the manager's own tracked elimination
      // sweep. stop() applies its lifecycle fence and unregisters the scheduler
      // synchronously, then waits for every admitted sweep to unwind. Awaiting
      // it from this sweep would make each promise wait for the other forever
      // after the terminal receipt had already committed.
      void this.stop().catch((error) =>
        reportError(error, 'Tournament.committed_cleanup_manager_stop_failed', {
          tournamentId: this.tournamentId,
        })
      );
    } catch (error) {
      reportError(error, 'Tournament.committed_cleanup_manager_stop_failed', {
        tournamentId: this.tournamentId,
      });
      return false;
    }
    return true;
  }
  /** Announce one committed Bubble Promise from the immutable receipt. */
  private async announceCommittedBubble(
    receipt: VerifiedTournamentCompletionReceipt
  ): Promise<void> {
    const bubble = receipt.bubbleProtection;
    if (!bubble) return;
    await this.broadcastCommittedOutcome('bubble_protection_paid', {
      userId: bubble.userId,
      position: bubble.position,
      amount: bubble.amount,
    });
  }

  private retireCompletedCustodyAfterTerminalCleanup(receiptTournamentId: string): void {
    if (receiptTournamentId !== this.tournamentId) return;
    try {
      this.gameServer.retireCompletedF06CustodyMetadata(
        this.tournamentId,
        this,
        receiptTournamentId
      );
    } catch (error) {
      // Historical metadata cannot unwind a committed terminal receipt or its
      // successful physical cleanup. Unknown retirement keeps its custody.
      try {
        reportError(error, 'Tournament.completed_custody_metadata_retirement_failed', {
          tournamentId: this.tournamentId,
        });
      } catch {
        /* diagnostic failure cannot repeat terminal presentation */
      }
    }
  }

  /** Announce and close a normal place settlement, without moving money. */
  private async cleanupCommittedTournament(
    receipt: VerifiedTournamentCompletionReceipt
  ): Promise<boolean> {
    this.retireBlindClockAfterCommittedTerminal();
    this.tournamentFinished = true;
    this.committedFinishReceipt = receipt;

    const winnerPrize = receipt.winnerAmount;
    await this.broadcastCommittedOutcome('tournament_winner', {
      userId: receipt.winnerId,
      position: 1,
      prize: winnerPrize,
    });
    await this.announceCommittedBubble(receipt);

    const cleaned = await this.cleanupCommittedTablesAndManager(
      receipt.tableClosure.closedTableIds
    );
    if (cleaned) {
      this.retireCompletedCustodyAfterTerminalCleanup(receipt.tournamentId);
      this.committedFinishReceipt = null;
    } else if (this.running) {
      // The first failed terminal tail owns its continuation too. Completion
      // has no later hand to wake it, and tournamentFinished suppresses the
      // ordinary refused-finish rearm. Retry cleanup only, from this receipt.
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
    }
    return cleaned;
  }

  private observeCommittedSatelliteReceipt(
    receipt: VerifiedSatelliteSettlementReceipt | VerifiedSatelliteQualifierReceipt
  ): void {
    if (!receipt.awards?.length || !receipt.settledAt) return;
    this.observeSatelliteBoundary({
      kind: 'settlement',
      receiptVersion: receipt.receiptVersion,
      settledAt: receipt.settledAt,
      payoutIds: receipt.awards.map((a) => a.payoutId),
    });
  }

  /** Announce and close the one format-owned satellite settlement receipt. */
  private async cleanupCommittedSatellite(
    receipt: VerifiedSatelliteSettlementReceipt
  ): Promise<boolean> {
    this.observeCommittedSatelliteReceipt(receipt);
    this.retireBlindClockAfterCommittedTerminal();
    this.tournamentFinished = true;
    this.committedSatelliteReceipt = receipt;
    await this.broadcastCommittedOutcome('tournament_winner', {
      userId: receipt.winnerId,
      position: 1,
      prize: receipt.winnerAmount,
    });

    const cleaned = await this.cleanupCommittedTablesAndManager(
      receipt.sourceCloseout.sourceTableIds
    );
    if (cleaned) {
      this.retireCompletedCustodyAfterTerminalCleanup(receipt.tournamentId);
      this.committedSatelliteReceipt = null;
    } else if (this.running) {
      // The first failed terminal tail owns its continuation too. Completion
      // has no later hand to wake it, and tournamentFinished suppresses the
      // ordinary refused-finish rearm. Retry cleanup only, from this receipt.
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
    }
    return cleaned;
  }

  private async cleanupCommittedSatelliteQualifiers(
    receipt: VerifiedSatelliteQualifierReceipt
  ): Promise<boolean> {
    this.observeCommittedSatelliteReceipt(receipt);
    this.retireBlindClockAfterCommittedTerminal();
    this.tournamentFinished = true;
    this.committedSatelliteQualifierReceipt = receipt;
    /*
     * "ALL SEATS AWARDED" (Dan 2026-12-08). The finish is the moment every
     * seat is decided; the tables say so once. It goes out before
     * satellite_qualifiers, whose arrival moves each player to their result,
     * and only once per manager: a cleanup that failed and is retried from
     * the same receipt does not announce again (the client also keeps one
     * per tournament). Counts and values come from the verified receipt.
     */
    if (!this.satelliteSeatsAwardedAnnounced) {
      this.satelliteSeatsAwardedAnnounced = true;
      // A field smaller than the seats folds the left over into the last
      // seat (its position is a seat): there is no separate left-over place.
      const leftOver =
        receipt.remainder && receipt.remainder.position > receipt.ticketAwardCount
          ? receipt.remainder
          : null;
      await this.broadcastCommittedOutcome('satellite_seats_awarded', {
        tournamentId: this.tournamentId,
        seats: receipt.ticketAwardCount,
        targetId: receipt.targetId,
        leftOverPlace: leftOver?.position ?? null,
        leftOverValue: leftOver?.amount ?? null,
      });
    }
    await this.broadcastCommittedOutcome('satellite_qualifiers', {
      tournamentId: this.tournamentId,
      receiptVersion: receipt.receiptVersion,
      qualifierIds: receipt.qualifierIds,
      awards: receipt.awards,
      remainder: receipt.remainder,
      targetId: receipt.targetId,
    });
    const cleaned = await this.cleanupCommittedTablesAndManager(
      receipt.sourceCloseout.sourceTableIds
    );
    if (cleaned) {
      this.retireCompletedCustodyAfterTerminalCleanup(receipt.tournamentId);
      this.committedSatelliteQualifierReceipt = null;
    } else if (this.running)
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
    return cleaned;
  }

  /**
   * A SATELLITE THAT HAS BUSTED NOBODY IS NOT ASKED AGAIN UNDER THE WHOLE
   * FINISH LANE (2026-10-03).
   *
   * fn_get_satellite_qualifier_state is answered under the satellite finish
   * lane, which takes ca:tournament-finish-lane:v1 EXCLUSIVELY: every ordinary
   * Spin, Sit & Go and MTT finish on the platform (which holds that key
   * shared) drains before it and queues behind it. Every sweep of a cohort
   * satellite asked it at its finish stage, whatever woke the sweep. Read on
   * production 13:03-13:33 UTC on 2026-10-03: four running cohort satellites
   * with three eliminations between them in ten minutes asked ~6.7 times a
   * minute, each waiting a mean 3.3 s for the exclusive lane, and 96 finishes
   * waited a mean 3.6 s behind those asks (12 and 17 in the half hour before
   * the elimination scheduler stopped rationing sweeps).
   *
   * Only a bust can bring the field to its qualifier boundary: qualifying
   * needs the live field (playing, chips > 0) at or under the full-ticket
   * count, the ticket count is frozen with the prize pool, and nothing but a
   * hand that leaves a zero stack shrinks the field. Every such hand holds
   * the boundary first (onHandComplete -> holdSatelliteQualifierBoundary),
   * which advances the boundary generation. So an authoritative 'continuing'
   * answer, read while no boundary was held, with the field more than one
   * player above the ticket count, stays true for its generation: the sweep
   * reuses it instead of taking the lane again. Any held boundary, any other
   * state, a field within one player of the tickets, or five minutes, and
   * the serialized read runs exactly as before.
   */
  private satelliteContinuation: {
    generation: number;
    readAt: number;
    answer: 'legacy' | 'continue';
  } | null = null;
  static readonly SATELLITE_CONTINUATION_REUSE_MS = 5 * 60_000;

  /**
   * A SETTLEMENT THAT IS REFUSED THE SAME WAY EVERY SWEEP IS A FINANCIAL
   * INCIDENT, NOT A LOG LINE (2026-10-08).
   *
   * The qualifier settlement is asked once per elimination sweep, and a
   * refusal (P0404 / 55000: the database could not prove its own receipt)
   * answers 'pending', which holds the qualifier boundary - every table
   * parked, no hand dealt - and asks again on the next sweep. That is the
   * right answer for a refusal that can change (a seat write racing a table
   * break, a target still activating). It is the wrong SILENCE for one that
   * cannot: satellite 32190e8c "Sunday Deep Stack Satellite $25" was refused
   * with `has missing or extra obligation evidence` ~500 times between
   * 2026-10-07 17:38Z and 2026-10-08 11:05Z, three qualifiers unpaid, its
   * one table killed and rebuilt as a zombie every ten minutes, and nothing
   * but an error-reporter line per sweep said so. The receipt replay had a
   * defect (migration 20261008113442); the manager's job is to make sure a
   * defect like it is SEEN within minutes, not found by a human reading the
   * engine log the next morning.
   *
   * So a refusal is counted here. The first repeat raises a CRITICAL
   * financial alert (dedupe-keyed on the tournament so it is one incident,
   * not one per sweep) and the alert is refreshed every
   * SATELLITE_REFUSAL_ALERT_EVERY_MS for as long as the refusals continue.
   * A settlement that goes through clears the count. Nothing about the
   * retry itself changes: the boundary stays held and the next sweep asks
   * the door again, exactly as before.
   */
  private satelliteRefusals: {
    count: number;
    firstAt: number;
    lastAlertAt: number;
    message: string;
  } | null = null;
  static readonly SATELLITE_REFUSAL_ALERT_EVERY_MS = 10 * 60_000;
  static readonly SATELLITE_CONTENTION_GRACE_MS = 5 * 60_000;

  /** Busy-database refusals: the statement did not run to an answer. */
  static isContentionRefusal(message: string): boolean {
    return /canceling statement due to (?:statement|lock) timeout|deadlock detected|could not serialize access|could not obtain lock|\((?:57014|55P03|40001|40P01)\)/i.test(
      message
    );
  }

  private async recordSatelliteSettlementRefusal(
    error: SatelliteSettlementRefusedError,
    qualifierCount: number
  ): Promise<void> {
    const now = Date.now();
    const prior = this.satelliteRefusals;
    const refusals =
      prior && prior.message === error.message
        ? { ...prior, count: prior.count + 1 }
        : { count: 1, firstAt: now, lastAlertAt: 0, message: error.message };
    this.satelliteRefusals = refusals;
    if (refusals.count < 2) return;
    // A refusal the database gave because it was BUSY (statement or lock
    // timeout, deadlock victim, serialization failure) can change on the next
    // sweep, and usually does. Production 2026-11-18 19:22Z, satellite
    // 3f9f1ff2: two qualifier settlements ten seconds apart were cancelled
    // with 57014 while a Free Buy rebuy convoy (incident 075013fd) held the
    // tournament lanes; the critical alert said the event "cannot finish until
    // the refusal is fixed", and the third sweep settled all 20 qualifiers
    // eleven seconds later. Contention pages only once it has persisted for
    // SATELLITE_CONTENTION_GRACE_MS; any other refusal pages on its first
    // repeat, exactly as before.
    if (
      TournamentManagerEliminations.isContentionRefusal(refusals.message) &&
      now - refusals.firstAt < TournamentManagerEliminations.SATELLITE_CONTENTION_GRACE_MS
    )
      return;
    if (
      refusals.lastAlertAt > 0 &&
      now - refusals.lastAlertAt < TournamentManagerEliminations.SATELLITE_REFUSAL_ALERT_EVERY_MS
    )
      return;
    refusals.lastAlertAt = now;
    try {
      await raiseFinancialAlert(
        'critical',
        'Tournament.satellite_qualifiers_refused_repeatedly',
        `Satellite qualifier settlement refused ${refusals.count} times over ${Math.round(
          (now - refusals.firstAt) / 60_000
        )} min; the event is held at its qualifier boundary and cannot finish until the refusal is fixed`,
        {
          tournament_id: this.tournamentId,
          qualifier_count: qualifierCount,
          refusal_count: refusals.count,
          first_refused_at: new Date(refusals.firstAt).toISOString(),
          refusal: error.message,
        },
        `satellite-qualifiers-refused:${this.tournamentId}`,
        this.tournamentId
      );
    } catch (alertError) {
      reportError(alertError, 'Tournament.satellite_qualifiers_refused_alert_failed', {
        tournamentId: this.tournamentId,
      });
    }
  }

  /** The frozen full-ticket plan, not cash-remainder depth, owns this finish. */
  /**
   * True while a table break that has not been acknowledged names this table
   * as its source. Only the balance stage finishes such a break. The manager
   * that owns the durable break state answers; this base knows of none.
   */
  protected tableBreakOwnsSource(_tableId: string): boolean {
    return false;
  }

  private async checkSatelliteQualifierCompletion(): Promise<
    'legacy' | 'continue' | 'pending' | 'complete'
  > {
    if (!this.isCohortSatellite()) return 'legacy';
    // Every 'pending' names its reason. A boundary held past its bound pages
    // that reason (noteSatelliteBoundaryPending); nothing else reads it.
    const pending = (reason: string, blockedTable?: SatelliteBoundaryBlocker): 'pending' => {
      this.noteSatelliteBoundaryPending(reason, Date.now(), blockedTable);
      return 'pending';
    };
    if (!this.isRunning() || isMaintenanceFrozen() || !this.eliminationMutationAllowed())
      return pending('manager_not_running_or_frozen_or_out_of_budget');
    const known = this.satelliteContinuation;
    this.satelliteContinuation = null;
    if (
      known &&
      !this.satelliteQualifierBoundaryPending &&
      known.generation === this.satelliteQualifierBoundaryGeneration &&
      // A bust that did not hold the boundary does not move the generation,
      // so the reuse also needs the field still provably clear of its tickets.
      this.satelliteFieldIsFarFromItsTickets() &&
      Date.now() - known.readAt < TournamentManagerEliminations.SATELLITE_CONTINUATION_REUSE_MS
    ) {
      this.satelliteContinuation = known;
      return known.answer;
    }
    let readGeneration = this.satelliteQualifierBoundaryGeneration;
    let readAt = Date.now();
    let bustsAtRead = this.satelliteBustsReported;
    const readState = async (): ReturnType<typeof readSatelliteQualifierState> => {
      readGeneration = this.satelliteQualifierBoundaryGeneration;
      readAt = Date.now();
      // Captured BEFORE the read: a bust reported while it is in flight is
      // subtracted again even if the answer already excludes it (runs low).
      bustsAtRead = this.satelliteBustsReported;
      const answer = await readSatelliteQualifierState(this.tournamentId);
      // Record the watermark whenever the authority already proves the
      // boundary is unneeded (matches satelliteBoundaryIsUnneeded):
      //  - 'entry_open' while prize_pool_finalized is still false (bounded by
      //    same blind level and SATELLITE_ENTRY_OPEN_WATERMARK_MAX_AGE_MS), or
      //  - 'continuing' / 'unresolved' with qualifierIds (which exclude 0-chip
      //    players) strictly more than SATELLITE_BUBBLE_MARGIN above tickets.
      // Any answer at/inside the margin, 'qualifying', or completed withdraws
      // the watermark so every bust holds immediately.
      this.satelliteFieldWatermark =
        answer.state === 'entry_open'
          ? !this.prizePoolFinalized && this.tournamentCache?.prize_pool_finalized !== true
            ? {
                kind: 'entry_open',
                readAt,
                levelAtRead: this.currentLevel,
              }
            : null
          : (answer.state === 'continuing' || answer.state === 'unresolved') &&
              answer.qualifierIds.length >
                answer.fullTicketCount + TournamentManagerBase.SATELLITE_BUBBLE_MARGIN
            ? {
                kind: 'field',
                liveField: answer.qualifierIds.length,
                tickets: answer.fullTicketCount,
                readAt,
                bustsAtRead,
              }
            : null;
      return answer;
    };
    try {
      let state = await readState();
      const cleanCommitted = async (): Promise<boolean> => {
        const outcome = state.state;
        switch (outcome) {
          case 'completed':
            await this.cleanupCommittedSatelliteQualifiers(state.receipt);
            return true;
          case 'completed_single_winner':
            await this.cleanupCommittedSatellite(state.receipt);
            return true;
          case 'entry_open':
          case 'continuing':
          case 'qualifying':
          case 'unresolved':
            return false;
          default:
            outcome satisfies never;
            throw new Error('Unknown satellite qualifier outcome');
        }
      };
      // A receipt survives a lease change. Its retired reader cannot stop or announce for the successor.
      if (!this.isRunning()) return 'pending';
      if (await cleanCommitted()) return 'complete';
      if (!this.isRunning() || isMaintenanceFrozen() || !this.eliminationMutationAllowed())
        return pending('manager_not_running_or_frozen_or_out_of_budget_after_read');
      if (state.state === 'qualifying' && !this.satelliteQualifierBoundaryPending)
        this.holdSatelliteQualifierBoundary();

      /*
       * THE AUTHORITY, NOT THE PARK, LIFTS A BOUNDARY IT DOES NOT NEED
       * (2026-11-07, Satellite 30 cc250e58).
       *
       * A held boundary used to walk every table through the two-phase park
       * below whatever the first read said, and only then release. Each step
       * of that walk has a way to answer 'pending' - a dealer missing, a
       * dealer replaced, a retained original that never started, a table a
       * break has not closed - and each has frozen a satellite for hours,
       * because the boundary itself forbids the hand whose completion the
       * walk was waiting for (2026-09-28, 2026-10-12, 2026-11-05, 2026-11-06).
       *
       * The first read already settles the one question the boundary exists
       * to ask. entry_open: no ticket can be decided while the prize pool is
       * not finalized. continuing or unresolved with the live field more than
       * SATELLITE_BUBBLE_MARGIN above the tickets: no single hand can reach
       * them (satelliteBoundaryIsUnneeded). In both the boundary is lifted
       * here, before any table is asked to park, and the field deals. The
       * next bust re-holds it synchronously at hand completion if the field
       * has moved inside the margin, exactly as the watermark rule already
       * does. A field at or near its tickets, and a qualifying field, keep
       * the two-phase park and the settlement untouched.
       *
       * The release is generation-exact: a bust that held a newer boundary
       * during the read keeps it, and the next sweep reads again.
       */
      if (this.satelliteQualifierBoundaryPending && this.satelliteBoundaryIsUnneeded(state)) {
        if (!this.releaseSatelliteQualifierBoundary(readGeneration))
          return pending('boundary_held_again_during_authoritative_read');
      }

      if (this.satelliteQualifierBoundaryPending) {
        const generation = this.satelliteQualifierBoundaryGeneration;
        const currentBoundary = () =>
          this.isRunning() &&
          !isMaintenanceFrozen() &&
          this.eliminationMutationAllowed() &&
          generation === this.satelliteQualifierBoundaryGeneration;
        const inventory = await fetchAllRows<{ id: string }>(
          (cursor, pageSize) => {
            let query = supabase
              .from('tables')
              .select('id')
              .eq('tournament_id', this.tournamentId)
              .in('status', ['running', 'waiting'])
              .order('id', { ascending: true })
              .limit(pageSize);
            if (cursor !== null) query = query.gt('id', cursor);
            return query;
          },
          {
            label: 'Tournament.satellite_boundary_tables',
            pageAttempts: 1,
            shouldContinue: currentBoundary,
          }
        );
        if (!inventory.complete || !currentBoundary())
          return pending('table_inventory_unreadable_or_boundary_moved');
        if (inventory.rows.length === 0) return pending('no_running_or_waiting_table_rows');
        const tables = inventory.rows;
        const owned = tables.map((table: { id: string }) => ({
          tableId: table.id,
          engine: this.tableEngines.get(table.id),
        }));
        const heldPreparedOriginals = new Map<
          ServerTableEngine,
          { tableId: string; permit_id: string; hand_number: string }
        >();
        for (const { tableId, engine } of owned) {
          if (!this.isRunning() || isMaintenanceFrozen() || !this.eliminationMutationAllowed())
            return pending('manager_not_running_or_frozen_or_out_of_budget_while_parking');
          /*
           * A BREAK SOURCE THE BOUNDARY CANNOT PARK FINISHES ITS BREAK
           * (2026-10-12).
           *
           * A table break stops its source dealer before it closes the source
           * table, and the table row stays 'running' until that close commits.
           * If the close does not land (a statement timeout, a lost reply), the
           * source has no running dealer and can never park here, so this
           * answered 'pending' on every sweep. 'pending' resets the cursor to
           * the elimination stage, and the balance stage, the only code that
           * retries the close, was never reached again: the boundary waited for
           * the break and the break waited for the boundary.
           *
           * Production 2026-10-12: satellite 61961519 (Sunday Funday Six-Card
           * Closer Satellite), break 444d8b63 moved every player off table
           * c01b0657 at 23:52:12Z, fn_f06_close_break hit a statement timeout at
           * 23:52:21Z, and 9 players sat on table 4af8f60c dealt nothing for
           * over three hours while the sweep re-read the same two tables every
           * five seconds.
           *
           * The boundary stays held, so no hand is dealt; the sweep goes on to
           * the stage that owns the break (as for F06_SOURCE_EXCLUDED below),
           * and the next pass parks the tables that are left.
           */
          if (!engine?.isRunning() && this.tableBreakOwnsSource(tableId)) {
            this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
            return 'continue';
          }
          if (!engine) {
            // Registration can commit a new table while this boundary is held.
            // Returning pending before the later expansion stage strands its
            // durable admission receipt and every sibling waits for a dealer
            // that nobody starts. Consume the original capacity hand-off here
            // through its existing database authority and admit-before-ack path.
            // Keep the boundary held until a subsequent park edge proves the
            // complete field; an absent receipt or failed RPC grants nothing.
            this.noteEliminationSweepStep('checkDynamicTableExpansion');
            await this.checkDynamicTableExpansion();
            return pending(`table_${tableId}_has_no_dealer_yet`, {
              tableId,
              wake: 'table_admission',
            });
          }
          if (!engine?.isRunning() || this.gameServer.getTableEngine(tableId) !== engine)
            return pending(`table_${tableId}_dealer_stopped_or_replaced`, {
              tableId,
              engine,
              wake: 'dealer_admission',
            });
          // A retained original that never started is held at this same gate
          // and moves no chip until the boundary releases it; waiting for it
          // to empty was a circular wait (2026-11-05, Satellite 25 fbb86b2a).
          if (!(await engine.parkForTerminalCloseout(0))) {
            if (!engine.isPreparedOriginalHeldAtTerminalCloseout())
              return pending(`table_${tableId}_hand_in_flight`, {
                tableId,
                engine,
                wake: 'hand_completion',
              });
            const original = engine.getF06RetainedPermit()?.binding;
            if (!original?.permit_id || !original.hand_number)
              return pending(`table_${tableId}_held_original_has_no_permit_identity`, {
                tableId,
                engine,
                wake: 'original_custody_proof',
              });
            heldPreparedOriginals.set(engine, {
              tableId,
              permit_id: original.permit_id,
              hand_number: original.hand_number,
            });
          }
        }
        // All accepted writers and in-flight hands are drained now. The
        // second serialized read owns cohort membership for this boundary.
        state = await readState();
        if (!this.isRunning()) return 'pending';
        if (await cleanCommitted()) return 'complete';
        if (!this.isRunning() || isMaintenanceFrozen() || !this.eliminationMutationAllowed())
          return pending('manager_not_running_or_frozen_or_out_of_budget_after_second_read');
        if (generation !== this.satelliteQualifierBoundaryGeneration)
          return pending('boundary_held_again_during_second_read');
        /*
         * A field the second read proves clear of its tickets (entry open, or
         * more than the margin above them) is released below with no further
         * test: the dealer-identity and held-original proofs that follow
         * protect the PAYER, and no payer runs for a field that continues
         * (2026-11-07). Everything at or inside the margin keeps every proof.
         */
        const fieldContinues = this.satelliteBoundaryIsUnneeded(state);
        if (!fieldContinues) {
          const replaced = owned.find(
            ({ tableId, engine }) =>
              this.tableEngines.get(tableId) !== engine ||
              this.gameServer.getTableEngine(tableId) !== engine ||
              !engine?.isRunning()
          );
          if (replaced)
            return pending('dealer_stopped_or_replaced_during_second_read', {
              ...replaced,
              wake: 'dealer_admission',
            });
        }
        if (!fieldContinues && state.state === 'unresolved')
          return pending('field_unresolved_at_its_tickets');
        /*
         * A QUALIFYING FIELD SETTLES OVER A HAND THAT NEVER STARTED (2026-11-06).
         *
         * A continuing field releases a held original: its players are owed
         * that hand, and it plays the moment the boundary lifts. A qualifying
         * field used to answer 'pending' here instead, on every sweep, for as
         * long as the table held that original - and the table held it for
         * exactly as long as the boundary did, because the boundary forbids
         * starting it. Nothing else could move either one: a rebuild replays
         * the same retained original into the same wait. The satellite froze
         * with its winners decided.
         *
         * A held original is, by its own predicate, a hand that never started:
         * no card dealt, no blind posted, no chip moved, no writer in flight
         * (isPreparedOriginalHeldAtTerminalCloseout). The qualifier state the
         * settlement reads is the committed one, which that hand never touched,
         * so the field it would have been dealt to has already finished. Its
         * F06 permit cannot be cancelled as never_started (retention was
         * attempted, and fn_f06_cancel_prepared_hand refuses any permit with
         * retained start evidence), so it is disposed of the way every terminal
         * event disposes of a held original: the boundary keeps it held through
         * the settlement, and the committed cleanup stops its dealer and closes
         * its table without it ever starting.
         *
         * An entry-open field also continues: the authority has not finalized
         * its prize pool, so it must release the same unstarted original just
         * like a continuing field. Keeping it pending here makes the boundary
         * wait for a hand that the boundary itself forbids starting.
         *
         * Every held original must still be exactly that shape now, after the
         * second read; one that changed (it started, or lost its gate) keeps
         * the boundary for every field, exactly as before.
         */
        if (!fieldContinues) {
          for (const [engine, original] of heldPreparedOriginals) {
            const current = engine.getF06RetainedPermit()?.binding;
            if (
              !engine.isPreparedOriginalHeldAtTerminalCloseout() ||
              current?.permit_id !== original.permit_id ||
              current.hand_number !== original.hand_number
            )
              return pending('held_original_changed_shape_during_second_read', {
                tableId: original.tableId,
                engine,
                original,
                wake: 'original_custody_proof',
              });
          }
        }
        if (state.state === 'qualifying') {
          this.tournamentFinished = true;
          try {
            const receipt = await requestSatelliteQualifierReceipt(
              this.tournamentId,
              state.qualifierIds
            );
            if (!this.isRunning()) return 'pending';
            this.satelliteRefusals = null;
            await this.cleanupCommittedSatelliteQualifiers(receipt);
            return 'complete';
          } catch (error) {
            if (error instanceof TerminalPrepareBusyError) {
              // Keep every dealer parked; only the existing owner retries admission.
              this.tournamentFinished = false;
              this.requestUrgentEliminationSweepAfter(
                TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
              );
              return 'pending';
            }
            if (error instanceof SatelliteSettlementRefusedError) {
              this.tournamentFinished = false;
              reportError(error, 'Tournament.satellite_qualifiers_refused', {
                tournamentId: this.tournamentId,
                qualifierCount: state.qualifierIds.length,
              });
              await this.recordSatelliteSettlementRefusal(error, state.qualifierIds.length);
              /*
               * A TABLE BREAK THAT EXCLUDES A SOURCE IS FINISHED, NOT WAITED
               * ON (2026-09-28).
               *
               * `f06_source_guard` refuses the settlement's own seat and
               * registration writes (`F06_SOURCE_EXCLUDED`) while this event
               * still has a table break open on one of its tables. That break
               * is finished by exactly one thing: the balance stage, which
               * begins it, moves its members and retires its source. This
               * branch used to answer 'pending', and 'pending' resets the
               * sweep cursor to the elimination stage, so the balance stage
               * was never reached again: the settlement waited for the break
               * and the break waited for the settlement, with every table
               * parked for the qualifier boundary. Production 2026-09-28:
               * satellites b165b22f (break 8fea2a2b park_requested since
               * 23:25Z), 0e1d340e (break b7c61dda begun since 23:27Z) and
               * e8cc6c78 (break 5586c18d park_requested since 03:51Z) each had
               * every remaining player qualifying and sat frozen for 11 to 15
               * hours.
               *
               * The qualifier boundary stays held, so no hand is dealt; the
               * sweep only goes on to the stage that owns the break, and the
               * next pass asks the settlement door again. Every other refusal
               * keeps its old answer.
               */
              if (isTableBreakExclusion(error)) {
                this.requestUrgentEliminationSweepAfter(
                  TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS
                );
                return 'continue';
              }
              return pending(`qualifier_settlement_refused: ${error.message.slice(0, 160)}`);
            }
            reportError(error, 'Tournament.satellite_qualifiers_outcome_unknown');
            this.fenceUnknownTerminalOutcome('Tournament.satellite_qualifiers_stop_failed');
            try {
              await raiseFinancialAlert(
                'critical',
                'Tournament.satellite_qualifiers_outcome_unknown',
                'Satellite qualifier settlement outcome is unknown; the owning dealers remain fenced',
                { tournament_id: this.tournamentId, qualifier_ids: state.qualifierIds }
              );
            } catch (alertError) {
              reportError(alertError, 'Tournament.satellite_qualifiers_alert_failed');
            }
            return pending('qualifier_settlement_outcome_unknown_dealers_fenced');
          }
        }
        // A single-ticket event keeps the proven v2 payer and remains parked
        // while that payer certifies the last player. No fictitious cohort.
        if (
          state.state === 'continuing' &&
          state.fullTicketCount < 2 &&
          state.qualifierIds.length <= 1
        )
          return 'legacy';
        if (!this.releaseSatelliteQualifierBoundary(generation))
          return pending('boundary_release_refused_generation_moved');
      }
      if (state.state === 'unresolved') {
        /*
         * An unresolved answer far from the tickets is not a bubble question
         * (2026-11-07): a bust the elimination stage has not recorded yet, a
         * knockout still pending, a post-commit still finishing somewhere in
         * the event. Each of those has its own stage and its own alert; none
         * is decided by parking every table, and parking for one 47 players
         * from the tickets froze the whole event. Inside the margin the
         * field is held exactly as before.
         */
        if (this.satelliteBoundaryIsUnneeded(state)) return 'continue';
        this.holdSatelliteQualifierBoundary();
        return pending('field_unresolved_at_its_tickets');
      }
      const answer =
        state.state === 'continuing' && state.fullTicketCount < 2 ? 'legacy' : 'continue';
      if (
        state.state === 'continuing' &&
        state.qualifierIds.length > state.fullTicketCount + 1 &&
        !this.satelliteQualifierBoundaryPending &&
        readGeneration === this.satelliteQualifierBoundaryGeneration
      )
        this.satelliteContinuation = { generation: readGeneration, readAt, answer };
      return answer;
    } catch (error) {
      // An unreadable state can neither select winners nor release a bust
      // boundary. The existing manager continuation retains its work.
      // Nor can it vouch for the field: every bust holds until a fresh read.
      this.satelliteFieldWatermark = null;
      reportError(error, 'Tournament.satellite_qualifiers_state_unavailable');
      return pending(`qualifier_state_unreadable: ${describeError(error).slice(0, 160)}`);
    }
  }

  /**
   * FINAL TABLE DEAL (2026-08-22 parity). When the tournament opted in
   * (final_table_deal_enabled) and the field is down to one table
   * (remaining <= table_size), every remaining player may accept the exact current proposal through
   * the versioned deal authority. Proposal-bound unanimity executes the one terminal
   * receipt authority. The database preserves earned structure places,
   * divides the exact remainder by the parked stacks, settles every component,
   * closes every source seat/table, and commits COMPLETED as one transaction.
   * The engine performs presentation and exact process shutdown only after
   * that immutable receipt; it never performs a second durable write.
   *
   * Clients see the feature through the tournaments row realtime
   * (final_table_deal_enabled is on the row); the vote-count broadcast below
   * is the live tally for the Deal button.
   */
  /**
   * Resolve the one durable table that actually has live seats, then prove the
   * manager and GameServer maps name the same running engine instance.
   */
  private async authoritativeFinalTableDealEngine(): Promise<{
    tableId: string;
    engine: ServerTableEngine;
  } | null> {
    const { data: tables, error: tablesErr } = await supabase
      .from('tables')
      .select('id')
      .eq('tournament_id', this.tournamentId)
      .in('status', ['running', 'waiting']);
    if (tablesErr || !tables) return null;

    const tableIds = tables.map((row: { id: string }) => row.id).filter(Boolean);
    if (tableIds.length === 0) return null;
    const { data: seats, error: seatsErr } = await supabase
      .from('table_seats')
      .select('table_id')
      .in('table_id', tableIds)
      .is('left_at', null);
    if (seatsErr || !seats) return null;

    const occupiedTableIds = [...new Set(seats.map((seat: { table_id: string }) => seat.table_id))];
    if (occupiedTableIds.length !== 1) return null;
    const tableId = occupiedTableIds[0];
    const managerEngine = this.tableEngines.get(tableId);
    const serverEngine = this.gameServer.getTableEngine(tableId);
    if (!managerEngine || !serverEngine || managerEngine !== serverEngine) return null;
    try {
      return managerEngine.isRunning() ? { tableId, engine: managerEngine } : null;
    } catch {
      return null;
    }
  }

  /** Read the authoritative session, or claim its snapshot after a physical park. */
  private async readFinalTableDealConsensus(
    alive: ReadonlyArray<{ user_id: string }>,
    beginReviewId?: string
  ): Promise<FinalTableDealConsensus | 'proposal_authority_not_active' | null> {
    let result;
    try {
      result = beginReviewId
        ? await supabase.rpc('fn_begin_tournament_deal_review', {
            p_tournament_id: this.tournamentId,
            p_review_id: beginReviewId,
          })
        : await supabase.rpc('fn_get_tournament_deal_consensus', {
            p_tournament_id: this.tournamentId,
          });
    } catch {
      return null;
    }
    if (!result || typeof result !== 'object') return null;
    const { data, error } = result;
    if (
      !error &&
      data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      data.ok === false &&
      data.reason === 'proposal_authority_not_active'
    )
      return 'proposal_authority_not_active';
    if (
      error ||
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data) ||
      data.ok !== true ||
      typeof data.ready !== 'boolean' ||
      !Number.isSafeInteger(data.required) ||
      data.required < 0 ||
      !Array.isArray(data.voter_ids) ||
      !['none', 'requested', 'reviewing', 'completed', 'cancelled', 'expired'].includes(
        data.review_state
      )
    )
      return null;

    const noReview = data.review_state === 'none';
    if (data.reason === 'review_stale' && data.ready) return null;
    const stale = data.reason === 'review_stale';
    const reviewExpiresAt =
      typeof data.review_expires_at === 'string' ? Date.parse(data.review_expires_at) : NaN;
    if (noReview) {
      if (data.review_id !== null || data.review_expires_at !== null) return null;
    } else if (
      typeof data.review_id !== 'string' ||
      !UUID.test(data.review_id) ||
      !Number.isFinite(reviewExpiresAt)
    )
      return null;

    if (alive.some((player) => typeof player.user_id !== 'string' || !UUID.test(player.user_id)))
      return null;
    const aliveIds = new Set(alive.map((player) => player.user_id.toLowerCase()));
    if (aliveIds.size !== alive.length) return null;
    if (data.voter_ids.some((id: unknown) => typeof id !== 'string' || !UUID.test(id))) return null;
    const voters = new Set<string>(data.voter_ids.map((id: string) => id.toLowerCase()));
    if (
      voters.size !== data.voter_ids.length ||
      (!stale && [...voters].some((id) => !aliveIds.has(id)))
    )
      return null;
    if (
      data.review_state === 'reviewing' &&
      (data.required < 2 || (!stale && data.required !== alive.length))
    )
      return null;

    const hasProposal =
      typeof data.proposal_id === 'string' &&
      UUID.test(data.proposal_id) &&
      typeof data.revision === 'string' &&
      /^[0-9a-f]{64}$/.test(data.revision);
    if (data.review_state === 'reviewing') {
      if (!hasProposal || (data.ready && voters.size !== data.required)) return null;
    } else if (
      data.proposal_id !== null ||
      data.revision !== null ||
      voters.size !== 0 ||
      data.ready ||
      data.required !== 0
    )
      return null;
    return {
      reviewId: noReview ? null : data.review_id.toLowerCase(),
      reviewState: data.review_state,
      reviewExpiresAt: noReview ? null : reviewExpiresAt,
      stale,
      proposalId: hasProposal ? data.proposal_id.toLowerCase() : null,
      revision: hasProposal ? data.revision : null,
      voters,
      required: data.required,
      ready: data.ready,
    };
  }

  /** Close the exact pre-money review in the database before lifting its dealer fence. */
  private async closeFinalTableDealReview(
    reason: 'stale' | 'expired' | 'cancelled'
  ): Promise<boolean> {
    const review = this.finalTableDealReview;
    if (!review) return true;
    review.closingReason = reason;
    try {
      const { data, error } = await supabase.rpc('fn_close_tournament_deal_review', {
        p_tournament_id: this.tournamentId,
        p_review_id: review.reviewId,
        p_reason: reason,
      });
      if (!error && data?.ok === true && data.review_id === review.reviewId) {
        if (data.review_state === 'completed') {
          this.finalTableDealHandled = true;
          this.tournamentFinished = true;
          this.fenceUnknownTerminalOutcome(
            'Tournament.final_table_deal_review_completed_without_receipt'
          );
          return false;
        }
        if (
          (data.review_state === 'cancelled' || data.review_state === 'expired') &&
          data.proposal_id === null &&
          data.revision === null &&
          data.required === 0 &&
          data.ready === false &&
          Array.isArray(data.voter_ids) &&
          data.voter_ids.length === 0 &&
          typeof data.review_expires_at === 'string' &&
          Number.isFinite(Date.parse(data.review_expires_at))
        ) {
          const running = review.engine.isRunning();
          const ownsEngine =
            this.tableEngines.get(review.tableId) === review.engine &&
            this.gameServer.getTableEngine(review.tableId) === review.engine;
          if (running && !ownsEngine) {
            // The replacement owner must finish retiring this old dealer. Its
            // former manager may not restart a detached, still-running engine.
            this.requestUrgentEliminationSweepAfter(TournamentManagerBase.FINAL_TABLE_DEAL_POLL_MS);
            return false;
          }
          if (running) review.engine.releaseTerminalCloseoutPause();
          this.finalTableDealReview = null;
          this.requestUrgentEliminationSweepAfter(0);
          return true;
        }
      }
    } catch (error) {
      reportError(error, 'Tournament.final_table_deal_review_close_unavailable');
    }
    this.requestUrgentEliminationSweepAfter(TournamentManagerBase.FINAL_TABLE_DEAL_POLL_MS);
    return false;
  }

  /**
   * An explicit review request parks the exact dealer before players see and
   * accept a stable proposal. The shared scheduler checks consent while that
   * fence remains owned. Only database-confirmed closure can resume play.
   */
  protected async checkFinalTableDeal(): Promise<boolean> {
    if (this.committedFinalTableDealCleanupPending && this.committedFinalTableDealReceipt) {
      return this.settleFinalTableDeal(this.committedFinalTableDealReceipt);
    }
    if (this.finalTableDealHandled || this.tournamentFinished) return true;
    if (this.finalTableDealReview?.closingReason) {
      return this.closeFinalTableDealReview(this.finalTableDealReview.closingReason);
    }

    const t = this.tournamentCache as {
      status?: string;
      final_table_deal_enabled?: boolean;
      table_size?: number;
      variant?: string;
      tournament_type?: string;
      satellite_target_id?: string | null;
      satellite_target?: string | null;
    } | null;
    if (!t || t.final_table_deal_enabled !== true || t.status !== 'RUNNING') {
      return this.closeFinalTableDealReview('stale');
    }

    // A satellite has a separate whole-format receipt and can never enter the
    // cash prize-chop authority, regardless of which legacy marker identifies it.
    const isSatelliteDeal =
      String(t.variant ?? '').toLowerCase() === 'satellite' ||
      String(t.tournament_type ?? '').toUpperCase() === 'SATELLITE' ||
      Boolean(t.satellite_target_id || t.satellite_target);
    if (isSatelliteDeal) return this.closeFinalTableDealReview('stale');

    const now = Date.now();
    if (now - this.lastDealPollAt < 2_000) {
      if (!this.finalTableDealReview) return true;
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.FINAL_TABLE_DEAL_POLL_MS);
      return false;
    }
    this.lastDealPollAt = now;
    const tableSize = Math.max(2, Number(t.table_size) || 9);

    try {
      const { data: alive, error: aliveError } = await supabase
        .from('tournament_players')
        .select('user_id')
        .eq('tournament_id', this.tournamentId)
        .eq('status', 'playing');
      if (aliveError || !alive || alive.length < 2 || alive.length > tableSize) {
        return this.closeFinalTableDealReview('stale');
      }

      let consensus = await this.readFinalTableDealConsensus(alive);
      if (consensus === 'proposal_authority_not_active') {
        if (this.finalTableDealReview || this.proposalAuthorityObserved)
          return this.closeFinalTableDealReview('stale');
        return this.checkLegacyFinalTableDeal();
      }
      if (consensus) this.proposalAuthorityObserved = true;
      if (!consensus) {
        if (!this.finalTableDealReview) return true;
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.FINAL_TABLE_DEAL_POLL_MS);
        return false;
      }
      if (this.finalTableDealReview && consensus.reviewId !== this.finalTableDealReview.reviewId) {
        return this.closeFinalTableDealReview('stale');
      }
      if (!consensus.reviewId || !['requested', 'reviewing'].includes(consensus.reviewState)) {
        return this.closeFinalTableDealReview(
          consensus.reviewState === 'expired' ? 'expired' : 'cancelled'
        );
      }
      if (isMaintenanceFrozen() || this.isOnBreak() || this.handForHandActive) {
        return this.closeFinalTableDealReview('stale');
      }

      const held = await this.authoritativeFinalTableDealEngine();
      if (
        !held ||
        (this.finalTableDealReview &&
          (held.engine !== this.finalTableDealReview.engine ||
            held.tableId !== this.finalTableDealReview.tableId))
      )
        return this.closeFinalTableDealReview('stale');
      const { tableId, engine } = held;
      if (!this.finalTableDealReview) {
        this.finalTableDealReview = {
          reviewId: consensus.reviewId,
          tableId,
          engine,
          proposalId: consensus.proposalId,
          revision: consensus.revision,
          openedAtMs: Date.now(),
        };
        const parked = await engine.parkForTerminalCloseout(
          TournamentManagerEliminations.FINAL_TABLE_DEAL_PAUSE_MS
        );
        if (!parked) return this.closeFinalTableDealReview('stale');
        if (
          isMaintenanceFrozen() ||
          this.isOnBreak() ||
          this.handForHandActive ||
          this.tableEngines.get(tableId) !== engine ||
          this.gameServer.getTableEngine(tableId) !== engine ||
          !engine.isRunning()
        )
          return this.closeFinalTableDealReview('stale');
        const { data: parkedAlive, error: parkedAliveError } = await supabase
          .from('tournament_players')
          .select('user_id')
          .eq('tournament_id', this.tournamentId)
          .eq('status', 'playing');
        if (
          parkedAliveError ||
          !parkedAlive ||
          parkedAlive.length < 2 ||
          parkedAlive.length > tableSize
        ) {
          return this.closeFinalTableDealReview('stale');
        }
        consensus = await this.readFinalTableDealConsensus(
          parkedAlive,
          this.finalTableDealReview.reviewId
        );
        if (
          !consensus ||
          consensus === 'proposal_authority_not_active' ||
          consensus.reviewId !== this.finalTableDealReview.reviewId
        ) {
          return this.closeFinalTableDealReview('stale');
        }
        if (
          this.finalTableDealReview.proposalId &&
          (consensus.proposalId !== this.finalTableDealReview.proposalId ||
            consensus.revision !== this.finalTableDealReview.revision)
        )
          return this.closeFinalTableDealReview('stale');
        this.finalTableDealReview.proposalId = consensus.proposalId;
        this.finalTableDealReview.revision = consensus.revision;
      }
      if (consensus.reviewState !== 'reviewing') {
        return this.closeFinalTableDealReview(
          consensus.reviewState === 'expired' ? 'expired' : 'stale'
        );
      }
      if (
        consensus.stale ||
        consensus.proposalId !== this.finalTableDealReview.proposalId ||
        consensus.revision !== this.finalTableDealReview.revision
      ) {
        return this.closeFinalTableDealReview('stale');
      }
      if (consensus.reviewExpiresAt !== null && Date.now() >= consensus.reviewExpiresAt) {
        return this.closeFinalTableDealReview('expired');
      }
      const { voters } = consensus;
      if (voters.size !== this.lastDealVoteCount) {
        this.lastDealVoteCount = voters.size;
        await this.broadcast('final_table_deal_votes', {
          votes: voters.size,
          required: consensus.required,
          review_id: consensus.reviewId,
          review_state: consensus.reviewState,
          proposal_id: consensus.proposalId,
          revision: consensus.revision,
        });
      }
      if (!consensus.ready) {
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.FINAL_TABLE_DEAL_POLL_MS);
        return false;
      }

      this.finalTableDealHandled = true;
      this.tournamentFinished = true;
      try {
        return await this.completeFinalTableDealAtBoundary(tableId, engine, tableSize, consensus);
      } catch (err) {
        const committedReceipt =
          err instanceof TerminalSettlementCommittedError
            ? err.receipt
            : this.committedFinalTableDealReceipt;
        if (!committedReceipt && err instanceof TerminalPrepareBusyError) {
          this.finalTableDealHandled = false;
          this.tournamentFinished = false;
          this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
          return false;
        }
        if (!committedReceipt && err instanceof TerminalSettlementNotSentError) {
          // Shutdown closed the finish lanes before this deal reached the
          // database: nothing was sent, nothing committed. The players' deal
          // review stays exactly as it is for the next engine, which asks again.
          this.finalTableDealHandled = false;
          this.tournamentFinished = false;
          return false;
        }
        const outcomeUnknown = err instanceof TerminalSettlementOutcomeUnknownError;
        const provenRefusal = err instanceof TerminalSettlementRefusedError;
        if (committedReceipt) {
          this.committedFinalTableDealReceipt = committedReceipt;
          this.committedFinalTableDealCleanupPending = true;
          reportError(err, 'Tournament.final_table_deal_committed_tail_failed');
          return this.settleFinalTableDeal(committedReceipt);
        }
        if (!provenRefusal) {
          this.fenceUnknownTerminalOutcome('Tournament.final_table_deal_manager_stop_failed');
          const alertCode = outcomeUnknown
            ? 'Tournament.final_table_deal_outcome_unknown'
            : 'Tournament.final_table_deal_unclassified_failure';
          reportError(err, alertCode);
          try {
            await raiseFinancialAlert(
              'critical',
              alertCode,
              outcomeUnknown
                ? 'Final-table deal may have committed, but its immutable terminal receipt could not be resolved. The tournament manager and every dealer were fenced.'
                : 'Final-table deal failed without a proven pre-commit refusal. The tournament manager and every dealer were fenced until the terminal result is resolved.',
              {
                tournament_id: this.tournamentId,
                outcome_unknown: outcomeUnknown,
                error: err instanceof Error ? err.message : String(err),
              }
            );
          } catch (alertError) {
            reportError(alertError, 'Tournament.final_table_deal_alert_failed', {
              tournamentId: this.tournamentId,
              alertCode,
            });
          }
          return false;
        }

        // Only the serialized resolver or an explicit pre-RPC boundary check
        // may prove that no terminal transaction committed and lift the gate.
        this.finalTableDealHandled = false;
        this.tournamentFinished = false;
        await this.closeFinalTableDealReview('stale');
        reportError(err, 'Tournament.final_table_deal_refused');
        return false;
      }
    } catch (err) {
      reportError(err, 'Tournament.final_table_deal_poll_failed');
      if (!this.tournamentFinished) await this.closeFinalTableDealReview('stale');
      return false;
    }
  }

  /**
   * Re-prove the unanimous deal only after the engine has installed its hard
   * between-hands gate. The terminal RPC is the first and only money writer.
   */
  private async completeFinalTableDealAtBoundary(
    tableId: string,
    engine: ServerTableEngine,
    tableSize: number,
    expectedConsensus: FinalTableDealConsensus
  ): Promise<boolean> {
    const parked = await engine.parkForTerminalCloseout(
      TournamentManagerEliminations.FINAL_TABLE_DEAL_PAUSE_MS
    );
    if (!parked) {
      throw new TerminalSettlementRefusedError(
        `Final-table deal could not prove a durable, fully settled hand boundary for ${tableId}`
      );
    }
    if (
      isMaintenanceFrozen() ||
      this.isOnBreak() ||
      this.handForHandActive ||
      this.tableEngines.get(tableId) !== engine ||
      this.gameServer.getTableEngine(tableId) !== engine ||
      !engine.isRunning()
    ) {
      throw new TerminalSettlementRefusedError('Final-table deal engine authority changed');
    }

    const { data: alive, error: aliveError } = await supabase
      .from('tournament_players')
      .select('user_id, chips')
      .eq('tournament_id', this.tournamentId)
      .eq('status', 'playing');
    if (
      aliveError ||
      !alive ||
      alive.length < 2 ||
      alive.length > tableSize ||
      alive.some(
        (player: { user_id?: string | null; chips?: number | string | null }) =>
          !player.user_id || !Number.isFinite(Number(player.chips)) || Number(player.chips) <= 0
      )
    ) {
      throw new TerminalSettlementRefusedError('Final-table deal live stack snapshot is invalid');
    }

    const consensus = await this.readFinalTableDealConsensus(alive);
    if (
      consensus === 'proposal_authority_not_active' ||
      !consensus?.ready ||
      consensus.reviewState !== 'reviewing' ||
      consensus.reviewId !== expectedConsensus.reviewId ||
      consensus.stale ||
      consensus.reviewExpiresAt === null ||
      Date.now() >= consensus.reviewExpiresAt ||
      !consensus.proposalId ||
      !consensus.revision ||
      consensus.proposalId !== expectedConsensus.proposalId ||
      consensus.revision !== expectedConsensus.revision ||
      isMaintenanceFrozen() ||
      this.isOnBreak() ||
      this.handForHandActive ||
      this.tableEngines.get(tableId) !== engine ||
      this.gameServer.getTableEngine(tableId) !== engine ||
      !engine.isRunning()
    ) {
      throw new TerminalSettlementRefusedError('Final-table deal unanimity or authority changed');
    }

    const receipt = await requestTournamentTerminalReceipt(
      this.tournamentId,
      'final_table_deal',
      null,
      { dealProposal: { proposalId: consensus.proposalId, revision: consensus.revision } }
    );
    const aliveUsers = new Set(alive.map((player: { user_id: string }) => player.user_id));
    const payoutShapeIsExact =
      receipt.dealShares.length === alive.length &&
      receipt.dealShares.every(
        (share) => aliveUsers.has(share.userId) && Number.isFinite(share.amount) && share.amount > 0
      );
    if (!payoutShapeIsExact) {
      throw new TerminalSettlementCommittedError(
        receipt,
        'Committed final-table receipt did not match the physically parked live roster'
      );
    }

    this.committedFinalTableDealReceipt = receipt;
    this.committedFinalTableDealCleanupPending = true;
    return this.settleFinalTableDeal(receipt);
  }

  /** Pre-cutover behavior, reachable only after authoritative inactivity. */
  private async checkLegacyFinalTableDeal(): Promise<boolean> {
    if (this.committedFinalTableDealCleanupPending && this.committedFinalTableDealReceipt) {
      return this.settleFinalTableDeal(this.committedFinalTableDealReceipt);
    }
    if (this.finalTableDealHandled || this.tournamentFinished) return true;

    const t = this.tournamentCache as {
      status?: string;
      final_table_deal_enabled?: boolean;
      table_size?: number;
      variant?: string;
      tournament_type?: string;
      satellite_target_id?: string | null;
      satellite_target?: string | null;
    } | null;
    if (!t || t.final_table_deal_enabled !== true || t.status !== 'RUNNING') return true;

    // A satellite has a separate whole-format receipt and can never enter the
    // cash prize-chop authority, regardless of which legacy marker identifies it.
    const isSatelliteDeal =
      String(t.variant ?? '').toLowerCase() === 'satellite' ||
      String(t.tournament_type ?? '').toUpperCase() === 'SATELLITE' ||
      Boolean(t.satellite_target_id || t.satellite_target);
    if (isSatelliteDeal) return true;

    const tableSize = Math.max(2, Number(t.table_size) || 9);

    try {
      const { data: alive, error: aliveError } = await supabase
        .from('tournament_players')
        .select('user_id')
        .eq('tournament_id', this.tournamentId)
        .eq('status', 'playing');
      if (aliveError || !alive || alive.length < 2 || alive.length > tableSize) return true;

      const { data: votes, error: votesError } = await supabase
        .from('tournament_deal_votes')
        .select('user_id')
        .eq('tournament_id', this.tournamentId);
      if (votesError || !votes) return true;

      const voters = new Set(votes.map((vote: { user_id: string }) => vote.user_id));
      if (voters.size !== this.lastDealVoteCount) {
        this.lastDealVoteCount = voters.size;
        await this.broadcast('final_table_deal_votes', {
          votes: voters.size,
          required: alive.length,
        });
      }
      if (!alive.every((player: { user_id: string }) => voters.has(player.user_id))) return true;
      if (isMaintenanceFrozen() || this.isOnBreak() || this.handForHandActive) return false;

      const held = await this.authoritativeFinalTableDealEngine();
      if (!held) return false;

      this.finalTableDealHandled = true;
      this.tournamentFinished = true;
      const { tableId, engine } = held;
      try {
        return await this.completeLegacyFinalTableDealAtBoundary(tableId, engine, tableSize);
      } catch (err) {
        const committedReceipt =
          err instanceof TerminalSettlementCommittedError
            ? err.receipt
            : this.committedFinalTableDealReceipt;
        if (!committedReceipt && err instanceof TerminalPrepareBusyError) {
          this.finalTableDealHandled = false;
          this.tournamentFinished = false;
          this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
          return false;
        }
        if (!committedReceipt && err instanceof TerminalSettlementNotSentError) {
          // Shutdown closed the finish lanes before this deal reached the
          // database: nothing was sent, nothing committed. The players' deal
          // review stays exactly as it is for the next engine, which asks again.
          this.finalTableDealHandled = false;
          this.tournamentFinished = false;
          return false;
        }
        const outcomeUnknown = err instanceof TerminalSettlementOutcomeUnknownError;
        const provenRefusal = err instanceof TerminalSettlementRefusedError;
        if (committedReceipt) {
          this.committedFinalTableDealReceipt = committedReceipt;
          this.committedFinalTableDealCleanupPending = true;
          reportError(err, 'Tournament.final_table_deal_committed_tail_failed');
          return this.settleFinalTableDeal(committedReceipt);
        }
        if (!provenRefusal) {
          this.fenceUnknownTerminalOutcome('Tournament.final_table_deal_manager_stop_failed');
          const alertCode = outcomeUnknown
            ? 'Tournament.final_table_deal_outcome_unknown'
            : 'Tournament.final_table_deal_unclassified_failure';
          reportError(err, alertCode);
          try {
            await raiseFinancialAlert(
              'critical',
              alertCode,
              outcomeUnknown
                ? 'Final-table deal may have committed, but its immutable terminal receipt could not be resolved. The tournament manager and every dealer were fenced.'
                : 'Final-table deal failed without a proven pre-commit refusal. The tournament manager and every dealer were fenced until the terminal result is resolved.',
              {
                tournament_id: this.tournamentId,
                outcome_unknown: outcomeUnknown,
                error: err instanceof Error ? err.message : String(err),
              }
            );
          } catch (alertError) {
            reportError(alertError, 'Tournament.final_table_deal_alert_failed', {
              tournamentId: this.tournamentId,
              alertCode,
            });
          }
          return false;
        }

        // Only the serialized resolver or an explicit pre-RPC boundary check
        // may prove that no terminal transaction committed and lift the gate.
        engine.releaseTerminalCloseoutPause();
        this.finalTableDealHandled = false;
        this.tournamentFinished = false;
        reportError(err, 'Tournament.final_table_deal_refused');
        return false;
      }
    } catch (err) {
      reportError(err, 'Tournament.final_table_deal_poll_failed');
      return false;
    }
  }

  /**
   * Re-prove the unanimous deal only after the engine has installed its hard
   * between-hands gate. The terminal RPC is the first and only durable writer.
   */
  private async completeLegacyFinalTableDealAtBoundary(
    tableId: string,
    engine: ServerTableEngine,
    tableSize: number
  ): Promise<boolean> {
    const parked = await engine.parkForTerminalCloseout(
      TournamentManagerEliminations.FINAL_TABLE_DEAL_PAUSE_MS
    );
    if (!parked) {
      throw new TerminalSettlementRefusedError(
        `Final-table deal could not prove a durable, fully settled hand boundary for ${tableId}`
      );
    }
    if (
      isMaintenanceFrozen() ||
      this.isOnBreak() ||
      this.handForHandActive ||
      this.tableEngines.get(tableId) !== engine ||
      this.gameServer.getTableEngine(tableId) !== engine ||
      !engine.isRunning()
    ) {
      throw new TerminalSettlementRefusedError('Final-table deal engine authority changed');
    }

    const { data: alive, error: aliveError } = await supabase
      .from('tournament_players')
      .select('user_id, chips')
      .eq('tournament_id', this.tournamentId)
      .eq('status', 'playing');
    if (
      aliveError ||
      !alive ||
      alive.length < 2 ||
      alive.length > tableSize ||
      alive.some(
        (player: { user_id?: string | null; chips?: number | string | null }) =>
          !player.user_id || !Number.isFinite(Number(player.chips)) || Number(player.chips) <= 0
      )
    ) {
      throw new TerminalSettlementRefusedError('Final-table deal live stack snapshot is invalid');
    }

    const { data: votes, error: votesError } = await supabase
      .from('tournament_deal_votes')
      .select('user_id')
      .eq('tournament_id', this.tournamentId);
    const voters = new Set((votes ?? []).map((vote: { user_id: string }) => vote.user_id));
    if (
      votesError ||
      !votes ||
      voters.size !== alive.length ||
      !alive.every((player: { user_id: string }) => voters.has(player.user_id)) ||
      isMaintenanceFrozen() ||
      this.isOnBreak() ||
      this.handForHandActive ||
      this.tableEngines.get(tableId) !== engine ||
      this.gameServer.getTableEngine(tableId) !== engine ||
      !engine.isRunning()
    ) {
      throw new TerminalSettlementRefusedError('Final-table deal unanimity or authority changed');
    }

    const receipt = await requestTournamentTerminalReceipt(
      this.tournamentId,
      'final_table_deal',
      null,
      { legacyDealAuthority: 'proposal_authority_not_active' }
    );
    const aliveUsers = new Set(alive.map((player: { user_id: string }) => player.user_id));
    const payoutShapeIsExact =
      receipt.dealShares.length === alive.length &&
      receipt.dealShares.every(
        (share) => aliveUsers.has(share.userId) && Number.isFinite(share.amount) && share.amount > 0
      );
    if (!payoutShapeIsExact) {
      throw new TerminalSettlementCommittedError(
        receipt,
        'Committed final-table receipt did not match the physically parked live roster'
      );
    }

    this.committedFinalTableDealReceipt = receipt;
    this.committedFinalTableDealCleanupPending = true;
    return this.settleFinalTableDeal(receipt);
  }

  /** Present and shut down a final-table deal strictly from its stored receipt. */
  private async settleFinalTableDeal(
    receipt: VerifiedTournamentCompletionReceipt
  ): Promise<boolean> {
    this.retireBlindClockAfterCommittedTerminal();
    this.tournamentFinished = true;
    this.finalTableDealHandled = true;
    this.committedFinalTableDealReceipt = receipt;
    this.committedFinalTableDealCleanupPending = true;

    const payoutRows = [...receipt.dealShares]
      .sort((a, b) => a.place - b.place)
      .map((share) => ({
        user_id: share.userId,
        amount: share.amount,
        rank: share.place,
      }));
    await this.broadcastCommittedOutcome('final_table_deal', {
      payouts: payoutRows,
      chipLeader: receipt.winnerId,
    });
    await this.announceCommittedBubble(receipt);

    const cleaned = await this.cleanupCommittedTablesAndManager(
      receipt.tableClosure.closedTableIds
    );
    if (cleaned) {
      this.retireCompletedCustodyAfterTerminalCleanup(receipt.tournamentId);
      this.committedFinalTableDealCleanupPending = false;
      this.committedFinalTableDealReceipt = null;
    } else if (this.running) {
      // The first failed terminal tail owns its continuation too. Completion
      // has no later hand to wake it, and tournamentFinished suppresses the
      // ordinary refused-finish rearm. Retry cleanup only, from this receipt.
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
    }
    return cleaned;
  }
  /**
   * One record, never a retry: the terminal authority refused this manager's
   * parameters against its stored receipt and the receipt could not be read
   * back. Names the tournament, what was observed and what is stored.
   */
  private async reportTerminalReceiptDisagreement(
    error: TerminalSettlementDisagreementError
  ): Promise<void> {
    reportError(error, 'Tournament.atomic_finish_receipt_disagreement');
    try {
      await raiseFinancialAlert(
        'critical',
        'Tournament.atomic_finish_receipt_disagreement',
        `Tournament ${this.tournamentId} has a stored terminal receipt that disagrees with this manager's finish parameters, and the receipt could not be adopted. The manager stood down without retrying. ${error.message}`,
        {
          tournament_id: this.tournamentId,
          observed_settlement_mode: error.observed.settlementMode,
          observed_winner_id: error.observed.winnerId,
          stored_settlement_mode: error.stored?.settlementMode ?? null,
          stored_winner_id: error.stored?.winnerId ?? null,
          proven_refusal: true,
          outcome_unknown: false,
        }
      );
    } catch (alertErr) {
      reportError(alertErr, 'Tournament.atomic_finish_alert_failed');
    }
  }

  /** The receipt won over this process's observation; say so once, then continue from the receipt. */
  private async reportAdoptedTerminalReceipt(
    observedWinnerId: string,
    receipt: VerifiedTournamentCompletionReceipt
  ): Promise<void> {
    const message =
      `[Tournament:${this.tournamentId.slice(0, 8)}] adopted the stored terminal receipt ` +
      `(${receipt.settlementMode}, winner ${receipt.winnerId.slice(0, 8)}) over this manager's ` +
      `observed winner ${observedWinnerId.slice(0, 8)}; no money moved on this process's view`;
    reportError(new Error(message), 'Tournament.atomic_finish_receipt_adopted');
    try {
      await raiseFinancialAlert('warning', 'Tournament.atomic_finish_receipt_adopted', message, {
        tournament_id: this.tournamentId,
        observed_winner_id: observedWinnerId,
        stored_winner_id: receipt.winnerId,
        stored_settlement_mode: receipt.settlementMode,
      });
    } catch (alertErr) {
      reportError(alertErr, 'Tournament.atomic_finish_alert_failed');
    }
  }

  protected async finishTournament(winnerId: string): Promise<void> {
    // A committed receipt makes this cleanup-only work. It must remain
    // reachable ahead of every local latch and maintenance admission guard.
    if (this.committedFinishReceipt) {
      await this.cleanupCommittedTournament(this.committedFinishReceipt);
      return;
    }
    if (this.committedSatelliteReceipt) {
      await this.cleanupCommittedSatellite(this.committedSatelliteReceipt);
      return;
    }
    // This manager holds service_role, which the database maintenance trigger
    // intentionally exempts. Do not enter the only terminal settlement RPC
    // while the platform freeze is active. A decided event has no later hand
    // or elimination to wake it, so make the deferral visible and explicitly
    // re-arm the same bounded manager work after the thaw.
    //
    // THE LAST HAND PAYS (2026-10-03). Between the :53 announcement and a
    // reserve before :55 the tables are finishing their hands and the database
    // freeze is not armed; an event that hand decided settles now. This read
    // used isMaintenanceFrozen(), so every event decided after :53 waited for
    // the thaw (~:00:30) with its winner unpaid. See freezeState. A satellite
    // keeps the full freeze: its settlement can admit a seat into a running
    // target, and every seat door is closed from the announcement.
    const terminalIdentity = this.tournamentCache as {
      variant?: string;
      tournament_type?: string;
      satellite_target_id?: string | null;
      satellite_target?: string | null;
    } | null;
    const terminalIsSatellite =
      String(terminalIdentity?.variant ?? '').toLowerCase() === 'satellite' ||
      String(terminalIdentity?.tournament_type ?? '').toUpperCase() === 'SATELLITE' ||
      Boolean(terminalIdentity?.satellite_target_id || terminalIdentity?.satellite_target);
    if (terminalIsSatellite ? isMaintenanceFrozen() : isTerminalSettlementFrozen()) {
      console.log(
        `[Tournament:${this.tournamentId.slice(0, 8)}] finish deferred: the platform is frozen for the maintenance break; resuming after the thaw`
      );
      this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
      return;
    }
    if (this.tournamentFinished) return;

    const tournament = this.tournamentCache as {
      variant?: string;
      tournament_type?: string;
      satellite_target_id?: string | null;
      satellite_target?: string | null;
    } | null;
    if (!tournament) {
      reportError(
        new Error(
          `[Tournament:${this.tournamentId.slice(0, 8)}] terminal settlement refused without a loaded tournament identity`
        ),
        'Tournament.finish_identity_unavailable'
      );
      return;
    }

    this.tournamentFinished = true;
    const releaseFinishGuard = (): void => {
      this.tournamentFinished = false;
      // The classified refusal chooses the delay. A deadlock or a timeout keeps
      // TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS; a rule refusal doubles
      // away from it to a cap, because asking again in five seconds cannot
      // change a rule. See noteFinishRefusal.
      this.requestUrgentEliminationSweepAfter(this.finishRetryDelayMs());
    };
    console.log(
      `[Tournament:${this.tournamentId.slice(0, 8)}] FINALIZING... candidate winner: ${winnerId.slice(0, 8)}`
    );

    const isSatelliteFinish =
      String(tournament.variant ?? '').toLowerCase() === 'satellite' ||
      String(tournament.tournament_type ?? '').toUpperCase() === 'SATELLITE' ||
      Boolean(tournament.satellite_target_id || tournament.satellite_target);

    if (isSatelliteFinish) {
      let receipt: VerifiedSatelliteSettlementReceipt;
      try {
        receipt = await this.processSatelliteAwards(tournament, winnerId);
      } catch (satErr) {
        if (satErr instanceof TerminalPrepareBusyError) {
          this.tournamentFinished = false;
          this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
          return;
        }
        const provenRefusal = satErr instanceof SatelliteSettlementRefusedError;
        const outcomeUnknown =
          satErr instanceof SatelliteSettlementOutcomeUnknownError || !provenRefusal;
        if (!provenRefusal) {
          this.fenceUnknownTerminalOutcome(
            'Tournament.atomic_satellite_finish_manager_stop_failed'
          );
        }
        const alertIsNew = this.noteFinishRefusal(provenRefusal, satErr);
        const message =
          `[Satellite:${this.tournamentId.slice(0, 8)}] atomic terminal settlement ` +
          `${provenRefusal ? 'refused' : 'has an unresolved outcome'}: ` +
          `${satErr instanceof Error ? satErr.message : String(satErr)}`;
        reportError(
          satErr instanceof Error ? satErr : new Error(message),
          outcomeUnknown
            ? 'Tournament.atomic_satellite_finish_outcome_unknown'
            : 'Tournament.atomic_satellite_finish_refused'
        );
        try {
          await this.alertFinishRefusalOnce(
            alertIsNew,
            'critical',
            outcomeUnknown
              ? 'Tournament.atomic_satellite_finish_outcome_unknown'
              : 'Tournament.atomic_satellite_finish_refused',
            message,
            {
              tournament_id: this.tournamentId,
              winner_id: winnerId,
              outcome_unknown: outcomeUnknown,
              proven_refusal: provenRefusal,
              error: (satErr instanceof Error ? satErr.message : String(satErr)).slice(0, 2048),
              error_name: satErr instanceof Error ? satErr.name.slice(0, 128) : 'NonError',
            }
          );
        } catch (alertErr) {
          reportError(alertErr, 'Tournament.atomic_satellite_finish_alert_failed');
        }
        if (provenRefusal) releaseFinishGuard();
        return;
      }

      this.committedSatelliteReceipt = receipt;
      this.clearFinishRefusalStreak();
      await this.cleanupCommittedSatellite(receipt);
      return;
    }

    let receipt: VerifiedTournamentCompletionReceipt;
    try {
      receipt = await requestTournamentTerminalReceipt(this.tournamentId, 'places', winnerId);
    } catch (settlementErr) {
      if (settlementErr instanceof TerminalPrepareBusyError) {
        // Every prepare rolled back on a held lock, before any payer call.
        // Retain the current manager and its existing causal finish wake.
        this.tournamentFinished = false;
        this.requestUrgentEliminationSweepAfter(TournamentManagerBase.UNRESOLVED_BUST_RETRY_MS);
        return;
      }
      if (settlementErr instanceof TerminalSettlementDisagreementError) {
        // The database holds a receipt this request contradicts and the
        // receipt could not be adopted. Nothing about that is transient:
        // one alert names the disagreement, and this manager stands down.
        // It is neither re-armed (that was the 5,575-replay loop of
        // 2026-09-10) nor treated as an unknown outcome.
        this.fenceUnknownTerminalOutcome('Tournament.atomic_finish_disagreement_stop_failed');
        await this.reportTerminalReceiptDisagreement(settlementErr);
        return;
      }
      const provenRefusal = settlementErr instanceof TerminalSettlementRefusedError;
      if (settlementErr instanceof TerminalSettlementNotSentError) {
        // Shutdown closed the finish lanes before this finish reached the
        // database: nothing committed, so it is neither a refusal to count nor
        // an alert to raise. The next engine finishes the event.
        releaseFinishGuard();
        return;
      }
      const outcomeUnknown =
        settlementErr instanceof TerminalSettlementOutcomeUnknownError || !provenRefusal;
      // Fencing is synchronous; an unavailable alert writer cannot defer it.
      if (!provenRefusal) {
        this.fenceUnknownTerminalOutcome('Tournament.atomic_finish_manager_stop_failed');
      }
      const alertIsNew = this.noteFinishRefusal(provenRefusal, settlementErr);
      if (provenRefusal) {
        // Counted by a bounded reason so a rule can say WHY finishes are
        // failing, not only that they are (see engineInstruments).
        tournamentFinishRefusalsTotal.inc(1, {
          reason: classifyFinishRefusal((settlementErr as Error).message),
        });
      }
      reportError(
        settlementErr,
        outcomeUnknown
          ? 'Tournament.atomic_finish_outcome_unknown'
          : 'Tournament.atomic_finish_refused'
      );
      try {
        await this.alertFinishRefusalOnce(
          alertIsNew,
          'critical',
          outcomeUnknown
            ? 'Tournament.atomic_finish_outcome_unknown'
            : 'Tournament.atomic_finish_refused',
          outcomeUnknown
            ? 'Tournament completion may have committed but its immutable receipt could not be resolved. Every table engine was stopped.'
            : 'Tournament completion was definitively refused before commit and remains eligible for a corrected retry.',
          {
            tournament_id: this.tournamentId,
            winner_id: winnerId,
            outcome_unknown: outcomeUnknown,
            proven_refusal: provenRefusal,
            error: (settlementErr instanceof Error
              ? settlementErr.message
              : String(settlementErr)
            ).slice(0, 2048),
            error_name:
              settlementErr instanceof Error ? settlementErr.name.slice(0, 128) : 'NonError',
          }
        );
      } catch (alertErr) {
        reportError(alertErr, 'Tournament.atomic_finish_alert_failed');
      }
      if (provenRefusal) releaseFinishGuard();
      return;
    }

    this.committedFinishReceipt = receipt;
    this.clearFinishRefusalStreak();
    if (receipt.winnerId.toLowerCase() !== winnerId.toLowerCase()) {
      // The stored receipt was adopted over this manager's own observation.
      // The money is already right (the receipt is the immutable settlement);
      // what needs a record is that this process read the field wrong.
      await this.reportAdoptedTerminalReceipt(winnerId, receipt);
    }
    const winnerPrize = receipt.winnerAmount;
    console.log(
      `[Tournament:${this.tournamentId.slice(0, 8)}] COMPLETE - winner ${receipt.winnerId.slice(0, 8)} received ${winnerPrize}`
    );
    await this.cleanupCommittedTournament(receipt);
  }

  // ── Implemented by TournamentManager (layer 3/3) ──
  protected shouldYieldSweepForParkedBoundaryBalance(): boolean {
    return false;
  }

  /**
   * Make the gap-balance move of every fenced source already parked at its
   * hand boundary, from inside the sweep that holds the manager. Called at
   * the top of every stage before balanceStage and between two busts of one
   * recorded batch. TournamentManager implements it; a manager with no
   * balancer has nothing parked.
   */
  protected async serveParkedBoundaryBalanceWithinSweep(): Promise<void> {}

  protected abstract checkTableBalance(): Promise<TournamentBalanceProgress | void>;
  protected abstract processSatelliteAwards(
    tournament: any,
    winnerId: string
  ): Promise<VerifiedSatelliteSettlementReceipt>;
  protected abstract checkDynamicTableExpansion(): Promise<boolean>;
  protected abstract admitCommittedCapacityTables(): Promise<void>;
}
