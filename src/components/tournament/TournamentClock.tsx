/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  TOURNAMENT CLOCK — Full-Screen Projector-Ready Display
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Shows real-time tournament clock with:
 * - Current blind level SB/BB/ante
 * - Countdown timer to next level (MM:SS)
 * - Next level preview
 * - Players remaining, avg stack, total chips
 * - Break mode with countdown
 * - Sound alerts on level change
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { formatDuration as formatTime } from '@/lib/date';
import { serverNow } from '../../utils/serverClock';
import { useMasterBusSubscription } from '../../hooks/useMasterBusSubscription';
import { tournamentTimerService } from '../../services/TournamentTimerService';
import { tournamentService } from '../../services/TournamentService';
import { supabase } from '../../lib/supabase';
import { masterBus } from '../../core/MasterBus';
import './TournamentClock.css';
import { reportError } from '../../utils/errorReporter';
import { exactChips } from '../../utils/format';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

interface TournamentClockProps {
  tournamentId: string;
  /** Compact mode for embedding in tournament detail pages */
  compact?: boolean;
  /** Full-screen projector mode */
  fullscreen?: boolean;
}

interface ClockState {
  currentLevel: number;
  smallBlind: number | null;
  bigBlind: number | null;
  ante: number | null;
  nextSmallBlind: number;
  nextBigBlind: number;
  nextAnte: number;
  timeRemaining: number;
  isBreak: boolean;
  breakTimeRemaining: number;
  playersRemaining: number;
  /** Total entries. Shown next to the remaining count so "12 / 48" reads as
   *  a real field, and so a busted field is visibly a busted field. */
  entrants: number;
  averageStack: number;
  totalChips: number;
  tournamentName: string;
  isPaused: boolean;
  /**
   * WHEN THE BREAK ENDS, IN WALL-CLOCK MS. Replaces the old `breakStartTime`
   * plus `breakDurationSeconds` pair (2026-08-27).
   *
   * `breakStartTime` was an anchor the client stamped with its OWN `Date.now()`
   * and then counted a seeded duration from, because the end was assumed rather
   * than known. Two things followed. The countdown could not survive a reload —
   * there was no anchor to restore — and it could not be right even when it did
   * run: `pauseForBreak` broadcasts one estimated end, then
   * `beginBreakCountdown` writes the REAL `break_ends_at` afterwards, so the
   * assumed five minutes expired up to two minutes before play resumed.
   *
   * An absolute instant fixes both. It is `tournaments.break_ends_at` (or the
   * `breakEndsAt` / `resumeAt` the break broadcast carries), it survives a
   * reload because it is persisted, and it cannot drift because nothing
   * decrements it — `breakTimeRemaining` is subtraction, done at render.
   *
   * null = on a break whose end is not yet stamped (the gap between
   * `tournament_break` and `tournament_break_started`). The overlay shows BREAK
   * with no clock rather than inventing one.
   */
  breakEndsAtMs?: number | null;
}

