import { formatTournamentTitle } from '../utils/formatGameTitle';
import { isRetiredTournament, isRetiredTournamentTable } from '../lib/retiredTournamentVisibility';
import { usePlayerPreference } from '../hooks/usePlayerPreference';
import { fetchAllRows } from '../utils/fetchAllRows';
import {
  getTournamentEntryCapacity,
  tournamentStartsWhenFull,
} from '../utils/tournamentPresentation';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB ENGINE — Union Games Page
 *  3 Tabs: Tournaments | Tables | BBJ Pool
 *  Ported from World Hub native page → Club Arena TSX
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useUnionRouteId } from '../hooks/useUnionRouteId';
import { supabase } from '../lib/supabase';
import { useAuthUser } from '../hooks/useAuthUser';
import { useToast } from '../components/common/Toast';
import { masterBus } from '../core/MasterBus';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { tournamentService, tournamentUnregisterSuccessText } from '../services/TournamentService';
import PageSkeleton from '../components/common/PageSkeleton';
import styles from './UnionGamesPage.module.css';
import { useIsMounted } from '../hooks/useIsMounted';
import { fmt, fmtChips } from '../utils/format';
import { jackpotChips } from '../utils/jackpotExact';
import { reportError } from '../utils/errorReporter';
import { useTournamentRegistration } from '../hooks/useTournamentRegistration';
import CasinoSurfaceHeader from '../components/rewards/RewardsSurfaceHeader';
import GameCreationActions from '../components/club/GameCreationActions';
import { unionService } from '../services/UnionService';
import { ErrorState } from '../components/common/EmptyState';
import { chipCents } from '../utils/cashierAmount';

