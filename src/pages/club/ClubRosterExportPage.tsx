/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  CLUB ROSTER EXPORT PAGE — #SmarterDesign (Dan 2026-11-28)
 * ═══════════════════════════════════════════════════════════════════════════
 * Dedicated Roster Export workspace opened from the Hamburger Menu under
 * Club Operations. Keeps Player Management focused on the directory while
 * preserving every server-authorized, audited export safeguard, selection
 * contract, receipt status, and metric definition.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import ArenaWorkspaceHeader from '../../components/lobby/ArenaWorkspaceHeader';
import PageSkeleton from '../../components/common/PageSkeleton';
import { useToast } from '../../components/common/Toast';
import { RosterExportCase } from '../../components/club/RosterRecords';
import { useAuthUser } from '../../hooks/useAuthUser';
import { useDebounce } from '../../hooks/useDebounce';
import { exportToCSV } from '../../lib/export';
import { holdUnsavedWork } from '../../lib/navigationGuard';
import { DEFAULT_ROSTER_SORT, rosterServerSearch } from '../../lib/rosterWorkspace';
import ClubRosterService, {
  MemberAccessDeniedError,
  type RosterCursor,
  type RosterFilter,
  type RosterMember,
  type RosterSort,
  type RosterSummary,
} from '../../services/ClubRosterService';
import { roleLabel } from '../../types/clubRoles';
import { reportError } from '../../utils/errorReporter';
import {
  MAX_ROSTER_SELECTION,
  allLoadedSelected,
  loadedRosterSelection,
  selectLoadedRoster,
} from '../../utils/rosterSelection';
import { safeErrorMessage } from '../../utils/safeErrorMessage';
import { ClubNotFoundError, resolveClubUUIDStrict } from '../../utils/strictClubIdResolver';
import { titleCase } from '../../utils/titleCase';
import '../ClubMembersPage.css';
import '../../components/club/RosterRecords.css';

const FIRST_PAGE_SIZE = 200;
const PAGE_SIZE = 80;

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

type ExportOperation = {
  owner: object;
  state: 'preparing' | 'success' | 'empty' | 'error' | 'cancelled';
  mode: 'auto' | 'all';
  matchingTotal: number;
  filter: RosterFilter;
  sort: RosterSort;
  selectedCount: number;
  searchApplied: boolean;
  auditId?: string;
  rowCount?: number;
  message?: string;
};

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

