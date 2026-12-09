import { isRetiredTournament } from '../lib/retiredTournamentVisibility';
import { payoutSharePercent } from '../utils/tournamentPrizeFunding';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import type { FollowTournamentPlayer } from '../utils/followTournamentPlayer';
import { usePlayerPreference } from '../hooks/usePlayerPreference';
/**
 * ♠ CLUB ARENA — Tournament Lobby Page
 * Register and view upcoming tournaments
 */

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { isClubStaff } from '../types/clubRoles';
import { useParams, Link, useNavigate } from 'react-router-dom';
import {
  tournamentService,
  tournamentUnregisterSuccessText,
  type TournamentWithArena,
} from '../services/TournamentService';
import {
  tournamentEntryWindowOpen,
  type TournamentEntryWindowRow,
} from '../utils/tournamentEntryWindow';
import {
  getTournamentEntryCapacity,
  getTournamentFormatKind,
  isTournamentEntryUnavailable,
  tournamentStartsWhenFull,
} from '../utils/tournamentPresentation';
import { formatPrizeAtUnit, moneySuffixAtUnit, moneyWordAtUnit } from '../utils/format';
import { CHIP_UNIT_CENTS, normalizeUnitCents } from '../../server/src/tournament/tournamentUnit';
import type { Tournament } from '../types/database.types';
import CreateTournamentModal from '../components/club/CreateTournamentModal';
import './TournamentPage.css';
import '../components/ops/ArenaOps.css';
import './TournamentPageArena.css';
import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { useAuthUser } from '../hooks/useAuthUser';
import { tableService } from '../services/TableService';
// Tournament registration and exact wallet-or-ticket returns use TournamentService.
import { useToast } from '../components/common/Toast';
import { resolveClubUUID } from '../utils/clubIdResolver';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import MysteryBountyChest, {
  type MysteryChestData,
} from '../components/tournament/MysteryBountyChest';
import { useAnimationQueue } from '../hooks/useAnimationQueue';
// LOBBY FIX 2026-08-15: the detail pane below showed a STATIC blind chart and
// a payout list and nothing else, no clock, no standings, no tables. All three
// components already existed and worked; two were rendered nowhere in the app.
import { TournamentClock } from '../components/tournament/TournamentClock';
/* RANKING (2026-08-26). The live pane used to mount `TournamentStandings`, a
   second component that fetched its own copy of `tournament_players` and drew
   them as cards. It has been retired: the lobby's Ranking tab is the one board,
   it renders from props, and mounting it here means this pane and the full
   tournament lobby can no longer print two different chip counts for the same
   player. The rows this pane never had - a hero position, the average-stack
   marker, the distance to the money, the click-through to a player's table -
   come with it. */
import RankingTab from '../components/tournament/details/RankingTab';
import {
  satelliteLeftOverLine,
  satelliteNextSeatLine,
  satellitePlanMoney,
  satelliteSeatsLine,
  useSatellitePlanFor,
} from '../components/tournament/details/useSatelliteAwardPlan';
import {
  effectivePlaceLadderPool,
  placePrize,
  resolvePayoutStructure,
  tournamentRowUnitCents,
  type NormalisedBlindLevel,
  type TournamentTable,
} from '../components/tournament/details/types';
import { useTournamentEntries } from '../hooks/useTournamentEntries';
import { blindLevelMinutes } from '../components/lobby/tournamentFigures';
import { reportError } from '../utils/errorReporter';
import { platformFrozenMessage } from '../utils/platformFrozen';
import { openTableAsObserver } from '../utils/observeTable';
import { spinMultiplierLabel } from '../utils/spinReveal';
import { useMysteryBounty } from '../hooks/useMysteryBounty';
import MysteryBountyPanel from '../components/tournament/MysteryBountyPanel';
import {
  activationStatusLine,
  formatCents,
  topBountyCents,
} from '../services/MysteryBountyService';
// WHOLE-NUMBER TOURNAMENT MONEY (Dan 2026-08-20). Every buy-in / fee / prize
// figure on this page renders through these, never as a raw column value.
// A figure that is a TERM OF WHAT THE SERVER CHARGES (buy-in, rebuy, add-on,
// bounty) stays exact; browsing figures - pools, stacks, prize previews - go
// through compactChips, which is the lobby rule Dan set on 2026-09-08.
import { formatBuyIn, money, moneyExact, totalBuyIn } from '../utils/buyIn';
import { compactChips, ordinal } from '../utils/format';
import { type ConsoleInk } from '../components/console/SpadeConsole';
import { ClubPageSection } from '../components/club/ClubPageSection';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { relayTournamentEvent } from '../services/tournamentEventBridge';
import { useTournamentRegistration } from '../hooks/useTournamentRegistration';
import { gameInviteText, shareLink, tournamentShareUrl } from '../lib/share';
import { useTournamentSenderInviteCode } from '../hooks/useSenderInviteCode';
import { ShareLinkFallback } from '../components/common/ShareLinkFallback';
import { InviteLinkIcon } from '../components/table/TableMenuIcons';
import { uuid } from '../utils/uuid';
import { DAY_COMPLETE_LABEL, isBaggedStatus } from '../utils/multiDaySchedule';
import { featuredNow, hasStarted } from '../lib/featuredOnItsDay';

type TournFilter = 'all' | 'freeroll' | 'micro' | 'highroller';

/**
 * Is late registration still open on a RUNNING tournament?
 *
 * Dan 2026-08-21 (item 3): "it's showing users with more chips than they start
 * with even though the tournament hasn't started yet." It HAD started — the
 * badge just said REGISTERING because the row was still taking entries, so the
 * live clock and the real chip counts underneath it read as a contradiction.
 * A tournament in late registration is running; it is not un-started, and the
 * two states now carry different labels.
 *
 * Levels take precedence over minutes when the tournament defines both, because
 * that is how the engine closes the window.
 */
function isLateRegOpen(t: TournamentEntryWindowRow): boolean {
  return tournamentEntryWindowOpen(t, Date.now());
}

// Default fallback for unauthed (shouldn't happen in real app)
const GUEST_USER = { id: 'guest', username: 'Guest' };

/** How often a visible club tournament list re-reads itself. */
const CLUB_TOURNAMENT_LIST_REFRESH_MS = 30_000;

