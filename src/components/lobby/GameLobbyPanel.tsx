import { payoutSharePercent } from '../../utils/tournamentPrizeFunding';
import { formatWaitlistTableSpawnCallout } from '../../lib/waitlistUx';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * GAME LOBBY PANEL — the selected game's dedicated lobby (Lobby V2)
 * ═══════════════════════════════════════════════════════════════════════════════
 * Opens when a lobby row is selected. The player reviews the game here BEFORE
 * committing anything: selecting a row never joins, registers, or spends.
 * Every action button below calls the EXISTING platform flow passed in from
 * ClubHomePage (navigate-to-table seat+buy-in, WaitlistService, TournamentService
 * register/unregister, spinQuickJoin). No parallel join systems.
 *
 * Desktop: right-side drawer. Small screens: full-width sheet. Esc closes.
 *
 * ONE FRAME: THE GAME CARD (Dan 2026-10-23): "ONLY THE 'GAME CARD' SHOULD
 * HAVE A FRAME, ALL THE REST OF THE INFO SHOULD BE DISPLAYED IN ITS REGULAR
 * WEB PAGE LAYOUT, NOT THE BULKY FRAME BELOW IT." The approved game card keeps
 * its art; every section under it (Game Information, Seat Map, Rules, Waiting
 * List, and the tournament Overview / Blind Structure / Payouts / Format) is a
 * plain PanelSection: a lit heading, rows on hairline rules, no chassis.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { gameInviteText, gameInviteUrl, lobbyEntryInviteTarget, shareLink } from '../../lib/share';
import { usePrivateGameInviteLauncher } from '../../hooks/usePrivateGameInviteLauncher';
import { ShareLinkFallback } from '../common/ShareLinkFallback';
import { InviteLinkIcon } from '../table/TableMenuIcons';
import ArenaGameCard from './game-cards/ArenaGameCard';
import { useSatelliteDestination } from './game-cards/useTournamentCardText';
import { arenaGameCardDataFromEntry } from './game-cards/arenaGameCardAdapter';
import type { ArenaGameCardActions } from './game-cards/arenaGameCardTypes';
import type { LobbyEntry, LobbyTableRow, LobbyTournamentRow, RuleMedallion } from './lobbyEntries';
import { parseBlindStructure, tournamentBlinds, tournamentLevel } from './tournamentFigures';
import { parseTableSettings, seatsTakenLabel, seatFirstJoinable } from './lobbyEntries';
import { cashBuyInRange } from '../../lib/cashBuyIn';
import { tournamentService, type TournamentWithArena } from '../../services/TournamentService';
import { fetchCashGameLobby, waitingListRows } from '../../services/cashGameLobby';
import { waitlistService } from '../../services/WaitlistService';
import { tableService } from '../../services/TableService';
import { supabase } from '../../lib/supabase';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { formatBuyIn } from '../../utils/buyIn';
import { withClubContext } from '../../utils/clubScopedPath';
import { reportError } from '../../utils/errorReporter';
import { useAppNavigate, useInTabLobby } from '../../context/InTabLobbyContext';
import type { Tournament, BlindLevel } from '../../types/database.types';
import {
  effectivePlaceLadderPool,
  effectivePrizePool,
  isBountyOnlyPko,
  placePrize,
  resolvePayoutStructure,
  tournamentRowUnitCents,
} from '../tournament/details/types';
import type { PayoutPlace } from '../tournament/details/types';
import {
  satelliteLeftOverLine,
  satelliteNextSeatLine,
  satellitePlanMoney,
  satelliteSeatsLine,
  useSatellitePlanFor,
} from '../tournament/details/useSatelliteAwardPlan';
import { staffTickLine, tickIsStale } from './cashGameTick';
import { lobbyDayStart } from './lobbyDay';
import { titleCase } from '../../utils/titleCase';
import { tournamentStartsWhenFull } from '../../utils/tournamentPresentation';
import './GameLobbyPanel.css';
import PlayerAvatar from '../avatars/PlayerAvatar';
import { avatarService } from '../../services/AvatarService';
import { ArenaEventCard } from './ArenaEventCard';
import './PremiumGameLobbyPanel.css';
import { formatPrizeAtUnit, formatTableChips } from '../../utils/format';
import { mediaUrl } from '../../utils/mediaBase';
import { PlayerNoteMarker } from '../common/PlayerNoteMarker';
import { useNoteMarkerLookup } from '../../hooks/useNoteMarkerLookup';

const cashLobbySurface = {
  '--cash-lobby-quilt': `url("${mediaUrl('images/global-header/quilted-leather.370c7d78b5.webp')}")`,
} as CSSProperties;

export interface GameLobbyPanelProps {
  entry: LobbyEntry;
  clubId: string;
  currentUserId: string | null;
  waitlisted: boolean;
  seated: boolean;
  registered: boolean;
  /** An action (register / unregister / waitlist) is in flight. */
  busy: boolean;
  onClose: () => void;
  onJoinTable: (tableId: string) => void;
  onViewCashTable?: (tableId: string) => void;
  /** Why no seat can be taken on this whole board; see LobbyRowContext. */
  seatsClosedLabel?: string;
  /** Why no tournament can be entered on this whole board; see LobbyRowContext. */
  registrationClosedLabel?: string;
  onWaitlistToggle: (tableId: string, joining: boolean) => void;
  onRegister: (t: LobbyTournamentRow) => void;
  onUnregister: (t: LobbyTournamentRow) => void;
  onSpinJoin: (t: LobbyTournamentRow, variant: 'spin' | 'sng') => void;
  /**
   * THE TICK FOR STAFF (Dan 2026-09-05): owner or staff of the club. On a
   * must-move game the panel reads `cash_games.last_tick_at` and
   * `last_tick_actions` and prints one monospace line under the game facts.
   * Players never see it.
   */
  staff?: boolean;
  /** Club owner / admin only: opens the existing delete confirmation flow. */
  canDelete?: boolean;
  onDeleteTable?: (tableId: string) => void;
  /** True inside the MultiTablePage embed: links must not navigate the host
      page, so the footer back-link becomes a plain close. */
  embedded?: boolean;
  /** Sender's Share & Invite code for chip clubs (attached as ?i=<CODE> on invites). */
  inviteCode?: string | null;
}

type TournTab = 'overview' | 'structure' | 'payouts';

interface DrawerQueue {
  count: number;
  rows: { id: string; userId: string; name: string; position: number; joinedAt?: string }[];
}

async function readDrawerQueue(
  tableId: string,
  gameId: string | null
): Promise<DrawerQueue | null> {
  if (gameId) {
    const { waitlist } = await fetchCashGameLobby(gameId);
    if (!Number.isSafeInteger(waitlist?.waiting) || waitlist.waiting < 0) return null;
    return {
      count: waitlist.waiting,
      rows: waitingListRows(waitlist.players, null).map((row) => ({
        id: row.key,
        userId: row.key,
        name: row.name,
        position: row.position,
      })),
    };
  }
  const entries = await waitlistService.getTableWaitlist(tableId);
  if (!entries) return null;
  return {
    count: entries.filter((row) => row.status === 'waiting').length,
    rows: entries.map((row) => ({
      id: row.id,
      userId: row.userId,
      name: row.displayName || 'Player',
      position: row.position,
      joinedAt: row.joinedAt,
    })),
  };
}

// Queue and seat identities can change without changing either board count.
// Refresh only the open, visible drawer and allow at most one request per resource.
function refreshVisibleCashDetail(read: () => Promise<void>, initial = true) {
  let reading = false;
  const refresh = () => {
    if (document.hidden || reading) return;
    reading = true;
    void read().finally(() => {
      reading = false;
    });
  };
  if (initial) refresh();
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', refresh);
  const interval = window.setInterval(refresh, 60_000);
  return () => {
    window.clearInterval(interval);
    window.removeEventListener('focus', refresh);
    document.removeEventListener('visibilitychange', refresh);
  };
}

/** How long a queued player has ACTUALLY been waiting, from created_at.
 *  (Dan 2026-08-26: replaced the fabricated ~5m-per-position ETA.) */