const formatDate = (ts: string | null) => {
  if (!ts) return '-';
  return new Date(ts).toLocaleDateString(undefined, {
    timeZone: 'America/Chicago',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
};

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { bg: string; color: string }> = {
    registering: { bg: '#31A24C22', color: '#31A24C' },
    running: { bg: '#F5A62322', color: '#F5A623' },
    completed: { bg: '#3A3B3C', color: '#B0B3B8' },
    cancelled: { bg: '#FA383E22', color: '#FA383E' },
    active: { bg: '#31A24C22', color: '#31A24C' },
    waiting: { bg: '#F5A62322', color: '#F5A623' },
    closed: { bg: '#3A3B3C', color: '#B0B3B8' },
  };
  const c = map[status?.toLowerCase()] || { bg: '#3A3B3C', color: '#B0B3B8' };
  return (
    <span className={styles.statusBadge} style={{ background: c.bg, color: c.color }}>
      {status?.toUpperCase() || '-'}
    </span>
  );
}

interface UnionTournament {
  format_contract?: unknown;
  id: string;
  name: string;
  status: string;
  buy_in_amount: number;
  buy_in_fee: number;
  guaranteed_prize?: number;
  starting_chips?: number;
  is_bounty?: boolean;
  bounty_amount?: number;
  is_rebuy?: boolean;
  is_reentry?: boolean;
  add_on_available?: boolean;
  current_players?: number;
  max_players: number | null;
  tournament_type?: string | null;
  variant?: string | null;
  registered_count?: number;
  start_time?: string;
  prize_pool?: number;
  club_id?: string;
  clubs?: { name: string } | { name: string }[] | null;
  is_xmtt?: boolean;
}

interface UnionTable {
  tournament_id?: string | null;
  id: string;
  name: string;
  status: string;
  game_type?: string;
  game_variant?: string;
  small_blind: number;
  big_blind: number;
  max_players: number;
  current_players: number;
  club_id?: string;
}

interface BBJPool {
  total_pool: number;
  qualifying_hands: number;
  last_hit?: string;
  contribution_rate: number;
}

export default function UnionGamesPage() {
  const { register: registerMtt, isRegistering: isRegisteringMtt } = useTournamentRegistration();

  const { user } = useAuthUser();
  const toast = useToast();
  const { unionId: paramUnionId, unionRef, resolutionStatus } = useUnionRouteId();
  const [searchParams] = useSearchParams();

  const [tab, setTab] = useState<'tournaments' | 'tables' | 'bbj'>('tournaments');
  const [loading, setLoading] = useState(true);
  const [unionId, setUnionId] = useState<string | null>(paramUnionId || null);
  const [unionName, setUnionName] = useState('');
  const [canManageGames, setCanManageGames] = useState(false);
  const [authorityError, setAuthorityError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [unregisteringId, setUnregisteringId] = useState<string | null>(null);

  // Tournaments
  const [tournamentRows, setTournaments] = useState<UnionTournament[]>([]);
  // Filter every presentation read, including cached and realtime rows.
  const tournaments = useMemo(
    () => tournamentRows.filter((row) => !isRetiredTournament(row.id)),
    [tournamentRows]
  );
  const [tournFilter, setTournFilter] = usePlayerPreference<
    'all' | 'registering' | 'running' | 'completed'
  >('UnionGamesPage:tournFilter', 'all');

  // Tables
  const [tableRows, setTables] = useState<UnionTable[]>([]);
  const tables = useMemo(
    () => tableRows.filter((row) => !isRetiredTournamentTable(row)),
    [tableRows]
  );

  // BBJ
  const [bbjPool, setBbjPool] = useState<BBJPool | null>(null);

  const mountedRef = useIsMounted();

  const loadingRef = useRef(false);
  const requestVersionRef = useRef(0);
  const activeUnionRef = useRef<string | null>(paramUnionId || null);

  // ── CRITICAL: Reset per-union state when navigating between unions ──
  useEffect(() => {
    requestVersionRef.current += 1;
    activeUnionRef.current = paramUnionId || null;
    setTab('tournaments');
    setCanManageGames(false);
    setAuthorityError(null);
    setLoadError(null);
    setTournaments([]);
    setTables([]);
    setBbjPool(null);
    loadingRef.current = false;
  }, [paramUnionId, unionRef]);

  // ── Load Data ────────────────────────────────────────────
  const loadUnionData = useCallback(
    async (uId?: string, options?: { silent?: boolean }) => {
      const targetUnion = uId || unionId;
      if (!targetUnion) return;
      if (loadingRef.current) return;
      const isSilent = options?.silent === true;
      const requestId = ++requestVersionRef.current;
      const isCurrent = () =>
        mountedRef.current &&
        requestVersionRef.current === requestId &&
        (!activeUnionRef.current || activeUnionRef.current === targetUnion);
      loadingRef.current = true;
      try {
        if (!isSilent) {
          setLoading(true);
          setLoadError(null);
        }

        // Load union info + clubs
        const [unionResult, unionClubsResult] = await Promise.all([
          supabase
            .from('unions')
            .select('id, name, code, description, owner_id, created_at')
            .eq('id', targetUnion)
            .maybeSingle(),
          supabase.from('union_clubs').select('club_id').eq('union_id', targetUnion),
        ]);
        if (unionResult.error) throw unionResult.error;
        if (unionClubsResult.error) throw unionClubsResult.error;
        const unionData = unionResult.data;
        const unionClubs = unionClubsResult.data;

        if (!isCurrent()) return;
        setUnionName(unionData?.name || 'Union');
        const cIds = (unionClubs || []).map((c: any) => c.club_id).filter(Boolean);
        if (cIds.length === 0) {
          setTournaments([]);
          setTables([]);
          setLoading(false);
          return;
        }

        // Parallel load
        const [tournamentResult, tableResult, bbjResult] = await Promise.all([
          // PRIVACY FIX 2026-08-19: this listed tournaments by member club id,
          // so every club's PRIVATE tournaments were exposed union-wide. The
          // union lobby shows union-OWNED games only; private club games carry
          // union_id = NULL and are visible solely inside their own club.
          Promise.all([
            fetchAllRows<UnionTournament>(
              (from, to) =>
                supabase
                  .from('tournaments')
                  .select(
                    'id, name, status, format_contract, tournament_type, variant, min_players, table_size, satellite_seats, satellite_target_id, satellite_target, buy_in_amount, buy_in_fee, guaranteed_prize, starting_chips, current_players, max_players, start_time, prize_pool, club_id, is_xmtt, is_bounty, is_pko, is_mystery_bounty, bounty_amount, is_rebuy, is_reentry, add_on_available, clubs(name)'
                  )
                  .eq('union_id', targetUnion)
                  .not('status', 'in', '(COMPLETED,CANCELLED,CANCELED,FAILED)')
                  .order('start_time', { ascending: true })
                  .order('id', { ascending: true })
                  .range(from, to),
              { label: 'Union Games Tournaments' }
            ),
            supabase
              .from('tournaments')
              .select(
                'id, name, status, format_contract, tournament_type, variant, min_players, table_size, satellite_seats, satellite_target_id, satellite_target, buy_in_amount, buy_in_fee, guaranteed_prize, starting_chips, current_players, max_players, start_time, prize_pool, club_id, is_xmtt, is_bounty, is_pko, is_mystery_bounty, bounty_amount, is_rebuy, is_reentry, add_on_available, clubs(name)'
              )
              .eq('union_id', targetUnion)
              .in('status', ['COMPLETED', 'CANCELLED', 'CANCELED', 'FAILED'])
              .order('start_time', { ascending: false })
              .order('id', { ascending: false })
              .limit(50),
          ]).then(([active, history]) => {
            if (history.error) throw history.error;
            return [...active, ...(history.data || [])];
          }),
          supabase
            .from('tables')
            .select(
              'id, name, status, game_type, game_variant, small_blind, big_blind, max_players, current_players, club_id, union_id'
            )
            .eq('union_id', targetUnion)
            // Cash lobby hygiene: no tournament tables, no closed/deleted rows.
            .is('tournament_id', null)
            .eq('is_deleted', false)
            .neq('status', 'closed')
            .order('current_players', { ascending: false })
            .limit(200),
          supabase.rpc('get_bbj_pool', { p_union_id: targetUnion }).maybeSingle(),
        ]);

        if (tableResult.error) throw tableResult.error;
        if (bbjResult.error) throw bbjResult.error;
        const tournData = tournamentResult;
        const tableData = tableResult.data;
        const bbjData = bbjResult.data;

        if (!isCurrent()) return;

        // Sort tournaments: registering first, then running, then completed
        const statusOrder: Record<string, number> = {
          registering: 0,
          announced: 1,
          running: 2,
          completed: 3,
          cancelled: 4,
        };
        const sorted = (tournData || []).sort((a: any, b: any) => {
          const aOrd = statusOrder[a.status?.toLowerCase()] ?? 5;
          const bOrd = statusOrder[b.status?.toLowerCase()] ?? 5;
          if (aOrd !== bOrd) return aOrd - bOrd;
          return (
            (aOrd < 3 ? 1 : -1) *
            (new Date(a.start_time || 0).getTime() - new Date(b.start_time || 0).getTime())
          );
        });

        setTournaments(sorted);
        setTables(tableData || []);
        setBbjPool(bbjData as BBJPool | null);
        setLoadError(null);
      } catch (error) {
        reportError(error, 'UnionGamesPage.load');
        if (isCurrent() && !isSilent) {
          setLoadError('Union Games Could Not Be Loaded. No Game Counts Were Changed.');
        }
      } finally {
        if (requestVersionRef.current === requestId) loadingRef.current = false;
        if (isCurrent()) setLoading(false);
      }
    },
    [mountedRef, unionId]
  );

  // Init
  useEffect(() => {
    if (!user) return;
    if (unionRef && resolutionStatus === 'loading') return;
    let isMounted = true;
    const init = async () => {
      try {
        setAuthorityError(null);
        let targetUnion = paramUnionId || searchParams.get('union') || searchParams.get('unionId');

        if (!targetUnion && !unionRef) {
          // Find user's union through their club membership
          const { data: mem, error: membershipError } = await supabase
            .from('club_members')
            .select('club_id')
            .eq('user_id', user.id)
            .limit(1)
            .maybeSingle();
          if (membershipError) throw membershipError;
          if (mem?.club_id) {
            const { data: uc, error: unionClubError } = await supabase
              .from('union_clubs')
              .select('union_id')
              .eq('club_id', mem.club_id)
              .limit(1)
              .maybeSingle();
            if (unionClubError) throw unionClubError;
            targetUnion = uc?.union_id || null;
          }
        }

        if (targetUnion && isMounted) {
          activeUnionRef.current = targetUnion;
          setUnionId(targetUnion);
          const operator = await unionService.isUnionAdmin(targetUnion, user.id);
          if (!isMounted) return;
          setCanManageGames(operator);
          await loadUnionData(targetUnion);
        } else if (isMounted) {
          toast.error('No Union Found');
          setLoading(false);
        }
      } catch (error) {
        reportError(error, 'UnionGamesPage.management_authority');
        if (!isMounted) return;
        setCanManageGames(false);
        setAuthorityError('Union Game Management Access Could Not Be Verified. Please Try Again.');
        setLoading(false);
      }
    };
    void init();
    return () => {
      isMounted = false;
    };
  }, [user, paramUnionId, unionRef, resolutionStatus, searchParams]); // eslint-disable-line react-hooks/exhaustive-deps

  // Bus updates (debounced, visibility-gated; public.tournaments is excluded from
  // supabase_realtime per 20260919141903 so no dead postgres_changes channel is opened)
  useEffect(() => {
    if (!unionId) return;
    const refresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void loadUnionData(unionId, { silent: true });
    };
    const unsubs = [
      masterBus.subscribeDebounced('TOURNAMENT_REGISTERED', refresh, 500),
      masterBus.subscribeDebounced('TABLE_UPDATED', refresh, 500),
    ];

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [unionId, loadUnionData]);

  useVisibilityRefresh(async () => {
    if (unionId) void loadUnionData(unionId, { silent: true });
  });

  // Filtered tournaments
  const filteredTournaments = useMemo(() => {
    if (tournFilter === 'all') return tournaments;
    return tournaments.filter((t) => t.status?.toLowerCase() === tournFilter);
  }, [tournaments, tournFilter]);

  // Table grouping
  const activeTables = useMemo(() => tables.filter((t) => (t.current_players || 0) > 0), [tables]);
  const emptyTables = useMemo(() => tables.filter((t) => (t.current_players || 0) === 0), [tables]);

  // Register / Unregister
  /**
   * Dan 2026-08-25 (binding): one confirmation per buy-in — and this page had
   * ZERO. Direct `registerPlayer`, one tap, chips gone, while `registerMtt`
   * sat destructured and unused at the top of the file.
   *
   * Routed through the shared hook. `club_id` is carried because a union game
   * is bought with the chips of the club the player entered through, and the
   * balance on the card has to be read against that same club or it can refuse
   * a player who is perfectly well funded.
   */
  const handleRegister = async (tournamentId: string) => {
    if (!user) return;
    const t = tournaments.find((x) => x.id === tournamentId);
    if (!t) {
      toast.error('That Tournament Is No Longer Listed');
      return;
    }
    await registerMtt(
      {
        id: t.id,
        name: t.name,
        buy_in_amount: Number((t as any).buy_in_amount ?? (t as any).buy_in ?? 0),
        buy_in_fee: Number((t as any).buy_in_fee ?? 0),
        start_time: (t as any).start_time ?? null,
        startsWhenFull: tournamentStartsWhenFull(t),
        /* Deliberately NOT `t.club_id`. A union-owned tournament carries the
           UNION container in that column, and a union id handed to
           `fn_player_spendable_balance` resolves to no wallet at all. Null lets
           the hook fall back to the player's ambient club, which is the club
           they entered through and the one that will actually be charged. */
        club_id: null,
        bounty_amount: (t as any).is_bounty ? (t as any).bounty_amount || 0 : 0,
        is_pko: !!(t as any).is_pko,
        is_mystery_bounty: !!(t as any).is_mystery_bounty,
        status: t.status,
      },
      () => loadUnionData(unionId || undefined)
    );
  };

  const handleUnregister = async (tournamentId: string) => {
    if (!user || unregisteringId) return;
    setUnregisteringId(tournamentId);
    try {
      // unregisterPlayer handles buy-in refund, status validation, CAS deletion, and rollback
      const result = await tournamentService.unregisterPlayer(tournamentId, user.id);
      if (!mountedRef.current) return;
      toast.success(tournamentUnregisterSuccessText(result));
      void loadUnionData(unionId || undefined, { silent: true });
    } catch (err: any) {
      if (mountedRef.current) toast.error(err.message);
    } finally {
      if (mountedRef.current) setUnregisteringId(null);
    }
  };

  if (loading) return <PageSkeleton variant="dashboard" />;

  if (authorityError) {
    return (
      <div className={styles.page}>
        <div role="alert">{authorityError}</div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className={styles.page}>
        <ErrorState message={loadError} onRetry={() => void loadUnionData(unionId || undefined)} />
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <CasinoSurfaceHeader
        title={`${unionName || 'Union'} Games`}
        description="Enter Active Union Tables, Register For Network Tournaments, And Inspect The Shared Bad-Beat Pool Through The Existing Game Services."
        status="UNION GAMES // LIVE"
        metrics={[
          {
            label: 'Active Events',
            value: tournaments.filter((t) =>
              ['registering', 'running'].includes(t.status?.toLowerCase())
            ).length,
            tone: 'attention',
          },
          { label: 'Live Tables', value: activeTables.length, tone: 'live' },
          {
            label: 'Seated',
            value: tables.reduce((sum, table) => sum + (table.current_players || 0), 0),
          },
        ]}
        actions={
          <>
            {unionId && canManageGames && (
              <>
                <Link
                  to={`/unions/${unionRef || unionId}/table-management`}
                  className={styles.btnGhost}
                >
                  Table Management
                </Link>
                <GameCreationActions
                  managementPath={`/unions/${unionRef || unionId}/table-management`}
                  compact
                />
              </>
            )}
            {unionId && (
              <Link to={`/unions/${unionRef || unionId}`} className={styles.btnGhost}>
                Union
              </Link>
            )}
            <Link to="/" className={styles.btnGhost}>
              Lobby
            </Link>
            <button onClick={() => loadUnionData(unionId || undefined)} className={styles.btnGhost}>
              Refresh
            </button>
          </>
        }
      />

      {/* Stats Row */}
      <div className={styles.statsGrid}>
        <div className={styles.statCard}>
          <div className={styles.statValueGold}>
            {fmt(
              tournaments.filter((t) =>
                ['registering', 'running'].includes(t.status?.toLowerCase())
              ).length
            )}
          </div>
          <div className={styles.statLabel}>Active Tournaments</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statValueGreen}>{fmt(activeTables.length)}</div>
          <div className={styles.statLabel}>Live Tables</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statValueBlue}>
            {fmt(tables.reduce((sum, t) => sum + (t.current_players || 0), 0))}
          </div>
          <div className={styles.statLabel}>Players At Tables</div>
        </div>
        {bbjPool && (
          <div className={styles.statCard}>
            <div className={styles.statValuePurple}>{jackpotChips(bbjPool.total_pool)}</div>
            <div className={styles.statLabel}>BBJ Pool</div>
          </div>
        )}
      </div>

      {/* Tabs */}
      <nav className={styles.tabNav}>
        <button
          className={`${styles.tab} ${tab === 'tournaments' ? styles.tabActive : ''}`}
          onClick={() => setTab('tournaments')}
        >
          Tournaments <span className={styles.tabBadge}>{tournaments.length}</span>
        </button>
        <button
          className={`${styles.tab} ${tab === 'tables' ? styles.tabActive : ''}`}
          onClick={() => setTab('tables')}
        >
          Tables <span className={styles.tabBadge}>{tables.length}</span>
        </button>
        <button
          className={`${styles.tab} ${tab === 'bbj' ? styles.tabActive : ''}`}
          onClick={() => setTab('bbj')}
        >
          BBJ Pool
        </button>
      </nav>

      {/* ═══════════ TAB: TOURNAMENTS ═══════════════ */}
      {tab === 'tournaments' && (
        <div className={styles.section}>
          {/* Filter */}
          <div className={styles.filterBar}>
            {(['all', 'registering', 'running', 'completed'] as const).map((f) => (
              <button
                key={f}
                className={tournFilter === f ? styles.btnPrimary : styles.btnGhost}
                onClick={() => setTournFilter(f)}
                style={{ textTransform: 'capitalize' }}
              >
                {f}
              </button>
            ))}
          </div>

          {filteredTournaments.length === 0 ? (
            <div className={styles.emptyState}>
              <span className={styles.emptyIcon}>★</span>
              <span className={styles.emptyText}>No Tournaments Match The Filter.</span>
            </div>
          ) : (
            <div className={styles.cardList}>
              {filteredTournaments.map((t) => (
                <div key={t.id} className={styles.tournCard}>
                  <div className={styles.tournHeader}>
                    <div>
                      <div className={styles.tournName}>
                        {formatTournamentTitle(t.name) || 'Tournament'}
                      </div>
                      <div className={styles.tournClub}>
                        {(Array.isArray(t.clubs) ? t.clubs[0]?.name : t.clubs?.name) || ''}{' '}
                        {t.is_xmtt && <span className={styles.xmttBadge}>XMTT</span>}
                      </div>
                    </div>
                    <StatusBadge status={t.status} />
                  </div>
                  <div className={styles.tournMeta}>
                    <span>
                      {' '}
                      {fmtChips(
                        chipCents(Number(t.buy_in_amount || 0) + Number(t.buy_in_fee || 0))
                      )}
                    </span>
                    <span>
                      {t.current_players || 0}
                      {getTournamentEntryCapacity(t) !== null ? `/${t.max_players}` : ''}
                    </span>
                    <span>
                      {' '}
                      {tournamentStartsWhenFull(t)
                        ? 'When Full'
                        : `${formatDate(t.start_time || null)} CT`}
                    </span>
                    {t.guaranteed_prize ? <span>{fmtChips(t.guaranteed_prize)} GTD</span> : null}
                    {t.starting_chips ? (
                      <span>{fmtChips(t.starting_chips)} Starting Stack</span>
                    ) : null}
                    {t.is_bounty && t.bounty_amount ? (
                      <span>{fmtChips(t.bounty_amount)} Bounty</span>
                    ) : null}
                    {!t.is_rebuy && !t.is_reentry && !t.add_on_available ? (
                      <span>Freezeout</span>
                    ) : null}
                    {t.prize_pool ? <span> {fmtChips(t.prize_pool)}</span> : null}
                  </div>
                  <div className={styles.tournActions}>
                    <Link to={`/tournaments/${t.id}`} className={styles.btnGhost}>
                      View Details
                    </Link>
                    {t.status?.toLowerCase() === 'registering' && (
                      <>
                        <button
                          onClick={() => handleRegister(t.id)}
                          disabled={isRegisteringMtt || unregisteringId === t.id}
                          className={styles.btnRegister}
                        >
                          {isRegisteringMtt ? 'Registering...' : 'Register'}
                        </button>
                        <button
                          onClick={() => handleUnregister(t.id)}
                          disabled={isRegisteringMtt || unregisteringId === t.id}
                          className={styles.btnGhost}
                        >
                          {unregisteringId === t.id ? 'Unregistering...' : 'Unregister'}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ═══════════ TAB: TABLES ═══════════════════ */}
      {tab === 'tables' && (
        <div className={styles.section}>
          {tables.length === 0 ? (
            <div className={styles.emptyState}>
              <span className={styles.emptyIcon}>▦</span>
              <span className={styles.emptyText}>No Tables Running Across Union Clubs.</span>
            </div>
          ) : (
            <>
              {activeTables.length > 0 && (
                <>
                  <h3 className={styles.subsectionTitle}>Active Tables ({activeTables.length})</h3>
                  <div className={styles.tableGrid}>
                    {activeTables.map((table) => (
                      <Link key={table.id} to={`/table/${table.id}`} className={styles.tableCard}>
                        <div className={styles.tableCardHeader}>
                          <span className={styles.tableName}>{table.name}</span>
                          <span className={styles.playerCountActive}>
                            {table.current_players}/{table.max_players}
                          </span>
                        </div>
                        <div className={styles.tableCardMeta}>
                          <span>
                            {table.small_blind}/{table.big_blind}
                          </span>
                          <span>{table.game_variant || 'NLH'}</span>
                        </div>
                      </Link>
                    ))}
                  </div>
                </>
              )}

              {emptyTables.length > 0 && (
                <>
                  <h3 className={styles.subsectionTitle} style={{ marginTop: 24 }}>
                    Empty Tables ({emptyTables.length})
                  </h3>
                  <div className={styles.tableGrid}>
                    {emptyTables.map((table) => (
                      <Link
                        key={table.id}
                        to={`/table/${table.id}`}
                        className={styles.tableCard}
                        style={{ opacity: 0.6 }}
                      >
                        <div className={styles.tableCardHeader}>
                          <span className={styles.tableName}>{table.name}</span>
                          <span className={styles.playerCountEmpty}>0/{table.max_players}</span>
                        </div>
                        <div className={styles.tableCardMeta}>
                          <span>
                            {table.small_blind}/{table.big_blind}
                          </span>
                          <span>{table.game_variant || 'NLH'}</span>
                        </div>
                      </Link>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}

      {/* ═══════════ TAB: BBJ POOL ═════════════════ */}
      {tab === 'bbj' && (
        <div className={styles.section}>
          {!bbjPool ? (
            <div className={styles.emptyState}>
              <span className={styles.emptyIcon}>◆</span>
              <span className={styles.emptyText}>
                Bad Beat Jackpot Is Not Enabled For This Union.
              </span>
            </div>
          ) : (
            <div className={styles.bbjContainer}>
              <div className={styles.bbjPoolCard}>
                <div className={styles.bbjLabel}>Current BBJ Pool</div>
                <div className={styles.bbjAmount}>{jackpotChips(bbjPool.total_pool)}</div>
                <div className={styles.bbjSublabel}>Bad Beat Jackpot</div>
              </div>

              <div className={styles.statsGrid}>
                <div className={styles.statCard}>
                  <div className={styles.statValue}>{fmt(bbjPool.qualifying_hands)}</div>
                  <div className={styles.statLabel}>Qualifying Hands</div>
                </div>
                <div className={styles.statCard}>
                  <div className={styles.statValue}>
                    {(bbjPool.contribution_rate * 100).toFixed(1)}%
                  </div>
                  <div className={styles.statLabel}>Contribution Rate</div>
                </div>
                <div className={styles.statCard}>
                  <div className={styles.statValue}>
                    {bbjPool.last_hit ? formatDate(bbjPool.last_hit) : 'Never'}
                  </div>
                  <div className={styles.statLabel}>Last Hit</div>
                </div>
              </div>

              <div className={styles.bbjInfo}>
                <h3>How The Bad Beat Jackpot Works</h3>
                <ul>
                  <li>A Small Percentage Of Each Eligible Pot Is Contributed To The BBJ Pool</li>
                  <li>
                    When A Qualifying Hand Occurs (E.G., Quad Jacks Beaten), The Pool Is Distributed
                  </li>
                  <li>
                    The Loser (Bad Beat) Receives The Largest Share, Followed By The Winner, And
                    Remaining Table Players
                  </li>
                  <li>All Clubs In The Union Participate In And Benefit From The Shared Jackpot</li>
                </ul>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
