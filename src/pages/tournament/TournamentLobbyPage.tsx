import { isRetiredTournament } from '../../lib/retiredTournamentVisibility';
import { usePlayerPreference } from '../../hooks/usePlayerPreference';
import type { TournamentEntryWindowRow } from '../../utils/tournamentEntryWindow';
import {
  isUnlimitedTournamentFormat,
  getTournamentFormatKind,
  readTournamentFormat,
  isTournamentEntryUnavailable,
  getTournamentEntryCapacity,
  tournamentStartsWhenFull,
} from '../../utils/tournamentPresentation';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  TOURNAMENT LOBBY PAGE — Browse & Register for Tournaments
 * ═══════════════════════════════════════════════════════════════════════════════
 * Central hub for discovering and joining tournaments across all clubs
 */

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useParams, Link, useSearchParams } from 'react-router-dom';
import { readClubContextParam } from '../../utils/clubScopedPath';
import { supabase } from '../../lib/supabase';
import { masterBus } from '../../core/MasterBus';
import { useAuthUser } from '../../hooks/useAuthUser';
import {
  tournamentService,
  tournamentUnregisterSuccessText,
} from '../../services/TournamentService';
import TournamentLobbyCard from '../../components/tournament/TournamentLobbyCard';
import {
  describeStoredMttStructure,
  type MttStructureDescription,
} from '../../../server/src/tournament/mttStructureDescription';
import { CardSkeleton } from '../../components/skeletons/CardSkeleton';
import { useToast } from '../../components/common/Toast';

import { resolveClubUUID } from '../../utils/clubIdResolver';
import { sanitizePostgrestFilterValue } from '../../utils/postgrestFilter';
import { featuredNow, hasStarted } from '../../lib/featuredOnItsDay';
import styles from './TournamentLobbyPage.module.css';

import { useIsMounted } from '../../hooks/useIsMounted';
import { runWithRequestDeadline } from '../../utils/requestDeadline';
import { reportError } from '../../utils/errorReporter';
// Whole-number tournament money (Dan 2026-08-20).
import { totalBuyIn, formatBuyInShort } from '../../utils/buyIn';
import { useTournamentRegistration } from '../../hooks/useTournamentRegistration';
import { useTournamentStartHold } from '../../hooks/useTournamentStartHold';
import MidwayMttServerUpdateModal from '../../components/tournament/MidwayMttServerUpdateModal';
import CasinoSurfaceHeader from '../../components/rewards/RewardsSurfaceHeader';
import { ClubPageSection as SpadeConsole } from '../../components/club/ClubPageSection';
import { useTournamentStageViews } from '../../hooks/useTournamentStageView';
import { dayCompleteLabel, nextDayStartsLabel } from '../../utils/multiDaySchedule';
import { tournamentLobbyTimeGroup } from '../../utils/tournamentLobbyTimeGroup';
import {
  TOURNAMENT_SMART_FILTERS,
  groupMultiFlightSeries,
  matchesSmartFilter,
  type TournamentSeriesEntry,
  type TournamentSmartFilterId,
} from '../../utils/tournamentLobbyFilters';
import { TOURNAMENT_ARENA_EMBED } from '../../services/TournamentService';
import { withDiamondSpinCeilings } from '../../services/diamondSpinCeilings';
import type { TournamentArenaEmbed } from '../../components/tournament/details/types';

/** How often a visible lobby re-reads its board. See the refresh effect. */
const LOBBY_REFRESH_MS = 20_000;

type TournamentStatus = 'all' | 'upcoming' | 'REGISTERING' | 'RUNNING' | 'COMPLETED';
type TournamentTypeFilter = 'all' | 'mtt' | 'sng' | 'spin' | 'bounty' | 'pko' | 'mystery';

interface Tournament extends TournamentEntryWindowRow {
  format_contract?: unknown;
  id: string;
  name: string;
  clubId: string;
  unionId?: string | null;
  clubName: string;
  buyIn: number;
  /* The two halves behind `buyIn`, kept so the Sign Up card can print the
     "20 (18 + 2)" split the rest of the app uses. `buyIn` alone is the rounded
     total and cannot be un-summed (2026-08-25). */
  buyInPrize: number;
  buyInFee: number;
  prizePool: number;
  /** Bounty money held for knockouts; the guarantee covers it too. */
  bountyPool: number;
  /** Rake already taken from entries: part of the gross guarantee credit. */
  totalRake: number;
  guaranteedPrize: number;
  startTime: string;
  status: 'ANNOUNCED' | 'REGISTERING' | 'RUNNING' | 'BAGGED' | 'COMPLETED' | 'CANCELLED';
  currentPlayers: number;
  maxPlayers: number | null;
  startingChips: number;
  structureFacts: MttStructureDescription;
  /** true / false from the batch read; null when that read did not answer. */
  isRegistered: boolean | null;
  gameType: string;
  lateRegMins: number;
  isRebuy: boolean;
  variant: string;
  tournamentType: string;
  spinMultiplier: number | null;
  satellite_target_id?: string | null;
  isBounty: boolean;
  isPko: boolean;
  isMysteryBounty: boolean;
  bountyAmount: number;
  isMultiDay: boolean;
  isPinned: boolean;
  // PokerBros parity (2026-08-22)
  isNew: boolean;
  isVipOnly: boolean;
  isAllInOrFold: boolean;
  /* DIAMOND PHASE 9: the event's arena, and a Diamond Spin's own ceiling
     (withDiamondSpinCeilings), for the card's "Win Up To". */
  arena?: TournamentArenaEmbed['arena'];
  diamond_spin_ceiling?: number | null;
  bigBlindAnte: boolean;
  big_blind_ante?: boolean | null;
  parent_tournament_id?: string | null;
  flight_number?: number | null;
  day_number?: number | null;
  total_days?: number | null;
  is_turbo?: boolean | null;
  blind_speed?: string | null;
  level_started_at?: string | null;
  blind_structure?: string | null;
  synchronized_breaks?: boolean | null;
  on_break?: boolean | null;
  break_ends_at?: string | null;
}

