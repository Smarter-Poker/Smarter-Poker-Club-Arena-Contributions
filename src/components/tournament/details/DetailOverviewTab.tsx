import { useTournamentClockResume } from './useTournamentClockResume';
import { DIAMOND_UNIT_CENTS } from '../../../../server/src/tournament/tournamentUnit';
import { tournamentEntryTerms } from './entryTerms';
import { displayTotalPool } from '../../../utils/tournamentPrizeFunding';
import {
  useSatelliteAwards,
  satelliteAwardLabel,
  satelliteAwardNotice,
} from './useSatelliteAwards';
import { lateRegEndMs } from '../../lobby/lateRegWindow';
import type { LobbyTournamentRow } from '../../lobby/lobbyEntries';
import { tournamentEntryWindowOpen, tournamentInPlay } from '../../../utils/tournamentEntryWindow';
import { useTournamentHandForHand } from '../../../hooks/useTournamentHandForHand';
import {
  readTournamentFormat,
  getTournamentEntryCapacity,
  tournamentClosingStatus,
  tournamentStartsWhenFull,
} from '../../../utils/tournamentPresentation';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  DETAIL / OVERVIEW TAB — everything about the event, on one screen
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan 2026-08-25, verbatim: "THE DETAILS PAGE NEEDS TO SHOW EVERYTHING ON ONE
 * 'OVERVIEW' WITHOUT SCROLLING DOWN. THIS PAGE NEEDS TO BE VISUALLY OPTIMIZED
 * AND BALANCED BETTER."
 *
 * WHAT WAS WRONG
 * --------------
 * The old Detail block was a column of four full-width sections stacked in
 * arrival order, not importance order: a 200px countdown numeral, the
 * projector-sized TournamentClock under it, a seven-tile stat grid, then
 * fourteen full-width label/value rows. On a 375px phone that is roughly three
 * screens of scrolling to answer "what is this event and where is it up to" —
 * and the two most valuable facts (the level clock and the current blinds) were
 * the ones separated by the most vertical distance.
 *
 * THE SHAPE NOW — four bands, in the order a player asks the questions:
 *
 *   1. HERO BAND    where the event is RIGHT NOW: level clock beside the live
 *                   blinds and the next level, with a progress meter under it.
 *                   One line-group, ~90px, not a 200px numeral. For a COMPLETED
 *                   event the podium takes this slot instead, because "who won"
 *                   is the only live question left.
 *   2. STAT GRID    the nine figures that change: remaining, avg stack, total
 *                   chips, tables, level, blinds up, late reg, prize pool,
 *                   eliminated. Compact numerals (12.5K) so a tile never wraps.
 *   3. RULE TAGS    every rule variant as one wrapping row of chips. These used
 *                   to be six separate coloured paragraphs.
 *   4. INFO GRID    the former label/value list as a two-column definition grid
 *                   with small labels. Figures already shown as a stat tile
 *                   (prize pool, entries, late reg) are NOT repeated here.
 *
 * THE CLOCK TICKS FROM HERE. A 1s interval in this component reads
 * `tournamentService.getCurrentLevelState(tournament)`, which resolves against
 * the server-persisted `current_level` / `level_started_at` — so the countdown
 * matches the engine rather than a wall-clock guess, and the tab does not
 * depend on the page re-rendering it. The interval is cleared on unmount and
 * never starts at all for an event that is neither running nor upcoming.
 *
 * ACCESSIBILITY: the hero band is `aria-live="off"` on purpose. A region that
 * announces itself once a second is a screen-reader denial-of-service.
 */

import { useEffect, useMemo, useState } from 'react';
import type { TournamentTabProps, NormalisedBlindLevel } from './types';
import {
  chips,
  chipsCompact,
  stackChips,
  clockText,
  effectivePlaceLadderPool,
  finishedFieldSummary,
  isPlayerLive,
  lastPaidPlace,
  ordinal,
  placePrize,
  resolvePayoutStructure,
  tournamentRowUnitCents,
} from './types';
import { tournamentService } from '../../../services/TournamentService';
import { useMaintenanceBreak } from '../../../hooks/useMaintenanceBreak';
import { serverNow } from '../../../utils/serverClock';
import { reportError } from '../../../utils/errorReporter';
import { formatBuyIn, money, totalBuyIn } from '../../../utils/buyIn';
import { formatPrizeAtUnit, moneySuffixAtUnit, moneyWordAtUnit } from '../../../utils/format';
import {
  CHIP_UNIT_CENTS,
  normalizeUnitCents,
} from '../../../../server/src/tournament/tournamentUnit';
import { spinMultiplierLabel } from '../../../utils/spinReveal';
import RegistrationApprovalsPanel from '../RegistrationApprovalsPanel';
import TournamentDealReview from '../TournamentDealReview';
import SatelliteCard from './SatelliteCard';
import { HandForHandBanner } from '../HandForHandBanner';
import MultiDayStagePanel from './MultiDayStagePanel';
import { isBaggedStatus } from '../../../utils/multiDaySchedule';
import { isRecordedSatelliteQualifier } from '../../../utils/satelliteQualification';
import {
  activationStatusLine,
  formatCents,
  topBountyCents,
} from '../../../services/MysteryBountyService';
import { useSatellites } from './useSatellites';
import { useMyPlayers } from './useMyPlayers';
import MyPlayersCard from './MyPlayersCard';
import {
  describeMttStructure,
  mttClockDescription,
} from '../../../../server/src/tournament/mttStructureDescription';
import '../../../styles/tournament-lobby-3d.css';
import './DetailOverviewTab.css';

/* ─────────────────────────────────────────────────────────────────────────
   Small readers. Every one of these tolerates a missing field, because the
   tournaments table has three generations of column spellings in it and a
   details page that throws on an old row is worse than one showing a dash.
   ───────────────────────────────────────────────────────────────────────── */

interface LooseLevel {
  level?: number;
  small_blind?: number;
  smallBlind?: number;
  big_blind?: number;
  bigBlind?: number;
  ante?: number;
  isBreak?: boolean;
}