function waitedLabel(joinedAt: string): string {
  const t = new Date(joinedAt).getTime();
  if (!Number.isFinite(t)) return '';
  const mins = Math.floor((Date.now() - t) / 60000);
  if (mins < 1) return 'Just Joined';
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

interface CtaSpec {
  label: string;
  kind: 'primary' | 'secondary' | 'gold' | 'danger' | 'disabled';
  run?: () => void;
  link?: string;
  needsAuth?: boolean;
  note?: string;
}

/* THE FIRST LETTER OF EVERY WORD (Dan 2026-09-14): a medallion's label and
   its explanation are data, and they are Title Cased where they print. */
const titleCaseRule = (r: RuleMedallion): RuleMedallion => ({
  ...r,
  label: titleCase(r.label),
  detail: r.detail && titleCase(r.detail),
  tip: titleCase(r.tip),
});

/** One rule under its label - the label lit blue on a console, plain on the
 *  approved cash sheet, which paints its own ink. */
function RuleLine({ r, lit }: { r: RuleMedallion; lit?: boolean }) {
  return (
    <li>
      <b className={lit ? 'sc-label sc-ink--blue' : undefined}>
        {r.label}
        {r.detail ? ` ${r.detail}` : ''}
      </b>
      <span>{r.tip}</span>
    </li>
  );
}

/** A section under the game card, laid out as an ordinary page section. */
function PanelSection({
  title,
  pill,
  pillInk = 'blue',
  children,
  ...rest
}: {
  title: string;
  pill?: string;
  pillInk?: 'blue' | 'green';
  children?: ReactNode;
  id?: string;
  role?: string;
  'aria-labelledby'?: string;
  tabIndex?: number;
}) {
  return (
    <section className="glp__section glp__console" {...rest}>
      <div className="glp__section-head">
        <h3 className="glp__h">{title}</h3>
        {pill && <span className={`glp__pill glp__pill--${pillInk}`}>{pill}</span>}
      </div>
      {children}
    </section>
  );
}

const lvlNum = (
  l: BlindLevel,
  snake: 'small_blind' | 'big_blind' | 'duration_minutes',
  camel: 'smallBlind' | 'bigBlind' | 'durationMinutes'
) => Number(l[snake] ?? l[camel] ?? 0);

export default function GameLobbyPanel(props: GameLobbyPanelProps) {
  const navigate = useAppNavigate();
  const {
    entry,
    clubId,
    currentUserId,
    waitlisted,
    seated,
    registered,
    busy,
    onClose,
    onJoinTable,
    onViewCashTable,
    seatsClosedLabel,
    registrationClosedLabel,
    onWaitlistToggle,
    onRegister,
    onUnregister,
    onSpinJoin,
    canDelete,
    onDeleteTable,
    embedded,
    staff,
    inviteCode,
  } = props;

  /**
   * Am I rendered inside a MultiTablePage lobby tab?
   *
   * The context is the authority — it is non-null exactly when a lobby tab is
   * hosting this subtree — and the prop is kept as an override so existing
   * callers are untouched. Either one being true is enough; see the back link
   * at the foot of this component for what turns on it.
   */
  const isEmbedded = useInTabLobby() !== null || Boolean(embedded);

  const isCash = entry.kind === 'cash';
  const isLightning = isCash && Boolean(entry.game?.lightning);
  /* The viewer's private notes on the players at this game. Withheld at an
     anonymous table and in a Lightning pool, where a marker on a seat would
     say who the seat is. */
  const noteColorFor = useNoteMarkerLookup({
    viewerId: currentUserId,
    anonymous: isLightning || entry.rules.some((rule) => rule.key === 'anonymous'),
  });
  /* The drawer declared role=dialog aria-modal=true and trapped nothing:
     focus stayed on the lobby row behind it, Tab walked the page underneath,
     and a screen-reader user was never taken into the dialog they had just
     opened. useFocusTrap moves focus in, cycles Tab inside, and restores it
     to the row on close. */
  const panelRef = useFocusTrap(true);

  const backdropRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!isEmbedded) return;
    const backdrop = backdropRef.current;
    const header = document.querySelector<HTMLElement>(
      '.multi-table-page__lobby-tab:not([data-lobby-held]) > [data-in-tab="true"]'
    );
    if (!backdrop || !header) return;
    const placeBelowHeader = () => {
      backdrop.style.setProperty(
        '--glp-top',
        Math.max(0, header.getBoundingClientRect().bottom) + 'px'
      );
    };
    placeBelowHeader();
    const observer = new ResizeObserver(placeBelowHeader);
    observer.observe(header);
    if (header.parentElement) observer.observe(header.parentElement);
    window.addEventListener('resize', placeBelowHeader);
    document.addEventListener('scroll', placeBelowHeader, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', placeBelowHeader);
      document.removeEventListener('scroll', placeBelowHeader, true);
      backdrop.style.removeProperty('--glp-top');
    };
  }, [isEmbedded]);

  /* Lock the page behind the drawer. On a phone the sheet is full-screen and
     the lobby scrolled underneath it, so closing put the player somewhere
     they had never scrolled to. */
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  // ── Esc closes the panel ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // ── Detail data (read-only enrichment; actions never depend on it) ──
  const [tournament, setTournament] = useState<TournamentWithArena | null>(null);
  const [tournamentFieldSize, setTournamentFieldSize] = useState<number | null>(null);
  const gameId = entry.game?.id ?? null;
  const [queue, setQueue] = useState<DrawerQueue | null>(null);
  const waitlistSnapshotRef = useRef<{
    tableId: string;
    gameId: string | null;
    count?: number;
    waitlisted: boolean;
  } | null>(null);
  const [avgPot, setAvgPot] = useState<number | null>(null);
  const [seatMap, setSeatMap] = useState<
    { seat_number: number; user_id: string; avatarUrl?: string }[] | null
  >(null);
  const [tick, setTick] = useState<{
    last_tick_at: string | null;
    last_tick_actions: unknown;
    readAt: number;
  } | null>(null);
  const [tab, setTab] = useState<TournTab>('overview');
  const [detailError, setDetailError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setTournament(null);
    setTournamentFieldSize(null);
    setQueue(null);
    setSeatMap(null);
    waitlistSnapshotRef.current = null;
    setAvgPot(null);
    setTab('overview');
    setDetailError(false);

    if (isCash) {
      tableService
        .getAveragePot(entry.id, lobbyDayStart(new Date()))
        .then((v: number | null) => {
          if (!cancelled && v != null && Number.isFinite(Number(v))) setAvgPot(Number(v));
        })
        .catch((e) => reportError(e, 'GameLobbyPanel.loadAveragePot'));
    } else {
      Promise.all([
        tournamentService.getTournament(entry.id),
        supabase
          .from('tournament_players')
          .select('id', { count: 'exact', head: true })
          .eq('tournament_id', entry.id),
      ])
        .then(([t, countResult]) => {
          if (cancelled) return;
          setTournament(t);
          if (countResult.error) {
            reportError(countResult.error, 'GameLobbyPanel.loadTournamentFieldSize');
          } else {
            setTournamentFieldSize(
              typeof countResult.count === 'number' ? countResult.count : null
            );
          }
        })
        .catch((e) => {
          reportError(e, 'GameLobbyPanel.loadTournament');
          if (!cancelled) setDetailError(true);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [entry.id, isCash]);

  // The parent changes waitlisted optimistically while busy. Refresh only
  // after it settles, and remember completed reads so a refused action keeps
  // the verified queue without another request.
  useEffect(() => {
    if (!isCash || isLightning || busy) return;
    const previous = waitlistSnapshotRef.current;
    const sameSource = previous?.tableId === entry.id && previous.gameId === gameId;
    const confirmed =
      sameSource && previous.count === entry.waitingCount && previous.waitlisted === waitlisted;
    if (!sameSource) setQueue(null);
    let cancelled = false;
    const stop = refreshVisibleCashDetail(async () => {
      try {
        const result = await readDrawerQueue(entry.id, gameId);
        if (cancelled) return;
        waitlistSnapshotRef.current = result
          ? { tableId: entry.id, gameId, count: entry.waitingCount, waitlisted }
          : null;
        setQueue(result);
      } catch (error) {
        if (cancelled) return;
        waitlistSnapshotRef.current = null;
        setQueue(null);
        reportError(error, 'GameLobbyPanel.loadWaitlist');
      }
    }, !confirmed);
    return () => {
      cancelled = true;
      stop();
    };
  }, [entry.id, entry.waitingCount, gameId, isCash, isLightning, busy, waitlisted]);

  // ── Seat map (cash only; table_seats is public-read). Keyed on
  //    entry.players so a realtime seat change refreshes the map without
  //    refetching the waitlist or the average pot. Read-only enrichment:
  //    nothing below ever depends on it. ──
  /* No seat map at an anonymous table (2026-12-08): it drew each seated
     player's picture, which says who the seat is, and the database now
     returns another seat's row there only to the club's staff. */
  const seatMapAnonymous = entry.rules.some((rule) => rule.key === 'anonymous');
  useEffect(() => {
    if (!isCash || entry.capacity <= 0 || seatMapAnonymous) {
      setSeatMap(null);
      return;
    }
    let cancelled = false;
    /* Awaited inside a try, not left as a bare `.then`. A Supabase builder is
       a PromiseLike that REJECTS on a transport failure - it only resolves
       with `{ error }` for query-level errors - and a PromiseLike has no
       `.catch`, so there was nowhere to put the handler and a dropped
       connection here surfaced as an unhandled rejection. The seat map is a
       nice-to-have; failing to get it must not raise. */
    const stop = refreshVisibleCashDetail(async () => {
      try {
        const { data, error } = await supabase
          .from('table_seats')
          .select('seat_number, user_id')
          .eq('table_id', entry.id)
          .is('left_at', null);
        if (cancelled) return;
        if (error) {
          /* `!error && data` swallowed this silently. The seat map is read-only
             enrichment and correctly stays HIDDEN on failure - it is never drawn
             as "every seat empty" - but a failure nobody records is a failure
             nobody can fix. */
          reportError(error, 'GameLobbyPanel.loadSeatMap');
          setSeatMap(null);
          return;
        }
        const seats = data ?? [];
        setSeatMap(seats);
        if (seats.length) {
          try {
            const avatars = await avatarService.getUserAvatars(seats.map((seat) => seat.user_id));
            if (!cancelled && avatars.size > 0) {
              setSeatMap(seats.map((seat) => ({ ...seat, avatarUrl: avatars.get(seat.user_id) })));
            }
          } catch (error) {
            if (!cancelled) reportError(error, 'GameLobbyPanel.loadSeatAvatars');
          }
        }
      } catch (err) {
        if (cancelled) return;
        setSeatMap(null);
        reportError(err, 'GameLobbyPanel.loadSeatMap');
      }
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [entry.id, isCash, entry.capacity, entry.players, seatMapAnonymous]);

  // ── THE TICK FOR STAFF (Dan 2026-09-05). Staff only, must-move games only:
  //    the controller's last pass, read straight off cash_games (its columns;
  //    authenticated may read the row - cash_games_read) on open and every
  //    ten seconds while the panel is up. Read-only enrichment: a failed read
  //    prints nothing and never raises. ──
  useEffect(() => {
    setTick(null);
    if (!isCash || !staff || !gameId) return;
    let cancelled = false;
    let reading = false;
    const read = async () => {
      if (reading) return;
      reading = true;
      try {
        const { data, error } = await supabase
          .from('cash_games')
          .select('last_tick_at, last_tick_actions')
          .eq('id', gameId)
          .maybeSingle();
        if (cancelled) return;
        if (error) throw error;
        setTick(
          data
            ? {
                last_tick_at: data.last_tick_at ?? null,
                last_tick_actions: data.last_tick_actions ?? null,
                readAt: Date.now(),
              }
            : null
        );
      } catch (error) {
        if (cancelled) return;
        setTick(null);
        reportError(error, 'GameLobbyPanel.loadTick');
      } finally {
        reading = false;
      }
    };
    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (!isHidden()) void read();
    const id = window.setInterval(() => {
      if (!isHidden()) void read();
    }, 15_000);
    const onVisible = () => {
      if (!isHidden()) void read();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isCash, staff, gameId]);

  // ── CTA derivation from EXISTING state, never invented ──
  const cta = useMemo<CtaSpec>(() => {
    if (isCash) {
      const t = entry.raw as LobbyTableRow;
      const status = String(t.status || '').toLowerCase();
      /* GATE 6 (OPORD 1.4 s2.9): a must-move GAME is joined, viewed and
         watched as a game - the platform picks the table. The words say so. */
      const game = Boolean(entry.game);
      if (seated)
        return {
          label: game ? 'Return To Game' : 'Return To Table',
          kind: 'gold' as const,
          run: () => onJoinTable(entry.id),
        };
      /* `entry.status` is 'closed' for a disabled must-move game too
         (cashEntry reads cash_games.enabled), not only for a closed table. */
      if (status === 'closed' || status === 'deleted' || entry.status === 'closed')
        return {
          label: game ? `Game ${entry.statusLabel}` : `Table ${entry.statusLabel}`,
          kind: 'disabled' as const,
        };
      if (status === 'paused') return { label: 'Game Paused', kind: 'disabled' as const };
      const full = !isLightning && entry.capacity > 0 && entry.players >= entry.capacity;
      const spawnNote =
        full && typeof entry.waitingCount === 'number'
          ? (formatWaitlistTableSpawnCallout(entry.waitingCount) ?? undefined)
          : undefined;
      if (full && waitlisted)
        return {
          label: 'Leave Waitlist',
          kind: 'danger' as const,
          run: () => onWaitlistToggle(entry.id, false),
          needsAuth: true,
          note: spawnNote,
        };
      /* THE CLOSED GATE COMES BEFORE THE QUEUE (2026-09-12). This tested
         `full` first, so the one board that could still offer an action while
         the arena was closed was a board with no seats on it: a full table
         offered Join Waitlist, and the queue's entire purpose is to lead to a
         buy-in the door would then refuse. The hold it promises is sixty
         seconds long, so the player is not queuing for later, they are queuing
         to be handed a seat they cannot take. Leaving a queue stays available
         above, because a player already on one must always be able to get off.

         The arena's ladder is listed while funded play is closed and the
         buy-in door refuses every seat. Offering the action here would send
         the player to a panel whose only outcome is an error. */
      if (seatsClosedLabel)
        return {
          label: seatsClosedLabel,
          kind: 'disabled' as const,
          note: 'The Tables Are Listed So You Can Watch. Seats Open Later.',
        };
      if (full)
        return {
          label: 'Join Waitlist',
          kind: 'secondary' as const,
          run: () => onWaitlistToggle(entry.id, true),
          needsAuth: true,
          note: spawnNote,
        };
      /* LIGHTNING TRANSITION PHASE 5: the game is switching modes and its
         tables are halted until the switch commits. Shown, not offered. */
      if (entry.game?.switching) return { label: 'Join Game', kind: 'disabled' as const };
      /* LIGHTNING PHASE 6: no table, no seat; the page opens the Lightning route. */
      if (entry.game?.lightning)
        return {
          label: 'Join Lightning',
          kind: entry.game.lightning.joinsClosed ? ('disabled' as const) : ('primary' as const),
          run: () => onJoinTable(entry.id),
          note: 'Buy In Once And Play One Stream Of Hands',
        };
      return {
        label: game ? 'Join Game' : 'Join Table',
        kind: 'primary' as const,
        run: () => onJoinTable(entry.id),
        note: game
          ? 'The Game Seats You At The Right Table, Or Holds Your Place'
          : 'Pick Your Seat And Buy In At The Table',
      };
    }

    const t = entry.raw as LobbyTournamentRow;
    const st = entry.status;
    if (entry.kind === 'unknown') {
      if (st === 'completed' || st === 'running') {
        return {
          label: st === 'completed' ? 'Results' : 'Watch',
          kind: 'secondary' as const,
          link: withClubContext(`/tournaments/${entry.id}`, clubId),
        };
      }
      return { label: 'Entry Unavailable', kind: 'disabled' as const };
    }
    // The lobby labels a filled seat-first game Running before the engine
    // starts it. Only the authoritative RUNNING row enables this exception.
    const hasStarted = String(t.status || '').toUpperCase() === 'RUNNING';
    if (entry.kind === 'spin') {
      if (registered)
        return { label: 'Return To Game', kind: 'gold' as const, run: () => onSpinJoin(t, 'spin') };
      if (st === 'completed' || st === 'closed')
        return { label: 'Game Over', kind: 'disabled' as const };
      const full = !isLightning && entry.capacity > 0 && entry.players >= entry.capacity;
      /* Capacity blocks buying a seat while filling. Once running, the
         action is Watch, which never needs an empty seat. */
      if (full && !hasStarted) return { label: 'Game Full', kind: 'disabled' as const };
      /* A RUNNING SPIN CANNOT BE JOINED (2026-08-28 audit). This branch had
         no `running` case, so a spin already in progress whose seat count had
         dipped below capacity (a bust-out closes a seat row and
         fn_sync_seat_first_player_count decrements the counter) offered a
         gold "Join Spin" on the buy-in screen — while the board row behind it
         correctly said Watch. `seatFirstJoinable` is the ONE list of dead
         states (running / completed / closed, plus capacity) and LobbyTable
         already uses it; this panel was re-spelling a narrower rule by hand. */
      if (!seatFirstJoinable(entry))
        return { label: 'Watch', kind: 'secondary' as const, run: () => onSpinJoin(t, 'spin') };
      return {
        label: 'Join Spin',
        kind: 'primary' as const,
        run: () => onSpinJoin(t, 'spin'),
        needsAuth: true,
      };
    }
    /* ONLY A HEADS-UP SNG IS SEAT-FIRST (2026-08-28).
       `classifyTournament` calls anything with max_players <= 10 an 'sng',
       but the database's seat-first rule is `variant='spin' OR max_players
       <= 2`, and every other surface applies that split (LobbyTable's action
       column, ClubHomePage's lobbyCtx and handleRegister). This panel did
       not: it sent 6-max and 9-max SNGs down the seat-first path too, where
       `fn_take_seat_and_buy_in` answers not_a_seat_first_game. The player was
       navigated to a table whose seats are inert, never registered and never
       charged — a CTA whose only effect was to relocate them, and no
       reachable entry path to a multi-seat SNG from this panel at all.
       Those are registration games; they fall through to the MTT branch. */
    if (entry.kind === 'sng' && entry.capacity > 0 && entry.capacity <= 2) {
      if (registered)
        return { label: 'Return To Table', kind: 'gold' as const, run: () => onSpinJoin(t, 'sng') };
      if (st === 'completed' || st === 'closed')
        return { label: 'Game Over', kind: 'disabled' as const };
      const full = entry.players >= entry.capacity;
      // As with spins, a full running table remains open to spectators.
      if (full && !hasStarted) return { label: 'Table Full', kind: 'disabled' as const };
      // Same rule as the spin branch above — one list of dead states.
      if (!seatFirstJoinable(entry))
        return { label: 'Watch', kind: 'secondary' as const, run: () => onSpinJoin(t, 'sng') };
      return {
        label: 'Take Seat',
        kind: 'primary' as const,
        run: () => onSpinJoin(t, 'sng'),
        needsAuth: true,
      };
    }
    // MTT
    if (registered && (st === 'running' || st === 'late_reg'))
      return {
        label: 'Return To Tournament',
        kind: 'gold' as const,
        link: withClubContext(`/tournaments/${entry.id}`, clubId),
      };
    if (registered)
      return {
        label: 'Unregister',
        kind: 'danger' as const,
        run: () => onUnregister(t),
        needsAuth: true,
      };
    if (st === 'completed' || st === 'closed')
      return { label: 'Registration Closed', kind: 'disabled' as const };
    if (st === 'running') return { label: 'Registration Closed', kind: 'disabled' as const };
    /* The whole board's door is shut (Diamond Phase 8): the event is listed
       so it can be read, and every registration door refuses until the
       arena's tournament switch is on. Say so rather than offer the button. */
    if (registrationClosedLabel)
      return {
        label: registrationClosedLabel,
        kind: 'disabled' as const,
        note: 'Tournaments Are Listed So You Can Read Them. Registration Opens Later.',
      };
    const full = !isLightning && entry.capacity > 0 && entry.players >= entry.capacity;
    if (full) return { label: 'Tournament Full', kind: 'disabled' as const };
    if (st === 'late_reg')
      return {
        label: 'Late Register',
        kind: 'primary' as const,
        run: () => onRegister(t),
        needsAuth: true,
      };
    return {
      label: 'Register',
      kind: 'primary' as const,
      run: () => onRegister(t),
      needsAuth: true,
    };
  }, [
    seatsClosedLabel,
    clubId,
    registrationClosedLabel,
    entry,
    isCash,
    isLightning,
    seated,
    waitlisted,
    registered,
    onJoinTable,
    onWaitlistToggle,
    onRegister,
    onUnregister,
    onSpinJoin,
  ]);

  const ctaDisabled = cta.kind === 'disabled' || busy || (cta.needsAuth === true && !currentUserId);

  /* The selected cash-table view must be the SAME approved machine as the
     card that opened it. The previous implementation drew a second, generic
     CSS plaque here, so the player moved from real machined artwork into a
     cheaper imitation after one click. Keep one live data adapter and one
     hardware renderer; only the action handlers belong to this dialog. */
  const gameCardData = useMemo(
    () => ({ ...arenaGameCardDataFromEntry(entry), registeredByViewer: seated || registered }),
    [entry, seated, registered]
  );
  const gameCardActions = useMemo<ArenaGameCardActions>(() => {
    const primaryTone =
      cta.kind === 'gold'
        ? 'green'
        : cta.kind === 'danger'
          ? 'red'
          : cta.kind === 'disabled'
            ? 'neutral'
            : 'blue';
    return {
      primaryLabel: cta.label,
      primaryTone,
      primaryDisabled: ctaDisabled,
      busy,
      onPrimary: () => {
        if (cta.link) navigate(cta.link);
        else cta.run?.();
      },
      secondaryLabel: isCash ? (entry.game ? 'View Game' : 'View Table') : 'Details',
      secondaryDisabled: isCash && busy,
      onSecondary: () => {
        if (isCash && onViewCashTable) onViewCashTable(entry.id);
        else
          navigate(
            isCash ? `/table/${entry.id}` : withClubContext(`/tournaments/${entry.id}`, clubId)
          );
      },
    };
  }, [busy, cta, ctaDisabled, entry.id, entry.game, navigate, isCash, clubId, onViewCashTable]);

  // ── Right zone of the plaque ──
  /* The lobby row is the fallback for the two figures the table now prints
     in columns of their own. When the detail fetch fails the panel used to
     hide a Starting Stack the card behind it was still showing, and it never
     showed Current Level at all - so opening a row could tell you LESS than
     the row did. Both come off `entry.raw` when the fetched tournament has
     nothing to add. */
  const tRaw = entry.kind === 'cash' ? null : (entry.raw as LobbyTournamentRow);
  const panelStartingChips = Number(tournament?.starting_chips ?? tRaw?.starting_chips ?? 0) || 0;
  const panelLevel = tRaw ? tournamentLevel(tRaw) : 0;
  const panelBlinds = tRaw ? tournamentBlinds(tRaw) : null;

  /**
   * ── THE STRUCTURE TAB WAS CRASHING THE PANEL ────────────────────────────
   *
   * `tournaments.blind_structure` is a TEXT column holding a JSON array, and
   * TournamentService.getTournament returns the raw row without parsing — but
   * the `Tournament` type declares the field as `BlindLevel[]`, so TypeScript
   * had nothing to say about it. At runtime it is a STRING: `.length` is the
   * character count, which is truthy, and `.map` is not a function. Opening
   * Structure on any MTT threw and took the whole panel down.
   *
   * Every other consumer already guards — TournamentInfoPanel with asArray,
   * TablePage and the lobby table through parseBlindStructure. This was the
   * last one that did not. Array input is passed through so a caller that
   * ever does parse for us keeps working.
   */
  const panelBlindLevels = useMemo<BlindLevel[]>(() => {
    const raw = tournament?.blind_structure as unknown;
    if (Array.isArray(raw)) return raw as BlindLevel[];
    return (parseBlindStructure(typeof raw === 'string' ? raw : null) as BlindLevel[] | null) ?? [];
  }, [tournament?.blind_structure]);

  /**
   * ── AND THE SAME BUG, ONE FIELD OVER (ITEM E audit, 2026-08-26) ─────────
   *
   * `payout_structure` is the SAME kind of TEXT-holding-JSON column as
   * `blind_structure` above, and this panel rendered it raw: on a string,
   * `.length` is the character count (truthy) and `.map` is not a function —
   * the whole panel went down opening Payouts. And even on a real array, the
   * range shapes builders emit ({from:2,to:9} / place:"4-6") rendered as one
   * row with an empty Place cell while RewardsTab showed one row per paid
   * place — two answers about who gets paid, on the buy-in surface.
   *
   * parsePayoutStructure is the ONE parser every tab already uses; it expands
   * ranges to one entry per place, which also gives the rows a real key.
   */
  const panelPayouts = useMemo<PayoutPlace[]>(
    () => resolvePayoutStructure(tournament) ?? [],
    [tournament]
  );
  const panelIsSatellite =
    String(tournament?.variant ?? '').toLowerCase() === 'satellite' ||
    String(tournament?.tournament_type ?? '').toUpperCase() === 'SATELLITE' ||
    Boolean(tournament?.satellite_target_id || tournament?.satellite_target);
  const satelliteDestination = useSatelliteDestination(
    tournament?.satellite_target_id || tournament?.satellite_target
  );
  const guaranteedTickets = Math.max(0, Math.floor(Number(tournament?.satellite_seats) || 0));
  const panelPlaceLadderPool = useMemo<number | null>(() => {
    if (!tournament) return 0;
    if (
      tournament.bubble_protection === true &&
      !panelIsSatellite &&
      tournamentFieldSize === null
    ) {
      return null;
    }
    return effectivePlaceLadderPool(
      tournament.prize_pool,
      tournament.guaranteed_prize,
      panelPayouts,
      tournamentFieldSize ?? 0,
      tournament.bubble_protection === true,
      Number(tournament.buy_in_amount) || 0,
      panelIsSatellite,
      tournament.bounty_pool,
      tournament.total_rake,
      tournament.prize_pool_finalized === true
    );
  }, [panelIsSatellite, panelPayouts, tournament, tournamentFieldSize]);
  /* The Prize column exists when there is an actual places pool to price.
     NO PROJECTED PAYOUTS (Dan, 2026-11-07): each place is priced on the
     prize pool as it stands right now, never on money the house has not yet
     put in. */
  const panelShowsPrize = panelPlaceLadderPool !== null && panelPlaceLadderPool > 0;

  /**
   * THE UNIT THIS EVENT PAYS IN, read from the arena `getTournament` embedded
   * rather than assumed. The prize ladder below is the surface the Diamond
   * build programme named as still speaking chips for a Diamond event, and
   * this is what it speaks instead: `computePlacePrize` snaps every share to
   * this unit and `formatPrizeAtUnit` prints it at the same one, so a player
   * reading a Diamond event sees the whole Diamonds the settlement will pay.
   *
   * `null` while the tournament is still loading is the SQL's own "join found
   * nothing" answer, a cent - and the ladder does not render at all until
   * `tournament` is non-null, so no chip-denominated row is ever painted and
   * then corrected.
   */
  const panelUnitCents = useMemo(() => tournamentRowUnitCents(tournament), [tournament]);
  /* The plan the satellite pays (frozen) or the current pool would pay
     (provisional), the same read Rewards prints (2026-12-09). */
  const panelSatellitePlan = useSatellitePlanFor(panelIsSatellite ? tournament : null).plan;
  const panelPlanMoney = satellitePlanMoney(panelUnitCents);

  const cashRaw = isCash ? (entry.raw as LobbyTableRow) : null;
  /* One helper, so the panel and the card behind it cannot quote different
     buy-ins for the same table — see src/lib/cashBuyIn.ts for why the raw
     columns were the wrong thing to print. It also coerces before it falls
     back, which is what stopped the literal text "NaN" appearing on the
     buy-in plaque when a row carried a null big_blind. */
  const cashRange = cashRaw ? cashBuyInRange(cashRaw) : null;
  const minBuy = cashRange ? cashRange.min : 0;
  const maxBuy = cashRange ? cashRange.max : 0;
  /* ITEM E audit, 2026-08-26: cashBuyInRange returns {min:0,max:0,unknown:true}
     for a row that cannot price itself, and cashBuyIn.ts names the bug of
     ignoring that flag: "Returning 0/0 printed the literal '0' on the card
     and '0 Min / 0 Max' in the panel — a claim about money that is not
     merely unknown but wrong." The card honours it (buyInLabel → '-'); the
     panel read only .min/.max. One formatter, used at every money site. */
  const cashMoney = (n: number): string =>
    cashRange && cashRange.unknown ? '-' : n.toLocaleString();

  // ── Detailed rules list (complete explanations under the plaque) ──
  const settings = isCash ? parseTableSettings(cashRaw?.settings) : null;

  const [inviteFeedback, setInviteFeedback] = useState<'idle' | 'copied' | 'shared'>('idle');
  const [inviteFallbackUrl, setInviteFallbackUrl] = useState('');
  const inviteCopiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setInviteFeedback('idle');
    setInviteFallbackUrl('');
    if (inviteCopiedTimerRef.current) {
      clearTimeout(inviteCopiedTimerRef.current);
      inviteCopiedTimerRef.current = null;
    }
  }, [entry.id]);

  useEffect(
    () => () => {
      if (inviteCopiedTimerRef.current) clearTimeout(inviteCopiedTimerRef.current);
    },
    []
  );

  /* Invite To Game on a Spin or Heads Up still taking seats holds the
     friend's seat (2026-11-22, usePrivateGameInviteLauncher). */
  const privateInvite = usePrivateGameInviteLauncher();
  const handleInviteToGame = useCallback(async () => {
    if (entry.kind === 'spin' || entry.kind === 'sng') {
      const raw = entry.raw as unknown as Record<string, unknown>;
      const taken = await privateInvite.offer({
        id: entry.id,
        name: entry.name,
        status: typeof raw.status === 'string' ? raw.status : null,
        variant: typeof raw.variant === 'string' ? raw.variant : null,
        max_players: Number(raw.max_players ?? entry.capacity ?? 0),
        format_contract: raw.format_contract,
        current_players: Number(raw.current_players ?? entry.players ?? 0),
        buy_in_amount: raw.buy_in_amount as number | string | null | undefined,
        buy_in_fee: raw.buy_in_fee as number | string | null | undefined,
        started_at: typeof raw.started_at === 'string' ? raw.started_at : null,
      });
      if (taken) return;
    }
    const url = gameInviteUrl(lobbyEntryInviteTarget(entry, { inviteCode }));
    setInviteFallbackUrl('');
    const outcome = await shareLink({
      source: 'GameLobbyPanel.inviteToGame',
      title: entry.name || 'Club Arena Game',
      text: gameInviteText(entry.name),
      url,
    });
    if (outcome === 'copied' || outcome === 'shared') {
      setInviteFeedback(outcome);
      if (inviteCopiedTimerRef.current) clearTimeout(inviteCopiedTimerRef.current);
      inviteCopiedTimerRef.current = setTimeout(() => setInviteFeedback('idle'), 2400);
    } else if (outcome === 'failed') {
      setInviteFallbackUrl(url);
    }
  }, [entry, inviteCode, privateInvite]);

  // The page can establish a stacking context below the global header.
  // Keep the modal at the body layer so its close control stays reachable.
  return createPortal(
    <div
      ref={backdropRef}
      className={`glp-backdrop${isCash ? ' glp-backdrop--cash' : ''}`}
      onClick={onClose}
      role="presentation"
    >
      {privateInvite.element}
      <aside
        ref={panelRef}
        className={`glp${isCash ? ' glp--cash' : ''}`}
        style={isCash ? cashLobbySurface : undefined}
        data-popup-chassis={isCash ? 'none' : undefined}
        role="dialog"
        aria-modal="true"
        aria-label={`${entry.name} Lobby`}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="glp__head">
          <span className="glp__head-title" title={entry.name}>
            {isCash && <small>Table Lobby</small>}
            <b>{entry.name}</b>
          </span>
          <button
            type="button"
            className="glp__close"
            aria-label="Close Game Lobby"
            onClick={onClose}
          >
            &#10005;
          </button>
        </header>

        <div className="glp__scroll">
          {panelIsSatellite && (
            <div className="glp__satellite-target" role="note" aria-label="Ticket Destination">
              {satelliteDestination || 'Loading Satellite Destination...'}
            </div>
          )}
          {isCash ? (
            <ArenaGameCard
              data={gameCardData}
              actions={gameCardActions}
              presentation="auto"
              className="glp__arena-card"
            />
          ) : (
            <ArenaEventCard
              data={gameCardData}
              actions={gameCardActions}
              destination={satelliteDestination}
            />
          )}
          {entry.status !== 'completed' && entry.status !== 'closed' && (
            <div className="glp__invite-bar">
              <button
                type="button"
                className="glp__invitebtn"
                onClick={() => void handleInviteToGame()}
              >
                <InviteLinkIcon />
                <span>
                  {inviteFeedback === 'copied'
                    ? 'Invite Link Copied'
                    : inviteFeedback === 'shared'
                      ? 'Invite Link Shared'
                      : 'Invite To Game'}
                </span>
              </button>
              {inviteFallbackUrl && (
                <ShareLinkFallback url={inviteFallbackUrl} label="Game Invite Link" />
              )}
            </div>
          )}
          {cta.needsAuth && !currentUserId && <p className="sc-copy">Sign In To Play</p>}
          {cta.note && (
            <p className="sc-copy" role="status">
              {cta.note}
            </p>
          )}

          {/* ── CASH GAME LOBBY ── */}
          {isCash && cashRaw && (
            <>
              <section className="glp__section">
                <h3 className="glp__h">Game Information</h3>
                <dl className="glp__grid">
                  <div>
                    <dt>Game</dt>
                    {/* The short label, as the card's GAME TYPE plaque prints it -
                        "Pot Limit Omaha 5" does not fit a plaque and was clipping
                        to "Pot Limit Omah..."; the long name rides on the title. */}
                    <dd title={entry.variantLabel}>{entry.gameLabel}</dd>
                  </div>
                  {/* `stakesLabel: string | null` — null means "this row cannot
                      say its stakes", and the contract (lobbyEntries) is that
                      it then says NOTHING. Printing the heading over an empty
                      cell broke that; the board's COL_STAKES already drops the
                      cell (ITEM E audit, 2026-08-26). */}
                  {entry.stakesLabel && (
                    <div>
                      <dt>Blinds</dt>
                      <dd className="glp__mono">{entry.stakesLabel}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Buy-In</dt>
                    <dd className="glp__mono">
                      {/* cashMoney honours cashBuyInRange's `unknown` flag the
                          way the card's buyInLabel does — 0/0 was "a claim
                          about money that is not merely unknown but wrong". */}
                      {cashRange?.unlimited
                        ? `${cashMoney(minBuy)} Min / No Maximum`
                        : `${cashMoney(minBuy)} - ${cashMoney(maxBuy)}`}
                    </dd>
                  </div>
                  {entry.game ? (
                    <>
                      {/* R10: a must-move game counts its players like a
                          tournament, with no denominator, and says how many
                          tables are open beside it. "57 / -" was a table's
                          shape printed on a game. */}
                      <div>
                        <dt>Players</dt>
                        <dd className="glp__mono">{entry.players.toLocaleString()}</dd>
                      </div>
                      <div>
                        <dt>Tables</dt>
                        <dd className="glp__mono">{entry.game.tables.toLocaleString()}</dd>
                      </div>
                    </>
                  ) : (
                    <div>
                      <dt>Players</dt>
                      <dd className="glp__mono">
                        {/* `|| '-'` to match the tournament row below: a table
                            with no seat count rendered "3 / 0", which reads as a
                            zero-seat table rather than an unknown one. */}
                        {entry.players} / {entry.capacity || '-'}
                      </dd>
                    </div>
                  )}
                  {/* COLUMNS, not the settings blob. `settings` is {} on every
                      live cash table, so this branch never fired while the CARD
                      showed an ANTE medallion read off the column — the row and
                      the panel you open by clicking it disagreed about the same
                      table. Falls back to the blob for a table created through
                      the older modal, which does write it. */}
                  {(cashRaw?.ante_enabled === true || settings?.ante_enabled === true) && (
                    <div>
                      <dt>Ante</dt>
                      <dd className="glp__mono">
                        {Number(cashRaw?.ante ?? settings?.ante_amount) > 0
                          ? Number(cashRaw?.ante ?? settings?.ante_amount).toLocaleString()
                          : 'On'}
                      </dd>
                    </div>
                  )}
                  {avgPot != null && avgPot > 0 && (
                    <div>
                      <dt>Avg Pot</dt>
                      <dd className="glp__mono">{formatTableChips(avgPot)}</dd>
                    </div>
                  )}
                  {!isLightning && (
                    <div>
                      <dt>Waiting</dt>
                      <dd className="glp__mono">{queue?.count ?? '-'}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Status</dt>
                    <dd>{entry.statusLabel}</dd>
                  </div>
                </dl>
                {/* THE TICK FOR STAFF (Dan 2026-09-05): "Tick 4s Ago: Moves
                    Planned 2, Feeder Opened". Staff of the club, must-move
                    games only. Amber once the controller has been quiet for
                    two minutes. */}
                {staff && tick && (
                  <p
                    className={`glp__tick glp__mono${!isLightning && tickIsStale(tick.last_tick_at, tick.readAt) ? ' is-stale' : ''}`}
                    data-testid="glp-staff-tick"
                    title="The Cluster Controller's Last Pass"
                  >
                    {staffTickLine(tick.last_tick_at, tick.last_tick_actions, tick.readAt, {
                      lightning: isLightning,
                    })}
                  </p>
                )}
              </section>

              {seatMap && entry.capacity > 0 && (
                <section className="glp__section">
                  <h3 className="glp__h">Seat Map</h3>
                  <div className="glp__seatmap" data-orbit={entry.capacity <= 10 || undefined}>
                    {Array.from({ length: entry.capacity }).map((_, i) => {
                      const n = i + 1;
                      const taken = seatMap.find((x) => x.seat_number === n);
                      const mine = Boolean(
                        taken && currentUserId && taken.user_id === currentUserId
                      );
                      const seatNote = taken && !mine ? noteColorFor(taken.user_id) : null;
                      return (
                        <span
                          key={n}
                          style={
                            entry.capacity <= 10
                              ? {
                                  left:
                                    50 + 39 * Math.sin((i * 2 * Math.PI) / entry.capacity) + '%',
                                  top: 50 - 36 * Math.cos((i * 2 * Math.PI) / entry.capacity) + '%',
                                }
                              : undefined
                          }
                          className={`glp__seat${taken ? ' is-taken' : ''}${mine ? ' is-you' : ''}${
                            seatNote !== null ? ' player-note-anchor' : ''
                          }`}
                        >
                          {taken && (
                            <PlayerAvatar
                              src={taken.avatarUrl}
                              name={mine ? 'You' : 'Seat ' + n}
                              size="xs"
                            />
                          )}
                          <i>{n}</i>
                          <em>{mine ? 'You' : taken ? 'Taken' : 'Open'}</em>
                          {/* The viewer's note on whoever holds this seat: a
                              post-it on the tile's corner, out of the flow so
                              the tile keeps its size. Never at an anonymous
                              table, where it would say who the seat is. */}
                          {seatNote !== null && (
                            <PlayerNoteMarker
                              color={seatNote}
                              size={12}
                              className="player-note-marker--corner"
                            />
                          )}
                        </span>
                      );
                    })}
                  </div>
                </section>
              )}

              {entry.rules.length > 0 && (
                <section className="glp__section">
                  <h3 className="glp__h">Rules</h3>
                  <ul className="glp__rules">
                    {entry.rules.map((r) => (
                      <RuleLine key={r.key} r={titleCaseRule(r)} />
                    ))}
                  </ul>
                </section>
              )}

              {!isLightning && queue && queue.rows.length > 0 && (
                <section className="glp__section">
                  <h3 className="glp__h">Waiting List</h3>
                  {/* Dan 2026-08-26: real names, real times. Every non-hero row
                      used to render the literal string 'Player' with a
                      fabricated ~5m-per-position ETA. The service now resolves
                      display names, and the time column shows how long each
                      player has actually been waiting (from created_at) —
                      truthful, and the only wait figure the data can prove. */}
                  <ol className="glp__waitlist">
                    {queue.rows.map((w) => (
                      <li key={w.id}>
                        <span className="glp__wl-pos">
                          {w.position > 0 ? w.position : 'Seat Offered'}
                        </span>
                        <span className="glp__wl-name">
                          {noteColorFor(w.userId) !== null && (
                            <PlayerNoteMarker color={noteColorFor(w.userId)} size={12} />
                          )}
                          {w.userId && currentUserId && w.userId === currentUserId ? 'You' : w.name}
                        </span>
                        {w.joinedAt && (
                          <span className="glp__wl-time">{waitedLabel(w.joinedAt)}</span>
                        )}
                      </li>
                    ))}
                  </ol>
                </section>
              )}
            </>
          )}

          {/* ── TOURNAMENT / SPIN / HEADS-UP LOBBY ── */}
          {!isCash && (
            <>
              {entry.kind === 'mtt' && (
                <nav className="glp__tabs" role="tablist" aria-label="Tournament Details">
                  {(['overview', 'structure', 'payouts'] as TournTab[]).map((t, i, all) => (
                    <button
                      key={t}
                      type="button"
                      id={`glp-tab-${t}`}
                      role="tab"
                      aria-selected={tab === t}
                      aria-controls={`glp-panel-${t}`}
                      /* Roving tabindex: a tablist is ONE tab stop, and the
                         arrows move within it. Three separate tab stops with
                         dead arrow keys is what this was, which is the exact
                         anti-pattern LobbyAdStrip documents avoiding. */
                      tabIndex={tab === t ? 0 : -1}
                      className={`glp__tab${tab === t ? ' is-active' : ''}`}
                      onClick={() => setTab(t)}
                      onKeyDown={(ev) => {
                        const step = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
                        if (step === 0 && ev.key !== 'Home' && ev.key !== 'End') return;
                        ev.preventDefault();
                        const nextIdx =
                          ev.key === 'Home'
                            ? 0
                            : ev.key === 'End'
                              ? all.length - 1
                              : (i + step + all.length) % all.length;
                        const next = all[nextIdx];
                        setTab(next);
                        document.getElementById(`glp-tab-${next}`)?.focus();
                      }}
                    >
                      {t === 'overview' ? 'Overview' : t === 'structure' ? 'Structure' : 'Payouts'}
                    </button>
                  ))}
                </nav>
              )}

              {(entry.kind !== 'mtt' || tab === 'overview') && (
                <PanelSection
                  title={entry.kind === 'mtt' ? 'Overview' : 'Details'}
                  pill={entry.statusLabel}
                  pillInk={entry.live ? 'green' : 'blue'}
                  {...(entry.kind === 'mtt'
                    ? {
                        id: 'glp-panel-overview',
                        role: 'tabpanel',
                        'aria-labelledby': 'glp-tab-overview',
                        tabIndex: 0,
                      }
                    : {})}
                >
                  <dl className="glp__grid">
                    <div>
                      <dt>Game</dt>
                      <dd>{entry.variantLabel}</dd>
                    </div>
                    <div>
                      <dt>Buy-In</dt>
                      <dd className="glp__mono">
                        {tournament
                          ? formatBuyIn(tournament.buy_in_amount, tournament.buy_in_fee, tournament)
                          : entry.buyInLabel}
                      </dd>
                    </div>
                    {entry.guaranteeValue > 0 && (
                      <div>
                        <dt>Guarantee</dt>
                        <dd className="glp__mono">{entry.guaranteeValue.toLocaleString()}</dd>
                      </div>
                    )}
                    {/* The prize pool is what the field has put into places,
                        net of rake and bounties; it is never floored by the
                        guarantee (the house share enters the pool only when
                        it is funded at close, and the Payouts tab shows each
                        place's guaranteed minimum until then). Bounty money
                        is its own row (2026-11-04, corrected 2026-11-07). */}
                    {tournament &&
                      effectivePrizePool(
                        tournament.prize_pool,
                        tournament.guaranteed_prize,
                        tournament.bounty_pool,
                        tournament.total_rake,
                        tournament.prize_pool_finalized === true
                      ) > 0 && (
                        <div>
                          <dt>Prize Pool</dt>
                          <dd className="glp__mono">
                            {Math.round(
                              effectivePrizePool(
                                tournament.prize_pool,
                                tournament.guaranteed_prize,
                                tournament.bounty_pool,
                                tournament.total_rake,
                                tournament.prize_pool_finalized === true
                              )
                            ).toLocaleString()}
                          </dd>
                        </div>
                      )}
                    {tournament && Number(tournament.bounty_pool) > 0 && (
                      <div>
                        <dt>Bounty Pool</dt>
                        <dd className="glp__mono">
                          {Math.round(Number(tournament.bounty_pool)).toLocaleString()}
                        </dd>
                      </div>
                    )}
                    <div>
                      <dt>Players</dt>
                      <dd className="glp__mono">
                        {/* seatsTakenLabel is the canonical rule (Dan
                            2026-08-24): a bare count for an MTT — max_players
                            is not a cap there and "45 / 500" was the exact
                            string ruled out — a fraction for spin/sng. */}
                        {seatsTakenLabel(entry)}
                      </dd>
                    </div>
                    <div>
                      <dt>Starts</dt>
                      <dd>
                        {entry.kind === 'spin' ||
                        entry.kind === 'sng' ||
                        tournamentStartsWhenFull(entry.raw) ||
                        (tournament && tournamentStartsWhenFull(tournament))
                          ? 'When Full'
                          : entry.startTime && Number.isFinite(new Date(entry.startTime).getTime())
                            ? new Date(entry.startTime).toLocaleString('en-US', {
                                month: 'short',
                                day: 'numeric',
                                hour: 'numeric',
                                minute: '2-digit',
                              })
                            : 'When Full'}
                      </dd>
                    </div>
                    {/* The lobby row already carries starting_chips, and the
                        table now prints it in a column of its own - so when
                        the detail fetch fails this panel was hiding a figure
                        the card behind it is still showing. Fall back to the
                        row, the way the note below promises. */}
                    {panelStartingChips > 0 && (
                      <div>
                        <dt>Starting Stack</dt>
                        <dd className="glp__mono">{panelStartingChips.toLocaleString()}</dd>
                      </div>
                    )}
                    {panelLevel > 0 && (
                      <div>
                        <dt>Current Level</dt>
                        <dd className="glp__mono">
                          {panelLevel}
                          {panelBlinds ? ` (${panelBlinds})` : ''}
                        </dd>
                      </div>
                    )}
                    {tournament &&
                      (Number(tournament.late_reg_mins) > 0 ||
                        Number(tournament.late_reg_levels) > 0) && (
                        <div>
                          <dt>Late Reg</dt>
                          <dd>
                            {/* An add-on event stays open through its add-on
                                minute after the last entry level, and its
                                minutes never close entry
                                (fn_tournament_late_registration_open). */}
                            {Number(tournament.late_reg_levels) > 0
                              ? tournament.add_on_available === true
                                ? `${tournament.late_reg_levels} Levels + Add-On`
                                : `${tournament.late_reg_levels} Levels`
                              : tournament.add_on_available === true
                                ? 'Through The Add-On'
                                : `${tournament.late_reg_mins} Min`}
                          </dd>
                        </div>
                      )}
                    {tournament?.is_reentry === true && (
                      <div>
                        <dt>Re-Entry</dt>
                        <dd>Allowed</dd>
                      </div>
                    )}
                    <div>
                      <dt>Status</dt>
                      <dd>{entry.statusLabel}</dd>
                    </div>
                  </dl>
                  {detailError && (
                    <p className="glp__note">
                      Full Details Could Not Be Loaded. The Figures Above Come From The Lobby.
                    </p>
                  )}
                </PanelSection>
              )}

              {entry.kind === 'mtt' && tab === 'structure' && (
                <PanelSection
                  title="Blind Structure"
                  pill={
                    panelBlindLevels.some((l) => !l.isBreak)
                      ? `${panelBlindLevels.filter((l) => !l.isBreak).length} Levels`
                      : entry.gameLabel
                  }
                  id="glp-panel-structure"
                  role="tabpanel"
                  aria-labelledby="glp-tab-structure"
                  tabIndex={0}
                >
                  {panelBlindLevels.length ? (
                    <div className="glp__tablewrap">
                      <table className="glp__table">
                        <thead>
                          <tr>
                            <th>Lvl</th>
                            <th>Small</th>
                            <th>Big</th>
                            <th>Ante</th>
                            <th>Mins</th>
                          </tr>
                        </thead>
                        <tbody>
                          {panelBlindLevels.map((l, i) =>
                            l.isBreak ? (
                              <tr key={i} className="glp__break">
                                <td colSpan={5}>Break</td>
                              </tr>
                            ) : (
                              <tr key={i}>
                                <td>{l.level ?? i + 1}</td>
                                <td>{lvlNum(l, 'small_blind', 'smallBlind').toLocaleString()}</td>
                                <td>{lvlNum(l, 'big_blind', 'bigBlind').toLocaleString()}</td>
                                <td>{Number(l.ante || 0).toLocaleString()}</td>
                                <td>{lvlNum(l, 'duration_minutes', 'durationMinutes') || '-'}</td>
                              </tr>
                            )
                          )}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="glp__note">
                      {detailError
                        ? 'The Structure Could Not Be Loaded'
                        : tournament
                          ? 'No Structure Published For This Event'
                          : 'Loading Structure'}
                    </p>
                  )}
                </PanelSection>
              )}

              {entry.kind === 'mtt' && tab === 'payouts' && (
                <PanelSection
                  title="Payouts"
                  pill={
                    panelIsSatellite
                      ? 'Tickets'
                      : panelPayouts.length
                        ? `${panelPayouts.length} Paid`
                        : isBountyOnlyPko(tournament)
                          ? '0 Places Paid'
                          : entry.gameLabel
                  }
                  id="glp-panel-payouts"
                  role="tabpanel"
                  aria-labelledby="glp-tab-payouts"
                  tabIndex={0}
                >
                  {tournament && panelIsSatellite ? (
                    <div className="glp__satellite-payouts">
                      <p>
                        <strong data-testid="glp-satellite-seats">
                          {panelSatellitePlan
                            ? satelliteSeatsLine(panelSatellitePlan)
                            : guaranteedTickets > 0
                              ? `${guaranteedTickets} ${guaranteedTickets === 1 ? 'Ticket' : 'Tickets'} Guaranteed`
                              : 'Tournament Entry Tickets'}
                        </strong>
                      </p>
                      {panelSatellitePlan &&
                        satelliteLeftOverLine(panelSatellitePlan, panelPlanMoney) && (
                          <p>{satelliteLeftOverLine(panelSatellitePlan, panelPlanMoney)}</p>
                        )}
                      {panelSatellitePlan &&
                        satelliteNextSeatLine(panelSatellitePlan, panelPlanMoney) && (
                          <p>{satelliteNextSeatLine(panelSatellitePlan, panelPlanMoney)}</p>
                        )}
                      {panelSatellitePlan?.provisional && (
                        <p className="glp__note">
                          Provisional. The Plan Is Fixed When Late Registration And Rebuys Close.
                        </p>
                      )}
                      <p>{satelliteDestination || 'Loading Satellite Destination...'}</p>
                      <p>
                        Each Qualifier Receives A Target Tournament Entry. Additional Tickets Are
                        Awarded As The Prize Pool Funds Them.
                      </p>
                      <p className="glp__note">
                        Final Awards Follow The Funded Ticket Plan. The Bubble Receives Any
                        Remaining Cash.
                      </p>
                    </div>
                  ) : tournament && isBountyOnlyPko(tournament) ? (
                    <div className="glp__satellite-payouts">
                      <p>
                        <strong>0 Places Paid. Bounties Only</strong>
                      </p>
                      <p>
                        Every Chip Is Paid For Knockouts. Half Of Each Bounty Goes To The Wallet Of
                        The Player Who Wins It And Half Onto Their Head. The Event Ends With Two
                        Players Left, And Both Keep The Bounty On Their Own Head.
                      </p>
                    </div>
                  ) : tournament && panelPayouts.length > 0 ? (
                    <>
                      <div className="glp__tablewrap">
                        <table className="glp__table">
                          <thead>
                            <tr>
                              <th>Place</th>
                              <th>Share</th>
                              {panelShowsPrize && <th>Prize</th>}
                            </tr>
                          </thead>
                          <tbody>
                            {panelPayouts.map((p) => (
                              <tr key={p.place}>
                                <td>{p.place}</td>
                                <td>{payoutSharePercent(p.percentage, panelPayouts)}%</td>
                                {panelShowsPrize && (
                                  <td>
                                    <span className="glp__prize">
                                      {formatPrizeAtUnit(
                                        placePrize(
                                          panelPlaceLadderPool ?? 0,
                                          panelPayouts,
                                          p.place,
                                          panelUnitCents
                                        ),
                                        panelUnitCents
                                      )}
                                    </span>
                                  </td>
                                )}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {panelShowsPrize && (
                        <p className="glp__note">Amounts Update Live With The Prize Pool.</p>
                      )}
                    </>
                  ) : (
                    <p className="glp__note">
                      {detailError
                        ? 'The Payouts Could Not Be Loaded'
                        : tournament
                          ? 'Payouts Are Set When The Field Closes'
                          : 'Loading Payouts'}
                    </p>
                  )}
                </PanelSection>
              )}

              {/* NO TAB CONDITION (2026-08-26). The board's Rules column is
                  gone, so this list is the only place in the app that spells a
                  game's tags out. Hiding it on Structure and Payouts left the
                  plaque medallions' `title` as the last explanation, and a
                  title attribute needs a hover this panel's traffic does not
                  have. It renders under all three tabs, as the plaque does. */}
              {entry.rules.length > 0 && (
                <PanelSection title="Format" pill={entry.gameLabel}>
                  <ul className="glp__rules">
                    {entry.rules.map((r) => (
                      <RuleLine key={r.key} r={titleCaseRule(r)} lit />
                    ))}
                  </ul>
                </PanelSection>
              )}

              {entry.kind === 'mtt' && (
                <Link
                  className="glp__fulllink"
                  to={withClubContext(`/tournaments/${entry.id}`, clubId)}
                >
                  Open Full Tournament Lobby
                </Link>
              )}
            </>
          )}

          <div className="glp__foot">
            {isCash && canDelete && onDeleteTable && (
              <button
                type="button"
                className="glp__deletebtn"
                onClick={() => onDeleteTable(entry.id)}
              >
                Close Table
              </button>
            )}
            {/**
             * `isEmbedded`, not `embedded` (Dan 2026-08-28 round 3).
             *
             * This link goes to a route outside /table/*, so rendering it
             * inside the in-tab lobby is a one-tap exit from the felt. It was
             * safe only because ClubHomePage passes `embedded={Boolean(
             * clubIdOverride)}` and the in-tab lobby always sets that prop —
             * a coincidence of two unrelated flags, not an invariant. An
             * optional boolean defaulting to false meant the NEXT render site
             * of this panel would silently get the escaping variant.
             *
             * The in-tab context answers the question directly: "is a lobby
             * tab hosting me right now". The prop is still honoured so
             * existing callers keep working, but the context alone is enough.
             */}
            {isEmbedded ? (
              <button type="button" className="glp__backlink" onClick={onClose}>
                Back To All Games
              </button>
            ) : (
              <Link className="glp__backlink" to={`/clubs/${clubId}`} onClick={onClose}>
                Back To All Games
              </Link>
            )}
          </div>
        </div>
      </aside>
    </div>,
    document.body
  );
}
