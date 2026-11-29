import { readPloLightningDemand } from './PloLightningDemandRead.js';
import { PLO_LIGHTNING_GAME, ploWindDownFor } from './PloLightningDemand.js';
import { horseCashGameAllowed } from './HorseCashSchedule.js';
import {
  LIGHTNING_HORSE_SEEDED,
  horseCashPlanPrimaryTables,
  humanDepartureDwellMinutes,
  minutesSinceLastPlayingHumanFor,
  horseCashPlanSecondTables,
  horseCashPlanTablesAwaitingBreak,
  horseUnionCashTableAllowed,
  lightningGamesWithPlayingHumans,
  playingHumansAtCashTable,
} from './HorseUnionCashPlan.js';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * HORSE SESSION ROTATOR — Humanlike Session Rhythms (V7 — 2026-07-24)
 * ═══════════════════════════════════════════════════════════════════════════════
 * Before V7, horses sat down and never stood up: the fleet seeded seats and
 * only the 4-hour stale-seat cleanup ever emptied one. Real players play
 * SESSIONS — they rack up after a big win, quit after a rough stretch, or
 * simply leave when it is late. This service gives the fleet those rhythms.
 *
 * Every cycle it examines seated horses (cash tables only) and, with a small
 * probability shaped by session length and stack swing, has one stand up:
 *  - the longer the session, the likelier the departure (mean session ~75min)
 *  - doubling the buy-in makes "racking up" likelier; losing most of it
 *    makes "calling it a night" likelier
 *  - at most ONE departure per table per cycle and a global cap per cycle,
 *    so tables never drain — the HorseFleetManager reseeds a DIFFERENT horse
 *    within its 30s cycle, which is exactly the player-turnover a real room
 *    shows.
 *
 * V8 (2026-07-24) SESSION BEHAVIOR upgrades:
 *  - TOP-UPS: short-stacked horses reload toward a fresh buy-in through the
 *    engine's hand-boundary-safe addChips() (wallet-debited, queued if
 *    mid-hand). Wallet-empty horses silently keep playing the short stack —
 *    itself a human pattern.
 *  - SHORT BREAKS: occasionally one horse steps away for 2-5 minutes via the
 *    engine's deferred sit-out, then sits back in. Only at well-populated
 *    tables.
 *  - HUMAN-TABLE PROTECTION: tables with a human present are never thinned
 *    below 5 and absorb half the usual rotation pressure — horse-only tables
 *    do most of the rotating.
 *  - ACTIVITY WINDOWS: outside a horse's daily window (HorseBehavior) its
 *    session-end hazard rises, so the floor population follows daily rhythms.
 *
 * SAFETY: departures go through the SAME path a human uses —
 * ServerTableEngine.leaveTable() — which auto-folds if mid-hand and cashes
 * out at the end of the hand (leave_pending). No direct DB seat surgery, no
 * mid-pot corruption, ever. If a table has no live engine, it is skipped.
 *
 * NEVER refer to the horses as "bots" — they are HORSES only.
 */

import { supabase } from './supabase.js';
import { isMaintenanceFrozen } from '../maintenance/freezeState.js';
import { reportError } from './errorReporter.js';
import { IN_LIST_CHUNK, selectInChunks } from './supabase/chunkedIn.js';
import { fetchAllRows } from './supabase/pagination.js';
import {
  loadGameWaitersByTable,
  servedKeys,
  type GameWaitTable,
} from './HorseGameWaitlistYield.js';
import {
  cashTableFill,
  horseCashMaximum,
  isNightParkedTable,
  isRetiringTable,
  pruneSeatChangeMemo,
  seatChangeVerdict,
  wantsTableChange,
} from './HorseBehavior.js';
import { requestSeatChangeFor } from './supabase/seatChange.js';
import { regularSessionEndFactor } from './HorseRegulars.js';
import {
  offDutyExitNow,
  offDutyPersonShort,
  offDutyReason,
  recordOffDutyDeferred,
  recordOffDutyLeave,
} from './HorseWorkSchedule.js';
import { overlayCallAnswered, overlayCalled } from './horseOverlayCover.js';
import { HORSE_MAX_CASH_TABLES } from './HorseGameLoad.js';
import { chicagoCounterDay, tagBook } from './StableHandTags.js';
import { chicagoNow } from './StableHandController.js';
import { NIGHT_MIN_PLAYERS, controllerEnabled } from './StableHand.js';
import {
  bankrollPolicyFor,
  referenceBuyIn,
  sessionVerdict,
  topUpAllowance,
} from './HorseBankroll.js';
import { bankrollEvent } from './HorseBankrollTelemetry.js';
import { LONE_TABLE_MINUTES, loneStandVerdict } from './HorseLoneTable.js';
import { buildDisabledGameIds, horsesLeaveSwitchedOffGame } from './HorseDisabledGames.js';
import {
  LEAVE_FOR_TOURNAMENT_FROM_MS,
  tournamentCommitmentVerdict,
  type CommittedCashSeat,
  type ImminentBooking,
} from './HorseTournamentCommitment.js';
import {
  cashRosterAllows,
  ploRosterAllows,
  refreshPloRoster,
  rosterExemptClub,
} from './HorsePloRoster.js';
import { horseSitOutPlan } from './HorseSitOutChoice.js';
import { holdemPersonaFor, ploPersonaFor } from '../engine/HorsePersona.js';
import { varietyDrainingTables } from './HorseVarietyFirst.js';

const CYCLE_MS = 90_000; // examine the floor every 90s
const GLOBAL_DEPARTURES_PER_CYCLE = 4;

const MIN_SESSION_MINUTES = 20; // nobody hit-and-runs a 5-minute session
const MEAN_SESSION_MINUTES = 75;
// V8: session-behavior knobs
const TOPUP_MIN_MINUTES = 8; // no instant top-ups after sitting down
const TOPUP_STACK_FRAC = 0.45; // top up when below 45% of a standard buy-in
const TOPUP_PROB = 0.25; // per eligible horse per cycle
/**
 * A BREAK ENDS BEFORE THE EVICTION CLOCK DOES (2026-09-09). The rate and the
 * lengths now live in HorseSitOutChoice (SIT_OUT_RATE, SIT_OUT_LONG_MS).
 *
 * This was five minutes, and DisconnectEngine.SITOUT_MAX_MS - the "2 orbits
 * or 5 minutes, whichever is first" rule Dan set on 2026-08-25 - is ALSO five
 * minutes. The sit-back below only runs on the ninety-second cycle, so a
 * break drawn anywhere in the top ninety seconds of the range was still
 * sitting out when the engine's own sweep reached five minutes, and the
 * sweep does not sit a player back in: it cashes the seat out. A quarter of
 * every "short break" was therefore a departure the rotator never counted
 * and never logged, and a table that had just watched a horse step away for
 * a few minutes watched it vanish instead. Three minutes plus a cycle of
 * slack is four and a half, inside the clock with room to spare.
 */

/** What `leaveTable` answers. `code` / `stay_remaining_ms` are the stay
 *  clock's refusal (ChipContinuity); a caller that ignores them re-asks a
 *  question with a known answer every cycle. */
export interface RotatorLeaveResult {
  success: boolean;
  error?: string;
  immediate?: boolean;
  code?: 'LEAVE_LOCKED' | 'STALE_OCCUPANCY' | 'LIGHTNING_HAND_IN_PROGRESS';
  stay_remaining_ms?: number;
  /** HIT AND RUN: hands still owed in profit (the refusal asks for confirmation). */
  hands_remaining?: number;
  needs_confirmation?: boolean;
}

/** Minimal engine surface the rotator needs (matches ServerTableEngine). */
export interface RotatorEngine {
  leaveTable(
    userId: string,
    opts?: { confirmHandCount?: boolean }
  ): RotatorLeaveResult | Promise<RotatorLeaveResult>;
  /**
   * HIT AND RUN (owner 2026-11-06): hands this seat still owes in profit
   * before it may leave, as the engine's mirror reads it now. A horse is a
   * player (CLAUDE.md 10.5): it stays to play them, exactly as a person who
   * does not confirm an early leave does.
   */
  hitRunHandsOwed?(userId: string): number;
  /**
   * BANK THE WIN (owner 2026-11-10): hands still owed after a big pot (one
   * full orbit). No horse stands up the hand after winning a big pot.
   */
  bigPotOrbitHandsOwed?(userId: string): number;
  /**
   * A DRAINING HORSE IS NEVER FOLDED OUT OF A LIVE HAND (2026-11-25): true while
   * this seat holds unfolded cards in the hand being played. leaveTable folds a
   * live seat at once (owner 2026-10-25: a leave means now), which is right for
   * a player's own choice; a Horse the fleet releases for an owed game did not
   * choose to give up its hand, so the variety drain asks first.
   */
  liveInHand?(userId: string): boolean;
  /** V8: hand-boundary-safe top-up (queued mid-hand; wallet-debited). */
  addChips?(
    userId: string,
    amount: number
  ): Promise<{ success: boolean; error?: string; queued?: boolean; applied?: number }>;
  /** V8: hand-boundary-safe sit-out/sit-back (folds deferred to hand end). */
  sitOut?(userId: string, sitOut: boolean): { success: boolean; error?: string };
  /**
   * True while a Sit Out the account's own authenticated client requested
   * still stands. The rotator never sits such a seat back in (2026-10-22).
   */
  isClientSitOut?(userId: string): boolean;
}

export class HorseSessionRotator {
  private isRunning = false;
  private handle: ReturnType<typeof setInterval> | null = null;
  private lifecycleGeneration = 0;
  private stopOperation: Promise<void> | null = null;
  private readonly inFlightRotations = new Set<Promise<void>>();
  /**
   * V8: horses currently on a short break -> when to sit back in.
   *
   * 2026-08-19 MULTI-TABLE FIX: keyed by `${tableId}:${userId}`, NOT userId.
   * Horses multi-table (up to 4 tables). Keyed by user alone, a break started
   * at table B OVERWROTE a live break record at table A — table A's deferred
   * sit-out was then never sat back in, so the horse sat out at A forever
   * (until it happened to leave, or the process restarted). A session-end
   * departure at one table likewise deleted the break record belonging to a
   * DIFFERENT table, orphaning that sit-out the same way. The value carries
   * userId so the sit-back pass knows who to seat.
   */
  private breaks = new Map<string, { tableId: string; userId: string; sitBackAt: number }>();

  /**
   * A REFUSAL IS NEVER RETRIED IN A LOOP (2026-09-05).
   *
   * `${gameId}:${horseId}` -> the epoch ms at which this pair may next be
   * asked about. Written on EVERY outcome, success included, so a horse asks
   * the door at most once per stay in a game and a refused horse cannot make
   * the same refused call every ninety seconds for the rest of its session.
   *
   * Two windows, because two kinds of refusal:
   *  - SEAT_CHANGE_STAY_MS for anything that is true for as long as this stay
   *    lasts (the change is spent, this is Main 1, the game is manual). There
   *    is no point asking again and the entry simply ages out.
   *  - SEAT_CHANGE_RETRY_MS for a passing condition (a move already pending,
   *    the maintenance freeze, no other table open YET). A human would look
   *    again later, so the horse may too - once, half an hour later, not every
   *    cycle.
   */
  private seatChangeAsked = new Map<string, number>();
  /** When a failed seat page was last reported. See the read in rotate(). */
  private lastSeatReadFailureReportAt = 0;

  /**
   * A STAY CLOCK IS NOT A FAILURE, AND IT KNOWS WHEN IT LIFTS (2026-09-09).
   *
   * `${tableId}:${userId}` -> epoch ms until which this seat is not asked to
   * leave. `leaveTable` answers `LEAVE_LOCKED` with `stay_remaining_ms` for a
   * player ahead of their buy-in inside the ten-minute clock (ChipContinuity),
   * and every certain departure in this file - a booked win, a table change,
   * a release for a waiting person, a tournament in the hour - re-picked the
   * same seat on the next cycle and asked again, seven refusals over the
   * length of the clock, each one a `leave_blocked` event on the table. The
   * Stable Hand executor already holds the pair until the clock reaches
   * zero; this is the same courtesy here.
   */
  private leaveHeld = new Map<string, number>();
  /** `${tableId}:${horseId}` -> when an off-duty horse first waited for a
   *  person's sake (HorseWorkSchedule.offDutyExitNow's grace). Pruned each
   *  cycle to the seats that still exist. */
  private offDutyPersonHoldSince = new Map<string, number>();

  /**
   * Seats this process has already sat back in from a sit-out it had no
   * break for (`${tableId}:${userId}`). Once per seat per process: a horse
   * that sits out AGAIN afterwards was sat out by something else - the
   * disconnect engine's strike rule, say - and re-seating it every cycle
   * would keep a horse that cannot act in the deal.
   */
  private sitBackRestoredKeys = new Set<string>();

  private static readonly SEAT_CHANGE_STAY_MS = 12 * 60 * 60_000;
  private static readonly SEAT_CHANGE_RETRY_MS = 30 * 60_000;
  /** At most this many horses anywhere on the floor ask per cycle. */
  private static readonly SEAT_CHANGE_PER_CYCLE = 2;

  /** Refusals that describe this whole stay rather than this moment. */
  private static readonly SEAT_CHANGE_FINAL_REASONS = new Set([
    'SEAT_CHANGE_USED',
    'SEAT_CHANGE_NOT_FROM_MAIN',
    'SEAT_CHANGE_MANUAL_GAME',
    'SEAT_CHANGE_SAME_TABLE',
    'NOT_IN_GAME',
    'GAME_NOT_FOUND',
  ]);

  /**
   * NO LONE HORSE (2026-09-05): horses stood up by the last cycle because they
   * had been the only player at a cluster table for LONE_TABLE_MINUTES with no
   * hand dealt. Exposed for the cycle log and the beat; see standLoneHorses.
   */
  private lastLoneStands = 0;
  /** Cash seats vacated this cycle for an imminent tournament booking. */
  private lastTournamentLeaves = 0;

  get loneStands(): number {
    return this.lastLoneStands;
  }

  get tournamentLeaves(): number {
    return this.lastTournamentLeaves;
  }

  private static breakKey(tableId: string, userId: string): string {
    return `${tableId}:${userId}`;
  }

  private static seatChangeKey(gameId: string, userId: string): string {
    return `${gameId}:${userId}`;
  }

  /** Is this seat inside a stay clock the door already told us about? */
  private isLeaveHeld(
    tableId: string,
    userId: string,
    now: number = Date.now(),
    /** False for the two departures that confirm the count (lone stand, tournament). */
    countHands: boolean = true
  ): boolean {
    // HIT AND RUN: a seat still owing hands in profit is not asked to leave;
    // asking would only be refused again (the person's version is the
    // full-screen confirmation, which a horse that is not leaving never sees).
    if (countHands && this.owesHands(tableId, userId)) return true;
    const until = this.leaveHeld.get(HorseSessionRotator.breakKey(tableId, userId));
    if (until === undefined) return false;
    if (until <= now) {
      this.leaveHeld.delete(HorseSessionRotator.breakKey(tableId, userId));
      return false;
    }
    return true;
  }