export default function ClubRosterExportPage() {
  const { clubId: routeClubId } = useParams<{ clubId: string }>();
  const routeClub = (routeClubId || '').trim();
  const { user } = useAuthUser();
  const toast = useToast();

  const [resolvedClubId, setResolvedClubId] = useState<string | null>(null);
  const [summary, setSummary] = useState<RosterSummary>(DEFAULT_SUMMARY);
  const [summaryLoaded, setSummaryLoaded] = useState(false);
  const summaryLoadedRef = useRef(false);
  const [members, setMembers] = useState<RosterMember[]>([]);
  const [cursor, setCursor] = useState<RosterCursor | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [filteredTotal, setFilteredTotal] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearch = useDebounce(searchQuery, 260);
  const [filter, setFilter] = useState<RosterFilter>('all');
  const [sortKey, setSortKey] = useState<RosterSort>(DEFAULT_ROSTER_SORT);
  const [loadedQueryKey, setLoadedQueryKey] = useState<string | null>(null);
  const [selectedIds, setSelected] = useState<Set<string>>(new Set());
  const [exportOperation, setExportOperation] = useState<ExportOperation | null>(null);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportingAll, setExportingAll] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [resolutionAttempt, setResolutionAttempt] = useState(0);
  const [summaryTick, setSummaryTick] = useState(0);
  const [pageRefreshTick, setPageRefreshTick] = useState(0);

  const exportScopeKey = `${routeClub}:${user?.id ?? ''}`;
  const exportScopeRef = useRef({ key: exportScopeKey });
  if (exportScopeRef.current.key !== exportScopeKey) {
    exportScopeRef.current = { key: exportScopeKey };
  }

  const querySearch = rosterServerSearch(debouncedSearch);
  const selectionQuery = JSON.stringify([routeClub, user?.id ?? '', searchQuery, filter, sortKey]);
  const selectionQueryRef = useRef(selectionQuery);
  const currentQueryKey = JSON.stringify([exportScopeKey, querySearch, filter, sortKey]);

  const abortRef = useRef<AbortController | null>(null);
  const moreAbortRef = useRef<AbortController | null>(null);
  const summaryAbortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const pageEpochRef = useRef(0);
  const activePageReadRef = useRef<AbortController | null>(null);
  const moreInFlightRef = useRef(false);
  const lastRefreshTickRef = useRef(0);
  const pendingOnlineWhileHiddenRef = useRef(false);
  const membersRef = useRef<RosterMember[]>([]);
  membersRef.current = members;

  const loadedMemberIds = useMemo(() => members.map((row) => row.user_id), [members]);
  const selectionQueryCurrent = selectionQueryRef.current === selectionQuery;
  const selected = useMemo(
    () =>
      selectionQueryCurrent
        ? loadedRosterSelection(selectedIds, loadedMemberIds)
        : new Set<string>(),
    [selectionQueryCurrent, selectedIds, loadedMemberIds]
  );
  const loadedSelected = useMemo(
    () => allLoadedSelected(selected, loadedMemberIds),
    [selected, loadedMemberIds]
  );

  const filters = useMemo<RosterFilter[]>(() => {
    const base: RosterFilter[] = ['all', 'seated', 'online', 'agents', 'admins'];
    if (['owner', 'co_owner', 'admin'].includes(summary.viewer_role)) {
      base.push('inactive_30', 'inactive_60', 'inactive_90', 'high_fees');
    } else if (summary.capabilities.can_view_financials) {
      base.splice(1, 0, 'mine');
      base.push('high_fees');
    }
    return base;
  }, [summary.capabilities.can_view_financials, summary.viewer_role]);

  const sorts = useMemo<RosterSort[]>(() => {
    const base: RosterSort[] = ['activity', 'name', 'hierarchy', 'newest', 'oldest'];
    if (summary.capabilities.can_view_financials) {
      base.push('fees', 'downlines', 'wallet');
    }
    return base;
  }, [summary.capabilities.can_view_financials]);

  // Reset state whenever club or signed-in viewer changes.
  useEffect(() => {
    let active = true;
    exportAbortRef.current?.abort();
    exportAbortRef.current = null;
    abortRef.current?.abort();
    moreAbortRef.current?.abort();
    summaryAbortRef.current?.abort();
    setIsExporting(false);
    setExportingAll(false);
    setExportOperation(null);
    setSelected(new Set());
    setResolvedClubId(null);
    setSummary(DEFAULT_SUMMARY);
    summaryLoadedRef.current = false;
    setSummaryLoaded(false);
    setMembers([]);
    setCursor(null);
    setHasMore(false);
    setFilteredTotal(0);
    setLoadedQueryKey(null);
    setNotFound(false);
    setAccessDenied(false);
    setLoadError(false);
    setSearchQuery('');
    setFilter('all');
    setSortKey(DEFAULT_ROSTER_SORT);
    setLoading(true);
    pageEpochRef.current += 1;
    activePageReadRef.current = null;
    moreInFlightRef.current = false;
    pendingOnlineWhileHiddenRef.current = false;

    if (!routeClub) {
      setNotFound(true);
      setLoading(false);
      return;
    }

    resolveClubUUIDStrict(routeClub)
      .then((id) => {
        if (!active) return;
        setResolvedClubId(id);
      })
      .catch((error) => {
        if (!active) return;
        reportError(error, 'ClubRosterExportPage.resolveClub');
        if (error instanceof ClubNotFoundError) setNotFound(true);
        else setLoadError(true);
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [routeClub, user?.id, resolutionAttempt]);

  // Hold New Version Available auto-reload while an audited CSV export is in flight.
  useEffect(() => (isExporting ? holdUnsavedWork() : undefined), [isExporting]);

  // Abort any in-flight work on unmount.
  useEffect(
    () => () => {
      exportAbortRef.current?.abort();
      abortRef.current?.abort();
      moreAbortRef.current?.abort();
      summaryAbortRef.current?.abort();
    },
    []
  );

  // Clear selection immediately when query inputs change.
  useEffect(() => {
    selectionQueryRef.current = selectionQuery;
    setSelected(new Set());
  }, [selectionQuery]);

  // Retire removed row identities after page refresh.
  useEffect(() => {
    setSelected((current) => {
      const next = loadedRosterSelection(current, loadedMemberIds);
      return next.size === current.size && [...next].every((id) => current.has(id))
        ? current
        : next;
    });
  }, [loadedMemberIds]);

  // Summary only depends on the resolved club (plus explicit Retry / visible online
  // reconnect), never on sort, filter, or search changes.
  useEffect(() => {
    if (!resolvedClubId) return;
    const scope = exportScopeRef.current;
    summaryAbortRef.current?.abort();
    const summaryController = new AbortController();
    summaryAbortRef.current = summaryController;

    void ClubRosterService.getSummary(resolvedClubId, summaryController.signal)
      .then((nextSummary) => {
        if (exportScopeRef.current !== scope || summaryAbortRef.current !== summaryController) {
          return;
        }
        // Confirmed denial or revoked export capability retires any active export.
        if (!nextSummary?.capabilities.can_export) {
          exportAbortRef.current?.abort();
          exportAbortRef.current = null;
          setIsExporting(false);
          setExportingAll(false);
          setExportOperation(null);
          setSelected(new Set());
        }
        if (!nextSummary) {
          abortRef.current?.abort();
          moreAbortRef.current?.abort();
          setAccessDenied(true);
          setSummary(DEFAULT_SUMMARY);
          summaryLoadedRef.current = true;
          setSummaryLoaded(true);
          setMembers([]);
          setFilteredTotal(0);
          setHasMore(false);
          setCursor(null);
          setLoading(false);
          setIsRefreshing(false);
          return;
        }
        setAccessDenied(false);
        setSummary(nextSummary);
        summaryLoadedRef.current = true;
        setSummaryLoaded(true);
      })
      .catch((error) => {
        if (summaryController.signal.aborted || exportScopeRef.current !== scope) return;
        // An unreadable summary never fabricates revocation of an authorized pending export.
        reportError(error, 'ClubRosterExportPage.summary');
        if (!summaryLoadedRef.current) setLoadError(true);
      });
  }, [resolvedClubId, summaryTick]);

  // Load first page (or preserve loaded window on refresh) for the active query.
  const loadRosterPage = useCallback(
    async (options: { isRefresh?: boolean } = {}) => {
      if (!resolvedClubId) return;
      const scope = exportScopeRef.current;
      const queryKey = currentQueryKey;
      const epoch = ++pageEpochRef.current;
      abortRef.current?.abort();
      moreAbortRef.current?.abort();
      moreInFlightRef.current = false;
      setIsLoadingMore(false);

      const pageController = new AbortController();
      abortRef.current = pageController;
      activePageReadRef.current = pageController;

      const preserveWindow = options.isRefresh === true;
      const retainedRows = preserveWindow
        ? Math.max(FIRST_PAGE_SIZE, membersRef.current.length)
        : FIRST_PAGE_SIZE;

      if (preserveWindow) setIsRefreshing(true);
      else setLoading(true);
      setLoadError(false);

      const isCurrent = () =>
        !pageController.signal.aborted &&
        exportScopeRef.current === scope &&
        pageEpochRef.current === epoch &&
        abortRef.current === pageController;

      try {
        let page = await ClubRosterService.getRosterPage(resolvedClubId, {
          search: querySearch,
          filter,
          sort: sortKey,
          cursor: null,
          limit: FIRST_PAGE_SIZE,
          signal: pageController.signal,
        });
        const items = [...page.items];
        const seen = new Set(items.map((row) => row.user_id));
        while (isCurrent() && items.length < retainedRows && page.has_more && page.next_cursor) {
          const nextCursor = page.next_cursor;
          const next = await ClubRosterService.getRosterPage(resolvedClubId, {
            search: querySearch,
            filter,
            sort: sortKey,
            cursor: nextCursor,
            limit: FIRST_PAGE_SIZE,
            signal: pageController.signal,
          });
          let added = 0;
          for (const row of next.items) {
            if (!seen.has(row.user_id)) {
              seen.add(row.user_id);
              items.push(row);
              added += 1;
            }
          }
          page = next;
          if (!added || JSON.stringify(next.next_cursor) === JSON.stringify(nextCursor)) break;
        }
        if (!isCurrent()) return;
        setMembers(items);
        setCursor(page.next_cursor);
        setHasMore(page.has_more);
        setFilteredTotal(page.filtered_total);
        setLoadedQueryKey(queryKey);
        setLoadError(false);
      } catch (error) {
        if (!isCurrent()) return;
        if (error instanceof MemberAccessDeniedError) {
          setAccessDenied(true);
          setMembers([]);
          setFilteredTotal(0);
          setHasMore(false);
          setCursor(null);
        } else {
          reportError(error, 'ClubRosterExportPage.page');
          setLoadError(true);
        }
      } finally {
        if (activePageReadRef.current === pageController) activePageReadRef.current = null;
        if (isCurrent()) {
          setLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [currentQueryKey, filter, querySearch, resolvedClubId, sortKey]
  );

  useEffect(() => {
    if (!resolvedClubId) return;
    const isRefresh = pageRefreshTick !== lastRefreshTickRef.current;
    lastRefreshTickRef.current = pageRefreshTick;
    void loadRosterPage({ isRefresh });
  }, [loadRosterPage, pageRefreshTick, resolvedClubId]);

  const triggerRetry = useCallback(() => {
    if (!resolvedClubId) {
      setLoadError(false);
      setNotFound(false);
      setLoading(true);
      setResolutionAttempt((n) => n + 1);
      return;
    }
    setSummaryTick((tick) => tick + 1);
    setPageRefreshTick((tick) => tick + 1);
  }, [resolvedClubId]);

  useEffect(() => {
    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const onOnline = () => {
      if (!resolvedClubId) return;
      if (isHidden()) {
        pendingOnlineWhileHiddenRef.current = true;
        return;
      }
      pendingOnlineWhileHiddenRef.current = false;
      setSummaryTick((tick) => tick + 1);
      setPageRefreshTick((tick) => tick + 1);
    };
    const onVisibility = () => {
      if (!isHidden() && pendingOnlineWhileHiddenRef.current && resolvedClubId) {
        pendingOnlineWhileHiddenRef.current = false;
        setSummaryTick((tick) => tick + 1);
        setPageRefreshTick((tick) => tick + 1);
      }
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [resolvedClubId]);

  const loadMore = useCallback(async () => {
    if (
      !resolvedClubId ||
      !hasMore ||
      !cursor ||
      isLoadingMore ||
      moreInFlightRef.current ||
      activePageReadRef.current !== null ||
      searchQuery.trim() !== debouncedSearch.trim()
    ) {
      return;
    }
    const scope = exportScopeRef.current;
    const epoch = pageEpochRef.current;
    const controller = new AbortController();
    moreAbortRef.current?.abort();
    moreAbortRef.current = controller;
    moreInFlightRef.current = true;
    setIsLoadingMore(true);
    try {
      const page = await ClubRosterService.getRosterPage(resolvedClubId, {
        search: querySearch,
        filter,
        sort: sortKey,
        cursor,
        limit: PAGE_SIZE,
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        exportScopeRef.current !== scope ||
        pageEpochRef.current !== epoch
      ) {
        return;
      }
      setMembers((prev) => {
        const seen = new Set(prev.map((row) => row.user_id));
        const additions = page.items.filter((row) => !seen.has(row.user_id));
        return [...prev, ...additions];
      });
      setCursor(page.next_cursor);
      setHasMore(page.has_more);
      setFilteredTotal(page.filtered_total);
    } catch (error) {
      if (
        !controller.signal.aborted &&
        exportScopeRef.current === scope &&
        pageEpochRef.current === epoch
      ) {
        reportError(error, 'ClubRosterExportPage.loadMore');
      }
    } finally {
      if (moreAbortRef.current === controller) {
        moreAbortRef.current = null;
        moreInFlightRef.current = false;
        setIsLoadingMore(false);
      }
    }
  }, [
    cursor,
    debouncedSearch,
    filter,
    hasMore,
    isLoadingMore,
    querySearch,
    resolvedClubId,
    searchQuery,
    sortKey,
  ]);

  const toggleSelected = useCallback((id: string) => {
    if (!membersRef.current.some((row) => row.user_id === id)) return;
    setSelected((current) => {
      const next = loadedRosterSelection(
        current,
        membersRef.current.map((row) => row.user_id)
      );
      if (next.has(id)) next.delete(id);
      else if (next.size < MAX_ROSTER_SELECTION) next.add(id);
      return next;
    });
  }, []);

  const searchIsSettling = searchQuery.trim() !== debouncedSearch.trim();

  const handleExport = useCallback(
    async (mode: 'auto' | 'all' = 'auto') => {
      if (
        !resolvedClubId ||
        !summary.capabilities.can_export ||
        isExporting ||
        exportAbortRef.current !== null ||
        (mode === 'auto' && selectedIds.size > 0 && selected.size === 0) ||
        searchQuery.trim() !== debouncedSearch.trim()
      ) {
        return;
      }
      const controller = new AbortController();
      const scope = exportScopeRef.current;
      exportAbortRef.current = controller;
      const ownsExport = () =>
        !controller.signal.aborted &&
        exportScopeRef.current === scope &&
        exportAbortRef.current === controller;
      const exportQuery = { search: debouncedSearch.trim().slice(0, 120), filter, sort: sortKey };
      const exportSelection = mode === 'auto' && selected.size ? [...selected] : null;
      const requestedAt = new Date().toISOString();
      const operation: ExportOperation = {
        owner: scope,
        state: 'preparing',
        mode,
        matchingTotal: filteredTotal,
        filter: exportQuery.filter,
        sort: exportQuery.sort,
        selectedCount: exportSelection?.length ?? 0,
        searchApplied: exportQuery.search.length > 0,
      };
      setExportOperation(operation);
      setIsExporting(true);
      setExportingAll(mode === 'all');
      try {
        const result = await ClubRosterService.exportRoster(
          resolvedClubId,
          exportQuery,
          exportSelection,
          controller.signal
        );
        if (!ownsExport()) return;
        if (result.rows.length === 0) {
          setExportOperation({
            ...operation,
            state: 'empty',
            auditId: result.audit_id,
            rowCount: result.row_count,
          });
          toast.error('There Are No Players To Export For That Filter.');
          return;
        }
        const completedAt = new Date().toISOString();
        exportToCSV(
          result.rows.map((row) => ({
            ...row,
            role: roleLabel(row.role as any),
            export_club_id: resolvedClubId,
            export_scope: exportSelection ? 'selected_matching' : 'all_matching',
            export_filter: exportQuery.filter,
            export_sort: exportQuery.sort,
            export_search: exportQuery.search,
            export_selected_count: exportSelection?.length ?? 0,
            export_row_count: result.row_count,
            export_requested_at_utc: requestedAt,
            export_completed_at_utc: completedAt,
            export_audit_id: result.audit_id,
            export_activity_period: 'All Recorded Activity',
            export_units: 'Club Chips',
          })),
          `club-roster-${new Date().toISOString().slice(0, 10)}.csv`
        );
        toast.success(`${result.row_count.toLocaleString()} Players Exported`);
        setExportOperation({
          ...operation,
          state: 'success',
          auditId: result.audit_id,
          rowCount: result.row_count,
        });
      } catch (error) {
        if (!ownsExport()) return;
        reportError(error, 'ClubRosterExportPage.export');
        toast.error(safeErrorMessage(error, 'Could Not Export The Roster'));
        setExportOperation({
          ...operation,
          state: 'error',
          message: safeErrorMessage(error, 'Could Not Export The Roster'),
        });
      } finally {
        if (ownsExport()) {
          exportAbortRef.current = null;
          setIsExporting(false);
          setExportingAll(false);
        }
      }
    },
    [
      debouncedSearch,
      filter,
      filteredTotal,
      isExporting,
      resolvedClubId,
      searchQuery,
      selected,
      selectedIds,
      sortKey,
      summary.capabilities.can_export,
      toast,
    ]
  );

  const cancelExport = useCallback(() => {
    const controller = exportAbortRef.current;
    if (!controller) return;
    controller.abort();
    exportAbortRef.current = null;
    setIsExporting(false);
    setExportingAll(false);
    setExportOperation((current) =>
      current && current.owner === exportScopeRef.current && current.state === 'preparing'
        ? { ...current, state: 'cancelled' }
        : current
    );
  }, []);

  const queryIsVerified =
    loadedQueryKey === currentQueryKey && !searchIsSettling && !loading && !loadError;

  return (
    <div
      className="club-members-page arena-workspace members-simple"
      aria-busy={loading}
      data-players-mode="simple"
    >
      <div className="roster-records__nav">
        <Link to={`/clubs/${routeClub}/members`} className="roster-records__back">
          ‹ Back To Players
        </Link>
      </div>

      <ArenaWorkspaceHeader
        area="members"
        title="Roster Export"
        context={
          routeClub && !/^[0-9a-f]{8}-/i.test(routeClub)
            ? routeClub.replace(/[-_]/g, ' ')
            : undefined
        }
        id="roster-export-page-title"
      />

      {notFound ? (
        <div className="members-error" role="alert">
          We Could Not Find That Club.
        </div>
      ) : accessDenied ? (
        <div className="members-error" role="alert">
          Roster Export Requires Club Staff Access.
        </div>
      ) : (
        <>
          <section className="members-console" aria-label="Export Filters">
            <div className="members-console__heading">
              <h2 id="roster-export-filter-title">Export Scope Filters</h2>
              <span className="members-result-count" aria-live="polite">
                {loading && loadedQueryKey === null
                  ? 'Loading...'
                  : `${filteredTotal.toLocaleString()} ${filteredTotal === 1 ? 'Result' : 'Results'}`}
              </span>
            </div>

            <label className="members-search">
              <span>Search The Roster</span>
              <input
                type="search"
                placeholder={titleCase('search name, number, club, or upline')}
                aria-label="Search Club Members"
                value={searchQuery}
                maxLength={120}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </label>

            <div
              className="members-toolbar members-display-controls"
              role="group"
              aria-label="Export Query"
            >
              <label className="members-view-filter">
                <span>Filter Players</span>
                <select
                  aria-label="Filter Players"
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

              <label className="members-sort">
                <span className="members-sort__label">Sort By</span>
                <select
                  aria-label="Sort Players"
                  disabled={Boolean(searchQuery.trim())}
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
            </div>

            <p
              className="members-count"
              role="status"
              aria-label="Roster Operations"
              aria-live="polite"
            >
              {loadedQueryKey !== null
                ? queryIsVerified
                  ? `${members.length.toLocaleString()} Loaded Of ${filteredTotal.toLocaleString()} Matching Players`
                  : `Showing ${members.length.toLocaleString()} Previously Verified Players. Current Filter And Search Not Yet Verified.`
                : 'Directory Not Yet Verified.'}{' '}
              {summary.capabilities.can_export
                ? `${selected.size.toLocaleString()} Loaded Players Selected. Selection Limit ${MAX_ROSTER_SELECTION.toLocaleString()}.`
                : ''}
            </p>
          </section>

          {summary.capabilities.can_export && selected.size > 0 && (
            <div className="members-bulk" role="region" aria-label="Selected Players">
              <strong>{selected.size.toLocaleString()} Selected</strong>
              <button
                type="button"
                onClick={() => setSelected(selectLoadedRoster(loadedMemberIds))}
              >
                Select Loaded
              </button>
              <button type="button" onClick={() => setSelected(new Set())}>
                Clear
              </button>
              <button
                type="button"
                onClick={() => void handleExport()}
                disabled={loading || isRefreshing || isExporting || searchIsSettling || loadError}
              >
                Export Selected
              </button>
            </div>
          )}

          {loadError && (
            <div className="members-error" role="alert">
              Could Not Load The Roster.
              <button type="button" className="members-export" onClick={triggerRetry}>
                Try Again
              </button>
            </div>
          )}

          {summaryLoaded && !summary.capabilities.can_export && (
            <div className="members-error" role="alert">
              Roster Export Requires Club Staff Access.
            </div>
          )}

          <div className="members-roster-footer">
            <RosterExportCase
              loadedCount={members.length}
              matchingTotal={filteredTotal}
              isLoadingMore={isLoadingMore}
              canExport={summary.capabilities.can_export}
              selectedCount={selected.size}
              loadedSelected={loadedSelected}
              onToggleLoaded={() =>
                setSelected(loadedSelected ? new Set() : selectLoadedRoster(loadedMemberIds))
              }
              onExport={() => void handleExport()}
              onExportAll={() => void handleExport('all')}
              onCancelExport={cancelExport}
              exportDisabled={
                loading || isRefreshing || isExporting || searchIsSettling || loadError
              }
              isExporting={isExporting}
              exportingAll={exportingAll}
              definitions={
                <>
                  <p>Downlines: Players In The Recursive Downline, Excluding This Player.</p>
                  <p>
                    Player Wallet: Current Club Member Chip Balance. Agent Wallet: Current Active
                    Agent Chip Balance. Wallets Are An Optional Column And Never Replace Fees.
                  </p>
                  <p>
                    Fees Generated (Indiv. Fees): Cash Game Rake Attributed To This Player Plus
                    Their Tournament Entry Fees. Downline Fees: Fees Generated By The Recursive
                    Downline Only, Excluding This Player.
                  </p>
                  <p>
                    Fees Are Read From The Club Fee Ledgers That Pay Agents And Rakeback. They Count
                    From The Week Of October 12, 2026 (Monday Midnight Pacific) And Keep
                    Accumulating From Then On, With No Weekly Reset. Wallets And Fees Are In Club
                    Chips.
                  </p>
                  <p>
                    Recent Activity Uses Login Time When Available, Otherwise Presence Or Club
                    Activity Time. Online Includes Players At A Live Table Or With Fresh Presence.
                  </p>
                  <p>
                    Select Loaded Selects Only Players Already Loaded. Export Without A Selection
                    Reads All Authorized Matches Across Every Page. A Selection Is Further Limited
                    By The Current Filter And Search. Export All Matching Ignores The Selection And
                    Reads Every Authorized Match Across Every Page.
                  </p>
                </>
              }
              receipt={
                exportOperation &&
                exportOperation.owner === exportScopeRef.current &&
                summary.capabilities.can_export && (
                  <p
                    role="status"
                    aria-label="Export Operation"
                    aria-live="polite"
                    data-operation-state={exportOperation.state}
                  >
                    {exportOperation.state === 'preparing'
                      ? exportOperation.selectedCount
                        ? 'Preparing Export.'
                        : `Preparing Export Of All ${exportOperation.matchingTotal.toLocaleString()} Matching Players.`
                      : exportOperation.state === 'success'
                        ? `${exportOperation.rowCount?.toLocaleString()} Players Exported. CSV Prepared. Download Requested.`
                        : exportOperation.state === 'empty'
                          ? 'No Matching Players. No CSV Download Started.'
                          : exportOperation.state === 'cancelled'
                            ? 'Export Cancelled. No CSV Download Started.'
                            : `Export Failed. ${titleCase(exportOperation.message ?? 'Could Not Export The Roster')}`}{' '}
                    {exportOperation.selectedCount
                      ? `${exportOperation.selectedCount.toLocaleString()} Selected Loaded Players.`
                      : exportOperation.mode === 'all'
                        ? 'Export All Matching: Every Matching Player Across Every Page, Ignoring Any Selection.'
                        : 'All Matching Players Across Every Page.'}{' '}
                    Filter: {FILTER_LABEL[exportOperation.filter]}. Sort:{' '}
                    {exportOperation.searchApplied
                      ? 'Player Name Matches'
                      : SORT_LABEL[exportOperation.sort]}
                    . Search: {exportOperation.searchApplied ? 'Applied' : 'None'}.
                    {exportOperation.auditId ? ` Audit Reference: ${exportOperation.auditId}.` : ''}
                  </p>
                )
              }
            />
          </div>

          {summary.capabilities.can_export && (
            <section
              className="arena-case roster-records roster-records--selection"
              aria-label="Loaded Players For Selection"
            >
              <h2 className="arena-section-title">
                Loaded Players
                <small>Optional Row Selection</small>
              </h2>
              {loading && members.length === 0 ? (
                <PageSkeleton variant="list" />
              ) : loadError && members.length === 0 ? null : members.length === 0 ? (
                <p className="roster-records__note" role="status">
                  No Players Match This Filter.
                </p>
              ) : (
                <>
                  <ul className="roster-records__picklist" aria-label="Selectable Players">
                    {members.map((member) => (
                      <li key={member.user_id} className="arena-ledger-row">
                        <label className="roster-records__pickrow">
                          <input
                            type="checkbox"
                            checked={selected.has(member.user_id)}
                            onChange={() => toggleSelected(member.user_id)}
                          />
                          <span className="roster-records__pickname">{member.alias}</span>
                          <span className="roster-records__pickrole">{roleLabel(member.role)}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  {hasMore && (
                    <div className="arena-switch roster-records__actions">
                      <button
                        type="button"
                        disabled={isLoadingMore || loading || isRefreshing || searchIsSettling}
                        onClick={() => void loadMore()}
                      >
                        {isLoadingMore ? 'Loading More Players...' : 'Load More Players'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