export default function TournamentLobbyPage() {
  const { clubId: routeClubId } = useParams<{ clubId?: string }>();
  const [searchParams] = useSearchParams();
  const { user } = useAuthUser();
  const clubId = routeClubId || readClubContextParam(searchParams) || undefined;
  // Retire the entire read owner before a different club or viewer can paint.
  return <TournamentLobbyBoard key={JSON.stringify([clubId, user?.id])} />;
}

function TournamentLobbyBoard() {
  /* Only `register` is bound. The hook's `isRegistering` was destructured and
     never read - each card owns the busy state for its own plate, because the
     board shows many and one shared flag would grey out every Take A Seat on
     the page while one of them worked. */
  const mttStartHold = useTournamentStartHold();
  const [showMttUpdateModal, setShowMttUpdateModal] = useState(false);
  const { register: registerMtt } = useTournamentRegistration(
    useCallback(() => setShowMttUpdateModal(true), [])
  );
  const autoShownMttHoldRef = useRef(false);
  useEffect(() => {
    if (mttStartHold.blocked && !autoShownMttHoldRef.current) {
      autoShownMttHoldRef.current = true;
      setShowMttUpdateModal(true);
    }
  }, [mttStartHold.blocked]);

  const { clubId: routeClubId } = useParams<{ clubId?: string }>();
  const { user } = useAuthUser();
  const toast = useToast();
  const [tournamentRows, setTournaments] = useState<Tournament[]>([]);
  // Filter every presentation read, including cached and realtime rows.
  const tournaments = useMemo(
    () => tournamentRows.filter((row) => !isRetiredTournament(row.id)),
    [tournamentRows]
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const listAbort = useRef<AbortController | null>(null);
  const [statusFilter, setStatusFilter] = usePlayerPreference<TournamentStatus>(
    'TournamentLobbyPage:status',
    'upcoming'
  );
  const [searchParams] = useSearchParams();
  /* The global `/tournaments` route used to mount with no club at all, so
     the hamburger's Tournaments link from inside a club showed the arena-wide
     public list rather than the club's schedule. The nav stamps `?club=` on
     that link now; honour it as the club when the path has none, so the
     scoping rules below (union games + this club's own private ones) apply
     to the club the player is actually in. */
  const clubId = routeClubId || readClubContextParam(searchParams) || undefined;
  const initialType = (searchParams.get('type') as TournamentTypeFilter) || 'all';
  const [typeFilter, setTypeFilter] = usePlayerPreference<TournamentTypeFilter>(
    'TournamentLobbyPage:type',
    initialType
  );

  useEffect(() => {
    const currentType = searchParams.get('type') as TournamentTypeFilter | null;
    if (currentType) setTypeFilter(currentType);
  }, [searchParams]);
  const [searchQuery, setSearchQuery] = usePlayerPreference('TournamentLobbyPage:search', '');
  const [smartFilter, setSmartFilter] = usePlayerPreference<TournamentSmartFilterId>(
    'TournamentLobbyPage:smartFilter',
    'all'
  );
  const activeSmartFilter: TournamentSmartFilterId = TOURNAMENT_SMART_FILTERS.some(
    (f) => f.id === smartFilter
  )
    ? smartFilter
    : 'all';
  const [isInUnion, setIsInUnion] = useState(false);

  const isMounted = useIsMounted();

  // Membership belongs to this mounted club/viewer, including late answers.
  useEffect(() => {
    const controller = new AbortController();
    setIsInUnion(false);
    if (clubId) {
      void runWithRequestDeadline(
        async (signal) => {
          const resolvedId = await resolveClubUUID(clubId, signal);
          if (signal.aborted) return;
          const { data, error } = await supabase
            .from('union_clubs')
            .select('union_id')
            .eq('club_id', resolvedId)
            .limit(1)
            .abortSignal(signal)
            .maybeSingle();
          if (error) throw error;
          if (!signal.aborted && !controller.signal.aborted && isMounted.current) {
            setIsInUnion(Boolean(data?.union_id));
          }
        },
        { signal: controller.signal }
      ).catch((error) => {
        // Preserve the existing fail-open creation affordance; server authority remains final.
        if (!controller.signal.aborted)
          reportError(error, 'TournamentLobbyPage.unionMembershipUnreadable');
      });
    }
    return () => controller.abort();
  }, [clubId]);

  // Ref to avoid stale closure in subscription callback
  const statusFilterRef = useRef(statusFilter);
  statusFilterRef.current = statusFilter;

  const loadTournamentsRef = useRef<(opts?: { quiet?: boolean }) => void>(() => {});
  const tournamentsRef = useRef<Tournament[]>([]);
  /** Only the newest list read may paint: a slower answer to an earlier filter
   *  (or an earlier poll) must never overwrite a newer one. */
  const loadSeqRef = useRef(0);

  useEffect(() => {
    tournamentsRef.current = tournaments;
  }, [tournaments]);

  useEffect(() => {
    loadTournaments();
    return () => {
      loadSeqRef.current++;
      listAbort.current?.abort();
    };
  }, [clubId, statusFilter, user?.id]);

  // 2026-08-24: a useMasterBusChannel({ table: 'tournaments', filter: null })
  // used to sit here and NEVER SUBSCRIBED - the hook early-returns on a null
  // filter (useMasterBusChannel.ts:93), so it was silently inert while reading
  // as live coverage. The bus subscriptions and the poll below are what have
  // actually been keeping this page current.
  //
  // Not repaired, for the same reason as LeaderboardPage: the repair is an
  // unfiltered subscription to `tournaments`, i.e. every tournament row change
  // platform-wide pushed to every client sitting in the lobby.

  // Subscribe to realtime tournament updates
  useEffect(() => {
    // ── Bus event subscriptions for faster local updates ──
    const unsubElim = masterBus.subscribeDebounced(
      'PLAYER_ELIMINATED',
      (event) => {
        // Decrement player count for the specific tournament
        setTournaments((prev) =>
          prev.map((t) =>
            t.id === event.payload.tournamentId
              ? { ...t, currentPlayers: Math.max(0, t.currentPlayers - 1) }
              : t
          )
        );
      },
      300
    );

    // TABLE_MERGED listener removed 2026-08-28: nothing emits it client-side
    // (see TournamentDetails for the full note).

    // Refresh profile/wallet when balance changes (e.g., after register/unregister)
    const unsubBalance = masterBus.subscribeDebounced(
      'BALANCE_UPDATED',
      () => {
        masterBus.emit('PROFILE_UPDATED', { userId: user?.id || '', updates: {} });
      },
      500
    );

    // New tournament table created - refresh list to show it
    const unsubTableCreated = masterBus.subscribeDebounced(
      'TABLE_CREATED',
      () => {
        loadTournamentsRef.current();
      },
      500
    );

    return () => {
      unsubElim();
      unsubBalance();
      unsubTableCreated();
    };
  }, [clubId]);

  /**
   * ═══ THE BOARD IS RE-READ, NOT JOINED ONE CHANNEL PER EVENT (2026-10-01) ═══
   *
   * This page used to join `t-break-<id>` for EVERY active tournament it
   * listed, inside an effect keyed on the `tournaments` array. Two defects:
   *
   *   - A union board lists hundreds of live events (390 on one union at
   *     2026-10-01 18:00Z) and one Realtime socket holds at most 100
   *     channels (TournamentManagerBase.broadcast's header). Every join past
   *     the cap was refused, on the same socket as the player's
   *     notifications and table channels.
   *   - Every broadcast it heard called setTournaments, which re-ran the
   *     effect, whose cleanup unsubscribed EVERY channel before resubscribing
   *     them all - a full re-join storm per level-up, per lobby viewer.
   *
   * And it was still not current: `tournaments` left the realtime
   * publication on 2026-09-19, so status flips, entrant counts and prize
   * pools only changed on a reload. A quiet re-read of the same scoped
   * query on a 20 s cadence (visible tab only, and once on return to the
   * tab) keeps every card true at a fixed, bounded cost.
   */
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const refresh = () => {
      if (document.hidden) return;
      loadTournamentsRef.current({ quiet: true });
    };
    const timer = setInterval(refresh, LOBBY_REFRESH_MS);
    const onVisible = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [clubId, statusFilter]);

  const loadTournaments = async (opts?: { quiet?: boolean }) => {
    loadTournamentsRef.current = loadTournaments;
    const seq = ++loadSeqRef.current;
    listAbort.current?.abort();
    const controller = new AbortController();
    listAbort.current = controller;
    if (!opts?.quiet) setLoading(true);
    const signal = controller.signal;
    const read = <T,>(operation: (readSignal: AbortSignal) => PromiseLike<T>) =>
      runWithRequestDeadline(operation, { signal });
    try {
      // Fetch active tournaments first (REGISTERING/RUNNING/ANNOUNCED), then completed
      // Two queries to ensure active tournaments always appear regardless of limit
      /* THIS IS A POSTGREST COLUMN LIST, NOT CODE. Every line inside the
         backticks below is sent to the server verbatim, so a block comment
         written in there becomes part of the query string. Reasons go here.

         `spin_multiplier` is read so a RUNNING Spin's card can print what it
         actually pays; utils/spinReveal is what keeps the draw secret while
         the game is still filling. */
      const fields = `
                    format_contract,
                    id,
                    name,
                    club_id, union_id,
                    buy_in_amount,
                    buy_in_fee,
                    prize_pool,
                    bounty_pool,
                    total_rake,
                    guaranteed_prize,
                    start_time,
                    status,
                    current_players,
                    max_players,
                    starting_chips,
                    game_type,
                    variant,
                    tournament_type,
                    spin_multiplier,
                    satellite_target_id,
                    late_reg_mins,
                    late_reg_levels,
                    rebuy_levels,
                    prize_pool_finalized,
                    started_at,
                    current_level,
                    level_started_at,
                    synchronized_breaks,
                    on_break,
                    break_ends_at,
                    is_rebuy,
                    is_reentry,
                    addon_levels,
                    add_on_available,
                    addon_from_start,
                    addon_period_started_at,
                    addon_period_ends_at,
                    is_bounty,
                    is_pko,
                    is_mystery_bounty,
                    bounty_amount,
                    is_multi_day,
                    parent_tournament_id,
                    flight_number,
                    day_number,
                    total_days,
                    big_blind_ante,
                    is_turbo,
                    blind_speed,
                    is_pinned,
                    label_as_new,
                    is_vip_only,
                    all_in_or_fold,
                    hide_club_name,
                    blind_structure,
                    clubs!club_id(name),
                    ${TOURNAMENT_ARENA_EMBED}
                `;

      // 72-hour display window: only show tournaments starting within 72h (or already running)
      const now = new Date();
      const seventyTwoHoursOut = new Date(now.getTime() + 72 * 60 * 60 * 1000).toISOString();

      let activeQuery = supabase
        .from('tournaments')
        .select(fields)
        // BAGGED: a multi-day event between days stays on the board.
        .in('status', ['ANNOUNCED', 'REGISTERING', 'RUNNING', 'BAGGED'])
        .lte('start_time', seventyTwoHoursOut)
        .order('is_pinned', { ascending: false })
        .order('start_time', { ascending: true });

      // Also fetch pinned tournaments regardless of start_time
      let pinnedQuery = supabase
        .from('tournaments')
        .select(fields)
        .eq('is_pinned', true)
        .in('status', ['ANNOUNCED', 'REGISTERING', 'RUNNING', 'BAGGED'])
        .gt('start_time', seventyTwoHoursOut)
        .order('start_time', { ascending: true });

      let completedQuery = supabase
        .from('tournaments')
        .select(fields)
        .in('status', ['COMPLETED', 'CANCELLED'])
        .order('start_time', { ascending: false })
        .limit(30);

      // ── SCOPING (rewritten 2026-08-19) ───────────────────────────────────
      // This previously listed tournaments with `.in('club_id', <every club in
      // the union>)`, which exposed each club's PRIVATE tournaments to every
      // other club in the union. Worse, `/tournaments` and `/tournament-lobby`
      // mount this page with NO clubId, which made filterClubIds empty and
      // skipped the filter entirely — a platform-wide listing of every
      // tournament, private ones included.
      //
      // Correct scoping under union governance:
      //   union club  -> the UNION's tournaments (union_id) + this club's OWN
      //                  private ones. Sibling clubs' private games never show.
      //   standalone  -> this club's own tournaments.
      //   no club     -> nothing club-specific; show only union/public games
      //                  the viewer can actually reach (never private).
      let unionId: string | null = null;
      let resolvedClubId: string | null = null;
      if (clubId) {
        resolvedClubId = await read((readSignal) => resolveClubUUID(clubId, readSignal));
        if (signal.aborted) return;
        /* Bound for the same reason as the membership read above: an
             unreadable `union_clubs` row and "not in a union" were the same
             value here, and this one decides SCOPE. The fallback is already
             the safe direction - no union id means this club's own games
             only, never a sibling's private ones - so the behaviour does not
             change; the difference is that a union player seeing a board with
             every union game missing now leaves a trace of why. */
        const { data: ucRow, error: ucError } = await read((readSignal) =>
          supabase
            .from('union_clubs')
            .select('union_id')
            .eq('club_id', resolvedClubId)
            .limit(1)
            .abortSignal(readSignal)
            .maybeSingle()
        );
        if (ucError) {
          reportError(ucError, 'TournamentLobbyPage.unionScopeUnreadable');
        }
        unionId = ucRow?.union_id ?? null;
      }

      const applyScope = (q: any) => {
        if (unionId && resolvedClubId) {
          return q.or(
            `union_id.eq.${sanitizePostgrestFilterValue(unionId)},and(club_id.eq.${sanitizePostgrestFilterValue(resolvedClubId)},is_private.eq.true)`
          );
        }
        if (resolvedClubId) {
          return q.eq('club_id', resolvedClubId);
        }
        // No club context: public/union games only, never private.
        return q.or('is_private.is.null,is_private.eq.false');
      };

      if (signal.aborted) return;
      activeQuery = applyScope(activeQuery).abortSignal(signal);
      pinnedQuery = applyScope(pinnedQuery).abortSignal(signal);
      completedQuery = applyScope(completedQuery).abortSignal(signal);

      // Apply status filter
      let data: any[] = [];
      let error: any = null;
      if (statusFilter === 'all' || statusFilter === 'upcoming') {
        const [activeRes, pinnedRes, completedRes] = await Promise.all([
          read((readSignal) => activeQuery.abortSignal(readSignal)),
          read((readSignal) => pinnedQuery.abortSignal(readSignal)),
          read((readSignal) => completedQuery.abortSignal(readSignal)),
        ]);
        error = activeRes.error || pinnedRes.error || completedRes.error;
        const active = activeRes.data || [];
        const pinned = pinnedRes.data || [];
        const completed = statusFilter === 'upcoming' ? [] : completedRes.data || [];
        // Merge pinned (beyond 72h) with active, deduplicate by id
        const seen = new Set<string>();
        const merged: any[] = [];
        for (const t of [...pinned, ...active]) {
          if (!seen.has(t.id)) {
            seen.add(t.id);
            merged.push(t);
          }
        }
        data = [...merged, ...completed];
      } else if (statusFilter === 'REGISTERING') {
        let q = supabase
          .from('tournaments')
          .select(fields)
          .eq('status', 'REGISTERING')
          .order('start_time', { ascending: true })
          .limit(50);
        q = applyScope(q).abortSignal(signal);
        const res = await read((readSignal) => q.abortSignal(readSignal));
        data = res.data || [];
        error = res.error;
      } else if (statusFilter === 'RUNNING') {
        let q = supabase
          .from('tournaments')
          .select(fields)
          .eq('status', 'RUNNING')
          .order('start_time', { ascending: true })
          .limit(50);
        q = applyScope(q).abortSignal(signal);
        const res = await read((readSignal) => q.abortSignal(readSignal));
        data = res.data || [];
        error = res.error;
      } else if (statusFilter === 'COMPLETED') {
        let q = supabase
          .from('tournaments')
          .select(fields)
          .eq('status', 'COMPLETED')
          .order('start_time', { ascending: false })
          .limit(50);
        q = applyScope(q).abortSignal(signal);
        const res = await read((readSignal) => q.abortSignal(readSignal));
        data = res.data || [];
        error = res.error;
      }

      if (error) throw error;
      if (!error && data) {
        /* WHICH TOURNAMENTS THIS PLAYER IS ALREADY IN - ONE QUERY, AND THE
           THIRD OUTCOME IS KEPT (2026-09-21).

           `regData?.map(...) || []` folded a FAILED read into an empty list,
           and an empty list reads as "registered for nothing". Every card
           then rendered a live "Register (buy-in)" button at a player who was
           already in, and pressing it is a second entry attempt against real
           money. A read that did not answer is its own outcome and is carried
           as one (CLAUDE.md 10.86 rule 1): `null` here, which is exactly what
           TournamentLobbyCard's `knownRegistration` contract means by "my
           batch query failed, go and look for yourself". */
        let registrations: string[] | null = [];
        if (user?.id) {
          const { data: regData, error: regError } = await read((readSignal) =>
            supabase
              .from('tournament_players')
              .select('tournament_id')
              .eq('user_id', user.id)
              .abortSignal(readSignal)
          );
          if (regError) {
            reportError(regError, 'TournamentLobbyPage.registrationsUnreadable');
            registrations = null;
          } else {
            registrations = (regData ?? []).map((r) => r.tournament_id);
          }
        }

        /* A Diamond Spin advertises the top of the table its creation
           pinned; a board with no Diamond Spin on it asks nothing. */
        if (signal.aborted) return;
        data = await withDiamondSpinCeilings(data);
        if (!isMounted.current) return;

        const board: Tournament[] = data.map((t: any) => ({
          id: t.id,
          format_contract: readTournamentFormat(t),
          name: t.name,
          clubId: t.club_id,
          unionId: t.union_id,
          // hide_club_name (2026-08-22): the owner chose to keep the club off
          // the lobby card and out of club-name search.
          clubName: t.hide_club_name ? '' : (t.clubs as any)?.name || 'Club',
          // The card advertises and charges the TOTAL, not the prize half of
          // the split - buy_in_amount alone understated every price by the fee.
          // totalBuyIn also rounds, so no decimal reaches the lobby.
          buyIn: totalBuyIn(t.buy_in_amount || 0, t.buy_in_fee, t),
          buyInPrize: Number(t.buy_in_amount) || 0,
          buyInFee: Number(t.buy_in_fee) || 0,
          prizePool: Math.round(Number(t.prize_pool) || 0),
          bountyPool: Number(t.bounty_pool) || 0,
          totalRake: Number(t.total_rake) || 0,
          startTime: t.start_time,
          status: t.status,
          currentPlayers: t.current_players || 0,
          maxPlayers: getTournamentEntryCapacity(t),
          satellite_target_id: t.satellite_target_id,
          startingChips: t.starting_chips || 0,
          structureFacts: describeStoredMttStructure(t.blind_structure, t.starting_chips),
          /* `null` (the read failed) is carried through as null rather than
             collapsed to false; the card refuses to guess in that case. */
          isRegistered: registrations === null ? null : registrations.includes(t.id),
          gameType: t.game_type || 'NLH',
          lateRegMins: t.late_reg_mins || 0,
          late_reg_levels: t.late_reg_levels,
          late_reg_mins: t.late_reg_mins,
          rebuy_levels: t.rebuy_levels,
          add_on_available: t.add_on_available,
          addon_from_start: t.addon_from_start,
          addon_period_started_at: t.addon_period_started_at,
          addon_period_ends_at: t.addon_period_ends_at,
          prize_pool_finalized: t.prize_pool_finalized,
          started_at: t.started_at,
          current_level: t.current_level || 0,
          level_started_at: t.level_started_at ?? null,
          blind_structure: t.blind_structure ?? null,
          synchronized_breaks: t.synchronized_breaks ?? null,
          on_break: t.on_break ?? null,
          break_ends_at: t.break_ends_at ?? null,
          is_reentry: t.is_reentry || false,
          addon_levels: t.addon_levels || 1,
          isRebuy: t.is_rebuy || false,
          guaranteedPrize: t.guaranteed_prize || 0,
          variant: t.variant || 'freezeout',
          tournamentType: t.tournament_type || '',
          spinMultiplier: t.spin_multiplier ?? null,
          isBounty: t.is_bounty || t.bounty_amount > 0 || /bounty/i.test(t.name) || false,
          isPko: t.is_pko || /\bpko\b/i.test(t.name) || /progressive\s*k/i.test(t.name) || false,
          isMysteryBounty: t.is_mystery_bounty || /mystery/i.test(t.name) || false,
          bountyAmount: t.bounty_amount || 0,
          isMultiDay: t.is_multi_day || false,
          bigBlindAnte: Boolean(t.big_blind_ante),
          big_blind_ante: t.big_blind_ante ?? null,
          parent_tournament_id: t.parent_tournament_id ?? null,
          flight_number: t.flight_number ?? null,
          day_number: t.day_number ?? null,
          total_days: t.total_days ?? null,
          is_turbo: t.is_turbo ?? null,
          blind_speed: t.blind_speed ?? null,
          isPinned: t.is_pinned || false,
          isNew: t.label_as_new || false,
          isVipOnly: t.is_vip_only || false,
          isAllInOrFold: t.all_in_or_fold || false,
          arena: t.arena,
          diamond_spin_ceiling: t.diamond_spin_ceiling ?? null,
        }));

        /* Only today's top events are pinned; future nightly and weekly
           editions remain ordinary rows (src/lib/featuredOnItsDay.ts). */
        const featuredToday = featuredNow(board, (m) => ({
          pinned: m.isPinned,
          started: hasStarted(m.status),
          startTime: m.startTime ?? null,
          clubId: m.clubId,
          name: m.name,
        }));
        const mapped = board.map((m) =>
          m.isPinned && !featuredToday.has(m) ? { ...m, isPinned: false } : m
        );

        if (signal.aborted) return;
        if (seq !== loadSeqRef.current) return;
        setTournaments(mapped);
        setLoadError(false);
      }
    } catch (error) {
      if (!isMounted.current || controller.signal.aborted || seq !== loadSeqRef.current) return;
      setLoadError(true);
      reportError(error, 'TournamentLobbyPage.Failed_to_load_tournaments');
    }
    if (isMounted.current && seq === loadSeqRef.current) setLoading(false);
  };

  /**
   * Dan 2026-08-25 (binding): "you don't need a secondary confirmation for buy
   * ins" — but you do need ONE, and this surface had NONE.
   *
   * This is the GLOBAL tournament lobby, the busiest register button in the
   * app, and it called `tournamentService.registerPlayer` directly: one tap on
   * a card and the buy-in was gone, no price confirmed, no balance shown, no
   * way back. The hook was already imported at the top of this file and its
   * return value was never used — so the page LOOKED wired to the shared path
   * and was not.
   *
   * It now goes through `useTournamentRegistration`, which is the only thing
   * that shows the Sign Up card, and which also handles the re-entrancy guard
   * (a double-tapped card used to debit twice) and the post-registration seat
   * lookup. The list refresh stays, as the hook's onSuccess.
   */
  const handleRegister = async (tournamentId: string) => {
    if (!user?.id) return;
    const t = tournamentsRef.current.find((x) => x.id === tournamentId);
    if (!t) {
      toast.error('That Tournament Is No Longer Listed');
      return;
    }
    if (isTournamentEntryUnavailable(t, t.currentPlayers)) {
      toast.error('Tournament entry is unavailable');
      return;
    }
    await registerMtt(
      {
        id: t.id,
        name: t.name,
        // This page's row shape is camelCase and carries the split separately
        // from the rounded total — see `buyInPrize` / `buyInFee` above.
        buy_in_amount: t.buyInPrize,
        buy_in_fee: t.buyInFee,
        bounty_amount: t.isBounty ? t.bountyAmount || 0 : 0,
        is_pko: !!t.isPko,
        is_mystery_bounty: !!t.isMysteryBounty,
        start_time: t.startTime,
        startsWhenFull: tournamentStartsWhenFull(t),
        club_id: t.clubId ?? null,
        union_id: t.unionId ?? null,
        // The hook derives late-registration from status — one definition for
        // every surface, because five hand-rolled copies all missed LATE_REG.
        status: t.status,
      },
      () => loadTournaments()
    );
  };

  /* NOTHING ON THIS PAGE CALLS THIS TODAY, AND IT IS NOT DEAD CODE TO DELETE
     ON SIGHT (read before removing, 2026-09-21).

     The card's Unregister plate navigates to `/tournaments/:id` on purpose -
     leaving a tournament moves money (a wallet refund or a ticket back), and
     the details page is where a player sees which, with a confirmation. So the
     one-tap path was deliberately removed from the board and this handler was
     left behind.

     It is still named by `tests/unit/tournamentTicketUnregisterSurfaces.test.ts`,
     which lists this file among the surfaces that must report the COMMITTED
     rail rather than assuming which one paid, and that assertion is satisfied
     by `tournamentUnregisterSuccessText` below. (The same law also forbids the
     hard-coded sentence that assumes the wallet. It is not repeated here: that
     law greps this file, so quoting the banned phrase in a comment turns it
     red - which is exactly what the first draft of this note did.) Deleting
     the handler means removing this file from that list in the same commit,
     with the reason, and that is a change to a money-copy law's subject rather
     than a tidy-up. If the board is ever given a direct unregister again, this
     is the shape it takes. Either way it is a decision, not a lint fix. */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const handleUnregister = async (tournamentId: string) => {
    if (!user?.id) return;
    try {
      const result = await tournamentService.unregisterPlayer(tournamentId, user.id);
      toast.success(tournamentUnregisterSuccessText(result));
      loadTournaments();
    } catch (error) {
      reportError(error, 'TournamentLobbyPage.Unregistration_failed');
      const msg = (error as Error).message || 'Unknown error';
      toast.error(`Unregistration failed: ${msg}`);
    }
  };

  const filteredTournaments = tournaments
    .filter((t) => {
      // Text search
      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        if (
          !(t.name || '').toLowerCase().includes(query) &&
          !(t.clubName || '').toLowerCase().includes(query)
        ) {
          return false;
        }
      }
      // Smart filter pill
      if (activeSmartFilter !== 'all' && !matchesSmartFilter(t, activeSmartFilter)) {
        return false;
      }
      // Type filter
      if (typeFilter !== 'all') {
        switch (typeFilter) {
          case 'mtt':
            return isUnlimitedTournamentFormat(t) && !t.isBounty && !t.isPko && !t.isMysteryBounty;
          case 'sng':
            return getTournamentFormatKind(t) === 'sng';
          case 'spin':
            return getTournamentFormatKind(t) === 'spin';
          case 'bounty':
            return t.isBounty && !t.isPko && !t.isMysteryBounty;
          case 'pko':
            return t.isPko;
          case 'mystery':
            return t.isMysteryBounty;
          default:
            return false;
        }
      }
      return true;
    })
    .sort((a, b) => {
      // Pinned tournaments always first
      if (a.isPinned && !b.isPinned) return -1;
      if (!a.isPinned && b.isPinned) return 1;
      // Then by status priority: RUNNING > REGISTERING > ANNOUNCED > COMPLETED
      const statusPriority: Record<string, number> = {
        RUNNING: 0,
        // Multi-day, between days: under way, just below the events dealing.
        BAGGED: 1,
        REGISTERING: 2,
        ANNOUNCED: 3,
        COMPLETED: 4,
        CANCELLED: 5,
      };
      const aPriority = statusPriority[a.status] ?? 6;
      const bPriority = statusPriority[b.status] ?? 6;
      if (aPriority !== bPriority) return aPriority - bPriority;
      // Then by start time
      return new Date(a.startTime).getTime() - new Date(b.startTime).getTime();
    });

  const groupedTournaments = useMemo(() => {
    const seriesEntries = groupMultiFlightSeries(filteredTournaments);
    return seriesEntries
      .reduce(
        (acc, entry) => {
          const lead = entry.kind === 'series' ? entry.tournaments[0] : entry.tournament;
          const group = tournamentLobbyTimeGroup(lead.startTime);
          const entryCount = entry.kind === 'series' ? entry.tournaments.length : 1;
          const existing = acc.find((g) => g.label === group.label);
          if (existing) {
            existing.entries.push(entry);
            existing.count += entryCount;
          } else {
            acc.push({ ...group, entries: [entry], count: entryCount });
          }
          return acc;
        },
        [] as Array<{
          label: string;
          order: number;
          count: number;
          entries: TournamentSeriesEntry<Tournament>[];
        }>
      )
      .sort((a, b) => a.order - b.order);
  }, [filteredTournaments]);

  /* Multi-day cards: read the stage view for the BAGGED rows only, and only
     when the multi-day capability is available. No plan, no line. */
  const stageViews = useTournamentStageViews(
    tournaments.filter((t) => t.status === 'BAGGED').map((t) => t.id)
  );
  const stageNoteFor = (id: string) => {
    const view = stageViews[id];
    if (!view) return undefined;
    return {
      headline: dayCompleteLabel(view.currentStage?.dayNo),
      next: view.nextStart
        ? nextDayStartsLabel(
            view.nextStart.dayNo,
            view.nextStart.scheduledStartUtc,
            view.nextStart.timeZone
          )
        : null,
    };
  };

  const upcomingCount = tournaments.filter((t) =>
    ['ANNOUNCED', 'REGISTERING'].includes(t.status)
  ).length;
  const runningCount = tournaments.filter((t) => t.status === 'RUNNING').length;

  const renderTournamentCard = (tournament: Tournament) => (
    <div key={tournament.id} className={styles.fadeInUp}>
      <TournamentLobbyCard
        unframed
        tournament={{
          id: tournament.id,
          format_contract: tournament.format_contract,
          name: tournament.name,
          club_id: tournament.clubId,
          union_id: tournament.unionId ?? null,
          type:
            getTournamentFormatKind(tournament) === 'sng'
              ? 'sng'
              : getTournamentFormatKind(tournament) === 'spin'
                ? 'spin'
                : tournament.isMysteryBounty
                  ? 'mystery'
                  : tournament.isPko
                    ? 'pko'
                    : tournament.isBounty
                      ? 'bounty'
                      : 'mtt',
          buyIn: tournament.buyIn,
          buyInLabel: formatBuyInShort(tournament.buyInPrize, tournament.buyInFee, tournament),
          prizePool: tournament.prizePool,
          bountyPool: tournament.bountyPool,
          totalRake: tournament.totalRake,
          maxPlayers: tournament.maxPlayers,
          registeredPlayers: tournament.currentPlayers,
          startsAt: tournament.startTime,
          startsWhenFull: tournamentStartsWhenFull(tournament),
          status:
            tournament.status === 'COMPLETED'
              ? 'finished'
              : tournament.status === 'ANNOUNCED'
                ? 'registering'
                : tournament.status === 'REGISTERING'
                  ? 'registering'
                  : tournament.status === 'RUNNING'
                    ? 'running'
                    : tournament.status === 'BAGGED'
                      ? 'bagged'
                      : 'cancelled',
          blindStructure: tournament.structureFacts.speedLabel ?? 'Unconfirmed',
          structureFacts: tournament.structureFacts,
          blind_structure: tournament.blind_structure ?? null,
          level_started_at: tournament.level_started_at ?? null,
          synchronized_breaks: tournament.synchronized_breaks ?? null,
          on_break: tournament.on_break ?? null,
          break_ends_at: tournament.break_ends_at ?? null,
          gameType: tournament.gameType,
          startingChips: tournament.startingChips,
          lateRegMins: tournament.lateRegMins,
          late_reg_levels: tournament.late_reg_levels,
          late_reg_mins: tournament.late_reg_mins,
          rebuy_levels: tournament.rebuy_levels,
          add_on_available: tournament.add_on_available,
          addon_from_start: tournament.addon_from_start,
          addon_period_started_at: tournament.addon_period_started_at,
          addon_period_ends_at: tournament.addon_period_ends_at,
          prize_pool_finalized: tournament.prize_pool_finalized,
          current_level: tournament.current_level,
          started_at: tournament.started_at,
          /* The Spin rule's own inputs: `spinReveal` needs the
             format and the state to decide whether the wheel has
             turned, and the card prints the ladder ceiling until
             it has. */
          variant: tournament.variant,
          tournament_type: tournament.tournamentType,
          spin_multiplier: tournament.spinMultiplier,
          arena: tournament.arena,
          diamond_spin_ceiling: tournament.diamond_spin_ceiling,
          isRebuy: tournament.isRebuy,
          guaranteedPrize: tournament.guaranteedPrize,
          satellite_target_id: tournament.satellite_target_id,
          isBounty: tournament.isBounty,
          isPko: tournament.isPko,
          isMysteryBounty: tournament.isMysteryBounty,
          bountyAmount: tournament.bountyAmount,
          isMultiDay: tournament.isMultiDay,
          big_blind_ante: tournament.big_blind_ante ?? null,
          bigBlindAnte: tournament.bigBlindAnte,
          parent_tournament_id: tournament.parent_tournament_id ?? null,
          flight_number: tournament.flight_number ?? null,
          day_number: tournament.day_number ?? null,
          total_days: tournament.total_days ?? null,
          is_turbo: tournament.is_turbo ?? null,
          blind_speed: tournament.blind_speed ?? null,
          isPinned: tournament.isPinned,
          isNew: tournament.isNew,
          isVipOnly: tournament.isVipOnly,
          isAllInOrFold: tournament.isAllInOrFold,
        }}
        /* THE ANSWER IS ALREADY IN HAND (2026-09-21). The page
           reads every one of this player's registrations in ONE
           query above. Not passing it made each card run its own
           `tournament_players` lookup on mount - on a 72-hour
           board that is twenty to forty extra round trips per
           load, for a question already answered. The card's own
           header says this; the lobby is simply the surface that
           never got wired to it. */
        knownRegistration={tournament.isRegistered}
        stageNote={stageNoteFor(tournament.id)}
        onRegister={() => handleRegister(tournament.id)}
      />
    </div>
  );

  return (
    <div className={styles.page} data-arena-surface="play">
      <CasinoSurfaceHeader
        title="Tournament Command"
        description="Discover Scheduled Fields, Inspect Live Events, And Enter Registration Through The Existing Tournament Service And Server-Authoritative Buy-In Flow."
        status="TOURNAMENT NETWORK // LIVE"
        metrics={[
          { label: 'Upcoming', value: upcomingCount, tone: 'attention' },
          { label: 'Live Now', value: runningCount, tone: 'live' },
        ]}
      />
      {/* ── THE BOARD (#ClubArenaConsole, 2026-09-20). The casino header above
          is the route family's pinned anchor and already carries the three
          counts, so the quick-stats strip that repeated them is gone. What a
          player does here - search, and narrow by state and by format - sits
          on the spade master: the search field is the one drawn control (the
          art paints no field), and every filter is a lit word on the glass,
          the chosen one white, the rest muted. Nothing is a pill. */}
      <SpadeConsole
        as="section"
        className={styles.board}
        eyebrow="Tournament Lobby"
        title="Find Your Game"
        pill={`${filteredTournaments.length}`}
        pillInk="blue"
        foot="foot"
      >
        <label className={styles.searchField} htmlFor="tournament-lobby-search">
          <span className="sc-label sc-ink--blue">Search</span>
          <input
            id="tournament-lobby-search"
            type="search"
            placeholder="Search Tournaments..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className={styles.searchInput}
          />
        </label>

        <nav className={styles.filters} aria-label="Filter By State">
          {(['all', 'upcoming', 'REGISTERING', 'RUNNING', 'COMPLETED'] as TournamentStatus[]).map(
            (status) => (
              <button
                key={status}
                type="button"
                aria-pressed={statusFilter === status}
                className={`${styles.filter} ${
                  statusFilter === status ? 'sc-ink--white' : 'sc-ink--muted'
                }`}
                onClick={() => setStatusFilter(status as TournamentStatus)}
              >
                {status === 'all'
                  ? 'All'
                  : status === 'upcoming'
                    ? 'Upcoming'
                    : status === 'REGISTERING'
                      ? 'Registering'
                      : status === 'RUNNING'
                        ? 'Live'
                        : 'Completed'}
              </button>
            )
          )}
        </nav>

        <nav className={styles.filters} aria-label="Filter By Format">
          {(
            ['all', 'mtt', 'sng', 'spin', 'bounty', 'pko', 'mystery'] as TournamentTypeFilter[]
          ).map((tf) => (
            <button
              key={tf}
              type="button"
              aria-pressed={typeFilter === tf}
              className={`${styles.filter} ${typeFilter === tf ? 'sc-ink--white' : 'sc-ink--muted'}`}
              onClick={() => setTypeFilter(tf as TournamentTypeFilter)}
            >
              {tf === 'all'
                ? 'All Types'
                : tf === 'mtt'
                  ? 'MTT'
                  : tf === 'sng'
                    ? 'SNG'
                    : tf === 'spin'
                      ? 'Spin'
                      : tf === 'bounty'
                        ? 'Bounty'
                        : tf === 'pko'
                          ? 'PKO'
                          : 'Mystery'}
            </button>
          ))}
        </nav>

        <nav className={styles.smartFilters} aria-label="Smart Filters">
          {TOURNAMENT_SMART_FILTERS.map((filter) => {
            const active = activeSmartFilter === filter.id;
            return (
              <button
                key={filter.id}
                type="button"
                aria-pressed={active}
                data-testid={`smart-filter-${filter.id}`}
                className={`${styles.smartFilterPill} ${active ? styles.smartFilterPillActive : ''}`}
                onClick={() => setSmartFilter(filter.id)}
              >
                {filter.label}
              </button>
            );
          })}
        </nav>
      </SpadeConsole>

      {/* Tournament List */}
      <div className={styles.tournamentList}>
        {loading ? (
          <div className={styles.skeletonGrid}>
            {[1, 2, 3, 4].map((i) => (
              <CardSkeleton key={i} hasImage={false} lines={4} />
            ))}
          </div>
        ) : loadError ? (
          <SpadeConsole
            as="section"
            className={styles.board}
            eyebrow="Tournament Lobby"
            title="Tournament List Unavailable"
            foot="foot"
          >
            <p className={`sc-copy sc-copy--center ${styles.emptyCopy}`}>
              The Tournament List Could Not Be Loaded
            </p>
            <p className={styles.emptyWay}>
              <button
                type="button"
                className={`${styles.link} sc-ink--blue`}
                onClick={() => loadTournaments()}
              >
                Retry
              </button>
            </p>
          </SpadeConsole>
        ) : filteredTournaments.length === 0 ? (
          <SpadeConsole
            as="section"
            className={styles.board}
            eyebrow="Tournament Lobby"
            title="Nothing Scheduled"
            pill="0"
            pillInk="muted"
            foot="foot"
          >
            <p className={`sc-copy sc-copy--center ${styles.emptyCopy}`}>No Tournaments Found</p>
            {clubId && !isInUnion && (
              /* 2026-08-27: this linked to /clubs/:id/create-tournament, a
                 route that has never existed — the button 404'd into the
                 catch-all. The create-table picker is the real entry: its
                 SNG/MTT tabs build tournaments. One action, so it is a lit
                 word on the glass, never a lone plate. */
              <p className={styles.emptyWay}>
                <Link
                  to={`/clubs/${clubId}/create-table`}
                  className={`${styles.link} sc-ink--blue`}
                >
                  Create Tournament
                </Link>
              </p>
            )}
          </SpadeConsole>
        ) : (
          groupedTournaments.map((group) => (
            <section key={group.label} aria-labelledby={`tl-window-${group.order}`}>
              {/* An engraved rule with the window printed on it, not a bar.
                  It is a real heading: a player running a screen reader down a
                  seventy-two-hour board has no other way to tell where one
                  window ends and the next begins, and the bare number beside
                  it read as "Now 1" with nothing to say what the 1 counted. */}
              <div className={styles.groupHeader}>
                <h2
                  id={`tl-window-${group.order}`}
                  className={`${styles.groupLabel} sc-label sc-ink--blue`}
                >
                  {group.label}
                </h2>
                <span
                  className={`${styles.groupCount} sc-label sc-ink--muted`}
                  aria-label={`${group.count} ${group.count === 1 ? 'Tournament' : 'Tournaments'}`}
                >
                  {group.count}
                </span>
              </div>

              {/* Tournaments and Multi-Flight Series in Group */}
              {group.entries.map((entry) =>
                entry.kind === 'standalone' ? (
                  renderTournamentCard(entry.tournament)
                ) : (
                  <div
                    key={entry.seriesKey}
                    className={styles.seriesGroup}
                    data-testid="tournament-series-group"
                  >
                    <div className={styles.seriesHeader}>
                      <h3 className={`${styles.seriesTitle} sc-label sc-ink--gold`}>
                        {entry.seriesName}
                      </h3>
                      <span className={`${styles.seriesMeta} sc-label sc-ink--blue`}>
                        {`${entry.tournaments.length} Flights`}
                      </span>
                    </div>
                    <div className={styles.seriesFlights}>
                      {entry.tournaments.map((flight) => renderTournamentCard(flight))}
                    </div>
                  </div>
                )
              )}
            </section>
          ))
        )}
      </div>
      <MidwayMttServerUpdateModal
        isOpen={showMttUpdateModal && mttStartHold.blocked}
        message={mttStartHold.popupMessage}
        onClose={() => setShowMttUpdateModal(false)}
      />
    </div>
  );
}