  /** Every leave goes through here after the door answers, so a refusal that
   *  names its own duration is remembered for exactly that long. */
  /**
   * The switched-off games among the ones these seats sit in, read once per
   * pass. Fails OPEN: an error or an unreadable answer returns an empty set,
   * and an empty set walks nobody out (isTableOfDisabledGame).
   */
  private async readDisabledGameIds(
    byTable: ReadonlyMap<string, ReadonlyArray<unknown>>
  ): Promise<Set<string>> {
    const clusterIds = new Set<string>();
    for (const tableSeats of byTable.values()) {
      const cid = (tableSeats[0] as { tables?: { cluster_id?: string | null } } | undefined)?.tables
        ?.cluster_id;
      if (cid) clusterIds.add(String(cid));
    }
    if (clusterIds.size === 0) return new Set();
    try {
      const read = await selectInChunks<{ id: string }>(
        [...clusterIds],
        (batch) => supabase.from('cash_games').select('id').in('id', batch).eq('enabled', false),
        'HorseSessionRotator.disabledGames'
      );
      if (!read.complete) return new Set();
      return buildDisabledGameIds(read.rows);
    } catch (err) {
      reportError(err, 'HorseSessionRotator.disabledGamesRead');
      return new Set();
    }
  }

  /** Lightning-enabled Clusters among these tables. Null = unread; the caller
   * then walks nobody out of a table for the cash schedule this pass, because
   * it cannot tell a Lightning table (never scheduled) from a Classic one. */
  private async readLightningGameIds(
    byTable: ReadonlyMap<string, ReadonlyArray<unknown>>
  ): Promise<Set<string> | null> {
    const clusterIds = new Set<string>();
    for (const tableSeats of byTable.values()) {
      const cid = (tableSeats[0] as { tables?: { cluster_id?: string | null } } | undefined)?.tables
        ?.cluster_id;
      if (cid) clusterIds.add(String(cid));
    }
    if (clusterIds.size === 0) return new Set();
    try {
      const read = await selectInChunks<{ id: string }>(
        [...clusterIds],
        (batch) =>
          supabase.from('cash_games').select('id').in('id', batch).eq('lightning_enabled', true),
        'HorseSessionRotator.lightningGames'
      );
      if (!read.complete) return null;
      return new Set(read.rows.map((r) => String(r.id)));
    } catch (err) {
      reportError(err, 'HorseSessionRotator.lightningGamesRead');
      return null;
    }
  }

  private noteLeaveResult(tableId: string, userId: string, result: RotatorLeaveResult): void {
    const key = HorseSessionRotator.breakKey(tableId, userId);
    if (result.success) {
      this.leaveHeld.delete(key);
      return;
    }
    if (result.code === 'LEAVE_LOCKED') {
      // HIT AND RUN: owed hands are played, not waited out on a clock. A
      // Lightning seat's count moves at its own settlements, so the door is
      // asked again only after roughly one hand per owed hand has had time.
      const hands = Math.max(0, Math.floor(Number(result.hands_remaining) || 0));
      const remaining =
        hands > 0
          ? HorseSessionRotator.HIT_RUN_RETRY_MS_PER_HAND * hands
          : Math.max(0, Number(result.stay_remaining_ms) || 0);
      this.leaveHeld.set(key, Date.now() + remaining + 1_000);
    }
  }

  /** HIT AND RUN: roughly one hand's time per owed hand before asking again. */
  static readonly HIT_RUN_RETRY_MS_PER_HAND = 20_000;

  /**
   * The leave door's extra argument for a departure that confirms the hand
   * count (lone stand, tournament): none at all for a seat that owes nothing,
   * so the ordinary call is unchanged.
   */
  private confirmIfOwed(
    tableId: string,
    userId: string,
    engine: RotatorEngine
  ): [] | [{ confirmHandCount: true }] {
    return this.owesHands(tableId, userId, engine) ? [{ confirmHandCount: true }] : [];
  }

  /** HIT AND RUN: hands this seat still owes in profit, as the engine reads it now. */
  private handsOwed(
    tableId: string,
    userId: string,
    engine: RotatorEngine | null | undefined = undefined
  ): number {
    try {
      const e = engine === undefined ? this.getEngine(tableId) : engine;
      return Math.max(0, Number(e?.hitRunHandsOwed?.(userId) ?? 0) || 0);
    } catch {
      // Unreadable: treated as owing, so nothing discretionary runs on it.
      return 1;
    }
  }

  /** The engine's live answer: this seat still owes hands in profit. */
  private owesHands(
    tableId: string,
    userId: string,
    engine: RotatorEngine | null | undefined = undefined
  ): boolean {
    try {
      const e = engine === undefined ? this.getEngine(tableId) : engine;
      return (e?.hitRunHandsOwed?.(userId) ?? 0) > 0;
    } catch {
      return false;
    }
  }

  /** BANK THE WIN: hands still owed after a big pot (an orbit). */
  private owesBigPotOrbit(userId: string, engine: RotatorEngine | null | undefined): boolean {
    try {
      return (engine?.bigPotOrbitHandsOwed?.(userId) ?? 0) > 0;
    } catch {
      return false;
    }
  }

  /**
   * A seat that is already on its way out: the door has been asked and the
   * hand end will cash it out (`leave_pending`), or this cycle asked it. Such
   * a seat is not asked again, not topped up, and not sent on a break.
   */
  private static isLeaving(seat: { leave_pending?: unknown }): boolean {
    return seat.leave_pending === true;
  }

  /**
   * A Sit Out the account's own authenticated client requested stands until
   * that client says I'm Back; no horse controller sits it back in. An engine
   * whose answer throws is treated as "it stands": an automatic sit-back-in is
   * never worth overriding a player's own pause.
   */
  private static clientSitOutStands(engine: RotatorEngine | undefined, userId: string): boolean {
    if (typeof engine?.isClientSitOut !== 'function') return false;
    try {
      return engine.isClientSitOut(userId) !== false;
    } catch {
      return true;
    }
  }

  constructor(private getEngine: (tableId: string) => RotatorEngine | undefined) {}

  private lifecycleIsCurrent(generation: number): boolean {
    return this.isRunning && this.lifecycleGeneration === generation;
  }

  private launchRotation(): void {
    const generation = this.lifecycleGeneration;
    if (!this.lifecycleIsCurrent(generation) || this.inFlightRotations.size > 0) return;

    let tracked!: Promise<void>;
    tracked = this.rotate(generation)
      .catch((err) => reportError(err, 'HorseSessionRotator.cycle'))
      .finally(() => this.inFlightRotations.delete(tracked));
    this.inFlightRotations.add(tracked);
  }

