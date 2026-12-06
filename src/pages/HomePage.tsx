import { readKingsClubDisplayTotals } from '../services/KingsClubDisplayService';
import { usePlayerPreference } from '../hooks/usePlayerPreference';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * CLUB ARENA — Home Page (World Hub Cinematic Design)
 * ═══════════════════════════════════════════════════════════════════════════════
 * Phase 4: 16 Advanced Enhancements
 * - Architecture: Extracted ClubContextMenu and club selection
 * - Core UX: Keyboard shortcuts, pin favorites, leave confirmation, timestamps
 * - Polish: Card entrance, prefetch, search, haptic, sound, seasonal, tooltip
 * - Accessibility: ARIA, focus traps, keyboard nav, offline indicator
 */

import {
  useState,
  useEffect,
  useRef,
  useCallback,
  Suspense,
  Component,
  useMemo,
  type ReactNode,
  type ErrorInfo,
} from 'react';
import { useSearchParams } from 'react-router-dom';
import { unionRouteRef } from '../utils/unionIdResolver';
/* Dan 2026-08-28: HomePage is the in-tab lobby's fallback branch when no home
   club is resolved, so it inherits the same rule. See InTabLobbyContext.tsx. */
import { useAppNavigate, useInTabLobby } from '../context/InTabLobbyContext';
import { COUNT_UNKNOWN } from '../lib/countFigure';
import { clubCardActiveSource } from '../lib/clubCardActiveSource';
import { DIAMOND_ARENA_CLUB_ID, SHARK_CLUB_ID } from '../lib/constants';
import { supabase, getAuthUser } from '../lib/supabase';
import { ClubsService } from '../services/ClubsService';
import { UnionService } from '../services/UnionService';
import { ClubJoinService } from '../services/ClubJoinService';
import { ClubEntryTrustService, type ClubEntryFlags } from '../services/ClubEntryTrustService';
import { backfillClubCards } from '../services/ClubCardBackfill';
import { useToast } from '../components/common/Toast';
import GlobalHeader from '../components/navigation/GlobalHeader';
import FloatingOrbs from '../components/home/FloatingOrbs';
import haptic from '../services/HapticService';

import { playPremiumSfx } from '../utils/playPremiumSfx';
import { useMasterBusSubscription } from '../hooks/useMasterBusSubscription';
import ClubContextMenu from '../components/home/ClubContextMenu';
import {
  mergeCashierWalletDirectory,
  isUnionEntity,
  resolveCashierWallet,
  resolveTargetClub,
  readLastClubId,
  readCachedQuickLinkClubs,
  rememberLastClub,
  primeUnionFlags,
  writeCachedQuickLinkClubs,
} from '../utils/clubQuickLink';
import CarouselSection from '../components/home/CarouselSection';
import { savedPinnedClubIds } from '../components/home/arenaSelection';
import ClubEntryActionBar from '../components/home/ClubEntryActionBar';
import { getClubLevelFromMembers } from '../utils/clubLevels';
import type { UserClub, ClubStats } from '../components/home/CarouselSection';
import { useFocusTrap } from '../hooks/useFocusTrap';

import { STORAGE_KEYS } from '../lib/storage';
import '../components/ops/ArenaOps.css';
/* Before the module sheet: SpadeConsole.css must load first so this page's
   .consoleNarrow (--sc-max) can narrow the modal consoles it lays out. */
import { SpadeConsole } from '../components/console/SpadeConsole';
import styles from './HomePage.module.css';
import { titleCase } from '../utils/titleCase';
import { leaveClubWarning } from '../utils/leaveClubWarning';
import { reportError } from '../utils/errorReporter';
import PendingInviteForward from '../components/home/PendingInviteForward';
import { lazyWithRetry } from '../utils/lazyWithRetry';

// Lazy-load heavy components to reduce initial bundle
const CreateClubModal = lazyWithRetry(() => import('../components/modals/CreateClubModal'));
const JoinClubModal = lazyWithRetry(() => import('../components/modals/JoinClubModal'));
const DailyBonusEntry = lazyWithRetry(() => import('../components/daily-bonus/DailyBonusEntry'));
const FindPlayerModal = lazyWithRetry(() => import('../components/modals/FindPlayerModal'));

const SWR_CACHE_TTL = 60 * 60 * 1000; // 1 hour — skip stale cache from old sessions

// #12: Seasonal theme detection
function getSeasonalTheme(): string {
  const now = new Date();
  const month = now.getMonth() + 1;
  const day = now.getDate();
  if (month === 12 && day >= 15) return 'christmas';
  if (month === 1 && day <= 7) return 'newyear';
  if (month === 6 || month === 7) return 'wsop'; // WSOP season
  if (month === 10 && day >= 25) return 'halloween';
  return 'default';
}

// #12: Seasonal gradient overrides
const SEASONAL_GRADIENTS: Record<string, string> = {
  christmas: 'linear-gradient(180deg, #0a1218 0%, #0d1a0d 50%, #0a1218 100%)',
  newyear: 'linear-gradient(180deg, #0a0a12 0%, #1a0a1a 50%, #0a0a12 100%)',
  wsop: 'linear-gradient(180deg, #0a0a12 0%, #1a1205 50%, #0a0a12 100%)',
  halloween: 'linear-gradient(180deg, #0a0a12 0%, #1a0f05 50%, #0a0a12 100%)',
  default: '',
};

// ═══════════════════════════════════════════════════════════════════════════════
// Enhancement #10: Error Boundary Wrapper
// ═══════════════════════════════════════════════════════════════════════════════
interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class HomePageErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, errorMessage: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, errorMessage: error.message };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportError(info, 'HomePage.HomePage_ErrorBoundary');
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className={`${styles.errorBoundary} arena-workspace`}>
          <section
            className={`arena-case arena-ops-case ${styles.stateCase}`}
            role="alert"
            aria-labelledby="home-error-boundary-title"
          >
            <div className="arena-section-title">
              <h2 id="home-error-boundary-title">Something Went Wrong</h2>
              <small>Error</small>
            </div>
            <p className={styles.errorBoundaryMessage}>
              {titleCase(this.state.errorMessage) ||
                'An Unexpected Error Occurred. Please Try Again.'}
            </p>
            <div className={`${styles.stateActions} arena-switch arena-ops-keys arena-ops-primary`}>
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, errorMessage: '' })}
              >
                Retry
              </button>
            </div>
          </section>
        </div>
      );
    }
    return this.props.children;
  }
}

