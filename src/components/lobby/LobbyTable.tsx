import { lobbyLightningMarker } from './lobbyLightningMarker';
import { isFixedLimitVariant } from '../../lib/bettingStructure';
import { FIXED_LIMIT_GAME_NAMES } from '../../lib/fixedLimitNames';
import { AtlasSprite } from '../../throwables/AtlasSprite';
import { useMttLobbyEntryCounts } from '../../hooks/useMttLobbyEntryCounts';
import { isRecordedSatelliteTournament } from '../../utils/tournamentFilters';
import { tournamentStartsWhenFull } from '../../utils/tournamentPresentation';
import { useSatelliteDestination } from './game-cards/useTournamentCardText';
import { usePlayerPreference } from '../../hooks/usePlayerPreference';
import { useSharedSecondTick } from './useSharedSecondTick';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * LOBBY TABLE — dense, line-based game browser (Club Arena Lobby V2)
 * ═══════════════════════════════════════════════════════════════════════════════
 * Replaces the large card grid with a professional desktop-poker-client table:
 * sticky headers, compact sortable rows, per-category columns, keyboard
 * navigation, and explicit row states. Selecting a row NEVER joins or spends —
 * it opens the game lobby panel where the player commits explicitly.
 *
 * Sorting always uses the underlying numeric values on LobbyEntry
 * (stakesValue / buyInValue / startValue), never the formatted strings.
 */

import {
  Fragment,
  memo,
  useMemo,
  useRef,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
} from 'react';
import type { LobbyEntry, LobbyStatusKey, LobbyTournamentRow, LobbyTableRow } from './lobbyEntries';
import { tournamentBlinds, tournamentLevel } from './tournamentFigures';
import { compactChips } from '../../utils/format';
import {
  cashTitleLines,
  cashStyleLabel,
  isLightningCashRow,
  cashStyleNote,
  formatClock,
  lateRegEndMs,
  levelSpeedLabel,
  mttPhaseText,
  tournamentStatus,
  mttTitleLine,
  seatFirstJoinable,
  seatsTakenLabel,
  SPIN_MAX_MULTIPLIER,
  spinPayoutLabel,
  spinPrizeLabel,
  stackDepthLabel,
  stackFormatRank,
} from './lobbyEntries';
import { cashTemplateKey } from '../../config/cashGames';
import { prefetchIntent } from '../../utils/ChunkPreloader';
import { observeLobbyScrollClearance } from './lobbyScrollClearance';
import { observeLobbyTableWarmups, warmTable } from '../../services/tableWarmup';
import { useSpinTierAvailability } from '../../hooks/useSpinTierAvailability';
import { gameInviteText, gameInviteUrl, lobbyEntryInviteTarget, shareLink } from '../../lib/share';
import { usePrivateGameInviteLauncher } from '../../hooks/usePrivateGameInviteLauncher';
import { ShareLinkFallback } from '../common/ShareLinkFallback';
import { InviteLinkIcon } from '../table/TableMenuIcons';
import {
  lobbyPlayerStateOf as playerStateOf,
  type LobbyPlayerState as PlayerState,
  type LobbyRowContext,
} from './lobbyCardContext';
export type { LobbyRowContext } from './lobbyCardContext';
import { featuredNow, startsOnDay } from '../../lib/featuredOnItsDay';
import {
  isRegistrationClosedMtt,
  prioritizeTournamentFavorites,
  runningLast,
  withoutFavoritesBeyondHorizon,
} from './tournamentFavoriteOrder';
import { variantRank, UNLISTED_VARIANT_RANK } from './variantRank';
import { lobbyLedAttributes } from './lobbyLedSchema';
import { headingForOrder } from './lobbySortBridge';
import { PlayerNoteMarker } from '../common/PlayerNoteMarker';
import { formatWaitlistTableSpawnCallout } from '../../lib/waitlistUx';
import './LobbyTable.css';
import './LobbySortBar.css';
import './CompactLobbyRows.css';
import './PremiumMttRows.css';
import { useFitText } from './game-cards/useFitText';

type SortDir = 'asc' | 'desc';

export type LobbyCategory =
  | 'ALL'
  | 'HOLDEM'
  | 'OMAHA'
  | 'LIMIT'
  | 'MIXED'
  | 'MTT'
  | 'SNG'
  | 'SPIN'
  | 'SATELLITE';

/** The default is local to each section. Seat-first and satellite boards
 * lead with the fullest games (owner update October 31); MTT keeps Recommended.
 */
function defaultSortFor(category: string): { key: string; dir: SortDir } | null {
  if (category === 'SPIN' || category === 'SNG' || category === 'SATELLITE')
    return { key: 'players', dir: 'desc' };
  /* Owner 2026-11-02: cash stakes default from highest to smallest. */
  if (category === 'HOLDEM' || category === 'OMAHA' || category === 'LIMIT')
    return { key: 'stakes', dir: 'desc' };
  return null;
}

/** The tabs whose lists are kept in variant groups (see `sorted`). */
function groupsByVariant(category: string): boolean {
  return category === 'HOLDEM' || category === 'OMAHA' || category === 'LIMIT';
}

interface ColumnDef {
  key: string;
  label: string;
  /* Dan 2026-08-24: "FOR TOURNAMENTS IT SHOULD SAY BUY-IN, NOT STAKES." The
     ALL tab's cost column renders a stake for a cash game and a buy-in for a
     tournament out of the same cell, so one static heading is wrong for half
     the rows. On a phone the header row is gone and this label is printed on
     the card itself, which makes the mismatch visible rather than merely
     imprecise. */
  labelFor?: (e: LobbyEntry) => string;
  className?: string;
  sortable?: boolean;
  sortValue?: (e: LobbyEntry) => number | string;
  render: (e: LobbyEntry, ctx: LobbyRowContext) => React.ReactNode;
}

// ─── Cell renderers ────────────────────────────────────────────────────────

/* RulesCell lived here and is deleted (2026-08-25). Dan: "FOR RULES, REMOVE IT
   FROM THE MAIN SCREEN BUT MAKE SURE ALL RULES AND TAGS ARE ON THE LOBBY
   SCREEN WHEN YOU CLICK THE GAME." The medallions were a row of abbreviations
   that had to be hovered to mean anything, on the one surface that has no
   hover on half its traffic. GameLobbyPanel already renders every one of them
   with its full sentence - `entry.rules` is unchanged and still computed by
   cashRuleMedallions / tournamentMedallions - so nothing is lost by taking the
   abbreviations off the board, and 168px goes back to the games themselves. */

/* LiveCountdown lived here and is deleted (2026-08-25). It rendered a coarse
   whole-minutes countdown into the status cell of any non-MTT tournament — in
   practice only Spins and Heads-Ups, which do not start on a clock at all.
   Every clock in the lobby now comes from mttPhaseText through the shared
   one-second tick below, so no two countdowns can disagree again. */

/**
 * ONE interval for every countdown in the table (Dan 2026-08-24: 30+ MTT
 * rows each ran their own setInterval — 30 timers ticking a second apart,
 * so adjacent countdowns visibly disagreed). All subscribers now fire from
 * the same tick: one timer, all clocks in step. The interval starts with
 * the first subscriber and dies with the last.
 */

/**
 * Below the full-width MTT header: the scheduled start clock time and a live
 * seconds countdown — "Starting In 17:33..."
 * before the cards are in the air, or how long LATE REGISTRATION has left
 * once they are (level-based windows tick too, computed from the blind
 * structure). The phrase itself is mttPhaseText in lobbyEntries — pure and
 * pinned by tests.
 */
function ClockFace({ text }: { text: string }) {
  const parts = /^(.*?)(\d+(?::\d{2}){1,2}|\d+d \d+h)$/.exec(text.trim());
  if (!parts) return <>{text}</>;
  const phase = parts[1].trim();
  const label = phase === 'Late Reg Ends In' ? 'Late Reg Ends' : phase;
  return (
    <span
      className="premium-lobby-clock"
      data-clock-tone={
        label.startsWith('Late Reg') || label.startsWith('Add-On') ? 'late' : 'start'
      }
    >
      <span className="premium-lobby-clock__label">{label}</span>{' '}
      <strong className="premium-lobby-clock__value">{parts[2]}</strong>
    </span>
  );
}

function MttTitleMeta({ entry }: { entry: LobbyEntry }) {
  const [showExactStart, setShowExactStart] = useState(false);
  /* A completed or cancelled tournament has a STATIC phrase — mttPhaseText
     returns its terminal label — so subscribing it to the 1 Hz tick
     re-rendered one component per such row, every second, forever. */
  const isTicking = entry.status !== 'completed' && entry.status !== 'closed';
  const now = useSharedSecondTick(isTicking);

  const startMs = entry.startTime ? new Date(entry.startTime).getTime() : NaN;
  const startClock = Number.isFinite(startMs)
    ? new Date(startMs).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    : null;
  const phase = mttPhaseText(entry, now);

  const parts: { node: React.ReactNode; cls?: string }[] = [];

  /* The clock part carries its own class: on phones it is the piece the
     meta line sheds (the countdown is the information; the wall-clock time
     is recoverable from the panel once the row is opened). */
  if (startClock)
    parts.push({
      node: (
        <time
          dateTime={new Date(startMs).toISOString()}
          title={new Date(startMs).toLocaleString('en-US', {
            dateStyle: 'full',
            timeStyle: 'long',
          })}
        >
          {startClock}
        </time>
      ),
      cls: 'lt-name__clockpart',
    });
  if (phase)
    parts.push({
      node: (
        <button
          type="button"
          className="lt-name__phase premium-lobby-start-toggle"
          aria-label={showExactStart ? 'Show Countdown' : 'Show Exact Start Time'}
          aria-pressed={showExactStart}
          disabled={!Number.isFinite(startMs)}
          title={
            Number.isFinite(startMs)
              ? new Date(startMs).toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'long' })
              : undefined
          }
          onClick={(event) => {
            event.stopPropagation();
            setShowExactStart((show) => !show);
          }}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          {showExactStart ? (
            <time className="premium-lobby-clock" dateTime={new Date(startMs).toISOString()}>
              <span className="premium-lobby-clock__label">
                {new Date(startMs).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })}
              </span>
              <strong className="premium-lobby-clock__value">
                {new Date(startMs).toLocaleTimeString('en-US', {
                  hour: 'numeric',
                  minute: '2-digit',
                  timeZoneName: 'short',
                })}
              </strong>
            </time>
          ) : (
            <ClockFace text={phase} />
          )}
        </button>
      ),
    });
  if (parts.length === 0) return null;

  return (
    <span className="lt-name__meta">
      {parts.map((p, i) => (
        <span key={i} className={`lt-name__metapart${p.cls ? ` ${p.cls}` : ''}`}>
          {i > 0 && (
            <span className="lt-name__sep" aria-hidden="true">
              {'·'}
            </span>
          )}
          {p.node}
        </span>
      ))}
    </span>
  );
}

export function LobbyStatusBadge({ status, label }: { status: LobbyStatusKey; label: string }) {
  return <span className={`lt-status lt-status--${status}`}>{label}</span>;
}

/**
 * ── "I AM ALREADY IN THIS GAME" ────────────────────────────────────────────
 * Dan 2026-08-25: "if a player is already at a table it should say that on the
 * lobby card, or it should be outlined or something — needs to show a player
 * is already at that table, spin, mtt or heads up table."
 *
 * It was computed, and then thrown away on exactly the cards where it matters
 * most: this chip lived inside the status cell, and the phone layout hides the
 * status cell outright on every MTT and Heads-Up card. So a player scrolling a
 * lobby on a phone could not tell a tournament they had already entered from
 * one they had not. It renders in the TITLE now — the one cell no breakpoint
 * ever hides — and `playerStateOf` also drives the row's own outline so the
 * card reads at a glance without being parsed.
 */
const PLAYER_STATE_LABEL: Record<Exclude<PlayerState, null>, string> = {
  seated: 'You Are Seated',
  waitlisted: 'You Are Waitlisted',
  registered: 'You Are Registered',
};

/* ═══════════════════════════════════════════════════════════════════════════
   A TOURNAMENT ROW THAT LOOKS ALIVE (Dan 2026-10-23)
   ---------------------------------------------------------------------------
   "THE TOURNAMENTS NEED TO LOOK COOLER, MAYBE HAVE SOME SPECIAL ICONS NEXT TO
   EACH GAME FOR LIKE BOUNTY, HIGHLIGHT ALL GUARANTEES OVER 2.5K, ADD TIMERS
   FOR STARTING IN... OR LATE REG ENDS IN... (FREE ROLLS SHOULD ALSO BE
   HIGHLIGHTED)".

   Every fact here is read from the entry the row already carries: the bounty
   family and the freeroll deal from the same medallions the game panel prints
   (tournamentMedallions decides them from the trait columns), the guarantee
   from guaranteeValue, and the clocks from the start time and lateRegEndMs,
   the same window the server enforces. Seat-first games (Spins, Heads-Up)
   start on their last seat, so they get no clock.
   ═══════════════════════════════════════════════════════════════════════════ */
export const HOT_GUARANTEE_THRESHOLD = 2500;

export type TournamentSignal = 'freeroll' | 'pko' | 'mystery' | 'bounty' | 'satellite' | 'hot-gtd';

export function tournamentSignals(entry: LobbyEntry): TournamentSignal[] {
  if (entry.kind === 'cash') return [];
  const keys = new Set(entry.rules.map((r) => r.key));
  const out: TournamentSignal[] = [];
  if (keys.has('freeroll') || (entry.kind !== 'unknown' && entry.buyInValue <= 0))
    out.push('freeroll');
  if (keys.has('pko')) out.push('pko');
  else if (keys.has('mystery')) out.push('mystery');
  else if (keys.has('bounty')) out.push('bounty');
  if (keys.has('satellite')) out.push('satellite');
  if (entry.guaranteeValue >= HOT_GUARANTEE_THRESHOLD) out.push('hot-gtd');
  return out;
}

/**
 * ═══ A FREE ROLL SAYS WHICH EVENT IT IS, UNDER ITS TITLE (Dan 2026-11-07) ═══
 *
 * Dan, verbatim: "THE FREE ROLLS STIL DO NOT SAY WHAT KIND OF FREE ROLL THEY
 * ARE UNDERNEATH THEM. LIKE THIS ONE SHOULD SAY, 'PROGRESSIVE KNOCKOUT' OTHER
 * ONES SHOULD SAY, 'MYSTERY BOUNTY' OR 'ALL IN OR FOLD' ETC. ADD THE
 * SECONDARY TITLE UNDER THE MAIN TITLE FOR THE NAME OF THE TOURNAMENT THE
 * FREE ROLL IS RUNNING." (And 2026-11-06: every Free Buy card says which Free
 * Buy event it is, for all freerolls every day.)
 *
 * The words come from the same recorded facts that pick the card's format
 * icon and medallions (tournamentMedallions → tournamentSignals), so the
 * second title can never disagree with the badge beside it. Every freeroll
 * gets a line: one with no bounty family, no satellite and no clock tier is,
 * by the Free Buy law (utils/freeBuy.ts), a rebuy-and-add-on event, and says
 * so rather than printing nothing.
 */
export function freeBuyKindLabel(entry: LobbyEntry): string | null {
  if (entry.kind !== 'mtt') return null;
  const signals = tournamentSignals(entry);
  if (!signals.includes('freeroll')) return null;
  const keys = new Set(entry.rules.map((r) => r.key));
  const row = entry.raw as LobbyTournamentRow;
  const parts: string[] = [];
  if (signals.includes('pko')) parts.push('Progressive Knockout');
  else if (signals.includes('mystery')) parts.push('Mystery Bounty');
  else if (signals.includes('bounty')) parts.push('Bounty');
  if (signals.includes('satellite')) parts.push('Satellite');
  if (row.all_in_or_fold === true) parts.push('All In Or Fold');
  if (keys.has('hyper')) parts.push('Hyper');
  else if (keys.has('turbo')) parts.push('Turbo');
  else if (keys.has('slow')) parts.push('Slow');
  else if (keys.has('deepstack')) parts.push('Deepstack');
  if (parts.length === 0) parts.push('Rebuy & Add-On');
  return parts.join(' · ');
}

