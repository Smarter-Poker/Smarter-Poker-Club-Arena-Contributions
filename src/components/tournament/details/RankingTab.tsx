import { isSatelliteEvent } from '../../../../server/src/tournament/isSatelliteEvent';
import { tournamentTableLabel } from '../../../utils/tournamentTableLabel';
import { moneySuffixAtUnit, formatPrizeAtUnit } from '../../../utils/format';
import { displayTotalPool } from '../../../utils/tournamentPrizeFunding';
import {
  useSatelliteAwards,
  satelliteAwardLabel,
  satelliteAwardNotice,
} from './useSatelliteAwards';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  RANKING — the tab that used to be "Chips", rebuilt
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan 2026-08-25, verbatim:
 *
 *   "CHIPS SHOULD BE CALLED 'RANKING' AND DISPLAY ALL THE DATA THAT IT DOES BUT
 *    UPDATE IT IN REAL TIME. ALL OF THE PLAYERS RANKS SHOULD BE HERE (ITS
 *    CURRENTLY SQUISHED). WHEN THE HERO LOOKS HERE, IT SHOULD SAY THEIR
 *    'CURRENT POSITION' AT THE TOP, WITH ALL PLAYERS RANKED IN ORDER UNDER
 *    THEM. IF YOU CLICK ON ANY PLAYER, IT SHOULD CREATE A POP UP, 'WATCH THIS
 *    PLAYER LIVE?' AND TAKE YOU DIRECTLY TO THE TABLE TO OBSERVE... IF AN
 *    AGENT, SUPER AGENT, OR SUB AGENT HAS 'DOWNLINES' IN A TOURNAMENT THEY
 *    SHOULD BE HIGHLIGHTED IN THE RANKINGS."
 *
 * It replaces LiveChipCounts (capped at 20 rows, five columns crushed into one
 * 52px line, polled every 10s) and absorbs the old separate TournamentStandings
 * tab (a second unbounded query for the same rows, rendered as cards).
 *
 * ── WHERE THE NUMBERS COME FROM, AND WHY THIS TAB DOES NOT REFETCH ───────────
 *
 * The page already holds `entries` and keeps them fresh over its own realtime
 * channel (TournamentDetails.tsx, the `tournament_players` handler). A tab that
 * re-selects the same thousand rows makes the lobby slower AND lets two tabs
 * print two different chip counts for the same player, which is worse than
 * slow. So props are the base, always.
 *
 * What this tab adds is a SECOND, tiny subscription of its own — postgres
 * changes on `tournament_players` for this tournament — for two reasons that
 * refetching could not serve:
 *
 *   1. it is the only way to know a row CHANGED, as opposed to knowing what it
 *      now says, and a chip movement nobody can see happen may as well not be
 *      realtime. The changed row flashes, and it flashes in the DIRECTION the
 *      stack moved with the size of the move beside it.
 *   2. it is a spare tyre. If the page's channel drops, chips keep moving here.
 *
 * The overlay it maintains is deliberately self-erasing: as soon as props catch
 * up to a value the overlay is holding, that overlay entry is dropped. Without
 * that, a stale overlay would out-vote a newer prop forever — a bug that only
 * shows up minutes later and looks like "the board froze for one player".
 *
 * Patches are also COALESCED (`FLUSH_MS`). Each event used to re-sort the whole
 * field on its own, so twenty tables finishing a hand inside a second cost
 * twenty sorts and twenty reconciles of a thousand-row list. They now land in
 * one flush, one sort, one paint — see the note on `FLUSH_MS`.
 *
 * If the subscription never connects, nothing here breaks: the list is still
 * correct, it simply stops flashing. This tab has no error page, by design.
 *
 * ── WHY THERE IS NO WINDOWING LAYER ──────────────────────────────────────────
 *
 * The brief allows virtualisation above ~300 players. Rows here RE-SORT on
 * every chip movement, which is precisely the input that breaks naive fixed-
 * height windowing: the row under the viewport anchor is a different player a
 * second later, so the list jumps under the reader's thumb. Instead every row
 * is `React.memo`'d — so one player's chips re-render one row, not the field —
 * and above the threshold the list gets `content-visibility: auto` with an
 * intrinsic size, which hands the same skip-work-offscreen saving to the
 * browser's own layout engine, where the scroll anchor is its problem and it
 * gets it right. Degrades to plain rendering where unsupported.
 */

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { masterBus } from '../../../core/MasterBus';
import { tournamentChipRanks } from '../../../utils/tournamentChipRanks';
import { useToast } from '../../common/Toast';
import { useIsMounted } from '../../../hooks/useIsMounted';
import { useMasterBusSubscription } from '../../../hooks/useMasterBusSubscription';
import { reportError } from '../../../utils/errorReporter';
import { readCommittedTournamentBlinds } from '../../../utils/committedTournamentBlinds';
import { isRecordedSatelliteQualifier } from '../../../utils/satelliteQualification';
import { useMyPlayers } from './useMyPlayers';
import MyPlayersCard from './MyPlayersCard';
import {
  chips,
  chipsCompact,
  stackChips,
  tournamentRowUnitCents,
  finishedFieldSummary,
  initials,
  isPlayerOut,
  lastPaidPlace,
  ordinal,
  resolvePayoutStructure,
  shortTableName,
  type TournamentTabProps,
} from './types';
import type { TournamentEntry } from './types';
import SatelliteSeatBadge from './SatelliteSeatBadge';
import BuyInMarks from './BuyInMarks';
import '../../../styles/tournament-lobby-3d.css';
import './HeroPin.css';
import './RankingTab.css';
import { NotedPlayerMark, PlayerNoteMarker } from '../../common/PlayerNoteMarker';
import { useNoteMarkerLookup } from '../../../hooks/useNoteMarkerLookup';

/** Above this many entries the list asks the browser to skip offscreen work. */
const DENSE_FIELD = 300;

/** How long a changed row stays lit. Matches the `rkPulse` keyframe. */
const PULSE_MS = 900;

