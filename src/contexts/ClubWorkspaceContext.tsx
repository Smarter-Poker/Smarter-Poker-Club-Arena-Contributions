import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation } from 'react-router-dom';
import {
  getClubNavigationCapabilities,
  type ClubNavigationCapabilities,
} from '../config/clubArenaNavigation';
import { masterBus } from '../core/MasterBus';
import { supabase } from '../lib/supabase';
import { reportError } from '../utils/errorReporter';
import { resolveClubUUIDStrict } from '../utils/clubIdResolver';
import { useAuthUser } from '../hooks/useAuthUser';
import { isPlatformStaffRole } from '../utils/platformRoles';
import { DIAMOND_ARENA_SLUG } from '../lib/constants';
import { isDiamondHandHistoryScope } from '../utils/clubScopedPath';
import {
  readClubWorkspaceCache,
  removeClubWorkspaceCache,
  writeClubWorkspaceCache,
} from '../lib/clubWorkspaceCache';
import { withClubWorkspaceReadTimeout } from './clubWorkspaceReadTimeout';

export type ClubWorkspaceStatus = 'idle' | 'loading' | 'ready' | 'denied' | 'error';

export interface ClubWorkspaceValue extends ClubNavigationCapabilities {
  routeClubId: string | null;
  clubUUID: string | null;
  clubRole: string | null;
  membershipStatus: string | null;
  isMember: boolean;
  isPlatformStaff: boolean;
  status: ClubWorkspaceStatus;
  loading: boolean;
  error: string | null;
  isOffline: boolean;
  isStale: boolean;
  lastSyncedAt: number | null;
  reload: () => void;
}

const CLOSED_CAPABILITIES = getClubNavigationCapabilities(null, false);

const EMPTY_WORKSPACE: ClubWorkspaceValue = {
  routeClubId: null,
  clubUUID: null,
  clubRole: null,
  membershipStatus: null,
  isMember: false,
  isPlatformStaff: false,
  status: 'idle',
  loading: false,
  error: null,
  isOffline: false,
  isStale: false,
  lastSyncedAt: null,
  reload: () => undefined,
  ...CLOSED_CAPABILITIES,
};

const ClubWorkspaceContext = createContext<ClubWorkspaceValue>(EMPTY_WORKSPACE);

// A PostgREST request can remain pending when a pooled connection or the
// browser's fetch stack wedges. retryFetch can retry rejected requests, but it
// cannot retry a promise that never settles. Bound each authorization read so
// a club route reaches either its real member surface or its recoverable error
// state instead of showing PageSkeleton forever.