/** The live clock line: "Starts In 4:31", "Late Reg Ends In 12:03" or "Add-On Ends In 0:42". */
export function tournamentClockLine(
  entry: LobbyEntry,
  now: number
): { tone: 'start' | 'soon' | 'late'; text: string } | null {
  if (entry.kind !== 'mtt' || entry.status === 'completed' || entry.status === 'closed')
    return null;
  const text = mttPhaseText(entry, now);
  if (
    !text ||
    text === 'Registration Closed' ||
    text === 'Late Reg Open' ||
    text === 'Add-On Starting' ||
    text === 'Starting Soon'
  )
    return null;
  return {
    tone:
      text.startsWith('Late Reg') || text.startsWith('Add-On')
        ? 'late'
        : entry.status === 'starting_soon'
          ? 'soon'
          : 'start',
    text,
  };
}

export type TournamentFormatIcon =
  | 'satellite'
  | 'freeroll'
  | 'bounty'
  | 'pko'
  | 'mystery'
  | 'freezeout'
  | 'hyper'
  | 'turbo'
  | 'deepstack'
  | 'rebuy'
  | 'standard';

/** One identity from the same recorded facts that color the row, never its title. */
export function tournamentFormatIcon(entry: LobbyEntry): TournamentFormatIcon | null {
  if (entry.kind === 'cash') return null;
  const signals = tournamentSignals(entry);
  const keys = new Set(entry.rules.map((rule) => rule.key));
  if (signals.includes('pko')) return 'pko';
  if (signals.includes('mystery')) return 'mystery';
  if (signals.includes('bounty')) return 'bounty';
  if (signals.includes('satellite')) return 'satellite';
  if (signals.includes('freeroll')) return 'freeroll';
  if (keys.has('freezeout')) return 'freezeout';
  if (keys.has('hyper')) return 'hyper';
  if (keys.has('turbo')) return 'turbo';
  if (keys.has('deepstack')) return 'deepstack';
  if (keys.has('rebuy') || keys.has('reentry') || keys.has('addon')) return 'rebuy';
  return 'standard';
}

const TOURNAMENT_ICON_LABELS: Record<TournamentFormatIcon, string> = {
  satellite: 'Satellite Tournament',
  freeroll: 'Freeroll Tournament',
  bounty: 'Bounty Tournament',
  pko: 'Progressive Knockout Tournament',
  mystery: 'Mystery Bounty Tournament',
  freezeout: 'Freezeout Tournament',
  hyper: 'Hyper Tournament',
  turbo: 'Turbo Tournament',
  deepstack: 'Deep Stack Tournament',
  rebuy: 'Rebuy Tournament',
  standard: 'Tournament',
};

function LobbyArtSymbol({ kind }: { kind: 'target' }) {
  return (
    <svg
      className="lt-lobby-art-icon"
      data-lobby-art={kind}
      viewBox="0 0 66 66"
      aria-hidden="true"
      focusable="false"
    >
      <AtlasSprite src="rocket" rect={[815, 105, 430, 435]} x={0} y={0} width={66} height={66} />
    </svg>
  );
}

function TournamentFormatIcon({ entry }: { entry: LobbyEntry }) {
  const kind = tournamentFormatIcon(entry);
  if (!kind) return null;
  // The Spin board paints the rotor for every structure, including Deep Stack.
  const label = entry.kind === 'spin' ? 'Spin Tournament' : TOURNAMENT_ICON_LABELS[kind];
  const badgeFiles: Partial<Record<TournamentFormatIcon, string>> = {
    pko: 'progressive-ko-v1.webp',
    mystery: 'mystery-chest-v2.webp',
    turbo: 'turbo-wordmark-v1.webp',
  };
  const badge = badgeFiles[kind];
  const art = entry.kind === 'spin' ? null : kind === 'bounty' ? 'target' : null;
  return (
    <span
      className="lt-tournament-icon"
      data-tournament-icon={kind}
      data-lobby-symbol={badge ? kind : (art ?? undefined)}
      role="img"
      aria-label={label}
      title={label}
    >
      {badge ? (
        <img
          className="lt-format-badge"
          src={`${import.meta.env.BASE_URL}game-card-icons/${badge}`}
          alt=""
        />
      ) : kind === 'rebuy' && entry.kind !== 'spin' ? (
        <>
          <img
            className="lt-rebuy-addon-art"
            src={`${import.meta.env.BASE_URL}game-card-icons/rebuy-addon-raised-chip-v1.png`}
            alt=""
            aria-hidden="true"
          />
          <span className="lt-rebuy-addon-caption">
            {entry.rules.some((rule) => rule.key === 'rebuy') &&
            entry.rules.some((rule) => rule.key === 'addon') ? (
              <>
                <span>REBUY &amp; </span>
                <span>ADD ON</span>
              </>
            ) : entry.rules.some((rule) => rule.key === 'rebuy') ? (
              'REBUY'
            ) : entry.rules.some((rule) => rule.key === 'reentry') ? (
              'RE-ENTRY'
            ) : (
              'ADD ON'
            )}
          </span>
        </>
      ) : art ? (
        <LobbyArtSymbol kind={art} />
      ) : (
        <SignalIcon kind={kind} />
      )}
    </span>
  );
}

function SignalIcon({ kind }: { kind: TournamentSignal | TournamentFormatIcon }) {
  /* Drawn strokes, sized by the badge, coloured by currentColor. */
  const common = {
    viewBox: '0 0 16 16',
    width: 12,
    height: 12,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    focusable: false,
  };
  switch (kind) {
    case 'pko':
    case 'mystery':
    case 'bounty':
      return (
        <svg {...common}>
          <path d="M5.3 1.5h5.4L9.5 4H6.5zM6 4.2C4.3 6 2.5 8.1 2.5 10.8c0 2.2 1.9 3.7 5.5 3.7s5.5-1.5 5.5-3.7C13.5 8.1 11.7 6 10 4.2M5.6 4.2h4.8" />
          <circle cx="8" cy="9.8" r="2" />
        </svg>
      );
    case 'freeroll':
      return (
        <svg {...common}>
          <rect x="2.2" y="6" width="11.6" height="8" rx=".8" />
          <path d="M1.5 6h13V3.9h-13zM8 4v10M8 3.9C6.6 1 4.2.7 4.2 2.4S8 3.9 8 3.9s3.8.2 3.8-1.5S9.4 1 8 3.9" />
        </svg>
      );
    case 'satellite':
      return (
        <svg {...common}>
          <path d="M2 5.2a7.6 7.6 0 0 0 8.8 8.8zM6.4 9.6l4.4-4.4M5 14l1-3M3.5 14.5H9M10.6 1.5a4 4 0 0 1 3.9 3.9M10.6 4a1.5 1.5 0 0 1 1.4 1.4" />
        </svg>
      );
    case 'freezeout':
      return (
        <svg {...common}>
          <path d="M8 1v14M1.9 4.5l12.2 7M1.9 11.5l12.2-7M6 2.5l2 2 2-2M6 13.5l2-2 2 2M2.2 6.7l2.7-.7-.7-2.7M11.8 12.7l-.7-2.7 2.7-.7M2.2 9.3l2.7.7-.7 2.7M11.8 3.3l-.7 2.7 2.7.7" />
        </svg>
      );
    case 'hyper':
    case 'turbo':
      return (
        <svg {...common}>
          <path d="M9.4 1.2L3 9h4.1l-.5 5.8L13 7H8.9z" />
        </svg>
      );
    case 'deepstack':
      return (
        <svg {...common}>
          <ellipse cx="8" cy="3.5" rx="5.5" ry="2" />
          <path d="M2.5 3.5v3C2.5 7.6 5 8.5 8 8.5s5.5-.9 5.5-2v-3M2.5 6.5v3c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2v-3M2.5 9.5v3c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2v-3" />
        </svg>
      );
    case 'rebuy':
      return (
        <svg {...common}>
          <path d="M13.4 6A5.7 5.7 0 0 0 3.6 4L2 6M2 2v4h4M2.6 10a5.7 5.7 0 0 0 9.8 2l1.6-2M10 10h4v4" />
        </svg>
      );
    case 'standard':
      return (
        <svg {...common}>
          <path d="M4.5 1.5h7v4a3.5 3.5 0 0 1-7 0zM4.5 3H2v2a3 3 0 0 0 3 3M11.5 3H14v2a3 3 0 0 1-3 3M8 9v4M5 14.5h6M6 13h4" />
        </svg>
      );
    case 'hot-gtd':
    default:
      return (
        <svg {...common}>
          <path d="M3 5.2l2.6 2.4L8 3.2l2.4 4.4L13 5.2l-1.2 6.6H4.2z" />
          <path d="M4.2 13.6h7.6" />
        </svg>
      );
  }
}

function signalLabel(kind: TournamentSignal, entry: LobbyEntry): string {
  switch (kind) {
    case 'freeroll':
      return 'Freeroll';
    case 'pko':
      return 'PKO';
    case 'mystery':
      return 'Mystery Bounty';
    case 'bounty':
      return 'Bounty';
    case 'satellite':
      return 'Satellite';
    case 'hot-gtd':
    default:
      return `${compactChips(entry.guaranteeValue)} GTD`;
  }
}

/** The same event facts style both schedules; a guarantee never hides its type. */
export function tournamentRowClasses(entry: LobbyEntry): string {
  if (entry.kind === 'cash') return '';
  const signals = tournamentSignals(entry);
  const keys = new Set(entry.rules.map((rule) => rule.key));
  const cls = ['is-standard'];
  if (signals.includes('satellite')) cls.push('is-satellite');
  if (signals.includes('freeroll')) cls.push('is-freeroll');
  if (signals.some((kind) => kind === 'pko' || kind === 'mystery' || kind === 'bounty'))
    cls.push('is-bounty');
  if (keys.has('freezeout')) cls.push('is-freezeout');
  if (keys.has('rebuy') || keys.has('reentry') || keys.has('addon')) cls.push('is-rebuy');
  if (keys.has('turbo')) cls.push('is-turbo');
  if (keys.has('hyper')) cls.push('is-hyper');
  if (keys.has('deepstack')) cls.push('is-deepstack');
  return cls.join(' ');
}

function compactRowClass(entry: LobbyEntry): string | undefined {
  if (entry.kind === 'cash') return undefined;
  const cls = ['compact-lobby__row--tourney', tournamentRowClasses(entry)];
  if (entry.kind === 'mtt' && entry.featured) cls.push('is-featured');
  if (entry.status === 'starting_soon' || entry.status === 'late_reg') cls.push('is-urgent');
  return cls.join(' ');
}

function SatelliteRowDestination({
  entry,
  compact = false,
}: {
  entry: LobbyEntry;
  compact?: boolean;
}) {
  const row = entry.kind !== 'cash' ? (entry.raw as LobbyTournamentRow) : undefined;
  const destination = useSatelliteDestination(row?.satellite_target_id || row?.satellite_target);
  const label =
    destination ||
    (row && isRecordedSatelliteTournament({ ...row })
      ? 'Satellite Destination Unavailable'
      : undefined);
  return label ? (
    <span
      className="compact-lobby__meta compact-lobby__destination"
      title={label}
      aria-label={label}
    >
      {compact ? 'Satellite' : label}
    </span>
  ) : null;
}

function TournamentRowSignals({
  entry,
  badgesOnly = false,
}: {
  entry: LobbyEntry;
  /** The wide board already prints its clock in the title's second line. */
  badgesOnly?: boolean;
}) {
  const signals = tournamentSignals(entry).filter((kind) => kind !== 'hot-gtd');
  const hasClock =
    !badgesOnly && entry.kind === 'mtt' && tournamentClockLine(entry, Date.now()) !== null;
  /* One shared 1Hz tick for every clock on the board, and none at all for a
     row with nothing to count. */
  const now = useSharedSecondTick(hasClock);
  const clock = hasClock ? tournamentClockLine(entry, now) : null;
  if (signals.length === 0 && !clock) return null;
  return (
    <span className="lt-signals">
      {signals.length > 0 ? (
        <span className="lt-signals__badges">
          {signals.map((kind) => (
            <span key={kind} className={`lt-signal lt-signal--${kind}`}>
              <SignalIcon kind={kind} />
              <span>{signalLabel(kind, entry)}</span>
            </span>
          ))}
        </span>
      ) : null}
      {clock && (
        <span className={`lt-clock lt-clock--${clock.tone}`} data-motion="keep">
          <i className="lt-clock__dot" aria-hidden="true" />
          <span className="lt-clock__text">
            <ClockFace text={clock.text} />
          </span>
        </span>
      )}
    </span>
  );
}

function PlayerStateChip(
  props:
    | { entry: LobbyEntry; ctx: LobbyRowContext; heading?: false }
    | { state: PlayerState; heading: true }
) {
  const state = props.heading ? props.state : playerStateOf(props.entry, props.ctx);
  if (!state) return null;
  /* A tournament's pill lives in its heading row (TournamentHeadingRow), so
     the body row prints none. Cash rows have no heading row and keep theirs. */
  if (!props.heading && props.entry.kind !== 'cash') return null;
  return (
    <span
      className={`lt-mine lt-mine--${state}${props.heading ? ' lt-mine--heading' : ''}`}
      data-motion="keep"
    >
      <i className="lt-mine__dot" aria-hidden="true" />
      {PLAYER_STATE_LABEL[state]}
    </span>
  );
}

/** How many post-its a row prints before it says "and more". */
const NOTED_SEAT_MARKS_SHOWN = 4;
/** Beside the player-state pill on a phone heading there is room for three. */
const NOTED_SEAT_MARKS_BESIDE_PILL = 3;

/**
 * The viewer's noted opponents seated in this game (2026-12-03): one post-it
 * per player, in that note's colour. Printed only while the lobby's Players I
 * Have Noted filter is on (the context has no answer otherwise) and never for
 * an anonymous table or a Lightning pool. The row is itself the control, so
 * the post-its take no tap.
 */
function NotedSeatMarks({
  entry,
  ctx,
  heading = false,
  shown = NOTED_SEAT_MARKS_SHOWN,
}: {
  entry: LobbyEntry;
  ctx: LobbyRowContext;
  heading?: boolean;
  /** how many post-its print before "+N" (fewer beside a pill on the phone) */
  shown?: number;
}) {
  const colours = ctx.notedSeatColours?.(entry);
  if (!colours || colours.length === 0) return null;
  const label =
    colours.length === 1
      ? 'One Player You Have Noted Is Seated Here'
      : `${colours.length} Players You Have Noted Are Seated Here`;
  return (
    <span
      className={`lt-noted${heading ? ' lt-noted--heading' : ''}`}
      role="img"
      aria-label={label}
      title={label}
    >
      {colours.slice(0, shown).map((colour, index) => (
        <PlayerNoteMarker key={index} color={colour} size={12} />
      ))}
      {colours.length > shown && <span className="lt-noted__more">+{colours.length - shown}</span>}
      <span className="lt-noted__word">Noted</span>
    </span>
  );
}

/**
 * A player the viewer has tagged is seated in this cash game (Smarter HUD wave 3): one small lavender tag
 * mark, the same shape the HUD seat plate wears. Words for a screen reader, no statistic, no tap.
 */
function TaggedSeatMark({ entry, ctx }: { entry: LobbyEntry; ctx: LobbyRowContext }) {
  if (entry.kind !== 'cash' || !ctx.taggedSeatHere?.(entry)) return null;
  const label = 'A Player You Tagged Is Seated Here';
  return (
    <span className="lt-tagged" role="img" aria-label={label} title={label} data-testid="lt-tagged">
      <span className="lt-tagged__mark" aria-hidden="true" />
    </span>
  );
}

