import { usePlayerPreference } from '../../hooks/usePlayerPreference';
import { titleCase } from '../../utils/titleCase';
import { getTournamentEntryCapacity } from '../../utils/tournamentPresentation';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB DASHBOARD - Comprehensive Club Analytics
 * ═══════════════════════════════════════════════════════════════════════════════
 * Data sources (all club-membership gated, see 20260819b/c/d migrations):
 *   ca_club_dashboard_stats  - metric cards + 14-day sparkline series
 *   ca_club_top_players      - leaderboard, real profit from stack deltas
 *   ca_club_members          - full searchable roster for the Players tab;
 *                              money and hands only on rows the viewer may see
 *   ca_club_activity         - activity feed synthesized from real events
 *
 * Profit note: figures come from post-hand stack deltas with session/rebuy
 * gating, so a player's number is only counted over hands it could be proven
 * on. hands_attributed is surfaced in the UI rather than hidden.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  useLayoutEffect,
  Suspense,
} from 'react';
import { isClubStaff, type ClubRole } from '../../types/clubRoles';
import { useParams, Link, useSearchParams } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { masterBus } from '../../core/MasterBus';
import { useAuthUser } from '../../hooks/useAuthUser';
import { useMasterBusChannel } from '../../hooks/useMasterBusChannel';
import { getLocalStorage, setLocalStorage } from '../../lib/storage';
import ClubStatsCards, { DashboardStats } from '../../components/club/ClubStatsCards';
import ClubActivityFeed from '../../components/club/ClubActivityFeed';
import ClubDashboardAvatar from '../../components/club/ClubDashboardAvatar';
import PageSkeleton from '../../components/common/PageSkeleton';
import ArenaWorkspaceHeader from '../../components/lobby/ArenaWorkspaceHeader';
import PageBar from '../../components/help/PageBar';
import { ArenaReadings, ArenaState } from '../../components/ops/ArenaOps';
import { useToast } from '../../components/common/Toast';
import ClubMemberManagement from '../../components/admin/ClubMemberManagement';
import { useVisibilityRefresh } from '../../hooks/useVisibilityRefresh';
import { useCoalescedRefresh } from '../../hooks/useCoalescedRefresh';
import { isUUID, resolveClubUUID } from '../../utils/clubIdResolver';
import {
  sinceForRange,
  rangeLabel as rangeLabelFor,
  rankPlayers,
  formatChips,
  formatInt,
  formatSigned,
  leaderboardToCsv,
  formatAgo,
  isAuthzError,
  sortClubTables,
  tableStatusLabel,
  type RangeId,
  type SortId,
} from '../../utils/clubDashboard';
import { getClubLevel } from '../../utils/clubLevels';
import ClubChat from '../../components/club/ClubChat';
import styles from './ClubDashboard.module.css';
import { reportError } from '../../utils/errorReporter';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { playerDisplayName } from '../../utils/playerDisplayName';
import { downloadCsv } from '../../utils/downloadCsv';

interface ClubInfo {
  id: string;
  name: string;
  avatarUrl?: string;
  memberCount: number;
  tableCount: number;
  createdAt: string;
  levelInfo?: any;
}

interface TopPlayer {
  userId: string;
  displayName: string;
  avatarUrl?: string;
  isHorse: boolean;
  totalProfit: number;
  totalWon: number;
  handsPlayed: number;
  /** Hands the profit figure could actually be proven on - see migration 20260819c. */
  handsAttributed: number;
  handsWon: number;
  biggestPotWon: number;
  winRate: number;
  rank: number;
}

interface ClubMemberRow {
  userId: string;
  displayName: string;
  avatarUrl?: string;
  isHorse: boolean;
  isOnline: boolean;
  role: string;
  status: string;
  joinedAt: string | null;
  /* Balance, hands, Win/Loss and last active arrive NULL for a row the viewer
     has no financial access to (ca_club_members, 2026-10-19): staff see every
     row, an agent sees their own downline, a player sees identity only. NULL is
     "not yours to see", never zero. */
  lastActive: string | null;
  chipBalance: number | null;
  handsPlayed: number | null;
  profit: number | null;
}

interface ClubTable {
  id: string;
  name: string;
  gameType?: string;
  gameVariant?: string;
  stakes?: string;
  smallBlind: number;
  bigBlind: number;
  status: string;
  currentPlayers: number;
  maxPlayers: number;
  createdAt: string;
}

/**
 * What ca_club_tables says about the whole floor, as opposed to the rows it
 * returned. `liveCount` is every live table the club has; `live` is capped at
 * TABLES_LIVE_CAP and `liveTruncated` says when the cap bit.
 */
interface TablesMeta {
  liveCount: number;
  liveTruncated: boolean;
  totalCount: number;
  seatedPeople: number;
  seatRows: number;
}

/** Finance roles, mirroring ca_can_view_club_finances. */
const FINANCE_ROLES: ReadonlySet<string> = new Set(['owner', 'co_owner', 'admin', 'super_agent']);

export function canViewClubFinance(role: string | null | undefined): boolean {
  return !!role && FINANCE_ROLES.has(role);
}

/**
 * The most live tables one dashboard load will list. The server caps at the
 * same number; a club above it still sees the true count in the header.
 */
export const TABLES_LIVE_CAP = 500;

// Recharts is ~390KB; keep it out of the dashboard's initial chunk and pull it
// in only when a tab that actually plots something is opened.
const ClubActivityChart = lazyWithRetry(() => import('../../components/club/ClubActivityChart'));

type TabId = 'overview' | 'activity' | 'players' | 'tables' | 'revenue' | 'tournaments';

const VALID_TABS: TabId[] = ['overview', 'activity', 'players', 'tables', 'revenue', 'tournaments'];

interface RevenueData {
  /**
   * PHASE 6 (2026-09-04): `hands`, `rake`, `bbj` and `pot_total` come from
   * ca_club_rake_daily, the per-day rollup of rake_records, so they are the
   * club's money ledger and agree with the Financials page to the cent.
   * `hands` is RAKED hands - the denominator that belongs under "rake per
   * hand" and "average pot" - and `hands_dealt` is every hand the engine
   * finished, tournament hands included. The old shape read club_hand_daily,
   * whose pot_total adds tournament chips to cash pots: 118,254,757 against
   * 5,239,484 of real cash on 2026-09-03, so "Average Pot" was wrong by
   * twenty times.
   */
  totals: {
    hands: number;
    hands_dealt?: number;
    rake: number;
    bbj: number;
    pot_total: number;
    tournament_fees?: number;
    avg_pot: number;
    rake_per_hand: number;
  };
  /**
   * INSURANCE P&L 2026-08-27 (Dan): settled all-in insurance contracts at
   * this club's tables. `bank` says where the money actually settles -
   * 'union' for affiliated clubs, 'club' for standalone - so the label can
   * be honest about whose profit it is.
   */
  insurance?: {
    contracts: number;
    premiums: number;
    payouts: number;
    net: number;
    bank: 'union' | 'club';
  };
  daily: Array<{
    d: string;
    hands: number;
    hands_dealt?: number;
    rake: number;
    bbj: number;
    pot_total: number;
    tournament_fees?: number;
    ins_net?: number;
  }>;
  by_table: Array<{
    table_id: string;
    name: string;
    status: string;
    stakes: string;
    /** RAKED hands at this table, the same basis as the rake beside it. */
    hands: number;
    rake?: number;
    players: number;
  }>;
}

interface TournamentData {
  live: Array<{
    format_contract?: unknown;
    id: string;
    name: string;
    status: string;
    variant: string;
    buy_in: number;
    prize_pool: number;
    players: number;
    max_players: number | null;
    tournament_type?: string | null;
    satellite_target_id?: string | null;
    start_time: string;
  }>;
  recent: Array<{
    id: string;
    name: string;
    status: string;
    variant: string;
    buy_in: number;
    prize_pool: number;
    players: number;
    ended_at: string;
  }>;
  summary: {
    live_count: number;
    window_days: number;
    completed_in_window: number;
    prize_pool_in_window: number;
  };
}
const MEMBER_PAGE_SIZE = 25;
const LEADERBOARD_VISIBLE = 10;

/*
 * THE DASHBOARD RE-READS ON A FLOOR, NOT ON EVERY EVENT (2026-11-29).
 *
 * Every club_members row (each buy-in and cash-out writes chip_balance, and a
 * club runs ~1000 horses) called the full five-read load straight away, a
 * read that arrived mid-load queued another behind it, and so a busy club
 * re-read itself back to back for as long as the page was open - visible or
 * hidden. The bus listeners had a 2 s debounce that restarted on every
 * event, and HAND_COMPLETED fires at least that often, so it never fired at
 * all. Both now ask one coalescer: at most one read per 30 s (ClubHomePage's
 * floor for the same feed), the first signal after a quiet spell at once,
 * nothing while the tab is hidden, one read on return if anything was missed.
 */