function getRouteClubId(pathname: string, search: string): string | null {
  const match = pathname.match(/^\/clubs\/([^/]+)/);
  const raw =
    match?.[1] ||
    (isDiamondHandHistoryScope(pathname, search)
      ? DIAMOND_ARENA_SLUG
      : new URLSearchParams(search).get('club'));
  if (!raw || raw === 'create') return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * One route-aware source of truth for club identity, membership, role, and
 * derived capabilities. Navigation, guards, and operator workspaces consume
 * this same state so the app cannot advertise one permission model while a
 * route enforces another.
 */
export function ClubWorkspaceProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const { user, isHydrating } = useAuthUser();
  const routeClubId = useMemo(
    () => getRouteClubId(location.pathname, location.search),
    [location.pathname, location.search]
  );
  const [clubUUID, setClubUUID] = useState<string | null>(null);
  const [clubRole, setClubRole] = useState<string | null>(null);
  const [membershipStatus, setMembershipStatus] = useState<string | null>(null);
  const [isPlatformStaff, setIsPlatformStaff] = useState(false);
  const [status, setStatus] = useState<ClubWorkspaceStatus>(routeClubId ? 'loading' : 'idle');
  const [error, setError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [loadedRouteClubId, setLoadedRouteClubId] = useState<string | null>(null);
  const [loadedUserId, setLoadedUserId] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [revision, setRevision] = useState(0);
  const [usingCachedAccess, setUsingCachedAccess] = useState(false);
  /** A re-check of the verified pair could not be answered; the page stays. */
  const [recheckFailed, setRecheckFailed] = useState(false);

  const reload = useCallback(() => setRevision((value) => value + 1), []);
  // The club and account whose access is currently verified as a member.
  // A re-check of that same pair keeps the verified answer on screen until
  // the new answer arrives: `loading` makes every guard unmount the page it
  // protects, so flipping back to it for a background re-check tore down the
  // roster, the cashier and every operations surface on each CLUB_UPDATED or
  // auth-hydration event, and aborted whatever they were reading. A
  // revocation still lands, because the new answer replaces the old one.
  const verifiedAccessRef = useRef<string | null>(null);
  const verifiedPlatformStaffRef = useRef<boolean>(false);

  useEffect(() => {
    const onOnline = () => {
      setIsOffline(false);
      reload();
    };
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [reload]);

  // A failed verification retries when the player comes back to the page,
  // not only when the network returns (2026-11-24). On a phone the usual way
  // out of a stalled read is switching apps or tabs and back, which fires no
  // 'online' event, so the fault card stayed up until Try Again was tapped.
  // Only while the card is showing, or while a verified page is waiting on a
  // re-check that could not be answered: a verified, current page never
  // re-reads on focus.
  useEffect(() => {
    if (status !== 'error' && !recheckFailed) return;
    const onReturn = () => {
      if (document.visibilityState === 'visible') reload();
    };
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, [status, recheckFailed, reload]);

  useEffect(() => {
    let cancelled = false;

    const clear = (nextStatus: ClubWorkspaceStatus) => {
      setClubUUID(null);
      setClubRole(null);
      setMembershipStatus(null);
      setIsPlatformStaff(false);
      setError(null);
      setUsingCachedAccess(false);
      setRecheckFailed(false);
      setStatus(nextStatus);
      setLoadedRouteClubId(routeClubId);
      setLoadedUserId(user?.id || null);
      verifiedAccessRef.current = null;
      verifiedPlatformStaffRef.current = false;
    };

    /* ONE READ AT A TIME, AND THE LAST ONE ASKED IS THE ONE THAT LANDS LAST
       (2026-11-29). A first read and the bus re-checks below used to overlap
       freely, so an older read failing after a newer one succeeded could put
       the fault card over a page that had just been verified. A signal that
       arrives while a read is out is kept, never dropped: one more read runs
       when this one has landed. A role/membership signal wins over a cold
       retry, so the queued read keeps refusing the cache fallback. */
    let reading = false;
    let queuedAllowCache: boolean | null = null;
    const request = (allowCacheFallback: boolean) => {
      if (cancelled) return;
      if (reading) {
        queuedAllowCache =
          queuedAllowCache === null ? allowCacheFallback : queuedAllowCache && allowCacheFallback;
        return;
      }
      reading = true;
      void load(allowCacheFallback).finally(() => {
        reading = false;
        if (cancelled || queuedAllowCache === null) return;
        const next = queuedAllowCache;
        queuedAllowCache = null;
        request(next);
      });
    };

    const load = async (allowCacheFallback = true) => {
      if (!routeClubId) {
        if (!cancelled) clear('idle');
        return;
      }
      if (!user?.id) {
        if (!cancelled && !isHydrating) clear('denied');
        return;
      }

      const accessKey = `${routeClubId}\u0000${user.id}`;
      if (verifiedAccessRef.current !== accessKey) setStatus('loading');
      setError(null);
      try {
        // This provider is mounted in the global shell. Keep the retry helper
        // out of the first-load bundle and fetch it only for contextual club
        // routes that actually need authorization reads.
        const { retryFetch } = await import('../utils/retryFetch');
        const resolvedId = await retryFetch(
          () =>
            withClubWorkspaceReadTimeout(
              (signal) => resolveClubUUIDStrict(routeClubId, signal),
              'Club identity lookup'
            ),
          { maxRetries: 3, baseDelayMs: 500 }
        );
        // These are authorization reads, but a transient PostgREST/network
        // failure is not an authorization verdict. Retry the existing
        // idempotent reads before the guard renders its recoverable fault
        // state; otherwise a single cold request can hide every club surface
        // from a member whose access is still valid.
        const [membershipResult, profileResult] = await Promise.all([
          retryFetch(() =>
            withClubWorkspaceReadTimeout(
              (signal) =>
                supabase
                  .from('club_members')
                  .select('role,status')
                  .eq('club_id', resolvedId)
                  .eq('user_id', user.id)
                  .abortSignal(signal)
                  .maybeSingle(),
              'Club membership lookup'
            )
          ),
          retryFetch(() =>
            withClubWorkspaceReadTimeout(
              (signal) =>
                supabase
                  .from('profiles')
                  .select('role')
                  .eq('id', user.id)
                  .abortSignal(signal)
                  .maybeSingle(),
              'Platform role lookup'
            )
          ),
        ]);
        if (cancelled) return;
        if (membershipResult.error) throw membershipResult.error;
        const alreadyVerified = verifiedAccessRef.current === accessKey;
        let nextIsPlatformStaff: boolean;
        if (profileResult.error) {
          reportError(profileResult.error, 'ClubWorkspace.Platform_role_lookup_failed', {
            routeClubId,
          });
          // A transient profiles lookup error on a background re-check is not a
          // demotion: flipping isPlatformStaff true -> false re-keys
          // ClubPrivateDataBoundary and resets every open private page.
          nextIsPlatformStaff = alreadyVerified ? verifiedPlatformStaffRef.current : false;
        } else {
          nextIsPlatformStaff = isPlatformStaffRole(profileResult.data?.role);
        }

        const nextMembershipStatus = membershipResult.data?.status || null;
        const isActive = ['active', 'approved'].includes(nextMembershipStatus || '');
        setClubUUID(resolvedId);
        setClubRole(membershipResult.data?.role || null);
        setMembershipStatus(nextMembershipStatus);
        setIsPlatformStaff(nextIsPlatformStaff);
        const verifiedAt = Date.now();
        setLastSyncedAt(verifiedAt);
        setUsingCachedAccess(false);
        setRecheckFailed(Boolean(profileResult.error && alreadyVerified && isActive));
        setStatus(isActive ? 'ready' : 'denied');
        setLoadedRouteClubId(routeClubId);
        setLoadedUserId(user.id);
        verifiedAccessRef.current = isActive ? accessKey : null;
        verifiedPlatformStaffRef.current = isActive ? nextIsPlatformStaff : false;
        if (isActive) {
          writeClubWorkspaceCache({
            userId: user.id,
            routeClubId,
            clubUUID: resolvedId,
            clubRole: membershipResult.data?.role || null,
            membershipStatus: nextMembershipStatus!,
            isPlatformStaff: nextIsPlatformStaff,
            verifiedAt,
          });
        } else {
          removeClubWorkspaceCache(user.id, routeClubId);
        }
      } catch (loadError) {
        reportError(loadError, 'ClubWorkspace.Load_failed', { routeClubId });
        if (!cancelled && verifiedAccessRef.current === accessKey) {
          /* A RE-CHECK THAT COULD NOT BE ANSWERED KEEPS THE VERIFIED PAGE
             (2026-11-29). This club and this account were verified, and a
             background re-check (a bus signal, the network or the tab coming
             back) failed after its retries: a timeout or an outage, not an
             answer. It used to clear the club and show the fault card, which
             every guard reads as "unmount the page", so a verified roster,
             cashier or operations page was thrown away and later rebuilt from
             nothing. The answer on screen stays, marked stale, and is asked
             again when the tab or the network comes back. Only an answer the
             server does give (inactive, denied, another role) replaces it.
             Pinned by tests/a-failed-recheck-keeps-the-verified-club.law.test.tsx. */
          setRecheckFailed(true);
          return;
        }
        if (!cancelled) {
          const cached = allowCacheFallback ? readClubWorkspaceCache(user.id, routeClubId) : null;
          if (cached) {
            setClubUUID(cached.clubUUID);
            setClubRole(cached.clubRole);
            setMembershipStatus(cached.membershipStatus);
            setIsPlatformStaff(cached.isPlatformStaff);
            setLastSyncedAt(cached.verifiedAt);
            setUsingCachedAccess(true);
            setError(null);
            setStatus('ready');
            setLoadedRouteClubId(routeClubId);
            setLoadedUserId(user.id);
            verifiedAccessRef.current = accessKey;
            return;
          }
          setClubUUID(null);
          setClubRole(null);
          setMembershipStatus(null);
          setIsPlatformStaff(false);
          setUsingCachedAccess(false);
          setError('Club Access Could Not Be Verified. Your Membership Has Not Been Changed.');
          setStatus('error');
          setLoadedRouteClubId(routeClubId);
          setLoadedUserId(user.id);
          verifiedAccessRef.current = null;
        }
      }
    };

    request(true);
    // A role/membership event may represent a revocation, so it must never be
    // hidden by the last verified cache. Manual retry and cold navigation may
    // use the short-lived fallback because protected RPCs still fail closed.
    const refresh = () => request(false);
    const unsubClub = masterBus.subscribeDebounced('CLUB_UPDATED', refresh, 300);
    const unsubRole = masterBus.subscribeDebounced('MEMBER_ROLE_CHANGED', refresh, 150);
    const unsubManagement = masterBus.subscribeDebounced(
      'GAME_MANAGEMENT_ACCESS_CHANGED',
      refresh,
      100
    );
    return () => {
      cancelled = true;
      unsubClub();
      unsubRole();
      unsubManagement();
    };
  }, [isHydrating, revision, routeClubId, user?.id]);

  const routeIsCurrent =
    loadedRouteClubId === routeClubId && (!routeClubId || loadedUserId === (user?.id || null));
  const effectiveStatus: ClubWorkspaceStatus = routeIsCurrent
    ? status
    : routeClubId
      ? 'loading'
      : 'idle';
  const effectiveClubUUID = routeIsCurrent ? clubUUID : null;
  const effectiveClubRole = routeIsCurrent ? clubRole : null;
  const effectiveMembershipStatus = routeIsCurrent ? membershipStatus : null;
  const effectivePlatformStaff = routeIsCurrent ? isPlatformStaff : false;
  const capabilities =
    effectiveStatus === 'ready'
      ? getClubNavigationCapabilities(effectiveClubRole, effectivePlatformStaff)
      : CLOSED_CAPABILITIES;
  const isMember = effectiveStatus === 'ready';
  const isStale =
    isOffline ||
    usingCachedAccess ||
    recheckFailed ||
    (!!lastSyncedAt && Date.now() - lastSyncedAt > 5 * 60_000);

  const value = useMemo<ClubWorkspaceValue>(
    () => ({
      routeClubId,
      clubUUID: effectiveClubUUID,
      clubRole: effectiveClubRole,
      membershipStatus: effectiveMembershipStatus,
      isMember,
      isPlatformStaff: effectivePlatformStaff,
      status: effectiveStatus,
      loading: effectiveStatus === 'loading',
      error: routeIsCurrent ? error : null,
      isOffline,
      isStale,
      lastSyncedAt,
      reload,
      ...capabilities,
    }),
    [
      capabilities,
      effectiveClubRole,
      effectiveClubUUID,
      effectiveMembershipStatus,
      effectivePlatformStaff,
      effectiveStatus,
      error,
      isMember,
      isOffline,
      isStale,
      lastSyncedAt,
      reload,
      routeClubId,
      routeIsCurrent,
    ]
  );

  return <ClubWorkspaceContext.Provider value={value}>{children}</ClubWorkspaceContext.Provider>;
}

export function useClubWorkspace(): ClubWorkspaceValue {
  return useContext(ClubWorkspaceContext);
}
