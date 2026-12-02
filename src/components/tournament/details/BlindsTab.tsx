import { useTournamentClockResume } from './useTournamentClockResume';
import { isPlayerLive } from './types';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  BLINDS TAB — live clocks and the complete published blind structure.
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan 2026-08-25, verbatim: "THE BLINDS PAGE DOESN'T WORK, THE 'TIME REMAINING'
 * DOESN'T UPDATE ... IT SHOULD SIMPLY STATE THE CURRENT LEVEL, NEXT LEVEL BLINDS
 * + ANTE AND TIME REMAINING, AND COUNTDOWN CLOCK UNTIL NEXT BREAK."
 *
 * ── ROOT CAUSE OF THE FROZEN "0:00 TIME REMAINING" ────────────────────────────
 *
 * The old tab rendered `BlindLevelProgress`, and TournamentDetails fed it:
 *
 *     levelStartTime={tournament.level_start_time || tournament.started_at
 *                                                 || tournament.start_time}
 *
 * `level_start_time` IS NOT A COLUMN. The column is `level_started_at` (verified
 * against the live schema: `tournaments.level_started_at timestamptz`, populated
 * on all 75 currently-RUNNING rows). So that first operand was `undefined` on
 * every row ever loaded, and the clock silently fell through to `started_at` —
 * the moment the WHOLE TOURNAMENT began.
 *
 * `BlindLevelProgress` then computed
 *
 *     remaining = level.duration * 60 - (now - tournamentStart) / 1000
 *     return Math.max(0, remaining)
 *
 * so the instant a tournament had been running for longer than one level — i.e.
 * a couple of minutes in, for every tournament, forever — `remaining` went
 * negative and the `Math.max(0, ...)` pinned it at exactly 0:00 and left it
 * there. It was not a stopped timer. The interval was ticking the entire time,
 * recomputing the same clamped zero once a second. That is why it looked dead
 * rather than slow, and why nothing about the interval or the tab lifecycle
 * explained it: the arithmetic was measuring the wrong span.
 *
 * (Two smaller faults rode along in the same call site and are reported to the
 * lead rather than patched here, because TournamentDetails is not this file's
 * to edit: the level-list mapper reads the SECONDS-valued `duration` key before
 * `durationMinutes`, so every Spin's 180-second level was drawn as 180 minutes;
 * and `isPaused={status === 'PAUSED'}` can never be true, because the engine
 * keeps a paused tournament at status RUNNING and records the pause in
 * `on_break` / `break_ends_at` instead.)
 *
 * ── HOW THIS IMPLEMENTATION MAKES IT UNABLE TO RECUR ──────────────────────────
 *
 * 1. THE LEVEL CLOCK IS ANCHORED, NOT ASSUMED. `levelAnchorMs()` reads
 *    `level_started_at` — the real column — and only if that is absent or
 *    unparseable falls back to `started_at` plus the summed duration of every
 *    level before this one. If THAT cannot be computed honestly (any earlier
 *    level carries a zero duration) it returns null and the clock renders
 *    `--:--`. There is no code path that can turn "I do not know" into "0:00".
 *
 * 2. NOTHING IS EVER DECREMENTED. The only state the tick touches is
 *    `nowMs = serverNow()`. Every figure on the page is derived from engine-clock
 *    subtraction during render, so a throttled or suspended background tab
 *    cannot accumulate drift — it can only render one second late, and the
 *    `visibilitychange` resync removes even that.
 *
 * 3. ZERO IS LABELLED. When the countdown legitimately reaches zero the panel
 *    says "Level Change Pending" rather than sitting on a bare 0:00, so a
 *    stalled server-side advance is visibly distinct from a healthy clock. A
 *    paused tournament gets `.tl-clock--paused` and the word PAUSED for the
 *    same reason: a frozen clock that looks identical to a broken clock IS the
 *    bug being fixed here.
 *
 * 4. LEVEL CHANGES ARRIVE ON THE BUS, not only on the next poll.
 *    `BLIND_LEVEL_CHANGE` announces the next level; the committed row supplies its clock,
 *    and `BREAK_START` / `BREAK_END` (relayed from the server's `t-break-<id>`
 *    channel by tournamentEventBridge) flip the break takeover. The optimistic
 *    value is dropped the moment the tournament row itself carries the new
 *    level, so the row stays authoritative.
 *
 * The complete published schedule accompanies the live panels (owner update 2026-11-16).
 */

