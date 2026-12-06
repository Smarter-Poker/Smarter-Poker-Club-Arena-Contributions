import { isRetiredTournament } from '../lib/retiredTournamentVisibility';
import { usePlayerPreference } from '../hooks/usePlayerPreference';
import {
  isTournamentEntryUnavailable,
  tournamentStartsWhenFull,
} from '../utils/tournamentPresentation';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB ENGINE - XMTT (Cross-Club Multi-Table Tournament) Lobby
 *  Ported from World Hub native page → Club Arena TSX
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * THE CONSOLE (#ClubArenaConsole, 2026-09-08). The page was a two-column split
 * of rounded cards: a coloured status pill per row, a four-cell detail GRID, a
 * gold value, a green value and four gradient buttons. It is Dan's approved
 * spade master now - one console for the lobby head and its filters, one per
 * tournament, one for the detail pane - and every figure prints as a row on the
 * black glass, label in the master's lit blue on the left, value in silver on
 * the right, with an engraved rule between rows. The status is a word in the
 * well's painted pill slot rather than a coloured chip, and the two money
 * actions are the plates painted into the foot.
 *
 * The approved artwork and registration commands stay intact. The visible
 * lobby observes every 30 seconds and on existing events, with exact scoped
 * counts, explicit 50-event expansion and owner-scoped waitlist batches.
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useAuthUser } from '../hooks/useAuthUser';
import { useToast } from '../components/common/Toast';
import { masterBus } from '../core/MasterBus';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { tournamentService, tournamentUnregisterSuccessText } from '../services/TournamentService';
import PageSkeleton from '../components/common/PageSkeleton';
import styles from './XMTTPage.module.css';

import { useIsMounted } from '../hooks/useIsMounted';
import { compactChips, fmtChips } from '../utils/format';
import { displayTotalPool } from '../utils/tournamentPrizeFunding';
// Whole-number tournament money (Dan 2026-08-20).
import { formatBuyIn, money, totalBuyIn } from '../utils/buyIn';
import { reportError } from '../utils/errorReporter';

import { safeErrorMessage } from '../utils/safeErrorMessage';
import { useTournamentRegistration } from '../hooks/useTournamentRegistration';
import { playerDisplayName, PLAYER_NAME_COLUMNS } from '../utils/playerDisplayName';
import { useXmttLobby } from '../hooks/useXmttLobby';
import {
  readXmttWaitlistPositions,
  type XmttTournament as Tournament,
} from '../services/xmttLobbyReads';
import { type ConsoleInk, type PlateButtonProps } from '../components/console/SpadeConsole';
import { ClubPageSection } from '../components/club/ClubPageSection';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import '../components/ops/ArenaOps.css';

const formatDate = (ts: string | null) => {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
};

/**
 * The status, as a word in the master's own ink. It used to be a rounded chip
 * with its own background and an amber that is not a house colour.
 */
const STATUS_INK: Record<string, { ink: ConsoleInk; label: string }> = {
  registering: { ink: 'green', label: 'Reg Open' },
  running: { ink: 'blue', label: 'Running' },
  completed: { ink: 'muted', label: 'Complete' },
  cancelled: { ink: 'red', label: 'Cancelled' },
};

function statusInk(status: string): { ink: ConsoleInk; label: string } {
  return STATUS_INK[status] ?? { ink: 'muted', label: status?.toUpperCase() || '-' };
}

interface TournamentDetail {
  tournament: Tournament;
  registrations: Array<{
    user_id: string;
    display_name?: string;
    username?: string;
    /**
     * The player's live stack.
     *
     * This used to read `chip_count` with a `starting_chips` fallback, and
     * rendered 0 for every player in the list. Both names are wrong:
     * `tournament_players.chip_count` sits beside `chips` and has never been
     * written by anything - 0 on all 13,623 rows registered in the 24h before
     * this fix - and `starting_chips` is not a column of `tournament_players`
     * at all, it lives on `tournaments`. So `chip_count || starting_chips || 0`
     * was `0 || undefined || 0`.
     *
     * `chips` is the column the engine actually writes, and it was already in
     * the `select('*')` this page issues.
     */
    chips?: number;
  }>;
}