function StartsCell({ entry }: { entry: LobbyEntry }) {
  /* A cash table has no starting time and never will — it is running now.
     "When Full" was being printed under a Starting Time heading on every cash
     card, which is a well of noise on the densest screen in the app. */
  if (entry.kind === 'cash') return null;
  /* A Spin and a Heads-Up start when the last seat is bought. The recycler
     still stamps a start_time on the row and it is always in the past, so
     printing it announced a clock time that means nothing — the same column
     that produced "Starting Soon" on a sold-out Spin before tournamentStatus
     was taught about seat-first games. */
  if (entry.kind === 'spin' || entry.kind === 'sng' || tournamentStartsWhenFull(entry.raw))
    return <span className="lt-dim">When Full</span>;
  if (!entry.startTime) return <span className="lt-dim">When Full</span>;
  const d = new Date(entry.startTime);
  if (!Number.isFinite(d.getTime())) return <span className="lt-dim">-</span>;
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return <span>{time}</span>;
  return (
    <span>
      {d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} {time}
    </span>
  );
}

/** Cash cards show the game's player total, without a second table-count line. */
function GameCounter({ entry }: { entry: LobbyEntry }) {
  return (
    <span className="lt-seats lt-seats--game">
      <span className="lt-seats__num">{entry.players.toLocaleString()}</span>
    </span>
  );
}

function SeatsMeter({ entry }: { entry: LobbyEntry }) {
  if (entry.kind === 'cash') return <GameCounter entry={entry} />;
  const pct =
    entry.capacity > 0 ? Math.min(100, Math.round((entry.players / entry.capacity) * 100)) : 0;
  const full = entry.capacity > 0 && entry.players >= entry.capacity;
  return (
    <span className={`lt-seats${full ? ' lt-seats--full' : ''}`}>
      <span className="lt-seats__num">
        {entry.players}/{entry.capacity || '-'}
      </span>
      <span className="lt-seats__bar" aria-hidden="true">
        <i style={{ width: `${pct}%` }} />
      </span>
    </span>
  );
}

function FavCell({ entry, ctx }: { entry: LobbyEntry; ctx: LobbyRowContext }) {
  /* null, not an empty span: a non-empty cell defeats `td:empty` and reserves
     34px on every tournament row. */
  if (!ctx.onToggleFavorite) return null;
  const isFav = ctx.favoriteIds.has(entry.id);
  return (
    <button
      type="button"
      className={`lt-fav${isFav ? ' is-on' : ''}`}
      aria-label={isFav ? 'Remove From Favorites' : 'Add To Favorites'}
      aria-pressed={isFav}
      title={isFav ? 'Remove From Favorites' : 'Add To Favorites'}
      onClick={(e) => {
        e.stopPropagation();
        ctx.onToggleFavorite?.(entry.id, !isFav, entry.kind);
      }}
    >
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <path
          d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.4l-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9L12 2.6z"
          fill={isFav ? 'currentColor' : 'none'}
          stroke="currentColor"
          strokeWidth="1.5"
        />
      </svg>
    </button>
  );
}

// ─── Column sets per category ──────────────────────────────────────────────
const COL_FAV: ColumnDef = {
  key: 'fav',
  label: '',
  className: 'lt-col-fav',
  render: (e, ctx) => <FavCell entry={e} ctx={ctx} />,
};
/**
 * "The top multiplier is live right now."
 *
 * A Spin's headline prize is the top tier on the wheel, and that tier is NOT
 * eligible to be drawn unless the Reserve Pool can already pay it - the draw
 * gates on it server-side (`eligibleSpinTiers` in config/spinSpec), so a
 * player looking at a Spin row has no way to tell whether the number that
 * sells the game is actually reachable in the next hand or locked away.
 *
 * `v_spin_tier_availability` answers exactly that one question with the same
 * arithmetic the draw uses (balance >= highest_stake * 100 * 1.5), which is
 * the whole reason the badge is allowed to make a claim at all. Unknown
 * renders as nothing: an absent boast, never a wrong one.
 */
/**
 * The literal stays, because the availability view's column is literally named
 * `can_draw_100x` — the badge and the column have to agree, and a value
 * derived from SPIN_TIERS could silently stop matching a hard-coded SQL name.
 *
 * The assertion beside it is what makes that safe: if the ladder's top tier
 * ever moves, this throws at import rather than letting the badge quietly
 * advertise a multiplier the view is not asking about. The 500x retirement is
 * the precedent that this number changes.
 */
const SPIN_TOP_MULTIPLIER = 100;
if (SPIN_TOP_MULTIPLIER !== SPIN_MAX_MULTIPLIER) {
  throw new Error(
    `Spin top tier moved to ${SPIN_MAX_MULTIPLIER}x: update SPIN_TOP_MULTIPLIER and the ` +
      `can_draw_${SPIN_TOP_MULTIPLIER}x column in v_spin_tier_availability together.`
  );
}

function SpinTopTierBadge() {
  const label = `${SPIN_TOP_MULTIPLIER.toLocaleString()}x Live`;
  return (
    <span className="lt-spintop" title="The Top Multiplier Is Currently Payable On This Club">
      {label}
    </span>
  );
}

/**
 * NEW / VIP / FEATURED, from the three flags the table creation page has been
 * writing since it was built and that no reader ever consumed. They ride in
 * the title, beside the game name, because that is where a player looks first
 * and because all three are claims about the GAME rather than about its state
 * (which is what the status pill is for).
 *
 * Order is fixed and not data-driven: FEATURED is the host's choice and reads
 * first, VIP is a door, NEW is the smallest claim of the three.
 */
function LobbyFlagChips({ entry }: { entry: LobbyEntry }) {
  const showFeatured = entry.featured && entry.kind !== 'mtt';
  if (!showFeatured && !entry.vipOnly && !entry.isNew && !entry.clubLabel) return null;
  return (
    <span className="lt-flags">
      {/* Only ever set on a union board, for a game belonging to another club,
          and only when that club has not switched `hide_club_name` on. On a
          single-club board this is null and nothing renders. */}
      {entry.clubLabel && (
        <span className="lt-flag lt-flag--club" title={`Hosted By ${entry.clubLabel}`}>
          {entry.clubLabel}
        </span>
      )}
      {showFeatured && (
        <span
          className="lt-flag lt-flag--featured"
          title="Featured By The Host. Pinned To The Top Unless You Choose A Sort"
        >
          FEATURED
        </span>
      )}
      {entry.vipOnly && (
        <span
          className="lt-flag lt-flag--vip"
          title="VIP Members Only. A Seat Here Needs VIP Membership"
        >
          VIP
        </span>
      )}
      {entry.isNew && (
        <span className="lt-flag lt-flag--new" title="Recently Opened">
          NEW
        </span>
      )}
    </span>
  );
}