  private async drainRotations(): Promise<void> {
    while (this.inFlightRotations.size > 0) {
      await Promise.allSettled([...this.inFlightRotations]);
    }
  }

  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.lifecycleGeneration += 1;
    this.stopOperation = null;
    this.handle = setInterval(() => {
      // THE FREEZE (Dan 2026-09-01): "HORSES SHOULD NOT STAND UP OR ROTATE."
      // A seat changing hands under a break screen is also the loudest
      // possible horse tell (CLAUDE.md 10.5: timing is part of the treatment).
      if (isMaintenanceFrozen()) return;
      this.launchRotation();
    }, CYCLE_MS);
    this.handle.unref?.();
    console.log(`[SessionRotator] Running - humanlike departures every ${CYCLE_MS / 1000}s cycle`);
  }

  stop(): Promise<void> {
    if (this.stopOperation) return this.stopOperation;
    this.isRunning = false;
    this.lifecycleGeneration += 1;
    if (this.handle) {
      clearInterval(this.handle);
      this.handle = null;
    }
    this.stopOperation = this.drainRotations();
    return this.stopOperation;
  }

  private async rotate(generation: number): Promise<void> {
    if (!this.lifecycleIsCurrent(generation)) return;
    // Seated horses at CASH tables with enough table population to spare one.
    /* ═══ NO CEILING. IT PAGES UNTIL IT HAS THE WHOLE ROOM ═══════════════
       Dan 2026-08-27: "there should never be a cap on the amount of players
       in the club, union or anywhere else."

       To be exact about what was here: the `.limit(400)` was never a cap on
       PLAYERS - nobody was stopped from joining, sitting or playing by it. It
       was a page size on one background maintenance read. But it capped what
       this pass could SEE, which caps what it can do, and that is a
       distinction without a difference once the room outgrows it: measured
       2026-08-27 the room held 348 live seats, 87% of the ceiling, and past
       400 Postgres would have returned an ARBITRARY 400 with no error and no
       log - tables silently never rotating.

       Raising the number would only move the day it happens, so there is no
       number now. This pages through every live seat, ordered so the paging
       is stable (an unordered .range() can serve a row twice or skip it
       between pages, which is the defect the club_members house rule in the
       client suite exists to catch). The loop ends when a short page says it
       has reached the end; the guard below is an anti-infinite-loop assert,
       NOT a data cap - it throws rather than quietly returning a partial
       room. */
    const PAGE = 1000;
    const seats: any[] = [];
    for (let page = 0; ; page++) {
      if (page > 10_000) {
        reportError(
          new Error('[HorseSessionRotator] seat paging did not terminate; aborting the pass'),
          'HorseSessionRotator.seat_paging_runaway'
        );
        return;
      }
      const { data: chunk, error } = await supabase
        .from('table_seats')
        .select(
          // role / main_index / lifecycle joined the list on 2026-09-05 for the
          // seat-change pass: it must know whether this chair is on Main 1
          // (which has no seat change) and whether the table is closing.
          // created_at joined 2026-09-05 for the lone-horse pass: an opening
          // feeder younger than its grace window is being filled, not dead.
          // leave_pending / is_sitting_out joined 2026-09-09: a seat already
          // leaving is not asked twice, a sit-out the engine restored from
          // the row after a restart is sat back in (the break map is memory
          // and the engine restarts hourly). max_players: how many chairs a
          // waiting person can already have. min_buy_in / max_buy_in: the
          // table's own limits, which price the reload, the swing and the
          // session P&L - `bb * 100` is not the buy-in at a 0.50 game whose
          // minimum is 200.
          'table_id, user_id, seat_number, stack, joined_at, club_id, leave_pending, is_sitting_out, auto_rebuy, tables!table_seats_table_id_fkey!inner(id, small_blind, big_blind, game_variant, tournament_id, is_spins, status, settings, cluster_id, role, main_index, lifecycle, last_human_seen_at, created_at, max_players, min_buy_in, max_buy_in, club_id, union_id, arena:clubs!fk_tables_club_id(id, asset, is_platform, union_id))'
        )
        .is('left_at', null)
        .order('table_id', { ascending: true })
        .order('seat_number', { ascending: true })
        .range(page * PAGE, page * PAGE + PAGE - 1);
      if (!this.lifecycleIsCurrent(generation)) return;
      // A failed page means an INCOMPLETE room, and rotating against half a
      // room is how a table gets picked that should not have been. Decline
      // the pass; it runs again on the next cycle.
      //
      // AND SAY SO (2026-09-09, CLAUDE.md 10.86). This used to be a bare
      // `return`: a rotator that could not read the room looked exactly like
      // a rotator with nothing to do, for as long as the read stayed broken.
      // "I could not tell" is its own outcome and it is reported, throttled
      // to one report per five minutes so a persistent failure stays
      // readable rather than becoming forty identical events an hour.
      if (error || !chunk) {
        const now = Date.now();
        if (now - this.lastSeatReadFailureReportAt >= 5 * 60_000) {
          this.lastSeatReadFailureReportAt = now;
          reportError(
            new Error(
              `[HorseSessionRotator] seat read failed on page ${page} - the pass is declined ` +
                `and NOTHING rotates until this reads clean: ${error?.message ?? 'no rows'}`
            ),
            'HorseSessionRotator.seat_read_failed'
          );
          console.warn(
            `[SessionRotator] seat read failed (${error?.message ?? 'no rows'}) - pass declined; ` +
              'no session ends, lone stands, tournament leaves or seat changes until it reads'
          );
        }
        return;
      }
      seats.push(...chunk);
      if (chunk.length < PAGE) break;
    }

    // Group by table; only consider cash tables with 4+ occupied seats so a
    // departure never threatens the game.
    const byTable = new Map<string, typeof seats>();
    for (const s of seats) {
      const t = (s as any).tables;
      if (!t || t.tournament_id || t.status === 'closed') continue;
      const arr = byTable.get(s.table_id) || [];
      arr.push(s);
      byTable.set(s.table_id, arr);
    }

    /**
     * ═══════════════════════════════════════════════════════════════════════
     *  WHO IS A HORSE - IN CHUNKS, AND NEVER GUESSED (2026-09-03)
     * ═══════════════════════════════════════════════════════════════════════
     *
     * This was ONE `.in()` over every seated user id and it discarded its
     * error, and both halves of that were fatal together.
     *
     * PostgREST puts the id list in the URL. Measured on production the day
     * this was written: the largest `.in()` it will accept on this table is
     * 675 ids (~25 KB of URL); this pass was handing it 713 and getting HTTP
     * 400 Bad Request. The error went into a discarded `error` field, `horses`
     * came back null, and `horseIds` was therefore EMPTY - which does not read
     * as "the query failed", it reads as "nobody at any table is a horse".
     *
     * Every rule below is keyed on that set, so the whole service went quiet
     * without one line of log: no session ends, no breaks, no top-ups, no
     * table changes, and no retirement drain. `humanPresent` was true at every
     * table in the room, which is the most protective answer possible and so
     * looked like nothing to fix. It had been inert since the room crossed 675
     * seated players, which happened as the fleet grew during 2026-09-03.
     *
     * Two changes, and the second matters more than the first. The read is
     * CHUNKED, like every other id list this repo sends (HorseFleetManager
     * chunks at 200, the elimination sweep at its own idsForChunk). And a
     * failed chunk DECLINES THE PASS: an unreadable horse set is not an empty
     * one, and a pass that cannot tell a horse from a person must do nothing
     * rather than something. That is the same fail-closed rule the seat read
     * above already follows.
     */
    const userIds = seats.map((s) => s.user_id);
    const horseRead = await selectInChunks<{ id: string }>(
      userIds,
      (batch) =>
        supabase.from('profiles').select('id, horse_status').in('id', batch).eq('is_horse', true),
      'HorseSessionRotator.horseIds'
    );
    if (!this.lifecycleIsCurrent(generation)) return;
    if (!horseRead.complete) return; // an unreadable horse set is not an empty one
    const horseIds = new Set(horseRead.rows.map((h) => h.id));
    /* Benched horses (horse_status 'disabled'): off the 45-horse roster. */
    const benchedIds = new Set(
      (horseRead.rows as Array<{ id: string; horse_status?: string | null }>)
        .filter((h) => (h.horse_status ?? '').trim().toLowerCase() === 'disabled')
        .map((h) => h.id)
    );
    /**
     * BANKROLL CONTEXT (Dan 2026-08-31). Two rules below need money facts the
     * seat row does not carry:
     *
     *  - the ROLL, to decide whether a reload is affordable at all;
     *  - what this seat has ALREADY cost, to know whether the session is a
     *    winner worth booking or a loser worth leaving.
     *
     * The second is read from `chip_ledger` rather than a new column on
     * `table_seats`, deliberately: the ledger already records every buy-in
     * and top-up with a table_id and a timestamp, so the exact figure is
     * available without touching a money path to write it.
     *
     * Both are loaded ONCE per cycle. A failure leaves the maps empty, and
     * every rule below degrades to the pre-bankroll behaviour rather than
     * guessing — a rotator that mistakes "I could not read the ledger" for
     * "this horse is stuck" would empty the floor.
     */
    const rolls = new Map<string, number>();
    let bankrollLedgerKnown = false;
    const diamondSeatKeys = new Set<string>();
    const investedBySeat = new Map<string, number>();
    try {
      /* Horse seats at CASH tables: the only seats either rule below reads.
         A tournament seat has no reload and no session P&L to book. */
      const horseCashSeats = seats.filter(
        (s) => horseIds.has(s.user_id) && byTable.has(s.table_id)
      );
      const horseSeatIds = horseCashSeats.map((s) => s.user_id);
      if (horseSeatIds.length > 0) {
        /* CHUNKED, AND AN INCOMPLETE READ IS NOT AN EMPTY WALLET (2026-09-03).
           Same ceiling as the horse read above, and the consequence here is a
           money one rather than a quiet one: with `rolls` empty, `roll` is
           undefined at the top-up below, topUpAllowance() is skipped entirely,
           and the horse reloads the full desired amount with NO bankroll cap.
           An unreadable roll now leaves both maps empty AND says so, and the
           rules below already degrade to the pre-bankroll behaviour - which
           refuses the top-up rather than uncapping it. */
        const memRead = await selectInChunks<{
          user_id: string;
          club_id: string;
          chip_balance: unknown;
        }>(
          horseSeatIds,
          (batch) =>
            supabase
              .from('club_members')
              .select('user_id, club_id, chip_balance')
              .in('user_id', batch),
          'HorseSessionRotator.bankrollRolls'
        );
        if (!this.lifecycleIsCurrent(generation)) return;
        const mem = memRead.complete ? memRead.rows : [];
        for (const m of mem ?? []) {
          const v = Number((m as { chip_balance: unknown }).chip_balance);
          if (Number.isFinite(v)) {
            rolls.set(
              `${(m as { club_id: string }).club_id}:${(m as { user_id: string }).user_id}`,
              v
            );
          }
        }

        /* A SEAT NO CLUB WALLET PAID FOR IS A DIAMOND SEAT (2026-10-06).
           Every chip cash seat is bought out of a club membership, so once the
           membership read is WHOLE, a seat whose club has no membership row for
           its horse can only be a Diamond Arena seat - the arena admits every
           profile and is paid from `profiles.diamonds`, through the same
           `addChips` -> `addDiamonds` door the top-up below uses. Its roll is
           that Diamond balance, keyed exactly like a club roll, so
           `topUpAllowance` holds a Diamond reload to the same bankroll rule a
           chip reload meets. Without it the roll read as undefined and the
           horse reloaded the full desired amount with no cap at all. */
        if (memRead.complete) {
          const unpaidBy = horseCashSeats.filter(
            (s) =>
              !rolls.has(`${(s as { club_id?: string }).club_id ?? ''}:${s.user_id}`) &&
              !!(s as { club_id?: string }).club_id
          );
          if (unpaidBy.length > 0) {
            const diaRead = await selectInChunks<{ id: string; diamonds: unknown }>(
              [...new Set(unpaidBy.map((s) => s.user_id))],
              (batch) => supabase.from('profiles').select('id, diamonds').in('id', batch),
              'HorseSessionRotator.diamondRolls'
            );
            if (!this.lifecycleIsCurrent(generation)) return;
            if (diaRead.complete) {
              const diamondsOf = new Map<string, number>();
              for (const r of diaRead.rows) {
                const d = Number(r.diamonds);
                if (Number.isFinite(d)) diamondsOf.set(r.id, Math.floor(d));
              }
              for (const s of unpaidBy) {
                diamondSeatKeys.add(`${s.table_id}:${s.user_id}`);
                const d = diamondsOf.get(s.user_id);
                if (d !== undefined) {
                  rolls.set(`${(s as { club_id?: string }).club_id ?? ''}:${s.user_id}`, d);
                }
              }
            }
          }
        }

        /**
         * ═══════════════════════════════════════════════════════════════════
         *  WHAT EACH SEAT HAS COST - THE HORSE'S OWN ROWS, THIS SITTING ONLY
         * ═══════════════════════════════════════════════════════════════════
         *
         * Two defects hid each other here until 2026-09-09.
         *
         * 1. The read was `chip_ledger ... .not('table_id','is',null)
         *    .limit(20_000)`, unfiltered and unordered. PostgREST caps every
         *    select at db-max-rows (1,000) without a word, and the window -
         *    from the OLDEST seat on the floor, thirty hours today - holds
         *    386,992 such rows, 98% of them rake and jackpot contributions
         *    whose `from_entity_id` is the table, not a player. So `led` was
         *    an arbitrary thousand of those, `investedBySeat` was empty for
         *    nearly every seat, and the book-the-win / stop-the-loss rule
         *    that has read as live since 2026-08-31 has never once fired on a
         *    true figure. When a buy-in row DID land in the sample it landed
         *    alone: a stack of 400 against a "recorded" 50 top-up read as a
         *    seven-buy-in heater and a certain departure.
         *
         * 2. The window was one window for the whole floor. A horse that sat
         *    at this table yesterday, left, and sat again today had both
         *    sessions' buy-ins summed against today's stack: measured on the
         *    live floor, 49 of 337 seats read as a stop-loss under that sum
         *    and 2 under the seat's own. Forty-seven horses stood up for
         *    money they lost on a different day.
         *
         * Now: the horse's own rows (`from_entity_id` in the seated horses,
         * chunked), only chips that moved onto a felt (`to_type =
         * 'table_stack'` - every buy-in, add-on and blind post the ledger
         * writes for a horse carries it, and nothing else does), keyset-paged
         * so a thousand rows is a page and not a ceiling, and each row counted
         * for the ONE seat whose sitting it falls inside. A short read leaves
         * the map EMPTY and says so: half a ledger reads as a heater, and the
         * heuristic below is the honest answer when the figure is unknown.
         *
         * A must-move carries `joined_at` with the player but not the ledger's
         * table_id, so a moved horse's buy-in stays at the table it bought in
         * at and this seat reads only what was added here. That is the same
         * "no figure -> heuristic" degrade, never a wrong figure.
         */
        const seatJoinedAt = new Map<string, number>();
        let oldest = Date.now();
        for (const s of horseCashSeats) {
          const joined = new Date(s.joined_at).getTime();
          if (!Number.isFinite(joined)) continue;
          seatJoinedAt.set(`${s.table_id}:${s.user_id}`, joined);
          if (joined < oldest) oldest = joined;
        }
        const since = new Date(oldest - 60_000).toISOString();
        type LedgerRow = {
          id: string;
          from_entity_id: string | null;
          table_id: string | null;
          amount: unknown;
          created_at: string;
        };
        const ledger: LedgerRow[] = [];
        let ledgerComplete = true;
        const uniqueHorses = [...new Set(horseSeatIds)];
        for (let i = 0; i < uniqueHorses.length && ledgerComplete; i += IN_LIST_CHUNK) {
          const batch = uniqueHorses.slice(i, i + IN_LIST_CHUNK);
          const page = await fetchAllRows<LedgerRow>(
            (cursor, want) => {
              let q = supabase
                .from('chip_ledger')
                .select('id, from_entity_id, table_id, amount, created_at')
                .in('from_entity_id', batch)
                .eq('to_type', 'table_stack')
                .not('table_id', 'is', null)
                .gte('created_at', since)
                .order('id', { ascending: true })
                .limit(want);
              if (cursor) q = q.gt('id', cursor);
              return q;
            },
            { label: 'HorseSessionRotator.investedLedger', maxRows: 50_000 }
          );
          if (!this.lifecycleIsCurrent(generation)) return;
          if (!page.complete) ledgerComplete = false;
          else ledger.push(...page.rows);
        }
        if (!ledgerComplete) {
          reportError(
            new Error(
              '[HorseSessionRotator] session ledger read incomplete; the book-win / ' +
                'stop-loss rule falls back to the stack heuristic this cycle'
            ),
            'HorseSessionRotator.invested_ledger_incomplete'
          );
        } else {
          for (const row of ledger) {
            // A buy-in or top-up moves chips FROM the player, so the player is
            // the `from` side. Anything moving TO them is a cash-out and is not
            // money they put at risk.
            if (!row.from_entity_id || !row.table_id) continue;
            const amt = Number(row.amount);
            if (!Number.isFinite(amt) || amt <= 0) continue;
            const k = `${row.table_id}:${row.from_entity_id}`;
            const joined = seatJoinedAt.get(k);
            if (joined === undefined) continue;
            const at = new Date(row.created_at).getTime();
            // This sitting only: the buy-in lands a moment before the seat
            // row's joined_at, hence the minute of slack.
            if (!Number.isFinite(at) || at < joined - 60_000) continue;
            investedBySeat.set(k, (investedBySeat.get(k) ?? 0) + amt);
          }
          bankrollLedgerKnown = true;

          // Cluster must-moves carry the buy-in under the feeder's table_id in
          // chip_ledger, while cash_player_session moves table_id to dst.id and
          // maintains the session's cumulative applied baseline.
          const isDiamondCashSeat = (s: (typeof horseCashSeats)[number]): boolean => {
            const st = (s as any)?.tables;
            return (
              st?.arena?.asset === 'diamonds' ||
              st?.is_diamond === true ||
              diamondSeatKeys.has(`${s.table_id}:${s.user_id}`)
            );
          };
          const chipSessionLookupSeats = horseCashSeats.filter(
            (s) =>
              !isDiamondCashSeat(s) &&
              (!investedBySeat.has(`${s.table_id}:${s.user_id}`) ||
                !!(s as any)?.tables?.cluster_id)
          );
          if (chipSessionLookupSeats.length > 0) {
            const sessRead = await selectInChunks<{
              player_id: string;
              table_id: string;
              baseline: unknown;
            }>(
              [...new Set(chipSessionLookupSeats.map((s) => s.user_id))],
              (batch) =>
                supabase
                  .from('cash_player_session')
                  .select('player_id, table_id, baseline')
                  .in('player_id', batch)
                  .is('closed_at', null),
              'HorseSessionRotator.sessionBaselines'
            );
            if (!this.lifecycleIsCurrent(generation)) return;
            if (!sessRead.complete) {
              bankrollLedgerKnown = false;
            } else {
              for (const row of sessRead.rows) {
                if (!row.player_id || !row.table_id) continue;
                const base = Number(row.baseline);
                if (!Number.isFinite(base) || base <= 0) continue;
                const seatKey = `${row.table_id}:${row.player_id}`;
                if (!seatJoinedAt.has(seatKey)) continue;
                const prev = investedBySeat.get(seatKey) ?? 0;
                if (base > prev) investedBySeat.set(seatKey, base);
              }
            }
          }

          // Diamond Arena cash seats never write to chip_ledger; their buy-ins
          // and top-ups are recorded as `reserve` movements on the open
          // `poker_diamond_custody` row (`purpose = 'cash_seat'`).
          const diamondCashSeats = horseCashSeats.filter((s) => isDiamondCashSeat(s));
          if (diamondCashSeats.length > 0) {
            const custRead = await selectInChunks<{
              id: string;
              user_id: string;
              target_id: string;
            }>(
              [...new Set(diamondCashSeats.map((s) => s.user_id))],
              (batch) =>
                supabase
                  .from('poker_diamond_custody')
                  .select('id, user_id, target_id')
                  .in('user_id', batch)
                  .eq('purpose', 'cash_seat')
                  .in('state', ['reserved', 'active']),
              'HorseSessionRotator.diamondCustody'
            );
            if (!this.lifecycleIsCurrent(generation)) return;
            if (!custRead.complete) {
              bankrollLedgerKnown = false;
            } else if (custRead.rows.length > 0) {
              const relevantCustody = custRead.rows.filter((c) =>
                seatJoinedAt.has(`${c.target_id}:${c.user_id}`)
              );
              if (relevantCustody.length > 0) {
                const movRead = await selectInChunks<{
                  custody_id: string;
                  amount: unknown;
                }>(
                  relevantCustody.map((c) => c.id),
                  (batch) =>
                    supabase
                      .from('poker_diamond_movements')
                      .select('custody_id, amount')
                      .in('custody_id', batch)
                      .eq('action', 'reserve'),
                  'HorseSessionRotator.diamondMovements'
                );
                if (!this.lifecycleIsCurrent(generation)) return;
                if (!movRead.complete) {
                  bankrollLedgerKnown = false;
                } else {
                  const reservedByCustody = new Map<string, number>();
                  for (const m of movRead.rows) {
                    const amt = Number(m.amount);
                    if (!Number.isFinite(amt) || amt <= 0) continue;
                    reservedByCustody.set(
                      m.custody_id,
                      (reservedByCustody.get(m.custody_id) ?? 0) + amt
                    );
                  }
                  for (const c of relevantCustody) {
                    const totalReserved = reservedByCustody.get(c.id);
                    if (totalReserved !== undefined && totalReserved > 0) {
                      investedBySeat.set(`${c.target_id}:${c.user_id}`, totalReserved);
                    }
                  }
                }
              }
            }
          }
        }
      }
    } catch (err) {
      bankrollLedgerKnown = false;
      reportError(err, 'HorseSessionRotator.bankroll_context');
    }

    /* WHO IS WAITING FOR A SEAT (Dan 2026-09-02). The one reason a horse
       stands up off a full table. Counted per table, humans only - horses do
       not queue any more, and a horse in the count would make a horse stand up
       for a horse.

       Fails CLOSED at an empty map: if the queue cannot be read, nobody is
       released. A person then waits one more 90-second cycle. Failing the
       other way would stand a horse up off every table on the floor because
       one query timed out. */
    const humansWaiting = new Map<string, number>();
    try {
      /* PAGED (2026-09-09), keyset on id, the way HorseFleetManager has read
         this queue since 2026-09-06. A bare select is capped at db-max-rows
         (1,000) without an error; the queue reached 10,004 rows on
         2026-08-31, and a person past the cap was invisible to the one rule
         that stands a horse up for them. A short read still fails CLOSED. */
      const page = await fetchAllRows<{ id: string; table_id: string; user_id: string }>(
        (cursor, want) => {
          let q = supabase
            .from('table_waitlist')
            .select('id, table_id, user_id, status')
            .in('status', ['waiting', 'notified'])
            .order('id', { ascending: true })
            .limit(want);
          if (cursor) q = q.gt('id', cursor);
          return q;
        },
        { label: 'HorseSessionRotator.humansWaiting', maxRows: 50_000 }
      );
      if (!this.lifecycleIsCurrent(generation)) return;
      if (!page.complete) throw new Error('waitlist read incomplete');
      for (const row of page.rows) {
        const r = row as { table_id?: string; user_id?: string };
        if (!r.table_id || !r.user_id || horseIds.has(r.user_id)) continue;
        humansWaiting.set(r.table_id, (humansWaiting.get(r.table_id) ?? 0) + 1);
      }
      /* A PERSON ON A GAME'S LIST (2026-10-22). A game whose tick cannot open
         a table for its list (a Lightning Cluster stands down) owes that
         person a chair at ONE of its live tables, the one holding the most
         horses, so releaseWanted below asks one horse there and nowhere else.
         The freed chair is offered to them by fn_offer_open_seat on the
         cash-out. An incomplete read fails closed like the table list: nobody
         is released this cycle. See HorseGameWaitlistYield.ts. */
      const gameTables: GameWaitTable[] = [];
      for (const [tableId, tableSeats] of byTable) {
        const t = (tableSeats[0] as any)?.tables;
        gameTables.push({
          id: tableId,
          clusterId: t?.cluster_id ? String(t.cluster_id) : null,
          lifecycle: t?.lifecycle ?? null,
          role: t?.role ?? null,
          horses: tableSeats.filter((x) => horseIds.has(x.user_id)).length,
        });
      }
      const served = servedKeys([...page.rows, ...seats], gameTables);
      const game = await loadGameWaitersByTable(gameTables, served, {
        source: 'HorseSessionRotator.humansWaiting',
        shouldContinue: () => this.lifecycleIsCurrent(generation),
      });
      if (!this.lifecycleIsCurrent(generation)) return;
      if (!game.complete) throw new Error('game waitlist read incomplete');
      for (const [tableId, w] of game.byTable) {
        humansWaiting.set(tableId, (humansWaiting.get(tableId) ?? 0) + w.count);
      }
    } catch (err) {
      reportError(err, 'HorseSessionRotator.humansWaiting');
      humansWaiting.clear();
    }

    // V8: end any due short breaks FIRST — sitting a horse back in is never
    // rate-limited.
    for (const [key, info] of [...this.breaks]) {
      if (!this.lifecycleIsCurrent(generation)) return;
      if (Date.now() < info.sitBackAt) continue;
      this.breaks.delete(key);
      try {
        const breakEngine = this.getEngine(info.tableId);
        /* The account's own client sat out during the break: the pause is the
           player's now, and ending the break must not end it (2026-10-22). */
        if (HorseSessionRotator.clientSitOutStands(breakEngine, info.userId)) continue;
        breakEngine?.sitOut?.(info.userId, false);
      } catch (err) {
        reportError(err, 'HorseSessionRotator.sitBack');
      }
    }

    /**
     * A BREAK THE PROCESS FORGOT IS STILL A BREAK (2026-09-09).
     *
     * `this.breaks` is memory and the engine restarts at :55 of every hour.
     * The engine persists `table_seats.is_sitting_out` and restores the
     * sit-out at boot with the eviction clock seeded from `sit_out_at`, so a
     * horse sent on a break in the last minutes before a restart came back
     * sitting out with nobody holding its sit-back time - and the only thing
     * that ended it was the five-minute eviction cashing the seat out. A
     * horse sitting out at a cash table with no break on record is sat back
     * in here, from the row rather than from memory: the row is the truth
     * that survives the restart. A seat already leaving (`leave_pending`) is
     * the door's business, not a break.
     */
    let sitBackRestored = 0;
    for (const [tableId, tableSeats] of byTable) {
      if (!this.lifecycleIsCurrent(generation)) return;
      for (const seat of tableSeats) {
        if (seat.is_sitting_out !== true || HorseSessionRotator.isLeaving(seat)) continue;
        const userId = String(seat.user_id ?? '');
        if (!userId || !horseIds.has(userId)) continue;
        const key = HorseSessionRotator.breakKey(tableId, userId);
        if (this.breaks.has(key) || this.sitBackRestoredKeys.has(key)) continue;
        /* A SIT OUT THE PLAYER ASKED FOR IS NOT A FORGOTTEN BREAK (2026-10-22).
           Lightning witness run 39771149895: horse account 009 sat out from
           its own client at 11:32:00Z and this pass sat it back in at
           11:33:11Z, so the matcher dealt it Lightning hands again and the
           pause the player asked for was silently undone. A seat whose engine
           holds a client-requested Sit Out is left alone, and is not marked as
           handled: once the client says I'm Back it is an ordinary seat. */
        const engine = this.getEngine(tableId);
        if (HorseSessionRotator.clientSitOutStands(engine, userId)) continue;
        this.sitBackRestoredKeys.add(key);
        try {
          const res = engine?.sitOut?.(userId, false);
          if (res?.success) sitBackRestored++;
        } catch (err) {
          reportError(err, 'HorseSessionRotator.sitBackRestored');
        }
      }
    }
    if (sitBackRestored > 0) {
      console.log(
        `[SessionRotator] sat ${sitBackRestored} horse(s) back in from a sit-out no break ` +
          `on record explains (a restart forgot it)`
      );
    }

    /**
     * ═══════════════════════════════════════════════════════════════════════
     *  A TABLE MARKED FOR RETIREMENT IS WALKED OUT, ONE HORSE A CYCLE
     * ═══════════════════════════════════════════════════════════════════════
     *
     * Dan 2026-09-03: "CLOSE ANY TABLES OVER 2/5." Deep Stack Society's ladder
     * ran to $50/$100; the empty rungs closed in SQL, but a dozen fixed-limit
     * $3/$6 and $4/$8 tables had horses in hands. A table cannot be closed
     * from outside while its engine is mid-hand - the seats would be cashed
     * out under the pot - so a running table is closed the way a real room
     * closes one: `settings.retire_when_empty` is set on the row, the fleet
     * stops seating anyone there (it joins surplusTableIds in
     * HorseFleetManager.seedAllTables), and this pass asks one horse a cycle
     * to stand up through the engine's own leaveTable() (folds if mid-hand,
     * cashes out at the end of the hand).
     *
     * The row itself is no longer CLOSED by anything: retireSurplusTables()
     * did that and Gate 7 (2026-09-05) deleted it, because a cash table is
     * closed only by its game's ClusterController. Every cash table is a
     * cluster table now and the guard below skips those, so this loop is
     * unreachable in production - see the note in
     * HorseFleetManager.seedAllTables.
     *
     * These departures sit OUTSIDE the realism cap below on purpose: the cap
     * keeps a healthy floor from thinning itself, and a retiring table is not
     * a healthy floor - twelve tables at one horse per cycle would otherwise
     * queue behind four discretionary departures for the better part of an
     * hour. One horse per table per cycle keeps the last hand dealing for the
     * others while the table empties over a few minutes.
     */
    for (const [tableId, tableSeats] of byTable) {
      if (!this.lifecycleIsCurrent(generation)) return;
      const t = (tableSeats[0] as any)?.tables;
      /* A CLUSTER TABLE IS NEVER RETIRED BY THE FLEET (2026-09-05). Its life
         is its game's controller's: it breaks and moves its players itself.
         A stale `retire_when_empty` flag on one (the old Stable Hand executor
         wrote 25 of them) used to have this loop walk its horses out every
         cycle while the fleet seeded them straight back. */
      if (t?.cluster_id) continue;
      if (!isRetiringTable(t)) continue;
      /* A PERSON OUTRANKS THE CLOSURE (2026-09-03).
         Every other departure rule in this file protects a human's game -
         never thin it below five, halve the leave pressure, hold the floor -
         and the first draft of this loop had none of them: it took the first
         horse it found, once a cycle, human or not. On a nine-handed table
         that empties the person's game in twelve minutes and then strands
         them, because a drained table is not re-seated by the fleet and
         (since Gate 7) nothing closes it either. Worse, every horse
         that cashes out calls notifyWaitlistSeatOpen, so the drain would
         offer the freed seats to MORE people.

         A retiring table with a person at it simply stops draining. The
         fleet still seats nobody new there, so it empties as its horses
         leave for their own reasons, and it closes when the last player
         stands up. A table nobody is playing closes in minutes; a table
         somebody IS playing closes when they are done, which is the same
         courtesy a real room extends. */
      if (tableSeats.some((x) => !horseIds.has(x.user_id))) continue;
      const engine = this.getEngine(tableId);
      if (!engine) continue;
      const horseSeat = tableSeats.find(
        (x) =>
          horseIds.has(x.user_id) &&
          !HorseSessionRotator.isLeaving(x) &&
          !this.isLeaveHeld(tableId, x.user_id)
      );
      if (!horseSeat) continue;
      try {
        const result = await engine.leaveTable(horseSeat.user_id);
        if (!this.lifecycleIsCurrent(generation)) return;
        this.noteLeaveResult(tableId, horseSeat.user_id, result);
        if (result.success) {
          this.breaks.delete(HorseSessionRotator.breakKey(tableId, horseSeat.user_id));
          console.log(
            `[SessionRotator] horse=${horseSeat.user_id.slice(0, 8)} leaving table=${tableId.slice(0, 8)} ` +
              `- the table is retiring (${tableSeats.length} seated)`
          );
        }
      } catch (err) {
        reportError(err, 'HorseSessionRotator.retireLeave');
      }
    }

    /**
     * ═══════════════════════════════════════════════════════════════════════
     *  OFF THE ROSTER, OUT OF THE SEAT (Dan 2026-10-23)
     * ═══════════════════════════════════════════════════════════════════════
     *
     * "KEEP IT UNDER 35-50 TOTAL HORSES AT ANY TIME FOR ALL GAME TYPES" and
     * "ONLY ALLOW THE HORSES THAT HAVE SHOWN TO BE PROFITABLE PLAYING PLO PLAY
     * THOSE GAMES." then "THEY CAN PLAY TOURNAMENTS, JUST NOT CASH GAMES."
     * The cash roster and the seat door stop NEW cash seats; this pass clears
     * the old ones. A horse off the 45-horse cash roster (or benched) at any
     * cash table, and a horse off the PLO roster at a PLO cash table, stands
     * up through the engine's own
     * leaveTable() - folds if mid-hand, cashes out at the end of the hand -
     * exactly like every other departure here. Tournament seats are not in
     * byTable, so nobody is pulled out of a running event. An unread PLO
     * roster walks nobody out of PLO (undefined is not false).
     */
    await refreshPloRoster();
    /* A SWITCHED-OFF GAME EMPTIES OF HORSES (Dan 2026-10-23, the PLO board
       trimmed to one game per stake). `cash_games.enabled = false` already
       stops the fleet seating there and closes the game's tables once they
       are empty, but a horse already sitting kept its chair for hours, so a
       "Closed" game stayed on the board with players in it. A horse at a
       disabled game's table now stands up at the end of the hand through the
       same leaveTable() door - unless a person is seated at that table, who
       is never left alone by this pass. An unread set walks nobody out
       (fails open, as the fleet's own read does). */
    const disabledGameIds = await this.readDisabledGameIds(byTable);
    const lightningGameIds = await this.readLightningGameIds(byTable);
    if (!this.lifecycleIsCurrent(generation)) return;
    let rosterLeaves = 0;
    /* TWO CASH TABLES, AND A CASH SEAT GIVEN UP FOR A SHORT GUARANTEE (owner
       2026-11-13): "HORSES ARE SUPPOSED TO PLAY 2 CASH GAMES AND 2
       TOURNAMENTS. NOT 4 CASH GAMES. HORSES MUST LEAVE A CASH GAME AND PLAY A
       TOURNAMENT IF A OVERLAY IS POSSIBLE!" byTable holds every open cash
       seat, so this is each horse's whole cash count. A horse above the
       ceiling, or one the overlay guard has called (horseOverlayCover), leaves
       through the same ordinary door as the end of a shift: one such exit per
       table per cycle, owed hands and orbits first, never a person left short. */
    const cashSeatsByHorse = new Map<string, number>();
    for (const tableSeats of byTable.values()) {
      for (const seat of tableSeats) {
        const uid = String(seat.user_id ?? '');
        if (!uid || HorseSessionRotator.isLeaving(seat)) continue;
        cashSeatsByHorse.set(uid, (cashSeatsByHorse.get(uid) ?? 0) + 1);
      }
    }
    let eventLeaves = 0;
    /* Seats the roster/policy/duty pass already sent home this cycle: no
       later pass of the same cycle asks them again. */
    const rosterLeft = new Set<string>();
    const cashPlanPrimaryTables = horseCashPlanPrimaryTables(
      [...byTable.values()].map((tableSeats) => tableSeats[0]?.tables ?? {})
    );
    /* A person playing anywhere in a Lightning game keeps its horses seated.
       byTable holds every open cash seat, so each game's answer is whole. */
    const lightningHumanGames = lightningGamesWithPlayingHumans(
      [...byTable.entries()].map(([id, tableSeats]) => ({
        id,
        cluster_id: (tableSeats[0] as any)?.tables?.cluster_id ?? null,
      })),
      byTable as any,
      horseIds,
      lightningGameIds
    );
    const ploDemand = await readPloLightningDemand(() =>
      supabase.rpc('fn_plo_lightning_post_human_demand')
    );
    const occupiedHumanGames = new Set<string>();
    for (const seats of byTable.values()) {
      const gameId = (seats[0] as any)?.tables?.cluster_id;
      if (typeof gameId === 'string' && seats.some((s) => !horseIds.has(s.user_id)))
        occupiedHumanGames.add(gameId);
    }
    /* A game's second table follows its Main 1 (Dan 2026-11-06). */
    const cashPlanSecondTables = horseCashPlanSecondTables(
      [...byTable.entries()].map(([id, tableSeats]) => ({
        ...((tableSeats[0] as any)?.tables ?? {}),
        id,
      })),
      cashPlanPrimaryTables,
      (primary) =>
        horseUnionCashTableAllowed(
          primary,
          playingHumansAtCashTable(byTable.get(String(primary.id)) ?? [], horseIds),
          Date.now(),
          cashPlanPrimaryTables,
          lightningGameIds,
          lightningHumanGames
        ),
      Date.now(),
      lightningGameIds
    );
    /* A table the cluster tick breaks is not walked out of (owner
       2026-11-07): its horses are moved by the break, in order, like people.
       See HorseUnionCashPlan.horseCashPlanTablesAwaitingBreak. */
    const cashPlanAwaitingBreak = horseCashPlanTablesAwaitingBreak(
      [...byTable.entries()].map(([id, tableSeats]) => ({
        ...((tableSeats[0] as any)?.tables ?? {}),
        id,
      })),
      cashPlanPrimaryTables,
      (primary) =>
        horseUnionCashTableAllowed(
          primary,
          playingHumansAtCashTable(byTable.get(String(primary.id)) ?? [], horseIds),
          Date.now(),
          cashPlanPrimaryTables,
          lightningGameIds,
          lightningHumanGames
        ),
      lightningGameIds
    );
    /* THE WORK SCHEDULE AND THE DAY OFF (owner 2026-11-12, HorseWorkSchedule).
       A horse whose shift is over, whose rest day it is or whose daily cap is
       played out goes home. Read once per cycle; an unreadable tag book fails
       open on the rest day and the cap only (the work hours come from the id). */
    const dutyBook = controllerEnabled() ? await tagBook.load().catch(() => null) : null;
    const dutyNowMs = Date.now();
    const dutyWeekday = chicagoNow().weekday;
    const dutyToday = chicagoCounterDay(dutyNowMs);
    let offDutyLeaves = 0;
    /** Tables that had a shift-change exit this cycle (one change at a time). */
    const offDutyExitTables = new Set<string>();
    {
      const seatedNow = new Set<string>();
      for (const [tid, ts] of byTable) for (const x of ts) seatedNow.add(`${tid}:${x.user_id}`);
      for (const key of this.offDutyPersonHoldSince.keys())
        if (!seatedNow.has(key)) this.offDutyPersonHoldSince.delete(key);
    }
    for (const [tableId, tableSeats] of byTable) {
      if (!this.lifecycleIsCurrent(generation)) return;
      const t = (tableSeats[0] as any)?.tables;
      const engine = this.getEngine(tableId);
      if (!engine) continue;
      const offGame = horsesLeaveSwitchedOffGame(
        t?.cluster_id ?? null,
        tableSeats.map((x) => String(x.user_id ?? '')),
        horseIds,
        disabledGameIds
      );
      const outsideCashPlan =
        lightningGameIds !== null &&
        !cashPlanAwaitingBreak.has(tableId) &&
        !horseUnionCashTableAllowed(
          t ?? {},
          playingHumansAtCashTable(tableSeats, horseIds),
          Date.now(),
          cashPlanPrimaryTables,
          lightningGameIds,
          lightningHumanGames,
          cashPlanSecondTables,
          true
        );
      /* ONE SHIFT CHANGE AT A TIME, AND NEVER A PERSON LEFT SHORT (2026-11-13,
         raised by the Human vs Horse owner on this lane's off-duty exits).
         Horses that share a work window reach the end of it together, so
         without these two rules a whole table could stand up in one cycle -
         the loudest tell a floor has - and a person at it could be left
         playing alone. An off-duty exit is therefore taken at most once per
         table per cycle, and is deferred while a person is playing there and
         the table would drop below NIGHT_MIN_PLAYERS (the same floor the
         seeder rescues to): the seeder brings an on-duty horse, then the
         off-duty one goes home on a later cycle. Roster and policy exits keep
         their immediate door. */
      const playingHumansHere = playingHumansAtCashTable(tableSeats, horseIds);
      let seatedHere = tableSeats.filter((x) => !HorseSessionRotator.isLeaving(x)).length;
      let offDutyLeftHere = 0;
      for (const seat of tableSeats) {
        const uid = String(seat.user_id ?? '');
        if (!uid || !horseIds.has(uid)) continue;
        if (HorseSessionRotator.isLeaving(seat) || this.isLeaveHeld(tableId, uid)) continue;
        /* Club cash selection cannot evict a Diamond cash horse. Disabled
           profiles still leave either arena through the normal safe exit. */
        const exempt = rosterExemptClub((seat as { club_id?: unknown }).club_id);
        const benched = benchedIds.has(uid) || (!exempt && cashRosterAllows(uid, t) === false);
        const offPlo = !exempt && ploRosterAllows(uid, t?.game_variant, t?.big_blind) === false;
        const restrictedCashGame = !horseCashGameAllowed(t ?? {}, Date.now());
        const dutyReason =
          t?.tournament_id == null
            ? offDutyReason(uid, dutyBook?.states.get(uid), dutyNowMs, dutyWeekday, dutyToday)
            : null;
        const cashHeld = t?.tournament_id == null ? (cashSeatsByHorse.get(uid) ?? 0) : 0;
        const forEvents =
          cashHeld > HORSE_MAX_CASH_TABLES || (cashHeld > 0 && overlayCalled(uid, dutyNowMs));
        const offDuty = dutyReason !== null || forEvents;
        // Back on duty (or never off it): any earlier wait for a person is over.
        if (!offDuty) this.offDutyPersonHoldSince.delete(`${tableId}:${uid}`);
        if (!benched && !offPlo && !offGame && !restrictedCashGame && !outsideCashPlan && !offDuty)
          continue;
        /* Going home at the end of a shift is the ordinary leave: a horse that
           owes hands in profit (HIT AND RUN) or one orbit after a big pot
           plays them first and goes on a later cycle. The roster and policy
           exits above keep their immediate door. */
        const onlyOffDuty =
          offDuty && !benched && !offPlo && !offGame && !restrictedCashGame && !outsideCashPlan;
        const holdKey = `${tableId}:${uid}`;
        if (!onlyOffDuty) this.offDutyPersonHoldSince.delete(holdKey);
        if (
          onlyOffDuty &&
          offDutyPersonShort({ playingHumansHere, seatedHere, personFloor: NIGHT_MIN_PLAYERS }) &&
          !this.offDutyPersonHoldSince.has(holdKey)
        )
          this.offDutyPersonHoldSince.set(holdKey, dutyNowMs);
        if (
          onlyOffDuty &&
          !offDutyExitNow({
            offDutyLeftHereThisCycle: offDutyLeftHere,
            playingHumansHere,
            seatedHere,
            personFloor: NIGHT_MIN_PLAYERS,
            owesHandsOrOrbit:
              this.owesHands(tableId, uid, engine) || this.owesBigPotOrbit(uid, engine),
            personHoldMs: dutyNowMs - (this.offDutyPersonHoldSince.get(holdKey) ?? dutyNowMs),
          })
        ) {
          recordOffDutyDeferred();
          continue;
        }
        try {
          const result = await engine.leaveTable(uid);
          if (!this.lifecycleIsCurrent(generation)) return;
          this.noteLeaveResult(tableId, uid, result);
          if (result.success) {
            rosterLeaves++;
            if (dutyReason !== null) {
              offDutyLeaves++;
              recordOffDutyLeave(dutyReason);
            }
            if (forEvents) {
              eventLeaves++;
              cashSeatsByHorse.set(uid, Math.max(0, cashHeld - 1));
              overlayCallAnswered(uid);
            }
            if (onlyOffDuty) {
              offDutyLeftHere++;
              offDutyExitTables.add(tableId);
            }
            this.offDutyPersonHoldSince.delete(holdKey);
            seatedHere--;
            rosterLeft.add(`${tableId}:${uid}`);
            this.breaks.delete(HorseSessionRotator.breakKey(tableId, uid));
          }
        } catch (err) {
          reportError(err, 'HorseSessionRotator.rosterLeave');
        }
      }
    }
    if (eventLeaves > 0) {
      console.log(
        `[SessionRotator] ${eventLeaves} horse(s) left a cash seat - above two cash tables, or called to a guaranteed event that is short`
      );
    }
    if (offDutyLeaves > 0) {
      console.log(
        `[SessionRotator] ${offDutyLeaves} horse(s) going home - shift over, rest day or daily cap played out`
      );
    }
    if (rosterLeaves > 0) {
      console.log(
        `[SessionRotator] ${rosterLeaves} horse(s) leaving cash seats - off the cash roster, off the PLO roster, at a switched-off game or outside the owner cash policy/schedule`
      );
    }

    /* Who this cycle has already committed to moving or resting. A horse in
       here is "about to leave" for the seat-change pass below, and a player
       halfway out of the door does not ask the floor to reseat them. */
    const departedThisCycle = new Set<string>();

    /* AN EXTRA TABLE YIELDS TO AN OWED MAIN (2026-11-24). The fleet names at
       most one Horse-only extra table (HorseVarietyFirst.varietyDrainTable)
       while a game with no table is owed a start the cap cannot fit. It seats
       nobody there; here its Horses go home through the same
       ordinary door as the end of a shift: engine.leaveTable (cashed out at
       the end of the hand), never while a stay clock or owed hands in profit
       hold the seat, never the hand after a big pot. Never a Horse still holding
       cards in the hand being played (2026-11-25): the drain takes one that
       has folded or is between hands, so no hand is given up to free a slot. A person at the table
       stops it at once: this pass walks nobody out from beside a person. A
       table the cluster tick is already breaking is not walked out of (owner
       2026-11-07, HorseUnionCashPlan.horseCashPlanTablesAwaitingBreak): the
       break moves its Horses, in order, like people.

       EVERY HORSE THAT CAN GO, GOES IN THE SAME CYCLE (2026-11-25). A leave is
       cashed out by the leave_pending sweep in prepareNextHand, on the path to
       the next deal, so every departure lengthens the gap before the next hand
       (production, cash fold hands: p95 6.8 s with a departure, 4.8 s without).
       One Horse per cycle made a released table pay that five or six times in
       a row, and the Backup's hand-gap judge refused a build whose five slowest
       hands were all on the released feeder (Backup 45753629342, 692e3a49).
       Standing up every Horse not in the hand at once puts their leaves in one
       sweep; the ones in the hand follow next cycle, the table is then empty
       and deals no further hand, so a released table costs at most one or two
       slow gaps and empties in about three minutes instead of nine to fifteen. */
    for (const drainTableId of varietyDrainingTables(Date.now())) {
      const drainSeats = byTable.get(drainTableId) ?? [];
      const engine = this.getEngine(drainTableId);
      const horsesOnly =
        drainSeats.length > 0 &&
        (drainSeats[0] as any)?.tables?.lifecycle !== 'breaking' &&
        drainSeats.every((x) => horseIds.has(String(x.user_id ?? '')));
      const goers =
        horsesOnly && engine
          ? drainSeats.filter((x) => {
              const uid = String(x.user_id ?? '');
              return (
                !HorseSessionRotator.isLeaving(x) &&
                !rosterLeft.has(`${drainTableId}:${uid}`) &&
                !this.isLeaveHeld(drainTableId, uid) &&
                !this.owesHands(drainTableId, uid, engine) &&
                !this.owesBigPotOrbit(uid, engine) &&
                engine.liveInHand?.(uid) !== true
              );
            })
          : [];
      for (const goer of goers) {
        if (!engine) break;
        const uid = String(goer.user_id);
        try {
          const result = await engine.leaveTable(uid);
          if (!this.lifecycleIsCurrent(generation)) return;
          this.noteLeaveResult(drainTableId, uid, result);
          if (result.success) {
            departedThisCycle.add(`${drainTableId}:${uid}`);
            this.breaks.delete(HorseSessionRotator.breakKey(drainTableId, uid));
            console.log(
              `[SessionRotator] horse=${uid.slice(0, 8)} leaving table=${drainTableId.slice(0, 8)} ` +
                `- an extra table yields to a game with none (${drainSeats.length} seated)`
            );
          }
        } catch (err) {
          reportError(err, 'HorseSessionRotator.varietyDrainLeave');
        }
      }
      /* THE LAST HORSE AT A RELEASED TABLE IS ALONE (2026-11-26). Measured on
         the 4 PM CST seal: the released PLO6 Classic Feeder held its slot for
         26 minutes with one Horse seated alone. It was ahead and owed eight
         hands in profit, so the sweep above passed it over, and alone it
         could never be dealt a hand to play them; only the lone-table rule
         (ten minutes without a hand) stood it up. A released table takes no
         new player, so nobody is coming: the last Horse there leaves through
         the lone-table door now, confirming its count (alone, there is nobody
         to have hit and run from; the engine still ends the hold only if
         nobody else is left). Never a Horse holding cards, never one inside a
         stay clock the door named. */
      if (horsesOnly && engine && this.lifecycleIsCurrent(generation)) {
        const staying = drainSeats.filter((x) => {
          const uid = String(x.user_id ?? '');
          return (
            !HorseSessionRotator.isLeaving(x) &&
            !rosterLeft.has(`${drainTableId}:${uid}`) &&
            !departedThisCycle.has(`${drainTableId}:${uid}`)
          );
        });
        const last = staying.length === 1 ? String(staying[0].user_id ?? '') : '';
        if (
          last &&
          engine.liveInHand?.(last) !== true &&
          !this.isLeaveHeld(drainTableId, last, Date.now(), false)
        ) {
          try {
            const result = await engine.leaveTable(
              last,
              ...this.confirmIfOwed(drainTableId, last, engine)
            );
            if (!this.lifecycleIsCurrent(generation)) return;
            this.noteLeaveResult(drainTableId, last, result);
            if (result.success) {
              departedThisCycle.add(`${drainTableId}:${last}`);
              this.breaks.delete(HorseSessionRotator.breakKey(drainTableId, last));
              console.log(
                `[SessionRotator] horse=${last.slice(0, 8)} leaving table=${drainTableId.slice(0, 8)} ` +
                  `- the last Horse at a released table (alone, its count confirmed)`
              );
            }
          } catch (err) {
            reportError(err, 'HorseSessionRotator.varietyDrainLastLeave');
          }
        }
      }
    }

    /**
     * ═══════════════════════════════════════════════════════════════════════
     *  A LONE HORSE LEAVES A DEAD TABLE (NO LONE HORSE, 2026-09-05)
     * ═══════════════════════════════════════════════════════════════════════
     *
     * Measured 15:22 CDT: 47 of 140 live cluster tables held exactly one
     * horse, seated 253 minutes on average, 39 of them with no hand in thirty
     * minutes. The population floor in the loop below (`length < 4 ->
     * continue`) skipped every one of them, because it protects a game from
     * being thinned - and a table at one is not a game. A person alone at a
     * table nobody has joined for ten minutes racks up; so does the horse,
     * through the same door (engine.leaveTable, hand-boundary safe), and the
     * game goes dormant with its Main 1 open at 0, which is the designed
     * state. Outside the realism cap for the same reason the retirement drain
     * is: this is not a healthy floor thinning itself.
     */
    this.lastLoneStands = await this.standLoneHorses(
      byTable,
      horseIds,
      departedThisCycle,
      generation
    ).catch((err) => {
      reportError(err, 'HorseSessionRotator.loneStands');
      return 0;
    });
    if (!this.lifecycleIsCurrent(generation)) return;
    if (this.lastLoneStands > 0) {
      console.log(
        `[SessionRotator] loneStands=${this.lastLoneStands} - horse(s) alone at a cluster table ` +
          `for ${LONE_TABLE_MINUTES}+ min with no hand dealt left it (no lone horse)`
      );
    }

    /**
     * ═══════════════════════════════════════════════════════════════════════
     *  A HORSE LEAVES CASH FOR ITS TOURNAMENT (2026-09-06)
     * ═══════════════════════════════════════════════════════════════════════
     *
     * A booking counts as one of the four games only inside the hour before
     * it starts (migration 20260906144448, HorseGameLoad.ts). A horse can
     * therefore hold four cash seats with a tournament two hours out, and
     * its paid tournament entry is honored at the start. A person with a
     * tournament in an hour finishes the session they have been in longest
     * and gets up in good time; this is the horse doing the same. Outside
     * the realism cap for the same reason the lone stand is: a commitment,
     * not the floor thinning itself. See HorseTournamentCommitment.ts.
     */
    this.lastTournamentLeaves = await this.leaveCashForTournaments(
      seats,
      byTable,
      horseIds,
      departedThisCycle,
      generation
    ).catch((err) => {
      reportError(err, 'HorseSessionRotator.tournamentLeaves');
      return 0;
    });
    if (!this.lifecycleIsCurrent(generation)) return;
    if (this.lastTournamentLeaves > 0) {
      console.log(
        `[SessionRotator] tournamentLeaves=${this.lastTournamentLeaves} - horse(s) left a cash ` +
          `seat for a tournament starting within the hour (four games, counting the booking)`
      );
    }

    /**
     * ═══════════════════════════════════════════════════════════════════════
     *  TOP-UPS, AT EVERY CASH TABLE (moved out of the departure loop 2026-09-09)
     * ═══════════════════════════════════════════════════════════════════════
     *
     * V8 TOP-UPS: humans reload when short - so do (some) horses. Only the
     * between-hands-safe engine path; wallet-empty horses silently skip,
     * which is itself a human pattern (the broke guy plays the short stack).
     * Never while on a break, never into a seat that is leaving.
     *
     * This lived inside the departure loop below, behind its population
     * floor (`length < 4 -> continue`) and its four-departure cap (`break`),
     * so a short-stacked horse at a three-handed table never reloaded and
     * the fifth table in id order never reloaded on a busy cycle. A reload
     * is not a departure and threatens no game; it runs for every table.
     */
    for (const [tableId, tableSeats] of byTable) {
      if (!this.lifecycleIsCurrent(generation)) return;
      const t = (tableSeats[0] as any)?.tables;
      // No top-ups into a table that is closing.
      if (isRetiringTable(t)) continue;
      const engine = this.getEngine(tableId);
      if (!engine?.addChips) continue;
      const bb = Number(t?.big_blind) || 2;
      // THE TABLE'S OWN LIMITS (2026-09-09). `bb * 100` was the buy-in here
      // whatever the table said: a 0.50 game with a 200 minimum priced its
      // reload, its swing and its session verdict off 50.
      const tableMin = Number(t?.min_buy_in) > 0 ? Number(t.min_buy_in) : bb * 40;
      /* A limit table with no configured maximum tops up to its own buy-in
         unit, not to a no-limit 200 big blinds (owner 2026-11-29). The unit
         is that table's configured minimum, so the reference below, which is
         clamped between the two, is the unit as well. */
      const tableMax = horseCashMaximum(
        t,
        Number(t?.max_buy_in) > 0 ? Number(t.max_buy_in) : bb * 200
      );
      const buyIn = referenceBuyIn(bb, tableMin, tableMax);
      for (const seat of tableSeats) {
        if (!this.lifecycleIsCurrent(generation)) return;
        if (!horseIds.has(seat.user_id)) continue;
        if (HorseSessionRotator.isLeaving(seat) || seat.is_sitting_out === true) continue;
        if (this.breaks.has(HorseSessionRotator.breakKey(tableId, seat.user_id))) continue;
        // A seat on Auto Top Up (the PLO5 30%, HorseTopUpStyle) is refilled by
        // the engine between hands; like a person on Auto Top Up, it does not
        // also press Add Chips. Every other seat adds on here as before.
        if ((seat as { auto_rebuy?: boolean }).auto_rebuy === true) continue;
        const minutes = (Date.now() - new Date(seat.joined_at).getTime()) / 60000;
        const stackNow = Number(seat.stack) || 0;
        const variantStr = String(t?.game_variant ?? '').toLowerCase();
        const isNlhCash = variantStr === 'nlh' || variantStr === 'holdem' || variantStr === '';
        const isPloCash =
          variantStr === 'plo4' ||
          variantStr === 'plo5' ||
          variantStr === 'plo6' ||
          variantStr === 'plo8';
        const personaArch = isNlhCash
          ? holdemPersonaFor(seat.user_id).archetype
          : isPloCash
            ? ploPersonaFor(seat.user_id).archetype
            : null;
        const activeDeepStyle =
          personaArch === 'lag_shark' ||
          personaArch === 'tag_crusher' ||
          personaArch === 'tricky_trap';
        const seatKey = `${tableId}:${seat.user_id}`;
        const isDiamondTable =
          t?.arena?.asset === 'diamonds' || t?.is_diamond === true || diamondSeatKeys.has(seatKey);
        const stakeDollarBb = isDiamondTable ? bb / 100 : bb;
        const effectiveTopUpFrac =
          (isNlhCash || isPloCash) && stakeDollarBb >= 5 && activeDeepStyle
            ? 0.8
            : TOPUP_STACK_FRAC;
        if (
          minutes >= TOPUP_MIN_MINUTES &&
          stackNow > 0 &&
          stackNow < buyIn * effectiveTopUpFrac &&
          Math.random() < TOPUP_PROB
        ) {
          // Owner October 26: Add Chips targets the table maximum.
          const target = tableMax;
          let amount = Math.round((target - stackNow) * 100) / 100;

          /**
           * A RELOAD IS A FRESH COMMITMENT TO A TABLE THAT IS ALREADY LOSING
           * (Dan 2026-08-31). This was the one path with no bankroll opinion
           * at all: every 90s cycle, any horse under 45% of a buy-in reloaded
           * to a full one, wallet-funded, forever. That is precisely "risking
           * more of their stack than they should", and it is how a bankroll
           * dies one top-up at a time.
           *
           * topUpAllowance holds it to a stricter test than the original
           * seat: the roll must still cover the stake AFTER paying, total
           * exposure to this table cannot walk past the single-buy-in share
           * one reload at a time, and a horse already down its stop-loss does
           * not reload at all — it leaves, through the hazard below.
           */
          const roll = rolls.get(`${(seat as { club_id?: string }).club_id ?? ''}:${seat.user_id}`);
          const seatInvested = bankrollLedgerKnown
            ? isDiamondTable
              ? investedBySeat.get(seatKey)
              : (investedBySeat.get(seatKey) ?? Math.max(stackNow, tableMin))
            : undefined;
          const desiredTopUp = amount;
          /* AN UNREAD ROLL OR UNREAD SESSION LEDGER REFUSES THE RELOAD
             (2026-10-06, hardened 2026-11-10). Both `roll` and `investedThisTable`
             fail closed: an incomplete `chip_ledger` page, an unread must-move
             session baseline, or an unread Diamond custody movement never defaults
             `investedThisTable` to 0 (which would bypass `stopLossBuyIns` and
             cumulative exposure caps). */
          if (roll === undefined) amount = 0;
          if (!bankrollLedgerKnown || seatInvested === undefined || seatInvested <= 0) amount = 0;
          if (
            roll !== undefined &&
            bankrollLedgerKnown &&
            seatInvested !== undefined &&
            seatInvested > 0
          ) {
            amount = topUpAllowance({
              bankroll: roll,
              investedThisTable: seatInvested,
              desired: amount,
              refBuyIn: buyIn,
              minBuyIn: tableMin,
              maxBuyIn: tableMax,
              policy: bankrollPolicyFor(seat.user_id),
            });
            amount = Math.min(desiredTopUp, amount);
            if (isDiamondTable) amount = Math.floor(amount);
          }
          const partialHighStakeAllowed =
            (isNlhCash || isPloCash) &&
            stakeDollarBb >= 5 &&
            activeDeepStyle &&
            amount >= buyIn * 0.5;
          if (!partialHighStakeAllowed) {
            if (amount < desiredTopUp) amount = 0;
          }
          if (amount >= bb) {
            try {
              await engine.addChips(seat.user_id, amount);
            } catch (err) {
              reportError(err, 'HorseSessionRotator.topUp');
            }
            if (!this.lifecycleIsCurrent(generation)) return;
          } else if (desiredTopUp >= bb) {
            /**
             * The reload the old code would have paid, and the policy did
             * not. Counted rather than merely not-done: this is the one
             * bankroll decision that shows up as an ABSENCE - a short stack
             * that stays short - so without a counter it is indistinguishable
             * from the top-up path being broken.
             */
            bankrollEvent('topup_refused');
          }
        }
      }
    }

    let departures = 0;
    // Earlier lone-table and tournament passes already own these departures.
    let ploDepartureThisCycle = [...byTable.values()].some(
      (tableSeats) =>
        (tableSeats[0] as any)?.tables?.cluster_id === PLO_LIGHTNING_GAME &&
        tableSeats.some((seat) => departedThisCycle.has(`${seat.table_id}:${seat.user_id}`))
    );
    let breakTaken = false;
    for (const [tableId, tableSeats] of byTable) {
      if (!this.lifecycleIsCurrent(generation)) return;
      if (departures >= GLOBAL_DEPARTURES_PER_CYCLE) break;
      // A retiring table was handled above; nothing discretionary happens on
      // it - no breaks.
      if (isRetiringTable((tableSeats[0] as any)?.tables)) continue;
      // V8: tables with a HUMAN present are protected harder - never thin a
      // human's game below 5, and horse-only tables absorb most rotation.
      const humanPresent = tableSeats.some((x) => !horseIds.has(x.user_id));

      /* ── A HORSE GETS UP FOR A PERSON, AND FOR NOTHING ELSE ──────────────
         Dan 2026-09-02: "HORSES CAN FILL ALL SEATS, AND ONLY 'GET UP' WHEN A
         REAL HUMAN IS ON THE WAITING LIST FOR 75% OF ALL GAMES."

         `releaseWanted` is how many seats this table owes to people standing
         in its queue right now. When it is above zero the departure is
         CERTAIN, one per cycle, exactly like the held-empty drain this
         replaced - somebody is waiting, so somebody stands up, and the 4-seat
         floor below does not apply because making room is the point.

         OWED, NOT QUEUED (2026-09-09). This was the raw queue length, and the
         queue counts a `notified` row - a person the platform has ALREADY
         offered a chair, held for them for sixty seconds by
         fn_offer_open_seat. So one person joining the list stood a horse up
         at once, and then a second one ninety seconds later while their
         offer was live, and a third if a chair was open and the offer
         had lapsed: two or three empty chairs for one player, on a floor
         whose rule is "exactly as many seats open as there are humans
         waiting" (HorseBehavior.occupancyTargetFor). The chairs the table
         already has open - a held offer sits inside them - come off the
         count first; the Stable Hand executor's own yield, which also
         answers this queue, frees a chair this then sees. The seat change
         pass below still reads the raw queue: a person in line is a reason
         not to move anybody.

         On a FULL table with nobody waiting, the discretionary departures are
         skipped entirely further down: no table-hopping, no session-end
         hazard. That is the other half of Dan's sentence, and without it the
         floor drains itself back out of the seats this fills. The bankroll
         departures - book a win, stop a loss - are NOT skipped: those are
         money decisions, and a horse that plays past its stop-loss is a bug in
         a different law. */
      const tableRow = (tableSeats[0] as any)?.tables;
      const maxPlayers = Number(tableRow?.max_players) || tableSeats.length;
      const openSeats = Math.max(0, maxPlayers - tableSeats.length);
      const releaseWanted = Math.max(0, (humansWaiting.get(tableId) ?? 0) - openSeats);
      /* A table that just had a shift change is not thinned again this cycle
         by a DISCRETIONARY departure (a table change or a session ending). A
         person waiting for a seat, and the stop-loss money decision, still
         run as before. */
      const shiftChangedHere = releaseWanted === 0 && offDutyExitTables.has(tableId);
      const fill = cashTableFill(tableId);
      /* A horse-seeded Lightning game is never wound down because its last
         person left (Dan 2026-11-13: the 1/2 players are split across every
         game, Lightning included). Winding it down would stand horses up
         that the fleet seats again on the next cycle. */
      const windingDown =
        !LIGHTNING_HORSE_SEEDED.has(String(tableRow?.cluster_id ?? '')) &&
        ploWindDownFor(tableRow?.cluster_id, ploDemand, occupiedHumanGames);
      if (windingDown && ploDepartureThisCycle) continue;
      // The owner's 80% branch keeps ordinary session departures below three.
      if (!windingDown && releaseWanted === 0 && tableSeats.length < (humanPresent ? 5 : 4))
        continue;

      const engine = this.getEngine(tableId);
      if (!engine) continue; // no live engine - not our business

      const bb = Number(tableRow?.big_blind) || 2;
      const tableMin = Number(tableRow?.min_buy_in) > 0 ? Number(tableRow.min_buy_in) : bb * 40;
      const tableMax = horseCashMaximum(
        tableRow,
        Number(tableRow?.max_buy_in) > 0 ? Number(tableRow.max_buy_in) : bb * 200
      );
      const buyIn = referenceBuyIn(bb, tableMin, tableMax);

      /* Who may be asked to leave this table at all: a horse, not already on
         its way out, not inside a stay clock the door has named. For a
         release the order is the executor's (StableHand.pickYieldVictims):
         a horse already sitting out first, then the shortest session - the
         newest arrival is the least conspicuous player to get up. Otherwise
         seat order, as before. */
      const askable = tableSeats.filter(
        (x) =>
          horseIds.has(x.user_id) &&
          !rosterLeft.has(`${tableId}:${x.user_id}`) &&
          !HorseSessionRotator.isLeaving(x) &&
          !this.isLeaveHeld(tableId, x.user_id)
      );
      const order =
        releaseWanted > 0
          ? [...askable].sort((a, b) => {
              const sa = a.is_sitting_out === true ? 0 : 1;
              const sb = b.is_sitting_out === true ? 0 : 1;
              if (sa !== sb) return sa - sb;
              return new Date(b.joined_at).getTime() - new Date(a.joined_at).getTime();
            })
          : askable;

      // One candidate per table per cycle, chosen by highest leave pressure.
      let best: { seat: (typeof tableSeats)[number]; p: number } | null = null;
      for (const seat of order) {
        // Somebody is waiting: certain departure, one per cycle, no hazard
        // math. The seat this frees is offered to the head of the queue by
        // fn_offer_open_seat, exactly as it would be for any other departure.
        if (releaseWanted > 0) {
          best = { seat, p: Number.POSITIVE_INFINITY };
          break;
        }
        const minutes = (Date.now() - new Date(seat.joined_at).getTime()) / 60000;
        const stackNow = Number(seat.stack) || 0;

        // ── V14 TABLE CHANGE (Dan 2026-08-23) ──────────────────────────
        // "HORSES SHOULD BE RANDOMLY LEAVING GAMES, AND GOING TO OTHERS."
        //
        // The hazard below models a SESSION ENDING — the horse is done for
        // now. That is only half of what a floor looks like. The other half
        // is a player who is still playing but does not want THIS game: the
        // table went quiet, or they just fancy a change, so they pick up and
        // sit somewhere else. Without it the only movement on the floor is
        // arrivals and quitters, and the same faces sit at the same table
        // until they log off.
        //
        // A table change leaves through the same leaveTable() path as any
        // other departure, so it is hand-boundary safe and cashes out
        // properly; the fleet manager then seats them somewhere else on its
        // next cycle, which is exactly the "and going to others" half.
        // Short-handed games shed players fastest, which is how a dying
        // table actually dies.
        /* A FULL TABLE DOES NOT SHED PLAYERS (Dan 2026-09-02). Both of the
           discretionary departures below - fancying a change of game, and the
           session simply ending - are skipped on the 75% of tables that are
           meant to sit full when nobody is queued for a seat. They still run
           on the sparse quarter, which is where the floor's visible churn now
           lives, and they still run the moment somebody is waiting (that path
           is certain and returns above). */
        const holdsFull = !windingDown && fill === 'full' && releaseWanted === 0;

        if (
          !holdsFull &&
          !shiftChangedHere &&
          minutes >= MIN_SESSION_MINUTES / 2 &&
          wantsTableChange(seat.user_id, tableId, tableSeats.length, minutes)
        ) {
          best = { seat, p: Number.POSITIVE_INFINITY };
          break;
        }

        if (minutes < MIN_SESSION_MINUTES) continue;

        // Base hazard: exponential session with ~MEAN_SESSION_MINUTES mean,
        // expressed per 90s cycle.
        let p = CYCLE_MS / 60000 / MEAN_SESSION_MINUTES;
        const stack = stackNow;

        /**
         * BOOK THE WIN, STOP THE LOSS (Dan 2026-08-31).
         *
         * The swing curve below reads `stack / buyIn` - an ASSUMED buy-in. A
         * horse that sat down short and doubled its money does not
         * register as a winner, and one that bought in deep and is stuck
         * looks perfectly healthy. Session P&L is the honest measure:
         * everything this seat has cost, against what is in front of it now.
         *
         * When the ledger gives us that figure, the policy decides and the
         * departure is CERTAIN rather than probabilistic — booking a win is
         * a decision a player makes, not a coin they flip. Without the
         * figure we fall through to the original swing heuristic unchanged.
         */
        /* BANK THE WIN (owner 2026-11-10): the winning exit belongs to the
           engine alone (HorseBankTheWin: 4-6x the starting stack, one orbit
           after a big pot, before the next big blind). This verdict books
           only the stop loss now; an immediate rack-up here is exactly the
           "leaves the hand after a big pot" the owner ruled out. */
        const invested = investedBySeat.get(`${tableId}:${seat.user_id}`);
        if (invested !== undefined && invested > 0) {
          const verdict = sessionVerdict(stack - invested, buyIn, bankrollPolicyFor(seat.user_id));
          if (verdict === 'stop_loss') {
            bankrollEvent('session_stop_loss');
            best = { seat, p: Number.POSITIVE_INFINITY };
            break;
          }
        }

        const swing = stack / buyIn;
        if (swing >= 2)
          p *= 2.2; // doubled up — racking up is human
        else if (swing <= 0.35) p *= 1.8; // felted-ish — calling it a night
        if (minutes > 150) p *= 1.6; // long sessions wind down
        // V8: outside the horse's daily activity window, sessions end sooner.
        // REGULARS (2026-11-07): inside its weekly pattern a regular settles
        // in (0.7); past it, inside the old window, it winds down (1.3);
        // outside both, the 1.6 it always was. The departure is still this
        // loop's ordinary leave below: owesHands and the engine's leave door
        // (HIT AND RUN) decide whether a horse in profit may go.
        p *= regularSessionEndFactor(seat.user_id, Date.now());
        // V8: rotation prefers horse-only tables — humans keep a stable game.
        if (humanPresent) p *= 0.5;

        /* The session-end half of the 2026-09-02 hold. Zeroing the hazard
           rather than skipping the seat keeps the loop's shape - the seat is
           still the break candidate below, so a full table can still send
           somebody for a five-minute break; it just does not send them
           home. */
        if (holdsFull || shiftChangedHere) p = 0;

        if (!best || p > best.p) best = { seat, p };
      }

      if (
        best &&
        Math.random() < best.p &&
        !this.owesHands(tableId, best.seat.user_id, engine) &&
        !this.owesBigPotOrbit(best.seat.user_id, engine)
      ) {
        try {
          const result = await engine.leaveTable(best.seat.user_id);
          if (!this.lifecycleIsCurrent(generation)) return;
          this.noteLeaveResult(tableId, best.seat.user_id, result);
          if (result.success) {
            departures++;
            if (windingDown) ploDepartureThisCycle = true;
            departedThisCycle.add(`${tableId}:${best.seat.user_id}`);
            // Only THIS table's break record — a break at another table is
            // still live and must still sit back in over there.
            this.breaks.delete(HorseSessionRotator.breakKey(tableId, best.seat.user_id));
            console.log(
              `[SessionRotator] horse=${best.seat.user_id.slice(0, 8)} leaving table=${tableId.slice(0, 8)} ` +
                `after session (stack=${best.seat.stack})`
            );
          }
        } catch (err) {
          reportError(err, 'HorseSessionRotator.leave');
        }
      } else if (engine.sitOut && best) {
        /* STEPPING AWAY (HorseSitOutChoice, 2026-11-07): a hand or two, or a
           few minutes, through the engine's own sit-out (deferred to the hand
           end, the person's missed-blind rules on return). At most one horse
           anywhere per cycle and two at once, only at well-populated tables,
           and NEVER a seat still owing hands in profit: a sit-out the clock
           ends is a cash-out, and that would be a hit-and-run leave. */
        const seat = best.seat;
        const plan = horseSitOutPlan({
          horseId: seat.user_id,
          tableId,
          moment: Math.floor(Date.now() / CYCLE_MS),
          draw: Math.random,
          seatsAtTable: tableSeats.length,
          humanPresent,
          handsOwed:
            this.handsOwed(tableId, seat.user_id, engine) +
            (this.owesBigPotOrbit(seat.user_id, engine) ? 1 : 0),
          sittingOut: seat.is_sitting_out === true,
          leaving: HorseSessionRotator.isLeaving(seat),
          onBreakHere: this.breaks.has(HorseSessionRotator.breakKey(tableId, seat.user_id)),
          breaksOnFloor: this.breaks.size,
          breakTakenThisCycle: breakTaken,
          tablesOnFloor: byTable.size,
        });
        if (plan) {
          try {
            const res = engine.sitOut(seat.user_id, true);
            if (res.success) {
              breakTaken = true;
              departedThisCycle.add(`${tableId}:${seat.user_id}`);
              this.breaks.set(HorseSessionRotator.breakKey(tableId, seat.user_id), {
                tableId,
                userId: seat.user_id,
                sitBackAt: Date.now() + plan.durationMs,
              });
              console.log(
                `[SessionRotator] horse=${seat.user_id.slice(0, 8)} sits out (${plan.kind}) ` +
                  `at table=${tableId.slice(0, 8)}`
              );
            }
          } catch (err) {
            reportError(err, 'HorseSessionRotator.break');
          }
        }
      }
    }

    // THE SEAT CHANGE, last, because it needs to know who is already leaving.
    await this.considerSeatChanges(
      byTable,
      horseIds,
      humansWaiting,
      departedThisCycle,
      generation
    ).catch((err) => reportError(err, 'HorseSessionRotator.seatChange'));
  }

  /**
   * The lone-horse pass. Cheap facts first (one seat, a horse, a cluster
   * table, a live engine, seated long enough, not a fresh opening feeder),
   * then ONE read each for the two facts the seat row does not carry - a move
   * pending INTO the table, and a hand dealt there inside the window - and
   * only for the tables that survived the cheap gates. Both reads fail
   * CLOSED: an unreadable answer stands nobody up, and the pass runs again in
   * ninety seconds. Returns how many horses it stood.
   */
  private async standLoneHorses(
    byTable: Map<string, any[]>,
    horseIds: Set<string>,
    departedThisCycle: Set<string>,
    generation: number
  ): Promise<number> {
    if (!this.lifecycleIsCurrent(generation)) return 0;
    const now = Date.now();
    type LoneTable = { tableId: string; seat: any; t: any; minutesSeated: number };
    const candidates: LoneTable[] = [];
    for (const [tableId, tableSeats] of byTable) {
      const t = tableSeats[0]?.tables;
      if (!t?.cluster_id || tableSeats.length !== 1) continue;
      const seat = tableSeats[0];
      // A PERSON alone at a table is not the fleet's to stand up. (With one
      // seat, humanPresent means the one seat is not a horse.)
      if (!horseIds.has(seat.user_id)) continue;
      // Already leaving, or inside a stay clock the door has named.
      if (
        HorseSessionRotator.isLeaving(seat) ||
        this.isLeaveHeld(tableId, seat.user_id, now, false)
      )
        continue;
      if (!this.getEngine(tableId)) continue;
      const minutesSeated = (now - new Date(seat.joined_at).getTime()) / 60000;
      const pre = loneStandVerdict({
        clusterTable: true,
        seatedCount: tableSeats.length,
        humanPresent: false,
        inboundPending: false,
        lifecycle: t.lifecycle ?? null,
        tableAgeMinutes: (now - new Date(t.created_at ?? 0).getTime()) / 60000,
        minutesSeated,
        minutesSinceLastHand: null,
        minutesSinceHumanLeft: minutesSinceLastPlayingHumanFor(t ?? {}, now),
        humanLeftDwellMinutes: humanDepartureDwellMinutes(tableId),
      });
      if (pre !== 'stand') continue;
      candidates.push({ tableId, seat, t, minutesSeated });
    }
    if (candidates.length === 0) return 0;

    const tableIds = candidates.map((c) => c.tableId);
    /* A PARTNER IS COMING: any must-move or seat change pending into one of
       these tables holds its horse in place. */
    const inboundRead = await selectInChunks<{ to_table_id: string }>(
      tableIds,
      (batch) =>
        supabase
          .from('cash_seat_moves')
          .select('to_table_id')
          .eq('state', 'pending')
          .in('to_table_id', batch),
      'HorseSessionRotator.loneInbound'
    );
    if (!this.lifecycleIsCurrent(generation)) return 0;
    if (!inboundRead.complete) return 0;
    const inbound = new Set(inboundRead.rows.map((r) => r.to_table_id));

    /* A HAND WAS DEALT: the most recent hand at each table inside the window.
       `hand_history.created_at` is written when the hand is dealt, so a table
       with no row in the last LONE_TABLE_MINUTES has dealt nothing in it. */
    const since = new Date(now - LONE_TABLE_MINUTES * 60_000).toISOString();
    const handsRead = await selectInChunks<{ table_id: string; created_at: string }>(
      tableIds,
      (batch) =>
        supabase
          .from('hand_history')
          .select('table_id, created_at')
          .in('table_id', batch)
          .gte('created_at', since),
      'HorseSessionRotator.loneHands'
    );
    if (!this.lifecycleIsCurrent(generation)) return 0;
    if (!handsRead.complete) return 0;
    const lastHandAt = new Map<string, number>();
    for (const h of handsRead.rows) {
      const ts = new Date(h.created_at).getTime();
      if (!Number.isFinite(ts)) continue;
      lastHandAt.set(h.table_id, Math.max(lastHandAt.get(h.table_id) ?? 0, ts));
    }

    let stood = 0;
    for (const c of candidates) {
      if (!this.lifecycleIsCurrent(generation)) return stood;
      const last = lastHandAt.get(c.tableId);
      const verdict = loneStandVerdict({
        clusterTable: true,
        seatedCount: 1,
        humanPresent: false,
        inboundPending: inbound.has(c.tableId),
        lifecycle: c.t.lifecycle ?? null,
        tableAgeMinutes: (now - new Date(c.t.created_at ?? 0).getTime()) / 60000,
        minutesSeated: c.minutesSeated,
        minutesSinceLastHand: last === undefined ? null : (now - last) / 60000,
        minutesSinceHumanLeft: minutesSinceLastPlayingHumanFor(c.t ?? {}, now),
        humanLeftDwellMinutes: humanDepartureDwellMinutes(c.tableId),
      });
      if (verdict !== 'stand') continue;
      const engine = this.getEngine(c.tableId);
      if (!engine) continue;
      const userId = String(c.seat.user_id);
      try {
        // THE SAME DOOR A HUMAN USES. No hand can be in flight at a table of
        // one, so this cashes out immediately; if one somehow is, leaveTable
        // folds and cashes out at the hand boundary like any other leave.
        // HIT AND RUN: alone at the table there is nobody to have hit and run
        // from; a person here confirms and is released at once, and so is a
        // horse.
        const result = await engine.leaveTable(
          userId,
          ...this.confirmIfOwed(c.tableId, userId, engine)
        );
        if (!this.lifecycleIsCurrent(generation)) return stood;
        this.noteLeaveResult(c.tableId, userId, result);
        if (result.success) {
          stood++;
          departedThisCycle.add(`${c.tableId}:${userId}`);
          this.breaks.delete(HorseSessionRotator.breakKey(c.tableId, userId));
          console.log(
            `[SessionRotator] horse=${userId.slice(0, 8)} leaving table=${c.tableId.slice(0, 8)} ` +
              `- alone for ${Math.round(c.minutesSeated)} min with no hand dealt in ` +
              `${LONE_TABLE_MINUTES} (lone stand)`
          );
        }
      } catch (err) {
        reportError(err, 'HorseSessionRotator.loneLeave');
      }
    }
    return stood;
  }

  /**
   * A HORSE LEAVES CASH FOR ITS TOURNAMENT. The decision is
   * `tournamentCommitmentVerdict` (pure, tested); this reads what it needs
   * and acts on it through `engine.leaveTable`, the door a human uses.
   *
   * Two reads, both small and both once per cycle: the bookings for
   * tournaments that start inside the window, and the same for seat-first
   * games with no start time. A read that fails leaves nobody: atomic
   * tournament admission remains authoritative, and the beat says nothing
   * moved.
   */
  private async leaveCashForTournaments(
    allSeats: any[],
    byTable: Map<string, any[]>,
    horseIds: Set<string>,
    departedThisCycle: Set<string>,
    generation: number
  ): Promise<number> {
    if (!this.lifecycleIsCurrent(generation)) return 0;
    const now = Date.now();
    /* Every live seat per horse (cash and tournament), and the tournaments
       the horse already sits in - the SQL's NEVER BOTH exclusion. */
    const liveSeatsTotal = new Map<string, number>();
    const seatedTournaments = new Map<string, Set<string>>();
    for (const s of allSeats) {
      const uid = String(s.user_id ?? '');
      if (!horseIds.has(uid)) continue;
      const t = s.tables;
      if (!t || t.status === 'closed') continue;
      liveSeatsTotal.set(uid, (liveSeatsTotal.get(uid) ?? 0) + 1);
      if (t.tournament_id) {
        if (!seatedTournaments.has(uid)) seatedTournaments.set(uid, new Set());
        seatedTournaments.get(uid)!.add(String(t.tournament_id));
      }
    }
    if (liveSeatsTotal.size === 0) return 0;

    const until = new Date(now + LEAVE_FOR_TOURNAMENT_FROM_MS).toISOString();
    type BookingRow = {
      id: string;
      user_id: string;
      tournament_id: string;
      tournaments:
        | { start_time: string | null; status: string }
        | Array<{ start_time: string | null; status: string }>
        | null;
    };
    /* Paged, keyset on id, never a row ceiling: a read that stops short
       cannot lie about being complete (PagedReadsCannotLieAboutBeingComplete).
       Two reads because PostgREST cannot express `IS NULL OR <=` on an
       embedded column in one filter: timed starts inside the window, and
       seat-first games with no start at all. */
    const bookingRead = (startFilter: 'timed' | 'seat_first') =>
      fetchAllRows<BookingRow>(
        (cursor, want) => {
          let q = supabase
            .from('tournament_players')
            .select('id, user_id, tournament_id, tournaments!inner(start_time, status)')
            .in('status', ['registered', 'playing'])
            .in('tournaments.status', ['ANNOUNCED', 'REGISTERING'])
            .order('id', { ascending: true })
            .limit(want);
          q =
            startFilter === 'timed'
              ? q.lte('tournaments.start_time', until)
              : q.is('tournaments.start_time', null);
          if (cursor) q = q.gt('id', cursor);
          return q;
        },
        {
          label:
            startFilter === 'timed'
              ? 'HorseSessionRotator.tournamentLeavesTimed'
              : 'HorseSessionRotator.tournamentLeavesSeatFirst',
          maxRows: 50_000,
        }
      );
    const timed = await bookingRead('timed');
    if (!this.lifecycleIsCurrent(generation)) return 0;
    const seatFirst = await bookingRead('seat_first');
    if (!this.lifecycleIsCurrent(generation)) return 0;
    /* A short read leaves nobody this cycle rather than guessing who is
       committed; atomic tournament admission remains authoritative. */
    if (!timed.complete || !seatFirst.complete) return 0;
    const bookingsByHorse = new Map<string, ImminentBooking[]>();
    const seen = new Set<string>();
    for (const row of [...timed.rows, ...seatFirst.rows]) {
      const uid = String(row.user_id ?? '');
      if (!liveSeatsTotal.has(uid)) continue;
      const tid = String(row.tournament_id ?? '');
      if (!tid || seen.has(`${uid}|${tid}`)) continue;
      seen.add(`${uid}|${tid}`);
      // A pre-start chair is already part of liveSeatsTotal, but its booking
      // still supplies the start time for finishing an excess cash session.
      // Dropping the whole row loses that timing as soon as a chair is sold.
      const seatAlreadyCounted = seatedTournaments.get(uid)?.has(tid) === true;
      const t = Array.isArray(row.tournaments) ? row.tournaments[0] : row.tournaments;
      const start = t?.start_time ? Date.parse(t.start_time) : NaN;
      if (!bookingsByHorse.has(uid)) bookingsByHorse.set(uid, []);
      bookingsByHorse.get(uid)!.push({
        tournamentId: tid,
        startMs: Number.isFinite(start) ? start : null,
        seatAlreadyCounted,
      });
    }
    if (bookingsByHorse.size === 0) return 0;

    /* The horse's cash seats, with whether a person is at that table. */
    const cashSeatsByHorse = new Map<string, CommittedCashSeat[]>();
    for (const [tableId, tableSeats] of byTable) {
      const humanPresent = tableSeats.some((x) => !horseIds.has(String(x.user_id)));
      for (const x of tableSeats) {
        const uid = String(x.user_id ?? '');
        if (!bookingsByHorse.has(uid)) continue;
        if (departedThisCycle.has(`${tableId}:${uid}`)) continue;
        if (HorseSessionRotator.isLeaving(x) || this.isLeaveHeld(tableId, uid, now, false))
          continue;
        const joined = Date.parse(String(x.joined_at ?? ''));
        if (!cashSeatsByHorse.has(uid)) cashSeatsByHorse.set(uid, []);
        cashSeatsByHorse.get(uid)!.push({
          tableId,
          joinedAtMs: Number.isFinite(joined) ? joined : now,
          humanPresent,
        });
      }
    }

    let left = 0;
    for (const [uid, imminentBookings] of bookingsByHorse) {
      if (!this.lifecycleIsCurrent(generation)) return left;
      const cashSeats = cashSeatsByHorse.get(uid) ?? [];
      if (cashSeats.length === 0) continue;
      const verdict = tournamentCommitmentVerdict({
        cashSeats,
        liveSeatsTotal: liveSeatsTotal.get(uid) ?? cashSeats.length,
        imminentBookings,
        nowMs: now,
        cycleMs: CYCLE_MS,
        random: Math.random(),
      });
      for (const s of verdict.leaveNow) {
        if (!this.lifecycleIsCurrent(generation)) return left;
        if (isMaintenanceFrozen()) return left;
        const engine = this.getEngine(s.tableId);
        if (!engine) continue;
        try {
          // HIT AND RUN: a horse with a booked tournament leaves the way a
          // person would - it confirms, and its cash seat is blinded off for
          // the owed hands while it plays the tournament.
          const result = await engine.leaveTable(
            uid,
            ...this.confirmIfOwed(s.tableId, uid, engine)
          );
          if (!this.lifecycleIsCurrent(generation)) return left;
          this.noteLeaveResult(s.tableId, uid, result);
          if (result.success) {
            left++;
            departedThisCycle.add(`${s.tableId}:${uid}`);
            this.breaks.delete(HorseSessionRotator.breakKey(s.tableId, uid));
            console.log(
              `[SessionRotator] horse=${uid.slice(0, 8)} leaving table=${s.tableId.slice(0, 8)} ` +
                `for a tournament in ${Math.round(verdict.minutesToStart)} min ` +
                `(${verdict.reason}, ${verdict.excess} over four games)`
            );
          }
        } catch (err) {
          reportError(err, 'HorseSessionRotator.tournamentLeave');
        }
      }
    }
    return left;
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════
   *  A HORSE PRESSES THE SEAT CHANGE BUTTON (CLAUDE.md 10.5, 2026-09-05)
   * ═══════════════════════════════════════════════════════════════════════
   *
   * Dan gave every player on a must-move game a Seat Change they may use once
   * per stay. Horses could not use it: `fn_cash_seat_change_request` read
   * `auth.uid()`, and the engine has none. So the feeder tables - which are
   * almost entirely horses - showed a seat-change queue that was permanently
   * empty, which is both a denied feature and a tell.
   *
   * This asks THE SAME RPC the client's button asks
   * (services/supabase/seatChange.ts), naming the horse, so every rule is
   * enforced by the same function for a horse and for a person: the
   * once-per-roster-row budget in `cash_game_roster.seat_change_used_at`,
   * never from Main 1, never to Main 1, not while a move is pending, not on a
   * breaking table, not during the freeze.
   *
   * The pass is deliberately small: it runs after the departures so it can
   * see who is already leaving, it asks at most SEAT_CHANGE_PER_CYCLE horses
   * anywhere on the floor per ninety seconds, and it records every outcome so
   * nothing is asked twice. `seatChangeVerdict` decides who and how often.
   */
  private async considerSeatChanges(
    byTable: Map<string, Array<Record<string, unknown>>>,
    horseIds: Set<string>,
    humansWaiting: Map<string, number>,
    departedThisCycle: Set<string>,
    generation: number
  ): Promise<void> {
    // THE FREEZE (Dan 2026-09-01): no seat changes across the maintenance
    // break. The door refuses anyway (PLATFORM_FROZEN); asking would just
    // spend a refusal out of the retry budget for a stop we scheduled.
    if (isMaintenanceFrozen() || !this.lifecycleIsCurrent(generation)) return;

    const now = Date.now();
    /* Only tables that belong to a must-move game. Everything else has no
       seat change to ask for, which `seatChangeVerdict` also says. */
    const clusterIds = new Set<string>();
    /* Every (game, horse) pair that holds a seat right now: the memo below
       is pruned against it, so a stay that has ended frees its entry. */
    const seatedPairs = new Set<string>();
    for (const seats of byTable.values()) {
      const t = seats[0]?.tables as { cluster_id?: string | null } | undefined;
      if (!t?.cluster_id) continue;
      clusterIds.add(t.cluster_id);
      for (const seat of seats) {
        const uid = String(seat.user_id ?? '');
        if (uid && horseIds.has(uid)) {
          seatedPairs.add(HorseSessionRotator.seatChangeKey(t.cluster_id, uid));
        }
      }
    }
    /* THE MEMO DIES WITH THE STAY (2026-09-09): expired entries go, and so
       does every entry for a horse no longer seated in that game - the door's
       once-per-stay budget is a fresh roster row on the next stay, for a
       horse exactly as for a person. See pruneSeatChangeMemo. */
    pruneSeatChangeMemo(this.seatChangeAsked, seatedPairs, now);
    if (clusterIds.size === 0) return;

    /* HOW MANY OTHER TABLES A CHANGE COULD GO TO. Read from `tables` rather
       than inferred from the seats above, because an OPEN BUT EMPTY feeder is
       exactly where a free chair is, and it has no seats to be inferred from.
       Chunked and fail-closed like every other id list in this file: an
       unreadable table list is not an empty one, and a pass that cannot count
       the destinations declines rather than asking for a change into a game
       it cannot see. */
    const tableRead = await selectInChunks<{
      id: string;
      cluster_id: string | null;
      role: string | null;
      main_index: number | null;
      lifecycle: string | null;
    }>(
      [...clusterIds],
      (batch) =>
        supabase
          .from('tables')
          .select('id, cluster_id, role, main_index, lifecycle')
          .in('cluster_id', batch)
          .eq('is_deleted', false)
          .in('lifecycle', ['live', 'opening']),
      'HorseSessionRotator.seatChangeTables'
    );
    if (!this.lifecycleIsCurrent(generation)) return;
    if (!tableRead.complete) return;

    /* Per game: how many tables a seat change may go to at all. Main 1 is
       never one of them (it fills in must-move order only), so it is excluded
       here exactly as the door excludes it. */
    const changeableByGame = new Map<string, number>();
    for (const t of tableRead.rows) {
      if (!t.cluster_id) continue;
      if (t.role === 'main' && t.main_index === 1) continue;
      changeableByGame.set(t.cluster_id, (changeableByGame.get(t.cluster_id) ?? 0) + 1);
    }

    let asked = 0;
    for (const [tableId, tableSeats] of byTable) {
      if (!this.lifecycleIsCurrent(generation)) return;
      if (asked >= HorseSessionRotator.SEAT_CHANGE_PER_CYCLE) break;
      const t = tableSeats[0]?.tables as
        | {
            cluster_id?: string | null;
            role?: string | null;
            main_index?: number | null;
            lifecycle?: string | null;
            settings?: unknown;
          }
        | undefined;
      const gameId = t?.cluster_id ?? null;
      if (!gameId) continue;
      /* A table that is winding down is moving its players already; a table
         with somebody queued for a seat is one the fleet is standing horses
         UP from. Neither is a table a player asks to be moved off. */
      if (isRetiringTable(t) || isNightParkedTable(t)) continue;
      if ((humansWaiting.get(tableId) ?? 0) > 0) continue;

      const changeable = changeableByGame.get(gameId) ?? 0;
      const thisOneCounts = !(t?.role === 'main' && t?.main_index === 1);
      const otherTables = Math.max(0, changeable - (thisOneCounts ? 1 : 0));

      for (const seat of tableSeats) {
        if (!this.lifecycleIsCurrent(generation)) return;
        if (asked >= HorseSessionRotator.SEAT_CHANGE_PER_CYCLE) break;
        const userId = String(seat.user_id ?? '');
        if (!userId || !horseIds.has(userId)) continue;
        const key = HorseSessionRotator.seatChangeKey(gameId, userId);
        if (this.seatChangeAsked.has(key)) continue;

        const leaving =
          departedThisCycle.has(`${tableId}:${userId}`) ||
          this.breaks.has(HorseSessionRotator.breakKey(tableId, userId)) ||
          seat.leave_pending === true;

        const verdict = seatChangeVerdict({
          horseId: userId,
          tableId,
          gameId,
          role: t?.role ?? null,
          mainIndex: t?.main_index ?? null,
          lifecycle: t?.lifecycle ?? null,
          seatedCount: tableSeats.length,
          minutesAtTable: (now - new Date(String(seat.joined_at)).getTime()) / 60000,
          otherTables,
          leaving,
          changeUsed: false,
        });
        if (verdict !== 'ask') continue;

        asked++;
        /* Recorded BEFORE the call, so a throw on the way out cannot leave
           this horse eligible to ask again on the next cycle. Shortened to
           the retry window if the door gives a passing refusal. */
        this.seatChangeAsked.set(key, now + HorseSessionRotator.SEAT_CHANGE_STAY_MS);
        const res = await requestSeatChangeFor(gameId, userId, null);
        if (!this.lifecycleIsCurrent(generation)) return;
        if (res.ok) {
          console.log(
            `[SessionRotator] horse=${userId.slice(0, 8)} asked for a seat change at ` +
              `table=${tableId.slice(0, 8)} -> ${res.action ?? 'listed'}` +
              (res.position ? ` (#${res.position} on the list)` : '')
          );
        } else {
          const reason = res.reason ?? 'unknown';
          if (!HorseSessionRotator.SEAT_CHANGE_FINAL_REASONS.has(reason)) {
            this.seatChangeAsked.set(key, now + HorseSessionRotator.SEAT_CHANGE_RETRY_MS);
          }
          // Logged once and left alone. Every one of these is a refusal a
          // human gets too, and re-asking would be the loop 10.5 warns about.
          console.log(
            `[SessionRotator] horse=${userId.slice(0, 8)} seat change refused at ` +
              `table=${tableId.slice(0, 8)}: ${reason}`
          );
        }
      }
    }
  }
}
