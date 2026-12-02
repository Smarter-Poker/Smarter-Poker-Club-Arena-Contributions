/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * ⏸️ TOURNAMENT BREAK SCREEN — Break Timer Overlay
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Full-screen overlay during tournament breaks:
 * - Countdown timer
 * - Current standings
 * - Badge level info
 * - Average stack display
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useMasterBusBroadcastChannel } from '../../hooks/useMasterBusBroadcastChannel';
import { serverNow } from '../../utils/serverClock';
import { supabase } from '../../lib/supabase';
import { tournamentChipRanks } from '../../utils/tournamentChipRanks';
import { readTournamentStandings } from '../../services/readTournamentStandings';
import { subscribeTournamentStandings } from '../../services/tournamentStandingsUpdates';
import { runWithRequestDeadline } from '../../utils/requestDeadline';
import { reportError } from '../../utils/errorReporter';
import { SpadeConsole } from '../console/SpadeConsole';
import { TournamentHourVpip } from './TournamentHourVpip';
import { readCommittedTournamentBlinds } from '../../utils/committedTournamentBlinds';
import { parseJsonCached } from '../../utils/parseJsonCached';
import { compactChips } from '../../utils/format';
import { displayTotalPool } from '../../utils/tournamentPrizeFunding';
import { titleCase } from '../../utils/titleCase';
import {
  breakConsoleTitle,
  breakCountdownLabel,
  breakMiniState,
  breakWaitingLabel,
} from './breakScreenCopy';
import { hasShareSheet, shareButtonLabel, shareLink, tournamentShareUrl } from '../../lib/share';
import { useTournamentSenderInviteCode } from '../../hooks/useSenderInviteCode';
import './TournamentBreakScreen.css';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export interface TournamentPlayer {
  playerId: string;
  playerName: string;
  avatar?: string;
  stack: number;
  rank: number;
  isCurrentUser?: boolean;
}

export interface BlindLevel {
  level: number;
  smallBlind: number;
  bigBlind: number;
  ante?: number;
  /**
   * OPTIONAL since 2026-08-27. The server's break payload has never carried
   * it (pauseForBreak broadcasts smallBlind, bigBlind and ante only), so
   * declaring it required did not make it present — it just meant the
   * component divided by `undefined` and rendered NaN into the progress ring
   * and the bar width on every single break. Nothing in this screen reads it
   * any more; the break's own length drives the progress.
   */
  duration?: number; // minutes
}

export interface TournamentBreakScreenProps {
  isVisible: boolean;
  /** Public notice for every player, including those who already purchased. */
  addOnNotice?: { cost: number; chips: number; asset?: 'chips' | 'diamonds' };
  /** The owning table canvas, so the minimized clock never covers its action bar. */
  tableAnchorRef?: React.RefObject<HTMLElement | null>;
  breakTimeRemaining: number; // seconds
  /**
   * THE BREAK HAS TWO PHASES AND THE SCREEN MUST SAY WHICH (2026-08-27).
   *
   * At :55 the server announces the LAST HAND. The five minutes do not start
   * until every table of THIS tournament has finished it (Dan 2026-10-25:
   * every tournament starts and stops its own five minutes), which is why a
   * break runs a little over five minutes end to end. The server deliberately
   * writes `break_ends_at` as NULL for that window.
   *
   * This screen used to be handed a flat 300 seconds at :55 and count it down
   * locally, so it hit 0:00 up to two minutes BEFORE play resumed and then sat
   * frozen at 0:00 under a full-screen opaque overlay. 'last_hand' renders the
   * honest thing instead: the break has started, the clock has not.
   */
  phase?: 'last_hand' | 'counting_down';
  /**
   * THE CARD WAITS FOR THIS TABLE'S OWN HAND (Dan 2026-11-01): "THE TOURNAMENT
   * BREAK CARD SHOULD NOT POP UP UNTIL THE HAND AT THE CURRENT TABLE IS
   * FINISHED, IT LITERALLY POPPED UP ON MY TABLE WHILE THERE WAS STILL A HAND
   * IN PROGRESS" and "FIRST CARD SHOULD ONLY APPEAR WHEN THE TABLE HAS
   * FINISHED ITS HAND AND IS WAITING FOR THE OTHER TABLE TO FINISH ... A
   * SMALLER POP UP SHOULD APPEAR". True while THIS table still has a hand in
   * play: during the last-hand window the full card stays down and a small
   * corner pill says the break (or add-on period) starts when every table
   * finishes. Once the countdown is running the engine has already parked
   * every table, so the full card shows regardless.
   */
  heroHandLive?: boolean;
  /**
   * Opens the add-on purchase offer (the same confirmed, price-bound modal the
   * persisted window uses). Rendered as the card's Add On button whenever an
   * add-on notice is up (Dan 2026-11-01: "WHERE IS THE ACTUAL 'ADD ON BUTTON'
   * ON THE CARD?! THERE IS NO WAY TO ACTUALLY ADD ON").
   */
  onAddOn?: () => void;
  /**
   * Absolute end of the break, epoch ms, once the countdown has actually
   * started. Preferred over breakTimeRemaining when present: an absolute
   * instant survives a backgrounded tab, a slow render and a missed tick,
   * where a local decrement silently drifts.
   */
  breakEndsAtMs?: number | null;
  tournamentName: string;
  /**
   * THE SCREEN READS ITS OWN FACTS (final sweep 2026-09-08). TableModalsLayer
   * used to hand this `currentLevel={0}`, `topPlayers={[]}`, `prizePool={0}`
   * and no `myPlayer`, so every break announced "Coming Next: Level 1", a
   * prize pool of 0, an empty leader board and no hero line - on every
   * tournament, all the way to the final table. Given the tournament id the
   * screen reads the level, the pool, the field and the top stacks from the
   * same complete field and committed-event updates as the HUD. Every prop
   * below stays as an override for a caller that already knows better.
   */
  tournamentId?: string | null;
  /** The hero, to mark their line in the leaders and fill "Your Status". */
  heroUserId?: string | null;
  /** 0-based array index, as `tournaments.current_level` is stored. */
  currentLevel?: number;
  nextLevel?: BlindLevel | null;
  playersRemaining?: number;
  totalPlayers?: number;
  averageStack?: number;
  topPlayers?: TournamentPlayer[];
  myPlayer?: TournamentPlayer;
  prizePool?: number;
  currency?: string;
  onDismiss?: () => void;
  /** Tables of this tournament still finishing their last hand (Dan 2026-11-07). */
  tablesFinishing?: number | null;
  /** The break overlaps the daily engine update and ends when it ends. */
  extendedForDailyUpdate?: boolean;
}