function dateSection(
  entry: LobbyEntry,
  previous: LobbyEntry | undefined,
  now: number
): string | null {
  const group = (row: LobbyEntry | undefined) => {
    if (!row || row.kind !== 'mtt' || !row.startTime) return null;
    // The registration-closed block at the bottom heads once, as Running, so a
    // second "Today" never appears below Tomorrow's events.
    if (isRegistrationClosedMtt(row)) return { key: 'running', day: null };
    const day = new Date(row.startTime);
    if (!Number.isFinite(day.getTime())) return null;
    // A starred MTT keeps its place on the clock (Dan 2026-11-05), so there is
    // no separate Favorites tier: every MTT heads under its own day.
    return { key: `schedule:${day.getFullYear()}:${day.getMonth()}:${day.getDate()}`, day };
  };
  const current = group(entry);
  if (!current || current.key === group(previous)?.key) return null;
  if (!current.day) return 'Running';
  const today = new Date(now);
  if (startsOnDay(current.day.toISOString(), today)) return 'Today';
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (startsOnDay(current.day.toISOString(), tomorrow)) return 'Tomorrow';
  return current.day.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function DateHeadingRow({ label, colSpan }: { label: string | null; colSpan: number }) {
  return label ? (
    <tr className="premium-lobby-date" role="row">
      <td colSpan={colSpan} role="gridcell">
        {label}
      </td>
    </tr>
  ) : null;
}

/**
 * Owner ruling (2026-11-22): SNG cards (including Satellites and Heads-Up
 * SNGs) replace `${entry.capacity} Seats` in the top-right metallic plaque
 * with the clickable Invite copy/share button and keep their bottom-right
 * status bay free of a duplicate Invite button.
 */
function sngInviteInHeading(entry: LobbyEntry): boolean {
  return (
    entry.kind === 'sng' &&
    entry.guaranteeValue <= 0 &&
    entry.status !== 'completed' &&
    entry.status !== 'closed'
  );
}

/**
 * Owner ruling (2026-11-22): Spins are always 3 seats (already shown as
 * 0/3..2/3 under PLAYERS), so open/registering Spins use the bottom-right
 * glass bay exclusively as the Share / Invite Link area without redundant
 * "Seats Available" or "STATUS" copy.
 */
function spinInviteOnlyStatus(entry: LobbyEntry): boolean {
  return (
    entry.kind === 'spin' &&
    (entry.status === 'registering' || entry.status === 'open' || entry.status === 'starting_soon')
  );
}

/**
 * Owner ruling (2026-11-23): Cash Game and MTT display cards on the
 * front-facing game lobby list never show an Invite link button — Invite links
 * for Cash Games and MTTs live only inside their clicked-in lobby pages
 * (GameLobbyPanel and TournamentDetails). SNG cards keep their top-right
 * plaque Invite (sngInviteInHeading) and open Spin cards keep their
 * invite-only status bay (spinInviteOnlyStatus).
 */
function rowStatusShowsInvite(entry: LobbyEntry): boolean {
  if (entry.kind === 'cash' || entry.kind === 'mtt') return false;
  return !sngInviteInHeading(entry);
}

function TournamentHeadingRow({
  entry,
  colSpan,
  compact = false,
  playerState = null,
  notedCtx,
  inviteCode,
  onInviteFailed,
  onSelect,
  onActivate,
}: {
  entry: LobbyEntry;
  colSpan: number;
  compact?: boolean;
  /* 2026-12-05: the phone list prints the noted-player post-its in the
     heading, under the title beside the player-state pill: the body row's
     name bay has no room, and post-its there covered the numbers. Passed
     only by the phone list; the wide table prints them in its name cell. */
  notedCtx?: LobbyRowContext;
  /* Dan 2026-11-04: "IF YOU ARE SEATED IN A TOURNAMENT, IT SHOULDN'T SAY IT
     UNDER THE COUNT DOWN CLOCK. PUT THAT UNDER THE TITLE CENTERED." The
     tournament heading owns the pill; the body row below prints none. */
  playerState?: PlayerState;
  inviteCode?: string | null;
  onInviteFailed?: (url: string, label: string) => void;
  onSelect: (entry: LobbyEntry) => void;
  onActivate: (entry: LobbyEntry) => void;
}) {
  const inviteInHeading = sngInviteInHeading(entry);
  const heading =
    entry.kind === 'cash'
      ? cashTitleLines(entry).headline
      : entry.kind === 'mtt'
        ? mttTitleLine(entry)
        : entry.name;
  const plate =
    entry.guaranteeValue > 0
      ? `${compactChips(entry.guaranteeValue)} Guarantee`
      : entry.kind === 'cash'
        ? `${entry.buyInLabel} Buy-In`
        : (entry.kind === 'spin' || entry.kind === 'sng') && entry.capacity > 0
          ? `${entry.capacity} Seats`
          : `${entry.buyInLabel} Buy-In`;
  const freeBuyKind = freeBuyKindLabel(entry) ?? cashTitleRules(entry);
  const cash = entry.kind === 'cash';
  const titleRef = useFitText<HTMLSpanElement>(
    heading,
    1,
    0.5,
    cash ? undefined : { wrapBelow: 0.84, maxLines: 2 }
  );
  const headingCellRef = useRef<HTMLTableCellElement>(null);
  useLayoutEffect(() => {
    const title = titleRef.current;
    const cell = headingCellRef.current;
    if (cash || !title || !cell) return;
    // Use the existing batched text fitter. The plate shares the final title
    // size so its guarantee never becomes a differently sized secondary badge.
    const sync = () =>
      cell.style.setProperty('--premium-title-fit', title.style.getPropertyValue('--fit') || '1');
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(title, { attributes: true, attributeFilter: ['style'] });
    return () => observer.disconnect();
  }, [cash, heading, titleRef]);
  return (
    <tr
      className={`lt-tournament-header ${tournamentRowClasses(entry)}${entry.featured ? ' is-featured' : ''}`}
      data-game-heading={entry.id}
      data-cash-style={cash ? (cashStyleLabel(entry) ?? undefined) : undefined}
      {...lobbyLedAttributes(entry)}
      data-cash-format={
        entry.kind === 'cash' && entry.game?.template
          ? cashTemplateKey(entry.game.template)
          : undefined
      }
      data-tournament-heading={entry.kind === 'cash' ? undefined : entry.id}
      data-lightning-format={isLightningCashRow(entry) ? 'true' : undefined}
      data-limit-format={isFixedLimitCashRow(entry) ? 'true' : undefined}
      data-kind={entry.kind}
      role="row"
      onClick={() => onSelect(entry)}
      onDoubleClick={() => onActivate(entry)}
    >
      <td ref={headingCellRef} colSpan={colSpan} role="gridcell">
        <span
          className={`lt-tournament-heading ${compact ? 'compact-lobby__title' : 'lt-name__line1'}`}
        >
          {entry.kind === 'cash' ? (
            isLightningCashRow(entry) ? (
              <span
                className="lt-tournament-icon"
                data-tournament-icon="lightning"
                data-lobby-symbol="lightning"
                role="img"
                aria-label="Lightning Games"
                title="Lightning Games"
              >
                <SignalIcon kind="turbo" />
              </span>
            ) : isFixedLimitCashRow(entry) ? (
              /* Owner ruling, November 14, 2026: "ALL LIMIT GAMES SHOULD HAVE
                 THERE 'OWN ICON' THEY SHOULDN'T BE USING THE SPADE ICON". The
                 painted chip is fixed-limit-chip-v1 (PremiumMttRows.css). */
              <span
                className="lt-tournament-icon"
                data-tournament-icon="limit"
                data-lobby-symbol="limit"
                role="img"
                aria-label="Fixed Limit Game"
                title="Fixed Limit Game"
              >
                <SignalIcon kind="standard" />
              </span>
            ) : (
              <span
                className="lt-tournament-icon"
                data-tournament-icon="standard"
                role="img"
                aria-label="Cash Game"
              >
                <SignalIcon kind="standard" />
              </span>
            )
          ) : (
            <TournamentFormatIcon entry={entry} />
          )}
          <span className="lt-tournament-heading__name" title={heading}>
            <span ref={titleRef} className="premium-lobby-title-fit">
              {heading}
            </span>
            {/* Dan 2026-11-07: a free roll prints which event it is running
                as a second title under the name (freeBuyKindLabel). Dan
                2026-11-08: a Lightning game prints its rules there instead
                (cashTitleRules). */}
            {freeBuyKind && <span className="lt-tournament-heading__format">{freeBuyKind}</span>}
            {/* One line under the title for both (2026-12-05): the glass holds two
                lines, so a pill and the post-its stacked would push the title out. */}
            {cash || (playerState && notedCtx?.notedSeatColours?.(entry)?.length) ? (
              <span className="lt-heading-badges">
                {playerState && <PlayerStateChip state={playerState} heading />}
                {notedCtx && (
                  <>
                    <NotedSeatMarks
                      entry={entry}
                      ctx={notedCtx}
                      heading
                      shown={playerState ? NOTED_SEAT_MARKS_BESIDE_PILL : undefined}
                    />
                    <TaggedSeatMark entry={entry} ctx={notedCtx} />
                  </>
                )}
              </span>
            ) : (
              <>
                {playerState && <PlayerStateChip state={playerState} heading />}
                {notedCtx && <NotedSeatMarks entry={entry} ctx={notedCtx} heading />}
                {notedCtx && <TaggedSeatMark entry={entry} ctx={notedCtx} />}
              </>
            )}
          </span>
          <strong
            className={`lt-tournament-heading__guarantee${inviteInHeading ? ' lt-tournament-heading__guarantee--invite' : ''}`}
          >
            {entry.kind === 'spin' ? (
              <span className="lt-payout">
                <span className="lt-payout__x">{spinPayoutLabel(entry)}</span>
                <span className="lt-payout__cash">{spinPrizeLabel(entry)}</span>
              </span>
            ) : inviteInHeading ? (
              <InviteRowButton entry={entry} inviteCode={inviteCode} onFailed={onInviteFailed} />
            ) : (
              plate
            )}
          </strong>
        </span>
      </td>
    </tr>
  );
}

function CashStyleLine({ text, title = text }: { text: string; title?: string }) {
  const fitRef = useFitText<HTMLSpanElement>(text, 1, 0.5);
  return (
    <span ref={fitRef} title={title}>
      {text}
    </span>
  );
}

/* Keep rules under the game title so each style can use the full height
   of its own field alongside the live queue. */
function cashTitleRules(entry: LobbyEntry): string | null {
  if (entry.kind !== 'cash') return null;
  const note = cashStyleNote(entry);
  if (!note) return null;
  return note
    .split(/,\s*/)
    .map((part) => part.replace(/\bMinimum\b/g, 'Min'))
    .join(' - ');
}

function CashStyleCopy({ entry }: { entry: LobbyEntry }) {
  const subtitle = cashTitleLines(entry).subtitle;
  const style = isLightningCashRow(entry)
    ? (subtitle?.replace(/^Lightning Games\b/, 'Lightning') ?? 'Lightning')
    : subtitle;
  if (!style) return null;
  return (
    <span className="premium-cash-style premium-cash-style--single">
      <CashStyleLine text={style} />
    </span>
  );
}

function CashWaitingCount({ entry }: { entry: LobbyEntry }) {
  // A live Lightning pool has no seat queue. Its player count is a separate figure.
  const pool = Boolean(entry.game?.lightning);
  const count = pool ? 'N/A' : (entry.waitingCount?.toLocaleString() ?? '…');
  return (
    <span
      className="premium-cash-waiting"
      title={
        pool
          ? 'Lightning Has No Waiting List'
          : entry.waitingCount == null
            ? 'Waiting Count Unavailable'
            : undefined
      }
    >
      <span className="premium-cash-waiting__label">Waiting</span>
      <strong>{count}</strong>
    </span>
  );
}

const COL_NAME: ColumnDef = {
  key: 'name',
  label: 'Game',
  className: 'lt-col-name',
  sortable: false,
  /* Sort what the row SHOWS. A cash row's first line is cashTitleLines()'s
     headline ("NLH 1 / 2"); the table's own name is line two. Sorting on
     `name` reordered the board against text the player was not reading. */
  sortValue: (e) => (e.kind === 'cash' ? cashTitleLines(e).headline : e.name || '').toLowerCase(),
  render: (e, ctx) => {
    if (e.kind === 'mtt') {
      /* The full-width header owns name, variation and guarantee. Keep the
         scheduled clock and live late-reg metadata aligned with values below. */
      return (
        <span className="lt-name lt-name--mtt" title={mttTitleLine(e)}>
          <MttTitleMeta entry={e} />
          <SatelliteRowDestination entry={e} />
          <TournamentRowSignals entry={e} badgesOnly />
          <LobbyFlagChips entry={e} />
          {/* The pill and the post-its print in this row's heading (2026-12-05). */}
        </span>
      );
    }

    if (e.kind === 'cash') {
      /* Dan 2026-08-25: line 1 is the game type and the stakes, line 2 is the
         table's own name — and line 2 must not be cut off by the chips beside
         it. Both lines come from cashTitleLines so the split is one rule. */
      const { headline } = cashTitleLines(e);
      /* Action and Madness say what they change, next to the style word
         (Dan 2026-10-15). Classic and untemplated tables print nothing. */
      return (
        <span className="lt-name lt-name--cash" title={e.name}>
          <span className="lt-name__line1">
            {!isLightningCashRow(e) && e.live ? (
              <i className="lt-live" aria-hidden="true" title="Live" />
            ) : null}
            {headline}
          </span>
          <CashStyleCopy entry={e} />
          <CashWaitingCount entry={e} />
          <LobbyFlagChips entry={e} />
          {/* The pill and the post-its print in this row's heading (2026-12-05). */}
        </span>
      );
    }

    return (
      <span className="lt-name lt-name--seatfirst" title={e.name}>
        <span className="lt-name__table">{e.variantLabel}</span>
        <SatelliteRowDestination entry={e} compact />
        {e.kind === 'spin' && ctx.spinTopTierLive && <SpinTopTierBadge />}
        <LobbyFlagChips entry={e} />
        {/* The pill and the post-its print in this row's heading (2026-12-05). */}
      </span>
    );
  },
};
const COL_TNAME: ColumnDef = { ...COL_NAME, label: 'Tournament Name' };
function CashStakesValue({ text }: { text: string | null }) {
  const fitRef = useFitText<HTMLSpanElement>(text ?? '', 1, 0.5);
  return (
    <span className="premium-cash-stakes-zone">
      <span ref={fitRef} className="premium-cash-stakes-value">
        {text}
      </span>
    </span>
  );
}
const COL_STAKES: ColumnDef = {
  key: 'stakes',
  label: 'Stakes',
  className: 'lt-col-num',
  sortable: true,
  sortValue: (e) => e.stakesValue,
  render: (e) => (e.stakesLabel ? <CashStakesValue text={e.stakesLabel} /> : null),
};
/* THE ORDER OF THE GAMES lives in ./variantRank (one table for this board and
   the page-level Sort By comparator); re-exported here for existing callers. */
export { VARIANT_RANK, variantRank, UNLISTED_VARIANT_RANK } from './variantRank';

/** The menu wording for a variant chip: "No Limit", "Pineapple", "Short Deck",
    "PLO", "PLO5", "PLO6", "PLO8o". */
export const VARIANT_MENU_LABELS: Readonly<Record<string, string>> = {
  nlh: 'No Limit',
  pineapple: 'Pineapple',
  short_deck: 'Short Deck',
  plo4: 'PLO',
  plo5: 'PLO5',
  plo6: 'PLO6',
  plo8: 'PLO8o',
  /* Owner ruling, November 14, 2026: limit games are called by name. */
  flh: FIXED_LIMIT_GAME_NAMES.flh,
  flo4: FIXED_LIMIT_GAME_NAMES.flo4,
  flo5: FIXED_LIMIT_GAME_NAMES.flo5,
  flo6: FIXED_LIMIT_GAME_NAMES.flo6,
  flo8: FIXED_LIMIT_GAME_NAMES.flo8,
};

/** A cash row whose game is fixed limit (Hold'em or any Omaha). Owner ruling,
 *  November 14, 2026: every limit game wears its OWN icon, never the spade. */
export function isFixedLimitCashRow(entry: LobbyEntry): boolean {
  return entry.kind === 'cash' && isFixedLimitVariant((entry.raw as LobbyTableRow).game_variant);
}

const COL_VARIANT: ColumnDef = {
  key: 'variant',
  label: 'Variant',
  className: 'lt-col-variant',
  sortable: false,
  sortValue: (e) => variantRank(e),
  render: (e) => (
    /* <abbr title> is a hover affordance and half this traffic has no hover,
       so "PLO5" had no expansion at all on a phone or from a keyboard. The
       long name rides along for assistive tech and for the accessible name. */
    <abbr className="lt-variant" title={e.variantLabel} aria-label={e.variantLabel}>
      {e.gameLabel}
    </abbr>
  ),
};
/* Dan 2026-08-24: "THERE ARE NO LIMITATIONS ON THE AMOUNT OF PLAYERS THAT CAN
   REGISTER — IT SHOULDN'T DEFAULT TO /500." max_players is a column every
   tournament row carries whether or not the format uses it, and printing it as
   a denominator turned a field with no meaning into a cap the player could
   read off the card. A tournament now shows what is true: how many have
   registered. Cash keeps its meter, where the denominator is a real seat
   count. */
/* ...and a Spin or a Heads-Up is the exception to the exception: it seats 3 or
   2, it STARTS when it fills, and Dan 2026-08-25 asked for the fraction by
   name — "0/3, 1/3, 2/3, 3/3" and "0/2, 1/2, 2/2". There the denominator is
   the whole point, so seatsTakenLabel prints it. */
function TournamentEnrolled({ entry }: { entry: LobbyEntry }) {
  return (
    <span
      className="lt-seats__num"
      title={
        entry.kind === 'mtt'
          ? entry.entryCount == null
            ? 'Entries Unavailable'
            : entry.entryCountStale
              ? 'Last Known Entries'
              : 'Entries Including Rebuys'
          : undefined
      }
    >
      {entry.kind === 'mtt'
        ? entry.entryCount == null
          ? '...'
          : entry.entryCount.toLocaleString()
        : seatsTakenLabel(entry)}
    </span>
  );
}

const COL_PLAYERS: ColumnDef = {
  key: 'players',
  label: 'Players',
  labelFor: (e) => (e.kind === 'cash' ? 'Players' : e.kind === 'mtt' ? 'Entries' : 'Registered'),
  className: 'lt-col-players',
  sortable: true,
  sortValue: (e) => (e.kind === 'mtt' ? (e.entryCount ?? -1) : e.players),
  render: (e) => (e.kind === 'cash' ? <SeatsMeter entry={e} /> : <TournamentEnrolled entry={e} />),
};
const COL_BUYIN: ColumnDef = {
  key: 'buyin',
  label: 'Buy-In',
  className: 'lt-col-num',
  sortable: true,
  sortValue: (e) => e.buyInValue,
  render: (e) => <CashStakesValue text={e.buyInLabel} />,
};
const COL_GTD: ColumnDef = {
  key: 'gtd',
  label: 'Guarantee',
  className: 'lt-col-num',
  sortable: true,
  /* render() returns null for a freezeout with no guarantee, so a raw 0 here
     floated every BLANK cell above every real one on an ascending sort.
     Infinity sinks unknowns in both directions - the convention COL_TSTACK and
     COL_FORMAT already follow, and the comparator is built for it. */
  sortValue: (e) => (e.guaranteeValue > 0 ? e.guaranteeValue : Infinity),
  /* null, not a dash. A non-empty cell defeats `td:empty`, so every freezeout
     without a guarantee grew a labelled GUARANTEE well containing a hyphen. */
  render: (e) =>
    e.guaranteeLabel ? <span className="lt-mono lt-gtd">{e.guaranteeLabel}</span> : null,
};
const COL_STARTS: ColumnDef = {
  key: 'starts',
  label: 'Starting Time',
  className: 'lt-col-starts',
  sortable: true,
  sortValue: (e) => e.startValue,
  render: (e) => <StartsCell entry={e} />,
};
/* COL_SPEED is gone (2026-08-25). It printed `speedLabel`, which is the word
   "Standard" for every MTT whose creator did not type Turbo into the name, and
   "When Full" for every Spin and Heads-Up — a sortable column of one word.
   COL_FORMAT and COL_LEVELTIME answer the same question from the row's real
   starting stack and blind structure, on every tab. */
/** Joinable-first lobby order - not the alphabet ('closed' before 'open'
    told the player the dead games mattered most). */
const STATUS_RANK: Record<LobbyStatusKey, number> = {
  open: 0,
  starting_soon: 1,
  registering: 2,
  late_reg: 0,
  running: 4,
  waitlist: 5,
  full: 6,
  closed: 7,
  completed: 8,
};
function InviteRowButton({
  entry,
  inviteCode,
  onFailed,
}: {
  entry: LobbyEntry;
  inviteCode?: string | null;
  onFailed?: (url: string, label: string) => void;
}) {
  const [feedback, setFeedback] = useState<'idle' | 'copied' | 'shared'>('idle');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /* Invite To Game on a Spin or Heads Up still taking seats holds the
     friend's seat (2026-11-22, usePrivateGameInviteLauncher). */
  const privateInvite = usePrivateGameInviteLauncher();

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    []
  );

  if (entry.status === 'completed' || entry.status === 'closed') {
    return null;
  }

  const handleInvite = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (entry.kind === 'spin' || entry.kind === 'sng') {
      const raw = entry.raw as unknown as Record<string, unknown>;
      void privateInvite
        .offer({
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
        })
        .then((taken) => {
          if (!taken) shareRowLink();
        });
      return;
    }
    shareRowLink();
  };

  const shareRowLink = () => {
    const url = gameInviteUrl(lobbyEntryInviteTarget(entry, { inviteCode }));
    void shareLink({
      source: 'LobbyTable.inviteToGame',
      title: entry.name || 'Club Arena Game',
      text: gameInviteText(entry.name),
      url,
    }).then((outcome) => {
      if (outcome === 'copied' || outcome === 'shared') {
        setFeedback(outcome);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setFeedback('idle'), 2400);
      } else if (outcome === 'failed') {
        onFailed?.(url, entry.name ? `${entry.name} Invite Link` : 'Game Invite Link');
      }
    });
  };

  return (
    <>
      <button
        type="button"
        className={`lt-invite-btn${feedback !== 'idle' ? ' is-done' : ''}`}
        data-testid="lobby-invite-btn"
        aria-label={`Invite To ${entry.name}`}
        title="Invite To Game"
        onClick={handleInvite}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <InviteLinkIcon />
        <span>
          {feedback === 'copied' ? 'Copied' : feedback === 'shared' ? 'Shared' : 'Invite'}
        </span>
      </button>
      {privateInvite.element}
    </>
  );
}

const COL_STATUS: ColumnDef = {
  key: 'status',
  label: 'Status',
  className: 'lt-col-status',
  sortable: true,
  sortValue: (e) => STATUS_RANK[e.status] ?? 9,
  /* The "you are in this game" chip used to live here and is now rendered in
     the title cell — the phone layout hides the status badge on MTT cards,
     which is precisely where the chip mattered. See PlayerStateChip. */
  render: (e, ctx) => {
    const inviteOnly = spinInviteOnlyStatus(e);
    const showInvite = rowStatusShowsInvite(e);
    return (
      <span className={`lt-statuscell${inviteOnly ? ' lt-statuscell--invite-only' : ''}`}>
        {/* No countdown here any more, on any kind. An MTT carries a live
            seconds clock in its own two-line title; a Spin and a Heads-Up start
            on their last bought seat rather than at a time, so "Starts In 29
            Min..." beside a badge reading Filling was two different answers to
            the same question; and a cash game is running now. */}
        {!inviteOnly && <LobbyStatusBadge status={e.status} label={e.statusLabel} />}
        {showInvite && (
          <InviteRowButton entry={e} inviteCode={ctx.inviteCode} onFailed={ctx.onInviteFailed} />
        )}
      </span>
    );
  },
};
/* One source for the word, so the sort and the cell can never disagree.
   Sorting on the raw `kind` key ordered cash, mtt, sng, spin and PRINTED
   Cash, MTT, Heads Up, Spin - alphabetical in neither. */