/**
 * How long realtime events are gathered before the board re-sorts.
 *
 * 2026-08-26 audit. Every `postgres_changes` event used to call `setOverlay`
 * on its own, and each one re-ran a full sort of the field plus a reconcile of
 * every row. A hand finishing at each of twenty tables is twenty sorts of a
 * thousand-row list inside a second, and React does not batch across ticks, so
 * a busy MTT thrashed the main thread on the tab a player is most likely to sit
 * on. A quarter-second window collapses a burst into ONE sort and one paint,
 * which is still faster than a human reads a number - and it makes the pulse
 * better, not worse, because the flash now carries the NET move over the window
 * rather than flickering once per row write.
 */
const FLUSH_MS = 250;

/** Which way a stack just moved, for the row that is flashing. */
type PulseDir = 0 | 1 | -1;

interface Pulse {
  dir: PulseDir;
  amount: number;
}

/** Patch a realtime event can carry onto a row we already hold. */
interface EntryPatch {
  chips?: number;
  status?: TournamentEntry['status'];
  position?: number;
  table_id?: string | null;
}

/* `isOut` lives in types.ts now, as `isPlayerOut`, because Detail, Tables and
   Rewards each had their own version and two of them disagreed with this one
   about whether a winner is still in. */
const isOut = isPlayerOut;