/** Epoch ms, or null for absent/unparseable. Never NaN, never a silent zero. */
function epochMs(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const t = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

/** Seconds left until `endsAtMs`, floored at 0. 0 when there is no deadline. */
function secondsUntil(endsAtMs: number | null | undefined): number {
  if (endsAtMs === null || endsAtMs === undefined) return 0;
  return Math.max(0, Math.floor((endsAtMs - serverNow()) / 1000));
}

/**
 * Formats average stack in big blinds, truncated to 1 decimal place (never
 * rounded up), or a double hyphen when the average stack or big blind is unknown.
 */
export function formatAverageStackBB(averageStack: number, bigBlind: number | null): string {
  if (
    bigBlind === null ||
    !Number.isFinite(bigBlind) ||
    bigBlind <= 0 ||
    !Number.isFinite(averageStack) ||
    averageStack <= 0
  ) {
    return '--';
  }
  const tenths = Math.trunc((averageStack * 10) / bigBlind);
  return `${(tenths / 10).toFixed(1)} BB`;
}

/** Returns true when a level posts a Big Blind Ante (ante > 0 && ante === bigBlind). */
export function isBigBlindAnteLevel(ante: number | null, bigBlind: number | null): boolean {
  return (
    ante !== null &&
    bigBlind !== null &&
    Number.isFinite(ante) &&
    Number.isFinite(bigBlind) &&
    ante > 0 &&
    bigBlind > 0 &&
    ante === bigBlind
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════

const TournamentClockForEvent: React.FC<TournamentClockProps> = ({
  tournamentId,
  compact = false,
  fullscreen = false,
}) => {
  const [clock, setClock] = useState<ClockState>({
    currentLevel: 1,
    smallBlind: null,
    bigBlind: null,
    ante: null,
    nextSmallBlind: 50,
    nextBigBlind: 100,
    nextAnte: 0,
    timeRemaining: 900,
    isBreak: false,
    breakTimeRemaining: 0,
    playersRemaining: 0,
    entrants: 0,
    averageStack: 0,
    totalChips: 0,
    tournamentName: '',
    isPaused: false,
    breakEndsAtMs: null,
  });

  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const refreshSequenceRef = useRef(0);
  const deferredRefreshRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshPendingRef = useRef(false); // guard against multiple 0-hit refreshes
  const [isFullscreen, setIsFullscreen] = useState(fullscreen);

  // ── Load tournament data and start clock tick ──
  const refreshState = useCallback(async () => {
    const sequence = ++refreshSequenceRef.current;
    try {
      const tournament = await tournamentService.getTournament(tournamentId);
      if (!tournament || sequence !== refreshSequenceRef.current) return;

      const levelState = tournamentService.getCurrentLevelState(tournament);
      const timerState = tournamentTimerService.getTimerState(tournamentId);

      // ── Live field stats ──────────────────────────────────────────────
      // FIX 2026-08-15: every number in this footer was wrong once a single
      // player busted.
      //
      //   playersRemaining = tournament.current_players
      //
      // `current_players` is the ENTRY count. It is incremented by
      // fn_register_for_tournament and decremented only by UNregistration;
      // no elimination path touches it (the server itself calls it
      // `totalEntries` -- TournamentManagerEliminations.ts). So the clock
      // showed the starting field for the whole tournament. Measured against
      // production while writing this: "Union Mystery Bounty (PLO5)" was down
      // to its last player and the clock read 21; "Late Night PKO" had 4 left
      // and read 20.
      //
      // Worse, both other stats were derived from it:
      //   totalChips   = starting_chips * playersRemaining   (ignores every
      //                  chip won, lost, rebought or added on)
      //   averageStack = totalChips / playersRemaining       (algebraically
      //                  ALWAYS starting_chips -- a constant, displayed as if
      //                  it were live. The same tournament above showed 8,000
      //                  when the real average stack was 168,700.)
      //
      // Count and sum the actual seats instead. This read is the authoritative
      // one; the 30s refresh below re-runs it.
      //
      // This used to claim tournament_players was in the realtime publication
      // and that the subscription kept it current "between the 15s polls". Both
      // halves were wrong. tournament_players is NOT published - 25,280,935
      // writes, the most written table on the platform, which is precisely why
      // the 2026-09-06 trim keeps it out - so the subscription below delivers
      // nothing. And the poll beside it is 30s, not 15s.
      let playersRemaining = tournament.current_players || 0;
      let entrants = tournament.current_players || 0;
      let totalChips = (tournament.starting_chips || 0) * playersRemaining;
      let averageStack = tournament.starting_chips || 0;

      const { data: seatRows, error: seatErr } = await supabase
        .from('tournament_players')
        .select('chips, status')
        .eq('tournament_id', tournamentId);

      if (sequence !== refreshSequenceRef.current) return;

      if (seatErr) {
        // Fall back to the (stale) tournament row rather than showing zeros.
        reportError(seatErr, 'TournamentClock.Seat_stats_failed');
      } else if (seatRows) {
        const alive = seatRows.filter((r: { status?: string }) => r.status === 'playing');
        entrants = seatRows.length || entrants;
        playersRemaining = alive.length;
        totalChips = alive.reduce(
          (sum: number, r: { chips?: number }) => sum + (Number(r.chips) || 0),
          0
        );
        // Whole chips, truncated, never rounded up (Dan 2026-11-14).
        averageStack = playersRemaining > 0 ? Math.trunc(totalChips / playersRemaining) : 0;
      }

      /**
       * ═══════════════════════════════════════════════════════════════════════
       *  THE BREAK IS A COLUMN, NOT AN EVENT (2026-08-27)
       * ═══════════════════════════════════════════════════════════════════════
       *
       * The two lines below used to read, in full:
       *
       *     isBreak: false, // Will be updated via BREAK_START event
       *     breakTimeRemaining: 0,
       *
       * and this function runs on mount AND on a 30-second interval. So break
       * state existed only for a client that happened to be connected at the
       * instant one broadcast went out, and even that client had it ERASED
       * within thirty seconds by its own poll. Reload, reconnect, or arrive
       * mid-break and you saw an ordinary tournament clock counting a level
       * down while no cards were being dealt anywhere.
       *
       * `tournaments.on_break` and `tournaments.break_ends_at` have been
       * written by TournamentManagerBase the whole time (pauseForBreak,
       * beginBreakCountdown, clearPersistedBreak). Nothing in src/ read them.
       * They are the state; the broadcasts are only a fast path to it.
       *
       * `break_ends_at > now` on its own is enough to be on a break: a
       * tournament that ENDS on a break can leave `on_break` true with nothing
       * alive to clear it, so the expiring timestamp is what makes a stale flag
       * self-correct.
       */
      const breakEndsAtMs = epochMs(
        (tournament as { break_ends_at?: string | null }).break_ends_at
      );
      const onBreak =
        Boolean((tournament as { on_break?: boolean | null }).on_break) ||
        (breakEndsAtMs !== null && breakEndsAtMs > serverNow());

      setClock({
        currentLevel: levelState.levelIndex + 1,
        smallBlind: levelState.currentLevel?.smallBlind ?? null,
        bigBlind: levelState.currentLevel?.bigBlind ?? null,
        ante: levelState.currentLevel?.ante ?? null,
        nextSmallBlind: levelState.nextLevel?.smallBlind || 0,
        nextBigBlind: levelState.nextLevel?.bigBlind || 0,
        nextAnte: levelState.nextLevel?.ante || 0,
        timeRemaining: Number.isFinite(levelState.timeRemainingSeconds)
          ? Math.max(0, Math.floor(levelState.timeRemainingSeconds))
          : 0,
        isBreak: onBreak,
        breakTimeRemaining: onBreak ? secondsUntil(breakEndsAtMs) : 0,
        playersRemaining,
        entrants,
        averageStack,
        totalChips,
        tournamentName: tournament.name || 'Tournament',
        isPaused: timerState?.isPaused || false,
        breakEndsAtMs: onBreak ? breakEndsAtMs : null,
      });
    } catch (err) {
      reportError(err, 'TournamentClock.Refresh_error');
    }
  }, [tournamentId]);

  // ── Client-side countdown tick ──
  useEffect(() => {
    let disposed = false;
    refreshState();

    // Tick every second for smooth countdown
    tickRef.current = setInterval(() => {
      if (disposed) return;
      setClock((prev) => {
        /* On a break: recompute from the ABSOLUTE end instant. Nothing is
           decremented, so a throttled background tab cannot accumulate drift —
           it can only render one second late. The old arithmetic counted a
           seeded 300 assumed seconds from a client-stamped start, which is both
           the drift and the two-minutes-early zero. A break whose end is not
           stamped yet (the :55 last-hand window) shows no clock at all rather
           than an invented one. */
        if (prev.isBreak) {
          return {
            ...prev,
            breakTimeRemaining: secondsUntil(prev.breakEndsAtMs),
          };
        }
        // Normal level countdown
        const next = Math.max(0, prev.timeRemaining - 1);
        // When countdown hits 0, trigger an immediate DB refresh to advance level
        if (next === 0 && prev.timeRemaining > 0 && !refreshPendingRef.current && !disposed) {
          refreshPendingRef.current = true;
          if (deferredRefreshRef.current) clearTimeout(deferredRefreshRef.current);
          // Small delay to let the server state settle (blind check is 30s granularity)
          deferredRefreshRef.current = setTimeout(() => {
            deferredRefreshRef.current = null;
            refreshPendingRef.current = false;
            if (!disposed) refreshState();
          }, 1500);
        }
        return {
          ...prev,
          timeRemaining: next,
        };
      });
    }, 1000);

    // Full refresh from DB every 30s
    const refreshInterval = setInterval(() => {
      if (disposed || document.hidden) return;
      refreshState();
    }, 30_000);

    // Eliminations and chip movements SHOULD reach the clock immediately rather
    // than up to 30s later, and this subscription is how that was meant to
    // happen. It does not happen: tournament_players is not in the
    // supabase_realtime publication, so this channel joins, reports SUBSCRIBED
    // and receives nothing. Until a scoped carrier exists, the 30s refresh
    // above is the ONLY thing moving the field count and average stack, and the
    // TOURNAMENT_UPDATED handler below only fires for actions taken in THIS
    // tab - every masterBus emitter of it is local except the
    // game_management_events bridge, which is unpublished too.
    //
    // The subscription is kept rather than deleted because the handler takes no
    // payload (it just re-runs the authoritative read), so it is correct for
    // any future carrier without modification.
    const channelKey = `clock-players-${tournamentId}`;
    let hasSubscribedOnce = false;
    const channel = masterBus.getOrCreateChannel(channelKey);
    channel
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'tournament_players',
          filter: `tournament_id=eq.${tournamentId}`,
        },
        () => {
          if (!disposed) refreshState();
        }
      )
      .subscribe((status: string, err?: Error) => {
        if (disposed) return;
        if (status === 'SUBSCRIBED') {
          if (hasSubscribedOnce) {
            refreshState();
          }
          hasSubscribedOnce = true;
        }
        // The 30s poll above is the backstop, so a dead channel degrades
        // rather than breaks. Still report it.
        if (status === 'CHANNEL_ERROR' && err) {
          reportError(err?.message || err, 'TournamentClock.Realtime_channel_error');
        }
      });

    return () => {
      disposed = true;
      ++refreshSequenceRef.current;
      if (deferredRefreshRef.current) clearTimeout(deferredRefreshRef.current);
      deferredRefreshRef.current = null;
      refreshPendingRef.current = false;
      if (tickRef.current) clearInterval(tickRef.current);
      tickRef.current = null;
      clearInterval(refreshInterval);
      masterBus.removeRegisteredChannel(channelKey, channel);
    };
  }, [refreshState, tournamentId]);

  // ── Fullscreen / projector keyboard shortcuts (`F` toggles, `Escape` exits) ──
  useEffect(() => {
    if (compact) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        setIsFullscreen((prev) => !prev);
      } else if (event.key === 'Escape') {
        setIsFullscreen((prev) => (prev ? false : prev));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [compact]);

  // ── Listen for tournament update bus events ──
  useMasterBusSubscription('TOURNAMENT_UPDATED', (payload: any) => {
    if (payload?.tournamentId === tournamentId) {
      refreshState();
    }
  });
  // Instant blind-level update (no DB round-trip latency)
  useMasterBusSubscription('BLIND_LEVEL_CHANGE', (payload: any) => {
    if (payload?.tournamentId === tournamentId) {
      setClock((prev) => ({
        ...prev,
        /**
         * NO `+ 1`: THE PAYLOAD IS ALREADY THE DISPLAY LEVEL (2026-08-29).
         *
         * `clock.currentLevel` is rendered raw as `LEVEL {n}` and the DB path
         * above converts for itself (`levelState.levelIndex + 1`), so this fast
         * path has to arrive at the same convention. It used to add one on the
         * stated grounds that "BLIND_LEVEL_CHANGE.level is the identical value
         * stored in tournaments.current_level". It is not.
         * TournamentTimerService.handleLevelChange computes
         * `const displayLevel = newLevel + 1`, writes the raw index to the row
         * and emits the DISPLAY level here.
         *
         * So the 2026-08-26 fix corrected a clock that flashed one level
         * BACKWARDS into a clock that flashes one level FORWARD — LEVEL 6 ->
         * LEVEL 7 on the projector in front of the room — for the same window,
         * between the advance and the next `refreshState()`. Same shape, other
         * direction, which is why it read as a fix. See MasterBus's
         * BLIND_LEVEL_CHANGE for the contract, now written down.
         */
        currentLevel: Math.max(1, Number(payload.level) || 1),
        smallBlind: payload.smallBlind,
        bigBlind: payload.bigBlind,
        ante: payload.ante,
        isBreak: false, // Clear break status on new level
        breakTimeRemaining: 0,
        breakEndsAtMs: null,
      }));
      // Also do a full refresh to get timeRemaining for the new level
      refreshState();
    }
  });
  // Listen for break start/end events (handle both event name variants)
  // TournamentEngine emits TOURNAMENT_BREAK / TOURNAMENT_BREAK_END
  // TournamentTimerService emits BREAK_START / BREAK_END
  const handleBreakStart = useCallback(
    (payload: any) => {
      if (payload?.tournamentId !== tournamentId) return;
      // A read begun before this event cannot replace its newer break state.
      ++refreshSequenceRef.current;
      /**
       * ABSOLUTE FIRST, DURATION ONLY AS A LAST RESORT.
       *
       * The engine sends `breakEndsAt` (pauseForBreak, beginBreakCountdown)
       * and `resumeAt`; a duration is what is left when neither travelled. A
       * duration is also what this handler used to take unconditionally, which
       * is why the countdown could not agree with the second broadcast — the
       * one carrying the REAL end — that follows the first.
       */
      const endsAtMs =
        epochMs(payload?.breakEndsAt) ??
        epochMs(payload?.resumeAt) ??
        epochMs(payload?.break_ends_at) ??
        (Number(payload?.durationMinutes) > 0
          ? serverNow() + Number(payload.durationMinutes) * 60_000
          : null);
      setClock((prev) => ({
        ...prev,
        isBreak: true,
        /* The :55 announcement carries no end, the countdown-start event does.
           Never let the announcement erase an end already known. */
        breakEndsAtMs: endsAtMs ?? prev.breakEndsAtMs ?? null,
        breakTimeRemaining: secondsUntil(endsAtMs ?? prev.breakEndsAtMs),
      }));
    },
    [tournamentId]
  );
  const handleBreakEnd = useCallback(
    (payload: any) => {
      if (payload?.tournamentId === tournamentId) {
        setClock((prev) => ({
          ...prev,
          isBreak: false,
          breakTimeRemaining: 0,
          breakEndsAtMs: null,
        }));
        refreshState();
      }
    },
    [tournamentId, refreshState]
  );
  useMasterBusSubscription('TOURNAMENT_BREAK', handleBreakStart);
  useMasterBusSubscription('BREAK_START', handleBreakStart);
  useMasterBusSubscription('TOURNAMENT_BREAK_END', handleBreakEnd);
  useMasterBusSubscription('BREAK_END', handleBreakEnd);

  // ── Chip count, exact: never K/M (Dan 2026-11-13) ──
  const formatChips = (n: number | null): string => (n === null ? '-' : exactChips(n));

  const isCurrentBba = isBigBlindAnteLevel(clock.ante, clock.bigBlind);
  const isNextBba = isBigBlindAnteLevel(clock.nextAnte, clock.nextBigBlind);
  const avgStackBB = formatAverageStackBB(clock.averageStack, clock.bigBlind);

  // ── Timer urgency class ──
  const timerClass =
    clock.timeRemaining <= 30
      ? 'tc-timer--danger'
      : clock.timeRemaining <= 120
        ? 'tc-timer--warning'
        : '';

  const wrapperClass = [
    'tournament-clock',
    compact ? 'tc--compact' : '',
    isFullscreen ? 'tc--fullscreen' : '',
    clock.isBreak ? 'tc--break' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={wrapperClass}>
      {/* ── Header ── */}
      <div className="tc-header">
        <h2 className="tc-name">{clock.tournamentName}</h2>
        {!compact && (
          <button
            type="button"
            className="tc-fullscreen-btn"
            onClick={() => setIsFullscreen((prev) => !prev)}
            title={isFullscreen ? 'Exit Fullscreen (F)' : 'Enter Fullscreen (F)'}
            aria-label={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
          >
            {isFullscreen ? '⊟' : '⊞'}
          </button>
        )}
      </div>

      {/* ── Break Mode ── */}
      {clock.isBreak && (
        <div className="tc-break-overlay">
          <span className="tc-break-icon">◇</span>
          <span className="tc-break-text">BREAK</span>
          {clock.breakTimeRemaining > 0 && (
            <span className="tc-break-timer">{formatTime(clock.breakTimeRemaining)}</span>
          )}
        </div>
      )}

      {/* ── Main Clock Display ── */}
      {!clock.isBreak && (
        <>
          <div className="tc-level-badge">LEVEL {clock.currentLevel}</div>

          <div className="tc-blinds">
            <div className="tc-blind-group">
              <span className="tc-blind-label">SB</span>
              <span className="tc-blind-value">{formatChips(clock.smallBlind)}</span>
            </div>
            <span className="tc-blind-separator">/</span>
            <div className="tc-blind-group">
              <span className="tc-blind-label">BB</span>
              <span className="tc-blind-value">{formatChips(clock.bigBlind)}</span>
            </div>
            {(clock.ante ?? 0) > 0 && (
              <>
                <span className="tc-blind-separator">+</span>
                <div className="tc-blind-group">
                  <span className="tc-blind-label" title={isCurrentBba ? 'Big Blind Ante' : 'Ante'}>
                    {isCurrentBba ? 'BBA' : 'ANTE'}
                  </span>
                  <span className="tc-blind-value tc-ante-value">{formatChips(clock.ante)}</span>
                </div>
              </>
            )}
          </div>

          {/* ── Countdown Timer ── */}
          <div className={`tc-timer ${timerClass}`}>
            <span className="tc-timer-value">{formatTime(clock.timeRemaining)}</span>
          </div>

          {/* ── Next Level Preview ── */}
          {clock.nextSmallBlind > 0 && (
            <div className="tc-next-level">
              <span className="tc-next-label">NEXT</span>
              <span className="tc-next-blinds">
                {formatChips(clock.nextSmallBlind)}/{formatChips(clock.nextBigBlind)}
                {clock.nextAnte > 0 &&
                  (isNextBba
                    ? ` +${formatChips(clock.nextAnte)} BBA`
                    : ` +${formatChips(clock.nextAnte)}`)}
              </span>
            </div>
          )}
        </>
      )}

      {/* ── Stats Footer ── */}
      {!compact && (
        <div className="tc-stats">
          <div className="tc-stat">
            <span className="tc-stat-icon">◉</span>
            <span className="tc-stat-value">
              {clock.playersRemaining}
              {clock.entrants > 0 && <span className="tc-stat-of"> / {clock.entrants}</span>}
            </span>
            <span className="tc-stat-label">Remaining</span>
          </div>
          <div className="tc-stat">
            <span className="tc-stat-icon">▦</span>
            <span className="tc-stat-value">{formatChips(clock.averageStack)}</span>
            <span className="tc-stat-subvalue" data-testid="tc-avg-stack-bb">
              {avgStackBB}
            </span>
            <span className="tc-stat-label">Avg Stack</span>
          </div>
          <div className="tc-stat">
            <span className="tc-stat-icon">▦</span>
            <span className="tc-stat-value">{formatChips(clock.totalChips)}</span>
            <span className="tc-stat-label">Total Chips</span>
          </div>
        </div>
      )}
    </div>
  );
};

// A selected event owns every clock snapshot, timer and subscription. Remount
// that owner before painting another event, even when its first read is pending.
export const TournamentClock: React.FC<TournamentClockProps> = (props) => (
  <TournamentClockForEvent key={props.tournamentId} {...props} />
);

export default TournamentClock;