function kindLabel(e: LobbyEntry): string {
  return e.kind === 'cash'
    ? 'Cash'
    : e.kind === 'spin'
      ? 'Spin'
      : e.kind === 'sng'
        ? 'Heads Up'
        : e.kind === 'mtt'
          ? 'MTT'
          : 'Tournament';
}
const COL_KIND: ColumnDef = {
  key: 'kind',
  label: 'Type',
  className: 'lt-col-kind',
  sortable: true,
  sortValue: (e) => kindLabel(e),
  render: (e) => (
    <span className="lt-kind">
      {/* COL_KIND is in the ALL set alone, and the ALL list is MTTs and cash
          only today ("SPINS AND HEADS UP ARE NEVER HERE", pinned by
          allTabScope). The Spin and Heads-Up labels stay anyway: collapsing
          them to a bare `: 'MTT'` means the day that scope changes, a Spin
          silently calls itself an MTT rather than failing visibly. A label
          that is merely unused costs nothing; one that is wrong costs trust. */}
      {kindLabel(e)}
    </span>
  ),
};
const COL_COST: ColumnDef = {
  key: 'cost',
  /* Dan 2026-08-24: the ALL tab's cost column is titled just "Stakes". */
  label: 'Stakes',
  labelFor: (e) => (e.kind === 'cash' ? 'Stakes' : 'Buy-In'),
  className: 'lt-col-num',
  sortable: true,
  sortValue: (e) => (e.kind === 'cash' ? e.stakesValue : e.buyInValue),
  render: (e) =>
    e.kind === 'cash' ? (
      <CashStakesValue text={e.stakesLabel} />
    ) : (
      <CashStakesValue text={e.buyInLabel} />
    ),
};

/* ── THE ACTION CELL ────────────────────────────────────────────────────────
   Dan 2026-08-24: "EVERY CARD SHOULD HAVE A REGISTER BUTTON. CASH GAMES
   SHOULD HAVE VIEW TABLE AND JOIN TABLE. SPINS AND HEADS UP SHOULD HAVE SIT
   DOWN."

   What each button DOES is deliberately the existing platform flow, not a new
   one: Register calls the same registration the panel calls, Join Table the
   same navigation, View Table opens the game lobby panel. A lobby card is the
   worst possible place to invent a second way to spend money.

   A heads-up table is a cash game with two seats, so it is detected from the
   capacity rather than from a category the entry does not carry. */
/* Dan 2026-08-24: "IT SHOULD ALSO HAVE THE STARTING STACK AND CURRENT BLIND
   LEVELS." Both live on the tournament row already — starting_chips is set at
   creation, and current_level plus blind_structure are what the clock runs
   on — they were simply never surfaced outside the tournament screen. A card
   for a game you have not entered yet is exactly where they answer "is this
   the game I want": a 20,000 stack and a level-1 clock is a different
   proposition from a 20,000 stack at level 9. */
/* Dan 2026-08-24: "ALWAYS KEEP BOTH STARTING STACK AND CURRENT LEVEL UP AT
   ALL TIMES." current_level is only written once a tournament starts running,
   so every card in registration showed one well and a gap. A game that has not
   dealt a hand is on level 1 by definition — that is the level it will open
   at, and it is exactly what a player deciding whether to register wants to
   read. */
/* Dan 2026-08-24: "STARTING STACK SHOULD BE IN THE HEADER AS A TITLE, NOT IN
   THE DESCRIPTION. THE STARTING STACK AMOUNT SHOULD BE CENTERED UNDER IT. NEXT
   TO STARTING STACK SHOULD BE CURRENT LEVEL WITH THE CURRENT LEVEL AND BLINDS
   LISTED CENTERED UNDER IT."

   These were one cell called "Stack" that printed its own labels inside
   itself, so the table had a heading that named neither of the two things
   underneath it and the values ran together as "Starting Stack 12,000 Level 3
   100/200". They are two independent facts a player compares across rows, and
   a column each is what makes that comparison possible: the heading says the
   word once, at the top, and every row answers it in the same place. */
const COL_TSTACK: ColumnDef = {
  key: 'tstack',
  label: 'Starting Stack',
  className: 'lt-col-tstack',
  sortable: true,
  /* Infinity, not -1 or 0. The comparator above parks every non-finite value
     LAST in both directions, which is where a row that has no starting stack
     belongs. -1 is finite, so ascending would have floated every cash game -
     the rows that print nothing in this column - to the top of the ALL tab,
     with stackless tournaments (|| 0) interleaved above them. */
  sortValue: (e) =>
    e.kind === 'cash' ? Infinity : Number((e.raw as LobbyTournamentRow).starting_chips) || Infinity,
  render: (e) => {
    if (e.kind === 'cash') return <span className="lt-dim">-</span>;
    const t = e.raw as LobbyTournamentRow;
    if (!t.starting_chips) return <span className="lt-dim">-</span>;
    return <span className="lt-mono">{Number(t.starting_chips).toLocaleString()}</span>;
  },
};

const COL_TLEVEL: ColumnDef = {
  key: 'tlevel',
  label: 'Current Level',
  className: 'lt-col-tlevel',
  sortable: true,
  sortValue: (e) => (e.kind === 'cash' ? Infinity : tournamentLevel(e.raw as LobbyTournamentRow)),
  render: (e) => {
    if (e.kind === 'cash') return <span className="lt-dim">-</span>;
    const t = e.raw as LobbyTournamentRow;
    const blinds = tournamentBlinds(t);
    /* The number alone. Printing "Level 3" under a heading that reads Current
       Level is the same cell-repeats-its-own-label problem these two columns
       were split up to remove, and on the phone card the ::before prints the
       heading in full again right above it. */
    return (
      <span className="lt-tlevel">
        <span className="lt-tlevel__n">{tournamentLevel(t)}</span>
        {blinds && <span className="lt-tlevel__b">{blinds}</span>}
      </span>
    );
  },
};

/* ── SPIN AND HEADS-UP WELLS (Dan 2026-08-25) ───────────────────────────────
   Every one of these was already true of the row and had never been asked for.
   They are ordinary columns, so the desktop board gets a heading and the phone
   card gets the same heading printed above the value from data-label — the two
   layouts cannot say different things about the same fact. */
/* SPINS ONLY (Dan 2026-08-25: "REMOVE THE MAX PAYOUT ON ANY PAGE BESIDES
   SPINS. ITS ONLY FOR THAT CATEGORY."). spinPayoutLabel returns null for
   anything that is not a Spin, so on any other board this is a column of
   nothing - and the multiplier IS the Spin, which is why it stays there.
   Pinned by lobbyTitleColumn.test.ts. */
const COL_PAYOUT: ColumnDef = {
  key: 'payout',
  label: 'Max Payout',
  className: 'lt-col-payout',
  /* NOT sortable, and the column is never given the raw number to sort by.
     Sorting a board by a multiplier that has not been revealed yet would leak
     the draw through the ORDER of the rows — the one thing utils/spinReveal
     exists to prevent. Every unrevealed Spin prints the same ceiling anyway,
     so a sort here could only ever order them by a secret. */
  render: (e) => {
    const label = spinPayoutLabel(e);
    if (!label) return null;
    /* Two lines: the ratio a player shops by, and the money it comes to at
       THIS buy-in. See spinPrizeLabel for why the second line is safe. */
    const prize = spinPrizeLabel(e);
    return (
      <span className="lt-payout">
        <span className="lt-payout__x">{label}</span>
        {prize && <span className="lt-payout__cash">{prize}</span>}
      </span>
    );
  },
};

const COL_LEVELTIME: ColumnDef = {
  key: 'leveltime',
  label: 'Blind Levels',
  className: 'lt-col-leveltime',
  render: (e) => {
    if (e.kind === 'cash') return null;
    const label = levelSpeedLabel(e.raw as LobbyTournamentRow);
    return label ? <span>{label}</span> : null;
  },
};

const COL_FORMAT: ColumnDef = {
  key: 'format',
  label: 'Format',
  className: 'lt-col-format',
  sortable: true,
  /* The RANK OF THE RENDERED LABEL, not the raw depth and not the alphabet
     (ITEM E audit, 2026-08-26). Depth-sorting looked broken whenever a
     tournament's NAME carried a speed word: "Sunday Turbo" at 60bb rendered
     Turbo but sorted among the Deepstacks, so the sorted column read
     `Turbo, Deepstack, Standard, Turbo…`. stackFormatRank derives the rank
     from stackDepthLabel itself, so sort order and rendered word cannot
     disagree. Cash rows still rank Infinity and sink in both directions,
     exactly as COL_TSTACK does; named rows short-circuit before any
     blind-structure parse, so the comparator stays cheap where it matters. */
  sortValue: (e) => stackFormatRank(e),
  render: (e) => {
    const label = stackDepthLabel(e);
    return label ? <span className="lt-format">{label}</span> : null;
  },
};

const COL_ACTIONS: ColumnDef = {
  key: 'actions',
  label: '',
  className: 'lt-col-actions',
  render: (e, ctx) => {
    /* One closure, not one per button. `stop` used to be a factory allocating
       a fresh handler for every button on every row on every render, on a
       column the desktop stylesheet hides entirely — 2 to 3 closures x 111
       rows to build DOM that is display:none. The action is carried on the
       button instead and read back from the event. */
    const run = (ev: React.MouseEvent) => {
      ev.stopPropagation();
      const which = (ev.currentTarget as HTMLElement).dataset.act;
      if (which === 'register') ctx.onRegister?.(e);
      else if (which === 'spinjoin') ctx.onSpinJoin?.(e, e.kind === 'sng' ? 'sng' : 'spin');
      else if (which === 'join') ctx.onJoinTable?.(e);
      else if (which === 'view') ctx.onViewTable?.(e);
      else if (which === 'waitlist') ctx.onWaitlistToggle?.(e.id, !ctx.waitlistedIds.has(e.id));
    };

    if (e.kind === 'cash') {
      /* Through playerStateOf: a seat on any table of a must-move game counts
         (the game id is in seatedIds), not only a seat on the row's Main 1. */
      const seated = playerStateOf(e, ctx) === 'seated';
      const headsUp = e.capacity === 2;
      /* GATE 6 (OPORD 1.4 s2.9): a must-move game is joined and viewed as a
         GAME. `full` is already impossible for one (capacity 0) - a full
         Main opens a feeder - so the waitlist branch never shows for it. */
      const game = Boolean(e.game);
      /* A seat the player already holds beats every other consideration: a
         full table is still THEIR table, and Return To Table has to win over
         the waitlist offer. */
      const full = !e.game?.lightning && !seated && e.capacity > 0 && e.players >= e.capacity;
      const waiting = !e.game?.lightning && ctx.waitlistedIds.has(e.id);
      /* A disabled game (or a paused table) is not taking players: its door
         refuses, so the button says so instead of offering a Join that can
         only fail. A seat the player already holds still wins - they finish
         their hand through Return To Game. */
      const closed = !seated && e.status === 'closed';
      /* LIGHTNING TRANSITION PHASE 5: a game switching modes (Lightning
         Starting, Lightning Ending) has its tables halted until the switch
         commits, so Join Game is shown and not offered. A seated player still
         returns to their own seat. */
      const switching = !seated && Boolean(e.game?.switching);
      const joinsClosed = !seated && Boolean(e.game?.lightning?.joinsClosed);
      const actionBusy = Boolean(ctx.actionBusy);
      const joinBlocked = switching || joinsClosed || actionBusy;
      return (
        <span className="lt-actions">
          {ctx.onViewTable && (
            <button
              type="button"
              className="lt-act lt-act--ghost"
              data-act="view"
              onClick={actionBusy ? undefined : run}
              disabled={actionBusy}
              aria-label={`${game ? 'View Game' : 'View Table'} ${e.name}`}
            >
              {game ? 'View Game' : 'View Table'}
            </button>
          )}
          {closed && (
            <button type="button" className="lt-act lt-act--done" disabled aria-disabled="true">
              {game ? 'Game' : 'Table'} {e.statusLabel}
            </button>
          )}
          {/* THE CLOSED GATE COMES BEFORE THE QUEUE (2026-09-12), same repair
              as GameLobbyPanel's. A full table in a closed arena offered Join
              Waitlist, and the queue exists to lead to a buy-in the door then
              refuses, on a hold that lasts sixty seconds. `waiting` keeps the
              LEAVE action reachable: a player already queued must always be
              able to get off. */}
          {!closed && full && ctx.onWaitlistToggle && !(ctx.seatsClosedLabel && !waiting) && (
            <>
              <button
                type="button"
                className={`lt-act ${waiting ? 'lt-act--done' : 'lt-act--primary'}`}
                data-act="waitlist"
                onClick={actionBusy ? undefined : run}
                disabled={actionBusy}
                aria-busy={actionBusy || undefined}
                aria-label={`${waiting ? 'Leave Waitlist For' : 'Join Waitlist For'} ${e.name}`}
              >
                {waiting ? 'Leave Waitlist' : 'Join Waitlist'}
              </button>
              {typeof e.waitingCount === 'number' &&
                formatWaitlistTableSpawnCallout(e.waitingCount) && (
                  <span
                    className="lt-waitlist-spawn-hint"
                    data-testid="lobby-waitlist-spawn-callout"
                    style={{ fontSize: '0.68rem', color: '#fbbf24', fontWeight: 700 }}
                  >
                    {formatWaitlistTableSpawnCallout(e.waitingCount)}
                  </span>
                )}
            </>
          )}
          {/* A board nobody may sit at says so, rather than offering a seat the
              buy-in door will refuse. A player already seated still returns to
              their own table: the closed gate is about taking a NEW seat. */}
          {!closed && ctx.seatsClosedLabel && !seated && !waiting && (
            <button
              type="button"
              className="lt-act"
              data-act="closed"
              disabled
              aria-label={`${e.name}: ${ctx.seatsClosedLabel}`}
            >
              {ctx.seatsClosedLabel}
            </button>
          )}
          {!closed && !full && ctx.onJoinTable && !(ctx.seatsClosedLabel && !seated) && (
            <button
              type="button"
              className="lt-act lt-act--primary"
              data-act="join"
              onClick={joinBlocked ? undefined : run}
              disabled={joinBlocked}
              aria-disabled={switching || joinsClosed ? 'true' : undefined}
              aria-busy={actionBusy || undefined}
              title={joinsClosed ? 'New Joins Paused' : undefined}
              aria-label={`${seated ? 'Return To' : headsUp ? 'Sit Down At' : 'Join'} ${e.name}`}
            >
              {seated
                ? game
                  ? 'Return To Game'
                  : 'Return To Table'
                : headsUp
                  ? 'Sit Down'
                  : e.game?.lightning
                    ? 'Join Lightning'
                    : game
                      ? 'Join Game'
                      : 'Join Table'}
            </button>
          )}
        </span>
      );
    }

    if (e.kind === 'unknown') {
      return (
        <span className="lt-actions">
          <button type="button" className="lt-act lt-act--ghost" data-act="view" onClick={run}>
            {e.status === 'completed' ? 'Results' : e.status === 'running' ? 'Watch' : 'Details'}
          </button>
          {e.status !== 'completed' && (
            <button type="button" className="lt-act" disabled>
              Entry Unavailable
            </button>
          )}
        </span>
      );
    }

    if (e.kind === 'spin' || e.kind === 'sng') {
      /* Dan 2026-08-25: "once a spin is running, it must show the status as
         running, where users can click and watch." A seat-first game with no
         seat left cannot be sat down at, so Sit Down there is a button that
         can only ever fail — the same reasoning that gave running MTTs a
         Watch button. A player who already holds a seat gets taken back to it. */
      const mine = playerStateOf(e, ctx) !== null;
      /* Through seatFirstJoinable, the ONE list of dead states — status AND
         the capacity check that fires a moment before the status catches up.
         This used to spell its own list and omit 'closed', so a
         just-cancelled row still rendered a Sit Down button that could only
         fail (ITEM E audit, 2026-08-26: reachable in the window before the
         realtime handler drops the row). Two lists that must be edited
         together is how they drift apart. */
      const noSeatLeft = !seatFirstJoinable(e);

      if (mine || noSeatLeft) {
        return (
          <span className="lt-actions">
            {ctx.onViewTable && (
              <button
                type="button"
                className={`lt-act ${mine ? 'lt-act--done' : 'lt-act--primary'}`}
                data-act="view"
                onClick={run}
                aria-label={`${mine ? 'Return To' : 'Watch'} ${e.name}`}
              >
                {mine ? 'Return To Game' : 'Watch'}
              </button>
            )}
          </span>
        );
      }

      /* WHICH FLOW SELLS THIS SEAT. Seat-first (a Spin, or a Heads-Up SNG
         with 2 chairs) opens the TABLE and the player buys the seat they
         tap — fn_take_seat_and_buy_in, money moves only on the seat
         confirm. Every other SNG is a registration game and keeps the Sign
         Up card. This split must agree with fn_take_seat_and_buy_in and the
         engine's isSngOrSpin gate: variant spin, or sng with capacity <= 2.
         Before 2026-08-28 BOTH went to onRegister, so a spin's Sit Down
         charged the buy-in from the lobby with no seat attached. */
      const seatFirst =
        e.kind === 'spin' || (e.kind === 'sng' && e.capacity > 0 && e.capacity <= 2);
      const act = seatFirst && ctx.onSpinJoin ? 'spinjoin' : 'register';
      return (
        <span className="lt-actions">
          {(ctx.onRegister || (seatFirst && ctx.onSpinJoin)) && (
            <button
              type="button"
              className="lt-act lt-act--primary"
              data-act={act}
              onClick={run}
              aria-label={`Sit Down At ${e.name}`}
            >
              Sit Down
            </button>
          )}
        </span>
      );
    }

    const registered = ctx.registeredIds.has(e.id);

    /* A tournament past late registration is still worth opening — Dan
       2026-08-24: "people can click and watch and see the events finish up."
       It cannot be entered, so offering Register would be a button that only
       ever fails. Watch says what the tap actually does. */
    const closedToEntry = e.status === 'running' || e.status === 'completed';

    return (
      <span className="lt-actions">
        {ctx.onViewTable && (
          <button
            type="button"
            className="lt-act lt-act--ghost"
            data-act="view"
            onClick={run}
            aria-label={`Details For ${e.name}`}
          >
            Details
          </button>
        )}
        {/* The whole board's door is shut (Diamond Phase 8): say so rather
            than offer a Register the server refuses. A registered player still
            reads Registered. */}
        {ctx.onRegister && !closedToEntry && ctx.registrationClosedLabel && !registered && (
          <button
            type="button"
            className="lt-act"
            data-act="closed"
            disabled
            aria-label={`${e.name}: ${ctx.registrationClosedLabel}`}
          >
            {ctx.registrationClosedLabel}
          </button>
        )}
        {ctx.onRegister && !closedToEntry && !(ctx.registrationClosedLabel && !registered) && (
          <button
            type="button"
            className={`lt-act ${registered ? 'lt-act--done' : 'lt-act--primary'}`}
            data-act={registered ? 'view' : 'register'}
            onClick={run}
            aria-label={`${registered ? 'Registered For' : 'Register For'} ${e.name}`}
          >
            {registered ? 'Registered' : 'Register'}
          </button>
        )}
        {closedToEntry && ctx.onViewTable && (
          <button
            type="button"
            className="lt-act lt-act--primary"
            data-act="view"
            onClick={run}
            aria-label={`${registered ? 'Return To' : 'Watch'} ${e.name}`}
          >
            {registered ? 'Return To Game' : 'Watch'}
          </button>
        )}
      </span>
    );
  },
};