function HomePageInner() {
  useEffect(() => {
    document.title = 'Poker Arena | Smarter Poker';
  }, []);

  const navigate = useAppNavigate();
  /* Inside a "+" tab MultiTablePage already renders the header (inTab mode,
     with Hub/VIP/Messages opening in the tab). A second copy here would claim
     #global-header, publish the root height variable the pinned strip reads,
     and leave for /hub with window.location - unmounting every table. */
  const renderedInTab = useInTabLobby() !== null;
  const toast = useToast();

  // Component-level mount guard — prevents setState after unmount in user-triggered handlers
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  /** True when the membership fetch threw. Distinguishes "you have no clubs"
   *  from "we could not find out", which the lobby previously conflated. */
  const [loadFailed, setLoadFailed] = useState(false);
  // Directory readiness follows the request, not the six-second spinner or
  // a partial cache. Only a settled read can confirm an empty wallet list.
  const [directoryPending, setDirectoryPending] = useState(true);

  // The cache is account-scoped and may only be hydrated after getAuthUser has
  // established which account is active. Starting from a bare cached array
  // briefly exposed the previous account's club names during an account switch.
  const [userClubs, setUserClubs] = useState<UserClub[]>([]);
  const directoryOwnerRef = useRef<string | null>(null);
  // Multiple auth/bus refreshes can overlap. Only the newest request may
  // publish a directory or end its loading state; otherwise a slower response
  // from account A can repaint account A's clubs after account B signs in.
  const directoryRequestGenerationRef = useRef(0);
  // Canonical union ownership lives in `unions`, and a newly created union no
  // longer has to own a companion `clubs` row. Keep treasury destinations out
  // of the club carousel and merge them only into the Cashier directory.
  const [ownedUnionWallets, setOwnedUnionWallets] = useState<UserClub[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Per-club stats for featured card rendering
  // Club-card totals are live facts. Never hydrate them from localStorage or
  // fall back to denormalised clubs.member_count/online_count columns.
  const [clubStats, setClubStats] = useState<Record<string, ClubStats>>({});
  // Guard: prevent welcome toast from firing before first server fetch completes
  const hasFetchedOnceRef = useRef(false);

  // Enhancement #2: Context menu state
  const [contextMenu, setContextMenu] = useState<{
    visible: boolean;
    x: number;
    y: number;
    club: UserClub;
  } | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // #1: Keyboard shortcuts active flag
  const [showShortcutHint, setShowShortcutHint] = useState(false);

  // Pinned clubs follow the account across sessions and devices.
  const [savedPins, setPinnedClubIds] = usePlayerPreference<string[]>(
    'home:pinnedClubs',
    [],
    'global'
  );
  const pinnedClubIds = savedPinnedClubIds(JSON.stringify(savedPins));

  // #4: Leave confirmation modal
  const [leaveConfirm, setLeaveConfirm] = useState<{ visible: boolean; club: UserClub } | null>(
    null
  );
  /* A leave request is in flight. The ref guards against a double tap
     firing two ClubsService.leave calls before React re-renders; the state
     drives the disabled plates and blocks every dismiss path (backdrop, X,
     Cancel, Escape) so the player cannot lose sight of the outcome. */
  const [leavingClub, setLeavingClub] = useState(false);
  const leaveInFlightRef = useRef(false);
  const dismissLeaveConfirm = useCallback(() => {
    if (leaveInFlightRef.current) return;
    setLeaveConfirm(null);
  }, []);
  /* What the member holds in the club they are about to leave: `undefined`
     while it is being read (the Leave plate waits), `null` when it could not
     be read, otherwise the balance. Leaving sends it all to the club treasury,
     so the question has to say so (launch audit 2026-10-05). */
  const [leaveChips, setLeaveChips] = useState<number | null | undefined>(undefined);
  const leaveClubId = leaveConfirm?.visible ? leaveConfirm.club?.id : undefined;
  useEffect(() => {
    setLeaveChips(undefined);
    if (!leaveClubId) return;
    let cancelled = false;
    void (async () => {
      let chips: number | null = null;
      try {
        const { data: auth } = await getAuthUser();
        const userId = auth.user?.id;
        if (userId) {
          const { data, error } = await supabase
            .from('club_members')
            .select('chip_balance')
            .eq('club_id', leaveClubId)
            .eq('user_id', userId)
            .maybeSingle();
          if (!error && data) {
            const n = Number(data.chip_balance ?? 0);
            chips = Number.isFinite(n) ? n : null;
          }
        }
      } catch {
        chips = null;
      }
      if (!cancelled) setLeaveChips(chips);
    })();
    return () => {
      cancelled = true;
    };
  }, [leaveClubId]);

  // Club quick links (Cashier/Marketplace tiles) — target club selection
  const [quickLinkClubId] = useState<string | null>(() => readLastClubId());

  // #12: Seasonal theme
  const seasonalTheme = useMemo(() => getSeasonalTheme(), []);

  // #15: Online status
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  // JOIN A CLUB modal state
  const [showJoinModal, setShowJoinModal] = useState(false);
  const [joinIntent, setJoinIntent] = useState<{
    code: string;
    watchTableId: string | null;
    ref?: string | null;
  } | null>(null);
  const [showCreateClubModal, setShowCreateClubModal] = useState(false);
  const [entryFlags, setEntryFlags] = useState<ClubEntryFlags>({
    create_club: true,
    find_player: true,
    join_club: true,
  });
  useEffect(() => {
    ClubEntryTrustService.getFlags().then(setEntryFlags);
  }, []);

  // The legacy /?create=club deep link opens the create modal once.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    if (searchParams.get('create') === 'club') {
      setShowCreateClubModal(true);
      const next = new URLSearchParams(searchParams);
      next.delete('create');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  // Welcome-back chips (Dan 2026-11-04). The join-a-club nudge links to
  // /?join=<club code>&ref=<referral code>: open the join modal with the code
  // filled in. The chips email and the play nudge link to /?welcome=chips:
  // announce the moment so the push prompt may ask (its own policy decides
  // whether it is allowed to). Both params are consumed once.
  useEffect(() => {
    const joinCode = searchParams.get('join');
    const welcome = searchParams.get('welcome');
    if (!joinCode && !welcome) return;
    const next = new URLSearchParams(searchParams);
    if (joinCode) {
      setJoinIntent({
        code: joinCode.trim(),
        watchTableId: null,
        ref: searchParams.get('ref')?.trim() || null,
      });
      setShowJoinModal(true);
      next.delete('join');
      next.delete('ref');
    }
    if (welcome === 'chips') {
      void import('../lib/pushNudgePolicy').then((m) => m.requestPushNudge('welcome_chips'));
    }
    // Always consumed, whatever its value: leaving an unknown value in place
    // would re-run this effect on every params change.
    if (welcome !== null) next.delete('welcome');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  // Focus trapping for modals (accessibility). The join modal owns its own
  // trap internally (JoinClubModal) — the ref created here for it was never
  // attached to anything, so it trapped nothing while looking like it did.
  const leaveModalRef = useFocusTrap(!!leaveConfirm?.visible);

  // Find Player modal state
  const [showFindPlayerModal, setShowFindPlayerModal] = useState(false);

  // NOTE (2026-08-19): dedicated Shark Club stats state/machinery REMOVED.
  // The featured shark card is gone — the Shark Club renders as a normal
  // carousel card and its stats flow through the same per-club batch fetch
  // (fetchAllClubStats) as every other club. The old dedicated pipeline kept
  // a 20-second poll + realtime channel running with no consumer.

  // #15: Online/Offline detection
  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  // ═══════════════════════════════════════════════════════════════════════════════
  // DATA FETCHING (with SWR cache)
  // ═══════════════════════════════════════════════════════════════════════════════

  const fetchUserData = useCallback(
    async (skipLoading = false, getIsMounted?: () => boolean) => {
      const requestGeneration = ++directoryRequestGenerationRef.current;
      const isCurrentRequest = () =>
        directoryRequestGenerationRef.current === requestGeneration &&
        (!getIsMounted || getIsMounted());
      setDirectoryPending(true);
      if (!skipLoading) setIsLoading(true);

      // Safety timeout: never show loading spinner for more than 6 seconds.
      // Was 12 — on a saturated database that is 12 seconds of dimmed screen;
      // the SWR cache + retry UI handle the rest.
      const loadingTimeout = setTimeout(() => {
        if (isCurrentRequest()) setIsLoading(false);
      }, 6_000);

      try {
        if (!isCurrentRequest()) {
          clearTimeout(loadingTimeout);
          return;
        }

        const {
          data: { user: authUser },
        } = await getAuthUser();
        if (!isCurrentRequest()) return;
        if (authUser) {
          if (directoryOwnerRef.current !== authUser.id) {
            directoryOwnerRef.current = authUser.id;
            setUserClubs([]);
            setOwnedUnionWallets([]);
          }

          // Hydrate only an envelope written by this exact account. The auth
          // lookup is local/session-backed, so this keeps SWR speed without a
          // cross-account affiliation flash.
          if (!skipLoading) {
            try {
              const cacheTs = localStorage.getItem(STORAGE_KEYS.CLUBS_CACHE_TS);
              const isFresh = cacheTs && Date.now() - Number(cacheTs) < SWR_CACHE_TTL;
              const cached = isFresh ? readCachedQuickLinkClubs(authUser.id) : [];
              if (cached.length > 0) {
                setUserClubs(cached as UserClub[]);
                primeUnionFlags(cached);
                setIsLoading(false);
              }
            } catch {
              /* corrupt/quota-restricted cache: continue with the network */
            }
          }

          const [memberships, ownedUnions] = await Promise.all([
            ClubsService.getUserMemberships(authUser),
            // This is part of the Cashier directory contract, not optional
            // decoration. Let a failure reach the visible/retryable page error
            // instead of publishing a confidently incomplete wallet list.
            UnionService.getOwnedUnions(authUser.id),
          ]);
          // An account change, logout, or newer refresh invalidates this
          // response even when its component is still mounted.
          if (!isCurrentRequest() || directoryOwnerRef.current !== authUser.id) return;
          const clubs =
            memberships?.map(
              (m) =>
                ({
                  ...m.club,
                  is_owner: m.role === 'owner',
                  member_count: m.club?.member_count || 0,
                  // `clubs.is_union` is authoritative. Names are user content:
                  // an ordinary member club called "Union Poker Club" must not
                  // disappear from its members' Cashier directory.
                  entity_type: (m.club as any)?.is_union === true ? 'union' : 'club',
                }) as UserClub
            ) || [];
          // Union ownership is authority in its own right; no redundant
          // club_members/house-club row is required for this treasury entry.
          const nextOwnedUnionWallets: UserClub[] = ownedUnions.map((owned) => ({
            id: owned.id,
            slug: owned.slug,
            name: owned.name,
            logo_url: owned.avatarUrl,
            member_count: owned.memberCount,
            owner_id: owned.ownerId,
            union_id: owned.id,
            is_union: true,
            is_owner: true,
            entity_type: 'union',
          }));
          // UNION LAW (2026-08-19, Dan): the union house-club card (club.id ===
          // club.union_id) is only shown to its owner. Players enter through
          // their own club; union games appear inside the club lobby.
          const lawFilteredClubs = clubs.filter((c) => {
            const uid = (c as any).union_id as string | undefined;
            const isUnionHouseClub = c.entity_type === 'union' || (!!uid && c.id === uid);
            return !isUnionHouseClub || (c as any).is_owner;
          });
          if (!isCurrentRequest() || directoryOwnerRef.current !== authUser.id) return;
          setLoadFailed(false);
          setUserClubs(lawFilteredClubs);
          setOwnedUnionWallets(nextOwnedUnionWallets);
          // Enhancement #9: Update SWR cache (stats re-fetch keys off
          // displayClubIdsKey — no manual refresh counter needed)
          try {
            writeCachedQuickLinkClubs(authUser.id, lawFilteredClubs);
            localStorage.setItem(STORAGE_KEYS.CLUBS_CACHE_TS, String(Date.now()));
          } catch {
            /* quota */
          }
          /**
           * UNION LAW (2026-08-24). These rows came straight from `clubs` with
           * an authoritative `is_union`, so hand them to the union-flag memo
           * while we have them. Two reasons, and the second is the real one:
           *
           *  - it saves a `clubs.is_union` round trip per candidate the first
           *    time UnionSkinGuard or resolveLobbyClubId asks about a club;
           *  - it seeds that memo from the NETWORK rather than from
           *    localStorage. A legacy cache row carries no union signal at
           *    all, which is what let a stale cache hand back the union hub as
           *    a lobby destination (see cachedUnionFlag). Priming here means
           *    the fresh answer is already in memory before any stale row can
           *    be consulted.
           *
           * Deliberately AFTER the write above: if setItem throws on quota the
           * priming is still valid, and the flags are the half that matters.
           */
          primeUnionFlags(lawFilteredClubs);
        } else {
          if (!isCurrentRequest()) return;
          directoryOwnerRef.current = null;
          setUserClubs([]);
          setOwnedUnionWallets([]);
          try {
            localStorage.removeItem(STORAGE_KEYS.CLUBS_CACHE);
            localStorage.removeItem(STORAGE_KEYS.CLUBS_CACHE_TS);
          } catch {
            /* */
          }
        }
      } catch (err) {
        // 2026-08-21: this used to only toast. userClubs stayed at its initial
        // [], displayClubs then INJECTED the hardcoded Shark Club, and the
        // lobby rendered a confident one-club carousel - so a database outage
        // was indistinguishable from "you have been removed from your clubs".
        // That is exactly what happened when Postgres briefly refused
        // connections (57P03) and Midway Union and Club JAQK vanished.
        //
        // Record the failure so the carousel can say "could not load" instead
        // of quietly inventing a club list.
        if (isCurrentRequest()) {
          setLoadFailed(true);
          reportError(err, 'HomePage.Error_fetching_user_data');
          toast.error('Could Not Load Your Clubs');
        }
      } finally {
        clearTimeout(loadingTimeout);
        if (isCurrentRequest()) {
          setDirectoryPending(false);
          setIsLoading(false);
          hasFetchedOnceRef.current = true;
        }
      }
    },
    [toast]
  );

  // A join started before an auth redirect or network loss keeps its request
  // UUID in localStorage. Resume it from the lobby even if the player never
  // reopens the modal; the database RPC makes replay safe.
  useEffect(() => {
    let active = true;
    const resumeJoin = async () => {
      try {
        const result = await ClubJoinService.resumePending();
        if (!active || !result?.success || !result.club) return;
        if (result.status === 'pending') {
          toast.info(`Your request to join ${result.club.name} is pending approval.`);
        } else {
          toast.success(`Joined ${result.club.name}.`);
          navigate(`/clubs/${result.club.slug || result.club.id}`);
        }
      } catch (error) {
        reportError(error, 'HomePage.ResumePendingClubJoin');
      }
    };
    resumeJoin();
    window.addEventListener('online', resumeJoin);
    return () => {
      active = false;
      window.removeEventListener('online', resumeJoin);
    };
  }, [navigate, toast]);

  // Real-time updates handled by Supabase subscriptions + bus listeners below
  // No visibility refresh needed — data stays live via real-time channels

  useEffect(() => {
    let isMounted = true;
    // Fix 2: If SWR cache already gave us clubs, skip loading state (background refresh)
    const hasCachedClubs = userClubs.length > 0;
    fetchUserData(hasCachedClubs, () => isMounted);

    // ── Club membership changes: handled GLOBALLY, not by this page ──────────
    //
    // A `home-clubs-<uid>` channel used to be created here, subscribing to
    // `club_members` filtered by `user_id=eq.<uid>` and calling fetchUserData on
    // any event. Removed 2026-08-24: it was a duplicate subscription AND it was
    // torn down on every navigation away from Home, so returning re-negotiated
    // it.
    //
    // PostgresSyncHooks' `global_db_sync:<userId>` channel already carries the
    // IDENTICAL subscription - same table, same user_id filter - created once at
    // sign-in and never torn down by routing. It emits CLUB_UPDATED (debounced,
    // per club) on INSERT/UPDATE and CLUB_LEFT on DELETE, and this page ALREADY
    // subscribes to CLUB_JOINED, CLUB_LEFT and CLUB_UPDATED on the bus further
    // down. So the refresh path is unchanged; only the second, page-scoped
    // socket subscription is gone.
    //
    // Net effect: one fewer realtime subscription per user sitting on Home, and
    // no re-subscribe when they come back to it.

    // ═══════════════════════════════════════════════════════════════════════
    // MASTER BUS LISTENERS — cross-page state sync
    // ═══════════════════════════════════════════════════════════════════════

    return () => {
      isMounted = false;
      // Nothing to unsubscribe here any more: the club_members listener this
      // effect used to own now lives in PostgresSyncHooks' global channel (see
      // the note above). `isMounted` still guards the in-flight fetchUserData.
    };
  }, [fetchUserData]);

  useMasterBusSubscription(
    'CLUB_JOINED',
    () => {
      fetchUserData(true);
    },
    { debounce: 500 }
  );

  useMasterBusSubscription(
    'CLUB_LEFT',
    () => {
      fetchUserData(true);
    },
    { debounce: 500 }
  );

  useMasterBusSubscription(
    'CLUB_UPDATED',
    () => {
      fetchUserData(true);
    },
    { debounce: 500 }
  );

  // Union creation, rename, ownership transfer and deletion must update the
  // Cashier wallet directory without requiring a page reload.
  useMasterBusSubscription(
    'UNION_UPDATED',
    () => {
      fetchUserData(true);
    },
    { debounce: 500 }
  );

  // AUTH_STATE_CHANGED: immediate. Delaying this even briefly leaves the old
  // account's wallet names available to an already-open Cashier directory.
  useMasterBusSubscription('AUTH_STATE_CHANGED', (payload: any) => {
    if (payload.isAuthenticated) {
      if (directoryOwnerRef.current !== payload.userId) {
        directoryOwnerRef.current = payload.userId || null;
        setUserClubs([]);
        setOwnedUnionWallets([]);
      }
      fetchUserData(false);
    } else {
      // Invalidate any request that started before sign-out. There is no
      // replacement fetch in this branch to advance the generation for us.
      directoryRequestGenerationRef.current += 1;
      directoryOwnerRef.current = null;
      setDirectoryPending(false);
      setUserClubs([]);
      setOwnedUnionWallets([]);
      // Clear SWR cache to prevent stale club data leaking across logins
      try {
        localStorage.removeItem(STORAGE_KEYS.CLUBS_CACHE);
        localStorage.removeItem(STORAGE_KEYS.CLUBS_CACHE_TS);
      } catch {
        /* */
      }
    }
  });

  // Welcome toast for new users — auto-dismiss, once per device
  // Guard: only fires AFTER first fetch completes (prevents false-fire on cache miss)
  useEffect(() => {
    if (isLoading || !hasFetchedOnceRef.current || userClubs.length > 0) return;
    const key = 'club_arena_welcome_shown';
    if (localStorage.getItem(key)) return;
    try {
      localStorage.setItem(key, '1');
    } catch {
      /* quota */
    }
    toast.info('Welcome To Poker Arena - Choose An Arena Or Join A Club To Get Started!');
  }, [isLoading, userClubs.length, toast]);

  // Enhancement #6: Real-time stats refresh for ALL club cards
  // NOTE (2026-04-19): Unfiltered `club_members` + `table_seats` global listeners REMOVED.
  // These generated massive message volume. Club card stats now refresh via MasterBus events
  // (CLUB_JOINED, CLUB_LEFT, CLUB_UPDATED) already subscribed above.

  // ═══════════════════════════════════════════════════════════════════════════════
  // Enhancement #2: Context Menu handlers
  // ═══════════════════════════════════════════════════════════════════════════════
  const handleContextMenu = useCallback((e: React.MouseEvent, club: UserClub) => {
    e.preventDefault();
    setContextMenu({ visible: true, x: e.clientX, y: e.clientY, club });
  }, []);

  const handleLongPressStart = useCallback((club: UserClub, e: React.TouchEvent) => {
    e.stopPropagation();
    longPressTimer.current = setTimeout(() => {
      haptic.medium();
      const touch = e.touches[0];
      setContextMenu({ visible: true, x: touch.clientX, y: touch.clientY, club });
    }, 500);
  }, []);

  const handleLongPressEnd = useCallback(() => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  }, []);

  const closeContextMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  // Cleanup longPressTimer on unmount to prevent stale state updates
  useEffect(() => {
    return () => {
      if (longPressTimer.current) {
        clearTimeout(longPressTimer.current);
      }
    };
  }, []);

  // #1: Keyboard shortcut navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Browser and OS chords (Cmd+1, Ctrl+F, Alt+C ...) belong to the browser.
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // Don't trigger when typing in inputs or when modals are open
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      )
        return;
      if (showJoinModal || showCreateClubModal || showFindPlayerModal) {
        // Each dialog owns Escape so Create can protect a draft and nested
        // logo/privacy dialogs can close in the right order.
        return;
      }
      if (leaveConfirm?.visible) {
        if (e.key === 'Escape' && !leaveInFlightRef.current) {
          setContextMenu(null);
          setLeaveConfirm(null);
          setShowShortcutHint(false);
        }
        return;
      }
      if (typeof e.key !== 'string') return;
      const key = e.key.toLowerCase();
      // The shortcut sheet is a modal: only its own toggle and Escape act.
      if (showShortcutHint && key !== 'escape' && key !== '?') return;
      switch (key) {
        case '1':
          haptic.light();
          navigate('/challenges'); // Daily Challenges
          break;
        case '2':
          haptic.light();
          navigate('/leaderboard'); // Leaderboards
          break;
        case '3':
          haptic.light();
          navigate('/stats'); // Player Stats
          break;
        case '4': {
          haptic.light();
          playPremiumSfx('navigate');
          const target = loadFailed
            ? null
            : resolveCashierWallet(
                mergeCashierWalletDirectory(userClubs, ownedUnionWallets),
                quickLinkClubId
              );
          if (target) {
            rememberLastClub(target.id);
            navigate(
              isUnionEntity(target)
                ? `/unions/${target.slug || unionRouteRef(String(target.union_id || target.id))}/operations?tab=wallet`
                : `/clubs/${target.slug || target.id}/cashier`
            );
          } else if (directoryPending) {
            toast.info('Loading Cashier Directory');
          } else if (loadFailed) {
            toast.info('Retrying Cashier Directory');
            void fetchUserData(false, () => isMountedRef.current);
          } else toast.info('Join a club first to access the cashier');
          break;
        }
        case '5': {
          haptic.light();
          playPremiumSfx('navigate');
          const target = resolveTargetClub(userClubs);
          navigate(target ? `/marketplace?club=${target.id}` : '/marketplace');
          break;
        }
        case 'j':
          if (entryFlags.join_club) setShowJoinModal(true);
          else toast.info('Club joining is temporarily unavailable.');
          break;
        case 'c':
          if (entryFlags.create_club) setShowCreateClubModal(true);
          else toast.info('Club creation is temporarily unavailable.');
          break;
        case 'f':
          if (entryFlags.find_player) setShowFindPlayerModal(true);
          else toast.info('Player search is temporarily unavailable.');
          break;

        case '?':
          setShowShortcutHint((prev) => !prev);
          break;
        case 'escape':
          setContextMenu(null);
          setShowJoinModal(false);
          setShowCreateClubModal(false);
          setShowFindPlayerModal(false);
          setLeaveConfirm(null);
          setShowShortcutHint(false);
          break;
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    navigate,
    userClubs,
    ownedUnionWallets,
    quickLinkClubId,
    loadFailed,
    directoryPending,
    fetchUserData,
    showJoinModal,
    showCreateClubModal,
    showFindPlayerModal,
    entryFlags,
    toast,
    leaveConfirm?.visible,
    showShortcutHint,
  ]);

  // #2: Pin/unpin club
  const togglePinClub = useCallback(
    (clubId: string) => {
      setPinnedClubIds((prev) =>
        prev.includes(clubId) ? prev.filter((id) => id !== clubId) : [...prev, clubId]
      );
    },
    [setPinnedClubIds]
  );

  // #4: Leave club with confirmation
  const handleLeaveClub = useCallback(
    async (club: UserClub) => {
      // One leave request at a time: a double tap must not send two.
      if (leaveInFlightRef.current) return;
      leaveInFlightRef.current = true;
      setLeavingClub(true);
      // #2: Optimistic UI — immediately remove from list. The snapshot is
      // taken from the state the removal is applied to (not a render-time
      // closure), so the rollback restores exactly what was shown.
      const snapshot: { previousClubs: UserClub[] | null } = { previousClubs: null };
      setUserClubs((prev) => {
        snapshot.previousClubs = prev;
        return prev.filter((c) => c.id !== club.id);
      });
      try {
        await ClubsService.leave(club.id);
        if (!isMountedRef.current) return;
        toast.success('Left the club');
        // NOTE: ClubsService.leaveClub() already emits CLUB_LEFT + CLUB_UPDATED via bus
        // Background refresh to reconcile server state
        fetchUserData(true, () => isMountedRef.current);
        setLeaveConfirm(null);
      } catch (err: any) {
        if (!isMountedRef.current) return;
        // Rollback optimistic update
        const restore = snapshot.previousClubs;
        if (restore) setUserClubs(restore);
        toast.error(err?.message || 'Failed to leave club');
      } finally {
        leaveInFlightRef.current = false;
        if (isMountedRef.current) setLeavingClub(false);
      }
    },
    [toast, fetchUserData]
  );

  // ═══════════════════════════════════════════════════════════════════════════════
  // JOIN A CLUB LOGIC
  // ═══════════════════════════════════════════════════════════════════════════════
  const displayClubs = useMemo(() => {
    // Owner closure, October 30: hide Diamond for every role, including cached memberships.
    const clubs = userClubs.filter(
      (club) => club.id !== DIAMOND_ARENA_CLUB_ID && club.slug !== 'diamond-arena'
    );

    /* Inject Shark Club as the public featured demo, but ONLY once we actually
       know what the player's clubs are. Two separate ways that goes wrong, and
       both are covered here:

         loadFailed  - injecting after a failed fetch turns "we could not reach
           the database" into "you have exactly one club", which is both
           alarming and false.
         isLoading   - injecting DURING the first fetch renders a single fake
           Shark card, built from the hardcoded stub below with its fixed 580
           member count, which is then swapped for the real clubs seconds
           later. Measured on production: one fake card at 1.5s, three real
           ones by nine. It is also a tappable card for a club the player may
           not be in, shown before we know what they are in.

       The cold-start skeleton further down already covers the loading moment
       properly, so there is nothing to fill here. */
    const stillLoadingFirstList = isLoading && userClubs.length === 0;
    if (
      !loadFailed &&
      !stillLoadingFirstList &&
      !clubs.some((c) => Number(c.club_id) === SHARK_CLUB_ID)
    ) {
      clubs.push({
        id: 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
        club_id: SHARK_CLUB_ID,
        name: 'Kings Club',
        /* member_count is deliberately NOT seeded (2026-08-28). It used to
           carry a hard-coded 580 — a number nobody measured — and the sort
           immediately below ranks by member count, so a fabricated figure
           placed this card above real clubs with real members. The per-club
           stats fetch further down already resolves the true count for every
           id in this list, including this one; until it lands, unknown sorts
           as unknown rather than as "the biggest club you are in". */
        entity_type: 'club',
      });
    }

    // Phase 7 #3: Sort -- pinned first, then by member count descending, then alphabetical tiebreaker
    clubs.sort((a, b) => {
      const aPinned = pinnedClubIds.includes(a.id) ? 1 : 0;
      const bPinned = pinnedClubIds.includes(b.id) ? 1 : 0;
      if (bPinned !== aPinned) return bPinned - aPinned;
      const memberDiff =
        (clubStats[b.id]?.totalMembers ?? -1) - (clubStats[a.id]?.totalMembers ?? -1);
      if (memberDiff !== 0) return memberDiff;
      return (a.name || '').localeCompare(b.name || '');
    });
    return clubs;
  }, [userClubs, pinnedClubIds, loadFailed, isLoading, clubStats]);

  // Stable string identity of club IDs — avoids .map().join() allocation on every render
  const displayClubIdsKey = useMemo(() => displayClubs.map((c) => c.id).join(','), [displayClubs]);

  // ═══════════════════════════════════════════════════════════════════════════════
  // Per-club stats fetching — member count, club level, active players
  // ═══════════════════════════════════════════════════════════════════════════════
  useEffect(() => {
    if (displayClubs.length === 0) return;
    let isMounted = true;

    async function fetchAllClubStats() {
      // Offline Guard: Prevent error reporting log spam and failed network requests
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;

      const clubIds = displayClubs.map((c) => c.id);
      try {
        // Batch fetch club rows for level info
        // PERF 2026-08-23: the counts RPC was called with clubRows.map(c => c.id),
        // which is just clubIds filtered to rows that exist - so it waited a
        // whole round trip to learn something it already knew. Asking for a
        // count of a club id that does not exist simply returns nothing for it,
        // and the lookup below is by id, so a superset is harmless. Both now
        // fly at once.
        const memberCountsPromise = supabase
          .rpc('fn_batch_club_realtime_member_counts', { p_club_ids: clubIds })
          .then(
            (r) => r,
            (error) => ({ data: null, error })
          );
        const activeCountsPromise = supabase
          .rpc('fn_batch_club_realtime_active_counts', { p_club_ids: clubIds })
          .then(
            (r) => r,
            (error) => ({ data: null, error })
          );

        /* THE ARENA'S COUNT CANNOT COME FROM A MEMBERSHIP JOIN (2026-09-20).
           fn_batch_club_realtime_active_counts reaches its seats through
           `club_members ... status IN ('active','approved')`. Diamond
           membership is an ENTITLEMENT: the arena holds a single row whose
           status is `automatic`, so that join matches nobody and the count it
           returns is structurally 0 - not a measurement, an artifact of the
           shape of the question. Verified on production 2026-09-20: one
           club_members row (status `automatic`), clubs.member_count 0, and the
           batch RPC answering active=0 while the arena carried 17 live tables.

           get_club_players_playing counts DISTINCT live seats at the tables a
           lobby can see and never joins club_members at all, so it answers the
           same question honestly for an entitlement arena. It returns NULL for
           a club it cannot resolve, which stays NULL here: unknown is its own
           outcome and never becomes a zero (CLAUDE.md 10.86 rule 1). */
        const arenaOnCarousel = clubIds.includes(DIAMOND_ARENA_CLUB_ID);
        const arenaSeatsPromise = arenaOnCarousel
          ? supabase.rpc('get_club_players_playing', { p_club_key: DIAMOND_ARENA_CLUB_ID }).then(
              (r) => r,
              (error) => ({ data: null, error })
            )
          : null;

        const kingsClub = displayClubs.find((club) => Number(club.club_id) === SHARK_CLUB_ID);
        const kingsDisplayPromise = kingsClub ? readKingsClubDisplayTotals() : null;

        const { data: clubRows, error: clubRowsError } = await supabase
          .from('clubs')
          .select(
            'id, union_id, settings, member_count, level, hierarchy_units_rounded_up, player_threshold_current, player_threshold_next, hierarchy_threshold_current, hierarchy_threshold_next'
          )
          .in('id', clubIds);
        if (clubRowsError) reportError(clubRowsError, 'HomePage.Failed_to_fetch_club_stats');

        if (!isMounted || !clubRows) return;

        const statsMap: Record<string, ClubStats> = {};

        // Batch ALL clubs' active-player counts into ONE RPC instead of one per
        // club (was a fan-out on the hottest page).
        const activeCountMap = new Map<string, number>();
        /* Dan 2026-09-09: "each club shows 300-549 active players, but only
           showing a handful of cash games open and players sitting". One
           number mixed cash seats with tournament seats. The RPC now splits
           it - cash_count / event_count, both distinct players - and the card
           prints the split under the total. */
        const activeSplitMap = new Map<string, { cash: number; events: number }>();
        try {
          const { data: batchCounts } = await activeCountsPromise;
          for (const r of batchCounts || []) {
            activeCountMap.set(r.club_id, Number(r.active_count) || 0);
            activeSplitMap.set(r.club_id, {
              cash: Number((r as any).cash_count) || 0,
              events: Number((r as any).event_count) || 0,
            });
          }
        } catch (e) {
          reportError(e, 'HomePage.batchActiveCounts');
        }

        /* The LIVE member count, not the denormalised column.
           ClubsService.getUserMemberships already replaces club.member_count
           with an fn_batch_club_member_counts result precisely because the
           column goes stale. This effect re-queries `clubs` and would otherwise
           throw that away and go back to the stale number - which then feeds
           BOTH the level ladder and the active-player clamp below, so one stale
           column silently wrongs three stats at once. */
        const memberCountMap = new Map<string, number>();
        try {
          const { data: batchCounts } = await memberCountsPromise;
          for (const r of batchCounts || [])
            memberCountMap.set(r.club_id, Number(r.member_count) || 0);
        } catch (e) {
          reportError(e, 'HomePage.batchRealtimeMemberCounts');
        }

        /* Live seats in the Diamond Arena. `undefined` means the read never
           answered, which the card prints as an unknown rather than a zero. */
        let arenaSeated: number | undefined;
        if (arenaSeatsPromise) {
          try {
            const { data, error } = await arenaSeatsPromise;
            if (error) reportError(error, 'HomePage.arenaPlayersPlaying');
            else if (typeof data === 'number') arenaSeated = data;
          } catch (e) {
            reportError(e, 'HomePage.arenaPlayersPlaying.threw');
          }
        }

        // Process each club in parallel
        await Promise.allSettled(
          clubRows.map(async (club: any) => {
            const isEntitlementArena = club.id === DIAMOND_ARENA_CLUB_ID;

            /* The arena has no membership to count, so it is not gated on a
               member count and never clamped against one. A clamp needs a
               ceiling that MEANS something; clubs.member_count is 0 here and
               always will be, because nobody is a row in this club. */
            if (isEntitlementArena) {
              if (isMounted) {
                statsMap[club.id] = {
                  totalMembers: null,
                  clubLevel: null,
                  /* The read has already resolved by here, so an absent
                     figure means it FAILED, not that it is pending. */
                  activePlayers: arenaSeated ?? COUNT_UNKNOWN,
                  activeCash: null,
                  activeEvents: null,
                };
              }
              return;
            }

            const memberCount = memberCountMap.get(club.id);
            if (memberCount == null) return;

            const activePlayers = activeCountMap.get(club.id) ?? null;
            const activeSplit = activeSplitMap.get(club.id) ?? null;

            /* Dan 2026-08-20: "a true 'club level' level 1-55 that is
               determined based on how many players are inside a club."

               This used to be getClubLevel(), a MAX() of a player curve and a
               HIERARCHY curve — so a club levelled up by appointing agents,
               and the badge answered a question nobody was asking. Level is
               now purely member count, on the published 1-55 ladder that
               public.fn_club_level_for_members mirrors. `effectiveLevel` (the
               stored clubs.level) is left alone for the progress bars that
               still read the legacy threshold columns. */
            const clubLevel = getClubLevelFromMembers(memberCount);
            if (isMounted) {
              statsMap[club.id] = {
                totalMembers: memberCount,
                clubLevel,
                /* Active players cannot exceed members - but only clamp when we
                   actually KNOW the member count. Clamping against an unknown
                   (0) protects nothing; it just reports zero players at a club
                   with tables running, which is the more alarming of the two
                   wrong answers. */
                activePlayers:
                  activePlayers == null
                    ? null
                    : memberCount > 0
                      ? Math.min(activePlayers, memberCount)
                      : activePlayers,
                activeCash: activeSplit?.cash ?? null,
                activeEvents: activeSplit?.events ?? null,
              };
            }
          })
        );

        if (kingsClub && kingsDisplayPromise) {
          const totals = await kingsDisplayPromise;
          if (totals && statsMap[kingsClub.id]) statsMap[kingsClub.id].kingsDisplayTotals = totals;
        }

        /* ── A UNION MEMBER CLUB'S CASH / EVENTS SPLIT IS THE UNION FLOOR ──
           Dan 2026-11-12: "WHY DOES IT SAY 2 CASH - 0 EVENTS ON THE BOTTOM? IT
           SHOULD BE SAYING MANY HANDS ARE IN THE MIDWAY UNION."

           A club that joins a union has no floor of its own: every one of its
           cash games and tournaments is removed before it may join (HARD
           RULE), and its players sit at the UNION's tables. The split under
           ACTIVE counted only this club's own members seated there, so Kings
           Club read 2 CASH / 0 EVENTS while the Midway Union floor it plays on
           carried hundreds of players at cash and in events. For a member club
           the split now reports the union floor it shares (distinct players,
           same RPC the union's own card uses) and the card names that union
           over the split, so the figure says whose floor it is. A standalone
           club keeps its own floor. The ACTIVE total is untouched. */
        /* Dan 2026-11-26: "ONCE A CLUB 'JOINS THE UNION' THERE CLUB DATA SHOULD
           REPORT WHATS 'LIVE IN THE UNION' AT THAT MOMENT. IT SHOULD NO LONGER
           DISPLAY THERE CLUB DATA BY DEFAULT. THEY CAN CHANGE IT IN THE CLUB
           SETTINGS." So a member club's ACTIVE total is the union floor too,
           unless its settings chose 'club' (clubCardActiveSource, the same rule
           as public.fn_club_card_active_source). A club that chose its own data
           keeps its own total AND its own split. */
        const memberClubUnion = new Map<string, string>();
        for (const row of clubRows as any[]) {
          const shown = displayClubs.find((c) => c.id === row.id);
          if (!row.union_id || !shown || shown.entity_type === 'union') continue;
          if (row.id === DIAMOND_ARENA_CLUB_ID || !statsMap[row.id]) continue;
          if (clubCardActiveSource(row) !== 'union') {
            statsMap[row.id] = { ...statsMap[row.id], activeSource: 'club' };
            continue;
          }
          memberClubUnion.set(row.id, String(row.union_id));
        }
        if (memberClubUnion.size > 0 && isMounted) {
          const floorUnionIds = Array.from(new Set(memberClubUnion.values()));
          try {
            const [floorResult, floorNamesResult, floorPlayersResult] = await Promise.all([
              supabase.rpc('fn_batch_union_realtime_active_counts', {
                p_union_ids: floorUnionIds,
              }),
              supabase.from('unions').select('id, name').in('id', floorUnionIds),
              // Use the same measured union floor as the invitation.
              supabase.rpc('fn_batch_union_floor_players', { p_union_ids: floorUnionIds }),
            ]);
            if (floorResult.error) reportError(floorResult.error, 'HomePage.memberClubUnionFloor');
            const floorSplit = new Map<string, { cash: number; events: number }>();
            for (const r of (floorResult.data as any[]) || [])
              floorSplit.set(String(r.union_id), {
                cash: Number(r.cash_count) || 0,
                events: Number(r.event_count) || 0,
              });
            if (floorPlayersResult.error)
              reportError(floorPlayersResult.error, 'HomePage.memberClubUnionFloorPlayers');
            const floorPlayers = new Map<string, number>();
            for (const r of (floorPlayersResult.data as any[]) || [])
              floorPlayers.set(String(r.union_id), Number(r.active_count) || 0);
            const floorName = new Map<string, string>();
            for (const r of (floorNamesResult.data as any[]) || [])
              if (r?.name) floorName.set(String(r.id), String(r.name));
            for (const [clubId, unionId] of memberClubUnion) {
              const split = floorSplit.get(unionId);
              // No answer for the union leaves the club's own split in place;
              // an unknown never becomes a zero.
              if (!split) continue;
              const unionPlaying = floorPlayers.get(unionId) ?? null;
              statsMap[clubId] = {
                ...statsMap[clubId],
                /* The ACTIVE total is what is live in the union right now.
                   No union read, no union total: the club's own figure stays
                   rather than printing an unknown as a zero. */
                ...(unionPlaying != null
                  ? { activePlayers: unionPlaying, activeSource: 'union' as const }
                  : {}),
                activeCash: split.cash,
                activeEvents: split.events,
                splitFloorLabel: (floorName.get(unionId) || 'Union').toUpperCase(),
                // Unknown stays unknown: no union total is printed without its read.
                floorPlaying: unionPlaying,
              };
            }
          } catch (e) {
            reportError(e, 'HomePage.memberClubUnionFloor.threw');
          }
        }

        // ── Union stats overlay: fetch from `unions` table for union-type clubs ──
        // The `clubs` table row for unions has stale/minimal data (level=1, member_count=1).
        // The real aggregated stats (level=26, total_players=622) live in the `unions` table.
        // IMPORTANT: clubs.id ≠ unions.id — we use clubs.union_id (FK) to bridge.
        const unionTypeClubs = displayClubs.filter((c) => c.entity_type === 'union');
        if (unionTypeClubs.length > 0 && isMounted) {
          try {
            // Build mapping: union UUID (from clubs.union_id FK) → club.id (for statsMap key)
            const unionIdToClubId: Record<string, string> = {};
            const realUnionIds: string[] = [];
            for (const c of unionTypeClubs) {
              const uid = (c as any).union_id as string | undefined;
              if (uid) {
                unionIdToClubId[uid] = c.id;
                realUnionIds.push(uid);
              }
            }

            if (realUnionIds.length === 0) throw new Error('No union_id FK found on union clubs');

            const [unionRowsResult, unionMembersResult, unionActiveResult] = await Promise.all([
              supabase
                .from('unions')
                .select(
                  'id, level, total_players, member_count, hierarchy_units_rounded_up, player_threshold_current, player_threshold_next, hierarchy_threshold_current, hierarchy_threshold_next'
                )
                .in('id', realUnionIds),
              supabase.rpc('fn_batch_union_realtime_member_counts', {
                p_union_ids: realUnionIds,
              }),
              supabase.rpc('fn_batch_union_realtime_active_counts', {
                p_union_ids: realUnionIds,
              }),
            ]);
            const unionRows = unionRowsResult.data;

            if (unionRows && isMounted) {
              /* ── Dan 2026-08-20: "'active players' isn't working inside the
                 club cards." ──

                 For unions it was flatly wrong, not merely stale. This summed
                 per-club active counts over `union_clubs` — the union's MEMBER
                 clubs — and never looked at the union's OWN club row, which is
                 exactly where its tables live. Midway Union had 377 players
                 seated across 72 running tables and its card read 0. Summing
                 per-club counts also double-counted anyone seated in two member
                 clubs at once.

                 fn_union_active_player_counts answers for the union directly:
                 DISTINCT users across the union's own club row AND its member
                 clubs, in one query. */
              const unionMemberMap: Record<string, number> = {};
              const unionActiveMap: Record<string, number> = {};
              const unionSplitMap: Record<string, { cash: number; events: number }> = {};
              for (const r of unionMembersResult.data || [])
                unionMemberMap[(r as any).union_id] = Number((r as any).member_count) || 0;
              for (const r of unionActiveResult.data || []) {
                unionActiveMap[(r as any).union_id] = Number((r as any).active_count) || 0;
                unionSplitMap[(r as any).union_id] = {
                  cash: Number((r as any).cash_count) || 0,
                  events: Number((r as any).event_count) || 0,
                };
              }

              for (const u of unionRows) {
                const clubId = unionIdToClubId[u.id]; // Map back to clubs.id for statsMap
                if (!clubId) continue;
                const totalMembers = unionMemberMap[u.id];
                if (totalMembers == null) continue;
                // Same 1-55 member ladder as a club — a union is measured by
                // the players under it, on the same scale, so the two numbers
                // sitting side by side on a carousel mean the same thing.
                const clubLevel = getClubLevelFromMembers(totalMembers);
                const unionActive = unionActiveMap[u.id] ?? null;
                statsMap[clubId] = {
                  totalMembers,
                  clubLevel,
                  // Same reasoning as the club clamp above: only clamp against a
                  // member count we actually have.
                  activePlayers:
                    unionActive == null
                      ? null
                      : totalMembers > 0
                        ? Math.min(unionActive, totalMembers)
                        : unionActive,
                  activeCash: unionSplitMap[u.id]?.cash ?? null,
                  activeEvents: unionSplitMap[u.id]?.events ?? null,
                };
              }
            }
          } catch (e) {
            reportError(e, 'HomePage.Union_stats_overlay_failed');
          }
        }

        if (isMounted) {
          setClubStats(statsMap);
          // Lazy-backfill baked card images for clubs missing card_image_url.
          // Only a club's OWNER may write its card (storage policy "club cards
          // club owner insert", owner decision 2026-10-07), so a member's
          // browser never tries for someone else's club.
          const backfillTargets = displayClubs
            .filter(
              (c) =>
                c.is_owner === true &&
                c.entity_type !== 'union' &&
                c.logo_url &&
                !c.card_image_url &&
                c.club_id
            )
            .map((c) => ({
              id: c.id,
              club_id: Number(c.club_id),
              name: c.name || 'Club',
              logo_url: c.logo_url!,
            }));
          if (backfillTargets.length > 0) {
            backfillClubCards(backfillTargets).catch(() => {});
          }
        }
      } catch (err) {
        reportError(err, 'HomePage.Failed_to_fetch_club_stats');
      }
    }

    fetchAllClubStats();
    // BUGFIX 2026-07-24: near-real-time active counts for every visible club card
    // via a poll (the table_seats realtime listener was removed for write volume).
    //
    // PERF 2026-08-24: this is the Home page - it is mounted for EVERY user, and
    // each tick runs a multi-query club-stats fetch plus fn_union_active_player_counts
    // plus a unions select. At 20s with NO visibility gate it kept firing in
    // background tabs forever, so a player who left Home open in another tab was
    // billing the database three queries every 20 seconds indefinitely.
    //
    // Two changes:
    //   * 20s -> 45s. These are "players seated" counts on lobby cards, not
    //     anything the player acts on; 45s is still near-real-time to the eye.
    //   * skip the tick entirely while the tab is hidden, and fetch once on the
    //     way back so a returning player never reads a stale card. This is the
    //     pattern club/ClubDashboard.tsx:238 already uses correctly.
    const POLL_MS = 45000;
    const tick = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      fetchAllClubStats();
    };
    const allStatsPoll = setInterval(tick, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') fetchAllClubStats();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      isMounted = false;
      clearInterval(allStatsPoll);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // Stats re-fetch naturally when displayClubIdsKey changes (membership changes)
  }, [displayClubs.length, displayClubIdsKey]);

  return (
    <div
      className={`${styles.container} arena-workspace`}
      style={
        SEASONAL_GRADIENTS[seasonalTheme]
          ? { background: SEASONAL_GRADIENTS[seasonalTheme] }
          : undefined
      }
      role="main"
      aria-label="Poker Arena Home"
    >
      {/* ═══════════════════════════════════════════════════════════════════════
                CINEMATIC BACKGROUND LAYERS — World Hub Aesthetic
            ═══════════════════════════════════════════════════════════════════════ */}
      <div className={styles.gridFloor}></div>
      <div className={styles.volumetricLight}></div>
      <div className={styles.vignette}></div>

      {/* Enhancement #6: Circuit brain background overlay */}
      <div className={styles.circuitOverlay}></div>
      {/* Enhancement #1 & P4-1: 100% Random Floating Orbs replacing static dust/neurons */}
      <FloatingOrbs count={20} color="rgba(0, 212, 255, 0.8)" />

      {/* GLOBAL HEADER (the container supplies it inside a "+" tab) */}
      {!renderedInTab && <GlobalHeader />}

      {/* #15: Offline indicator banner */}
      {!isOnline && (
        <div className={`${styles.offlineBanner} sc-ink--red`} role="alert">
          <span>Offline - Showing Cached Data</span>
        </div>
      )}

      {/* #1: Keyboard shortcut hint overlay */}
      {showShortcutHint && (
        <div className={styles.shortcutOverlay} onClick={() => setShowShortcutHint(false)}>
          <div
            className={styles.shortcutSheet}
            role="dialog"
            aria-modal="true"
            aria-labelledby="home-shortcuts-title"
            onClick={(e) => e.stopPropagation()}
          >
            {/* The dialog role sits on the sheet, not the console: metallic-popups
                plates every [role='dialog'] > [class*='__head'] with !important. */}
            <SpadeConsole
              onClose={() => setShowShortcutHint(false)}
              crest="flat"
              title="Keyboard Shortcuts"
              titleId="home-shortcuts-title"
              pill="Keys"
              foot="foot"
            >
              <div className={styles.shortcutGrid}>
                {[
                  ['1', 'Daily Challenges'],
                  ['2', 'Leaderboards'],
                  ['3', 'Player Stats'],
                  ['4', 'Cashier'],
                  ['5', 'Marketplace'],
                  ['J', 'Join A Club'],
                  ['C', 'Create A Club'],
                  ['F', 'Find A Player'],

                  ['?', 'Toggle This Help'],
                  ['Esc', 'Close Modals'],
                ].map(([key, desc]) => (
                  <div key={key} className={styles.shortcutRow}>
                    <kbd className={`${styles.shortcutKey} sc-ink--blue`}>{key}</kbd>
                    <span className={`${styles.shortcutDesc} sc-ink--silver`}>{desc}</span>
                  </div>
                ))}
              </div>
              <button
                type="button"
                className={`${styles.word} sc-ink--muted`}
                onClick={() => setShowShortcutHint(false)}
              >
                Close
              </button>
            </SpadeConsole>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════════
                MAIN CONTENT — Scrollable card layout
            ═══════════════════════════════════════════════════════════════════════ */}
      <div className={styles.mainContent}>
        {/* Dan 2026-11-28: no image header banner above the action bar on the Poker Arena lobby;
            keep a screen-reader h1 so landmark/heading accessibility stays intact. */}
        <h1 className={styles.srOnly}>Poker Arena</h1>
        {/* ═══════════════════════════════════════════════════════════════════════
                    HORIZONTAL ACTION BAR — Dan 2026-10-23: Create A Club, Find A Player
                    and Join A Club lead the arena again; the Play Poker plate is retired.
                ═══════════════════════════════════════════════════════════════════════ */}
        <ClubEntryActionBar
          flags={entryFlags}
          onCreate={() => {
            haptic.light();
            ClubEntryTrustService.track('action_bar', 'opened', {
              outcome: 'viewed',
              metadata: { source: 'create' },
            });
            setShowCreateClubModal(true);
          }}
          onFind={() => {
            haptic.medium();
            ClubEntryTrustService.track('action_bar', 'opened', {
              outcome: 'viewed',
              metadata: { source: 'find' },
            });
            setShowFindPlayerModal(true);
          }}
          onJoin={() => {
            haptic.light();
            ClubEntryTrustService.track('action_bar', 'opened', {
              outcome: 'viewed',
              metadata: { source: 'join' },
            });
            setShowJoinModal(true);
          }}
        />

        {/* ═══════════════════════════════════════════════════════════════════════
                    CLUB CAROUSEL — Swipeable: [User Clubs ← SHARK CLUB (center) → User Clubs]
                ═══════════════════════════════════════════════════════════════════════ */}
        <div className={styles.carouselScrollFade}>
          <HomePageErrorBoundary>
            <CarouselSection
              displayClubs={displayClubs}
              clubStats={clubStats}
              pinnedClubIds={pinnedClubIds}
              navigate={navigate}
              handleContextMenu={handleContextMenu}
              handleLongPressStart={handleLongPressStart}
              handleLongPressEnd={handleLongPressEnd}
              onOpenJoinModal={() => setShowJoinModal(true)}
              onOpenCreateModal={() => setShowCreateClubModal(true)}
            />
          </HomePageErrorBoundary>
        </div>

        {/* Load FAILED — say so. Previously this case fell through to the
            hardcoded Shark Club injection and the lobby presented a confident
            one-club carousel, so an outage looked exactly like losing your
            clubs. "We could not find out" and "you have none" are different
            statements and must not render the same. */}
        {!isLoading && loadFailed && (
          <div className={styles.emptyStateCard}>
            <section className={`arena-case arena-ops-case ${styles.stateCase}`} role="status">
              <div className="arena-section-title">
                <h2>Could Not Load Your Clubs</h2>
                <small>Error</small>
              </div>
              <p className={styles.emptyStateDesc}>
                Your Clubs Are Still There - We Just Could Not Reach Them Right Now. This Is Usually
                Brief. Try Again In A Moment.
              </p>
              <div
                className={`${styles.stateActions} arena-switch arena-ops-keys arena-ops-primary`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setLoadFailed(false);
                    fetchUserData(false, () => true);
                  }}
                >
                  Try Again
                </button>
              </div>
            </section>
          </div>
        )}

        {/* Empty state — onboarding when user has no clubs */}
        {!isLoading && !loadFailed && hasFetchedOnceRef.current && displayClubs.length === 0 && (
          <div className={styles.emptyStateCard}>
            <section className={`arena-case arena-ops-case ${styles.stateCase}`}>
              <div className="arena-section-title">
                <h2>Welcome To Poker Arena</h2>
                <small>New</small>
              </div>
              <p className={styles.emptyStateDesc}>
                Join A Club To Play Poker With Friends, Compete On Leaderboards, And Earn Rewards.
              </p>
              <div className={`${styles.stateActions} ${styles.stateActionsDual}`}>
                <div className="arena-switch arena-ops-keys">
                  <button
                    type="button"
                    onClick={() => {
                      haptic.light();
                      setShowCreateClubModal(true);
                    }}
                  >
                    Create One
                  </button>
                </div>
                <div className="arena-switch arena-ops-keys arena-ops-primary">
                  <button
                    type="button"
                    onClick={() => {
                      haptic.medium();
                      setShowJoinModal(true);
                    }}
                  >
                    Join A Club
                  </button>
                </div>
              </div>
            </section>
          </div>
        )}

        {/* Welcome message for new users is handled as a toast popup (auto-dismiss) */}
      </div>

      {/* #17: Extracted Context Menu Component */}
      {contextMenu?.visible && (
        <ClubContextMenu
          club={contextMenu.club}
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={closeContextMenu}
          onLeave={() => {
            // #4: Show leave confirmation instead of immediate leave
            setLeaveConfirm({ visible: true, club: contextMenu.club });
            closeContextMenu();
          }}
          onPin={togglePinClub}
          isPinned={pinnedClubIds.includes(contextMenu.club.id)}
        />
      )}

      {/* #4: Leave Confirmation Modal */}
      {leaveConfirm?.visible && (
        <div className={styles.leaveOverlay} onClick={dismissLeaveConfirm}>
          <div
            ref={leaveModalRef}
            className={styles.leaveSheet}
            onClick={(e) => e.stopPropagation()}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="leave-confirm-title"
          >
            <SpadeConsole
              onClose={dismissLeaveConfirm}
              closeDisabled={leavingClub}
              eyebrow={titleCase(leaveConfirm.club?.name) || 'This Club'}
              title="Leave Club?"
              titleId="leave-confirm-title"
              pill="Leave"
              pillInk="red"
              plates={{
                secondary: {
                  label: 'Cancel',
                  disabled: leavingClub,
                  onClick: dismissLeaveConfirm,
                },
                primary: {
                  label: leavingClub ? 'Leaving...' : 'Yes, Leave Club',
                  ink: 'red',
                  disabled: leaveChips === undefined || leavingClub,
                  onClick: () => handleLeaveClub(leaveConfirm.club),
                },
              }}
            >
              <p className={`${styles.leaveCopy} sc-copy sc-copy--center`}>
                Are You Sure You Want To Leave{' '}
                <strong className="sc-ink--silver">
                  {titleCase(leaveConfirm.club?.name) || 'This Club'}
                </strong>
                ?{' '}
                {leaveChips === undefined ? 'Checking Your Chips...' : leaveClubWarning(leaveChips)}
              </p>
            </SpadeConsole>
          </div>
        </div>
      )}

      {/* JOIN A CLUB MODAL */}
      <Suspense fallback={null}>
        <JoinClubModal
          isOpen={showJoinModal}
          initialCode={joinIntent?.code}
          initialRef={joinIntent?.ref || undefined}
          onClose={() => {
            setShowJoinModal(false);
            setJoinIntent(null);
          }}
          onSuccess={(clubId) => {
            const watchTableId = joinIntent?.watchTableId;
            setShowJoinModal(false);
            setJoinIntent(null);
            navigate(watchTableId ? `/table/${watchTableId}?observer=1` : `/clubs/${clubId}`);
          }}
        />
      </Suspense>

      {/* CREATE A CLUB MODAL */}
      <Suspense fallback={null}>
        <CreateClubModal
          isOpen={showCreateClubModal}
          onClose={() => setShowCreateClubModal(false)}
          onSuccess={(clubId) => {
            setShowCreateClubModal(false);
            navigate(`/clubs/${clubId}?invite=1`);
          }}
        />
      </Suspense>

      {/* DAILY CLUB ARENA BONUS - once per day on entry (HomePage mounts
          outside AppLayout, so it hosts its own copy). */}
      <Suspense fallback={null}>
        <DailyBonusEntry />
      </Suspense>

      {/* FIND A PLAYER MODAL */}
      <Suspense fallback={null}>
        <FindPlayerModal
          isOpen={showFindPlayerModal}
          onClose={() => setShowFindPlayerModal(false)}
          onMembershipRequired={({ code, watchTableId }) => {
            setShowFindPlayerModal(false);
            setJoinIntent({ code, watchTableId });
            setShowJoinModal(true);
          }}
        />
      </Suspense>

      {/* Fix 1: Loading indicator — only on true cold start (no SWR cache), positioned
          inline so bottom row tiles always render regardless of loading state */}
      {isLoading && !userClubs.length && !hasFetchedOnceRef.current && (
        <div className={styles.loadingOverlay}>
          <span className={`${styles.loadingText} sc-label sc-ink--blue`}>Loading Arena</span>
        </div>
      )}
    </div>
  );
}

// Enhancement #10: Export wrapped with Error Boundary
export default function HomePage() {
  return (
    <HomePageErrorBoundary>
      <PendingInviteForward />
      <HomePageInner />
    </HomePageErrorBoundary>
  );
}
