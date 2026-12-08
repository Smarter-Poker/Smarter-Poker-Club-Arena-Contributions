import { isRetiredTournament, isRetiredTournamentTable } from '../lib/retiredTournamentVisibility';
import {
  ALL_STATUS_FILTERS,
  CASH_TYPES,
  GAME_STATUS_MENU_LABEL,
  GAME_TYPE_TABS,
  TOURNAMENT_TYPES,
  allStatusesLabel as allStatusesLabelFor,
  tabsInSection,
  type AllStatusFilter,
  type GameType,
} from '../components/lobby/gameTypeTabs';
import { copyText } from '../lib/share';
import { useClubSenderInviteCode } from '../hooks/useSenderInviteCode';
import { useEntryFreeze, withFreezeTime } from '../hooks/useEntryFreeze';
import {
  IconFavoriteStar,
  IconFilterSliders,
  LobbyMenu,
  sortKeyShortLabel,
  statusMenuSummaryLabel,
} from '../components/lobby/LobbyBrowseControls';
import LobbyFilterLabel from '../components/lobby/LobbyFilterLabel';
import LobbyGameSections from '../components/lobby/LobbyGameSections';
import {
  prioritizeTournamentFavorites,
  withoutFavoritesBeyondHorizon,
} from '../components/lobby/tournamentFavoriteOrder';
import {
  FAVORITES_SCOPE,
  LOBBY_FAVORITES_CHANGED,
  favoriteKindOf,
  fetchLobbyFavorites,
  flushFavorites,
  pendingFavoriteStates,
  toggleLobbyFavorite,
} from '../components/lobby/lobbyFavorites';
import { LOBBY_PREFERENCE_ADOPT, flushLobby } from '../components/lobby/lobbyPreferenceSync';
import { onResume, readPending } from '../lib/preferenceSync';
import { PreferenceSaveStatus } from '../components/common/PreferenceSaveStatus';
import { usePlayerPreference } from '../hooks/usePlayerPreference';
import { DiamondJackpotReadout } from '../components/bbj/DiamondJackpotReadout';
import { capture } from '../lib/analytics';
import { subscribeDiamondJackpot, type DiamondJackpotSnapshot } from '../lib/diamondJackpotFeed';
import { isNamedReferralId, referralIdFor } from '../lib/referralId';
import { isDiamondJackpotAdvertTarget } from '../components/bbj/diamondJackpotAdvertDoor';
import { tournamentEntryWindowOpen } from '../utils/tournamentEntryWindow';
import {
  getTournamentEntryCapacity,
  isTournamentEntryUnavailable,
  getTournamentFormatKind,
  readTournamentFormat,
  tournamentStartsWhenFull,
} from '../utils/tournamentPresentation';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * CLUB HOME PAGE — Premium-Style Club Dashboard
 * ═══════════════════════════════════════════════════════════════════════════════
 * Main page after entering a club. Shows:
 * - Modified Club Arena header (No Search, Settings = Club Settings)
 * - Club card with avatar, name, ID, member count
 * - Wallet display (Gold + Diamond chips)
 * - Bad Beat Jackpot display
 * - Game type filters (ALL, Hold'em, Omaha, Mixed, MTT, SNG)
 * - "Create New Table" button for club owners
 * - Active tables/games grid
 */

import {
  Suspense,
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useCallback,
} from 'react';
import type { ClubRole } from '../types/clubRoles';
import { isClubStaff } from '../types/clubRoles';
import { MEDIA_BASE } from '../utils/mediaBase';
import { useParams, Link, useSearchParams } from 'react-router-dom';
import { matchesClubParam, withClubContext } from '../utils/clubScopedPath';
/* Dan 2026-08-28: NOT react-router's useNavigate. This page is also mounted
   INSIDE a MultiTablePage lobby tab (the in-table "+"), and there a
   /tournaments/:id destination must render in the tab rather than change the
   route - a route change hides the container and takes the action bar with it.
   Outside that tab this IS useNavigate, unchanged. See InTabLobbyContext.tsx. */
import { useAppNavigate } from '../context/InTabLobbyContext';
import { supabase, getAuthUser } from '../lib/supabase';
import { watchGameWaitlistCounts } from '../lib/gameWaitlistWatch';
import { sizedStorageUrl } from '../utils/avatarGenerator';
import { masterBus } from '../core/MasterBus';
import { watchBbjPool } from '../lib/bbjPoolFeed';
import { watchBbjMini, type BbjMiniSnapshot } from '../lib/bbjMiniFeed';
import { watchBbjHits } from '../lib/bbjHitFeed';
import { useMasterBusChannel } from '../hooks/useMasterBusChannel';
import { useCoalescedRefresh } from '../hooks/useCoalescedRefresh';
import haptic from '../services/HapticService';
import GameCreationActions, {
  type GameCreationTarget,
} from '../components/club/GameCreationActions';
import ClubLaunchProgress, {
  ClubLaunchCompletionLatch,
  type ClubLaunchTask,
  useClubLaunchSkips,
} from '../components/club/ClubLaunchProgress';
import ClubOpeningWizard from '../components/club/ClubOpeningWizard';
import ClubWelcomePackage from '../components/club/ClubWelcomePackage';
import { clubOpeningSetupService } from '../services/ClubOpeningSetupService';
import {
  clubWelcomePackageService,
  type ClubWelcomePackageState,
} from '../services/ClubWelcomePackageService';
import {
  hasNewClubOpeningChecklist,
  hasOwnClubPicture,
  mayHaveNewClubOpeningChecklist,
  resolveClubLaunchTasks,
  resolveClubUnionScope,
} from '../utils/clubOpeningEligibility';
/* LOBBY V2 (Dan 2026-08-22): the large card grid (DynamicGameCard) is replaced
   by the dense line-based LobbyTable + the CasinoPlaque game lobby panel.
   Selecting a row NEVER joins or spends; every commit action goes through the
   panel, which reuses the existing flows (navigate-to-table seat+buy-in,
   WaitlistService, TournamentService, spinQuickJoin). */
import LobbyTable, {
  type LobbyCategory,
  type LobbyRowContext,
} from '../components/lobby/LobbyTable';
import GameLobbyPanel from '../components/lobby/GameLobbyPanel';
import { CreatePrivateMatchModal } from '../components/lobby/CreatePrivateMatchModal';
import {
  PrivateMatchTopBar,
  type ActivePrivateMatchRow,
} from '../components/lobby/PrivateMatchTopBar';
import {
  closePrivateSeatFirstMatch,
  extractOfferedPrivateTemplates,
  readPrivateSeatFirstLobbyState,
  type PrivateLobbyVisibilityState,
  type PrivateMatchFormat,
} from '../lib/privateSeatFirstMatch';
import { privateGameInviteUrl, privateGameRefusalText } from '../lib/privateGameInvite';
import { gameInviteText, shareLink } from '../lib/share';
import {
  cashEntry,
  cashStyleKeyOf,
  isCensusTable,
  isClusterFront,
  isHiddenClusterMember,
  tournamentEntry,
  classifyTournament,
  isSeatFirstTournament,
  type LobbyEntry,
  type LobbyTableRow,
  type LobbyTournamentRow,
  withClubLabel,
  withClusterFigures,
} from '../components/lobby/lobbyEntries';
import {
  isLightningMode,
  lightningClusterIdsOf,
  lightningJoinRoute,
  lightningRoute,
  withLightningState,
  type LightningLobbyState,
} from '../lightning/lightningLobby';
import { useLightningLobbyStates } from '../lightning/lightningLobbyFeed';
import {
  TOURNAMENT_ARENA_EMBED,
  tournamentService,
  tournamentUnregisterSuccessText,
} from '../services/TournamentService';
import { withDiamondSpinCeilings } from '../services/diamondSpinCeilings';
import { tableService } from '../services/TableService';
import { getClubLevelInfoFromMembers, ClubLevelInfo } from '../utils/clubLevels';
import { useToast } from '../components/common/Toast';
import { joinCashGame, joinGameRefusalText, waitlistedText } from '../services/cashGameLobby';
import { checkWaitlistChipBalance } from '../lib/waitlistUx';
import { applyClubScope, inClubScope, type ClubScope } from '../utils/clubScope';
import {
  reconcileTournamentLobbyRead,
  readTournamentLobbyWindow,
  type TournamentLobbyChange,
} from '../utils/tournamentLobbyRead';
import { waitlistService } from '../services/WaitlistService';
import ConfirmModal from '../components/common/ConfirmModal';
import { retryFetch } from '../utils/retryFetch';
import StickyLobbyFilters from '../components/lobby/StickyLobbyFilters';
import { useNotedPlayersLobbyFilter } from '../components/lobby/useNotedPlayersLobbyFilter';
import { useTaggedPlayersLobbyMarks } from '../components/lobby/useTaggedPlayersLobbyMarks';
import type { NoteFilterValue } from '../hooks/useNoteFilter';
import './ClubHomePage.css';
import '../components/lobby/ClubLobbyCommandTop.css';
import './ClubHomeMobilePremium.css';
import '../components/lobby/LobbyStreamlinedChrome.css';
import { isFixedLimitVariant } from '../lib/bettingStructure';

import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { resolveClubUUID, resolveClubUUIDSync } from '../utils/clubIdResolver';
import { resolveClubLookupFilter } from '../utils/strictClubIdResolver';
import { useIsMounted } from '../hooks/useIsMounted';
import GlobalUXIndicators from '../components/common/GlobalUXIndicators';
import BBJInfoModal from '../components/bbj/BBJInfoModal';
import { readLocalSession } from '../lib/authUtils';
import { reportError } from '../utils/errorReporter';
import { DIAMOND_ARENA_CLUB_ID, SHARK_CLUB_ID, QUERY_LIMITS } from '../lib/constants';
import {
  isRecordedSatelliteTournament,
  matchesAllTabTournamentStatus,
  matchesVariant,
} from '../utils/tournamentFilters';
import { isWithinLobbyWindow, lobbyQueryHorizonIso } from '../utils/tournamentScheduleWindow';
import { isCurrentMttScheduleEvent } from '../utils/tournamentScheduleVisibility';
import { useSharedSecondTick } from '../components/lobby/useSharedSecondTick';
import {
  loadViewPrefs,
  saveViewPrefs,
  fetchRemoteViewPrefs,
  pushRemoteViewPrefs,
  hasUnsyncedViewPrefs,
  sortForTab,
  EMPTY_VIEW_PREFS,
  type LobbyViewPrefs,
  type LobbyTabKey,
} from '../components/lobby/lobbyViewPrefs';
import { LobbyPlayerWalletRow } from '../components/lobby/LobbyPlayerWalletRow';
import { LobbyClubMessageRow } from '../components/lobby/LobbyClubMessageRow';
import { useClubMessageStore } from '../stores/useClubMessageStore';
import { useUserStore } from '../stores/useUserStore';
import ClubLobbyCommandTop from '../components/lobby/ClubLobbyCommandTop';
import MaintenanceBreakBanner from '../components/common/MaintenanceBreakBanner';
import HouseAdRotator from '../components/ads/HouseAdRotator';
import { ClubBBJShell } from '../components/wallet/ClubWalletArtwork';
import { ClubIdentityCard } from '../components/club-buttons';
import { ShareInviteSheet } from '../components/club/ShareInviteSheet';
import { COUNT_UNKNOWN, type CountFigure } from '../lib/countFigure';
import DiamondBustPrompt from '../components/games/DiamondBustPrompt';
import { playerDisplayName } from '../utils/playerDisplayName';
import { titleCase } from '../utils/titleCase';
import ClubEntryMessage from '../components/club/ClubEntryMessage';
import AdvancedFilters, {
  loadFilters,
  saveFilters,
  persistFilters,
  pushRemoteFilters,
  fetchRemoteFilters,
  hasUnsyncedFilters,
  type FilterStore,
} from '../components/lobby/AdvancedFilters';
import {
  FILTER_SPECS,
  emptyFilterValue,
  rowPassesFilter,
  isFilterActive,
  type FilterGameType,
} from '../components/lobby/advancedFilterSpec';
import { cashBoardComparator } from '../components/lobby/cashBoardOrder';
import { cashBoardVisible, cashVariantVisible } from '../components/lobby/cashBoardVisibility';
import { pickQuickSeatTable } from '../components/lobby/quickSeatPicker';
import { orderForHeading } from '../components/lobby/lobbySortBridge';
import { IconShareLink } from '../components/icons/LobbyIcons';
import { CLUB_HOME_CACHE_PREFIX } from '../utils/clearUserCaches';
import { useTournamentRegistration } from '../hooks/useTournamentRegistration';
import { useTournamentStartHold } from '../hooks/useTournamentStartHold';
import MidwayMttServerUpdateModal from '../components/tournament/MidwayMttServerUpdateModal';
import { preloadRoute } from '../utils/ChunkPreloader';
import { prepareTableForEntry, warmTable } from '../services/tableWarmup';
import { gameManagementService } from '../services/GameManagementService';
import { isRetiredClubBanner } from '../utils/clubBannerDisplay';
import { usePageTitle } from '../hooks/usePageTitle';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import {
  ACADEMY_FIRST_TWENTY_CHANGED_EVENT,
  ACADEMY_FIRST_TWENTY_UPDATED_EVENT,
  ACADEMY_GRADUATION_HANDOFF_KEY,
  hasActiveAcademyGraduationHandoff,
} from '../lib/academyGraduationHandoff';

const LazyAcademyFirstTwentyLobbyBanner = lazyWithRetry(() =>
  import('../components/academy/AcademyFirstTwentyGuide').then((m) => ({
    default: m.AcademyFirstTwentyLobbyBanner,
  }))
);

// Shark Club fallback logo — used when DB logo_url is null
/* Dan 2026-08-20: "replace the old logo image with the new one". v25 was a
   wide CARD graphic being cropped into a square avatar slot, so most of the
   art was thrown away by object-fit. shark-club-logo.jpg is the square
   emblem and fills the box as intended.
   Dan 2026-10-16: the Shark Club logo is now his new emblem,
   shark-club-logo-v2.png, which clubs.logo_url and the club's social page
   also carry. */
const SHARK_CLUB_FALLBACK_LOGO = `${MEDIA_BASE}images/kings-club-logo.png`;

/* The Omaha tab's variant order (Dan 2026-08-25: PLO, PLO5, PLO6, then hi-lo,
   unrecognised games last) now comes from the one canonical table in
   components/lobby/variantRank.ts, through cashBoardComparator. */

// SWR cache helpers for instant club data display.
//
// PERF PASS 2026-08-22 (handoff item 7): moved from sessionStorage to
// localStorage. sessionStorage dies with the tab, so the one load that
// matters most — a returning player cold-opening their club — always sat
// on the skeleton while the heaviest screen in the app fetched from zero.
// localStorage gives that visit the same instant paint the in-session
// revisits already had; loadClubData still revalidates immediately after.
// Only public club metadata and the table list are cached — never wallet,
// role, or member data. Entries carry their own timestamp because the
// staleCacheReaper only sweeps sessionStorage: reads ignore anything older
// than the TTL, and a quota failure drops every club-home entry and retries
// once, so the cache can never wedge itself full.
/* v3 (2026-08-26): the cached payload is the whole club object, and the club
   object carries member_count. Every entry written before the member-count fix
   holds an RLS-FILTERED count - 0 for someone who had not joined the club, 593
   for a union admin who should have seen 1,172 - and the TTL below is SEVEN
   DAYS, so those wrong numbers would have kept painting on mount for a week
   after the fix shipped.

   It self-corrects once the RPC answers, which is not good enough: if that
   request drops mid-flight the guard at the await site sees `data == null`,
   declines to overwrite, and the stale wrong number stays on screen for the
   whole visit. A fix that needs the network to succeed in order to stop showing
   a wrong number is not a fix.

   Bumping the version changes the key, so every pre-fix entry becomes
   unreachable exactly once, for every user, with no migration pass and no
   cleanup code. The v2 entries expire on their own TTL and are never read.

   The unversioned sessionStorage read below is deliberately left alone: it
   serves the v2 transition from 2026-08-22, it is tab-scoped rather than
   persistent, and it dies when the tab closes. */
/* v4 (2026-09-09, must-move audit): a cached table list written before the
   chain selected the cluster identity columns (2026-09-05) paints one row per
   FEEDER table for the ~300 ms until the chain answers - the exact leak R10
   forbids. The key change orphans those entries once, for everyone. */
export const CLUB_HOME_CACHE_VER = 'v4';
const CLUB_HOME_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function getClubHomeCache(clubId: string) {
  try {
    const raw =
      localStorage.getItem(`${CLUB_HOME_CACHE_PREFIX}${CLUB_HOME_CACHE_VER}_${clubId}`) ??
      // Pre-v2 entries (unwrapped, sessionStorage) still hydrate one last
      // time during the transition; the next write lands in localStorage.
      sessionStorage.getItem(`${CLUB_HOME_CACHE_PREFIX}${clubId}`);
    // (Both reads are inside this function's try - Safari private mode and a
    //  sandboxed frame both THROW on storage access rather than returning
    //  null, and an uncaught throw here aborts the whole club load.)
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && 'at' in parsed && 'data' in parsed) {
      if (Date.now() - parsed.at > CLUB_HOME_CACHE_TTL_MS) return null;
      return parsed.data;
    }
    return parsed;
  } catch {
    return null;
  }
}
function setClubHomeCache(clubId: string, data: { club: any; tables: any[] }) {
  const key = `${CLUB_HOME_CACHE_PREFIX}${CLUB_HOME_CACHE_VER}_${clubId}`;
  const value = JSON.stringify({ at: Date.now(), data });
  try {
    localStorage.setItem(key, value);
  } catch {
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith(CLUB_HOME_CACHE_PREFIX)) localStorage.removeItem(k);
      }
      localStorage.setItem(key, value);
    } catch {
      /* storage unavailable — instant paint is best-effort */
    }
  }
}

// Types
interface ClubData {
  settings?: Record<string, unknown> | null;
  id: string;
  club_id: number;
  name: string;
  slug?: string;
  description: string;
  tagline?: string | null;
  /* Dan 2026-09-01: the owner's custom / day's message, printed at the top of
     the lobby rail. Its own column so `tagline` stays the permanent identity
     line the opening checklist and the invite page depend on. */
  lobby_message?: string | null;
  avatar_url: string;
  logo_url?: string;
  banner_url?: string | null;
  member_count: number;
  online_count: number;
  owner_id: string;
  level: number;
  hierarchy_units_rounded_up: number;
  player_threshold_current: number;
  player_threshold_next: number;
  hierarchy_threshold_current: number;
  hierarchy_threshold_next: number;
  created_at: string;
  is_union: boolean;
  union_id?: string | null;
  opening_checklist_started_at?: string | null;
  chip_treasury?: number | null;
  spins_enabled?: boolean | null;
}

interface TableData {
  tournament_id?: string | null;
  id: string;
  club_id?: string | null;
  union_id?: string | null;
  is_private?: boolean | null;
  name: string;
  game_variant: string;
  stakes: string;
  current_players: number;
  max_players: number;
  status: string;
  small_blind: number;
  big_blind: number;
  min_buy_in: number;
  max_buy_in: number;
  settings?: string;
  /** The must-move game's template (classic / action / madness), from get_club_home. */
  cluster_template?: string | null;
  cluster_rules_profile?: string | null;
  /** The must-move game this table belongs to (Operation Table Stakes), or null. */
  cluster_id?: string | null;
  cluster_must_move?: boolean | null;
  cluster_state?: string | null;
  /** `cash_games.enabled`, embedded by the chain read; a disabled game is Closed on the board. */
  cluster_enabled?: boolean | null;
  /** LIGHTNING PHASE 6: `cash_games.cluster_mode`, embedded by the chain read. */
  cluster_mode?: string | null;
  /** LIGHTNING PHASE 6: the pool state, stamped only on a Lightning Cluster's rows. */
  cluster_lightning?: LightningLobbyState | null;
  role?: 'main' | 'feeder' | null;
  main_index?: number | null;
  lifecycle?: string | null;
  cluster_players?: number | null;
  cluster_tables?: number | null;
}

interface TournamentData {
  format_contract?: unknown;
  id: string;
  name: string;
  game_type: string;
  buy_in_amount: number;
  buy_in_fee: number;
  guaranteed_prize: number | null;
  start_time: string;
  status: string;
  current_players: number;
  max_players: number | null;
  tournament_type?: string | null;
  satellite_target_id?: string | null;
  starting_chips: number;
  /**
   * Dan 2026-08-19: late-registration state is derived from these, not from a
   * status string. No tournament has ever carried a 'LATE_REG' status, so the
   * Late Reg filter matched nothing at all until this was wired up.
   */
  late_reg_mins?: number | null;
  late_reg_levels?: number | null;
  rebuy_levels?: number | null;
  prize_pool_finalized?: boolean | null;
  started_at?: string | null;
  current_level?: number | null;
  variant?: string | null;
  /**
   * Dan 2026-08-24: the MTT title's late-reg countdown needs the level
   * window's real end, which only the blind structure can give.
   */
  blind_structure?: string | null;
  level_started_at?: string | null;
}

/**
 * ── GAME ACTION BAR (Dan 2026-08-20) ─────────────────────────────────────────
 *
 * The lobby used to filter through THREE stacked rows: a main tab
 * (ALL / CASH GAMES / TOURNAMENTS), then a variant row whose contents changed
 * depending on the tab, then a status row. Finding Omaha took two taps through
 * a control that rearranged itself between them, and the two rows appeared and
 * vanished as the tab changed, so the grid jumped up and down the page.
 *
 * One bar now lists every game type the platform runs, flat. Status is a
 * refinement of a chosen type, so that row appears only once a type is picked,
 * and ordering moved to an explicit sort control instead of being implied by
 * whichever tab happened to be selected.
 */
type SortKey = 'recommended' | 'stakes_high' | 'stakes_low' | 'players' | 'starting_soon';
type TournVariant = 'ALL' | 'MTT' | 'Spin-It' | 'SN';
/* The CashSubFilter / TournamentSubFilter types went with the state they
   described (see the note further down). Status is one mechanism now:
   GameFilterValue.statuses, defined per game type in advancedFilterSpec. */

/** ALL shows the ten soonest MTTs a player can still enter. Cash is uncapped
    (Dan 2026-08-25: "the cap is 10 for MTT only"). */
const ALL_TAB_MTT_CAP = 10;

/**
 * THE ONE LIST OF STATUSES THIS LOBBY SHOWS (2026-08-28 audit).
 *
 * The fetch and the realtime admission test are two halves of the same rule
 * and they had drifted: the fetch admitted LATE_REG and STARTING_SOON, the
 * realtime `belongsInTournamentList` re-typed a shorter `['REGISTERING',
 * 'RUNNING']` beside a comment saying it must mirror the fetch. So a
 * tournament that arrived in the page under either of the two extra statuses
 * would be DELETED from the board by its own next UPDATE — the row vanishes
 * while the player is looking at it, and only a reload brings it back. That
 * is exactly the shape of "every single one disappears from the spins lobby",
 * so it is fixed whether or not a writer sets those statuses today.
 *
 * One array, both consumers. Adding a status here can no longer half-land.
 */
const LOBBY_TOURNAMENT_STATUSES = ['REGISTERING', 'RUNNING', 'LATE_REG', 'STARTING_SOON', 'BAGGED'];

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  A NARROWER ROW MAY NEVER ERASE A WIDER ONE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Dan 2026-08-25, with a screen recording: "whatever is causing the MTT cards
 * to MOVE AND CHANGE needs to stop, I don't want them moving and adjusting
 * once they are set."
 *
 * THE BUG, root-caused rather than papered over. `get_club_home` is the
 * one-round-trip fast path that paints the lobby five round trips early, and
 * it deliberately selects FEWER columns than the authoritative chain. Verified
 * against production (`pg_get_functiondef`), its tournament rows carry no
 *
 *     blind_structure, level_started_at, spin_multiplier, is_bounty, prize_pool
 *
 * Those five are exactly what an MTT card renders: the blinds sub-line under
 * Current Level, the Blind Levels chip, the Format chip (Turbo / Deepstack,
 * derived from level duration), the late-registration countdown, and the Spin
 * and bounty badges.
 *
 * `lobbyPainted` was believed to make the fast path harmless - the comment at
 * its declaration still says it "guarantees the fast path can only ever paint
 * BEFORE the authoritative data, never over it". That is true within ONE load.
 * It is a local of that invocation, so every RELOAD - the 90s timer, a
 * visibilitychange, TOURNAMENT_UPDATED, WAITLIST_PROMOTED - starts a fresh one
 * at false while full-fidelity rows are already on screen. The fast path then
 * wins its race against the new chain and REPLACES them with the narrow rows.
 *
 * On screen: every card loses its blinds line, its Blind Levels chip and its
 * Format chip, the late-reg countdown collapses to 0:00, the card shrinks by
 * roughly 40px, and everything below it jumps up. ~200-400ms later the chain
 * lands and it all grows back. That is the whole of the reported glitch, and it
 * repeats on every reload for as long as the lobby is open.
 *
 * THE FIX. Merge by id and never delete a key. A fast row may only ADD fields
 * or update ones it actually carries; a field it does not carry keeps the value
 * already on screen. `undefined` is treated as absent, so a column the RPC
 * omits cannot blank a column the chain fetched.
 *
 * Why merge rather than just skipping the fast path on a warm reload (which is
 * also done, at the call site): merging is the property that must hold. Any
 * future partial source - a slimmer RPC, a realtime patch, a cached snapshot -
 * gets the same protection without having to remember this incident.
 *
 * Ordering follows the fast rows, because that is the freshly sorted answer;
 * rows only the previous list knew about are kept and appended rather than
 * vanishing, so a row the RPC's own limit clipped does not blink out.
 */
/**
 * Where the member count behind a club level came from on one load.
 *   'live'         this club's own realtime count
 *   'union-total'  a union's summed count across its clubs
 *   'row'          the club row, by design (a club inside a union)
 *   'fallback'     a live read failed or came back empty, so the number is
 *                  whatever was left over from the club row
 */
export type ClubMemberCountSource = 'live' | 'union-total' | 'row' | 'fallback';

/**
 * A level-up is celebrated only when two loads measured the same thing. A
 * union's total falls back to the club's own, much smaller, count when its
 * scope or sum read fails; the next good load then "jumps" several levels on a
 * number that never changed. Any transition that touches a fallback, or that
 * crosses from one kind of count to another, is not a level-up.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function shouldCelebrateClubLevelUp(
  previous: { level: number; source: ClubMemberCountSource | null } | null,
  next: { level: number; source: ClubMemberCountSource }
): boolean {
  if (!previous || previous.level <= 0 || next.level <= previous.level) return false;
  if (!previous.source || previous.source === 'fallback' || next.source === 'fallback') {
    return false;
  }
  return previous.source === next.source;
}

export function mergeFastRows<T extends { id?: string | number }>(
  previous: readonly T[],
  incoming: readonly T[]
): T[] {
  if (!Array.isArray(incoming) || incoming.length === 0) return previous as T[];
  if (!Array.isArray(previous) || previous.length === 0) return incoming as T[];

  const before = new Map<string, T>();
  for (const row of previous) {
    if (row && row.id != null) before.set(String(row.id), row);
  }

  const seen = new Set<string>();
  const merged = incoming.map((row) => {
    if (!row || row.id == null) return row;
    const key = String(row.id);
    seen.add(key);
    const old = before.get(key);
    if (!old) return row;

    // Overlay only the keys this row actually carries. `undefined` means the
    // source never selected the column - not that the value became empty.
    const next: Record<string, unknown> = { ...(old as Record<string, unknown>) };
    for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
      if (v !== undefined) next[k] = v;
    }
    return next as T;
  });

  // A row the incoming answer did not mention is not proof it is gone - the
  // fast path applies its own limit. Keep it rather than blinking it out; the
  // authoritative chain, and the DELETE branch of the realtime handler, are
  // what remove a row.
  for (const row of previous) {
    if (row && row.id != null && !seen.has(String(row.id))) merged.push(row);
  }
  return merged;
}

// GameType, GAME_TYPE_TABS, CASH_TYPES and TOURNAMENT_TYPES live in
// src/components/lobby/gameTypeTabs.ts, the one place a tab label is written
// (incident 838c2142): the production browser specs read the same list.

/**
 * THE CREATE BUTTON BELONGS TO THE TAB YOU ARE LOOKING AT (Dan 2026-09-02).
 *
 * "THE ADD TABLE BUTTONS SHOULD NEVER DISPLAY ON THE ALL FIELD AND THERE
 * SHOULD ONLY BE ONE BUTTON, AND THEY SHOULD BE INDEPENDENT TO THE FIELD. MTT
 * RECEIVES THE + EVENT BUTTON. NLH RECEIVES THE + ADD TABLE BUTTON, PLO
 * RECEIVES THE + ADD TABLE BUTTON, SPINS RECEIVES THE + SPINS BUTTON AND HEADS
 * UP RECEIVES THE + SIT N GO BUTTON."
 *
 * LIMIT is the one tab Dan did not name. It is a cash board - it lists the
 * same `tables` rows NLH and PLO do, and `table-management?create=table` is
 * the screen that builds them - so Add Table is the only creation it could
 * mean, and giving it nothing would be the one tab with a missing control.
 * Named explicitly rather than caught by a default so that a game type added
 * later shows NO button until somebody decides which one it earns, instead of
 * silently inheriting a cash table.
 */
const CREATE_TARGET_FOR_TAB: Record<GameType, GameCreationTarget | null> = {
  ALL: null,
  MTT: 'event',
  SATELLITE: null,
  HOLDEM: 'table',
  OMAHA: 'table',
  LIMIT: 'table',
  SPIN: 'spin',
  SNG: 'sng',
  /* MIXED is in the GameType union but has no tab in GAME_TYPE_TABS, so this
     entry is unreachable today. It is written as null rather than 'table'
     because if a Mixed board is ever surfaced, no button is the honest
     starting point - somebody chooses what it creates, deliberately. */
  MIXED: null,
};

/**
 * The cash variant each cash tab creates, as a CreateTablePage game type id.
 * Table Management accepts it as `?create=table&game=<id>` and opens that
 * variant's config form, which keeps a Back To Game Types control for the
 * tab's other variants (PLO5, Short Deck, FLO8 and so on). Each id sorts back
 * into its own tab through cashKind(), so the table an operator builds from
 * the NLH tab lands on the NLH tab.
 */
const CREATE_TABLE_GAME_FOR_TAB: Partial<Record<GameType, string>> = {
  HOLDEM: 'nlh',
  OMAHA: 'plo4',
  LIMIT: 'flh',
};

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: 'recommended', label: 'Recommended' },
  { key: 'stakes_high', label: 'Stakes: High To Low' },
  { key: 'stakes_low', label: 'Stakes: Low To High' },
  { key: 'players', label: 'Most Players' },
  { key: 'starting_soon', label: 'Starting Time' },
];

/** Which tournament tab a GameType maps onto, for the shared variant matcher. */
const TOURN_VARIANT_FOR: Partial<Record<GameType, TournVariant>> = {
  MTT: 'MTT',
  SNG: 'SN',
  SPIN: 'Spin-It',
};

/** Classify a cash table into the bar's three cash types. */
function cashKind(t: { game_variant?: string }): 'HOLDEM' | 'OMAHA' | 'LIMIT' | 'MIXED' {
  const v = (t.game_variant || '').toLowerCase();
  // 'short' is Short Deck, which is a Hold'em variant — it belongs with NLH,
  // not in the Mixed bucket where an unlisted string falls.
  //
  // 2026-08-23: ask BettingStructure FIRST. The substring tests below catch
  // `flh` and anything spelled `limit_*`, but not `flo8` — that string contains
  // no "flh", no "limit", and no "plo" either, so Fixed Limit Omaha fell all
  // the way through to MIXED and would have been missing from the very tab it
  // belongs in. The substring tests stay underneath as the fallback for legacy
  // `limit_holdem` / `limit_omaha` rows, which are not in the variant union and
  // so are invisible to bettingStructureFor().
  if (isFixedLimitVariant(v)) return 'LIMIT';
  if (v.includes('flh') || (v.includes('limit') && !v.includes('no') && !v.includes('pot')))
    return 'LIMIT';
  /* Pineapple is Hold'em. The platform's own type says so - club.types.ts
     declares `'pineapple' // Pineapple Hold'em` - it deals a community board
     and bets like Hold'em, and it differs only by dealing three hole cards
     and discarding one. Without this it fell through to MIXED, which is the
     unrecognised-variant bucket: production is running five pineapple tables
     that appeared on NO tab in the app, because ALL dropped the MIXED bucket
     and there is no Mixed tab to drop to. Short Deck sits here for exactly
     the same reason. */
  if (
    v.includes('nlh') ||
    v.includes('holdem') ||
    v.includes("hold'em") ||
    v.includes('short') ||
    v.includes('pineapple')
  )
    return 'HOLDEM';
  if (v.includes('plo') || v.includes('omaha')) return 'OMAHA';
  return 'MIXED';
}

/* `cashRank` used to sit here - a comparator for a Hold'em/Omaha/Limit/Mixed
   ordering that nothing has called since the ALL view was rebuilt around
   per-section lists. */
// Tournaments open for registration (or not past late-reg) come first, soonest first.
function tournamentOpenFirst(
  a: { status?: string; start_time: string },
  b: { status?: string; start_time: string }
): number {
  const rank = (s?: string) => {
    const u = (s || '').toUpperCase();
    if (
      ['REGISTERING', 'OPEN', 'PENDING', 'ANNOUNCED', 'LATE_REG', 'LATE_REGISTRATION'].includes(u)
    )
      return 0;
    // A multi-day event between days sorts with the events under way.
    if (u === 'RUNNING' || u === 'IN_PROGRESS' || u === 'BAGGED') return 1;
    return 2;
  };
  const r = rank(a.status) - rank(b.status);
  if (r !== 0) return r;
  return new Date(a.start_time).getTime() - new Date(b.start_time).getTime();
}

/**
 * Dan 2026-08-19: `clubIdOverride` lets the club lobby render OUTSIDE its own
 * route — specifically inside a Club Arena lobby tab after a player leaves a
 * table. Without it this page could only read clubId from useParams, so the
 * in-tab lobby fell back to the pre-lobby landing page instead of the actual
 * club lobby the player came from.
 */
import PageErrorBoundary from '../components/common/PageErrorBoundary';
import ArenaAccessBoundary from '../components/arena/ArenaAccessBoundary';
import { useArenaAccess } from '../components/arena/arenaAccess';
import { useDiamondFreerollCountdown } from '../hooks/useNextDiamondFreeroll';

/**
 * Dan 2026-10-04: `initialGameType` opens the embedded lobby ON a named list.
 * The Quick Join sheet's Browse Full Lobby passes it from a tournament table,
 * where the lobby a player means is the club's tournaments, not its cash board.
 * It is a landing, not a preference: nothing is saved, and the first tab the
 * player taps takes over exactly as it does on any other visit.
 *
 * It is also ONE-SHOT. It is read when this page mounts and belongs to that
 * mount only; `onInitialGameTypeConsumed` tells the tab strip the landing has
 * been applied, so the strip can drop the request and the NEXT mount of this
 * page (Back out of a tournament, a cash table's "+") opens on the player's
 * own tab instead of being sent to tournaments again.
 */
type EmbeddedLobbyList = 'MTT' | 'SNG';
interface ClubHomePageProps {
  clubIdOverride?: string;
  initialGameType?: EmbeddedLobbyList;
  onInitialGameTypeConsumed?: () => void;
}

const UNION_LOOKUP_TTL_MS = 10_000;
type UnionLookupResult = { data: { union_id?: string | null } | null; error: unknown };
const inFlightUnionLookups = new Map<string, Promise<UnionLookupResult>>();
const recentUnionLookups = new Map<string, { unionId: string | null; expiresAt: number }>();

export default function ClubHomePage({
  clubIdOverride,
  initialGameType,
  onInitialGameTypeConsumed,
}: ClubHomePageProps = {}) {
  // Routed entry is checked by ClubMemberGuard. Embedded table lobbies need
  // the same boundary because they do not mount that route guard.
  return (
    <PageErrorBoundary pageName="ClubHomePage">
      {clubIdOverride ? (
        <ArenaAccessBoundary clubKey={clubIdOverride} cashLobby>
          <ClubHomePageContent
            clubIdOverride={clubIdOverride}
            initialGameType={initialGameType}
            onInitialGameTypeConsumed={onInitialGameTypeConsumed}
          />
        </ArenaAccessBoundary>
      ) : (
        <ClubHomePageContent />
      )}
    </PageErrorBoundary>
  );
}