/* ── ONE ROW, MEMOISED ──────────────────────────────────────────────────────
   The lobby renders up to 111 rows and re-renders on every realtime tick, every
   filter keystroke and every seat change. Inline in the parent, each row rebuilt
   its own click handlers and re-ran `col.render` for every cell on every one of
   those - so a single seat count changing on one table repainted the whole
   board.

   Memoising only pays if the PROPS are stable, which is why two other things
   had to change with it: `ctx` is now a useMemo in ClubHomePage (it was an
   object literal in the JSX, new on every render), and `prefetchIntent` caches
   its handler set per path (it allocated three closures per call). Without
   either of those this wrapper would skip nothing.

   `onSelect` / `onActivate` are taken as-is and called with the entry, so no
   per-row closure is created here either. */
const LobbyRow = memo(function LobbyRow({
  entry,
  columns,
  visibleColumnCount,
  lastVisibleColumnIndex,
  ctx,
  selected,
  cursor,
  onSelect,
  onActivate,
}: {
  entry: LobbyEntry;
  columns: ColumnDef[];
  visibleColumnCount: number;
  lastVisibleColumnIndex: number;
  ctx: LobbyRowContext;
  selected: boolean;
  /** The keyboard cursor is here. Not the same as selected — see handleKeyDown. */
  cursor?: boolean;
  onSelect: (e: LobbyEntry) => void;
  onActivate: (e: LobbyEntry) => void;
}) {
  /* The outline half of Dan's 2026-08-25 request. The chip in the title names
     the state; this makes the card findable in a scroll of thirty without
     reading any of them. It is derived here rather than passed in so the
     memoised row recomputes it exactly when `ctx` changes, which is the same
     moment the chip above it changes. */
  const mine = playerStateOf(entry, ctx);
  return (
    <>
      <TournamentHeadingRow
        entry={entry}
        colSpan={visibleColumnCount}
        playerState={mine}
        notedCtx={ctx}
        inviteCode={ctx.inviteCode}
        onInviteFailed={ctx.onInviteFailed}
        onSelect={onSelect}
        onActivate={onActivate}
      />
      <tr
        data-id={entry.id}
        data-start-time={entry.startTime ?? undefined}
        data-host-pinned={
          entry.kind !== 'cash' && (entry.raw as LobbyTournamentRow).is_pinned === true
            ? 'true'
            : undefined
        }
        data-tournament-body={entry.kind !== 'cash' ? 'true' : undefined}
        aria-label={entry.kind !== 'cash' ? entry.name : undefined}
        data-warm-table={entry.kind === 'cash' ? entry.id : undefined}
        className={`lt-row lt-row--${entry.status} ${tournamentRowClasses(entry)}${entry.featured ? ' is-featured' : ''}${selected ? ' is-selected' : ''}${cursor ? ' is-cursor' : ''}${mine ? ' is-mine' : ''}`}
        data-kind={entry.kind}
        {...lobbyLedAttributes(entry)}
        data-lightning-format={isLightningCashRow(entry) ? 'true' : undefined}
        {...lobbyLightningMarker(entry)}
        data-cash-format={
          entry.kind === 'cash' && entry.game?.template
            ? cashTemplateKey(entry.game.template)
            : undefined
        }
        role="row"
        aria-selected={selected}
        id={`lt-row-${entry.id}`}
        // Hover / touch / keyboard-focus on a lobby row is the earliest honest
        // signal that this table is where the player is going, so start pulling
        // the TablePage chunk now. TablePage is the single heaviest chunk in the
        // app; fetching it while the player is still reading the row means the
        // click resolves from the module cache instead of stalling on the
        // network.
        //
        // Spread FIRST so the row's own onClick/onDoubleClick below win, and
        // idempotent - repeat hovers over the same row are a no-op (see
        // ChunkPreloader.preloadRoute).
        {...prefetchIntent(`/table/${entry.id}`)}
        onPointerEnter={() => {
          prefetchIntent(`/table/${entry.id}`).onMouseEnter();
          if (entry.kind === 'cash') warmTable(entry.id);
        }}
        onTouchStart={() => {
          prefetchIntent(`/table/${entry.id}`).onTouchStart();
          if (entry.kind === 'cash') warmTable(entry.id);
        }}
        onClick={() => onSelect(entry)}
        onDoubleClick={() => onActivate(entry)}
      >
        {columns.map((col, index) => (
          <td
            key={col.key}
            data-last-visible={index === lastVisibleColumnIndex ? 'true' : undefined}
            role="gridcell"
            /* data-label carries the column's own heading down to the cell. On a
             phone the header row is gone, so the card layout prints it above
             the value — and it is always the right word, which a class name
             could not guarantee: Stakes and Buy-In share .lt-col-num. */
            data-label={col.labelFor ? col.labelFor(entry) : col.label}
            className={col.className || ''}
          >
            {col.render(entry, ctx)}
          </td>
        ))}
      </tr>
    </>
  );
});

export function columnsFor(category: LobbyCategory): ColumnDef[] {
  switch (category) {
    case 'HOLDEM':
    case 'OMAHA':
    case 'LIMIT':
    case 'MIXED':
      return [
        COL_FAV,
        COL_NAME,
        COL_STAKES,
        COL_VARIANT,
        COL_PLAYERS,
        COL_BUYIN,
        COL_STATUS,
        COL_ACTIONS,
      ];
    case 'MTT':
    case 'SATELLITE':
      /* Dan 2026-08-25: "THAT SHOULD BE THE FIRST LINE DISPLAYED." The title
         led no board here - it sat fourth, behind Starting Time, Game Type and
         Buy-In, which are all facts ABOUT a tournament and answer nothing until
         you know which tournament they describe. It leads now, and on every
         other tab the name already sits first behind the favourite star. */
      return [
        COL_TNAME,
        COL_FAV,
        COL_STARTS,
        { ...COL_VARIANT, label: 'Game Type' },
        COL_BUYIN,
        COL_GTD,
        /* COL_SPEED read `speedLabel`, which for an MTT is the word "Standard"
           unless the creator typed Turbo into the name. COL_FORMAT measures
           the same question off the starting stack and the level-1 big blind,
           and COL_LEVELTIME says how long a level actually runs — so the MTT
           card now answers speed the same way the Spin and Heads-Up cards do,
           out of the same two helpers. */
        /* `labelFor` came along with the spread and said "Registered" while
           the header said "Enrolled", so the desktop column heading and the
           card's own data-label disagreed about the same number. One word.
           And it is no longer hidden on phones: hideOnMobile meant the MTT tab
           showed no registration count at all on a phone, which is one of the
           two numbers a player is choosing between. */
        { ...COL_PLAYERS, label: category === 'MTT' ? 'Entries' : 'Registered' },
        COL_STATUS,
        COL_TSTACK,
        COL_TLEVEL,
        COL_LEVELTIME,
        COL_FORMAT,
        COL_ACTIONS,
      ];
    case 'SPIN':
      /* Dan 2026-08-23: "SPEED SHOULDN'T CHANGE, ONLY THE STARTING STACK.
         BLIND LEVELS WILL ALWAYS BE THE SAME." Every Spin runs the one blind
         structure, so a Speed column is a whole column of the same word — and
         a sortable one at that, inviting a sort that can never reorder
         anything. What actually varies is the buy-in, which is already here.

         Dan 2026-08-25 added the four facts that DO distinguish one Spin from
         another and had never been printed: what it can pay, how deep it
         starts, how fast the clock runs, and how many of the three seats are
         gone. The level clock is still identical across the ladder — it is
         here because a player who has never opened a Spin has no way to know
         that, not because it varies. */
      return [
        COL_FAV,
        COL_NAME,
        COL_VARIANT,
        COL_BUYIN,
        COL_PAYOUT,
        COL_PLAYERS,
        COL_TSTACK,
        COL_LEVELTIME,
        COL_FORMAT,
        COL_STATUS,
        COL_ACTIONS,
      ];
    case 'SNG':
      return [
        COL_FAV,
        COL_NAME,
        COL_VARIANT,
        COL_BUYIN,
        COL_PLAYERS,
        COL_TSTACK,
        COL_LEVELTIME,
        COL_FORMAT,
        COL_STATUS,
        COL_ACTIONS,
      ];
    case 'ALL':
    default:
      /* Dan 2026-08-25: "it looks like we have two different cards, one for
         'all field' and one for 'MTT' field ... optimize this one and use it
         for both fields." A card is only one card if it answers the same
         questions wherever it appears, so the ALL tab now carries every well
         the dedicated tabs carry. A cell with nothing to say renders empty and
         the phone layout drops it (`td:empty`), so a cash row does not grow a
         hollow Max Payout well — the SHAPE is shared, not the emptiness. */
      return [
        COL_FAV,
        COL_NAME,
        COL_KIND,
        COL_VARIANT,
        COL_COST,
        /* COL_PAYOUT is NOT here. The ALL tab carries MTTs and cash only —
           "SPINS AND HEADS UP ARE NEVER HERE", pinned by allTabScope.test.ts —
           and spinPayoutLabel returns null for everything that is not a Spin,
           so the column was 116px of guaranteed emptiness on every desktop
           ALL tab. */
        COL_PLAYERS,
        COL_STARTS,
        COL_STATUS,
        COL_TSTACK,
        COL_TLEVEL,
        COL_LEVELTIME,
        COL_FORMAT,
        COL_ACTIONS,
      ];
  }
}

// ─── The table ─────────────────────────────────────────────────────────────
interface LobbyTableProps {
  renderPinnedRows?: (colSpan: number) => React.ReactNode;
  entries: LobbyEntry[];
  /** Raw data snapshot identity; a reconnect may leave visible counters unchanged. */
  tournamentSnapshot?: readonly unknown[];
  category: LobbyCategory;
  selectedId: string | null;
  onSelect: (entry: LobbyEntry) => void;
  /** Enter key / double click — open the game lobby (same as select; never joins). */
  onActivate: (entry: LobbyEntry) => void;
  ctx: LobbyRowContext;
  loading?: boolean;
  /** Scopes the remembered sort; omit and it is remembered globally. */
  clubId?: string;
  /** Legacy input compatibility. Heading popups were retired2026-10-31;
   * game/style selections are owned by the dedicated Filters sheet. */
  variantChoices?: readonly { key: string; label: string }[];
  selectedVariants?: readonly string[];
  onVariantsChange?: (keys: string[]) => void;
  styleChoices?: readonly { key: string; label: string }[];
  selectedStyles?: readonly string[];
  onStylesChange?: (keys: string[]) => void;
  styleCounts?: Readonly<Record<string, number>>;
  /**
   * The player chose the page's Sort By order for this tab (2026-10-24). On a
   * tab with no heading sort (ALL) that order IS the board, so - like a chosen
   * heading - it decides the whole list and the featured pin stands down.
   * Without it, a featured 50 buy-in sat above the 100s under "Stakes: High To
   * Low". Ignored once a heading is sorted, because the heading then decides.
   */
  orderChosen?: boolean;
  /** Explicit schedule/recommended order supplied by the page, after clearing a heading. */
  preferPageOrder?: boolean;
  /**
   * ONE ORDER, TWO CONTROLS (2026-10-24; see lobbySortBridge). A Sort The
   * Board chip the player pressed in the filter sheet, stamped with a
   * sequence number so the same chip pressed twice still applies. The board
   * adopts the matching heading sort (or its default order), so the sheet is
   * no longer silently outranked by a heading.
   */
  requestedOrder?: { key: string; seq: number } | null;
  /** A heading the player chose, reported so the sheet can light its chip. */
  onHeadingSort?: (key: string, dir: SortDir) => void;
  /** The chosen Sort By's own words ("Stakes: High To Low"), announced when it,
      not a heading, is ordering the board. */
  orderLabel?: string;
}