export default function TournamentPage() {
  const { register: registerMtt, isRegistering: isRegisteringMtt } = useTournamentRegistration();

  useEffect(() => {
    document.title = 'Tournaments | Smarter Poker';
  }, []);

  const { clubId, tournamentId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuthUser();
  // Mystery-bounty reveals seen from the lobby. Queued for the same reason the
  // table queues them: one broadcast per elimination, and a multi-way all-in
  // produces several within milliseconds.
  const lobbyChestQueue = useAnimationQueue<MysteryChestData>();
  const lobbyChest = lobbyChestQueue.current;
  const toast = useToast();
  const currentUser = user || GUEST_USER;

  const [tournamentRows, setTournaments] = useState<Tournament[]>([]);
  const tournaments = useMemo(
    () => tournamentRows.filter((row) => !isRetiredTournament(row.id)),
    [tournamentRows]
  );
  const [selectedTournamentRow, setSelectedTournament] = useState<TournamentWithArena | null>(null);
  const selectedTournament = isRetiredTournament(selectedTournamentRow?.id)
    ? null
    : selectedTournamentRow;
  // A new visit owns its completions, including A -> B -> A navigation.
  const selectionKey = `${clubId}:${currentUser.id}:${selectedTournament?.id ?? ''}`;
  const selectionRef = useRef({ key: selectionKey, controller: new AbortController() });
  if (selectionRef.current.key !== selectionKey) {
    selectionRef.current = { key: selectionKey, controller: new AbortController() };
  }
  const selectionOwner = selectionRef.current;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (selectionOwner.controller.signal.aborted) selectionOwner.controller = new AbortController();
    return () => selectionOwner.controller.abort();
  }, [selectionOwner]);
  const ownsSelection = (owner: typeof selectionOwner) =>
    mountedRef.current && selectionRef.current === owner && !owner.controller.signal.aborted;
  const refreshSelectedTournament = async (owner: typeof selectionOwner, id: string) => {
    if (!ownsSelection(owner)) return;
    try {
      const updated = await runWithRequestDeadline(
        (signal) => tournamentService.getTournament(id, { throwOnError: true, signal }),
        { signal: owner.controller.signal }
      );
      if (!ownsSelection(owner)) return;
      if (!updated) throw new Error('Tournament refresh unavailable');
      setSelectedTournament(updated);
      setTournaments((previous) => previous.map((row) => (row.id === id ? updated : row)));
    } catch (error) {
      if (!ownsSelection(owner)) return;
      reportError(error, 'TournamentPage.refreshSelectedTournament');
      toast.error('Tournament Details Could Not Be Refreshed.');
    }
  };
  /** Tables in the selected RUNNING tournament (see the live pane below). */
  const [tableRows, setTableRows] = useState<
    Array<{
      id: string;
      name: string | null;
      status: string | null;
      current_players: number | null;
      max_players: number | null;
      small_blind: number | null;
      big_blind: number | null;
    }>
  >([]);
  const [tableOwner, setTableOwner] = useState<typeof selectionOwner | null>(null);
  const [tableReadState, setTableReadState] = useState<'loading' | 'ready' | 'unknown'>('loading');
  const tourneyTables = tableOwner === selectionOwner ? tableRows : [];
  const tablesState = tableOwner === selectionOwner ? tableReadState : 'loading';
  const [filter, setFilter] = usePlayerPreference<TournFilter>('TournamentPage:filter', 'all');
  const [isLoading, setIsLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [isRegistered, setIsRegistered] = useState(false);
  const [inviteFallbackUrl, setInviteFallbackUrl] = useState('');

  useEffect(() => {
    setInviteFallbackUrl('');
  }, [selectedTournament?.id]);

  /* The invite link carries the sender's club code (2026-11-22), read when a
     tournament is selected so the tap goes straight to the share sheet. */
  const selectedInviteCode = useTournamentSenderInviteCode(
    {
      tournamentId: selectedTournament?.id,
      clubId: selectedTournament?.club_id,
      unionId: selectedTournament?.union_id,
    },
    user?.id
  );
  const handleInviteSelectedTournament = useCallback(async () => {
    if (!selectedTournament?.id) return;
    const url = tournamentShareUrl(selectedTournament.id, { inviteCode: selectedInviteCode });
    setInviteFallbackUrl('');
    const outcome = await shareLink({
      source: 'TournamentPage.inviteToGame',
      title: selectedTournament.name || 'Tournament',
      text: gameInviteText(selectedTournament.name),
      url,
    });
    if (outcome === 'copied') toast.success('Game Invite Link Copied');
    else if (outcome === 'shared') toast.success('Game Invite Link Shared');
    else if (outcome === 'failed') setInviteFallbackUrl(url);
  }, [selectedTournament?.id, selectedTournament?.name, toast, selectedInviteCode]);
  const membershipRevision = useRef(0);
  const [isOwner, setIsOwner] = useState(false);
  const [isInUnion, setIsInUnion] = useState(false);
  const [canRebuyNow, setCanRebuyNow] = useState(false);
  const [canAddOnNow, setCanAddOnNow] = useState(false);
  const addOnEligibilityRevision = useRef(0);
  const [processingOwner, setProcessingOwner] = useState<object | null>(null);
  const processingRef = useRef<{ owner: typeof selectionOwner; token: object } | null>(null);
  const isProcessingRebuy =
    processingRef.current?.owner === selectionOwner &&
    processingOwner === processingRef.current.token;
  const [unregisteringOwner, setUnregisteringOwner] = useState<object | null>(null);
  const unregisteringRef = useRef<{ owner: typeof selectionOwner; token: object } | null>(null);
  const isUnregistering =
    unregisteringRef.current?.owner === selectionOwner &&
    unregisteringOwner === unregisteringRef.current.token;
  const [startingOwner, setStartingOwner] = useState<object | null>(null);
  const startingRef = useRef<{ owner: typeof selectionOwner; token: object } | null>(null);
  const isStarting =
    startingRef.current?.owner === selectionOwner && startingOwner === startingRef.current.token;
  const [joiningOwner, setJoiningOwner] = useState<object | null>(null);
  const joiningRef = useRef<{ owner: typeof selectionOwner; token: object } | null>(null);
  const isJoiningTable =
    joiningRef.current?.owner === selectionOwner && joiningOwner === joiningRef.current.token;
  /** One immutable token for one visible rebuy offer. A failed request keeps
   * this token so a retry can only replay the same purchase. */
  const rebuyPromptTokenRef = useRef<{ owner: typeof selectionOwner; token: string } | null>(null);
  const beginRebuyPrompt = useCallback((): string => {
    if (rebuyPromptTokenRef.current?.owner === selectionRef.current)
      return rebuyPromptTokenRef.current.token;
    const token = uuid();
    rebuyPromptTokenRef.current = { owner: selectionRef.current, token };
    return token;
  }, []);
  const endRebuyPrompt = useCallback(() => {
    rebuyPromptTokenRef.current = null;
  }, []);
  const selectedTournamentRef = useRef<TournamentWithArena | null>(null);
  const [visibleTournaments, setVisibleTournaments] = useState<Set<string>>(new Set());

  /**
   * MYSTERY BOUNTY (sections 10, 31 to 36, 68, 73) for whichever event is open
   * in the detail pane. Enabled only for a mystery event, so browsing the lobby
   * costs nothing for every other format.
   */
  const selectedIsMystery = Boolean((selectedTournament as any)?.is_mystery_bounty);
  const mysteryBounty = useMysteryBounty(selectedTournament?.id ?? null, selectedIsMystery);
  /**
   * Mirror of `visibleTournaments` for the stagger effect below to read without
   * taking a dependency on it — depending on the state it also SETS is how that
   * effect would re-enter itself on every card it reveals.
   */
  const visibleTournamentsRef = useRef<Set<string>>(new Set());
  visibleTournamentsRef.current = visibleTournaments;

  /**
   * Dan 2026-08-21 (item 1): the other half of "the page is glitching and
   * restarting over and over."
   *
   * `getTournaments` returns a brand-new array of brand-new objects every call,
   * so `setTournaments(data)` re-rendered the entire list even when not one
   * displayed value had changed — and this page refetches on EVERY realtime row
   * change for the club, on a 20s poll, and on tab focus. With dozens of live
   * tournaments writing `current_level` and `level_started_at` constantly, that
   * was a full list re-render every couple of seconds.
   *
   * Compare on the fields the list actually renders and keep the previous array
   * identity when they match. React then skips the re-render, the stagger
   * effect above sees no change, and the cards hold still.
   */
  const tournamentSignature = (list: Tournament[]): string =>
    list
      .map((t) =>
        [
          t.id,
          t.status,
          t.current_players,
          t.max_players,
          t.prize_pool,
          t.buy_in_amount,
          t.buy_in_fee,
          t.start_time,
          t.current_level,
          t.variant,
          t.tournament_type,
          t.spin_multiplier,
          JSON.stringify(t.payout_structure),
        ].join(':')
      )
      .join('|');

  const applyTournaments = useCallback((data: Tournament[]) => {
    setTournaments((prev) =>
      tournamentSignature(prev) === tournamentSignature(data) ? prev : data
    );
  }, []);

  selectedTournamentRef.current = selectedTournament;

  // Opening an offer mints its token before the player confirms. Closing it or
  // changing its player/tournament identity retires that token first.
  useEffect(() => {
    endRebuyPrompt();
    if (canRebuyNow) beginRebuyPrompt();
  }, [canRebuyNow, selectedTournament?.id, currentUser.id, beginRebuyPrompt, endRebuyPrompt]);

  // Check club ownership
  useEffect(() => {
    let isMounted = true;
    async function checkOwnership() {
      if (!clubId || !currentUser.id || currentUser.id === 'guest') {
        setIsOwner(false);
        return;
      }
      try {
        const resolvedId = await resolveClubUUID(clubId);
        const { data, error } = await supabase
          .from('club_members')
          .select('role')
          .eq('club_id', resolvedId)
          .eq('user_id', currentUser.id)
          .maybeSingle();

        if (!isMounted) return;
        setIsOwner(isClubStaff(data?.role));
      } catch (e) {
        reportError(e, 'TournamentPage.checkOwnership');
        if (isMounted) setIsOwner(false);
      }
    }
    checkOwnership();
    return () => {
      isMounted = false;
    };
  }, [clubId, currentUser.id]);

  // Check if club is in a union (unions manage their own tournaments)
  useEffect(() => {
    if (!clubId) return;
    let isMounted = true;
    (async () => {
      try {
        const resolvedId = await resolveClubUUID(clubId);
        const { data, error } = await supabase
          .from('union_clubs')
          .select('union_id')
          .eq('club_id', resolvedId)
          .limit(1)
          .maybeSingle();
        if (!isMounted) return;
        if (!error && data) setIsInUnion(true);
      } catch (e) {
        reportError(e, 'TournamentPage.async');
        // Query error — fail-open
      }
    })();
    return () => {
      isMounted = false;
    };
  }, [clubId]);

  // Load tournaments
  const loadingRef = useRef(false);

  // ── CRITICAL: Reset per-club state when navigating between clubs ──
  useEffect(() => {
    setSelectedTournament(null);
    setShowCreateModal(false);
    setIsRegistered(false);
    setIsOwner(false);
    setIsInUnion(false);
    setCanRebuyNow(false);
    setCanAddOnNow(false);
    processingRef.current = null;
    setProcessingOwner(null);
    unregisteringRef.current = null;
    setUnregisteringOwner(null);
    startingRef.current = null;
    setStartingOwner(null);
    joiningRef.current = null;
    setJoiningOwner(null);
    setVisibleTournaments(new Set());
    loadingRef.current = false;
  }, [clubId]);
  useEffect(() => {
    let isMounted = true;
    async function loadTournaments() {
      if (!clubId) return;
      if (loadingRef.current) return;
      loadingRef.current = true;
      if (isMounted) setIsLoading(true);
      try {
        // SWR: show cached tournaments instantly
        const swrKey = `tourn_cache_${clubId}`;
        try {
          const cached = sessionStorage.getItem(swrKey);
          if (cached) {
            const c = JSON.parse(cached);
            if (Array.isArray(c)) {
              setTournaments(c);
              setIsLoading(false);
            }
          }
        } catch (e) {
          reportError(e, 'TournamentPage.loadTournaments');
          /* corrupt cache */
        }

        const data = await tournamentService.getTournaments(clubId);
        if (!isMounted) return;
        applyTournaments(data);

        // SWR: cache successful fetch
        try {
          sessionStorage.setItem(swrKey, JSON.stringify(data.slice(0, 20)));
        } catch {
          /* storage full */
        }

        if (tournamentId) {
          const tourn = data.find((t) => t.id === tournamentId);
          if (tourn) setSelectedTournament(tourn);
        }
      } catch (error) {
        reportError(error, 'TournamentPage.Failed_to_load_tournaments');
      } finally {
        loadingRef.current = false;
        if (isMounted) setIsLoading(false);
      }
    }
    loadTournaments();
    return () => {
      isMounted = false;
    };
  }, [clubId, tournamentId]);

  /**
   * Stagger the cards in — ONCE per card, not once per data refresh.
   *
   * Dan 2026-08-21 (second batch, item 1): "the page is glitching and
   * restarting over and over."
   *
   * This effect was the restart. It depended on the `tournaments` ARRAY, and
   * `setTournaments` is called with a freshly-fetched array on every realtime
   * `postgres_changes` event for the club, on a 20s poll, and on tab focus. A
   * RUNNING tournament writes `current_level`, `level_started_at`, `prize_pool`
   * and `current_players` continuously, and there were 31 of them running under
   * this club — so the identity of `tournaments` changed every couple of
   * seconds. Each time, `setVisibleTournaments(new Set())` wiped every card to
   * invisible and re-ran the whole 60ms-per-card entrance animation. The list
   * blanked and re-dealt itself, over and over, exactly as reported.
   *
   * Two changes: the dependency is now the ID LIST (a stable string, so a
   * refetch that returns the same tournaments is a no-op), and cards are only
   * ADDED to the visible set — nothing that is already on screen is ever taken
   * off it. A genuinely new tournament still animates in; the ones already
   * there stay put.
   */
  const tournamentIdList = useMemo(() => tournaments.map((t) => t.id).join(','), [tournaments]);
  useEffect(() => {
    if (tournaments.length === 0) return;
    const unseen = tournaments.filter((t) => !visibleTournamentsRef.current.has(t.id));
    if (unseen.length === 0) return;
    const timers = unseen.map((tourn, index) =>
      setTimeout(() => {
        setVisibleTournaments((prev) => new Set(prev).add(tourn.id));
      }, index * 60)
    );
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tournamentIdList]);

  // Refresh tournament list when user returns to tab
  useVisibilityRefresh(async () => {
    if (!clubId) return;
    const data = await tournamentService.getTournaments(clubId);
    applyTournaments(data);
    const updated = data.find((t) => t.id === selectedTournamentRef.current?.id);
    if (updated) setSelectedTournament(updated);
  });

  // ── Realtime subscription: live tournament updates ──
  useEffect(() => {
    if (!clubId) return;
    let isMounted = true;
    let acquiredChannel: ReturnType<typeof masterBus.getOrCreateChannel> | null = null;

    const channelKey = `tournament-page-${clubId}`;

    const setupRealtime = async () => {
      const resolvedId = await resolveClubUUID(clubId);
      if (!isMounted) return;

      const channel = masterBus.getOrCreateChannel(channelKey);
      acquiredChannel = channel;
      channel
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'tournaments',
            filter: `club_id=eq.${resolvedId}`,
          },
          (payload) => {
            // Refresh tournaments on any change
            (async () => {
              try {
                const data = await tournamentService.getTournaments(clubId);
                if (!isMounted) return;
                applyTournaments(data);
                // Update selected tournament if it changed
                const updated = data.find((t) => t.id === selectedTournamentRef.current?.id);
                if (updated) setSelectedTournament(updated);
              } catch (error) {
                reportError(error, 'TournamentPage.Failed_to_refresh_tournaments');
              }
            })();
          }
        )
        .subscribe((status: string, err?: Error) => {
          if (status === 'CHANNEL_ERROR') {
            if (err) reportError(err?.message || err, 'TournamentPage._Realtime_channel_error');
          }
          if (status === 'TIMED_OUT') {
            console.warn('[TournamentPage] Realtime channel timed out');
          }
        });
    };

    masterBus.registerChannelFactory?.(channelKey, () => {
      if (isMounted) void setupRealtime();
    });
    setupRealtime().catch((e) => console.warn('[TournamentPage] Realtime setup failed:', e));

    // Refresh profile/wallet when balance changes (e.g., after register/unregister/rebuy)
    const unsubBalance = masterBus.subscribeDebounced(
      'BALANCE_UPDATED',
      () => {
        masterBus.emit('PROFILE_UPDATED', { userId: currentUser.id, updates: {} });
      },
      500
    );

    // ── Ported from World Hub tournaments.js: refresh on cross-page actions ──
    const unsubChipsDistributed = masterBus.subscribeDebounced(
      'CHIPS_DISTRIBUTED',
      async () => {
        try {
          const data = await tournamentService.getTournaments(clubId);
          if (!isMounted) return;
          applyTournaments(data);
        } catch (e) {
          reportError(e, 'TournamentPage.async');
          /* silent */
        }
      },
      500
    );
    const unsubTournamentUpdated = masterBus.subscribeDebounced(
      'TOURNAMENT_UPDATED',
      async () => {
        try {
          const data = await tournamentService.getTournaments(clubId);
          if (!isMounted) return;
          applyTournaments(data);
          const updated = data.find((t) => t.id === selectedTournamentRef.current?.id);
          if (updated) setSelectedTournament(updated);
        } catch (e) {
          reportError(e, 'TournamentPage.find');
          /* silent */
        }
      },
      500
    );

    /* THE LIST IS RE-READ, NOT ONLY HEARD (2026-10-01). `tournaments` left the
       realtime publication on 2026-09-19, so the listener above never fires
       and every card's status, entrants and pool froze at the first read
       until the tab was hidden and shown again. A quiet re-read while the
       page is visible keeps the list true; applyTournaments drops an
       unchanged answer without a render. */
    const listPoll = setInterval(() => {
      if (document.hidden) return;
      void (async () => {
        try {
          const data = await tournamentService.getTournaments(clubId);
          if (!isMounted) return;
          applyTournaments(data);
          const updated = data.find((t) => t.id === selectedTournamentRef.current?.id);
          if (updated) setSelectedTournament(updated);
        } catch (e) {
          reportError(e, 'TournamentPage.list_poll_failed');
        }
      })();
    }, CLUB_TOURNAMENT_LIST_REFRESH_MS);

    return () => {
      isMounted = false;
      clearInterval(listPoll);
      masterBus.removeChannelFactory?.(channelKey);
      if (acquiredChannel) {
        masterBus.removeRegisteredChannel(channelKey, acquiredChannel);
      }
      unsubBalance();
      unsubChipsDistributed();
      unsubTournamentUpdated();
    };
  }, [clubId, currentUser.id]);

  // ─── Sync registration state when selected tournament changes ───
  useEffect(() => {
    const revision = ++membershipRevision.current;
    if (!selectedTournament || !currentUser.id || currentUser.id === 'guest') {
      setIsRegistered(false);
      return;
    }
    let isMounted = true;
    (async () => {
      try {
        const { data } = await supabase
          .from('tournament_players')
          .select('id')
          .eq('tournament_id', selectedTournament.id)
          .eq('user_id', currentUser.id)
          .maybeSingle();
        if (isMounted && revision === membershipRevision.current) setIsRegistered(!!data);
      } catch (e) {
        reportError(e, 'TournamentPage.Registration_sync_error');
      }
    })();
    return () => {
      isMounted = false;
    };
  }, [selectedTournament?.id, currentUser.id]);

  // Register for tournament
  const handleRegister = () => {
    if (
      !selectedTournament ||
      isTournamentEntryUnavailable(selectedTournament, selectedTournament.current_players)
    )
      return;
    registerMtt(
      {
        id: selectedTournament.id,
        name: selectedTournament.name,
        buy_in_amount: selectedTournament.buy_in_amount,
        buy_in_fee: selectedTournament.buy_in_fee,
        /* 2026-08-25 audit: same card everywhere means the same ROWS
           everywhere. Without these the Bounty and Start Time rows silently
           vanished on this surface only. */
        bounty_amount: (selectedTournament as any).is_bounty
          ? (selectedTournament as any).bounty_amount || 0
          : 0,
        is_pko: !!(selectedTournament as any).is_pko,
        is_mystery_bounty: !!(selectedTournament as any).is_mystery_bounty,
        start_time: (selectedTournament as any).start_time ?? null,
        startsWhenFull: tournamentStartsWhenFull(selectedTournament),
        club_id: (selectedTournament as any).club_id ?? null,
        status: selectedTournament.status,
      },
      async () => {
        if (!ownsSelection(selectionOwner)) return;
        membershipRevision.current += 1;
        setIsRegistered(true);
        await refreshSelectedTournament(selectionOwner, selectedTournament.id);
      }
    );
  };

  const handleStart = async () => {
    if (!selectedTournament || !clubId || startingRef.current?.owner === selectionOwner) return;
    const operation = { owner: selectionOwner, token: {} };
    startingRef.current = operation;
    setStartingOwner(operation.token);
    try {
      await tournamentService.startTournament(selectedTournament.id);
      await refreshSelectedTournament(selectionOwner, selectedTournament.id);
    } catch (error) {
      if (ownsSelection(selectionOwner))
        toast.error('Failed to start: ' + (error as Error).message);
    } finally {
      if (startingRef.current === operation) {
        startingRef.current = null;
        if (ownsSelection(selectionOwner)) setStartingOwner(null);
      }
    }
  };

  const handleJoinTable = async () => {
    if (!selectedTournament || !currentUser.id || joiningRef.current?.owner === selectionOwner)
      return;
    const operation = { owner: selectionOwner, token: {} };
    joiningRef.current = operation;
    setJoiningOwner(operation.token);
    try {
      const { data: tables, error: tablesErr } = await supabase
        .from('tables')
        .select('id, status, current_players')
        .eq('tournament_id', selectedTournament.id)
        /* 2026-08-25: soft-deleted tables were eligible to be picked as the
           "featured" one to watch. The house rule everywhere else that reads
           this table filters them out (see UnionGamesPage's table query); this
           one did not, so a deleted row could win the busiest-table sort and
           the Watch button would open a felt that no longer exists.

           `.not('is_deleted', 'is', true)` rather than `.eq(..., false)`:
           the column is NULLABLE (verified against production, default false),
           and `.eq(false)` would silently DROP any row where it is null. There
           are no such rows today — 81,352 false, 43 true, 0 null — but "exclude
           what is deleted" is the actual intent, and it is the phrasing that
           stays correct if a future insert ever omits the column. */
        .not('is_deleted', 'is', true);
      if (!ownsSelection(selectionOwner)) return;
      if (tablesErr) {
        toast.error('Failed to load tables');
        return;
      }
      if (!tables?.length) {
        toast.warning('No tables found for this tournament');
        return;
      }

      const tableIds = tables.map((t) => t.id);
      const { data: seat, error: seatErr } = await supabase
        .from('table_seats')
        .select('table_id')
        .eq('user_id', currentUser.id)
        .in('table_id', tableIds)
        .is('left_at', null)
        .maybeSingle();
      if (!ownsSelection(selectionOwner)) return;
      if (seatErr) {
        toast.error('Failed to check seat status');
        return;
      }

      if (seat) {
        // FIX: was /clubs/:clubId/table/:tableId which is not a defined route
        openTableAsObserver(navigate, { tableId: seat.table_id });
        return;
      }

      /* Dan 2026-08-25 (binding): a running tournament must be watchable.
         This branch used to end at a toast — "you are registered but not
         seated" — which was both a dead end AND wrong for the case that now
         reaches it most often: somebody who is not in the event at all and
         simply wants to see it. Fall back to the FEATURED TABLE, defined the
         same way TournamentDetails defines it: the busiest live table. */
      const live = (tables as Array<{ id: string; status?: string; current_players?: number }>)
        .filter((t) => String(t.status || '').toLowerCase() !== 'closed')
        .sort((a, b) => (b.current_players || 0) - (a.current_players || 0));
      if (live[0]?.id) {
        openTableAsObserver(navigate, { tableId: live[0].id });
        return;
      }
      toast.warning(
        isRegistered
          ? 'You Are Registered But Not Seated Yet. Your Seat Is Being Assigned.'
          : 'No Live Tables To Watch Yet.'
      );
    } catch (e) {
      reportError(e, 'TournamentPage.error');
      if (ownsSelection(selectionOwner)) toast.error('Failed to join tournament table');
    } finally {
      if (joiningRef.current === operation) {
        joiningRef.current = null;
        if (ownsSelection(selectionOwner)) setJoiningOwner(null);
      }
    }
  };

  // Unregister
  const handleUnregister = async () => {
    if (!selectedTournament || unregisteringRef.current?.owner === selectionOwner) return;
    if (currentUser.id === 'guest') {
      toast.error('You must be logged in to unregister');
      return;
    }
    const operation = { owner: selectionOwner, token: {} };
    unregisteringRef.current = operation;
    setUnregisteringOwner(operation.token);
    try {
      const result = await tournamentService.unregisterPlayer(
        selectedTournament.id,
        currentUser.id
      );

      if (!ownsSelection(selectionOwner)) return;
      membershipRevision.current += 1;
      setIsRegistered(false);
      // The database owns the exact pool, bounty, fee and wallet/ticket split.
      // Refresh the authoritative tournament row instead of reconstructing
      // financial state from a mutable buy-in display value.
      toast.success(tournamentUnregisterSuccessText(result));
      await refreshSelectedTournament(selectionOwner, selectedTournament.id);
    } catch (error) {
      if (ownsSelection(selectionOwner))
        toast.error('Unregister failed: ' + (error as Error).message);
    } finally {
      if (unregisteringRef.current === operation) {
        unregisteringRef.current = null;
        if (ownsSelection(selectionOwner)) setUnregisteringOwner(null);
      }
    }
  };

  // Check rebuy/add-on eligibility when tournament changes
  useEffect(() => {
    let isMounted = true;
    async function checkRebuyAddOn() {
      const revision = ++addOnEligibilityRevision.current;
      if (!selectedTournament || !currentUser.id || currentUser.id === 'guest') {
        if (isMounted) {
          setCanRebuyNow(false);
          setCanAddOnNow(false);
        }
        return;
      }
      if (selectedTournament.status === 'RUNNING') {
        /* canAddOn answers for the EVENT only. process_tournament_rebuy sells
           an add-on solely to a live 'playing' entry, so without the viewer's
           own entry every spectator, busted player and non-entrant was shown
           an Add-On button that could only end in a refusal (2026-10-01). */
        const [rebuyCheck, addOnCheck, mine] = await Promise.all([
          tournamentService.canRebuy(selectedTournament.id, currentUser.id),
          tournamentService.canAddOn(selectedTournament.id),
          supabase
            .from('tournament_players')
            .select('status')
            .eq('tournament_id', selectedTournament.id)
            .eq('user_id', currentUser.id)
            .maybeSingle(),
        ]);
        if (!isMounted) return;
        setCanRebuyNow(rebuyCheck.allowed);
        if (revision !== addOnEligibilityRevision.current) return;
        setCanAddOnNow(
          addOnCheck.allowed && !mine.error && String(mine.data?.status ?? '') === 'playing'
        );
      } else {
        if (isMounted) {
          setCanRebuyNow(false);
          setCanAddOnNow(false);
        }
      }
    }
    checkRebuyAddOn();
    return () => {
      isMounted = false;
    };
    // Dan 2026-08-21 (item 1): was `[selectedTournament, currentUser.id]`, i.e.
    // the OBJECT. Every refetch handed it a new object identity and fired two
    // more round trips, which then re-rendered, on a page that refetches on
    // every realtime row change. Keyed on the identity that actually matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTournament?.id, selectedTournament?.status, currentUser.id]);

  /**
   * Keep the OPEN detail pane honest, on its own.
   *
   * Dan 2026-08-21 (item 3): the header said REGISTERING / 19-of-60 while the
   * live pane directly below it showed a running clock and real chip counts.
   * Two different data paths: the clock and the ranking board read the field
   * by tournament id, but the header renders `selectedTournament`, which
   * is only ever refreshed as a side effect of the whole-list refetch —
   * `data.find(...)` inside handlers that can miss, race, or (for a union-hosted
   * tournament viewed from a club) not be subscribed to that row at all.
   *
   * A detail pane that stays open on one tournament now watches THAT ROW, so it
   * cannot disagree with the panel underneath it. Cheap: one row, by primary
   * key, only while the pane is open.
   */
  useEffect(() => {
    const id = selectedTournament?.id;
    if (!id) return;
    let alive = true;

    const pull = async () => {
      const { data, error } = await supabase
        .from('tournaments')
        .select(
          'id, name, status, current_players, max_players, prize_pool, buy_in_amount, buy_in_fee, starting_chips, current_level, late_reg_levels, late_reg_mins, rebuy_levels, prize_pool_finalized, start_time, started_at, variant, tournament_type, spin_multiplier, payout_structure, payout_depth_percent, payout_percent'
        )
        .eq('id', id)
        .maybeSingle();
      if (!alive || error || !data) return;
      setSelectedTournament((prev) =>
        prev && prev.id === id ? ({ ...prev, ...data } as Tournament) : prev
      );
    };

    const channelKey = `tournament-detail-${id}`;
    const channel = masterBus.getOrCreateChannel(channelKey);
    channel
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'tournaments', filter: `id=eq.${id}` },
        () => {
          void pull();
        }
      )
      .subscribe();

    // Backstop for the case realtime is degraded — the pane is open and being
    // read, so a slow poll here is worth it.
    const iv = setInterval(() => void pull(), 15_000);
    void pull();

    return () => {
      alive = false;
      clearInterval(iv);
      masterBus.removeRegisteredChannel(channelKey, channel);
    };
  }, [selectedTournament?.id]);

  // ── Broadcast: Tournament events (level_up, player_eliminated, etc) ──
  const toastRef = useRef(toast);
  toastRef.current = toast;

  useEffect(() => {
    if (!selectedTournament?.id) return;

    let alive = true;
    const channelKey = `t-break-${selectedTournament.id}`;

    const channel = masterBus.getOrCreateChannel(channelKey);
    channel
      .on('broadcast', { event: 'tournament_event' }, (payload) => {
        if (!alive) return;
        const eventType = payload.payload?.type;
        const data = payload.payload?.payload;

        /* Put the break events on MasterBus. TournamentClock and
           TournamentDetails have always subscribed to them there and nothing
           ever emitted them, so the clock never flipped to break and the
           toasts never fired. See tournamentEventBridge. */
        relayTournamentEvent(selectedTournament.id, payload.payload);

        switch (eventType) {
          case 'level_up':
            // Refresh tournament data
            (async () => {
              try {
                const updated = await tournamentService.getTournament(selectedTournament.id);
                if (alive && updated) {
                  setSelectedTournament((current) =>
                    current?.id === selectedTournament.id ? updated : current
                  );
                }
              } catch (error) {
                reportError(error, 'TournamentPage.Failed_to_refresh_tournament_on_level_up');
              }
            })();
            break;

          case 'player_eliminated':
            // Refresh tournament data and show toast
            (async () => {
              try {
                const updated = await tournamentService.getTournament(selectedTournament.id);
                if (alive && updated) {
                  setSelectedTournament((current) =>
                    current?.id === selectedTournament.id ? updated : current
                  );
                }
              } catch (error) {
                reportError(error, 'TournamentPage.Failed_to_refresh_tournament_on_player_e');
              }
            })();
            // The field refresh is the notification; no per-bust toast.
            break;

          case 'tournament_break':
            toastRef.current.warning('Tournament on break');
            break;

          case 'break_ended':
            toastRef.current.success('Break ended - play resumes');
            break;

          case 'hand_for_hand':
            toastRef.current.info('Hand-for-hand play activated');
            break;

          case 'bubble_burst':
            toastRef.current.success('Bubble burst! All remaining players in the money');
            break;

          case 'late_reg_closed':
            // Refresh tournament data
            (async () => {
              try {
                const updated = await tournamentService.getTournament(selectedTournament.id);
                if (alive && updated) {
                  // Owner law 2026-11-14: when rebuys run longer than
                  // registration, the pool stays open through the rebuy levels.
                  if (!tournamentEntryWindowOpen(updated, Date.now()))
                    toastRef.current.info(
                      data?.rebuysOpen === true
                        ? 'Late Registration Closed. Rebuys Are Still Open'
                        : 'Late registration closed'
                    );
                  setSelectedTournament((current) =>
                    current?.id === selectedTournament.id ? updated : current
                  );
                }
              } catch (error) {
                reportError(error, 'TournamentPage.Failed_to_refresh_tournament_on_late_reg');
              }
            })();
            break;

          case 'mystery_bounty_revealed':
            /* ITEM A closed 2026-08-26: nothing to do here, deliberately.
               This used to relay onto masterBus "so the overlay celebration
               toast can show it" — but that bus event had ZERO subscribers
               (the relay emitted into the void), and the real celebration,
               MysteryBountyCelebration, subscribes to the server's own
               `t-break-<id>` channel directly — precisely so OBSERVERS
               holding no entry see it too. The table plays the chest
               animation; the lobby's dead half-wiring is gone. */
            break;

          case 'ADDON_PERIOD_START': {
            const revision = ++addOnEligibilityRevision.current;
            setCanAddOnNow(false);
            // The event opens a window, not an entitlement for every observer.
            void runWithRequestDeadline(
              async (signal) => {
                const [addOnCheck, mine] = await Promise.all([
                  tournamentService.canAddOn(selectedTournament.id),
                  supabase
                    .from('tournament_players')
                    .select('status')
                    .eq('tournament_id', selectedTournament.id)
                    .eq('user_id', currentUser.id)
                    .abortSignal(signal)
                    .maybeSingle(),
                ]);
                return addOnCheck.allowed && !mine.error && mine.data?.status === 'playing';
              },
              { signal: selectionOwner.controller.signal }
            )
              .then((allowed) => {
                if (
                  !alive ||
                  !ownsSelection(selectionOwner) ||
                  revision !== addOnEligibilityRevision.current
                )
                  return;
                setCanAddOnNow(allowed);
                if (allowed) toastRef.current.success('Add-on period now available');
              })
              .catch((error) => {
                if (
                  alive &&
                  ownsSelection(selectionOwner) &&
                  revision === addOnEligibilityRevision.current
                )
                  reportError(error, 'TournamentPage.AddOn_eligibility_refresh');
              });
            break;
          }

          case 'ADDON_PERIOD_END':
            addOnEligibilityRevision.current += 1;
            setCanAddOnNow(false);
            toastRef.current.info('Add-on period has ended');
            break;

          case 'table_rebalance':
            // Refresh tournament data
            (async () => {
              try {
                const updated = await tournamentService.getTournament(selectedTournament.id);
                if (alive && updated) {
                  setSelectedTournament((current) =>
                    current?.id === selectedTournament.id ? updated : current
                  );
                }
              } catch (error) {
                reportError(error, 'TournamentPage.Failed_to_refresh_tournament_on_table_re');
              }
            })();
            break;
        }
      })
      .subscribe((status: string, err?: Error) => {
        if (status === 'CHANNEL_ERROR') {
          if (err) reportError(err?.message || err, 'TournamentPage._Realtime_channel_error');
        }
        if (status === 'TIMED_OUT') {
          console.warn('[TournamentPage] Realtime channel timed out');
        }
      });

    return () => {
      alive = false;
      masterBus.removeRegisteredChannel(channelKey, channel);
    };
  }, [selectedTournament?.id, selectionOwner]);

  // Handle Rebuy
  const handleRebuy = async () => {
    if (!selectedTournament || processingRef.current?.owner === selectionOwner) return;
    const operation = { owner: selectionOwner, token: {} };
    processingRef.current = operation;
    setProcessingOwner(operation.token);
    try {
      const clientToken = beginRebuyPrompt();
      const result = await tournamentService.processRebuy(
        selectedTournament.id,
        currentUser.id,
        clientToken
      );
      if (!ownsSelection(selectionOwner)) return;
      if (result.success) {
        toast.success(`Rebuy successful! New stack: ${result.newStack?.toLocaleString()}`);
        endRebuyPrompt();
        setCanRebuyNow(false);
        // Refresh tournament
        await refreshSelectedTournament(selectionOwner, selectedTournament.id);
      } else {
        toast.error('Rebuy failed');
      }
    } catch (error) {
      if (!ownsSelection(selectionOwner)) return;
      // Maintenance break refusal is definitive (2026-10-16).
      toast.error(platformFrozenMessage(error) ?? 'Rebuy failed: ' + (error as Error).message);
    } finally {
      if (processingRef.current === operation) {
        processingRef.current = null;
        if (ownsSelection(selectionOwner)) setProcessingOwner(null);
      }
    }
  };

  // Handle Add-On
  const handleAddOn = async () => {
    if (!selectedTournament || processingRef.current?.owner === selectionOwner) return;
    const operation = { owner: selectionOwner, token: {} };
    processingRef.current = operation;
    setProcessingOwner(operation.token);
    try {
      const result = await tournamentService.processAddOn(selectedTournament.id, currentUser.id);
      if (!ownsSelection(selectionOwner)) return;
      if (result.success) {
        toast.success(`Add-on successful! New stack: ${result.newStack?.toLocaleString()}`);
        setCanAddOnNow(false);
        // Refresh tournament
        await refreshSelectedTournament(selectionOwner, selectedTournament.id);
      } else {
        toast.error('Add-on failed');
      }
    } catch (error) {
      if (!ownsSelection(selectionOwner)) return;
      // Maintenance break refusal is definitive (2026-10-16).
      toast.error(platformFrozenMessage(error) ?? 'Add-on failed: ' + (error as Error).message);
    } finally {
      if (processingRef.current === operation) {
        processingRef.current = null;
        if (ownsSelection(selectionOwner)) setProcessingOwner(null);
      }
    }
  };

  const filteredTournaments = useMemo(() => {
    return tournaments.filter((t) => {
      if (filter === 'freeroll') return t.buy_in_amount === 0;
      if (filter === 'micro') return t.buy_in_amount > 0 && t.buy_in_amount <= 1000;
      if (filter === 'highroller') return t.buy_in_amount >= 10000;
      return true;
    });
  }, [tournaments, filter]);
  /* Featured first, same rule as the main lobby board: a nightly event floats
     only on its own day (Dan 2026-10-19, src/lib/featuredOnItsDay.ts). */
  const featuredToday = useMemo(
    () =>
      featuredNow(tournaments, (t) => ({
        pinned: Boolean((t as any).is_pinned),
        started: hasStarted((t as any).status),
        startTime: (t as any).start_time ?? null,
        clubId: (t as any).club_id,
        name: (t as any).name ?? '',
      })),
    [tournaments]
  );
  const sortedTournaments = useMemo(
    () =>
      [...filteredTournaments].sort(
        (a, b) => Number(featuredToday.has(b)) - Number(featuredToday.has(a))
      ),
    [filteredTournaments, featuredToday]
  );

  // ─── Countdown Timer Hook (Initiative 2) ───────────────────────────
  const [countdownStr, setCountdownStr] = useState<Record<string, string>>({});
  // SWEEP #6: live blind-level chip per RUNNING tournament in the lobby list.
  // Derived from the SERVER-authoritative current_level / level_started_at now
  // included in the tournament selects, via tournamentService.getCurrentLevelState,
  // so the lobby countdown matches the engine timer (and survives breaks/pauses).
  const [levelChip, setLevelChip] = useState<Record<string, string>>({});

  useEffect(() => {
    const interval = setInterval(() => {
      const now = Date.now();
      const times: Record<string, string> = {};
      const levels: Record<string, string> = {};
      tournaments.forEach((t) => {
        if (t.status === 'REGISTERING' && t.start_time && !tournamentStartsWhenFull(t)) {
          const diff = new Date(t.start_time).getTime() - now;
          if (diff > 0) {
            const h = Math.floor(diff / 3600000);
            const m = Math.floor((diff % 3600000) / 60000);
            const s = Math.floor((diff % 60000) / 1000);
            times[t.id] =
              `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
          } else {
            times[t.id] = 'Starting...';
          }
        } else if (t.status === 'RUNNING') {
          try {
            const ls = tournamentService.getCurrentLevelState(t);
            const secs = Math.max(0, Math.floor(ls.timeRemainingSeconds));
            const mm = Math.floor(secs / 60);
            const ss = secs % 60;
            const label = ls.currentLevel?.isBreak ? 'Break' : `Lv ${ls.levelIndex + 1}`;
            levels[t.id] = `${label} · ${mm}:${ss.toString().padStart(2, '0')}`;
          } catch {
            /* leave chip empty if level state can't be derived */
          }
        }
      });
      setCountdownStr(times);
      setLevelChip(levels);
    }, 1000);
    return () => clearInterval(interval);
  }, [tournaments]);

  // Live pane: which tables the selected RUNNING tournament is playing on.
  // Only fetched while a RUNNING tournament is selected, so browsing upcoming
  // events costs nothing extra.
  useEffect(() => {
    const t = selectedTournament;
    setTableOwner(selectionOwner);
    setTableRows([]);
    setTableReadState('loading');
    if (!t || t.status !== 'RUNNING') return;
    const controller = new AbortController();
    let busy = false;
    const load = async () => {
      if (busy || controller.signal.aborted) return;
      busy = true;
      try {
        const { data, error } = await runWithRequestDeadline(
          (signal) =>
            supabase
              .from('tables')
              .select('id, name, status, current_players, max_players, small_blind, big_blind')
              .eq('tournament_id', t.id)
              .order('name', { ascending: true })
              .abortSignal(signal),
          { signal: controller.signal }
        );
        if (error) throw error;
        if (!Array.isArray(data)) throw new Error('Tournament tables unavailable');
        if (controller.signal.aborted || !ownsSelection(selectionOwner)) return;
        setTableRows(data);
        setTableReadState('ready');
      } catch (error) {
        if (controller.signal.aborted || !ownsSelection(selectionOwner)) return;
        reportError(error, 'TournamentPage.loadTournamentTables');
        setTableReadState('unknown');
      } finally {
        busy = false;
      }
    };
    void load();
    const iv = setInterval(load, 20_000);
    return () => {
      controller.abort();
      clearInterval(iv);
    };
  }, [selectionOwner, selectedTournament?.status]);

  /* ═══════════════════════════════════════════════════════════════════════════
     THE LIVE PANE'S RANKING BOARD
     ═══════════════════════════════════════════════════════════════════════════

     `RankingTab` renders from props and issues no query for the field, so the
     three things it needs are assembled here: the entries, the tables in the
     shape the tab contract names, and the blind structure normalised to
     minutes. Everything else it derives itself. */

  const selectedIsRunning = selectedTournament?.status === 'RUNNING';
  const selectedIsCompleted = selectedTournament?.status === 'COMPLETED';

  const {
    entries: liveEntries,
    entryCount: durableEntryCount,
    loading: entriesLoading,
    loadFailed: entriesFailed,
  } = useTournamentEntries(
    selectedTournament?.id ?? null,
    Boolean(selectedIsRunning || selectedIsCompleted),
    Number(selectedTournament?.starting_chips) || 0
  );

  /**
   * The unit the selected event pays in, read off the `arena` embed that
   * `getTournaments`/`getTournament` now carry. Both ladders on this page price
   * through it, so the projection a player browses is on the same grid as the
   * settlement they are eventually paid on.
   */
  const selectedUnitCents = useMemo(
    () => tournamentRowUnitCents(selectedTournament),
    [selectedTournament]
  );
  /**
   * THE HEAD, AT THAT SAME UNIT (2026-09-21). The Bounty and PKO rows printed
   * `money(...)` and then the word "Chips" whatever the event was, so a Diamond
   * bounty event advertised a Chip head. At a chip event this is `money`,
   * character for character, and the word is still "Chips"; at a Diamond event
   * the head is whole Diamonds and the word follows the unit.
   */
  const selectedHeadFigure =
    normalizeUnitCents(selectedUnitCents) === CHIP_UNIT_CENTS
      ? money(selectedTournament?.bounty_amount ?? 0)
      : formatPrizeAtUnit(selectedTournament?.bounty_amount, selectedUnitCents);
  const selectedPayouts = useMemo(
    () => resolvePayoutStructure(selectedTournament) ?? [],
    [selectedTournament]
  );
  const selectedIsSatellite =
    String(selectedTournament?.variant ?? '').toLowerCase() === 'satellite' ||
    String(selectedTournament?.tournament_type ?? '').toUpperCase() === 'SATELLITE' ||
    Boolean(selectedTournament?.satellite_target_id || selectedTournament?.satellite_target);
  const selectedBubbleNeedsDurableField =
    !selectedIsSatellite &&
    selectedTournament?.bubble_protection === true &&
    Boolean(selectedIsRunning || selectedIsCompleted);
  const selectedPlaceLadderPool = useMemo<number | null>(() => {
    if (!selectedTournament) return 0;
    if (selectedBubbleNeedsDurableField && durableEntryCount === null) return null;
    const fieldSize =
      durableEntryCount ?? Math.max(0, Number(selectedTournament.current_players) || 0);
    return effectivePlaceLadderPool(
      selectedTournament.prize_pool,
      selectedTournament.guaranteed_prize,
      selectedPayouts,
      fieldSize,
      selectedTournament.bubble_protection === true,
      Number(selectedTournament.buy_in_amount) || 0,
      selectedIsSatellite,
      selectedTournament.bounty_pool
    );
  }, [
    durableEntryCount,
    selectedBubbleNeedsDurableField,
    selectedIsSatellite,
    selectedPayouts,
    selectedTournament,
  ]);

  /* A satellite pays seats, not the stored ladder: the arena page prints the
     plan Rewards prints, frozen or provisional (2026-12-09). */
  const selectedSatellitePlan = useSatellitePlanFor(
    selectedIsSatellite ? selectedTournament : null
  ).plan;
  const selectedPlanMoney = satellitePlanMoney(selectedUnitCents);

  const rankingTables = useMemo<TournamentTable[]>(
    () =>
      tourneyTables.map((t) => ({
        id: t.id,
        name: t.name || 'Table',
        status: t.status || 'active',
        max_players: t.max_players ?? 9,
        current_players: t.current_players ?? 0,
        small_blind: t.small_blind ?? 0,
        big_blind: t.big_blind ?? 0,
      })),
    [tourneyTables]
  );

  /**
   * The stored structure spells the level length three ways, and `duration`
   * holds SECONDS while `durationMinutes` holds minutes - reading the wrong one
   * first draws a three minute Spin level as three hours. `blindLevelMinutes`
   * is the one reader that gets the precedence right, which is why the whole
   * normalisation goes through it here exactly as it does in the lobby.
   */
  const rankingBlindLevels = useMemo<NormalisedBlindLevel[]>(() => {
    const raw =
      typeof selectedTournament?.blind_structure === 'string'
        ? (() => {
            try {
              return JSON.parse(selectedTournament.blind_structure as string);
            } catch {
              return [];
            }
          })()
        : selectedTournament?.blind_structure || [];
    if (!Array.isArray(raw)) return [];
    const rows = raw as Parameters<typeof blindLevelMinutes>[0];
    return raw.map((row: Record<string, unknown>, i: number) => {
      const level = Number(row.level ?? i + 1);
      return {
        level,
        smallBlind: Number(row.smallBlind ?? row.small_blind ?? 0),
        bigBlind: Number(row.bigBlind ?? row.big_blind ?? 0),
        ante: Number(row.ante ?? 0),
        duration: blindLevelMinutes(rows, level),
        isBreak: Boolean(row.isBreak ?? row.is_break ?? false),
      };
    });
  }, [selectedTournament?.blind_structure]);

  /**
   * Open one player's table as a spectator. Handed to the tab only while the
   * pane itself is being drawn, which is RUNNING only - a finished event's
   * `table_id`s point at closed felts, and the tab renders no link at all when
   * it receives no handler.
   */
  const watchPlayerTable = useCallback(
    /* `tableName` labels the new screen's tab until the engine reports its
       own. RankingTab used to pass it to `openTableAsObserver` itself; it now
       opens through this handler (2026-10-04), so the name rides along here. */
    (tableId: string, tableName?: string, followPlayer?: FollowTournamentPlayer) => {
      openTableAsObserver(navigate, { tableId, tableName, followPlayer });
    },
    [navigate]
  );

  /* ── The master, and nothing drawn ─────────────────────────────────────
     #ClubArenaConsole, 2026-09-08. This page was two columns of rounded
     cards: a filter-chip strip, a card per tournament with a gradient
     progress bar and an inline pill for the live level, then a details pane
     built from a four-cell stat GRID, three bordered tables and a stack of
     gradient buttons. It is Dan's approved spade master now - one console for
     the lobby head, one per tournament, one for the details - and every figure
     prints as a row on the black glass between the rails: label in the
     master's lit blue on the left, value in silver on the right, an engraved
     rule between rows.

     Two defects went with it, both of them money on a forward-facing page:
     the payout list and the final-standings podium printed
     `Math.trunc(pool * pct) / 100`, i.e. a DECIMAL prize, and the podium's
     top three places printed nothing at all where an emoji had once been
     stripped out - so 1st, 2nd and 3rd were blank rows. */

  const GAME_LABELS: Record<string, string> = {
    NLH: 'NLH',
    FLH: 'FLH',
    PLO4: 'PLO4',
    PLO5: 'PLO5',
    PLO6: 'PLO6',
    PLO8: 'PLO8',
    PLO_HILO: 'PLO Hi-Lo',
    SHORT_DECK: 'Short Deck',
    PINEAPPLE: 'Crazy Pineapple',
    MIXED: 'Mixed',
    CRAZY_PINEAPPLE: 'Crazy Pine',
    DOUBLE_BOARD: 'Double Board',
  };

  const gameLabel = (t: Tournament): string =>
    GAME_LABELS[(t.game_type || t.variant || 'NLH').toUpperCase()] || t.game_type || 'NLH';

  /** The state, as one short word for the well's painted pill slot. */
  const statePill = (t: Tournament): { label: string; ink: ConsoleInk } => {
    if (t.status === 'REGISTERING') return { label: 'Open Registration', ink: 'green' };
    if (t.status === 'RUNNING')
      return isLateRegOpen(t)
        ? { label: 'Late Reg Open', ink: 'gold' }
        : { label: 'Running', ink: 'blue' };
    // Multi-day, between days: live, closed to entry, not done.
    if (isBaggedStatus(t.status)) return { label: DAY_COMPLETE_LABEL, ink: 'gold' };
    if (t.status === 'COMPLETED') return { label: 'Done', ink: 'muted' };
    if (t.status === 'CANCELLED') return { label: 'Off', ink: 'red' };
    return { label: 'Soon', ink: 'muted' };
  };

  /** Blind and payout structures arrive as JSON, as a string, or as nothing. */
  const asRows = (raw: unknown): any[] => {
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return [];
  };

  if (isLoading) {
    return (
      <div className="tournament-page arena-workspace">
        <ArenaWorkspaceHeader
          area="dashboard"
          title="Tournaments"
          summary="Upcoming And Live Tournaments For This Club. Tap A Tournament To View Details And Register."
        />
        <ClubPageSection as="div" arena className="tournament-console" title="Tournaments">
          <div className="tourn-skeleton" aria-hidden="true">
            {['60%', '40%', '75%', '55%'].map((w) => (
              <div key={w} className="skel-line" style={{ width: w }} />
            ))}
          </div>
        </ClubPageSection>
      </div>
    );
  }

  const detailPlates = (() => {
    const t = selectedTournament;
    if (!t) return undefined;
    const back = {
      label: 'Back To List',
      onClick: () => setSelectedTournament(null),
      'aria-label': 'Back To The Tournament List',
    };
    if (t.status === 'REGISTERING' || t.status === 'ANNOUNCED') {
      return {
        secondary: back,
        primary: isRegistered
          ? {
              label: 'Unregister',
              ink: 'red' as const,
              disabled: isUnregistering,
              onClick: handleUnregister,
            }
          : isTournamentEntryUnavailable(t, t.current_players)
            ? { label: 'Entry Unavailable', ink: 'muted' as const, disabled: true }
            : {
                label: `Register (${moneyExact(totalBuyIn(t.buy_in_amount, t.buy_in_fee, t))})`,
                ink: 'white' as const,
                disabled: isRegisteringMtt,
                onClick: handleRegister,
              },
      };
    }
    if (t.status === 'RUNNING') {
      /* Dan 2026-08-25 (binding): a running tournament must be watchable.
         This was `disabled` with the label "Tournament in Progress" - a
         literal greyed-out dead end, on the one screen a player lands on when
         they tap a running game. It is a live action for everyone now:
         `handleJoinTable` already falls back to the tournament's own tables
         when the viewer holds no seat. */
      return {
        secondary: back,
        primary: {
          label: isRegistered ? 'Go To Table' : 'Watch',
          ink: 'white' as const,
          disabled: isJoiningTable,
          onClick: handleJoinTable,
        },
      };
    }
    return {
      secondary: back,
      primary: { label: statePill(t).label, ink: 'muted' as const, disabled: true },
    };
  })();

  return (
    <div className="tournament-page arena-workspace">
      <ArenaWorkspaceHeader
        area="dashboard"
        title="Tournaments"
        summary="Upcoming And Live Tournaments For This Club. Tap A Tournament To View Details And Register."
        steps={[
          {
            title: 'Stake Filters',
            body: 'Show Every Tournament, Or Only Freerolls, Micro Stakes Or High Rollers.',
            target: '.tourn-filters',
          },
        ]}
      />
      {/* ── The lobby head: the filters, and the owner's one control ────── */}
      <ClubPageSection
        as="section"
        arena
        className="tournament-console tourn-head"
        title="Tournaments"
        pill={`${filteredTournaments.length}`}
        pillInk="blue"
      >
        <nav className="arena-switch arena-ops-keys tourn-filters" aria-label="Stake Filters">
          {[
            { value: 'all', label: 'All Stakes' },
            { value: 'freeroll', label: 'Freerolls' },
            { value: 'micro', label: 'Micro' },
            { value: 'highroller', label: 'High Roller' },
          ].map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={filter === f.value}
              className={`tourn-filter ${filter === f.value ? 'is-active' : ''}`}
              onClick={() => setFilter(f.value as TournFilter)}
            >
              {f.label}
            </button>
          ))}
        </nav>

        {isOwner && !isInUnion && (
          <div className="arena-switch arena-ops-keys arena-ops-primary tourn-words">
            <button type="button" className="tourn-word" onClick={() => setShowCreateModal(true)}>
              Create Tournament
            </button>
          </div>
        )}
      </ClubPageSection>

      {/* ── The tournaments ──────────────────────────────────────────────── */}
      {filteredTournaments.length === 0 ? (
        <ClubPageSection as="div" arena className="tournament-console" title="No Tournaments">
          <p className="tourn-copy">No Tournaments Match Your Filters</p>
        </ClubPageSection>
      ) : (
        sortedTournaments.map((tourn) => {
          const pill = statePill(tourn);
          return (
            <ClubPageSection
              key={tourn.id}
              as="div"
              arena
              className={`tournament-console tournament-card ${selectedTournament?.id === tourn.id ? 'selected' : ''} ${visibleTournaments.has(tourn.id) ? 'fadeInUp' : 'hidden'}`}
              eyebrow={gameLabel(tourn)}
              title={tourn.name}
              pill={pill.label}
              pillInk={pill.ink}
              style={
                visibleTournaments.has(tourn.id)
                  ? { cursor: 'pointer' }
                  : { opacity: 0, transform: 'translateY(8px)', cursor: 'pointer' }
              }
              onClick={() => {
                setSelectedTournament(tourn);
                // On mobile, navigate to full detail page
                if (window.innerWidth <= 768) {
                  navigate(`/tournaments/${tourn.id}`);
                }
              }}
            >
              <div className="tourn-rows">
                <div className="tourn-row arena-ledger-row">
                  <span className="sc-label">Buy-In</span>
                  {/* Whole chips, and EXACT: this is what the server charges. */}
                  <span className="tourn-value">
                    {formatBuyIn(tourn.buy_in_amount, tourn.buy_in_fee, tourn)}
                  </span>
                </div>
                <div className="tourn-row arena-ledger-row">
                  <span className="sc-label">Entries</span>
                  <span className="tourn-value">
                    {tourn.current_players}
                    {getTournamentEntryCapacity(tourn) !== null ? `/${tourn.max_players}` : ''}
                  </span>
                </div>
                <div className="tourn-row arena-ledger-row">
                  <span className="sc-label">Prize Pool</span>
                  <span className="tourn-value tourn-value--gold">
                    {compactChips(tourn.prize_pool)}
                  </span>
                </div>
                {tourn.status === 'REGISTERING' && tournamentStartsWhenFull(tourn) ? (
                  <div className="tourn-row arena-ledger-row">
                    <span className="sc-label">Starts</span>
                    <span className="tourn-value">When Full</span>
                  </div>
                ) : (
                  countdownStr[tourn.id] && (
                    <div className="tourn-row arena-ledger-row">
                      <span className="sc-label">Starts In</span>
                      <span
                        className={`tourn-value ${countdownStr[tourn.id] === 'Starting...' ? 'tourn-value--danger' : ''}`}
                      >
                        {countdownStr[tourn.id]}
                      </span>
                    </div>
                  )
                )}
                {/* SWEEP #6: live blind level + countdown for RUNNING tournaments */}
                {tourn.status === 'RUNNING' && levelChip[tourn.id] && (
                  <div className="tourn-row arena-ledger-row">
                    <span className="sc-label">Level</span>
                    <span className="tourn-value tourn-value--live">{levelChip[tourn.id]}</span>
                  </div>
                )}
              </div>
            </ClubPageSection>
          );
        })
      )}

      {/* ── The selected tournament ──────────────────────────────────────── */}
      {selectedTournament ? (
        <ClubPageSection
          as="section"
          arena
          className="tournament-console tourn-detail"
          eyebrow={gameLabel(selectedTournament)}
          title={selectedTournament.name}
          /* Dan 2026-08-21 (item 3): a RUNNING tournament that is still taking
             entries said "REGISTERING" - next to a live clock and real chip
             counts. That is what "it hasn't started yet" was reading off. Late
             registration and not-yet-started are two different things and now
             say so. */
          pill={statePill(selectedTournament).label}
          pillInk={statePill(selectedTournament).ink}
          plates={detailPlates}
        >
          <div className="tourn-rows">
            <div className="tourn-row arena-ledger-row">
              <span className="sc-label">Buy-In</span>
              <span className="tourn-value">
                {formatBuyIn(
                  selectedTournament.buy_in_amount,
                  selectedTournament.buy_in_fee,
                  selectedTournament
                )}
              </span>
            </div>
            <div className="tourn-row arena-ledger-row">
              <span className="sc-label">Starting Stack</span>
              <span className="tourn-value">
                {selectedTournament.starting_chips
                  ? compactChips(selectedTournament.starting_chips)
                  : '-'}
              </span>
            </div>
            <div className="tourn-row arena-ledger-row">
              <span className="sc-label">Entries</span>
              <span className="tourn-value">
                {selectedTournament.current_players}
                {getTournamentEntryCapacity(selectedTournament) !== null
                  ? `/${selectedTournament.max_players}`
                  : ''}
              </span>
            </div>
            <div className="tourn-row arena-ledger-row">
              <span className="sc-label">Prize Pool</span>
              <span className="tourn-value tourn-value--gold">
                {compactChips(selectedTournament.prize_pool)}
              </span>
            </div>

            {/* Bounty Info */}
            {selectedTournament.is_bounty &&
              !selectedTournament.is_pko &&
              !selectedTournament.is_mystery_bounty && (
                <div className="tourn-row arena-ledger-row">
                  <span className="sc-label">Bounty</span>
                  <span className="tourn-value">
                    {selectedHeadFigure} {moneyWordAtUnit(selectedUnitCents)}
                  </span>
                </div>
              )}

            {/* PKO Info */}
            {selectedTournament.is_pko && (
              <div className="tourn-row arena-ledger-row">
                <span className="sc-label">PKO</span>
                <span className="tourn-value">
                  {selectedHeadFigure} {moneyWordAtUnit(selectedUnitCents)} Starting Bounty
                </span>
              </div>
            )}
            {selectedTournament.is_pko && (
              <div className="tourn-row arena-ledger-row">
                <span className="sc-label">PKO Payout</span>
                <span className="tourn-value tourn-value--muted">
                  50% To Knocker / 50% Added To Your Bounty
                </span>
              </div>
            )}

            {/* MYSTERY BOUNTY (sections 10 and 73).
                This used to print `mystery_bounty_min` / `mystery_bounty_max`,
                a per-head range drawn at REGISTRATION time. The engine no
                longer reads either column: the draw happens once, when the
                mystery phase opens, and produces an inventory of real
                chests. What is advertised now is the biggest chest that
                exists, from fn_mystery_bounty_inventory. */}
            {selectedIsMystery && (
              <>
                <div className="tourn-row arena-ledger-row">
                  <span className="sc-label">Top Mystery Bounty</span>
                  <span className="tourn-value tourn-value--gold">
                    {topBountyCents(mysteryBounty.inventory) > 0
                      ? `${formatCents(topBountyCents(mysteryBounty.inventory), selectedUnitCents)}${moneySuffixAtUnit(selectedUnitCents)}`
                      : 'Shown When The Prize Pool Is Finalized'}
                  </span>
                </div>
                <div className="tourn-row arena-ledger-row">
                  <span className="sc-label">Mystery Status</span>
                  <span className="tourn-value">
                    {activationStatusLine(mysteryBounty.inventory)}
                  </span>
                </div>
              </>
            )}

            {/* Spin Info */}
            {getTournamentFormatKind(selectedTournament) === 'spin' && (
              <div className="tourn-row arena-ledger-row">
                <span className="sc-label">Multiplier</span>
                <span className="tourn-value tourn-value--gold">
                  {spinMultiplierLabel(selectedTournament as any) ?? 'TBD'}
                </span>
              </div>
            )}
          </div>

          {!['COMPLETED', 'CANCELLED', 'FINISHED'].includes(
            String(selectedTournament.status || '').toUpperCase()
          ) && (
            <div className="tourn-invite-bar">
              <div className="arena-switch arena-ops-keys tourn-invite-switch">
                <button
                  type="button"
                  className="tourn-invite-btn"
                  data-testid="club-tournaments-invite-btn"
                  onClick={() => void handleInviteSelectedTournament()}
                >
                  <InviteLinkIcon />
                  <span>Invite To Game</span>
                </button>
              </div>
              {inviteFallbackUrl && (
                <ShareLinkFallback url={inviteFallbackUrl} label="Game Invite Link" />
              )}
            </div>
          )}

          {(canRebuyNow ||
            canAddOnNow ||
            (isOwner &&
              (selectedTournament.status === 'REGISTERING' ||
                selectedTournament.status === 'ANNOUNCED'))) && (
            <div className="arena-switch arena-ops-keys tourn-words">
              {canRebuyNow && (
                <button
                  type="button"
                  className="tourn-word tourn-word--gold"
                  onClick={handleRebuy}
                  disabled={isProcessingRebuy}
                >
                  {isProcessingRebuy
                    ? 'Processing...'
                    : /* Quote the price actually charged (base + fee),
                         as whole chips, not the raw buy-in column. */
                      `${
                        selectedTournament.is_reentry && !selectedTournament.is_rebuy
                          ? 'Re-Enter'
                          : 'Rebuy'
                      } (${money(
                        tournamentService.quoteFromTournament(selectedTournament, 'rebuy').totalCost
                      )})`}
                </button>
              )}
              {canAddOnNow && (
                <button
                  type="button"
                  className="tourn-word tourn-word--green"
                  onClick={handleAddOn}
                  disabled={isProcessingRebuy}
                >
                  {isProcessingRebuy
                    ? 'Processing...'
                    : /* Add-ons are not raked (Dan 2026-08-20), so the
                         quote is the face value, in whole chips. */
                      `Add-On (${money(
                        tournamentService.quoteFromTournament(selectedTournament, 'addon').totalCost
                      )})`}
                </button>
              )}
              {isOwner &&
                (selectedTournament.status === 'REGISTERING' ||
                  selectedTournament.status === 'ANNOUNCED') && (
                  <button
                    type="button"
                    className="tourn-word tourn-word--danger"
                    onClick={handleStart}
                    /* TOURNEY-AUDIT 2026-07-24: minimum is 3 — the service
                       AUTO-CANCELS at start with < 3 registered, so enabling
                       this control at 2 players cancelled the tournament the
                       moment the owner clicked Start. */
                    disabled={isStarting || selectedTournament.current_players < 3}
                  >
                    Start Tournament
                  </button>
                )}
            </div>
          )}

          {/* Live pane, RUNNING only. Until now, opening a tournament
              that was actually in progress showed exactly what an
              unstarted one showed: a static blind chart and a payout
              list. No clock, no ranking, no idea which tables were
              running or how many players were left. */}
          {selectedTournament.status === 'RUNNING' && (
            <div className="tourney-live-pane">
              <TournamentClock tournamentId={selectedTournament.id} compact />

              <div className="tourney-live-section">
                <h3 className="tourn-heading">Ranking</h3>
                {/* THREE STATES, NOT TWO. `RankingTab` prints "No Players
                    Yet" for an empty list, which is a claim about the
                    tournament - so an unanswered query must never reach it
                    as an empty array. It is held back until the first read
                    settles, and a read that failed says so instead. */}
                {entriesLoading && liveEntries.length === 0 ? (
                  <p className="tourney-live-empty tourn-copy">Loading The Ranking.</p>
                ) : entriesFailed && liveEntries.length === 0 ? (
                  <p className="tourney-live-empty tourn-copy" role="status">
                    The Ranking Is Unavailable Right Now. Retrying.
                  </p>
                ) : (
                  <>
                    {entriesFailed && (
                      <p className="tourney-live-empty tourn-copy" role="status">
                        The Ranking Has Stopped Updating. Retrying.
                      </p>
                    )}
                    <RankingTab
                      tournament={selectedTournament}
                      entries={liveEntries}
                      tables={rankingTables}
                      blindLevels={rankingBlindLevels}
                      currentUserId={user?.id}
                      isRegistered={isRegistered}
                      onWatchPlayer={watchPlayerTable}
                    />
                  </>
                )}
              </div>

              <div className="tourney-live-section">
                <h3 className="tourn-heading">Tables ({tourneyTables.length})</h3>
                {tablesState === 'unknown' && (
                  <p className="tourney-live-empty tourn-copy">Tables Could Not Be Refreshed.</p>
                )}
                {tourneyTables.length === 0 ? (
                  <p className="tourney-live-empty tourn-copy">
                    {tablesState === 'loading'
                      ? 'Loading The Tables.'
                      : tablesState === 'unknown'
                        ? 'Table Availability Is Unknown.'
                        : 'No Tables Running Yet.'}
                  </p>
                ) : (
                  <div className="tourn-rows">
                    {tourneyTables.map((tb) => (
                      <div key={tb.id} className="tourn-row tourn-row--triple arena-ledger-row">
                        <span className="tourn-table-name">{tb.name || 'Table'}</span>
                        <span className="tourn-value tourn-value--live">
                          {tb.small_blind ?? 0}/{tb.big_blind ?? 0}
                        </span>
                        <span className="tourn-value tourn-value--muted">
                          {tb.current_players ?? 0}/{tb.max_players ?? 9}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Blind Structure */}
          <h3 className="tourn-heading">Blind Structure</h3>
          <div className="tourn-rows">
            {(() => {
              const blinds = asRows(selectedTournament.blind_structure);
              if (blinds.length === 0) {
                return <p className="tourn-copy">No Blind Structure Recorded.</p>;
              }
              return (
                <>
                  {blinds.slice(0, 5).map((level: any, i: number) => (
                    <div key={i} className="tourn-row tourn-row--triple arena-ledger-row">
                      <span className="sc-label">Level {level.level}</span>
                      <span className="tourn-value">
                        {level.smallBlind || level.small_blind}/{level.bigBlind || level.big_blind}
                      </span>
                      <span className="tourn-value tourn-value--muted">
                        {level.ante || '-'} /{' '}
                        {level.durationMinutes || level.duration_minutes || 15} Min
                      </span>
                    </div>
                  ))}
                  {blinds.length > 5 && (
                    <p className="tourn-copy">+ {blinds.length - 5} More Levels</p>
                  )}
                </>
              );
            })()}
          </div>

          {/* Payout Structure */}
          <h3 className="tourn-heading">Payouts</h3>
          <div className="tourn-rows">
            {selectedIsSatellite && (
              <div className="tourn-row arena-ledger-row" data-testid="arena-satellite-plan">
                <span className="sc-label">Seats</span>
                <span className="tourn-value">
                  {selectedSatellitePlan
                    ? [
                        satelliteSeatsLine(selectedSatellitePlan),
                        satelliteLeftOverLine(selectedSatellitePlan, selectedPlanMoney),
                        satelliteNextSeatLine(selectedSatellitePlan, selectedPlanMoney),
                        selectedSatellitePlan.provisional ? 'Provisional' : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : Number(selectedTournament?.satellite_seats) > 0
                      ? `${Math.floor(Number(selectedTournament?.satellite_seats))} Guaranteed. More As The Prize Pool Funds Them`
                      : 'Awarded As The Prize Pool Funds Them'}
                </span>
              </div>
            )}
            {(selectedIsSatellite ? [] : selectedPayouts.slice(0, 5)).map((payout, i) => {
              const pos = payout.place;
              /* The shared place calculation (residual rule, bubble reserve,
                 satellite carve-out): a player is never shown one number and
                 paid another. `-` while the durable field size is unknown. */
              const amount =
                selectedPlaceLadderPool === null
                  ? null
                  : placePrize(selectedPlaceLadderPool, selectedPayouts, pos, selectedUnitCents);
              return (
                <div key={i} className="tourn-row tourn-row--triple arena-ledger-row">
                  {/* The top three used to print NOTHING: an emoji had been
                      stripped from each branch and the empty strings stayed. */}
                  <span className="sc-label">{ordinal(pos)}</span>
                  <span className="tourn-value tourn-value--muted">
                    {payoutSharePercent(payout.percentage, selectedPayouts)}%
                  </span>
                  {/* Whole chips. This printed `Math.trunc(x * 100) / 100`,
                      a decimal, on a forward-facing page. */}
                  <span className="tourn-value">
                    {amount === null ? '-' : compactChips(amount)}
                  </span>
                </div>
              );
            })}
          </div>

          {/* MYSTERY BOUNTY (sections 31 to 36, 41). The same three sections
              the tournament details page shows, on the other lobby surface,
              fed by the same page-level hook. */}
          {selectedIsMystery && (
            <MysteryBountyPanel
              tournamentId={selectedTournament.id}
              isMysteryBounty
              data={mysteryBounty}
              currentUserId={currentUser.id === 'guest' ? null : currentUser.id}
              isCompleted={selectedTournament.status === 'COMPLETED'}
              unitCents={selectedUnitCents}
              arena
            />
          )}

          {/* Final standings (Initiative 13) */}
          {selectedTournament.status === 'COMPLETED' && (
            <>
              <h3 className="tourn-heading">Final Standings</h3>
              <div className="tourn-rows">
                {selectedPayouts.slice(0, 3).map((p, i) => {
                  /* The prize the engine actually recorded for that place wins;
                     the shared ladder is only the preview when no row has it. */
                  const recorded = liveEntries.find((entry) => entry.position === p.place)?.prize;
                  const amount =
                    recorded !== undefined && Number.isFinite(recorded)
                      ? recorded
                      : selectedPlaceLadderPool === null
                        ? null
                        : placePrize(
                            selectedPlaceLadderPool,
                            selectedPayouts,
                            p.place,
                            selectedUnitCents
                          );
                  return (
                    <div key={i} className="tourn-row arena-ledger-row">
                      <span className="sc-label">{ordinal(p.place)}</span>
                      <span className="tourn-value tourn-value--gold">
                        {amount === null ? '-' : compactChips(amount)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </ClubPageSection>
      ) : (
        <ClubPageSection as="div" arena className="tournament-console" title="Select A Tournament">
          <p className="tourn-copy">Tap A Tournament To View Details And Register.</p>
        </ClubPageSection>
      )}

      {/* Create Modal */}
      {showCreateModal && clubId && (
        <CreateTournamentModal
          clubId={clubId}
          onClose={() => setShowCreateModal(false)}
          onSuccess={() => {
            setShowCreateModal(false);
            tournamentService
              .getTournaments(clubId)
              .then(setTournaments)
              .catch((e) => console.warn('[TournamentPage] Refresh after create failed:', e));
          }}
        />
      )}

      {/* ── Mystery bounty (2026-08-20) ─────────────────────────────────────
          Was MysteryBountyReveal: a purple ENVELOPE that opened itself after
          1200ms. Replaced with the same chest the table uses, so a player who
          is watching from the tournament page and one who is sitting at the
          table see the same event the same way. Two different reveals for one
          prize is how a product starts feeling assembled rather than built. */}
      <MysteryBountyChest
        data={lobbyChest}
        unitCents={selectedUnitCents}
        viewerUserId={user?.id ?? null}
        queuedBehind={lobbyChestQueue.pending}
        onDone={lobbyChestQueue.complete}
      />
    </div>
  );
}

/* LegacyCreateTournamentModal was DELETED 2026-08-27. It was defined here
   and rendered by nothing — the live modal is components/club/
   CreateTournamentModal, imported at the top of this file — yet it still
   contained a reachable tournamentService.createTournament call. Dead code
   on a money path is a hazard, not a spare part. */