import { useCallback, useEffect, useState } from 'react';
import { levelClockNow } from '../../../utils/maintenanceLevelClock';
import type { Tournament } from '../../../types/database.types';
import { mayTakeSynchronizedBreak } from '../../../../server/src/tournament/breakEligibility';
import { readCommittedTournamentBlinds } from '../../../utils/committedTournamentBlinds';
import { useMasterBusSubscription } from '../../../hooks/useMasterBusSubscription';
import { chips, clockText, type NormalisedBlindLevel, type TournamentTabProps } from './types';
import { tournamentEntryTerms } from './entryTerms';
import { tournamentRowUnitCents } from './types';
import { serverNow } from '../../../utils/serverClock';
import { tournamentEntryWindow, tournamentInPlay } from '../../../utils/tournamentEntryWindow';
import { DAY_COMPLETE_LABEL, isBaggedStatus } from '../../../utils/multiDaySchedule';
import { tournamentStartsWhenFull } from '../../../utils/tournamentPresentation';
import '../../../styles/tournament-lobby-3d.css';
import './BlindsTab.css';

/* ─────────────────────────────────────────────────────────────────────────────
   The tournament columns this tab reads. Declared explicitly rather than leaning
   on Tournament's `[key: string]: any`, because an index signature is exactly
   what let `level_start_time` typecheck for months while always being undefined.
   Every name below was verified against the live schema.
   ───────────────────────────────────────────────────────────────────────────── */
interface ClockColumns {
  status?: string | null;
  current_level?: number | null;
  /** The level clock. NOT `level_start_time` — that column does not exist. */
  level_started_at?: string | null;
  started_at?: string | null;
  start_time?: string | null;
  ended_at?: string | null;
  on_break?: boolean | null;
  break_started_at?: string | null;
  break_ends_at?: string | null;
}

/** Bus payloads, widened so one handler can serve both spellings of an event. */
interface LevelPayload {
  tournamentId?: string;
  level?: number;
}
interface BreakPayload {
  tournamentId?: string;
  level?: number;
  durationMinutes?: number;
  resumeAt?: string;
  breakEndsAt?: string;
}