/** Coerce a chip or blind figure into a finite non-negative number. */
function safePositive(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// ═══════════════════════════════════════════════════════════════════════════════
//  ONE ROW
// ═══════════════════════════════════════════════════════════════════════════════

interface RankRowProps {
  entry: TournamentEntry;
  /** Live rank among the field, or the finishing position once out. */
  rank: number | null;
  qualified: boolean;
  isHero: boolean;
  isDownline: boolean;
  out: boolean;
  leaderChips: number;
  avgStack: number;
  bigBlind: number;
  tableName?: string;
  /** 0 when the row is not flashing; 1 or -1 for the way the stack just moved. */
  pulseDir: PulseDir;
  /** Signed chip movement behind that flash. Zero when it is not a chip change. */
  pulseAmount: number;
  /**
   * False for anything the page will not let a spectator open. Dan 2026-08-25
   * scoped the click-through to a live event; the page hands the watch handler
   * over for RUNNING and LATE_REG, and withholds it once the event is finished,
   * because a finished event's `table_id`s point at closed felts - a row that
   * opens one is worse than a row that does nothing.
   */
  eventRunning: boolean;
  awardLabel?: string;
  /** The viewer's note colour on this player; null when there is no note. */
  noteColor: string | null;
  onPick: (entry: TournamentEntry) => void;
}

const RankRow = React.memo(function RankRow({
  entry,
  rank,
  qualified,
  isHero,
  isDownline,
  out,
  leaderChips,
  avgStack,
  bigBlind,
  tableName,
  pulseDir,
  pulseAmount,
  eventRunning,
  awardLabel,
  noteColor,
  onPick,
}: RankRowProps) {
  const stack = safePositive(entry.chips);
  const validBB = safePositive(bigBlind);
  const bb = validBB > 0 ? Math.trunc(stack / validBB) : null;
  const validLeader = safePositive(leaderChips);
  const fillPct = validLeader > 0 ? Math.min(100, Math.max(0, (stack / validLeader) * 100)) : 0;
  const markPct =
    validLeader > 0 ? Math.min(100, Math.max(0, (safePositive(avgStack) / validLeader) * 100)) : 0;
  const underAverage = avgStack > 0 && stack < avgStack;

  // A player with no seat cannot be watched. Say why on the row rather than
  // opening a dialog whose only outcome is a refusal.
  const watchable = eventRunning && !out && !!entry.table_id;

  const className = [
    'tl-row',
    'rk-row',
    awardLabel ? 'rk-row--satellite-award' : '',
    watchable ? 'tl-row--interactive' : 'rk-row--static',
    isHero ? 'tl-row--hero' : '',
    isDownline ? 'tl-row--downline' : '',
    out ? 'tl-row--eliminated' : '',
    /* `tl-pulse` alone animates `background-color`, which on a `.tl-row` sits
       UNDER an almost-opaque gradient and was barely visible (2026-08-26
       audit). `rk-row--moved` lights the rim instead, which nothing covers. */
    pulseDir !== 0 ? 'rk-row--moved' : '',
    pulseDir > 0 ? 'rk-row--up' : '',
    pulseDir < 0 ? 'rk-row--down' : '',
  ]
    .filter(Boolean)
    .join(' ');

  /* Dan 2026-10-24: Ranking "SHOULD SHOW THE PLAYERS AND WHAT POSITION THE
     BUSTED IN". A busted row reads "Busted 61st" and, when the place paid,
     carries what it won where its stack used to read "0 / 0 BB". The champion
     is not "out" (isPlayerOut is eliminated/finished only), so a finished
     event used to print the winner as "Not Seated Yet" beside a stack nobody
     holds any more. */
  const champion = !qualified && entry.status === 'winner';
  const finished = Boolean(awardLabel) || (out && !qualified) || champion;
  const won = Number(entry.prize) || 0;

  const subText = qualified
    ? 'Qualified'
    : champion
      ? 'Winner'
      : out
        ? entry.position
          ? `Busted ${ordinal(entry.position)}`
          : 'Busted'
        : entry.table_id
          ? watchable
            ? 'Tap To Observe Table'
            : 'Table Unavailable'
          : 'Not Seated Yet';

  const body = (
    <>
      <span
        className={`tl-rank rk-rank${!out && rank !== null && rank <= 3 ? ' tl-rank--podium' : ''}`}
      >
        {rank === null ? '-' : rank.toLocaleString()}
      </span>

      {entry.avatar_url ? (
        <img
          className="tl-avatar rk-avatar"
          src={entry.avatar_url}
          alt=""
          loading="lazy"
          decoding="async"
        />
      ) : (
        <span className="tl-avatar rk-avatar" aria-hidden="true">
          {initials(entry.username)}
        </span>
      )}

      <span className="rk-main">
        <span className="rk-nameline">
          <span className="tl-name">
            {noteColor !== null && <PlayerNoteMarker color={noteColor} />}
            {entry.username}
          </span>
          {!out && !champion && entry.table_id && tableName && (
            <span className="rk-table-number">{tableName}</span>
          )}
          {entry.is_satellite_qualifier && <SatelliteSeatBadge />}
          {isHero && <span className="tl-badge tl-badge--action">You</span>}
          {isDownline && !isHero && <span className="tl-badge">Yours</span>}
        </span>
        <span className="rk-subline">
          <span className="tl-sub rk-sub">{subText}</span>
          {/* Dan 2026-10-24: "INSIDE THE RANKING IT SHOULD TELL YOU HOW MANY
              TIMES THE REBOUGHT AND IF THEY ADDED ON AS WELL." The row already
              held both; it never printed them. */}
          <BuyInMarks rebuys={entry.rebuys} addOn={(entry.add_ons ?? 0) > 0} />
        </span>
        {!out && !champion && (
          <span className="tl-meter rk-meter" aria-hidden="true">
            <span
              className={`tl-meter__fill${underAverage ? ' tl-meter__fill--under' : ''}`}
              style={{ width: `${fillPct}%` }}
            />
            {avgStack > 0 && (
              <span
                className="tl-meter__mark"
                style={{ left: `${markPct}%` }}
                title="Average Stack"
              />
            )}
          </span>
        )}
      </span>

      {finished ? (
        <span className="rk-nums">
          {won > 0 && (
            <>
              <span className="tl-num tl-num--accent">{awardLabel ?? chips(won)}</span>
              <span className="tl-sub rk-won">Won</span>
            </>
          )}
        </span>
      ) : (
        <span className="rk-nums">
          <span className={`tl-num${isHero ? ' tl-num--accent' : ''}`}>{chips(stack)}</span>
          {/* The delta replaces the BB line for the second it is on screen, so a
            move reads as a move rather than as a number that silently differs
            from the one you were looking at. It is never announced: this is a
            board that changes constantly and an aria-live region here would
            talk over everything else on the page. */}
          {pulseDir !== 0 && pulseAmount !== 0 ? (
            <span
              className={`tl-sub rk-delta${pulseDir > 0 ? ' rk-delta--up' : ' rk-delta--down'}`}
              aria-hidden="true"
            >
              {pulseDir > 0 ? '+' : '-'}
              {stackChips(Math.abs(pulseAmount))}
            </span>
          ) : (
            <span className="tl-sub rk-bb">{bb === null ? '-' : `${chips(bb)} BB`}</span>
          )}
        </span>
      )}
    </>
  );

  if (!watchable) {
    return (
      <li className="rk-item">
        <div className={className}>{body}</div>
      </li>
    );
  }

  return (
    <li className="rk-item">
      <button
        type="button"
        className={className}
        onClick={() => onPick(entry)}
        aria-label={`Watch ${entry.username}, ${chips(stack)} Chips`}
      >
        {body}
      </button>
    </li>
  );
});

// ═══════════════════════════════════════════════════════════════════════════════
//  THE CONFIRMATION
// ═══════════════════════════════════════════════════════════════════════════════

interface WatchModalProps {
  entry: TournamentEntry;
  tableName?: string;
  bigBlind: number;
  onCancel: () => void;
  onConfirm: () => void;
}

function WatchModal({ entry, tableName, bigBlind, onCancel, onConfirm }: WatchModalProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    returnFocusRef.current = (document.activeElement as HTMLElement) || null;
    confirmRef.current?.focus();

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onCancel();
        return;
      }
      if (ev.key !== 'Tab') return;

      // Focus trap. Two buttons, but written generically so adding a third
      // control later cannot silently let focus escape behind the overlay.
      const focusable = boxRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      );
      if (!focusable || focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (ev.shiftKey && (active === first || !boxRef.current?.contains(active))) {
        ev.preventDefault();
        last.focus();
      } else if (!ev.shiftKey && active === last) {
        ev.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      returnFocusRef.current?.focus?.();
    };
  }, [onCancel]);

  const stack = safePositive(entry.chips);
  const validBB = safePositive(bigBlind);
  const bb = validBB > 0 ? Math.trunc(stack / validBB) : null;

  // Rendered into <body>: the list lives inside an `overflow: auto` panel, and
  // a dialog clipped by its own scroll container is not a dialog.
  return createPortal(
    <div className="rk-overlay" role="presentation" onMouseDown={onCancel}>
      <div
        ref={boxRef}
        className="rk-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rk-modal-title"
        onMouseDown={(ev) => ev.stopPropagation()}
      >
        <h3 className="rk-modal__title" id="rk-modal-title">
          Watch This Player Live?
        </h3>

        <div className="rk-modal__player">
          {entry.avatar_url ? (
            <img className="tl-avatar" src={entry.avatar_url} alt="" decoding="async" />
          ) : (
            <span className="tl-avatar" aria-hidden="true">
              {initials(entry.username)}
            </span>
          )}
          <span className="rk-modal__who">
            <span className="tl-name">
              <NotedPlayerMark playerId={entry.user_id} />
              {entry.username}
            </span>
            <span className="tl-sub">{tableName || 'In Play'}</span>
          </span>
          <span className="rk-modal__stack">
            <span className="tl-num tl-num--accent">{chips(stack)}</span>
            <span className="tl-sub">{bb === null ? 'Chips' : `${chips(bb)} BB`}</span>
          </span>
        </div>

        <p className="rk-modal__note">
          Continue Watching When This Player Moves Tables. Every Table You Are Playing Stays Open.
        </p>

        <div className="rk-modal__actions">
          <button type="button" className="rk-btn rk-btn--ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="rk-btn rk-btn--go" ref={confirmRef} onClick={onConfirm}>
            Watch
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
//  THE TAB
// ═══════════════════════════════════════════════════════════════════════════════

export default function RankingTab(props: TournamentTabProps) {
  // Realtime patches, pulse timers and watch selection belong to one event.
  return <RankingTabForTournament key={props.tournament.id} {...props} />;
}

function RankingTabForTournament({
  tournament,
  entries,
  tables,
  blindLevels,
  currentUserId,
  viewerLinkClub,
  onWatchPlayer,
  satelliteAwards: providedAwards,
}: TournamentTabProps) {
  const awardEvidence = useSatelliteAwards(tournament, entries, providedAwards, currentUserId);
  /* The viewer's private notes: one shared feed, asked once per row. */
  const noteColorFor = useNoteMarkerLookup();
  const isSatellite = isSatelliteEvent(tournament);
  const awardUnitCents = tournamentRowUnitCents(tournament);
  const toast = useToast();
  const isMounted = useIsMounted();
  /** Distinguishes this mount's realtime channel; see the subscription effect. */
  const channelInstance = useId();

  const [overlay, setOverlay] = useState<Map<string, EntryPatch>>(() => new Map());
  const [pulses, setPulses] = useState<Map<string, Pulse>>(() => new Map());
  const [picked, setPicked] = useState<TournamentEntry | null>(null);
  /** Agent view: show only the players beneath me. Off unless there are any. */
  const [downlineOnly, setDownlineOnly] = useState(false);

  const pulseTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  /** Patches gathered since the last flush, and the timer that will apply them. */
  const pendingPatches = useRef<Map<string, EntryPatch>>(new Map());
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * The chip count each player was last SEEN holding, so a patch can say which
   * way the stack moved. Written from the merged board after every render, so
   * at the moment a patch is applied this still holds the previous value.
   */
  const lastChips = useRef<Map<string, number>>(new Map());

  const tournamentId = tournament?.id;

  useEffect(() => {
    setPicked(null);
  }, [tournamentId]);

  /**
   * The page hands `onWatchPlayer` over only while the event is RUNNING, which
   * is the same gate the footer's WATCH button uses. Reading its presence
   * rather than re-deriving the status keeps one rule in one place.
   */
  const eventRunning = Boolean(onWatchPlayer);

  // ── the pulse ───────────────────────────────────────────────────────────────
  /** Schedule the moment this row's flash goes out. Restarts a running one. */
  const armPulse = useCallback(
    (userId: string) => {
      const existing = pulseTimers.current.get(userId);
      if (existing) clearTimeout(existing);
      pulseTimers.current.set(
        userId,
        setTimeout(() => {
          pulseTimers.current.delete(userId);
          if (!isMounted.current) return;
          setPulses((prev) => {
            if (!prev.has(userId)) return prev;
            const next = new Map(prev);
            next.delete(userId);
            return next;
          });
        }, PULSE_MS)
      );
    },
    [isMounted]
  );

  /**
   * Take one patch and apply it with the rest of this window's, at most once
   * every FLUSH_MS. One sort, one paint, however many rows moved.
   */
  const queuePatch = useCallback(
    (userId: string, patch: EntryPatch) => {
      if (!userId) return;
      const held = pendingPatches.current.get(userId);
      pendingPatches.current.set(userId, held ? { ...held, ...patch } : patch);
      if (flushTimer.current) return;

      flushTimer.current = setTimeout(() => {
        flushTimer.current = null;
        const batch = pendingPatches.current;
        pendingPatches.current = new Map();
        if (!isMounted.current || batch.size === 0) return;

        /* Sized FIRST, and outside both updaters. A React state updater must be
           pure - StrictMode calls it twice - so the timers are armed here and
           the updater only reads the result. */
        const flashes = new Map<string, Pulse>();
        for (const [id, p] of batch) {
          const before = lastChips.current.get(id);
          let dir: PulseDir = 0;
          let amount = 0;
          if (typeof p.chips === 'number' && typeof before === 'number') {
            amount = p.chips - before;
            dir = amount > 0 ? 1 : amount < 0 ? -1 : 0;
          }
          /* A change we cannot size - an elimination, a table move, or the
             first time we have seen this player - still flashes. It just
             flashes neutral rather than claiming a direction. */
          flashes.set(id, { dir: dir === 0 ? 1 : dir, amount: dir === 0 ? 0 : amount });
          armPulse(id);
        }

        setOverlay((prev) => {
          const next = new Map(prev);
          for (const [id, p] of batch) next.set(id, { ...(next.get(id) || {}), ...p });
          return next;
        });

        setPulses((prev) => {
          const next = new Map(prev);
          for (const [id, pulse] of flashes) next.set(id, pulse);
          return next;
        });
      }, FLUSH_MS);
    },
    [isMounted, armPulse]
  );

  useEffect(() => {
    const timers = pulseTimers.current;
    const pending = pendingPatches.current;
    return () => {
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
      if (flushTimer.current) clearTimeout(flushTimer.current);
      flushTimer.current = null;
      pending.clear();
    };
  }, []);

  // ── realtime: chip movement and eliminations ────────────────────────────────
  useEffect(() => {
    if (!tournamentId) return;

    /* ONE CHANNEL PER MOUNT (2026-10-04 review pass). This was
       `ranking-${tournamentId}`, and MasterBus hands the SAME channel to every
       holder of a key. The lobby can be mounted twice on one event - the
       in-game popup stays mounted after it is closed, and a lobby tab or the
       route can be open beside it - and supabase-js sends postgres_changes
       bindings in the JOIN: the second mount's `.on()` lands on a channel
       that has already joined and receives nothing, with no error anywhere.
       TournamentDetails fixed exactly this for its own channel on 2026-08-30;
       this tab kept the shared key. */
    const channelKey = `ranking-${tournamentId}-${channelInstance.replace(/[^a-zA-Z0-9]/g, '')}`;
    let channel: ReturnType<typeof masterBus.getOrCreateChannel> | null = null;

    try {
      channel = masterBus.getOrCreateChannel(channelKey);
      channel
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'tournament_players',
            filter: `tournament_id=eq.${tournamentId}`,
          },
          (payload: { eventType: string; new?: Record<string, unknown> }) => {
            const row = payload?.new as
              | {
                  user_id?: string;
                  chips?: number;
                  status?: string;
                  position?: number | null;
                  table_id?: string | null;
                }
              | undefined;
            if (!row?.user_id) return;
            if (payload.eventType === 'DELETE') return;

            /* Only fields the payload actually carried. An absent key is never
               written, so a partial row can NEVER blank a column that the
               props already hold - the exact way this lobby has broken before. */
            const patch: EntryPatch = {};
            if (typeof row.chips === 'number' && Number.isFinite(row.chips))
              patch.chips = row.chips;
            if (typeof row.status === 'string')
              patch.status = row.status as TournamentEntry['status'];
            if (
              typeof row.position === 'number' &&
              Number.isFinite(row.position) &&
              row.position > 0
            )
              patch.position = row.position;
            if (row.table_id !== undefined) patch.table_id = row.table_id;
            if (Object.keys(patch).length === 0) return;

            queuePatch(row.user_id, patch);
          }
        )
        .subscribe((status: string, err?: Error) => {
          // A channel that will not connect costs this tab its flashes and
          // nothing else. Report it; do not put it on the player's screen.
          if (status === 'CHANNEL_ERROR' && err) {
            reportError(err?.message || err, 'RankingTab.Realtime_channel_error');
          }
        });
    } catch (err) {
      reportError(err, 'RankingTab.Realtime_subscribe_failed');
    }

    return () => {
      if (channel) {
        masterBus.removeRegisteredChannel(channelKey, channel);
      }
    };
  }, [tournamentId, queuePatch, channelInstance]);

  // The engine announces eliminations on the bus faster than Postgres
  // replication delivers them, and this is the one change a ranking board must
  // never be late for.
  const onElimination = useCallback(
    (payload: { tournamentId: string; userId: string; position: number }) => {
      if (!tournamentId || payload?.tournamentId !== tournamentId || !payload.userId) return;
      const patch: EntryPatch = { status: 'eliminated' };
      // A bus payload with no position (or null -> 0) must not overwrite a real one.
      if (
        payload.position != null &&
        Number.isFinite(Number(payload.position)) &&
        Number(payload.position) > 0
      ) {
        patch.position = Number(payload.position);
      }
      queuePatch(payload.userId, patch);
    },
    [tournamentId, queuePatch]
  );
  useMasterBusSubscription('PLAYER_ELIMINATED', onElimination);

  // ── the overlay erases itself once props agree ──────────────────────────────
  useEffect(() => {
    setOverlay((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Map(prev);
      for (const entry of entries) {
        const held = next.get(entry.user_id);
        if (!held) continue;
        const chipsAgree = held.chips === undefined || held.chips === entry.chips;
        const statusAgree = held.status === undefined || held.status === entry.status;
        const posAgree = held.position === undefined || held.position === entry.position;
        const tableAgree = held.table_id === undefined || held.table_id === entry.table_id;
        if (chipsAgree && statusAgree && posAgree && tableAgree) {
          next.delete(entry.user_id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [entries]);

  // ── derived board ───────────────────────────────────────────────────────────
  const merged = useMemo<TournamentEntry[]>(() => {
    if (overlay.size === 0) return entries;
    return entries.map((e) => {
      const patch = overlay.get(e.user_id);
      return patch ? { ...e, ...patch } : e;
    });
  }, [entries, overlay]);

  const ordered = useMemo(() => {
    const copy = [...merged];
    copy.sort((a, b) => {
      const aQualified = isRecordedSatelliteQualifier(tournament, a);
      const bQualified = isRecordedSatelliteQualifier(tournament, b);
      if (aQualified !== bQualified) return aQualified ? -1 : 1;
      // Presentation order is not a finishing rank among equal qualifiers.
      if (aQualified && bQualified) return a.username.localeCompare(b.username);
      const aOut = isOut(a);
      const bOut = isOut(b);
      if (aOut !== bOut) return aOut ? 1 : -1;
      if (aOut && bOut) {
        // Eliminated players read best in finishing order: the deepest run
        // first, so "who went out last" is the top of the finished block.
        return (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER);
      }
      const diff = (Number(b.chips) || 0) - (Number(a.chips) || 0);
      if (diff !== 0) return diff;
      return (a.username || '').localeCompare(b.username || '');
    });
    return copy;
  }, [merged, tournament]);

  /**
   * Rank is assigned ONCE, over the whole field, before anything is filtered.
   * A downline-only view still shows a player's true position in the event -
   * an agent reading "3rd" needs it to mean third of the field, never third of
   * the four rows their filter happens to leave on screen.
   */
  const activeRanks = useMemo(
    () =>
      tournamentChipRanks(
        ordered.filter((entry) => !isOut(entry) && !isRecordedSatelliteQualifier(tournament, entry))
      ),
    [ordered, tournament]
  );
  const ranked = useMemo(
    () =>
      ordered.map((entry, index) => {
        const qualified = isRecordedSatelliteQualifier(tournament, entry);
        const out = isOut(entry) || qualified;
        return {
          entry,
          out,
          qualified,
          rank: qualified
            ? null
            : out
              ? entry.position || index + 1
              : (activeRanks.get(entry.user_id) ?? null),
        };
      }),
    [ordered, tournament, activeRanks]
  );

  /* "Mine" is the club the viewer is INSIDE right now (Dan 2026-11-06); the
     hook resolves it exactly as this tab always did and is shared with Details,
     Rewards and Tables (Dan 2026-11-08), so all four tabs count an agent's
     players one way. Fed the merged board so the card moves with the rows. */
  const myPlayers = useMyPlayers(tournament, merged, tables, currentUserId, viewerLinkClub);
  const downlineIds = myPlayers.downlineIds;

  /* The previous stack for every player on the board, refreshed AFTER each
     render so an incoming patch can still read the value it is replacing. */
  useEffect(() => {
    const seen = lastChips.current;
    for (const e of merged) seen.set(e.user_id, Number(e.chips) || 0);
  }, [merged]);

  const living = useMemo(
    () => ordered.filter((e) => !isOut(e) && !isRecordedSatelliteQualifier(tournament, e)),
    [ordered, tournament]
  );

  const totalChips = useMemo(
    () => living.reduce((sum, e) => sum + safePositive(e.chips), 0),
    [living]
  );
  // Whole chips, as DetailOverviewTab, TournamentHUD and TournamentBreakScreen read it.
  const avgStack = living.length > 0 ? Math.trunc(totalChips / living.length) : 0;
  const leaderChips = living.length > 0 ? safePositive(living[0].chips) : 0;

  const currentBlinds = useMemo(() => {
    // Preserve the existing table-backed display for legacy rows with neither
    // a playable ladder nor a receipt. The service's default ladder is not a
    // recorded current blind. A present receipt always goes through validation.
    if (
      tournament.blind_level_state == null &&
      !blindLevels.some((level) => !level.isBreak && safePositive(level.bigBlind) > 0)
    ) {
      const tableBb = safePositive(
        tables.find((table) => safePositive(table.big_blind) > 0)?.big_blind
      );
      return { bigBlind: tableBb, ante: 0 };
    }
    const index = Math.max(0, Number(tournament.current_level) || 0);
    const committed = readCommittedTournamentBlinds(index, tournament.blind_level_state);
    if (committed) {
      return { bigBlind: safePositive(committed.bigBlind), ante: safePositive(committed.ante) };
    }
    const current =
      tournament.blind_level_state == null && Number.isInteger(index) ? blindLevels[index] : null;
    // Zero suppresses BB figures. A stale or missing overflow receipt must
    // never divide stacks by the final advertised level's unrelated amount.
    return current && !current.isBreak
      ? { bigBlind: safePositive(current.bigBlind), ante: safePositive(current.ante) }
      : { bigBlind: 0, ante: 0 };
  }, [tournament, blindLevels, tables]);
  const bigBlind = currentBlinds.bigBlind;
  const currentAnte = currentBlinds.ante;
  const isCurrentBba =
    currentAnte > 0 &&
    bigBlind > 0 &&
    (Boolean(tournament.big_blind_ante) || currentAnte === bigBlind);

  const openingPlayable = useMemo(
    () => blindLevels.find((level) => !level.isBreak && safePositive(level.bigBlind) > 0) ?? null,
    [blindLevels]
  );
  const startingChips = Math.trunc(safePositive(tournament.starting_chips));
  const startingDepthBB =
    openingPlayable && startingChips > 0
      ? Math.trunc(startingChips / openingPlayable.bigBlind)
      : null;
  const avgStackBB = bigBlind > 0 && avgStack > 0 ? Math.trunc(avgStack / bigBlind) : null;

  const tableNameById = useMemo(() => {
    const map = new Map<string, string>();
    /* "Table 2", not "<Event Name> - Table 2": the header already names the
       event, and at 375px the full name truncated before the number. */
    for (const t of tables) {
      if (t.id)
        map.set(t.id, tournamentTableLabel(t.name) || shortTableName(t.name, tournament.name));
    }
    return map;
  }, [tables, tournament.name]);

  const openTableIds = useMemo(
    () =>
      new Set(
        tables
          .filter((table) => String(table.status || '').toLowerCase() !== 'closed')
          .map((table) => table.id)
      ),
    [tables]
  );

  const heroIndex = useMemo(
    () => (currentUserId ? ordered.findIndex((e) => e.user_id === currentUserId) : -1),
    [ordered, currentUserId]
  );
  const hero = heroIndex >= 0 ? ordered[heroIndex] : null;

  /**
   * An agent's own players, and how they are doing.
   *
   * Dan asked for the downline HIGHLIGHTED so an agent can see "which of his
   * players are in, and how they are doing". A cyan rail answers the first
   * half; MyPlayersCard answers the second, from the shared derivation, and
   * (Dan 2026-11-08) never goes silent: an agent with nobody entered is told so.
   */
  /* The filter can only ever be on while there is something to filter to. */
  const canFilterDownline = myPlayers.ready && myPlayers.summary.entered > 0;
  const filterActive = downlineOnly && canFilterDownline;

  const visible = useMemo(() => {
    if (!filterActive) return ranked;
    // The hero stays visible under the filter: an agent who is also playing
    // still wants their own row, and a list that hides you is disorienting.
    return ranked.filter(
      (row) =>
        downlineIds.has(row.entry.user_id) ||
        (!!currentUserId && row.entry.user_id === currentUserId)
    );
  }, [ranked, filterActive, downlineIds, currentUserId]);

  /**
   * DISTANCE TO THE MONEY.
   *
   * The number a player in a running tournament wants above everything else on
   * this tab, and the board could not answer it. It is read off the same
   * `payout_structure` parser Rewards and Detail use, so all three agree about
   * where the bubble is - and it renders nothing at all when no structure has
   * been published, rather than claiming the bubble is 0th.
   */
  const deepestPaidPlace = useMemo(
    () => lastPaidPlace(resolvePayoutStructure(tournament)),
    [tournament]
  );

  const money = useMemo(() => {
    if (deepestPaidPlace <= 0 || living.length === 0) return null;
    const toBust = living.length - deepestPaidPlace;
    if (toBust <= 0) return { state: 'in' as const, toBust: 0 };
    if (toBust === 1) return { state: 'bubble' as const, toBust: 1 };
    return { state: 'away' as const, toBust };
  }, [deepestPaidPlace, living.length]);

  // ── watch flow ──────────────────────────────────────────────────────────────
  const handlePick = useCallback((entry: TournamentEntry) => {
    setPicked(entry);
  }, []);

  const confirmWatch = useCallback(() => {
    // Confirm against the complete current field, not the row captured before
    // a balance move or elimination while this dialog was open.
    const current = picked ? merged.find((row) => row.user_id === picked.user_id) : undefined;
    const entry = current
      ? { ...current, ...pendingPatches.current.get(current.user_id) }
      : undefined;
    setPicked(null);
    // Only reachable if the seat vanished between the click and the confirm.
    if (!entry?.table_id || isOut(entry) || !onWatchPlayer) {
      toast.warning('That Player Is No Longer Seated');
      return;
    }
    if (!openTableIds.has(entry.table_id)) {
      toast.warning('That Table Is No Longer Available');
      return;
    }
    /* Through the page's one door, not a navigate of this tab's own: the page
       knows whether it is the in-game popup, and there a watch has to put the
       popup away or the table it opens stays hidden behind it. */
    onWatchPlayer(entry.table_id, tableNameById.get(entry.table_id) || entry.username, {
      tournamentId,
      userId: entry.user_id,
      username: entry.username,
    });
  }, [picked, merged, onWatchPlayer, tableNameById, openTableIds, toast, tournamentId]);

  const pickedCurrent = picked
    ? merged.find((entry) => entry.user_id === picked.user_id)
    : undefined;

  // ── render ──────────────────────────────────────────────────────────────────
  if (entries.length === 0) {
    return (
      <div className="tl-panel rk-panel">
        <div className="tl-empty">
          <span>No Players Yet</span>
          <span className="tl-empty__hint">Rankings Appear As Soon As The Field Fills</span>
        </div>
      </div>
    );
  }

  const isRegistering = String(tournament.status || '').toUpperCase() === 'REGISTERING';
  const isFinished = String(tournament.status || '').toUpperCase() === 'COMPLETED';
  const finished = finishedFieldSummary(tournament, entries);
  const finishedPool = displayTotalPool(
    tournament.prize_pool,
    tournament.guaranteed_prize,
    tournament.bounty_pool,
    tournament.total_rake,
    tournament.prize_pool_finalized === true
  );
  const finishedPaid =
    finished.paid > 0 ? finished.paid : (resolvePayoutStructure(tournament) ?? []).length;

  const heroStack = hero ? safePositive(hero.chips) : 0;
  const heroBB = hero && bigBlind > 0 ? Math.trunc(heroStack / bigBlind) : null;
  const heroOut = hero ? isOut(hero) : false;
  const heroQualified = hero ? isRecordedSatelliteQualifier(tournament, hero) : false;
  const heroAboveAvg = heroStack >= avgStack;
  /* How far off the chip lead. Zero when the hero IS the leader, which is a
     different sentence and gets one. */
  const heroLeaderGap = Math.max(0, leaderChips - heroStack);

  return (
    <div className="tl-panel rk-panel" data-registering={isRegistering}>
      {/* ── Field summary ──────────────────────────────────────────────── */}
      {isFinished ? (
        /* A FINISHED EVENT (2026-10-04). Nobody remains and nothing is in
           play, so the three live tiles read "0, 0, 0" under a list of seat
           winners holding chips - while Detail counted those same winners as
           seven players remaining. Both tabs now print what happened, from
           finishedFieldSummary. */
        <div className="tl-stat-grid rk-stats">
          <div className="tl-stat">
            <span className="tl-stat__label">Entries</span>
            <span className="tl-stat__value tl-stat__value--accent">{chips(finished.entries)}</span>
            <span className="tl-stat__sub">Final</span>
          </div>
          <div className="tl-stat">
            <span className="tl-stat__label">Prize Pool</span>
            <span className="tl-stat__value">
              {finishedPool > 0 ? chipsCompact(finishedPool) : '-'}
            </span>
            <span className="tl-stat__sub">Final</span>
          </div>
          {finished.qualified > 0 ? (
            <div className="tl-stat">
              <span className="tl-stat__label">Qualified</span>
              <span className="tl-stat__value">{chips(finished.qualified)}</span>
              <span className="tl-stat__sub">Qualified For Target</span>
            </div>
          ) : (
            <div className="tl-stat">
              <span className="tl-stat__label">Places Paid</span>
              <span className="tl-stat__value">{finishedPaid > 0 ? chips(finishedPaid) : '-'}</span>
              <span className="tl-stat__sub">Final</span>
            </div>
          )}
        </div>
      ) : (
        <div className="tl-stat-grid rk-stats">
          <div className="tl-stat">
            <span className="tl-stat__label">Remaining</span>
            <span className="tl-stat__value tl-stat__value--accent">{chips(living.length)}</span>
            <span className="tl-stat__sub">Of {chips(ordered.length)}</span>
          </div>
          <div className="tl-stat">
            <span className="tl-stat__label">Average Stack</span>
            <span className="tl-stat__value">
              {isRegistering && !totalChips ? '-' : stackChips(avgStack)}
            </span>
            <span className="tl-stat__sub">
              {isRegistering && !totalChips
                ? startingDepthBB !== null
                  ? `${chips(startingDepthBB)} BB Start`
                  : '--'
                : avgStackBB !== null
                  ? `${chips(avgStackBB)} BB`
                  : '--'}
            </span>
          </div>
          <div className="tl-stat">
            <span className="tl-stat__label">Total Chips</span>
            <span className="tl-stat__value">
              {isRegistering && !totalChips ? '-' : stackChips(totalChips)}
            </span>
            <span className="tl-stat__sub">In Play</span>
          </div>
        </div>
      )}

      {/* ── Distance to the money. Absent when no structure is published, so
             this can never claim a bubble that does not exist. ────────────── */}
      {!isRegistering && money && (
        <div
          className={`rk-money rk-money--${money.state}`}
          /* Announced ONLY for the two states worth interrupting for: the
             bubble, and the moment the field is all paid. The counting-down
             state changes every time anybody in a thousand-player field busts,
             and a live region on that talks over the whole page - the same
             reason the level clock is `aria-live="off"` on Detail. */
          aria-live={money.state === 'away' ? 'off' : 'polite'}
        >
          <span className="rk-money__label">
            {money.state === 'in'
              ? 'The Field Is In The Money'
              : money.state === 'bubble'
                ? 'On The Bubble'
                : 'To The Money'}
          </span>
          <span className="rk-money__value">
            {money.state === 'in'
              ? `Deepest Paid Place ${ordinal(deepestPaidPlace)}`
              : money.state === 'bubble'
                ? 'One Player To Go'
                : `${chips(money.toBust)} To Bust`}
          </span>
        </div>
      )}

      {/* ── Your position: pinned, and absent entirely when it is not yours ── */}
      {hero && (
        <div className={`rk-hero${heroOut ? ' rk-hero--out' : ''}`}>
          <div className="rk-hero__head">
            <span className="rk-hero__label">
              {heroQualified ? 'Your Result' : heroOut ? 'You Finished' : 'Your Current Position'}
            </span>
            <span className="rk-hero__rank">
              {heroQualified
                ? 'Qualified'
                : heroOut
                  ? ordinal(hero.position || heroIndex + 1)
                  : ordinal(activeRanks.get(hero.user_id) ?? heroIndex + 1)}
            </span>
          </div>
          <div className="rk-hero__figures">
            <span className="rk-hero__figure">
              <span className="tl-stat__label">Chips</span>
              <span className="tl-num tl-num--accent">{chips(heroStack)}</span>
            </span>
            <span className="rk-hero__figure">
              <span className="tl-stat__label">Big Blinds</span>
              <span className="tl-num">{heroBB === null ? '-' : chips(heroBB)}</span>
            </span>
            <span className="rk-hero__figure">
              {/* The chip-leader gap, which the board could answer and never
                  did. "Below average" tells a player they are behind; this
                  tells them by how much, which is the number they act on. */}
              <span className="tl-stat__label">
                {heroQualified
                  ? 'Outcome'
                  : heroOut
                    ? 'Versus Average'
                    : heroLeaderGap === 0
                      ? 'Chip Lead'
                      : 'Off The Lead'}
              </span>
              {heroQualified ? (
                <span className="tl-badge tl-badge--good">Qualified</span>
              ) : heroOut ? (
                <span className="tl-badge tl-badge--mute">Out</span>
              ) : heroLeaderGap === 0 ? (
                <span className="tl-badge tl-badge--good">You Lead</span>
              ) : (
                <span className={`tl-num${heroAboveAvg ? '' : ' rk-hero__behind'}`}>
                  {stackChips(heroLeaderGap)}
                </span>
              )}
            </span>
          </div>
        </div>
      )}

      {/* ── Your players: drawn for anyone who carries a downline, in every
             state (Dan 2026-11-08), including nobody entered and nobody left.
             Mine Only appears only when there is someone to filter to. ── */}
      {myPlayers.ready && (
        <MyPlayersCard
          summary={myPlayers.summary}
          tournamentId={tournament.id}
          onWatchPlayer={onWatchPlayer}
          action={
            canFilterDownline ? (
              <button
                type="button"
                className={`rk-filter${filterActive ? ' rk-filter--on' : ''}`}
                onClick={() => setDownlineOnly((on) => !on)}
                aria-pressed={filterActive}
              >
                {filterActive ? 'Show All' : 'Mine Only'}
              </button>
            ) : undefined
          }
        />
      )}

      <div className="tl-section-head rk-head">
        <h3>
          Ranking
          {isCurrentBba && (
            <span className="tl-badge" title="Big Blind Ante">
              {' '}
              BBA
            </span>
          )}
        </h3>
        <span className="tl-section-note">
          {filterActive
            ? 'Your Players, In Field Order'
            : isRegistering && startingDepthBB !== null
              ? `Starting Depth ${chips(startingDepthBB)} BB`
              : 'Marker Shows The Average Stack'}
        </span>
      </div>

      {isSatellite && isFinished && satelliteAwardNotice(awardEvidence, entries) && (
        <p className="tl-empty__hint" role="status">
          {satelliteAwardNotice(awardEvidence, entries)}
        </p>
      )}

      {/* The list scrolls inside itself, so the page keeps one scrollbar and
          the locked footer below it never moves. */}
      <ul
        className={`tl-list tl-scroll rk-list${visible.length > DENSE_FIELD ? ' rk-list--dense' : ''}`}
      >
        {visible.map(({ entry, rank, out, qualified }) => {
          const pulse = pulses.get(entry.user_id);
          return (
            <RankRow
              key={entry.id || entry.user_id}
              entry={entry}
              rank={rank}
              qualified={qualified}
              isHero={!!currentUserId && entry.user_id === currentUserId}
              isDownline={downlineIds.has(entry.user_id)}
              noteColor={noteColorFor(entry.user_id)}
              out={out}
              leaderChips={leaderChips}
              avgStack={avgStack}
              bigBlind={bigBlind}
              tableName={entry.table_id ? tableNameById.get(entry.table_id) : undefined}
              pulseDir={pulse?.dir ?? 0}
              pulseAmount={pulse?.amount ?? 0}
              awardLabel={
                isSatellite && isFinished && Number(entry.prize) > 0
                  ? satelliteAwardLabel(
                      awardEvidence.awardFor(entry.user_id, entry.prize, entry.position),
                      Number(entry.prize),
                      (value) => formatPrizeAtUnit(value, awardUnitCents),
                      moneySuffixAtUnit(awardUnitCents)
                    )
                  : undefined
              }
              eventRunning={eventRunning && !!entry.table_id && openTableIds.has(entry.table_id)}
              onPick={handlePick}
            />
          );
        })}
      </ul>

      {pickedCurrent && (
        <WatchModal
          entry={pickedCurrent}
          tableName={pickedCurrent.table_id ? tableNameById.get(pickedCurrent.table_id) : undefined}
          bigBlind={bigBlind}
          onCancel={() => setPicked(null)}
          onConfirm={confirmWatch}
        />
      )}
    </div>
  );
}
