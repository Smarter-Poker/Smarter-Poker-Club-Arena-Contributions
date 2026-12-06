import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { NotedPlayerMark } from '../components/common/PlayerNoteMarker';
import { usePlayerPreference } from '../hooks/usePlayerPreference';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { rosterCardPitchFor } from '../lib/rosterCardPitch';
import {
  Link,
  useLocation,
  useNavigate,
  useNavigationType,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import { getAvatarWithFallback, generateAvatarSvg } from '../utils/avatarGenerator';
import { useAuthUser } from '../hooks/useAuthUser';
import { useCommittedRosterSearch } from '../hooks/useCommittedRosterSearch';
import { createRosterRefreshFloor } from '../lib/rosterRefreshFloor';
import {
  useLiveStates,
  orderByActivity,
  useClubLiveSeats,
  useLoadedPresence,
  type LiveState,
} from '../hooks/useRosterLiveOrder';
import { recheckClubLiveSeats, type LiveSeat } from '../lib/clubLiveSeats';
import LiveNowStrip from '../components/club/LiveNowStrip';
import { withStakes } from '../utils/tableEyebrow';
import {
  WATCH_ERROR_MESSAGE,
  WATCH_LEFT_MESSAGE,
  watchMemberTable,
} from '../components/club/watchMemberTable';
import { useSharedMinuteTick } from '../hooks/useSharedMinuteTick';
import { lastSeenIsWithinADay, memberLastSeenLabel } from '../utils/memberLastSeen';
import { useMasterBusSubscriptions } from '../hooks/useMasterBusSubscription';
import { useMasterBusChannel } from '../hooks/useMasterBusChannel';
import { useMasterBusBroadcastChannel } from '../hooks/useMasterBusBroadcastChannel';
import { useRosterWalletUpdates } from '../hooks/useRosterWalletUpdates';
import { useToast } from '../components/common/Toast';
import { useVirtualScroll } from '../hooks/useVirtualScroll';
import PageSkeleton from '../components/common/PageSkeleton';
import PageBar from '../components/help/PageBar';
import type { TutorialStep } from '../components/help/PageHelp';
import MemberTransactionHistory from '../components/club/MemberTransactionHistory';
import RoleBadge, { roleColor } from '../components/club/RoleBadge';
import RosterConnectionStatus from '../components/club/RosterConnectionStatus';
import { ClubNotFoundError, resolveClubUUIDStrict } from '../utils/strictClubIdResolver';
import { reportError } from '../utils/errorReporter';
import { type RosterConnectionState } from '../utils/rosterReadReliability';
import { countFigure, feeFigure, formatWalletChips, winLossChips } from '../utils/format';
import { useRosterWinLoss } from '../hooks/useRosterWinLoss';
import { titleCase } from '../utils/titleCase';
import { AGENT_ROLES, clubLevel, normaliseRole, roleLabel } from '../types/clubRoles';
import ClubRosterService, {
  type RosterCursor,
  type RosterFilter,
  type RosterMember,
  type RosterSort,
  type RosterSummary,
  type WinLossFigure,
  type WinLossPeriod,
} from '../services/ClubRosterService';
import { purgeRosterCache, readRosterCache, writeRosterCache } from '../lib/rosterCache';
import { RosterSummaryCoordinator, settleRosterReadsIndependently } from '../lib/rosterLoadPolicy';
import {
  DEFAULT_ROSTER_SORT,
  defaultRosterWorkspace,
  loadRosterWorkspace,
  writeRosterWorkspace,
  writeRosterReturnPosition,
  takeRosterReturnPosition,
  sameRosterQuery,
  type RosterColumn,
  type RosterReturnPosition,
  type RosterWorkspace,
} from '../lib/rosterWorkspace';
import './ClubMembersPage.css';

/** Largest CSS size a player card portrait is drawn at (ArenaWorkspace.css
 *  `--member-portrait`, clamp(64px, 12vw, 92px)); the avatar is fetched at 2x. */
const MEMBER_PORTRAIT_PX = 92;

function subscribeViewportWidth(onChange: () => void): () => void {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

/** The card pitch for the current viewport, re-read when the width changes. */
function useRosterCardPitch(): number {
  return useSyncExternalStore(
    subscribeViewportWidth,
    () => rosterCardPitchFor(window.innerWidth),
    () => rosterCardPitchFor(Number.NaN)
  );
}

/* The page's tour. The controls that matter here are a toggle, a search, a
   filter and a list, none of them a section heading, so the generic tour
   would miss them (Dan 2026-10-17: the words moved behind the "?"). */
const SHARED_TOUR_HEAD: TutorialStep[] = [
  {
    title: 'Search',
    body: 'Find A Player By Name, Number, Club Or Upline.',
    target: '.members-search',
  },
];
const SHARED_TOUR_TAIL: TutorialStep[] = [
  {
    title: 'Sort Players',
    body: 'Order The List By Club Join Date Or Group It By Role.',
    target: '.members-toolbar',
  },
  {
    title: 'The Directory',
    body: 'Tap A Player To Open The Controls Behind Their Seat.',
    target: '.members-list',
  },
];
const SIMPLE_TOUR: TutorialStep[] = [
  ...SHARED_TOUR_HEAD,
  {
    title: 'Player Views',
    body: 'Switch Between Every Player, Your Agents And Pending Applicants.',
    target: '.members-simple-tabs',
  },
  ...SHARED_TOUR_TAIL,
];
const PAGE_SIZE = 80;
/* THE FIRST READ TAKES THE SERVER'S WHOLE PAGE (2026-12-01). ca_club_members_page
   returns at most 200 rows (`least(p_limit, 200)`). Reading 80 left a 175-player
   club like KINGS CLUB at "80 Loaded Of 175" until the operator scrolled, at
   the cost of two more reads. A club of up to 200 players now arrives whole
   in one read; Load More still adds PAGE_SIZE rows at a time beyond that, and
   a refresh re-reads its loaded window in the same large pages. */
const FIRST_PAGE_SIZE = 200;

const FILTER_LABEL: Record<RosterFilter, string> = {
  all: 'All Players',
  mine: 'My Downline',
  seated: 'At Tables',
  online: 'Online',
  agents: 'Agents',
  admins: 'Admins',
  inactive_30: 'Inactive 30d',
  inactive_60: 'Inactive 60d',
  inactive_90: 'Inactive 90d',
  high_fees: 'Overall Fees 100+',
};

/** Selected financial periods share Chicago calendar boundaries. */
const WIN_LOSS_LABEL: Record<WinLossPeriod, string> = {
  overall: 'Win / Loss Overall',
  month: 'Win / Loss This Month',
  week: 'Win / Loss This Week',
  today: 'Win / Loss Today',
};
const PERIOD_FEE_LABEL: Record<WinLossPeriod, string> = {
  week: 'Fees This Week',
  today: 'Fees Today',
  month: 'Fees This Month',
  overall: 'Fees Overall',
};
/** The second net on every row, printed beside the chosen window's figure. */
const WIN_LOSS_SECONDARY: Record<WinLossPeriod, string> = {
  overall: 'Overall',
  month: 'Month',
  week: 'Week',
  today: 'Today',
};
const WIN_LOSS_SHORT: Record<WinLossPeriod, string> = {
  overall: 'Win / Loss',
  month: 'Month W/L',
  week: 'Week W/L',
  today: 'Today W/L',
};

/* Active Now is the default roster order (Dan, 2026-11-12): players at a
   live table first, then players online watching, then everyone else by last
   active. The order is served by ca_club_members_page's activity sort. */
const SORT_LABEL: Record<RosterSort, string> = {
  activity: 'Active Now',
  newest: 'Newest Players First',
  oldest: 'Oldest Players First',
  hierarchy: 'Role Hierarchy',
  name: 'Name (A To Z)',
  downlines: 'Downlines',
  wallet: 'Wallet Balance',
  fees: 'Most Overall Fees',
};

type OptionalColumn = RosterColumn;
// Live record signals (horse play, chip and activity updates) arrive continuously
// in an active club. A background reconciliation re-reads the whole loaded
// window, so it waits until this long after the most recent roster read began.
// Dan, 2026-10-25: "STOP AUTO REFRESHING THE PLAYER MANAGEMENT PAGE. ONCE
// EVERY 180 SECONDS IS FINE, NOTHING SOONER." Every automatic re-read (live
// signals, focus, tab return) goes through this floor. Explicit refresh and
// query changes still read immediately.
export const liveRosterRefreshPolicy = { minIntervalMs: 180_000 };
const LIVE_REFRESH_DEBOUNCE_MS = 1200;
/* A channel rejoin is routine: every tab return revives the realtime socket
   and each channel errors and rejoins within a second or two. Announcing it
   put a banner above the list and took it away again on every return (Dan
   2026-11-29, "KEEPS RESETTING"). An interruption is said once it has lasted
   this long while the page is on screen; until then the roster on screen is
   simply the last verified one, which it always is. */
export const REALTIME_INTERRUPTION_NOTICE_MS = 10_000;
/** The roster rows are never selectable here; one stable handler keeps memo(MemberRow) whole. */
const NO_SELECTION = () => {};
type SummaryFreshness = 'loading' | 'fresh' | 'stale' | 'failed';
type RosterLoadOptions = { forceSummary?: boolean; preserveWindow?: boolean };

const DEFAULT_SUMMARY: RosterSummary = {
  viewer_role: 'player',
  capabilities: {
    can_view_financials: false,
    can_export: false,
    can_manage_members: false,
    can_view_notes: false,
  },
  counts: { total: 0, online: 0, seated: 0, agents: 0, admins: 0 },
  data_version: null,
  page_size: PAGE_SIZE,
};

function readFilter(value: string | null): RosterFilter {
  return value && Object.prototype.hasOwnProperty.call(FILTER_LABEL, value)
    ? (value as RosterFilter)
    : 'all';
}

function readSort(value: string | null): RosterSort {
  return value && Object.prototype.hasOwnProperty.call(SORT_LABEL, value)
    ? (value as RosterSort)
    : DEFAULT_ROSTER_SORT;
}

/* One formatter per kind of figure, shared with the record and Player
   Statistics (utils/format): fees feeFigure, wallets formatWalletChips, signed
   results winLossChips, counts countFigure. Null is a figure this viewer may
   not see. */
function walletFigure(value: number | string | null): string {
  return value == null ? 'Restricted' : formatWalletChips(value);
}

function winLossToneOf(figure: WinLossFigure | undefined): string {
  return !figure || figure.net === null || figure.net === 0
    ? ''
    : figure.net > 0
      ? ' member-winloss--up'
      : ' member-winloss--down';
}

/** Win / loss for one row: the figure, "Unavailable" after a failed read, or "...". */
function winLossText(winLoss: WinLossFigure | undefined, unavailable: boolean): string {
  if (winLoss)
    return winLoss.net === null ? 'Unavailable' : winLossChips(winLoss.net_text ?? winLoss.net);
  return unavailable ? 'Unavailable' : '...';
}

function periodFeeText(value: number | string | undefined, unavailable: boolean): string {
  return value === undefined ? (unavailable ? 'Unavailable' : '...') : feeFigure(value);
}

function feeTitle(
  member: RosterMember,
  figures: WinLossFigure | undefined,
  label: string
): string | undefined {
  if (figures?.fees === undefined) return undefined;
  const fees = feeFigure(figures.fees_text ?? figures.fees);
  return figures.downline_fees !== undefined && (member.downline_total ?? 0) > 0
    ? `${label} ${fees}. Downline Fees ${feeFigure(figures.downline_fees_text ?? figures.downline_fees)}.`
    : `${label} ${fees}.`;
}

function abortLike(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError';
}

export default function ClubMembersPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { clubId: routeClubId } = useParams();
  const routeClub = routeClubId || searchParams.get('club') || '';
  const { user } = useAuthUser();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();

  const [resolvedClubId, setResolvedClubId] = useState<string | null>(null);
  const [summary, setSummary] = useState<RosterSummary>(DEFAULT_SUMMARY);
  const [summaryAvailable, setSummaryAvailable] = useState(false);
  const [summaryFreshness, setSummaryFreshness] = useState<SummaryFreshness>('loading');
  const [directoryAvailable, setDirectoryAvailable] = useState(false);
  const [members, setMembers] = useState<RosterMember[]>([]);
  const [cursor, setCursor] = useState<RosterCursor | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [filteredTotal, setFilteredTotal] = useState(0);
  const [filter, setFilter] = useState<RosterFilter>(() => readFilter(searchParams.get('view')));
  const [sortKey, setSortKey] = useState<RosterSort>(() => readSort(searchParams.get('sort')));
  // The card pitch follows the viewport so no card is cut off at the bottom
  // on a phone and none carries an empty band on a wide screen.
  const rowHeight = useRosterCardPitch();
  const [winLossPeriod, setWinLossPeriod] = usePlayerPreference<WinLossPeriod>(
    'roster:winLossPeriod',
    'week',
    routeClub
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [columns, setColumns] = useState<Set<OptionalColumn>>(
    () => new Set(defaultRosterWorkspace().columns)
  );
  const loadedMemberIds = useMemo(() => members.map((row) => row.user_id), [members]);
  /* ACTIVE NOW MOVES AS IT HAPPENS (Dan, 2026-11-12). The seat answer and the
     presence door are watched once a minute (never a roster re-read, which
     keeps the 180-second floor above); under Active Now the loaded rows are
     re-ranked from them in place. */
  const liveSeats = useClubLiveSeats(resolvedClubId, directoryAvailable);
  const presence = useLoadedPresence(loadedMemberIds);
  const orderedMembers = useMemo(
    () =>
      sortKey === DEFAULT_ROSTER_SORT && !searchQuery.trim()
        ? orderByActivity(members, liveSeats, presence)
        : members,
    [members, liveSeats, presence, sortKey, searchQuery]
  );
  const liveStates = useLiveStates(members, liveSeats, presence);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadSlow, setLoadSlow] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const [dataFreshness, setDataFreshness] = useState<'loading' | 'fresh' | 'stale' | 'failed'>(
    'loading'
  );
  const [realtimeConnection, setRealtimeConnection] = useState<'connecting' | 'live' | 'degraded'>(
    'connecting'
  );
  const [realtimeRetries, setRealtimeRetries] = useState({ members: 0, wallet: 0, audit: 0 });
  const [historyOpen, setHistoryOpen] = useState(false);
  const [recordRevision, setRecordRevision] = useState(0);
  const [recordRetry, setRecordRetry] = useState(0);
  const recordDegradedRef = useRef(false);
  const [recordDegraded, setRecordDegraded] = useState(false);
  const [interruptionNoticed, setInterruptionNoticed] = useState(false);
  const [recordConnecting, setRecordConnecting] = useState(true);
  const recordBindingRef = useRef({ scope: '', generation: 0 });
  const recordScope = `${routeClub}:${user?.id}:${recordRetry}`;
  if (recordBindingRef.current.scope !== recordScope) {
    recordBindingRef.current = {
      scope: recordScope,
      generation: recordBindingRef.current.generation + 1,
    };
  }
  const failedRealtimeFeedsRef = useRef(new Set<'members' | 'wallet' | 'audit'>());
  const liveRealtimeFeedsRef = useRef(
    new Map<
      'members' | 'wallet' | 'audit',
      { key: string; state: 'connecting' | 'live' | 'degraded' }
    >()
  );
  const [browserOnline, setBrowserOnline] = useState(
    () => typeof navigator === 'undefined' || navigator.onLine !== false
  );
  const [lastSuccessfulSyncAt, setLastSuccessfulSyncAt] = useState<number | null>(null);
  const [resolutionAttempt, setResolutionAttempt] = useState(0);

  const [hydratedSearch, setHydratedSearch] = useState<string | null>('');
  // Typed, committed and server forms of the search: src/hooks/useCommittedRosterSearch.ts.
  const {
    debouncedSearch,
    querySearch,
    settlingRef: searchSettlingRef,
  } = useCommittedRosterSearch(searchQuery, hydratedSearch);
  /* A first-page read that was declined because the search was settling.
     Changing the filter, the tab or the sort mid-typing declines the read;
     deleting the typed text inside the debounce leaves the committed search
     unchanged, so nothing rebuilt the loader and the new filter was never
     read: old rows under the new label, "Not Yet Verified" for good
     (2026-12-01). */
  const settlingDeclinedReadRef = useRef(false);
  // Group By Role off returns to the sort it replaced, not to Name (A To Z):
  // the default became Active Now on 2026-11-12.
  const sortBeforeGroupingRef = useRef<RosterSort | null>(null);
  const forceNextSummaryRef = useRef(false);
  const requestEpochRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const activePageReadRef = useRef<AbortController | null>(null);
  const exportScopeKey = `${routeClub}:${user?.id ?? ''}`;
  const exportScopeRef = useRef({ key: exportScopeKey });
  // Rotate during render: an old answer cannot land between a scope change
  // and its effect, or become current again after an A/B/A navigation.
  if (exportScopeRef.current.key !== exportScopeKey) {
    exportScopeRef.current = { key: exportScopeKey };
  }
  const [workspaceScope, setWorkspaceScope] = useState<string | null>(null);
  // Initial account/club hydration owns these values until it has settled.
  // Do not accept edits that the pending workspace read would then replace.
  const workspaceReady = Boolean(user?.id && resolvedClubId && workspaceScope === exportScopeKey);
  const [loadedQuery, setLoadedQuery] = useState<RosterWorkspace | null>(null);
  const pendingPositionRef = useRef<RosterReturnPosition | null>(null);
  const positionPagesRef = useRef(0);
  const lastWrittenUrlRef = useRef<{ scope: string; query: string } | null>(null);
  const pendingOwnUrlRef = useRef<{
    scope: string;
    sourceEntryKey: string;
    sourceQuery: string;
    targetQuery: string;
  } | null>(null);
  const currentWorkspace = useMemo<RosterWorkspace>(
    () => ({
      search: searchQuery.slice(0, 120),
      filter,
      sort: sortKey,
      columns: [...columns],
    }),
    [columns, filter, searchQuery, sortKey]
  );
  const moreAbortRef = useRef<AbortController | null>(null);
  const moreRef = useRef(false);
  const membersRef = useRef<RosterMember[]>([]);
  const directoryAvailableRef = useRef(false);
  const summaryAvailableRef = useRef(false);
  const summaryAbortRef = useRef<AbortController | null>(null);
  const summaryCoordinatorRef = useRef(new RosterSummaryCoordinator<RosterSummary | null>());
  // What a due automatic re-read does (set below, once the loader exists).
  const refreshDueRef = useRef<() => void>(() => {});
  // WHEN an automatic re-read may run: src/lib/rosterRefreshFloor.ts.
  const [refreshFloor] = useState(() =>
    createRosterRefreshFloor({
      policy: liveRosterRefreshPolicy,
      settleMs: LIVE_REFRESH_DEBOUNCE_MS,
      onDue: () => refreshDueRef.current(),
    })
  );
  const realtimeConnectionRef = useRef<'connecting' | 'live' | 'degraded'>('connecting');
  const latestLoadRef = useRef<(options?: RosterLoadOptions) => Promise<void>>(
    async () => undefined
  );
  // A read the browser's offline event cut short. Only that read is owed again
  // the moment the network returns; every other return waits for the floor.
  const offlineInterruptedReadRef = useRef(false);

  // Balances do not depend on the query. Keyed on the typed text, every
  // keystroke cancelled the pending wallet reads and dropped the live patches
  // a page read in flight needed (2026-12-01).
  const wallets = useRosterWalletUpdates(
    `${routeClub}:${user?.id ?? ''}`,
    resolvedClubId,
    membersRef,
    setMembers,
    () => setDataFreshness('stale')
  );
  // The hook hands back a new object each render; the loaders read the
  // current one through this ref so their own dependencies stay stable.
  const walletsRef = useRef(wallets);
  walletsRef.current = wallets;

  const pendingOwnUrl = pendingOwnUrlRef.current;
  const awaitingOwnUrl =
    pendingOwnUrl?.scope === exportScopeKey &&
    pendingOwnUrl.sourceEntryKey === location.key &&
    pendingOwnUrl.sourceQuery === searchParams.toString();
  const acknowledgedOwnUrl =
    pendingOwnUrl?.scope === exportScopeKey &&
    navigationType === 'REPLACE' &&
    pendingOwnUrl.targetQuery === searchParams.toString() &&
    !awaitingOwnUrl;
  const externalWorkspaceUrl =
    workspaceScope === exportScopeKey &&
    lastWrittenUrlRef.current?.scope === exportScopeKey &&
    !awaitingOwnUrl &&
    !acknowledgedOwnUrl &&
    (pendingOwnUrl?.scope === exportScopeKey ||
      lastWrittenUrlRef.current.query !== searchParams.toString());
  const canonicalWorkspaceQuery = useMemo(() => {
    const next = new URLSearchParams(searchParams);
    next.delete('q');
    if (filter === 'all') next.delete('view');
    else next.set('view', filter);
    if (sortKey === DEFAULT_ROSTER_SORT) next.delete('sort');
    else next.set('sort', sortKey);
    return next.toString();
  }, [filter, searchParams, sortKey]);
  const workspaceUrlReady =
    workspaceReady && !awaitingOwnUrl && canonicalWorkspaceQuery === searchParams.toString();
  useEffect(() => {
    if (acknowledgedOwnUrl) pendingOwnUrlRef.current = null;
    if (!externalWorkspaceUrl) return;
    pendingOwnUrlRef.current = null;
    // A new history entry can keep this page mounted. Its explicit query
    // must be consumed before the controls write their own replacement URL.
    setFilter(readFilter(searchParams.get('view')));
    setSortKey(readSort(searchParams.get('sort')));
    lastWrittenUrlRef.current = { scope: exportScopeKey, query: searchParams.toString() };
  }, [acknowledgedOwnUrl, exportScopeKey, externalWorkspaceUrl, searchParams]);
  useEffect(() => {
    if (workspaceScope !== exportScopeKey || externalWorkspaceUrl || awaitingOwnUrl) return;
    lastWrittenUrlRef.current = { scope: exportScopeKey, query: canonicalWorkspaceQuery };
    if (canonicalWorkspaceQuery !== searchParams.toString()) {
      // Only one replacement is outstanding. An urgent page-load render may
      // still see its source URL; wait for the router's acknowledgment before
      // writing any newer control choice.
      pendingOwnUrlRef.current = {
        scope: exportScopeKey,
        sourceEntryKey: location.key,
        sourceQuery: searchParams.toString(),
        targetQuery: canonicalWorkspaceQuery,
      };
      setSearchParams(canonicalWorkspaceQuery, { replace: true });
    }
  }, [
    awaitingOwnUrl,
    canonicalWorkspaceQuery,
    exportScopeKey,
    externalWorkspaceUrl,
    filter,
    location.key,
    searchParams,
    setSearchParams,
    sortKey,
    workspaceScope,
  ]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setWorkspaceScope(null);
    setLoadedQuery(null);
    pendingOwnUrlRef.current = null;
    pendingPositionRef.current = null;
    positionPagesRef.current = 0;
    const inheritedUrl =
      lastWrittenUrlRef.current?.scope !== exportScopeKey &&
      lastWrittenUrlRef.current?.query === searchParams.toString();
    const explicitFilter = !inheritedUrl && searchParams.has('view');
    const explicitSort = !inheritedUrl && searchParams.has('sort');
    abortRef.current?.abort();
    moreAbortRef.current?.abort();
    summaryAbortRef.current?.abort();
    summaryAbortRef.current = null;
    refreshFloor.cancel();
    requestEpochRef.current += 1;
    setHistoryOpen(false);
    setResolvedClubId(null);
    membersRef.current = [];
    setMembers([]);
    directoryAvailableRef.current = false;
    setDirectoryAvailable(false);
    summaryCoordinatorRef.current.reset();
    forceNextSummaryRef.current = false;
    summaryAvailableRef.current = false;
    setSummary(DEFAULT_SUMMARY);
    setSummaryAvailable(false);
    setSummaryFreshness('loading');
    setCursor(null);
    setHasMore(false);
    setFilteredTotal(0);
    setLoadError(false);
    setNotFound(false);
    setAccessDenied(false);
    setSearchQuery('');
    setDataFreshness('loading');
    setLastSuccessfulSyncAt(null);
    realtimeConnectionRef.current = 'connecting';
    setRealtimeConnection('connecting');
    recordDegradedRef.current = false;
    setRecordDegraded(false);
    setRecordConnecting(false);
    walletChannelDegradedRef.current = false;
    offlineInterruptedReadRef.current = false;
    failedRealtimeFeedsRef.current.clear();
    liveRealtimeFeedsRef.current.clear();

    if (!routeClub) {
      setLoading(false);
      setNotFound(true);
      setDataFreshness('failed');
      return () => {
        active = false;
      };
    }

    void resolveClubUUIDStrict(routeClub)
      .then(async (id) => {
        if (!active) return;
        const saved = user?.id ? await loadRosterWorkspace(user.id, id) : null;
        if (!active) return;
        const workspace = saved ?? defaultRosterWorkspace();
        if (explicitFilter) workspace.filter = readFilter(searchParams.get('view'));
        if (explicitSort) workspace.sort = readSort(searchParams.get('sort'));
        setFilter(workspace.filter);
        setSortKey(workspace.sort);
        setColumns(new Set(workspace.columns));
        setHydratedSearch(workspace.search);
        setSearchQuery(workspace.search);
        if (user?.id) {
          const position = takeRosterReturnPosition(user.id, id, location.key);
          if (
            navigationType === 'POP' &&
            position &&
            sameRosterQuery(position.workspace, workspace)
          ) {
            pendingPositionRef.current = position;
          }
          if (
            workspace.filter === 'all' &&
            (workspace.sort === DEFAULT_ROSTER_SORT || workspace.sort === 'hierarchy') &&
            !workspace.search
          ) {
            const cached = readRosterCache(user.id, id);
            // Saved under Active Now or Group By Role: painted only under the
            // same order, never another (2026-12-01).
            if (cached && cached.sort === workspace.sort) {
              membersRef.current = cached.rows;
              setMembers(cached.rows);
              directoryAvailableRef.current = true;
              setDirectoryAvailable(true);
              summaryAvailableRef.current = true;
              setSummary(cached.summary);
              setSummaryAvailable(true);
              setSummaryFreshness('stale');
              setFilteredTotal(cached.summary.counts.total);
              setLastSuccessfulSyncAt(cached.cachedAt);
              // The rows stay 'loading' (set above): the first read starts at
              // once and nothing has failed. 'stale' here painted "Live Sync
              // Failed" for a frame on every return to the page.
            }
          }
        }
        setWorkspaceScope(exportScopeKey);
        setResolvedClubId(id);
      })
      .catch((error) => {
        reportError(error, 'ClubMembersPage.resolveClub');
        if (active) {
          if (error instanceof ClubNotFoundError) setNotFound(true);
          else setLoadError(true);
          setDataFreshness('failed');
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
    // Each resolved account/club hydrates its own validated workspace.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolutionAttempt, routeClub, user?.id]);

  useEffect(() => {
    if (!resolvedClubId || !user?.id || workspaceScope !== exportScopeKey) return;
    // Each save is an account write (fn_save_page_preferences). A typed search
    // is saved once it settles, as the same debounced value the roster reads,
    // never once per keystroke. Filter, sort and columns still save at once,
    // and opening a player saves the visible search as it stands.
    writeRosterWorkspace(user.id, resolvedClubId, {
      search: debouncedSearch.slice(0, 120),
      filter,
      sort: sortKey,
      columns: [...columns],
    });
  }, [
    columns,
    debouncedSearch,
    exportScopeKey,
    filter,
    resolvedClubId,
    sortKey,
    user?.id,
    workspaceScope,
  ]);

  /* EVERY AUTOMATIC RE-READ GOES THROUGH HERE (Dan 2026-10-25, "ONCE EVERY
     180 SECONDS IS FINE, NOTHING SOONER"). Live signals, channel rejoins, a
     network return, focus and tab return all ask for the read here and are
     coalesced onto one timer that waits out the floor since the last read
     began. A hidden tab reads nothing: the next tab return asks again, and
     the floor has passed by then, so the owed read lands moments later. */
  const scheduleStructuralRefresh = useCallback(() => {
    if (!resolvedClubId) return;
    refreshFloor.request();
  }, [refreshFloor, resolvedClubId]);
  // The floor says WHEN; this says WHAT. The pending query owns its next read:
  // starting the old search here would be aborted as soon as its debounce
  // commits, so the structural summary invalidation is carried into that same
  // new query instead.
  refreshDueRef.current = () => {
    if (searchSettlingRef.current || activePageReadRef.current || moreRef.current) {
      forceNextSummaryRef.current = true;
      return;
    }
    void latestLoadRef.current({ forceSummary: true, preserveWindow: true });
  };

  const loadFirstPage = useCallback(
    async (options: RosterLoadOptions = {}) => {
      if (!resolvedClubId || workspaceScope !== exportScopeKey) return;
      if (searchSettlingRef.current) {
        // The settled search reads it, or the effect below does when the
        // search reverts without a new committed value (2026-12-01).
        settlingDeclinedReadRef.current = true;
        return;
      }
      settlingDeclinedReadRef.current = false;
      const forceSummary = options.forceSummary === true || forceNextSummaryRef.current;
      const preserveWindow = options.preserveWindow === true;
      const retainedRows = preserveWindow
        ? Math.max(FIRST_PAGE_SIZE, membersRef.current.length)
        : FIRST_PAGE_SIZE;
      const scope = exportScopeRef.current;
      forceNextSummaryRef.current = false;
      const epoch = ++requestEpochRef.current;
      refreshFloor.readStarted();
      // A re-read of the same window asks who is seated again, so the strip
      // and the rows agree. A first read or a new query does not: the seat
      // watch asks once when it starts and once a minute after, and asking
      // here too sent the same read twice on every cached open.
      if (preserveWindow) recheckClubLiveSeats(resolvedClubId);
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      activePageReadRef.current = controller;
      moreAbortRef.current?.abort();
      setLoading(true);
      setLoadError(false);
      setLoadSlow(false);
      setDataFreshness('loading');
      if (!summaryAvailableRef.current) setSummaryFreshness('loading');

      const isCurrent = () =>
        !controller.signal.aborted &&
        epoch === requestEpochRef.current &&
        scope === exportScopeRef.current;
      const summaryKey = `${user?.id ?? 'anonymous'}:${resolvedClubId}`;
      const summaryRequest = summaryCoordinatorRef.current.read(
        summaryKey,
        () => {
          const summaryController = new AbortController();
          summaryAbortRef.current = summaryController;
          return ClubRosterService.getSummary(resolvedClubId, summaryController.signal).finally(
            () => {
              if (summaryAbortRef.current === summaryController) summaryAbortRef.current = null;
            }
          );
        },
        { force: forceSummary }
      );
      const walletRevision = walletsRef.current.snapshot();
      const pageRequest = (async () => {
        let page = await ClubRosterService.getRosterPage(resolvedClubId, {
          search: querySearch,
          filter,
          sort: sortKey,
          limit: FIRST_PAGE_SIZE,
          signal: controller.signal,
        });
        const items = [...page.items];
        const seen = new Set(items.map((row) => row.user_id));
        // Reconcile exactly the loaded window, using fresh cursors so reordered
        // rows cannot leave duplicates or holes across previously loaded pages.
        while (isCurrent() && items.length < retainedRows && page.has_more && page.next_cursor) {
          const cursor = page.next_cursor;
          const next = await ClubRosterService.getRosterPage(resolvedClubId, {
            search: querySearch,
            filter,
            sort: sortKey,
            limit: FIRST_PAGE_SIZE,
            cursor,
            signal: controller.signal,
          });
          let added = 0;
          for (const row of next.items)
            if (!seen.has(row.user_id)) {
              seen.add(row.user_id);
              items.push(row);
              added++;
            }
          page = next;
          if (!added || JSON.stringify(next.next_cursor) === JSON.stringify(cursor)) break;
        }
        return { ...page, items };
      })().finally(() => {
        if (activePageReadRef.current === controller) activePageReadRef.current = null;
        if (isCurrent()) {
          setLoading(false);
          setIsRefreshing(false);
          setLoadSlow(false);
        }
      });

      const [summaryResult, pageResult] = await settleRosterReadsIndependently({
        summary: summaryRequest,
        page: pageRequest,
        onSummary: (nextSummary) => {
          if (!isCurrent()) return;
          if (!nextSummary) {
            controller.abort();
            requestEpochRef.current += 1;
            setAccessDenied(true);
            if (user?.id) purgeRosterCache(user.id, resolvedClubId);
            summaryAvailableRef.current = false;
            setSummary(DEFAULT_SUMMARY);
            setSummaryAvailable(false);
            setSummaryFreshness('fresh');
            membersRef.current = [];
            setMembers([]);
            directoryAvailableRef.current = false;
            setDirectoryAvailable(false);
            setCursor(null);
            setHasMore(false);
            setFilteredTotal(0);
            setLoadError(false);
            setLoading(false);
            setIsRefreshing(false);
            setLoadSlow(false);
            setDataFreshness('fresh');
            setLastSuccessfulSyncAt(Date.now());
            return;
          }
          summaryAvailableRef.current = true;
          setSummary(nextSummary);
          setSummaryAvailable(true);
          setSummaryFreshness('fresh');
          setNotFound(false);
          setAccessDenied(false);
        },
        onPage: (page) => {
          if (!isCurrent()) return;
          setLoadedQuery({ search: querySearch, filter, sort: sortKey, columns: [] });
          const nextRows = walletsRef.current.reconcile(page.items, walletRevision);
          membersRef.current = nextRows;
          setMembers(nextRows);
          setRecordRevision((revision) => revision + 1);
          directoryAvailableRef.current = true;
          setDirectoryAvailable(true);
          setCursor(page.next_cursor);
          setHasMore(page.has_more);
          setFilteredTotal(page.filtered_total);
          setLoadError(false);
          setNotFound(false);
          setAccessDenied(false);
          setDataFreshness('fresh');
          setLastSuccessfulSyncAt(Date.now());
          // ca_touch_member_fee_rollup used to be nudged here. Nothing reads
          // member_fee_rollup any more (verified against pg_proc 2026-09-04:
          // only its own refresh and backfill mention it), so the write was a
          // roster open spending the database on a table nobody looks at.
        },
        onSummaryError: (error) => {
          if (!isCurrent()) return;
          reportError(error, 'ClubMembersPage.loadSummary');
          setSummaryFreshness(summaryAvailableRef.current ? 'stale' : 'failed');
        },
        onPageError: (error) => {
          if (!isCurrent() || abortLike(error)) return;
          const hasVerifiedDirectory = directoryAvailableRef.current;
          // ClubRosterService gives this expensive page read one uninterrupted
          // 40s attempt. Do not automatically launch another database copy
          // when it expires; the visible retry control is the deliberate next
          // attempt. Automatic retry multiplication was the reason a cold page
          // could remain loading while abandoned queries piled up.
          reportError(error, 'ClubMembersPage.loadFirstPage');
          setLoadError(!hasVerifiedDirectory);
          setLoading(false);
          setDataFreshness(hasVerifiedDirectory ? 'stale' : 'failed');
        },
      });

      if (
        isCurrent() &&
        summaryResult.status === 'fulfilled' &&
        summaryResult.value &&
        pageResult.status === 'fulfilled' &&
        user?.id &&
        !querySearch &&
        filter === 'all' &&
        (sortKey === DEFAULT_ROSTER_SORT || sortKey === 'hierarchy')
      ) {
        writeRosterCache(user.id, resolvedClubId, membersRef.current, summaryResult.value, sortKey);
      }
      // A structural event may arrive after this read started. Preserve its
      // invalidation, but let the healthy page publish first, and read again
      // only once the floor since THIS read has passed: re-reading the moment
      // it answered was two full reads back to back.
      // Query changes already consume the same flag in their own first read.
      if (
        isCurrent() &&
        pageResult.status === 'fulfilled' &&
        forceNextSummaryRef.current &&
        !searchSettlingRef.current
      ) {
        scheduleStructuralRefresh();
      }
    },
    [
      querySearch,
      refreshFloor,
      searchSettlingRef,
      exportScopeKey,
      filter,
      resolvedClubId,
      scheduleStructuralRefresh,
      sortKey,
      user?.id,
      workspaceScope,
    ]
  );

  useEffect(() => {
    latestLoadRef.current = loadFirstPage;
  }, [loadFirstPage]);

  useEffect(() => {
    if (!resolvedClubId) return;
    void loadFirstPage();
    return () => abortRef.current?.abort();
  }, [loadFirstPage, resolvedClubId]);

  useEffect(() => {
    if (searchQuery !== debouncedSearch || !settlingDeclinedReadRef.current) return;
    void latestLoadRef.current();
  }, [debouncedSearch, searchQuery]);

  useEffect(() => {
    // Reverting to the already committed query can cancel the debounce without
    // changing loadFirstPage. That still owes the deferred structural read.
    // It is the floored read that found the search settling, so it waits on
    // the same timer; the flag stays set for the read that consumes it.
    if (
      searchQuery !== debouncedSearch ||
      !forceNextSummaryRef.current ||
      activePageReadRef.current
    )
      return;
    scheduleStructuralRefresh();
  }, [debouncedSearch, scheduleStructuralRefresh, searchQuery]);

  useEffect(() => {
    if (!loading || members.length > 0) {
      setLoadSlow(false);
      return;
    }
    const timer = setTimeout(() => setLoadSlow(true), 8000);
    return () => clearTimeout(timer);
  }, [loading, members.length]);

  const refresh = useCallback(async () => {
    // No request is admitted while the search debounce is unsettled. Do not
    // claim a refresh started when its loader must return without one.
    if (!resolvedClubId || searchSettlingRef.current) return;
    setIsRefreshing(true);
    await latestLoadRef.current({ forceSummary: true, preserveWindow: true });
  }, [resolvedClubId, searchSettlingRef]);

  const retryLiveSync = useCallback(() => {
    if (recordDegradedRef.current) setRecordRetry((retry) => retry + 1);
    if (resolvedClubId) {
      // A roster read cannot repair a failed WebSocket join. Retry only the
      // bindings that reported failure; healthy channels retain their owner.
      const failed = [...failedRealtimeFeedsRef.current];
      if (failed.length) {
        setRealtimeRetries((current) => {
          const next = { ...current };
          for (const feed of failed) next[feed]++;
          return next;
        });
      }
      void refresh();
      return;
    }
    setLoadError(false);
    setNotFound(false);
    setLoading(true);
    setResolutionAttempt((current) => current + 1);
  }, [refresh, resolvedClubId]);

  useMasterBusBroadcastChannel({
    channelName: resolvedClubId ? `club-roster:${resolvedClubId}` : null,
    restartKey: recordBindingRef.current.generation,
    event: 'record_changed',
    enabled: !!resolvedClubId && !!user?.id,
    onPayload: () => scheduleStructuralRefresh(),
    onSubscriptionStatus: (status) => {
      if (status === 'CONNECTING') {
        setRecordConnecting(true);
        return;
      }
      if (status !== 'SUBSCRIBED') return;
      setRecordConnecting(false);
      recordDegradedRef.current = false;
      setRecordDegraded(false);
      scheduleStructuralRefresh();
    },
    onSubscriptionError: () => {
      setRecordConnecting(false);
      recordDegradedRef.current = true;
      // The CHANNEL is interrupted, not the roster: the rows on screen are the
      // last verified read, as they always are. This used to mark the data
      // stale, which only the next page read (180 seconds away) could clear,
      // so every tab return put "Live Sync Failed" above the list.
      setRecordDegraded(true);
    },
  });

  /* Focus and tab return ask for the floored re-read. There is no day
     boundary timer: the roster page holds no day-bounded figure, and the
     Today / This Week / This Month figures are rotated at 12 AM America/Chicago
     by useRosterWinLoss (useChicagoStatsDay). The UTC midnight timer that
     used to sit here re-read the whole window at 6 PM Chicago every day. */
  useEffect(() => {
    if (!resolvedClubId) return;
    const visible = () => {
      if (document.visibilityState !== 'hidden') scheduleStructuralRefresh();
    };
    window.addEventListener('focus', visible);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('focus', visible);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [resolvedClubId, scheduleStructuralRefresh]);

  useEffect(
    () => () => {
      refreshFloor.cancel();
      abortRef.current?.abort();
      moreAbortRef.current?.abort();
      summaryAbortRef.current?.abort();
    },
    [refreshFloor]
  );

  const auditEnabled =
    !!resolvedClubId && ['owner', 'co_owner', 'admin'].includes(summary.viewer_role);
  const publishRealtimeAggregate = useCallback(() => {
    const states = [...liveRealtimeFeedsRef.current.values()].map((feed) => feed.state);
    const next = states.includes('degraded')
      ? 'degraded'
      : states.length > 0 && states.every((state) => state === 'live')
        ? 'live'
        : 'connecting';
    realtimeConnectionRef.current = next;
    setRealtimeConnection(next);
  }, []);
  const markRealtimeFeed = useCallback(
    (feed: 'members' | 'wallet' | 'audit', status: string) => {
      const current = liveRealtimeFeedsRef.current.get(feed);
      if (!current) return false;
      const recovered = current.state === 'degraded';
      if (status === 'SUBSCRIBED') {
        current.state = 'live';
        failedRealtimeFeedsRef.current.delete(feed);
      } else if (['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) {
        current.state = 'degraded';
        failedRealtimeFeedsRef.current.add(feed);
      }
      publishRealtimeAggregate();
      return recovered;
    },
    [publishRealtimeAggregate]
  );
  // Register pending feeds before the subscription effects run. A role change
  // can add audit coverage after the other feeds have already acknowledged.
  useEffect(() => {
    const enabled = {
      members: !!resolvedClubId,
      wallet: !!resolvedClubId && !!user?.id,
      audit: auditEnabled,
    };
    for (const feed of ['members', 'wallet', 'audit'] as const) {
      if (!enabled[feed]) {
        liveRealtimeFeedsRef.current.delete(feed);
        failedRealtimeFeedsRef.current.delete(feed);
        continue;
      }
      const key = `${user?.id}:${resolvedClubId}:${realtimeRetries[feed]}`;
      if (liveRealtimeFeedsRef.current.get(feed)?.key !== key) {
        liveRealtimeFeedsRef.current.set(feed, { key, state: 'connecting' });
        failedRealtimeFeedsRef.current.delete(feed);
      }
    }
    publishRealtimeAggregate();
  }, [resolvedClubId, user?.id, auditEnabled, realtimeRetries, publishRealtimeAggregate]);

  useEffect(() => {
    const handleOffline = () => {
      setBrowserOnline(false);
      // Whatever read this abort cuts short is owed again on the way back.
      const pageCutShort = !!activePageReadRef.current && !activePageReadRef.current.signal.aborted;
      const summaryCutShort = !!summaryAbortRef.current;
      if (pageCutShort || summaryCutShort) offlineInterruptedReadRef.current = true;
      realtimeConnectionRef.current = 'degraded';
      setRealtimeConnection('degraded');
      refreshFloor.cancel();
      abortRef.current?.abort();
      moreAbortRef.current?.abort();
      summaryAbortRef.current?.abort();
      summaryAbortRef.current = null;
      // An aborted request deliberately fails the isCurrent() guard, so its
      // own finally block cannot clear these flags. Clear them at the event
      // that owns the abort or the directory can remain aria-busy forever.
      setLoadError(!directoryAvailableRef.current);
      setLoading(false);
      setIsRefreshing(false);
      setLoadSlow(false);
      // Only a read this cut short leaves figures unverified. Rows and totals
      // already verified stay verified while the network is away ("Connection
      // Lost" says so); marking them stale here kept "Live Sync Failed" above
      // the list for up to 180 seconds after the network came back.
      if (summaryCutShort || !summaryAvailableRef.current)
        setSummaryFreshness(summaryAvailableRef.current ? 'stale' : 'failed');
      if (pageCutShort || !directoryAvailableRef.current)
        setDataFreshness(directoryAvailableRef.current ? 'stale' : 'failed');
    };
    const handleOnline = () => {
      setBrowserOnline(true);
      /* Rebuild only the feeds that reported a failure, exactly as Retry Live
         Sync does; a healthy channel keeps its owner. Bumping every feed here
         tore down live channels on every network blip and set the whole
         roster reconnecting. The aggregate the offline event forced to
         degraded is recomputed from the feeds themselves. */
      if (recordDegradedRef.current) setRecordRetry((retry) => retry + 1);
      const failed = [...failedRealtimeFeedsRef.current];
      if (failed.length) {
        setRealtimeRetries((current) => {
          const next = { ...current };
          for (const feed of failed) next[feed]++;
          return next;
        });
      }
      publishRealtimeAggregate();
      const interrupted = offlineInterruptedReadRef.current;
      offlineInterruptedReadRef.current = false;
      // A read already under way is the re-read.
      if (activePageReadRef.current && !activePageReadRef.current.signal.aborted) return;
      // A hidden tab reads nothing: preserve the interrupted flag so the next
      // visible return picks it up without firing background RPCs.
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        if (interrupted) offlineInterruptedReadRef.current = true;
        return;
      }
      // Read at once only what the network loss cost: a read it cut short, or
      // a directory that was never verified. A healthy page on screen waits
      // for the floor like every other background signal.
      if (interrupted || !directoryAvailableRef.current) {
        void latestLoadRef.current({ forceSummary: true, preserveWindow: true });
      } else {
        scheduleStructuralRefresh();
      }
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [publishRealtimeAggregate, refreshFloor, scheduleStructuralRefresh]);

  /* A player joining, leaving or moving between agents below this viewer
     arrives as GAME_MANAGEMENT_ACCESS_CHANGED with this club and `members`.
     Until 2026-12-01 it restarted the whole page (ClubPrivateDataBoundary);
     now the rows on screen stay and the list re-reads on the 180-second floor
     like every other live signal. */
  useMasterBusSubscriptions(
    ['CLUB_JOINED', 'CLUB_LEFT', 'MEMBER_ROLE_CHANGED', 'GAME_MANAGEMENT_ACCESS_CHANGED'],
    (payload) => {
      const event = payload as { clubId?: string; userId?: string } | null;
      if (event?.userId && event.userId !== user?.id) return;
      if (event?.clubId === resolvedClubId) scheduleStructuralRefresh();
    },
    { debounce: 800 }
  );

  useMasterBusChannel({
    channelName: resolvedClubId ? `club-members-sync-${resolvedClubId}` : null,
    restartKey: realtimeRetries.members,
    table: 'club_members',
    filter: resolvedClubId ? `club_id=eq.${resolvedClubId}` : null,
    event: '*',
    onPayload: (payload) => {
      const value = payload as {
        eventType?: string;
        new?: Record<string, unknown>;
        old?: Record<string, unknown>;
      } | null;
      const next = value?.new;
      if (value?.eventType === 'UPDATE' && next) wallets.membership(next);
      const previous = value?.old;
      const member = membersRef.current.find((row) => row.user_id === next?.user_id);
      // WAL's default old image has only keys. Compare a full old image when
      // present, otherwise the displayed identity. Wallet churn alone must not
      // abort a healthy directory load.
      const structural = ['role', 'status', 'agent_id', 'nickname', 'notes', 'display_name'].some(
        (field) =>
          next && previous && field in next && field in previous && next[field] !== previous[field]
      );
      const displayedIdentityChanged =
        member &&
        next &&
        ((typeof next.role === 'string' && normaliseRole(next.role) !== member.role) ||
          (member.can_view_financials &&
            'agent_id' in next &&
            next.agent_id !== member.upline_user_id) ||
          (member.can_view_notes &&
            (('nickname' in next && next.nickname !== member.nickname) ||
              ('notes' in next && next.notes !== member.remark))));
      if (
        value?.eventType === 'INSERT' ||
        value?.eventType === 'DELETE' ||
        (value?.eventType === 'UPDATE' &&
          (structural ||
            displayedIdentityChanged ||
            next?.status === 'banned' ||
            next?.status === 'suspended'))
      )
        scheduleStructuralRefresh();
    },
    onSubscriptionStatus: (status) => {
      if (status !== 'SUBSCRIBED') return;
      const recovered = markRealtimeFeed('members', status);
      if (recovered) scheduleStructuralRefresh();
    },
    onSubscriptionError: () => {
      markRealtimeFeed('members', 'CHANNEL_ERROR');
      // A channel error is not evidence that the roster snapshot is stale.
      // Reload once SUBSCRIBED confirms recovery; scheduling work here let a
      // flapping socket abort healthy directory reads and reset its own bound.
    },
    enabled: !!resolvedClubId,
  });

  const walletChannelDegradedRef = useRef(false);
  useMasterBusBroadcastChannel({
    channelName: resolvedClubId ? `club-roster-wallet:${resolvedClubId}` : null,
    restartKey: realtimeRetries.wallet,
    event: 'wallet_changed',
    enabled: !!resolvedClubId && !!user?.id,
    onPayload: (value) => {
      const payload = (value as { payload?: { club_id?: string; user_id?: string } } | null)
        ?.payload;
      if (payload?.club_id === resolvedClubId && typeof payload.user_id === 'string') {
        wallets.refresh(payload.user_id);
      }
    },
    onSubscriptionError: () => {
      // The feed is degraded; the rows on screen are still the last verified
      // read. Recovery reconciles them on the floor (below).
      markRealtimeFeed('wallet', 'CHANNEL_ERROR');
      walletChannelDegradedRef.current = true;
    },
    onSubscriptionStatus: (status) => {
      if (status !== 'SUBSCRIBED') return;
      markRealtimeFeed('wallet', status);
      const recovered = walletChannelDegradedRef.current;
      walletChannelDegradedRef.current = false;
      /* A RECONNECT WAITS FOR THE 180-SECOND FLOOR (Dan 2026-10-25, "ONCE
         EVERY 180 SECONDS IS FINE, NOTHING SOONER"; seen again 2026-11-29).
         Every tab return revives the realtime socket, every channel reports
         an error, and this used to re-read the wallet of every loaded player
         one call each the moment it rejoined: 80 member reads in one second,
         measured live. The structural refresh re-reads the same window,
         wallets included, in one page read and on the floor. */
      if (recovered) scheduleStructuralRefresh();
    },
  });
  useMasterBusSubscriptions(['BALANCE_UPDATED'], (value) => {
    const payload = value as { clubId?: string; userId?: string } | null;
    if (payload?.clubId && payload.clubId !== resolvedClubId) return;
    /* One named player's balance moved: re-read that one row. A club-wide
       signal names nobody (an agent claim-back, a marketplace purchase, and
       the bus relays both from every other open tab). It used to re-read the
       wallet of every loaded player, one member read each: 80 reads for one
       claim-back in another tab. It waits for the floored structural
       refresh, which re-reads the window, wallets included, in one page read. */
    if (typeof payload?.userId === 'string' && payload.userId) {
      wallets.refresh(payload.userId);
    } else if (payload?.clubId === resolvedClubId) {
      scheduleStructuralRefresh();
    }
  });

  const loadMore = useCallback(async () => {
    // A refresh re-reads the loaded window with fresh cursors; a page appended
    // beside it came from the old cursor chain and was dropped or left gaps
    // (2026-12-01). The auto-load effect asks again when the refresh lands.
    if (!resolvedClubId || !cursor || !hasMore || moreRef.current || activePageReadRef.current)
      return;
    moreRef.current = true;
    setIsLoadingMore(true);
    const epoch = requestEpochRef.current;
    const controller = new AbortController();
    moreAbortRef.current?.abort();
    moreAbortRef.current = controller;
    try {
      const walletRevision = walletsRef.current.snapshot();
      const page = await ClubRosterService.getRosterPage(resolvedClubId, {
        search: querySearch,
        filter,
        sort: sortKey,
        cursor,
        limit: PAGE_SIZE,
        signal: controller.signal,
      });
      if (controller.signal.aborted || epoch !== requestEpochRef.current) return;
      setMembers((current) => {
        const known = new Set(current.map((row) => row.user_id));
        const next = [
          ...current,
          ...walletsRef.current
            .reconcile(page.items, walletRevision)
            .filter((row) => !known.has(row.user_id)),
        ];
        membersRef.current = next;
        return next;
      });
      if (page.items.length === 0 || JSON.stringify(page.next_cursor) === JSON.stringify(cursor)) {
        pendingPositionRef.current = null;
      }
      setCursor(page.next_cursor);
      setHasMore(page.has_more);
      setFilteredTotal(page.filtered_total);
    } catch (error) {
      if (!abortLike(error)) {
        pendingPositionRef.current = null;
        reportError(error, 'ClubMembersPage.loadMore');
        toast.error('Could Not Load More Players');
      }
    } finally {
      moreRef.current = false;
      setIsLoadingMore(false);
      if (
        forceNextSummaryRef.current &&
        !controller.signal.aborted &&
        epoch === requestEpochRef.current
      ) {
        scheduleStructuralRefresh();
      }
    }
  }, [
    cursor,
    querySearch,
    filter,
    hasMore,
    resolvedClubId,
    sortKey,
    toast,
    scheduleStructuralRefresh,
  ]);

  const virtual = useVirtualScroll(orderedMembers, {
    itemHeight: rowHeight,
    viewportHeight: 696,
    buffer: 5,
  });
  const virtualContainerRef = virtual.containerRef;
  const resetVirtual = virtual.reset;

  useEffect(() => {
    resetVirtual();
  }, [debouncedSearch, filter, resetVirtual, sortKey]);
  useEffect(() => {
    const position = pendingPositionRef.current;
    if (!position) return;
    if (loadError || accessDenied || dataFreshness === 'failed') {
      pendingPositionRef.current = null;
      return;
    }
    if (
      workspaceScope !== exportScopeKey ||
      !sameRosterQuery(position.workspace, currentWorkspace)
    ) {
      pendingPositionRef.current = null;
      return;
    }
    if (
      searchQuery !== debouncedSearch ||
      loading ||
      isLoadingMore ||
      !loadedQuery ||
      !sameRosterQuery(loadedQuery, currentWorkspace) ||
      dataFreshness !== 'fresh'
    )
      return;
    const node = virtualContainerRef.current;
    const viewportHeight = node?.clientHeight || 696;
    const requiredRows = Math.ceil((position.viewportTop + viewportHeight) / rowHeight);
    if (hasMore && members.length < requiredRows) {
      if (positionPagesRef.current >= Math.ceil(requiredRows / PAGE_SIZE)) {
        pendingPositionRef.current = null;
        return;
      }
      positionPagesRef.current += 1;
      void loadMore();
      return;
    }
    if (node) {
      node.scrollTop = Math.min(
        position.viewportTop,
        Math.max(0, node.scrollHeight - viewportHeight)
      );
      node.dispatchEvent(new Event('scroll'));
    }
    window.scrollTo({ top: position.windowTop, behavior: 'instant' });
    pendingPositionRef.current = null;
  }, [
    accessDenied,
    currentWorkspace,
    virtualContainerRef,
    dataFreshness,
    debouncedSearch,
    exportScopeKey,
    filter,
    hasMore,
    isLoadingMore,
    loadError,
    loadMore,
    loadedQuery,
    loading,
    members.length,
    rowHeight,
    searchQuery,
    sortKey,
    workspaceScope,
  ]);
  useEffect(() => {
    if (
      !loading &&
      !pendingPositionRef.current &&
      hasMore &&
      virtual.endIndex >= members.length - 8
    )
      void loadMore();
  }, [hasMore, loadMore, loading, members.length, virtual.endIndex]);

  // Default WAL old images cannot identify an off-page promotion. The
  // already-authorized, persisted audit event carries its structural cause;
  // wallet traffic never enters this lane. Existing RLS remains authoritative.
  useMasterBusChannel({
    channelName: resolvedClubId ? `club-members-audit-${resolvedClubId}` : null,
    restartKey: realtimeRetries.audit,
    table: 'audit_trail',
    filter: resolvedClubId ? `club_id=eq.${resolvedClubId}` : null,
    event: 'INSERT',
    onPayload: (payload) => {
      const row = (payload as { new?: Record<string, unknown> } | null)?.new;
      if (
        row?.club_id === resolvedClubId &&
        row?.target_type === 'club_member' &&
        ['set_member_role', 'set_member_status', 'update_member_notes'].includes(String(row.action))
      )
        scheduleStructuralRefresh();
    },
    enabled: auditEnabled,
    onSubscriptionError: () => {
      markRealtimeFeed('audit', 'CHANNEL_ERROR');
    },
    onSubscriptionStatus: (status) => {
      if (status !== 'SUBSCRIBED') return;
      const recovered = markRealtimeFeed('audit', status);
      if (recovered) scheduleStructuralRefresh();
    },
  });

  const canUseFinancialViews = summary.capabilities.can_view_financials;
  // Win / loss for the loaded rows, in the chosen window (Dan 2026-10-16).
  // An agent may see only their own downline's figures, so the window is
  // offered whenever any loaded row is financially visible, not only to
  // viewers with the club-wide financial view.
  const showWinLoss = canUseFinancialViews || members.some((m) => m.can_view_financials);
  const winLoss = useRosterWinLoss(
    resolvedClubId,
    members,
    winLossPeriod,
    showWinLoss,
    recordRevision,
    user?.id
  );
  /* Dan, 2026-11-12: "I don't want to just see weekly, I want to see today's
     +/- total." Every row carries a second net beside the chosen window:
     Today, or This Week when Today is the chosen window. Same hook, same RPC,
     its own cache. */
  const secondaryPeriod: WinLossPeriod = winLossPeriod === 'today' ? 'week' : 'today';
  const secondaryWinLoss = useRosterWinLoss(
    resolvedClubId,
    members,
    secondaryPeriod,
    showWinLoss,
    recordRevision,
    user?.id
  );
  const isAgent = AGENT_ROLES.includes(summary.viewer_role);
  const filters = useMemo(
    () =>
      (Object.keys(FILTER_LABEL) as RosterFilter[]).filter((value) => {
        if (value === 'mine') return isAgent;
        if (value.startsWith('inactive_') || value === 'high_fees') return canUseFinancialViews;
        return true;
      }),
    [isAgent, canUseFinancialViews]
  );
  const sorts = useMemo(
    () =>
      (Object.keys(SORT_LABEL) as RosterSort[]).filter(
        (value) => canUseFinancialViews || !['downlines', 'wallet', 'fees'].includes(value)
      ),
    [canUseFinancialViews]
  );

  // Reconcile a deep-linked filter or sort against the viewer's capabilities
  // only once the summary that CARRIES those capabilities has actually
  // answered. It used to gate on the directory's own loading flag: whenever
  // the page RPC beat the summary RPC (or a cached paint landed first, which
  // zeroes capabilities), every financial view was reset to All / Hierarchy,
  // the URL rewritten, and a second page load fired - for an owner.
  useEffect(() => {
    if (summaryFreshness !== 'fresh') return;
    if (!filters.includes(filter)) setFilter('all');
    if (!sorts.includes(sortKey)) setSortKey(DEFAULT_ROSTER_SORT);
  }, [filter, filters, summaryFreshness, sortKey, sorts]);

  const toggleColumn = useCallback((column: OptionalColumn) => {
    setColumns((current) => {
      const next = new Set(current);
      if (next.has(column)) next.delete(column);
      else next.add(column);
      return next;
    });
  }, []);

  const watchScope = exportScopeRef.current;
  const pendingWatch = useRef<typeof watchScope | null>(null);
  useEffect(
    () => () => {
      pendingWatch.current = null;
    },
    [watchScope]
  );
  const watchTable = useCallback(
    async (table: LiveSeat, member: { userId: string; name: string }) => {
      if (pendingWatch.current === watchScope) return;
      pendingWatch.current = watchScope;
      const isCurrent = () =>
        pendingWatch.current === watchScope && exportScopeRef.current === watchScope;
      try {
        const outcome = await watchMemberTable(navigate, table, member, isCurrent);
        if (outcome.status === 'left') {
          toast.error(WATCH_LEFT_MESSAGE);
          if (resolvedClubId) recheckClubLiveSeats(resolvedClubId);
        } else if (outcome.status === 'refused') toast.error(outcome.message);
        else if (outcome.status === 'error') toast.error(WATCH_ERROR_MESSAGE);
      } finally {
        if (isCurrent()) pendingWatch.current = null;
      }
    },
    [navigate, resolvedClubId, toast, watchScope]
  );

  const openMember = useCallback(
    (userId: string) => {
      if (!routeClub || workspaceScope !== exportScopeKey) return;
      if (resolvedClubId && user?.id) {
        writeRosterWorkspace(user.id, resolvedClubId, currentWorkspace);
        writeRosterReturnPosition(user.id, resolvedClubId, {
          version: 1,
          entryKey: location.key,
          workspace: currentWorkspace,
          viewportTop: virtualContainerRef.current?.scrollTop ?? 0,
          windowTop: window.scrollY,
        });
      }
      navigate(`/clubs/${routeClub}/members/${userId}`, { state: { rosterClub: routeClub } });
    },
    [
      currentWorkspace,
      exportScopeKey,
      location.key,
      navigate,
      resolvedClubId,
      routeClub,
      user?.id,
      virtualContainerRef,
      workspaceScope,
    ]
  );

  const hasVerifiedDirectory = directoryAvailable;
  const searchIsSettling = searchQuery.trim() !== debouncedSearch.trim();
  const stat = (value: number) => {
    if (!summaryAvailable) return summaryFreshness === 'loading' ? '...' : 'N/A';
    return value.toLocaleString();
  };
  const summaryStatusMessage =
    summaryFreshness === 'loading'
      ? 'Live Player Totals Connecting.'
      : summaryFreshness === 'stale'
        ? 'Showing The Last Verified Player Totals While Live Counts Reconnect.'
        : summaryFreshness === 'failed'
          ? 'Live Player Totals Are Unavailable. The Directory Remains Available.'
          : null;
  const realtimeInterrupted = recordDegraded || realtimeConnection === 'degraded';
  // Counted only while the page is on screen: a channel that dropped while the
  // tab was hidden and rejoins as it comes back is never announced.
  useEffect(() => {
    if (!realtimeInterrupted) {
      setInterruptionNoticed(false);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      if (document.visibilityState === 'hidden') return;
      timer = setTimeout(() => setInterruptionNoticed(true), REALTIME_INTERRUPTION_NOTICE_MS);
    };
    arm();
    document.addEventListener('visibilitychange', arm);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener('visibilitychange', arm);
    };
  }, [realtimeInterrupted]);
  /* The DATA is stale only when a read actually failed (a page read, a wallet
     read, or the network cut one short) and no later read has replaced it.
     A channel interruption is the channel's state, and SUBSCRIBED ends it. */
  const connectionState: RosterConnectionState = !browserOnline
    ? 'offline'
    : dataFreshness === 'stale' || (dataFreshness === 'failed' && !notFound && !accessDenied)
      ? 'stale'
      : realtimeInterrupted
        ? 'reconnecting'
        : recordConnecting
          ? 'connecting'
          : dataFreshness === 'loading'
            ? 'connecting'
            : realtimeConnection === 'connecting'
              ? 'connecting'
              : 'live';

  return (
    <div
      className="club-members-page arena-workspace members-simple"
      aria-busy={loading}
      data-players-mode="simple"
      style={{ '--member-row-pitch': `${rowHeight}px` } as React.CSSProperties}
      data-roster-connection={connectionState}
    >
      <ArenaWorkspaceHeader
        area="members"
        layout="player-management"
        title="Player Management"
        context={
          routeClub && !/^[0-9a-f]{8}-/i.test(routeClub)
            ? routeClub.replace(/[-_]/g, ' ')
            : undefined
        }
        id="members-page-title"
        steps={SIMPLE_TOUR}
      />
      <PageBar
        titleAs={false}
        className="members-page-bar"
        title="Player Management"
        showHelp={false}
        status={summaryStatusMessage ?? undefined}
        statusTone={
          summaryFreshness === 'failed'
            ? 'danger'
            : summaryFreshness === 'stale'
              ? 'attention'
              : 'default'
        }
        metrics={[
          { label: 'Total Members', value: stat(summary.counts.total) },
          { label: 'Online Now', value: stat(summary.counts.online), tone: 'live' },
          { label: 'At Tables', value: stat(summary.counts.seated) },
          { label: 'Agents', value: stat(summary.counts.agents) },
        ]}
      />
      <section
        className="members-console"
        aria-busy={!workspaceUrlReady}
        aria-label="Player Directory"
      >
        {
          <div className="members-console__heading">
            <h2 id="members-directory-title">Find A Player</h2>
            <span className="members-result-count" aria-live="polite">
              {loading && !hasVerifiedDirectory
                ? 'Loading...'
                : `${filteredTotal.toLocaleString()} ${filteredTotal === 1 ? 'Result' : 'Results'}`}
            </span>
          </div>
        }

        {!['all', 'agents'].includes(filter) && (
          <button
            type="button"
            disabled={!workspaceReady}
            className="members-active-view"
            onClick={() => setFilter('all')}
          >
            {FILTER_LABEL[filter]}: Clear Filter
          </button>
        )}
        <label className="members-search">
          <span>Search The Roster</span>
          <input
            type="search"
            placeholder={titleCase('search name, number, club, or upline')}
            aria-label="Search Club Members"
            disabled={!workspaceReady}
            value={searchQuery}
            maxLength={120}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setHydratedSearch(null);
              setSearchQuery(event.target.value);
            }}
          />
        </label>

        {
          <div className="members-simple-tabs" role="group" aria-label="Player Views">
            <button
              type="button"
              disabled={!workspaceReady}
              aria-pressed={filter === 'all'}
              onClick={() => setFilter('all')}
            >
              All Players
            </button>
            <button
              type="button"
              disabled={!workspaceReady}
              aria-pressed={filter === 'agents'}
              onClick={() => setFilter('agents')}
            >
              Agents
            </button>
            {summary.capabilities.can_manage_members && routeClub && (
              <Link to={`/clubs/${routeClub}/applicants`}>Applicants</Link>
            )}
          </div>
        }
        {(loadSlow ||
          connectionState === 'offline' ||
          connectionState === 'stale' ||
          (connectionState === 'reconnecting' && interruptionNoticed)) && (
          <RosterConnectionStatus
            state={connectionState}
            hasData={hasVerifiedDirectory}
            lastSuccessfulSyncAt={lastSuccessfulSyncAt}
            isRefreshing={isRefreshing}
            isSlow={loadSlow}
            onRetry={retryLiveSync}
          />
        )}
        {workspaceReady &&
          !accessDenied &&
          auditEnabled &&
          canUseFinancialViews &&
          resolvedClubId && (
            <div>
              <button
                type="button"
                className="members-history-action"
                aria-expanded={historyOpen}
                onClick={() => setHistoryOpen(!historyOpen)}
              >
                Club Transaction History
              </button>
              {historyOpen && (
                <MemberTransactionHistory
                  key={exportScopeKey}
                  clubId={resolvedClubId}
                  memberId={null}
                  scope="club"
                  revision={recordRevision}
                />
              )}
            </div>
          )}
        <p
          className="members-count"
          role="status"
          aria-label="Roster Operations"
          aria-live="polite"
        >
          {hasVerifiedDirectory && workspaceScope === exportScopeKey
            ? loadedQuery && sameRosterQuery(loadedQuery, currentWorkspace) && !searchIsSettling
              ? `${members.length.toLocaleString()} Loaded Of ${filteredTotal.toLocaleString()} Matching Players`
              : `Showing ${members.length.toLocaleString()} Previously Verified Players. Current Filter And Search Not Yet Verified.`
            : 'Directory Not Yet Verified.'}
        </p>
      </section>

      {liveSeats.seats.length > 0 && !notFound && !accessDenied && (
        <LiveNowStrip
          seats={liveSeats.seats}
          onWatch={watchTable}
          scope={summary.viewer_role === 'owner' ? 'club' : 'downline'}
        />
      )}
      <div
        className="members-toolbar members-display-controls"
        role="group"
        aria-label="Roster Display"
      >
        <label className="members-view-filter">
          <span>Filter Players</span>
          <select
            aria-label="Filter Players"
            disabled={!workspaceReady}
            value={filter}
            onChange={(event) => setFilter(event.target.value as RosterFilter)}
          >
            {filters.map((value) => (
              <option key={value} value={value}>
                {FILTER_LABEL[value]}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="members-group-role"
          aria-pressed={!searchQuery.trim() && sortKey === 'hierarchy'}
          disabled={!workspaceReady || Boolean(searchQuery.trim())}
          onClick={() => {
            if (sortKey === 'hierarchy') {
              setSortKey(sortBeforeGroupingRef.current ?? DEFAULT_ROSTER_SORT);
              return;
            }
            sortBeforeGroupingRef.current = sortKey;
            setSortKey('hierarchy');
          }}
        >
          Group By Role
        </button>
        {showWinLoss && (
          <label className="members-sort members-winloss-period">
            <span className="members-sort__label">Win / Loss</span>
            <select
              aria-label="Win And Loss Period"
              value={winLossPeriod}
              onChange={(event) => setWinLossPeriod(event.target.value as WinLossPeriod)}
            >
              {(Object.keys(WIN_LOSS_LABEL) as WinLossPeriod[]).map((value) => (
                <option key={value} value={value}>
                  {WIN_LOSS_LABEL[value]}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="members-sort">
          <span className="members-sort__label">Sort By</span>
          <select
            aria-label="Sort Players"
            disabled={!workspaceReady || Boolean(searchQuery.trim())}
            value={searchQuery.trim() ? 'search' : sortKey}
            onChange={(event) => setSortKey(event.target.value as RosterSort)}
          >
            {searchQuery.trim() && <option value="search">Player Name Matches</option>}
            {sorts.map((value) => (
              <option key={value} value={value}>
                {SORT_LABEL[value]}
              </option>
            ))}
          </select>
        </label>

        {canUseFinancialViews && (
          <details className="members-columns">
            <summary>Columns</summary>
            <div className="members-columns__menu">
              {(['fees', 'downlines', 'activity', 'wallets'] as OptionalColumn[]).map((column) => (
                <label key={column}>
                  <input
                    type="checkbox"
                    disabled={!workspaceReady}
                    checked={columns.has(column)}
                    onChange={() => toggleColumn(column)}
                  />
                  {titleCase(column)}
                </label>
              ))}
            </div>
          </details>
        )}
      </div>
      <div
        className="members-list"
        role="list"
        aria-label="Club Member Directory"
        aria-busy={loading || isLoadingMore}
      >
        {/* A list may only own list items (axe aria-required-children, 2026-11-28):
            every state the directory shows in place of its rows sits in one
            list item, so the list keeps its role and name in every state. */}
        {loading && members.length === 0 ? (
          <div role="listitem">
            <PageSkeleton variant="list" />
            {loadSlow && <p className="members-slow">The Roster Is Still Connecting.</p>}
          </div>
        ) : notFound ? (
          <div role="listitem">
            <div className="members-error" role="alert">
              We Could Not Find That Club.
            </div>
          </div>
        ) : accessDenied ? (
          <div role="listitem">
            <div className="members-error" role="alert">
              This Roster Is Available Only To Approved Club Members.
            </div>
          </div>
        ) : loadError && members.length === 0 ? (
          <div role="listitem">
            <div className="members-error" role="alert">
              Could Not Load The Roster.
              <button type="button" className="members-export" onClick={retryLiveSync}>
                Try Again
              </button>
            </div>
          </div>
        ) : members.length === 0 ? (
          <div role="listitem">
            <EmptyRoster filter={filter} searchQuery={searchQuery} />
          </div>
        ) : (
          <div
            ref={virtual.containerRef}
            className="members-viewport"
            style={{ height: 696 }}
            onScroll={() => {
              pendingPositionRef.current = null;
            }}
          >
            <div aria-hidden="true" style={{ height: virtual.paddingTop }} />
            {virtual.visibleItems.map((member, index) => (
              <MemberRow
                key={member.user_id}
                member={member}
                position={virtual.startIndex + index + 1}
                total={filteredTotal}
                query={debouncedSearch}
                onOpen={openMember}
                selectable={false}
                simpleMode
                showColumns
                selected={false}
                onSelect={NO_SELECTION}
                columns={columns}
                winLoss={winLoss.get(member.user_id)}
                winLossUnavailable={winLoss.unavailable.has(member.user_id)}
                winLossLabel={WIN_LOSS_SHORT[winLossPeriod]}
                feeLabel={PERIOD_FEE_LABEL[winLossPeriod]}
                secondaryWinLoss={secondaryWinLoss.get(member.user_id)}
                secondaryWinLossUnavailable={secondaryWinLoss.unavailable.has(member.user_id)}
                secondaryWinLossLabel={WIN_LOSS_SECONDARY[secondaryPeriod]}
                live={liveStates.get(member.user_id)}
                onWatch={watchTable}
              />
            ))}
            <div aria-hidden="true" style={{ height: virtual.paddingBottom }} />
            <div ref={virtual.sentinelRef} className="members-sentinel" />
          </div>
        )}
      </div>
    </div>
  );
}

function highlight(value: string, query: string) {
  const clean = query.trim();
  if (!clean) return value;
  const index = value.toLocaleLowerCase().indexOf(clean.toLocaleLowerCase());
  if (index < 0) return value;
  return (
    <>
      {value.slice(0, index)}
      <mark>{value.slice(index, index + clean.length)}</mark>
      {value.slice(index + clean.length)}
    </>
  );
}

export const MemberRow = memo(function MemberRow({
  member,
  position,
  total,
  query,
  onOpen,
  selectable,
  selected,
  onSelect,
  columns,
  simpleMode = false,
  showColumns = false,
  winLoss,
  winLossUnavailable = false,
  winLossLabel = 'Win / Loss',
  feeLabel = 'Fees This Week',
  secondaryWinLoss,
  secondaryWinLossUnavailable = false,
  secondaryWinLossLabel = 'Today',
  live = { seated: member.is_seated, online: member.is_online, tables: [] },
  onWatch = () => {},
}: {
  simpleMode?: boolean;
  showColumns?: boolean;
  /** The net for the chosen window; undefined while it loads. */
  winLoss?: WinLossFigure;
  /** The last read for this row failed; it is being retried. */
  winLossUnavailable?: boolean;
  winLossLabel?: string;
  feeLabel?: string;
  /** The second window's net (Today, or This Week when Today is chosen). */
  secondaryWinLoss?: WinLossFigure;
  secondaryWinLossUnavailable?: boolean;
  secondaryWinLossLabel?: string;
  member: RosterMember;
  position: number;
  total: number;
  query: string;
  onOpen: (id: string) => void;
  selectable: boolean;
  selected: boolean;
  onSelect: (id: string) => void;
  columns: Set<OptionalColumn>;
  live?: LiveState;
  onWatch?: (table: LiveSeat, member: { userId: string; name: string }) => void;
}) {
  const winLossTone = winLossToneOf(winLoss);
  const secondaryTone = winLossToneOf(secondaryWinLoss);
  const secondaryText = winLossText(secondaryWinLoss, secondaryWinLossUnavailable);
  /* The card shows the player's own saved avatar exactly as their seat at the
     table draws it (Dan, 2026-11-27): the same resolver, so library art comes
     as its current full 2x revision and an upload is fetched at the size the
     portrait is drawn, not the 64px thumbnail that blurred at double size.
     With nothing saved it is the same generated portrait the table shows. */
  const portrait = getAvatarWithFallback(
    member.avatar_url,
    member.user_id,
    member.alias || '?',
    MEMBER_PORTRAIT_PX
  );
  /* The roster's is_online is "seated OR fresh presence"; off a seat it is the
     presence door's answer, re-asked every minute while the row is shown so
     it goes dark when the heartbeat does (presence-has-one-definition law).
     The seat answer is read on the same clock (src/lib/clubLiveSeats.ts). */
  const seated = live.seated;
  const online = live.online;
  const table = live.tables[0];
  const status = seated ? 'At A Table' : online ? 'Online' : 'Offline';
  /* Inside the last day the last-seen label counts minutes and hours, so the
     row re-reads it on the shared minute clock (Dan, 2026-10-31). */
  const showsLastSeen = !seated && !online && columns.has('activity') && !!member.last_login;
  const seenNow = useSharedMinuteTick(
    showsLastSeen && lastSeenIsWithinADay(member.last_login ?? '')
  );
  return (
    <div
      className={`member-row${seated ? ' member-row--seated' : online ? ' member-row--online' : ''}`}
      data-club-level={clubLevel(member.role)}
      role="listitem"
      aria-posinset={position}
      aria-setsize={total}
    >
      {selectable && (
        <label className="member-select" aria-label={`Select ${member.alias}`}>
          <input type="checkbox" checked={selected} onChange={() => onSelect(member.user_id)} />
        </label>
      )}
      <div className="member-row__open">
        <button
          type="button"
          className="member-row__record"
          onClick={() => onOpen(member.user_id)}
          aria-label={`Open ${member.alias}, ${roleLabel(member.role)}, ${status}`}
        />
        <span className="member-avatar">
          <img
            src={portrait}
            alt=""
            loading="lazy"
            onError={(event) => {
              const image = event.currentTarget;
              image.onerror = null;
              image.src = generateAvatarSvg(member.user_id, member.alias || '?');
            }}
          />
        </span>
        <span className="member-main">
          <span className="member-identity">
            {!simpleMode && <RoleBadge role={member.role} size="sm" />}
            <span className="member-alias">
              <NotedPlayerMark playerId={member.user_id} size={12} />
              {highlight(member.alias, query)}
            </span>
            {member.username && member.username.toLowerCase() !== member.alias.toLowerCase() && (
              <span className="member-username">{highlight(member.username, query)}</span>
            )}
            {/* Dan, 2026-10-25: "I WANT TO SEE THE UPLINE AGENT, UNDER THE
                PLAYER OR AGENTS NAME." Its own line directly beneath the
                name, in Simple and Advanced mode alike. The roster nulls
                upline_name for viewers without financial access. */}
            {member.upline_name && (
              <span className="member-upline">
                {'Upline: '}
                {highlight(member.upline_name, query)}
              </span>
            )}
          </span>
          <span className="member-subline">
            {(!simpleMode || member.role !== 'player') && (
              <span
                className="member-role"
                style={{ color: simpleMode ? undefined : roleColor(member.role) }}
              >
                {roleLabel(member.role)}
              </span>
            )}
            {member.player_number && (
              <span className="member-number">
                {'PlayerID: '}
                {highlight(member.player_number, query)}
              </span>
            )}
            {member.home_club_name && (
              <span className="member-club">{highlight(member.home_club_name, query)}</span>
            )}
            {seated ? (
              table ? (
                /* Separate native controls preserve both keyboard actions.
                   The record hit area is a sibling, never an ancestor. */
                <button
                  type="button"
                  className="member-seated member-seated--table"
                  onClick={(event) => {
                    event.stopPropagation();
                    onWatch(table, { userId: member.user_id, name: member.alias });
                  }}
                  aria-label={`Watch At Table, ${titleCase(table.name)}`}
                  title="Watch At Table"
                >
                  {withStakes(titleCase(table.name), titleCase(table.stakes))}
                </button>
              ) : (
                <span className="member-seated">At A Table</span>
              )
            ) : online ? (
              <span className="member-online">Online</span>
            ) : columns.has('activity') && member.last_login ? (
              <span className="member-seen">{memberLastSeenLabel(member.last_login, seenNow)}</span>
            ) : null}
          </span>
          {simpleMode && member.can_view_financials && (
            <span className="member-simple-balance" title={feeTitle(member, winLoss, feeLabel)}>
              {(!showColumns || columns.has('fees')) && (
                <>
                  <strong>
                    {periodFeeText(winLoss?.fees_text ?? winLoss?.fees, winLossUnavailable)}
                  </strong>
                  <span>{feeLabel}</span>
                </>
              )}
              <span
                className="member-simple-balance__wallet"
                title="Balance"
                aria-label={`Balance ${walletFigure(member.player_wallet_text ?? member.player_wallet)}`}
              >
                Wallet Balance {walletFigure(member.player_wallet_text ?? member.player_wallet)}
              </span>
              {showColumns && columns.has('wallets') && (
                <span>
                  Agent Wallet {walletFigure(member.agent_wallet_text ?? member.agent_wallet)}
                </span>
              )}
              {showColumns && columns.has('downlines') && (
                <span>Downlines {countFigure(member.downline_total)}</span>
              )}
              <span
                className={`member-simple-balance__secondary${secondaryTone}`}
                aria-label={`${secondaryWinLossLabel} W/L ${secondaryText}`}
              >
                {secondaryWinLossLabel} {secondaryText}
              </span>
              {(!showColumns || columns.has('fees')) &&
                (member.downline_total ?? 0) > 0 &&
                winLoss?.downline_fees !== undefined && (
                  <span className="member-simple-balance__downline">
                    Downline{' '}
                    {periodFeeText(
                      winLoss?.downline_fees_text ?? winLoss?.downline_fees,
                      winLossUnavailable
                    )}
                  </span>
                )}
              <strong
                className={`member-simple-balance__winloss${winLossTone}`}
                aria-label={`${winLossLabel} ${winLossText(winLoss, winLossUnavailable)}`}
              >
                {winLossText(winLoss, winLossUnavailable)}
              </strong>
            </span>
          )}
          {!simpleMode && member.can_view_financials && (
            <span className="member-metrics">
              <span
                className={`member-metric member-metric--winloss${winLossTone}`}
                aria-label={`${winLossLabel} ${winLossText(winLoss, winLossUnavailable)}`}
              >
                <span className="member-metric__value">
                  {winLossText(winLoss, winLossUnavailable)}
                </span>
              </span>
              <span
                className={`member-metric member-metric--winloss${secondaryTone}`}
                aria-label={`${secondaryWinLossLabel} W/L ${secondaryText}`}
              >
                <span className="member-metric__value">{secondaryText}</span>
                <span className="member-metric__label">{secondaryWinLossLabel} W/L</span>
              </span>
              {columns.has('downlines') && (
                <Metric label="Downlines" value={countFigure(member.downline_total)} />
              )}
              {columns.has('fees') && (
                <>
                  <Metric
                    label={feeLabel}
                    value={periodFeeText(winLoss?.fees_text ?? winLoss?.fees, winLossUnavailable)}
                    accent
                  />
                  <Metric
                    label="Downline Fees"
                    value={periodFeeText(
                      winLoss?.downline_fees_text ?? winLoss?.downline_fees,
                      winLossUnavailable
                    )}
                    accent
                  />
                </>
              )}
              {columns.has('wallets') && (
                <>
                  <Metric
                    label="Agent Wallet"
                    value={walletFigure(member.agent_wallet_text ?? member.agent_wallet)}
                  />
                  <Metric
                    label="Balance"
                    value={walletFigure(member.player_wallet_text ?? member.player_wallet)}
                  />
                </>
              )}
            </span>
          )}
        </span>
        <span className="member-chevron" aria-hidden="true">
          &rsaquo;
        </span>
      </div>
    </div>
  );
});

function Metric({
  label,
  value,
  accent = false,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <span className={`member-metric${accent ? ' member-metric--accent' : ''}`}>
      <span className="member-metric__value" title={value}>
        {value}
      </span>
      <span className="member-metric__label">{label}</span>
    </span>
  );
}

function EmptyRoster({ filter, searchQuery }: { filter: RosterFilter; searchQuery: string }) {
  const searching = searchQuery.trim().length > 0;
  const copy: Partial<Record<RosterFilter, [string, string]>> = {
    agents: ['No Agents Yet', 'No Agent Roles Match This View.'],
    admins: ['No Admins Found', 'No One With Admin Privileges Matches This View.'],
    online: ['No Members Online', 'No Club Members Are Currently Connected.'],
    seated: ['No Players At Tables', 'No Club Members Are Currently Seated At A Live Table.'],
    mine: ['No Downline Players', 'No Players In Your Recursive Downline Match This View.'],
    inactive_30: ['No Inactive Players', 'No Visible Players Have Been Inactive For 30 Days.'],
    inactive_60: ['No Inactive Players', 'No Visible Players Have Been Inactive For 60 Days.'],
    inactive_90: ['No Inactive Players', 'No Visible Players Have Been Inactive For 90 Days.'],
    high_fees: [
      'No Players With High Overall Fees',
      'No Visible Players Have Recorded At Least 100 In Overall Fees.',
    ],
  };
  const [heading, body] = searching
    ? ['No Results Found', `No Results For "${searchQuery}".`]
    : (copy[filter] ?? ['No Members Found', 'Invite Players To Grow Your Club.']);
  return (
    <div className="members-empty">
      <span className="members-empty__mark" aria-hidden="true">
        &bull;
      </span>
      <p className="members-empty__heading">{heading}</p>
      <p className="members-empty__body">{body}</p>
    </div>
  );
}