export default function LobbyTable({
  entries: suppliedEntries,
  renderPinnedRows,
  tournamentSnapshot,
  category,
  selectedId,
  onSelect,
  onActivate,
  ctx,
  loading,
  clubId,
  orderChosen = false,
  preferPageOrder = false,
  requestedOrder = null,
  onHeadingSort,
  orderLabel,
}: LobbyTableProps) {
  const boardEntries = useMttLobbyEntryCounts(suppliedEntries, tournamentSnapshot);
  const boardNow = useSharedSecondTick(boardEntries.some((e) => e.kind === 'mtt'));
  /* Dan 2026-11-05: a starred MTT starting more than 18 hours out is not
     displayed (tournamentFavoriteOrder.ts). Judged on the same ticking clock
     as the countdowns, so an edition appears the moment it comes inside 18h. */
  const liveEntries = useMemo(
    () =>
      withoutFavoritesBeyondHorizon(
        boardEntries.map((e) => {
          if (e.kind !== 'mtt' || e.status === 'closed' || e.status === 'completed') return e;
          const status = tournamentStatus(e.raw as LobbyTournamentRow, boardNow);
          return status.key === e.status && status.label === e.statusLabel
            ? e
            : { ...e, status: status.key, statusLabel: status.label };
        }),
        ctx.favoriteIds,
        boardNow
      ),
    [boardEntries, boardNow, ctx.favoriteIds]
  );
  /* Owner update October 31: only today's top events float above the schedule.
     Future nightly and weekly editions remain ordinary rows. Rows that lose the pin
     lose the FEATURED chip too, since the chip says "Pinned To The Top Of The
     Board". Unchanged rows keep their identity. See src/lib/featuredOnItsDay.ts. */
  const entries = useMemo(() => {
    const keep = featuredNow(liveEntries, (e) => ({
      pinned: e.kind !== 'cash' && e.featured,
      started: e.status === 'running' || e.status === 'late_reg',
      startTime: e.startTime,
      clubId: (e.raw as { club_id?: string | null }).club_id,
      name: e.name,
    }));
    let changed = false;
    const out = liveEntries.map((e) => {
      if (e.kind === 'cash' || !e.featured || keep.has(e)) return e;
      changed = true;
      return { ...e, featured: false };
    });
    return changed ? out : liveEntries;
  }, [liveEntries]);
  const columns = useMemo(() => columnsFor(category), [category]);
  const desktopHeadingRef = useRef<HTMLTableSectionElement>(null);
  const [visibleColumnCount, setVisibleColumnCount] = useState(4);
  const [lastVisibleColumnIndex, setLastVisibleColumnIndex] = useState(columns.length - 1);
  useLayoutEffect(() => {
    const measure = () => {
      const cells = desktopHeadingRef.current?.querySelectorAll('th');
      const visible = cells
        ? Array.from(cells)
            .map((cell, index) => ({ cell, index }))
            .filter(({ cell }) => getComputedStyle(cell).display !== 'none')
        : [];
      setVisibleColumnCount(visible.length || 4);
      // Header fields no longer share the metadata cells' numeric indexes.
      // Resolve the last field by its key so Status still closes the card.
      const last = visible[visible.length - 1]?.cell.dataset.columnKey;
      const bodyIndex = columns.findIndex((column) => column.key === last);
      setLastVisibleColumnIndex(bodyIndex >= 0 ? bodyIndex : columns.length - 1);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [columns]);

  /* One fetch per lobby, shared by every Spin row (the hook is module-cached
     with a 60s TTL). `clubId` here is the resolved club UUID; when the page
     has only the slug the lookup simply misses and no row is badged. */
  /* Only the Spin tabs can render the badge (it requires kind === 'spin', and
     the ALL list never contains a Spin), so every other tab was fetching a
     view whose answer it could not display. */
  const [inviteFallback, setInviteFallback] = useState<{ url: string; label: string } | null>(null);
  useEffect(() => {
    setInviteFallback(null);
  }, [category, clubId]);
  const handleInviteFailed = useCallback((url: string, label: string) => {
    setInviteFallback({ url, label });
  }, []);

  const spinTiers = useSpinTierAvailability(category === 'SPIN' ? clubId : undefined);
  const rowCtx = useMemo<LobbyRowContext>(
    () => ({
      ...ctx,
      spinTopTierLive: spinTiers?.can_draw_100x === true,
      onInviteFailed: handleInviteFailed,
    }),
    [ctx, spinTiers, handleInviteFailed]
  );

  const [headingSort, setHeadingSort] = usePlayerPreference(
    `lobby:headingSort:${category}`,
    { key: '', dir: 'asc' as SortDir, chosen: false },
    clubId || 'any'
  );
  const sort = useMemo(
    () =>
      headingSort.chosen &&
      columns.some((column) => column.key === headingSort.key && column.sortable)
        ? { key: headingSort.key, dir: headingSort.dir }
        : preferPageOrder
          ? null
          : defaultSortFor(category),
    [headingSort, category, columns, preferPageOrder]
  );
  const sortChosen = headingSort.chosen && headingSort.key === sort?.key;
  const setSort = useCallback(
    (next: { key: string; dir: SortDir }) => {
      setHeadingSort({ ...next, chosen: true });
    },
    [setHeadingSort]
  );
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const mobileCardsRef = useRef<HTMLDivElement>(null);
  /* Which row the keyboard is on. Deliberately separate from `selectedId`:
     selecting a row opens (and for a running MTT, navigates), and arrowing
     through a list must not do either. */
  const [keyboardFocusId, setKeyboardFocusId] = useState<string | null>(null);

  /* The columns change with the category, so the sort cannot carry across -
     it is restored from what this player last chose on THIS tab instead. A
     remembered key that the new column set does not define is dropped by the
     sort itself (columns.find returns undefined -> original order). */
  // ClubHome supplies the canonical club UUID before this board mounts.
  /* A sheet chip applies once per press (the seq), never on mount and never
     when the tab changes - the tab's own remembered heading wins there. */
  const lastOrderSeqRef = useRef(requestedOrder?.seq ?? 0);
  useEffect(() => {
    if (!requestedOrder || requestedOrder.seq === lastOrderSeqRef.current) return;
    lastOrderSeqRef.current = requestedOrder.seq;
    const target = headingForOrder(category, requestedOrder.key);
    const col =
      target === 'reset' ? undefined : columns.find((c) => c.key === target.key && c.sortable);
    if (target === 'reset' || !col) {
      setHeadingSort({ key: '', dir: 'asc', chosen: false });
      return;
    }
    setSort(target);
  }, [requestedOrder, category, clubId, columns]);

  /* Dan 2026-08-25: a Spin or Heads-Up with every seat gone "NEEDS TO BE
     DROPPED TO THE BOTTOM OF THE RESULTS". This is applied AFTER whatever sort
     the player chose and is deliberately not a column: no ordering of buy-in,
     seats or status should ever float a game nobody can enter back up between
     two they can. Array.prototype.sort is stable in every engine we ship to,
     so the chosen order survives inside each partition. */
  const sink = useCallback(
    (rows: LobbyEntry[]) => {
      /* ONE pass. The previous version called seatFirstJoinable once per row for
       `.some` and then ~2 n log n more times inside a comparator, on an array
       that had just been copied — and copied it again. Partitioning is O(n),
       preserves the incoming order inside each half (which is what the stable
       sort was there for), and evaluates the predicate exactly once per row.
       The identical array reference is returned when nothing needs to sink, so
       the memo below still sees no change. */
      /* Cash always obeys its numeric order, including the default stakes
         order. A featured low-stakes game must not jump above higher stakes.
         Tournament pins retain their existing default behavior. */
      const orderObeyed =
        sortChosen || (sort == null && orderChosen) || rows.some((row) => row.kind === 'cash');
      const pinned: LobbyEntry[] = [];
      const open: LobbyEntry[] = [];
      /* Dan 2026-09-03: "EMPTY TABLES SHOULD ALWAYS APPEAR AT THE BOTTOM." A
       cash table with nobody seated sinks below every table with a game on,
       whatever the chosen sort - and, because the sink runs per variant group
       (see `sorted`), below the tables of ITS OWN game, never into another's. */
      const empty: LobbyEntry[] = [];
      const gone: LobbyEntry[] = [];
      for (const r of rows) {
        /* FEATURED floats and a dead seat-first game sinks, in one pass.

         A featured game nobody can enter does NOT float. The host meant "look
         at this game", not "look at this result", and a full table pinned above
         forty joinable ones is worse than not pinning it at all. seatFirstJoinable
         alone is not that test - it returns true for every cash row by design,
         so the status has to be checked here too. */
        const enterable =
          seatFirstJoinable(r) &&
          r.status !== 'full' &&
          r.status !== 'closed' &&
          r.status !== 'completed';
        if (!seatFirstJoinable(r)) gone.push(r);
        else if (r.featured && r.kind === 'mtt') pinned.push(r);
        else if (r.featured && enterable && !orderObeyed) pinned.push(r);
        else if (r.kind === 'cash' && (r.players || 0) === 0) empty.push(r);
        else open.push(r);
      }
      const ordered =
        pinned.length === 0 && gone.length === 0 && empty.length === 0
          ? rows
          : pinned.concat(open, empty, gone);
      // Dan 2026-10-31: seat-first tournament favorites sit below the host's
      // current pins, even when a heading or sheet sort is selected. Dan
      // 2026-11-05: a scheduled MTT favorite never leaves its place on the
      // clock (tournamentFavoriteOrder.ts). Apply
      // these stable tiers after the existing order so each tier retains its
      // chosen sort and seat-first availability order. Cash favorites do not
      // change the cash game's ordering.
      // Fixed-limit rows remain last after availability/pin and heading sorts.
      const fixedLimitLast = [...ordered].sort(
        (a, b) =>
          Number(a.kind === 'cash' && isFixedLimitVariant((a.raw as LobbyTableRow).game_variant)) -
          Number(b.kind === 'cash' && isFixedLimitVariant((b.raw as LobbyTableRow).game_variant))
      );
      return prioritizeTournamentFavorites(
        fixedLimitLast,
        ctx.favoriteIds,
        new Set(ordered.filter((entry) => entry.kind !== 'cash' && entry.featured))
      );
    },
    [sortChosen, sort, orderChosen, ctx.favoriteIds]
  );

  const sorted = useMemo(() => {
    /* Stakes sorting leads with the selected price direction across variants
       (Dan 2026-10-23). Canonical variant order breaks ties at each stake;
       other headings retain their variant groups. */
    const grouped = groupsByVariant(category);
    const col = sort ? columns.find((c) => c.key === sort.key) : undefined;
    const sv = col?.sortValue;
    const dir = sort?.dir === 'desc' ? -1 : 1;
    const stakesFirst = grouped && col?.key === 'stakes';
    /* Numeric stakes in the chosen direction; a row with no price goes last
       both ways. Shared by the stakes-led order and the Sort By Variant
       order, which lists each variant's stakes the same way. */
    const byStakes = (a: LobbyEntry, b: LobbyEntry): number => {
      const aBad = !Number.isFinite(a.stakesValue);
      const bBad = !Number.isFinite(b.stakesValue);
      if (aBad !== bBad) return aBad ? 1 : -1;
      if (!aBad && a.stakesValue !== b.stakesValue) return (a.stakesValue - b.stakesValue) * dir;
      return 0;
    };
    const byCanonicalVariant = (a: LobbyEntry, b: LobbyEntry): number => {
      const ra = variantRank(a);
      const rb = variantRank(b);
      if (ra !== rb) return ra - rb;
      return ra === UNLISTED_VARIANT_RANK
        ? String(a.gameLabel).localeCompare(String(b.gameLabel))
        : 0;
    };
    const compare = (a: LobbyEntry, b: LobbyEntry): number => {
      if (stakesFirst) {
        const s = byStakes(a, b);
        if (s !== 0) return s;
      }
      if (grouped) {
        const v = byCanonicalVariant(a, b);
        if (v !== 0) return v;
        /* SORT BY VARIANT LISTS EACH GAME'S STAKES (2026-10-24). Inside a
           variant every row ranked equal, so the board kept whatever order the
           rows arrived in - stakes scattered by player count - and the second
           tap flipped a direction nothing read. The variant order stays
           canonical; the stakes inside it follow the chosen direction, Low To
           High first ("STAKES SHOULD ALWAYS BE ORGANIZED LOW TO HIGH"). */
        if (col?.key === 'variant') return byStakes(a, b);
      }
      if (!sv) return 0;
      const va = sv(a);
      const vb = sv(b);
      if (typeof va === 'number' && typeof vb === 'number') {
        /* Rows with no value (cash games under a Starts sort carry Infinity)
           sort LAST in both directions - and two of them compare equal.
           The old (na - nb) * dir produced Infinity - Infinity = NaN, which
           is comparator poison: Array.sort's order becomes implementation-
           defined the moment a comparator returns NaN. */
        const aBad = !Number.isFinite(va);
        const bBad = !Number.isFinite(vb);
        if (aBad || bBad) return aBad && bBad ? 0 : aBad ? 1 : -1;
        if (va !== vb) return (va - vb) * dir;
        /* THE ALL TAB'S STAKES HEADING (2026-10-24). Two cash games at one
           price are the same rule as on the cash tabs: "game variations are
           never to be mixed together", so they meet in canonical variant
           order instead of the order the rows arrived in. */
        if (col?.key === 'cost' && a.kind === 'cash' && b.kind === 'cash') {
          const v = byCanonicalVariant(a, b);
          if (v !== 0) return v;
        }
        /* Equal status: the sooner start leads, then the busier game, so a
           Status tap always produces a deliberate order rather than leaving
           ties in whatever order the rows arrived. */
        if (col?.key === 'status') {
          const sa = Number.isFinite(a.startValue) ? a.startValue : Infinity;
          const sb = Number.isFinite(b.startValue) ? b.startValue : Infinity;
          if (sa !== sb) return sa === Infinity ? 1 : sb === Infinity ? -1 : sa - sb;
          return (b.players || 0) - (a.players || 0);
        }
        return 0;
      }
      return String(va).localeCompare(String(vb)) * dir;
    };
    if (!grouped) {
      if (!sv && category === 'MTT' && !preferPageOrder) {
        const rank = (e: LobbyEntry) =>
          (
            ({ late_reg: 0, starting_soon: 1, registering: 2, running: 3 }) as Partial<
              Record<LobbyStatusKey, number>
            >
          )[e.status] ?? 4;
        return runningLast(
          sink([...entries].sort((a, b) => rank(a) - rank(b) || a.startValue - b.startValue))
        );
      }
      if (!sv) return runningLast(sink(entries));
      return runningLast(sink([...entries].sort(compare)));
    }
    /* Sink only inside a variant run, also bounded by stake when stakes
       leads. An empty game must not cross either selected grouping. */
    const ordered = [...entries].sort(compare);
    const out: LobbyEntry[] = [];
    let run: LobbyEntry[] = [];
    let runRank: number | null = null;
    let runLabel = '';
    let runStakes: number | null = null;
    for (const e of ordered) {
      const rank = variantRank(e);
      const label = String(e.gameLabel);
      if (
        runRank !== null &&
        (rank !== runRank ||
          (rank === UNLISTED_VARIANT_RANK && label !== runLabel) ||
          (stakesFirst && !Object.is(e.stakesValue, runStakes)))
      ) {
        out.push(...sink(run));
        run = [];
      }
      runRank = rank;
      runLabel = label;
      runStakes = e.stakesValue;
      run.push(e);
    }
    if (run.length) out.push(...sink(run));
    return runningLast(out);
  }, [entries, sort, columns, sink, category, preferPageOrder]);

  const handleHeaderClick = (col: ColumnDef) => {
    if (!col.sortable) return;
    /* The write happens OUTSIDE the updater. React may invoke an updater more
       than once (StrictMode, bail-out replays), and a side effect in there is
       a correctness hazard the moment it stops being idempotent. */
    /* COMPUTED FROM `sort`, NOT FROM AN UPDATER (2026-08-26). The write used
       to read a variable assigned inside setSort's updater, which React only
       runs synchronously on the eager-bailout path - and this table always has
       other work pending (the 1Hz tick every MTT row subscribes to, plus the
       keyboard cursor), so the updater ran later and the write was skipped.
       The player's chosen sort was silently not remembered. `sort` is the
       state this handler already renders from, so deriving from it is both
       correct and idempotent. */
    const prev = sort;
    {
      /**
       * TWO STATES, NOT THREE (Dan 2026-08-23: "CLICK A 3RD TIME AND ITS
       * RANDOM. REMOVE THE RANDOM ONLY HIGH AND LOW. SAME BROKEN
       * FUNCTIONALITY WHEN YOU SELECT PLAYERS.")
       *
       * The third click used to clear the sort and fall back to the page-level
       * order, which on the Spins tab is creation order — indistinguishable
       * from random. From the player's side a header they had just used twice
       * appeared to scramble the list on the third tap. A header now only ever
       * flips between ascending and descending; the way back to the unsorted
       * order is to leave the tab, not to overshoot a column.
       */
      const next: { key: string; dir: SortDir } =
        !prev || prev.key !== col.key
          ? { key: col.key, dir: 'asc' }
          : { key: col.key, dir: prev.dir === 'asc' ? 'desc' : 'asc' };
      setSort(next);
      onHeadingSort?.(next.key, next.dir);
    }
  };

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      /* Home/End/PageUp/PageDown are what a keyboard user reaches for in a
         list this dense - 111 rows is a lot of ArrowDown. */
      /* ONLY THE SCROLLER'S OWN KEYS (2026-08-26). preventDefault() in a
         child handler does not stop the event bubbling here, so Enter on a
         sortable column header sorted the board AND navigated the player out
         of the lobby; Enter on the favourite star toggled the star and left;
         Enter on a card's action button fired that action and activated a
         DIFFERENT, cursored row. Every one of those targets is a real element
         inside this region, so the cheapest correct test is whether the event
         started on the scroller itself. */
      if (e.target !== e.currentTarget) return;
      const NAV = ['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'];
      if (!NAV.includes(e.key) && e.key !== 'Enter') return;
      if (sorted.length === 0) return;
      const cursorId = keyboardFocusId ?? selectedId;
      const idx = sorted.findIndex((r) => r.id === cursorId);
      if (e.key === 'Enter') {
        if (idx >= 0) {
          e.preventDefault();
          onActivate(sorted[idx]);
        }
        return;
      }
      e.preventDefault();
      const last = sorted.length - 1;
      const from = idx < 0 ? 0 : idx;
      const PAGE = 10;
      const next =
        e.key === 'ArrowDown'
          ? Math.min(last, idx + 1)
          : e.key === 'ArrowUp'
            ? Math.max(0, from - 1)
            : e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? last
                : e.key === 'PageDown'
                  ? Math.min(last, from + PAGE)
                  : Math.max(0, from - PAGE);
      /* onSelect is openEntry, which NAVIGATES for a running MTT. Holding
         ArrowDown through the list therefore routed the player off the lobby
         mid-scroll, and Home/End/PageDown did it in one keystroke. Keyboard
         navigation moves the SELECTION; Enter is what activates. */
      setKeyboardFocusId(sorted[next].id);
      // Keep the focused row in view inside the sticky-header scroller.
      const rowEl = bodyRef.current?.querySelector<HTMLTableRowElement>(
        `tr[data-id="${sorted[next].id}"]`
      );
      rowEl?.scrollIntoView({ block: 'nearest' });
    },
    [sorted, selectedId, keyboardFocusId, onActivate]
  );

  // Both painted schedules have the same four complete header fields.
  // The favorite control lives in each card, not in an empty header column.
  const browseColumns = [
    COL_NAME,
    category === 'ALL'
      ? COL_COST
      : ['MTT', 'SPIN', 'SNG', 'SATELLITE'].includes(category)
        ? COL_BUYIN
        : COL_STAKES,
    {
      ...COL_PLAYERS,
      label: category === 'MTT' ? 'Entries' : category === 'SATELLITE' ? 'Registered' : 'Players',
    },
    COL_STATUS,
  ];

  const hasTournamentHeadings = sorted.length > 0 || Boolean(renderPinnedRows);
  const warmLayoutKey = sorted.map((entry) => `${entry.kind}:${entry.id}`).join(',');
  useEffect(() => {
    const rows = mobileCardsRef.current;
    const heading = rows?.querySelector('thead');
    if (!rows || !heading) return;
    return observeLobbyScrollClearance(heading, rows);
  }, []);

  useEffect(() => {
    const roots = [bodyRef.current, mobileCardsRef.current].filter(
      (root): root is HTMLTableSectionElement | HTMLDivElement => root !== null
    );
    return observeLobbyTableWarmups(roots);
  }, [warmLayoutKey]);

  return (
    <>
      {/* Compact browsing uses the same numeric column sort as desktop.
          The selected row opens the approved game card before any commitment. */}
      <div
        ref={mobileCardsRef}
        className="arena-lobby-card-list"
        aria-label={`Game Rows, ${sorted.length} Games`}
      >
        <span className="sr-only" role="status" aria-live="polite">
          {sort
            ? `Sorted By ${columns.find((c) => c.key === sort.key)?.label || sort.key}, ${sort.dir === 'asc' ? 'Ascending' : 'Descending'}`
            : orderChosen && orderLabel
              ? `Sorted By ${orderLabel}`
              : 'Default Order'}
        </span>
        <table
          className={`compact-lobby has-premium-chassis${hasTournamentHeadings ? ' has-tournament-headings' : ''}`}
          aria-label="Games"
          role="table"
        >
          <thead role="rowgroup">
            <tr role="row">
              {browseColumns.map((col) => (
                <th
                  role="columnheader"
                  key={col.key}
                  scope="col"
                  aria-sort={
                    sort?.key === col.key
                      ? sort.dir === 'asc'
                        ? 'ascending'
                        : 'descending'
                      : col.sortable
                        ? 'none'
                        : undefined
                  }
                >
                  {col.sortable ? (
                    <button
                      type="button"
                      className="compact-lobby__sort"
                      onClick={() => handleHeaderClick(col)}
                    >
                      {col.label}
                      {sort?.key === col.key && (
                        <span aria-hidden="true">{sort.dir === 'asc' ? ' ▴' : ' ▾'}</span>
                      )}
                    </button>
                  ) : (
                    <span className="compact-lobby__heading">{col.label}</span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {renderPinnedRows?.(4)}
            {sorted.map((entry, index) => (
              <Fragment key={entry.id}>
                <DateHeadingRow
                  label={dateSection(entry, sorted[index - 1], boardNow)}
                  colSpan={4}
                />
                {hasTournamentHeadings && (
                  <tr className="lt-event-gap" aria-hidden="true">
                    <td colSpan={4} />
                  </tr>
                )}
                <TournamentHeadingRow
                  entry={entry}
                  colSpan={4}
                  compact
                  playerState={playerStateOf(entry, rowCtx)}
                  notedCtx={rowCtx}
                  inviteCode={rowCtx.inviteCode}
                  onInviteFailed={rowCtx.onInviteFailed}
                  onSelect={onSelect}
                  onActivate={onActivate}
                />
                <tr
                  role="row"
                  data-testid="lobby-game-row"
                  {...lobbyLedAttributes(entry)}
                  data-id={entry.id}
                  data-start-time={entry.startTime ?? undefined}
                  data-host-pinned={
                    entry.kind !== 'cash' && (entry.raw as LobbyTournamentRow).is_pinned === true
                      ? 'true'
                      : undefined
                  }
                  data-tournament-body={entry.kind !== 'cash' ? 'true' : undefined}
                  data-kind={entry.kind}
                  data-lightning-format={isLightningCashRow(entry) ? 'true' : undefined}
                  {...lobbyLightningMarker(entry)}
                  data-cash-format={
                    entry.kind === 'cash' && entry.game?.template
                      ? cashTemplateKey(entry.game.template)
                      : undefined
                  }
                  data-status={entry.status}
                  data-live={entry.live ? 'true' : 'false'}
                  data-players={entry.players}
                  data-capacity={entry.capacity}
                  data-table-capacity={entry.kind === 'cash' ? entry.raw.max_players : undefined}
                  data-target={entry.game ? 'game' : 'table'}
                  data-warm-table={entry.kind === 'cash' ? entry.id : undefined}
                  className={compactRowClass(entry)}
                  onClick={() => onSelect(entry)}
                >
                  <td
                    role="cell"
                    data-label={
                      entry.kind === 'cash'
                        ? 'Game Style'
                        : entry.kind === 'mtt'
                          ? 'Schedule'
                          : 'Game Type'
                    }
                  >
                    <FavCell entry={entry} ctx={rowCtx} />
                    {entry.kind === 'cash' && <CashWaitingCount entry={entry} />}
                    <button
                      type="button"
                      className="compact-lobby__open"
                      aria-label={`Details: ${entry.kind === 'cash' ? cashTitleLines(entry).headline : entry.name}`}
                      aria-haspopup="dialog"
                      aria-expanded={entry.id === selectedId}
                      onClick={(event) => {
                        event.stopPropagation();
                        onSelect(entry);
                      }}
                      {...prefetchIntent(`/table/${entry.id}`)}
                    >
                      {entry.kind === 'cash' && (
                        <span className="compact-lobby__title">
                          {cashTitleLines(entry).headline}
                        </span>
                      )}
                      <span className="compact-lobby__meta">
                        {entry.kind === 'cash' ? (
                          <CashStyleCopy entry={entry} />
                        ) : (
                          entry.variantLabel
                        )}
                      </span>
                      {entry.kind === 'mtt' && <LobbyFlagChips entry={entry} />}
                      {entry.kind !== 'cash' && <SatelliteRowDestination entry={entry} compact />}
                      {entry.kind !== 'cash' && (
                        <TournamentRowSignals entry={entry} badgesOnly={entry.kind === 'mtt'} />
                      )}
                      {/* No player-state pill here (2026-12-05): every phone row has a
                          heading row above it (TournamentHeadingRow, cash included), and
                          the heading prints the pill under the title. A second copy here
                          was painted over the Stakes and Players numbers. */}
                    </button>
                    {entry.kind === 'mtt' && <MttTitleMeta entry={entry} />}
                  </td>
                  <td role="cell" data-label={entry.kind === 'cash' ? 'Stakes' : 'Buy-In'}>
                    {COL_COST.render(entry, rowCtx)}
                  </td>
                  <td role="cell" data-label={entry.kind === 'mtt' ? 'Entries' : 'Players'}>
                    {COL_PLAYERS.render(entry, rowCtx)}
                  </td>
                  <td role="cell" data-label="Status">
                    {COL_STATUS.render(entry, rowCtx)}
                  </td>
                </tr>
              </Fragment>
            ))}
            {loading && sorted.length === 0 && (
              <tr role="row">
                <td colSpan={4} role="status">
                  Loading Games
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div
        className="lobby-table-wrap"
        /* WAS role="region" (2026-08-26). aria-activedescendant is only honoured
         on a composite widget role - grid, listbox, combobox, application - and
         a region is a landmark, so the cursor this file moves with the arrow
         keys was announced to nobody. The role belongs on the element that
         actually takes focus and handles the keys, which is this one; the
         table below keeps its own grid semantics for the rows. */
        role="grid"
        aria-label={`Game List, ${sorted.length} Game${sorted.length === 1 ? '' : 's'}`}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        /* Without this the arrow keys moved a selection no screen reader was
         told about: focus stays on this wrapper by design (moving it into the
         row would fight the scroller), so the grid has to name its own active
         descendant. */
        aria-activedescendant={keyboardFocusId ? `lt-row-${keyboardFocusId}` : undefined}
      >
        {/* role=grid: aria-selected on a <tr> is only valid inside a grid, and
          without it a screen reader announces none of the selection state the
          keyboard navigation produces. */}
        {/* Sorting rearranges the whole list with no visible message and, until
          now, no audible one either: a screen-reader user pressed Enter on a
          header and nothing was announced. */}
        <span className="sr-only" role="status" aria-live="polite">
          {sort
            ? `Sorted By ${columns.find((c) => c.key === sort.key)?.label || sort.key}, ${
                sort.dir === 'asc' ? 'Ascending' : 'Descending'
              }`
            : orderChosen && orderLabel
              ? `Sorted By ${orderLabel}`
              : 'Default Order'}
        </span>
        {/* The category is on the table so the stylesheet can shed columns per
          BOARD rather than per page width. The wide breakpoints were written
          for the ALL and MTT boards, which carry eight columns; the SPIN board
          carries five, so dropping its Max Payout at 1340px starved a table
          that had room to spare — and the payout IS the Spin. */}
        <table
          className={`lobby-table has-premium-chassis lobby-table--${category.toLowerCase()}${hasTournamentHeadings ? ' has-tournament-headings' : ''}`}
          role="grid"
        >
          <thead ref={desktopHeadingRef} role="rowgroup">
            {/* The explicit row/gridcell roles below are not redundant. Under
              640px this table stops being a table - thead/tbody/tr/td all
              become block or flex boxes so each row can be a card - and a
              browser drops the implicit table roles the moment `display` is
              not a table value. role="grid" on the ancestor does not put them
              back, so on every phone the grid contained no rows and the
              aria-selected state below was attached to nothing. */}
            <tr role="row">
              {browseColumns.map((col) => {
                const active = sort?.key === col.key;
                return (
                  <th
                    key={col.key}
                    data-column-key={col.key}
                    className={`${col.className || ''}${col.sortable ? ' is-sortable' : ''}${active ? ' is-sorted' : ''}`}
                    /* A sortable column that is not the active sort announces
                     "none", which is what tells a screen reader it CAN be
                     sorted. Leaving it undefined named only the one column
                     already sorted, so the other nine looked inert. */
                    aria-sort={
                      active
                        ? sort!.dir === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : col.sortable
                          ? 'none'
                          : undefined
                    }
                    /* Sorting was mouse-only: a click handler on a <th> with
                     no role, no tab stop and no key handler, so keyboard and
                     screen-reader users could not sort the lobby at all. */
                    role="columnheader"
                    tabIndex={col.sortable ? 0 : undefined}
                    onClick={() => handleHeaderClick(col)}
                    onKeyDown={(e) => {
                      if (!col.sortable) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleHeaderClick(col);
                      }
                    }}
                  >
                    <span className="lt-th">
                      {col.label}
                      {col.sortable && (
                        <span className="lt-sortmark" aria-hidden="true">
                          {active ? (sort!.dir === 'asc' ? '▴' : '▾') : '▴▾'}
                        </span>
                      )}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody ref={bodyRef} role="rowgroup">
            {renderPinnedRows?.(browseColumns.length)}
            {loading &&
              entries.length === 0 &&
              Array.from({ length: 8 }).map((_, i) => (
                <tr
                  key={`skel-${i}`}
                  className="lt-row lt-row--skeleton"
                  aria-hidden="true"
                  role="row"
                >
                  {columns.map((c) => (
                    <td key={c.key} role="gridcell" className={c.className || ''}>
                      <span className="lt-skel" />
                    </td>
                  ))}
                </tr>
              ))}
            {sorted.map((entry, index) => (
              <Fragment key={entry.id}>
                <DateHeadingRow
                  label={dateSection(entry, sorted[index - 1], boardNow)}
                  colSpan={visibleColumnCount}
                />
                {hasTournamentHeadings && index > 0 && (
                  <tr className="lt-event-gap" aria-hidden="true">
                    <td colSpan={visibleColumnCount} />
                  </tr>
                )}
                <LobbyRow
                  entry={entry}
                  columns={columns}
                  visibleColumnCount={visibleColumnCount}
                  lastVisibleColumnIndex={lastVisibleColumnIndex}
                  ctx={rowCtx}
                  selected={entry.id === selectedId}
                  cursor={entry.id === keyboardFocusId}
                  onSelect={onSelect}
                  onActivate={onActivate}
                />
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {inviteFallback && (
        <div className="lt-invite-fallback" role="region" aria-label="Game Invite Link">
          <ShareLinkFallback url={inviteFallback.url} label={inviteFallback.label} />
          <button
            type="button"
            className="lt-invite-fallback__close"
            aria-label="Dismiss Game Invite Link"
            onClick={() => setInviteFallback(null)}
          >
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}