function safePositive(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function sbOf(level: LooseLevel | null | undefined): number {
  return safePositive(level?.small_blind ?? level?.smallBlind);
}
function bbOf(level: LooseLevel | null | undefined): number {
  return safePositive(level?.big_blind ?? level?.bigBlind);
}
function anteOf(level: LooseLevel | null | undefined): number {
  return safePositive(level?.ante);
}

/** A wait longer than a day reads as "2d 4h"; anything shorter is a clock. */
function untilText(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  if (seconds >= 86_400) {
    const d = Math.floor(seconds / 86_400);
    const h = Math.floor((seconds % 86_400) / 3600);
    return `${d}d ${h}h`;
  }
  return clockText(seconds);
}

/** "Aug 25, 19:30" — short enough to sit on one line beside the clock. */
function shortDate(value: string | null | undefined): string {
  if (!value) return 'TBD';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return 'TBD';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/* The local `payoutRows()` that used to sit here is gone (2026-08-26 audit). It
   returned the stored rows verbatim, so a structure written as one RANGE row -
   `{from: 2, to: 9, percentage: 6.25}` - counted as ONE paid place. That number
   was handed to HandForHandBanner as `paidPositions`, which put the money bubble
   nine places too early, and the podium's `p.place === position` lookup found
   nothing for 2nd or 3rd and printed a dash over a real prize. `types.ts` now
   owns the one parser, and Rewards reads the same one. */

interface StatTile {
  key: string;
  label: string;
  value: string;
  sub?: string;
  tone?: 'accent' | 'good' | 'warn';
}

interface InfoItem {
  key: string;
  label: string;
  value: string;
  wide?: boolean;
  tone?: 'accent' | 'danger';
}

export default function DetailOverviewTab({
  tournament,
  entries,
  tables,
  blindLevels,
  currentUserId,
  viewerLinkClub,
  onWatchPlayer,
  isRegistered,
  mysteryBounty,
  onOpenTab,
  satelliteAwards: providedAwards,
}: TournamentTabProps) {
  /* Shared with SatellitesTab. This used to be a private copy of the fetch and
     a byte-identical copy of the mapper, so both surfaces carried the same
     three dead column reads, the same permanent-spinner guard and the same
     one-query-per-card cost. See useSatellites for the full account. */
  const {
    cards: satellites,
    registration: satRegistration,
    loading: satLoading,
    error: satError,
    retry: satRetry,
  } = useSatellites(tournament?.id, currentUserId);
  /* An agent's own players, on the first tab they land on (Dan 2026-11-08). */
  const myPlayers = useMyPlayers(
    tournament,
    entries || [],
    tables || [],
    currentUserId,
    viewerLinkClub
  );

  /* ── The one-second heartbeat. Only runs when something on screen actually
        moves: a running level clock, or a countdown to a start time. ── */
  const [tick, setTick] = useState(0);
  const status = String(tournament?.status || '').toUpperCase();
  const isRunning = tournamentInPlay(status);
  const handForHand = useTournamentHandForHand(tournament.id, currentUserId, isRunning);
  const closingStatus = tournamentClosingStatus(status);
  const isCompleted = closingStatus === 'Completed';
  const isCompleting = closingStatus === 'Completing';
  /* CANCELLED IS ITS OWN STATE (2026-10-04 review pass). It is neither running
     nor completed, so it fell through to the pre-start branch: the hero band
     counted down "Starts In" to an event that will never start (or sat on
     0:00), ticking once a second, over tiles for Remaining, Blinds Up and
     Late Reg. The header and the footer both said Cancelled; this tab said
     the opposite. */
  const isCancelled = closingStatus === 'Cancelled';
  /* BAGGED (multi-day, between days): live, but no table and no clock. It is
     neither finished nor about to start, so it gets its own hero line and no
     one-second heartbeat. */
  const isBagged = isBaggedStatus(status);
  const startsWhenFull =
    tournamentStartsWhenFull(tournament) && !isRunning && !closingStatus && !isBagged;
  const { maintenanceBreak } = useMaintenanceBreak();
  const eventPaused = isRunning && tournament?.on_break === true;
  const waitingForClock = useTournamentClockResume(tournament, isRunning, eventPaused);
  const clockPaused = eventPaused || waitingForClock;

  const isSatellite =
    String(tournament?.variant ?? '').toLowerCase() === 'satellite' ||
    String(tournament?.tournament_type ?? '').toUpperCase() === 'SATELLITE' ||
    Boolean(tournament?.satellite_target_id || tournament?.satellite_target);

  const awardEvidence = useSatelliteAwards(tournament, entries, providedAwards, currentUserId);

  /**
   * A finished event has nothing left that moves, and an event three days out
   * does not need a per-second re-render to say "3d 4h" — the heartbeat only
   * starts once the wait is inside a day, at which point the seconds digit is
   * genuinely changing on screen. A day's tolerance also means a start time
   * that drifts (an owner rescheduling) still picks the clock up on the next
   * render rather than needing its own watcher.
   */
  const startAtMs = useMemo(() => {
    const raw = tournament?.start_time;
    if (!raw) return null;
    const t = new Date(raw).getTime();
    return Number.isNaN(t) ? null : t;
  }, [tournament?.start_time]);

  const startsWithinADay =
    startAtMs !== null &&
    startAtMs - serverNow() < 86_400_000 &&
    startAtMs - serverNow() > -86_400_000;

  useEffect(() => {
    if (closingStatus || isBagged || (startsWhenFull && !isRunning)) return;
    if (!isRunning && !startsWithinADay) return;
    const id = setInterval(() => setTick((n) => (n + 1) % 86_400), 1000);
    return () => clearInterval(id);
  }, [closingStatus, isBagged, isRunning, startsWithinADay, startsWhenFull]);

  /* Who is still in, counted ONCE. `field` below builds its figures from this
     same list, so the deal gate and the displayed count cannot disagree -- and
     the gate is needed up here, before the poll. */
  const aliveList = useMemo(
    () => (Array.isArray(entries) ? entries : []).filter(isPlayerLive),
    [entries]
  );

  /* The review panel reads the exact proposal only for a remaining player. */
  const dealEnabled = Boolean(tournament?.final_table_deal_enabled) && isRunning && !isSatellite;
  const dealTerms = (
    <>
      <p className="dov-deal__note">
        A Deal Requires Every Remaining Player’s Vote And Ends The Tournament After A Settled Hand.
        Prizes And Bubble Protection Already Paid Or Still Owed To Eliminated Players Are Deducted
        First. The Remaining Pool Is Split In Proportion To Chip Stacks At Settlement.
      </p>
      <p className="dov-deal__note">
        Shares Are Rounded Down To Cents. Rounding Cents Go To The Chip Leader, With Ties Broken By
        Earlier Registration And Then Player ID.
      </p>
    </>
  );
  /* ── Field figures. ──
        Counted with the SHARED predicate. This block used to define "still in"
        as `playing | registered` while Ranking used `not out`, so a completed
        event's winner was counted by one tab and not the other, and Total Chips
        summed only the `playing` rows while Ranking summed everyone still in.
        Two tabs of one screen quoting two figures for one number
        (2026-08-26 audit). */
  const field = useMemo(() => {
    const list = Array.isArray(entries) ? entries : [];
    const alive = aliveList;
    const eliminated = list.length - alive.length;
    const totalChips = alive.reduce((sum, e) => sum + safePositive(e.chips), 0);
    const startingChips = Math.trunc(safePositive(tournament?.starting_chips));
    const avgStack =
      alive.length > 0 && totalChips > 0 ? Math.trunc(totalChips / alive.length) : startingChips;
    return {
      entries: list.length,
      alive: alive.length,
      eliminated,
      totalChips,
      avgStack,
    };
  }, [entries, aliveList, tournament?.starting_chips]);

  /* ── Live level state. Recomputed every tick so the clock actually counts. ── */
  const level = useMemo(() => {
    void tick; // the heartbeat: this memo is the clock
    const opening = (blindLevels?.[0] || null) as NormalisedBlindLevel | null;
    const fallback = {
      index: Math.max(0, Number(tournament?.current_level) || 0),
      isBreak: false,
      amountsKnown: false,
      sb: safePositive(opening?.smallBlind),
      bb: safePositive(opening?.bigBlind),
      ante: safePositive(opening?.ante),
      nextSb: safePositive(blindLevels?.[1]?.smallBlind),
      nextBb: safePositive(blindLevels?.[1]?.bigBlind),
      remaining: 0,
      duration: safePositive(opening?.duration) * 60,
    };
    if (!tournament) return fallback;
    try {
      const ls = tournamentService.getCurrentLevelState(tournament, serverNow());
      const cur = ls.currentLevel as LooseLevel | null;
      const next = ls.nextLevel as LooseLevel | null;
      const durMin = safePositive(blindLevels?.[ls.levelIndex]?.duration);
      const rawRemaining = Number(ls.timeRemainingSeconds);
      return {
        index: ls.levelIndex,
        isBreak: Boolean(cur?.isBreak),
        amountsKnown: cur != null,
        sb: sbOf(cur),
        bb: bbOf(cur),
        ante: anteOf(cur),
        nextSb: sbOf(next),
        nextBb: bbOf(next),
        remaining: Number.isFinite(rawRemaining) && rawRemaining > 0 ? Math.floor(rawRemaining) : 0,
        duration: durMin * 60,
      };
    } catch (e) {
      reportError(e, 'DetailOverviewTab.getCurrentLevelState');
      return fallback;
    }
  }, [tournament, blindLevels, tick]);

  /** Seconds until the scheduled start, for an event that has not begun. */
  const secondsToStart = useMemo(() => {
    void tick;
    if (startAtMs === null) return 0;
    return Math.max(0, Math.floor((startAtMs - serverNow()) / 1000));
  }, [startAtMs, tick]);

  const payoutStructure = useMemo(() => resolvePayoutStructure(tournament) ?? [], [tournament]);

  /* THE GRID THIS EVENT PAYS ON (2026-09-20). The place ladder below already
     read it per row; the advertised top mystery chest is cents off
     `fn_mystery_bounty_inventory` and needs the same answer, plus the noun
     that goes with it. One reading, used by both. */
  const overviewUnitCents = useMemo(() => tournamentRowUnitCents(tournament), [tournament]);
  /* A PODIUM PRIZE AT THAT UNIT (2026-09-21). The podium printed "Chips" after
     every prize, so a finished Diamond event read as though it had paid its
     winners in chips. Compact chips at a chip event, character for character
     as before; whole Diamonds at a Diamond one; the word follows the unit. */
  const podiumPrize = (n: number) =>
    `${
      normalizeUnitCents(overviewUnitCents) === CHIP_UNIT_CENTS
        ? chipsCompact(n)
        : formatPrizeAtUnit(n, overviewUnitCents)
    } ${moneyWordAtUnit(overviewUnitCents)}`;

  const isBountyEvent = Boolean(
    tournament?.is_bounty || tournament?.is_pko || tournament?.is_mystery_bounty
  );
  const isCurrentBba =
    level.amountsKnown &&
    !level.isBreak &&
    level.ante > 0 &&
    level.bb > 0 &&
    (Boolean(tournament?.big_blind_ante) || level.ante === level.bb);
  const isOpeningBba = useMemo(() => {
    const opening = (blindLevels || []).find((row) => !row.isBreak);
    if (!opening) return false;
    const ante = safePositive(opening.ante);
    const bb = safePositive(opening.bigBlind);
    return ante > 0 && bb > 0 && (Boolean(tournament?.big_blind_ante) || ante === bb);
  }, [blindLevels, tournament?.big_blind_ante]);

  /* ── Prize pool: the stored pool is authoritative. The total is places plus
     bounties, net of rake; the guarantee is never printed as the pool, and
     the house share still owed is shown on its own (guaranteeShortfall). ── */
  const prize = useMemo(() => {
    return {
      /* The TOTAL prize pool shown on the tiles: places plus bounties, net of
         rake (Dan, 2026-11-06). The places ladder below prices the places. */
      effective: displayTotalPool(
        tournament?.prize_pool,
        tournament?.guaranteed_prize,
        tournament?.bounty_pool,
        tournament?.total_rake,
        tournament?.prize_pool_finalized === true
      ),
      places: safePositive(tournament?.prize_pool),
      bounties: safePositive(tournament?.bounty_pool),
      ladder: effectivePlaceLadderPool(
        tournament?.prize_pool,
        tournament?.guaranteed_prize,
        payoutStructure,
        field.entries,
        tournament?.bubble_protection === true,
        safePositive(tournament?.buy_in_amount),
        isSatellite,
        tournament?.bounty_pool,
        tournament?.total_rake,
        tournament?.prize_pool_finalized === true
      ),
      guarantee: safePositive(tournament?.guaranteed_prize),
    };
  }, [tournament, field.entries, payoutStructure, isSatellite]);

  const lateRegText = useMemo(() => {
    if (isRunning && !tournamentEntryWindowOpen(tournament, serverNow())) return 'Closed';
    const levels = Number(tournament?.late_reg_levels ?? tournament?.rebuy_levels) || 0;
    const mins = Number(tournament?.late_reg_mins) || 0;
    if (levels > 0) return `Lv ${levels}`;
    if (mins > 0) return `${mins}m`;
    return 'Closed';
  }, [tournament, isRunning, tick]);

  /* A finished field, summarised once for this tab and Ranking alike. */
  const finished = useMemo(
    () => finishedFieldSummary(tournament, Array.isArray(entries) ? entries : []),
    [tournament, entries]
  );

  /* ── The nine stat tiles. ── */
  const stats = useMemo<StatTile[]>(() => {
    const maxPlayers = tournament ? getTournamentEntryCapacity(tournament) : null;
    const bountyShortLabel = tournament?.is_mystery_bounty ? 'Mystery' : 'Bounty';
    const prizeSub =
      isBountyEvent && prize.bounties > 0
        ? prize.guarantee > 0
          ? `${chipsCompact(prize.guarantee)} GTD · ${chipsCompact(prize.bounties)} ${bountyShortLabel}`
          : `${chipsCompact(prize.places)} Places · ${chipsCompact(prize.bounties)} ${bountyShortLabel}`
        : prize.guarantee > 0
          ? `${chipsCompact(prize.guarantee)} GTD`
          : undefined;
    /* A FINISHED EVENT (2026-10-04). The nine tiles below describe an event in
       progress. On a finished one they read "Remaining 7" (the seat winners,
       who are not playing), "Tables 0", "Blinds Up -" and "Late Reg Closed":
       four tiles of nothing and one that contradicted Ranking. A finished
       event says what happened instead. */
    if (isCompleted) {
      const done: StatTile[] = [
        { key: 'entries', label: 'Entries', value: chips(finished.entries) },
        {
          key: 'prize',
          label: 'Prize Pool',
          value: prize.effective > 0 ? chipsCompact(prize.effective) : '-',
          sub: prizeSub,
          tone: 'accent',
        },
      ];
      if (finished.qualified > 0) {
        done.push({
          key: 'qualified',
          label: 'Qualified',
          value: chips(finished.qualified),
          sub: 'Qualified For Target',
        });
      } else {
        const paid = finished.paid > 0 ? finished.paid : payoutStructure.length;
        done.push({ key: 'paid', label: 'Places Paid', value: paid > 0 ? chips(paid) : '-' });
      }
      return done;
    }
    /* A cancelled event has no field in play and no clock. It says how many
       had entered and what it would have cost, and nothing that implies it is
       still going to happen. */
    if (closingStatus && !isCompleted) {
      return [
        { key: 'entries', label: 'Entries', value: chips(field.entries) },
        {
          key: 'buyin',
          label: 'Buy-In',
          value: formatBuyIn(
            safePositive(tournament?.buy_in_amount),
            safePositive(tournament?.buy_in_fee),
            tournament
          ),
        },
        { key: 'state', label: 'Status', value: closingStatus, tone: 'warn' },
      ];
    }
    const avgStackBB =
      isRunning &&
      field.alive > 0 &&
      field.totalChips > 0 &&
      level.amountsKnown &&
      !level.isBreak &&
      level.bb > 0
        ? Math.trunc(field.avgStack / level.bb)
        : null;
    return [
      {
        key: 'remaining',
        label: 'Remaining',
        value: chips(field.alive),
        sub:
          maxPlayers !== null
            ? `of ${chips(maxPlayers)} max`
            : `of ${chips(field.entries)} entries`,
        tone: 'accent',
      },
      {
        key: 'avg',
        label: 'Avg Stack',
        value: stackChips(field.avgStack),
        sub: avgStackBB !== null ? `${chips(avgStackBB)} BB` : undefined,
      },
      {
        key: 'total',
        label: 'Total Chips',
        value: stackChips(
          field.totalChips || field.entries * Math.trunc(safePositive(tournament?.starting_chips))
        ),
      },
      { key: 'tables', label: 'Tables', value: chips(tables?.length || 0) },
      {
        key: 'level',
        label: 'Level',
        value: isCompleted ? 'Done' : level.isBreak ? 'Break' : chips(level.index + 1),
      },
      {
        key: 'blindsup',
        label: 'Blinds Up',
        value: clockPaused ? 'Paused' : isRunning ? clockText(level.remaining) : '-',
        tone: isRunning && !clockPaused && level.remaining <= 60 ? 'warn' : undefined,
      },
      { key: 'latereg', label: 'Late Reg', value: lateRegText },
      {
        key: 'prize',
        label: 'Prize Pool',
        value: prize.effective > 0 ? chipsCompact(prize.effective) : 'TBD',
        sub: prizeSub,
        tone: 'accent',
      },
      { key: 'out', label: 'Eliminated', value: chips(field.eliminated) },
    ];
  }, [
    field,
    tables,
    level,
    isRunning,
    isCompleted,
    closingStatus,
    clockPaused,
    lateRegText,
    prize,
    isBountyEvent,
    tournament,
    finished,
    payoutStructure,
  ]);

  /* ── Rule tags. One wrapping row; these were six separate paragraphs. ── */
  const tags = useMemo(() => {
    const t = tournament || ({} as Record<string, unknown>);
    const out: Array<{ label: string; kind: 'default' | 'action' | 'good' | 'danger' | 'mute' }> =
      [];
    if (t.is_rebuy) out.push({ label: 'Rebuy', kind: 'action' });
    else if (t.is_reentry) out.push({ label: 'Re-Entry', kind: 'action' });
    else out.push({ label: 'Freezeout', kind: 'mute' });
    if (t.add_on_available) out.push({ label: 'Add-On', kind: 'action' });
    if (t.is_mystery_bounty) out.push({ label: 'Mystery Bounty', kind: 'danger' });
    else if (t.is_pko) out.push({ label: 'PKO', kind: 'danger' });
    else if (t.is_bounty) out.push({ label: 'Bounty', kind: 'danger' });
    if (t.is_multi_day) out.push({ label: 'Multi-Day', kind: 'default' });
    if (t.is_xmtt) out.push({ label: 'XMTT', kind: 'default' });
    if (t.is_vip_only) out.push({ label: 'VIP Only', kind: 'default' });
    if (t.all_in_or_fold) out.push({ label: 'All-In Or Fold', kind: 'danger' });
    /* WHO PAYS THE ANTE IS THE COLUMN, NOT THE LADDER (2026-09-26). This used to
       read `big_blind_ante || any level has an ante`, so every per-player ante
       event - 78 live MTTs and satellites on 2026-09-26 - was tagged "BB Ante",
       while the engine charges every seated player (HandController only fronts
       the table's ante in the big blind when big_blind_ante is on). */
    if (t.big_blind_ante) out.push({ label: 'BB Ante', kind: 'default' });
    else if ((blindLevels || []).some((b) => (b?.ante || 0) > 0))
      out.push({ label: 'Ante', kind: 'default' });
    if (t.accelerated_mtt) out.push({ label: 'Accelerated', kind: 'action' });
    if (t.bubble_protection) out.push({ label: 'Bubble Protection', kind: 'good' });
    if (t.final_table_deal_enabled && !isSatellite)
      out.push({ label: 'Final Table Deal', kind: 'default' });
    if (t.ban_chat) out.push({ label: 'No Chat', kind: 'mute' });
    if (t.early_bird_enabled && Number(t.early_bird_chips) > 0)
      out.push({ label: `Early Bird +${chipsCompact(Number(t.early_bird_chips))}`, kind: 'good' });
    if (isRegistered) out.push({ label: 'You Are In', kind: 'good' });
    return out;
  }, [tournament, blindLevels, isRegistered, isSatellite]);

  /* ── The former label/value list, minus everything the stat grid already
        answers (prize pool, entries, late reg). ── */
  const info = useMemo<InfoItem[]>(() => {
    const t = tournament || ({} as Record<string, unknown>);
    /* THE REBUY WINDOW IS READ, NOT ASSUMED (2026-10-04 review pass). This was
       `late_reg_levels ?? rebuy_levels ?? 8, || 8`: an event that configured
       neither column was advertised as "Rebuy thru Lv 8" and "Add-On Lv 8-9",
       two figures nobody had set, on the same screen as a Late Reg tile that
       (reading the same columns with no default) said Closed. It also read the
       columns in the opposite order from the rule that decides a rebuy,
       `TournamentService.canRebuy` (`rebuy_levels ?? late_reg_levels`), so an
       event with both set quoted the late-registration level as the rebuy
       level. Zero means the row does not say, and then no level is printed. */
    const rebuyThrough = Math.max(0, Number(t.rebuy_levels ?? t.late_reg_levels) || 0);
    const entryTerms = tournamentEntryTerms(
      tournament,
      serverNow(),
      overviewUnitCents,
      clockPaused || maintenanceBreak.active
    );
    const throughText = rebuyThrough > 0 ? ` thru Lv ${rebuyThrough}` : '';
    const structure = describeMttStructure(
      (blindLevels || []).map((row) => ({
        durationMinutes: row.duration,
        bigBlind: row.bigBlind,
        isBreak: row.isBreak,
      })),
      Number(t.starting_chips)
    );
    const depth = structure.startingDepthBB;
    const clockVaries = structure.minimumMinutes !== structure.maximumMinutes;

    const rows: InfoItem[] = [
      {
        key: 'game',
        label: 'Game',
        value: `${String(t.game_type || 'nlh').toUpperCase()}${
          Number(t.table_size) > 0 ? ` ${Number(t.table_size)}-Max` : ''
        }`,
        tone: 'accent',
      },
      {
        key: 'buyin',
        label: 'Buy-In',
        value: formatBuyIn(Number(t.buy_in_amount) || 0, Number(t.buy_in_fee) || 0, t),
      },
      {
        key: 'stack',
        label: 'Starting Stack',
        value: `${chips(t.starting_chips)}${depth === null ? '' : ` · ${depth.toLocaleString('en-US', { maximumFractionDigits: 2 })} BB`}`,
      },
      { key: 'speed', label: 'Structure', value: structure.speedLabel ?? 'Unconfirmed' },
      {
        key: 'levels',
        label: 'Levels',
        value: mttClockDescription(structure),
        wide: clockVaries,
      },
      {
        key: 'rebuy',
        label: 'Rebuy',
        value: t.is_rebuy
          ? `${chipsCompact(Number(t.rebuy_chips) || Number(t.starting_chips) || 0)}${throughText}`
          : t.is_reentry
            ? `Re-Entry${throughText}`
            : 'None',
      },
      {
        key: 'late-registration-closes',
        label: 'Late Registration Closes',
        value: entryTerms.lateRegistration,
        wide: true,
      },
      { key: 'addon', label: 'Add-On', value: entryTerms.addon },
      ...(entryTerms.addon === 'Yes'
        ? [
            { key: 'addon-cost', label: 'Add-On Cost', value: entryTerms.cost! },
            { key: 'addon-stack', label: 'Add-On Stack', value: entryTerms.stack! },
            { key: 'addon-when', label: 'Add-On When', value: entryTerms.timing!, wide: true },
          ]
        : []),
      {
        key: 'when',
        label:
          isRunning || isCompleting
            ? 'Started'
            : isCompleted
              ? 'Ended'
              : isCancelled
                ? 'Was Due'
                : 'Starts',
        value: startsWhenFull
          ? 'When Full'
          : shortDate(
              isRunning || isCompleting
                ? t.started_at
                : isCompleted
                  ? t.ended_at || t.started_at
                  : t.start_time
            ),
      },
      { key: 'entries', label: 'Entries', value: chips(field.entries) },
    ];

    if (isRunning || isCompleted) {
      const started = Date.parse(String(t.started_at ?? ''));
      const end = isCompleted ? Date.parse(String(t.ended_at ?? '')) : serverNow();
      const elapsed = Math.floor((end - started) / 1000);
      rows.push({
        key: 'running-time',
        label: 'Running Time',
        value:
          Number.isFinite(elapsed) && elapsed >= 0
            ? `${Math.floor(elapsed / 3600).toLocaleString()}h ${Math.floor((elapsed % 3600) / 60)}m ${elapsed % 60}s`
            : 'Unavailable',
      });
    }

    if (isCurrentBba || isOpeningBba) {
      rows.push({
        key: 'ante-structure',
        label: 'Ante Structure',
        value: 'Big Blind Ante (BBA)',
      });
    }

    if (isBountyEvent && (prize.places > 0 || prize.bounties > 0)) {
      rows.push({
        key: 'place-pool',
        label: 'Place Prize Pool',
        value: prize.places > 0 ? podiumPrize(prize.places) : '--',
      });
      rows.push({
        key: 'bounty-pool',
        label: t.is_mystery_bounty ? 'Mystery Bounty Pool' : 'Bounty Pool',
        value: prize.bounties > 0 ? podiumPrize(prize.bounties) : '--',
        tone: 'danger',
      });
    }

    if (t.is_bounty || t.is_pko || (t.is_mystery_bounty && safePositive(t.bounty_amount) > 0)) {
      /* THE HEAD AT THE EVENT'S UNIT (2026-09-21): `money` at a chip event,
         exactly as before, and whole Diamonds that say so at a Diamond one. */
      const head = safePositive(t.bounty_amount);
      const headFigure =
        normalizeUnitCents(overviewUnitCents) === CHIP_UNIT_CENTS
          ? money(head)
          : `${formatPrizeAtUnit(head, overviewUnitCents)}${moneySuffixAtUnit(overviewUnitCents)}`;
      /* CHESTS ONLY (Dan 2026-10-22): a knockout before the money pays
         nothing, so the head is what each entry puts in the mystery pool,
         never a flat figure "per KO". An unknown split keeps the old words. */
      const regular = (t as { mystery_bounty_regular_pool_percent?: unknown })
        .mystery_bounty_regular_pool_percent;
      const chestsOnly =
        !!t.is_mystery_bounty && regular != null && regular !== '' && Number(regular) === 0;
      const parts = [
        chestsOnly
          ? `${headFigure} Per Entry To The Mystery Pool - No Bounty Before The Money`
          : `${headFigure} per KO`,
      ];
      if (t.is_pko) parts.push('50% to knocker, 50% to bounty');
      /* `mystery_bounty_min` / `mystery_bounty_max` used to be appended here.
         They were a per-head advertised RANGE drawn at registration time, and
         since the chest inventory shipped (2026-08-25) the engine does not read
         them at all: the draw now happens once, when the mystery phase opens,
         and produces a real ladder. Printing the dead columns told a player a
         number nothing would ever pay. The advertisement is the TOP CHEST THAT
         EXISTS, two rows below, off the same fetch that feeds the Rewards
         ladder. */
      rows.push({
        key: 'bounty',
        label: 'Bounty',
        value: parts.join(' - '),
        wide: true,
        tone: 'danger',
      });
    }
    if (t.is_mystery_bounty) {
      const top = topBountyCents(mysteryBounty?.inventory ?? null);
      rows.push({
        key: 'mysterytop',
        label: 'Top Mystery Bounty',
        value:
          top > 0
            ? `${formatCents(top, overviewUnitCents)} ${moneyWordAtUnit(overviewUnitCents)}`
            : 'Shown When The Prize Pool Is Finalized',
        tone: 'accent',
      });
      rows.push({
        key: 'mysterystatus',
        label: 'Mystery Status',
        value: activationStatusLine(mysteryBounty?.inventory ?? null),
      });
    }
    if (readTournamentFormat(t) === 'spin-v1') {
      rows.push({
        key: 'spin',
        label: 'Spin Multiplier',
        value: spinMultiplierLabel(tournament) ?? 'Revealed At Start',
        tone: 'accent',
      });
    }
    if (t.is_multi_day) {
      rows.push({
        key: 'days',
        label: 'Multi-Day',
        value: `Day ${Number(t.day_number) || 1} Of ${Number(t.total_days) || 2}`,
      });
    }
    return rows;
  }, [
    tournament,
    blindLevels,
    isRunning,
    isCompleted,
    isCancelled,
    isCompleting,
    startsWhenFull,
    field.entries,
    mysteryBounty?.inventory,
    overviewUnitCents,
    isBountyEvent,
    isCurrentBba,
    isOpeningBba,
    prize.places,
    prize.bounties,
    clockPaused,
    maintenanceBreak.active,
    tick,
  ]);

  /* ── Podium, for a finished event. ── */
  const podium = useMemo(() => {
    if (!isCompleted) return [];
    /* The EFFECTIVE pool, not the raw one. Rewards prints first place off the
       guarantee-floored figure; printing the raw `prize_pool` here made the two
       tabs quote different money for the same finish on any overlay event. */
    const pool = prize.ladder;
    return (Array.isArray(entries) ? entries : [])
      .filter((e) => typeof e.position === 'number' && (e.position as number) <= 3)
      .sort((a, b) => (a.position || 99) - (b.position || 99))
      .map((player) => {
        const row = payoutStructure.find((p) => p.place === player.position);
        // The whole structure, not one percentage: the last paid place absorbs
        // the residual, so a place cannot be priced without the others.
        const recorded = Number(player.prize);
        return {
          player,
          prizeValue: isSatellite
            ? Number.isFinite(recorded)
              ? recorded
              : 0
            : Number.isFinite(recorded)
              ? recorded
              : row && pool !== null
                ? placePrize(pool, payoutStructure, row.place, overviewUnitCents)
                : 0,
        };
      });
  }, [isCompleted, entries, payoutStructure, prize.ladder, overviewUnitCents, isSatellite]);

  /**
   * The runners-up list under the podium.
   *
   * It used to start at 1st, so the top three appeared twice on the same panel
   * - once as a podium card and again as the first three list rows. It starts
   * below the podium now, and it is only rendered when there is somebody there.
   */
  const finishers = useMemo(() => {
    if (!isCompleted) return [];
    const list = Array.isArray(entries) ? entries : [];
    /* "In The Money" has to mean it (2026-10-04). This listed the next ten
       finishing positions whoever they were, so a satellite printed 10th,
       11th and 12th - who won nothing - under "In The Money Behind Them".
       Where prizes are recorded per player, only the paid ones are listed.
       An event settled before prizes were recorded keeps the old list, since
       there is nothing to tell paid from unpaid by. */
    const prizesRecorded = list.some((e) => Number(e.prize) > 0);
    return list
      .filter((e) => typeof e.position === 'number' && (e.position as number) > 3)
      .filter((e) => !prizesRecorded || Number(e.prize) > 0)
      .sort((a, b) => (a.position || 999) - (b.position || 999))
      .slice(0, 10);
  }, [isCompleted, entries]);

  /**
   * A SATELLITE'S WINNERS ARE NOT A PODIUM (2026-10-04).
   *
   * A satellite ends when the seats are won, and everybody still holding chips
   * at that moment wins one. The settlement records them as `winner` with NO
   * finishing position - they tied - so a podium built from positions 1 to 3
   * found nobody and this panel told a finished event's players that results
   * were "Being Finalised", indefinitely. They are listed here as what they
   * are, in name order: there is no rank among them to print.
   */
  const qualifiers = useMemo(() => {
    if (!isCompleted) return [];
    return (Array.isArray(entries) ? entries : [])
      .filter((e) => isRecordedSatelliteQualifier(tournament, e))
      .sort((a, b) => a.username.localeCompare(b.username));
  }, [isCompleted, entries, tournament]);

  /* ── Final-table deal gate: one table left, on an FT-deal event. ── */
  const dealPanel = useMemo(() => {
    if (!dealEnabled) return null;
    const ftSize = Number(tournament?.table_size) || 9;
    if (field.alive < 2 || field.alive > ftSize) return null;
    const mySeat = currentUserId
      ? (entries || []).find((e) => e.user_id === currentUserId)
      : undefined;
    /* TWO DEFINITIONS OF "STILL IN" ON ONE SCREEN (2026-08-29). `field.alive`
       above counts with the shared `isPlayerLive`, this line used to test
       `status === 'playing'`. A player sitting at a final table with status
       `registered` was inside the denominator -- the panel rendered, and their
       vote was one of the votes being counted towards unanimity -- but got no
       vote button, so they could not cast it and the deal could never pass.
       This is the exact divergence the comment above `field` says was fixed for
       the Ranking tab; it was still live here. */
    return { amSeated: mySeat ? isPlayerLive(mySeat) : false, remaining: field.alive };
  }, [dealEnabled, tournament?.table_size, field.alive, entries, currentUserId]);

  /* The LAST PAID PLACE, not how many places are paid. See lastPaidPlace in
     types.ts: on a structure whose places do not run contiguously from 1, the
     count is a place that is not in the money, and hand-for-hand would start
     at the wrong point. */
  const paidPositions = useMemo(() => lastPaidPlace(payoutStructure), [payoutStructure]);

  if (!tournament) {
    return (
      <div className="tl-panel dov-empty">
        <div className="tl-empty">
          This Event Is No Longer Available
          <span className="tl-empty__hint">It May Have Been Cancelled Or Removed</span>
        </div>
      </div>
    );
  }

  const levelProgress =
    Number.isFinite(level.duration) && level.duration > 0 && Number.isFinite(level.remaining)
      ? Math.min(100, Math.max(0, (1 - level.remaining / level.duration) * 100))
      : 0;
  const urgent = isRunning && !clockPaused && level.remaining > 0 && level.remaining <= 60;
  const eventDeadline = Date.parse(tournament.break_ends_at || '');
  const expectedResumeAt = maintenanceBreak.active
    ? maintenanceBreak.phase === 'counting_down'
      ? maintenanceBreak.breakEndsAtMs
      : null
    : Number.isFinite(eventDeadline)
      ? eventDeadline
      : null;
  const resumeSeconds =
    expectedResumeAt === null ? 0 : Math.max(0, Math.ceil((expectedResumeAt - serverNow()) / 1000));
  const pauseLabel =
    maintenanceBreak.active && maintenanceBreak.phase === 'last_hand'
      ? 'Last Hand In Play'
      : maintenanceBreak.active && maintenanceBreak.phase === 'finalizing'
        ? 'Finalizing Maintenance'
        : maintenanceBreak.active && maintenanceBreak.phase === 'resuming'
          ? 'Resuming Tables'
          : eventPaused && resumeSeconds > 0
            ? 'Expected Resume In'
            : 'Waiting For Resume';
  const maintenanceNote =
    !isRunning || !maintenanceBreak.active
      ? null
      : maintenanceBreak.phase === 'last_hand'
        ? 'Maintenance Break Starting. Tables Are Finishing Their Current Hand.'
        : maintenanceBreak.phase === 'finalizing'
          ? 'Finalizing Maintenance. Play Resumes When Ready.'
          : maintenanceBreak.phase === 'resuming'
            ? 'Maintenance Complete. Tables Are Resuming.'
            : 'Maintenance Break In Progress. Seats And Chips Are Safe.';

  const lateRegOpen = tournamentEntryWindowOpen(tournament, serverNow());
  const lateRegDeadline = lateRegOpen
    ? lateRegEndMs(tournament as unknown as LobbyTournamentRow)
    : null;
  const lateRegTime =
    lateRegDeadline === null
      ? lateRegOpen
        ? '--:--'
        : '-'
      : clockText(Math.max(0, (lateRegDeadline - serverNow()) / 1000));

  const heroTime = clockPaused
    ? pauseLabel === 'Expected Resume In'
      ? clockText(resumeSeconds)
      : '-'
    : isRunning
      ? lateRegTime
      : isCompleted || isBagged || isCancelled
        ? '-'
        : startsWhenFull
          ? 'When Full'
          : untilText(secondsToStart);
  const heroEyebrow = clockPaused
    ? pauseLabel
    : isRunning
      ? lateRegOpen
        ? 'Late Reg Ends In'
        : 'Registration Closed'
      : isBagged
        ? 'Day Complete'
        : isCancelled
          ? 'Cancelled'
          : startsWhenFull
            ? 'Starts'
            : 'Starts In';
  const heroNote = clockPaused
    ? `Level ${level.index + 1} Clock Paused`
    : maintenanceNote ||
      (isRunning
        ? `Running Since ${shortDate(tournament.started_at)}`
        : isBagged
          ? 'Chips Are Bagged Until The Next Day Starts'
          : isCancelled
            ? 'This Event Was Cancelled And Will Not Run'
            : startsWhenFull
              ? `${chips(field.entries)} Registered`
              : `${shortDate(tournament.start_time)} - ${chips(field.entries)} Registered`);

  return (
    <section className="dov" aria-label="Tournament Overview">
      {/* Owner-only whitelist manager. Renders null for everyone else. */}
      <RegistrationApprovalsPanel
        tournamentId={tournament.id}
        clubId={String(tournament.club_id || '')}
        authorizedToRegister={Boolean(tournament.authorized_to_register)}
      />

      {/* ── BAND 1 — where the event is right now ── */}
      {isCompleted ? (
        <div className="tl-panel dov-podium-panel">
          <div className="tl-section-head">
            <h3>Final Results</h3>
            <span className="tl-section-note">{chips(field.entries)} Entries</span>
          </div>
          {isSatellite && satelliteAwardNotice(awardEvidence, entries) && (
            <p className="tl-empty__hint" role="status">
              {satelliteAwardNotice(awardEvidence, entries)}
            </p>
          )}
          {podium.length === 0 && qualifiers.length > 0 ? (
            <>
              <span className="dov-finishers__label">Qualified Players</span>
              <ul className="dov-finishers dov-finishers--all" aria-label="Qualified Players">
                {qualifiers.map((player) => (
                  <li key={player.user_id} className="dov-finisher dov-finisher--qualified">
                    <span className="dov-finisher__pos">
                      {awardEvidence.kindFor(player.user_id, player.prize) === 'ticket'
                        ? 'Seat'
                        : 'Win'}
                    </span>
                    <div>
                      <div className="dov-finisher__name">{player.username}</div>
                      <div className="dov-podium__prize">
                        {Number(player.prize) > 0
                          ? satelliteAwardLabel(
                              awardEvidence.kindFor(player.user_id, player.prize),
                              formatPrizeAtUnit(Number(player.prize), overviewUnitCents)
                            )
                          : 'Award Details Unavailable'}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          ) : podium.length === 0 ? (
            <div className="tl-empty">
              Results Are Being Finalised
              <span className="tl-empty__hint">Check Back In A Moment</span>
            </div>
          ) : (
            <div className="dov-podium">
              {podium.map(({ player, prizeValue }) => (
                <div
                  key={player.user_id}
                  className={`dov-podium__card dov-podium__card--p${player.position}`}
                >
                  <span className="dov-podium__place">{ordinal(player.position)}</span>
                  <span className="dov-podium__name">{player.username}</span>
                  <span className="dov-podium__prize">
                    {prizeValue > 0
                      ? isSatellite
                        ? satelliteAwardLabel(
                            awardEvidence.kindFor(player.user_id, player.prize),
                            formatPrizeAtUnit(prizeValue, overviewUnitCents)
                          )
                        : podiumPrize(prizeValue)
                      : '-'}
                  </span>
                </div>
              ))}
            </div>
          )}
          {finishers.length > 0 && (
            <>
              <span className="dov-finishers__label">
                {qualifiers.length > 0 ? 'Also In The Money' : 'In The Money Behind Them'}
              </span>
              <ul
                className="dov-finishers tl-scroll"
                aria-label="Finishing Positions Below The Podium"
              >
                {finishers.map((player) => (
                  <li key={player.user_id} className="dov-finisher">
                    <span className="dov-finisher__pos">{ordinal(player.position)}</span>
                    <span className="dov-finisher__name">{player.username}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : isCompleting ? (
        <section className="tl-panel dov-podium-panel" aria-label="Tournament Results">
          <div className="tl-section-head">
            <h3>Results Are Being Finalized</h3>
          </div>
        </section>
      ) : status === 'REGISTERING' && !startsWhenFull ? (
        <section className="console-countdown" aria-label="Tournament Starts In">
          <h3>
            Tournament <span className="dov-hero__eyebrow">{heroEyebrow}</span>
          </h3>
          <strong className="console-time dov-hero__time">{heroTime}</strong>
          <small className="dov-hero__note">{heroNote}</small>
          <dl className="console-facts">
            <div>
              <dt>Buy-In</dt>
              <dd>
                {money(
                  totalBuyIn(Number(tournament.buy_in_amount), tournament.buy_in_fee, tournament)
                )}{' '}
                {tournamentRowUnitCents(tournament) === DIAMOND_UNIT_CENTS ? 'Diamonds' : 'Chips'}
              </dd>
            </div>
            {prize.guarantee > 0 && (
              <div>
                <dt>Guaranteed</dt>
                <dd>{chips(prize.guarantee)}</dd>
              </div>
            )}
          </dl>
          <dl className="console-pair">
            <div>
              <dt>Entries</dt>
              <dd>{field.entries}</dd>
            </div>
            <div>
              <dt>Starting Stack</dt>
              <dd>{chips(tournament.starting_chips)}</dd>
            </div>
          </dl>
          <div className="mtt-instruments">
            {[
              ['Level', level.index + 1],
              ['Blinds', level.amountsKnown ? `${level.sb} / ${level.bb}` : '-'],
              ...(level.amountsKnown && level.ante > 0
                ? [
                    [
                      'Ante',
                      isCurrentBba ? `${chipsCompact(level.ante)} BBA` : chipsCompact(level.ante),
                    ],
                  ]
                : []),
              [
                'Next',
                blindLevels[1] ? `${blindLevels[1].smallBlind} / ${blindLevels[1].bigBlind}` : '-',
              ],
              ['Late Reg', lateRegText],
              [
                'Levels',
                Number.isFinite(level.duration) && level.duration > 0
                  ? `${Math.round((level.duration / 60) * 100) / 100} Min`
                  : '-',
              ],
              ['Tables', tables?.length ?? 0],
            ].map(([label, value]) => (
              <div key={label}>
                {label}
                <strong>{value}</strong>
              </div>
            ))}
          </div>
        </section>
      ) : (
        <div className="tl-panel dov-hero" aria-live="off">
          <div className="dov-hero__main">
            <div className="dov-hero__clockcol">
              <span className="dov-hero__eyebrow">{heroEyebrow}</span>
              <span
                className={`tl-clock dov-hero__time${urgent ? ' tl-clock--urgent' : ''}${
                  isRunning && !clockPaused ? '' : ' tl-clock--paused'
                }`}
              >
                {heroTime}
              </span>
              <span
                className="dov-hero__note"
                role={clockPaused || maintenanceNote ? 'status' : undefined}
              >
                {heroNote}
              </span>
            </div>
            <div className="dov-hero__blinds">
              <div className="dov-blind">
                <span className="dov-blind__label">
                  {isRunning
                    ? level.isBreak
                      ? 'On Break'
                      : 'Blinds'
                    : isBagged
                      ? 'Blinds'
                      : isCancelled
                        ? 'Planned Blinds'
                        : 'Opening Blinds'}
                </span>
                <span className="dov-blind__value">
                  {level.amountsKnown
                    ? `${chipsCompact(level.sb)} / ${chipsCompact(level.bb)}`
                    : '-'}
                </span>
                <span className="dov-blind__ante">
                  {!level.amountsKnown
                    ? 'Current Blinds Unavailable'
                    : level.ante > 0
                      ? `Ante ${chipsCompact(level.ante)}`
                      : 'No Ante'}
                </span>
                {isCurrentBba && (
                  <span className="tl-badge dov-blind__bba" title="Big Blind Ante">
                    BBA
                  </span>
                )}
              </div>
              <div className="dov-blind dov-blind--next">
                <span className="dov-blind__label">Next</span>
                <span className="dov-blind__value">
                  {level.nextBb > 0
                    ? `${chipsCompact(level.nextSb)} / ${chipsCompact(level.nextBb)}`
                    : '-'}
                </span>
              </div>
            </div>
          </div>
          <dl className="arena-event-facts">
            <div>
              <dt>Buy-In</dt>
              <dd>
                {money(
                  totalBuyIn(Number(tournament.buy_in_amount), tournament.buy_in_fee, tournament)
                )}{' '}
                {tournamentRowUnitCents(tournament) === DIAMOND_UNIT_CENTS ? 'Diamonds' : 'Chips'}
              </dd>
            </div>
            {prize.guarantee > 0 && (
              <div>
                <dt>Guaranteed</dt>
                <dd>{chips(prize.guarantee)}</dd>
              </div>
            )}
          </dl>
          <div className="mtt-pair">
            <div>
              Entries<strong>{field.entries}</strong>
            </div>
            <div>
              Starting Stack<strong>{chips(Number(tournament.starting_chips) || 0)}</strong>
            </div>
          </div>
          {/* Decoration: the hero clock above it IS the value. */}
          {!clockPaused && (
            <div className="tl-meter dov-hero__meter" aria-hidden="true">
              <div
                className={`tl-meter__fill${urgent ? ' tl-meter__fill--under' : ''}`}
                style={{ width: `${levelProgress}%` }}
              />
            </div>
          )}
        </div>
      )}

      {/* Your players, right under the event summary (Dan 2026-11-08). Drawn
          only for a viewer who carries a downline, in every state. */}
      {myPlayers.ready && (
        <MyPlayersCard
          summary={myPlayers.summary}
          tournamentId={tournament.id}
          onWatchPlayer={onWatchPlayer}
        />
      )}

      {/* Multi-day schedule, bag, leaders and Day 2 seat. Renders null unless
          the multi-day capability is available and this event has a plan. */}
      <MultiDayStagePanel tournamentId={tournament.id} status={tournament.status} />

      {/* Bubble play. Renders null unless hand-for-hand is actually on. */}
      {isRunning && handForHand === true && (
        <HandForHandBanner
          active={handForHand === true}
          playersRemaining={field.alive}
          paidPositions={paidPositions}
        />
      )}

      {/* ── BAND 2 — the figures that move ── */}
      <div className="tl-stat-grid dov-stats">
        {stats.map((tile) => (
          <div key={tile.key} className="tl-stat">
            <span className="tl-stat__label">{tile.label}</span>
            <span className={`tl-stat__value${tile.tone ? ` tl-stat__value--${tile.tone}` : ''}`}>
              {tile.value}
            </span>
            {tile.sub && <span className="tl-stat__sub">{tile.sub}</span>}
          </div>
        ))}
      </div>

      {/* ── BAND 3 — rule tags ── */}
      {tags.length > 0 && (
        <div className="dov-tags" aria-label="Tournament Rules">
          {tags.map((tag) => (
            <span
              key={tag.label}
              className={`tl-badge${tag.kind === 'default' ? '' : ` tl-badge--${tag.kind}`}`}
            >
              {tag.label}
            </span>
          ))}
        </div>
      )}

      {dealPanel &&
        (dealPanel.amSeated && currentUserId ? (
          <TournamentDealReview
            key={`${tournament.id}:${currentUserId}`}
            tournamentId={tournament.id}
            actorId={currentUserId}
            players={aliveList}
          >
            {dealTerms}
          </TournamentDealReview>
        ) : (
          <div className="tl-panel dov-deal">
            <span className="dov-deal__label">Final Table Deal</span>
            <p className="dov-deal__note">Only Remaining Players Can Review And Vote On A Deal.</p>
            {dealTerms}
          </div>
        ))}

      {/* ── BAND 4 — the definition grid the long list became ──
           Every value in this band used to be an inline style, and three of
           them were broken:

             padding: 0 on the panel overrode `.dov-info`'s own padding AND its
             `@media (max-width: 400px)` override, so the band's mobile tuning
             was dead;

             backgroundColor: 'var(--surface)' on both inner panels referenced a
             token that IS NOT DEFINED anywhere in this repo (grep --surface:
             returns nothing), so they had no background and the wrapper's
             rgba(255,255,255,0.05) -- meant to show through a 1px gap as a
             hairline -- washed the whole band instead;

             padding: 16 hardcoded on each inner panel, replacing the 9px the
             mobile rule would have applied, squeezing a two-column grid of
             nowrap values into ~161px at 375px.

           It is all in DetailOverviewTab.css now, where the media queries can
           reach it. */}
      <div className="tl-panel dov-info tl-scroll dov-info--band">
        <div className="dov-band">
          {/* TOURNAMENT DETAILS */}
          <div className="dov-band__section">
            <h3 className="dov-band__title">Tournament Details</h3>
            <dl className="dov-info__grid">
              {info.map((item) => (
                <div
                  key={item.key}
                  className={`dov-info__item${item.wide ? ' dov-info__item--wide' : ''}`}
                >
                  <dt className="dov-info__label">{item.label}</dt>
                  <dd
                    className={`dov-info__value${item.tone ? ` dov-info__value--${item.tone}` : ''}`}
                  >
                    {item.value}
                  </dd>
                </div>
              ))}
            </dl>
            {Boolean(tournament.is_mystery_bounty) && onOpenTab && (
              <button
                type="button"
                className="dov-ladder-link"
                onClick={() => onOpenTab('bounties')}
              >
                Open The Full Mystery Ladder
              </button>
            )}
          </div>

          {/* SATELLITE DETAILS */}
          <div className="dov-band__section">
            <h3 className="dov-band__title">Satellite Details</h3>
            {satLoading ? (
              <div className="dov-band__note" role="status" aria-live="polite" aria-busy="true">
                Loading Satellites...
              </div>
            ) : satError ? (
              /* There was no error branch at all: a failed fetch reported to
                 error reporting and then rendered the empty state, telling the player
                 as a fact that this event has no satellites. */
              <div className="dov-band__note dov-band__note--error" role="alert">
                <span>{satError}</span>
                <button type="button" className="dov-band__retry" onClick={satRetry}>
                  Try Again
                </button>
              </div>
            ) : satellites.length === 0 ? (
              /* Was "NO SATELITTES AVAILABLE FOR THIS TOURNAMENT" -- two
                 misspellings, and shouted, against the Title Case rule this
                 file follows everywhere else. */
              <div className="dov-band__note">No Satellites Available For This Tournament</div>
            ) : (
              <div className="dov-band__sats">
                {satellites.map((sat) => (
                  <SatelliteCard
                    key={sat.id}
                    onRegistered={satRetry}
                    tournament={sat}
                    knownRegistration={satRegistration ? Boolean(satRegistration[sat.id]) : null}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