function ClubHomePageContent({
  clubIdOverride,
  initialGameType,
  onInitialGameTypeConsumed,
}: ClubHomePageProps = {}) {
  const mttStartHold = useTournamentStartHold();
  const [showMttUpdateModal, setShowMttUpdateModal] = useState(false);
  const { register: registerMtt, isRegistering: isRegisteringMtt } = useTournamentRegistration(
    useCallback(() => setShowMttUpdateModal(true), [])
  );
  const autoShownMttHoldRef = useRef(false);

  const { clubId: routeClubId } = useParams<{ clubId: string }>();
  const clubId = clubIdOverride || routeClubId;
  /* The server-verified arena entitlement, published by ArenaAccessBoundary.
     Diamond Arena is one open club: membership is a platform entitlement with
     no `club_members` row and no chip ledger, so the two membership checks in
     loadClubData below would evict every Diamond player, and the chip club's
     Bad Beat Jackpot has no Diamond counterpart to show. Null on every chip
     route, which leaves those paths exactly as they were. */
  const arenaAccess = useArenaAccess();
  const isAutomaticArena = arenaAccess?.automaticMembership === true;
  const automaticMembershipRef = useRef(isAutomaticArena);
  automaticMembershipRef.current = isAutomaticArena;
  /* Dan 2026-09-11: "HAVE IT SAY JUST 'ACTIVE' AND THE NUMBER UNDER IT. AND
     THE FREE ROLL STARTS CLOCK." The arena has no membership to count and no
     level to climb, so its identity rail carries those two figures instead.
     The countdown reads nothing at all on a chip club: `null` is the "already
     know the time" seam, so the hook issues no query there. */
  const arenaFreeroll = useDiamondFreerollCountdown(isAutomaticArena ? undefined : null);

  /* THE ARENA HAS TO BE ASKED SEPARATELY (2026-09-20).
     get_club_home returns early for a diamonds arena with
     {found, access_only, arena_context} and carries no `players_playing` at
     all, so the lobby's only writer of that figure never ran here and the rail
     printed a confident 0 for ever. get_club_players_playing counts DISTINCT
     live seats at the tables this lobby can see - no club_members join, so an
     entitlement arena is not invisible to it - and it is the same RPC the
     realtime refresh below already uses, so this is the missing FIRST read
     rather than a new mechanism. A read that fails says COUNT_UNKNOWN; it
     never falls back to zero. */
  useEffect(() => {
    if (!isAutomaticArena) return;
    let alive = true;
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('get_club_players_playing', {
          p_club_key: DIAMOND_ARENA_CLUB_ID,
        });
        if (!alive) return;
        if (error) {
          reportError(error, 'ClubHomePage.arena_players_playing_failed');
          setPlayersPlaying(COUNT_UNKNOWN);
          return;
        }
        const next = Number(data);
        setPlayersPlaying(Number.isFinite(next) ? next : COUNT_UNKNOWN);
      } catch (err) {
        if (!alive) return;
        reportError(err, 'ClubHomePage.arena_players_playing_threw');
        setPlayersPlaying(COUNT_UNKNOWN);
      }
    })();
    return () => {
      alive = false;
    };
  }, [isAutomaticArena]);
  /* Undefined for every chip club, so their cards are untouched. */
  /* A FROZEN DOOR SAYS WHEN IT OPENS (Dan 2026-11-07): every cash and
     Lightning Join on the board shows "Opens In 0:47" while the database
     refuses new entries; seated players keep Return To Game. */
  const entryFreeze = useEntryFreeze();
  const arenaSeatsClosedLabel =
    (isAutomaticArena && arenaAccess?.cashGamesEnabled !== true ? 'Not Open Yet' : undefined) ??
    entryFreeze.label;
  /* Diamond Phase 8: the arena's tournaments have their own switch, read from
     the same server entitlement, and the same label while it is off. */
  const arenaRegistrationClosedLabel =
    isAutomaticArena && arenaAccess?.tournamentsEnabled !== true ? 'Not Open Yet' : undefined;
  /* A failed read of the opening setup state is retried once immediately (see
     the effect below) and, if that also fails, once more on the page's next
     natural refresh. No timer and no loop: the flag is consumed when used. */
  const openingSetupReadFailedRef = useRef(false);
  const [openingSetupReadRevision, setOpeningSetupReadRevision] = useState(0);
  const refreshStandaloneWaitlistRef = useRef<(() => void) | null>(null);
  useVisibilityRefresh(() => {
    refreshStandaloneWaitlistRef.current?.();
    if (openingSetupReadFailedRef.current) {
      openingSetupReadFailedRef.current = false;
      setOpeningSetupReadRevision((revision) => revision + 1);
    }
    return loadClubData();
  });
  const navigate = useAppNavigate();
  const isMountedRef = useIsMounted();
  /**
   * ─── NOT A MEMBER, WITHOUT LEAVING THE TABLE (Dan 2026-08-28 round 2) ─────
   *
   * `/invite/:clubId` is a route outside /table/:tableId, so navigating to it
   * from the in-tab lobby collapses MultiTablePage — action bar, tab strip,
   * Take Seat button, all of it — while the player's other tables keep
   * dealing. That is the exact failure this whole body of work exists to stop,
   * and it fires from a LOAD EFFECT rather than a click, so the player cannot
   * even connect it to something they did.
   *
   * Embedded, the honest answer is to say so IN THE TAB and leave the felt
   * alone; the player can then decide to go and join. On its own route the
   * redirect is unchanged.
   */
  const [notAMember, setNotAMember] = useState(false);
  const bounceToInvite = useCallback(
    (playerRequestedExit = false) => {
      if (clubIdOverride && !playerRequestedExit) {
        setNotAMember(true);
        return;
      }
      navigate(`/invite/${clubId}`);
    },
    [clubIdOverride, clubId, navigate]
  );
  /* THE LATEST loadClubData, ALWAYS.
     `loadClubData` is redefined every render and closes over that render's
     clubId. The bus effect below and the realtime member handler both have []
     deps, so they froze render 0's copy: after /clubs/a -> /clubs/b (React
     Router reuses this component), a CLUB_JOINED event, a club_members
     realtime tick or the 90-second fallback would refetch club A and paint it
     over club B. Kept current by an effect - never assigned during render,
     which would be a side effect in the render body. */
  const loadClubDataRef = useRef<(getIsMounted?: () => boolean) => void>(() => {});
  /** Bumped by every club load and on unmount; a late response compares. */
  const loadTokenRef = useRef(0);
  /** The resolved UUID, for comparing bus payloads that name the club by it. */
  const resolvedClubIdRef = useRef<string | null>(null);

  // Refs to avoid stale closures in realtime subscriptions
  const clubIdRef = useRef(clubId);

  /**
   * ALWAYS-ON (Dan, 2026-08-24): seed from the device cache DURING the first
   * render, not in an effect afterwards.
   *
   * The SWR restore further down does exactly this - reads getClubHomeCache and
   * calls setClub/setTables/setLoading(false) - but it lives in a useEffect, and
   * effects run AFTER paint. So entering a club ALWAYS rendered one frame of
   * skeleton first, even when the full club and its table list were sitting in
   * localStorage the whole time. That single frame is the flicker that reads as
   * "the lobby reloads every time".
   *
   * A lazy useState initialiser runs during render, so the first painted frame
   * already has the club. The effect below is kept: it re-seeds on a genuine
   * clubId CHANGE (React keeps this component mounted across /clubs/a ->
   * /clubs/b), where a lazy initialiser cannot help because it only ever runs
   * once per mount.
   */
  const bootCache = useState(() => (clubId ? getClubHomeCache(clubId) : null))[0];
  const [club, setClub] = useState<ClubData | null>(bootCache?.club ?? null);
  usePageTitle(club?.name ?? null);
  const [tableRows, setTables] = useState<TableData[]>(bootCache?.tables ?? []);
  const tables = useMemo(
    () => tableRows.filter((row) => !isRetiredTournamentTable(row)),
    [tableRows]
  );
  const [tournamentRows, setTournaments] = useState<TournamentData[]>([]);
  // Filter every presentation read, including cached and realtime rows.
  const tournaments = useMemo(
    () => tournamentRows.filter((row) => !isRetiredTournament(row.id)),
    [tournamentRows]
  );
  const [jackpotAmount, setJackpotAmount] = useState(0);
  // Tapping the lobby jackpot opens the SAME view as tapping it at a table:
  // last 5 hits, qualifying hands per game, payout % per stakes (Dan 2026-08-18).
  const [bbjPoolId, setBbjPoolId] = useState<string | null>(null);
  /* THE MINI ON THE LOBBY TILE (Dan 2026-09-09: "seen and discoverable like
     the BBJ currently is"). The range the mini pays across this club's
     stakes, from the one feed per club (lib/bbjMiniFeed). */
  const currentUser = useUserStore((state) => state.user);
  const diamondJackpotOwner = `${clubId}:${currentUser?.id ?? ''}:${isAutomaticArena}`;
  const [diamondJackpotRead, setDiamondJackpotRead] = useState<{
    owner: string;
    snapshot: DiamondJackpotSnapshot;
  } | null>(null);
  const diamondJackpot =
    diamondJackpotRead?.owner === diamondJackpotOwner ? diamondJackpotRead.snapshot : null;
  const [diamondJackpotFailureOwner, setDiamondJackpotFailureOwner] = useState<string | null>(null);
  const diamondJackpotUnavailable = diamondJackpotFailureOwner === diamondJackpotOwner;
  const setDiamondJackpot = (snapshot: DiamondJackpotSnapshot | null) =>
    setDiamondJackpotRead(snapshot ? { owner: diamondJackpotOwner, snapshot } : null);
  const [lobbyMini, setLobbyMini] = useState<BbjMiniSnapshot | null>(null);
  const [showBBJInfo, setShowBBJInfo] = useState(false);
  /* LOBBY V2 follow-up (Dan's QA, 2026-08-22): the lobby landed on the MTT
     tab, a leftover from before All Games was a real tab. A club with no open
     MTTs therefore opened onto an empty screen blaming "filters" - every
     single visit. All Games is the landing view of a dense lobby. */
  const [gameType, setGameType] = useState<GameType>(initialGameType ?? 'ALL');
  const gameTypeRef = useRef(gameType);
  gameTypeRef.current = gameType;
  // Browsing starts with an explicit choice. A requested landing remains a
  // deliberate navigation and opens its own section without another click.
  const [gameSection, setGameSection] = useState<'cash' | 'tournaments' | null>(
    initialGameType ? (TOURNAMENT_TYPES.includes(initialGameType) ? 'tournaments' : 'cash') : null
  );
  /* The landing this MOUNT was opened on. Held here, not re-read from the
     prop: the strip clears the prop as soon as the landing is reported
     applied, and the database's later correction of the saved view must still
     land on the requested list for this visit. A club switch drops it. */
  const gameSectionRef = useRef(gameSection);
  gameSectionRef.current = gameSection;
  useEffect(() => {
    if (
      mttStartHold.blocked &&
      !autoShownMttHoldRef.current &&
      (gameSection === 'tournaments' || gameType === 'MTT')
    ) {
      autoShownMttHoldRef.current = true;
      setShowMttUpdateModal(true);
    }
  }, [mttStartHold.blocked, gameSection, gameType]);
  const landingGameTypeRef = useRef<EmbeddedLobbyList | undefined>(initialGameType);
  const landingReportedRef = useRef(false);
  /* ── A SHARED ?game=<id> LINK (2026-10-25) ─────────────────────────────
     Declared here, beside the landing, because the board's filters below read
     it. The link opens that game's card even when the player's saved tab,
     Advanced Filters or Favorites would hide it:
       - `linkedGameTypeRef` is the game's OWN tab, set only when the game is
         not on the visible list. It is the landing mechanism applied to a
         link: it outranks the saved tab for this mount and saves nothing, so
         a late saved view (applyView) cannot move the board off the linked
         game, and the next visit opens on the player's own tab.
       - `linkedGameId` exempts that one game from the player's Advanced
         Filters and Favorites while the link is pending and while its card is
         open (see the effect that clears it). Exempting the one row is the
         smallest change that opens it: clearing or bypassing the filters
         would rewrite or ignore a saved preference for every other row, and
         the brief is that a link changes nothing the player saved. The tab
         itself still applies, so an explicit tab change filters the linked
         game out and closes its card exactly as it does any other (#8072). */
  const [searchParams, setSearchParams] = useSearchParams();
  const academySearch = searchParams.toString();
  const [showAcademyFirstTwenty, setShowAcademyFirstTwenty] = useState(() =>
    hasActiveAcademyGraduationHandoff(academySearch)
  );
  useEffect(() => {
    setShowAcademyFirstTwenty(hasActiveAcademyGraduationHandoff(academySearch));
  }, [academySearch]);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const syncAcademy = () =>
      setShowAcademyFirstTwenty(hasActiveAcademyGraduationHandoff(academySearch));
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === ACADEMY_GRADUATION_HANDOFF_KEY) syncAcademy();
    };
    window.addEventListener(ACADEMY_FIRST_TWENTY_UPDATED_EVENT, syncAcademy);
    window.addEventListener(ACADEMY_FIRST_TWENTY_CHANGED_EVENT, syncAcademy);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(ACADEMY_FIRST_TWENTY_UPDATED_EVENT, syncAcademy);
      window.removeEventListener(ACADEMY_FIRST_TWENTY_CHANGED_EVENT, syncAcademy);
      window.removeEventListener('storage', onStorage);
    };
  }, [academySearch]);
  const urlSyncEnabled = !clubIdOverride;
  const [linkedGameId, setLinkedGameId] = useState<string | null>(() =>
    urlSyncEnabled ? searchParams.get('game') : null
  );
  const linkedGameTypeRef = useRef<GameType | undefined>(undefined);
  const onInitialGameTypeConsumedRef = useRef(onInitialGameTypeConsumed);
  onInitialGameTypeConsumedRef.current = onInitialGameTypeConsumed;
  const [sortKey, setSortKey] = useState<SortKey>('stakes_high');
  // Empty games require an explicit choice on this lobby visit, on every cash tab.
  const [showEmptyTables, setShowEmptyTables] = useState(false);
  const [includeFixedLimit, setIncludeFixedLimit] = useState(false);
  const [allStatusFilter, setAllStatusFilter] = usePlayerPreference<AllStatusFilter>(
    'ClubHomePage:allStatusFilter',
    'ALL',
    clubId
  );
  /* Cash games know only All and Running. Another saved status is SHOWN as
     All on the cash side and kept as saved, never rewritten (2026-11-05). */
  const cashStatusFilter: AllStatusFilter = allStatusFilter === 'RUNNING' ? 'RUNNING' : 'ALL';
  /* `sortOpen` used to live here. It was assigned false in three places,
     never assigned true, and read nowhere - the exact dead wiring the comment
     below says had already been removed once. */
  /* Advanced Filters (Dan 2026-08-20). Loaded lazily from localStorage on
     first render so a returning player's preferences apply to the FIRST
     paint of the lobby rather than flashing an unfiltered list first. */
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [advFilters, setAdvFilters] = useState<FilterStore>({});
  /* Has the player (or the lobby's own auto-clear) changed the filters since
     they were loaded for this club. A late database reply must never undo a
     chip tapped during the round trip, the same rule as viewPrefsTouched. */
  const advFiltersTouched = useRef(false);
  /* A GAME CARD THAT IS OPEN RIGHT NOW (2026-10-25). Late saved tabs and
     filters must not remove the game the player is looking at, so while a
     card is open they are HELD and applied when it closes. This used to key
     on browseJourney.selected, an analytics flag that stays true for the
     whole visit: once any card had opened, another device's newer saved
     tabs and filters were thrown away, and the next chip or tab tap then
     pushed this browser's stale copy over them. Set in the same handler
     that opens the card, so a reply landing before the commit still waits. */
  const cardOpenRef = useRef(false);
  const heldViewApply = useRef<(() => void) | null>(null);
  const heldFilters = useRef<FilterStore | null>(null);
  /** Every lobby-side filter change goes through here: this browser's cache
   *  and the player's row together, so a quick chip follows them to every
   *  device exactly like the sheet does. */
  const persistAdvFilters = (clubUuid: string, next: FilterStore) => {
    advFiltersTouched.current = true;
    persistFilters(clubUuid, next);
  };
  /* THE TAB, THE SORT AND THE FAVORITES CHIP ARE PREFERENCES TOO
     (Dan 2026-08-26: "they should auto save until changed"). The saved
     Advanced Filters beside this have persisted since 2026-08-20; these three
     never did, which is why the lobby read as "nothing was remembered" even
     while the filters underneath were intact. See lobbyViewPrefs.ts. */
  const [viewPrefs, setViewPrefs] = useState<LobbyViewPrefs>(EMPTY_VIEW_PREFS);
  /* WHICH CLUB THE PREFS IN STATE BELONG TO. Not a hydration marker: an
     OWNERSHIP marker, because `viewPrefs` and `resolvedClubId` update on
     different ticks and the gap between them is a cross-club leak (see the
     persistence effect). */
  const viewPrefsOwner = useRef<string | null>(null);
  const viewPrefsAccount = useRef<string | null>(currentUser?.id ?? null);
  /* Has the player changed anything since the prefs in state were loaded.
     resolvedClubId arrives after first paint, so without this a tab tapped
     during those few hundred milliseconds would be silently undone by the
     restore that follows it. Reset on a club switch: a choice made in one club
     is not a choice in the next one. */
  const viewPrefsTouched = useRef(false);
  // LOBBY V2: show only starred cash tables. Declared here (not with the rest
  // of the V2 state) because `narrowing` and `clearAllNarrowing` read it.
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  /* PLAYERS I HAVE NOTED (2026-12-03): narrow the board to games where an
     opponent the viewer holds a private note on is seated. The hook owns the
     choice, the one seats read and the matching; `boardReadSeq` moves each
     time loadClubData lands a fresh table read, which is the only thing
     besides the player's own choice that reads the seats again. The choice is
     not saved: it is for this visit to this club. */
  const [boardReadSeq, setBoardReadSeq] = useState(0);
  const notedFilter = useNotedPlayersLobbyFilter(boardReadSeq);
  // Smarter HUD wave 3: a small tag mark on a cash game where a player the viewer tagged is seated.
  const taggedSeatHere = useTaggedPlayersLobbyMarks(boardReadSeq);
  const setNotedFilterValue = notedFilter.setValue;
  useEffect(() => {
    setNotedFilterValue('all');
  }, [clubId, setNotedFilterValue]);
  // Status defaults are 'all' on BOTH axes now. They used to be 'live' and
  // 'running', which was invisible: picking a game type silently hid every
  // empty table and every tournament still taking registrations, so a club
  // with 30 open games could look empty the moment a player filtered. A filter
  // the player did not choose must not remove rows.
  /* AUDIT 2026-08-21: cashSubFilter / tournamentSubFilter are GONE.
     The quick-preference chips used to drive them; they now write
     `statuses` on the saved filter, which is the same mechanism the Advanced
     Filters sheet uses. Keeping both meant two status systems on one screen,
     and after the quick row was rewired the setters were never called at all -
     the state sat permanently on its default while the filter code below still
     branched on it. One mechanism, no dead state. */
  const [isOwner, setIsOwner] = useState(false);
  // Only start in the loading state when there is genuinely nothing to show.
  // Starting at `true` unconditionally guaranteed a skeleton frame on every
  // entry, including the very common case of returning to a club whose data is
  // already cached (see the bootCache note above). hasDataRef is seeded to
  // match so the watchdog and the reset guard agree with what is on screen.
  const [loading, setLoading] = useState(!bootCache?.club);
  /* True once the authoritative read has returned BOTH the cash tables and
     the tournaments for this club. `loading` cannot say this: a cached boot
     clears it at once, and the boot cache holds tables only. A shared
     ?game=<id> link is judged dead against this, never against a half list. */
  const [gameListsLoaded, setGameListsLoaded] = useState(false);
  const [userRole, setUserRole] = useState<ClubRole>('player');
  const [clubMemberBalance, setClubMemberBalance] = useState<number | null>(null);
  const [showShareSheet, setShowShareSheet] = useState(false);
  const [quickStartInvite, setQuickStartInvite] = useState(false);
  const [deletingTableId, setDeletingTableId] = useState<string | null>(null);
  const [, setIsInUnion] = useState(false);
  const [, setUnionName] = useState<string | null>(null);
  /** Live seat count from get_club_home. Null until it answers; see the note
      where it is set - the stale clubs.online_count is never used.
      `COUNT_UNKNOWN` when a read came back and could not tell, which the rail
      prints as a word instead of inventing a zero (2026-09-20). */
  const [playersPlaying, setPlayersPlaying] = useState<CountFigure>(null);
  /* undefined = unresolved; null = positively verified standalone; string =
     union-managed. Keeping all three states prevents a union_clubs-only club
     from flashing standalone-only onboarding while its scope is loading. */
  const [unionIdForCreate, setUnionIdForCreate] = useState<string | null | undefined>(undefined);
  /** Owning-club names for a union board. Empty for a club that is in no union. */
  const [clubNames, setClubNames] = useState<Record<string, string>>({});
  const [showOpeningWizard, setShowOpeningWizard] = useState(false);
  const [openingSetupComplete, setOpeningSetupComplete] = useState(false);
  const [welcomePackageState, setWelcomePackageState] = useState<ClubWelcomePackageState | null>(
    null
  );
  const [configuredAgentUserId, setConfiguredAgentUserId] = useState<string | null>(null);
  const [agentSetupRevision, setAgentSetupRevision] = useState(0);
  const [clubLevel, setClubLevel] = useState<ClubLevelInfo | null>(null);
  /* The last COMMITTED club level. The level-up celebration compares against
     this rather than against the `prev` handed to a state updater, because an
     updater can be called more than once for one real change. */
  const clubLevelRef = useRef<typeof clubLevel>(null);
  /* What the committed level's member count was measured from. */
  const clubLevelSourceRef = useRef<ClubMemberCountSource | null>(null);
  useEffect(() => {
    clubLevelRef.current = clubLevel;
  }, [clubLevel]);
  // Synchronous from the user store (Dan 2026-08-24: "when you leave a game
  // and go back to the lobby, the wallet is never there and has to load
  // again"). This used to start null and hydrate from an ASYNC auth call —
  // so on every navigation the wallet mounted with no userId, its device
  // cache was unreachable (keys embed the user id), and the panel sat on a
  // skeleton for a full roundtrip it did not need. The store survives route
  // changes; the async path below still confirms it.
  const [currentUserId, setCurrentUserId] = useState<string | null>(
    () => useUserStore.getState().user?.id ?? null
  );
  const browseScope = `${currentUserId ?? 'guest'}:${clubId}`;
  const browseJourney = useRef({
    scope: browseScope,
    start: Date.now(),
    ready: false,
    selected: false,
  });
  if (browseJourney.current.scope !== browseScope) {
    browseJourney.current = {
      scope: browseScope,
      start: Date.now(),
      ready: false,
      selected: false,
    };
  }
  useEffect(() => {
    const journey = browseJourney.current;
    return () => {
      if (currentUserId)
        capture('lobby_browse_ended', {
          duration_ms: Math.max(0, Date.now() - journey.start),
          selected_game: journey.selected,
        });
    };
  }, [browseScope, currentUserId]);
  const [openingBankError, setOpeningBankError] = useState(false);
  const [openingBankRead, setOpeningBankRead] = useState(0);
  useEffect(() => {
    if (!club?.id || club.owner_id !== currentUserId) return;
    let active = true;
    setOpeningBankError(false);
    void (async () => {
      try {
        const money = await supabase.rpc('fn_club_money_panel', { p_club_id: club.id });
        if (money.error) throw money.error;
        const balance = Number(money.data?.club_treasury);
        if (
          money.data?.authorized !== true ||
          money.data.club_treasury == null ||
          !Number.isFinite(balance)
        )
          throw new Error('Club Bank Could Not Be Verified');
        if (active)
          setClub((previous) =>
            previous?.id === club.id ? { ...previous, chip_treasury: balance } : previous
          );
      } catch (error) {
        if (!active) return;
        setOpeningBankError(true);
        reportError(error, 'ClubHomePage.openingBank');
      }
    })();
    return () => {
      active = false;
    };
  }, [club?.id, club?.owner_id, currentUserId, openingBankRead]);

  /* Owned here, not inside the checklist, so the checklist, the
     data-opening-checklist attribute and the desktop scroll layout all drop in
     the same render the last step resolves. The owner's skips and the
     checklist's completion latch live on the server (2026-09-23), read as
     soon as the club row says this can be a new standalone club, beside the
     union lookup rather than after it. */
  const launchSkips = useClubLaunchSkips(club?.id ?? '', currentUserId || 'unknown', {
    server: Boolean(
      club &&
      currentUserId &&
      club.owner_id === currentUserId &&
      mayHaveNewClubOpeningChecklist(club)
    ),
  });
  /* A latched checklist is finished for good: no checklist, no layout
     attribute, no wizard mount and no setup read, whatever the live data says
     later. Until the latch is read it fails closed, like the union lookup. */
  const openingChecklistEligible = hasNewClubOpeningChecklist(
    club,
    unionIdForCreate,
    launchSkips.completedAt
  );
  const toast = useToast();
  useEffect(() => {
    if (!club?.id || !currentUserId || club.owner_id !== currentUserId) {
      setWelcomePackageState(null);
      return;
    }
    let current = true;
    void clubWelcomePackageService
      .get(club.id)
      .then((next) => {
        if (current) setWelcomePackageState(next);
      })
      .catch((error) => {
        reportError(error, 'ClubHomePage.Welcome_package_state');
        if (current) setWelcomePackageState(null);
      });
    return () => {
      current = false;
    };
  }, [club?.id, club?.owner_id, currentUserId]);
  useEffect(() => {
    if (
      !club?.id ||
      !currentUserId ||
      club.owner_id !== currentUserId ||
      !openingChecklistEligible
    ) {
      setOpeningSetupComplete(false);
      return;
    }
    let cancelled = false;
    const setupClubId = club.id;
    const readSetupState = (attempt: 1 | 2): Promise<void> =>
      clubOpeningSetupService
        .getState(setupClubId)
        .then((setup) => {
          if (cancelled) return;
          openingSetupReadFailedRef.current = false;
          setOpeningSetupComplete(Boolean(setup?.completed_at));
        })
        .catch((error) => {
          reportError(error, 'ClubHomePage.Opening_setup_state', { attempt });
          if (cancelled) return;
          /* One immediate retry. After that the task reads incomplete, and
             the next natural refresh of this page asks once more. */
          if (attempt === 1) return readSetupState(2);
          setOpeningSetupComplete(false);
          openingSetupReadFailedRef.current = true;
        });
    void readSetupState(1);
    return () => {
      cancelled = true;
    };
  }, [club?.id, club?.owner_id, currentUserId, openingChecklistEligible, openingSetupReadRevision]);
  /* THE LATCH IS ASKED FOR ONCE AT A TIME (2026-09-23). The first render in which every
     step is complete or validly skipped asks the server to record the list as
     finished, so it never comes back when a table closes or a member leaves.
     A refusal clears the in-flight guard: a later unresolved -> resolved
     transition may retry after the missing server state arrives. No timer,
     polling or automatic retry loop. */
  const launchLatchRequestedRef = useRef<string | null>(null);
  const completeLaunchChecklist = launchSkips.complete;
  const latchOpeningChecklist = useCallback(() => {
    const latchClubId = club?.id;
    if (!latchClubId || launchLatchRequestedRef.current === latchClubId) return;
    launchLatchRequestedRef.current = latchClubId;
    void completeLaunchChecklist().then((completed) => {
      if (!completed && launchLatchRequestedRef.current === latchClubId) {
        launchLatchRequestedRef.current = null;
      }
    });
  }, [club?.id, completeLaunchChecklist]);
  useEffect(() => {
    if (!club?.id || !currentUserId || club.owner_id !== currentUserId) {
      setConfiguredAgentUserId(null);
      return;
    }

    let cancelled = false;
    void supabase
      .from('agents')
      .select('user_id, is_prepaid, credit_limit, player_rakeback_rate')
      .eq('club_id', club.id)
      .eq('status', 'active')
      .in('role', ['super_agent', 'agent', 'sub_agent'])
      .order('created_at', { ascending: true })
      .limit(25)
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          setConfiguredAgentUserId(null);
          reportError(error, 'ClubHomePage.Agent_setup_state');
          return;
        }

        // Promotion is the authoritative write: it refuses to create an agent
        // until Prepaid Or Credit, the Credit Limit, and Rakeback have all been
        // explicitly supplied. A credit LIMIT is permission to borrow; it does
        // not transfer chips. Funding remains a separate, audited club-bank send.
        const configured = data?.find((agent) => {
          const prepaid = agent.is_prepaid === true && Number(agent.credit_limit || 0) === 0;
          const credit = agent.is_prepaid === false && Number(agent.credit_limit || 0) > 0;
          return (prepaid || credit) && agent.player_rakeback_rate != null;
        });
        setConfiguredAgentUserId(configured?.user_id ?? null);
      });

    return () => {
      cancelled = true;
    };
  }, [club?.id, club?.owner_id, currentUserId, agentSetupRevision]);
  // Seeded from the boot cache: if the first painted frame already shows a club
  // (see bootCache above), then data IS on screen, and the stall watchdog and
  // the per-club reset guard must both agree with that. Leaving it false while
  // a cached club renders would let the watchdog declare a stall over a lobby
  // the player is looking at.
  const hasDataRef = useRef(Boolean(bootCache?.club));

  /**
   * Has the AUTHORITATIVE chain painted the game LISTS for this club yet?
   *
   * Deliberately NOT `hasDataRef`, and the difference is a real bug I nearly
   * shipped. `hasDataRef` is seeded from the boot cache, and that cache holds
   * `{ club, tables }` and NO tournaments (see setClubHomeCache). So a
   * returning player - the commonest visit there is - mounts with hasDataRef
   * already true and an EMPTY tournament list. Gating the fast path on it
   * would skip the one call that fills that list, and the MTT board would sit
   * empty until the slow chain landed. That trades a flicker for a blank.
   *
   * This ref means what the guard actually needs to ask: are there real,
   * chain-fetched rows on screen that a narrower answer could damage? It is
   * false on a cached boot (so the fast path still runs and still paints) and
   * true only from the moment the chain has answered, which is exactly when
   * the fast path has nothing left to contribute. Cleared per club by the
   * reset effect below.
   */
  const listsPaintedRef = useRef(false);
  // Keep newer row updates and removals while either lobby read is in flight.
  const tournamentRevisionRef = useRef(0);
  const tournamentReadChangesRef = useRef(new Map<string, TournamentLobbyChange<TournamentData>>());
  const loadingRef = useRef(false);
  const reloadPendingRef = useRef(false);
  const [wsConnected, setWsConnected] = useState(false);

  // ── CRITICAL: Reset per-club state when navigating between clubs ──
  // React Router reuses the component when only the clubId param changes.
  //
  // ALWAYS-ON (Dan, 2026-08-24): this must fire on an actual club CHANGE and
  // nowhere else. A `useEffect(..., [clubId])` also runs on FIRST MOUNT, so
  // every entry into a club - including re-entering the club you were already
  // looking at - zeroed the wallet to {gold:0, diamonds:0}, dropped clubLevel
  // to null and cleared hasDataRef, which re-armed the loading skeleton. That
  // is the "wallet reloads when I change pages" behaviour, and it was
  // self-inflicted: the data was correct and got thrown away before the refetch
  // that would replace it.
  //
  // Comparing against a ref makes it a true transition guard: on first mount
  // the ref is seeded and nothing is cleared, so a cached wallet stays on
  // screen; on a genuine club switch the stale club's values still get wiped,
  // which is the case this reset exists for.
  const prevClubIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const previous = prevClubIdRef.current;
    prevClubIdRef.current = clubId;
    if (previous === undefined || previous === clubId) return;

    setIsOwner(false);
    setUserRole('player');
    setClubMemberBalance(null);
    setIsInUnion(false);
    setUnionName(null);
    setUnionIdForCreate(undefined);
    setDeletingTableId(null);
    setShowOpeningWizard(false);
    setOpeningSetupComplete(false);
    setDeleteTableConfirm({ show: false, tableId: null, tableName: null });
    setClubLevel(null);
    clubLevelSourceRef.current = null;
    openingSetupReadFailedRef.current = false;
    setJackpotAmount(0);
    /* A playing count belongs to exactly one club scope. Leaving this state
       intact during a route-param switch painted the previous club's live
       number over a brand-new empty club until the next RPC completed. */
    setPlayersPlaying(null);
    /* THE LISTS TOO. This reset cleared the viewer's role, level and jackpot
       but left `club`, `tables` and `tournaments` - the three things actually
       on screen - holding the previous club. Entering a club with no cached
       payload therefore showed the PREVIOUS club's name, member count and
       table rows, as live joinable games, for the whole length of the fetch.
       Clearing them re-arms the skeleton; the SWR effect immediately below
       repaints from the new club's cache in the same commit when it has one,
       so a cached club still opens without a flash. */
    setClub(null);
    setTables([]);
    setTournaments([]);
    setLoading(true);
    loadingRef.current = false;
    reloadPendingRef.current = false;
    tournamentReadChangesRef.current.clear();
    hasDataRef.current = false;
    listsPaintedRef.current = false;
    setGameListsLoaded(false);
  }, [clubId]);

  // ── Watchdog: a hung fetch must never strand the skeleton forever ──
  // Dan 2026-08-20 (real-browser E2E finding): entering a club intermittently
  // sat on the loading skeleton for 60s+ — a supabase fetch in loadClubData
  // stalled without resolving OR rejecting, so the finally{} that clears
  // `loading` never ran. Classic house bug shape: silent hang, no error, no
  // retry path. If the load is still pending after 15s, report it, unstick
  // the dedup ref so a retry can actually run, and drop `loading` — with no
  // club data that renders the existing "Club Not Found / Retry" panel; with
  // cached data it simply ends a background refresh that was going nowhere.
  const [loadStalled, setLoadStalled] = useState(false);
  /** Why the club read came back empty, shown on the error panel (2026-08-23). */
  const [loadFailure, setLoadFailure] = useState<string | null>(null);
  useEffect(() => {
    if (!loading) return;
    const watchdog = setTimeout(() => {
      reportError(
        new Error('club home initial load exceeded 15s (stalled fetch)'),
        'ClubHomePage.load_watchdog_timeout'
      );
      loadingRef.current = false;
      setLoadStalled(true);
      setLoading(false);
    }, 15000);
    return () => clearTimeout(watchdog);
  }, [loading]);

  // Any successful club load clears the stall state, so a slow-but-working
  // connection that finishes after the watchdog fired snaps back to normal.
  useEffect(() => {
    if (club) setLoadStalled(false);
  }, [club]);

  // SWR: show cached club data instantly on mount
  useEffect(() => {
    if (!clubId) return;
    const cached = getClubHomeCache(clubId);
    if (cached && cached.club) {
      setClub(cached.club);
      if (cached.tables?.length) setTables(cached.tables);
      hasDataRef.current = true;
      setLoading(false);
    }
  }, [clubId]);

  // Confirm modal state for table deletion
  const [deleteTableConfirm, setDeleteTableConfirm] = useState<{
    show: boolean;
    tableId: string | null;
    tableName: string | null;
  }>({ show: false, tableId: null, tableName: null });

  useEffect(() => {
    if (clubId) {
      clubIdRef.current = clubId;
      let isMounted = true;
      loadClubData(() => isMounted);
      return () => {
        isMounted = false;
        // Any answer still in flight belongs to the club being left.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        loadTokenRef.current++;
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId]);

  const clubHomeChannelInstanceRef = useRef(0);
  // ── Realtime subscription: live table updates (player counts, status) ──
  useEffect(() => {
    if (!clubId) return;
    let isMounted = true;
    let realtimeEpoch = 0;
    let firstSubscribe = true;
    let activeChannel: ReturnType<typeof masterBus.getOrCreateChannel> | null = null;
    clubHomeChannelInstanceRef.current += 1;
    const mountInstanceId = clubHomeChannelInstanceRef.current;
    const channelKey =
      mountInstanceId > 1 ? `club-tables-${clubId}-${mountInstanceId}` : `club-tables-${clubId}`;
    let playingRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    let occupancyTimer: ReturnType<typeof setInterval> | null = null;
    /* The jackpot feeds are ref-counted per club and per pool, so a table open
       in another tab-panel shares these rather than opening a second of each. */
    let stopBbjPool: (() => void) | null = null;
    let stopBbjMini: (() => void) | null = null;
    /* Same rule as every other mini subscriber: never carry the previous
       club's payable range onto this club's tile. */
    setLobbyMini(null);
    setDiamondJackpot(null);
    setDiamondJackpotFailureOwner(null);
    let stopBbjHits: (() => void) | null = null;
    let watchedBbjPoolId: string | null = null;

    const stopRealtimeFeeds = () => {
      if (playingRefreshTimer) clearTimeout(playingRefreshTimer);
      if (occupancyTimer) clearInterval(occupancyTimer);
      playingRefreshTimer = null;
      occupancyTimer = null;
      stopBbjPool?.();
      stopBbjMini?.();
      stopBbjHits?.();
      stopBbjPool = null;
      stopBbjMini = null;
      stopBbjHits = null;
      watchedBbjPoolId = null;
    };

    const setupRealtime = async () => {
      if (!isMounted) return;
      const epoch = ++realtimeEpoch;
      const isCurrent = () => isMounted && epoch === realtimeEpoch;
      // A factory rebuild replaces every feed it created, including timers.
      // Async work from the replaced setup loses authority immediately.
      stopRealtimeFeeds();
      setWsConnected(false);
      const resolvedId = await resolveClubUUID(clubId);
      if (!isCurrent()) return;
      // UNION LAW (Dan 2026-08-20): remember the club the player entered
      // through. Buy-ins draw chips from THIS club and rake is earned for it,
      // so the club context must survive the hop into a union table.
      try {
        useUserStore.getState().setCurrentClub(resolvedId);
      } catch {
        /* non-fatal */
      }
      if (!isCurrent()) return;

      // Check if this club is in a union - if so, listen on union_id in addition to club_id.
      // Reuse sessionStorage, short-TTL cache, or loadClubData's in-flight lookup to avoid
      // firing a duplicate union_clubs query on mount.
      let unionId: string | null = null;
      let unionResolved = false;
      try {
        const cachedSession = sessionStorage.getItem(`ca_union_of_${resolvedId}`);
        if (cachedSession) {
          unionId = cachedSession;
          unionResolved = true;
        }
      } catch {
        /* storage disabled */
      }
      if (!unionResolved) {
        const recent = recentUnionLookups.get(resolvedId);
        if (recent && recent.expiresAt > Date.now()) {
          unionId = recent.unionId;
          unionResolved = true;
        }
      }
      if (!unionResolved) {
        try {
          let pending = inFlightUnionLookups.get(resolvedId);
          if (!pending) {
            const req: Promise<UnionLookupResult> = Promise.resolve(
              supabase
                .from('union_clubs')
                .select('union_id')
                .eq('club_id', resolvedId)
                .limit(1)
                .maybeSingle()
                .then(
                  (r) => {
                    if (!r.error) {
                      recentUnionLookups.set(resolvedId, {
                        unionId: r.data?.union_id ?? null,
                        expiresAt: Date.now() + UNION_LOOKUP_TTL_MS,
                      });
                    }
                    return r;
                  },
                  (error) => ({ data: null, error })
                )
            );
            const tracked = req.finally(() => {
              if (inFlightUnionLookups.get(resolvedId) === tracked) {
                inFlightUnionLookups.delete(resolvedId);
              }
            });
            inFlightUnionLookups.set(resolvedId, tracked);
            pending = tracked;
          }
          const { data: ucCheck, error: ucError } = await pending;
          /* FAILURE IS NOT ABSENCE - the same law loadClubData spends forty
             lines honouring, which this path did not. The error was destructured
             away and the catch below is commented "standalone club", so an RLS
             blip or a timeout was silently read as "this club is not in a union".
             Everything downstream then diverges from the fetch: the two union
             channels are never subscribed (union tables and tournaments stop
             arriving live), belongsInTableList admits foreign rows, and the
             BBJ subscription binds to the retired
             club-level pool instead of the union pool that actually grows, and
             the table-delete scoping narrows to club_id. Fall back to the same
             cached answer loadClubData uses rather than guessing. */
          if (ucError) throw ucError;
          if (ucCheck?.union_id) {
            unionId = ucCheck.union_id;
          }
        } catch (e) {
          reportError(e, 'ClubHomePage.setupRealtime');
          // Last known good, written by loadClubData's own union resolution
          // under the same key (sessionStorage - see `unionCacheKey` there).
          try {
            const cached = sessionStorage.getItem(`ca_union_of_${resolvedId}`);
            if (cached) unionId = cached;
          } catch {
            /* storage disabled */
          }
        }
      }

      if (!isCurrent()) return;

      /**
       * A CHANNEL WITH NO FACTORY IS A CHANNEL THAT NEVER COMES BACK.
       *
       * MasterBus's health monitor reaps a dead channel and then looks for a
       * factory to rebuild it; with none registered it logs
       * `No factory for "<key>" -- removed only` and stops. isCriticalChannelKey
       * protects `table-cards-secure-*` and nothing else, so after the first
       * CHANNEL_ERROR or TIMED_OUT on this key the lobby lost live tables,
       * tournaments AND the BBJ ticker for the rest of the visit - while
       * `wsConnected` kept its last value, so GlobalUXIndicators still said
       * connected. The only recovery was the 90s poll, which is itself
       * visibility-gated.
       *
       * Each setup has an epoch and replaces the feeds from its predecessor.
       * Registered BEFORE the handlers so a reap that lands mid-setup still
       * has something to call; only the latest setup may attach callbacks.
       */
      let channel: ReturnType<typeof masterBus.getOrCreateChannel> | null = null;
      masterBus.registerChannelFactory(channelKey, () => {
        setupRealtime().catch((e) =>
          console.warn('[ClubHomePage] realtime auto-recovery failed:', e)
        );
      });
      if (activeChannel) {
        masterBus.removeRegisteredChannel(channelKey, activeChannel);
      }
      channel = masterBus.getOrCreateChannel(channelKey);
      activeChannel = channel;

      // Realtime admission rules — these MUST mirror the fetch queries below
      // (the cash-table query and the tournament queries). Realtime `filter:`
      // only supports single-column equality, so anything more expressive than
      // that has to be re-checked here or the live list and the fetched list
      // diverge until the next reload.
      /**
       * The scope these admission rules judge by is THE SAME OBJECT the
       * fetches below are scoped with. It used to be re-typed here with a
       * comment saying it "MUST mirror the fetch queries" - which is how it
       * drifted. See src/utils/clubScope.ts.
       */
      const rtScope: ClubScope = { clubId: resolvedId, unionId };

      const belongsInTableList = (row: any): boolean => {
        if (!row) return false;
        if (row.tournament_id) return false; // tournament sub-table, not a cash game
        if (row.is_deleted === true) return false;
        if (row.status === 'closed' || row.status === 'deleted') return false;
        return inClubScope(row, rtScope);
      };

      const belongsInTournamentList = (row: any): boolean => {
        if (!row || isRetiredTournament(row.id)) return false;
        // Same array the fetch uses — see LOBBY_TOURNAMENT_STATUSES.
        if (!LOBBY_TOURNAMENT_STATUSES.includes(String(row.status))) return false;
        return inClubScope(row, rtScope);
      };

      /* `tables.current_players` changes on every live seat transition. Use
         that scoped realtime event as the trigger, but re-read the count from
         get_club_home instead of adding deltas in the browser: distinct users,
         union visibility and tournament seats are database rules and must not
         be approximated by whichever card happened to update. Bursts (a table
         opening or balancing several seats) collapse to one authoritative
         recount. */
      /* ONE NUMBER, ONE LIGHT CALL (2026-09-02). This re-called get_club_home -
         the entire lobby payload, 1.8 s mean under RLS - every 250 ms of table
         churn, just to read `players_playing`. With 1,131 open cash tables
         changing on every seat transition that was ~70 calls a minute around
         the clock and 26% of all database time on the platform, and the
         database it saturated is the one every hand and buy-in queues behind.
         get_club_players_playing answers the same question in ~50 ms, and two
         seconds of debounce turns a burst of seat events into one recount. */
      const refreshScopedPlaying = () => {
        if (playingRefreshTimer) clearTimeout(playingRefreshTimer);
        playingRefreshTimer = setTimeout(async () => {
          const { data, error } = await supabase.rpc('get_club_players_playing', {
            p_club_key: resolvedId,
          });
          if (!isCurrent()) return;
          if (error) {
            reportError(error, 'ClubHomePage.players_playing_realtime_refresh_failed');
            return;
          }
          const next = Number(data);
          if (Number.isFinite(next)) setPlayersPlaying(next);
        }, 2_000);
      };

      const handleTableChange = (payload: any) => {
        if (!isCurrent()) return;
        if (payload.eventType === 'UPDATE' && payload.new) {
          const updated = payload.new as any;
          // P2-2: closeTable/deleteTable flip status='closed'/'deleted' or
          // is_deleted=true and arrive here as UPDATE events. Merging kept the
          // row as a clickable card (filteredTables doesn't exclude by status),
          // so drop it from the list instead of merging when it goes dead.
          /* A cluster table the controller closes flips `lifecycle` to
             'closed' and may leave `status` at 'waiting' (read on production
             2026-09-09: two such rows). It is out of the game's census and out
             of get_club_home; it leaves the list here too, or the row lingers
             until the next reload. */
          if (
            updated.is_deleted === true ||
            updated.status === 'closed' ||
            updated.status === 'deleted' ||
            updated.lifecycle === 'closed'
          ) {
            setTables((prev) => prev.filter((t) => t.id !== updated.id));
          } else {
            setTables((prev) => prev.map((t) => (t.id === updated.id ? { ...t, ...updated } : t)));
          }
        } else if (payload.eventType === 'INSERT' && payload.new) {
          // 2026-08-19: the INSERT branch checked nothing, so rows the fetch
          // deliberately excludes appeared live and stayed until a reload —
          // tournament sub-tables shown as joinable cash games, and (for a
          // union club) the club's own NON-private tables, which this lobby
          // must not list. Realtime `filter:` is single-column equality and
          // cannot express that rule, so it is enforced here instead.
          if (!belongsInTableList(payload.new)) return;
          setTables((prev) => {
            if (prev.some((t) => t.id === payload.new.id)) return prev;
            return [payload.new as any, ...prev];
          });
        } else if (payload.eventType === 'DELETE' && payload.old) {
          setTables((prev) => prev.filter((t) => t.id !== (payload.old as any).id));
        }
        refreshScopedPlaying();
      };

      const handleTournamentChange = (payload: any) => {
        if (!isCurrent()) return;
        if (payload.eventType === 'UPDATE' && payload.new) {
          const updated = payload.new as any;
          const listed = belongsInTournamentList(updated);
          const revision = ++tournamentRevisionRef.current;
          // A late duplicate UPDATE cannot undo removal within this read.
          if (!listed || tournamentReadChangesRef.current.get(updated.id)?.row !== null) {
            tournamentReadChangesRef.current.set(updated.id, {
              revision,
              row: listed ? updated : null,
            });
          }
          // A tournament leaving a joinable state (CANCELLED/COMPLETED) used to
          // be merged and left on screen as a clickable card — re-opening the
          // silent-join bug live, without a refresh. Drop it instead, mirroring
          // the table handler.
          if (!listed) {
            setTournaments((prev) => prev.filter((t) => t.id !== updated.id));
          } else {
            setTournaments((prev) =>
              prev.map((t) => (t.id === updated.id ? { ...t, ...updated } : t))
            );
          }
        } else if (payload.eventType === 'INSERT' && payload.new) {
          if (!belongsInTournamentList(payload.new)) return;
          if (tournamentReadChangesRef.current.get(payload.new.id)?.row === null) return;
          tournamentRevisionRef.current += 1;
          if (!tournamentReadChangesRef.current.has(payload.new.id)) {
            tournamentReadChangesRef.current.set(payload.new.id, {
              revision: tournamentRevisionRef.current,
              row: payload.new,
              insertOnly: true,
            });
          }
          setTournaments((prev) => {
            if (prev.some((t) => t.id === payload.new.id)) return prev;
            return [payload.new as any, ...prev];
          });
        } else if (payload.eventType === 'DELETE' && payload.old) {
          tournamentReadChangesRef.current.set((payload.old as any).id, {
            revision: ++tournamentRevisionRef.current,
            row: null,
          });
          setTournaments((prev) => prev.filter((t) => t.id !== (payload.old as any).id));
        }
      };

      // 1. Subscribe to Club Tables
      channel = channel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tables', filter: `club_id=eq.${resolvedId}` },
        handleTableChange
      );

      // 2. Subscribe to Club Tournaments
      channel = channel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tournaments', filter: `club_id=eq.${resolvedId}` },
        handleTournamentChange
      );

      // 3. Dual-Channel: Subscribe to Union Tables and Tournaments if applicable
      if (unionId) {
        channel = channel.on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'tables', filter: `union_id=eq.${unionId}` },
          handleTableChange
        );
        channel = channel.on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'tournaments', filter: `union_id=eq.${unionId}` },
          handleTournamentChange
        );
      }

      /* 4. THE JACKPOT: A POLL FOR THE FIGURE, AN INSERT FOR THE HIT.
         BBJ build plan phase 3.1 + 3.2, 2026-09-06.

         This used to be a `bbj_pools` subscription on the shared channel. That
         row updates on every raked hand - 40,219 times in twenty-four hours,
         measured on production - and it was carrying a header figure a player
         glances at. Six surfaces each held one. It is now a single ten-second
         poll per club, shared by all of them and paused while the tab is
         hidden (lib/bbjPoolFeed); the union rule lives inside
         fn_bbj_pool_for_club rather than being re-implemented here, which is
         also how the union/club branch below stops being this page's problem.

         And the LOBBY now hears the hit itself. Dan: "everyone currently
         playing in the club or union get a pop up on screen" - the engine
         fans its socket announcement out to every live table, but a player
         standing in the lobby has no table socket, so until now they learned
         about a jackpot by watching a counter, or not at all. One
         `bbj_winners` INSERT per hit, straight to BBJ_HIT_GLOBAL, which
         BBJHitAnnouncer already owns (lib/bbjHitFeed). */
      /* Chip clubs keep their existing pool feeds. The Diamond arena reads
         only its independent whole-Diamond pool and accepted payout receipts. */
      if (automaticMembershipRef.current) {
        stopBbjPool = subscribeDiamondJackpot(
          resolvedId,
          (snapshot) => {
            if (!isCurrent()) return;
            setDiamondJackpot(snapshot);
            setDiamondJackpotFailureOwner(null);
            setJackpotAmount(snapshot.main_balance);
            setBbjPoolId(snapshot.pool_id);
          },
          () => {
            if (!isCurrent()) return;
            setDiamondJackpot(null);
            setDiamondJackpotFailureOwner(diamondJackpotOwner);
            setJackpotAmount(0);
            setBbjPoolId(null);
          }
        );
      } else {
        stopBbjPool = watchBbjPool(resolvedId, (snap) => {
          if (!isCurrent()) return;
          setJackpotAmount(snap.mainBalance);
          if (snap.poolId && snap.poolId !== watchedBbjPoolId) {
            watchedBbjPoolId = snap.poolId;
            if (stopBbjHits) stopBbjHits();
            stopBbjHits = watchBbjHits(snap.poolId);
          }
        });
        stopBbjMini = watchBbjMini(resolvedId, (snap) => {
          if (!isCurrent()) return;
          setLobbyMini(snap);
        });
      }

      /**
       * A DROPPED SOCKET USED TO MEAN A STALE LOBBY UNTIL THE NEXT RELOAD.
       *
       * Dan 2026-08-23: "ANY TIME THE UNION CREATES NEW TABLES, THEY MUST BE
       * DISPLAYED INSIDE THEIR ATTACHED CLUBS RIGHT AWAY."
       *
       * That held only while the websocket stayed up. This callback set a
       * flag and logged; nothing re-read the lists. Every game the union
       * opened while the connection was down - and CHANNEL_ERROR and
       * TIMED_OUT are both handled here, so it does go down - stayed
       * invisible to that club until the player happened to reload.
       *
       * Realtime gives no backlog on resubscribe: the events fired during the
       * gap are simply gone. The only way to close it is to re-read once the
       * channel is live again. `firstSubscribe` belongs to this club visit,
       * not each replacement channel, so a factory rebuild still refreshes.
       */
      /* THE LOBBY DOES NOT DEPEND ON REALTIME TO BE RIGHT (Dan 2026-09-02:
         "FIX THE REAL TIME CONNECTION FOR THE MIDWAY UNION, CLUB JAQK AND
         SHARK CLUB ... ANY AND ALL NEW CLUBS ... MUST HAVE ALL REAL TIME
         CHANNELS AND FUNCTIONALITY WIRED INTO THEM FROM THE START").

         The postgres_changes stream above is one decoder reading every byte of
         WAL this platform writes - measured 2.1 MB/s, ~180 GB a day at 220k
         hands - and its replication slot was 46 MB behind and growing (124 MB
         four minutes later). Every seat-count tick the lobby receives through
         it arrives a minute or more late, for every club alike, and there is
         no per-club switch anywhere that could make one club's stream fresher
         than another's. So the cards stop trusting the stream for occupancy:
         every 20 seconds, while the tab is visible, the page re-reads the four
         columns that change - id, current_players, status, max_players - for
         the same scope the fetch uses (one indexed query, ~100 ms), patches
         them onto the rows on screen, and asks for a full reload only when an
         OCCUPIED table it has never seen turns up (a new game) or a known one
         has closed. The stream still delivers the instant case when it is
         healthy; this is the floor under it, and it is wired into every club
         by construction because it is the lobby's own behaviour, not a
         per-club setting. */
      let occupancyInFlight = false;
      const pollOccupancy = async () => {
        if (!isCurrent() || occupancyInFlight) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        occupancyInFlight = true;
        try {
          const q = supabase
            .from('tables')
            .select('id, current_players, status, max_players, club_id, union_id, is_private');
          applyClubScope(q, rtScope);
          const { data, error } = await q
            .eq('is_deleted', false)
            .not('status', 'in', '("closed","deleted")')
            .is('tournament_id', null)
            .order('current_players', { ascending: false })
            .order('created_at', { ascending: false })
            .limit(QUERY_LIMITS.LIST);
          if (!isCurrent()) return;
          if (error) {
            reportError(error, 'ClubHomePage.occupancy_poll_failed');
            return;
          }
          const rows = (data ?? []) as Array<{
            id: string;
            current_players: number | null;
            status: string | null;
            max_players: number | null;
          }>;
          const fresh = new Map(rows.map((r) => [String(r.id), r]));
          // Decide recovery outside the state updater: React may defer or replay it.
          const visibleTables = tablesRef.current;
          const known = new Set(visibleTables.map((t) => String(t.id)));
          const needsReload =
            rows.some((r) => !known.has(String(r.id)) && Number(r.current_players ?? 0) > 0) ||
            (rows.length < QUERY_LIMITS.LIST &&
              visibleTables.some((t) => inClubScope(t, rtScope) && !fresh.has(String(t.id))));
          // An omitted row is only a reason to refresh, never proof of deletion.
          // A capped or narrower-scope snapshot cannot prove a game disappeared.
          setTables((prev) => {
            let changed = false;
            const next = prev.map((t) => {
              const r = fresh.get(String(t.id));
              if (!r) return t;
              const cp = Number(r.current_players ?? 0);
              if (
                Number((t as any).current_players ?? 0) === cp &&
                (t as any).status === r.status &&
                Number((t as any).max_players ?? 0) === Number(r.max_players ?? 0)
              ) {
                return t;
              }
              changed = true;
              return { ...t, current_players: cp, status: r.status, max_players: r.max_players };
            });
            return changed ? (next as typeof prev) : prev;
          });
          if (needsReload) void loadClubData(() => isMounted);
          refreshScopedPlaying();
        } catch (error) {
          if (isCurrent()) reportError(error, 'ClubHomePage.occupancy_poll_failed');
        } finally {
          occupancyInFlight = false;
        }
      };
      occupancyTimer = setInterval(() => {
        void pollOccupancy();
      }, 20_000);

      let subscribed = false;
      channel.subscribe((status: string, err?: Error) => {
        if (!isCurrent()) return;
        setWsConnected(status === 'SUBSCRIBED');
        if (status === 'SUBSCRIBED') {
          if (subscribed) return;
          subscribed = true;
          if (firstSubscribe) {
            firstSubscribe = false;
          } else {
            // Re-armed after a drop: whatever happened in the gap is missing.
            void loadClubData(() => isMounted);
          }
          return;
        }
        subscribed = false;
        if (status === 'CHANNEL_ERROR') {
          if (err) reportError(err?.message || err, 'ClubHomePage._Tables_RT_channel_error');
        } else if (status === 'TIMED_OUT') {
          console.warn('[ClubHomePage] Tables RT channel timed out');
        }
      });
    };

    setupRealtime().catch((e) => console.warn('[ClubHomePage] Table realtime setup failed:', e));

    return () => {
      isMounted = false;
      stopRealtimeFeeds();
      // Drop the factory FIRST. Removing the channel while its factory is
      // still registered is an invitation for the health monitor to rebuild
      // the one we are deliberately tearing down.
      masterBus.removeChannelFactory(`club-tables-${clubId}`);
      if (mountInstanceId > 1) masterBus.removeChannelFactory(channelKey);
      if (activeChannel) {
        if (mountInstanceId > 1) {
          masterBus.removeRegisteredChannel(channelKey, activeChannel);
        } else {
          masterBus.removeRegisteredChannel(`club-tables-${clubId}`, activeChannel);
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId, currentUser?.id, isAutomaticArena]);

  // ── Realtime subscription: club member count updates ──
  // Synchronous when the club-code -> UUID mapping is already persisted on
  // the device (clubIdResolver) — the wallet and every realtime filter that
  // keys on this can bind in the first render instead of one roundtrip later.
  const [resolvedClubId, setResolvedClubId] = useState<string | null>(() =>
    clubId ? resolveClubUUIDSync(clubId) : null
  );

  useEffect(() => {
    resolvedClubIdRef.current = resolvedClubId;
  }, [resolvedClubId]);

  // ── SPIN QUICK-JOIN (Dan 2026-08-20: "there is 'no lobby' for a spin, you
  // just start on a table") ──────────────────────────────────────────────────
  // Tap a spin tile -> register (hopping to an open sibling spin of the same
  // buy-in if this one is full or closed) -> the engine starts the game the
  // moment the held seat is taken (start-when-full, 5s discovery) -> poll for
  // our seat -> land on the table. The overlay covers the wait; Cancel backs
  // out of the WAIT (the registration stands — the game still starts).
  const [spinJoin, setSpinJoin] = useState<{ name: string; stage: string } | null>(null);
  const spinJoinCancelRef = useRef(false);
  /* `spinJoin` is state, so two taps landing in the same tick both read the
     stale null and both proceed. A ref flips synchronously, which is what
     "one join at a time" actually requires. */
  const spinJoinBusyRef = useRef(false);

  const spinQuickJoin = useCallback(
    async (
      t: { id: string; name: string; buy_in_amount: number },
      variant: 'spin' | 'sng' = 'spin'
    ) => {
      if (spinJoin || spinJoinBusyRef.current) return; // one join at a time
      spinJoinBusyRef.current = true;
      spinJoinCancelRef.current = false;
      setSpinJoin({ name: t.name, stage: 'Opening The Table' });
      const fail = (msg: string) => {
        setSpinJoin(null);
        toast?.error?.(msg);
      };
      try {
        const { data: authData } = await getAuthUser();
        const uid = authData?.user?.id;
        if (!uid) return fail('Sign In To Play');

        // ── SEAT-FIRST (Dan 2026-08-21) ──────────────────────────────────
        // "A PLAYER SITS DOWN AT A TABLE AND BUYS INTO THE SPIN OR HEADS UP,
        // LIKE A CASH GAME." So a tile does NOT register anybody. It opens
        // the TABLE, where the seats are visible and one tap buys the seat
        // the player chose. Registering here instead would put them in the
        // game without a seat — the MTT shape Dan is replacing.
        //
        // Dan 2026-08-23, verbatim: "it needs to take you to the table showing
        // the 3 seats, the user should then select which seat they want ... (it
        // currently now only gives you this generic 'dealing you in' pop up)".
        // That pop-up was this function's legacy fallback: when no open table
        // was found it called fn_register_for_tournament, which TAKES THE
        // BUY-IN before the player has picked a seat, then polled for a seat
        // the engine might never hand out. It is gone. A tile now either opens
        // a live table or fails loudly — it never charges anyone.
        //
        // Spin tables are recycled continuously (the lobby churns roughly ten
        // tables a minute), so a tile's table can be mid-swap on the exact
        // tick the player taps. Re-read a few times before giving up rather
        // than punting them into a registration they never asked for.
        let tableId: string | null = null;
        for (let attempt = 0; attempt < 4 && !tableId; attempt++) {
          if (spinJoinCancelRef.current) return;
          if (attempt > 0) await new Promise((r) => setTimeout(r, 700));
          /* The DATABASE's own primary-table election (occupancy first,
             oldest to break the tie — identical to the engine's choice), so
             a duplicate's empty NEWER table can never outrank the one the
             players are sitting on. See resolveTournamentLiveTable. */
          const resolved = await tableService.resolveTournamentLiveTable(t.id);
          /* Cancel is checked AFTER the await as well as before it. Checking
             only at the top of the iteration meant a Cancel pressed while a
             lookup was in flight closed the overlay and then navigated anyway
             — the player was dropped at a table they had just backed out of. */
          if (spinJoinCancelRef.current) return;
          tableId = resolved;
        }

        if (tableId) {
          if (spinJoinCancelRef.current) return;
          warmTable(tableId);
          setSpinJoin(null);
          navigate(`/table/${tableId}`);
          return;
        }

        // ── HOP TO THE SIBLING (Dan 2026-08-28: "THIS TABLE IS NO LONGER
        // OPEN" dead ends) ────────────────────────────────────────────────
        // The fleet recycles these games continuously: when one completes,
        // its REPLACEMENT is a brand-new tournament id under the same name
        // and buy-in, and the tile the player tapped still holds the old id.
        // The header comment above always promised the hop to an open
        // sibling; this is it. Identity is name + buy-in + variant, which is
        // exactly what the tile showed the player, so the game they land in
        // is the game they chose — just the running edition of it.
        /* ── THE HOP MUST NOT LEAVE THIS CLUB (2026-08-28, audit) ──────────
           The identity above is name + buy-in + variant, and on this platform
           those three are IDENTICAL ON EVERY BOARD by construction — the
           recurring service builds "10 Chip Spin PLO4" from the ladder, and
           its own code comments that "`10 Chip Spin PLO4` is the same string
           on every board", which is why the SERVER-side equivalent is
           owner-scoped. This query was not scoped at all, so a recycled tile
           could resolve ANOTHER CLUB'S spin, navigate the player into it, and
           let the seat sheet charge that club's wallet at that club's rake —
           with nothing on screen saying they had changed clubs.

           Latent rather than live today (one club currently runs the ladder,
           and all 33 open keys are distinct), which is exactly why it had to
           be fixed before a second board makes it real. Scoped through the
           same `applyClubScope` every other lobby query in this file uses, so
           the hop can only ever land on a game this club is entitled to see. */
        /* Scoped to the ORIGINAL game's own club — the tightest rule there
           is, and it needs no component state (this callback is defined
           before the club data loads). The replacement for a recycled board
           is created by the same club that ran the original, so requiring an
           exact club_id match is both correct and impossible to widen by
           accident. `buy_in_amount` is read from the row rather than from the
           tile: a heads-up SNG's tile value is buy_in + 5% fee, which would
           match no row at all. If the original row cannot be read we do NOT
           guess — we fall through to the honest "no longer open" message. */
        const { data: originRow, error: originErr } = await supabase
          .from('tournaments')
          .select(
            'format_contract, club_id, buy_in_amount, max_players, satellite_target_id, satellite_target'
          )
          .eq('id', t.id)
          .maybeSingle();
        if (originErr) {
          reportError?.(originErr, 'ClubHomePage.spinQuickJoin_origin_lookup', {
            tournamentId: t.id,
          });
        }
        const originClubId = (originRow as { club_id?: string } | null)?.club_id;
        const originBuyIn = Number((originRow as { buy_in_amount?: number } | null)?.buy_in_amount);

        const { data: sibs, error: sibErr } =
          originClubId && readTournamentFormat(originRow)
            ? await supabase
                .from('tournaments')
                .select(
                  'format_contract, id, max_players, current_players, satellite_target_id, satellite_target'
                )
                .eq('status', 'REGISTERING')
                .eq('format_contract', readTournamentFormat(originRow))
                .eq('club_id', originClubId)
                .eq('name', t.name)
                .eq('buy_in_amount', Number.isFinite(originBuyIn) ? originBuyIn : t.buy_in_amount)
                .neq('id', t.id)
                .order('created_at', { ascending: false })
                .limit(1)
            : { data: null, error: null };
        if (sibErr) {
          reportError?.(sibErr, 'ClubHomePage.spinQuickJoin_sibling_lookup');
        }
        const targetId = originRow?.satellite_target_id ?? originRow?.satellite_target;
        const sibId = (sibs || []).find(
          (row) =>
            !isTournamentEntryUnavailable(row, row.current_players) &&
            (row.satellite_target_id ?? row.satellite_target ?? null) === (targetId ?? null)
        )?.id as string | undefined;
        if (sibId && !spinJoinCancelRef.current) {
          const sibTableId = await tableService.resolveTournamentLiveTable(sibId);
          if (spinJoinCancelRef.current) return;
          if (sibTableId) {
            warmTable(sibTableId);
            setSpinJoin(null);
            navigate(`/table/${sibTableId}`);
            return;
          }
        }

        // Still nothing open: this game has finished or is being rebuilt. Say
        // so plainly instead of sending the player at a table that is not there.
        return fail(
          variant === 'sng'
            ? 'That Sit N Go Is No Longer Open, Pick Another'
            : 'That Spin Is No Longer Open, Pick Another'
        );
      } catch (err: unknown) {
        reportError?.(err as Error, 'ClubHomePage.spinQuickJoin');
        fail('Could Not Open That Game, Please Try Again');
      } finally {
        /* Every path above returns early — cancel, success, four flavours of
           failure. Releasing the guard anywhere but here leaves a tile that
           can never be tapped again after one unlucky exit. */
        spinJoinBusyRef.current = false;
      }
    },
    [spinJoin, navigate, toast]
  );

  useEffect(() => {
    if (!clubId) {
      setResolvedClubId(null);
      return;
    }
    resolveClubUUID(clubId)
      .then(setResolvedClubId)
      .catch((e) => console.warn('[ClubHomePage] Failed to resolve clubId:', e));
  }, [clubId]);

  /* Saved Advanced Filters are keyed per club, so they can only be read once
     the UUID is known. Re-runs on a club switch: one club's "Bomb Pot only"
     must never silently apply to another club's lobby. */
  useEffect(() => {
    advFiltersTouched.current = false;
    heldFilters.current = null;
    if (!resolvedClubId) {
      setAdvFilters({});
      return;
    }
    const cached = loadFilters(resolvedClubId, currentUser?.id ?? null);
    if (cardOpenRef.current) heldFilters.current = cached;
    else setAdvFilters(cached);

    /* THEN THE PLAYER'S ROW (2026-10-16). Until now only the open filter
       sheet ever read it, so a phone opened the lobby with the laptop's
       filters missing until the sheet happened to be opened. Same three
       refusals as the tab/sort hydration: a newer unconfirmed choice on this
       device is finished rather than overwritten, a reply for a club already
       left is dropped, and a chip tapped during the round trip wins. */
    /* An unconfirmed choice is finished first, carrying the time it was made.
       The database keeps whichever choice is newer (2026-11-05), so the row is
       read back afterwards: if another device chose more recently, that newer
       choice is what this screen shows, instead of this device's older one. */
    let cancelled = false;
    const replay = hasUnsyncedFilters(resolvedClubId, currentUser?.id ?? null)
      ? pushRemoteFilters(resolvedClubId, cached, currentUser?.id ?? null)
      : Promise.resolve();
    void replay.then(() => {
      if (cancelled || hasUnsyncedFilters(resolvedClubId, currentUser?.id ?? null)) return;
      return fetchRemoteFilters(resolvedClubId, currentUser?.id ?? null).then(adoptRemoteFilters);
    });
    const filtersClubId = resolvedClubId;
    function adoptRemoteFilters(remote: FilterStore | null) {
      if (cancelled || !remote || advFiltersTouched.current) return;
      // The cache always moves forward; only the screen waits for the card.
      saveFilters(filtersClubId, remote, currentUser?.id ?? null);
      if (cardOpenRef.current) {
        heldFilters.current = remote;
        return;
      }
      setAdvFilters((prev) => (JSON.stringify(prev) === JSON.stringify(remote) ? prev : remote));
    }
    return () => {
      cancelled = true;
    };
  }, [resolvedClubId, currentUser?.id]);

  /* The same rule for the tab / sort / Favorites triple, keyed the same way.
     `viewPrefsTouched` is the guard described where the ref is declared: if
     the player has already picked a tab in this visit, their pick wins over
     whatever the last visit left behind. */
  useLayoutEffect(() => {
    if (!resolvedClubId) return;
    const account = currentUser?.id ?? null;
    const switchingAccounts = viewPrefsAccount.current !== account;
    if (viewPrefsOwner.current === resolvedClubId && !switchingAccounts) return;
    viewPrefsAccount.current = account;

    /* A SWITCH IS NOT A FIRST LOAD. Going from club A to club B must clear
       "the player already chose" -- that choice was about A. Leaving it set
       would (a) suppress B's own saved view and (b) leave A's values in state
       looking like B's, which is what the persistence effect below would then
       write into B's key. On a FIRST load there is no previous club, so the
       flag survives and a tab tapped before resolution still wins. */
    const switchingClubs = viewPrefsOwner.current !== null;
    viewPrefsOwner.current = resolvedClubId;
    if (switchingClubs) viewPrefsTouched.current = false;
    if (switchingAccounts) viewPrefsTouched.current = false;
    // The landing was a request about the club it was made in.
    if (switchingClubs) landingGameTypeRef.current = undefined;
    if (switchingClubs) linkedGameTypeRef.current = undefined;
    if (switchingClubs || switchingAccounts) setGameSection(null);

    const saved = loadViewPrefs(resolvedClubId, currentUser?.id);
    setViewPrefs(saved);

    const applyView = (p: LobbyViewPrefs) => {
      /* A requested landing list outranks the saved tab for this mount only
         (see `initialGameType`); the saved sort and Favorites still apply. */
      const tab = landingGameTypeRef.current ?? p.tab ?? 'ALL';
      /* A shared link's own tab outranks both the same way, for this mount
         only (see `linkedGameTypeRef`). Undefined on every other visit. */
      const shown = linkedGameTypeRef.current ?? tab;
      // A late saved view can refine this family, but cannot move a player
      // into the other family after they explicitly opened this one.
      if (
        viewPrefsTouched.current &&
        gameSectionRef.current === 'cash' &&
        TOURNAMENT_TYPES.includes(shown)
      )
        return;
      if (
        viewPrefsTouched.current &&
        gameSectionRef.current === 'tournaments' &&
        !TOURNAMENT_TYPES.includes(shown)
      )
        return;
      if (landingGameTypeRef.current || linkedGameTypeRef.current || p.tab) {
        setGameSection(TOURNAMENT_TYPES.includes(shown) ? 'tournaments' : 'cash');
      }
      setGameType(shown);
      setSortKey(sortForTab(p, shown));
      setFavoritesOnly(p.favoritesOnly);
    };

    heldViewApply.current = null;
    if (cardOpenRef.current) {
      // Held for the open card; the close effect applies it.
      if (!viewPrefsTouched.current) heldViewApply.current = () => applyView(saved);
    } else if (!viewPrefsTouched.current) applyView(saved);

    /* The initial view is applied (or the player already chose their own):
       either way the landing request is spent. Reported once per mount. */
    if (!landingReportedRef.current) {
      landingReportedRef.current = true;
      if (landingGameTypeRef.current) onInitialGameTypeConsumedRef.current?.();
    }

    /* ── THEN THE DATABASE CORRECTS IT (Dan 2026-09-07, item 5) ─────────────
       "THEY SHOULD BE SAVED REGARDLESS OF WHICH DEVICE YOU LOG INTO."

       The local read above is the first paint and stays synchronous, so the
       lobby still opens on the right tab with no flash. This is the second
       half: the row is the truth, and it arrives a moment later to correct a
       browser whose cache is behind another device.

       THREE THINGS IT REFUSES TO DO, each of which would be a worse bug than
       the one being fixed:
         - it does not apply to a club the player has since navigated away
           from (`viewPrefsOwner`), the same ordering hazard the writer below
           documents at length;
         - it does not overwrite a choice made during the round trip
           (`viewPrefsTouched`) - a tapped tab must never be undone by a
           network reply;
         - it does not touch anything on a null result. Signed out, no row, or
           a failed read are indistinguishable on purpose, and all three mean
           "keep what the cache gave you" rather than "reset". */
    /* A CHOICE THE ROW NEVER CONFIRMED OUTRANKS THE ROW. When this device's
       last save failed, the row still holds the choice before it, and letting
       it "correct" the cache would quietly undo the player's newer pick. Finish
       that same write instead; the row is the truth again once it lands. */
    /* Finish it with the time it was made, then read the row back: the
       database keeps whichever choice is newer (2026-11-05), so a choice made
       since on another device is what this screen ends up showing. */
    let cancelled = false;
    const replay = hasUnsyncedViewPrefs(resolvedClubId, currentUser?.id)
      ? pushRemoteViewPrefs(resolvedClubId, saved, currentUser?.id, { replay: true })
      : Promise.resolve();
    void replay
      .then(() =>
        cancelled || hasUnsyncedViewPrefs(resolvedClubId, currentUser?.id)
          ? null
          : fetchRemoteViewPrefs(resolvedClubId, currentUser?.id)
      )
      .then((remote) => {
        if (cancelled || !remote) return;
        if (viewPrefsOwner.current !== resolvedClubId) return;
        if (viewPrefsTouched.current) return;
        // The prefs in hand and this browser's cache always move forward, so a
        // later tap merges into (and pushes) the newer row, never a stale one.
        setViewPrefs(remote);
        // Bring this browser's cache forward so the next cold open is already
        // right, instead of flashing the stale tab on every visit.
        saveViewPrefs(resolvedClubId, remote, currentUser?.id);
        // Only the visible tab, sort and Favorites wait for an open card.
        if (cardOpenRef.current) heldViewApply.current = () => applyView(remote);
        else applyView(remote);
      });
    return () => {
      cancelled = true;
    };
  }, [resolvedClubId, currentUser?.id]);

  /* THE ACCOUNT KEPT ANOTHER VALUE (2026-11-05). A change of this device was
     made against an older state than the account now holds (another device
     saved since, or this one was offline), so the server refused it. Show the
     account's value: read the row again and put it on screen, without
     treating that as a new choice of the player's. */
  useEffect(() => {
    if (!resolvedClubId) return;
    const clubForAdopt = resolvedClubId;
    const adopt = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        | { owner?: string; clubId?: string }
        | undefined;
      if (detail?.owner !== (currentUser?.id ?? null) || detail?.clubId !== clubForAdopt) return;
      void fetchRemoteFilters(clubForAdopt, currentUser?.id ?? null).then((remote) => {
        if (!remote) return;
        saveFilters(clubForAdopt, remote, currentUser?.id ?? null);
        setAdvFilters((prev) => (JSON.stringify(prev) === JSON.stringify(remote) ? prev : remote));
      });
      void fetchRemoteViewPrefs(clubForAdopt, currentUser?.id).then((remote) => {
        if (!remote || viewPrefsOwner.current !== clubForAdopt) return;
        saveViewPrefs(clubForAdopt, remote, currentUser?.id);
        setViewPrefs(remote);
        if (remote.tab) setGameType(remote.tab as GameType);
        setSortKey(sortForTab(remote, (remote.tab ?? gameTypeRef.current) as LobbyTabKey));
        setFavoritesOnly(remote.favoritesOnly);
      });
    };
    window.addEventListener(LOBBY_PREFERENCE_ADOPT, adopt);
    return () => window.removeEventListener(LOBBY_PREFERENCE_ADOPT, adopt);
  }, [resolvedClubId, currentUser?.id]);

  /**
   * Record a preference and write it through in the same breath.
   *
   * ONE DOOR. Every control that changes the tab, the sort or the Favorites
   * chip goes through here, so there is no path that updates the screen and
   * forgets to persist — which is exactly how the column sort in LobbyTable
   * stayed saved while the sort control above it did not.
   */
  const updateViewPrefs = useCallback((patch: Partial<LobbyViewPrefs>) => {
    viewPrefsTouched.current = true;
    /* PURE UPDATER. The write used to happen INSIDE this callback, which is a
       side effect in a place React is explicitly allowed to run twice (it does
       exactly that under StrictMode, and reserves the right to in any
       concurrent render). Persisting from an effect keyed on the value means
       the write happens once per settled state, not once per attempted one. */
    setViewPrefs((prev) => ({
      ...prev,
      ...patch,
      sortByTab: { ...prev.sortByTab, ...(patch.sortByTab ?? {}) },
    }));
  }, []);

  /**
   * One writer, watching the value.
   *
   * THE ORDERING HAZARD THIS GUARDS. `resolvedClubId` and `viewPrefs` change
   * on different ticks. When the player moves from club A to club B, this
   * effect runs in the SAME commit as the hydration above -- and at that
   * moment `resolvedClubId` is already B while `viewPrefs` still holds A's
   * values, because `setViewPrefs` has not landed yet. Writing there would put
   * club A's tab, sort and Favorites into club B's storage key: exactly the
   * cross-club leak `lobbyViewPrefs` is keyed per club to prevent, reintroduced
   * one layer up.
   *
   * Two conditions close it. `viewPrefsOwner` proves the prefs in hand belong
   * to the club being written to, and `viewPrefsTouched` (cleared on a switch)
   * proves the player actually changed something rather than this being a
   * hydration echoing back what it just read.
   */
  useEffect(() => {
    if (!resolvedClubId) return;
    if (viewPrefsOwner.current !== resolvedClubId) return;
    if (viewPrefsAccount.current !== (currentUser?.id ?? null)) return;
    if (!viewPrefsTouched.current) return;
    saveViewPrefs(resolvedClubId, viewPrefs, currentUser?.id);
    /* And to the row, so the next device starts where this one finished.
       Fire and forget by design (see lobbyViewPrefs): the local write above
       has already made the choice real on this screen, and a preference must
       never wait on, or be undone by, the network. Both writes are guarded by
       the same two conditions, so the remote can no more receive club A's tab
       under club B's id than the local one can. */
    pushRemoteViewPrefs(resolvedClubId, viewPrefs, currentUser?.id);
  }, [resolvedClubId, viewPrefs, currentUser?.id]);

  /** Pick a tab: remember it, and restore that tab's own last sort. */
  const selectGameType = useCallback(
    (tab: GameType) => {
      setGameType(tab);
      /* The tab buttons used to force a default sort here unconditionally,
         which meant a player's Sort By choice could not survive a single tab
         change. sortForTab keeps those defaults for a tab never sorted by
         hand and honours the choice everywhere else. */
      setSortKey(sortForTab(viewPrefs, tab));
      updateViewPrefs({ tab });
    },
    [viewPrefs, updateViewPrefs]
  );

  /* ONE ORDER, TWO CONTROLS (2026-10-24, lobbySortBridge): a chip pressed in
     the sheet is handed to the board as a request, so the board's heading
     sort follows it instead of silently outranking it. */
  const [requestedOrder, setRequestedOrder] = useState<{ key: SortKey; seq: number } | null>(null);

  /** Pick a sort: it belongs to the tab it was chosen on. */
  const selectSortKey = useCallback(
    (key: SortKey) => {
      setSortKey(key);
      setRequestedOrder((prev) => ({ key, seq: (prev?.seq ?? 0) + 1 }));
      updateViewPrefs({ sortByTab: { [gameType]: key } });
    },
    [gameType, updateViewPrefs]
  );

  /** A heading the player chose lights the sheet chip that means the same. */
  const followHeadingSort = useCallback(
    (key: string, dir: 'asc' | 'desc') => {
      const chip = orderForHeading(gameType, key, dir) as SortKey | null;
      if (!chip || chip === sortKey) return;
      setSortKey(chip);
      updateViewPrefs({ sortByTab: { [gameType]: chip } });
    },
    [gameType, sortKey, updateViewPrefs]
  );

  /** Toggle Favorites: remembered like everything else on this bar. */
  const selectFavoritesOnly = useCallback(
    (on: boolean) => {
      setFavoritesOnly(on);
      updateViewPrefs({ favoritesOnly: on });
    },
    [updateViewPrefs]
  );

  /* A CHIP TICK IS NOT A REASON TO RELOAD THE CLUB (Dan 2026-09-02): "CLUBS
     SHOULD NOT BE 'RANDOMLY REFRESHING' ON THERE OWN, IT FEELS LIKE A BUG OR
     GLITCH THAT SHOULDN'T HAPPEN ... FIX IT FOR EVERY PAGE AND SUB PAGE OF THE
     CLUB ARENA."

     Every row in club_members carries that member's chip_balance, and that
     column moves on every buy-in and every cash-out at every table in the club.
     This handler ran a FULL loadClubData on each payload - the whole lobby
     payload, get_club_home included - so on a live floor the club rebuilt
     itself every few seconds under the player's cursor. It is also a large part
     of why get_club_home sat near the top of the database's cost table.

     Postgres cannot tell us which column moved: club_members uses the default
     replica identity, so an UPDATE payload carries the new row and no previous
     row to diff it against, and REPLICA IDENTITY FULL would multiply the WAL
     volume that is already the realtime pipeline's bottleneck. So the roster is
     re-read on a floor rather than on an event - at most once every 30 seconds,
     never while the tab is hidden, once on return. A join or a departure is
     rare and structural, so those still refresh promptly.

     The agent-setup revision still bumps on every payload: it is a counter, it
     costs nothing, and the agent panel reads its own data off it. */
  const memberRefresh = useCoalescedRefresh(() => loadClubDataRef.current(), {
    minIntervalMs: 30_000,
  });

  const handleMemberUpdate = useCallback(
    (payload: { eventType?: string } | undefined) => {
      setAgentSetupRevision((revision) => revision + 1);
      const eventType = payload?.eventType ?? 'UPDATE';
      if (eventType === 'INSERT' || eventType === 'DELETE') {
        memberRefresh.refreshNow();
        return;
      }
      memberRefresh.request();
    },
    [memberRefresh]
  );

  /* An arena whose membership the server grants automatically has no
     `club_members` rows to watch, and subscribing to them there opened a
     realtime channel that failed on every arena load: CHANNEL_ERROR on
     club-members-diamond-arena. Nothing was listening for an answer; the rail
     shows who is playing, not who is a member. */
  useMasterBusChannel({
    channelName: clubId ? `club-members-${clubId}` : null,
    table: 'club_members',
    filter: resolvedClubId ? `club_id=eq.${resolvedClubId}` : null,
    event: '*',
    onPayload: handleMemberUpdate,
    enabled: !!resolvedClubId && !isAutomaticArena,
  });

  // ── Bus Listeners: cross-page event reactivity (subscribeDebounced) ──
  useEffect(() => {
    let isMounted = true;
    const reload = () => {
      if (isMounted) loadClubDataRef.current(() => isMounted);
    };

    /* A club event may name the club by its UUID or by the id in the URL -
       the two are different strings on a slug route. ClubsService emits the
       resolved UUID now, but this page can be mounted under either, so match
       against both rather than against whichever one happens to be in the ref.
       Comparing only the URL id is how a CLUB_UPDATED for the club on screen
       could arrive and be ignored. */
    const matchesThisClub = (id: unknown) => {
      if (!id || typeof id !== 'string') return true; // no id: refresh anyway
      return id === clubIdRef.current || id === resolvedClubIdRef.current;
    };

    const unsubs = [
      masterBus.subscribeDebounced('CLUB_JOINED', reload, 300),
      masterBus.subscribeDebounced('CLUB_LEFT', reload, 300),
      masterBus.subscribeDebounced('ANNOUNCEMENT_CHANGED', reload, 300),
      // Phase 11: Only reload for OUR club's updates (not every club in the platform)
      masterBus.subscribeDebounced(
        'CLUB_UPDATED',
        (event) => {
          if (matchesThisClub(event.payload?.clubId)) {
            reload();
          }
        },
        300
      ),
      masterBus.subscribeDebounced(
        'CLUB_SETTINGS_UPDATED',
        (event) => {
          if (matchesThisClub(event.payload?.clubId)) {
            reload();
          }
        },
        300
      ),
    ];

    // 90-second fallback interval to ensure the page data doesn't get completely
    // stale when real-time events are missed.
    //
    // PERF 2026-08-24: gated on visibility. This is the club lobby - the most
    // visited screen in the app - and `reload()` is a full loadClubData(), so an
    // ungated timer kept re-running the whole lobby query set forever in every
    // backgrounded tab. It refreshes once on return instead, which is also more
    // correct: a player coming back wants current data immediately, not up to
    // 90 seconds later.
    const runFallback = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      refreshStandaloneWaitlistRef.current?.();
      reload();
    };
    const fallbackInterval = setInterval(runFallback, 90_000);
    /* The visibilitychange listener that used to sit here was the SECOND one
       on this page - useVisibilityRefresh registers the other, higher up -
       and the two raced through loadClubData's own loadingRef dedupe, so
       whichever fired first won. This one held the stale render-0 closure, so
       on a returning tab the previous club could win that race and repaint
       over the current one. One listener, and it is the hook's. */

    return () => {
      isMounted = false;
      clearInterval(fallbackInterval);
      unsubs.forEach((u) => u());
    };
  }, []);

  /* Assigned in an effect with no dep array, so it re-runs after EVERY
     commit and the ref always holds the function from the render that is
     actually on screen. */
  useEffect(() => {
    loadClubDataRef.current = loadClubData;
  });

  const loadClubData = async (getIsMounted?: () => boolean) => {
    if (!clubId || !isMountedRef.current || (getIsMounted && !getIsMounted())) return;
    // One read plus one retained invalidation. Dropping the busy request
    // discarded reconnects and mutations that the in-flight snapshot missed.
    if (loadingRef.current) {
      reloadPendingRef.current = true;
      return;
    }
    loadingRef.current = true;
    reloadPendingRef.current = false;
    const loadToken = ++loadTokenRef.current;
    const callerIsMounted = getIsMounted;
    getIsMounted = () =>
      isMountedRef.current &&
      loadToken === loadTokenRef.current &&
      (!callerIsMounted || callerIsMounted());
    // Only show loading spinner on initial load (no cached data), not background refreshes
    if (!hasDataRef.current && (!getIsMounted || getIsMounted())) setLoading(true);

    try {
      if (getIsMounted && !getIsMounted()) return;

      // Load club info — smart resolve: clubId may be UUID or integer club_id
      const { column: clubCol, value: clubVal } = await resolveClubLookupFilter(clubId);
      const { data: clubData, error: clubError } = await retryFetch(
        () =>
          supabase
            .from('clubs')
            .select(
              'id, club_id, name, slug, description, tagline, lobby_message, avatar_url, logo_url, banner_url, settings, member_count, online_count, owner_id, level, hierarchy_units_rounded_up, player_threshold_current, player_threshold_next, hierarchy_threshold_current, hierarchy_threshold_next, spins_enabled, created_at, is_union, union_id, opening_checklist_started_at'
            )
            .eq(clubCol, clubVal)
            .maybeSingle()
            .then((r) => r),
        { maxRetries: 4, baseDelayMs: 500, isMountedRef }
      );

      if (!getIsMounted()) return;
      if (clubError || !clubData) {
        /* reportError only for an ACTUAL error - "no row matched" arrives as
           `clubError === null` and was being reported as a fault every time.
           And the toast only when there is nothing on screen: this same path
           runs on the 90-second background refresh and on every bus event, so
           a player sitting on a working, populated lobby with a flaky
           connection was getting a red toast every 90 seconds over data that
           was still perfectly good. */
        if (clubError) reportError(clubError, 'ClubHomePage.Failed_to_load_club');
        if (!hasDataRef.current) toast.error('Could Not Load Club Details');
        /* Dan 2026-08-23 reported this panel appearing every time on his phone,
           and it could not be reproduced from a clean session on any of his
           three clubs, by either entry path. The reason is that this state
           throws away the only fact that matters: WHY the read came back
           empty. A refused row (RLS), a malformed id (PostgREST 400) and a
           dropped connection all render the identical "moved or deleted"
           sentence, which is also a lie in two of those three cases.
           Keep the cause so the panel can show it and the next report carries
           its own diagnosis. */
        if (!getIsMounted || getIsMounted()) {
          setLoadFailure(
            clubError
              ? `${clubError.code ? clubError.code + ': ' : ''}${clubError.message || 'request failed'}`
              : `no club matched ${String(clubId).slice(0, 40)}`
          );
          setLoading(false);
        }
        return;
      }

      if (getIsMounted && !getIsMounted()) return;
      setClub(clubData);

      // ── ONE ROUND TRIP FOR THE WHOLE VISIBLE LOBBY ────────────────────────
      //
      // PERF 2026-08-23. Painting this page took SIX sequential round trips:
      // club row, membership+wallet, union row, union club ids, member count,
      // then finally tables+tournaments+BBJ. Measured against production the
      // queries cost ~9ms server-side; the wait is network latency, 150-250ms
      // per trip wired and 250-400ms on mobile - 1-1.5s, or 2-3s on a phone,
      // of watching a skeleton.
      //
      // public.get_club_home() returns all of it in ONE call (38ms measured on
      // the largest club: 1,172 members, 42 tables). It is SECURITY INVOKER,
      // so every RLS policy still applies and it can return only what this
      // browser could already fetch for itself - a latency fix, not a
      // permissions change.
      //
      // It runs ALONGSIDE the existing chain rather than replacing it: the
      // chain below still fills in diamonds, club level, XMTT tournaments and
      // the rest, and remains authoritative. This just gets the tables on
      // screen five round trips earlier.
      //
      // `lobbyPainted` arbitrates the fast path against the chain WITHIN one
      // load. It is a local of this invocation, so it says NOTHING about a
      // reload: the 90s timer, a visibilitychange and every bus event start a
      // fresh one at false while full rows are already on screen. That is what
      // let the narrow RPC rows repaint over good ones and made the cards jump
      // (see mergeFastRows). Two independent guards now, because either alone
      // would leave a hole:
      //   1. `lobbyAlreadyHasRows` - the fast path has no job on a warm reload.
      //      Its entire purpose is first paint; running it later can only
      //      downgrade what is already correct.
      //   2. mergeFastRows at the call site - a narrower row can never erase a
      //      wider one even if it does paint, which covers first paint racing a
      //      realtime patch, and any future partial source.
      let lobbyPainted = false;
      /* A per-load token. `lobbyPainted` is a local of THIS invocation, so it
         can arbitrate between the fast path and the chain WITHIN one load but
         cannot say anything about a different load: club A's in-flight RPC
         landing after the user has moved to club B still painted A's tables,
         A's role and A's jackpot over B. The token is bumped by every new
         load and by unmount, so a late answer knows it is stale. */
      const stale = () => loadToken !== loadTokenRef.current;
      const fastTournamentRevisionAtRead = tournamentRevisionRef.current;
      Promise.resolve(supabase.rpc('get_club_home', { p_club_key: clubId }))
        .then(async ({ data: home, error: homeErr }) => {
          if (homeErr || !home || home.found !== true) return;
          if (stale() || (getIsMounted && !getIsMounted())) return;

          /**
           * PLAYERS CURRENTLY PLAYING.
           *
           * clubs.online_count is a denormalised column nothing keeps current,
           * so get_club_home counts occupied live seats directly. The RPC now
           * applies the same club/union visibility scope as the two game lists:
           * a standalone club sees only its own players, and a union-attached
           * club sees the players in the games available from that lobby.
           * No club may inherit the platform-wide total from another room.
           *
           * SET BEFORE THE lobbyPainted GUARD, deliberately. That guard exists
           * to stop a stale SNAPSHOT OF THE LISTS painting over fresher rows;
           * this number is not in the lists and has no fresher writer. Behind
           * the guard it was skipped on every warm load where the chain won
           * the race, and the header fell back to the stale 12 - which is
           * precisely the flapping being fixed here.
           */
          if (typeof home.players_playing === 'number') {
            setPlayersPlaying(home.players_playing);
          }

          if (lobbyPainted) return; // the real chain already answered

          /* WARM RELOAD: the authoritative chain has already painted this
             club's lists, and its rows carry five columns this RPC does not
             select. Painting now can only take information away, which is the
             card-jumping Dan recorded. The fast path exists to remove
             first-paint latency and there is none left to remove here.

             NOT `hasDataRef` - that is seeded from a boot cache holding no
             tournaments, so gating on it would skip the fast path on exactly
             the visit that needs it and leave the MTT board blank. See the
             declaration of listsPaintedRef. Cleared per club by the reset
             effect, so switching clubs still gets the speed-up. */
          if (listsPaintedRef.current) return;

          if (stale() || (getIsMounted && !getIsMounted())) return;
          lobbyPainted = true;
          try {
            if (home.club) {
              setClub((prev) => ({
                ...(prev || {}),
                ...home.club,
                member_count: home.member_count ?? home.club.member_count,
              }));
            }
            if (Array.isArray(home.tables)) setTables((prev) => mergeFastRows(prev, home.tables));
            if (Array.isArray(home.tournaments)) {
              const fastTournaments = reconcileTournamentLobbyRead(
                home.tournaments,
                tournamentReadChangesRef.current,
                fastTournamentRevisionAtRead
              );
              setTournaments((prev) => mergeFastRows(prev, fastTournaments));
            }
            if (home.union_id) {
              setIsInUnion(true);
              setUnionIdForCreate(home.union_id);
            }
            /* id -> name for every club whose games can land on this board.
               A union lobby lists games from several clubs side by side and
               had no way to say whose was whose. */
            if (home.club_names && typeof home.club_names === 'object') {
              setClubNames(home.club_names as Record<string, string>);
            }
            // Force a status check to ensure non-members and pending members get sent to the Invite page.
            let localSession = readLocalSession();
            if (!localSession?.userId) {
              const authRes = await getAuthUser();
              if (authRes?.data?.user?.id) {
                localSession = { userId: authRes.data.user.id } as any;
              }
            }
            if (automaticMembershipRef.current) {
              /* An arena whose membership the server grants automatically has
                 no `club_members` row to read and no invite page to be sent
                 to, and ArenaAccessBoundary verified the entitlement before
                 this page mounted. Guarding only the eviction was not enough:
                 the read itself dereferenced `home.club.id`, and the fast-path
                 payload carries no club row for the arena, so every arena load
                 threw here and lost the fast path with it. */
            } else if (localSession?.userId) {
              const { data: memStat, error: memErr } = await supabase
                .from('club_members')
                .select('status')
                .eq('club_id', home.club.id)
                .eq('user_id', localSession.userId)
                .maybeSingle();
              /* A FAILED READ IS NOT "NOT A MEMBER" (2026-08-28 audit).
                 `error` was discarded here, and Supabase resolves
                 `{ data: null, error }` on a query-level failure — so a
                 timeout, a 500 or an RLS hiccup was indistinguishable from a
                 stranger, and a paid-up member on a flaky connection was
                 ejected from their own club onto the invite screen with no
                 explanation. That is the exact anti-pattern this file's own
                 doctrine forbids a hundred lines below ("the database has
                 been timing statements out under load all day"), and which
                 loadMyGameStates already handles correctly.

                 Eviction now requires PROOF: a successful read that says the
                 viewer is not active/approved. An unreadable answer leaves
                 them where they are — the club's own RLS is the real gate,
                 so a genuine non-member still sees nothing.

                 The EVICTION ITSELF goes through `bounceToInvite` (in-tab
                 lobby round 2): on the club's own route that is the same
                 redirect as before, but embedded in a table tab it renders a
                 panel instead of navigating, because a route change there
                 collapses MultiTablePage and takes the action bar with it
                 while the player's other tables are still dealing. */
              if (memErr) {
                reportError(memErr, 'ClubHomePage.fastPath.membership_unreadable', {
                  clubId: home.club.id,
                });
              } else if (!memStat || !['active', 'approved'].includes(memStat.status)) {
                bounceToInvite();
                return;
              }
            } else {
              /* No local session AND the auth read did not produce a user. On
                 the fast path that is genuinely "signed out" — `readLocalSession`
                 is a synchronous localStorage read, so there is no timeout to
                 confuse it with. */
              bounceToInvite();
              return;
            }

            if (home.membership) {
              setUserRole((home.membership.role as ClubRole) || 'player');
              const chipBal = Number((home.membership as { chip_balance?: unknown }).chip_balance);
              if (Number.isFinite(chipBal)) setClubMemberBalance(chipBal);
            }
            const bal = Number(home.bbj?.main_balance);
            if (Number.isFinite(bal)) setJackpotAmount(bal);
            if (home.bbj?.id) setBbjPoolId(home.bbj.id);
            hasDataRef.current = true;
            setLoading(false);
          } catch (e) {
            reportError(e, 'ClubHomePage.fastPath');
          }
        })
        .catch(() => {
          // Best effort only. The authoritative chain below is untouched, so a
          // failure here costs the speed-up and nothing else.
        });

      // Use resolved UUID for all downstream FK queries
      const resolvedId = clubData.id;

      // ── START THE resolvedId-ONLY QUERIES NOW, AWAIT THEM WHERE THEY WERE ──
      //
      // PERF 2026-08-23. Getting the table list on screen took SIX sequential
      // round trips after the club row: member+diamonds, union row, union
      // clubs, member count, live count, then finally tables. Measured against
      // production the queries themselves are ~9ms; the wait is almost
      // entirely network latency, ~150-250ms per trip wired and 250-400ms on
      // mobile. That is 1-1.5s wired and 2-3s on mobile of pure waiting, more
      // than every remaining byte on the boot path combined.
      //
      // Neither of these two depends on the auth/membership chain they were
      // queued behind - both need only resolvedId - so they are started here
      // and awaited unchanged below. Nothing about the order of state updates
      // moves; only the network overlaps.
      //
      // The rejection handlers matter: a hoisted promise that rejects before
      // its await would otherwise surface as an unhandled rejection. Shaping
      // the failure as { data|count: null, error } keeps the existing
      // fail-open handling at each await site exactly as it was.
      const unionRowPromise = supabase
        .from('union_clubs')
        .select('union_id')
        .eq('club_id', resolvedId)
        .limit(1)
        .maybeSingle()
        .then(
          (r) => {
            if (!r.error) {
              recentUnionLookups.set(resolvedId, {
                unionId: r.data?.union_id ?? null,
                expiresAt: Date.now() + UNION_LOOKUP_TTL_MS,
              });
            }
            return r;
          },
          (error) => ({ data: null, error })
        );
      const trackedUnionRowPromise: Promise<UnionLookupResult> = Promise.resolve(unionRowPromise);
      inFlightUnionLookups.set(resolvedId, trackedUnionRowPromise);
      void trackedUnionRowPromise.finally(() => {
        if (inFlightUnionLookups.get(resolvedId) === trackedUnionRowPromise) {
          inFlightUnionLookups.delete(resolvedId);
        }
      });

      /* Standalone clubs need a live member count (clubs.member_count is
         denormalised and goes stale).

         THIS USED TO BE A DIRECT club_members COUNT, described here as "one
         cheap indexed count". It was neither cheap nor correct.

         NOT CORRECT: club_members has four permissive SELECT policies, and a
         viewer who is not a member, admin, owner or union overseer of this club
         matches none of them. So the count they got back was 0 - for a club
         with 588 active members. That is the same defect ClubsService.ts
         records on 2026-07-24 ("the featured Shark Club card showed 1 member
         for a 578-member club"); it was fixed for the featured card and left
         here. The `liveCount > 0` guard below is what stopped it being visible
         as a literal zero - a stale number was shown instead - so it degraded
         quietly rather than loudly, which is why it survived.

         NOT CHEAP: measured on production as the club owner, who can see all
         588 rows, the RLS filter evaluates a SECURITY DEFINER function per row:

           direct count ................. 204.61 ms
           fn_get_club_member_count ......  0.55 ms

         and pg_stat_statements had that statement shape at a 253 ms mean over
         591 calls, 1,882 ms at worst.

         fn_get_club_member_count is SECURITY DEFINER with a pinned search_path,
         so it answers the question the page is actually asking - how many
         members does this club have - rather than how many of them this viewer
         is allowed to enumerate. */
      const liveMemberCountPromise = supabase
        .rpc('fn_get_club_realtime_member_count', { p_club_id: resolvedId })
        .then(
          (r) => r,
          (error) => ({ data: null, error })
        );

      /* Not destructured. `getAuthUser()` resolving to undefined - which it
         does on an auth error - made this a TypeError ("Cannot destructure
         property 'user' of undefined"), caught by the outer try AFTER the
         club had been set but BEFORE tables and tournaments were, so a
         perfectly healthy club rendered empty behind a "Failed To Load Club
         Data" toast. */
      const authRes = await getAuthUser();
      const authUser = authRes?.data?.user ?? null;
      if (!authUser) {
        if (getIsMounted && !getIsMounted()) return;
        /**
         * ONLY ON POSITIVE EVIDENCE (Dan 2026-08-28 round 2) — the same rule
         * the union cascade below already follows, applied to the two checks
         * that were still bouncing on failure.
         *
         * `failed` means the auth read TIMED OUT or threw; it does not mean
         * there is no user. `loadClubData` re-runs on tab refocus, on a
         * realtime resubscribe and on a 90-second interval, and this page
         * stays mounted in a parked lobby tab for the whole session — so a
         * single blip while the player was heads-up in a hand navigated the
         * whole app to /invite, collapsed MultiTablePage to display:none, and
         * left them staring at a "Join This Club" page while their tables
         * dealt on invisibly behind it. Nobody clicked anything.
         *
         * Do nothing and let the next scheduled load answer the question.
         */
        if ((authRes as { failed?: boolean } | null)?.failed) return;
        bounceToInvite();
        return;
      }
      if (authUser) {
        if (getIsMounted && !getIsMounted()) return;
        setCurrentUserId(authUser.id);
        setIsOwner(clubData.owner_id === authUser.id);

        /* The viewer's ROLE is the only thing this read is for. It used to
           also fetch a chip balance and a diamond balance into a `wallet`
           state that nothing in this file ever read - DynamicWallet fetches
           its own - so every club load paid for a DiamondService round trip
           whose answer went straight into the bin. */
        /* Skipped outright for an automatic-membership arena: there is no
           `club_members` row to find, the entitlement is already verified, and
           this read re-runs on every refocus, every realtime resubscribe and a
           90 second interval. A resolved empty answer keeps the branches below
           on their existing paths without a round trip. */
        const memberResult = automaticMembershipRef.current
          ? { data: null, error: null }
          : await supabase
              .from('club_members')
              .select('role, status, chip_balance')
              .eq('club_id', resolvedId)
              .eq('user_id', authUser.id)
              .maybeSingle();

        /* Same rule as the fast path above: eviction requires PROOF, never a
           failed read. `memberResult.error` was discarded here, so any
           query-level failure read as "not a member" and bounced a real
           member to the invite screen mid-session (2026-08-28 audit).

           This load is not mount-only — it re-runs on tab refocus, on a
           realtime resubscribe and on a 90-second interval, and in the in-tab
           lobby this page never unmounts. So the failure window was the whole
           session, including while the player was seated: one blip and the
           app navigated to /invite, collapsing the table container mid-hand.
           `bounceToInvite` is the embedded-aware exit; see its definition. */
        if (memberResult.error) {
          reportError(memberResult.error, 'ClubHomePage.membership_unreadable', {
            clubId: resolvedId,
          });
        } else if (
          !automaticMembershipRef.current &&
          (!memberResult.data ||
            !['active', 'approved'].includes((memberResult.data as any).status))
        ) {
          if (getIsMounted && !getIsMounted()) return;
          bounceToInvite();
          return;
        }

        if (memberResult.data) {
          if (getIsMounted && !getIsMounted()) return;
          setUserRole(memberResult.data.role || 'member');
          const chipBal = Number((memberResult.data as { chip_balance?: unknown }).chip_balance);
          if (Number.isFinite(chipBal)) setClubMemberBalance(chipBal);
        }
      }

      /**
       * THE UNION -> CLUB CASCADE (rebuilt 2026-08-23)
       *
       * Dan: "the mtt, spins and heads up tournaments keep breaking and not
       * displaying correctly. Sometimes it displays, then it disappears."
       *
       * Everything below forks on `unionId`. With it, a union club lists its
       * own private games PLUS every union game (138 games, 35 of them MTTs).
       * Without it, the same club lists only what it owns - and a union club
       * owns almost nothing, so the MTT tab reads "Nothing Here On This Tab"
       * while 138 games are running one join away.
       *
       * That fork hung on ONE `union_clubs` read whose catch treated FAILURE
       * exactly like ABSENCE. A timeout, a 500, an RLS hiccup - any of them
       * silently demoted the club to standalone and emptied the lobby. The
       * database has been timing statements out under load all day, so this
       * fired often enough for Dan to watch the board appear and vanish.
       *
       * A club's union membership changes approximately never, so the answer
       * is resolved from three independent sources and only ever downgraded
       * on POSITIVE evidence of absence:
       *
       *   1. the union_clubs row          (authoritative)
       *   2. clubs.union_id               (already on the row we just fetched
       *                                    - no extra round trip)
       *   3. the last answer we cached    (survives a blip entirely)
       *
       * Standalone is concluded only when a query SUCCEEDS and returns
       * nothing, and nothing is cached. Anything else keeps the last known
       * good scope, because showing a union club its union is right far more
       * often than showing it an empty room.
       */
      const unionCacheKey = `ca_union_of_${resolvedId}`;
      let unionCacheReadable = true;
      const readCachedUnion = (): string | null => {
        try {
          return sessionStorage.getItem(unionCacheKey) || null;
        } catch {
          unionCacheReadable = false;
          return null;
        }
      };
      const cacheUnion = (id: string | null) => {
        try {
          if (id) sessionStorage.setItem(unionCacheKey, id);
          else sessionStorage.removeItem(unionCacheKey);
        } catch {
          /* storage unavailable */
        }
      };

      // Check if this club is inside a union
      let unionId: string | null = null;
      let unionClubIds: string[] = [resolvedId];
      /* What clubData.member_count ends up measured from on THIS load; the
         level-up celebration refuses to compare across a failed read. */
      let memberCountSource: ClubMemberCountSource = 'row';
      let tournamentScopeConfirmed = false;
      try {
        const { data: ucRow, error: ucErr } = await unionRowPromise;
        if (ucErr) {
          // FAILURE IS NOT ABSENCE. Fall back, in order, to the club row we
          // already hold and then to the last good answer.
          const fallback =
            (clubData as { union_id?: string | null } | null)?.union_id || readCachedUnion();
          if (fallback) {
            unionId = fallback;
            tournamentScopeConfirmed = fallback === clubData.union_id;
            if (getIsMounted && !getIsMounted()) return;
            setIsInUnion(true);
            setUnionIdForCreate(fallback);
            // Deliberately NOT re-querying union_clubs for the sibling ids:
            // clubHomeWaterfall.test.ts forbids an inline read here and is
            // right to - that is how this page got its waterfall back last
            // time. unionClubIds only widens the CASH-table filter; the
            // tournament fork that empties the MTT tab keys on unionId alone.
            // A rare fallback showing club-scoped cash tables is a far smaller
            // wrong than an empty lobby.
          }
        }
        if (!ucErr && !ucRow) {
          // A clean answer of "no row" is still only half the story: the club
          // row itself may name a union (they are written by different paths).
          /**
           * ...AND THE CACHE, which this branch used to ignore.
           *
           * The error branch above falls back to `clubs.union_id` and then to
           * the last good answer. This one stopped at the club row, so a
           * union_clubs read that came back 200 WITH ZERO ROWS demoted a union
           * club to standalone even though the browser was holding the right
           * answer from a minute ago. A clean answer of "no row" is not an
           * error, so nothing else treats it as one.
           *
           * Same rule in both branches now: conclude standalone only on
           * positive evidence from every source, not on the first silent one.
           */
          const fromClubRow =
            (clubData as { union_id?: string | null } | null)?.union_id || readCachedUnion();
          if (fromClubRow) {
            unionId = fromClubRow;
            tournamentScopeConfirmed = fromClubRow === clubData.union_id;
            if (getIsMounted && !getIsMounted()) return;
            setIsInUnion(true);
            setUnionIdForCreate(fromClubRow);
            // Same reasoning as the error branch above: no inline read here.
          } else {
            tournamentScopeConfirmed =
              ucRow === null &&
              clubData.union_id === null &&
              clubData.is_union !== true &&
              unionCacheReadable;
            cacheUnion(null); // genuinely standalone, on positive evidence
            setUnionIdForCreate(null);
          }
        }
        if (!ucErr && ucRow) {
          if (getIsMounted && !getIsMounted()) return;
          setIsInUnion(true);
          unionId = ucRow.union_id;
          tournamentScopeConfirmed = Boolean(unionId);
          setUnionIdForCreate(ucRow.union_id);
          // Remember it: the next load survives a timeout without emptying.
          cacheUnion(ucRow.union_id);

          // Get ALL club IDs in this union + member count in parallel
          const [allUcResult, memberCountResult] = await Promise.all([
            supabase.from('union_clubs').select('club_id').eq('union_id', unionId),
            // A CLUB's own count. Unions re-query below. Same RPC as the
            // standalone path above, for the same two reasons: a direct count
            // is RLS-filtered (0 for a non-member) and ~370x slower.
            supabase.rpc('fn_get_club_realtime_member_count', { p_club_id: resolvedId }),
          ]);

          // Do NOT throw on allUcResult or memberCountResult error.
          // A silent failure here degrades gracefully: unionClubIds defaults
          // to [resolvedId] (showing only club tables) and member_count defaults
          // to the stale DB row value. A throw here crashes the entire lobby!
          if (!allUcResult.error && allUcResult.data && allUcResult.data.length > 0) {
            unionClubIds = allUcResult.data.map((r) => r.club_id);
          }

          /**
           * ...AND A UNION'S MEMBER COUNT IS EVERY CLUB'S, ADDED UP.
           *
           * Dan 2026-08-24: "how can the union only have 328 players but 551
           * players currently playing. The union total is the total of all
           * members in all clubs = total members in the union, even if the
           * same player is in multiple clubs they get counted twice, 3x etc."
           *
           * This page renders unions as well as clubs — `clubs` carries a row
           * with is_union true whose id IS the union id (Midway Union, club_id
           * 55555). The 2026-08-23 fix above made every page count
           * `resolvedId`'s own members, which is right for a club and wrong
           * for a union: it counted the union's own house-club roster, 328,
           * and published it as the whole union. Less than the 551 people
           * playing in it at the time, which is how Dan spotted it.
           *
           * Summed WITHOUT de-duplication, exactly as specified: a player in
           * two clubs is two memberships. That is also what unions.member_count
           * holds (1,172 here = 584 Club JAQK + 588 Shark), so the header and
           * the union record now agree instead of contradicting each other.
           *
           * The union's own house-club row is not in union_clubs and is
           * therefore not counted — it is the union, not a club inside it, and
           * 327 of its 328 members already hold a membership in one of the two
           * real clubs.
           *
           * Fired as its own await AFTER unionClubIds is known, deliberately
           * not blocking the tables/tournaments queries below.
           */
          if (clubData.is_union && unionClubIds.length > 0) {
            /* SUMMED FROM THE SECURITY DEFINER RPC, not counted off the table.
               A direct count here is RLS-filtered, and the filter does not
               remove a club from the sum - it removes ROWS, so the union total
               silently becomes "members of this union that I personally may
               enumerate". Measured for a real admin of one of the two clubs,
               who can see both rows in union_clubs and therefore reaches this
               block:

                 union header showed ....... 593
                 truth ..................... 1,172   (584 JAQK + 588 Shark)
                 fn_batch_club_member_counts 1,172

               That is the same number Dan caught being wrong on 2026-08-23
               ("less than the 551 people playing in it at the time"). The fix
               then corrected WHICH clubs get counted; it could not have fixed
               this, because the count itself was never the union's - it was
               the viewer's view of it.

               Still summed WITHOUT de-duplication, exactly as specified above:
               the RPC returns one row per club and a player in two clubs is two
               memberships, which is what unions.member_count holds. */
            const { data: perClub, error: perClubErr } = await supabase.rpc(
              'fn_batch_club_realtime_member_counts',
              {
                p_club_ids: unionClubIds,
              }
            );
            // ROUND 9 (2026-08-29): keeping the previous count on a failed
            // read is the right fallback; doing it silently is not. The
            // header quietly showing a stale union total is the exact shape
            // Dan caught on 2026-08-23.
            if (perClubErr) {
              reportError(perClubErr, 'ClubHomePage.union_member_counts_read_failed');
            }
            const unionMembers = Array.isArray(perClub)
              ? perClub.reduce(
                  (sum: number, row: { member_count: number | string }) =>
                    sum + Number(row.member_count ?? 0),
                  0
                )
              : null;
            if (getIsMounted && !getIsMounted()) return;
            if (unionMembers != null && Number.isFinite(unionMembers)) {
              setClub((prev) => (prev ? { ...prev, member_count: unionMembers } : prev));
              // The level badge is derived from clubData further down; keep the
              // two from disagreeing the way the header and the record did.
              clubData.member_count = unionMembers;
              memberCountSource = 'union-total';
            } else {
              memberCountSource = 'fallback';
            }
          }

          /**
           * A CLUB'S MEMBER COUNT IS ITS OWN (Dan, 2026-08-23).
           *
           * "club jaqk doesn't have 1172 players" - and it does not: it has
           * 584. 1,172 was Club JAQK plus Shark Club, because a union club
           * used to be shown the whole union's membership. Shark then read
           * 1,172 as well, and the two clubs were indistinguishable.
           *
           * It also FLIPPED. Dan: "bounces back and forth from 1172 players to
           * 588." get_club_home answered with one number and this block with
           * the other, and whichever landed last won - the same two-writers,
           * one-rule shape as the lobby scope bug earlier today. There is one
           * rule now, stated in both places: count this club's members.
           *
           * The union-wide re-query that used to sit here was also AWAITED IN
           * SERIES, ahead of the tables and tournaments queries, so the games
           * waited on a number nobody wanted.
           */
          const unionPathCount =
            memberCountResult.data == null ? null : Number(memberCountResult.data);
          if (unionPathCount != null && Number.isFinite(unionPathCount) && !clubData.is_union) {
            if (getIsMounted && !getIsMounted()) return;
            setClub((prev) => (prev ? { ...prev, member_count: unionPathCount } : prev));
          }
        }
      } catch (e) {
        reportError(e, 'ClubHomePage.setClub');
        // Query error — fail-open for standalone clubs
      }

      // ── Fix: Live member count for standalone clubs (not in a union) ──
      // Without this, standalone clubs display the stale clubs.member_count value
      if (!unionId) {
        try {
          const { data: liveCountRaw } = await liveMemberCountPromise;
          // bigint over PostgREST can arrive as a JSON number or a string.
          const liveCount = liveCountRaw == null ? null : Number(liveCountRaw);

          if (liveCount != null && Number.isFinite(liveCount) && liveCount > 0) {
            if (getIsMounted && !getIsMounted()) return;
            setClub((prev) => (prev ? { ...prev, member_count: liveCount } : prev));
            // Also update clubData so the level calculation below uses the live count
            clubData.member_count = liveCount;
            memberCountSource = 'live';
          } else {
            memberCountSource = 'fallback';
          }
        } catch (e) {
          reportError(e, 'ClubHomePage.setClub');
          // Fall back to denormalized clubs.member_count
          memberCountSource = 'fallback';
        }
      }

      // ── Batch: tables + tournaments + BBJ in parallel ──
      // Build table query: use union_id for union clubs, club_id for standalone
      // KILL POTS (kill-v1): kill_mode and kill_threshold_bb feed the Kill /
      // Half Kill medallion and the LIMIT tab's Kill Pot chip. get_club_home's
      // first paint does not carry them, and the chip reads that as "cannot
      // tell", never as "no".
      const tableQuery = supabase
        .from('tables')
        .select(
          'id, name, game_variant, stakes, current_players, max_players, status, small_blind, big_blind, min_buy_in, max_buy_in, settings, created_at, run_it_twice, run_it_twice_enabled, allow_run_it_twice, insurance_enabled, straddle_enabled, straddle_type, auto_utg_straddle, bomb_pot_enabled, bomb_pot_frequency, bomb_pot_double_board, bomb_pot_board_count, bomb_pot_trigger_mode, bomb_pot_interval_seconds, bomb_pot_variant, bomb_pot_ante_multiplier, bomb_pot_ante_fixed, ante_enabled, big_blind_ante_enabled, ante, seven_deuce_enabled, seven_deuce_amount, time_bank_enabled, all_in_or_fold, club_id, union_id, is_private, is_featured, is_vip_only, label_as_new, hide_club_name, cap_enabled, cap_bb, no_rathole, pineapple_holdem, is_anonymous, restrict_observers, nit_game, career_percent_min, maintain_percent_min, maintain_hands, cluster_id, role, main_index, lifecycle, kill_mode, kill_threshold_bb, cluster:cash_games!tables_cluster_id_fkey(template_name, must_move, state, enabled, cluster_mode, handedness, rules_profile:ruleset_snapshot->>rules_profile)'
        );
      // ONE rule, applied. Union clubs see the UNION's tables plus their OWN
      // private games; another club's private game is never visible.
      applyClubScope(tableQuery, {
        clubId: resolvedId,
        unionId,
        siblingClubIds: unionClubIds,
      });
      // P1-1: mirror TableService cash-lobby filters on BOTH branches (chained
      // on the shared builder). Without status/tournament filters and a limit,
      // this pulled tens of thousands of closed/tournament rows and buried the
      // real cash tables. Exclude closed + tournament tables and cap the result.
      tableQuery
        .eq('is_deleted', false)
        /* belongsInTableList (the realtime admission rule above) drops BOTH
           'closed' and 'deleted'. The fetch only dropped 'closed', so a
           status='deleted' row would load on first paint and then be refused
           by realtime - the two lists disagreeing, which is precisely what
           that rule exists to prevent. No such row exists today; this keeps
           it that way. */
        /* THE VALUE IS A POSTGREST GROUP, NOT A JS ARRAY (Dan 2026-08-23).
           `.not(col, 'in', value)` interpolates the value straight into
           `not.in.<value>`, so an array stringifies to `not.in.closed,deleted`
           and PostgREST answers PGRST100 -- "failed to parse filter". A 400
           here is total: the whole cash list comes back null, so EVERY club
           lobby, union or standalone, shows zero tables while dozens are
           running. Measured on production 2026-08-23 from Club JAQK: 400 with
           the array, 200 with 44 tables the moment the filter was rewritten.
           The group form below is what `.in()` builds for itself. */
        .not('status', 'in', '("closed","deleted")')
        .is('tournament_id', null)
        /* A LIVE GAME MUST NEVER BE TRUNCATED AWAY (2026-09-02). See the note
           on TableService.getClubTables: ordering by created_at alone under
           the 200-row cap hid 41 of Deep Stack Society's 51 running tables,
           and this page then ran every filter tab client-side over the
           truncated list, so PLO/NLH/etc each read as an empty club. */
        .order('current_players', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(QUERY_LIMITS.LIST);

      // Union governance (2026-08-19): for union clubs the club-scoped query
      // returns ONLY the club's own PRIVATE tournaments; every union-visible
      // tournament comes from the union-scoped query below. Standalone clubs
      // keep the original club_id scoping.
      //
      // The tail from is_rebuy on (2026-09-22) feeds the tournament trait chips
      // and medallions (the trait predicates in utils/tournamentFilters): the
      // chip-purchase RPC gates on is_rebuy, is_reentry and add_on_available.
      // rebuy_cost and addon_cost are deliberately not here: they are prices,
      // not evidence of either trait, and nothing on the board reads them. This
      // read REPLACES the fast path's rows, so is_xmtt and union_id, which only
      // get_club_home carried, vanished from the board here until now.
      const tournamentHorizon = lobbyQueryHorizonIso();
      const clubTournamentQuery = (after: string | null) => {
        const query = supabase
          .from('tournaments')
          /* The arena embed (#5050) says which asset each event is drawn in, so
           a Diamond Spin's card can advertise its own table's top
           (withDiamondSpinCeilings below). */
          .select(
            'format_contract, id, name, game_type, buy_in_amount, buy_in_fee, guaranteed_prize, start_time, status, current_players, max_players, starting_chips, club_id, tournament_type, satellite_target_id, satellite_target, variant, table_size, min_players, satellite_seats, late_reg_mins, late_reg_levels, rebuy_levels, prize_pool_finalized, started_at, current_level, blind_structure, level_started_at, spin_multiplier, prize_pool, is_bounty, bounty_amount, is_pko, is_mystery_bounty, is_pinned, is_vip_only, label_as_new, hide_club_name, is_rebuy, is_reentry, add_on_available, addon_from_start, addon_period_started_at, addon_period_ends_at, on_break, break_ends_at, synchronized_breaks, is_private, is_xmtt, union_id, blind_speed, ' +
              TOURNAMENT_ARENA_EMBED,
            { count: 'exact' }
          )
          // Joinable-only (Dan 2026-08-15, round 2 of the silent-join fix): the
          // COMPLETED-only exclusion let all 6,669 CANCELLED tournaments
          // through, and this page -- /clubs/:clubId, the one the featured
          // club card opens -- kept serving a cancelled April Sit&Go as a
          // joinable 6/6 card after TournamentService was fixed, because it
          // runs its own query rather than the service. Same rule as the
          // service now: a lobby lists what can be ENTERED.
          .in('status', LOBBY_TOURNAMENT_STATUSES)
          /* THE BOARD IS A WINDOW, AND THE CAP IS NOT A WINDOW (Dan 2026-08-26).
           This query had no time bound at all, so the only thing deciding what
           reached the lobby was `.limit(200)` ordered by start_time ASCENDING
           -- and a RUNNING event's start_time is in the PAST, so it sorts
           FIRST. With 93 running spins on this club the cap was already eating
           into the future card, and publishing 48 hours of MTTs instead of 24
           would have made that the normal state: the fix for "not enough
           events" would have quietly deleted the ones furthest out. Bounding
           the query by the longest window the rules allow (6 days) bounds
           the schedule. Read every page inside that window below. */
          .lte('start_time', tournamentHorizon)
          .order('id', { ascending: true })
          // Each request remains bounded; the complete chain has a 10,000-row ceiling.
          .limit(QUERY_LIMITS.MODERATE);
        // THE SAME rule, THE SAME shape as the cash-table query above.
        //
        // This used to be two queries: one for the club's own private games and
        // a second, conditional one for the union's. That asymmetry is how both
        // of this lobby's scope bugs hid - the tournament path simply looked
        // different enough from the table path that a fix to one did not
        // obviously apply to the other, and on 2026-08-23 the union branch was
        // found missing from the tournament side of get_club_home while the
        // table side had been fixed. One query now, one rule, one shape.
        applyClubScope(query, {
          clubId: resolvedId,
          unionId,
          siblingClubIds: unionClubIds,
        });
        if (after !== null) query.gt('id', after);
        return query;
      };

      const tournamentRevisionAtRead = tournamentRevisionRef.current;
      const [tableResult, clubTournamentResult, bbjResult] = await Promise.all([
        tableQuery,
        readTournamentLobbyWindow(async (after) => {
          const result = await clubTournamentQuery(after);
          // The generated client cannot type the existing arena relationship embed.
          return { ...result, data: result.data as unknown as TournamentData[] | null };
        }),
        (async () => {
          try {
            /* The third jackpot read. An arena pays no rake and banks no
               pool, so this one asks for a row that cannot exist there;
               the other two were closed on 2026-09-11 and this one was
               missed because it is inlined in a Promise.all rather than
               named like the feeds. */
            if (automaticMembershipRef.current) return { data: null, error: null };
            // BUGFIX: resolve the CORRECT BBJ pool. Union clubs contribute to the
            // UNION pool (that's the one that grows); a club-level pool row may exist
            // but is stale. Fetch by union_id when in a union, else club_id.
            const q = supabase.from('bbj_pools').select('id, main_balance');
            if (unionId) {
              return await q.eq('union_id', unionId).eq('status', 'active').limit(1).maybeSingle();
            } else {
              return await q
                .eq('club_id', resolvedId)
                .eq('status', 'active')
                .limit(1)
                .maybeSingle();
            }
          } catch (e) {
            reportError(e, 'ClubHomePage.async');
            return { data: null, error: null };
          }
        })(),
        // The separate union tournament query is GONE: applyClubScope above
        // already returns union-owned games and this club's private ones in a
        // single round trip. Two queries meant two failure modes, and the one
        // that mattered - the union query timing out - emptied every
        // tournament tab while the club query quietly succeeded with nothing.
      ]);

      if (getIsMounted && !getIsMounted()) return;

      // From here the authoritative data is in hand; the fast path above must
      // not paint after this point (it would replace fresher rows with the
      // snapshot it fetched a moment earlier).
      lobbyPainted = true;

      const tableData = tableResult.data;
      const tablesRead = !tableResult.error && Array.isArray(tableData);
      let tournamentsRead = false;
      /* The chain's rows with the game embed flattened (below); what the
         board and the boot cache both receive. */
      let flattenedTables: TableData[] = [];
      /* Keep the last good list when the query fails rather than blanking the
         lobby -- but SAY SO. The malformed filter above 400'd on every load
         for hours and nothing anywhere reported it, because a swallowed error
         and an empty club look identical on screen. */
      if (tableResult.error) {
        reportError(tableResult.error, 'ClubHomePage.tablesQueryFailed');
      } else if (tableData) {
        /* THE CHAIN SELECT KEEPS THE GAME COLUMNS (2026-09-05). get_club_home
           (the fast path, R10) paints cluster_players / cluster_tables /
           cluster_must_move / cluster_template / cluster_state on a Main 1
           row; this authoritative read cannot compute those aggregates, and
           replacing the rows wholesale dropped them ~300 ms after first
           paint - the feeder and Main 2 rows leaked back onto the board and
           the style filter went empty. The chain now selects the cluster
           identity columns itself (so the hidden-member rule holds even when
           the fast path never ran) and OVERLAYS what it carries onto the rows
           on screen, leaving the game-wide figures the fast path put there.
           Rows the chain does not return are removed: it is the authority on
           which tables exist. */
        /* THE CHAIN CARRIES THE GAME ROW ITSELF (2026-09-09, must-move audit).
           `cluster:cash_games(...)` is the FK embed, so the style, the mode
           and - new - `enabled` come from the authority on every load, not
           only from a fast path that does not run on a warm reload. The
           game-wide figures are not read from anywhere any more: the board
           derives them from its own rows (withClusterFigures, one definition
           with fn_cash_cluster_census). An embed the RLS withheld is left
           undefined so mergeFastRows keeps what is already on screen. */
        const flattened = (tableData as Array<Record<string, unknown>>).map((r) => {
          const { cluster: game, ...rest } = r as {
            cluster?: {
              template_name?: string | null;
              handedness?: number | null;
              must_move?: boolean | null;
              state?: string | null;
              enabled?: boolean | null;
              cluster_mode?: string | null;
              rules_profile?: string | null;
            } | null;
          } & Record<string, unknown>;
          if (!game || typeof game !== 'object') return rest;
          return {
            ...rest,
            cluster_template: game.template_name ?? null,
            cluster_handedness: game.handedness ?? null,
            cluster_must_move: game.must_move ?? null,
            cluster_state: game.state ?? null,
            cluster_enabled: game.enabled ?? null,
            /* LIGHTNING PHASE 6: the Cluster's mode, so a Lightning game's
               card says LIGHTNING LIVE and its door is the Lightning route. */
            cluster_mode: game.cluster_mode ?? null,
            /* A Classic game never moves its players (Dan 2026-10-24); the
               profile keeps the Madness stand-in's MUST MOVE card. */
            cluster_rules_profile: game.rules_profile ?? null,
          };
        });
        flattenedTables = flattened as unknown as TableData[];
        setTables((prev) => {
          const incoming = new Set(flattened.map((r) => String(r.id)));
          const kept = prev.filter((r) => incoming.has(String(r.id)));
          return mergeFastRows(kept, flattenedTables);
        });
        // The board was read again: the noted-players filter, if on, follows.
        setBoardReadSeq((seq) => seq + 1);
      }
      const tableCapped = (tableData?.length ?? 0) >= QUERY_LIMITS.LIST;

      // SWR: cache club + tables for instant display on revisit
      if (clubId && clubData) {
        setClubHomeCache(clubId, { club: clubData, tables: flattenedTables });
      }
      hasDataRef.current = true;

      // Merge club tournaments + XMTT tournaments (now just club tournaments due to scope rule)
      if (clubTournamentResult.error) {
        reportError(clubTournamentResult.error, 'ClubHomePage.Club_tournaments_failed');
        toast.error('Tournament Schedule Could Not Be Loaded Completely');
      }

      if (!clubTournamentResult.error && Array.isArray(clubTournamentResult.data)) {
        /* A Diamond Spin advertises the top of the table its creation pinned;
           a board with no Diamond Spin on it asks nothing (diamondSpinCeilings). */
        const allTournaments: TournamentData[] = reconcileTournamentLobbyRead(
          await withDiamondSpinCeilings([
            /* The cast is the arena embed's: the generated types carry no
             relationship names, so the typed client cannot resolve the join
             (TournamentService.getTournaments makes the same one). */
            ...(clubTournamentResult.data as unknown as TournamentData[]),
          ]),
          tournamentReadChangesRef.current,
          tournamentRevisionAtRead
        );
        if (getIsMounted && !getIsMounted()) return;

        // The warm fast path cannot remove old rows. A confirmed empty read
        // may do so, but a failed or cache-only scope cannot prove absence.
        listsPaintedRef.current = true;
        if (allTournaments.length > 0) {
          setTournaments(allTournaments);
          tournamentsRead = true;
        } else if (!tournamentScopeConfirmed) {
          reportError(
            new Error(
              `[ClubHomePage] cannot confirm empty tournaments with unresolved scope (unionId=${unionId ?? 'null'})`
            ),
            'ClubHomePage.emptyTournamentOverwrite'
          );
        } else {
          setTournaments(allTournaments);
          tournamentsRead = true;
        }
        // Keep the latest change per row until scope reset: the independent
        // first-paint RPC may still finish after this complete read.
      }
      // A failed or unconfirmed half is not a loaded list; the next load retries.
      if (tablesRead && tournamentsRead) setGameListsLoaded(true);
      // The tournament window is complete or failed; only cash retains a row cap.
      setCountsCapped(tableCapped);

      // BBJ jackpot. Number() is load-bearing, not cosmetic: main_balance is
      // numeric(14,2) and arrives as the STRING "10500.67". Assigning it raw
      // put a string into a number-typed state, which failed a `typeof
      // poolAmount === 'number'` ownership check downstream and left two
      // surfaces disagreeing about who owned the value. The component that
      // check lived in (BBJTicker) was deleted on 2026-09-12 for being mounted
      // nowhere; the coercion stays, because every reader of this state still
      // expects a number and the string is what the database actually sends.
      if (bbjResult?.data && !(bbjResult as any).error) {
        if (Array.isArray(bbjResult.data)) {
          let sum = 0;
          let unionPoolId = null;
          for (const row of bbjResult.data) {
            const bal = Number(row.main_balance);
            if (Number.isFinite(bal)) sum += bal;
            // Prefer the first pool ID we find (or we could specifically find the union's)
            if (!unionPoolId) unionPoolId = row.id;
          }
          setJackpotAmount(sum);
          setBbjPoolId(unionPoolId);
        } else {
          const initial = Number((bbjResult.data as any)?.main_balance);
          setJackpotAmount(Number.isFinite(initial) ? initial : 0);
          setBbjPoolId((bbjResult.data as any)?.id || null);
        }
      }

      /* An `activeTables` count was computed here on every load and passed to
         nothing - the club level below is derived server-side from the
         hierarchy thresholds on the club row. */

      // Club Level Is A Pure Member-Count Fact. Never call the legacy dual-axis
      // recompute here: that formula can level up a one-member club from its
      // owner/admin hierarchy and produce a false celebration.
      const levelInfo = getClubLevelInfoFromMembers(clubData.member_count || 0);
      if (getIsMounted && !getIsMounted()) return;

      /* Level-up celebration, decided OUTSIDE the updater.
         A state updater must be pure. React 19 double-invokes updaters in
         StrictMode and may replay them on a discarded render, so the toast
         and the haptic fired twice - and the celebration is also exactly the
         kind of side effect that must not depend on how many times React
         chooses to call a reducer. `clubLevelRef` holds the last COMMITTED
         level, which is the honest thing to compare against.
         Title Case and no em dash, per the popup rule. */
      const previousLevel = clubLevelRef.current;
      const celebrateLevelUp = shouldCelebrateClubLevelUp(
        previousLevel ? { level: previousLevel.level, source: clubLevelSourceRef.current } : null,
        { level: levelInfo.level, source: memberCountSource }
      );
      clubLevelSourceRef.current = memberCountSource;
      if (celebrateLevelUp) {
        toast.success(`Level Up: Your Club Reached Lv.${levelInfo.level}, ${levelInfo.tierLabel}`);
        haptic.success();
      }
      setClubLevel(levelInfo);
    } catch (error: any) {
      if (!getIsMounted()) return;
      reportError(error, 'ClubHomePage.Error_loading_club_data');
      /* error.message on a PostgREST failure is text like "JSON object
         requested, multiple (or no) rows returned" - Title-Cased by the toast
         layer and shown to a player. The raw text is on the reportError above,
         which is where it is useful. */
      toast.error('Failed to load club data');
    } finally {
      // A previous club's finally must not unlock the current club's request.
      if (loadToken === loadTokenRef.current) {
        loadingRef.current = false;
        if (getIsMounted()) {
          setLoading(false);
          if (reloadPendingRef.current) loadClubDataRef.current();
        }
      }
    }
  };

  // Which halves of the lobby the chosen type can produce. Derived once so the
  // filters, the status row and the empty state cannot disagree about it.
  const showsCash = gameSection === 'cash' && (gameType === 'ALL' || CASH_TYPES.includes(gameType));
  const showsTournaments =
    gameSection === 'tournaments' && (gameType === 'ALL' || TOURNAMENT_TYPES.includes(gameType));
  const showTournaments = TOURNAMENT_TYPES.includes(gameType);

  /* THE STAKES MENU COUNTS STYLES (Dan 2026-09-05): games per style on THIS
     tab, from the rows already loaded and BEFORE the style filter - so a
     player who has narrowed the board to Action still reads how many Classic
     and Madness games they are not looking at. One game counts once. */
  /* ONE DEFINITION OF A GAME'S PLAYERS AND TABLES (2026-09-09, must-move
     audit). Every cluster row is stamped with its game's figures derived from
     the rows on this board under fn_cash_cluster_census's own predicate
     (lobbyEntries.withClusterFigures). Nothing else paints those two numbers:
     not the fast path (which does not run on a warm reload), not the chain
     (which keeps the old aggregate), not realtime (which carries one table at
     a time) - so a seat change on the feeder moves the game's row the moment
     its `tables` UPDATE arrives. */
  /* LIGHTNING PHASE 6: the pool state of each Cluster on the board whose
     mode is Lightning. No Cluster is Lightning today, so the list is empty
     and nothing is read. */
  const lightningClusterIds = useMemo(
    () => lightningClusterIdsOf(tables as unknown as LobbyTableRow[]),
    [tables]
  );
  const lightningStates = useLightningLobbyStates(lightningClusterIds);
  const boardTables = useMemo(() => {
    /* Count exactly what is rendered. A cluster row that is not a census
       table is not part of its game (the controller has stopped counting it),
       so it leaves the board here rather than being rendered as a game while
       being excluded from that game's figures - the two-answers shape 5.2 is
       about. A table with no cluster is untouched: it is its own game. */
    const rows = withLightningState(
      (tables as unknown as LobbyTableRow[]).filter((t) => !t.cluster_id || isCensusTable(t)),
      lightningStates
    );
    return withClusterFigures(rows) as unknown as TableData[];
  }, [tables, lightningStates]);

  const filteredTables = useMemo(() => {
    if (!showsCash) return [];
    /* Deliberate shadow: every reference below reads the STAMPED rows, so a
       later edit cannot accidentally filter the unstamped state. */
    const tables = boardTables;

    /* Advanced Filters apply to the tab they were saved on. On ALL there is no
       single tab to read, so they do not apply. Fixed-limit has its own explicit
       Include Limit control and is off by default (owner November 3). */
    const advType = gameType === 'ALL' ? null : (gameType as FilterGameType);
    const advSpec = advType && advType !== 'ALL' ? FILTER_SPECS[advType] : undefined;
    const advValue = advType ? advFilters[advType] : undefined;

    const rows = tables.filter((table) => {
      if (!cashBoardVisible(table as unknown as LobbyTableRow, showEmptyTables)) return false;
      if (gameType !== 'ALL' && cashKind(table) !== gameType) return false;
      if (!cashVariantVisible(table.game_variant, gameType, includeFixedLimit)) return false;

      if (gameType === 'ALL' && cashStatusFilter === 'RUNNING') {
        const status = String(table.status).toUpperCase();
        if (!['RUNNING', 'IN_PROGRESS'].includes(status)) return false;
        if ((cashEntry(table as unknown as LobbyTableRow).players || 0) <= 0) return false;
      }

      // A shared link's game is exempt from the saved filters (linkedGameId).
      if (advSpec && advValue && table.id !== linkedGameId) {
        /* ONE decision function for both halves of the lobby - see
           rowPassesFilter. Applying the fields inline here is what let games,
           format and statuses drift into being collected-but-ignored. */
        const settings =
          typeof table.settings === 'string'
            ? (() => {
                try {
                  return JSON.parse(table.settings) as Record<string, unknown>;
                } catch {
                  return {};
                }
              })()
            : ((table.settings as unknown as Record<string, unknown> | undefined) ?? {});
        if (
          !rowPassesFilter(advSpec, advValue, {
            variant: table.game_variant,
            price: Number(table.big_blind) || 0,
            seats: Number(table.max_players) || 0,
            /* The game's count on its one row (R10); the status chips judge a
               game, never its Main 1. */
            seatsTaken: isClusterFront(table as unknown as LobbyTableRow)
              ? Number(table.cluster_players) || 0
              : Number(table.current_players) || 0,
            game: isClusterFront(table as unknown as LobbyTableRow),
            name: table.name,
            style: cashStyleKeyOf(table as unknown as LobbyTableRow),
            row: table as unknown as Record<string, unknown>,
            settings,
          })
        ) {
          return false;
        }
      }

      return true;
    });

    /* One pure comparator (cashBoardOrder.ts): a stakes sort breaks every
       price tie in canonical variant order on EVERY tab, ALL included (Dan
       2026-10-23); the other sorts keep the Omaha tab's variant groups. */
    const displayedPlayers = new Map(
      rows.map((row) => [row, cashEntry(row as unknown as LobbyTableRow).players || 0])
    );
    return rows.sort(
      cashBoardComparator(sortKey, gameType, (row) => displayedPlayers.get(row as TableData) || 0)
    );
  }, [
    boardTables,
    gameType,
    showsCash,
    sortKey,
    advFilters,
    allStatusFilter,
    linkedGameId,
    showEmptyTables,
    includeFixedLimit,
  ]);

  /**
   * Is the lobby showing less than everything, and why.
   *
   * Three independent things narrow this list: the game-type tab, the search
   * box, and the saved Advanced Filters for that tab. The empty state already
   * had to work this out to explain itself; the result count needs exactly the
   * same answer, so it is computed once here rather than twice in the markup.
   */
  const narrowing = useMemo(() => {
    const fSpec = FILTER_SPECS[gameType as Exclude<FilterGameType, 'ALL'>];
    const fVal = advFilters[gameType as FilterGameType];
    const allStatusFiltered = gameType === 'ALL' && allStatusFilter !== 'ALL';
    const filtered =
      allStatusFiltered ||
      notedFilter.active ||
      Boolean(fSpec && fVal && isFilterActive(fSpec, fVal));
    return {
      fSpec,
      filtered,
      tabbed: gameType !== 'ALL',
      any: filtered || gameType !== 'ALL' || favoritesOnly,
    };
  }, [gameType, advFilters, favoritesOnly, allStatusFilter, notedFilter.active]);

  /**
   * Clear EVERY narrowing at once.
   *
   * Undoing them one at a time means guessing which one was responsible, and
   * the saved Advanced Filters are not visible from the lobby at all. Shared
   * by the result count and the empty state so the two cannot drift into
   * clearing different things.
   */
  const clearAllNarrowing = useCallback(() => {
    haptic.selection();
    /* CLEARING IS A CHOICE TOO, so it persists like every other one. Clearing
       through the in-memory setters alone would have put the board back to
       ALL and then restored the old tab and Favorites state on the next
       visit, which reads as the button not having worked. */
    selectFavoritesOnly(false);
    selectGameType(gameSection === 'tournaments' ? 'MTT' : 'ALL');
    setNotedFilterValue('all');
    setShowEmptyTables(false);
    setAllStatusFilter('ALL');
    if (narrowing.fSpec) {
      const next: FilterStore = {
        ...advFilters,
        [gameType]: emptyFilterValue(narrowing.fSpec),
      };
      setAdvFilters(next);
      if (resolvedClubId) persistAdvFilters(resolvedClubId, next);
    }
  }, [
    narrowing.fSpec,
    advFilters,
    gameType,
    resolvedClubId,
    selectFavoritesOnly,
    setNotedFilterValue,
    selectGameType,
    gameSection,
  ]);

  // Zero matches is a valid saved preference. Only the player's explicit
  // Show All Games action above may clear it.
  const scheduleNow = useSharedSecondTick(showsTournaments);

  /* Player-created strictly link-only Private Heads-Up Matches & Private Spins
     (2026-11-23). Hides other players' private matches from the public board
     and surfaces the current player's own open private matches at the top. */
  const [privateLobbyState, setPrivateLobbyState] = useState<PrivateLobbyVisibilityState>({
    hiddenTournamentIds: new Set(),
    myMatches: new Map(),
    unavailable: false,
  });
  const [privateLobbyTick, setPrivateLobbyTick] = useState(0);
  const [createPrivateFormat, setCreatePrivateFormat] = useState<PrivateMatchFormat | null>(null);
  const [closingPrivateMatchId, setClosingPrivateMatchId] = useState<string | null>(null);
  const privateTournamentIdsKey = useMemo(
    () =>
      tournaments
        .filter((t) => Number(t.max_players ?? 0) <= 3)
        .map((t) => t.id)
        .sort()
        .join(','),
    [tournaments]
  );

  useEffect(() => {
    const scopeClubId = resolvedClubId || club?.id || null;
    if (!currentUserId || !scopeClubId) {
      setPrivateLobbyState({
        hiddenTournamentIds: new Set(),
        myMatches: new Map(),
        unavailable: false,
      });
      return;
    }
    let cancelled = false;
    void readPrivateSeatFirstLobbyState(scopeClubId).then((next) => {
      if (!cancelled) setPrivateLobbyState(next);
    });
    return () => {
      cancelled = true;
    };
  }, [currentUserId, resolvedClubId, club?.id, privateTournamentIdsKey, privateLobbyTick]);

  const allKnownPrivateIds = useMemo(() => {
    const ids = new Set<string>(privateLobbyState.hiddenTournamentIds);
    for (const id of privateLobbyState.myMatches.keys()) ids.add(id);
    return ids;
  }, [privateLobbyState]);

  const isPrivateMatchTab = gameType === 'SNG' || gameType === 'SPIN';

  const offeredPrivateHeadsUpTemplates = useMemo(
    () => extractOfferedPrivateTemplates(tournaments, 'heads_up', allKnownPrivateIds),
    [tournaments, allKnownPrivateIds]
  );

  const offeredPrivateSpinTemplates = useMemo(
    () => extractOfferedPrivateTemplates(tournaments, 'spin', allKnownPrivateIds),
    [tournaments, allKnownPrivateIds]
  );

  const filteredTournaments = useMemo(() => {
    if (!showsTournaments) return [];

    const variant: TournVariant = TOURN_VARIANT_FOR[gameType] ?? 'ALL';
    const advType = gameType === 'ALL' ? null : (gameType as FilterGameType);
    const advSpec = advType && advType !== 'ALL' ? FILTER_SPECS[advType] : undefined;
    const advValue =
      advType && advSpec ? (advFilters[advType] ?? emptyFilterValue(advSpec)) : undefined;

    const stillEnterable = (t: TournamentData) => {
      const status = String(t.status).toUpperCase();
      if (['ANNOUNCED', 'REGISTERING', 'STARTING_SOON'].includes(status)) return true;
      if (['RUNNING', 'LATE_REG', 'LATE_REGISTRATION'].includes(status))
        return tournamentEntryWindowOpen(t, Date.now());
      return false;
    };

    /* Dan 2026-08-24: "WHEN A TOURNAMENT MOVES PAST THE REBUY/ADD-ON PHASE IT
       ENTERS RUNNING, WHERE IT SHOULD STILL DISPLAY AT THE BOTTOM OF THE MTT
       PAGE AS EVENTS THAT ARE RUNNING, WHERE PEOPLE CAN CLICK AND WATCH AND
       SEE THE EVENTS FINISH UP."

       The list used to drop a tournament the instant late registration closed,
       so a club's biggest event of the night vanished from its own lobby at
       the exact moment it got interesting. Being enterable and being worth
       showing are two different questions: this one decides what is LISTED,
       stillEnterable() above still decides what can be JOINED, and the card's
       buttons read that to offer Watch instead of Register.

       They sort to the bottom on their own — compareTournaments already ranks
       RUNNING below anything still open. */
    const isListable = (t: TournamentData) => {
      const status = String(t.status).toUpperCase();
      return [
        'REGISTERING',
        'LATE_REG',
        'LATE_REGISTRATION',
        'STARTING_SOON',
        'RUNNING',
        'IN_PROGRESS',
        // Multi-day, between days: listed (a player looks for tomorrow's Day 2
        // here) but never enterable; stillEnterable() above says no.
        'BAGGED',
      ].includes(status);
    };

    const windowNow = scheduleNow;

    const rows = tournaments.filter((t) => {
      if (privateLobbyState.hiddenTournamentIds.has(t.id) && t.id !== linkedGameId) return false;
      if (!isListable(t)) return false;
      if (
        classifyTournament(t as unknown as LobbyTournamentRow) === 'mtt' &&
        !isCurrentMttScheduleEvent(t, windowNow)
      )
        return false;
      /* 48 HOURS OF CARD, 6 DAYS FOR THE BIG ONES (Dan 2026-08-26). See
         src/utils/tournamentScheduleWindow.ts for the rule and why the server
         spawner had to move first. Anything already under way passes for free
         -- its start time is in the past. */
      if (!isWithinLobbyWindow(t, windowNow)) return false;
      if (!matchesVariant(t, variant)) return false;
      if (gameType === 'SATELLITE' && !isRecordedSatelliteTournament({ ...t })) return false;

      /* Late Reg and Starting Soon used to compare the status to 'LATE_REG'
         and 'STARTING_SOON', which nothing writes, so both chips listed no
         tournament. matchesTournamentSubFilter derives them from the
         late-registration window and the start time. */
      if (gameType === 'ALL' && !matchesAllTabTournamentStatus(t, allStatusFilter, windowNow)) {
        return false;
      }

      // A shared link's game is exempt from the saved filters (linkedGameId).
      if (advSpec && advValue && t.id !== linkedGameId) {
        // The tournament price is the TOTAL a player pays, not the prize half.
        const total = (Number(t.buy_in_amount) || 0) + (Number(t.buy_in_fee) || 0);
        if (
          !rowPassesFilter(advSpec, advValue, {
            variant: t.game_type || t.variant,
            price: total,
            seats: getTournamentEntryCapacity(t) ?? 0,
            // The "Table Size" slider filters on seats at a TABLE, not on the
            // size of the field. Null when the row does not carry it, which
            // skips the range rather than measuring an MTT against 2-9.
            tableSeats: (t as unknown as { table_size?: number | null }).table_size ?? null,
            seatsTaken: Number(t.current_players) || 0,
            status: t.status,
            name: t.name,
            row: t as unknown as Record<string, unknown>,
            settings: {},
          })
        ) {
          return false;
        }
      }

      return true;
    });

    const buyIn = (t: TournamentData) =>
      (Number(t.buy_in_amount) || 0) + (Number(t.buy_in_fee) || 0);
    const cmpBuyIn = (a: TournamentData, b: TournamentData) => buyIn(b) - buyIn(a);
    const cmpBuyInLow = (a: TournamentData, b: TournamentData) => buyIn(a) - buyIn(b);
    const cmpPlayersTourn = (a: TournamentData, b: TournamentData) =>
      (b.current_players || 0) - (a.current_players || 0);
    const cmpNameTourn = (a: TournamentData, b: TournamentData) =>
      (a.name || '').localeCompare(b.name || '');

    switch (sortKey) {
      case 'stakes_high':
        return rows.sort((a, b) => cmpBuyIn(a, b) || cmpPlayersTourn(a, b) || cmpNameTourn(a, b));
      case 'stakes_low':
        return rows.sort(
          (a, b) => cmpBuyInLow(a, b) || cmpPlayersTourn(a, b) || cmpNameTourn(a, b)
        );
      case 'players':
        return rows.sort((a, b) => cmpPlayersTourn(a, b) || cmpBuyIn(a, b) || cmpNameTourn(a, b));
      case 'starting_soon': {
        const at = (t: TournamentData) => {
          // Seat-first games start on fill, not their recycler's stored timestamp.
          if (isSeatFirstTournament(t)) return Infinity;
          const ms = new Date(t.start_time).getTime();
          return Number.isFinite(ms) ? ms : Number.MAX_SAFE_INTEGER;
        };
        return rows.sort((a, b) => {
          const ea = stillEnterable(a) ? 0 : 1;
          const eb = stillEnterable(b) ? 0 : 1;
          if (ea !== eb) return ea - eb;
          return at(a) - at(b) || cmpBuyIn(a, b) || cmpPlayersTourn(a, b) || cmpNameTourn(a, b);
        });
      }
      case 'recommended':
      default:
        return rows.sort(
          (a, b) =>
            tournamentOpenFirst(a, b) ||
            cmpBuyIn(a, b) ||
            cmpPlayersTourn(a, b) ||
            cmpNameTourn(a, b)
        );
    }
  }, [
    tournaments,
    gameType,
    showsTournaments,
    sortKey,
    advFilters,
    allStatusFilter,
    linkedGameId,
    scheduleNow,
    privateLobbyState.hiddenTournamentIds,
  ]);

  /**
   * Tables this player already holds an active place in the queue for.
   *
   * Loaded once per club visit rather than per card: a lobby renders up to
   * ~170 cards, and asking each one whether it is waitlisted would be ~170
   * round trips to answer a question one query answers for all of them.
   */
  const [waitlistedTableIds, setWaitlistedTableIds] = useState<Set<string>>(new Set());
  const [waitlistActionBusy, setWaitlistActionBusy] = useState(false);
  const waitlistActionBusyRef = useRef(false);

  useEffect(() => {
    if (!currentUserId) {
      setWaitlistedTableIds(new Set());
      return;
    }
    let cancelled = false;
    const load = () => {
      waitlistService
        .myWaitlists()
        .then((rows) => {
          if (!cancelled) setWaitlistedTableIds(new Set(rows.map((r) => r.tableId)));
        })
        .catch((e) => reportError(e, 'ClubHomePage.loadMyWaitlists'));
    };

    load();

    const unsub = masterBus.subscribeDebounced('WAITLIST_CHANGED', load, 300);

    // Re-query when tab regains focus — a player seated from the waitlist while
    // browsing another tab sees stale badges until they switch back. This clears
    // them the moment the page becomes visible again.
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onVisibilityChange);

    return () => {
      cancelled = true;
      unsub();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pageshow', onVisibilityChange);
    };
  }, [currentUserId]);

  const handleWaitlistToggle = useCallback(
    async (tableId: string, joining: boolean): Promise<boolean> => {
      if (waitlistActionBusyRef.current) return false;
      if (!currentUserId) {
        toast.error('Sign In To Join A Waitlist');
        return false;
      }
      waitlistActionBusyRef.current = true;
      setWaitlistActionBusy(true);
      haptic.selection();
      /* Optimistic, then reconciled. The button is on a card in a long grid
         and the round trip is not instant; leaving it unchanged until the
         server answers reads as a dead tap and invites a second one, which
         would toggle it straight back. */
      setWaitlistedTableIds((prev) => {
        const next = new Set(prev);
        if (joining) next.add(tableId);
        else next.delete(tableId);
        return next;
      });

      try {
        if (joining) {
          const entry = await waitlistService.joinWaitlist(tableId);
          if (!entry) throw new Error('Could not join the waitlist');
          const pos = await waitlistService.getPosition(tableId);
          toast.success(
            pos && pos.position > 0
              ? `Added To The Waitlist. You Are Number ${pos.position} In Line.`
              : 'Added To The Waitlist.'
          );
        } else {
          const left = await waitlistService.leave(tableId);
          if (!left) throw new Error('Could not leave the waitlist');
          toast.success('Removed From The Waitlist.');
        }
        return true;
      } catch (e) {
        // Put the button back where it was; the queue did not change.
        setWaitlistedTableIds((prev) => {
          const next = new Set(prev);
          if (joining) next.delete(tableId);
          else next.add(tableId);
          return next;
        });
        reportError(e, 'ClubHomePage.handleWaitlistToggle', { tableId, joining });
        toast.error(joining ? 'Could Not Join The Waitlist' : 'Could Not Leave The Waitlist');
        return false;
      } finally {
        waitlistActionBusyRef.current = false;
        setWaitlistActionBusy(false);
      }
    },
    [currentUserId, toast]
  );

  // ═══════════════════════════════════════════════════════════════════════
  // LOBBY V2 — player relationship to games (seated / registered / favorite)
  // plus row selection + the game lobby panel.
  // ═══════════════════════════════════════════════════════════════════════
  /* True when a list query came back exactly full, i.e. the cap may have cut
     it. The lobby then reports its total as a floor ("200+ Games") instead of
     an exact number it cannot know. Counting for real would cost two extra
     round trips on every club load to answer a question that, at today's
     ceiling of 42 live tables in any club, nobody is asking. */
  const [countsCapped, setCountsCapped] = useState(false);
  const [seatedTableIds, setSeatedTableIds] = useState<Set<string>>(new Set());
  const quickSeatTarget = useMemo(
    () =>
      showsCash
        ? pickQuickSeatTable(filteredTables as unknown as LobbyTableRow[], seatedTableIds)
        : null,
    [showsCash, filteredTables, seatedTableIds]
  );
  const [registeredTournamentIds, setRegisteredTournamentIds] = useState<Set<string>>(new Set());
  /* FAVORITES FOLLOW THE GAME, NOT THE ROW (Dan 2026-11-05). A star is kept
     server-side against the schedule / named game (player_lobby_favorites),
     and fn_my_lobby_favorites answers with every LIVE row of those games, so
     tonight's run and a rebuilt cash table carry the star automatically. The
     old per-run tournament id list and per-table favorite_tables row were why
     every favorite "forgot itself" within a day. See lobbyFavorites.ts. */
  const [favoriteGameIds, setFavoriteGameIds] = useState<Set<string>>(new Set());
  /* The revision each visible game's favorite was seen at, so a tap is judged
     against the account's state the player was looking at (2026-11-05). */
  const favoriteRevisionsRef = useRef<Record<string, number>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  /* The card closed: apply what was held for it, unless the player has since
     chosen their own tab or filters (a tap always outranks a late reply). */
  useLayoutEffect(() => {
    cardOpenRef.current = panelOpen;
    if (panelOpen) return;
    const view = heldViewApply.current;
    const filters = heldFilters.current;
    heldViewApply.current = null;
    heldFilters.current = null;
    if (view && !viewPrefsTouched.current) view();
    if (filters && !advFiltersTouched.current)
      setAdvFilters((prev) => (JSON.stringify(prev) === JSON.stringify(filters) ? prev : filters));
  }, [panelOpen]);

  /* ── Selected game in the URL (?game=<id>) ──────────────────────────────
     A refresh or a shared link reopens the same game lobby. replace:true
     keeps history clean, so the back button still leaves the page rather
     than stepping through every row the player looked at. The MultiTablePage
     embed passes clubIdOverride and must never rewrite its host URL. */
  useEffect(() => {
    if (
      clubIdOverride ||
      searchParams.get('invite') !== '1' ||
      !club ||
      !matchesClubParam(club, clubId) ||
      !isOwner
    )
      return;
    setQuickStartInvite(true);
    setShowShareSheet(true);
    const next = new URLSearchParams(searchParams);
    next.delete('invite');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, club, clubId, clubIdOverride, isOwner]);

  // Captured at first render, before the sync effect below can strip it.
  const pendingGameRef = useRef<string | null>(searchParams.get('game'));

  useEffect(() => {
    if (!urlSyncEnabled) return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (panelOpen && selectedId) next.set('game', selectedId);
        else next.delete('game');
        return next;
      },
      { replace: true }
    );
  }, [urlSyncEnabled, panelOpen, selectedId, setSearchParams]);
  const [actionBusy, setActionBusy] = useState(false);

  /* CANCELLABLE, AND BOUNDED.
     Three unlimited, unscoped reads with no cancellation: every seat, every
     registration and every favourite the player has ever held ANYWHERE on the
     platform, and a slow response landing after a club switch or an unmount
     wrote the previous club's seat set over the current screen - which is
     what marks a row "Return To Table" on a table the player is not at. The
     token below is the same shape used by the loaders above, and the row
     limit is the one every other list query here already uses. */
  const gameStatesTokenRef = useRef(0);
  const loadMyGameStates = useCallback(async () => {
    const token = ++gameStatesTokenRef.current;
    if (!currentUserId) {
      setSeatedTableIds(new Set());
      setRegisteredTournamentIds(new Set());
      setFavoriteGameIds(new Set());
      return;
    }
    try {
      const [seatsRes, regsRes, favsRes] = await Promise.all([
        supabase
          /* The TOURNAMENT id comes back with the table id (2026-08-28 audit).
             A Spin or Heads-Up row in this lobby is keyed by its TOURNAMENT
             id, so `seatedIds.has(entry.id)` — which playerStateOf checks
             first, precisely so a bought seat reads "You Are Seated" — could
             never match: this set held only table ids. Every seat-first
             holder fell through to the registeredIds branch and was told
             "You Are Registered", the same softer word as "Spectating" that
             Dan rejected on the table itself. Verified against production
             the same day: 41 of 41 live seat-first seats carry a
             tournament_players row, which is why the wrong label was the
             only symptom and nobody lost a seat over it. Putting both ids in
             the set makes the seated branch reachable for seat-first games
             and changes nothing for cash rows, which still key on table_id. */
          .from('table_seats')
          .select('table_id, tables!table_seats_table_id_fkey(tournament_id, cluster_id)')
          .eq('user_id', currentUserId)
          .is('left_at', null)
          .limit(QUERY_LIMITS.LIST),
        supabase
          .from('tournament_players')
          .select('tournament_id')
          .eq('user_id', currentUserId)
          .in('status', ['registered', 'playing'])
          .limit(QUERY_LIMITS.LIST),
        fetchLobbyFavorites(),
      ]);
      if (token !== gameStatesTokenRef.current || !isMountedRef.current) return;
      /* ITEM E audit, 2026-08-26 — a failed read is not an empty answer.
         Supabase resolves `{ data: null, error }` on a query-level failure, so
         `data || []` turned "we could not find out" into "you are in
         nothing": the panel then offered Register / Join Table to a player
         who already holds the seat — a false negative on the buy-in surface,
         which is the expensive direction. Each set updates only from a read
         that actually worked; on failure the previous set stands (stale beats
         wrong-empty). */
      if (seatsRes.error) {
        reportError(seatsRes.error, 'ClubHomePage.loadMyGameStates.seats');
      } else {
        setSeatedTableIds(
          new Set(
            (seatsRes.data || []).flatMap((r: any) => {
              const tbl = Array.isArray(r.tables) ? r.tables[0] : r.tables;
              const tournamentId = tbl?.tournament_id;
              const clusterId = tbl?.cluster_id;
              const ids = tournamentId ? [r.table_id, tournamentId] : [r.table_id];
              if (clusterId) ids.push(clusterId);
              return ids;
            })
          )
        );
      }
      if (regsRes.error) {
        reportError(regsRes.error, 'ClubHomePage.loadMyGameStates.registrations');
      } else {
        setRegisteredTournamentIds(new Set((regsRes.data || []).map((r) => r.tournament_id)));
      }
      /* A failed read keeps the stars already on screen (stale beats
         wrong-empty): a network blip must never look like an unfavorite.
         A tap the account has not accepted yet stays shown as tapped. */
      if (favsRes.ok) {
        favoriteRevisionsRef.current = favsRes.revisions;
        const shown = new Set(favsRes.ids);
        for (const [gameId, on] of Object.entries(pendingFavoriteStates(currentUserId))) {
          if (on) shown.add(gameId);
          else shown.delete(gameId);
        }
        setFavoriteGameIds(shown);
      }
    } catch (e) {
      reportError(e, 'ClubHomePage.loadMyGameStates');
    }
  }, [currentUserId, isMountedRef]);

  useEffect(() => {
    loadMyGameStates();
    return () => {
      // Invalidate any in-flight read: its answer belongs to the club we are
      // leaving, not the one we are arriving at.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      gameStatesTokenRef.current++;
    };
  }, [loadMyGameStates]);

  // Keep the seated / registered chips live: these events already fire on the
  // bus for the balance reload; they also change my relationship to the rows.
  useEffect(() => {
    const unsubs = [
      masterBus.subscribeDebounced('TABLE_SEATED', loadMyGameStates, 300),
      masterBus.subscribeDebounced('TABLE_LEFT', loadMyGameStates, 300),
      masterBus.subscribeDebounced('SEAT_CASHED_OUT', loadMyGameStates, 300),
      masterBus.subscribeDebounced('TOURNAMENT_REGISTERED', loadMyGameStates, 300),
      masterBus.subscribeDebounced('TOURNAMENT_UPDATED', loadMyGameStates, 300),
    ];
    return () => unsubs.forEach((u) => u());
  }, [loadMyGameStates]);

  /** Star / unstar a game. The star belongs to the game, so every live run or
   *  table of it lights together, and only this tap can ever take it away.
   *  The tap is queued for this account against the revision it was seen at;
   *  the save status beside the filters says when the account has it. */
  const handleToggleFavorite = useCallback(
    (gameId: string, next: boolean, kind?: LobbyEntry['kind']) => {
      if (!currentUserId) {
        toast.error('Sign In To Save Favorites');
        return;
      }
      haptic.selection();
      setFavoriteGameIds((prev) => {
        const s = new Set(prev);
        if (next) s.add(gameId);
        else s.delete(gameId);
        return s;
      });
      void toggleLobbyFavorite(
        currentUserId,
        favoriteKindOf(kind),
        gameId,
        next,
        favoriteRevisionsRef.current[gameId] ?? 0
      );
    },
    [currentUserId, toast]
  );

  /* The account answered (accepted, or kept another value): show the
     account's stars, so a refused tap never lingers as if it were saved. */
  useEffect(() => {
    const reread = (event: Event) => {
      if ((event as CustomEvent).detail?.owner === currentUserId) void loadMyGameStates();
    };
    window.addEventListener(LOBBY_FAVORITES_CHANGED, reread);
    return () => window.removeEventListener(LOBBY_FAVORITES_CHANGED, reread);
  }, [currentUserId, loadMyGameStates]);

  /* Queued changes from an earlier visit, a dropped connection or a phone put
     away mid-save are sent on open and whenever the device comes back. */
  useEffect(() => {
    if (!currentUserId) return;
    const resume = () => {
      if (Object.keys(readPending(currentUserId, FAVORITES_SCOPE)).length > 0) {
        void flushFavorites(currentUserId);
      }
      if (
        resolvedClubId &&
        Object.keys(readPending(currentUserId, `lobby:${resolvedClubId}`)).length > 0
      ) {
        void flushLobby(currentUserId, resolvedClubId);
      }
    };
    resume();
    return onResume(resume);
  }, [currentUserId, resolvedClubId]);

  /** Row selection — opens the game lobby panel. NEVER joins or spends. */
  /**
   * THE single route into a tournament lobby. Dan 2026-08-25:
   * "when you click any of the MTT fields in the display inside of ALL or MTT,
   *  it should open to the tournament lobby."
   *
   * It used to be gated on status, so a RUNNING / LATE-REG / COMPLETED event
   * opened the lobby while a REGISTERING one opened the pre-commit drawer
   * instead. Same row, same tab, two different destinations depending on a
   * status the player cannot see — which is why it read as broken.
   *
   * The pathname guard makes this idempotent: LobbyTable fires onSelect on
   * click AND onActivate on double click, both wired here, so without it a
   * double tap pushes two identical history entries and Back appears dead.
   */
  const openTournamentLobby = useCallback(
    (tournamentId: string) => {
      const target = `/tournaments/${tournamentId}`;
      if (window.location.pathname.endsWith(target)) return;
      navigate(withClubContext(target, clubId));
    },
    [navigate, clubId]
  );

  const openEntry = useCallback(
    (entry: LobbyEntry) => {
      haptic.selection();
      /* ── A TOURNAMENT ROW IS A DOOR, NOT A CARD (Dan 2026-11-01, binding) ──
         "WHEN YOU CLICK ON A TOURNAMENT THATS 'RUNNING' IT SHOULD TAKE YOU
          DIRECTLY TO THE LOBBY. OR REALLY ANY TOURNAMENT, IT SHOULD NOT TAKE
          YOU TO THIS PAGE FIRST."

         Restores the 2026-08-25 ruling the game-card pass later reversed:
         every MTT row — and every multi-seat SNG, which shares the same
         registration lobby — opens /tournaments/:id directly, at every
         status. The GameLobbyPanel is no longer a stop on the way to an
         event; it stays reachable from the lobby page itself. Spins and
         heads-up SNGs are seat-first games with no lobby of their own
         (Dan 2026-08-20) and keep the card, as do cash rows, where the card
         is how a buy-in is chosen. Selecting still spends nothing: the
         tournament lobby registers only from its own buttons. */
      if (entry.kind === 'mtt' || (entry.kind === 'sng' && entry.capacity > 2)) {
        browseJourney.current.selected = true;
        pendingGameRef.current = null;
        setLinkedGameId((linked) => (linked === entry.id ? linked : null));
        /* Warm the event's live table on the way, exactly as the card did:
           the lobby's Watch / Take Seat then resolve from a moving cache. */
        void tableService
          .resolveTournamentLiveTable(entry.id)
          .then((tableId) => warmTable(tableId))
          .catch(() => undefined);
        openTournamentLobby(entry.id);
        return;
      }
      // Opening a card is browsing intent too. Late saved tabs or filters
      // must not remove that chosen game and close its card. Keep this
      // separate from the preference-write flags: a row tap saves nothing.
      browseJourney.current.selected = true;
      cardOpenRef.current = true;
      /* The player chose a game: a shared link still waiting for its lists
         must not open over it later, and its filter exemption ends unless
         this is the linked game itself. */
      pendingGameRef.current = null;
      setLinkedGameId((linked) => (linked === entry.id ? linked : null));
      capture('lobby_game_details_opened', {
        kind: entry.kind,
        duration_ms: Math.max(0, Date.now() - browseJourney.current.start),
      });
      // Every row opens its game card before an explicit participation action.
      setSelectedId(entry.id);
      setPanelOpen(true);
      // Perf pass 2026-08-24: opening the game lobby panel is the strongest
      // join signal there is — start downloading the TablePage chunk NOW so
      // the actual "Join" tap resolves from the module cache instead of
      // stalling on a network fetch. No-op when idle preload already ran.
      preloadRoute(`/table/${entry.id}`);
      /* And start LOADING THE TABLE ITSELF (Dan 2026-09-03: "the table should
         already be loading in the background as soon as it's clicked"). For a
         cash game the panel's id IS the table id, so the roster read and the
         engine SUBSCRIBE go out now, while the player reads the buy-in sheet -
         so the felt mounts with players and avatars already on it. Spin / SNG
         ids name tournaments: resolve their actual live table while the panel
         is open. The entry tap still re-elects it because games can recycle. */
      if (entry.kind === 'cash') warmTable(entry.id);
      else if (
        entry.kind === 'spin' ||
        entry.kind === 'sng' ||
        entry.status === 'running' ||
        entry.status === 'late_reg'
      ) {
        void tableService
          .resolveTournamentLiveTable(entry.id)
          .then((tableId) => warmTable(tableId))
          .catch(() => undefined); // best-effort preparation; entry reports failures
      }
    },
    [openTournamentLobby]
  );

  /**
   * ── THE ROW MEMO WAS NEVER FIRING (2026-08-25) ──────────────────────────
   *
   * LobbyRow is memoised, and the comment above it says memoising "only pays
   * if the PROPS are stable, which is why `ctx` is now a useMemo in
   * ClubHomePage". It was a useMemo, and it still changed on every realtime
   * tick — because it depended on `filteredTournaments`, and on
   * `handleJoinTable`, which depended on `tables`. Both get a new array
   * identity whenever any seat count moves, so a single seat changing on one
   * table repainted all 111 rows: exactly the defect the memo was added to
   * stop.
   *
   * These two refs hold the moving lists so the callbacks that read them can
   * have empty-ish dependency arrays. A ref is right here and a state is not:
   * nothing renders from these, they are only read inside an event handler
   * that fires long after the render that set them.
   */
  const tablesRef = useRef<TableData[]>(tables);
  useEffect(() => {
    tablesRef.current = tables;
  }, [tables]);

  const gameEntryScope = useMemo(() => ({ active: false, busy: false }), [clubId, currentUserId]);
  const [preparingCashScope, setPreparingCashScope] = useState<object | null>(null);
  const preparingCashTable = preparingCashScope === gameEntryScope;
  useEffect(() => {
    gameEntryScope.active = true;
    return () => {
      gameEntryScope.active = false;
    };
  }, [gameEntryScope]);

  const handleViewCashTable = useCallback(
    async (tableId: string) => {
      if (!gameEntryScope.active || gameEntryScope.busy) return;
      gameEntryScope.busy = true;
      setPreparingCashScope(gameEntryScope);
      try {
        // Signed-out visitors still reach the table route's existing AuthGuard.
        if (currentUserId) await prepareTableForEntry(tableId);
        if (gameEntryScope.active) {
          // Embedded lobbies stay mounted behind the selected table. Their
          // body portal must close explicitly or it hides the successful View.
          // Routed lobbies unmount on entry; closing them first can race their
          // game-query sync against the table navigation.
          if (clubIdOverride) setPanelOpen(false);
          navigate(`/table/${tableId}`);
        }
      } catch (error) {
        if (gameEntryScope.active) {
          reportError(error, 'ClubHomePage.prepareTableEntry', { tableId });
          toast.warning('Could Not Connect To The Table. Please Try Again.');
        }
      } finally {
        gameEntryScope.busy = false;
        setPreparingCashScope((scope) => (scope === gameEntryScope ? null : scope));
      }
    },
    [currentUserId, gameEntryScope, navigate, toast, clubIdOverride]
  );

  const handleJoinTable = useCallback(
    (tableId: string) => {
      if (!gameEntryScope.active || gameEntryScope.busy) return;
      haptic.medium();
      /* JOIN GAME (Gate 4, 2026-09-05). A must-move game is one row on the
         board (R10) and its row is Main 1 - but JOIN must never simply open
         Main 1, which is full whenever the game is busy. The game door,
         fn_cash_game_join, picks the shortest live Main with an unreserved
         chair, then the feeder; with none open it holds the player's place on
         the GAME's waitlist (a buyer for the OPEN rule) and says so. The
         table it names is opened exactly as any table is; the buy-in itself
         is still the table's own door. */
      const row = tablesRef.current.find((t) => t.id === tableId);
      /* LIGHTNING PHASE 6: a Lightning Cluster has no table to pick and no
         seat to choose. Its one door is the Lightning route, which opens the
         player's pool session or takes them through the Cluster's join. */
      if (row?.cluster_id && isLightningMode(row.cluster_mode)) {
        // Leaving unmounts a routed lobby; an embedded lobby closes its body portal.
        if (clubIdOverride) setPanelOpen(false);
        navigate(lightningJoinRoute(row.cluster_id));
        return;
      }
      if (row?.cluster_id && row.cluster_must_move !== false) {
        if (
          typeof checkWaitlistChipBalance === 'function' &&
          typeof clubMemberBalance === 'number'
        ) {
          const balanceCheck = checkWaitlistChipBalance({
            balance: clubMemberBalance,
            minBuyIn: Number(row.min_buy_in),
            gameId: row.cluster_id,
            tableId,
          });
          if (!balanceCheck.ok) {
            toast.warning(balanceCheck.message);
            return;
          }
        }
        gameEntryScope.busy = true;
        setPreparingCashScope(gameEntryScope);
        const gameId = row.cluster_id;
        void (async () => {
          try {
            const r = await joinCashGame(gameId);
            if (!gameEntryScope.active) return;
            if (r.action === 'waitlisted') {
              masterBus.emit('WAITLIST_CHANGED', undefined);
              toast.info(waitlistedText(r));
              // Watch from Main 1 while the place is held; the Must Move box
              // on that table shows the list place and offers the chair when
              // one opens.
              const waitDest = r.table_id || tableId;
              warmTable(waitDest);
              setPanelOpen(false);
              navigate(`/table/${waitDest}`);
              return;
            }
            const dest = r.table_id || tableId;
            warmTable(dest);
            setPanelOpen(false);
            navigate(`/table/${dest}`);
          } catch (err) {
            if (!gameEntryScope.active) return;
            reportError(err, 'ClubHomePage.joinCashGame', { gameId });
            toast.warning(await withFreezeTime(joinGameRefusalText(err)));
          } finally {
            gameEntryScope.busy = false;
            setPreparingCashScope((scope) => (scope === gameEntryScope ? null : scope));
          }
        })();
        return;
      }
      setPanelOpen(false);
      // Execute navigate in the next tick to ensure the panel unmounts safely
      // without interrupting React Router transition internals
      // The card is closing and TablePage is one tick away - warm the table so
      // its roster and engine subscription are in flight before it mounts.
      warmTable(tableId);
      setTimeout(() => {
        const entry = tablesRef.current.find((t) => t.id === tableId);
        navigate(`/table/${tableId}`, {
          state: {
            initialTableState: entry
              ? {
                  tableId: entry.id,
                  tableName: entry.name || 'Loading...',
                  gameType: entry.game_variant || 'NLH',
                  maxPlayers: entry.max_players || 6,
                  currentPlayers: entry.current_players || 0,
                  buyInAmount: entry.small_blind,
                  buyInFee: entry.big_blind,
                }
              : undefined,
          },
        });
      }, 0);
    },
    [navigate, toast, gameEntryScope, clubMemberBalance]
  );

  const handleLobbyWaitlistToggle = useCallback(
    (tableId: string, joining: boolean) => {
      const row = tablesRef.current.find((table) => table.id === tableId);
      if (
        joining &&
        row &&
        typeof checkWaitlistChipBalance === 'function' &&
        typeof clubMemberBalance === 'number'
      ) {
        const balanceCheck = checkWaitlistChipBalance({
          balance: clubMemberBalance,
          minBuyIn: Number(row.min_buy_in),
          gameId: row.cluster_id,
          tableId,
        });
        if (!balanceCheck.ok) {
          toast.warning(balanceCheck.message);
          return;
        }
      }
      if (joining && row?.cluster_id && row.cluster_must_move !== false) {
        // A full Must-Move card still names Main 1. The game door, also used
        // by Join Game, owns admission and the queue that opens its feeder.
        handleJoinTable(tableId);
        return;
      }
      // The installed table exit cancels the parent game queue when needed.
      void handleWaitlistToggle(tableId, joining).then((succeeded) => {
        // Observe only a confirmed join, never a leave or a refused request.
        // A later view failure must not undo the place already held in the queue.
        if (succeeded && joining && gameEntryScope.active) void handleViewCashTable(tableId);
      });
    },
    [
      handleJoinTable,
      handleWaitlistToggle,
      handleViewCashTable,
      gameEntryScope,
      clubMemberBalance,
      toast,
    ]
  );

  const handleRegister = useCallback(
    (t: LobbyTournamentRow) => {
      if (isTournamentEntryUnavailable(t, t.current_players)) {
        toast.error('Tournament entry is unavailable');
        return;
      }
      /* THE LAST DOOR A SEAT-FIRST GAME COULD SNEAK THROUGH (Dan 2026-08-28).
         A Spin or Heads-Up must never reach the Sign Up dialog: it charges
         the buy-in with no seat attached, and Dan's binding rule is the seat
         IS the entry ("A PLAYER SITS DOWN AT A TABLE AND BUYS INTO THE SPIN
         OR HEADS UP, LIKE A CASH GAME"). Every surface routes these through
         spinQuickJoin now, but register paths have re-grown before — this
         gate makes the wrong wiring land on the right flow instead of on a
         charge. Same definition as fn_take_seat_and_buy_in: variant spin,
         or a 2-seat sng. */
      const variantWord = getTournamentFormatKind(t);
      const seatFirst = isSeatFirstTournament(t);
      if (seatFirst) {
        spinQuickJoin(
          { id: t.id, name: t.name, buy_in_amount: Number(t.buy_in_amount) || 0 },
          variantWord === 'sng' ? 'sng' : 'spin'
        );
        return;
      }
      registerMtt(
        {
          id: t.id,
          name: t.name,
          buy_in_amount: t.buy_in_amount,
          buy_in_fee: t.buy_in_fee,
          /* 2026-08-25 audit: this payload carried only the two money fields,
             so the ONE shared Sign Up card was materially shorter here than on
             the details page — no Bounty row, no Start Time — for the same
             tournament. "One dialog everywhere" has to mean the same dialog. */
          bounty_amount: (t as any).is_bounty ? (t as any).bounty_amount || 0 : 0,
          is_pko: !!(t as any).is_pko,
          is_mystery_bounty: !!(t as any).is_mystery_bounty,
          start_time: (t as any).start_time ?? null,
          startsWhenFull: tournamentStartsWhenFull(t),
          club_id: (t as any).club_id ?? resolvedClubIdRef.current ?? null,
          status: (t as any).status ?? null,
        },
        () => {
          setRegisteredTournamentIds((prev) => new Set(prev).add(t.id));
          setPanelOpen(false);
          /* Dan 2026-08-24: "WHEN YOU CLICK REGISTER AND CONFIRM IT NEEDS TO
             AUTO OPEN YOUR TOURNAMENT TABLE AND SEAT YOU AS SOON AS YOU BUY
             IN." Registration used to end by closing a panel and leaving the
             player on the list they had just committed money from. The
             tournament's own screen is what owns seating — it holds you in
             the waiting room until the clock starts and moves you to your
             table when it does — so that is where a paid entry belongs.
             Deferred a tick for the same reason the join path defers: let the
             panel unmount before the router transition. */
          setTimeout(() => openTournamentLobby(t.id), 0);
        }
      );
    },
    // `navigate` is not used in this callback; `openTournamentLobby` is.
    [registerMtt, openTournamentLobby, spinQuickJoin]
  );

  const handleClosePrivateMatch = useCallback(
    async (tournamentId: string) => {
      if (!currentUserId || closingPrivateMatchId) return;
      setClosingPrivateMatchId(tournamentId);
      try {
        const res = await closePrivateSeatFirstMatch(tournamentId);
        if (!res.ok) {
          toast.error(privateGameRefusalText(res.reason));
          return;
        }
        setTournaments((prev) => prev.filter((row) => row.id !== tournamentId));
        setRegisteredTournamentIds((prev) => {
          const s = new Set(prev);
          s.delete(tournamentId);
          return s;
        });
        setPrivateLobbyTick((n) => n + 1);
        toast.success('Private Match Closed. Your Buy-In Has Been Refunded.');
      } catch (e) {
        reportError(e, 'ClubHomePage.handleClosePrivateMatch', { tournamentId });
        toast.error('Could Not Close Private Match, Please Try Again');
      } finally {
        setClosingPrivateMatchId(null);
      }
    },
    [currentUserId, closingPrivateMatchId, toast]
  );

  const handleSharePrivateMatch = useCallback(
    async (match: ActivePrivateMatchRow, inviteCode: string | null) => {
      if (!match.info.inviteToken) return;
      const url = privateGameInviteUrl({
        tableId: match.info.tableId,
        tournamentId: match.info.tournamentId,
        inviteToken: match.info.inviteToken,
        inviteCode,
      });
      const outcome = await shareLink({
        source: 'ClubHomePage.privateMatchShare',
        title: match.name,
        text: gameInviteText(match.name),
        url,
      });
      if (outcome === 'copied') toast.success('Game Invite Link Copied');
      else if (outcome === 'shared') toast.success('Game Invite Link Shared');
    },
    [toast]
  );

  const activePrivateMatchesForTab = useMemo<ActivePrivateMatchRow[]>(() => {
    if (gameType !== 'SNG' && gameType !== 'SPIN') return [];
    const targetFormat: PrivateMatchFormat = gameType === 'SPIN' ? 'spin' : 'heads_up';
    const byId = new Map(tournaments.map((row) => [row.id, row]));
    const list: ActivePrivateMatchRow[] = [];
    for (const info of privateLobbyState.myMatches.values()) {
      if (info.format !== targetFormat) continue;
      const row = byId.get(info.tournamentId);
      const seats = Number(row?.max_players ?? (targetFormat === 'spin' ? 3 : 2));
      const players = Number(row?.current_players ?? 1);
      list.push({
        info,
        name: row?.name || (targetFormat === 'spin' ? 'Private Spin' : 'Private Heads-Up Match'),
        seatsLabel: `${players}/${seats} Seated`,
      });
    }
    return list;
  }, [gameType, tournaments, privateLobbyState.myMatches]);

  const canCreatePrivateMatch = Boolean(currentUserId) && !arenaRegistrationClosedLabel;
  const showPrivateMatchRows =
    isPrivateMatchTab &&
    !privateLobbyState.unavailable &&
    (canCreatePrivateMatch || activePrivateMatchesForTab.length > 0);

  const handleUnregister = useCallback(
    async (t: LobbyTournamentRow) => {
      if (!currentUserId || actionBusy) return;
      if (privateLobbyState.myMatches.get(t.id)?.isCreator) {
        await handleClosePrivateMatch(t.id);
        return;
      }
      setActionBusy(true);
      try {
        const result = await tournamentService.unregisterPlayer(t.id, currentUserId);
        setRegisteredTournamentIds((prev) => {
          const s = new Set(prev);
          s.delete(t.id);
          return s;
        });
        toast.success(tournamentUnregisterSuccessText(result));
      } catch (e) {
        reportError(e, 'ClubHomePage.handleUnregister', { tournamentId: t.id });
        toast.error(e instanceof Error ? e.message : 'Could Not Unregister, Please Try Again');
      } finally {
        setActionBusy(false);
      }
    },
    [currentUserId, actionBusy, toast, privateLobbyState.myMatches, handleClosePrivateMatch]
  );

  // ── LOBBY V2 view models — the SAME filtered/sorted rows, normalized ──
  /**
   * The other half of the memo fix. Even with a stable `ctx`, LobbyRow's
   * primary prop is `entry`, and this memo rebuilt every LobbyEntry object
   * from scratch whenever the source arrays changed identity — which is every
   * realtime tick, whether or not any row's CONTENT moved. A new object is a
   * new prop, so every row re-rendered anyway.
   *
   * The cache returns the SAME entry object when the underlying row is
   * byte-identical to the one it was built from. JSON.stringify over ~250
   * small rows costs well under a millisecond; re-rendering 250 rows of a
   * dozen cells each costs a great deal more. Keyed by id, and rebuilt from
   * the current lists each pass so a departed row cannot leak.
   */
  // Standalone tables keep their own queue even if a seat opens before the
  // next player takes it. Cluster rows use the separate game-wide list below.
  const [waitlistCounts, setWaitlistCounts] = useState<Map<string, number>>(new Map());
  const standaloneTableKey = useMemo(
    () =>
      filteredTables
        .filter((t) => !(t as unknown as LobbyTableRow).cluster_id)
        .map((t) => t.id)
        .sort()
        .join(','),
    [filteredTables]
  );
  useEffect(() => {
    if (!standaloneTableKey) {
      setWaitlistCounts((prev) => (prev.size === 0 ? prev : new Map()));
      return;
    }
    const ids = standaloneTableKey.split(',');
    let cancelled = false;
    let loading = false;
    const load = async () => {
      if (loading || document.visibilityState === 'hidden') return;
      loading = true;
      const counts = await waitlistService.countsFor(ids);
      loading = false;
      if (!cancelled && counts !== null) setWaitlistCounts(counts);
    };
    // Reuse the lobby's visible 90-second fallback and foreground refresh.
    // Local joins and departures also refresh the count through the bus.
    refreshStandaloneWaitlistRef.current = load;
    void load();
    const unsubscribe = masterBus.subscribeDebounced('WAITLIST_CHANGED', load, 300);
    return () => {
      cancelled = true;
      refreshStandaloneWaitlistRef.current = null;
      unsubscribe();
    };
  }, [standaloneTableKey]);

  /**
   * How many people are on each must-move GAME's list (Dan 2026-11-06: "IT
   * LOOKS FAKE WHEN THERE ARE ... ZERO PLAYERS ON THE WAITING LIST"). A game's
   * list is `cash_game_waitlist`, readable only row-by-row by its own player,
   * so the counts come from fn_cash_game_waiting_counts - counts only, no
   * names. Refreshed live on the list's own broadcast, with a one-minute poll
   * as the net; a failed read keeps the previous counts (stale beats
   * wrong-empty, as above).
   */
  const [gameWaitCounts, setGameWaitCounts] = useState<Map<string, number>>(new Map());
  const clusterGameKey = useMemo(
    () =>
      [
        ...new Set(
          tables
            .map((t) => (t as unknown as { cluster_id?: string | null }).cluster_id)
            .filter((id): id is string => Boolean(id))
        ),
      ]
        .sort()
        .join(','),
    [tables]
  );
  useEffect(() => {
    const ids = clusterGameKey ? clusterGameKey.split(',') : [];
    if (!ids.length) {
      setGameWaitCounts((prev) => (prev.size === 0 ? prev : new Map()));
      return;
    }
    let cancelled = false;
    const load = () =>
      void waitlistService.gameCountsFor(ids).then((counts) => {
        if (!cancelled && counts !== null) setGameWaitCounts(counts);
      });
    load();
    /* Live on the list's own broadcast, with the poll as the net
       (lib/gameWaitlistWatch.ts). */
    const stopWatch = watchGameWaitlistCounts(ids, load);
    return () => {
      cancelled = true;
      stopWatch();
    };
  }, [clusterGameKey]);
  const waitingFor = useCallback(
    (row: { id: string; cluster_id?: string | null }) =>
      row.cluster_id
        ? (gameWaitCounts.get(row.cluster_id) ?? null)
        : (waitlistCounts.get(row.id) ?? null),
    [gameWaitCounts, waitlistCounts]
  );

  const entryCacheRef = useRef<Map<string, { sig: string; entry: LobbyEntry }>>(new Map());

  const narrowToNotedPlayers = notedFilter.narrow;
  const lobbyEntries = useMemo<LobbyEntry[]>(() => {
    /* One token for "the club naming inputs changed", so the signature stays a
       string compare rather than a deep one. Both parts are stable for the
       lifetime of a board. */
    const clubKey = `${club?.id ?? ''}:${Object.keys(clubNames).length}`;
    const prev = entryCacheRef.current;
    const next = new Map<string, { sig: string; entry: LobbyEntry }>();
    const stable = <R extends { id: string }>(row: R, build: (r: R) => LobbyEntry): LobbyEntry => {
      /* The waitlist count is not on the row, so it has to be part of the
         signature or a card would keep a stale "Waitlist 2" after the third
         player joined. */
      const sig = `${JSON.stringify(row)}|${waitingFor(row as { id: string; cluster_id?: string | null })}|${clubKey}`;
      const hit = prev.get(row.id);
      const entry =
        hit && hit.sig === sig ? hit.entry : withClubLabel(build(row), club?.id, clubNames);
      next.set(row.id, { sig, entry });
      return entry;
    };

    let tourns = filteredTournaments.map((t) =>
      stable(t as unknown as LobbyTournamentRow, (r) => tournamentEntry(r, classifyTournament(r)))
    );
    /* R10 (Dan 2026-09-04): a must-move game is ONE row on the board - its
       Main 1 - carrying the count of players inside the whole game. Its
       other tables are never rows of their own. */
    let cash = filteredTables
      .filter((t) => !isHiddenClusterMember(t as unknown as LobbyTableRow))
      .map((t) => stable(t as unknown as LobbyTableRow, (r) => cashEntry(r, waitingFor(r))));
    entryCacheRef.current = next;
    /* Streamlined Chrome (approved owner design, December 2, 2026): Favorites
       is shown on All Games too, so it applies on every tab while keeping an
       explicitly shared game link reachable. */
    if (favoritesOnly) {
      cash = cash.filter((e) => favoriteGameIds.has(e.id) || e.id === linkedGameId);
      tourns = tourns.filter((e) => favoriteGameIds.has(e.id) || e.id === linkedGameId);
    }
    /* Players I Have Noted (2026-12-03): before the ALL tab's tournament cap,
       like Favorites, so a noted player's event is not cut by it. A no-op
       while the filter is off or its read has not answered. */
    cash = narrowToNotedPlayers(cash);
    tourns = narrowToNotedPlayers(tourns);

    /* ── WHAT "ALL" MEANS (Dan, 2026-08-25) ────────────────────────────────
       "WE DON'T HAVE MIXED CASH GAMES, AND THE CAP IS 10 FOR MTT ONLY.
        SPINS AND HEADS UP (SNG) SHOULD NEVER BE ON THE ALL LIST."

       Three rules, and the code only had the third one right.

       EVERY CASH TABLE. The list used to be built as three buckets -
       cashKind() === HOLDEM, then OMAHA, then LIMIT - which silently dropped
       anything landing in the MIXED bucket. MIXED is not a game type this
       platform runs; it is the fallback cashKind() returns for a variant it
       does not recognise. Production is running five `pineapple` tables right
       now, and cashKind() has no test for that string, so those five tables
       were on no tab in the app: not on ALL, and there is no Mixed tab. Any
       future variant would have vanished the same way, silently. Filtering by
       an unrecognised-variant bucket is filtering by a bug.

       NO CAP ON CASH. Each of those three buckets was also capped at 10, so a
       club with 42 NLH tables showed ten of them with nothing saying so. The
       cap is the MTT one.

       Owner November 3: fixed-limit is opt-in and always a final cash tier.
       ORDER WITHIN EACH TIER COMES FROM THE SORT CONTROL. Bucketing by game kind overrode
       whatever the player had chosen in Sort By; a flat list keeps the order
       filteredTables already put them in, so the control means what it says.

       SPINS AND HEADS UP ARE NEVER HERE. They have their own tabs, they are
       seat-first rather than browse-first, and a Spin has no lobby at all -
       tapping one commits the buy-in. The `kind === 'mtt'` test below is what
       enforces that, and tests/unit/allTabScope.test.ts pins it. */
    if (gameType === 'ALL') {
      const isMtt = (e: LobbyEntry) => e.kind === 'mtt';
      const isLateRegOrStarting = (e: LobbyEntry) =>
        e.status === 'registering' || e.status === 'late_reg' || e.status === 'starting_soon';

      // Dan 2026-11-05: a starred MTT more than 18 hours out never takes one of
      // the ten places, and a star never lifts an MTT above a sooner one.
      const candidates = withoutFavoritesBeyondHorizon(
        tourns.filter((t) => isMtt(t) && isLateRegOrStarting(t)),
        favoriteGameIds
      );
      // Rank before the cap so today's host pins cannot disappear beyond row ten.
      const prioritized = prioritizeTournamentFavorites(candidates, favoriteGameIds);
      const selectedTourns = prioritized.slice(0, ALL_TAB_MTT_CAP);

      return [...selectedTourns, ...cash];
    }

    // Pin the current player's own open Private Heads-Up / Spin matches at the very top.
    if ((gameType === 'SNG' || gameType === 'SPIN') && privateLobbyState.myMatches.size > 0) {
      const mine: LobbyEntry[] = [];
      const rest: LobbyEntry[] = [];
      for (const e of tourns) {
        if (privateLobbyState.myMatches.has(e.id)) mine.push(e);
        else rest.push(e);
      }
      tourns = [...mine, ...rest];
    }

    // Tournaments first, cash after — same order the card grid used, so the
    // page-level sort control keeps meaning what it meant.
    return [...tourns, ...cash];
  }, [
    filteredTournaments,
    filteredTables,
    favoritesOnly,
    favoriteGameIds,
    narrowToNotedPlayers,
    gameType,
    waitlistCounts,
    waitingFor,
    club?.id,
    clubNames,
    linkedGameId,
    privateLobbyState.myMatches,
  ]);

  useEffect(() => {
    if (loading || !currentUserId || browseJourney.current.ready) return;
    browseJourney.current.ready = true;
    capture('lobby_list_ready', {
      duration_ms: Math.max(0, Date.now() - browseJourney.current.start),
      game_count: lobbyEntries.length,
    });
  }, [loading, currentUserId, lobbyEntries.length, browseScope]);

  const selectedEntry = useMemo(
    () => (selectedId ? lobbyEntries.find((e) => e.id === selectedId) || null : null),
    [selectedId, lobbyEntries]
  );

  // A selected row that leaves the list (deleted, filtered out, status change)
  // closes the panel rather than showing a stale game.
  useEffect(() => {
    if (panelOpen && selectedId && !selectedEntry) setPanelOpen(false);
  }, [panelOpen, selectedId, selectedEntry]);

  // Reopen the game a ?game=<id> URL points at.
  //
  // SHARED LINKS OPEN OFF-TAB GAMES (2026-10-25). This used to give up on the
  // first non-empty list and open the card only if the game was on it. That
  // list is the VISIBLE board - the saved tab, its Advanced Filters,
  // Favorites and the ALL tab's rules (no Spins or Heads Up, MTTs capped) -
  // and on a cached boot it is the cached tables alone, before any tournament
  // has loaded. So a player saved on NLH who opened a shared PLO table, Spin
  // or running MTT got the lobby with no card and ?game stripped.
  //
  // Now: on the visible list, open it. In the club's loaded data but not on
  // the list, move the board to the game's own tab (for this visit, saving
  // nothing; see `linkedGameTypeRef`), where `linkedGameId` keeps the saved
  // filters and Favorites from hiding it. Dropped only when the club's tables
  // AND tournaments have both loaded and the game still cannot be shown: in
  // neither list (deleted, another club's), or already on its own tab and
  // still absent (a hidden must-move member, an event outside the lobby's
  // window, an unclassified format that no tab lists). A player who has
  // picked their own tab meanwhile keeps it: the link never moves a tab the
  // player chose.
  useEffect(() => {
    const id = pendingGameRef.current;
    if (!urlSyncEnabled || !id) return;
    if (lobbyEntries.some((e) => e.id === id)) {
      pendingGameRef.current = null;
      browseJourney.current.selected = true;
      cardOpenRef.current = true;
      setSelectedId(id);
      setPanelOpen(true);
      return;
    }
    /* The game's own tab, from the same rules the board filters by: cashKind
       for a table (an unrecognised variant has no tab and is listed on ALL),
       and for a tournament the tab whose variant matcher filteredTournaments
       applies accepts it. Undefined: not loaded, or on no tab at all. */
    const table = tables.find((t) => t.id === id);
    const tournament = table ? undefined : tournaments.find((t) => t.id === id);
    let home: GameType | undefined;
    if (table) {
      const kind = cashKind(table);
      home = kind === 'MIXED' ? 'ALL' : kind;
    } else if (tournament) {
      home = TOURNAMENT_TYPES.find((tab) => {
        const variant = TOURN_VARIANT_FOR[tab];
        return variant !== undefined && matchesVariant(tournament, variant);
      });
    }
    if (
      home !== undefined &&
      (home !== gameType || gameSection === null) &&
      !viewPrefsTouched.current
    ) {
      linkedGameTypeRef.current = home;
      setGameType(home);
      setGameSection(TOURNAMENT_TYPES.includes(home) ? 'tournaments' : 'cash');
      setSortKey(sortForTab(viewPrefs, home));
      return;
    }
    if (!gameListsLoaded) return;
    pendingGameRef.current = null;
    setLinkedGameId(null);
  }, [
    urlSyncEnabled,
    lobbyEntries,
    tables,
    tournaments,
    gameType,
    gameSection,
    gameListsLoaded,
    viewPrefs,
  ]);

  /* The link's filter exemption lasts while it is pending and while its own
     card is open. Once that card closes (here), or the player opens another
     game (openEntry), the saved filters and Favorites govern the board again.
     Keyed on the card's open-to-closed transition, not on "the card is not
     open": on a mount where the game is already listed, the open above and
     this effect run in the same commit, before panelOpen has turned true. */
  const linkedCardWasOpenRef = useRef(false);
  useEffect(() => {
    if (panelOpen) {
      linkedCardWasOpenRef.current = true;
      return;
    }
    if (!linkedCardWasOpenRef.current) return;
    linkedCardWasOpenRef.current = false;
    if (!pendingGameRef.current) setLinkedGameId(null);
  }, [panelOpen]);

  /** How many rows the lobby is about to render. */
  /* ONE ctx IDENTITY PER RENDER THAT ACTUALLY CHANGES IT.
     This object was built inline in the JSX, so it was a new identity on every
     render of the page - which makes memoising the rows below it pointless,
     because every row's props change every time regardless of whether
     anything it displays did. The lobby runs to a hundred-plus rows. */
  const filteredTournamentsRef = useRef<TournamentData[]>(filteredTournaments);
  useEffect(() => {
    filteredTournamentsRef.current = filteredTournaments;
  }, [filteredTournaments]);

  const clubInviteCode = useClubSenderInviteCode(
    resolvedClubId || club?.id,
    currentUserId,
    !isAutomaticArena
  );

  const notedSeatColours = notedFilter.coloursFor;
  const lobbyCtx = useMemo<LobbyRowContext>(
    () => ({
      waitlistedIds: waitlistedTableIds,
      seatedIds: seatedTableIds,
      registeredIds: registeredTournamentIds,
      favoriteIds: favoriteGameIds,
      notedSeatColours: notedSeatColours,
      taggedSeatHere,
      inviteCode: clubInviteCode,
      onToggleFavorite: currentUserId ? handleToggleFavorite : undefined,
      /* The card's buttons run the SAME flows the game-lobby panel
               runs — registerMtt for a tournament, the table navigation for
               a cash seat, the panel itself for a look first. Nothing new
               is invented at the card level, so there is one registration
               path and one join path in this page, not three. */
      onRegister: (e) => {
        /* From a ref, so `filteredTournaments` is not a dependency of this
           memo — see tablesRef above for why that mattered. */
        const row = filteredTournamentsRef.current.find((t) => t.id === e.id);
        if (row) handleRegister(row);
        else openEntry(e);
      },
      onUnregister: (e) => {
        const row = filteredTournamentsRef.current.find((t) => t.id === e.id);
        if (row) void handleUnregister(row);
      },
      actionBusy: actionBusy || preparingCashTable || waitlistActionBusy,
      /* SEAT-FIRST (Dan 2026-08-21, binding): a Spin or Heads-Up card's Sit
         Down opens the TABLE — the seat is bought there, by the tap that
         picks it. Same flow the game-lobby panel already runs; the card was
         the one surface still routing these to the MTT Sign Up dialog, which
         charged the buy-in with no seat attached. buy_in_amount comes from
         the row when the board still has it — the sibling hop inside
         spinQuickJoin matches on it — and falls back to the entry's own
         sort value, which is the same number. */
      onSpinJoin: (e, variant) => {
        const row = filteredTournamentsRef.current.find((t) => t.id === e.id);
        spinQuickJoin(
          {
            id: e.id,
            name: e.name,
            buy_in_amount: Number(row?.buy_in_amount ?? e.buyInValue ?? 0),
          },
          variant
        );
      },
      onJoinTable: (e) => handleJoinTable(e.id),
      /* Diamond Arena's ladder is listed while funded play is closed, and the
         buy-in door refuses every seat until it opens. Say so on the card
         rather than offering a Join that the server will reject. */
      seatsClosedLabel: arenaSeatsClosedLabel,
      registrationClosedLabel: arenaRegistrationClosedLabel,
      /* A full table's primary action is the waitlist, not a join that cannot
         succeed. The page already owns this flow for the panel; the card runs
         the same one rather than inventing a second. */
      onWaitlistToggle: (tableId: string, joining: boolean) =>
        handleLobbyWaitlistToggle(tableId, joining),
      /* Dan 2026-08-24: "VIEW TABLE SHOULD OPEN THE GAME AND LET YOU
               WATCH AS A SPECTATOR — IT CURRENTLY BRINGS YOU TO THE JOIN
               PAGE." It did, because it opened the pre-commit panel. The
               table route with no join state IS the spectator view (the
               panel's own "Observe Table" link goes to exactly this), so
               the button now goes straight there.

               For a tournament the equivalent is its own lobby screen —
               "THE DETAILS BUTTON SHOULD TAKE YOU TO THE TOURNAMENT LOBBY
               SCREEN" — unconditionally, not only once it is running. */
      onViewTable: (e) =>
        // Every cash mode observes its public table. Lightning's entry page
        // is the participation door; its public anchor already projects play.
        e.kind === 'cash'
          ? void handleViewCashTable(e.id)
          : /* Dan 2026-08-20: "there is 'no lobby' for a spin, you just start
               on a table." Watch and Return To Game on a spin therefore open
               the game's live TABLE (spinQuickJoin resolves the current one,
               stale ids and recycled siblings included) — an MTT keeps its
               own lobby screen. Heads-up SNGs ride the same table route for
               the same reason; multi-seat SNGs are registration games and
               keep the lobby. */
            e.kind === 'spin' || (e.kind === 'sng' && e.capacity > 0 && e.capacity <= 2)
            ? spinQuickJoin(
                {
                  id: e.id,
                  name: e.name,
                  buy_in_amount: Number(
                    filteredTournamentsRef.current.find((t) => t.id === e.id)?.buy_in_amount ??
                      e.buyInValue ??
                      0
                  ),
                },
                e.kind === 'sng' ? 'sng' : 'spin'
              )
            : openTournamentLobby(e.id),
    }),
    [
      waitlistedTableIds,
      seatedTableIds,
      registeredTournamentIds,
      favoriteGameIds,
      notedSeatColours,
      taggedSeatHere,
      clubInviteCode,
      currentUserId,
      handleToggleFavorite,
      handleRegister,
      handleUnregister,
      handleJoinTable,
      handleViewCashTable,
      openEntry,
      navigate,
      handleLobbyWaitlistToggle,
      openTournamentLobby,
      spinQuickJoin,
      actionBusy,
      preparingCashTable,
      waitlistActionBusy,
      /* The seats-closed label counts down during a freeze (2026-11-07); a
         card context that missed it would hold "Opens In 0:47" forever. */
      arenaSeatsClosedLabel,
      arenaRegistrationClosedLabel,
    ]
  );

  /**
   * Everything the club is running, before ANY narrowing.
   *
   * Deliberately the whole club rather than the current tab: the count exists
   * to answer "am I missing games?", and a per-tab total would answer that
   * question with the tab's own filter already applied, which is the one
   * narrowing most likely to be forgotten.
   */
  const totalGameCount = tables.length + tournaments.length;

  if (loading) {
    return (
      <div className="club-home loading" style={{ padding: '1rem' }}>
        {/* Skeleton header */}
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center', marginBottom: '1.5rem' }}>
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: '50%',
              background: 'rgba(255,255,255,0.08)',
              animation: 'animationsPulse 1.5s ease-in-out infinite',
            }}
          />
          <div style={{ flex: 1 }}>
            <div
              style={{
                width: '60%',
                height: 20,
                borderRadius: 6,
                background: 'rgba(255,255,255,0.08)',
                marginBottom: 8,
                animation: 'animationsPulse 1.5s ease-in-out infinite',
              }}
            />
            <div
              style={{
                width: '40%',
                height: 14,
                borderRadius: 4,
                background: 'rgba(255,255,255,0.06)',
                animation: 'animationsPulse 1.5s ease-in-out infinite',
              }}
            />
          </div>
        </div>
        {/* Skeleton stat bar */}
        <div style={{ display: 'flex', gap: '8px', marginBottom: '1.5rem' }}>
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              style={{
                flex: 1,
                height: 60,
                borderRadius: 10,
                background: 'rgba(255,255,255,0.05)',
                animation: 'animationsPulse 1.5s ease-in-out infinite',
              }}
            />
          ))}
        </div>
        {/* Skeleton table cards */}
        {[1, 2, 3].map((i) => (
          <div
            key={i}
            style={{
              height: 80,
              borderRadius: 12,
              background: 'rgba(255,255,255,0.04)',
              marginBottom: 12,
              animation: 'animationsPulse 1.5s ease-in-out infinite',
            }}
          />
        ))}
      </div>
    );
  }

  /**
   * NOT A MEMBER, SAID IN THE TAB (Dan 2026-08-28 round 2).
   *
   * Only reachable when `clubIdOverride` is set — `bounceToInvite` still
   * redirects on the club's own route. This is the embedded half: the player
   * is told plainly, their tables keep dealing above this panel, and joining
   * is a deliberate tap rather than something that happened to them mid-hand.
   */
  if (notAMember) {
    return (
      <div className="club-home error">
        <h2>You Are Not In This Club</h2>
        <p style={{ color: '#888', fontSize: '0.9rem', margin: '0 0 1rem' }}>
          Your Games Are Still Running. Join The Club To Browse Its Lobby.
        </p>
        <div style={{ display: 'flex', gap: '0.75rem' }}>
          <button
            className="btn btn-primary"
            onClick={() => {
              setNotAMember(false);
              loadingRef.current = false;
              loadClubData();
            }}
            style={{
              background: 'rgba(255,255,255,0.1)',
              border: '1px solid rgba(255,255,255,0.2)',
              color: 'white',
              padding: '0.6rem 1.2rem',
              borderRadius: 8,
              cursor: 'pointer',
              fontWeight: 600,
            }}
          >
            Retry
          </button>
          {/* The ONE deliberate exit. Joining genuinely lives on another
              route, so this is the player choosing to leave the felt — not a
              load effect choosing for them. */}
          <Link
            to={`/invite/${clubId}`}
            className="btn btn-primary"
            style={{
              background: '#1877f2',
              border: 'none',
              color: 'white',
              padding: '0.6rem 1.2rem',
              borderRadius: 8,
              textDecoration: 'none',
              fontWeight: 600,
            }}
          >
            Join This Club
          </Link>
        </div>
      </div>
    );
  }

  if (!club) {
    /**
     * Dan 2026-08-20: distinguish "we asked and the club is not there" from
     * "our request never came back". The watchdog above unsticks a stalled
     * load, and this panel used to tell those players their club had been
     * "moved or deleted" — a flatly untrue message during the 2026-08-20
     * Supabase API degradation, when the club existed and 39 of its tables
     * were running. Same panel, same Retry button, honest wording.
     */
    return (
      <div className="club-home error">
        <h2>{loadStalled ? 'Still Loading' : 'Club Not Found'}</h2>
        <p style={{ color: '#888', fontSize: '0.9rem', margin: '0 0 1rem' }}>
          {loadStalled
            ? 'This Is Taking Longer Than Usual - The Connection May Be Slow Right Now. Your Chips And Seats Are Safe.'
            : 'The Club May Have Been Moved Or Deleted.'}
        </p>
        {/* The cause, verbatim. A player can read it out and it names the bug
            immediately; without it every failure mode looks the same. */}
        {!loadStalled && loadFailure && (
          <p
            style={{
              color: '#6a7a8a',
              fontSize: '0.72rem',
              fontFamily: 'monospace',
              margin: '0 0 1rem',
              wordBreak: 'break-word',
            }}
          >
            {loadFailure}
          </p>
        )}
        <div style={{ display: 'flex', gap: '0.75rem' }}>
          <button
            className="btn btn-primary"
            onClick={() => {
              loadingRef.current = false;
              setLoadStalled(false);
              /* Drop the previous cause, or a retry that fails differently
                 would still be showing the first attempt's reason. */
              setLoadFailure(null);
              loadClubData();
            }}
            style={{
              background: '#1877f2',
              border: 'none',
              color: 'white',
              padding: '0.6rem 1.2rem',
              borderRadius: 8,
              cursor: 'pointer',
              fontWeight: 600,
            }}
          >
            Retry
          </button>
          {/* Dan 2026-08-28 round 2: "Back To Clubs" is a real anchor to a
              route OUTSIDE /table/*, and this panel is reachable in the in-tab
              lobby precisely when the club load is flaky — so the one obvious
              button on a failure screen was an exit that took the action bar
              and every running table's container with it. Retry is the right
              action in the tab anyway; the tab's own back pill is the way out.
              TournamentDetails already guards its identical link this way. */}
          {!clubIdOverride && (
            <Link
              to="/clubs"
              className="btn btn-primary"
              style={{
                background: 'rgba(255,255,255,0.1)',
                border: '1px solid rgba(255,255,255,0.2)',
                color: 'white',
                padding: '0.6rem 1.2rem',
                borderRadius: 8,
                textDecoration: 'none',
                fontWeight: 600,
              }}
            >
              Back To Clubs
            </Link>
          )}
        </div>
      </div>
    );
  }

  /* Staff may edit the club notice. Derived once so the markup, the keyboard
     path and the visibility test cannot drift apart. */
  const noticeEditable = isOwner || isClubStaff(userRole);
  /* FAIL CLOSED. `unionIdForCreate` is undefined until the union lookup gives
     an authoritative answer, and stays undefined for the whole session when
     that lookup errors with nothing to fall back on. Only a positive
     'standalone' may show create controls; 'unresolved' shows none. */
  const clubUnionScope = resolveClubUnionScope(club, unionIdForCreate);
  const canCreateClubGames = noticeEditable && clubUnionScope === 'standalone';

  const openCreationFor = (target: GameType) => {
    if (!canCreateClubGames) {
      toast.info(
        clubUnionScope === 'union'
          ? 'This Club Is Managed By A Union. Create Games From The Union Console.'
          : 'Club Setup Is Still Loading. Try Again In A Moment.'
      );
      return;
    }
    haptic.selection();
    const create =
      target === 'MTT' ? 'event' : target === 'SPIN' ? 'spin' : target === 'SNG' ? 'sng' : 'table';
    const tableGame = create === 'table' ? CREATE_TABLE_GAME_FOR_TAB[target] : undefined;
    navigate(
      `/clubs/${clubId}/table-management?create=${create}${tableGame ? `&game=${tableGame}` : ''}`
    );
  };

  const hasCashCategory = (category: 'HOLDEM' | 'OMAHA' | 'LIMIT') =>
    tables.some((table) => cashKind(table) === category);
  const tournamentKinds = tournaments.map((tournament) =>
    classifyTournament(tournament as unknown as LobbyTournamentRow)
  );
  /* Package receipts are the creation transaction's durable truth. They make
     these launch steps complete before delayed lobby/realtime rows arrive. */
  const welcomeItems =
    welcomePackageState?.status === 'provisioned'
      ? welcomePackageState.items.filter((item) => item.retiredAt === null)
      : [];
  const welcomeHasCashSlot = (prefix: string) =>
    welcomeItems.some((item) => item.entityKind === 'cash_game' && item.slotKey.startsWith(prefix));
  const welcomeHasMttSchedule = welcomeItems.some(
    (item) =>
      item.entityKind === 'tournament_schedule' && item.slotKey === 'daily_25_freezeout_1900'
  );
  const welcomeSpinsEnabled = welcomePackageState?.economics?.spinsEnabled === true;
  /* The opening setup wizard is the one REQUIRED step: it cannot be skipped.
     Every other step is optional, may be skipped, and a skip can be undone. */
  const launchTaskList: ClubLaunchTask[] = [
    {
      id: 'opening-setup',
      label: 'Club Defaults',
      detail: 'Use Ready-Made Defaults Or Customize Your Club',
      complete: openingSetupComplete,
      actionLabel: 'Open Setup',
      onAction: () => setShowOpeningWizard(true),
      disabled: !isOwner,
      disabledLabel: 'Owner Required',
    },
    {
      id: 'identity',
      label: 'Choose A Club Profile Picture',
      detail: 'Add A Recognizable Club Mark',
      /* Creation always stores a logo, usually a built-in placeholder crest.
         Only a picture of the club's own finishes this step. */
      complete: hasOwnClubPicture(club),
      optional: true,
      actionLabel: 'Add Picture',
      onAction: () => navigate(`/clubs/${clubId}/settings`),
    },
    {
      id: 'tagline',
      label: 'Write A Club Tag Line',
      detail: 'Tell Players What Makes This Club Special',
      complete: Boolean(club.tagline?.trim()),
      optional: true,
      actionLabel: 'Add Tag Line',
      onAction: () =>
        openingSetupComplete ? navigate(`/clubs/${clubId}/settings`) : setShowOpeningWizard(true),
      disabled: !isOwner && !openingSetupComplete,
      disabledLabel: 'Owner Required',
    },
    {
      id: 'nlh',
      label: 'Open Your First NLH Table',
      detail: 'Create A No-Limit Hold’em Cash Game',
      complete: welcomeHasCashSlot('classic_nlh_') || hasCashCategory('HOLDEM'),
      optional: true,
      actionLabel: 'Create Table',
      onAction: () => openCreationFor('HOLDEM'),
    },
    {
      id: 'plo',
      label: 'Open Your First PLO Table',
      detail: 'Create A Pot-Limit Omaha Cash Game',
      complete: welcomeHasCashSlot('classic_plo') || hasCashCategory('OMAHA'),
      optional: true,
      actionLabel: 'Create Table',
      onAction: () => openCreationFor('OMAHA'),
    },
    {
      id: 'limit',
      label: 'Open Your First Limit Table',
      detail: 'Create A Fixed-Limit Cash Game',
      complete: welcomeHasCashSlot('classic_flh_') || hasCashCategory('LIMIT'),
      optional: true,
      actionLabel: 'Create Table',
      onAction: () => openCreationFor('LIMIT'),
    },
    {
      id: 'mtt',
      label: 'Schedule Your First MTT',
      detail: 'Publish A Multi-Table Tournament',
      complete: welcomeHasMttSchedule || tournamentKinds.includes('mtt'),
      optional: true,
      actionLabel: 'Create MTT',
      onAction: () => openCreationFor('MTT'),
    },
    {
      id: 'spin',
      label: 'Launch Your First Spin',
      detail: club.spins_enabled
        ? 'Create A Three-Player Spin Event'
        : 'Enable And Fund Spins First',
      complete: welcomeSpinsEnabled || tournamentKinds.includes('spin'),
      optional: true,
      actionLabel: club.spins_enabled ? 'Create Spin' : 'Set Up Spins',
      onAction: () => (club.spins_enabled ? openCreationFor('SPIN') : setShowOpeningWizard(true)),
    },
    {
      id: 'heads-up',
      label: 'Launch Your First Heads Up Game',
      detail: 'Create A Two-Player Duel',
      complete: welcomeSpinsEnabled || tournamentKinds.includes('sng'),
      optional: true,
      actionLabel: 'Create Heads Up',
      onAction: () => openCreationFor('SNG'),
    },
    {
      id: 'first-player',
      label: 'Invite Your First Player',
      detail: 'Share Your Club Link And Build The Room',
      complete: Number(club.member_count || 0) > 1,
      optional: true,
      actionLabel: 'Invite Player',
      onAction: () => setShowShareSheet(true),
    },
    {
      id: 'first-agent',
      label: 'Configure Your First Agent',
      detail: 'Promote A Player And Assign The Agent Rakeback',
      complete: Boolean(configuredAgentUserId),
      optional: true,
      actionLabel: Number(club.member_count || 0) > 1 ? 'Choose Player' : 'Invite Player First',
      onAction: () =>
        configuredAgentUserId
          ? navigate(`/clubs/${clubId}/members/${configuredAgentUserId}`)
          : Number(club.member_count || 0) > 1
            ? navigate(`/clubs/${clubId}/members`)
            : bounceToInvite(true),
      disabled: !isOwner,
      disabledLabel: 'Owner Required',
    },
  ];
  const launchTasks = resolveClubLaunchTasks(launchTaskList, launchSkips.skippedIds);
  /* THE OWNER'S OPENING JOURNEY, SHOWN TO THE OWNER. The wizard state and the
     agent state are read for the owner alone, so a staff viewer could never
     finish the list and was left with a permanent Owner Required row. */
  const showLaunchChecklist = openingChecklistEligible && isOwner;
  /* Every step complete or validly skipped: the one moment the lobby asks the
     server to latch the list finished (latchOpeningChecklist above). */
  const launchChecklistFinished =
    openingChecklistEligible &&
    isOwner &&
    launchTasks.every((task) => task.complete || task.skipped);

  const allStatusesLabel = allStatusesLabelFor(
    gameSection === 'tournaments' ? 'tournaments' : 'cash'
  );

  const favoritesButton = currentUserId ? (
    <button
      type="button"
      className="lobby-controls__favorites"
      aria-pressed={favoritesOnly}
      onClick={() => {
        haptic.selection();
        selectFavoritesOnly(!favoritesOnly);
      }}
    >
      <IconFavoriteStar filled={favoritesOnly} />
      <LobbyFilterLabel>Favorites</LobbyFilterLabel>
    </button>
  ) : null;

  const filterAndSortButton = (
    <button
      type="button"
      className={`game-bar__filter-btn ${(() => {
        if (gameType === 'ALL') {
          return sortKey !== 'recommended' || includeFixedLimit || showEmptyTables ? 'is-set' : '';
        }
        const fSpec = FILTER_SPECS[gameType as Exclude<FilterGameType, 'ALL'>];
        const fVal = advFilters[gameType as FilterGameType];
        const isFilt = fSpec && fVal && isFilterActive(fSpec, fVal);
        return isFilt || sortKey !== 'recommended' || (showsCash && showEmptyTables)
          ? 'is-set'
          : '';
      })()}`}
      aria-label="Filters And Sort"
      title="Filters And Sort"
      onClick={() => {
        haptic.light();
        setFiltersOpen(true);
      }}
    >
      <IconFilterSliders />
      <LobbyFilterLabel>Filters</LobbyFilterLabel>
    </button>
  );

  return (
    <div className="club-home club-home--unified-mobile">
      <GlobalUXIndicators wsConnected={wsConnected} />

      {/* ── THE CLUB MESSAGE, AT THE DOOR (Dan 2026-09-03) ────────────────────
          "Club Message should appear as a full screen pop up when you enter
          the club, not anywhere baked into the screen."

          Mounted once, here, rather than inside the lobby markup: it is not
          part of the page's layout and must not reserve space in it. It decides
          for itself whether to open, because only the server knows whether THIS
          person has already retired THIS revision of the message. */}
      <ClubEntryMessage
        clubId={club.id}
        clubName={club.name}
        canEdit={noticeEditable}
        onMessageSaved={(next) => {
          setClub((prev) => (prev ? { ...prev, lobby_message: next } : prev));
          // The row under the wallet reads the session's latest save first.
          useClubMessageStore.getState().recordSaved(club.id, next);
        }}
        onOpenAnnouncements={() => navigate(`/clubs/${clubId}/announcements`)}
        onToast={(kind, text) => (kind === 'success' ? toast.success(text) : toast.error(text))}
      />
      {/* Dan 2026-08-19: the resume bar moved into the persistent multi-table
          layer (PersistentTableLayer in App.tsx), which now shows it on EVERY
          non-/table route — a per-page copy here would double-render it. */}
      {/* Animations moved to ClubHomePage.css */}

      {/* ═══════════════════════════════════════════════════════════════════
          LOBBY HEADER — rebuilt 2026-08-20 (Dan).
          One header block instead of four loosely-stacked rows. Every icon in
          here was an emoji glyph (trophy / bar-chart / two-people / chain-link)
          rendered from the platform font, so the same header drew differently
          on every device and broke the house no-emoji-in-source rule. All of
          them are inline SVG on currentColor now — see LobbyIcons.tsx.
      ═══════════════════════════════════════════════════════════════════ */}
      <div className="club-lobby-frame">
        <section className="club-mobile-welcome" aria-labelledby="club-mobile-welcome-title">
          <span>Welcome To The</span>
          <h1 id="club-mobile-welcome-title" title={club.name}>
            {club.name}
          </h1>
        </section>

        {/* The club message used to live here as a phone strip with its own
          inline editor. It is a full-screen greeting at the door now
          (<ClubEntryMessage>, mounted once below), so there is nothing to bake
          into the lobby. Dan 2026-09-03. */}
        <header className="lobby-top">
          {/* ── Club identity + wallet ── */}
          <div className="lobby-top__main">
            <ClubIdentityCard
              className="lobby-top__identity"
              clubName={club.name}
              logoUrl={
                club.logo_url || club.avatar_url
                  ? sizedStorageUrl(club.logo_url || club.avatar_url, 256)
                  : Number(club.club_id) === SHARK_CLUB_ID
                    ? SHARK_CLUB_FALLBACK_LOGO
                    : null
              }
              logoFallback={<span>&#9824;</span>}
              /* THE CARD SHOWS THE POKER ALIAS, NEVER THE REAL NAME (Dan
               2026-09-02): "THE REAL NAME SHOULD NEVER BE DISPLAYED, IT SHOULD
               ALWAYS BE USING THE POKER ALIAS - KingFish instead of the real
               name here."

               This read `display_name || username`, and `display_name` holds
               the legal name on 264 of 1,308 production rows - Dan's own among
               them, which is why his card said "Dan Bekavac" while the alias
               "KingFish" sat unread one column away.

               `playerDisplayName(_, 'arena')` is the house resolver, and it
               already encodes this same instruction from 2026-08-23: "IM DAN
               BEKAVAC ON SOCIAL AND KINGFISH IN THE CLUB ARENA." The prop is
               called pokerAlias; it now actually carries one. */
              pokerAlias={playerDisplayName(currentUser, 'arena')}
              clubId={club.club_id}
              playerId={referralIdFor(currentUser?.player_number)}
              level={clubLevel?.level}
              playersPlaying={playersPlaying}
              arenaStats={
                isAutomaticArena
                  ? {
                      activeCount: playersPlaying,
                      freerollText: arenaFreeroll.text,
                      freerollTitle: arenaFreeroll.title,
                      freerollImminent: arenaFreeroll.imminent,
                      /* "None Scheduled" and "Unavailable" are words, not clocks
                       (2026-09-19); the rail sizes them to fit. Loading prints
                       zeros like every other figure on the card. */
                      freerollIsWord:
                        arenaFreeroll.state === 'none' || arenaFreeroll.state === 'error',
                    }
                  : null
              }
              onCopyClubId={() => {
                void copyText(club.club_id.toString(), 'ClubHomePage.copyClubId').then((ok) =>
                  ok ? toast.success('Club ID Copied') : toast.error('Could Not Copy Club ID')
                );
              }}
              onCopyPlayerId={
                currentUser?.player_number
                  ? () => {
                      const referralId = referralIdFor(currentUser.player_number) ?? '';
                      void copyText(referralId, 'ClubHomePage.copyPlayerId').then((ok) => {
                        if (!ok) toast.error('Could Not Copy');
                        else if (isNamedReferralId(referralId)) toast.success('Referral ID Copied');
                        else toast.success('Player Number Copied');
                      });
                    }
                  : undefined
              }
              shareIcon={<IconShareLink />}
              onShare={
                /* The automatic Diamond Arena has no club_members row, so
                 fn_club_invite_link cannot create a link there: no handler,
                 and the card draws no Share & Invite button. */
                isAutomaticArena
                  ? undefined
                  : () => {
                      /* SHARE & INVITE (Dan 2026-10-15): the link is the SENDER's own
                     short code (smarter.poker/i/<CODE>), so whoever shares it is
                     credited and the new player lands in their downline. It used
                     to be /invite/<club>?ref=<player number>, which sent a
                     signed-out friend to LOGIN and lost the club on the way
                     through signup. The sheet holds the link, Copy, Share, a QR
                     code and the sender's results. */
                      haptic.medium();
                      setShowShareSheet(true);
                    }
              }
            />
            {/* The Bad Beat Jackpot reads its own asset's pool. An arena strip
              appears only when its dedicated Diamond switch is explicitly on. */}
            {(!isAutomaticArena || diamondJackpot?.enabled) && (
              <button
                type="button"
                className="lobby-bbj"
                onClick={() => {
                  haptic.medium();
                  setShowBBJInfo(true);
                }}
                aria-label={`Bad Beat Jackpot: ${
                  isAutomaticArena && diamondJackpot
                    ? diamondJackpot.main_balance.toLocaleString('en-US') + ' Diamonds'
                    : jackpotAmount > 0
                      ? jackpotAmount.toLocaleString('en-US', {
                          minimumFractionDigits: isAutomaticArena ? 0 : 2,
                          maximumFractionDigits: isAutomaticArena ? 0 : 2,
                        })
                      : 'No Pool'
                }`}
              >
                <ClubBBJShell className="lobby-bbj__shell" />
                <span className="lobby-bbj__label">Bad Beat Jackpot</span>
                {isAutomaticArena && diamondJackpot ? (
                  <DiamondJackpotReadout amount={diamondJackpot.main_balance} />
                ) : (
                  <strong className="lobby-bbj__amount">
                    {jackpotAmount > 0
                      ? jackpotAmount.toLocaleString('en-US', {
                          minimumFractionDigits: isAutomaticArena ? 0 : 2,
                          maximumFractionDigits: isAutomaticArena ? 0 : 2,
                        })
                      : '-'}
                  </strong>
                )}
              </button>
            )}
            {!isAutomaticArena && (
              <LobbyPlayerWalletRow
                userId={currentUser?.id}
                clubId={clubId}
                clubBalance={clubMemberBalance}
              />
            )}
            {/* THE CLUB MESSAGE, UNDER THE WALLET (Dan 2026-12-06): "Under the
              Player Wallet Balance should be a space for the Club Message, the
              spot that the club owner can manually add any message for all
              players to see when they log in." This supersedes the 2026-09-03
              "not anywhere baked into the screen" ruling for this one row; the
              greeting at the door is unchanged. Staff tap it to edit. */}
            <LobbyClubMessageRow
              userId={currentUser?.id}
              clubId={club.id}
              clubName={club.name}
              message={club.lobby_message}
              canEdit={noticeEditable}
            />
          </div>

          {/* ── NO SEARCH BOX ────────────────────────────────────────────────
            Dan 2026-08-25 asked for the search-by-name field to be removed
            completely: nobody is ever typing the name of a game.

            Removed rather than hidden. The state, the two filter passes that
            read it, the now-unreachable branch of the empty state, the icon
            import and the stylesheet rules all went with it. A hidden input
            still costs a filter pass over both lists on every render, and a
            dead code path is the thing that gets accidentally revived. Players
            find a game by tab, by the advanced filters and by sort, none of
            which need a name.

            tests/unit/lobbyCardsDoNotFlicker.test.ts asserts the literal UI
            strings are absent from this file, so quoting them here - even in a
            comment - would defeat the check. */}
        </header>

        <BBJInfoModal
          clubId={club.id}
          unionId={unionIdForCreate ?? club.union_id}
          isOpen={showBBJInfo}
          onClose={() => setShowBBJInfo(false)}
          poolId={bbjPoolId}
          asset={isAutomaticArena ? 'diamonds' : 'chips'}
          diamond={diamondJackpot}
          diamondUnavailable={diamondJackpotUnavailable}
          mini={lobbyMini}
          poolAmount={jackpotAmount}
          currentUserId={currentUserId}
        />

        {/* ═══════════════════════════════════════════════════════════════════
          GAME ACTION BAR — every game type, flat, plus explicit sorting
      ═══════════════════════════════════════════════════════════════════ */}
        <section
          className="club-lobby-machine"
          data-opening-checklist={showLaunchChecklist || undefined}
          aria-label={`${club.name} Game Lobby`}
        >
          {/* The lobby must tell the same truth as the felt during the :55
            maintenance break (Dan 2026-09-01): without this it shows live
            counts and working Join buttons for a platform that is
            deliberately standing still. Renders nothing outside a break. */}
          <MaintenanceBreakBanner />
          {showAcademyFirstTwenty && (
            <Suspense fallback={null}>
              <LazyAcademyFirstTwentyLobbyBanner
                tables={tables}
                search={academySearch}
                clubId={clubId || null}
                seatsClosedReason={arenaSeatsClosedLabel || null}
                onSitRecommendedTable={(recTableId) => {
                  haptic.medium();
                  navigate(withClubContext(`/table/${recTableId}`, clubId));
                }}
                onFallbackScroll={() => {
                  document
                    .getElementById('lobby-game-section-controls')
                    ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
              />
            </Suspense>
          )}
          <ClubLobbyCommandTop
            /* Controls stay in document flow and return only at their original
             position. Opening the sheet never changes that scroll contract. */
            holdFilters={filtersOpen}
            resetKey={clubId ?? ''}
            welcome={
              /* The welcome block keeps the club name and loses the message.
               The lobby message is a full-screen greeting at the door now
               (ClubEntryMessage), and this element was the third place it was
               baked into the page, each with its own editor and its own length
               cap. Dan 2026-09-03. */
              <div className="lobby-top__notice">
                <div className="club-lobby-command-top__welcome-copy">
                  <span className="club-lobby-command-top__welcome-eyebrow">Welcome To The</span>
                  <h2 className="club-lobby-command-top__club-name">{club.name}</h2>
                  {/* The TAGLINE, not the day's message. It used to reach the
                    lobby only as the second link of the removed strip's
                    fallback chain, so taking that strip out would have left a
                    club that wrote a tag line with nowhere to show it. It
                    belongs here anyway: this is the club's permanent identity
                    line, and it is the one thing on this block that is safe to
                    bake in, because it does not change from one day to the
                    next. The owner types it, so it is data: Title Cased where
                    it is printed (skill v1.5.0), like every other string a
                    player reads. */}
                  {club.tagline?.trim() && (
                    <p className="club-lobby-command-top__tagline">
                      {titleCase(club.tagline.trim())}
                    </p>
                  )}
                </div>
              </div>
            }
            controls={
              <section
                className="lobby-controls"
                data-layout="streamlined"
                aria-label="Browse Games"
              >
                <div className="lobby-controls__heading">
                  <strong className="lobby-controls__title">Find Your Game</strong>
                </div>
                <LobbyGameSections
                  selected={gameSection}
                  onToggle={(section) => {
                    if (gameSection === section) return;
                    haptic.selection();
                    setFiltersOpen(false);
                    setGameSection(section);
                    /* The saved status filter is left as it is: a status that
                       does not apply to cash games is shown as All there
                       (cashStatusFilter) instead of being overwritten. */
                    const matching =
                      section === 'cash'
                        ? gameType === 'ALL' || CASH_TYPES.includes(gameType)
                        : TOURNAMENT_TYPES.includes(gameType);
                    // Opening a family is itself a preference, including ALL cash.
                    selectGameType(matching ? gameType : section === 'cash' ? 'ALL' : 'MTT');
                  }}
                />
                {gameSection && (
                  <div id="lobby-game-section-controls">
                    {canCreateClubGames && (
                      <div className="lobby-controls__operator-actions">
                        <GameCreationActions
                          managementPath={`/clubs/${clubId}/table-management`}
                          compact
                          only={CREATE_TARGET_FOR_TAB[gameType]}
                          tableGame={CREATE_TABLE_GAME_FOR_TAB[gameType]}
                          desktopOnly
                          onNavigate={(path) => navigate(path)}
                        />
                      </div>
                    )}
                    <div className="game-bar">
                      <div className="game-bar__types" role="tablist" aria-label="Game Type">
                        {GAME_TYPE_TABS.filter((tab) =>
                          tabsInSection(gameSection === 'cash' ? 'cash' : 'tournaments').includes(
                            tab.key
                          )
                        ).map((tab) => (
                          <button
                            key={tab.key}
                            type="button"
                            role="tab"
                            aria-selected={gameType === tab.key}
                            className={`game-bar__type ${gameType === tab.key ? 'is-active' : ''}`}
                            onClick={() => {
                              haptic.selection();
                              selectGameType(tab.key);
                            }}
                          >
                            <span className="game-bar__type-label">{tab.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Compact Status / Favorites / Filters chrome row */}
                    <div className="lobby-refinements">
                      {gameType === 'ALL' ? (
                        <div className="quickprefs">
                          <div
                            className="quickprefs__row quickprefs__row--status"
                            aria-label={GAME_STATUS_MENU_LABEL}
                          >
                            {(() => {
                              const currentAllStatus =
                                gameSection === 'cash' ? cashStatusFilter : allStatusFilter;
                              const activeStatusLabel =
                                currentAllStatus === 'ALL'
                                  ? allStatusesLabel
                                  : (ALL_STATUS_FILTERS.find((s) => s.key === currentAllStatus)
                                      ?.label ?? allStatusesLabel);
                              return (
                                <LobbyMenu
                                  ariaLabel={GAME_STATUS_MENU_LABEL}
                                  triggerClassName="lobby-status-menu__trigger"
                                  closeOnSelect
                                  active={currentAllStatus !== 'ALL'}
                                  label={activeStatusLabel}
                                >
                                  {ALL_STATUS_FILTERS.map((status) => (
                                    <button
                                      key={status.key}
                                      type="button"
                                      className={`quickprefs__chip ${currentAllStatus === status.key ? 'is-on' : ''}`}
                                      aria-pressed={currentAllStatus === status.key}
                                      onClick={() => {
                                        haptic.selection();
                                        setAllStatusFilter(status.key);
                                      }}
                                    >
                                      <LobbyFilterLabel>
                                        {status.key === 'ALL' ? allStatusesLabel : status.label}
                                      </LobbyFilterLabel>
                                    </button>
                                  ))}
                                </LobbyMenu>
                              );
                            })()}
                            {favoritesButton}
                            {filterAndSortButton}
                          </div>
                        </div>
                      ) : (
                        (() => {
                          const qSpec = FILTER_SPECS[gameType as Exclude<FilterGameType, 'ALL'>];
                          if (!qSpec) return null;
                          const qVal =
                            advFilters[gameType as FilterGameType] ?? emptyFilterValue(qSpec);

                          return (
                            <div className="quickprefs">
                              <div
                                className="quickprefs__row quickprefs__row--status"
                                aria-label={GAME_STATUS_MENU_LABEL}
                              >
                                <LobbyMenu
                                  ariaLabel={GAME_STATUS_MENU_LABEL}
                                  triggerClassName="lobby-status-menu__trigger"
                                  active={qVal.statuses.length > 0}
                                  label={statusMenuSummaryLabel(
                                    qVal.statuses,
                                    qSpec.statuses,
                                    allStatusesLabel
                                  )}
                                >
                                  <button
                                    type="button"
                                    className={`quickprefs__chip ${qVal.statuses.length === 0 ? 'is-on' : ''}`}
                                    aria-pressed={qVal.statuses.length === 0}
                                    onClick={() => {
                                      haptic.selection();
                                      const next: FilterStore = {
                                        ...advFilters,
                                        [gameType]: { ...qVal, statuses: [] },
                                      };
                                      setAdvFilters(next);
                                      if (resolvedClubId) persistAdvFilters(resolvedClubId, next);
                                    }}
                                  >
                                    <LobbyFilterLabel>{allStatusesLabel}</LobbyFilterLabel>
                                  </button>
                                  {qSpec.statuses.map((sf) => {
                                    const on = qVal.statuses.includes(sf.key);
                                    return (
                                      <button
                                        key={sf.key}
                                        type="button"
                                        className={`quickprefs__chip ${on ? 'is-on' : ''}`}
                                        aria-pressed={on}
                                        onClick={() => {
                                          haptic.selection();
                                          const next: FilterStore = {
                                            ...advFilters,
                                            [gameType]: {
                                              ...qVal,
                                              statuses: on
                                                ? qVal.statuses.filter((k) => k !== sf.key)
                                                : [...qVal.statuses, sf.key],
                                            },
                                          };
                                          setAdvFilters(next);
                                          if (resolvedClubId)
                                            persistAdvFilters(resolvedClubId, next);
                                        }}
                                      >
                                        <LobbyFilterLabel>{sf.label}</LobbyFilterLabel>
                                      </button>
                                    );
                                  })}
                                </LobbyMenu>
                                {favoritesButton}
                                {filterAndSortButton}
                              </div>
                            </div>
                          );
                        })()
                      )}
                    </div>
                    <div className="lobby-sortline">
                      <strong className="lobby-sortline__title">
                        {gameSection === 'cash' ? 'Cash Games' : 'Tournaments'}
                      </strong>
                      {showsCash && (
                        <>
                          <button
                            type="button"
                            className={`quickprefs__chip ${!showEmptyTables ? 'is-on' : ''}`}
                            aria-pressed={!showEmptyTables}
                            onClick={() => {
                              haptic.selection();
                              setShowEmptyTables(false);
                            }}
                          >
                            <LobbyFilterLabel>Active Now</LobbyFilterLabel>
                          </button>
                          <button
                            type="button"
                            className={`quickprefs__chip ${showEmptyTables ? 'is-on' : ''}`}
                            aria-pressed={showEmptyTables}
                            onClick={() => {
                              haptic.selection();
                              setShowEmptyTables(true);
                            }}
                          >
                            <LobbyFilterLabel>All Games</LobbyFilterLabel>
                          </button>
                          {!arenaSeatsClosedLabel && quickSeatTarget && (
                            <button
                              type="button"
                              className="quickprefs__chip is-on"
                              disabled={preparingCashScope === gameEntryScope}
                              onClick={() => {
                                haptic.selection();
                                void handleJoinTable(quickSeatTarget.id);
                              }}
                            >
                              <LobbyFilterLabel>Quick Seat</LobbyFilterLabel>
                            </button>
                          )}
                        </>
                      )}
                      <span className="lobby-sortline__rule" aria-hidden="true" />
                      <LobbyMenu
                        ariaLabel="Sort Games"
                        triggerClassName="lobby-sortline__trigger"
                        align="end"
                        closeOnSelect
                        label={
                          <>
                            <span className="lobby-sortline__prefix">Sort:</span>{' '}
                            <span className="lobby-sortline__value">
                              {sortKeyShortLabel(sortKey, showsCash)}
                            </span>
                          </>
                        }
                      >
                        {(showsCash || gameType === 'SPIN' || gameType === 'SNG'
                          ? SORT_OPTIONS.filter((option) => option.key !== 'starting_soon')
                          : SORT_OPTIONS
                        ).map((option) => (
                          <button
                            key={option.key}
                            type="button"
                            className={`quickprefs__chip ${sortKey === option.key ? 'is-on' : ''}`}
                            aria-pressed={sortKey === option.key}
                            onClick={() => {
                              haptic.selection();
                              selectSortKey(option.key);
                            }}
                          >
                            <span className="lobby-menu__item-label">{option.label}</span>
                          </button>
                        ))}
                      </LobbyMenu>
                    </div>
                  </div>
                )}
              </section>
            }
            /* The chip-club campaign opens announcements, an operator surface
             the Diamond boundary deliberately does not admit. Do not advertise
             another club's event or send an Arena player to the safe shell. */
            campaign={
              !isAutomaticArena && club.banner_url && !isRetiredClubBanner(club.banner_url) ? (
                <button
                  type="button"
                  className="club-lobby-command-top__campaign-button"
                  aria-label={`Open ${club.name} Promotions`}
                  onClick={() => {
                    haptic.selection();
                    navigate(`/clubs/${clubId}/announcements`);
                  }}
                >
                  {/* The <picture> wrapper stays although both regimes now resolve
                  to the same file: it is the box the campaign bay's CSS sizes
                  (`.club-lobby-command-top__campaign-picture`), and it is where
                  a per-breakpoint <source> goes if a club ever ships two crops
                  of its own banner. */}
                  <picture className="club-lobby-command-top__campaign-picture">
                    <img src={club.banner_url} alt={`${club.name} Promotion`} />
                  </picture>
                </button>
              ) : null
            }
          />

          {/* Whether the account has the player's last change (2026-11-05). */}
          {currentUserId && (
            <PreferenceSaveStatus
              floating
              prefixes={[
                `${currentUserId}:lobby:${resolvedClubId ?? ''}`,
                `${currentUserId}:favorites`,
                `${currentUserId}:page`,
              ]}
            />
          )}
          {gameSection && (
            <StickyLobbyFilters
              gameLabel={GAME_TYPE_TABS.find((tab) => tab.key === gameType)?.label ?? 'Games'}
              favoritesOnly={favoritesOnly}
              showFavorites={Boolean(currentUserId)}
              sortOnly={false}
              onBrowse={(button) => {
                button
                  .closest('.club-home')
                  ?.querySelector('.lobby-controls__heading')
                  ?.scrollIntoView({ block: 'start' });
              }}
              onFavorites={() => selectFavoritesOnly(!favoritesOnly)}
              onFilters={() => setFiltersOpen(true)}
            />
          )}

          {/* The Welcome Package receipt outlives the opening checklist latch.
            Every owner club asks its authoritative RPC; old clubs answer
            ineligible and render nothing, while an entitled first club keeps
            its package and reset control after the checklist is complete. */}
          {isOwner && (
            <ClubWelcomePackage
              clubId={club.id}
              clubName={club.name}
              onStateChange={setWelcomePackageState}
            />
          )}
          {isOwner && openingBankError && (showLaunchChecklist || showOpeningWizard) && (
            <p role="alert">
              Could Not Read The Club Bank.{' '}
              <button type="button" onClick={() => setOpeningBankRead((value) => value + 1)}>
                Retry Bank Read
              </button>
            </p>
          )}
          {showLaunchChecklist && (
            <details>
              <summary className="sc-label sc-ink--blue">Customize Club (Optional)</summary>
              <ClubLaunchProgress
                key={`${club.id}:${currentUserId || 'unknown'}`}
                clubId={club.id}
                viewerId={currentUserId || 'unknown'}
                clubName={club.name}
                openingBank={club.chip_treasury == null ? null : Number(club.chip_treasury)}
                tasks={launchTasks}
                skips={launchSkips}
                waitForCompletion
              />
            </details>
          )}
          <ClubLaunchCompletionLatch
            resolved={launchChecklistFinished}
            onResolved={latchOpeningChecklist}
          />

          {/* The footer is the permanent Diamond Spins entry. Keep the
            eligible zero-chip invitation without a middle promotional strip.

            NOT IN THE DIAMOND ARENA (2026-09-19). "Out Of Chips? ... Chip
            Prizes Paid Into Your Club Wallet" invites the player to a wheel
            that credits the host club's chip balance, and the arena club must
            never acquire one (programme rule). The arena has no chip wallet to
            run out of; the prompt is a chip club feature and stays on chip
            clubs, where nothing changes. */}
          {!isAutomaticArena && <DiamondBustPrompt clubId={resolvedClubId || club.id} />}

          {/* `club.id` is the fallback, not a second source of truth: this markup
          only renders past the `if (!club) return` guard, so it is always
          present, while resolvedClubId stays null forever if the slug lookup
          missed. Without it, Filters and Create Game set state, played a
          haptic and opened nothing, with no error to explain why. */}
          {filtersOpen && (resolvedClubId || club?.id) && (
            <AdvancedFilters
              key={`${currentUser?.id ?? 'guest'}:${resolvedClubId || club!.id}`}
              clubId={resolvedClubId || club!.id}
              initialType={gameType as FilterGameType}
              allowedTypes={
                gameSection === 'cash'
                  ? (CASH_TYPES as FilterGameType[])
                  : (TOURNAMENT_TYPES as FilterGameType[])
              }
              onClose={() => {
                /* Filters save on every click inside the sheet (Dan 2026-08-30),
                 so closing without Apply must still show what was saved -
                 re-read storage so the lobby matches the persisted store. */
                setFiltersOpen(false);
                /* The sheet has already saved (and synced) every change, so
                 the lobby takes its store and a late row reply must not. */
                advFiltersTouched.current = true;
                setAdvFilters(loadFilters(resolvedClubId || club!.id, currentUser?.id ?? null));
              }}
              onApply={(next: FilterStore) => {
                advFiltersTouched.current = true;
                setAdvFilters(next);
              }}
              sortKey={sortKey}
              onSortChange={selectSortKey}
              onTypeChange={selectGameType}
              sortOptions={
                showsCash || gameType === 'SPIN' || gameType === 'SNG'
                  ? SORT_OPTIONS.filter((option) => option.key !== 'starting_soon')
                  : SORT_OPTIONS
              }
              sortOnly={gameType === 'ALL'}
              noteVisibility={
                notedFilter.options.length > 0
                  ? {
                      options: notedFilter.options,
                      value: notedFilter.value,
                      onChange: (next) => {
                        haptic.selection();
                        notedFilter.setValue(next as NoteFilterValue);
                      },
                    }
                  : undefined
              }
              cashVisibility={
                showsCash
                  ? {
                      showEmptyTables,
                      onToggleShowEmptyTables: () => {
                        haptic.selection();
                        setShowEmptyTables((shown) => !shown);
                      },
                      ...(gameType === 'ALL'
                        ? {
                            includeFixedLimit,
                            onToggleIncludeFixedLimit: () => {
                              haptic.selection();
                              setIncludeFixedLimit((included) => !included);
                            },
                          }
                        : {}),
                    }
                  : undefined
              }
            />
          )}

          {/* The standalone STATUS REFINEMENT row was folded into the quick
          preferences block above on 2026-08-21. Keeping both would have shown
          the same four chips twice, a few pixels apart, with the lower copy
          the only working one. */}

          {/* ═══════════════════════════════════════════════════════════════════
          RESULT COUNT
          ─────────────────────────────────────────────────────────────────
          The lobby runs 60 to 170 cards and three independent things narrow
          it, one of which (Advanced Filters) is SAVED and survives a reload.
          Without a count, a player who set a filter days ago sees a short
          list and reads it as "this club is dead" rather than "you are
          looking at 12 of 170". The count only claims "of N" when something
          is actually narrowing, so it never implies a filter that is not set,
          and it carries the same one-tap clear the empty state uses.
      ═══════════════════════════════════════════════════════════════════ */}
          {/* Dan 2026-08-24: "REMOVE THE 30 GAMES, WE DON'T NEED THAT." The bare
          count is gone. What remains is the line that only renders when a
          filter or a search is actively hiding games — that one is not a
          statistic, it is the explanation for why the list looks short, and
          it carries the one-tap clear. */}
          {/* ═══════════════════════════════════════════════════════════════════
          LOBBY V2 — dense line-based game table + game lobby panel
          ─────────────────────────────────────────────────────────────────
          One compact row per game, columns adapted to the selected category.
          Clicking a row SELECTS it and opens the CasinoPlaque game lobby —
          it never joins, registers, or spends. All commit actions live in
          the panel and reuse the existing platform flows.
      ═══════════════════════════════════════════════════════════════════ */}
          <div className="club-home__games club-home__games--v2" hidden={!gameSection}>
            {/* Render while loading too: LobbyTable owns the skeleton rows, and
            gating on entries>0 made them unreachable - first load flashed the
            empty state instead (review 2026-08-22). */}
            {gameSection && (lobbyEntries.length > 0 || loading || showPrivateMatchRows) && (
              <LobbyTable
                entries={lobbyEntries}
                renderPinnedRows={
                  showPrivateMatchRows
                    ? (colSpan) => (
                        <PrivateMatchTopBar
                          format={gameType === 'SPIN' ? 'spin' : 'heads_up'}
                          colSpan={colSpan}
                          canCreate={canCreatePrivateMatch}
                          activeMatches={activePrivateMatchesForTab}
                          closingId={closingPrivateMatchId}
                          onOpenCreate={() =>
                            setCreatePrivateFormat(gameType === 'SPIN' ? 'spin' : 'heads_up')
                          }
                          onOpenMatch={(match) => {
                            if (match.info.tableId) {
                              navigate(
                                withClubContext(
                                  `/table/${match.info.tableId}${match.info.isCreator ? '?held=1' : ''}`,
                                  clubId
                                )
                              );
                            } else {
                              const found = lobbyEntries.find(
                                (e) => e.id === match.info.tournamentId
                              );
                              if (found) openEntry(found);
                            }
                          }}
                          onShareLink={(match) =>
                            void handleSharePrivateMatch(match, clubInviteCode)
                          }
                          onCloseMatch={(id) => void handleClosePrivateMatch(id)}
                        />
                      )
                    : undefined
                }
                tournamentSnapshot={tournaments}
                clubId={club.id}
                category={gameType as LobbyCategory}
                selectedId={panelOpen ? selectedId : null}
                onSelect={openEntry}
                onActivate={openEntry}
                loading={loading}
                ctx={lobbyCtx}
                /* A Sort By the player chose for this tab is obeyed over the
                 featured pin wherever it is the board's order (ALL). */
                requestedOrder={requestedOrder}
                preferPageOrder={
                  !showsCash &&
                  viewPrefs.sortByTab[gameType as keyof typeof viewPrefs.sortByTab] != null &&
                  (sortKey === 'starting_soon' || (sortKey === 'recommended' && gameType !== 'MTT'))
                }
                orderLabel={SORT_OPTIONS.find((o) => o.key === sortKey)?.label}
                onHeadingSort={followHeadingSort}
                orderChosen={
                  viewPrefs.sortByTab[gameType as keyof typeof viewPrefs.sortByTab] != null
                }
              />
            )}

            {/* ═══════════════════════════════════════════════════════════════
            EMPTY STATE — say WHY, and offer the way out
            ───────────────────────────────────────────────────────────────
            AUDIT 2026-08-21. This said "No tables available / wait for the
            owner to create tables" for every empty result, and hid itself from
            owners entirely (`!isOwner`). Both are wrong, and the filter fix in
            this same pass makes them dangerous: filters now genuinely filter,
            so the most likely reason a lobby is empty is the player's own
            search or saved preferences - and the screen was blaming the club
            for it while offering no way back. An owner who over-filters saw a
            blank grid with no message at all.

            It now distinguishes the three real causes and, when the player
            caused it, clears the cause in one tap.
        ═══════════════════════════════════════════════════════════════ */}
            {gameSection &&
              !loading &&
              lobbyEntries.length === 0 &&
              (() => {
                // Same three causes the result count reads, from the same place.
                const totalHere = totalGameCount;
                const { filtered } = narrowing;
                const narrowed = narrowing.any;
                const emptyCashHidden =
                  showsCash &&
                  !showEmptyTables &&
                  boardTables.some(
                    (table) =>
                      (gameType === 'ALL' || cashKind(table) === gameType) &&
                      cashBoardVisible(table as unknown as LobbyTableRow, true) &&
                      !cashBoardVisible(table as unknown as LobbyTableRow)
                  );

                return (
                  <div className="empty-tables">
                    {emptyCashHidden ? (
                      <>
                        <p>No Active Tables Match This View</p>
                        <p className="empty-hint">
                          Empty Tables Are Hidden. Select Show Empty Tables To Include Them.
                        </p>
                        <div className="empty-actions">
                          <button
                            type="button"
                            className="empty-action"
                            onClick={() => {
                              haptic.selection();
                              setShowEmptyTables(true);
                            }}
                          >
                            Show Empty Tables
                          </button>
                        </div>
                      </>
                    ) : totalHere === 0 ? (
                      <>
                        <p>{showTournaments ? 'No Tournaments Yet' : 'No Tables Yet'}</p>
                        <p className="empty-hint">
                          Nothing Is Running Here Right Now. New Games Open All The Time.
                        </p>
                        {/* HOUSE ADS, `empty_state` (2026-08-28). Declared in Phase
                        1 and wired to nothing until now.

                        Deliberately ONLY this branch. The other three empty
                        views each carry a remedy - "Show All Games" - and an
                        advert beside a fix competes with the fix. This is the
                        one where the club genuinely has nothing running and the
                        player has nothing to tap, which is the entire
                        justification for the slot: it fills space that is dead,
                        rather than displacing something somebody came for.

                        A picture, since 2026-09-13 - the 3:4 poster, fluid and
                        contained, the same standard as every other surface.
                        The text card that stood here is gone from the codebase. */}
                        <HouseAdRotator
                          slot="empty_state"
                          clubId={resolvedClubId}
                          className="ad-rotator--poster"
                          onNavigate={(path) => {
                            haptic.selection();
                            if (
                              isDiamondJackpotAdvertTarget(path, isAutomaticArena, [
                                clubId,
                                resolvedClubId,
                                club.id,
                              ])
                            ) {
                              setShowBBJInfo(true);
                              return;
                            }
                            navigate(path);
                          }}
                        />
                      </>
                    ) : !narrowed ? (
                      <>
                        {/* ALL IS A SCOPE, NOT EVERYTHING (2026-08-26). The ALL tab
                        deliberately carries cash and joinable MTTs only - never
                        a Spin, never a Heads Up, never a tournament that has
                        stopped registering. With no search and no filter set,
                        `narrowed` is false, so a club running five Spins and
                        three running MTTs was told "Nothing Is Running Here
                        Right Now" with eight live games one tab away. The count
                        is the proof it was wrong, so the count is what it
                        says. */}
                        <p>Nothing On This Tab Right Now</p>
                        <p className="empty-hint">
                          {totalHere.toLocaleString()}
                          {countsCapped ? '+' : ''} Game{totalHere === 1 ? ' Is' : 's Are'} Open In
                          This Club. Spins And Heads Up Have Their Own Tabs, And So Do Tournaments
                          Already Under Way.
                        </p>
                      </>
                    ) : !filtered ? (
                      favoritesOnly ? (
                        <>
                          {/* Dan 2026-09-01: the Favorites toggle persisted from
                          an earlier visit and this branch blamed the TAB
                          ("None Of This Type Right Now") while 980 cash games
                          sat one toggle away. When Favorites is the narrowing,
                          say Favorites. Same rule as the comment below: name
                          the real cause. */}
                          <p>No Favorites On This Tab</p>
                          <p className="empty-hint">
                            The Favorites Filter Is On And Nothing Here Is Marked As A Favorite Yet.{' '}
                            {totalHere.toLocaleString()}
                            {countsCapped ? '+' : ''} Game
                            {totalHere === 1 ? ' Is' : 's Are'} Open In This Club.
                          </p>
                          <div className="empty-actions">
                            <button className="empty-action" onClick={clearAllNarrowing}>
                              Show All Games
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          {/* Tab is the ONLY narrowing: blaming "filters" here
                          sent players hunting for filters they never set
                          (QA 2026-08-22). Name the real cause. */}
                          <p>Nothing Here On This Tab</p>
                          <p className="empty-hint">
                            {totalHere.toLocaleString()}
                            {countsCapped ? '+' : ''} Game{totalHere === 1 ? ' Is' : 's Are'} Open
                            In This Club, Just None Of This Type Right Now.
                          </p>
                          <div className="empty-actions">
                            <button className="empty-action" onClick={clearAllNarrowing}>
                              Show All Games
                            </button>
                          </div>
                        </>
                      )
                    ) : (
                      <>
                        <p>Nothing Matches Your Filters</p>
                        <p className="empty-hint">
                          {totalHere.toLocaleString()}
                          {countsCapped ? '+' : ''} Game{totalHere === 1 ? ' Is' : 's Are'} Open In
                          This Club, But The Filters On This Tab Hide{' '}
                          {totalHere === 1 ? 'It' : 'Them All'}.
                        </p>
                        <div className="empty-actions">
                          <button className="empty-action" onClick={clearAllNarrowing}>
                            Show All Games
                          </button>
                          {filtered && (
                            <button
                              className="empty-action empty-action--ghost"
                              onClick={() => {
                                haptic.light();
                                setFiltersOpen(true);
                              }}
                            >
                              Edit Filters
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })()}
          </div>
        </section>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════
          SELECTED GAME LOBBY — CasinoPlaque panel (renders ONLY for the
          selected game; closes on Escape, backdrop, or the X)
      ═══════════════════════════════════════════════════════════════════ */}
      {panelOpen && selectedEntry && clubId && (
        <GameLobbyPanel
          embedded={Boolean(clubIdOverride)}
          entry={selectedEntry}
          clubId={clubId}
          inviteCode={clubInviteCode}
          currentUserId={currentUserId}
          waitlisted={
            waitlistedTableIds.has(selectedEntry.id) ||
            Boolean(selectedEntry.game && waitlistedTableIds.has(selectedEntry.game.id))
          }
          seated={
            seatedTableIds.has(selectedEntry.id) ||
            Boolean(selectedEntry.game && seatedTableIds.has(selectedEntry.game.id))
          }
          registered={registeredTournamentIds.has(selectedEntry.id)}
          /* `deletingTableId` was set in three places and read in none, so a
             table delete showed no busy state anywhere; `isRegisteringMtt`
             came out of useTournamentRegistration and was likewise never
             used, so the Register CTA had no pending state of its own. Both
             feed the panel's busy flag now, which is the control that was
             built for exactly this. */
          busy={
            actionBusy ||
            preparingCashTable ||
            waitlistActionBusy ||
            isRegisteringMtt ||
            deletingTableId !== null
          }
          onClose={() => setPanelOpen(false)}
          onJoinTable={handleJoinTable}
          onViewCashTable={handleViewCashTable}
          seatsClosedLabel={arenaSeatsClosedLabel}
          registrationClosedLabel={arenaRegistrationClosedLabel}
          onWaitlistToggle={handleLobbyWaitlistToggle}
          onRegister={handleRegister}
          onUnregister={handleUnregister}
          onSpinJoin={(t, variant) => {
            setPanelOpen(false);
            spinQuickJoin({ id: t.id, name: t.name, buy_in_amount: t.buy_in_amount }, variant);
          }}
          /* THE TICK FOR STAFF (Dan 2026-09-05): a club's staff read the
             controller's last tick on a must-move game's lobby panel. Same
             test as the notice board's editability. */
          staff={isOwner || isClubStaff(userRole)}
          canDelete={
            (isOwner || userRole === 'admin' || userRole === 'co_owner') &&
            selectedEntry.players === 0 &&
            /* resolvedClubId, not clubId (2026-08-28 audit). On a `/clubs/:slug`
               route `clubId` is the SLUG while `raw.club_id` is a UUID, so this
               comparison was always false and the owner's table-close button
               was silently absent from the panel for every game that carries a
               club_id — which is all of them. The resolved UUID is in scope and
               is what every other comparison in this file uses. */
            (!(selectedEntry.raw as any).club_id ||
              (selectedEntry.raw as any).club_id === resolvedClubId)
          }
          onDeleteTable={(id) => {
            setPanelOpen(false);
            setDeleteTableConfirm({ show: true, tableId: id, tableName: selectedEntry.name });
          }}
        />
      )}

      {/* ═══════════════════════════════════════════════════════════════════
                BACKGROUND IMAGE (Premium Bar Scene)
            ═══════════════════════════════════════════════════════════════════ */}

      {/* ═══════════════════════════════════════════════════════════════════
                BOTTOM NAVIGATION BAR
            ═══════════════════════════════════════════════════════════════════ */}
      {/* SPIN QUICK-JOIN overlay — covers the register -> seat wait. */}
      {spinJoin && (
        <div className="spin-join-overlay" role="status">
          <div className="spin-join-card">
            <div className="spin-join-spinner" aria-hidden="true" />
            <div className="spin-join-title">{spinJoin.stage}</div>
            <div className="spin-join-sub">{spinJoin.name}</div>
            <button
              type="button"
              className="spin-join-cancel"
              onClick={() => {
                spinJoinCancelRef.current = true;
                setSpinJoin(null);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {createPrivateFormat && (
        <CreatePrivateMatchModal
          isOpen
          format={createPrivateFormat}
          templates={
            createPrivateFormat === 'spin'
              ? offeredPrivateSpinTemplates
              : offeredPrivateHeadsUpTemplates
          }
          onClose={() => setCreatePrivateFormat(null)}
          onCreated={(hold) => {
            setCreatePrivateFormat(null);
            setPrivateLobbyTick((n) => n + 1);
            toast.success('Private Match Created, Your Seat Is Bought');
            if (hold.tableId) {
              navigate(withClubContext(`/table/${hold.tableId}?held=1`, clubId));
            }
          }}
        />
      )}

      {/* Confirm Modal for Table Closure */}
      <ConfirmModal
        isOpen={deleteTableConfirm.show}
        title="Close Table"
        message={`Close table "${deleteTableConfirm.tableName || ''}"? It can only close after every player has left.`}
        variant="danger"
        confirmText="Close Table"
        onConfirm={async () => {
          if (deleteTableConfirm.tableId) {
            const id = deleteTableConfirm.tableId;
            setDeleteTableConfirm({ show: false, tableId: null, tableName: null });
            setDeletingTableId(id);
            try {
              await gameManagementService.close('table', id);
              setTables((prev) => prev.filter((t) => t.id !== id));
              toast.success('Table Closed');
            } catch (err) {
              reportError(err, 'ClubHomePage.Failed_to_close_table');
              toast.error(err instanceof Error ? err.message : 'Failed To Close Table');
            } finally {
              setDeletingTableId(null);
            }
          }
        }}
        onCancel={() => setDeleteTableConfirm({ show: false, tableId: null, tableName: null })}
      />
      <MidwayMttServerUpdateModal
        isOpen={showMttUpdateModal && mttStartHold.blocked}
        message={mttStartHold.popupMessage}
        onClose={() => setShowMttUpdateModal(false)}
      />

      {club && !isAutomaticArena && (
        <ShareInviteSheet
          isOpen={showShareSheet}
          quickStart={quickStartInvite}
          onClose={() => {
            setShowShareSheet(false);
            setQuickStartInvite(false);
          }}
          clubId={club.id}
          clubName={club.name}
          clubNumber={club.club_id}
          inviterAlias={playerDisplayName(currentUser, 'arena')}
          canSeeClubStats={
            isOwner ||
            ['co_owner', 'admin', 'super_agent', 'agent', 'sub_agent'].includes(String(userRole))
          }
        />
      )}
      {showOpeningWizard &&
        isOwner &&
        club &&
        openingChecklistEligible &&
        (club.chip_treasury == null ? (
          <p aria-live="polite">
            {openingBankError ? 'Club Bank Balance Unavailable' : 'Reading Club Bank...'}
          </p>
        ) : (
          <ClubOpeningWizard
            clubId={club.id}
            clubName={club.name}
            clubBank={Number(club.chip_treasury) || 0}
            initialTagline={club.tagline ?? null}
            welcomePackage={welcomePackageState}
            onClose={() => {
              setShowOpeningWizard(false);
              /* A close can follow a setup the server already holds (the
               wizard's "Already Completed" answer closes it): read the setup
               state once more through the existing load path above, so the
               checklist step resolves without a reload. One read, no timer. */
              setOpeningSetupReadRevision((revision) => revision + 1);
            }}
            onComplete={({ clubBankAfter, spinsEnabled, tagline }) => {
              setClub((previous) =>
                previous
                  ? {
                      ...previous,
                      chip_treasury: clubBankAfter,
                      spins_enabled: spinsEnabled,
                      tagline,
                    }
                  : previous
              );
              setOpeningSetupComplete(true);
              setShowOpeningWizard(false);
            }}
          />
        ))}
    </div>
  );
}