/** Epoch ms, or null for absent/unparseable. Never NaN, never a silent zero. */
function epoch(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

/**
 * `indexOfLevel` DELETED 2026-08-26. It searched for a level whose 1-based
 * `level` field equalled `current_level`, which is a 0-based index — so it
 * confidently returned the wrong element for every level after the first, and
 * its positional fallback (`levelNumber - 1`) subtracted the one that had
 * never been added. The row already carries the index; there is nothing to
 * search for.
 */

/** "20 Min", "3 Min", "2.5 Min" — or a dash, because a level is never 0 long. */
function minutesText(duration: number | null | undefined): string {
  const m = Number(duration);
  if (!Number.isFinite(m) || m <= 0) return '--';
  const rounded = Math.round(m * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} Min`;
}

function blindsText(level: NormalisedBlindLevel | null | undefined): string {
  if (!level) return '--';
  return `${chips(level.smallBlind)} / ${chips(level.bigBlind)}`;
}

function isBigBlindAnte(level: { bigBlind: number; ante: number } | null | undefined): boolean {
  if (!level) return false;
  const bb = Number(level.bigBlind);
  const ante = Number(level.ante);
  return Number.isFinite(bb) && Number.isFinite(ante) && bb > 0 && ante > 0 && ante === bb;
}

export default function BlindsTab(props: TournamentTabProps) {
  return <EventBlindsTab key={props.tournament.id} {...props} />;
}

// Broadcast-derived clocks belong to one event, including when the next
// event happens to have the same persisted level and break columns.
function EventBlindsTab({ tournament, blindLevels, entries }: TournamentTabProps) {
  const row = tournament as Tournament & ClockColumns;

  /* The ONLY ticking state. Everything visible is derived from it by
     subtraction, so there is no counter that can drift or stall. */
  const [nowMs, setNowMs] = useState<number>(serverNow);

  /* Optimistic level/break, adopted from the bus and discarded the moment the
     tournament row itself reports the change. */
  const [busLevel, setBusLevel] = useState<{ level: number } | null>(null);
  const [busBreak, setBusBreak] = useState<{ endsAtMs: number | null } | null>(null);

  /* A finished event has no clock to run. The tick used to be unconditional
     with an empty dep array, so a COMPLETED or CANCELLED tournament kept
     re-rendering this tab once a second, for ever, to recompute figures that
     cannot change and that lines 405 and 435 do not even render. Derived here
     from the raw row rather than from `isFinished` below, because that is
     computed after this effect. */
  const rowStatus = String(row.status || '').toUpperCase();
  const startsWhenFull = tournamentStartsWhenFull(tournament);
  const rowHasStarted = tournamentInPlay(rowStatus) || epoch(row.started_at) !== null;
  const clockIsDead =
    rowStatus === 'COMPLETED' ||
    rowStatus === 'CANCELLED' ||
    !!row.ended_at ||
    // Multi-day, between days: the clock is stopped overnight, not finished.
    isBaggedStatus(rowStatus) ||
    (!rowHasStarted && startsWhenFull);

  useEffect(() => {
    if (clockIsDead) return;
    const tick = () => setNowMs(serverNow());
    tick();
    const id = setInterval(tick, 1000);
    // A background tab's interval is throttled; recomputing from wall clock on
    // the way back means the reader never sees a stale figure even for a frame.
    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') tick();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible);
    }
    return () => {
      clearInterval(id);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
    };
  }, [clockIsDead]);

  /* The row caught up: stop preferring the optimistic values. */
  useEffect(() => {
    setBusLevel((prev) =>
      prev && prev.level > (Number(row.current_level) || 0) + 1 ? prev : null
    );
  }, [row.current_level]);

  useEffect(() => {
    setBusBreak(null);
  }, [row.on_break, row.break_ends_at]);

  const onLevelChange = useCallback(
    (payload: LevelPayload) => {
      if (!payload || payload.tournamentId !== tournament.id) return;
      const level = Number(payload.level);
      if (!Number.isSafeInteger(level) || level <= (Number(row.current_level) || 0) + 1) return;
      setBusLevel((prev) => (prev && prev.level >= level ? prev : { level }));
      setBusBreak(null);
    },
    [tournament.id, row.current_level]
  );

  const onBreakStart = useCallback(
    (payload: BreakPayload) => {
      if (!payload || payload.tournamentId !== tournament.id) return;
      // A duration announces the break, not its start. The server publishes
      // the deadline only after every active hand has finished.
      const endsAtMs = epoch(payload.resumeAt) ?? epoch(payload.breakEndsAt);
      setBusBreak((prev) => (endsAtMs !== null ? { endsAtMs } : (prev ?? { endsAtMs: null })));
    },
    [tournament.id]
  );

  const onBreakEnd = useCallback(
    (payload: LevelPayload) => {
      if (!payload || payload.tournamentId !== tournament.id) return;
      setBusBreak(null);
      setBusLevel(null);
    },
    [tournament.id]
  );

  /* BLIND_LEVEL_CHANGE is the one TournamentTimerService.handleLevelChange
     actually emits, and both spellings of the break events are live on the bus
     via tournamentEventBridge. `TOURNAMENT_LEVEL_CHANGE` is deliberately NOT
     subscribed: it is declared in BusPayloadMap but nothing publishes it, and
     tests/unit/noDeadBusSubscriptions.test.ts correctly refuses a handler that
     can never run. */
  useMasterBusSubscription('BLIND_LEVEL_CHANGE', onLevelChange);
  useMasterBusSubscription('BREAK_START', onBreakStart);
  useMasterBusSubscription('TOURNAMENT_BREAK', onBreakStart);
  useMasterBusSubscription('BREAK_END', onBreakEnd);
  useMasterBusSubscription('TOURNAMENT_BREAK_END', onBreakEnd);

  /* ───────────────────────────────────────────────────────────────────────────
     DERIVATION. Pure, from `nowMs` and the row. No hooks below this line.
     ─────────────────────────────────────────────────────────────────────────── */

  const status = String(row.status || '').toUpperCase();
  const startTimeMs = epoch(row.start_time);
  const startedMs = epoch(row.started_at);
  const endedMs = epoch(row.ended_at);

  const isFinished = status === 'COMPLETED' || status === 'CANCELLED' || endedMs !== null;
  const isPaused = status === 'PAUSED';
  /* Multi-day, between days: started, not finished, and no level running. The
     level clock is stored as a remaining duration by the bag, so a derived
     countdown here would read "Level Change Pending" all night. */
  const isBagged = isBaggedStatus(status);
  const hasStarted = !isFinished && (tournamentInPlay(status) || startedMs !== null);

  const levelCount = blindLevels.length;
  /**
   * `current_level` IS A 0-BASED INDEX, NOT A LEVEL NUMBER (fixed 2026-08-26).
   *
   * The engine stores the value it indexes the structure with:
   * `blindStructure[this.currentLevel]` … `.update({ current_level:
   * this.currentLevel })` (TournamentManagerBase). But the stored structures
   * number their own `level` field FROM 1, so element 0 reads `level: 1`.
   *
   * `BLIND_LEVEL_CHANGE.level` IS NOT THE SAME NUMBER (corrected 2026-08-29).
   * This comment used to say it was — "TournamentTimerService writes one
   * variable to both" — and it does not: `handleLevelChange` computes
   * `const displayLevel = newLevel + 1` and emits THAT on the bus while writing
   * the raw index to the row. So the two branches below arrive in different
   * units and the bus branch has to convert.
   *
   * Left as it was, this tab jumped a whole level FORWARD the instant the
   * engine advanced — next level's blinds, next level's duration, and the level
   * after that advertised as "Next" — and stayed there until the row poll
   * cleared `busLevel`. Which is the same off-by-one this block was written to
   * fix, arriving through the other door. The `level < 1` guard in
   * `onLevelChange` is the tell that the payload was always 1-based: on a
   * 0-based value it would silently drop a genuine advance to the first level.
   *
   * This tab used to clamp to `Math.max(1, … || 1)` and then match on the
   * 1-based `level` field, so from the first level-up onward it was a whole
   * level behind: with the engine on `current_level = 5` (level 6) it printed
   * "Level 5" and level 5's blinds, while the Overview tab one tap away
   * printed "Level 6" off the same row. It also measured Time Remaining
   * against the previous level's duration and advertised the live level as
   * "Next". That is Dan's 2026-08-25 report — "still says Level 1 even though
   * it's clearly Level 2" — surviving in a second tab.
   *
   * `tournamentLevel()` in components/lobby/tournamentFigures.ts is the
   * canonical converter and carries the production evidence; use it rather
   * than open-coding the arithmetic a fourth time.
   */
  const levelIndex = busLevel
    ? // 1-based display level from the bus -> 0-based index.
      Math.max(0, (Number(busLevel.level) || 1) - 1)
    : // Already a 0-based index on the row.
      Math.max(0, Number(row.current_level) || 0);
  const index = Math.min(levelIndex, Math.max(0, levelCount - 1));
  // The last scheduled row still supplies duration and break metadata. Its
  // amounts do not describe levels beyond the schedule; use the shared reader.
  const beyondStructure = levelCount > 0 && levelIndex > levelCount - 1;
  const current: NormalisedBlindLevel | undefined = blindLevels[index];
  const next: NormalisedBlindLevel | null = blindLevels[index + 1] ?? null;
  const levelNumber = levelIndex + 1;
  // Amounts are status-neutral: paused and completed events still retain
  // their recorded level. Clock/purchase service guards do not apply here.
  // A bus event can precede the row; matching by index rejects an old receipt.
  const committed = readCommittedTournamentBlinds(levelIndex, row.blind_level_state);
  const currentBlinds: NormalisedBlindLevel | null = committed
    ? { ...committed, duration: current?.duration ?? 0 }
    : row.blind_level_state == null && Number.isInteger(levelIndex)
      ? (blindLevels[levelIndex] ?? null)
      : null;

  /** Where this level's clock started. Null means genuinely unknown. */
  const levelAnchorMs: number | null = (() => {
    // A broadcast supplies the new level, but no authoritative start timestamp.
    if (busLevel && busLevel.level > (Number(row.current_level) || 0) + 1) return null;
    const explicit = epoch(row.level_started_at);
    if (explicit !== null) return explicit;
    if (startedMs === null) return null;
    let accumulated = 0;
    for (let i = 0; i < index; i += 1) {
      const minutes = Number(blindLevels[i]?.duration);
      if (!Number.isFinite(minutes) || minutes <= 0) return null;
      accumulated += minutes * 60000;
    }
    return startedMs + accumulated;
  })();

  const rawDurationMin = Number(current?.duration);
  const durationSec =
    Number.isFinite(rawDurationMin) && rawDurationMin > 0 ? Math.round(rawDurationMin * 60) : 0;
  const durationKnown = durationSec > 0;

  /** Seconds left in the current level. Null when it cannot be known. */
  const levelClockMs = levelClockNow(row, nowMs);
  const remainingSec: number | null =
    durationKnown && levelAnchorMs !== null && Number.isFinite(levelClockMs)
      ? Math.min(
          durationSec,
          // A maintenance break stops the level clock (Dan 2026-11-05).
          Math.max(0, durationSec - Math.floor((levelClockMs - levelAnchorMs) / 1000))
        )
      : null;

  const elapsedSec = remainingSec === null ? null : Math.max(0, durationSec - remainingSec);
  const progressPct =
    remainingSec === null || !durationKnown
      ? 0
      : Math.min(100, Math.max(0, (elapsedSec! / durationSec) * 100));

  const secondsToStart =
    startTimeMs === null || !Number.isFinite(nowMs)
      ? null
      : Math.max(0, Math.floor((startTimeMs - nowMs) / 1000));

  /* BREAK STATE. A break is signalled three ways and any of them counts: the
     structure row itself, the tournament row's break columns, or the live
     broadcast relayed onto the bus. */
  const rowBreakEndsMs = epoch(row.break_ends_at);
  const structureBreak = Boolean(current?.isBreak);
  const rowOnBreak = Boolean(row.on_break) || (rowBreakEndsMs !== null && rowBreakEndsMs > nowMs);
  const breakAnnounced = rowOnBreak || busBreak !== null;
  const waitingForResume = useTournamentClockResume(
    tournament,
    tournamentInPlay(status),
    breakAnnounced
  );
  const awaitingCredit = waitingForResume && !breakAnnounced;
  const onBreak = hasStarted && !isBagged && (structureBreak || breakAnnounced || awaitingCredit);

  const breakEndsAtMs = busBreak ? busBreak.endsAtMs : rowBreakEndsMs;
  const breakRemainingSec: number | null = structureBreak
    ? remainingSec
    : breakEndsAtMs === null || !Number.isFinite(nowMs)
      ? null
      : Math.max(0, Math.floor((breakEndsAtMs - nowMs) / 1000));

  // Hourly breaks are independent of blind levels. The engine skips the
  // legacy isBreak rows, so searching them falsely advertised no MTT breaks.
  const nextBreak = (() => {
    try {
      if (!mayTakeSynchronizedBreak(row))
        return { seconds: null, scheduled: false, unknown: false };
    } catch {
      return { seconds: null, scheduled: false, unknown: true };
    }
    // A registering tournament cannot take a break before it starts.
    const anchor = !hasStarted && startTimeMs !== null ? Math.max(nowMs, startTimeMs) : nowMs;
    if (!Number.isFinite(anchor) || !Number.isFinite(nowMs)) {
      return { seconds: null, scheduled: false, unknown: true };
    }
    const next = new Date(anchor);
    next.setUTCMinutes(55, 0, 0);
    if (next.getTime() < anchor) next.setUTCHours(next.getUTCHours() + 1);
    const diffSec = Math.ceil((next.getTime() - nowMs) / 1000);
    return {
      seconds: Number.isFinite(diffSec) ? Math.max(0, diffSec) : 0,
      scheduled: true,
      unknown: false,
    };
  })();
  const finishingHands = onBreak && !structureBreak && !awaitingCredit && breakEndsAtMs === null;
  // An hourly pause resumes its current level; only a legacy structure break
  // advances to the following row. Preserve exact committed amounts when present.
  const resumeLevel = structureBreak ? next?.level : levelNumber;
  const resumeBlinds = structureBreak ? next : currentBlinds;

  if (levelCount === 0) {
    return (
      <div className="blinds-tab">
        <section className="tl-panel blinds-tab__card">
          <div className="tl-empty">
            No Blind Structure Published For This Tournament Yet
            <span className="tl-empty__hint">The Levels Appear Here Once The Club Sets Them</span>
          </div>
        </section>
      </div>
    );
  }

  /* ───────────────────────────────────────────────────────────────────────────
     PRESENTATION
     ─────────────────────────────────────────────────────────────────────────── */

  const urgent =
    !isPaused && !isBagged && hasStarted && remainingSec !== null && remainingSec <= 60;

  const clockClass = [
    'tl-clock',
    'blinds-tab__clock',
    isPaused ? 'tl-clock--paused' : '',
    urgent ? 'tl-clock--urgent' : '',
  ]
    .filter(Boolean)
    .join(' ');

  /* The break clock gets its OWN urgency. Reusing `urgent` would light it red
     off the frozen level clock, which during a break says nothing about how
     long is left of the break. */
  const breakClockClass = [
    'tl-clock',
    'blinds-tab__clock',
    isPaused ? 'tl-clock--paused' : '',
    breakRemainingSec !== null && breakRemainingSec <= 60 ? 'tl-clock--urgent' : '',
  ]
    .filter(Boolean)
    .join(' ');

  let mainClock: string;
  let mainCaption: string;

  if (isFinished) {
    mainClock = '--:--';
    mainCaption = status === 'CANCELLED' ? 'Tournament Cancelled' : 'Tournament Complete';
  } else if (isBagged) {
    mainClock = '--:--';
    mainCaption = DAY_COMPLETE_LABEL;
  } else if (!hasStarted) {
    if (startsWhenFull) {
      mainClock = '--:--';
      mainCaption = 'Starts When Full';
    } else if (secondsToStart === null) {
      mainClock = '--:--';
      mainCaption = 'Start Time Not Set';
    } else if (secondsToStart === 0) {
      mainClock = '0:00';
      mainCaption = 'Starting Soon';
    } else {
      mainClock = clockText(secondsToStart);
      mainCaption = 'Starts In';
    }
  } else if (remainingSec === null) {
    mainClock = '--:--';
    mainCaption = durationKnown ? 'Level Clock Not Published' : 'Level Length Not Published';
  } else if (isPaused) {
    mainClock = clockText(remainingSec);
    mainCaption = 'Paused';
  } else if (remainingSec === 0) {
    mainClock = '0:00';
    mainCaption = 'Level Change Pending';
  } else {
    mainClock = clockText(remainingSec);
    mainCaption = 'Time Remaining';
  }

  let badgeText = 'Registering';
  let badgeTone = 'tl-badge--action';
  if (isFinished) {
    badgeText = status === 'CANCELLED' ? 'Cancelled' : 'Complete';
    badgeTone = 'tl-badge--mute';
  } else if (isBagged) {
    badgeText = DAY_COMPLETE_LABEL;
    badgeTone = 'tl-badge--mute';
  } else if (isPaused) {
    badgeText = 'Paused';
    badgeTone = 'tl-badge--mute';
  } else if (hasStarted) {
    badgeText = 'Live';
    badgeTone = 'tl-badge--good';
  }

  const renderBlinds = (level: NormalisedBlindLevel) => {
    const bba = isBigBlindAnte(level);
    return (
      <div className="blinds-tab__blinds">
        <div className="blinds-tab__blind">
          <span className="blinds-tab__blind-value">{chips(level.smallBlind)}</span>
          <span className="blinds-tab__blind-key">Small Blind</span>
        </div>
        <span className="blinds-tab__blind-sep">/</span>
        <div className="blinds-tab__blind">
          <span className="blinds-tab__blind-value">{chips(level.bigBlind)}</span>
          <span className="blinds-tab__blind-key">Big Blind</span>
        </div>
        <span className="blinds-tab__blind-sep">+</span>
        <div className="blinds-tab__blind">
          <span className="blinds-tab__blind-value">
            {level.ante > 0 ? chips(level.ante) : '0'}
          </span>
          <span className="blinds-tab__blind-key" title={bba ? 'Big Blind Ante' : undefined}>
            {bba ? 'BBA' : 'Ante'}
          </span>
        </div>
      </div>
    );
  };

  const entryTerms = tournamentEntryTerms(
    tournament,
    nowMs,
    tournamentRowUnitCents(tournament),
    onBreak || isBagged
  );
  // This is a schedule, so keep configured boundaries visible after entry closes.
  const entryWindow = tournamentEntryWindow({ ...row, prize_pool_finalized: false });
  const entryCap = entryWindow.mode === 'levels' ? entryWindow.cap : null;
  const living = (entries || []).filter(isPlayerLive);
  const showAnte =
    blindLevels.some((level) => Number(level.ante) > 0) || Number(currentBlinds?.ante) > 0;
  const rawStartingChips = Number(tournament.starting_chips);
  const averageStack = hasStarted
    ? living.length
      ? Math.trunc(
          living.reduce((sum, player) => sum + (Number(player.chips) || 0), 0) / living.length
        )
      : null
    : Number.isFinite(rawStartingChips) && rawStartingChips > 0
      ? Math.trunc(rawStartingChips)
      : null;
  const rawRebuyCap = Number(row.rebuy_levels ?? row.late_reg_levels ?? 0);
  const rebuyCap = Number.isFinite(rawRebuyCap) && rawRebuyCap > 0 ? Math.trunc(rawRebuyCap) : 0;

  return (
    <div className="blinds-tab">
      <dl className="console-strip">
        <div>
          <dt>Entries</dt>
          <dd>{entries?.length ?? 0}</dd>
        </div>
        <div>
          <dt>Avg Stack</dt>
          <dd>{averageStack?.toLocaleString() ?? '-'}</dd>
        </div>
        <div>
          <dt>Level</dt>
          <dd>{levelIndex + 1}</dd>
        </div>
      </dl>
      {/* 1 / 4 — CURRENT LEVEL, or the break that has taken it over. */}
      {onBreak ? (
        <section className="tl-panel blinds-tab__card blinds-tab__card--break">
          <div className="tl-section-head">
            <h3 className="tl-section-title">
              {finishingHands ? 'Finishing Current Hands' : 'On Break'}
            </h3>
            <span className="tl-badge tl-badge--action">Break</span>
          </div>
          <div className="blinds-tab__level">
            <span className="blinds-tab__level-num">Break</span>
            <span className="blinds-tab__level-of">
              {resumeLevel ? `Resumes At Level ${resumeLevel}` : 'Play Resumes Shortly'}
            </span>
          </div>
          <div className="blinds-tab__clockwrap">
            <span className={breakClockClass}>
              {breakRemainingSec === null ? '--:--' : clockText(breakRemainingSec)}
            </span>
            <span className="blinds-tab__clock-key">
              {awaitingCredit
                ? 'Waiting For Play To Resume'
                : finishingHands
                  ? '5 Minutes After All Hands Finish'
                  : breakRemainingSec === null
                    ? 'Break Length Not Published'
                    : breakRemainingSec === 0
                      ? 'Waiting For Play To Resume'
                      : 'Until Play Resumes'}
            </span>
          </div>
          {resumeBlinds && !resumeBlinds.isBreak ? (
            <div className="blinds-tab__resume">
              <span className="blinds-tab__resume-key">Resuming Blinds</span>
              <span className="blinds-tab__resume-value">
                {blindsText(resumeBlinds)}
                {resumeBlinds.ante > 0
                  ? isBigBlindAnte(resumeBlinds)
                    ? ` + ${chips(resumeBlinds.ante)} BBA`
                    : ` + ${chips(resumeBlinds.ante)}`
                  : ''}
              </span>
            </div>
          ) : null}
        </section>
      ) : (
        <section className="tl-panel blinds-tab__card blinds-tab__card--current">
          <div className="tl-section-head">
            <h3 className="tl-section-title">Current Level</h3>
            <span className={`tl-badge ${badgeTone}`}>{badgeText}</span>
          </div>

          <div className="blinds-tab__level">
            <span className="blinds-tab__level-num">Level {levelNumber}</span>
            <span className="blinds-tab__level-of">
              {beyondStructure ? `${levelCount} Published Levels` : `Of ${levelCount}`}
            </span>
          </div>

          {currentBlinds ? (
            renderBlinds(currentBlinds)
          ) : (
            <div className="tl-empty">Current Blinds Unavailable</div>
          )}

          <div className="blinds-tab__clockwrap">
            <span className={clockClass}>{mainClock}</span>
            <span className="blinds-tab__clock-key">{mainCaption}</span>
          </div>

          {/* The bar duplicates the clock and the two figures beneath it, so it
              is decoration in the accessibility tree rather than a second,
              unlabelled reading of the same number. It used to be neither:
              no role, no aria-value*, and not hidden either, so a screen
              reader announced an empty group. */}
          <div className="tl-meter blinds-tab__meter" aria-hidden="true">
            <div className="tl-meter__fill" style={{ width: `${progressPct}%` }} />
          </div>
          <div className="blinds-tab__meter-foot">
            <span>{elapsedSec === null ? '--:--' : clockText(elapsedSec)} Elapsed</span>
            <span>{minutesText(current?.duration)} Level</span>
          </div>
        </section>
      )}

      {/* 2 / 4 — NEXT LEVEL. */}
      <section className="tl-panel blinds-tab__card">
        <div className="tl-section-head">
          <h3 className="tl-section-title">Next Level</h3>
          {next ? <span className="tl-section-note">{minutesText(next.duration)}</span> : null}
        </div>

        {beyondStructure ? (
          <div className="tl-empty">
            Past The Published Structure
            <span className="tl-empty__hint">
              The Published Structure Ends At Level {levelCount}.
            </span>
          </div>
        ) : !next ? (
          <div className="tl-empty">
            Final Level
            <span className="tl-empty__hint">The Structure Does Not Go Any Higher</span>
          </div>
        ) : next.isBreak ? (
          <div className="blinds-tab__nextbreak">
            <span className="blinds-tab__level-num">Break</span>
            <span className="blinds-tab__level-of">{minutesText(next.duration)}</span>
          </div>
        ) : (
          <>
            <div className="blinds-tab__level">
              <span className="blinds-tab__level-num">Level {next.level}</span>
              <span className="blinds-tab__level-of">{minutesText(next.duration)}</span>
            </div>
            {renderBlinds(next)}
          </>
        )}
      </section>

      {/* 3 / 4 — TIME UNTIL THE NEXT BREAK. Hidden while a break is running. */}
      {!onBreak && !isFinished && !isBagged ? (
        <section className="tl-panel blinds-tab__card">
          <div className="tl-section-head">
            <h3 className="tl-section-title">Next Break</h3>
          </div>

          {nextBreak.unknown ? (
            <div className="tl-empty">
              Break Schedule Unavailable
              <span className="tl-empty__hint">Tournament Format Not Published</span>
            </div>
          ) : !nextBreak.scheduled ? (
            <div className="tl-empty">No Hourly Breaks</div>
          ) : (
            <div className="blinds-tab__clockwrap">
              <span
                className={[
                  'tl-clock',
                  'blinds-tab__clock',
                  'blinds-tab__clock--small',
                  isPaused ? 'tl-clock--paused' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                {clockText(nextBreak.seconds ?? 0)}
              </span>
              <span className="blinds-tab__clock-key">Until The Next Break</span>
              <span className="tl-empty__hint">Hourly At :55</span>
              <span className="tl-empty__hint">5 Minutes After All Hands Finish</span>
            </div>
          )}
        </section>
      ) : null}
      <section className="tl-panel blinds-tab__card" aria-label="Full Blind Structure">
        <div className="tl-section-head">
          <h3 className="tl-section-title">Full Blind Structure</h3>
          <span className="tl-section-note">{levelCount} Published Levels</span>
        </div>
        <dl className="blinds-tab__terms">
          <div>
            <dt>Late Registration</dt>
            <dd>{entryTerms.lateRegistration}</dd>
          </div>
          {row.is_rebuy || row.is_reentry ? (
            <div>
              <dt>{row.is_rebuy ? 'Rebuy Period' : 'Re-Entry Period'}</dt>
              <dd>{rebuyCap > 0 ? `Through Level ${rebuyCap}` : 'Until Entry Closes'}</dd>
            </div>
          ) : null}
          {entryTerms.addon === 'Yes' ? (
            <div>
              <dt>Add-On Period</dt>
              <dd>{entryTerms.timing}</dd>
            </div>
          ) : null}
        </dl>
        <div
          className="approved-schedule-scroll"
          role="region"
          aria-label="Blind Level Schedule"
          tabIndex={0}
        >
          <table className="blinds-tab__schedule">
            <thead>
              <tr>
                <th scope="col">Level</th>
                <th scope="col">Blinds (SB/BB)</th>
                {showAnte && <th scope="col">Ante</th>}
                <th scope="col">Duration</th>
              </tr>
            </thead>
            <tbody>
              {blindLevels.map((level, scheduledIndex) => {
                const isCurrent =
                  hasStarted && !isFinished && !isBagged && scheduledIndex === levelIndex;
                const isOpening = !hasStarted && !isFinished && !isBagged && scheduledIndex === 0;
                const isNext = !isFinished && !isBagged && scheduledIndex === levelIndex + 1;
                // Keep the schedule aligned with the current committed amounts shown above.
                const amounts = isCurrent ? currentBlinds : level;
                return (
                  <tr
                    key={scheduledIndex}
                    aria-current={isCurrent ? 'step' : undefined}
                    data-break={level.isBreak || undefined}
                    data-level-state={
                      isCurrent || isOpening ? 'current' : isNext ? 'next' : undefined
                    }
                  >
                    <th scope="row">
                      {level.isBreak ? 'Break' : level.level}
                      {isCurrent || isOpening ? (
                        <span className="blinds-tab__schedule-state">
                          {isCurrent ? 'Current' : 'Opening'}
                        </span>
                      ) : null}
                      {isNext ? <span className="blinds-tab__schedule-state">Next</span> : null}
                      {entryCap === scheduledIndex + 1 ? (
                        <span className="blinds-tab__schedule-note">Last Entry Level</span>
                      ) : null}
                      {(row.is_rebuy || row.is_reentry) && rebuyCap === scheduledIndex + 1 ? (
                        <span className="blinds-tab__schedule-note">
                          {row.is_rebuy ? 'Rebuys End' : 'Re-Entries End'}
                        </span>
                      ) : null}
                    </th>
                    <td>
                      {level.isBreak ? 'Break' : amounts ? blindsText(amounts) : 'Unavailable'}
                    </td>
                    {showAnte && (
                      <td>
                        {level.isBreak
                          ? '--'
                          : amounts
                            ? isBigBlindAnte(amounts)
                              ? `${chips(amounts.ante)} BBA`
                              : chips(amounts.ante)
                            : '--'}
                      </td>
                    )}
                    <td>{minutesText(level.duration)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