// ═══════════════════════════════════════════════════════════════════════════════
// UTILITIES
// ═══════════════════════════════════════════════════════════════════════════════

function formatTime(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.trunc(seconds)) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

// This is the break summary, outside the felt. Full amounts remain available
// on the value's title; compactChips floors rather than overstating a stack.
function formatStack(amount: number): string {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return '--';
  return compactChips(amount);
}

function safeWholeChips(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════

export function TournamentBreakScreen({
  isVisible,
  addOnNotice,
  tableAnchorRef,
  breakTimeRemaining,
  phase = 'counting_down',
  heroHandLive = false,
  onAddOn,
  breakEndsAtMs = null,
  tournamentName,
  tournamentId = null,
  heroUserId = null,
  currentLevel: currentLevelProp,
  nextLevel,
  playersRemaining: playersRemainingProp,
  totalPlayers: totalPlayersProp,
  averageStack: averageStackProp,
  topPlayers: topPlayersProp,
  myPlayer: myPlayerProp,
  prizePool: prizePoolProp,
  currency = '',
  onDismiss,
  tablesFinishing = null,
  extendedForDailyUpdate = false,
}: TournamentBreakScreenProps) {
  const [minimized, setMinimized] = useState(false);
  useEffect(() => {
    if (isVisible) setMinimized(false);
  }, [isVisible, tournamentId, !!addOnNotice, breakEndsAtMs]);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const sharing = useRef(false);
  const [shareMessage, setShareMessage] = useState('');
  const [shareFallbackUrl, setShareFallbackUrl] = useState('');
  /* The link carries the sender's club code (2026-11-22), read while the
     break screen is up so the tap goes straight to the share sheet. */
  const shareInviteCode = useTournamentSenderInviteCode({ tournamentId }, heroUserId, isVisible);
  const shareTournament = async () => {
    if (sharing.current) return;
    if (!tournamentId) {
      setShareMessage('Tournament Link Unavailable');
      return;
    }
    sharing.current = true;
    setShareMessage('');
    setShareFallbackUrl('');
    const url = tournamentShareUrl(tournamentId, { inviteCode: shareInviteCode });
    try {
      /* src/lib/share.ts: sheet, then clipboard, then the link itself on
         screen. A sheet that refuses no longer ends the tap. */
      const outcome = await shareLink({
        source: 'TournamentBreakScreen.share',
        title: tournamentName,
        url,
      });
      if (!mountedRef.current) return;
      if (outcome === 'copied') setShareMessage('Tournament Link Copied');
      else if (outcome === 'failed') {
        setShareMessage('Could Not Share Tournament. Copy The Link Below.');
        setShareFallbackUrl(url);
      }
    } finally {
      sharing.current = false;
    }
  };

  const [factsFailed, setFactsFailed] = useState(false);

  /* One owned read at a time; events during a read require a fresh trailing read. */
  const [facts, setFacts] = useState<{
    scope: string;
    currentLevel: number | null;
    blinds: BlindLevel | null;
    prizePool: number;
    playersRemaining: number;
    totalPlayers: number;
    addOnsTaken: number;
    averageStack: number;
    topPlayers: TournamentPlayer[];
    myPlayer?: TournamentPlayer;
    heroIsEntrant: boolean;
  } | null>(null);
  const refreshFacts = useRef<(() => void) | null>(null);
  const [addOnFeedFailed, setAddOnFeedFailed] = useState(false);
  useMasterBusBroadcastChannel({
    channelName:
      isVisible && addOnNotice && tournamentId ? `tournament-purchases:${tournamentId}` : null,
    event: 'purchase_committed',
    private: true,
    onPayload: () => refreshFacts.current?.(),
    onSubscriptionStatus: (status) => {
      if (status === 'SUBSCRIBED') {
        setAddOnFeedFailed(false);
        refreshFacts.current?.();
      }
    },
    onSubscriptionError: () => setAddOnFeedFailed(true),
  });
  const factsScope = JSON.stringify([
    tournamentId,
    heroUserId,
    isVisible,
    phase,
    !!addOnNotice,
    breakEndsAtMs,
  ]);
  useEffect(() => {
    if (!isVisible || !tournamentId) return;
    let mounted = true;
    const controller = new AbortController();
    setFacts(null);
    setFactsFailed(false);
    let inFlight = false;
    let pending = false;
    const load = async () => {
      if (!mounted) return;
      if (inFlight) {
        pending = true;
        return;
      }
      inFlight = true;
      pending = false;
      try {
        const [tRes, pRes] = await Promise.all([
          runWithRequestDeadline(
            (signal) =>
              supabase
                .from('tournaments')
                .select(
                  'current_level, blind_level_state, blind_structure, prize_pool, guaranteed_prize, bounty_pool, total_rake, prize_pool_finalized, current_players, max_players'
                )
                .eq('id', tournamentId)
                .abortSignal(signal)
                .maybeSingle(),
            { signal: controller.signal }
          ),
          readTournamentStandings(
            tournamentId,
            'id, user_id, username, chips, status, add_on',
            false,
            controller.signal
          ),
        ]);
        // Publish progress even while purchases queue the next read. Reads are
        // serialized; only an obsolete effect owner must discard its answer.
        if (!mounted) return;
        if (tRes.error || pRes.error || !tRes.data || !pRes.data) {
          setFacts(null);
          setFactsFailed(true);
          reportError(
            tRes.error ?? pRes.error ?? new Error('Tournament Standings Unavailable'),
            'TournamentBreakScreen.load',
            { tournamentId }
          );
          return;
        }
        const t = (tRes.data ?? {}) as {
          current_level?: number | null;
          blind_level_state?: unknown;
          blind_structure?: unknown;
          prize_pool?: number | string | null;
          guaranteed_prize?: number | string | null;
          bounty_pool?: number | string | null;
          total_rake?: number | string | null;
          prize_pool_finalized?: boolean | null;
          current_players?: number | null;
          max_players?: number | null;
        };
        const active = (
          (pRes.data ?? []) as Array<{
            user_id?: string;
            username?: string | null;
            chips?: number | null;
            status?: string;
          }>
        )
          .filter((r) => r.status === 'playing' || r.status === 'registered')
          .map((r) => ({
            playerId: String(r.user_id ?? ''),
            playerName: String(r.username ?? 'Player'),
            stack: Number(r.chips) || 0,
          }));
        const sorted = [...active].sort((a, b) => b.stack - a.stack);
        /* Rank = 1 + players with strictly more chips; ties share the better
           rank, as every tournament lobby counts it. */
        const ranks = tournamentChipRanks(
          active.map((r) => ({ user_id: r.playerId, chips: r.stack }))
        );
        const ranked: TournamentPlayer[] = sorted.map((r) => ({
          ...r,
          rank: ranks.get(r.playerId)!,
          isCurrentUser: !!heroUserId && r.playerId === heroUserId,
        }));
        const totalChips = active.reduce((sum, r) => sum + r.stack, 0);
        const index =
          typeof t.current_level === 'number' &&
          Number.isInteger(t.current_level) &&
          t.current_level >= 0
            ? t.current_level
            : null;
        // Both pauses resume the already committed level, not the next schedule row.
        // Older engines have no snapshot; only their exact advertised index is usable.
        const structure = Array.isArray(t.blind_structure)
          ? t.blind_structure
          : parseJsonCached(t.blind_structure);
        const scheduled = index !== null && Array.isArray(structure) ? structure[index] : null;
        const blinds =
          index === null
            ? null
            : readCommittedTournamentBlinds(
                index,
                t.blind_level_state ??
                  (scheduled && !scheduled.isBreak
                    ? {
                        index,
                        small_blind: scheduled.smallBlind ?? scheduled.small_blind,
                        big_blind: scheduled.bigBlind ?? scheduled.big_blind,
                        ante: scheduled.ante ?? 0,
                      }
                    : null)
              );
        setFactsFailed(false);
        setFacts({
          scope: factsScope,
          currentLevel: index,
          blinds,
          // A guarantee moves no chips until registration closes (Dan,
          // 2026-11-04), and the pool is what the field has paid net of
          // rake, places plus bounties (Dan, 2026-11-06). A break during
          // late registration shows that collected figure, never the
          // guarantee as the pool; once finalized the stored pool already
          // holds any funded overlay.
          prizePool: displayTotalPool(
            Number(t.prize_pool) || 0,
            Number(t.guaranteed_prize) || 0,
            Number(t.bounty_pool) || 0,
            Number(t.total_rake) || 0,
            t.prize_pool_finalized === true
          ),
          playersRemaining: active.length,
          totalPlayers: pRes.data.length,
          addOnsTaken: new Set(
            pRes.data.filter((row) => row.add_on === true).map((row) => String(row.user_id))
          ).size,
          averageStack: active.length ? Math.trunc(totalChips / active.length) : 0,
          topPlayers: ranked.slice(0, 5),
          myPlayer: ranked.find((r) => r.isCurrentUser),
          /* "Your VPIP" belongs to the viewer's own seat in THIS event (Dan
             2026-11-05). A rail watcher, or an owner watching another
             account's table, has no hands here, so the card never labels an
             empty sample as theirs. Any entrant row counts, whatever its
             status, so a player between tables still sees their number. */
          heroIsEntrant:
            !!heroUserId &&
            (pRes.data as Array<{ user_id?: string }>).some(
              (r) => String(r.user_id ?? '') === heroUserId
            ),
        });
      } catch (err) {
        if (mounted && !pending) {
          setFacts(null);
          setFactsFailed(true);
          reportError(err, 'TournamentBreakScreen.load', { tournamentId });
        }
      } finally {
        inFlight = false;
        if (mounted && pending) void load();
      }
    };
    refreshFacts.current = () => void load();
    const stop = subscribeTournamentStandings(tournamentId, () => void load());
    void load();
    return () => {
      mounted = false;
      refreshFacts.current = null;
      controller.abort();
      stop();
    };
  }, [isVisible, tournamentId, heroUserId, phase, factsScope]);

  const currentFacts = facts?.scope === factsScope ? facts : null;
  const currentLevel = tournamentId ? currentFacts?.currentLevel : currentLevelProp;
  const explicitIndex = currentLevelProp ?? (nextLevel ? nextLevel.level - 1 : -1);
  const resumedBlinds = tournamentId
    ? currentFacts?.blinds
    : readCommittedTournamentBlinds(
        explicitIndex,
        nextLevel
          ? {
              index: explicitIndex,
              small_blind: nextLevel.smallBlind,
              big_blind: nextLevel.bigBlind,
              ante: nextLevel.ante ?? 0,
            }
          : null
      );
  const bigBlind = resumedBlinds?.bigBlind;
  const knownBigBlind = typeof bigBlind === 'number' && Number.isFinite(bigBlind) && bigBlind > 0;
  const rawPlayersRemaining = playersRemainingProp ?? currentFacts?.playersRemaining ?? 0;
  const playersRemaining = safeWholeChips(rawPlayersRemaining);
  const rawTotalPlayers = totalPlayersProp ?? currentFacts?.totalPlayers ?? playersRemaining;
  const totalPlayers = safeWholeChips(rawTotalPlayers);
  // An average stack is whole chips whoever supplies it (Dan 2026-11-14).
  const rawAverageStack = averageStackProp ?? currentFacts?.averageStack ?? 0;
  const averageStack = Math.trunc(
    Number.isFinite(rawAverageStack) && rawAverageStack >= 0 ? rawAverageStack : 0
  );
  const topPlayers = topPlayersProp ?? currentFacts?.topPlayers ?? [];
  const myPlayer = myPlayerProp ?? currentFacts?.myPlayer;
  const rawPrizePool = prizePoolProp ?? currentFacts?.prizePool ?? 0;
  const prizePool = Number.isFinite(rawPrizePool) && rawPrizePool >= 0 ? rawPrizePool : 0;
  const avgStackBb = knownBigBlind ? Math.trunc(averageStack / bigBlind) : null;
  const myPlayerStack =
    myPlayer && typeof myPlayer.stack === 'number' && Number.isFinite(myPlayer.stack)
      ? Math.max(0, Math.trunc(myPlayer.stack))
      : null;
  const myPlayerBb =
    knownBigBlind && myPlayerStack !== null ? Math.trunc(myPlayerStack / bigBlind) : null;
  const factsPending = Boolean(tournamentId) && currentFacts === null;
  const unknownValue = factsFailed ? 'N/A' : '...';
  /* THE TALLY FOLLOWS THE PLAYER OFF THE CARD (Dan 2026-11-11): "IT SHOULD BE
     DISPLAYING THE REAL TIME TALLY OF ADD ONS ON THE TABLE IF YOU CLOSE THE
     POP UP." The purchase feed and standings reads above stay live while the
     card is minimized, so the small on-table presentations show the same
     number as the full card, updating as purchases commit. */
  const addOnsTakenDisplay = currentFacts
    ? currentFacts.addOnsTaken.toLocaleString('en-US')
    : unknownValue;
  const countingDown = phase === 'counting_down';
  const safeBreakTimeRemaining =
    typeof breakTimeRemaining === 'number' && Number.isFinite(breakTimeRemaining)
      ? Math.max(0, breakTimeRemaining)
      : 0;
  const hasValidEndTime =
    typeof breakEndsAtMs === 'number' && Number.isFinite(breakEndsAtMs) && breakEndsAtMs > 0;
  const [displayTime, setDisplayTime] = useState(() =>
    breakEndsAtMs != null && Number.isFinite(breakEndsAtMs) && breakEndsAtMs > 0
      ? Math.max(0, Math.round((breakEndsAtMs - serverNow()) / 1000))
      : safeBreakTimeRemaining
  );

  /**
   * Tick against the wall clock, not by subtracting one.
   *
   * The old loop decremented local state and re-armed itself on every change
   * of `displayTime`, which meant a tab throttled in the background, a slow
   * render or a single missed tick was lost time that was never given back.
   * Worse, it self-terminated at `displayTime <= 0` and never restarted, so
   * once it reached zero the screen was frozen there for good. When the real
   * end time is known the remaining seconds are recomputed from it every tick,
   * so the display cannot drift and re-seeding is automatic.
   */
  useEffect(() => {
    if (!isVisible || !countingDown) {
      if (!countingDown) setDisplayTime(0);
      return;
    }
    const read = () =>
      breakEndsAtMs != null && Number.isFinite(breakEndsAtMs) && breakEndsAtMs > 0
        ? Math.max(0, Math.round((breakEndsAtMs - serverNow()) / 1000))
        : Math.max(0, safeBreakTimeRemaining);
    setDisplayTime(read());
    // Without an absolute end time all we can do is count the seeded value
    // down, but the seed is re-sent when the countdown truly starts.
    let fallback = read();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (hasValidEndTime) {
        setDisplayTime(read());
      } else {
        fallback = Math.max(0, fallback - 1);
        setDisplayTime(fallback);
      }
    }, 1000);

    const onVisible = () => {
      if (!document.hidden) {
        setDisplayTime(read());
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isVisible, countingDown, hasValidEndTime, breakEndsAtMs, safeBreakTimeRemaining]);

  /**
   * The ring and the bar are a fraction of THIS BREAK, not of the next blind
   * level.
   *
   * They used to divide by `nextLevel.duration`, a field the server has never
   * once sent on a break payload (pauseForBreak broadcasts only smallBlind,
   * bigBlind and ante). `undefined * 60` is NaN, so this rendered
   * `strokeDasharray="NaN 283"` and `width: NaN%` on every break, and the
   * timer colour fell to the "urgent" red for the whole five minutes because
   * every comparison against NaN is false. The fallback object supplied by
   * TableModalsLayer used `duration: 0`, which is NaN by a second route.
   */
  const breakTotalSeconds = useMemo(() => {
    const seeded = Math.max(0, Math.round(safeBreakTimeRemaining));
    return seeded > 0 ? seeded : 300;
  }, [safeBreakTimeRemaining]);

  const progressPercent = useMemo(() => {
    if (!countingDown) return 100;
    const pct = (displayTime / breakTotalSeconds) * 100;
    return Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0;
  }, [countingDown, displayTime, breakTotalSeconds]);

  const timerColor = countingDown && displayTime <= 10 ? '#e4e7ec' : '#45adff';
  const waitingForResume = countingDown && displayTime === 0;

  // Expiry retires this presentation only. The engine still owns all play
  // and pause authority, including a delayed resume.
  if (!isVisible || (countingDown && displayTime <= 0)) return null;

  /* THE FULL CARD NEVER COVERS THIS TABLE'S OWN LIVE HAND (Dan 2026-11-01).
     While the last-hand window is open and THIS table is still playing, the
     only presentation is a small corner pill saying the break (or the add-on
     period) starts when every table finishes its current hand. The full card
     appears the moment this table's hand completes, while it waits for the
     rest of the field. */
  if (!countingDown && heroHandLive) {
    const tableAnchor = tableAnchorRef?.current;
    const notice = (
      <div
        className={`break-screen__minimized break-screen__minimized--notice${tableAnchor ? ' break-screen__minimized--on-table' : ''}`}
        role="status"
      >
        <span className="break-screen__mini-face">
          <span className="break-screen__mini-badge">
            {addOnNotice ? 'Add-On Period' : 'Tournament Break'}
          </span>
          <span className="break-screen__mini-state">
            Will Start When All Tables Finish Their Current Hand
          </span>
          {addOnNotice && (
            <span className="break-screen__mini-tally" aria-live="polite" aria-atomic="true">
              Add-Ons Taken: <strong>{addOnsTakenDisplay}</strong>
            </span>
          )}
        </span>
      </div>
    );
    return tableAnchor ? createPortal(notice, tableAnchor) : notice;
  }

  // A real button keeps the clock reachable by keyboard as well as touch.
  if (minimized) {
    const tableAnchor = tableAnchorRef?.current;
    /* THE ADD-ON CLOCK IS A CHIP, NOT THE PAINTED PILL (Dan 2026-11-11): the
       painted mini face has no zone wide enough for "Add-On: Last Hand", which
       overflowed into the state text, and no zone at all for the live tally
       the closed popup must keep showing. Like the waiting notice above,
       content the art has no zone for rides a compact chip from the same
       family. A plain break keeps the painted pill. */
    const button = addOnNotice ? (
      <button
        type="button"
        className={`break-screen__minimized break-screen__minimized--addon${tableAnchor ? ' break-screen__minimized--on-table' : ''}`}
        onClick={() => setMinimized(false)}
        aria-label="Open Break Screen"
      >
        <span className="break-screen__mini-face">
          <span className="break-screen__mini-badge">
            {/* "Last Hand" belongs to the add-on window alone (Dan 2026-11-01). */}
            {countingDown ? `Add-On Closes In ${formatTime(displayTime)}` : 'Add-On: Last Hand'}
          </span>
          <span className="break-screen__mini-state">
            {countingDown ? 'All Tables Paused' : 'Finishing Hands'}
          </span>
          <span className="break-screen__mini-tally" aria-live="polite" aria-atomic="true">
            Add-Ons Taken: <strong>{addOnsTakenDisplay}</strong>
          </span>
        </span>
      </button>
    ) : (
      <button
        type="button"
        className={`break-screen__minimized${tableAnchor ? ' break-screen__minimized--on-table' : ''}`}
        onClick={() => setMinimized(false)}
        aria-label="Open Break Screen"
      >
        <span className="break-screen__mini-face">
          <span className="break-screen__mini-badge">
            {countingDown ? `Break: ${formatTime(displayTime)}` : 'Break: Waiting'}
          </span>
          <span className="break-screen__mini-state">
            {breakMiniState(countingDown, extendedForDailyUpdate, tablesFinishing)}
          </span>
        </span>
      </button>
    );
    /* THE ADD-ON IS NEVER UNREACHABLE (Dan 2026-11-02): "DURING THE ADD ON
       PERIOD, IT GIVES YOU TWO SCREENS TO 'ADD ON' BUT IF YOU CLOSE THEM BOTH
       THERE IS NO WAY TO 'ADD ON'. IT SHOULD BE ON THE TABLE AT THE BOTTOM OF
       THE TIMER." While the add-on period is counting down, the minimized
       clock carries an Add On button directly beneath it. It opens the same
       confirmed, price-bound offer modal as the break card's button. */
    if (addOnNotice && onAddOn && countingDown) {
      const stack = (
        <div
          className={`break-screen__minimized-stack${tableAnchor ? ' break-screen__minimized-stack--on-table' : ''}`}
        >
          {button}
          <button
            type="button"
            className="break-screen__addon-btn break-screen__mini-addon-btn"
            onClick={onAddOn}
          >
            Add On
          </button>
        </div>
      );
      return tableAnchor ? createPortal(stack, tableAnchor) : stack;
    }
    return tableAnchor ? createPortal(button, tableAnchor) : button;
  }

  return (
    <div
      className="break-screen"
      role="dialog"
      data-popup-chassis="none"
      aria-modal="false"
      aria-labelledby="break-title"
      onKeyDown={(event) => {
        if (event.key === 'Escape') setMinimized(true);
      }}
    >
      <div className="break-screen__frame">
        <button
          type="button"
          className="break-screen__share"
          aria-label={hasShareSheet() ? 'Share Tournament' : 'Copy Tournament Link'}
          onClick={shareTournament}
        />
        <SpadeConsole
          className="break-screen__content"
          title={breakConsoleTitle(!!addOnNotice, extendedForDailyUpdate)}
          onClose={() => setMinimized(true)}
          pill={shareButtonLabel()}
          foot="foot"
        >
          {shareMessage && (
            <p className="break-screen__share-message" role="alert">
              {shareMessage}
              {shareFallbackUrl && (
                <span className="break-screen__share-link">{shareFallbackUrl}</span>
              )}
            </p>
          )}
          <h1 id="break-title" className="break-screen__title">
            {titleCase(tournamentName)}
          </h1>

          <div className="break-screen__resumption">
            <div className="break-screen__timer-container">
              <span className="break-screen__time-label">
                {/* "Last Hand" is the ADD-ON's word (Dan 2026-11-01): it names
                    the one hand left before the add-on period, after re-entry
                    has closed. A plain break's waiting card shows only once
                    THIS table's hand is done (heroHandLive gates it above), so
                    it is waiting on the field, not finishing a hand. */}
                {addOnNotice
                  ? countingDown
                    ? 'Add-On Closes In'
                    : 'Last Hand Before The Add-On Period'
                  : countingDown
                    ? breakCountdownLabel(extendedForDailyUpdate)
                    : breakWaitingLabel(tablesFinishing)}
              </span>
              <span
                className={`break-screen__time ${!countingDown ? 'break-screen__time--waiting' : ''}`}
                role="timer"
                aria-label={
                  countingDown
                    ? 'Time Until Play Resumes'
                    : addOnNotice
                      ? 'Last Hand In Play'
                      : 'Waiting For Tables To Finish'
                }
                style={{ color: timerColor }}
              >
                {countingDown ? formatTime(displayTime) : addOnNotice ? 'Last Hand' : 'Waiting'}
              </span>
              <svg className="break-screen__progress" viewBox="0 0 200 4" aria-hidden="true">
                <path className="break-screen__progress-track" d="M0 2 H200" />
                <path
                  d="M0 2 H200"
                  pathLength="100"
                  strokeDasharray={`${progressPercent} 100`}
                  style={{ stroke: timerColor }}
                />
              </svg>
            </div>
            <div className="break-screen__next-level">
              <span className="break-screen__section-title">
                Coming Next: Level{' '}
                {currentLevel == null
                  ? factsPending && !factsFailed
                    ? '...'
                    : 'N/A'
                  : currentLevel + 1}
              </span>
              <span className="break-screen__blind-label">Blinds</span>
              <span
                className="break-screen__blind-value"
                title={
                  resumedBlinds
                    ? `${resumedBlinds.smallBlind.toLocaleString('en-US')} / ${resumedBlinds.bigBlind.toLocaleString('en-US')}`
                    : undefined
                }
              >
                {resumedBlinds
                  ? `${formatStack(resumedBlinds.smallBlind)} / ${formatStack(resumedBlinds.bigBlind)}`
                  : factsPending && !factsFailed
                    ? '...'
                    : 'N/A'}
              </span>
              {resumedBlinds &&
              typeof resumedBlinds.ante === 'number' &&
              Number.isFinite(resumedBlinds.ante) &&
              resumedBlinds.ante > 0 ? (
                <span className="break-screen__ante">
                  {resumedBlinds.ante === resumedBlinds.bigBlind ? 'BBA' : 'Ante'}{' '}
                  <strong>{formatStack(resumedBlinds.ante)}</strong>
                </span>
              ) : null}
            </div>
          </div>
          <p className="break-screen__resume-note" role="status">
            {!countingDown
              ? addOnNotice
                ? 'The 60-Second Add-On Starts When Every Table Finishes'
                : 'Break Starts When Every Table Finishes'
              : waitingForResume
                ? 'Waiting For Play To Resume'
                : 'Play Resumes Automatically'}
          </p>

          {addOnNotice && (
            <div
              className="break-screen__stats break-screen__stats--addon"
              aria-label="Add-On Details"
            >
              <div className="break-screen__stat">
                <span className="break-screen__stat-label">Add-On Cost</span>
                <span className="break-screen__stat-value">
                  {Number.isFinite(addOnNotice.cost)
                    ? addOnNotice.cost.toLocaleString('en-US')
                    : '--'}
                </span>
                <span className="break-screen__stat-sub">
                  {addOnNotice.asset === 'diamonds'
                    ? 'Diamonds Total'
                    : addOnNotice.asset === 'chips'
                      ? 'Chips Total'
                      : 'Total Cost'}
                </span>
              </div>
              <div className="break-screen__stat">
                <span className="break-screen__stat-label">Chips Received</span>
                <span
                  className="break-screen__stat-value"
                  title={
                    Number.isFinite(addOnNotice.chips)
                      ? Math.trunc(addOnNotice.chips).toLocaleString('en-US')
                      : undefined
                  }
                >
                  {formatStack(addOnNotice.chips)}
                </span>
                <span className="break-screen__stat-sub">
                  {countingDown ? 'All Tables Paused' : 'Finishing Current Hands'}
                </span>
              </div>
              <div className="break-screen__stat" aria-live="polite" aria-atomic="true">
                <span className="break-screen__stat-label">Add-Ons Taken</span>
                <span className="break-screen__stat-value" aria-label="Players Who Took Add-On">
                  {currentFacts ? currentFacts.addOnsTaken.toLocaleString('en-US') : unknownValue}
                </span>
                <span className="break-screen__stat-sub">
                  {addOnFeedFailed ? 'Live Updates Unavailable' : 'Across All Tables'}
                </span>
              </div>
            </div>
          )}

          {/* THE ADD ON BUTTON LIVES ON THE CARD (Dan 2026-11-01): "WHERE IS
              THE ACTUAL 'ADD ON BUTTON' ON THE CARD?! THERE IS NO WAY TO
              ACTUALLY ADD ON." It opens the same confirmed, price-bound offer
              modal the persisted window uses; it is enabled only while the
              60-second period is running, because the purchase window does not
              exist before every table has parked. */}
          {addOnNotice && onAddOn && (
            <button
              type="button"
              className="break-screen__addon-btn"
              onClick={onAddOn}
              disabled={!countingDown}
            >
              {countingDown ? 'Add On Now' : 'Add-On Opens When Every Table Finishes'}
            </button>
          )}

          <div className="break-screen__stats">
            <div className="break-screen__stat">
              <span className="break-screen__stat-label">Players</span>
              <span className="break-screen__stat-value">
                {factsPending && playersRemainingProp === undefined
                  ? unknownValue
                  : playersRemaining}
              </span>
              <span className="break-screen__stat-sub">
                {factsPending && totalPlayersProp === undefined
                  ? 'Remaining'
                  : `Of ${totalPlayers}`}
              </span>
            </div>
            <div className="break-screen__stat">
              <span className="break-screen__stat-label">Avg Stack</span>
              <span
                className="break-screen__stat-value"
                title={
                  factsPending && averageStackProp === undefined
                    ? undefined
                    : averageStack.toLocaleString('en-US')
                }
              >
                {factsPending && averageStackProp === undefined
                  ? unknownValue
                  : formatStack(averageStack)}
              </span>
              <span className="break-screen__stat-sub">
                {factsPending && averageStackProp === undefined
                  ? 'Chips'
                  : !knownBigBlind
                    ? 'N/A'
                    : avgStackBb !== null
                      ? `${avgStackBb.toLocaleString('en-US')} BB`
                      : '--'}
              </span>
            </div>
            <div className="break-screen__stat">
              <span className="break-screen__stat-label">Prize Pool</span>
              <span
                className="break-screen__stat-value"
                title={
                  factsPending && prizePoolProp === undefined
                    ? undefined
                    : prizePool.toLocaleString('en-US')
                }
              >
                {factsPending && prizePoolProp === undefined
                  ? unknownValue
                  : formatStack(prizePool)}
              </span>
              <span className="break-screen__stat-sub">
                {currency ? titleCase(currency) + ' Total' : 'Total Chips'}
              </span>
            </div>
          </div>

          {myPlayer && (
            <div className="break-screen__my-position">
              <span className="break-screen__section-title">Your Status</span>
              <span className="break-screen__my-rank">
                #{Number.isFinite(myPlayer.rank) ? Math.trunc(myPlayer.rank) : '--'}{' '}
                <small>Of {playersRemaining}</small>
              </span>
              <span
                className="break-screen__my-stack"
                title={myPlayerStack !== null ? myPlayerStack.toLocaleString('en-US') : undefined}
              >
                {myPlayerStack !== null ? formatStack(myPlayerStack) : '--'}{' '}
                <small>
                  {!knownBigBlind
                    ? 'N/A'
                    : myPlayerBb !== null
                      ? `${myPlayerBb.toLocaleString('en-US')} BB`
                      : '--'}
                </small>
              </span>
            </div>
          )}

          {tournamentId && heroUserId && currentFacts?.heroIsEntrant && (
            <TournamentHourVpip tournamentId={tournamentId} userId={heroUserId} />
          )}

          <section className="break-screen__leaders" aria-label="Chip Leaders">
            <div className="break-screen__leader-heading">
              <h2 className="break-screen__section-title">Chip Leaders</h2>
              <span className="break-screen__stat-sub">Chips</span>
            </div>
            <ol className="break-screen__leader-list">
              {topPlayers.length > 0 ? (
                topPlayers.slice(0, 5).map((player) => (
                  <li
                    key={player.playerId}
                    className={`break-screen__leader ${player.isCurrentUser ? 'break-screen__leader--me' : ''}`}
                  >
                    <span className="break-screen__leader-rank">{player.rank}</span>
                    <span className="break-screen__leader-player">
                      {player.avatar ? (
                        <img
                          className="break-screen__leader-avatar"
                          src={player.avatar}
                          alt=""
                          loading="lazy"
                        />
                      ) : null}
                      <span className="break-screen__leader-name">{player.playerName}</span>
                      {player.isCurrentUser && <span className="break-screen__you">You</span>}
                    </span>
                    <span
                      className="break-screen__leader-stack"
                      title={
                        Number.isFinite(player.stack)
                          ? Math.trunc(player.stack).toLocaleString('en-US')
                          : undefined
                      }
                    >
                      {Number.isFinite(player.stack) ? formatStack(Math.trunc(player.stack)) : '--'}
                    </span>
                  </li>
                ))
              ) : (
                <li className="break-screen__leaders-empty" role="status">
                  {factsFailed
                    ? 'Standings Unavailable'
                    : factsPending
                      ? 'Loading Standings'
                      : 'Standings Update During The Break'}
                </li>
              )}
            </ol>
          </section>
        </SpadeConsole>
      </div>
    </div>
  );
}

export default TournamentBreakScreen;