const CLUB_DASHBOARD_REFRESH_FLOOR_MS = 30_000;
type MemberSortId = 'hands' | 'profit' | 'name' | 'joined' | 'last_active';

export default function ClubDashboard() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { clubId: routeClubId } = useParams<{ clubId?: string }>();
  const clubId = routeClubId || searchParams.get('club') || undefined;
  const { user } = useAuthUser();
  const toast = useToast();
  // A tab return asks the coalescer (declared below) for a quiet read; this
  // listener is registered first so a return costs one read, not two.
  const requestQuietRefreshRef = useRef<() => void>(() => {});
  useVisibilityRefresh(() => requestQuietRefreshRef.current());

  const [club, setClub] = useState<ClubInfo | null>(null);
  const [topPlayers, setTopPlayers] = useState<TopPlayer[]>([]);
  const [liveTables, setLiveTables] = useState<ClubTable[]>([]);
  const [recentTables, setRecentTables] = useState<ClubTable[]>([]);
  const [tablesMeta, setTablesMeta] = useState<TablesMeta | null>(null);
  // A read that failed is not a read that is still loading. Without these,
  // a failed ca_club_dashboard_stats left the metric cards as a skeleton for
  // ever and a failed ca_club_tables left the tab saying "Loading Tables...".
  const [statsFailed, setStatsFailed] = useState(false);
  const [tablesFailed, setTablesFailed] = useState(false);
  const [dashStats, setDashStats] = useState<DashboardStats | null>(null);
  const [attribution, setAttribution] = useState<{ played: number; attributed: number } | null>(
    null
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [notAMember, setNotAMember] = useState(false);
  // Background refreshes are deliberately silent, so without this the page
  // gives no signal at all about how current its numbers are.
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);

  const [activeTab, setActiveTab] = useState<TabId>(() => {
    const urlTab = new URLSearchParams(window.location.search).get('tab');
    if (urlTab && VALID_TABS.includes(urlTab as TabId)) return urlTab as TabId;
    return getLocalStorage('ca_dashboard_tab', 'overview');
  });
  const [dateRange, setDateRange] = usePlayerPreference<RangeId>(
    'club/ClubDashboard:dateRange',
    () => getLocalStorage('ca_dashboard_range', 'week')
  );
  const [sortBy, setSortBy] = usePlayerPreference<SortId>('club/ClubDashboard:sortBy', () =>
    getLocalStorage('ca_dashboard_sort', 'profit')
  );
  const [visiblePlayers, setVisiblePlayers] = useState<Set<string>>(new Set());
  // null until the membership read answers. 'player' was the placeholder
  // before, which is also a real role, so "not known yet" and "a plain
  // member" were the same value.
  const [userRole, setUserRole] = useState<ClubRole | null>(null);

  // Members tab
  const [members, setMembers] = useState<ClubMemberRow[]>([]);
  const [memberTotal, setMemberTotal] = useState(0);
  const [memberPage, setMemberPage] = useState(0);
  const [memberSearch, setMemberSearch] = usePlayerPreference(
    'club/ClubDashboard:memberSearch',
    ''
  );
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState(false);
  const membersReadyRef = useRef(false);
  const [memberSort, setMemberSort] = usePlayerPreference<MemberSortId>(
    'club/ClubDashboard:memberSort',
    () => getLocalStorage('ca_dashboard_member_sort', 'hands')
  );
  const [memberRole, setMemberRole] = usePlayerPreference<string>(
    'club/ClubDashboard:memberRole',
    ''
  );
  const memberRequestIdRef = useRef(0);
  // Drives the "Updated Xs ago" label without re-fetching anything.
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') setNowTick(Date.now());
    }, 15_000);
    return () => clearInterval(id);
  }, []);

  const scopeKey = `${clubId ?? ''}:${user?.id ?? ''}`;
  const scopeRef = useRef({ key: scopeKey });
  if (scopeRef.current.key !== scopeKey) scopeRef.current = { key: scopeKey };
  const mountedRef = useRef(false);
  const latestDashboardLoadRef = useRef<(silent?: boolean) => Promise<void>>(async () => {});
  const loadingRef = useRef(false);
  // Monotonic request id: a slower earlier response must never overwrite the
  // state produced by a newer one (e.g. rapid Time Range switching).
  const requestIdRef = useRef(0);
  // Set when a load is requested while one is already running, so the newest
  // filter selection is never silently dropped by the in-flight guard.
  const rerunRef = useRef(false);
  const staggerTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    setLocalStorage('ca_dashboard_tab', activeTab);
  }, [activeTab]);
  useEffect(() => {
    setLocalStorage('ca_dashboard_range', dateRange);
  }, [dateRange]);
  useEffect(() => {
    setLocalStorage('ca_dashboard_sort', sortBy);
  }, [sortBy]);
  useEffect(() => {
    setLocalStorage('ca_dashboard_member_sort', memberSort);
  }, [memberSort]);

  // Deep-linking: ?tab=activity switches tabs.
  useEffect(() => {
    const urlTab = searchParams.get('tab');
    if (urlTab && VALID_TABS.includes(urlTab as TabId) && urlTab !== activeTab) {
      setActiveTab(urlTab as TabId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const switchTab = useCallback(
    (tab: TabId) => {
      setActiveTab(tab);
      const next = new URLSearchParams(searchParams);
      next.set('tab', tab);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams]
  );

  // sortBy is a server argument now: ca_club_top_players orders by the chosen
  // key BEFORE its limit, so changing the sort must re-read. Re-sorting the
  // 100 most profitable players in the browser was showing, under "Hands",
  // ten players none of whom were in the club's true top ten by hands.
  useEffect(() => {
    if (clubId) {
      loadDashboardData();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId, user?.id, dateRange, sortBy]);

  // Leaderboard stagger animation.
  //
  // Keyed on a CONTENT signature rather than array identity: every refresh
  // builds a fresh array, so an identity dep re-ran this on each one and the
  // rows permanently re-faded from nothing.
  //
  // Visibility is tracked by userId, not list index. The rendered list is
  // sorted and optionally horse-filtered, so an index into the raw array does
  // not identify the same row - the activity feed had exactly this bug, where
  // filtering left rows stuck at opacity 0. Only the rows actually rendered
  // are staggered, so a 100-row payload no longer schedules 100 timers.
  const topPlayersRef = useRef(topPlayers);
  useEffect(() => {
    topPlayersRef.current = topPlayers;
  }, [topPlayers]);
  const topPlayersSignature = topPlayers.map((p) => p.userId).join('|');
  useEffect(() => {
    setVisiblePlayers(new Set());
    staggerTimersRef.current.forEach((t) => clearTimeout(t));
    staggerTimersRef.current = topPlayersRef.current
      .slice(0, LEADERBOARD_VISIBLE)
      .map((p, i) =>
        setTimeout(() => setVisiblePlayers((prev) => new Set(prev).add(p.userId)), i * 60)
      );
    return () => {
      staggerTimersRef.current.forEach((t) => clearTimeout(t));
      staggerTimersRef.current = [];
    };
  }, [topPlayersSignature]);

  // ── Club UUID resolution ───────────────────────────────────────────────────
  const [resolvedClubId, setResolvedClubId] = useState<string | null>(null);

  useEffect(() => {
    if (!clubId) {
      setResolvedClubId(null);
      return;
    }
    let cancelled = false;
    resolveClubUUID(clubId)
      .then((uuid) => {
        if (cancelled) return;
        // resolveClubUUID falls back to returning its input when it cannot
        // resolve. Passing a non-uuid into a uuid RPC parameter throws 22P02,
        // so only accept a real uuid.
        setResolvedClubId(isUUID(uuid) ? uuid : null);
      })
      .catch((e) => console.warn('[ClubDashboard] Failed to resolve clubId:', e));
    return () => {
      cancelled = true;
    };
  }, [clubId, user?.id]);

  /* No `tables` channel: tables left the realtime publication in
     20260919141903, so that join answered SUBSCRIBED and delivered nothing.
     Live table counts arrive with the floored re-read below. */
  useMasterBusChannel({
    channelName: `club-dashboard-members-${clubId}`,
    table: 'club_members',
    filter: resolvedClubId ? `club_id=eq.${resolvedClubId}` : null,
    event: '*',
    onPayload: () => requestQuietRefreshRef.current(),
    enabled: !!resolvedClubId,
  });

  // hand_history realtime stays DISABLED (Phase 2 egress cut). The dashboard
  // refreshes on tab focus and on club-scoped bus events below instead.

  // ── Bus listeners: every event asks the one coalescer above ──
  useEffect(() => {
    const reload = (payload?: any) => {
      if (payload?.clubId && payload.clubId !== clubId && payload.clubId !== resolvedClubId) return;
      requestQuietRefreshRef.current();
    };

    const EVENTS = [
      'CLUB_UPDATED',
      'CLUB_JOINED',
      'CLUB_LEFT',
      'BALANCE_UPDATED',
      'TABLE_SEATED',
      'TABLE_LEFT',
      'TABLE_CREATED',
      'CHIPS_ADDED',
      // CHIPS_WITHDRAWN removed 2026-09-04: no partial cash-out at a cash table.
      'ANNOUNCEMENT_CHANGED',
      'HAND_COMPLETED',
      // COLLUSION_DETECTED removed 2026-08-28: nothing emits it client-side.
      'AGENT_UPDATED',
      'MEMBER_ROLE_CHANGED',
    ] as const;
    // masterBus hands a handler the whole event; its payload names the club.
    const unsubs = EVENTS.map((evt) =>
      masterBus.subscribe(evt, (event: any) => reload(event?.payload ?? event))
    );

    return () => {
      unsubs.forEach((unsub) => unsub());
    };
  }, [clubId, resolvedClubId]);

  /**
   * @param silent Background refresh (realtime/bus/tab-focus) rather than a
   *   user arriving. Skips the loading skeleton so the page never flips back
   *   into a skeleton mid-session.
   */
  const loadDashboardData = async (silent = false) => {
    if (!clubId || !mountedRef.current || scopeKey !== scopeRef.current.key) return;
    if (loadingRef.current) {
      // Do NOT drop this request. A Time Range change while a load is in
      // flight used to be swallowed here, leaving the filter highlighted but
      // the data showing the previous range.
      rerunRef.current = true;
      return;
    }
    loadingRef.current = true;
    const reqId = ++requestIdRef.current;
    const scope = scopeRef.current;
    const isCurrent = () =>
      mountedRef.current && scope === scopeRef.current && reqId === requestIdRef.current;
    setLoadError(false);
    if (!silent) setLoading(true);
    try {
      const uuid = isUUID(clubId) ? clubId : await resolveClubUUID(clubId);
      if (!isUUID(uuid)) {
        // Unknown club code - render the not-found state rather than throwing
        // an opaque 22P02 from the uuid-typed RPCs.
        if (isCurrent()) {
          setClub(null);
          setLoading(false);
        }
        return;
      }

      if (!isCurrent()) return;
      const since = sinceForRange(dateRange);
      // Clear a stale "Members Only" verdict carried over from a previously
      // viewed club before this club's own authorization result comes back.
      setNotAMember(false);

      // Tables come from ca_club_tables, which applies the union scope
      // (P2-1: union games carry the union container as club_id) server-side
      // and returns every LIVE table. The raw select this replaced fetched
      // the 50 newest tables by created_at, whatever their status, and the
      // "N Live, M Seated" header was computed over those 50: on 2026-09-03
      // none of the club's 226 live tables were among them.
      const [clubResult, statsResult, playersResult, roleResult, tablesResult] = await Promise.all([
        supabase
          .from('clubs')
          .select(
            'id, name, avatar_url, owner_id, created_at, level, member_count, hierarchy_units_rounded_up, player_threshold_current, player_threshold_next, hierarchy_threshold_current, hierarchy_threshold_next'
          )
          .eq('id', uuid)
          .maybeSingle(),
        supabase.rpc('ca_club_dashboard_stats', { p_club_id: uuid }),
        supabase.rpc('ca_club_top_players', {
          p_club_id: uuid,
          p_since: since,
          p_limit: 100,
          p_sort: sortBy,
        }),
        user
          ? supabase
              .from('club_members')
              .select('role')
              .eq('club_id', uuid)
              .eq('user_id', user.id)
              .maybeSingle()
          : Promise.resolve({ data: null, error: null } as any),
        supabase.rpc('ca_club_tables', { p_club_id: uuid, p_limit: TABLES_LIVE_CAP }),
      ]);

      // A stale response must never clobber newer state.
      if (!isCurrent()) return;

      // Membership is enforced server-side; surface it as its own state.
      const authzErr = [statsResult.error, playersResult.error].find(isAuthzError);
      if (authzErr) {
        setNotAMember(true);
        setLoading(false);
        return;
      }
      setNotAMember(false);

      if (statsResult.error) reportError(statsResult.error, 'ClubDashboard.stats_rpc_error');
      setStatsFailed(!!statsResult.error);
      setTablesFailed(!!tablesResult.error);
      if (playersResult.error)
        reportError(playersResult.error, 'ClubDashboard.top_players_rpc_error');
      // These two were previously swallowed: a failed clubs read rendered the
      // "Club Not Found" screen for a club that exists, and a failed tables
      // read rendered an empty Tables tab, both indistinguishable from real
      // emptiness.
      if (clubResult.error) reportError(clubResult.error, 'ClubDashboard.club_read_error');
      if (tablesResult.error) reportError(tablesResult.error, 'ClubDashboard.tables_read_error');
      if (roleResult?.error) reportError(roleResult.error, 'ClubDashboard.role_read_error');
      if (clubResult.error && !club) {
        setLoadError(true);
        return;
      }

      const raw: any = statsResult.data;
      const stats: DashboardStats | null = raw
        ? {
            totalMembers: raw.total_members || 0,
            onlineNow: raw.online_now || 0,
            activeTables: raw.active_tables || 0,
            totalTables: raw.total_tables || 0,
            handsToday: raw.hands_today || 0,
            rakeToday: Number(raw.rake_today) || 0,
            weeklyGrowth: raw.new_this_week || 0,
            handsWeek: Number(raw.hands_week) || 0,
            rakeWeek: Number(raw.rake_week) || 0,
            seatedNow: raw.seated_now || 0,
            dailySeries: Array.isArray(raw.daily_series)
              ? raw.daily_series.map((d: any) => ({
                  d: String(d.d),
                  hands: Number(d.hands) || 0,
                  rake: Number(d.rake) || 0,
                }))
              : [],
          }
        : null;
      if (stats) {
        setDashStats(stats);
      } else if (!silent) {
        setDashStats(null);
      }

      // The club's owner_id outranks the membership row, as it does in
      // fn_club_bank_role and ca_can_view_club_finances: an owner need not
      // hold a club_members row at all.
      const clubRow: any = clubResult.data;
      if (clubRow?.owner_id && user?.id && clubRow.owner_id === user.id) {
        setUserRole('owner');
      } else if (roleResult.data) {
        setUserRole((roleResult.data.role as ClubRole) || 'player');
      } else if (!roleResult?.error) {
        setUserRole('player');
      }

      const toTable = (t: any): ClubTable => ({
        id: t.id,
        name: t.name || 'Unnamed Table',
        gameType: t.game_type,
        gameVariant: t.game_variant,
        stakes: t.stakes,
        smallBlind: Number(t.small_blind) || 0,
        bigBlind: Number(t.big_blind) || 0,
        status: t.status || 'unknown',
        // Counted from table_seats by the server; tables.current_players
        // disagreed with the seat rows on 28 of 319 live tables.
        currentPlayers: Number(t.current_players) || 0,
        maxPlayers: t.max_players || 9,
        createdAt: t.created_at,
      });
      const tablesPayload: any = tablesResult.data;
      let nextMeta: TablesMeta | null = null;
      if (tablesPayload) {
        setLiveTables((tablesPayload.live || []).map(toTable));
        setRecentTables((tablesPayload.recent || []).map(toTable));
        nextMeta = {
          liveCount: Number(tablesPayload.live_count) || 0,
          liveTruncated: !!tablesPayload.live_truncated,
          totalCount: Number(tablesPayload.total_count) || 0,
          seatedPeople: Number(tablesPayload.seated_people) || 0,
          seatRows: Number(tablesPayload.seat_rows) || 0,
        };
        setTablesMeta(nextMeta);
      }

      const clubData: any = clubResult.data;
      if (clubData) {
        setClub({
          id: clubData.id,
          name: clubData.name,
          avatarUrl: clubData.avatar_url,
          memberCount: stats?.totalMembers ?? clubData.member_count ?? 0,
          tableCount: stats?.activeTables ?? nextMeta?.liveCount ?? 0,
          createdAt: clubData.created_at,
          levelInfo: getClubLevel({
            level: clubData.level || 1,
            playerCount: clubData.member_count || 0,
            hierarchyUnits: clubData.hierarchy_units_rounded_up || 0,
            playerThresholdCurrent: clubData.player_threshold_current || 0,
            playerThresholdNext: clubData.player_threshold_next || 0,
            hierarchyThresholdCurrent: clubData.hierarchy_threshold_current || 0,
            hierarchyThresholdNext: clubData.hierarchy_threshold_next || 0,
          }),
        });
      }

      if (!playersResult.error) {
        const players: TopPlayer[] = (playersResult.data || []).map((p: any) => ({
          userId: p.user_id,
          displayName: p.display_name || 'Player',
          avatarUrl: p.avatar_url,
          isHorse: !!p.is_horse,
          totalProfit: Number(p.profit) || 0,
          totalWon: Number(p.total_won) || 0,
          handsPlayed: Number(p.hands_played) || 0,
          handsAttributed: Number(p.hands_attributed) || 0,
          handsWon: Number(p.hands_won) || 0,
          biggestPotWon: Number(p.biggest_pot_won) || 0,
          winRate: Number(p.win_rate) || 0,
          rank: 0,
        }));
        setTopPlayers(players);
      } else if (!silent) {
        setTopPlayers([]);
      }
      setLastUpdated(Date.now());
    } catch (error: any) {
      if (!isCurrent()) return;
      if (isAuthzError(error)) {
        setNotAMember(true);
      } else {
        reportError(error, 'ClubDashboard.Failed_to_load_dashboard');
        setLoadError(true);
        // A background read that fails keeps the figures on screen and says
        // so on the freshness line; only a read someone asked for toasts.
        if (!silent) toast.error('Failed to load dashboard data');
      }
    } finally {
      if (isCurrent()) {
        loadingRef.current = false;
        setLoading(false);
        if (rerunRef.current) {
          rerunRef.current = false;
          // Pick up the newest filter selection that arrived mid-flight.
          void latestDashboardLoadRef.current(true);
        }
      }
    }
  };

  latestDashboardLoadRef.current = loadDashboardData;

  const { request: requestQuietRefresh } = useCoalescedRefresh(
    () => void latestDashboardLoadRef.current(true),
    { minIntervalMs: CLUB_DASHBOARD_REFRESH_FLOOR_MS }
  );
  useEffect(() => {
    requestQuietRefreshRef.current = requestQuietRefresh;
  }, [requestQuietRefresh]);

  // ── Members tab data ───────────────────────────────────────────────────────
  const loadMembers = useCallback(
    async (page: number, search: string, sort: MemberSortId, role: string) => {
      if (!resolvedClubId) return;
      // Out-of-order guard: typing in the search box fires overlapping
      // requests, and without this a slower earlier response could land last
      // and show results for a query the user has already moved past.
      const reqId = ++memberRequestIdRef.current;
      const scope = scopeRef.current;
      const isCurrent = () =>
        mountedRef.current && scope === scopeRef.current && reqId === memberRequestIdRef.current;
      setMembersLoading(true);
      setMembersError(false);
      try {
        const { data, error } = await supabase.rpc('ca_club_members', {
          p_club_id: resolvedClubId,
          p_search: search || null,
          p_since: sinceForRange(dateRange),
          p_limit: MEMBER_PAGE_SIZE,
          p_offset: page * MEMBER_PAGE_SIZE,
          p_sort: sort,
          p_role: role || null,
        });
        if (error) throw error;
        if (!isCurrent()) return;
        const rows: ClubMemberRow[] = (data || []).map((m: any) => ({
          userId: m.user_id,
          displayName: m.display_name || 'Player',
          avatarUrl: m.avatar_url,
          isHorse: !!m.is_horse,
          isOnline: !!m.is_online,
          role: m.role || 'member',
          status: m.status || 'active',
          joinedAt: m.joined_at,
          lastActive: m.last_active,
          chipBalance: m.chip_balance == null ? null : Number(m.chip_balance) || 0,
          handsPlayed: m.hands_played == null ? null : Number(m.hands_played) || 0,
          profit: m.profit == null ? null : Number(m.profit) || 0,
        }));
        setMembers(rows);
        setMemberTotal(Number((data || [])[0]?.total_count) || 0);
        membersReadyRef.current = true;
        setMembersReady(true);
        setMembersError(false);
      } catch (err: any) {
        if (!isCurrent()) return;
        if (!isAuthzError(err)) reportError(err, 'ClubDashboard.members_rpc_error');
        setMembersError(true);
        if (!membersReadyRef.current) {
          setMembers([]);
          setMemberTotal(0);
        }
      } finally {
        if (isCurrent()) setMembersLoading(false);
      }
    },
    [resolvedClubId, dateRange]
  );

  // Debounced member search / paging, only while the Players tab is open.
  useEffect(() => {
    if (activeTab !== 'players' || !resolvedClubId) return;
    const t = setTimeout(() => loadMembers(memberPage, memberSearch, memberSort, memberRole), 250);
    return () => clearTimeout(t);
  }, [activeTab, resolvedClubId, memberPage, memberSearch, memberSort, memberRole, loadMembers]);

  // A new search / filter / range must restart at page 1. Guarded so it does
  // not queue a redundant fetch when already on the first page.
  useEffect(() => {
    setMemberPage((p) => (p === 0 ? p : 0));
  }, [memberSearch, memberSort, memberRole, dateRange]);

  // ── Derived leaderboard (filter + sort applied client-side on <=100 rows) ──
  const rankedPlayers = useMemo(() => rankPlayers(topPlayers, sortBy), [topPlayers, sortBy]);

  // Tables tab: the server returns live tables fullest-first; sortClubTables
  // keeps that order stable across a background refresh that may reorder
  // ties. The header reads the floor-wide figures from tablesMeta, never a
  // count over the rows on screen.
  const sortedLiveTables = useMemo(() => sortClubTables(liveTables), [liveTables]);
  const liveTableCount = tablesMeta?.liveCount ?? 0;
  const seatedAcrossTables = tablesMeta?.seatedPeople ?? 0;

  // Finance gate for the Revenue tab. Mirrors ca_can_view_club_finances,
  // which ca_club_revenue enforces server-side since 2026-09-04; this only
  // keeps a tab off the screen that would refuse when opened.
  const canSeeRevenue = canViewClubFinance(userRole);
  useEffect(() => {
    if (activeTab === 'revenue' && userRole !== null && !canSeeRevenue) {
      // The role is known and it is not a finance role: leave the tab rather
      // than sit on a refusal.
      setActiveTab('overview');
    }
  }, [activeTab, canSeeRevenue, userRole]);

  // ── Revenue + tournaments: loaded only when their tab is opened ──────────
  const [revenue, setRevenue] = useState<RevenueData | null>(null);
  const [revenueLoading, setRevenueLoading] = useState(false);
  // 'restricted' is the server's 42501; 'failed' is anything else. The tab
  // used to show "No Revenue Data Available" for both, and for a real zero.
  const [revenueError, setRevenueError] = useState<'restricted' | 'failed' | null>(null);
  const [tournaments, setTournaments] = useState<TournamentData | null>(null);
  const [tournamentsLoading, setTournamentsLoading] = useState(false);
  const [tournamentsError, setTournamentsError] = useState<'restricted' | 'failed' | null>(null);

  // The day window the Revenue and Tournaments tabs read. ca_club_revenue
  // caps at 90 days, so "All" is 90 there and the heading says so.
  const windowDays = useMemo(
    () => (dateRange === 'today' ? 1 : dateRange === 'week' ? 7 : dateRange === 'month' ? 30 : 90),
    [dateRange]
  );

  useEffect(() => {
    if (activeTab !== 'revenue' || !resolvedClubId) return;
    let cancelled = false;
    setRevenueLoading(true);
    setRevenueError(null);
    supabase
      .rpc('ca_club_revenue', { p_club_id: resolvedClubId, p_days: windowDays })
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          if (isAuthzError(error)) {
            setRevenueError('restricted');
          } else {
            reportError(error, 'ClubDashboard.revenue_rpc_error');
            setRevenueError('failed');
          }
          setRevenue(null);
        } else {
          setRevenue(data as RevenueData);
        }
        setRevenueLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, resolvedClubId, windowDays]);

  useEffect(() => {
    if (activeTab !== 'tournaments' || !resolvedClubId) return;
    let cancelled = false;
    setTournamentsLoading(true);
    setTournamentsError(null);
    supabase
      .rpc('ca_club_tournaments', { p_club_id: resolvedClubId, p_limit: 25, p_days: windowDays })
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          if (isAuthzError(error)) {
            setTournamentsError('restricted');
          } else {
            reportError(error, 'ClubDashboard.tournaments_rpc_error');
            setTournamentsError('failed');
          }
          setTournaments(null);
        } else {
          setTournaments(data as TournamentData);
        }
        setTournamentsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, resolvedClubId, windowDays]);

  // True once the roster RPC has answered at least once, so the heading can
  // tell "not loaded yet" apart from a genuine zero.
  const [membersReady, setMembersReady] = useState(false);
  const memberFiltered = memberSearch.trim().length > 0 || memberRole !== '';

  useLayoutEffect(() => {
    mountedRef.current = true;
    requestIdRef.current += 1;
    memberRequestIdRef.current += 1;
    loadingRef.current = false;
    rerunRef.current = false;
    setClub(null);
    setResolvedClubId(null);
    setDashStats(null);
    setTopPlayers([]);
    setLiveTables([]);
    setRecentTables([]);
    setTablesMeta(null);
    setUserRole(null);
    setLastUpdated(null);
    setNotAMember(false);
    setLoadError(false);
    setLoading(Boolean(clubId));
    setMembers([]);
    setMemberTotal(0);
    membersReadyRef.current = false;
    setMembersReady(false);
    setMembersError(false);
    setMembersLoading(false);
    setMemberPage(0);
    setRevenue(null);
    setRevenueError(null);
    setRevenueLoading(false);
    setTournaments(null);
    setTournamentsError(null);
    setTournamentsLoading(false);
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
      memberRequestIdRef.current += 1;
    };
  }, [scopeKey]);

  useEffect(() => {
    const played = rankedPlayers.reduce((s, p) => s + p.handsPlayed, 0);
    const attributed = rankedPlayers.reduce((s, p) => s + p.handsAttributed, 0);
    setAttribution(played > 0 ? { played, attributed } : null);
  }, [rankedPlayers]);

  /* The shared helper, not a local copy of the same name: it carries the
     app's share-sheet branch, without which this downloaded nothing there. */
  const downloadClubCsv = (csv: string, suffix: string) => {
    downloadCsv(
      `${(club?.name || 'club').replace(/[^\w-]+/g, '-')}-${suffix}-${dateRange}.csv`,
      csv
    );
  };

  /** Exports the page currently on screen - labelled as such, not as the roster. */
  const exportMembersCsv = () => {
    const header = [
      'display_name',
      'role',
      'status',
      'is_online',
      'joined_at',
      'last_active',
      'chip_balance',
      'hands_played',
      'profit',
    ];
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = members.map((m) =>
      [
        esc(m.displayName),
        esc(m.role),
        esc(m.status),
        m.isOnline,
        esc(m.joinedAt ?? ''),
        esc(m.lastActive ?? ''),
        m.chipBalance ?? '',
        m.handsPlayed ?? '',
        m.profit ?? '',
      ].join(',')
    );
    downloadClubCsv([header.join(','), ...rows].join('\n'), `members-page${memberPage + 1}`);
  };

  const exportLeaderboardCsv = () =>
    downloadClubCsv(leaderboardToCsv(rankedPlayers), 'leaderboard');

  if (loading && !club) {
    return (
      <div className={styles.loading}>
        <PageSkeleton variant="dashboard" />
      </div>
    );
  }

  if (notAMember) {
    return (
      <div className={`arena-workspace ${styles.dashboard}`} data-arena-surface="club-dashboard">
        <section className={`arena-case arena-ops-case ${styles.notice}`}>
          <ArenaState
            tone="empty"
            title="Members Only"
            message="Club Analytics Are Visible To Members Of This Club."
            actions={<Link to="/clubs">Back To Clubs</Link>}
          />
        </section>
      </div>
    );
  }

  if (loadError && !loading && !club) {
    return (
      <div className={`arena-workspace ${styles.dashboard}`} data-arena-surface="club-dashboard">
        <section className={`arena-case arena-ops-case ${styles.notice}`}>
          <ArenaState
            tone="error"
            title="Failed To Load Dashboard"
            actions={
              <button type="button" onClick={() => loadDashboardData()}>
                Retry
              </button>
            }
          />
        </section>
      </div>
    );
  }

  if (!club) {
    return (
      <div className={`arena-workspace ${styles.dashboard}`} data-arena-surface="club-dashboard">
        <section className={`arena-case arena-ops-case ${styles.notice}`}>
          <ArenaState
            tone="empty"
            title="Club Not Found"
            actions={<Link to="/clubs">Back To Clubs</Link>}
          />
        </section>
      </div>
    );
  }

  const rangeLabel = rangeLabelFor(dateRange);
  const hasInsurance = !!revenue?.insurance && revenue.insurance.contracts > 0;
  const headerContext = club.levelInfo
    ? `Club Dashboard · Level ${club.levelInfo.level}`
    : 'Club Dashboard';
  const headerSubtitle =
    `${formatInt(club.memberCount)} Members • ${club.tableCount} Active ` +
    `${club.tableCount === 1 ? 'Table' : 'Tables'}` +
    (dashStats && dashStats.seatedNow > 0 ? ` • ${formatInt(dashStats.seatedNow)} Seated Now` : '');

  return (
    <div className={`arena-workspace ${styles.dashboard}`} data-arena-surface="club-dashboard">
      {/* #SmarterDesign (Dan 2026-11-27): the club's identity sits in the arena
          mast, its logo in the medallion and its level in the context line.
          The explanation stays behind the mast's "?" so the club name is the
          page's one visible heading. */}
      <ArenaWorkspaceHeader
        area="dashboard"
        title={club.name}
        context={headerContext}
        subtitle={headerSubtitle}
        helpTitle="Club Dashboard"
        emblem={
          <span className={styles.emblem}>
            <ClubDashboardAvatar src={club.avatarUrl} name={club.name} />
          </span>
        }
        summary="The Club's Live Floor And Accounts On One Page. Start A Table, Read The Books, Answer Disputes And Talk To Members From Here."
        steps={[
          {
            title: 'Quick Actions',
            body: 'New Table, Financials, Disputes, Announcements And Settings Are One Tap Away.',
            target: `.${styles.quickActions}`,
          },
          {
            title: 'Time Range',
            body: 'Choose Today, This Week, This Month Or All Time For Hosted Table Players, Players, Revenue And Tournaments. The Metric Cards Always Read Today And This Week.',
            target: `.${styles.filterBar}`,
          },
        ]}
      />

      {/* The live meters under the mast, as on every Club Operations page
          (Dan 2026-11-27). Read from what the page already holds; no new read. */}
      <PageBar
        title="Club Dashboard"
        titleAs={false}
        showHelp={false}
        metrics={[
          { label: 'Members', value: formatInt(club.memberCount) },
          {
            label: 'Online',
            value: dashStats ? formatInt(dashStats.onlineNow) : '--',
            tone: 'live',
          },
          { label: 'Live Tables', value: formatInt(club.tableCount) },
          { label: 'Seated', value: dashStats ? formatInt(dashStats.seatedNow) : '--' },
        ]}
      />

      <nav
        className={`arena-switch arena-ops-keys ${styles.quickActions}`}
        aria-label="Club Quick Actions"
      >
        <Link to={`/clubs/${clubId}/create-table`}>New Table</Link>
        <Link to={`/clubs/${clubId}/financials`}>Financials</Link>
        <Link to={`/clubs/${clubId}/disputes`}>Disputes</Link>
        <Link to={`/clubs/${clubId}/announcements`}>Announce</Link>
        <Link to={`/clubs/${clubId}/settings`}>Settings</Link>
        {/* No "Recalculate Level" button (2026-10-19): it called
            recompute_club_levels, which only the service role may run, so it
            failed for every owner. A club's level is recomputed in the
            database on every rake and membership change. */}
      </nav>

      {/* Date Range Filter */}
      <div className={styles.filterBar}>
        <span className="arena-ops-eyebrow">Time Range:</span>
        <div className="arena-switch">
          {(['today', 'week', 'month', 'all'] as const).map((range) => (
            <button
              key={range}
              aria-pressed={dateRange === range}
              onClick={() => setDateRange(range)}
            >
              {range.charAt(0).toUpperCase() + range.slice(1)}
            </button>
          ))}
        </div>
        {/* The filter does not drive the six metric cards above it; the "?"
            (Time Range step) says what it reaches, so "Today" over "Hands
            This Week" is not read as a bug (Dan 2026-10-17: no descriptions
            on the page). */}
      </div>

      {/* Tab Navigation: real tablist semantics so screen readers announce
          the selected tab and arrow keys move between them. */}
      <nav
        className={`arena-switch arena-ops-keys ${styles.tabNav}`}
        role="tablist"
        aria-label="Club Dashboard Sections"
      >
        {(
          [
            { id: 'overview', label: 'Overview' },
            { id: 'activity', label: 'Activity' },
            { id: 'players', label: 'Players' },
            { id: 'tables', label: 'Tables' },
            // Revenue is the club's money. Offered to the finance roles only;
            // the server refuses everyone else regardless.
            ...(canSeeRevenue ? ([{ id: 'revenue', label: 'Revenue' }] as const) : []),
            { id: 'tournaments', label: 'Tournaments' },
          ] as const
        ).map((tab, i, arr) => (
          <button
            key={tab.id}
            role="tab"
            id={`ca-tab-${tab.id}`}
            aria-selected={activeTab === tab.id}
            aria-controls="ca-tabpanel"
            tabIndex={activeTab === tab.id ? 0 : -1}
            onClick={() => switchTab(tab.id)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
              e.preventDefault();
              const next = arr[(i + (e.key === 'ArrowRight' ? 1 : arr.length - 1)) % arr.length];
              switchTab(next.id);
              document.getElementById(`ca-tab-${next.id}`)?.focus();
            }}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {/* Freshness. Background refreshes are silent by design, so state the
          age of the numbers and offer an explicit refresh. */}
      <div className={`arena-switch ${styles.freshness}`}>
        <span className={styles.freshnessLine} aria-live="polite">
          {loading
            ? 'Refreshing...'
            : lastUpdated
              ? titleCase(
                  `${loadError ? 'Could Not Refresh. ' : ''}Updated ${formatAgo(lastUpdated, nowTick)}`
                )
              : ''}
        </span>
        <button
          onClick={() => loadDashboardData()}
          disabled={loading}
          aria-label="Refresh Dashboard Data"
        >
          Refresh
        </button>
      </div>

      {/* Tab Content */}
      <div
        className={styles.content}
        id="ca-tabpanel"
        role="tabpanel"
        aria-labelledby={`ca-tab-${activeTab}`}
      >
        {activeTab === 'overview' && (
          <div className={styles.overviewGrid}>
            <section className={`arena-case arena-ops-case ${styles.statsSection}`}>
              <h2 className="arena-section-title">Club Metrics</h2>
              {clubId && <ClubStatsCards clubId={clubId} stats={dashStats} failed={statsFailed} />}
              {dashStats && dashStats.dailySeries.length > 0 && (
                <div className={styles.chartBlock}>
                  <h3 className={styles.subTitle}>Last 14 Days</h3>
                  <Suspense
                    fallback={
                      <ArenaState
                        tone="loading"
                        title="Loading Chart..."
                        className={styles.chartLoading}
                      />
                    }
                  >
                    {/* ca_club_dashboard_stats.daily_series carries hands
                        DEALT beside the club's cash rake. */}
                    <ClubActivityChart data={dashStats.dailySeries} handsLabel="Hosted Hands" />
                  </Suspense>
                </div>
              )}
            </section>

            <section className="arena-case arena-ops-case">
              <h2
                className="arena-section-title"
                title="Ranks Play At Tables Hosted By This Club. Shared Union Table Play Appears In Club Data And Player Records."
              >
                Hosted Table Players
              </h2>
              <div className={styles.toolbar}>
                <select
                  className="arena-ops-well"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortId)}
                  aria-label="Sort Leaderboard"
                >
                  <option value="profit">Profit</option>
                  <option value="hands">Hands</option>
                  <option value="winrate">Win Rate</option>
                  <option value="biggest">Biggest Pot</option>
                </select>
                {rankedPlayers.length > 0 && (
                  <div className="arena-switch">
                    <button onClick={exportLeaderboardCsv}>Export CSV</button>
                  </div>
                )}
              </div>

              <div className={styles.leaderboard}>
                {rankedPlayers.length === 0 ? (
                  <ArenaState
                    tone="empty"
                    title={<>No Hosted Table Hands {titleCase(rangeLabel)}</>}
                  />
                ) : (
                  rankedPlayers.slice(0, LEADERBOARD_VISIBLE).map((player) => (
                    <Link
                      key={player.userId}
                      to={`/profile/${player.userId}`}
                      className={`arena-ledger-row ${styles.playerRow} ${
                        visiblePlayers.has(player.userId) ? '' : styles.pending
                      }`}
                      title={`View ${player.displayName}'s Profile`}
                    >
                      <span className={`${styles.rank} ${player.rank <= 3 ? styles.rankTop : ''}`}>
                        {player.rank <= 3 ? player.rank : `#${player.rank}`}
                      </span>
                      <div className={styles.playerAvatar}>
                        {player.avatarUrl ? (
                          <img src={player.avatarUrl} alt="" loading="lazy" />
                        ) : (
                          <span>{player.displayName.charAt(0)}</span>
                        )}
                      </div>
                      <span className={styles.playerName}>
                        {player.displayName}
                        <span className={styles.playerLine}>
                          {formatInt(player.handsPlayed)} Hands {'•'} {player.winRate}% Won
                        </span>
                      </span>
                      <span
                        className={`${styles.profit} ${player.totalProfit >= 0 ? styles.positive : styles.negative}`}
                      >
                        {formatSigned(player.totalProfit)}
                      </span>
                    </Link>
                  ))
                )}
                {rankedPlayers.length > LEADERBOARD_VISIBLE && (
                  <div className="arena-switch">
                    <button onClick={() => switchTab('players')}>
                      See All {formatInt(rankedPlayers.length)} Ranked Players {'→'}
                    </button>
                  </div>
                )}
              </div>
              {attribution && (
                <p className="arena-ops-live">
                  Profit Measured From Post-Hand Stack Movement On{' '}
                  {formatInt(attribution.attributed)} Of {formatInt(attribution.played)}{' '}
                  Player-Hands {rangeLabel}
                  {attribution.played > 0 && (
                    <> ({Math.round((attribution.attributed / attribution.played) * 100)}%)</>
                  )}
                  . Hands Spanning A Re-Buy Or A Table Re-Join Cannot Be Attributed And Are
                  Excluded.
                </p>
              )}
            </section>

            <section className="arena-case arena-ops-case">
              <h2 className="arena-section-title">Recent Activity</h2>
              {clubId && <ClubActivityFeed plain clubId={clubId} limit={5} />}
              <div className="arena-switch">
                <button onClick={() => switchTab('activity')}>View All Activity {'→'}</button>
              </div>
            </section>
          </div>
        )}

        {activeTab === 'activity' && (
          <section className="arena-case arena-ops-case">
            <h2 className="arena-section-title">Club Activity Feed</h2>
            {clubId && <ClubActivityFeed plain clubId={clubId} limit={50} showFilter />}
          </section>
        )}

        {activeTab === 'players' && (
          <section className="arena-case arena-ops-case">
            {/* `memberTotal || club.memberCount` was wrong on two counts: a
                search matching nothing gives 0, which is falsy, so the
                heading fell back to the full roster size and read "Club
                Members (327)" directly above "No members matching"; and with
                a filter applied the total describes the filtered set, not the
                club. Say which one is being counted. */}
            <h2 className="arena-section-title">
              {memberFiltered ? 'Matching Members' : 'Club Members'} (
              {formatInt(membersReady ? memberTotal : club.memberCount)})
            </h2>
            <div className="arena-switch">
              <Link to={`/clubs/${clubId}/members`}>Manage Members {'→'}</Link>
            </div>

            <input
              className="arena-ops-well"
              value={memberSearch}
              onChange={(e) => setMemberSearch(e.target.value)}
              placeholder="Search Members By Name"
              aria-label="Search Members"
            />

            {/* Sorting and role filtering are applied SERVER-side: the list is
                paged, so ordering 25 rows in the browser would present one
                page as if it were the ranking of the whole roster. */}
            <div className={styles.toolbar}>
              <select
                className="arena-ops-well"
                value={memberSort}
                onChange={(e) => setMemberSort(e.target.value as MemberSortId)}
                aria-label="Sort Members"
              >
                <option value="hands">Most Hands</option>
                <option value="profit">Top Win/Loss</option>
                <option value="name">Name (A-Z)</option>
                <option value="joined">Recently Joined</option>
                <option value="last_active">Recently Active</option>
              </select>
              <select
                className="arena-ops-well"
                value={memberRole}
                onChange={(e) => setMemberRole(e.target.value)}
                aria-label="Filter Members By Role"
              >
                <option value="">All Roles</option>
                <option value="owner">Owner</option>
                <option value="admin">Admin</option>
                <option value="agent">Agent</option>
                <option value="player">Player</option>
                <option value="member">Member</option>
              </select>
              {members.length > 0 && (
                <div className="arena-switch">
                  <button onClick={exportMembersCsv}>Export CSV</button>
                </div>
              )}
              <span className="arena-ops-live">
                {membersLoading
                  ? 'Loading...'
                  : memberFiltered
                    ? `${formatInt(memberTotal)} Of ${formatInt(club.memberCount)} Match`
                    : `${formatInt(memberTotal)} Members`}
              </span>
            </div>

            <div className={styles.playersList}>
              {membersLoading && members.length === 0 ? (
                <ArenaState tone="loading" title="Loading Members..." />
              ) : membersError && members.length === 0 ? (
                <ArenaState
                  tone="error"
                  title="Could Not Load Club Members"
                  actions={
                    <button
                      type="button"
                      onClick={() =>
                        void loadMembers(memberPage, memberSearch, memberSort, memberRole)
                      }
                    >
                      Try Again
                    </button>
                  }
                />
              ) : members.length === 0 ? (
                <ArenaState
                  tone="empty"
                  title={memberSearch ? `No Members Matching "${memberSearch}"` : 'No Members Yet'}
                />
              ) : (
                members.map((m) => (
                  <Link
                    key={m.userId}
                    to={`/profile/${m.userId}`}
                    className={`arena-ledger-row ${styles.playerCard}`}
                    title={`View ${m.displayName}'s Profile`}
                  >
                    <div className={styles.playerAvatar}>
                      {m.avatarUrl ? (
                        <img src={m.avatarUrl} alt="" loading="lazy" />
                      ) : (
                        <span>{m.displayName.charAt(0)}</span>
                      )}
                      {m.isOnline && (
                        <span className={styles.onlineDot} title="Online" aria-label="Online" />
                      )}
                    </div>
                    <div className={styles.playerInfo}>
                      <span className={styles.playerName}>
                        {m.displayName}
                        {m.role && m.role !== 'player' && m.role !== 'member' && (
                          <span className={styles.roleTag}>{m.role.toUpperCase()}</span>
                        )}
                      </span>
                      {m.handsPlayed !== null && (
                        <span className={styles.playerStats}>
                          {formatInt(m.handsPlayed)} Hands {rangeLabel}
                          {m.chipBalance !== null && (
                            <>
                              {' '}
                              {'•'} Balance {formatChips(m.chipBalance)}
                            </>
                          )}
                        </span>
                      )}
                    </div>
                    {m.profit !== null && (
                      <span
                        className={`${styles.profit} ${m.profit >= 0 ? styles.positive : styles.negative}`}
                        title="Win/Loss: Cash Results Plus Tournament Prizes Minus Entries"
                      >
                        {formatSigned(m.profit)}
                      </span>
                    )}
                  </Link>
                ))
              )}
            </div>

            {memberTotal > MEMBER_PAGE_SIZE && (
              <div className={`arena-switch ${styles.pager}`}>
                <button
                  onClick={() => setMemberPage((p) => Math.max(0, p - 1))}
                  disabled={memberPage === 0 || membersLoading}
                >
                  Previous
                </button>
                <span className={styles.pagerLine}>
                  Page {memberPage + 1} Of {Math.max(1, Math.ceil(memberTotal / MEMBER_PAGE_SIZE))}
                </span>
                <button
                  onClick={() =>
                    setMemberPage((p) => ((p + 1) * MEMBER_PAGE_SIZE < memberTotal ? p + 1 : p))
                  }
                  disabled={(memberPage + 1) * MEMBER_PAGE_SIZE >= memberTotal || membersLoading}
                >
                  Next
                </button>
              </div>
            )}

            {clubId && isClubStaff(userRole) && (
              <ClubMemberManagement clubId={clubId} isAdmin={true} />
            )}
          </section>
        )}

        {activeTab === 'tables' && (
          <section className="arena-case arena-ops-case">
            <h2 className="arena-section-title">
              Club Tables ({formatInt(tablesMeta?.totalCount ?? 0)})
              {liveTableCount > 0 && (
                <small className={styles.liveNote}>
                  {formatInt(liveTableCount)} Live {'•'} {formatInt(seatedAcrossTables)} People
                  Seated
                  {tablesMeta && tablesMeta.seatRows > tablesMeta.seatedPeople && (
                    <> ({formatInt(tablesMeta.seatRows)} Seats)</>
                  )}
                </small>
              )}
            </h2>
            <div className="arena-switch arena-ops-primary">
              <Link to={`/clubs/${clubId}/create-table`}>+ Create Table</Link>
            </div>
            {tablesFailed && !tablesMeta ? (
              <ArenaState tone="error" title="The Table List Could Not Be Loaded" />
            ) : !tablesMeta ? (
              <ArenaState tone="loading" title="Loading Tables..." />
            ) : tablesMeta.totalCount === 0 ? (
              <ArenaState tone="empty" title="No Tables Yet. Create One To Get The Club Playing." />
            ) : (
              <>
                <h3 className={styles.subTitle}>
                  Live Now ({formatInt(liveTableCount)})
                  {tablesMeta.liveTruncated && (
                    <span className={styles.capNote}>
                      {' '}
                      Showing The Fullest {formatInt(sortedLiveTables.length)}
                    </span>
                  )}
                </h3>
                <div className={styles.playersList}>
                  {sortedLiveTables.length === 0 ? (
                    <ArenaState tone="empty" title="No Table Is Running Right Now" />
                  ) : (
                    sortedLiveTables.map((t) => (
                      <Link
                        key={t.id}
                        to={`/table/${t.id}`}
                        className={`arena-ledger-row ${styles.playerCard}`}
                      >
                        <div className={styles.playerInfo}>
                          <span className={styles.playerName}>{t.name}</span>
                          <span className={styles.playerStats}>
                            {(t.gameVariant || t.gameType || 'NLH').toUpperCase()} {'•'}{' '}
                            {t.stakes || `${formatChips(t.smallBlind)}/${formatChips(t.bigBlind)}`}{' '}
                            {'•'} {t.currentPlayers}/{t.maxPlayers} Seated
                          </span>
                        </div>
                        <span className={`${styles.statusPill} ${styles.statusLive}`}>
                          {tableStatusLabel(t.status)}
                        </span>
                      </Link>
                    ))
                  )}
                </div>

                <h3 className={styles.subTitle}>
                  Recently Closed ({formatInt(recentTables.length)})
                </h3>
                <div className={styles.playersList}>
                  {recentTables.length === 0 ? (
                    <ArenaState tone="empty" title="No Closed Tables Yet" />
                  ) : (
                    recentTables.map((t) => (
                      <Link
                        key={t.id}
                        to={`/table/${t.id}`}
                        className={`arena-ledger-row ${styles.playerCard}`}
                      >
                        <div className={styles.playerInfo}>
                          <span className={styles.playerName}>{t.name}</span>
                          <span className={styles.playerStats}>
                            {(t.gameVariant || t.gameType || 'NLH').toUpperCase()} {'•'}{' '}
                            {t.stakes || `${formatChips(t.smallBlind)}/${formatChips(t.bigBlind)}`}{' '}
                            {'•'} Opened {formatAgo(new Date(t.createdAt).getTime(), nowTick)}
                          </span>
                        </div>
                        <span className={`${styles.statusPill} ${styles.statusClosed}`}>
                          {tableStatusLabel(t.status)}
                        </span>
                      </Link>
                    ))
                  )}
                </div>
              </>
            )}
            <div className="arena-switch">
              <Link to={`/clubs/${clubId}/lobby`}>View Table Lobby {'→'}</Link>
            </div>
          </section>
        )}

        {activeTab === 'revenue' && (
          <section className="arena-case arena-ops-case">
            {/* ca_club_revenue caps at 90 days, so "All" is not all time
                here and the heading must not say it is. */}
            <h2 className="arena-section-title">
              Revenue ({dateRange === 'all' ? 'Last 90 Days' : rangeLabel})
            </h2>
            {revenueLoading && !revenue ? (
              <ArenaState tone="loading" title="Loading Revenue..." />
            ) : revenueError === 'restricted' ? (
              <ArenaState
                tone="empty"
                title="Revenue Is Restricted To Club Owners, Admins And Super Agents"
              />
            ) : revenueError === 'failed' || !revenue ? (
              <ArenaState tone="error" title="The Revenue Figures Could Not Be Loaded" />
            ) : (
              <>
                <ArenaReadings
                  label="Club Revenue"
                  readings={[
                    { label: 'Rake Collected', value: formatChips(revenue.totals.rake) },
                    { label: 'Bad Beat Drop', value: formatChips(revenue.totals.bbj) },
                    {
                      label: 'Tournament Fees',
                      value: formatChips(revenue.totals.tournament_fees ?? 0),
                    },
                    { label: 'Raked Hands', value: formatInt(revenue.totals.hands) },
                    {
                      label: 'Hosted Hands',
                      value:
                        revenue.totals.hands_dealt == null
                          ? 'Not Available'
                          : formatInt(revenue.totals.hands_dealt),
                    },
                    {
                      label: 'Rake Per Raked Hand',
                      value: formatChips(revenue.totals.rake_per_hand),
                    },
                    {
                      label: 'Average Hosted Pot',
                      // Union rake counts contributing clubs; pot volume is
                      // held by the host. Their ratio is not an average pot.
                      value:
                        revenue.insurance?.bank === 'union'
                          ? 'Not Available'
                          : formatChips(revenue.totals.avg_pot),
                    },
                    { label: 'Hosted Pot Volume', value: formatChips(revenue.totals.pot_total) },
                    // INSURANCE P&L 2026-08-27 (Dan): net = premiums - payouts
                    // over the window. The bank suffix says whose profit it is
                    // - a union-affiliated club's insurance settles to the
                    // union bank, a standalone club keeps it.
                    //
                    // Gated on CONTRACTS, not on the object: ca_club_revenue
                    // always returns an insurance object, so `insurance ?`
                    // was always true and a club that has never sold a policy
                    // got two zero cards and a report link.
                    ...(hasInsurance
                      ? [
                          {
                            label:
                              revenue.insurance!.bank === 'union'
                                ? 'Insurance Net (To Union)'
                                : 'Insurance Net (Club Bank)',
                            value: formatChips(revenue.insurance!.net),
                          },
                          {
                            label: 'Insurance Premiums / Payouts',
                            value: `${formatChips(revenue.insurance!.premiums)} / ${formatChips(revenue.insurance!.payouts)}`,
                          },
                        ]
                      : []),
                  ].map((m) => ({ id: m.label, label: m.label, value: m.value }))}
                />

                {/* INSURANCE REPORT 2026-08-28: the headline net above raises
                    questions only the funnel can answer: take rate, timeouts,
                    cashouts, per-day money. That lives on its own page.
                    BOMB POT REPORT 2026-08-29. Unconditional, unlike the
                    insurance link: that one is gated on the club HAVING
                    insurance revenue, but the first question about bomb pots is
                    whether to run them at all, and an owner who has never
                    switched them on is exactly who needs to see the page. It
                    tells them plainly when there is nothing to show yet. */}
                <div className="arena-switch arena-ops-keys">
                  {hasInsurance && (
                    <Link to={`/clubs/${clubId}/insurance-report`}>View Full Insurance Report</Link>
                  )}
                  <Link to={`/clubs/${clubId}/bomb-pot-report`}>View Bomb Pot Report</Link>
                </div>

                <Suspense fallback={<ArenaState tone="loading" title="Loading Chart..." />}>
                  {/* ca_club_revenue.daily.hands is RAKED hands, the same
                      basis as the rake plotted against it. */}
                  <ClubActivityChart
                    data={revenue.daily.map((d) => ({ d: d.d, hands: d.hands, rake: d.rake }))}
                    height={260}
                    handsLabel="Raked Hands"
                  />
                </Suspense>

                <h3 className={styles.subTitle}>Busiest Tables</h3>
                <div className={styles.playersList}>
                  {revenue.by_table.length === 0 ? (
                    <ArenaState tone="empty" title="No Table Activity In This Period" />
                  ) : (
                    revenue.by_table.map((t) => (
                      <Link
                        key={t.table_id}
                        to={`/table/${t.table_id}`}
                        className={`arena-ledger-row ${styles.playerCard}`}
                      >
                        <div className={styles.playerInfo}>
                          <span className={styles.playerName}>{t.name}</span>
                          <span className={styles.playerStats}>
                            {t.stakes} {'•'} {formatInt(t.players)} Players
                          </span>
                        </div>
                        {/* Raked hands AT the table. This printed
                            club_member_daily_stats.hands_played, one row per
                            player per hand: 2,113,324 against 596,730 dealt. */}
                        <span className={styles.playerStats}>{formatInt(t.hands)} Raked Hands</span>
                      </Link>
                    ))
                  )}
                </div>
              </>
            )}
          </section>
        )}

        {activeTab === 'tournaments' && (
          <section className="arena-case arena-ops-case">
            <h2 className="arena-section-title">
              Tournaments
              {tournaments && (
                <small>
                  {formatInt(tournaments.summary.completed_in_window)} Finished In Last{' '}
                  {formatInt(tournaments.summary.window_days)}D {'•'}{' '}
                  {formatChips(tournaments.summary.prize_pool_in_window)} In Prizes
                </small>
              )}
            </h2>
            {tournamentsLoading && !tournaments ? (
              <ArenaState tone="loading" title="Loading Tournaments..." />
            ) : tournamentsError === 'restricted' ? (
              <ArenaState tone="empty" title="Tournament Data Is Visible To Members Of This Club" />
            ) : tournamentsError === 'failed' || !tournaments ? (
              <ArenaState tone="error" title="The Tournament List Could Not Be Loaded" />
            ) : (
              <>
                <h3 className={styles.subTitle}>Live And Upcoming ({tournaments.live.length})</h3>
                <div className={styles.playersList}>
                  {tournaments.live.length === 0 ? (
                    <ArenaState tone="empty" title="Nothing Scheduled Right Now" />
                  ) : (
                    tournaments.live.map((t) => (
                      <Link
                        key={t.id}
                        to={`/tournaments/${t.id}`}
                        className={`arena-ledger-row ${styles.playerCard}`}
                      >
                        <div className={styles.playerInfo}>
                          <span className={styles.playerName}>{t.name}</span>
                          <span className={styles.playerStats}>
                            {(t.variant || 'NLH').toUpperCase()} {'•'} Buy-In{' '}
                            {formatChips(t.buy_in)} {'•'} {formatInt(t.players)}
                            {getTournamentEntryCapacity(t) !== null
                              ? `/${formatInt(t.max_players ?? 0)}`
                              : ''}{' '}
                            Entered
                          </span>
                        </div>
                        <span className={`${styles.statusPill} ${styles.statusLive}`}>
                          {tableStatusLabel(t.status)}
                        </span>
                      </Link>
                    ))
                  )}
                </div>

                {/* The list is capped at 25; the summary above carries the
                    true count for the window, so both are stated. */}
                <h3 className={styles.subTitle}>
                  Recently Finished
                  {tournaments.summary.completed_in_window > tournaments.recent.length
                    ? ` (Newest ${formatInt(tournaments.recent.length)} Of ${formatInt(tournaments.summary.completed_in_window)})`
                    : ` (${formatInt(tournaments.recent.length)})`}
                </h3>
                <div className={styles.playersList}>
                  {tournaments.recent.length === 0 ? (
                    <ArenaState
                      tone="empty"
                      title={
                        <>
                          No Tournaments Finished In The Last{' '}
                          {formatInt(tournaments.summary.window_days)} Days
                        </>
                      }
                    />
                  ) : (
                    tournaments.recent.map((t) => (
                      <Link
                        key={t.id}
                        to={`/tournaments/${t.id}`}
                        className={`arena-ledger-row ${styles.playerCard}`}
                      >
                        <div className={styles.playerInfo}>
                          <span className={styles.playerName}>{t.name}</span>
                          <span className={styles.playerStats}>
                            {(t.variant || 'NLH').toUpperCase()} {'•'} {formatInt(t.players)}{' '}
                            Entered
                            {'•'} Prize Pool {formatChips(t.prize_pool)}
                          </span>
                        </div>
                      </Link>
                    ))
                  )}
                </div>
              </>
            )}
          </section>
        )}
      </div>

      {/* ClubChat reads, subscribes and SENDS with whatever id it is given,
          straight into the uuid column club_chat.club_id. It was given the
          route param, which on every club URL is a slug, so the read was a
          22P02 (seen live as a 400 on 2026-09-04) and a message could never
          be sent from this page. It gets the resolved uuid. */}
      {resolvedClubId && user?.id && (
        <div className={styles.chat}>
          <ClubChat clubId={resolvedClubId} userId={user.id} userName={playerDisplayName(user)} />
        </div>
      )}
    </div>
  );
}
