import { hitRunHandsRemaining } from './ChipContinuity.js';
import {
  isBigPot,
  orbitHandsOwed,
  shouldBankTheWin,
  startingStackFor,
} from '../services/HorseBankTheWin.js';
import {
  ceilingExitKeepsTheGame,
  horseCashStackCeilingChips,
} from '../services/HorseCashStackCeiling.js';
import { horseCashStackCeilingBBFrom } from './runtimeSettings/apply.js';
import { publicMemoryDomainFromRules } from './HorsePublicMemoryDomain.js';
import { noteFire } from './BrainTelemetry.js';
import { isMaximumHorseCashStake } from '../services/HorseBehavior.js';
import { PostHandStageTiming } from './PostHandStageTiming.js';
import { readCommittedSeatStacks } from './committedSeatStackRead.js';
import {
  observeCommittedHandRiverValue,
  type RiverValueAuditInput,
} from './HorseRiverValueAudit.js';
import { publishSettledTournamentHand } from './settledTournamentStandings.js';
import { assertDiamondAcceptedHand } from '../domain/DiamondCashBoundary.js';
import { diamondCashJackpotVerdict } from './diamondCashJackpot.js';
import { diamondCashRakeFactsFor } from './diamondCashRakeFacts.js';
import { pendingSeatMoves, type PendingSeatMove } from '../services/supabase/seatMoves.js';
import { bindToProcessRoot } from '../services/supabase/dataActorContext.js';
import { runWithEventDbPriority } from '../services/supabase/eventDatabaseBulkhead.js';
import { getTournamentBrainContextSnapshot } from '../services/TournamentBrainContext.js';
/**
 * ServerTableEngine, layer 6/8 — the HAND_COMPLETE settlement pipeline and post-hand tasks.
 *
 * Split out of the 5,623-line `src/engine/ServerTableEngine.ts` monolith on
 * 2026-08-08 (every deploy tool in this pipeline caps a single file at ~50 KB).
 * Behavior is preserved line-for-line: the only edits are module boundaries,
 * `private` widened to `protected` across the split, and `abstract`
 * declarations for the hooks each layer calls on the layer below.
 */

import { randomUUID } from 'node:crypto';
import { HandController } from './HandController.js';
import { TimeBankEngine } from './TimeBankEngine.js';
import { DisconnectEngine } from './DisconnectEngine.js';
import { AtomicStackService, type StackSettlement } from './AtomicStackService.js';
import { StraddleEngine } from './StraddleEngine.js';
import { integrityFeed } from '../integrity/IntegrityFeed.js';
import type { HandHistoryRow } from '../integrity/HandEventAdapter.js';
import { computeSevenDeuceBounties } from './SevenDeuceBounty.js';
import {
  getFullRakeConfig,
  detectBBJHit,
  detectBBJNearMiss,
  detectMiniBBJHit,
  detectMiniBBJNearMiss,
  getTierIdForBB,
} from '../config/RakeConfig.js';
import type { BBJDetectionResult } from '../config/RakeConfig.js';
import { maybeArmed } from '../services/supabase/bbjDrillRegistry.js';
import { isDeterministicHandCommitSqlError } from '../services/supabase/handHistory.js';
import {
  loadTable,
  persistTimeBanks,
  reconcileTableSeatCount,
  autoRebuyHorse,
  readHorseTopUpBatch,
  processLeavePending,
  logBBJCollection,
  logInsuranceSettlement,
  logHandHistory,
  processBBJPayout,
  processMiniBBJPayout,
  processHandPostCommitObligations,
  recordBBJNearMiss,
  resolveJackpotSiblingClubIds,
  supabase,
} from '../services/supabase.js';
import type { HandEvent, SeatedPlayer } from '../types.js';
import * as EngineMetrics from '../observability/engineInstruments.js';
import { v5 as uuidv5 } from 'uuid';
import { reportError, describeError } from '../services/errorReporter.js';
import { shouldReportPostCommitAttempt } from './postCommitRetryReport.js';
import { raiseFinancialAlert } from '../services/financialAlerts.js';
import { queueUnbankedFee } from '../services/FeeReconciler.js';
import { selectRevealedShowdownResults } from './revealedShowdown.js';
import { ServerTableEngineDealing } from './ServerTableEngineDealing.js';
import { ServerTableEngineBase } from './ServerTableEngineBase.js';
import { atRebuyStopLoss, horseRebuyAmount } from '../services/HorseRebuyPolicy.js';
import {
  cappedAutoTopUp,
  horseAutoTopUpWanted,
  isPlo5Variant,
} from '../services/HorseTopUpStyle.js';
import { bankrollEvent } from '../services/HorseBankrollTelemetry.js';
import { buildTableTalkInput, speakAtTheFelt } from '../services/HorseTableTalk.js';
import { gestureAfterHand } from '../services/HorseTableGestures.js';
import {
  buildDailyMissionHandEvents,
  handRecordsDailyMissionEvents,
} from './dailyMissionEvents.js';
import { checkTournamentChipConservation } from './tournamentChipConservation.js';
import { checkTournamentWholeChips, describeFractionalSeats } from './tournamentWholeChips.js';
import { isMaintenanceFrozen } from '../maintenance/freezeState.js';
import { INSTANCE_ID } from '../services/tableLease.js';
import { handStackBefore, requireHandSeatGeneration } from './handSeatGeneration.js';
import { anonymousSeatName } from './presentation/anonymousSeat.js';
import {
  LeavePendingDiagnostic,
  type LeavePendingAttempt,
} from '../observability/LeavePendingDiagnostic.js';

/**
 * A chip is two decimal places, everywhere it is stored (#3358).
 *
 * `table_seats.stack` is numeric(15,2) and rounds on write, but the SAME
 * numbers travel into `hand_history.players[].stack` (jsonb, no scale) and
 * from there into `club_member_table_state.last_stack` and
 * `club_member_daily_stats.profit`, which are unscaled and had 720 and 1,328
 * non-cent rows respectively. Every stack mutation in this file goes through
 * here.
 */
const cents = (n: number): number => {
  if (!Number.isFinite(n)) throw new Error('Stack money must be finite before cent rounding');
  const rounded = Math.round(n * 100) / 100;
  if (!Number.isFinite(rounded)) {
    throw new Error('Stack money overflowed the finite cent boundary');
  }
  return rounded;
};

/**
 * How long the FELT TILE's offer stays up. Since 2026-11-01 this no longer
 * bounds purchasability at all — revealRabbitHunt serves any hand whose
 * persisted runout still exists (`rabbit_hunt_offers`, pruned after a day),
 * which is what lets the hand replayer buy a previous hand. This constant
 * only stamps `expires_at` on the room broadcast, so the tile on the felt
 * comes down after its impulse beat instead of squatting on the HUD slot;
 * the replayer is the way back in after that.
 */
const RABBIT_HUNT_OFFER_TTL_MS = 90_000;
/**
 * THE ONE-DAY LIMIT IS ENFORCED HERE, NOT ONLY BY THE PRUNE (Dan 2026-11-02:
 * "Verify the one-day limit is enforced by the purchase/read authority, not
 * merely the ten-minute cleanup job"). A saved run-out older than this is
 * never read back for a purchase or a re-open, whether or not
 * sp_prune_rabbit_hunt_offers has deleted it yet. Matches the client's
 * RABBIT_HUNT_REPLAY_RETENTION_MS and fn_rabbit_hunt_replay_status.
 */
export const RABBIT_HUNT_SAVED_RETENTION_MS = 86_400_000;

/**
 * HOW LONG A PREDECESSOR KEEPS TRYING TO FINISH ITS OWN ENVELOPE (2026-09-12).
 *
 * The post-commit envelope is authorized by the durable hand receipt, not by a
 * dealer lease - `processHandPostCommitObligations` says so in its own contract
 * and the database enforces it with a per-table `pg_advisory_xact_lock`, a
 * `SELECT ... FOR UPDATE` and an `already_completed` early return. So an engine
 * whose 20-second proof lapsed mid-settlement is still entitled to finish the
 * work it committed, and the ONLY reason to stop is that somebody else should
 * take over.
 *
 * Somebody else always can: the outbox row is authoritative and the projection
 * worker is its successor. This budget is therefore not a safety limit, it is a
 * handover time. Five seconds is one projection-worker poll interval, so the
 * successor is already awake by the time this gives up, and it is short enough
 * that a drain cannot hold the dealing loop's next-hand barrier for long.
 *
 * It bounds ONLY the post-fence case. While the engine can still mutate, the
 * barrier stays exactly as unbounded as it has always been - see the loop in
 * postHandTasks - because capping a healthy retry would file the critical alert
 * on hands that were about to succeed, which is the defect
 * `aDetectorMayNotCryWolf` was written for.
 */
const POST_COMMIT_DRAIN_BUDGET_MS = 5_000;

/** What settlement needs from the hand's own controller, read before any await. */
export interface OriginalHandFacts {
  blinds: ReturnType<HandController['getBlindSnapshot']> | null;
  allInRunoutWitness: ReturnType<HandController['getAllInRunoutWitness']>;
}

export abstract class ServerTableEngineSettlement extends ServerTableEngineDealing {
  /**
   * Stack and payout values are money authority. JavaScript's NaN/Infinity
   * arithmetic is contagious, while `value || 0` silently turns NaN into a
   * different balance. Quarantine this engine generation before either can
   * enter the next hand or overwrite a durable seat.
   */
  private requireFiniteStackMoney(value: number, operation: string, userId: string): number {
    if (Number.isFinite(value)) return value;
    this.killForRestart('non_finite_stack_money');
    throw new Error(
      `Non-finite stack money refused during ${operation} for ${userId} at table ${this.tableId}`
    );
  }

  /**
   * RABBIT HUNT — the paid reveal. Dan 2026-08-25.
   *
   * "The rabbit hunt should pop up when the action is completed, no matter if
   *  it's pre flop, on the flop, on the turn, or on the river... these should
   *  ONLY APPEAR TO THE PLAYER WHO CLICKED the rabbit hunt. VIP members get 100
   *  rabbit hunts a month for free, and they cost 5 diamonds each after that."
   *
   * Every one of those words is enforced HERE rather than on the client, because
   * the previous implementation enforced none of them anywhere: the five cards
   * went out in a room-wide broadcast the instant the hand ended, and the client
   * decided on its own whether to bill. The cards were free to anyone who opened
   * devtools, and visible to every opponent.
   *
   * Order matters: every free check runs BEFORE the charge, so a request that
   * was never going to be honoured cannot take a player's diamonds. Payment is
   * the last gate, and the cards are returned only on its success.
   */
  public async revealRabbitHunt(
    userId: string,
    handNumber?: number
  ): Promise<{
    success: boolean;
    error?: string;
    cards?: import('../types.js').Card[];
    board_length?: number;
    source?: string;
    diamonds_spent?: number;
    diamonds_remaining?: number | null;
    vip_remaining?: number | null;
    uses_remaining?: number | null;
  }> {
    const hand = handNumber ?? this.handCount;
    // PREVIOUS HANDS ARE PURCHASABLE (Dan 2026-11-01): "if you are looking at
    // a 'previous hand' you can 'rabbit hunt' or run out the board's cards
    // that would have been there." The in-memory map still serves the felt
    // tile's impulse window, but it holds only the last two hands and dies
    // with the engine instance — so every captured runout is ALSO persisted
    // to the RLS-sealed `rabbit_hunt_offers` table (no policies; the cards
    // leave the server only through this method, after payment). A hand the
    // map no longer holds is looked up there, which is what lets the hand
    // replayer buy a run-out long after the felt window closed. The 90-second
    // refusal ("That Hand Is Too Old To Rabbit Hunt") is gone on purpose:
    // retention is one day from the moment the run-out was saved, enforced
    // by loadPersistedRabbitOffer (RABBIT_HUNT_SAVED_RETENTION_MS) and backed
    // by the table's prune (sp_prune_rabbit_hunt_offers). Every other
    // gate — table toggle, board length, dealt-in, payment, free re-open —
    // is below and unchanged.
    const memoryOffer = this.rabbitHuntOffers.get(hand);
    const offer = memoryOffer ?? (await this.loadPersistedRabbitOffer(hand, userId));

    if (!offer) {
      return { success: false, error: 'Rabbit Hunt Is No Longer Available For That Hand' };
    }
    // THE FELT WINDOW vs A PREVIOUS HAND (Dan 2026-11-01: "both of these
    // features are VIP only"). The felt tile's own impulse purchase - the
    // NEWEST offer, inside its 90-second beat - stays open to every player,
    // exactly as it has been since 2026-08-25. Anything else is the
    // previous-hand feature: an older hand, an aged offer, or a hand only the
    // persisted table still holds - and that is sold to VIPs only. The gate
    // itself sits below, after the free re-open, so a reveal the player
    // already OWNS re-shows free whatever their membership is today.
    let newestOfferedHand = -Infinity;
    for (const offeredHand of this.rabbitHuntOffers.keys()) {
      if (offeredHand > newestOfferedHand) newestOfferedHand = offeredHand;
    }
    const feltWindowPurchase =
      !!memoryOffer &&
      hand === newestOfferedHand &&
      Date.now() - memoryOffer.offeredAt <= RABBIT_HUNT_OFFER_TTL_MS;
    if ((this.tableInfo as { allow_rabbit_hunt?: boolean })?.allow_rabbit_hunt === false) {
      return { success: false, error: 'Rabbit Hunt Is Disabled At This Table' };
    }
    if (offer.boardLength >= 5) {
      // The whole board already ran out; there is nothing unseen to sell.
      return { success: false, error: 'The Board Already Ran Out' };
    }
    if (!offer.eligible.has(userId)) {
      return { success: false, error: 'You Were Not Dealt Into That Hand' };
    }

    const cards = offer.cards.slice(0, Math.max(0, 5 - offer.boardLength));
    if (cards.length === 0) {
      return { success: false, error: 'No Cards Remain To Reveal' };
    }

    // Already bought this hand: return the same cards, charge nothing. A dropped
    // response or a double tap must never bill twice for one reveal.
    if (offer.revealed.has(userId)) {
      return { success: true, cards, board_length: offer.boardLength, source: 'already_revealed' };
    }
    if (!feltWindowPurchase && !(await this.callerHasActiveVip(userId))) {
      // VIP-only, checked BEFORE any charge like every other free gate. The
      // profiles read fails CLOSED: on a lookup fault a previous hand is
      // refused rather than sold, and the felt window is never affected.
      return { success: false, error: 'Rabbit Hunting A Previous Hand Is A VIP Feature' };
    }
    if (this.rabbitHuntInFlight.has(userId)) {
      // Keep concurrent taps from duplicating work while the first RPC runs.
      // The durable request ID below also protects payment if its response is
      // lost and a later tap retries after this in-memory guard is released.
      return { success: false, error: 'Rabbit Hunt Is Already Loading' };
    }
    this.rabbitHuntInFlight.add(userId);

    // VIP monthly pool -> purchased packs -> 5 diamonds. Engine-only RPC: a
    // player's own JWT cannot execute it, which is what stops a client from
    // simply not calling it.
    let charge: Record<string, unknown> | null = null;
    try {
      // A timeout can follow a committed charge. Reuse the durable receipt for
      // this player/table/hand, including after an engine instance changes.
      const requestId = uuidv5(
        JSON.stringify([
          'club-arena.rabbit-hunt.v1',
          this.tableId.toLowerCase(),
          hand,
          userId.toLowerCase(),
        ]),
        uuidv5.URL
      );
      const { data, error } = await supabase.rpc('fn_consume_rabbit_hunt_v2', {
        p_user_id: userId,
        p_request_id: requestId,
      });
      if (error) throw error;
      charge = (data ?? null) as Record<string, unknown> | null;
    } catch (err) {
      reportError(err, 'ServerTableEngine.rabbit_hunt_charge_error');
      return { success: false, error: 'Could Not Complete Purchase' };
    } finally {
      // Released on EVERY path, including the throw above. Leaving it held would
      // lock this player out of rabbit hunt for the life of the engine.
      this.rabbitHuntInFlight.delete(userId);
    }

    if (!charge || charge.success !== true) {
      // Name the reason. "Could Not Complete Purchase" for every refusal left
      // the player unable to tell a shortfall from an outage, and support
      // unable to tell either from a broken RPC.
      const reason = String(charge?.error ?? '');
      const message =
        reason === 'insufficient_diamonds'
          ? 'Not Enough Diamonds'
          : reason === 'unknown user'
            ? 'Your Account Could Not Be Verified'
            : 'Could Not Complete Purchase';
      return {
        success: false,
        error: message,
        diamonds_remaining:
          charge?.diamonds_remaining != null ? Number(charge.diamonds_remaining) : null,
      };
    }

    // Mark the reveal before the audit write. Billing has succeeded and the
    // in-flight guard has been released; an await before this line would let a
    // second request slip between those states and call the billing RPC again.
    offer.revealed.add(userId);

    // `rabbit_hunt_reveals` is the metadata-only production ledger for this
    // path; it never carries cards. (`rabbit_hunt_offers` DOES carry the cards
    // — deliberately, since 2026-11-01, for the previous-hand replayer — but
    // that table is RLS-on with NO policies, written and read only by the
    // engine, so persisting the runout is not the 2026-08-25 broadcast leak:
    // nothing in it reaches a client except through this method, paid.)
    // Payment has already committed its durable receipt in the consumption
    // RPC. This metadata write is not a payment gate: even a stalled insert
    // must not hold back cards the player has bought. Start it immediately,
    // capture this hand's fields before yielding, and report both returned
    // errors and rejected requests. It never joins the next-hand barrier.
    this.detachTableWork(
      'rabbit_hunt_reveal_log',
      bindToProcessRoot(async () => {
        try {
          const { error: revealLogError } = await supabase.from('rabbit_hunt_reveals').insert({
            user_id: userId,
            table_id: this.tableId,
            hand_number: hand,
            charged: Number(charge.diamonds_spent ?? 0),
          });
          if (revealLogError) throw revealLogError;
        } catch (err) {
          reportError(err, 'ServerTableEngine.rabbit_hunt_reveal_log_error');
        }
      })()
    );

    return {
      success: true,
      cards,
      board_length: offer.boardLength,
      source: String(charge.source ?? ''),
      diamonds_spent: Number(charge.diamonds_spent ?? 0),
      diamonds_remaining:
        charge.diamonds_remaining != null ? Number(charge.diamonds_remaining) : null,
      vip_remaining: charge.vip_remaining != null ? Number(charge.vip_remaining) : null,
      // A purchased-pack reveal spends neither diamonds nor a VIP use, so
      // without this the player burned one of a pack they paid for and the UI
      // said nothing at all. The RPC has always returned it.
      uses_remaining: charge.uses_remaining != null ? Number(charge.uses_remaining) : null,
    };
  }

  /**
   * What a rabbit hunt costs in diamonds, read from `feature_pricing` so a
   * repricing in the dashboard reaches the button without a deploy — which is
   * the promise the migration makes and the client was not keeping: it rendered
   * a hardcoded 5 from FEATURE_PRICING while the charge came from the table.
   *
   * Cached for the life of the engine. A price change reaches players as tables
   * turn over, and the CHARGE is always the live row regardless of this value,
   * so the worst case is a stale label on a long-running table, never a
   * mischarge.
   */
  /**
   * Claim a single armed Bad Beat Jackpot drill for this hand, and turn it
   * into a detection result built from the REAL showdown (BBJ phase 4.1).
   *
   * Returns null unless an operator armed this exact table and the arm has not
   * already fired. The claim is one atomic UPDATE in the database, so a
   * forgotten arm fires once and two engines racing the same hand cannot both
   * win it.
   *
   * NOTHING HERE CHOOSES A CARD. The loser and the winner are whoever actually
   * sat down and actually showed down, the board is the board that was dealt,
   * and the pot is the pot that was played for. Only the verdict is injected.
   */
  private async claimBBJDrill(
    dealtInPlayerIds: string[],
    variant: string,
    handNumber: number
  ): Promise<{ kind: 'main' | 'mini'; result: BBJDetectionResult } | null> {
    /* Refuse before claiming, never after. An arm burned on a hand that cannot
       produce a payout is an operator arming again and wondering why. */
    if (this.currentHandShowdownResults.length < 2) return null;
    if (this.currentHandWinnerIds.length < 1) return null;

    /* ASK THE CHEAP QUESTION FIRST. Without this the claim RPC ran on every
       contested showdown - 137,923 round trips in twenty-four hours, measured
       on production, every one of them answering "no" - on an engine that is
       one core. The registry is one query a minute per process; this is a Set
       lookup. It can only ever DELAY a drill, never cause one: the atomic
       claim below is still the only thing that fires one. */
    if (!(await maybeArmed(this.tableId))) return null;

    const winnerId = this.currentHandWinnerIds[0];
    const winner = this.currentHandShowdownResults.find((r) => r.userId === winnerId);
    const loser = this.currentHandShowdownResults.find((r) => r.userId !== winnerId);
    if (!winner || !loser) return null;

    try {
      const { data, error } = await supabase.rpc('fn_bbj_claim_drill', {
        p_table_id: this.tableId,
        p_hand_number: handNumber,
      });
      if (error) {
        /* A drill is never worth failing a hand over. If the database cannot
           be asked, the hand settles exactly as it would have. */
        reportError(error, 'ServerTableEngine.bbj_drill_claim_failed', { tableId: this.tableId });
        return null;
      }
      const claim = (Array.isArray(data) ? data[0] : data) as {
        claimed?: boolean;
        kind?: string;
      } | null;
      if (!claim?.claimed) return null;

      /* WHICH JACKPOT THIS ARM ASKED FOR (2026-09-11). The arm row carries it
         and the claim hands it back, because the engine cannot read the row
         and must not guess: a mini drill taking the main branch would pay a
         SHARE OF THE POOL for an arm that asked for a flat tier out of the
         reserve. An arm written before the column existed answers 'main',
         which is what it was. Anything unrecognised is treated as 'main' too
         - the conservative reading, and the one every historical row means. */
      const kind: 'main' | 'mini' = claim.kind === 'mini' ? 'mini' : 'main';

      console.warn(
        `[ServerTableEngine:${this.tableId}] *** BBJ ${kind.toUpperCase()} DRILL FIRED *** ` +
          `hand #${handNumber}. This is a drill, not a real bad beat. The chips are real.`
      );
      /* EACH FAMILY'S OWN DRILL COUNTER. `bbjDrillsFiredTotal` is documented -
         in engineInstruments and in the runbook - as the subtrahend in
         `detected - drills = genuine bad beats`. The first cut of the mini
         drill incremented it while incrementing the MINI's detected counter,
         which made `bbj_hits_detected - bbj_drills_fired` under-count genuine
         main bad beats by one per mini drill and go negative in a window where
         minis were drilled and no main hit. Two counters, two arithmetics,
         neither borrowing from the other. */
      if (kind === 'mini') {
        EngineMetrics.bbjMiniDrillsFiredTotal.inc(1);
      } else {
        EngineMetrics.bbjDrillsFiredTotal.inc(1);
      }

      return {
        kind,
        result: {
          hit: true,
          loserUserId: loser.userId,
          loserHand: {
            ranking: loser.handRanking,
            name: loser.handName,
            kickers: loser.kickers ?? [],
          },
          winnerUserId: winner.userId,
          winnerHand: {
            ranking: winner.handRanking,
            name: winner.handName,
            kickers: winner.kickers ?? [],
          },
          dealtInPlayerIds,
          variant,
          qualifyingHandLabel: 'Drill',
        },
      };
    } catch (e) {
      reportError(e, 'ServerTableEngine.bbj_drill_claim_threw', { tableId: this.tableId });
      return null;
    }
  }

  /**
   * The DB half of the previous-hand rabbit hunt (Dan 2026-11-01). The
   * in-memory offers map holds only the last two hands and does not survive an
   * engine replacement, so a replayed hand is looked up in
   * `rabbit_hunt_offers` — the RLS-sealed table the capture path writes in
   * the same breath as the map. Nothing about WHO may buy changes: the row
   * carries the dealt-in set, and the caller's durable receipt in
   * `rabbit_hunt_reveals` marks a reveal they already paid for, so a re-open
   * stays free across engine instances exactly as it is in memory.
   *
   * Returns null when no runout was recorded (a multi-board hand, a pruned
   * row, a hand that never happened) — the caller then answers with the same
   * "no longer available" it always has. A lookup FAULT also returns null
   * rather than throwing: the player sees "unavailable", never a 500.
   */
  protected async loadPersistedRabbitOffer(
    hand: number,
    userId: string
  ): Promise<{
    cards: import('../types.js').Card[];
    boardLength: number;
    eligible: Set<string>;
    revealed: Set<string>;
    offeredAt: number;
  } | null> {
    try {
      const retainedSince = Date.now() - RABBIT_HUNT_SAVED_RETENTION_MS;
      const { data, error } = await supabase
        .from('rabbit_hunt_offers')
        .select('cards, board_len, eligible_user_ids, created_at')
        .eq('table_id', this.tableId)
        .eq('hand_number', hand)
        .gt('created_at', new Date(retainedSince).toISOString())
        .maybeSingle();
      if (error) throw error;
      if (!data || !Array.isArray(data.cards) || data.cards.length === 0) return null;
      // Past one day the run-out is gone, prune or no prune. A row without a
      // readable timestamp is refused rather than treated as fresh.
      const savedAt = Date.parse(String(data.created_at ?? ''));
      if (!Number.isFinite(savedAt) || savedAt <= retainedSince) return null;
      const eligibleIds = (Array.isArray(data.eligible_user_ids) ? data.eligible_user_ids : []).map(
        String
      );
      // A saved run-out describes nothing to a player who was not dealt in:
      // they get the same "no longer available" as a hand with nothing saved,
      // so the engine cannot be used to learn how another table's hand ended.
      if (!eligibleIds.includes(userId)) return null;
      const revealed = new Set<string>();
      // A durable receipt means this player already bought this reveal — the
      // re-open must stay free across engine instances, not only in memory.
      const { data: receipt, error: receiptError } = await supabase
        .from('rabbit_hunt_reveals')
        .select('hand_number')
        .eq('user_id', userId)
        .eq('table_id', this.tableId)
        .eq('hand_number', hand)
        .maybeSingle();
      if (receiptError) throw receiptError;
      if (receipt) revealed.add(userId);
      return {
        cards: data.cards as import('../types.js').Card[],
        boardLength: Number(data.board_len ?? 0),
        eligible: new Set(eligibleIds),
        revealed,
        offeredAt: savedAt,
      };
    } catch (err) {
      reportError(err, 'ServerTableEngine.rabbit_hunt_offer_lookup_error');
      return null;
    }
  }