export default function XMTTPage() {
  const { register: registerMtt, isRegistering: isRegisteringMtt } = useTournamentRegistration();

  const { user } = useAuthUser();
  const toast = useToast();
  const [searchParams] = useSearchParams();

  const [filter, setFilter] = usePlayerPreference<'all' | 'registering' | 'running' | 'completed'>(
    'XMTTPage:filter',
    'all'
  );
  const requestedClub = searchParams.get('club') || searchParams.get('clubId');
  const lobby = useXmttLobby(user?.id, requestedClub, filter);
  const { clubId, rows: tournaments, loading } = lobby;
  const viewScope = JSON.stringify([user?.id, requestedClub, clubId, filter]);
  const viewScopeRef = useRef(viewScope);
  viewScopeRef.current = viewScope;
  const [selection, setSelection] = useState<{ scope: string; id: string } | null>(null);
  const selectedTournament =
    selection?.scope === viewScope && !isRetiredTournament(selection.id) ? selection.id : null;
  const setSelectedTournament = (id: string) => setSelection({ scope: viewScope, id });
  const [detail, setDetail] = useState<TournamentDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [unregisteringId, setUnregisteringId] = useState<string | null>(null);
  const unregisteringIdRef = useRef<string | null>(null);

  const mountedRef = useIsMounted();
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    return () => {
      clearTimeout(errorTimerRef.current);
    };
  }, []);

  const loadTournaments = useCallback((_clubId?: string) => lobby.refresh(), [lobby.refresh]);
  const detailRead = useRef(0);
  const loadDetail = useCallback(
    async (tournamentId: string, _cId?: string) => {
      const generation = ++detailRead.current;
      if (isRetiredTournament(tournamentId)) {
        setDetail(null);
        setDetailLoading(false);
        return;
      }
      const scope = viewScope;
      try {
        setDetailLoading(true);
        setDetail(null);
        const [tournamentRead, registrationRead] = await Promise.all([
          supabase
            .from('tournaments')
            .select(
              'format_contract, id, name, status, type:tournament_type, tournament_type, variant, min_players, table_size, satellite_seats, satellite_target_id, satellite_target, buy_in:buy_in_amount, buy_in_fee, max_players, registered_count:current_players, start_time, created_at, prize_pool, guaranteed_prize, bounty_pool, total_rake, prize_pool_finalized, is_bounty, bounty_amount, is_pko, is_mystery_bounty'
            )
            .eq('id', tournamentId)
            .maybeSingle(),
          supabase
            .from('tournament_players')
            .select(`*, profiles(${PLAYER_NAME_COLUMNS})`)
            .eq('tournament_id', tournamentId),
        ]);
        if (tournamentRead.error) throw tournamentRead.error;
        if (registrationRead.error) throw registrationRead.error;
        const tourn = tournamentRead.data;
        const regs = registrationRead.data;
        if (
          mountedRef.current &&
          viewScopeRef.current === scope &&
          generation === detailRead.current &&
          tourn
        ) {
          setDetail({
            tournament: tourn as Tournament,
            registrations: (regs || []).map((r: any) => ({
              user_id: r.user_id,
              display_name: playerDisplayName(r.profiles),
              username: r.profiles?.username,
              chips: r.chips,
            })),
          });
        }
      } catch (err: any) {
        console.warn('[XMTT] Detail fail:', err.message);
        if (
          mountedRef.current &&
          viewScopeRef.current === scope &&
          generation === detailRead.current
        ) {
          clearTimeout(errorTimerRef.current);
          setActionError('Tournament Details Unavailable. Please Try Again.');
        }
      } finally {
        if (
          mountedRef.current &&
          viewScopeRef.current === scope &&
          generation === detailRead.current
        )
          setDetailLoading(false);
      }
    },
    [viewScope]
  );

  // Realtime refresh
  useEffect(() => {
    if (!clubId) return;
    const refresh = () => {
      loadTournaments(clubId);
      if (selectedTournament) loadDetail(selectedTournament);
    };
    const unsubs = [
      masterBus.subscribeDebounced('TOURNAMENT_REGISTERED', refresh, 500),
      // Phase 4: Cross-page sync (ported from World Hub xmtt.js)
      masterBus.subscribeDebounced('TOURNAMENT_CANCELLED', refresh, 500),
      // TOURNAMENT_LEVEL_CHANGE removed 2026-08-28: nothing emits it on the
      // client bus - BlindsTab documents that it is DELIBERATELY not emitted
      // (levels arrive on the snapshot), so this refresh never fired.
      // Phase 13: Waitlist position changes trigger tournament card refresh
      masterBus.subscribeDebounced('WAITLIST_POSITION_CHANGED', refresh, 500),
    ];
    return () => unsubs.forEach((u) => u());
  }, [clubId, selectedTournament, loadTournaments, loadDetail]);

  // Visibility refresh
  useVisibilityRefresh(async () => {
    if (!clubId) return;
    loadTournaments(clubId);
    if (selectedTournament) loadDetail(selectedTournament);
  });

  // Register / Unregister
  /**
   * Dan 2026-08-25 (binding): one confirmation per buy-in - and this page had
   * ZERO. It called `tournamentService.registerPlayer` directly, so an XMTT
   * entry was a single unconfirmed tap that debited the wallet, while
   * `registerMtt` sat destructured and unused at the top of the file.
   *
   * Routed through the shared hook, which owns the Sign Up card, the
   * double-tap guard and the seat lookup. `club_id` matters here: an XMTT
   * spans clubs, and the balance the card shows must be read against the club
   * that actually pays for the seat, not whichever club is ambient.
   */
  const handleRegister = async (tournamentId: string) => {
    if (!user || !clubId) return;
    const commandScope = viewScope;
    const t = tournaments.find((x) => x.id === tournamentId);
    if (!t) {
      setActionError('That Tournament Is No Longer Listed');
      return;
    }
    if (isTournamentEntryUnavailable(t, t.registered_count ?? 0)) {
      setActionError('Tournament Entry Is Unavailable');
      return;
    }
    await registerMtt(
      {
        id: t.id,
        name: t.name,
        // This page aliases the column as `buy_in` in its select.
        buy_in_amount: Number((t as any).buy_in ?? (t as any).buy_in_amount ?? 0),
        buy_in_fee: Number(t.buy_in_fee ?? 0),
        start_time: (t as any).start_time ?? null,
        startsWhenFull: tournamentStartsWhenFull(t),
        /* The player's OWN club, never the row's `club_id`: a union tournament
           carries the union container in that column, and handing a union id to the balance RPC reads
           a wallet that does not exist. */
        club_id: clubId,
        bounty_amount: (t as any).is_bounty ? (t as any).bounty_amount || 0 : 0,
        is_pko: !!(t as any).is_pko,
        is_mystery_bounty: !!(t as any).is_mystery_bounty,
        status: t.status,
      },
      () => {
        if (!mountedRef.current || viewScopeRef.current !== commandScope) return;
        loadTournaments(clubId);
        if (selectedTournament === tournamentId) loadDetail(tournamentId);
      }
    );
  };

  const handleUnregister = async (tournamentId: string) => {
    if (!user || !clubId) return;
    if (unregisteringIdRef.current !== null || isRegisteringMtt) return;
    const commandScope = viewScope;
    unregisteringIdRef.current = tournamentId;
    setUnregisteringId(tournamentId);
    try {
      // unregisterPlayer handles buy-in refund, status validation, CAS deletion, and rollback
      const result = await tournamentService.unregisterPlayer(tournamentId, user.id);
      if (!mountedRef.current || viewScopeRef.current !== commandScope) return;
      toast.success(tournamentUnregisterSuccessText(result));
      loadTournaments(clubId);
      if (selectedTournament === tournamentId) loadDetail(tournamentId);
    } catch (err: any) {
      if (!mountedRef.current || viewScopeRef.current !== commandScope) return;
      setActionError(safeErrorMessage(err));
      clearTimeout(errorTimerRef.current);
      errorTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setActionError(null);
      }, 5000);
    } finally {
      if (unregisteringIdRef.current === tournamentId) {
        unregisteringIdRef.current = null;
      }
      if (mountedRef.current && viewScopeRef.current === commandScope) {
        setUnregisteringId(null);
      }
    }
  };

  // Keep legacy exits available, but read only visible rows in owner-scoped batches.
  const [waitlistState, setWaitlistState] = useState<{
    scope: string;
    positions: Record<string, number | null>;
    error: boolean;
  } | null>(null);
  const waitlistPositions = waitlistState?.scope === viewScope ? waitlistState.positions : {};
  const [waitlistProcessing, setWaitlistProcessing] = useState<string | null>(null);
  const tournamentIdKey = useMemo(
    () =>
      tournaments
        .map((t) => t.id)
        .sort()
        .join(','),
    [tournaments]
  );
  const userId = user?.id;
  const [waitlistRetry, setWaitlistRetry] = useState(0);
  useEffect(() => {
    const ids = tournamentIdKey ? tournamentIdKey.split(',') : [];
    if (!userId || !ids.length) {
      setWaitlistState(null);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 15_000);
    void readXmttWaitlistPositions(ids, userId, controller.signal)
      .then((positions) => {
        if (controller.signal.aborted) throw new Error('Waitlist Read Cancelled');
        if (!cancelled && viewScopeRef.current === viewScope)
          setWaitlistState({ scope: viewScope, positions, error: false });
      })
      .catch((error) => {
        if (cancelled || viewScopeRef.current !== viewScope) return;
        reportError(error, 'XMTTPage.waitlist_positions');
        // A failed read cannot erase a known legacy exit or claim that no queue exists.
        setWaitlistState((previous) => ({
          scope: viewScope,
          positions:
            previous?.scope === viewScope
              ? Object.fromEntries(ids.map((id) => [id, previous.positions[id] ?? null]))
              : {},
          error: true,
        }));
      })
      .finally(() => clearTimeout(deadline));
    return () => {
      cancelled = true;
      clearTimeout(deadline);
      controller.abort();
    };
  }, [userId, tournamentIdKey, viewScope, waitlistRetry]);

  const handleLeaveWaitlist = async (tournamentId: string) => {
    if (!user) return;
    const commandScope = viewScope;
    setWaitlistProcessing(tournamentId);
    try {
      await tournamentService.leaveTournamentWaitlist(tournamentId, user.id);
      if (!mountedRef.current || viewScopeRef.current !== commandScope) return;
      setWaitlistState((prev) =>
        prev?.scope === viewScope
          ? { ...prev, positions: { ...prev.positions, [tournamentId]: null } }
          : prev
      );
    } catch (err: any) {
      if (!mountedRef.current || viewScopeRef.current !== commandScope) return;
      setActionError(safeErrorMessage(err));
      clearTimeout(errorTimerRef.current);
      errorTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setActionError(null);
      }, 5000);
    } finally {
      if (mountedRef.current && viewScopeRef.current === commandScope) setWaitlistProcessing(null);
    }
  };

  useEffect(() => {
    clearTimeout(errorTimerRef.current);
    setActionError(null);
    setWaitlistProcessing(null);
    unregisteringIdRef.current = null;
    setUnregisteringId(null);
  }, [viewScope]);

  const filtered = tournaments;

  if (loading) return <PageSkeleton variant="dashboard" />;

  /** The two plates a listed tournament offers. Both, or neither. */
  const platesFor = (t: Tournament): { secondary: PlateButtonProps; primary: PlateButtonProps } => {
    if (t.status !== 'registering') {
      return {
        secondary: {
          label: 'Details',
          onClick: (e) => {
            e.stopPropagation();
            setSelectedTournament(t.id);
            loadDetail(t.id);
          },
        },
        primary: { label: statusInk(t.status).label, ink: 'muted', disabled: true },
      };
    }

    /* A legacy waitlist position can still be left; nothing new can be joined
       (the queue was retired with the fixed-format entry contract). */
    if (waitlistPositions[t.id]) {
      return {
        secondary: {
          label: 'Details',
          onClick: (e) => {
            e.stopPropagation();
            setSelectedTournament(t.id);
            loadDetail(t.id);
          },
        },
        primary: {
          label: waitlistProcessing === t.id ? 'Working...' : 'Leave Waitlist',
          ink: 'red',
          disabled: waitlistProcessing === t.id,
          onClick: (e) => {
            e.stopPropagation();
            handleLeaveWaitlist(t.id);
          },
        },
      };
    }

    return {
      secondary: {
        label: 'Unregister',
        ink: 'red',
        disabled: unregisteringId === t.id || isRegisteringMtt,
        onClick: (e) => {
          e.stopPropagation();
          handleUnregister(t.id);
        },
      },
      primary: {
        label: isTournamentEntryUnavailable(t, t.registered_count ?? 0)
          ? 'Entry Unavailable'
          : isRegisteringMtt
            ? 'Working...'
            : 'Register',
        ink: isTournamentEntryUnavailable(t, t.registered_count ?? 0) ? 'muted' : 'white',
        disabled:
          isRegisteringMtt ||
          unregisteringId === t.id ||
          isTournamentEntryUnavailable(t, t.registered_count ?? 0),
        onClick: (e) => {
          e.stopPropagation();
          handleRegister(t.id);
        },
      },
    };
  };

  return (
    <div className={`${styles.page} arena-workspace`} data-xmtt-total={lobby.total ?? undefined}>
      <ArenaWorkspaceHeader
        area="dashboard"
        title="XMTT Lobby"
        summary="Cross Club Multi-Table Tournaments. Filter By Status, Then Tap A Tournament To See Its Details And Register."
        steps={[
          {
            title: 'Status Filters',
            body: 'Show Every Tournament, Or Only Those Registering, Running Or Completed.',
            target: '[aria-label="Tournament Filters"]',
          },
        ]}
      />
      {/* ── The lobby head: title, filters, and the two ways out ─────────── */}
      <ClubPageSection
        as="section"
        arena
        className={styles.head}
        title="XMTT Lobby"
        pill={lobby.total === null ? 'Unknown' : lobby.total.toLocaleString()}
        pillInk="blue"
      >
        <nav
          className={`arena-switch arena-ops-keys ${styles.filters}`}
          aria-label="Tournament Filters"
        >
          {(['all', 'registering', 'running', 'completed'] as const).map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              className={`${styles.filter} ${filter === f ? styles.filterActive : ''}`}
              onClick={() => setFilter(f)}
            >
              {f === 'all' ? 'All' : f.charAt(0).toUpperCase() + f.slice(1)}
              {f !== 'all' && ` (${lobby.counts?.[f]?.toLocaleString() ?? 'Unknown'})`}
            </button>
          ))}
        </nav>

        <div className={`arena-switch arena-ops-keys ${styles.links}`}>
          <Link to="/tournaments" className={styles.link}>
            All Tournaments
          </Link>
          <Link to="/" className={styles.link}>
            Lobby
          </Link>
        </div>

        {lobby.error && (
          <p role="alert" className={`arena-ledger-row ${styles.notice}`}>
            <span className={styles.actionError}>{lobby.error}</span>{' '}
            <button type="button" className={styles.inlineAction} onClick={lobby.refresh}>
              Try Again
            </button>
          </p>
        )}
        {waitlistState?.scope === viewScope && waitlistState.error && (
          <p role="status" className={`arena-ledger-row ${styles.notice}`}>
            <span className={styles.copy}>Waitlist Status Unavailable.</span>{' '}
            <button
              type="button"
              className={styles.inlineAction}
              onClick={() => setWaitlistRetry((value) => value + 1)}
            >
              Try Again
            </button>
          </p>
        )}
        {actionError && (
          <div className={`arena-ledger-row ${styles.error}`} role="alert">
            <span className={styles.actionError}>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className={styles.inlineAction}
            >
              Dismiss
            </button>
          </div>
        )}
      </ClubPageSection>

      {/* ── The tournaments ──────────────────────────────────────────────── */}
      {filtered.length === 0 ? (
        <ClubPageSection
          as="div"
          arena
          className={styles.card}
          title={lobby.error ? 'Tournaments Unavailable' : 'No Tournaments'}
        >
          <p className={styles.copy}>
            {lobby.error
              ? 'Tournament List Unavailable.'
              : 'No MTT Tournaments Found For This Filter.'}
          </p>
          <div className={`arena-switch arena-ops-keys arena-ops-primary ${styles.links}`}>
            <Link to="/" className={styles.link}>
              Go To Lobby
            </Link>
          </div>
        </ClubPageSection>
      ) : (
        filtered.map((t) => {
          const s = statusInk(t.status);
          const inLine = waitlistPositions[t.id];
          return (
            <ClubPageSection
              key={t.id}
              data-tournament-id={t.id}
              as="div"
              arena
              className={`${styles.card} ${selectedTournament === t.id ? styles.cardSelected : ''}`}
              eyebrow="Tournament"
              title={t.name || 'Tournament'}
              pill={s.label}
              pillInk={s.ink}
              onClick={() => {
                setSelectedTournament(t.id);
                loadDetail(t.id);
              }}
              style={{ cursor: 'pointer' }}
              plates={platesFor(t)}
            >
              <div className={styles.rows}>
                <div className={`arena-ledger-row ${styles.row}`}>
                  <span className={styles.label}>Buy-In</span>
                  {/* The advertised buy-in is the TOTAL (prize + fee), as whole
                      chips, and EXACT: it is what the server charges.
                      buy_in_amount alone understated it by the fee and could
                      print a decimal on legacy rows. */}
                  <span className={styles.value}>{money(totalBuyIn(t.buy_in, t.buy_in_fee))}</span>
                </div>
                <div className={`arena-ledger-row ${styles.row}`}>
                  <span className={styles.label}>Entries</span>
                  <span className={styles.value}>
                    {(t.registered_count || 0).toLocaleString()}
                    {t.max_players ? ` / ${t.max_players.toLocaleString()}` : ' / Open'}
                  </span>
                </div>
                <div className={`arena-ledger-row ${styles.row}`}>
                  <span className={styles.label}>Starts</span>
                  <span className={styles.value}>
                    {tournamentStartsWhenFull(t)
                      ? 'When Full'
                      : formatDate(t.start_time || t.created_at)}
                  </span>
                </div>
                {inLine ? (
                  <div className={`arena-ledger-row ${styles.row}`}>
                    <span className={styles.label}>Waitlist</span>
                    <span className={`${styles.value} ${styles.valueGold}`}>
                      Position #{inLine}
                    </span>
                  </div>
                ) : null}
              </div>
            </ClubPageSection>
          );
        })
      )}

      {lobby.hasMore && (
        <ClubPageSection as="section" arena className={styles.card} title="More Events">
          <p className={styles.copy} role="status">
            Showing {tournaments.length.toLocaleString()} Of {lobby.total?.toLocaleString()}
          </p>
          <div className={`arena-switch arena-ops-keys arena-ops-primary ${styles.links}`}>
            <button
              type="button"
              className={styles.link}
              disabled={lobby.pending}
              onClick={lobby.loadMore}
            >
              {lobby.pending ? 'Loading...' : 'Load More'}
            </button>
          </div>
        </ClubPageSection>
      )}

      {/* ── The detail pane ──────────────────────────────────────────────── */}
      {selectedTournament && (
        <ClubPageSection
          as="div"
          arena
          className={styles.card}
          eyebrow="Tournament"
          title={detail?.tournament?.name || 'Tournament Details'}
          pill={detail ? statusInk(detail.tournament?.status).label : undefined}
          pillInk={detail ? statusInk(detail.tournament?.status).ink : 'muted'}
        >
          {detailLoading ? (
            <p className={styles.copy}>Loading Details...</p>
          ) : detail ? (
            <>
              <div className={styles.rows}>
                <div className={`arena-ledger-row ${styles.row}`}>
                  <span className={styles.label}>Buy-In</span>
                  <span className={styles.value}>
                    {formatBuyIn(detail.tournament?.buy_in ?? 0, detail.tournament?.buy_in_fee)}
                  </span>
                </div>
                <div className={`arena-ledger-row ${styles.row}`}>
                  <span className={styles.label}>Prize Pool</span>
                  <span className={`${styles.value} ${styles.valueGold}`}>
                    {compactChips(
                      displayTotalPool(
                        detail.tournament?.prize_pool,
                        detail.tournament?.guaranteed_prize,
                        detail.tournament?.bounty_pool,
                        detail.tournament?.total_rake,
                        detail.tournament?.prize_pool_finalized === true
                      )
                    )}
                  </span>
                </div>
                <div className={`arena-ledger-row ${styles.row}`}>
                  <span className={styles.label}>Registered</span>
                  <span className={styles.value}>
                    {(detail.registrations?.length || 0).toLocaleString()}
                  </span>
                </div>
              </div>

              <h4 className={styles.sectionTitle}>Registered Players</h4>
              <div className={styles.rows}>
                {(detail.registrations || []).length === 0 ? (
                  <p className={styles.copy}>No Registrations Yet</p>
                ) : (
                  (detail.registrations || []).map((r, i) => (
                    <div key={r.user_id || i} className={`arena-ledger-row ${styles.row}`}>
                      <span className={styles.player}>
                        {r.display_name || r.username || 'Player'}
                      </span>
                      <span className={`${styles.value} ${styles.valueLive}`}>
                        {fmtChips(r.chips ?? 0)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <p className={styles.copy}>Select A Tournament</p>
          )}
        </ClubPageSection>
      )}
    </div>
  );
}