  /**
   * Is the caller a VIP right now? The same test the billing RPCs apply
   * (20260909203940: COALESCE(is_vip,false) AND (lifetime OR unexpired)),
   * read from profiles, because the previous-hand rabbit hunt is VIP-only
   * (Dan 2026-11-01) and the refusal must land BEFORE any charge. Fails
   * CLOSED: a lookup fault answers "not a VIP", which refuses a previous
   * hand rather than selling one that should not have been sold.
   */
  protected async callerHasActiveVip(userId: string): Promise<boolean> {
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('is_vip, vip_tier, vip_expires_at')
        .eq('id', userId)
        .maybeSingle();
      if (error) throw error;
      if (!data || data.is_vip !== true) return false;
      if (data.vip_tier === 'lifetime') return true;
      return data.vip_expires_at == null || new Date(data.vip_expires_at).getTime() > Date.now();
    } catch (err) {
      reportError(err, 'ServerTableEngine.rabbit_hunt_vip_check_error');
      return false;
    }
  }

  protected async getRabbitHuntCost(): Promise<number> {
    if (this.rabbitHuntCostCache != null) return this.rabbitHuntCostCache;
    try {
      const { data } = await supabase
        .from('feature_pricing')
        .select('diamond_cost')
        .eq('feature', 'rabbit_hunt')
        .maybeSingle();
      const cost = Number((data as { diamond_cost?: number } | null)?.diamond_cost);
      this.rabbitHuntCostCache = Number.isFinite(cost) && cost > 0 ? cost : 5;
    } catch {
      // Never let a pricing lookup stop the hand-complete path. The fallback
      // matches the migration's own v_default_cost.
      this.rabbitHuntCostCache = 5;
    }
    return this.rabbitHuntCostCache;
  }

  /**
   * Bible V8 §1.9 settlement pipeline. Extracted verbatim (2026-08-08 file
   * split) from the `HAND_COMPLETE` case of `handleHandEvent`. The body is
   * unchanged apart from a uniform 4-space dedent for its new nesting level
   * (that was exactly true when it was extracted on 2026-08-08; the body has
   * since been changed by later work, so diff against git history rather than
   * against the old monolith); the trailing
   * `break;` became the caller’s own `break;`.
   */
  /**
   * ═══ THE SETTLEMENT BARRIER COVERS THE WHOLE SETTLEMENT (2026-08-31) ═════
   *
   * The dealing loop waits on `postHandTasksPromise` before dealing the next
   * hand, because dealHand RESETS every per-hand capture field
   * (currentHandRake, currentHandCommunityCards, currentHandActions, ...) and
   * reallocates handCount. Two holes let the next hand start while THIS
   * hand's settlement was still reading those fields:
   *
   *   1. The promise was assigned mid-body (only around postHandTasks), so
   *      any await BEFORE that line - the insurance-shortfall critical
   *      alerts are awaits - yielded to a dealing loop that found the barrier
   *      NULL, skipped it, and dealt.
   *   2. The loop capped its wait at 45s and then proceeded anyway, with the
   *      settlement still running in the background against fields the next
   *      deal was about to blank. That is how a settled hand's history row
   *      can record an empty board and the next hand's number - the exact
   *      corpse the rake-law audit filed as `board_not_recorded`.
   *
   * The barrier is now assigned FIRST, synchronously, and covers this entire
   * method INCLUDING the postHandTasks chain it fires (see the Promise.all
   * where that chain starts). The loop-side hole is closed in dealingLoop:
   * it waits with liveness instead of walking away at 45s.
   */
  protected async handleHandCompleteEvent(
    event: HandEvent,
    players: SeatedPlayer[],
    persistenceGeneration: number
  ): Promise<void> {
    const wholeSettlement = this.settleCompletedHand(event, players, persistenceGeneration);
    /* CHAIN, NEVER OVERWRITE (chip standard 2026-09-04). settleCompletedHand
       runs synchronously to completion on the common path - its only awaits
       are the insurance-shortfall alerts - so by the time it returns it has
       ALREADY assigned postHandTasksPromise = Promise.all([prior, postTasks])
       and fired the chain. The line this replaces then overwrote that with
       wholeSettlement.catch(...), a promise that was already resolved and did
       not include postHandTasks. The dealing loop saw a settled barrier,
       reloaded seats before step 8e had credited the pending add-ons, dealt
       from the stale stacks, and the next hand write erased the credits:
       64 add-ons / 7,685.70 chips in three hours on 2026-09-04. Whatever the
       body assigned is kept and this hand's own promise is added to it; on
       the rare path where the body awaited before firing the chain, the body
       reads this assignment back as its `priorBarrier` and chains onto it.
       Barrier only - failures are reported inside; the barrier must resolve
       either way or the table stops dealing forever. */
    const guarded = wholeSettlement.catch(() => undefined);
    const assignedByBody = this.postHandTasksPromise;
    this.postHandTasksPromise = assignedByBody
      ? Promise.all([assignedByBody, guarded]).then(() => undefined)
      : guarded;
    this.trackSettlementInFlight(this.postHandTasksPromise);
    return wholeSettlement;
  }

  private async settleCompletedHand(
    event: HandEvent,
    players: SeatedPlayer[],
    persistenceGeneration: number
  ): Promise<void> {
    // ═══════════════════════════════════════════════════════════════════
    // Bible V8 §1.9: SETTLEMENT PIPELINE — 15-step mandatory order
    //
    // Step  1: Lock table (no new actions accepted)
    // Step  2: Calculate side pots from contributions
    // Step  3: Evaluate all active players' hands (variant-aware)
    // Step  4: Determine winners per pot (including hi-lo split)
    // Step  5: Calculate rake (percentage with cap, no-flop-no-drop)
    // Step  6: Distribute winnings (integer-cents arithmetic)
    // Step  7: Update player stacks (atomic via AtomicStackService)
    // Step  8: Persist results to database (atomic transaction)
    // Step  9: Update leaderboards
    // Step 10: Trigger achievements/daily challenges
    // Step 11: Calculate VIP points earned
    // Step 12: Calculate rakeback
    // Step 13: Log complete hand history
    // Step 14: Broadcast final state (with showdown cards)
    // Step 15: Unlock table
    //
    // Steps 1-6 are handled inside HandController.advanceStage()
    // Steps 7-15 are handled here + postHandTasks()
    // ═══════════════════════════════════════════════════════════════════

    /* THIS HAND'S CONTROLLER FACTS ARE TAKEN BEFORE THE FIRST AWAIT
       (2026-11-12, HVH2D-EXE-002). The dealing listener clears the hand's
       controller as soon as HAND_COMPLETE is released. A cash showdown awaits
       the jackpot drill below, so by the time the post-hand tasks ran the
       controller was gone and they read nothing: every ordinary cash hand
       that reached showdown was written without its public memory domain
       (589 of 589 in one production hour, 0 of 1,493 without a showdown), and
       the opponent-memory learner skips a hand without one. The all-in runout
       witness was read at the same late point. Both are read here,
       synchronously, and carried down; the post-hand tasks never read the
       live controller. */
    const originalHand: OriginalHandFacts = {
      blinds: this.handController?.getBlindSnapshot?.() ?? null,
      allInRunoutWitness: this.handController?.getAllInRunoutWitness?.() ?? null,
    };

    /* THE HAND'S CONTROLLER IS HELD FOR THE WHOLE SETTLEMENT (2026-11-12,
       SWEEP-001, same class as HVH2D-EXE-002). Two critical insurance alerts
       below are awaited. If one fires, the dealing listener can clear
       `this.handController` while this method is suspended, and everything
       after it that read the live field went quiet: the insurance stack
       deltas were not applied to the hand's state and the seven-deuce bounty
       block was skipped entirely, so the bounty was not paid. The reference
       is taken once, here, before any await, and every later read in this
       method uses it. A law test forbids a read of the live field after
       this line. */
    const settlingHand = this.handController;

    // SETTLEMENT STEP 1: Lock table (actionLock prevents new actions)
    // Already enforced — handController completes hand, no more actions accepted
    // Phase X5 (2026-04-28): emit explicit table_locked event so the
    // client knows to suppress the action panel until table_unlocked.
    // Bible V8 §1.16 Real-Time Delivery: every state transition gets a
    // discrete named event, never inferred from a state-snapshot diff.
    this.hub?.emitEvent(this.tableId, {
      type: 'table_locked',
      table_id: this.tableId,
      hand_number: this.handCount,
      reason: 'settlement',
      timestamp: Date.now(),
    });

    // SETTLEMENT STEP 14 (early broadcast): Notify clients hand is complete
    // Bible V8 §1.16: discrete hand_complete event
    this.hub?.emitEvent(this.tableId, {
      type: 'hand_complete',
      table_id: this.tableId,
      hand_number: this.handCount,
      winner_ids: this.currentHandWinnerIds,
      timestamp: Date.now(),
    });
    // Rabbit Hunt: Capture remaining deck cards BEFORE handController is nulled.
    //
    // Dan 2026-08-25: the cards are NEVER broadcast. They are held here and
    // handed to one player, once, by revealRabbitHunt() after that player has
    // actually paid. Everything needed to police the request is captured in the
    // same breath as the cards, while the controller is still alive:
    //   - boardLength, because the broadcast below used to re-read the board
    //     through an optional chain that returns [] once the controller is
    //     nulled, which reads as "board length 0" and would offer a rabbit hunt
    //     on a hand that had already run to the river;
    //   - who was dealt in, so a spectator cannot buy a look at a hand they
    //     were never part of.
    // RUN IT TWICE IS NEVER OFFERED A RABBIT HUNT.
    //
    // On a RIT hand `communityCards` holds only the shared pre-all-in prefix —
    // 0 cards for a pre-flop all-in — because each board is dealt into
    // dealAndResolveRIT's own arrays. So the board-length gate reads 0, decides
    // the hand ended pre-flop, and offers five cards. But RIT has already burned
    // two or three run-outs off this deck: what is left is not "what would have
    // come", it is noise the player would be charged five diamonds for. There is
    // also nothing to rabbit hunt on a hand that ran out twice to showdown.
    const ranItTwice = (this.currentHandRitBoards ?? 0) >= 2;
    // A MULTI-BOARD BOMB POT IS NEVER OFFERED A RABBIT HUNT EITHER
    // (Dan's bomb pot spec §19). Same defect shape as RIT: the boards were
    // dealt interleaved from one deck, so `remainingDeck.slice(0, 5)` is not
    // "what board 1 would have run" — it is noise the player would be charged
    // five diamonds for, and there are two or three boards it could belong to.
    const multiBoardBomb = settlingHand?.isDoubleBoardActive?.() ?? false;
    if (settlingHand && !ranItTwice && !multiBoardBomb) {
      try {
        const state = settlingHand.getState();
        const remainingDeck = settlingHand.getRemainingDeck();
        // A local, not an instance field. This was `this.currentHandRabbitCards`,
        // which nothing else read — and because the SAME array reference is
        // stored into the offer below, the only thing keeping the previous
        // hand's offer intact was that the per-hand reset reassigned the field
        // rather than emptying it in place.
        const rabbitCards = remainingDeck.slice(0, 5);
        this.rabbitHuntOffers.set(this.handCount, {
          cards: rabbitCards,
          boardLength: (state?.communityCards ?? []).length,
          eligible: new Set(
            (state?.players ?? [])
              .map((p: { user_id?: string }) => p?.user_id)
              .filter((id): id is string => !!id)
          ),
          revealed: new Set<string>(),
          offeredAt: Date.now(),
        });
        // Keep the two most recent offers, by INSERTION ORDER. Trimming on
        // `handNumber < handCount - 1` looked equivalent and was not: hand
        // numbers come from allocateGlobalHandNumber and are global to the
        // server, so they jump by arbitrary amounts and `handCount - 1` is
        // almost never the previous hand at this table. That silently kept one
        // entry instead of two, cutting the grace period for a late click in
        // half. Map iterates in insertion order, so this is exact.
        while (this.rabbitHuntOffers.size > 2) {
          const oldest = this.rabbitHuntOffers.keys().next().value;
          if (oldest === undefined) break;
          this.rabbitHuntOffers.delete(oldest);
        }
        // Persist the runout beside the in-memory offer (Dan 2026-11-01): the
        // map serves the felt's impulse window; this row is what lets the hand
        // REPLAYER rabbit hunt a previous hand after that window closes — and
        // after an engine replacement. `rabbit_hunt_offers` is RLS-on with NO
        // policies, so the cards are readable by nobody through PostgREST;
        // they still leave the server only through revealRabbitHunt(), one
        // paid caller at a time. This is NOT the 2026-08-25 broadcast leak —
        // nothing here reaches a client. Fire-and-forget off the settlement
        // path: a stalled insert must never hold up the next hand, and a
        // failed one costs only the replayer offer, never the felt one.
        const persistedHand = this.handCount;
        const persisted = this.rabbitHuntOffers.get(persistedHand);
        // Only a hand that ended BEFORE the river has anything to sell: a full
        // board leaves nothing unseen (revealRabbitHunt refuses it anyway), so
        // writing it would be a row per showdown platform-wide for nothing.
        if (persisted && persisted.cards.length > 0 && persisted.boardLength < 5) {
          this.detachTableWork(
            'rabbit_hunt_offer_persist',
            bindToProcessRoot(async () => {
              try {
                const { error: offerPersistError } = await supabase
                  .from('rabbit_hunt_offers')
                  .upsert(
                    {
                      table_id: this.tableId,
                      hand_number: persistedHand,
                      cards: persisted.cards,
                      board_len: persisted.boardLength,
                      eligible_user_ids: Array.from(persisted.eligible),
                    },
                    { onConflict: 'table_id,hand_number' }
                  );
                if (offerPersistError) throw offerPersistError;
              } catch (err) {
                reportError(err, 'ServerTableEngine.rabbit_hunt_offer_persist_error');
              }
            })()
          );
        }
      } catch (err) {
        // Never silent. A throw here means no offer, no event, and a rabbit hunt
        // that has quietly stopped working on this table with nothing to explain
        // why — which is precisely the blind spot that would hide a bug like the
        // RIT one above.
        reportError(err, 'ServerTableEngine.rabbit_hunt_capture_error');
      }
    }

    // The retained original hand transaction completes this snapshot only
    // after its accepted financial receipt. HAND_COMPLETE alone is not proof.

    // SETTLEMENT STEP 5: Capture rake and BBJ fee (calculated in HandController)
    if ((event as any).rake !== undefined) {
      this.currentHandRake = (event as any).rake;
    }
    if ((event as any).bbjFee !== undefined) {
      this.currentHandBBJFee = (event as any).bbjFee;
    }

    // SETTLEMENT STEP 4+5: State verification — deduct rake + BBJ and verify chip conservation
    const totalDeductions = this.currentHandRake + this.currentHandBBJFee;
    if (totalDeductions > 0) {
      this.stateVerifier.deductRake(this.tableId, totalDeductions);
    }
    if (settlingHand) {
      const finalState = settlingHand.getState();
      const verifyResult = this.stateVerifier.verify({
        tableId: this.tableId,
        handNumber: this.handCount,
        players: finalState.players,
        communityCards: finalState.communityCards,
        pot: finalState.pot,
        stage: finalState.stage,
        // RIT VERIFIER FIX 2026-08-21: multi-board hands keep only the
        // shared prefix in communityCards — tell the verifier.
        ritBoards: this.currentHandRitBoards,
      });
      if (!verifyResult.valid) {
        reportError(
          verifyResult.violations.map((v) => v.message).join('; '),
          `ServerTableEngine.${this.tableId}.hand_${this.handCount}_failed_integrity`
        );
      }
    }

    // SETTLEMENT STEP 7: Update player stacks (atomic via AtomicStackService)
    // FIX 150: Wire AtomicStackService — settle final stacks through atomic layer
    // Computes delta (final stack - initial stack tracked by version service) for each player
    // so version tracking stays in sync and race conditions with concurrent rebuy/cashout are prevented.
    if (settlingHand) {
      const finalState = settlingHand.getState();
      const settlements: StackSettlement[] = [];
      for (const p of finalState.players) {
        const initial = this.atomicStackService.getStackWithVersion(this.tableId, p.user_id);
        const finalStack = this.requireFiniteStackMoney(
          p.stack,
          'hand_settlement_final_stack',
          p.user_id
        );
        const initialStack = this.requireFiniteStackMoney(
          initial.stack,
          'hand_settlement_initial_stack',
          p.user_id
        );
        const delta = this.requireFiniteStackMoney(
          finalStack - initialStack,
          'hand_settlement_delta',
          p.user_id
        );
        if (delta !== 0) {
          settlements.push({ userId: p.user_id, delta });
        }
      }
      if (settlements.length > 0) {
        const settleResult = this.atomicStackService.atomicSettle(this.tableId, settlements);
        if (!settleResult.success) {
          const refusal = new Error(settleResult.errors.join('; '));
          reportError(refusal, `ServerTableEngine.${this.tableId}.atomic_settle_failed`);
          this.killForRestart('atomic_stack_settlement_refused');
          throw refusal;
        }
      }
    }

    // SETTLEMENT STEP 15 (partial): Clean up validator state between hands (unlock table)
    this.actionValidator.clearTable(this.tableId);
    this.preciseTimer.clearTable(this.tableId);
    // 2026-08-22 review: clearTable deliberately no longer cancels the
    // NAMESPACED countdowns (timebank:/disconnect:) — mid-hand callers must
    // not kill them. But at the hand boundary they MUST die, through their
    // owning engines so the paired state (bank.isActive, no strike changes)
    // stays consistent. A leaked disconnect countdown fires into the next
    // hand and records a phantom timeout strike; a leaked bank can fold a
    // live player at the same seat.
    this.disconnectEngine.cancelAllCountdowns(this.tableId);
    this.timeBankEngine.cancelActiveForTable(this.tableId);

    // Step 5: Clean up supporting modules between hands
    this.preActionEngine.dispose(this.tableId);
    // Note: timeBankEngine persists across hands (pool model — depletes per session, not per hand)
    //       Per-street activation counter is reset in dealHand() and on every
    //       new street via resetStreetActivations()
    // Note: disconnectEngine persists across hands (tracks connection state)
    // Note: atomicStackService persists across hands (tracks stack versions via FIX 150)

    // SETTLEMENT STEP 6 (continued): Insurance settlement — distribute insurance payouts
    // Bible V8 §4.19: Settle insurance BEFORE disposing (offers cleared on dispose)
    // FIX 118: Pass ALL winner IDs — chops (multiple winners) = PUSH (insurance voided)
    if (this.currentHandWinnerIds.length > 0) {
      this.currentHandInsuranceSettlements = this.insuranceEngine.settle(
        this.tableId,
        this.currentHandWinnerIds
      );

      // Bible V8 §4.19: Insurance settlement — applied like rake at the end.
      // - LOSER who bought insurance: Gets insuredAmount from union/club bank → credited to table stack
      // - WINNER who bought insurance: Premium deducted from winnings (taken at end like rake)
      // - Player can't lose more than their premium; can't gain more than insuredAmount
      // 2026-08-18: the engine's own stacks are moved through applyStackDeltas
      // at the end of this loop, NOT by assigning to `enginePlayer.stack`.
      // getState() returns copies (players spread, cards cloned), so the old
      // `enginePlayer.stack += payout` mutated a throwaway and the engine state
      // never moved — the same defect PR #97 fixed for run-it-twice. The
      // database was always correct because the accepted-hand transaction persists
      // seatedPlayers, but every broadcast between here and the next hand read
      // the engine copy and therefore showed pre-insurance stacks.
      //
      // Deltas are keyed off what was ACTUALLY applied to the seat row, so the
      // engine and the DB move by the same amount even where the premium is
      // clamped against a short stack.
      const insuranceDeltas = new Map<string, number>();
      for (const settlement of this.currentHandInsuranceSettlements) {
        const seatedPlayer = this.seatedPlayers.find((p) => p.user_id === settlement.playerId);
        // Read-only: used solely as a stack fallback for the shortfall alert
        // below when the player has no seat row. Never mutated.
        const enginePlayer = settlingHand
          ? settlingHand.getState().players.find((p) => p.user_id === settlement.playerId)
          : null;

        if (settlement.payout > 0) {
          // LOSER with insurance: credit payout from union/club bank to table
          // stack. EV CASHOUT 2026-08-28: a cashed-out player's locked amount
          // rides the same branch — paid from the bank regardless of outcome.
          if (seatedPlayer) {
            seatedPlayer.stack = cents(seatedPlayer.stack + settlement.payout);
            insuranceDeltas.set(
              settlement.playerId,
              (insuranceDeltas.get(settlement.playerId) ?? 0) + settlement.payout
            );
            console.log(
              `[ServerTableEngine:${this.tableId}] ${settlement.kind === 'ev_cashout' ? 'EV cashout' : 'Insurance payout'}: ${settlement.playerId} → +$${settlement.payout} from bank`
            );
          }
        }

        // EV CASHOUT 2026-08-28: the bank BOUGHT this player's equity — the
        // pot share the board actually delivered belongs to the bank, not the
        // player. Distribution already credited it above (their hand stayed
        // live), so claw exactly what they won back to the bank. Clamped like
        // the premium below; a clamp means the bank under-collects and the
        // same critical alert fires.
        if (settlement.kind === 'ev_cashout') {
          const wonAmt =
            Math.round(
              this.currentHandWinners
                .filter((w) => w.userId === settlement.playerId)
                .reduce((s, w) => s + w.amount, 0) * 100
            ) / 100;
          this.currentHandCashoutRedirects.set(settlement.playerId, 0);
          if (wonAmt > 0 && seatedPlayer) {
            const before = seatedPlayer.stack;
            if (wonAmt > before) {
              await raiseFinancialAlert(
                'critical',
                'ServerTableEngine.ev_cashout_redirect_exceeds_stack',
                `EV cashout redirect ${wonAmt} exceeds stack ${before} for ${settlement.playerId}; clamped and under-collected`,
                {
                  tableId: this.tableId,
                  playerId: settlement.playerId,
                  redirect: wonAmt,
                  stack: before,
                  cashout: settlement.payout,
                }
              );
            }
            seatedPlayer.stack = cents(Math.max(0, before - wonAmt));
            /* `before - stack` is float CANCELLATION: it does not recover
               wonAmt even though wonAmt was rounded three lines up. Round the
               difference, not just the operands. */
            const applied = cents(before - seatedPlayer.stack);
            this.currentHandCashoutRedirects.set(settlement.playerId, applied);
            insuranceDeltas.set(
              settlement.playerId,
              (insuranceDeltas.get(settlement.playerId) ?? 0) - applied
            );
            console.log(
              `[ServerTableEngine:${this.tableId}] EV cashout redirect: ${settlement.playerId} won $${wonAmt} → bank`
            );
          }
        }

        // POKERBROS PARITY 2026-08-28 (Dan's ruling): the fee is charged only
        // when the insured player WINS — settle() reports premium 0 on a loss,
        // so a losing leader receives the insured amount whole ("For Losing"
        // in the dialog is literal) and only a winner pays the fee here.
        if (settlement.premium > 0) {
          // AUDIT M16: the clamps below silently absorb (Math.max(0, ...)) any
          // premium the stack cannot cover. A premium larger than the stack it
          // is pulled from means the insurance bank collected less than the
          // premium that was priced and written to the audit ledger — a
          // real-money under-collection that must never pass silently. Alert
          // with the exact shortfall, durably (raiseFinancialAlert never
          // throws), before clamping exactly as before.
          const premiumStack = seatedPlayer
            ? seatedPlayer.stack
            : enginePlayer
              ? enginePlayer.stack
              : 0;
          if (settlement.premium > premiumStack) {
            const shortfall = Math.round((settlement.premium - premiumStack) * 100) / 100;
            await raiseFinancialAlert(
              'critical',
              'ServerTableEngine.insurance_premium_exceeds_stack',
              `Insurance premium ${settlement.premium} exceeds stack ${premiumStack} by ${shortfall} for ${settlement.playerId}; premium clamped and under-collected`,
              {
                tableId: this.tableId,
                playerId: settlement.playerId,
                premium: settlement.premium,
                stack: premiumStack,
                shortfall,
                insuredAmount: settlement.insuredAmount,
                equity: settlement.equity,
                won: settlement.won,
                payout: settlement.payout,
              }
            );
          }
          if (seatedPlayer) {
            const beforePremium = seatedPlayer.stack;
            seatedPlayer.stack = cents(Math.max(0, seatedPlayer.stack - settlement.premium));
            // The CLAMPED amount, not settlement.premium — a short stack pays
            // what it has and the engine must debit exactly that.
            insuranceDeltas.set(
              settlement.playerId,
              (insuranceDeltas.get(settlement.playerId) ?? 0) + (seatedPlayer.stack - beforePremium)
            );
            console.log(
              `[ServerTableEngine:${this.tableId}] Insurance premium: ${settlement.playerId} → -$${settlement.premium} (stack: $${seatedPlayer.stack})`
            );
          }
        }
      }

      if (insuranceDeltas.size > 0) {
        settlingHand?.applyStackDeltas(insuranceDeltas);
        /* AND SAY SO (2026-09-09). The client flies the payout to the seat
           and toasts "Insurance Paid You N" off INSURANCE_SETTLED, and the
           stack number underneath it did not move until the NEXT hand's
           HAND_START broadcast - through the whole 1.4-2.2s post-hand hold.
           The 7-2 bounty 130 lines below already learned this ("Move the
           engine's own stacks BEFORE the re-broadcast - the WINNERS snapshot
           went out before these transfers were applied"); insurance is the
           same defect and never got the same line. */
        this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
      }
      // Chip standard 2026-09-04: what the bank net moved onto the seats, as
      // applied. Declared to the stack write as inflow (see postHandTasks).
      let insuranceNet = 0;
      for (const d of insuranceDeltas.values()) insuranceNet += d;
      this.currentHandInsuranceNet = Math.round(insuranceNet * 100) / 100;
    }

    // ═══════════════════════════════════════════════════════════════════════
    // SEVEN-DEUCE BOUNTY (7-2 game) — Bible V8 §11 table option
    // A player who WINS a pot holding any 7 and any 2 collects a fixed bounty
    // (default 2 big blinds, configurable per table) from every OTHER player
    // dealt into the hand. Rule (Dan 2026-07-20): the hand MUST have seen a
    // flop to qualify — pots won pre-flop pay no bounty. Any 7 + any 2
    // qualifies. NLH only (meaningless in PLO; short-deck has no deuces).
    // The bounty is a player-to-player table-stack transfer (zero-sum,
    // chip-conserving); each payer pays only up to their remaining stack so
    // no chips are ever minted. Both the seated + engine stack copies are
    // mutated here so the accepted-hand transaction in postHandTasks persists the result.
    // ═══════════════════════════════════════════════════════════════════════
    const sevenDeuceEnabled = (this.tableInfo as any)?.seven_deuce_enabled === true;
    const sevenDeuceSawFlop = this.currentHandCommunityCards.length >= 3;
    const sevenDeuceIsNlh = (this.tableInfo?.game_variant || 'nlh') === 'nlh';
    if (
      sevenDeuceEnabled &&
      sevenDeuceSawFlop &&
      sevenDeuceIsNlh &&
      this.tableInfo &&
      this.currentHandWinners.length > 0 &&
      settlingHand
    ) {
      const bb = this.tableInfo.big_blind || 0;
      const bbMultiple = Number((this.tableInfo as any)?.seven_deuce_amount ?? 2) || 2;
      const bountyPerPayer = Math.round(bb * bbMultiple * 100) / 100;

      if (bountyPerPayer > 0) {
        const sdState = settlingHand.getState();
        const sdDealtIn = players.map((p) => {
          const enginePlayer = sdState.players.find((ep) => ep.user_id === p.user_id);
          const seatedPlayer = this.seatedPlayers.find((sp) => sp.user_id === p.user_id);
          return {
            userId: p.user_id,
            cards: enginePlayer?.cards ?? [],
            stack: seatedPlayer?.stack ?? enginePlayer?.stack ?? 0,
          };
        });

        const sdTransfers = computeSevenDeuceBounties(
          this.currentHandWinnerIds,
          sdDealtIn,
          bountyPerPayer
        );

        let sdAnyApplied = false;
        // Same story as the insurance block above: sdState came from
        // getState(), so its player objects are copies. Collect signed deltas
        // and push them into the engine once, before the re-broadcast that
        // exists specifically to show the bounty-adjusted stacks.
        const bountyDeltas = new Map<string, number>();
        for (const transfer of sdTransfers) {
          // Apply debits to each payer (re-cap at the live stack in case an
          // earlier transfer this hand already took chips) and credit the
          // winner. Mutate BOTH the seated + engine stack copies.
          let applied = 0;
          const appliedPayers: Array<{ userId: string; amount: number }> = [];
          for (const payer of transfer.payers) {
            const seatedPayer = this.seatedPlayers.find((p) => p.user_id === payer.userId);
            const enginePayer = sdState.players.find((p) => p.user_id === payer.userId);
            const liveStack = Math.max(
              0,
              Math.round((seatedPayer?.stack ?? enginePayer?.stack ?? 0) * 100) / 100
            );
            const pay = Math.min(payer.amount, liveStack);
            if (pay <= 0) continue;
            if (seatedPayer) seatedPayer.stack = Math.round((seatedPayer.stack - pay) * 100) / 100;
            bountyDeltas.set(payer.userId, (bountyDeltas.get(payer.userId) ?? 0) - pay);
            applied = Math.round((applied + pay) * 100) / 100;
            appliedPayers.push({ userId: payer.userId, amount: pay });
          }

          if (applied <= 0) continue;
          sdAnyApplied = true;

          const seatedWinner = this.seatedPlayers.find((p) => p.user_id === transfer.winnerUserId);
          const engineWinner = sdState.players.find((p) => p.user_id === transfer.winnerUserId);
          if (seatedWinner)
            seatedWinner.stack = Math.round((seatedWinner.stack + applied) * 100) / 100;
          bountyDeltas.set(
            transfer.winnerUserId,
            (bountyDeltas.get(transfer.winnerUserId) ?? 0) + applied
          );

          const winnerCards = engineWinner?.cards ?? [];
          console.log(
            `[ServerTableEngine:${this.tableId}] 7-2 BOUNTY: ${transfer.winnerUserId} won post-flop with 7-2 -> +$${applied} from ${appliedPayers.length} players`
          );

          // Reveal the 7-2 (even on a fold-around win) + announce the bounty.
          this.hub?.emitEvent(this.tableId, {
            type: 'seven_deuce_bounty',
            table_id: this.tableId,
            hand_number: this.handCount,
            winner_user_id: transfer.winnerUserId,
            total_collected: applied,
            per_player_amount: transfer.perPlayerAmount,
            payers: appliedPayers,
            hole_cards: winnerCards.map((c) => ({ rank: c.rank, suit: c.suit })),
          });

          // Durable audit trail (fire-and-forget, non-fatal).
          if (this.tableInfo.club_id) {
            const sdClubId = this.tableInfo.club_id;
            const sdHandNo = this.handCount;
            Promise.resolve(
              supabase.from('seven_deuce_bounties').insert({
                table_id: this.tableId,
                club_id: sdClubId,
                hand_number: sdHandNo,
                winner_user_id: transfer.winnerUserId,
                total_collected: applied,
                per_player_amount: transfer.perPlayerAmount,
                payers: appliedPayers,
              })
            )
              .then(({ error }: { error: unknown }) => {
                if (error)
                  console.warn('[Engine] seven_deuce_bounties insert failed (non-fatal):', error);
              })
              .catch((sdErr: unknown) =>
                console.warn('[Engine] seven_deuce_bounties insert threw (non-fatal):', sdErr)
              );
          }
        }

        // Move the engine's own stacks BEFORE the re-broadcast: broadcastCurrentState()
        // reads handController.getState(), so without this the "bounty-adjusted"
        // snapshot below went out with the pre-bounty numbers.
        if (bountyDeltas.size > 0) settlingHand?.applyStackDeltas(bountyDeltas);

        // Re-broadcast so clients see the bounty-adjusted stacks immediately
        // (the WINNERS snapshot went out before these transfers were applied).
        if (sdAnyApplied)
          this.detachTableWork('broadcastCurrentState', this.broadcastCurrentState());
      }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // BBJ HIT DETECTION — Check if showdown qualifies as a Bad Beat Jackpot
    // FIX: Respect table-level bbj_percent — explicit 0 disables per-table.
    // RAKE-AUDIT 2026-07-24: default is now ENABLED (?? 100) to match the
    // fee-drop gate — `?? 0` made jackpots undetectable on every table
    // because bbj_percent was never selected by loadTable. Tournaments are
    // excluded (no fee is collected there).
    // ═══════════════════════════════════════════════════════════════════════
    const tableBbjPercent = this.isTournamentTable()
      ? 0
      : ((this.tableInfo as any)?.bbj_percent ?? 100);
    if (
      tableBbjPercent > 0 &&
      this.currentHandShowdownResults.length >= 2 &&
      this.currentHandWinnerIds.length > 0 &&
      this.tableInfo
    ) {
      const variant = this.tableInfo.game_variant || 'nlh';
      const dealtInPlayerIds = players.map((p) => p.user_id);
      // BBJ AUDIT FIX 2026-08-18: pass the final board (board 0 on RIT
      // hands) so the detector can enforce "both cards from hand must play".
      const bbjBoard = this.currentHandCommunityCards
        .map((str) => {
          const m = /^(10|[2-9]|[TJQKA])(hearts|diamonds|clubs|spades)$/.exec(str);
          return m ? { rank: m[1], suit: m[2] } : null;
        })
        .filter((c): c is { rank: string; suit: string } => c !== null);

      // OBSERVABILITY 2026-08-18: detectBBJHit now FAILS CLOSED when it cannot
      // see a five-card board — the right call for money, but silence would be
      // the wrong failure mode: a parse or plumbing regression would quietly
      // stop paying jackpots and nobody would know. A showdown that reached
      // this point had a board, so anything short of five parsed cards is a
      // bug, and it is reported once per occurrence rather than swallowed.
      if (this.currentHandShowdownResults.length >= 2 && bbjBoard.length < 5) {
        reportError(
          new Error(
            `[BBJ] Board unavailable at settlement - jackpot detection will fail closed for ` +
              `table ${this.tableId} hand #${this.handCount}. ` +
              `raw=${JSON.stringify(this.currentHandCommunityCards)} parsed=${bbjBoard.length}. ` +
              `A qualifying hand cannot be verified without the board, so no payout is made; ` +
              `if this fires, the plumbing is broken, not the rule.`
          ),
          'ServerTableEngine.bbj_board_unavailable'
        );
      }
      const bbjResult = detectBBJHit(
        this.currentHandShowdownResults,
        // AUDIT FIX 2026-08-27: was `currentHandWinnerIds[0]`. On a chopped
        // pot that examined one winner and ignored the other, so if the second
        // held the quads the "winner must have quads or better" gate refused a
        // real bad beat and nothing recorded that it had. All of them now; the
        // detector applies the rule to the strongest.
        this.currentHandWinnerIds,
        variant,
        this.currentHandPotSize,
        this.tableInfo.big_blind,
        dealtInPlayerIds.length,
        dealtInPlayerIds,
        bbjBoard,
        {
          // BBJ_RULES.excludeDoubleBoard has been published to players since it
          // was written and enforced nowhere. A double-board bomb pot deals two
          // boards for one pot, so a beat on one of them is not the hand the
          // jackpot is for — and until now such a hand could pay, which made
          // the rules panel wrong rather than the engine.
          doubleBoard: this.currentHandCommunityCards2.length > 0,
        }
      );

      /* ── THE DRILL: ARM A TABLE, NEVER A DECK (BBJ phase 4.1) ─────────────
         A jackpot fires about once a fortnight - the last real one was
         2026-08-19 - so everything downstream of this line has never been
         watched end to end on live infrastructure. The drill lets an operator
         see it in minutes.

         WHAT IT INJECTS IS THIS RESULT, NOT THE CARDS. The plan called for a
         rigged deck and it should not exist: `detectBBJHit` is a pure function
         with 32 tests over every qualifying rule, every variant and every
         rejection reason, so dealing one lucky hand would prove a single case
         those already prove - in exchange for putting code in a real-money
         engine that can choose a player's hole cards. The deck stays
         crypto-shuffled, unseeded and uninjectable.

         So the showdown below is REAL: real players, real board, real pot. The
         only synthetic thing is the verdict. Everything after it - the payout
         RPC, the recipients, the notifications, the hub events, the ledger -
         then runs for real, because it IS real. A drill produces a genuine
         jackpot at a drill club, so nothing in the history is fabricated.

         THE ENGINE NEVER DECIDES. The arm lives in the database and is claimed
         atomically, so there is no flag a deploy can turn on and none it can
         leave on. `fn_bbj_arm_drill` refuses a union pool outright (that is
         where the production jackpot lives) and any pool over 1,000.00. */
      let drillResult: typeof bbjResult | null = null;
      /* WHICH JACKPOT THE ARM ASKED FOR (2026-09-11). Until today a drill was
         always a MAIN drill, and its verdict took the main branch below - so
         on a drill table the mini was never even asked. The drill is tried
         precisely when the main rule refused, which is exactly the case the
         mini exists to catch, so a hand that genuinely qualified for the mini
         had it silently displaced. "One hand pays one jackpot" makes that the
         right outcome; nothing made it a decision anybody had taken, and
         nothing let an operator drill the mini instead. */
      let drillKind: 'main' | 'mini' = 'main';
      if (!bbjResult.hit) {
        const claimed = await this.claimBBJDrill(dealtInPlayerIds, variant, this.handCount);
        if (claimed) {
          drillResult = claimed.result;
          drillKind = claimed.kind;
        }
      }
      /* A MINI drill must NOT become a main jackpot. It falls through to the
         else branch below, where it stands in for the mini's own detection -
         same synthetic verdict, the mini's payout path, the mini's money. */
      const effectiveBbjResult = drillKind === 'main' ? (drillResult ?? bbjResult) : bbjResult;

      if (effectiveBbjResult.hit) {
        const bbjResult = effectiveBbjResult;
        console.log(
          `[ServerTableEngine:${this.tableId}] *** BBJ HIT! *** ` +
            `Loser: ${bbjResult.loserUserId} (${bbjResult.loserHand?.name}), ` +
            `Winner: ${bbjResult.winnerUserId} (${bbjResult.winnerHand?.name})`
        );

        // Get BBJ payout config for this stakes level
        const rakeConfig = getFullRakeConfig(
          this.tableInfo.small_blind,
          this.tableInfo.big_blind,
          variant
        );

        // BBJ payout: chips credited directly to players' table balances
        // The actual pool amounts are fetched from Supabase and paid from union/club bank
        // For now, broadcast the BBJ_HIT event with payout percentages.
        // The actual payout amounts will be calculated in postHandTasks() using the pool balance.
        EngineMetrics.bbjHitsDetectedTotal.inc(1);
        this.hub?.emitEvent(this.tableId, {
          type: 'bbj_hit',
          table_id: this.tableId,
          hand_number: this.handCount,
          /* Dan 2026-08-26: "the notification keeps resending anytime you
             refresh or open a page."

             The hub RETAINS transient events and re-delivers them to a fresh
             socket (see EngineStateClient: `lastEventSeq` is reset on every
             reconnect precisely because "a fresh socket legitimately
             re-receives retained reveal events"). Seq-based de-duplication is
             therefore connection-scoped by design and cannot survive a
             refresh - so every reload replayed the jackpot as though it had
             just happened.

             The wall-clock stamp is what makes a replay identifiable as a
             replay. The client shows the celebration only for an event that
             is genuinely NEW (see BBJ_FRESH_MS in TablePage), and pairs it
             with table_id + hand_number as a stable identity so the same hit
             can never be shown twice. Additive: an older client ignores it. */
          emitted_at: Date.now(),
          /* RETAINED FOR A RECONNECT (BBJ build plan phase 1, 2026-09-05). The
             hub keeps an event only if it declares its own expiry (D3,
             TableStateHub.retainIfReplayable). Without this a player whose
             socket was between reconnects for the one second this went out -
             a train, a backgrounded phone - never received the hand names the
             celebration is built from. Sixty seconds is the hub's ceiling;
             the client's identity gate (lib/bbjHitOnce) already refuses a
             replay it has seen, so retention cannot make it play twice. */
          replay_until: Date.now() + 60_000,
          loser: {
            userId: bbjResult.loserUserId,
            hand: bbjResult.loserHand,
            payoutPercent: rakeConfig.bbjPayoutLoser, // % of BBJ pool
          },
          winner: {
            userId: bbjResult.winnerUserId,
            hand: bbjResult.winnerHand,
            payoutPercent: rakeConfig.bbjPayoutWinner,
          },
          tableShare: {
            playerIds: dealtInPlayerIds,
            payoutPercent: rakeConfig.bbjPayoutTable,
          },
          totalPayoutPercent: rakeConfig.bbjPayoutTotalPercent,
          variant,
          qualifyingHandLabel: bbjResult.qualifyingHandLabel,
        });

        // Store BBJ hit for postHandTasks to process the actual payouts
        this.currentHandBBJHit = bbjResult;
        this.currentHandBBJPayoutConfig = rakeConfig;
      } else {
        /* ── THE MINI JACKPOT (BBJ phase 6 of 6, Dan 2026-09-07) ────────────
           The main bar was not met. Dan's second tier catches the hand that
           came close, at a rule that differs by game because the games do:
           hold'em ACES FULL OR BETTER losing, PLO ANY QUADS losing. Measured
           over seven days that is 3.4 a day and 0.6 a day - one rule for both
           would have been a lottery in one game and a shrug in the other.

           IT CANNOT OVERRULE THE MAIN. It is reached only from this else
           branch, so `detectBBJHit` has already said no; and the payout RPC
           shares the main's idempotency key (pool, table, hand), so one hand
           can produce one payout of either kind and never both. The money is a
           flat amount per stakes tier out of `backup_balance` - a reserve that
           until now nothing spent - never out of the jackpot itself. */
        /* A MINI DRILL STANDS IN FOR THE MINI'S DETECTION, AND FOR NOTHING
           ELSE (2026-09-11). Same construction as the main drill one branch
           up: the showdown is real - real players, real board, real pot, real
           chips out of the real reserve - and only the VERDICT is injected.
           `miniRule` says `drill` rather than borrowing a real rule's name,
           because every downstream reader of that field (the near-miss table,
           the settlement log, the notification) would otherwise record a
           synthetic verdict as `aces_full_or_better` and make a drill
           indistinguishable from the thing it is drilling. */
        const miniResult =
          drillKind === 'mini' && drillResult
            ? { ...drillResult, miniRule: 'drill' as const }
            : detectMiniBBJHit(
                this.currentHandShowdownResults,
                this.currentHandWinnerIds,
                variant,
                this.currentHandPotSize,
                this.tableInfo.big_blind,
                dealtInPlayerIds.length,
                dealtInPlayerIds,
                /* `board` carries Dan's 2026-10-11 rule into the mini: both
                   hole cards must play, exactly as for the main. */
                { doubleBoard: this.currentHandCommunityCards2.length > 0, board: bbjBoard }
              );

        if (miniResult.hit) {
          const miniTierId = getTierIdForBB(this.tableInfo.big_blind);
          console.log(
            `[ServerTableEngine:${this.tableId}] *** MINI BBJ HIT (${miniResult.miniRule}) *** ` +
              `tier ${miniTierId}, loser ${miniResult.loserUserId} (${miniResult.loserHand?.name}), ` +
              `winner ${miniResult.winnerUserId} (${miniResult.winnerHand?.name})`
          );
          this.currentHandMiniBBJHit = miniResult;
          this.currentHandMiniBBJTierId = miniTierId;
          /* The mini's OWN detected counter (2026-09-11). It must not touch
             the main's: `bbjHitsDetectedTotal` is documented as one half of
             the difference `detected - paid`, and a mini landing in it would
             be read as a main jackpot that never delivered. */
          EngineMetrics.bbjMiniHitsDetectedTotal.inc(1);

          /* The same event the main jackpot emits, carrying `kind: 'mini'` so
             a client can show a smaller celebration - and so an older client,
             which reads no `kind`, still shows something rather than nothing.
             Same freshness stamp and same retention window as phase 1 built
             for the main, because a mini reaches a reconnecting socket the
             same way. */
          this.hub?.emitEvent(this.tableId, {
            type: 'bbj_hit',
            kind: 'mini',
            table_id: this.tableId,
            hand_number: this.handCount,
            emitted_at: Date.now(),
            replay_until: Date.now() + 60_000,
            loser: { userId: miniResult.loserUserId, hand: miniResult.loserHand },
            winner: { userId: miniResult.winnerUserId, hand: miniResult.winnerHand },
            tableShare: { playerIds: dealtInPlayerIds },
            variant,
            miniTierId,
            miniRule: miniResult.miniRule,
            qualifyingHandLabel: miniResult.qualifyingHandLabel,
          });
        }

        // NEAR-MISS 2026-08-18: no hit — but did someone make a qualifying
        // losing hand and miss on exactly one condition? Teaching the rules
        // in the moment beats a rules page nobody opens. Display only: this
        // branch moves no money and cannot gate a payout.
        /* THE MAIN BAR IS INSIDE THE MINI BAR, so a hand that nearly won the
           MAIN jackpot nearly won the mini too, for the same reason. Without
           this flag settlement wrote TWO bbj_near_misses rows and emitted TWO
           bbj_near_miss hub events for one hand - the player was toasted
           twice, once "would have qualified" and once "would have taken the
           Mini", and every per-hand near-miss count double-counted
           not_enough_players, pot_too_small and winner_not_quads. */
        let mainNearMissReported = false;
        try {
          const nearMiss = detectBBJNearMiss(
            this.currentHandShowdownResults,
            this.currentHandWinnerIds[0],
            variant,
            this.currentHandPotSize,
            this.tableInfo.big_blind,
            dealtInPlayerIds.length,
            bbjBoard
          );
          if (nearMiss.nearMiss) {
            mainNearMissReported = true;
            console.log(
              `[ServerTableEngine:${this.tableId}] BBJ near miss (${nearMiss.reason}): ` +
                `${nearMiss.userId} held ${nearMiss.handName}`
            );
            /* AND WRITE IT DOWN (2026-09-07). Until now this branch produced a
               console line and a hub event that expires in seconds, so after
               the fact nothing could distinguish "no qualifying hand occurred"
               from "one occurred and a gate refused it". That is exactly the
               question the jackpot's seventeen-day silence turned on, and it
               was unanswerable from this database (CLAUDE.md 10.86 rule 1).
               Fire-and-forget: a cosmetic banner, and now a row, must never be
               able to break settlement. */
            void recordBBJNearMiss({
              tableId: this.tableId,
              clubId: this.tableInfo?.club_id ?? null,
              handNumber: this.handCount,
              variant,
              bigBlind: this.tableInfo?.big_blind ?? null,
              potSize: this.currentHandPotSize,
              playersDealt: dealtInPlayerIds.length,
              userId: nearMiss.userId,
              handName: nearMiss.handName,
              reason: nearMiss.reason,
              message: nearMiss.message,
            }).catch(() => undefined);
            this.hub?.emitEvent(this.tableId, {
              type: 'bbj_near_miss',
              table_id: this.tableId,
              hand_number: this.handCount,
              user_id: nearMiss.userId,
              hand_name: nearMiss.handName,
              reason: nearMiss.reason,
              message: nearMiss.message,
            });
          }
        } catch (nmErr) {
          // A cosmetic banner must never break settlement.
          console.warn(`[ServerTableEngine:${this.tableId}] BBJ near-miss check failed:`, nmErr);
        }

        /* THE MINI'S OWN NEAR MISS (phase 3, 2026-09-11). The check above only
           ever judged the MAIN rule, and only for a loser who had already
           cleared the MAIN hand bar - so the mini, which exists to catch the
           beats the main turns away, had no near-miss record at all. Measured
           that day: 50 near misses in seven days, ZERO about the mini, and 13
           of them `both_cards_must_play`, a rule the mini DROPS. Its rate was
           unmeasurable and its tuning guesswork.

           Reasons are prefixed `mini_`, the same shape settlement already uses
           for `mini_refused:<reason>`, so one table carries both jackpots and a
           query can always tell them apart. Display and record only: like the
           main's, this branch moves no money and cannot gate a payout. */
        try {
          /* Only when the main said nothing. A loser who cleared the MAIN bar
             has necessarily cleared the MINI bar (hold'em AAAJJ+ with an ace
             in hand is a subset of aces-full-or-better; Omaha KKKK is a subset
             of any quads), and `miniMinPlayersDealt` ships equal to the main's,
             so the two detectors agree on every shared gate. The mini's record
             is the one that adds something exactly when the main is silent -
             the beats the main rule turns away, which is what the mini is for. */
          const miniNearMiss = mainNearMissReported
            ? { nearMiss: false as const }
            : detectMiniBBJNearMiss(
                this.currentHandShowdownResults,
                this.currentHandWinnerIds,
                variant,
                this.currentHandPotSize,
                this.tableInfo.big_blind,
                dealtInPlayerIds.length,
                { doubleBoard: this.currentHandCommunityCards2.length > 0, board: bbjBoard }
              );
          if (miniNearMiss.nearMiss) {
            console.log(
              `[ServerTableEngine:${this.tableId}] MINI BBJ near miss (${miniNearMiss.reason}): ` +
                `${miniNearMiss.userId} held ${miniNearMiss.handName}`
            );
            void recordBBJNearMiss({
              tableId: this.tableId,
              clubId: this.tableInfo?.club_id ?? null,
              handNumber: this.handCount,
              variant,
              bigBlind: this.tableInfo?.big_blind ?? null,
              potSize: this.currentHandPotSize,
              playersDealt: dealtInPlayerIds.length,
              userId: miniNearMiss.userId,
              handName: miniNearMiss.handName,
              reason: miniNearMiss.reason,
              message: miniNearMiss.message,
            }).catch(() => undefined);
            this.hub?.emitEvent(this.tableId, {
              type: 'bbj_near_miss',
              table_id: this.tableId,
              hand_number: this.handCount,
              user_id: miniNearMiss.userId,
              hand_name: miniNearMiss.handName,
              reason: miniNearMiss.reason,
              message: miniNearMiss.message,
            });
          }
        } catch (nmErr) {
          console.warn(
            `[ServerTableEngine:${this.tableId}] MINI BBJ near-miss check failed:`,
            nmErr
          );
        }
      }
    }

    // Step 6: Clean up advanced modules between hands.
    // OFFER-CONFIG FIX 2026-08-21: this used to call dispose(), which ALSO
    // deleted the table's configuration - and configure() only ever runs in
    // start(). Both features therefore worked for exactly one hand per engine
    // restart and were dead for every hand after it. endHand() clears the
    // hand's offers and timers and leaves the config alone.
    this.runItTwiceEngine.endHand(this.tableId);
    this.insuranceEngine.endHand(this.tableId);
    // Note: straddleEngine persists (auto-straddle enrollment persists)
    // (RakebackEngine deleted 2026-08-29 — weighted contributed rake law;
    // per-player rake credit is allocated at banking time and by the settler.)

    // SETTLEMENT STEP 12: Calculate rakeback (done in postHandTasks)
    // SETTLEMENT STEP 9-11: Leaderboards, achievements, VIP points (done in postHandTasks)

    // Record telemetry for this hand
    this.engineTelemetry.recordPlayerCount(this.tableId, players.length);

    // FIX 211: Bible V8 §1.9 — Track postHandTasks promise so dealingLoop can await
    // it before starting the next hand, preventing stale DB stacks from race conditions.
    // 2026-08-31: the wrapper stored the whole-settlement promise in
    // postHandTasksPromise. The async task chain fired here must ALSO hold
    // the barrier, so chain it - the loop may deal only when BOTH the rest of
    // this method and every post-hand task are done reading this hand's
    // capture fields.
    // KILL POT (kill-v1): the trigger is evaluated once, here, from this hand's
    // authoritative settlement, and its record rides into the hand's own row.
    this.settleKillPot();
    const priorBarrier = this.postHandTasksPromise;
    const postTasks = this.postHandTasks(players, persistenceGeneration, originalHand).catch(
      (err) => {
        this.finishTerminalBoundaryPersistence(persistenceGeneration, false);
        reportError(err, `ServerTableEngine.${this.tableId}.posthand_error`);
        // A rejected settlement is not a completed hand. Publish the terminal
        // fence synchronously so the dealing loop cannot clear this barrier and
        // reload the pre-hand seats as if the write had succeeded.
        this.killForRestart('post_hand_settlement_failed');
        throw err;
      }
    );
    this.postHandTasksPromise = priorBarrier
      ? Promise.all([priorBarrier, postTasks]).then(() => undefined)
      : postTasks;
    this.trackSettlementInFlight(this.postHandTasksPromise);
    this.currentHandWinnerIds = [];

    // Rabbit Hunt: Broadcast captured remaining deck ONLY when the hand
    // ended before the river was dealt. If the board already had all 5
    // cards revealed (full showdown), there's nothing to "see" — the
    // event would just confuse the UI by offering a paid reveal of cards
    // the player already saw. Round 65: gate on board.length < 5.
    // Read the board length CAPTURED above, not the live controller: by the
    // time this runs the controller may already be nulled, and an optional
    // chain onto a null controller yields [], i.e. "board length 0", which
    // offers a rabbit hunt on a hand that ran all the way to the river.
    // Captured, not re-read. `this.handCount` is a live field reassigned by
    // allocateGlobalHandNumber() at the next deal, and the emit below runs in a
    // .then(). Reading it there could stamp the NEXT hand's number onto THIS
    // hand's cards and eligibility set — the client posts that number back, the
    // lookup misses, and the player is told the hand is no longer available for
    // a hand they are still looking at.
    const handNumber = this.handCount;
    const offer = this.rabbitHuntOffers.get(handNumber);
    const boardLength = offer?.boardLength ?? 5;
    const handReachedRiver = boardLength >= 5;
    // FIX-D3 2026-07-19 (Bible V8 §11): honor the table's rabbit-hunt toggle.
    // The event was emitted unconditionally, offering rabbit hunt even where
    // the host disabled it. Default allowed unless explicitly off.
    const rabbitAllowed =
      (this.tableInfo as { allow_rabbit_hunt?: boolean })?.allow_rabbit_hunt !== false;
    if (offer && offer.cards.length > 0 && !handReachedRiver && rabbitAllowed) {
      // Dan 2026-08-25: this is an AVAILABILITY SIGNAL, not the cards.
      //
      // It used to carry `rabbit_cards` — the five real remaining cards — in a
      // room-wide broadcast to every socket at the table, before anyone had
      // paid anything. The paywall was a client-side `if`. Anyone watching the
      // websocket read the run-out for free, and so did every opponent.
      //
      // The cards now leave the server only through revealRabbitHunt(), one
      // authenticated player at a time, after fn_consume_rabbit_hunt has taken
      // a VIP monthly use, a purchased use, or five diamonds.
      //
      // It is still a ROOM-WIDE broadcast, so it carries who may act on it
      // rather than assuming everyone who receives it can. Without that, a
      // spectator — or a player who had just sat down and was not dealt in —
      // got a live Rabbit Hunt button whose only possible outcome was the
      // server refusing them. The eligibility set is already held here; it
      // simply was not being sent.
      void this.getRabbitHuntCost()
        .then((diamondCost) => {
          this.hub?.emitEvent(this.tableId, {
            type: 'rabbit_hunt_available',
            table_id: this.tableId,
            hand_number: handNumber,
            // How many cards a reveal would show: flop-fold → turn+river, turn-fold
            // → river only, preflop-fold → the full five.
            current_board_length: boardLength,
            cards_available: Math.min(offer.cards.length, 5 - boardLength),
            // Only these players were dealt into the hand.
            eligible_user_ids: Array.from(offer.eligible),
            // The LIVE price from feature_pricing. The button used to render a
            // hardcoded 5 from the client's FEATURE_PRICING while the charge came
            // from the table, so a repricing in the dashboard made the label lie.
            diamond_cost: diamondCost,
            // Offers expire, so the client can stop showing a button that would
            // now be refused.
            expires_at: offer.offeredAt + RABBIT_HUNT_OFFER_TTL_MS,
          });
        })
        .catch((err) =>
          // Fire-and-forget off the settlement path, so it must carry its own
          // catch: an unhandled rejection here would take the process down over
          // a decoration. The player simply gets no rabbit-hunt offer.
          reportError(err, 'ServerTableEngine.rabbit_hunt_offer_emit_error')
        );
    }

    // ── ADDITIVE event-sourcing shadow (#1): replay + chip-conservation verify at hand end ──
    if (this.shadowRecorder) {
      try {
        this.shadowRecorder.recordHandEnded(this.handCount);
        const finalSeats = players.map((pp) => ({
          seat: pp.seat_number,
          userId: pp.user_id,
          stack: pp.stack,
        }));
        this.shadowRecorder.finalize({ seats: finalSeats });
      } catch (e) {
        reportError(e, 'ServerTableEngine.EVENT_SHADOW_finalize_error');
      }
      this.shadowRecorder = null;
    }
    // ── ADDITIVE observability (#5): close the hand span (feeds hand-duration histogram) ──
    if (this.handSpan) {
      try {
        this.handSpan.end();
      } catch {
        /* tracing must never affect gameplay */
      }
      this.handSpan = null;
    }
  }

  // ═════════════════════════════════════════════════════════════════════════════
  // POST-HAND TASKS
  // ═════════════════════════════════════════════════════════════════════════════

  /** Horse river value alarm (2026-10-23): pure in-memory audit of a committed
   * hand's horse actions from its settled snapshot, scheduled after the
   * current turn. No database reads; never throws (HorseRiverValueAudit). */
  protected observeHorseRiverValueAfterCommit(
    snap: {
      handNumber: number;
      variant?: string | null;
      holeCards: RiverValueAuditInput['holeCards'];
      actions: unknown;
    },
    tableInfo: {
      game_variant?: string | null;
      cap_enabled?: boolean | null;
      cap_bb?: unknown;
      big_blind?: unknown;
    }
  ): void {
    const handNumber = snap.handNumber;
    const input: RiverValueAuditInput = {
      variant: snap.variant || tableInfo.game_variant || 'nlh',
      holeCards: snap.holeCards,
      actions: snap.actions as RiverValueAuditInput['actions'],
      capEnabled: tableInfo.cap_enabled === true,
      capBb: Number(tableInfo.cap_bb) || 0,
      bigBlind: Number(tableInfo.big_blind) || 0,
    };
    this.tableImmediate('river_value_audit', () =>
      observeCommittedHandRiverValue({ tableId: this.tableId, handNumber }, input)
    );
  }

  /** Existing cash refill boundary: PLO5 habits, or mandatory 1/2 maximum. */
  protected async topUpPlo5Horses(
    players: SeatedPlayer[],
    handNumber: number,
    horsesReloadedThisHand: ReadonlySet<string>
  ): Promise<void> {
    if (
      this.tableInfo?.arena?.asset === 'diamonds' ||
      this.isTournamentTable() ||
      isMaintenanceFrozen()
    )
      return;
    const variant = this.tableInfo?.game_variant;
    const maximumCash = isMaximumHorseCashStake(this.tableInfo);
    if (maximumCash && !players.some((player) => player.is_horse)) return;
    if (!isPlo5Variant(variant) && !maximumCash) return;
    // Never a Lightning table: its Cluster refills through the pooled
    // auto-rebuy on the session's anchor seat. A Cluster table whose
    // Lightning switch has not been read yet is treated as Lightning.
    if (this.clusterLightningEnabled === true) return;
    if (this.tableInfo?.cluster_id && this.clusterLightningEnabled !== false) return;
    // Unlimited fixed-limit tables still need a finite voluntary horse refill
    // target, matching the existing entry/rebuy sizing. This is not a table cap.
    const maxBuyIn =
      this.getMaxBuyIn() ??
      Math.max(
        Number(this.tableInfo?.min_buy_in) || 0,
        (Number(this.tableInfo?.big_blind) || 0) * 200
      );
    if (!Number.isFinite(maxBuyIn) || !(maxBuyIn > 0)) return;
    const batch = await readHorseTopUpBatch(
      this.tableId,
      () => this.lifecycleCanMutate() && !isMaintenanceFrozen(),
      maxBuyIn,
      this.tableInfo?.cluster_id,
      maximumCash
    );
    if (!batch || !this.lifecycleCanMutate()) return;
    for (const horse of players) {
      if (!horse.is_horse || horsesReloadedThisHand.has(horse.user_id)) continue;
      if (isMaintenanceFrozen() || !this.lifecycleCanMutate()) return;
      const seat = batch.get(horse.user_id);
      if (!seat || !seat.autoTopUp || !seat.clubId || seat.sittingOut || seat.leaving) continue;
      const wanted = horseAutoTopUpWanted({
        userId: horse.user_id,
        variant,
        stack: Number(horse.stack),
        maxBuyIn,
        autoTopUp: seat.autoTopUp,
        smallBlind: this.tableInfo?.small_blind,
        bigBlind: this.tableInfo?.big_blind,
      });
      if (!(wanted > 0)) continue;
      const amount = cappedAutoTopUp({
        userId: horse.user_id,
        wanted,
        wallet: seat.wallet,
        investedThisTable: seat.invested,
        smallBlind: this.tableInfo?.small_blind,
        bigBlind: Number(this.tableInfo?.big_blind) || 0,
        minBuyIn: Number(this.tableInfo?.min_buy_in) || 0,
        maxBuyIn,
      });
      if (!(amount > 0)) {
        // Counted only when it was a real reload, not a sliver of a blind.
        if (wanted >= (Number(this.tableInfo?.big_blind) || Infinity)) {
          bankrollEvent('topup_refused');
        }
        continue;
      }
      const funding = await autoRebuyHorse(
        this.tableId,
        horse.user_id,
        amount,
        this.tableInfo?.club_id || '',
        handNumber,
        'topup'
      );
      if (!this.lifecycleCanMutate()) return;
      if (funding.status === 'pending') {
        this.requestPendingAddOnSweep();
        continue;
      }
      if (funding.status !== 'funded') continue; // declined or unknown: no chips moved here
      horse.stack = funding.stack;
      this.hub?.emitEvent(this.tableId, {
        type: 'add_on_applied',
        table_id: this.tableId,
        seat: horse.seat_number ?? null,
        user_id: horse.user_id,
        amount,
        stack: funding.stack,
        kind: 'addon',
        timestamp: Date.now(),
      });
      bankrollEvent('topup_funded');
      console.log(
        `[ServerTableEngine:${this.tableId}] Horse Auto Top Up: ${horse.username} +${amount} -> ${funding.stack}`
      );
    }
  }

  protected async postHandTasks(
    players: SeatedPlayer[],
    persistenceGeneration: number,
    /** The hand's controller facts, taken by settleCompletedHand before its
     *  first await. Absent means unknown: the row is written without a memory
     *  domain rather than with one read from whatever hand is live now. */
    originalHand: OriginalHandFacts | null = null
  ): Promise<void> {
    /* ═══ THIS HAND'S RECORD IS CAPTURED BEFORE THE FIRST AWAIT (2026-08-31)
       Everything below used to read the live `this.currentHand*` fields and
       `this.handCount` between awaited database calls. Those fields belong to
       whatever hand the table is on NOW - dealHand blanks them and reallocates
       the hand number - so any path that let the dealing loop advance during
       settlement (see handleHandCompleteEvent's barrier note) wrote hand N's
       row from hand N+1's empty capture. Snapshot synchronously, before the
       first await can yield, and read ONLY the snapshot from here down. The
       Maps/arrays are copied shallowly: settlement only reads them, and
       nothing else mutates their elements after HAND_COMPLETE. */
    const originalMemoryBlinds = originalHand?.blinds ?? null;
    const snap = {
      publicMemoryDomain: originalMemoryBlinds
        ? publicMemoryDomainFromRules(
            'table',
            originalMemoryBlinds.ante,
            originalMemoryBlinds.bigBlindAnte
          )
        : null,
      handNumber: this.handCount,
      allInRunoutWitness: originalHand?.allInRunoutWitness ?? null,
      variant: this.currentHandVariant,
      potSize: this.currentHandPotSize,
      rake: this.currentHandRake,
      cashRakePolicy: this.currentHandCashRakePolicy,
      bbjFee: this.currentHandBBJFee,
      communityCards: [...this.currentHandCommunityCards],
      communityCards2: [...this.currentHandCommunityCards2],
      communityCards3: [...this.currentHandCommunityCards3],
      bombPot: this.currentHandBombPot,
      // KILL POT: this hand's kill_pot record (kill hand, next kill, cancellation).
      killPot: this.currentHandKillRecord,
      // PER-HAND OPTION RECEIPTS: this hand's count, copied (the next deal starts a new one).
      // Plain language only (no helper): a snapshot is taken wherever settlement runs, and a count that is
      // not there is simply no receipts. The hand save re-checks every text before it writes a row.
      // THE TRIAL (2026-12-03): this hand's trial receipts, copied (the next deal starts a new list).
      horseTrialReceipts:
        Array.isArray(this.currentHandTrialReceipts) && this.currentHandTrialReceipts.length > 0
          ? [...this.currentHandTrialReceipts]
          : undefined,
      horseOptionReceipts:
        this.currentHandOptionReceipts instanceof Map && this.currentHandOptionReceipts.size > 0
          ? (Object.fromEntries(this.currentHandOptionReceipts) as Record<string, number>)
          : undefined,
      ritExtraBoards: this.currentHandRitExtraBoards,
      ritBoards: this.currentHandRitBoards,
      cadence: this.currentHandCadence,
      startedAt: this.currentHandStartedAt,
      winners: [...this.currentHandWinners],
      // HORSE CASH STACK CEILING: this hand's pinned runtime settings, read after the snapshot.
      runtimeSettings: this.currentHandRuntimeSettings,
      pots: this.currentHandPots,
      actions: [...this.currentHandActions],
      contributions: new Map(this.currentHandContributions),
      sawFlopForMoney: this.currentHandSawFlopForMoney,
      diamondRakeSchedule: this.currentHandDiamondRakeSchedule,
      holeCards: new Map(this.currentHandHoleCards),
      dealerSeat: this.currentHandDealerSeat,
      perPotAwards: [...this.currentHandPerPotAwards],
      // WHO WON EACH RUN (2026-09-04): the per-board record the felt already
      // reads off pot_win. It was built, broadcast, and then dropped at the
      // write, so a run-it-3-times scoop was recorded as one board's hand name.
      winnersByBoard: [...this.currentHandWinnersByBoard],
      showdownResults: [...this.currentHandShowdownResults],
      insuranceSettlements: [...this.currentHandInsuranceSettlements],
      insuranceNet: this.currentHandInsuranceNet,
      cashoutRedirects: new Map(this.currentHandCashoutRedirects),
      returnedUncalled: new Map(this.currentHandReturnedUncalled),
      bbjHit: this.currentHandBBJHit,
      bbjPayoutConfig: this.currentHandBBJPayoutConfig,
      miniBbjHit: this.currentHandMiniBBJHit,
      miniBbjTierId: this.currentHandMiniBBJTierId,
      dealtStacks: new Map(this.currentHandDealtStacks),
      seatGenerations: new Map(this.currentHandSeatGenerations),
      // Capture bank values before settlement yields, just like the hand's
      // money and cards. A late continuation must not read the next hand's bank.
      timeBanks: new Map(
        players.map((p) => [
          p.user_id,
          {
            time_bank_uses_remaining: this.timeBankEngine.getPaidUsesRemaining(
              this.tableId,
              p.user_id
            ),
            time_bank_remaining: this.timeBankEngine.getRemainingSeconds(this.tableId, p.user_id),
            persisted_time_bank: p.persisted_time_bank ? { ...p.persisted_time_bank } : undefined,
          },
        ])
      ),
    };
    /* EVIDENCE ONLY (2026-11-12, HVH2D-EXE-002). One count per settled hand,
       taken here before the first await: was the hand's row built with a
       memory domain or without one. Before the repair every cash showdown
       hand was built without one; after it, absent should read near zero. It
       counts what settlement built, not what the database stored. Named
       *_seen because both are occurrences, not layers. */
    noteFire(
      snap.publicMemoryDomain
        ? 'hand_memory_domain_recorded_seen'
        : 'hand_memory_domain_absent_seen'
    );
    const stageTiming = new PostHandStageTiming(snap.handNumber);
    this.postHandStageTiming = stageTiming;
    // ═══════════════════════════════════════════════════════════════════════
    // Bible V8 §1.9: SETTLEMENT PIPELINE (continued) — Steps 8-15
    // Steps 1-7 completed in HAND_COMPLETE handler above
    // ═══════════════════════════════════════════════════════════════════════

    // AUDIT E8 (2026-08-15): the settlement pipeline below used to be one
    // straight-line sequence with a single catch at the CALLER. Any step that
    // threw aborted every step after it: a hand-history transport error could
    // skip rake distribution (leaving raked chips with no unbanked-fee queue
    // entry), BBJ banking, pending add-ons, leave processing, and the STEP 15
    // unlock. Every step now runs in its own guard: a failure is reported
    // (and, for money steps, raised as a durable CRITICAL financial alert)
    // and the remaining steps still run. Order is unchanged; steps still run
    // sequentially because later steps read state earlier steps produce.
    /* ═══ TWO LANES UNDER THE HOLD (Dan 2026-09-07) ═══════════════════════
       "LOTS OF HANDS ARE NOT STARTING THE NEXT HAND 2 SECONDS AFTER THE HAND
       IS COMPLETED ... SOME UP TO 10 SECONDS+."

       The dealing loop waits on this chain before it will reload the roster
       (the settlement barrier, top of dealingLoop), and the chain ran every
       step in one file order: record, rake, jackpot, then add-ons, horses,
       leavers, table status. On the engine box a PostgREST round trip is
       250-700ms, so a plain cash hand paid seven or eight of them in a row -
       3-5s - against a completion hold of 2.1-3.5s. The felt sat in
       await_post_hand_tasks for a mean 5.9s per hand (measured 2026-09-07
       from /health's loop phases).

       The steps fall into two lanes with no dependency between them:

         THE RECORD  hand_history -> rake_distribution -> bbj_contribution ->
                     promo_playthrough -> insurance_ledger -> bbj_mini_payout
                     -> bbj_payout -> tournament_chip_sync
         THE SEATS   pending_addons -> horse_rebuys -> horse_top_ups ->
                     chip_continuity -> horse_cashouts -> horse_table_talk -> deferred_sitouts ->
                     leave_pending -> table_unlock

       runStep files each step by NAME into its lane (STEP_LANE) and returns
       at once; a step is run after the previous step of its own lane, in
       file order, and the loop's barrier waits for both lanes at the end.
       The step bodies and every `await runStep('...')` line keep their
       shape, which is also what the ordering laws pin. A step with no lane
       entry - sync_stacks, or anything added later without one - is run
       and awaited in place, before anything that follows it in the file,
       exactly as every step used to be. The authoritative hand commit is
       explicitly awaited before either lane may begin later work. Nothing
       in the seats lane reads `v_handHistoryId`, and nothing in the record
       lane reads a seat the other lane changed - the hand row is written
       from `playersForRecord`, copied synchronously before either lane
       starts.

       ONE exception keeps the old serial order, and it is the money one: a
       jackpot or insurance hand. bbj_mini_payout and bbj_payout write
       `updatedStacks` onto the very `players` the seats lane reads for
       "who busted", "who cashes out" and the add-on cap ("must run AFTER
       BBJ payouts", step 8e), so on those hands every seats step waits for
       the whole record lane exactly as before. Every other hand pays the
       longer lane instead of the sum. `snap` is the only hand state read in
       either lane (StaleContinuationSweep law). */
    const STEP_LANE: Record<string, 'record' | 'seats'> = {
      hand_history: 'record',
      rake_distribution: 'record',
      bbj_contribution: 'record',
      promo_playthrough: 'record',
      insurance_ledger: 'record',
      bbj_mini_payout: 'record',
      bbj_payout: 'record',
      tournament_chip_sync: 'record',
      pending_addons: 'seats',
      horse_rebuys: 'seats',
      horse_top_ups: 'seats',
      chip_continuity: 'seats',
      horse_cashouts: 'seats',
      horse_table_talk: 'seats',
      deferred_sitouts: 'seats',
      leave_pending: 'seats',
      table_unlock: 'seats',
    };
    /* ═══ A BOUNDARY IS NOT LOST TO ONE SLOW ROUND TRIP (2026-09-11) ══════
       How many EXTRA attempts a step gets when it fails TRANSIENTLY. Absent
       means none, which is every step's behaviour today and stays the default
       - a retry is opt-in, per step, and only where re-running the step is
       idempotent BY CONSTRUCTION rather than by inspection. Replaying an
       executed money write is the hazard CLAUDE.md's production DDL policy
       rule 6 names, and the shared Supabase client refuses to retry a timeout
       for exactly that reason.

       `leave_pending` qualifies: its first act is to re-read which seats still
       carry `leave_pending = true`, and each cash-out is one transaction
       behind `atomic_seat_cashout_locked`. A seat that already left is no
       longer in the answer, so a second attempt cannot pay it twice - it
       cashes out whoever is still waiting and nobody else.

       Drift incident bf4ef6e0 is why: `[postHandTasks.step_failed.
       leave_pending] Error: supabase_timeout`, six times, on the flat 15s
       client deadline (services/supabase/client.ts). One stall discarded the
       whole boundary - every departure AND the announced seat moves beside
       them - for want of a second try 250ms later. */
    const STEP_RETRY: Record<string, number> = {
      leave_pending: 2,
      // Retry only the original captured request inside logHandHistory.
      // This mutable callback also contains reflection and must run once.
    };
    /* A STEP THAT CANNOT LOSE A CHIP DOES NOT PAGE AS IF IT HAD (2026-10-01).
       `leave_pending` is moneyCritical because it is the step that returns
       a leaver's whole stack to their wallet - and that is why its FAILURE
       is not a money event. Read the step: the only things that can throw
       out of it are the departures ENUMERATION read (table_seats, before any
       write), the seat-move read and the seat-move execution (a move is not
       a leave: no cash-out, no money). The cash-out itself,
       fn_cashout_seat_occupancy, is one transaction per seat and
       processLeavePending swallows its failure per seat (atomicCashout's
       onFailed), so a refused cash-out never throws here; the seat simply
       keeps leave_pending = true, and the next boundary - this generation's
       or a successor's - re-reads it and tries again. Every path that throws
       leaves every pending seat exactly where it was.

       Measured 2026-09-28 to 2026-09-30: 14 leave_pending_failed criticals,
       14 drift incidents, 6 of them supabase_timeout and 8 lock timeout, all
       on the enumeration or move READ; fn_unaccounted_seat_exits(4 days)
       returned 0 rows and no live seat on any of the 14 tables still
       carried leave_pending. Nothing was owed. The board carried fourteen
       criticals for fourteen deferred boundaries.

       So the step's failure alert is a warning that says what it is - a
       boundary deferred, no chips at stake - and asserts moves_chips:false,
       which fn_ca_financial_alert_to_incident reads as "do not file a
       critical drift incident". A persistent cash-out refusal has its own
       witness: the seat stays leave_pending with its stack intact and
       atomicCashout logs every refusal; a leave that never completes is
       visible on the table, not lost. */
    const STEP_FAILURE_SEVERITY: Record<string, 'critical' | 'warning'> = {
      leave_pending: 'warning',
    };
    const STEP_FAILURE_MOVES_CHIPS: Record<string, boolean> = {
      leave_pending: false,
    };
    /* Two short waits, inside one hand boundary. The felt already holds for
       2.1-3.5s between hands, so 250ms + 1s costs nothing a player can see,
       and a stall longer than that is not a blip. */
    const STEP_RETRY_BACKOFF_MS = [250, 1_000];

    const lanesCanOverlap =
      !snap.bbjHit?.hit && !snap.miniBbjHit && snap.insuranceSettlements.length === 0;
    const lanes: Record<'record' | 'seats', Promise<void>> = {
      record: Promise.resolve(),
      seats: Promise.resolve(),
    };
    /* The record is written from the stacks the hand ENDED with. Copied here,
       synchronously, so a rebuy or an add-on the seats lane credits while the
       record lane is still on its first round trip can never reach the row. */
    const playersForRecord = players.map((p) => ({ ...p }));

    const runStep = async (
      stepName: string,
      moneyCritical: boolean,
      fn: (diagnostic?: LeavePendingAttempt) => Promise<void>
    ): Promise<void> => {
      const timing = stageTiming.queue(stepName, STEP_LANE[stepName] ?? 'record');
      const exec = async (): Promise<void> => {
        // A successor generation may acquire the table while this step waits
        // behind another lane operation. Re-prove authority at execution, not
        // merely when the promise is queued, before beginning a new decision.
        if (!this.lifecycleCanMutate()) {
          timing.finish('lifecycle_denied');
          return;
        }
        timing.start();
        const started = performance.now();
        let outcome = 'returned';
        const budget = STEP_RETRY[stepName] ?? 0;
        const diagnostic =
          stepName === 'leave_pending'
            ? new LeavePendingDiagnostic(this.tableId, snap.handNumber, persistenceGeneration)
            : undefined;
        let attempts = 0;
        try {
          for (;;) {
            attempts++;
            const attempt = diagnostic?.beginAttempt(attempts);
            if (attempts === 1) this.recordLeavePendingGuard(attempt, 'runStep_entry', true);
            try {
              await fn(attempt);
              if (attempts > 1) outcome = 'retried';
              break;
            } catch (err) {
              attempt?.rejected(err);
              /* Only a database that BLINKED is worth another try, and only
                 while this generation still owns the table. Every refusal the
                 database gives on purpose is a decision, not a queue, and it
                 falls straight through to the report below exactly as before. */
              // Preserve the original short-circuit order and exact calls.
              if (attempts > budget) {
                attempt?.retryDecision('budget_exhausted');
                throw err;
              }
              if (!ServerTableEngineBase.isTransientDbError(err)) {
                attempt?.retryDecision('non_transient');
                throw err;
              }
              const retryAllowed = this.lifecycleCanMutate();
              this.recordLeavePendingGuard(attempt, 'runStep_retry', retryAllowed);
              if (!retryAllowed) {
                attempt?.retryDecision('lifecycle_denied');
                throw err;
              }
              attempt?.retryDecision('retry_scheduled');
              await this.sleep(STEP_RETRY_BACKOFF_MS[attempts - 1] ?? 1_000);
            }
          }
        } catch (err) {
          outcome = 'threw';
          // Copy before reportError can prefix the original Error message.
          const failureEvidence = diagnostic?.snapshot();
          reportError(err, `postHandTasks.step_failed.${stepName}`, {
            tableId: this.tableId,
            handNumber: snap.handNumber,
          });
          if (moneyCritical) {
            const movesChips = STEP_FAILURE_MOVES_CHIPS[stepName] ?? true;
            await raiseFinancialAlert(
              STEP_FAILURE_SEVERITY[stepName] ?? 'critical',
              `postHandTasks.${stepName}_failed`,
              `Post-hand step ${stepName} threw for hand #${snap.handNumber}` +
                (attempts > 1 ? ` after ${attempts} attempts` : '') +
                (movesChips
                  ? '; later steps continued'
                  : '; later steps continued. No chips moved and none can be lost on this path: every pending departure stays leave_pending with its stack and is re-read at the next hand boundary'),
              {
                table_id: this.tableId,
                hand_number: snap.handNumber,
                error: describeError(err),
                attempts,
                retry_budget: budget,
                moves_chips: movesChips,
                ...(stepName === 'hand_history'
                  ? { hand_request_identity_v1: handRequestIdentity }
                  : {}),
                ...(failureEvidence ? { leave_pending_diagnostic_v1: failureEvidence } : {}),
              },
              // ONE OPEN ALERT PER HAND PER STEP, not one per pass over it.
              // The subject is the hand: a step that fails for hand #N is the
              // same fact however many times this or a later engine generation
              // re-reports it. See financialAlerts.raiseFinancialAlert.
              `${this.tableId}:${snap.handNumber}`,
              this.tableId
            );
          }
        } finally {
          timing.finish(outcome === 'threw' ? 'threw' : 'returned');
          try {
            const elapsed = Math.max(0, performance.now() - started);
            const labels = {
              step: stepName,
              audience: this.humansSeated() > 0 ? 'human' : 'horse',
              format: this.tableFormat(),
              outcome,
            };
            EngineMetrics.settlementStepCount.inc(1, labels);
            EngineMetrics.settlementStepDuration.inc(elapsed, labels);
            EngineMetrics.settlementStepSlow.inc(elapsed >= 1000 ? 1 : 0, labels);
          } catch {
            /* Metrics must never interrupt settlement or error recovery. */
          }
        }
      };
      const lane = STEP_LANE[stepName];
      if (!lane) {
        await exec();
        return;
      }
      const after =
        lane === 'seats' && !lanesCanOverlap
          ? Promise.all([lanes.record, lanes.seats]).then(() => undefined)
          : lanes[lane];
      lanes[lane] = after.then(exec);
    };

    /* ═══ TOURNAMENT CHIPS ARE CONSERVED HAND BY HAND (chip-std Lane F, 2026-09-02)
       A tournament hand has no rake and no BBJ drop, so the players who were
       dealt in must hold, after settlement, exactly what they were dealt
       with. The database only checks conservation when rake is declared,
       and the engine declares none for tournaments, so until now a hand
       whose stacks did not add up was written as if they did. Tournament
       chips decide the winner; a total the engine cannot account for must
       not reach the record. On a violation: CRITICAL alert with the hand id
       and both totals, and NEITHER stack write below runs - the pre-hand
       stacks stay persisted, which is the only total anyone can vouch for.
       Pure decision: tournamentChipConservation.ts. */
    let tournamentHandConserved = true;
    if (this.isTournamentTable() && snap.dealtStacks.size > 0) {
      const verdict = checkTournamentChipConservation({
        dealt: snap.dealtStacks,
        settled: players.map((p) => ({ user_id: p.user_id, stack: p.stack })),
        rake: 0,
      });
      if (!verdict.ok) {
        tournamentHandConserved = false;
        const detail =
          `tournament hand #${snap.handNumber} at table ${this.tableId} does not conserve: ` +
          `dealt ${verdict.dealtTotal}, settled ${verdict.settledTotal}, delta ${verdict.delta}` +
          (verdict.missing.length > 0
            ? `, ${verdict.missing.length} dealt player(s) with no settled stack`
            : '') +
          ' - stacks NOT persisted, pre-hand stacks stand';
        reportError(
          new Error(`[ServerTableEngine] ${detail}`),
          'Tournament.chip_conservation_broken'
        );
        await raiseFinancialAlert('critical', 'Tournament.chip_conservation_broken', detail, {
          table_id: this.tableId,
          tournament_id: this.tableInfo?.tournament_id ?? null,
          hand_number: snap.handNumber,
          dealt_total: verdict.dealtTotal,
          settled_total: verdict.settledTotal,
          delta: verdict.delta,
          missing: verdict.missing,
        });
      }
    }

    /* ═══ A TOURNAMENT SEAT STACK IS A WHOLE CHIP (2026-09-11) ══════════════
       `tournament_players.chips` is an INTEGER column and `table_seats.stack`
       is numeric(15,2). The authoritative commit writes both from one target
       and then asserts they agree, so a fractional target is refused whole -
       `tournament % hand % did not durably sync every final seat stack` - and
       this generation is killed with the hand behind it. 56 hands across 15
       tables died that way between 00:00 and 01:37 UTC today (drift incident
       07ebac1d), and 500 more on 2026-09-08/09 under the older sentence
       `accepted tournament hand produced fractional stack ...`.

       The inlet was the auto-escalated blind level and it is closed at source
       (tournament/blindEscalation.ts). This says the invariant OUT LOUD at the
       boundary where the payload is built, so the next inlet arrives named -
       seat, field and value - instead of as a generic database sentence after
       the hand is already gone. It does not repair: a tournament hand is held
       to exact conservation, so rounding a seat here would only exchange this
       refusal for a conservation refusal. See tournamentWholeChips.ts. */
    if (this.isTournamentTable()) {
      const whole = checkTournamentWholeChips(
        players.map((p) => ({
          user_id: p.user_id,
          stack: cents(p.stack),
          stack_before: cents(snap.dealtStacks.get(p.user_id) ?? p.stack),
        }))
      );
      if (!whole.ok) {
        const detail =
          `tournament hand #${snap.handNumber} at table ${this.tableId} carries ` +
          `${whole.offenders.length} fractional chip value(s) the roster column cannot store: ` +
          `${describeFractionalSeats(whole.offenders)} - the database will refuse this hand whole`;
        reportError(new Error(`[ServerTableEngine] ${detail}`), 'Tournament.fractional_seat_stack');
        await raiseFinancialAlert('critical', 'Tournament.fractional_seat_stack', detail, {
          table_id: this.tableId,
          tournament_id: this.tableInfo?.tournament_id ?? null,
          hand_number: snap.handNumber,
          offenders: whole.offenders,
          fraction_total: whole.fractionTotal,
        });
      }
    }

    // A conservation refusal is an authoritative settlement fault.  Keep the
    // table connected but parked; no history, rake, BBJ, add-on, elimination
    // wake or unlock may run for a hand whose accepted stacks do not exist.
    if (!tournamentHandConserved) {
      this.setLoopPhase('settlement_fault_conservation');
      while (this.running) await this.sleep(1_000);
      return;
    }

    // ─── THE HAND'S IDENTITY IS DECIDED HERE, NOT BY THE DATABASE ──────────
    /* `v_handHistoryId` below is populated only from the authoritative commit
       receipt. The three consumers that need a durable row - replay broadcast,
       stats facts and the integrity feed - therefore never run ahead of it.

       `v_handId` is a different question: WHICH hand is this. The money path
       needs that answer before the row exists, and until today it did not have
       one. `atomic_distribute_rake` was called with `p_hand_id => NULL` on
       every hand whose insert had not come back yet, and a null there costs
       three separate things (measured on production 2026-09-07, 24 hours):

         - 173 cash hands banked their rake with ZERO `rake_attributions`
           rows, because that ledger keys on hand_id. Nobody at those tables
           earned anything from the hand - no VIP points, no agent or
           super-agent commission, no rakeback basis, horse or human alike
           (CLAUDE.md 10.5);
         - `uq_rake_records_hand_id` is UNIQUE ... WHERE hand_id IS NOT NULL,
           so it deduped nothing and an in-line retry could book the club
           twice (36 hands carried two or three copies in seven days);
         - the 15-minute re-drive and the hourly repair both ask "does any
           rake_records row name this hand?", were told no, and banked it
           again. 384 hands between 2026-09-02 and 2026-09-07: 719.49 chips of
           rake and 93.14 of BBJ drop that no pot ever paid.

       Minting the uuid here removes the null instead of compensating for it
       (CLAUDE.md 10.12). `hand_history.id` has no incoming foreign key from
       `rake_records`, `rake_attributions` or `bbj_contributions`, so the
       booking and history land together under exactly this id. */
    const v_handId = randomUUID();
    // KILL POT: a kill this hand triggers is keyed to the row it is written in.
    const killPotRecord = this.killSchedule.bindTriggerHandId(
      snap.handNumber,
      v_handId,
      snap.killPot
    );
    // A response-body timeout may replay the exact RPC. Time is part of the
    // accepted-hand payload hash, so freeze it once; recomputing Date.now()
    // on retry turns a committed hand into a deterministic payload conflict.
    const acceptedHandEndedAt = Date.now();
    this.lastAcceptedHandEndedAtMs = acceptedHandEndedAt;
    const acceptedHandStartedAt = snap.startedAt || acceptedHandEndedAt;
    let v_handHistoryId: string | null = null;
    let authoritativeCommitSucceeded = false;
    const settlementLeaseAuthority = this.getEngineLeaseAuthority();
    const durablePostCommitObligations = settlementLeaseAuthority?.verified === true;
    // Identity of this request, not a claim that it committed or rolled back.
    // Preserve the same UUID in both failure reports so later table progress
    // cannot stand in for this hand's canonical completion receipt.
    const handRequestIdentity = Object.freeze({
      version: 1,
      table_id: this.tableId,
      hand_number: snap.handNumber,
      hand_id: v_handId,
      post_commit_required: durablePostCommitObligations,
    });
    const isDiamondCash = this.tableInfo?.arena?.asset === 'diamonds';
    await runStep('hand_history', true, async () => {
      if (this.tableInfo) {
        const tableInfo = this.tableInfo;
        /* ═══ THE RAKE IS RE-PRICED FROM THE ROSTER THAT IS SENT ═════════
           `fn_poker_diamond_settle_cash_hand` recomputes the rake from
           `sum(contributed)` and `count(dealt_in)` over the stacks payload
           built below, and refuses the hand when the engine's number differs.
           So the guard is given those same three facts, derived from the SAME
           roster and the SAME maps the payload reads - not from `snap.potSize`
           or a seat count, which are different questions that usually have
           the same answer. A mismatch is then named here, by the engine that
           produced it, with the hand not yet submitted.

           Summed RAW, and whole only because the guard says so: the guard
           holds every contribution to a whole Diamond (it always has, through
           `amounts`) BEFORE it re-prices, so by the time the pot is used it is
           the same integer sum the settler will add up. Normalising here
           instead would quietly round a fractional contribution into a rake,
           which is the one thing this payload must never do. */
        const diamondRakeFacts = isDiamondCash
          ? {
              pot: playersForRecord.reduce(
                (total, player) => total + (snap.contributions.get(player.user_id) ?? 0),
                0
              ),
              dealtIn: playersForRecord.filter((player) => snap.dealtStacks.has(player.user_id))
                .length,
              sawFlop: snap.sawFlopForMoney,
            }
          : null;
        const diamondJackpotFacts = diamondRakeFacts
          ? {
              ...diamondRakeFacts,
              variant: snap.variant || tableInfo.game_variant || 'nlh',
              doubleBoard: snap.communityCards2.length > 0 || snap.communityCards3.length > 0,
            }
          : null;
        const diamondJackpot = diamondJackpotFacts
          ? diamondCashJackpotVerdict({
              schedule: snap.diamondRakeSchedule?.jackpot,
              facts: diamondJackpotFacts,
              bigBlind: tableInfo.big_blind,
              showdown: snap.showdownResults,
              winnerIds: snap.winners.map((winner) => winner.userId),
              dealtUserIds: [...snap.dealtStacks.keys()],
              communityCards: snap.communityCards,
            })
          : null;
        assertDiamondAcceptedHand({
          arena: tableInfo.arena,
          verifiedLease: durablePostCommitObligations,
          variant: snap.variant || tableInfo.game_variant || 'nlh',
          rakeSchedule: snap.diamondRakeSchedule,
          rakeFacts: diamondRakeFacts,
          jackpotSchedule: snap.diamondRakeSchedule?.jackpot,
          jackpotFacts: diamondJackpotFacts,
          rake: snap.rake,
          bbj: snap.bbjFee,
          inflow: snap.insuranceNet,
          insuranceCount: snap.insuranceSettlements.length,
          amounts: [
            snap.potSize,
            ...snap.contributions.values(),
            ...snap.returnedUncalled.values(),
            ...playersForRecord.map((player) => player.stack),
            ...snap.dealtStacks.values(),
          ],
        });
        // ── SECURITY 2026-08-17: apply the auto-muck gate to the WRITE ──
        //
        // `currentHandShowdownResults` is built in ServerTableEngineHandEvents
        // on the SHOWDOWN event, from EVERY participant, before the winners are
        // known. It is a full evaluation set, not a reveal set — the comment at
        // that site (AUDIT FIX 2026-07-19) says so explicitly, which is why the
        // `showdown_cards_revealed` broadcast was moved to the WINNERS handler
        // and gated there.
        //
        // The persistence path never got that gate. logHandHistory fans this
        // array into three columns of one row — `hole_cards`, `dispute_review`
        // and `player_summaries` — and `hand_history_authenticated_select`
        // lets ANY participant of a hand read that whole row. So every player
        // could mine every opponent's mucked holdings for any hand they were
        // dealt into. Measured on 2026-08-17: 2,706 rows carrying 3,953 losing
        // players' hole cards in a single hour.
        //
        // handHistory.ts already documents the intended policy above its own
        // loop — "Mucked cards are deliberately never stored ... a game
        // integrity problem, not a feature". This restores that intent. The
        // in-memory array is deliberately NOT filtered: bad-beat-jackpot
        // detection needs the losing hand.
        //
        // FOLLOW-UP 2026-08-17: derive the winners from `currentHandWinners`,
        // NOT `currentHandWinnerIds`. postHandTasks() is fired WITHOUT await
        // (see FIX 211, ~40 lines above) and the very next synchronous line is
        // `this.currentHandWinnerIds = []`. So by the time this code runs
        // inside postHandTasks, that array is always empty — gating on it
        // filtered out EVERY holding including the winners', which silently
        // emptied hand_history.hole_cards (verified: 0 of 611 hands stored any
        // cards). `currentHandWinners` is reset only when the NEXT hand starts
        // dealing, and dealingLoop awaits postHandTasksPromise first, so it is
        // still populated here — it is passed to this same logHandHistory call
        // as `winners` a few lines below.
        // UPDATE 2026-08-18 (Dan): the rule above is unchanged - a holding may
        // be stored only if the table showed it - but WHAT the table shows has
        // changed. A showdown now turns every hand face up (see the WINNERS
        // handler in ServerTableEngineHandEvents), so the revealed set and the
        // persisted set are once again the same thing. Passing autoMuck=false
        // keeps this write in lockstep with that broadcast; if the two ever
        // disagree, hand_history either hides cards the table showed or stores
        // cards it did not.
        //
        // The set is still not "everyone dealt in": HandController builds it
        // from getActivePlayers(), which excludes folded and sitting-out
        // players, so the leak this gate was added for on 2026-08-17 (3,953
        // losing holdings in one hour) stays closed - those players never
        // enter the array to begin with.
        const winnerIds = new Set(snap.winners.map((w) => w.userId));
        // SHOWDOWN SYSTEM 2026-08-25: the module's rule is "a holding may be
        // exposed only if the table already showed it" — and a hand the engine
        // ruled muckable was never shown. Filter mucked hands here (voluntary
        // shows override via isMuckedAtShowdown) so the participant-readable
        // hand_history matches what the table displayed. The full dealt-card
        // record for audit/integrity still rides the separate holeCardsAll
        // capture, exactly as before.
        const revealedShowdownResults = selectRevealedShowdownResults(
          snap.showdownResults.filter((r) => !this.isMuckedAtShowdown(r.userId)),
          winnerIds,
          this.showHandPlayers,
          false
        );

        // ── MUCKED-WINNER INVARIANT (2026-08-25) ────────────────────────────
        // A hand the reveal system withheld can NEVER be a hand that was paid:
        // applyShowdownRevealRules auto-tables every hand that wins or ties.
        // If this ever fires, the muck ruling and the payout disagreed — a
        // money/privacy consistency break worth a page, not a log line. It
        // runs per hand, in the settlement path, so it can't be missed by a
        // sampling job. RIT hands pass trivially (all hands force-revealed).
        if (snap.showdownResults.length >= 2) {
          const revealedIds = new Set(revealedShowdownResults.map((r) => r.userId));
          const paidButHidden = [...winnerIds].filter(
            (id) => !revealedIds.has(id) && snap.showdownResults.some((r) => r.userId === id)
          );
          if (paidButHidden.length > 0) {
            await raiseFinancialAlert(
              'critical',
              'ServerTableEngine.mucked_winner_invariant',
              `Hand ${snap.handNumber} on table ${this.tableId}: winner(s) ${paidButHidden.join(
                ','
              )} were withheld from the reveal set - the muck ruling and the payout disagree`,
              { tableId: this.tableId, handNumber: snap.handNumber, userIds: paidButHidden }
            );
          }
        }

        // SHOWDOWN POLISH 2026-08-25 (persistence): what the table actually
        // SAW, for replays and dispute review — reveal order, muck ruling,
        // and hand identity for revealed hands only. A mucked entry carries
        // no hand name, description, or cards: participants can read this
        // row back, and a mucked range stays private (2026-08-17 leak rule).
        const showdownReveal = snap.showdownResults.map((r) => {
          const mucked = this.isMuckedAtShowdown(r.userId);
          return mucked
            ? {
                user_id: r.userId,
                seat: r.seat ?? -1,
                reveal_order: r.revealOrder ?? 0,
                mucked: true,
              }
            : {
                user_id: r.userId,
                seat: r.seat ?? -1,
                reveal_order: r.revealOrder ?? 0,
                mucked: false,
                hand_name: r.handName,
                hand_description: r.handDescription ?? '',
              };
        });

        const dailyMissionEvents = !handRecordsDailyMissionEvents({
          arenaAsset: tableInfo.arena?.asset,
          isTournament: this.isTournamentTable(),
        })
          ? []
          : buildDailyMissionHandEvents({
              dealtPlayerIds: snap.holeCards.keys(),
              roster: players.map((player) => ({
                userId: player.user_id,
                isHorse: player.is_horse,
              })),
              winners: snap.winners,
              showdownResults: snap.showdownResults,
              pots: snap.pots,
              perPotAwards: snap.perPotAwards,
            });

        /* THE BOMB BREAKDOWN TRAVELS WITH THE HAND (2026-09-06).
           These used to be written after the hand row, unawaited, so the
           breakdown could be the half that did not land - 3 of 125 bomb pots
           in one measured hour had no award units at all. Handed to
           logHandHistory they commit in the same transaction as the row they
           describe, through fn_ca_commit_hand_settlement, with stacks and the
           projection outbox. */
        const bombAwardUnits =
          snap.bombPot && snap.perPotAwards.length > 0
            ? snap.perPotAwards.map((a) => ({
                pot_index: a.potIndex,
                board: a.board ?? 1,
                side: a.low ? 'low' : 'high',
                user_id: a.userId,
                amount: a.amount,
                hand_name: a.hand?.name ?? null,
              }))
            : snap.bombPot && (snap.winners?.length ?? 0) > 0
              ? /* THE ROW MUST STILL COMMIT (2026-09-06). Since 20260906143315
                   the database refuses a bomb hand that distributed chips and
                   carries no award units. A bomb hand that produced winners
                   but an empty per-pot award array (the 'bomb_award_units_
                   empty' defect reported below) would therefore be refused
                   by the authoritative transaction - hand, stacks, rake link,
                   facts and all. The winners list IS the money
                   that left the pot: on 966 of 966 bomb hands measured over
                   six hours its amounts summed to the distributable pot to the
                   cent. So the breakdown is derived from it, one unit per
                   winner, and the defect is still reported. */
                snap.winners.map((w) => ({
                  pot_index: w.potIndex ?? 0,
                  board: 1,
                  side: 'high',
                  user_id: w.userId,
                  amount: w.amount,
                  hand_name: w.hand?.name ?? null,
                }))
              : undefined;

        const leaseAuthority = settlementLeaseAuthority;
        const contributionRecord = Object.fromEntries(snap.contributions.entries());
        const returnedUncalledRecord = Object.fromEntries(snap.returnedUncalled.entries());
        const insuranceRecords =
          !isDiamondCash && !this.isTournamentTable() && tableInfo.club_id
            ? snap.insuranceSettlements.map((settlement) => ({
                club_id: tableInfo.club_id,
                player_id: settlement.playerId,
                equity_percent: settlement.equity,
                premium:
                  settlement.kind === 'ev_cashout'
                    ? (snap.cashoutRedirects.get(settlement.playerId) ?? 0)
                    : settlement.premium,
                insured_amount: settlement.insuredAmount,
                payout: settlement.payout,
                player_won: !settlement.won,
                kind: settlement.kind,
              }))
            : [];
        const acceptedPostCommitFacts = durablePostCommitObligations
          ? {
              contributions: contributionRecord,
              returned_uncalled: returnedUncalledRecord,
              insurance: insuranceRecords,
              ...(diamondJackpot ? { diamond_jackpot: diamondJackpot } : {}),
            }
          : undefined;
        const postCommitObligations = durablePostCommitObligations
          ? {
              version: 1 as const,
              time_banks: playersForRecord.map((player) => {
                const timeBank = snap.timeBanks.get(player.user_id);
                if (!timeBank) {
                  throw new Error('atomic hand commit refused (missing_time_bank_snapshot)');
                }
                return {
                  ...requireHandSeatGeneration(snap.seatGenerations, player.user_id),
                  user_id: player.user_id,
                  uses_remaining: timeBank.time_bank_uses_remaining,
                  seconds_remaining: timeBank.time_bank_remaining,
                };
              }),
              rake:
                !isDiamondCash && !this.isTournamentTable() && snap.rake > 0 && tableInfo.club_id
                  ? {
                      club_id: tableInfo.club_id,
                      amount: snap.rake,
                      bbj: snap.bbjFee,
                      pot: snap.potSize,
                      num_players: snap.contributions.size,
                      contributions: contributionRecord,
                      returned_uncalled: returnedUncalledRecord,
                      tournament_id: tableInfo.tournament_id || null,
                      method: 'WEIGHTED_CONTRIBUTED',
                    }
                  : null,
              bbj_contribution:
                !isDiamondCash && !this.isTournamentTable() && snap.bbjFee > 0 && tableInfo.club_id
                  ? {
                      club_id: tableInfo.club_id,
                      amount: snap.bbjFee,
                      big_blind: tableInfo.big_blind,
                    }
                  : null,
              promo_playthrough:
                !isDiamondCash && !this.isTournamentTable() && tableInfo.club_id
                  ? [...snap.contributions.entries()]
                      .filter(([uid, amount]) => Boolean(uid) && amount > 0)
                      .map(([uid, amount]) => ({
                        club_id: tableInfo.club_id,
                        user_id: uid,
                        wagered: amount,
                      }))
                  : [],
              insurance: insuranceRecords,
              pending_addons:
                !isDiamondCash && !this.isTournamentTable()
                  ? { enabled: true as const, max_buy_in: this.getMaxBuyIn() }
                  : null,
            }
          : undefined;
        const reviewTourneyCtx = tableInfo.tournament_id
          ? getTournamentBrainContextSnapshot(String(tableInfo.tournament_id)).context
          : null;
        const reviewFinalTable =
          reviewTourneyCtx !== null &&
          reviewTourneyCtx.playersLeft > 0 &&
          reviewTourneyCtx.playersLeft <= Math.max(2, reviewTourneyCtx.seatsPerTable || 9) &&
          reviewTourneyCtx.spotsPaid >= 2;
        const reviewNearBubbleOrPayJump =
          reviewTourneyCtx !== null
            ? Boolean(reviewTourneyCtx.nearBubble || reviewFinalTable)
            : undefined;
        const reviewTournamentStage =
          reviewTourneyCtx !== null
            ? reviewTourneyCtx.nearBubble
              ? 'near_bubble'
              : reviewFinalTable
                ? 'final_table'
                : reviewTourneyCtx.inMoney
                  ? 'itm'
                  : 'early'
            : undefined;
        const observedHands = this.hub?.completedObserverReceipts?.(this.tableId, snap.handNumber);
        const commitAuthoritativeHand = () =>
          logHandHistory({
            tableId: this.tableId,
            observedHands,
            publicMemoryDomain: snap.publicMemoryDomain,
            handId: v_handId,
            seatGenerations: snap.seatGenerations,
            bombAwardUnits,
            nitGame: tableInfo.nit_game === true,
            // THE FLOOR TRAVELS WITH THE HAND (2026-09-06). A horse at a
            // floored table is REQUIRED to play above it (10.5, vpipFloorMul),
            // so its VPIP there cannot be judged against the winning-player
            // band - see HorsePlayStats and fn_horse_frequency_leaks.
            vpipFloor: this.vpipFloor(),
            tournamentId: tableInfo.tournament_id || undefined,
            nearBubbleOrPayJump: reviewNearBubbleOrPayJump,
            tournamentStage: reviewTournamentStage,
            handNumber: snap.handNumber,
            // VARIANT OVERRIDE 2026-08-28 (spec §10.1/§20): the variant this
            // hand was DEALT as - plo4 on a PLO4 bomb hand at an NLH table.
            // Falling back to the table label only when the capture is absent.
            gameVariant: snap.variant || tableInfo.game_variant || 'nlh',
            smallBlind: tableInfo.small_blind,
            bigBlind: tableInfo.big_blind,
            potSize: snap.potSize,
            rakeAmount: snap.rake,
            cashRakePolicy: snap.cashRakePolicy,
            bbjAmount: snap.bbjFee,
            communityCards: snap.communityCards,
            communityCards2: snap.communityCards2,
            // TRIPLE-BOARD BOMB POT 2026-08-27: board 3 + the frozen bomb facts
            // (trigger reason, ante, board count - spec §20).
            communityCards3: snap.communityCards3,
            bombPot: snap.bombPot,
            // KILL POT (kill-v1): null on a hand that neither played, set nor
            // cancelled a kill. The atomic insert names only real columns.
            killPot: killPotRecord,
            horseOptionReceipts: snap.horseOptionReceipts,
            horseTrialReceipts: snap.horseTrialReceipts,
            // COMPLETENESS PASS 2026-08-26: RIT boards 2..N, first-class. The
            // rit_board_N pseudo-actions in `actions` stay for old readers.
            ritBoards: snap.ritExtraBoards,
            cadence: snap.cadence,
            startedAt: acceptedHandStartedAt,
            endedAt: acceptedHandEndedAt,
            winners: snap.winners,
            // Per-board winners for any multi-board hand; NULL otherwise (see
            // handHistory.ts). This is the record that says which run went to
            // whom, with what - `winners` is only the paid totals.
            winnersByBoard: snap.winnersByBoard,
            // POT-LEVEL SETTLEMENT (Dan section 29). Captured at WINNERS, when
            // the breakdown still exists. `winners` already carry `potIndex`;
            // this is the other half of that pair, and without it the number is
            // an index into an array nobody stored. Together they let the
            // elimination sweep credit a knockout to the winner(s) of the pot
            // that held the busted player's last chips.
            pots: snap.pots,
            // Keep later-pot and hi/lo identities without changing paid totals.
            // Written atomically with the same accepted hand, never rebuilt later.
            perPotAwards: snap.perPotAwards,
            /* THE ROSTER IS THE RLS KEY (2026-09-04). hand_history is readable by
             `players @> [{userId}]`, so a hand whose roster is missing a
             participant is a hand that participant can never open, and one
             with an empty roster is invisible to everyone in it. The roster
             here is the dealing loop's array; if it disagrees with who was
             dealt cards or who was paid, the hand was still played - write
             the union, and say so loudly, rather than lose it. */
            players: (() => {
              const roster = playersForRecord.map((p) => ({
                userId: p.user_id,
                username: p.username,
                seat: p.seat_number,
                stack: p.stack,
                cards: [] as string[],
              }));
              const seen = new Set(roster.map((r) => r.userId));
              const seatOf = (uid: string): number => {
                const sd = snap.showdownResults.find((r) => r.userId === uid);
                if (sd && typeof sd.seat === 'number') return sd.seat;
                const act = snap.actions.find(
                  (a) => a.userId === uid && typeof a.seat === 'number'
                );
                return act ? act.seat : 0;
              };
              const missing = [
                ...snap.holeCards.keys(),
                ...snap.winners.map((w) => w.userId),
              ].filter((uid, i, arr) => uid && !seen.has(uid) && arr.indexOf(uid) === i);
              for (const uid of missing) {
                seen.add(uid);
                roster.push({
                  userId: uid,
                  username: 'Player',
                  seat: seatOf(uid),
                  stack: 0,
                  cards: [],
                });
              }
              if (missing.length > 0 || roster.length === 0) {
                console.error(
                  `[hand_history] roster disagreed with the hand: hand=${snap.handNumber} table=${this.tableId} rosterLen=${players.length} added=${missing.length}`
                );
              }
              return roster;
            })(),
            // An anonymous table's hand is stored with the seat names the felt
            // showed and stamped anonymous; user ids are unchanged.
            anonymous: tableInfo.is_anonymous === true,
            actions: snap.actions,
            allInRunoutWitness: snap.allInRunoutWitness,
            // STATS FACT LAYER 2026-08-21: engine-memory values the write used to
            // discard. Rationale in services/supabase/handFacts.ts.
            clubId: tableInfo.club_id,
            contributions: snap.contributions,
            holeCardsAll: snap.holeCards,
            roster: playersForRecord.map((p) => ({ userId: p.user_id, isHorse: p.is_horse })),
            // ASSISTANT FIX 2026-08-16: both of these were already computed on
            // the engine for this hand and then thrown away at the write.
            //
            // showdownResults carries the revealed holdings (captured in
            // ServerTableEngineHandEvents on SHOWDOWN, used until now only for
            // bad-beat-jackpot detection). buttonSeat is currentHandDealerSeat.
            // Without the first, the personal assistant can show a leak but not
            // the hand that proves it; without the second, it cannot compute a
            // positional leak at all.
            showdownResults: revealedShowdownResults,
            dailyMissionEvents,
            buttonSeat: snap.dealerSeat,
            showdownReveal,
            atomicCommit: {
              /* Rounded, as the writer this replaced did (services/supabase/
                 tables.ts `rounded()`); the replacement dropped it and these
                 two fields are the source of the non-cent rows in
                 club_member_table_state / club_member_daily_stats. */
              stacks: playersForRecord.map((p) => ({
                ...requireHandSeatGeneration(snap.seatGenerations, p.user_id),
                user_id: p.user_id,
                stack: cents(p.stack),
                stack_before: cents(
                  handStackBefore(snap.seatGenerations, snap.dealtStacks, p.user_id, p.stack)
                ),
                /* ═══ A DIAMOND CASH HAND SENDS ITS RAKE FACTS (2026-10-05) ══
                   Migration 20261005183028 made the Diamond settler recompute
                   the rake from the owner's published economics, and with
                   `cash_rake_enabled` reading `yes` it refuses by name
                   (`diamond_cash_rake_facts_required`) any hand whose roster
                   does not carry `contributed`, `dealt_in` and
                   `hand_saw_flop`. The router forwards this payload unchanged,
                   so the facts ride on it.

                   DIAMOND ONLY, DELIBERATELY. The chip path builds its own
                   canonical roster from a fixed key list, so these keys are
                   additive there too - but a chip hand has nothing to say with
                   them, and the chip payload stays byte-identical rather than
                   "probably ignored".

                   Nothing is computed here: diamondCashRakeFacts.ts reads each
                   fact from the one place the engine already keeps it. */
                ...(isDiamondCash
                  ? {
                      ...diamondCashRakeFactsFor({
                        userId: p.user_id,
                        contributions: snap.contributions,
                        dealtStacks: snap.dealtStacks,
                        handSawFlop: snap.sawFlopForMoney,
                      }),
                      hand_double_board: diamondJackpotFacts?.doubleBoard ?? false,
                    }
                  : {}),
              })),
              rake: this.isTournamentTable() ? 0 : snap.rake,
              bbj: this.isTournamentTable() ? 0 : snap.bbjFee,
              inflow: snap.insuranceNet,
              ...(leaseAuthority?.verified
                ? {
                    leaseInstanceId: INSTANCE_ID,
                    leaseGeneration: leaseAuthority.generation,
                    postCommitObligations,
                    acceptedPostCommitFacts,
                  }
                : {}),
              assertLeaseAuthority: () => {
                if (!this.hasCurrentEngineLeaseAuthority()) {
                  throw new Error('atomic hand commit refused (lease_proof_expired)');
                }
              },
              /* A FINISHED HAND OUTLIVES ITS DEALER'S PROOF (2026-10-04). This
                 hand was dealt, played and shown under a valid lease. If the
                 proof lapses before it is retained (a database stall longer
                 than the stale window: 55 such cash hands were disposed at
                 2026-10-03 23:43), the writer still retains the exact
                 original under this generation, then refuses. The successor
                 settles it through fn_ca_resume_hand_submission. Cash only:
                 a tournament retention keeps the fresh-heartbeat rule. */
              retainWhenLeaseLapses:
                leaseAuthority?.verified === true && leaseAuthority.scope === 'cash',
            },
          });
        let result: Awaited<ReturnType<typeof commitAuthoritativeHand>>;
        try {
          // The writer proves authority before its first request and, for a
          // lapsed cash proof, retains the original before refusing.
          result = await commitAuthoritativeHand();
          if (!result.settlementCommitted || !result.handId) {
            throw new Error('atomic hand commit refused (missing_commit_receipt)');
          }
          // HORSE RIVER VALUE ALARM (2026-10-23): audit the committed hand after
          // this turn. Guarded: the alarm can never touch settlement.
          try {
            this.observeHorseRiverValueAfterCommit(snap, tableInfo);
          } catch {
            /* the alarm never affects a committed hand */
          }
        } catch (err) {
          const message = describeError(err);
          // Qualified rollback retries now finish inside logHandHistory with
          // the original captured payload. Preserve4453's diagnostic branch
          // for an exhausted refusal; runStep does not rebuild this callback,
          // and the final unproved-hand gate below still terminates the engine.
          if (ServerTableEngineBase.isRolledBackSerializationRefusal(err)) {
            this.setLoopPhase('settlement_lane_contended');
            reportError(err, 'ServerTableEngine.authoritative_hand_lane_contended', {
              tableId: this.tableId,
              handNumber: snap.handNumber,
            });
            throw err;
          }
          const semantic = message.includes('atomic hand commit refused');
          const alertCode = semantic
            ? 'ServerTableEngine.authoritative_hand_semantic_refusal'
            : 'ServerTableEngine.authoritative_hand_unreachable';
          reportError(
            err,
            semantic
              ? 'ServerTableEngine.authoritative_hand_semantic_refusal'
              : 'ServerTableEngine.authoritative_hand_transport_failure',
            { tableId: this.tableId, handNumber: snap.handNumber }
          );

          this.setLoopPhase(semantic ? 'settlement_fault_semantic' : 'settlement_fault_transport');
          this.hub?.emitEvent(this.tableId, {
            type: 'settlement_status',
            table_id: this.tableId,
            hand_number: snap.handNumber,
            reason: semantic ? 'settlement_refused' : 'settlement_delayed',
            timestamp: Date.now(),
          });
          // logHandHistory already performs the bounded identical-response-loss
          // replay. Exhausting it (or receiving a deterministic refusal) makes
          // this generation terminal; resolving normally here would let the
          // loop deal from seats for a hand the database never accepted.
          this.killForRestart(
            semantic ? 'authoritative_hand_semantic_refusal' : 'authoritative_hand_unreachable'
          );
          try {
            await raiseFinancialAlert(
              'critical',
              alertCode,
              semantic
                ? `Table ${this.tableId} hand #${snap.handNumber} was refused by the atomic settlement contract; this engine generation was terminated before every downstream money step`
                : `Table ${this.tableId} hand #${snap.handNumber} exhausted the bounded identical settlement replay; this engine generation was terminated with the same hand behind its causal barrier`,
              {
                table_id: this.tableId,
                hand_number: snap.handNumber,
                error: message,
                ...(semantic ? { hand_request_identity_v1: handRequestIdentity } : {}),
              },
              // Same hand, same subject key. Every engine generation that
              // inherits this hand behind its causal barrier reports the same
              // refusal; the operator needs it once.
              `${this.tableId}:${snap.handNumber}`,
              this.tableId
            );
          } catch (alertError) {
            reportError(alertError, `${alertCode}.alert_failed`, {
              tableId: this.tableId,
              handNumber: snap.handNumber,
            });
          }
          throw err;
        }
        v_handHistoryId = result.handId;
        authoritativeCommitSucceeded = true;
        this.finishTerminalBoundaryPersistence(persistenceGeneration, true);

        // The accepted transaction and its durable obligation envelope remain
        // valid even if the response crossed our proof deadline. Everything
        // below is reflection or a new decision and belongs to the successor.
        if (!this.lifecycleCanMutate()) return;
        // This summary comes from the accepted, committed facts. The earlier
        // hand_complete presentation event is not proof that settlement paid.
        if (result.publicStatsFrame) this.hub?.emitEvent(this.tableId, result.publicStatsFrame);

        // Reflect only the actual paid receipt. The transaction owns the money;
        // response-loss replay returns this same receipt without another credit.
        const jackpotReceipt = result.stackResult?.diamond_jackpot_receipt as
          | {
              paid?: boolean;
              id?: string;
              kind?: 'main' | 'mini';
              total?: number;
              loser?: { userId: string; share: number };
              winner?: { userId: string; share: number };
              tableShare?: number;
              perPlayerShare?: number;
              tablePlayerIds?: string[];
            }
          | null
          | undefined;
        if (isDiamondCash && jackpotReceipt?.paid === true) {
          const emittedAt = Date.now();
          this.hub?.emitEvent(this.tableId, {
            type: 'bbj_hit',
            asset: 'diamonds',
            kind: jackpotReceipt.kind,
            table_id: this.tableId,
            hand_number: snap.handNumber,
            emitted_at: emittedAt,
            replay_until: emittedAt + 60_000,
            loser: {
              userId: diamondJackpot?.loser_user_id,
              hand: { name: diamondJackpot?.loser_hand },
            },
            winner: {
              userId: diamondJackpot?.winner_user_id,
              hand: { name: diamondJackpot?.winner_hand },
            },
          });
          this.hub?.emitEvent(this.tableId, {
            type: 'bbj_payout_complete',
            asset: 'diamonds',
            kind: jackpotReceipt.kind,
            payout_id: jackpotReceipt.id,
            table_id: this.tableId,
            hand_number: snap.handNumber,
            emitted_at: emittedAt,
            replay_until: emittedAt + 60_000,
            totalPayout: jackpotReceipt.total,
            loser: jackpotReceipt.loser,
            winner: jackpotReceipt.winner,
            tableShare: jackpotReceipt.tableShare,
            perPlayerShare: jackpotReceipt.perPlayerShare,
            tablePlayerIds: jackpotReceipt.tablePlayerIds,
          });
          // The same paid Main receipt fans out through the existing club scope.
          if (jackpotReceipt.kind === 'main') {
            const siblings = ServerTableEngineSettlement.liveCashTableIdsInClubs(
              new Set([this.tableInfo.club_id]),
              this.tableId
            );
            if (!this.lifecycleCanMutate()) return;
            const holder = players.find((p) => p.user_id === jackpotReceipt.loser?.userId);
            const announcement = {
              type: 'bbj_hit_global',
              asset: 'diamonds',
              table_id: this.tableId,
              table_name: this.tableInfo.name || 'Diamond Arena',
              club_id: this.tableInfo.club_id,
              hand_number: snap.handNumber,
              emitted_at: emittedAt,
              replay_until: emittedAt + 60_000,
              game_variant: this.tableInfo.game_variant,
              big_blind: this.tableInfo.big_blind,
              winner_user_id: jackpotReceipt.loser?.userId,
              // An anonymous table names its seat, never the player.
              winner_name: this.tableInfo.is_anonymous
                ? anonymousSeatName(holder?.seat_number)
                : holder?.username || 'A Player',
              amount: jackpotReceipt.loser?.share,
              total_payout: jackpotReceipt.total,
              qualifying_hand_label: diamondJackpot?.loser_hand || '',
            };
            for (const siblingId of siblings) this.hub?.emitEvent(siblingId, announcement);
          }
        }

        // Protocol-2 hands carry time banks in the immutable post-commit
        // envelope. The compatibility path retains the old direct write only
        // for isolated harnesses and a rolling protocol-1 process.
        if (!durablePostCommitObligations) {
          await persistTimeBanks(
            this.tableId,
            players.map((p) => ({
              user_id: p.user_id,
              ...snap.timeBanks.get(p.user_id),
            }))
          );
          if (!this.lifecycleCanMutate()) return;
        }

        // Award-unit evidence committed inside the authoritative transaction
        // above. If the detailed per-pot array was unexpectedly absent, the
        // winner-derived fallback preserved the money narrative; report that
        // fidelity degradation without creating a second writer.
        if (
          v_handHistoryId &&
          snap.bombPot &&
          snap.perPotAwards.length === 0 &&
          (snap.winners?.length ?? 0) > 0
        ) {
          reportError(
            new Error(
              `[BombPot] hand ${snap.handNumber} settled with ` +
                `${snap.winners?.length ?? 0} winner(s) but an EMPTY per-pot award ` +
                'array - authoritative award units were reconstructed from aggregate winners'
            ),
            'ServerTableEngine.bomb_award_units_empty'
          );
        }
        // ── Dan 2026-08-15 (item 3): tell the clients the hand's row id ──
        //
        // The discrete `hand_complete` event fires earlier in this file, and
        // at that moment the hand_history row does not exist yet — the insert
        // happens right here, in postHandTasks. So `hand_complete` could never
        // carry an id, and the client had nothing to open a replay with.
        //
        // The client's workaround was to lazily query "my most recent hand"
        // when the replay panel opened. That RACES this insert: tap Replay
        // quickly after a hand and the query returns the PREVIOUS hand, so the
        // player is shown the wrong one. Emitting the real id at the moment it
        // exists removes the race; the lazy lookup stays only as a cold-start
        // fallback for players who joined mid-session.
        if (v_handHistoryId && this.lifecycleCanMutate()) {
          this.hub?.emitEvent(this.tableId, {
            type: 'hand_history_saved',
            table_id: this.tableId,
            hand_number: snap.handNumber,
            hand_id: v_handHistoryId,
            timestamp: Date.now(),
          });
        }

        // ── ADDITIVE anti-cheat feed (#5): observe-only, fire-and-forget, flag-gated (default OFF) ──
        if (this.integrityFeedEnabled && this.lifecycleCanMutate()) {
          try {
            const feedRow: HandHistoryRow = {
              id: v_handHistoryId,
              table_id: this.tableId,
              club_id: this.tableInfo.club_id || null,
              hand_number: snap.handNumber,
              game_variant: this.tableInfo.game_variant || 'nlh',
              small_blind: this.tableInfo.small_blind,
              big_blind: this.tableInfo.big_blind,
              pot_size: snap.potSize,
              rake_amount: snap.rake,
              community_cards: snap.communityCards,
              started_at: snap.startedAt || Date.now(),
              ended_at: Date.now(),
              winners: snap.winners.map((w) => ({ userId: w.userId, amount: w.amount })),
              players: playersForRecord.map((pp) => ({
                userId: pp.user_id,
                seat: pp.seat_number,
                stack: pp.stack,
              })),
              actions: snap.actions,
            };
            integrityFeed.ingestRow(feedRow);
          } catch {
            /* observe-only: never affect settlement */
          }
        }
      }
    });

    // `runStep` queues named lane work and returns immediately. The hand is
    // the authority for every later money and seat mutation, so prove its
    // exact atomic acceptance before those operations may even be queued.
    await lanes.record;

    // runStep reports the failure, but it must not turn a failed authoritative
    // commit into permission to run later money mutations or unlock the table.
    if (!authoritativeCommitSucceeded) {
      this.setLoopPhase('settlement_fault_uncommitted');
      this.killForRestart('authoritative_hand_commit_not_proved');
      throw new Error(
        `authoritative hand commit was not proved for ${this.tableId}#${snap.handNumber}`
      );
    }

    // The field's chip mirror committed with this exact hand, not with its
    // earlier animation event. Fan out to the whole MTT, including viewers
    // at other tables. This carries no cards or player-private state.
    const standingsTournamentId = this.tableInfo?.tournament_id;
    if (standingsTournamentId && this.lifecycleCanMutate()) {
      publishSettledTournamentHand(standingsTournamentId, this.tableId, snap.handNumber);
    }

    /* The exact settlement committed an immutable post-commit envelope before
       returning. Any process may finish that already-authorized work, including
       a predecessor whose local proof expires while this request is in flight;
       only the row-locked database function mutates durable state. Process-local
       reflection remains fenced below. The projection worker is the crash and
       lost-response successor because its outbox DELETE cannot commit until the
       same envelope reports complete. */
    let postCommitStateCanReflect = this.lifecycleCanMutate();
    if (durablePostCommitObligations && v_handHistoryId) {
      let obligationsApplied = false;
      let lastObligationError: unknown = null;
      let attempt = 0;
      /* How many frozen add-on rows the envelope resolved, from the RPC's
         own receipt. Undefined until it answers; the announcer treats an
         absent count as "read to find out". */
      let resolvedAddOnCount: number | undefined;
      const finishObligationsTiming = stageTiming.start('post_commit_obligations', 'barrier');
      const phaseBeforeObligations = this.loopPhase;
      this.setLoopPhase('settlement_post_commit_obligations');
      /* THE DRAIN DOES NOT NEED THE LEASE; THE REFLECTION BELOW STILL DOES
       * (2026-09-12).
       *
       * This loop used to be gated on `lifecycleCanMutate()` - a DEALER-LEASE
       * check - around a call whose contract explicitly disclaims the lease:
       * "This call deliberately carries no dealer lease: once the exact
       * settlement transaction commits, completing its frozen obligations is
       * authorized by the durable hand receipt, not by whichever process
       * happens to resume it."
       *
       * So the one case the barrier exists for - a hand committed by an engine
       * whose proof expired while the settlement was in flight - was the exact
       * case in which the loop body never ran. `attempt` stayed 0, and the
       * give-up branch below filed a CRITICAL financial alert reading "after 0
       * attempt(s)": an alarm about abandoning an envelope this process had
       * never once tried to apply. 935 of 949 such alerts all-time carried
       * `attempts: 0`, 414 of them in the eight hours of the 2026-09-12 lease
       * outage, when every engine in the fleet was losing its proof every 20
       * seconds.
       *
       * The lease term is replaced by a handover budget, and only for the
       * post-fence case: while this engine can still mutate the barrier is
       * unbounded exactly as before. `postCommitStateCanReflect` below is
       * re-read from `lifecycleCanMutate()` and is UNCHANGED - the drain loses
       * the lease term, the reflection never does. */
      /* THE COMMITTED STACKS ARE READ BESIDE THE ENVELOPE (2026-11-09).
         Dan 2026-11-05: the next cash hand starts within two seconds of the
         last one finishing. The stack read below used to be sent only after
         the envelope answered, so every hand's barrier paid one more round
         trip in series (production 2026-11-09, 823 cash hands: the read p50
         147 ms, p99 800 ms, after the envelope's own p99 900 ms).

         It is now sent here, once the hand's atomic commit is proven, and is
         used only when nothing can have written a seat stack since it was
         sent:
           - the envelope's receipt says it resolved no add-on. Its one seat
             writer is resolve_pending_addon over the ids this hand's commit
             froze (every row unresolved at that instant); its other legs
             (rake, BBJ, promo, insurance) never touch table_seats. A count
             of 0 from the hand's own receipt means no envelope wrote a seat
             after this read was sent;
           - no between-hands direct top-up (atomic_table_addon applying to
             the seat) was in flight when it was sent, or started after.
         Anything else - a non-zero or missing count, an overlapping top-up,
         a failed or fenced read - reads again after the envelope exactly as
         before. The next hand is still dealt from its own roster read after
         the whole barrier. */
      const seatCreditsInFlightAtRead = this.directSeatCreditsInFlight ?? 0;
      const seatCreditEpochAtRead = this.directSeatCreditEpoch ?? 0;
      const readCommittedStacks = () =>
        readCommittedSeatStacks({
          read: () =>
            runWithEventDbPriority('high', () =>
              supabase
                .from('table_seats')
                .select('user_id,stack')
                .eq('table_id', this.tableId)
                .is('left_at', null)
            ),
          canReflect: () => this.lifecycleCanMutate(),
          progress: () => this.markProgress(),
          sleep: (ms) => this.sleep(ms),
          report: (error, attempt) =>
            reportError(error, 'ServerTableEngine.post_commit_stack_refresh_failed', {
              tableId: this.tableId,
              attempt,
            }),
        });
      /* An earlier hand's envelope at this table, still unapplied, would be
         completed first by the call below (predecessor_pending) and could
         resolve add-ons after this read; the receipt below counts only this
         hand's. This engine applied the previous envelope itself only when
         envelopeChainApplied is set, and an applied envelope proves every
         earlier one at the table applied (the function refuses otherwise).
         Tournaments never credit cash add-ons (pending_addons is always null)
         and commit final stacks in fn_ca_commit_hand_submission, so overlapping
         readCommittedStacks() beside processHandPostCommitObligations removes
         one full serial PostgREST RTT on every tournament hand (1e532243). */
      const stacksReadBesideEnvelope =
        this.envelopeChainApplied === true &&
        (this.isTournamentTable() ||
          // Chip cash only: a Diamond top-up door writes the seat on its own.
          (!isDiamondCash &&
            // A Lightning hand settles its own envelopes on its anchor tables.
            !this.dealingHaltLock &&
            (!this.tableInfo?.cluster_id || this.clusterLightningEnabled === false))) &&
        seatCreditsInFlightAtRead === 0 &&
        this.lifecycleCanMutate()
          ? readCommittedStacks().then(
              (rows) => ({ ok: true as const, rows }),
              () => ({ ok: false as const, rows: null })
            )
          : null;
      const drainDeadline = Date.now() + POST_COMMIT_DRAIN_BUDGET_MS;
      const mayStillDrain = (): boolean => this.lifecycleCanMutate() || Date.now() < drainDeadline;
      while (!obligationsApplied && mayStillDrain()) {
        attempt++;
        try {
          const outcome = await processHandPostCommitObligations(v_handHistoryId);
          if (outcome.ok !== true) {
            throw new Error(`post-commit obligations refused (${outcome.reason ?? 'unknown'})`);
          }
          // F06 consumes only the exact accepted envelope after durable postcommit
          // completion. Failure stays in this existing retry/failure path.
          if (this.f06CurrentPermit) {
            if (!Number.isSafeInteger(snap.handNumber) || snap.handNumber < 0)
              throw new Error('f06_hand_number_precision');
            try {
              await this.finishF06AcceptedHand(String(snap.handNumber), v_handHistoryId);
            } catch (error) {
              // The completed-envelope transaction also accepts the exact F06
              // permit (f06_accept_hand). Losing local custody after its reply
              // cannot turn that committed receipt back into pending money.
              // A healthy owner, another error, or another hand still refuses.
              if (
                !(error instanceof Error && error.message === 'f06_owner_changed') ||
                this.lifecycleCanMutate() ||
                outcome.hand_id !== v_handHistoryId ||
                outcome.hand_number !== snap.handNumber
              )
                throw error;
            }
          }
          resolvedAddOnCount =
            typeof outcome.pending_addons === 'number' && Number.isFinite(outcome.pending_addons)
              ? outcome.pending_addons
              : undefined;
          obligationsApplied = true;
          this.envelopeChainApplied = true;
        } catch (err) {
          lastObligationError = err;
          if (shouldReportPostCommitAttempt(attempt, err)) {
            reportError(err, 'ServerTableEngine.post_commit_obligations_pending', {
              tableId: this.tableId,
              handNumber: snap.handNumber,
              handId: v_handHistoryId,
              attempt,
            });
          }
          // Deterministic SQL semantic refusals (P0001 / 23505 / 23514 /
          // promo_integrity_*) cannot clear by retrying the same obligation
          // envelope; exit the drain loop so the existing give-up alert below
          // escalates immediately instead of spinning forever behind markProgress.
          if (
            isDeterministicHandCommitSqlError(
              err as { code?: unknown; message?: unknown } | null | undefined
            ) ||
            (err instanceof Error && /sql_semantic_refusal|promo_integrity_/.test(err.message))
          ) {
            break;
          }
          /* THE ALERT BELONGS TO THE GIVE-UP, NOT TO ATTEMPT 1 (2026-09-09).
             A critical financial alert used to be filed here, on the FIRST
             failure, before the bounded retry below had run even once. The
             retry then resolved it - every single time. Measured over the
             1,058 hands that filed this alert on 2026-09-08/09: 1,058 had
             `post_commit_completed_at` set, 0 were still pending, 0 chips
             were stranded. It was a paging alarm for a transient that has
             never once failed to clear.

             The cost was not just noise. Those 1,058 rows each opened their
             own incident and buried the real findings underneath them - a
             treasury reconciliation and a diamond-supply breach sat unread
             on page 30 of a dashboard nobody could scroll. A detector that
             cries wolf 1,058 times is not a strict detector, it is a broken
             one, and section 10.8's rule that an unseen check is no check
             cuts both ways.

             `reportError` above still records every attempt to error reporting (with
             its own budget and throttle), so the transient stays observable.
             What moved is the FINANCIAL ALERT: it now fires only where the
             loop actually abandons the envelope - see `if (!obligationsApplied)`
             below - which is the condition its message has always described. */
          /* The backoff runs post-fence too, or the budget above buys exactly
             one attempt: this was also gated on `lifecycleCanMutate()`, so an
             engine past its proof slept zero and spun its whole handover
             window into one tight retry. `markProgress` writes local watchdog
             state only - no seat, no chip, no row - and on an engine that has
             already been killed for restart it is a no-op the watchdog never
             reads. The sleep is capped by what is left of the handover so the
             ceiling really is the budget. */
          this.markProgress();
          const backoffMs = Math.min(
            Math.round(
              Math.min(150 * 2 ** Math.min(attempt - 1, 5), 5_000) * (0.75 + 0.5 * Math.random())
            ),
            5_000
          );
          const handoverLeftMs = Math.max(0, drainDeadline - Date.now());
          await this.sleep(
            this.lifecycleCanMutate() ? backoffMs : Math.min(backoffMs, handoverLeftMs)
          );
        }
      }
      finishObligationsTiming(obligationsApplied ? 'returned' : 'handoff');
      if (this.loopPhase === 'settlement_post_commit_obligations') {
        this.setLoopPhase(
          this.handForHandResolve !== null
            ? 'parked_for_pause'
            : phaseBeforeObligations === 'settlement_post_commit_obligations'
              ? 'post_hand_hold'
              : phaseBeforeObligations
        );
      }
      postCommitStateCanReflect = this.lifecycleCanMutate();

      if (!obligationsApplied) {
        this.envelopeChainApplied = false;
        // The exact outbox row remains authoritative. This predecessor lost
        // its lifecycle proof; the event-driven successor may finish the DB
        // envelope, but this process must reflect or schedule nothing else.
        if (lastObligationError) {
          reportError(lastObligationError, 'ServerTableEngine.post_commit_handoff', {
            tableId: this.tableId,
            handNumber: snap.handNumber,
            handId: v_handHistoryId,
          });
        }
        /* The envelope really is behind the barrier now: the retry loop is
           over and this process did not apply it. Name the number of attempts
           and the LAST error - `describeError`, not String(err), because the
           thing rejected here is a Supabase PostgrestError and String() would
           print "[object Object]" and tell the next reader nothing. */
        void raiseFinancialAlert(
          'critical',
          'ServerTableEngine.post_commit_obligations_pending',
          `Hand ${this.tableId}#${snap.handNumber} committed, but this engine abandoned its durable post-commit envelope behind the causal settlement barrier after ${attempt} attempt(s); the outbox row remains authoritative and the projection worker is its successor`,
          {
            table_id: this.tableId,
            hand_number: snap.handNumber,
            hand_id: v_handHistoryId,
            attempts: attempt,
            error: describeError(lastObligationError),
          }
        ).catch((alertError) =>
          reportError(
            alertError,
            'ServerTableEngine.post_commit_obligations_pending.alert_failed',
            {
              tableId: this.tableId,
              handNumber: snap.handNumber,
            }
          )
        );
        return;
      } else if (postCommitStateCanReflect) {
        /* Pending add-ons are applied inside the obligation transaction. Read
           the resulting stacks rather than incrementing engine memory from a
           response: a concurrent worker may have completed the row first, and
           its replay receipt intentionally does not claim which process did it. */
        let persistedSeats: Awaited<ReturnType<typeof readCommittedSeatStacks>> = null;
        let persistedSeatError: unknown = null;
        const finishRefreshTiming = stageTiming.start('committed_seat_refresh', 'barrier');
        try {
          const beside = stacksReadBesideEnvelope ? await stacksReadBesideEnvelope : null;
          persistedSeats =
            beside?.ok === true &&
            beside.rows !== null &&
            (resolvedAddOnCount === 0 ||
              (this.isTournamentTable() && resolvedAddOnCount === undefined)) &&
            (this.directSeatCreditsInFlight ?? 0) === 0 &&
            (this.directSeatCreditEpoch ?? 0) === seatCreditEpochAtRead
              ? beside.rows
              : await readCommittedStacks();
          finishRefreshTiming('returned');
        } catch (error) {
          finishRefreshTiming('threw');
          persistedSeatError = error;
        }
        if (!this.lifecycleCanMutate()) {
          postCommitStateCanReflect = false;
        } else if (persistedSeatError) {
          reportError(persistedSeatError, 'ServerTableEngine.post_commit_stack_refresh_failed', {
            tableId: this.tableId,
            handNumber: snap.handNumber,
          });
          this.killForRestart('post_commit_stack_refresh_failed');
          throw persistedSeatError;
        } else {
          const stackByUser = new Map(
            (persistedSeats ?? []).map((seat) => [seat.user_id as string, Number(seat.stack)])
          );
          for (const player of players) {
            const persisted = stackByUser.get(player.user_id);
            if (persisted !== undefined && Number.isFinite(persisted)) player.stack = persisted;
          }
          /* The envelope resolved the frozen add-ons silently. Say what it
             did (the add_on_applied bubble, the private add_on_adjusted
             frame) and rebuild the cap cache - see announceEnvelopeResolvedAddOns. */
          const finishAnnounceTiming = stageTiming.start('addon_announcement', 'barrier');
          try {
            await this.announceEnvelopeResolvedAddOns(v_handHistoryId, players, resolvedAddOnCount);
            finishAnnounceTiming('returned');
          } catch (error) {
            finishAnnounceTiming('threw');
            throw error;
          }
          if (!this.lifecycleCanMutate()) postCommitStateCanReflect = false;
        }
      }
    }

    if (!postCommitStateCanReflect || !this.lifecycleCanMutate()) return;

    // SETTLEMENT STEP 8b: Distribute rake — ATOMIC + IDEMPOTENT + RECOVERABLE.
    // RAKE-AUDIT 2026-07-24 [money]: replaced the separate, non-atomic
    // logRakeCollection(...) + fire-and-forget rake_records insert (old STEP 12)
    // with ONE awaited atomic_distribute_rake(...) call, mirroring
    // bbj_atomic_payout_v2. In a single SECURITY DEFINER transaction it gates on
    // the hand (idempotent no-op on retry/restart), writes the durable
    // rake_records audit, credits the club_wallets accumulator, and routes the
    // spendable rake (union rake_wallet OR standalone chip_treasury) via a
    // per-leg claim ledger, so a missing leg is re-driven WITHOUT double-crediting.
    // UNION MODEL UNCHANGED: the union still holds 100% of cash rake; the weekly
    // settlement still returns 90% to clubs (nets 10%).
    await runStep('rake_distribution', true, async () => {
      if (
        !durablePostCommitObligations &&
        !isDiamondCash &&
        !this.isTournamentTable() &&
        snap.rake > 0 &&
        this.tableInfo?.club_id
      ) {
        const contribsObj: Record<string, number> = {};
        for (const [uid, amt] of snap.contributions.entries()) {
          contribsObj[uid] = amt;
        }
        // WEIGHTED CONTRIBUTED RAKE (Dan 2026-08-29): pass the returned-
        // uncalled audit map and stamp the methodology. contribsObj is already
        // ELIGIBLE contribution (net of returned uncalled bets), so the RPC's
        // weighted per-player attribution needs no further adjustment.
        const returnedObj: Record<string, number> = {};
        for (const [uid, amt] of snap.returnedUncalled.entries()) {
          returnedObj[uid] = amt;
        }
        let rakeDistributed = false;
        for (let attempt = 0; attempt < 3 && !rakeDistributed; attempt++) {
          if (!this.lifecycleCanMutate()) return;
          const { error: rdErr } = await supabase.rpc('atomic_distribute_rake', {
            p_table_id: this.tableId,
            p_club_id: this.tableInfo.club_id,
            // NEVER v_handHistoryId, and never null: see the note where
            // v_handId is minted. A booking that cannot name its hand is a
            // booking nobody earns from and everybody books again.
            p_hand_id: v_handId,
            p_hand_number: snap.handNumber,
            p_rake: snap.rake,
            p_bbj: snap.bbjFee,
            p_pot: snap.potSize,
            p_num_players: snap.contributions.size,
            p_contributions: contribsObj,
            p_tournament_id: this.tableInfo.tournament_id || null,
            p_returned_uncalled: returnedObj,
            p_rake_method: 'WEIGHTED_CONTRIBUTED',
          });
          if (!this.lifecycleCanMutate()) return;
          if (!rdErr) {
            rakeDistributed = true;
          } else if (attempt === 2) {
            reportError(
              new Error(`[atomic_distribute_rake] failed after retries: ${rdErr.message}`),
              'postHandTasks.atomic_distribute_rake_failed'
            );
            // A5 FIX (2026-08-08): the retries are exhausted, but the rake is
            // ALREADY out of the pot. Reporting an error and moving on destroyed
            // those chips — nothing on disk said they were owed. Queue the exact
            // arguments so the owed fee is on disk. This is the protocol-1
            // compatibility path (no verified lease, no envelope), which
            // production refuses at fn_ca_commit_hand_settlement; since
            // 2026-09-22 no engine timer re-drives the claim (FeeReconciler.ts).
            await queueUnbankedFee('rake', {
              tableId: this.tableId,
              clubId: this.tableInfo?.club_id,
              handId: v_handId,
              handNumber: snap.handNumber,
              rake: snap.rake,
              bbj: snap.bbjFee,
              pot: snap.potSize,
              numPlayers: snap.contributions.size,
              contributions: contribsObj,
              returnedUncalled: returnedObj,
              rakeMethod: 'WEIGHTED_CONTRIBUTED',
              tournamentId: this.tableInfo?.tournament_id || null,
              bigBlind: this.tableInfo?.big_blind ?? null,
              lastError: rdErr.message,
            });
            if (!this.lifecycleCanMutate()) return;
          } else {
            await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
            if (!this.lifecycleCanMutate()) return;
          }
        }
      }
    });
    if (!this.lifecycleCanMutate()) return;

    // SETTLEMENT STEP 8c: Log BBJ contribution
    // Round 44: pass the hand id so bbj_contributions.hand_id links to
    // hand_history (consistent with rake_records and club_wallet_transactions).
    //
    // `v_handId` is minted before the atomic commit. The BBJ record and
    // hand_history therefore share one identity and cannot become unlinkable.
    await runStep('bbj_contribution', true, async () => {
      if (
        !durablePostCommitObligations &&
        !isDiamondCash &&
        !this.isTournamentTable() &&
        snap.bbjFee > 0 &&
        this.tableInfo?.club_id
      ) {
        // A5 FIX (2026-08-08): this return value used to be discarded, and
        // logBBJCollection swallowed every failure while logging 1 hand in 100.
        // That was not cosmetic. atomic_distribute_rake computes
        // `v_net := p_rake - v_bbj` and credits the club wallet only v_net,
        // deliberately excluding the BBJ slice because bbj_record_contribution is
        // what puts it into the jackpot pool. So a failure here left the chips in
        // NEITHER place — out of the pot and out of existence. An audit of the
        // 20,000 most recent raked hands (joined on hand_id) found zero actually
        // lost, so this is a hole being closed before it bites rather than a bleed
        // being stopped — but it was a hole nobody could have SEEN bite, which is
        // the part that had to change.
        const bbjBanked = await logBBJCollection(
          this.tableId,
          this.tableInfo.club_id,
          snap.handNumber,
          snap.bbjFee,
          this.tableInfo.big_blind,
          v_handId
        );
        if (!this.lifecycleCanMutate()) return;
        if (!bbjBanked) {
          await queueUnbankedFee('bbj_contribution', {
            tableId: this.tableId,
            clubId: this.tableInfo.club_id,
            handId: v_handId,
            handNumber: snap.handNumber,
            rake: snap.rake,
            bbj: snap.bbjFee,
            pot: snap.potSize,
            numPlayers: snap.contributions.size,
            contributions: {},
            tournamentId: this.tableInfo?.tournament_id || null,
            bigBlind: this.tableInfo?.big_blind ?? null,
            lastError: 'logBBJCollection returned false',
          });
          if (!this.lifecycleCanMutate()) return;
        }
      }
    });
    if (!this.lifecycleCanMutate()) return;

    // SETTLEMENT STEP 12: rakeback input (durable rake_records) is now written
    // INSIDE atomic_distribute_rake (STEP 8b) — one atomic, idempotent,
    // recoverable transaction. RAKE-AUDIT 2026-07-24 [money]: the former separate
    // fire-and-forget `rake_records.insert` here was REMOVED — it could silently
    // drop the settler's sole rakeback input on failure, and double-write on a
    // retry. RakebackSettlerService reads rake_records exactly as before.

    // SETTLEMENT STEP 12b: Promo playthrough accrual (unlock-by-wagering).
    // Any player who has an outstanding promo balance accrues their per-hand
    // wagered amount toward the playthrough requirement. When the threshold is
    // met, promo_apply_playthrough RELEASES the promo into cashable chip_balance
    // (atomic, FOR UPDATE, idempotent no-op when no promo is outstanding).
    // Cash tables only — tournament chips never carry a promo playthrough.
    // Fire-and-forget per player: non-blocking to gameplay, failures are logged
    // but never surface to the table (the wager is durably in rake_records above,
    // and the next hand's accrual is additive so nothing is lost permanently).
    await runStep('promo_playthrough', false, async () => {
      if (
        !durablePostCommitObligations &&
        !isDiamondCash &&
        !this.isTournamentTable() &&
        this.tableInfo?.club_id
      ) {
        const promoClubId = this.tableInfo.club_id;
        for (const [uid, amt] of snap.contributions.entries()) {
          if (!uid || amt <= 0) continue;
          Promise.resolve(
            supabase.rpc('promo_apply_playthrough', {
              p_club_id: promoClubId,
              p_user_id: uid,
              p_wagered: amt,
            })
          )
            .then(({ error }: { error: unknown }) => {
              if (error) {
                console.warn('[Engine] promo_apply_playthrough failed (non-fatal):', error);
              }
            })
            .catch((ppErr: unknown) => {
              console.warn('[Engine] promo_apply_playthrough threw (non-fatal):', ppErr);
            });
        }
      }
    });
    if (!this.lifecycleCanMutate()) return;

    // 3b. Bible V8 §4.19: Log insurance settlements (settled in HAND_COMPLETE handler)
    // Insurance premiums → union bank (or club bank for standalone)
    // Insurance payouts → from union bank (or club bank) to player
    await runStep('insurance_ledger', true, async () => {
      if (
        !durablePostCommitObligations &&
        !isDiamondCash &&
        !this.isTournamentTable() &&
        this.tableInfo?.club_id &&
        snap.insuranceSettlements.length > 0
      ) {
        for (const settlement of snap.insuranceSettlements) {
          // EV CASHOUT 2026-08-28: the bank's IN side for a cashout is the
          // redirected pot winnings (what the bank actually collected after
          // clamps), logged in the premium column; the OUT side is the locked
          // cashout in payout. bank_delta = premium − payout keeps working.
          const bankIn =
            settlement.kind === 'ev_cashout'
              ? (snap.cashoutRedirects.get(settlement.playerId) ?? 0)
              : settlement.premium;
          await logInsuranceSettlement({
            tableId: this.tableId,
            clubId: this.tableInfo.club_id,
            handNumber: snap.handNumber,
            playerId: settlement.playerId,
            equityPercent: settlement.equity, // FIX-A12: real equity the premium was priced on
            premium: bankIn,
            insuredAmount: settlement.insuredAmount,
            payout: settlement.payout,
            playerWon: !settlement.won, // settlement.won = insurance paid out = player lost the hand
            kind: settlement.kind,
          });
          if (!this.lifecycleCanMutate()) return;
        }
      }
    });
    if (!this.lifecycleCanMutate()) return;

    /* 3b2. THE MINI JACKPOT (BBJ phase 6 of 6). Runs BEFORE the main payout
       step so the ordering in the code reads the way the money does: a hand
       reaches at most one of them, because settlement only detects a mini when
       detectBBJHit already refused, and fn_bbj_mini_payout shares the main's
       (pool, table, hand) idempotency key on top of that. Money-critical, so a
       throw here raises a durable CRITICAL alert like every other money step -
       but a REFUSAL (reserve at its floor, tier disabled) is data, not a
       failure, and is logged rather than alarmed. */
    await runStep('bbj_mini_payout', true, async () => {
      if (
        isDiamondCash ||
        this.isTournamentTable() ||
        !this.tableInfo?.club_id ||
        !snap.miniBbjHit?.hit ||
        !snap.miniBbjTierId
      ) {
        return;
      }
      const mini = snap.miniBbjHit;
      if (!this.lifecycleCanMutate()) return;
      const outcome = await processMiniBBJPayout({
        tableId: this.tableId,
        clubId: this.tableInfo.club_id,
        handNumber: snap.handNumber,
        tierId: snap.miniBbjTierId,
        loserUserId: mini.loserUserId!,
        winnerUserId: mini.winnerUserId!,
        dealtInPlayerIds: mini.dealtInPlayerIds || [],
        seatedUserIds: players.map((p) => p.user_id),
        metadata: {
          rule: (mini as { miniRule?: string }).miniRule,
          variant: mini.variant,
          loser_hand: mini.loserHand?.name,
          winner_hand: mini.winnerHand?.name,
        },
      });
      if (!this.lifecycleCanMutate()) return;

      if (outcome.status === 'queued') {
        /* THE MINI'S OWN QUEUED COUNTER (2026-09-11). This read
           `bbjPayoutsQueuedTotal` - the MAIN's - so every queued mini inflated
           the main jackpot's queue and skewed the one ratio those counters
           exist to publish. */
        EngineMetrics.bbjMiniPayoutsQueuedTotal.inc(1);
        this.hub?.emitEvent(this.tableId, {
          type: 'bbj_payout_pending',
          kind: 'mini',
          table_id: this.tableId,
          hand_number: snap.handNumber,
          emitted_at: Date.now(),
          replay_until: Date.now() + 60_000,
          loser: { userId: mini.loserUserId },
          winner: { userId: mini.winnerUserId },
          tablePlayerIds: [...new Set(mini.dealtInPlayerIds || [])].filter(
            (id) => id !== mini.loserUserId && id !== mini.winnerUserId
          ),
        });
      }

      if (outcome.status !== 'paid') {
        console.warn(
          `[ServerTableEngine:${this.tableId}] mini jackpot not paid for hand #${snap.handNumber}: ${outcome.reason}`
        );
        /* A REFUSED MINI IS WRITTEN DOWN (2026-09-09). `queued` is not a
           refusal - the write-ahead row above resolves it, 19 of 19 so far -
           but `skipped` is: the reserve at its floor, a tier disabled, the
           pool missing. Measured two days after launch: 12 of the first 14
           minis came out of ONE club's reserve at 3,642 chips a day against
           an 11,168 balance and a 5,000 floor. When that floor is reached
           every mini at those tables is refused by design, and until this
           line the only evidence would have been the absence of hits - the
           same guard-with-no-reader shape that hid the main jackpot's
           seventeen silent days (CLAUDE.md 10.86). Same instrument, same
           table, so one query answers both "why did the main not pay" and
           "why did the mini not pay". Fire-and-forget; never gates. */
        /* A REPLAY IS NOT A REFUSAL (2026-09-11). `already_paid` came back
           through this branch and was written down as `mini_refused:
           already_paid`, which is the one instrument built to answer "why did
           the mini not pay" reporting a mini that DID pay. The comment above
           was careful to exclude `queued` for exactly this reason and did not
           exclude the other not-a-refusal beside it. Settlement can run twice
           for one hand - that is what the idempotency key is for - and the
           second run finding the payout already there is the key working. */
        const refused = outcome.status === 'skipped' && outcome.reason !== 'already_paid';
        if (refused) {
          /* A REFUSAL IS A NUMBER (CLAUDE.md 10.84). The row below is the
             detail; this is the series an alert can watch, because a reserve
             that has reached its floor refuses EVERY mini at those tables and
             the only other evidence is an absence of hits. */
          EngineMetrics.bbjMiniPayoutsRefusedTotal.inc(1);
          void recordBBJNearMiss({
            tableId: this.tableId,
            clubId: this.tableInfo?.club_id ?? null,
            handNumber: snap.handNumber,
            variant: mini.variant ?? this.tableInfo?.game_variant ?? 'unknown',
            bigBlind: this.tableInfo?.big_blind ?? null,
            potSize: snap.potSize,
            playersDealt: (mini.dealtInPlayerIds || []).length,
            userId: mini.loserUserId ?? undefined,
            handName: mini.loserHand?.name,
            reason: `mini_refused:${outcome.reason || 'unspecified'}`,
            message: `Mini jackpot qualified (${(mini as { miniRule?: string }).miniRule ?? 'rule'}) and was refused: ${outcome.reason || 'unspecified'}`,
          }).catch(() => undefined);
        }
        return;
      }

      /* THE MINI'S OWN PAID COUNTER (2026-09-11). Nothing was incremented
         here, so `poker_bbj_mini_hits_detected_total` had no counterpart and
         the mini's health could not be read the way the main's is: detected
         == paid. */
      EngineMetrics.bbjMiniPayoutsPaidTotal.inc(1);

      console.log(
        `[ServerTableEngine:${this.tableId}] mini jackpot paid ${outcome.total} ` +
          `(loser ${outcome.loser}, winner ${outcome.winner}, ${outcome.perPlayer} each at the table)`
      );

      /* The seats are credited by the RPC in the same transaction that debited
         the reserve, so engine memory has to catch up or the next state push
         would overwrite a real credit with a stale stack. Same pattern the
         main payout uses. */
      const bump = (userId: string | undefined, amount: number): void => {
        if (!userId) return;
        const credit = this.requireFiniteStackMoney(amount, 'mini_bbj_credit', userId);
        if (credit <= 0) return;
        const seat = players.find((pl) => pl.user_id === userId);
        if (seat) {
          const stack = this.requireFiniteStackMoney(seat.stack, 'mini_bbj_existing_stack', userId);
          seat.stack = this.requireFiniteStackMoney(
            cents(stack + credit),
            'mini_bbj_resulting_stack',
            userId
          );
        }
      };
      bump(mini.loserUserId, outcome.loser);
      bump(mini.winnerUserId, outcome.winner);
      for (const uid of new Set(mini.dealtInPlayerIds || [])) {
        if (uid !== mini.loserUserId && uid !== mini.winnerUserId) bump(uid, outcome.perPlayer);
      }

      const tableOnlyMini = [...new Set(mini.dealtInPlayerIds || [])].filter(
        (id) => id !== mini.loserUserId && id !== mini.winnerUserId
      );
      this.hub?.emitEvent(this.tableId, {
        type: 'bbj_payout_complete',
        kind: 'mini',
        table_id: this.tableId,
        hand_number: snap.handNumber,
        emitted_at: Date.now(),
        replay_until: Date.now() + 60_000,
        /* THE MAIN JACKPOT'S FIELD NAMES, EXACTLY. The first cut of this used
           `total` / `amount` / `perPlayer` and the celebration would have read
           `totalPayout`, `share` and `perPlayerShare` off it - every number
           zero, on the one screen the whole feature exists to produce. One
           event shape, one reader; `kind` is the only thing that differs, and
           an older client that reads no `kind` still shows a celebration
           rather than nothing. */
        totalPayout: outcome.total,
        loser: { userId: mini.loserUserId, share: outcome.loser },
        winner: { userId: mini.winnerUserId, share: outcome.winner },
        tableShare:
          Math.round((outcome.perPlayer * tableOnlyMini.length + Number.EPSILON) * 100) / 100,
        perPlayerShare: outcome.perPlayer,
        tablePlayerIds: tableOnlyMini,
        updatedStacks: players.map((pl) => ({ userId: pl.user_id, stack: pl.stack })),
      });
    });
    if (!this.lifecycleCanMutate()) return;

    // 3c. BBJ Payout — if a BBJ hit was detected in HAND_COMPLETE, process the actual payout
    // Chips credited directly to players' table balances from union/club BBJ pool
    await runStep('bbj_payout', true, async () => {
      if (
        !isDiamondCash &&
        !this.isTournamentTable() &&
        this.tableInfo?.club_id &&
        snap.bbjHit?.hit &&
        snap.bbjPayoutConfig
      ) {
        const bbjHit = snap.bbjHit;
        const payoutConfig = snap.bbjPayoutConfig;
        if (!this.lifecycleCanMutate()) return;
        const outcome = await processBBJPayout({
          tableId: this.tableId,
          clubId: this.tableInfo.club_id,
          handNumber: snap.handNumber,
          loserUserId: bbjHit.loserUserId!,
          winnerUserId: bbjHit.winnerUserId!,
          loserHandName: bbjHit.loserHand?.name || 'Unknown',
          winnerHandName: bbjHit.winnerHand?.name || 'Unknown',
          dealtInPlayerIds: bbjHit.dealtInPlayerIds || [],
          // FIX P0-2: pass the currently-seated user_ids (engine memory = seat
          // authority) so the payout RPC credits seats for these and credits the
          // wallet directly for any dealt-in recipient who has since left the
          // table (their share is no longer silently dropped).
          seatedUserIds: players.map((p) => p.user_id),
          payoutTotalPercent: payoutConfig.bbjPayoutTotalPercent,
        });
        if (!this.lifecycleCanMutate()) return;

        /* THE TABLE IS TOLD EVEN WHEN THE MONEY IS LATE (BBJ phase 2.2).
           A jackpot that cannot be paid this instant - the commonest cause
           being the :55 maintenance freeze, which refuses every money write
           for five minutes - used to produce SILENCE at the table: `bbj_hit`
           had already gone out, the celebration waits on
           `bbj_payout_complete`, and that never arrived. The players who had
           just taken and beaten a qualifying hand saw the hand end normally
           and nothing else, and the chips appeared minutes later with no
           explanation. The payout itself is safe (write-ahead claim + the
           reconciler), so this is only about telling them. */
        if (outcome.status === 'queued') {
          EngineMetrics.bbjPayoutsQueuedTotal.inc(1);
          this.hub?.emitEvent(this.tableId, {
            type: 'bbj_payout_pending',
            table_id: this.tableId,
            hand_number: snap.handNumber,
            emitted_at: Date.now(),
            // Retained like every other jackpot beat, so a player whose socket
            // is between reconnects still learns the payout is coming.
            replay_until: Date.now() + 60_000,
            loser: { userId: bbjHit.loserUserId },
            winner: { userId: bbjHit.winnerUserId },
            tablePlayerIds: (bbjHit.dealtInPlayerIds || []).filter(
              (id) => id !== bbjHit.loserUserId && id !== bbjHit.winnerUserId
            ),
          });
          console.warn(
            `[ServerTableEngine:${this.tableId}] BBJ payout could not land now; queued and announced as pending`
          );
        }

        if (outcome.status === 'paid') {
          const result = outcome.result;
          EngineMetrics.bbjPayoutsPaidTotal.inc(1);
          // Credit chips directly to players' table stacks
          // LOSER (bad beat holder) gets 50% of total payout
          const loserSeat = players.find((p) => p.user_id === bbjHit.loserUserId);
          if (loserSeat) {
            // Two decimals (#3358): every BBJ share is a PERCENTAGE of the
            // jackpot (50/25/25, the last one split again per player), so all
            // three are division results landing on the seat array that
            // persistStacks writes.
            loserSeat.stack = cents(loserSeat.stack + result.loserShare);
            console.log(
              `[ServerTableEngine:${this.tableId}] BBJ → Loser ${bbjHit.loserUserId} +$${result.loserShare}`
            );
          }

          // WINNER (hand winner) gets 25% of total payout
          const winnerSeat = players.find((p) => p.user_id === bbjHit.winnerUserId);
          if (winnerSeat) {
            winnerSeat.stack = cents(winnerSeat.stack + result.winnerShare);
            console.log(
              `[ServerTableEngine:${this.tableId}] BBJ → Winner ${bbjHit.winnerUserId} +$${result.winnerShare}`
            );
          }

          // TABLE SHARE: remaining 25% split equally among dealt-in players (excluding loser/winner)
          const tableOnlyPlayers = [...new Set(bbjHit.dealtInPlayerIds || [])].filter(
            (id) => id !== bbjHit.loserUserId && id !== bbjHit.winnerUserId
          );
          for (const playerId of tableOnlyPlayers) {
            const seat = players.find((p) => p.user_id === playerId);
            if (seat) {
              seat.stack = cents(seat.stack + result.perPlayerShare);
              console.log(
                `[ServerTableEngine:${this.tableId}] BBJ → Table player ${playerId} +$${result.perPlayerShare}`
              );
            }
          }

          /* NO SECOND STACK WRITE (chip standard 2026-09-04). bbj_atomic_payout_v2
             already credited every seated recipient's table_seats.stack
             durably (bbj_credit_one_recipient), and the shares were mirrored
             into memory just above. The "re-sync" that used to sit here wrote
             every seat ABSOLUTELY from memory with no hand number - the
             unchecked per-seat path - so anything else that had landed on a
             row meanwhile (a resolved add-on, a horse funding) was erased,
             and in delta mode it would have credited the shares twice. The
             database already holds the truth; there is nothing to write. */

          // Broadcast updated stacks + BBJ payout details so clients show the celebration
          this.hub?.emitEvent(this.tableId, {
            type: 'bbj_payout_complete',
            table_id: this.tableId,
            hand_number: snap.handNumber,
            /* The celebration's own trigger, so it carries the same stamp as
               bbj_hit above - see the note there for why a retained replay is
               otherwise indistinguishable from a live hit. */
            emitted_at: Date.now(),
            /* Retained for a reconnecting socket, same reason as bbj_hit. This
               is THE event the ten-second celebration hangs on; before phase 1
               a player reconnecting during the 1-3 s between the hand and the
               payout missed the biggest moment on the platform, permanently. */
            replay_until: Date.now() + 60_000,
            totalPayout: result.totalPayout,
            loser: { userId: bbjHit.loserUserId, share: result.loserShare },
            winner: { userId: bbjHit.winnerUserId, share: result.winnerShare },
            tableShare: result.tableShare,
            perPlayerShare: result.perPlayerShare,
            tablePlayerIds: tableOnlyPlayers,
            // Include updated stacks for all players
            updatedStacks: players.map((p) => ({ userId: p.user_id, stack: p.stack })),
          });

          console.log(
            `[ServerTableEngine:${this.tableId}] BBJ payout complete: $${result.totalPayout} distributed to ${players.length} players`
          );

          /* ── EVERY TABLE IN THE CLUB OR UNION HEARS IT (BBJ audit 2026-09-05) ──
             Dan: "everyone currently playing in the club or union get a pop up
             on screen." Until now the other tables learned of a hit only via
             a Supabase Realtime subscription on the pool row - a WAL stream
             measured a minute or more behind at peak (ClubHomePage, 2026-09-02)
             - and then the client refused anything older than 90 seconds as
             a replay (lib/bbjHitOnce). The announcement was racing its own
             freshness gate and could lose it, silently, at every other table.

             The engine has a socket to every one of those tables already.
             Fan the same identity (table_id + hand_number + emitted_at) out
             over it; the client de-duplicates against the Realtime path by
             that identity, so whichever arrives first announces and the other
             is dropped. The Realtime path stays as the fallback for a table
             this process does not host.

             Never a money step: after the payout has landed, wrapped so that
             nothing here can fail the settlement. */
          try {
            const siblingClubs = new Set(
              await resolveJackpotSiblingClubIds(this.tableInfo.club_id)
            );
            if (!this.lifecycleCanMutate()) return;
            const siblings = ServerTableEngineSettlement.liveCashTableIdsInClubs(
              siblingClubs,
              this.tableId
            );
            if (siblings.length > 0 && this.hub) {
              const badBeatHolder = players.find((p) => p.user_id === bbjHit.loserUserId);
              const announcement = {
                type: 'bbj_hit_global',
                table_id: this.tableId,
                table_name: this.tableInfo.name || 'a table',
                club_id: this.tableInfo.club_id,
                hand_number: snap.handNumber,
                emitted_at: Date.now(),
                // Retained so a sibling table's reconnecting socket still hears it.
                replay_until: Date.now() + 60_000,
                game_variant: this.tableInfo.game_variant,
                big_blind: this.tableInfo.big_blind,
                winner_user_id: bbjHit.loserUserId,
                // An anonymous table names its seat, never the player.
                winner_name: this.tableInfo.is_anonymous
                  ? anonymousSeatName(badBeatHolder?.seat_number)
                  : badBeatHolder?.username || 'A player',
                // What the bad-beat holder took home - the headline figure,
                // matching what the Realtime path reads (bad_beat_amount).
                amount: result.loserShare,
                total_payout: result.totalPayout,
                qualifying_hand_label: bbjHit.qualifyingHandLabel || '',
              };
              for (const siblingId of siblings) {
                this.hub.emitEvent(siblingId, announcement);
              }
              console.log(
                `[ServerTableEngine:${this.tableId}] BBJ announced to ${siblings.length} sibling table(s) across ${siblingClubs.size} club(s)`
              );
            }
          } catch (announceErr) {
            console.warn(
              `[ServerTableEngine:${this.tableId}] BBJ club-wide announcement failed (payout already landed):`,
              announceErr
            );
          }
        }
      }
    });
    if (!this.lifecycleCanMutate()) return;

    // Tournament chip mirroring is part of fn_ca_commit_hand_settlement.  A
    // separate post-commit mirror would reopen the split-brain window this
    // transaction removes.

    // TOURNAMENT HAND-COMPLETE CALLBACK (2026-09-07, widened 2026-09-27):
    // a scheduling hint, never payout authority.  It fires for EVERY accepted
    // hand.  The owning manager does two things with it: it records the blind
    // clock's witness (a level is spent by play, and most hands eliminate
    // nobody), and it wakes the elimination sweep only for the zero-stack
    // shape (the manager's own gate in wireEliminationWake).  Until
    // 2026-09-27 this call was gated on a zero final stack here, so the
    // witness only moved when somebody busted and every level after a bust-
    // free stretch was held "until this tournament deals again" while it was
    // dealing hundreds of hands (3-minute SNG levels stuck for two hours).
    // A zero in the final in-memory stack must still wake the manager even
    // when one persistence mirror or the queued hand write failed: Dealing may
    // still durably vacate/zero that player, and no later hand will contain
    // them to provide another event.  The sweep itself remains fail-closed on
    // its exact accepted settlement/history/outbox evidence and re-drives
    // unresolved work.  Keep the callback synchronous and fire-and-forget so
    // tournament maintenance never extends settlement.
    const finalStacks = players.map((p) => ({
      user_id: p.user_id,
      stack: p.stack,
    }));
    if (this.lifecycleCanMutate() && this.handCompleteCallback) {
      try {
        const acceptedHand =
          durablePostCommitObligations && v_handHistoryId && snap.startedAt
            ? { handId: v_handHistoryId, startedAt: snap.startedAt }
            : undefined;
        this.handCompleteCallback(this.tableId, finalStacks, acceptedHand);
        this.handCompleteCallbackNotifiedHandNumber = snap.handNumber;
      } catch (err) {
        reportError(err, 'ServerTableEngine.handCompleteCallback_error', {
          tableId: this.tableId,
          handNumber: snap.handNumber,
        });
      }
    }

    // SETTLEMENT STEP 8e: Process pending add-ons (queued during the hand).
    // Must run AFTER pot distribution + BBJ payouts so we know each player's
    // final stack. Add-ons are capped so stack + add-on <= max buy-in.
    // Any excess is refunded to the player's club wallet.
    await runStep('pending_addons', true, async () => {
      if (!durablePostCommitObligations && !isDiamondCash && !this.isTournamentTable()) {
        await this.processPendingAddOns(players);
        if (!this.lifecycleCanMutate()) return;
      }
    });
    if (!this.lifecycleCanMutate()) return;

    // 5. Auto-rebuy busted horses (cash games only)
    // A horse that reloaded this hand is not also topped up this hand (5.1).
    const horsesReloadedThisHand = new Set<string>();
    await runStep('horse_rebuys', false, async () => {
      if (!isDiamondCash && !this.isTournamentTable() && !isMaintenanceFrozen()) {
        const bustHorses = players.filter((p) => p.is_horse && p.stack === 0);
        for (const horse of bustHorses) {
          if (isMaintenanceFrozen() || !this.lifecycleCanMutate()) return;
          const currentRebuys = this.horseRebuys.get(horse.user_id) || 0;

          /**
           * Stop-loss. This was a hard-coded `>= 2` for every horse alike;
           * it is now the temperament's own figure, and `standard` - six in
           * ten of the fleet - still stops at exactly the same place, so this
           * is a spread around today's behaviour rather than a move away from
           * it. A nit gives up a buy-in earlier, a gambler one later.
           */
          if (atRebuyStopLoss(horse.user_id, currentRebuys, this.tableInfo)) {
            /* One door out for a busted seat (releaseBustedSeat, 10.5): the
               money path, then `seat_left`, then the trackers. This branch
               used to call markSeatAsLeft by hand and emit nothing, so a
               busted horse's chair cleared on clients only when a snapshot
               happened to be diffed - a tell against the human exit. */
            const released = await this.releaseBustedSeat(horse, 'busted_stop_loss');
            if (!this.lifecycleCanMutate()) return;
            if (!released) continue;
            this.horseRebuys.delete(horse.user_id);
            console.log(
              `[ServerTableEngine:${this.tableId}] Stop-Loss: Horse ${horse.username} reached the stop-loss and has been removed.`
            );
            continue;
          }

          /**
           * WHETHER, and HOW MUCH. `bigBlind * 100` ignored the table's own
           * limits and the horse's roll both; a horse that can no longer
           * afford this stake now stands up instead of reloading it forever.
           * Zero is a decision to leave and takes the same branch a failed
           * funding call already took. The chips still come from the club
           * treasury - this changes the answer, not the source.
           */
          const rebuyAmount = await horseRebuyAmount({
            clubId: this.tableInfo?.club_id || '',
            tableId: this.tableId,
            userId: horse.user_id,
            bigBlind: Number(this.tableInfo?.big_blind) || 0,
            smallBlind: Number(this.tableInfo?.small_blind) || 0,
            variant: this.tableInfo?.game_variant,
            minBuyIn: this.tableInfo?.min_buy_in as number | null | undefined,
            maxBuyIn: this.tableInfo?.max_buy_in as number | null | undefined,
            rebuysTaken: currentRebuys,
          });
          if (isMaintenanceFrozen() || !this.lifecycleCanMutate()) return;
          const funding =
            rebuyAmount > 0
              ? await autoRebuyHorse(
                  this.tableId,
                  horse.user_id,
                  rebuyAmount,
                  this.tableInfo?.club_id || '',
                  snap.handNumber
                )
              : { status: 'declined' as const };
          if (!this.lifecycleCanMutate()) return;
          // An unreadable response may follow a committed transfer. Preserve the seat.
          if (funding.status === 'unknown') return;
          // A rebuy already pending on the ledger is this bust's rebuy: keep the
          // seat and let the sweep deliver it (2026-11-30, one rebuy per bust).
          if (funding.status === 'pending') {
            horsesReloadedThisHand.add(horse.user_id);
            this.requestPendingAddOnSweep();
            continue;
          }
          if (funding.status === 'funded') {
            horse.stack = funding.stack;
            horsesReloadedThisHand.add(horse.user_id);
            this.horseRebuys.set(horse.user_id, currentRebuys + 1);
            console.log(
              `[ServerTableEngine:${this.tableId}] Auto-rebuy: ${horse.username} -> ${rebuyAmount} chips (Rebuy #${currentRebuys + 1})`
            );
          } else {
            const released = await this.releaseBustedSeat(horse, 'busted_unfunded');
            if (!this.lifecycleCanMutate()) return;
            if (!released) continue;
            this.horseRebuys.delete(horse.user_id);
            console.log(
              `[ServerTableEngine:${this.tableId}] Horse ${horse.username} left - insufficient funds`
            );
          }
        }
      }
    });
    if (!this.lifecycleCanMutate()) return;

    // 5.1 PLO5 HORSE AUTO TOP UP (Dan 2026-10-24): "70% OF HORSES SHOULD BE
    // ADDING ON IN THE PLO5 GAME. 30% SHOULD BE ON 'AUTO TOP UP'." This step is
    // the Auto Top Up horses' half: a horse whose seat has the Auto Top Up flag
    // on is topped back toward the table maximum between hands, as a human's
    // Auto Top Up is, inside its bankroll policy and paid from its own wallet
    // (HorseTopUpStyle.cappedAutoTopUp). The add-on horses (flag off) add on
    // through HorseSessionRotator, the path every horse already used. Same
    // funding door as the rebuy above, own idempotency key, and the same
    // add_on_applied bubble a human's add-on shows. Every other game, and every
    // Lightning table, is untouched.
    await runStep('horse_top_ups', false, () =>
      this.topUpPlo5Horses(players, snap.handNumber, horsesReloadedThisHand)
    );
    if (!this.lifecycleCanMutate()) return;

    // 5.7 CHIP CONTINUITY (Operation Table Stakes, Slice 0): the hand is
    // settled, add-ons and horse rebuys have landed, so every seated player's
    // stack is final for this boundary. Tell the database, which settles each
    // stay clock and decides who is ahead of their money (running) and who is
    // not (paused, remainder kept). Runs BEFORE any departure below so a
    // horse's profit-target exit and a leave_pending seat are judged against
    // the post-hand stack, never the pre-hand one.
    await runStep('chip_continuity', false, async () => {
      if (!isDiamondCash && !this.isTournamentTable()) {
        // HIT AND RUN (owner 2026-11-06): every player dealt into this hand
        // carries its id, and the database advances their ten-hand count once
        // for it (blinded-off seats included: they were dealt in).
        await this.chipContinuity.evaluate(
          players.map((p) => ({
            user_id: p.user_id,
            stack: p.stack,
            active: this.isContinuityActive(p.user_id),
            ...(snap.dealtStacks.has(p.user_id) ? { hand_id: v_handId } : {}),
          }))
        );
        if (!this.lifecycleCanMutate()) return;
      }
    });
    if (!this.lifecycleCanMutate()) return;

    // 5.5 Auto-Cashout successful horses (bankroll management)
    // Always wait until right before they are the Big Blind to leave.
    await runStep('horse_cashouts', false, async () => {
      if (!isDiamondCash && !this.isTournamentTable() && players.length >= 2) {
        const maxBuyIn = this.tableInfo?.max_buy_in
          ? Number(this.tableInfo.max_buy_in)
          : (this.tableInfo?.big_blind || 2) * 200;

        // Calculate who will be the next Big Blind — AUDIT FIX 2026-07-19:
        // seat-based from the current button. Next hand's button is the next
        // occupied seat clockwise from lastButtonSeat; BB is one seat past SB
        // (HU: BB is the non-button, i.e. one seat past the button).
        // Uses the SAME predictButtonSeat as getSBSeatIndex, getBBSeatIndex and
        // the rotation itself. This was a fourth, independent walk over the raw
        // roster, so once new players stopped being button-eligible it could
        // name a different next button than the deal actually uses — and this
        // one decides when a horse stands up to dodge the big blind, so
        // disagreeing means it leaves on the wrong hand.
        const nextButtonSeat = this.predictButtonSeat(players);
        const nextSbSeat =
          players.length === 2 ? nextButtonSeat : this.getNextSeat(nextButtonSeat, players);
        const nextBbSeat = this.getNextSeat(nextSbSeat, players);
        const nextBbPlayer = players.find((p) => p.seat_number === nextBbSeat);

        /* BANK THE WIN (owner 2026-11-10, HorseBankTheWin). The line is 4-6x
           the horse's own starting stack. A big pot (net half a starting
           stack or more) holds it one more orbit; the exit is taken at the
           boundary right before its next big blind, and only once every hand
           it owes under the Charles Rule (the countdown and the +250 BB ten)
           has been played: satisfying one obligation never clears another.

           DURABLE (20261111174148): the start basis and the hands since the
           big pot are the session row's, advanced by the chip-continuity
           evaluation just above with the same once-per-hand key, so a seat
           move, a reconnect or an engine replacement cannot reset them. The
           in-memory count below stands in only while the database does not
           yet report them (before the migration installs). */
        const seatedIds = new Set(players.map((p) => p.user_id));
        for (const id of [...this.horseHandsSinceBigPot.keys()])
          if (!seatedIds.has(id)) this.horseHandsSinceBigPot.delete(id);
        const bankStart = (userId: string): number => {
          const row = this.chipContinuity?.row(userId);
          return row?.start_basis ?? startingStackFor(row?.baseline, maxBuyIn);
        };
        for (const p of players) {
          // Identification only: the big pot hold is a horse's own exit rule.
          const before = p.is_horse ? snap.dealtStacks.get(p.user_id) : undefined;
          if (before !== undefined && isBigPot(before, p.stack, bankStart(p.user_id))) {
            this.horseHandsSinceBigPot.set(p.user_id, 0);
          } else {
            const since = this.horseHandsSinceBigPot.get(p.user_id);
            if (since !== undefined) {
              if (orbitHandsOwed(since + 1, players.length) === 0)
                this.horseHandsSinceBigPot.delete(p.user_id);
              else this.horseHandsSinceBigPot.set(p.user_id, since + 1);
            }
          }
        }

        const stackCeiling = horseCashStackCeilingChips({
          ceilingBB: horseCashStackCeilingBBFrom(snap.runtimeSettings),
          variant: this.tableInfo?.game_variant,
          bigBlind: this.tableInfo?.big_blind,
          maxBuyIn,
        });
        const cashedOutHorses = players.filter((p) => {
          if (!p.is_horse) return false;
          const row = this.chipContinuity?.row(p.user_id);
          if (row && hitRunHandsRemaining(row, p.stack) > 0) return false;
          const bank = {
            horseId: p.user_id,
            stack: p.stack,
            startingStack: bankStart(p.user_id),
            handsSinceBigPot:
              row && row.hands_since_big_pot !== undefined
                ? (row.hands_since_big_pot ?? undefined)
                : this.horseHandsSinceBigPot.get(p.user_id),
            playersAtTable: players.length,
            nextHandIsBigBlind: p.user_id === nextBbPlayer?.user_id,
          };
          if (shouldBankTheWin(bank)) return true;
          /* HORSE CASH STACK CEILING (HorseCashStackCeiling, runtime setting
             horse.cashStackCeilingBB, 0 = off; PLO4/PLO5 cash only). Above
             the ceiling the same exit is due under the same orbit and big
             blind rules, and only while the game keeps running without it. */
          if (stackCeiling === null) return false;
          return (
            shouldBankTheWin({ ...bank, stackCeiling }) &&
            ceilingExitKeepsTheGame(
              players.length,
              Number(this.tableInfo?.max_players) || players.length
            )
          );
        });

        for (const horse of cashedOutHorses) {
          if (!this.lifecycleCanMutate()) return;
          /* A SEAT STAYS UNTIL ITS POT HAS BEEN PUSHED (2026-11-15). This step
             runs while the hand is still being presented, and a horse that
             banks the win is, by construction, usually the player the pot is
             about to fly to. The decision stands; the cash-out waits for the
             completion hold and runs at the next-hand boundary (no seat move
             may carry the seat away meanwhile). */
          if (horse.occupancy_id && this.holdsSeatForPresentation(horse.user_id)) {
            this.deferredBankTheWin.set(horse.user_id, horse);
            this.noteHeldDeparture(horse.user_id, horse.occupancy_id);
            continue;
          }
          const outcome = await this.bankTheWinExit(horse);
          if (outcome === 'stop') return;
          if (outcome === 'left') this.wakeClusterGame('seat_left');
        }
      }
    });
    if (!this.lifecycleCanMutate()) return;

    // 5.6 TABLE TALK (Phase 10, 2026-10-06): one ordinary chat line from a
    // seated horse after a cash hand, exactly the table_chat row a browser
    // writes. Settlement hands over the hand it captured above and never
    // waits for the network: the gate (both owner switches, cached 30 s,
    // fail closed), the claim ledger and the chat write all live in
    // services/HorseTableTalk.ts, and the mode ships disabled. Not a money
    // step; diamond cash and tournaments are skipped like the horse steps
    // above it.
    await runStep('horse_table_talk', false, async () => {
      if (!this.lifecycleCanMutate()) return;
      // Dan 2026-10-21: a horse beaten at showdown sometimes throws something
      // at the winner (and a winner, now and then, at someone it beat), on any
      // table a person could throw at. Chat stays cash only, as for a person.
      this.detachTableWork(
        'gestureAfterHand',
        gestureAfterHand(buildTableTalkInput(snap, players, this.tableInfo))
      );
      if (isDiamondCash || this.isTournamentTable()) return;
      this.detachTableWork(
        'speakAtTheFelt',
        speakAtTheFelt(buildTableTalkInput(snap, players, this.tableInfo))
      );
    });
    if (!this.lifecycleCanMutate()) return;

    // 5.9 FIX 143: Bible V8 §7.12 — Apply deferred sit-outs now that the hand is over
    await runStep('deferred_sitouts', false, async () => {
      if (this.lifecycleCanMutate() && this.pendingSitOut.size > 0) {
        for (const userId of this.pendingSitOut) {
          this.disconnectEngine.sitOut(this.tableId, userId, 'voluntary');
          console.log(`[ServerTableEngine:${this.tableId}] Deferred sit-out applied: ${userId}`);
        }
        this.pendingSitOut.clear();
      }
    });
    if (!this.lifecycleCanMutate()) return;

    // 6. Process leave-pending players (cash games only)
    await runStep('leave_pending', true, async (diagnostic) => {
      if (!this.isTournamentTable()) {
        // Round 57: processLeavePending reports the user_ids it cashed out;
        // we use that to unregister DisconnectEngine tracking so player states
        // don't leak. Without this every leaver leaves a ghost FSM entry that
        // persists in hand_state_snapshots.disconnect_states forever.
        // Round 64: extended to also call timeBankEngine.removePlayer so the
        // playerBanks Map sheds its entry too - same architectural fix.
        // 2026-09-11: that teardown now lives in tearDownDepartedSeats(), so
        // it can also run for a departure an EARLIER attempt or boundary made
        // and then lost when its sweep threw after the money had moved.
        diagnostic?.phase('local_teardown');
        this.tearDownDepartedSeats();
        const { cashedOutIds, pendingMoves } = await this.readCashHandDepartures(diagnostic);
        const afterDepartures = this.lifecycleCanMutate();
        this.recordLeavePendingGuard(diagnostic, 'after_departures', afterDepartures);
        if (!afterDepartures) return;
        diagnostic?.phase('local_teardown');
        this.tearDownDepartedSeats(cashedOutIds);
        if (cashedOutIds.length > 0) this.wakeClusterGame('seat_left');
        // MUST-MOVE (Slice 2): planned moves land here, at the hand boundary,
        // after the leavers. A move is not a leave: no cash-out, no clock.
        // A Main vacancy takes this completed hand boundary, including a
        // must-move planned while this hand was running. Requiring its notice
        // at the next deal made the player play one entire extra feeder hand.
        // Swaps and other move reasons keep their existing announcement rule.
        // Keep the complete list for durable swap-hold reconciliation; the
        // executor selects which moves may land at this completed boundary.
        await this.executePendingSeatMoves({ announcedOnly: true }, pendingMoves, diagnostic);
        const afterMirrors = this.lifecycleCanMutate();
        this.recordLeavePendingGuard(diagnostic, 'after_move_mirrors', afterMirrors);
        if (!afterMirrors) return;
      }
    });
    if (!this.lifecycleCanMutate()) return;

    /* THE NEXT CASH DEAL DOES NOT WAIT FOR THE RECOUNT (2026-11-09). Dan
       2026-11-05: the next cash hand starts within two seconds. Everything the
       next hand is dealt from is settled once the lanes reach this line: the
       record, the envelope, the committed stacks, add-ons, horse funding, the
       stay clocks, departures and announced moves. Step 15 below only reads
       the seat count, corrects the tables row's current_players/status when
       they disagree (never to 'closed'), and announces table_unlocked; no
       input of the next deal reads either column. It was still the last round
       trip in series on every hand (production 2026-11-09, 823 cash hands:
       p50 132 ms, p99 807 ms). On a cash table the deal now waits for the
       lanes up to here, and the recount, its event and the Cluster wake run
       after it as settlement still in flight: stop, the drain and every
       hasSettlementInFlight() reader keep waiting for them exactly as before.
       Tournament tables keep the whole barrier. */
    const dealReady = this.dealWaitsForRecount() ? null : Promise.all([lanes.record, lanes.seats]);
    // Observed below; an early lifecycle return must not leave it unhandled.
    dealReady?.catch(() => undefined);

    // The previous hand's recount runs after its deal (below); this one is
    // never sent before it has answered, so recounts land in hand order. Read
    // HERE, when the step is queued: by the time a serialized lane (insurance,
    // a BBJ hit) runs the step, the continuation below has already published
    // THIS hand's tail, and a step that waited on its own tail never ends.
    const previousRecount = this.tableUnlockTail;

    // SETTLEMENT STEP 15: Unlock table — authoritative recount, ready for next hand
    await runStep('table_unlock', true, async () => {
      if (previousRecount) await previousRecount;
      if (!this.lifecycleCanMutate()) return;
      // Fresh authoritative recount, with no update request when the stored
      // summary already agrees. Unavailable reads stay unknown, never zero,
      // and a generation that loses lifecycle authority cannot repair or emit.
      const finalCount = await runWithEventDbPriority('high', () =>
        reconcileTableSeatCount(this.tableId, () => this.lifecycleCanMutate())
      );
      if (!this.lifecycleCanMutate()) return;

      // Phase X5 (2026-04-28): emit table_unlocked event paired with the
      // table_locked emitted at the start of settlement. Bible V8 §1.16.
      // If the DB recount was unavailable, fall back to the engine's in-memory
      // seat list for the event only: the unlock event must still pair with
      // table_locked, and the in-memory roster is known state, not a
      // fabricated zero. Table status itself was left unchanged above.
      const unlockedCount = finalCount ?? this.seatedPlayers.length;
      this.hub?.emitEvent(this.tableId, {
        type: 'table_unlocked',
        table_id: this.tableId,
        hand_number: snap.handNumber,
        seated_count: unlockedCount,
        next_state: unlockedCount >= 2 ? 'running' : 'waiting',
        timestamp: Date.now(),
      });
    });
    if (!this.lifecycleCanMutate()) return;

    // Both lanes must land before the barrier releases the next deal.
    const finishLanesTiming = stageTiming.start('lane_join', 'barrier');
    if (dealReady) {
      try {
        await dealReady;
        finishLanesTiming('returned');
      } catch (error) {
        finishLanesTiming('threw');
        throw error;
      }
      const recount = Promise.all([lanes.record, lanes.seats]).then(() => {
        stageTiming.complete();
        // A HAND ENDED (2026-09-05): leavers cashed out, announced moves
        // landed, the recount is written. The ClusterController tick is woken
        // so a must-move plan or a break decision follows this boundary.
        if (this.lifecycleCanMutate()) this.wakeClusterGame('hand_complete');
      });
      const tail = recount.catch((error) =>
        reportError(error, `ServerTableEngine.${this.tableId}.table_unlock_tail_failed`, {
          handNumber: snap.handNumber,
        })
      );
      this.tableUnlockTail = tail;
      this.trackSettlementInFlight(tail);
      void tail
        .then(() => {
          if (this.tableUnlockTail === tail) this.tableUnlockTail = null;
        })
        .catch(() => undefined);
      return;
    }
    try {
      await Promise.all([lanes.record, lanes.seats]);
      finishLanesTiming('returned');
      stageTiming.complete();
    } catch (error) {
      finishLanesTiming('threw');
      throw error;
    }

    // Settlement pipeline complete - table unlocked for next hand.
    // A HAND ENDED (2026-09-05): leavers cashed out, announced moves landed,
    // the recount is written. The game's ClusterController tick is woken so a
    // must-move plan or a break decision follows this boundary, not the clock.
    this.wakeClusterGame('hand_complete');
  }

  /** Tournament tables keep the whole barrier, recount included (step 15). */
  protected dealWaitsForRecount(): boolean {
    return this.isTournamentTable();
  }

  /**
   * Seats that LEFT and whose engine-side teardown has not run yet.
   *
   * A departure is two facts: the database one (the seat is cashed out and
   * gone, committed in its own transaction) and the engine one (its disconnect
   * FSM, time bank, straddle, pre-action, stay clock and continuity entry go
   * with it). The second was reachable only through the sweep's RETURN value,
   * and this boundary drops that value in two live cases: the sibling
   * seat-move read rejecting after the sweep resolved (readCashHandDepartures
   * owns both rejections and rethrows - TheMoveIsNeverMidHand pins that), and
   * lifecycle authority lost between the read and the teardown. Either way the
   * next sweep cannot repeat the news, because those seats are no longer
   * `leave_pending = true`, so the teardown was lost for good and left behind
   * the ghost state in `hand_state_snapshots.disconnect_states` that Round 57
   * and Round 64 exist to prevent.
   *
   * Recorded as it happens (processLeavePending's `onDeparted`), drained at
   * the top of the next leave_pending attempt - which, with the step's retry
   * budget, is usually the next attempt of the same boundary. Carries no
   * money: the cash-out has committed before an entry can appear here.
   */
  protected departedSeatsAwaitingTeardown: Array<{ userId: string; occupancyId: string }> = [];

  /**
   * Note a seat whose cash-out has committed. Tolerates an engine built with
   * `Object.create(ServerTableEngine.prototype)` - the harness several tests
   * use - where no class field initialiser has ever run.
   */
  protected rememberDepartedSeat(userId: string, occupancyId: string): void {
    if (!Array.isArray(this.departedSeatsAwaitingTeardown)) {
      this.departedSeatsAwaitingTeardown = [];
    }
    this.departedSeatsAwaitingTeardown.push({ userId, occupancyId });
  }

  /**
   * Release every engine-side registration a departed seat still holds, for
   * the queue plus anything the caller has just been handed. Draining is what
   * makes it safe to call twice: an entry is taken once and the underlying
   * `unregisterPlayer` / `removePlayer` calls are themselves idempotent.
   */
  protected tearDownDepartedSeats(
    also: ReadonlyArray<{ userId: string; occupancyId: string }> = []
  ): void {
    const owed = Array.isArray(this.departedSeatsAwaitingTeardown)
      ? this.departedSeatsAwaitingTeardown
      : [];
    this.departedSeatsAwaitingTeardown = [];
    const seen = new Set<string>();
    for (const { userId, occupancyId } of [...owed, ...also]) {
      const key = userId + ':' + occupancyId;
      if (seen.has(key)) continue;
      seen.add(key);
      // A seat re-taken by the SAME player since is a different occupancy and
      // keeps its registrations - this is the check the original loop made.
      const current = this.seatedPlayers.find((sp) => sp.user_id === userId);
      if (current && current.occupancy_id !== occupancyId) continue;
      this.disconnectEngine.unregisterPlayer(this.tableId, userId);
      this.forgetTimeBank(userId);
      this.straddleEngine.removePlayer(this.tableId, userId);
      this.preActionEngine.removePlayer(this.tableId, userId);
      this.leaveHeldByClock.delete(userId);
      this.chipContinuity.forget(userId);
    }
  }

  /** Horses whose bank-the-win exit waits for the completion hold (see above). */
  protected deferredBankTheWin: Map<string, SeatedPlayer> = new Map();

  protected override hasDeferredBankTheWin(): boolean {
    return this.deferredBankTheWin.size > 0;
  }

  /** One bankroll-management exit through the ordinary voluntary door. */
  protected async bankTheWinExit(horse: SeatedPlayer): Promise<'stop' | 'left' | void> {
    // CHIP CONTINUITY / HORSES ARE PLAYERS (CLAUDE.md 10.5): a horse
    // that has hit its target is a player choosing to leave while
    // ahead, so it goes through the same door a human does and waits
    // out the same stay clock. A refusal simply means "not this
    // orbit" - the target still stands and it tries again when the big
    // blind comes back around, exactly as a human would.
    if (!this.lifecycleCanMutate()) return 'stop';
    const exit = await this.cashoutVoluntaryStay(horse);
    if (!this.lifecycleCanMutate()) return 'stop';
    if (!exit) return;
    if (!exit.ok) {
      if (exit.code === 'LEAVE_LOCKED') {
        this.chipContinuity.noteRefusal(horse.user_id, exit.stayRemainingMs);
        console.log(
          `[ServerTableEngine:${this.tableId}] Bankroll Management: Horse ${horse.username} at target but stay clock has ${exit.stayRemainingMs}ms left - stays seated`
        );
      }
      return;
    }
    this.chipContinuity.forget(horse.user_id);
    // Round 57: clear FSM tracking on profit-target cashout too.
    this.disconnectEngine.unregisterPlayer(this.tableId, horse.user_id);
    // Round 64: same for TimeBankEngine, bank and metadata together.
    this.forgetTimeBank(horse.user_id);
    // Round 66: same for StraddleEngine.
    this.straddleEngine.removePlayer(this.tableId, horse.user_id);
    this.preActionEngine.removePlayer(this.tableId, horse.user_id);
    this.horseRebuys.delete(horse.user_id);
    this.horseHandsSinceBigPot.delete(horse.user_id);
    bankrollEvent('session_book_win');
    console.log(
      `[ServerTableEngine:${this.tableId}] Bankroll Management: Horse ${horse.username} hit profit target (${Math.floor(horse.stack)} chips) and cashed out before posting the Big Blind.`
    );
    return 'left';
  }

  /**
   * Runs the bank-the-win exits deferred by the presentation hold, at the
   * next-hand boundary under the seat boundary, through the same door. A
   * refusal (stay clock) keeps the horse seated exactly as it would have at
   * settlement; either way the move block is lifted.
   */
  protected override async runDeferredBankTheWinExits(): Promise<void> {
    if (!this.deferredBankTheWin?.size) return;
    const due = [...this.deferredBankTheWin.values()];
    this.deferredBankTheWin.clear();
    try {
      for (const horse of due) {
        if (!this.lifecycleCanMutate()) return;
        const current = this.seatedPlayers.find((p) => p.user_id === horse.user_id);
        if (!current || current.occupancy_id !== horse.occupancy_id) continue;
        let outcome: 'stop' | 'left' | void;
        try {
          outcome = await this.bankTheWinExit(current);
        } catch (err) {
          // Non-critical, as the settlement step it came from: the horse stays
          // seated and decides again next orbit. Never breaks the next deal.
          reportError(err, 'ServerTableEngine.' + this.tableId + '.deferred_bank_the_win_failed');
          continue;
        }
        if (outcome === 'left' && horse.occupancy_id) {
          // Out of this boundary's roster, seat_left announced, move block lifted.
          this.releaseDepartedSeats([{ userId: horse.user_id, occupancyId: horse.occupancy_id }]);
        }
        if (outcome === 'stop') return;
      }
    } finally {
      // Whatever happened, no deferred exit leaves a seat-move block behind.
      for (const horse of due)
        if (horse.occupancy_id) this.heldDepartures.delete(horse.occupancy_id);
    }
  }

  /**
   * Read move candidates while the leave sweep runs. Candidates carry no cash
   * amount and execute only AFTER every leave has completed. Their executor
   * still rechecks the live source seat, destination and expiry under its existing
   * database locks; the caller retains the announced-only filter. This list belongs to this boundary only.
   */
  protected async readCashHandDepartures(diagnostic?: LeavePendingAttempt): Promise<{
    cashedOutIds: Array<{ userId: string; occupancyId: string }>;
    /** `null` is a read that FAILED - never an empty list (CLAUDE.md 10.86). */
    pendingMoves: PendingSeatMove[] | null;
  }> {
    const allowed = this.lifecycleCanMutate();
    this.recordLeavePendingGuard(diagnostic, 'read_departures_entry', allowed);
    if (!allowed) return { cashedOutIds: [], pendingMoves: null };
    diagnostic?.departures.phase('departure_sweep');
    const [leaves, moves] = await Promise.allSettled([
      processLeavePending(
        this.tableId,
        this.tableInfo?.club_id || '',
        (lockedUserId, stayRemainingMs, occupancyId) => {
          const callbackAllowed = this.lifecycleCanMutate();
          this.recordLeavePendingGuard(diagnostic, 'departure_locked_callback', callbackAllowed);
          if (callbackAllowed) {
            this.onLeaveRefusedAtSettlement(lockedUserId, stayRemainingMs, occupancyId);
          }
        },
        // Owed the moment the cash-out commits, so a later seat's timeout or a
        // rejected sibling read cannot take the teardown with it.
        (departedUserId, occupancyId) => this.rememberDepartedSeat(departedUserId, occupancyId),
        diagnostic?.departures,
        // Lightning (2026-09-26): a seat deferred here is retried every pass.
        (userId, occupancyId) => this.noteLightningDeferredLeave(userId, occupancyId),
        // 2026-11-15: a seat still in the presentation stays until the push lands.
        (userId, occupancyId) => {
          if (!this.holdsSeatForPresentation(userId)) return false;
          this.noteHeldDeparture(userId, occupancyId);
          return true;
        }
      ),
      this.tableInfo?.cluster_id
        ? pendingSeatMoves(this.tableId, diagnostic?.move_read)
        : (diagnostic?.move_read.skip(), Promise.resolve<PendingSeatMove[] | null>([])),
    ]);
    if (leaves.status === 'rejected') diagnostic?.departures.fail(leaves.reason);
    else diagnostic?.departures.finish();
    if (moves.status === 'rejected') diagnostic?.move_read.fail(moves.reason);
    else diagnostic?.move_read.finish();
    // Own both rejections immediately and let neither attempt outlive the
    // boundary on a retry. No move may run after a failed leave sweep.
    if (leaves.status === 'rejected') {
      diagnostic?.selectFailure('departures');
      throw leaves.reason;
    }
    if (moves.status === 'rejected') {
      diagnostic?.selectFailure('move_read');
      throw moves.reason;
    }
    return { cashedOutIds: leaves.value, pendingMoves: moves.value };
  }
}
