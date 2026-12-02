/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  USE CLUB OPERATIONS OVERVIEW — one live read for the operator workspace
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * /operations, /finance and /control were link grids: three panels that printed
 * "Live Permission Map" and "Live Systems Remain Authoritative" over zero
 * queries. An operator could not tell from the workspace whether anything was
 * waiting for them; they had to open all twenty-one tools and look.
 *
 * This hook is the client half of `ca_club_operations_overview`. It is
 * deliberately additive: the tools render from the registry whether or not this
 * read succeeds, so a failed or slow overview costs an operator the badges and
 * nothing else. That is why `error` is exposed alongside data instead of
 * replacing the page - a degraded reading must never take the doors away.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { masterBus } from '../core/MasterBus';
import { supabase } from '../lib/supabase';
import { isAuthzError } from '../utils/clubDashboard';
import { reportError } from '../utils/errorReporter';
import { useUserStore } from '../stores/useUserStore';
import { useVisibilityRefresh } from './useVisibilityRefresh';

export type ClubOperationsAlertSeverity = 'critical' | 'warning' | 'info';

export interface ClubOperationsAlert {
  id: string;
  severity: ClubOperationsAlertSeverity;
  /** A registry item id from clubOperationsNavigation, never a route. */
  tool: string;
  title: string;
  count: number;
}

export interface ClubOperationsKpis {
  members: number;
  members_pending: number;
  members_new_7d: number;
  online_now: number;
  seated_now: number;
  live_tables: number;
  running_tables: number;
  waiting_tables: number;
  tournaments_registering: number;
  tournaments_running: number;
  hands_today: number;
  /** Finance roles only. Absent for staff without finance access. */
  rake_today?: number;
  club_bank?: number;
  member_chips?: number;
}

export interface ClubOperationsCounts {
  members: number;
  members_pending: number;
  reports_open: number;
  disputes_open: number;
  disputes_aged: number;
  blacklist_active: number;
  blacklist_expired: number;
  chip_requests_pending: number;
  cashouts_pending: number;
  credit_requests_pending: number;
  invoices_open: number | null;
  invoices_overdue: number | null;
  tickets_outstanding: number;
  anti_cheat_flags_open: number;
}

export interface ClubOperationsOverview {
  generated_at: string;
  club: { id: string; name: string; slug: string | null };
  viewer: {
    role: string | null;
    is_platform_staff: boolean;
    can_view_finance: boolean;
    can_control_club: boolean;
  };
  kpis: ClubOperationsKpis;
  counts: ClubOperationsCounts;
  alerts: ClubOperationsAlert[];
  settlement_locked: boolean;
}

export interface ClubOperationsOverviewState {
  overview: ClubOperationsOverview | null;
  loading: boolean;
  /** Set when the read failed. The caller still renders its tools. */
  error: string | null;
  /** True when the database refused the reading (42501) while the client
   *  believes the viewer is staff. Not an error the operator can retry. */
  denied: boolean;
  /** When the numbers currently on screen were read. Survives a failed
   *  refresh, so stale figures can be labelled with their real age instead
   *  of losing their timestamp the moment a poll fails. */
  refreshedAt: number | null;
  refresh: () => void;
}

const POLL_MS = 60_000;
const COALESCE_MS = 2_500;
/** Two consumers mount on /operations - the page and the rail. Inside this
 *  window the second one reuses the first one's answer instead of asking the
 *  database the same question again. */
const SHARE_MS = 15_000;

/** Events proven to be emitted elsewhere in the app (see check-bus-wiring). */
const BUS_EVENTS = [
  'CLUB_UPDATED',
  'CLUB_JOINED',
  'CLUB_LEFT',
  'BALANCE_UPDATED',
  'TABLE_SEATED',
  'TABLE_LEFT',
  'TABLE_CREATED',
  'CHIPS_ADDED',
  'AGENT_UPDATED',
] as const;

const ZERO_COUNTS: ClubOperationsCounts = {
  members: 0,
  members_pending: 0,
  reports_open: 0,
  disputes_open: 0,
  disputes_aged: 0,
  blacklist_active: 0,
  blacklist_expired: 0,
  chip_requests_pending: 0,
  cashouts_pending: 0,
  credit_requests_pending: 0,
  invoices_open: null,
  invoices_overdue: null,
  tickets_outstanding: 0,
  anti_cheat_flags_open: 0,
};

const num = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

/** PostgREST returns numeric as a string. Every count is normalised here so no
 *  consumer has to remember, and a missing key reads as 0 rather than NaN. */
function normalise(raw: unknown, requestedClub: string): ClubOperationsOverview | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const club = (row.club || {}) as Record<string, unknown>;
  const viewer = (row.viewer || {}) as Record<string, unknown>;
  const kpis = (row.kpis || {}) as Record<string, unknown>;
  const counts = (row.counts || {}) as Record<string, unknown>;
  const alerts = Array.isArray(row.alerts) ? row.alerts : [];
  const object = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
  const coreKpis = [
    'members',
    'members_pending',
    'members_new_7d',
    'online_now',
    'seated_now',
    'live_tables',
    'running_tables',
    'waiting_tables',
    'tournaments_registering',
    'tournaments_running',
    'hands_today',
  ];
  const coreCounts = [
    'members',
    'members_pending',
    'reports_open',
    'disputes_open',
    'disputes_aged',
    'blacklist_active',
    'blacklist_expired',
    'chip_requests_pending',
    'cashouts_pending',
    'credit_requests_pending',
    'tickets_outstanding',
    'anti_cheat_flags_open',
  ];
  const numeric = (value: unknown) =>
    (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) &&
    Number.isFinite(Number(value));
  if (
    !object(row.club) ||
    club.id !== requestedClub ||
    !object(row.viewer) ||
    !object(row.kpis) ||
    !object(row.counts) ||
    !Array.isArray(row.alerts) ||
    typeof row.generated_at !== 'string' ||
    !Number.isFinite(Date.parse(row.generated_at)) ||
    typeof viewer.is_platform_staff !== 'boolean' ||
    typeof viewer.can_view_finance !== 'boolean' ||
    typeof viewer.can_control_club !== 'boolean' ||
    coreKpis.some((key) => !numeric(kpis[key])) ||
    coreCounts.some((key) => !numeric(counts[key])) ||
    ['invoices_open', 'invoices_overdue'].some(
      (key) => !(key in counts) || (counts[key] !== null && !numeric(counts[key]))
    )
  )
    return null;

  const financeKpis: Partial<ClubOperationsKpis> = {};
  if (viewer.can_view_finance === true && kpis.rake_today != null && numeric(kpis.rake_today))
    financeKpis.rake_today = num(kpis.rake_today);
  if (viewer.can_view_finance === true && kpis.club_bank != null && numeric(kpis.club_bank))
    financeKpis.club_bank = num(kpis.club_bank);
  if (viewer.can_view_finance === true && kpis.member_chips != null && numeric(kpis.member_chips))
    financeKpis.member_chips = num(kpis.member_chips);

  return {
    generated_at:
      typeof row.generated_at === 'string' ? row.generated_at : new Date().toISOString(),
    club: {
      id: String(club.id || ''),
      name: typeof club.name === 'string' ? club.name : '',
      slug: typeof club.slug === 'string' ? club.slug : null,
    },
    viewer: {
      role: typeof viewer.role === 'string' ? viewer.role : null,
      is_platform_staff: viewer.is_platform_staff === true,
      can_view_finance: viewer.can_view_finance === true,
      can_control_club: viewer.can_control_club === true,
    },
    kpis: {
      members: num(kpis.members),
      members_pending: num(kpis.members_pending),
      members_new_7d: num(kpis.members_new_7d),
      online_now: num(kpis.online_now),
      seated_now: num(kpis.seated_now),
      live_tables: num(kpis.live_tables),
      running_tables: num(kpis.running_tables),
      waiting_tables: num(kpis.waiting_tables),
      tournaments_registering: num(kpis.tournaments_registering),
      tournaments_running: num(kpis.tournaments_running),
      hands_today: num(kpis.hands_today),
      ...financeKpis,
    },
    counts: {
      ...ZERO_COUNTS,
      members: num(counts.members),
      members_pending: num(counts.members_pending),
      reports_open: num(counts.reports_open),
      disputes_open: num(counts.disputes_open),
      disputes_aged: num(counts.disputes_aged),
      blacklist_active: num(counts.blacklist_active),
      blacklist_expired: num(counts.blacklist_expired),
      chip_requests_pending: num(counts.chip_requests_pending),
      cashouts_pending: num(counts.cashouts_pending),
      credit_requests_pending: num(counts.credit_requests_pending),
      invoices_open: counts.invoices_open == null ? null : num(counts.invoices_open),
      invoices_overdue: counts.invoices_overdue == null ? null : num(counts.invoices_overdue),
      tickets_outstanding: num(counts.tickets_outstanding),
      anti_cheat_flags_open: num(counts.anti_cheat_flags_open),
    },
    alerts: alerts
      .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object')
      .map((entry) => ({
        id: String(entry.id || ''),
        severity: (['critical', 'warning', 'info'] as const).includes(
          entry.severity as ClubOperationsAlertSeverity
        )
          ? (entry.severity as ClubOperationsAlertSeverity)
          : 'info',
        tool: String(entry.tool || ''),
        title: typeof entry.title === 'string' ? entry.title : '',
        count: num(entry.count),
      }))
      .filter((entry) => entry.id !== ''),
    settlement_locked: row.settlement_locked === true,
  };
}

/* One in-flight read per club, shared by every consumer. The rail and the
   page mount together; without this they would each poll the same club. */
interface OverviewReading {
  at: number;
  value: ClubOperationsOverview;
}
const inflight = new Map<string, Promise<OverviewReading>>();
const shared = new Map<string, OverviewReading>();
/**
 * A REFUSAL IS AN ANSWER (2026-11-26). Scopes the database has already
 * refused (42501, not authorized for this club). The refusal cannot change
 * until the viewer's identity or club role does, and both of those invalidate
 * the scope (observeScope), so until then the poll, the visibility refresh
 * and the bus nudges answer from here instead of asking again. Before this
 * set existed a non-staff viewer's open tab re-sent the refused read every
 * minute: 454 refusals in 24 hours, one iPhone alone for ten hours.
 */
const deniedScopes = new Set<string>();
let scopeVersion = 0;
const scopeListeners = new Set<() => void>();
let scopeSubscriptionsStarted = false;

function invalidateScope() {
  scopeVersion += 1;
  inflight.clear();
  shared.clear();
  deniedScopes.clear();
  scopeListeners.forEach((listener) => listener());
}

/**
 * A RECHECK IS NOT A CHANGE (2026-11-29). A tab return, a network return or an
 * account-channel rejoin announces GAME_MANAGEMENT_ACCESS_CHANGED with
 * `recheck`, and the same account can be announced again by the auth layer.
 * Both used to run invalidateScope, and every consumer then dropped its
 * overview and read again from "Reading": the Club Operations tiles, the rail
 * badges and the Finance and Control figures blanked on every tab return, in
 * every open tab. Nothing is known to have changed, so the readings stay on
 * screen and each consumer re-reads them quietly. A refusal is asked again,
 * because a missed grant is exactly what a recheck is for. Only a different
 * account, a role change or a real access change clears the figures.
 */
const recheckListeners = new Set<() => void>();
/** The account the shared answers belong to; undefined until one is seen. */
let observedAccount: string | null | undefined;

function recheckScope() {
  deniedScopes.clear();
  recheckListeners.forEach((listener) => listener());
}

function payloadOf(event: unknown): Record<string, unknown> | null {
  const payload = (event as { payload?: unknown } | null | undefined)?.payload;
  return payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
}

function observeScope(viewerId: string | null) {
  if (observedAccount === undefined) observedAccount = viewerId;
  if (scopeSubscriptionsStarted) return;
  scopeSubscriptionsStarted = true;
  // The cache outlives routes, so identity/permission invalidation must too.
  masterBus.subscribe('AUTH_STATE_CHANGED', (event) => {
    const change = payloadOf(event);
    const account = change
      ? change.isAuthenticated === true && typeof change.userId === 'string'
        ? change.userId
        : null
      : undefined;
    if (account !== undefined && account === observedAccount) {
      recheckScope();
      return;
    }
    if (account !== undefined) observedAccount = account;
    invalidateScope();
  });
  masterBus.subscribe('MEMBER_ROLE_CHANGED', invalidateScope);
  masterBus.subscribe('GAME_MANAGEMENT_ACCESS_CHANGED', (event) => {
    if (payloadOf(event)?.recheck === true) {
      recheckScope();
      return;
    }
    invalidateScope();
  });
}

/** What a scope the database already refused answers, without asking again. */
const OVERVIEW_ALREADY_REFUSED = Object.freeze({
  code: '42501',
  message: 'not authorized for this club',
});

/**
 * Who may ask for the overview: the rule ca_club_operations_overview itself
 * applies (platform staff, or the club roles owner, co_owner and admin), which
 * is `canControlClub` in the shared navigation vocabulary. NOT `isClubStaff`:
 * that also admits managers and agents, who see the rail and the operations
 * page but whom the RPC refuses, so gating on it sent a read that could only
 * ever be told no.
 */
export function mayReadClubOperationsOverview(access: {
  canControlClub: boolean;
  loading?: boolean;
  error?: unknown;
}): boolean {
  return Boolean(access.canControlClub && !access.loading && !access.error);
}

/** Exported for tests: forget every shared answer. */
export function resetClubOperationsOverviewCache(): void {
  observedAccount = undefined;
  invalidateScope();
}

async function readOverview(
  clubUUID: string,
  scope: string,
  force: boolean
): Promise<OverviewReading> {
  const version = scopeVersion;
  if (deniedScopes.has(scope)) throw OVERVIEW_ALREADY_REFUSED;
  if (!force) {
    const cached = shared.get(scope);
    if (cached && Date.now() - cached.at < SHARE_MS) return cached;
  }
  const pending = inflight.get(scope);
  if (pending) return pending;

  const request = (async () => {
    const { data, error: rpcError } = await supabase.rpc('ca_club_operations_overview', {
      p_club_id: clubUUID,
    });
    if (rpcError) {
      if (isAuthzError(rpcError)) {
        shared.delete(scope);
        if (version === scopeVersion) deniedScopes.add(scope);
      }
      throw rpcError;
    }
    const next = normalise(data, clubUUID);
    if (!next) throw new Error('The club operations overview returned no readable payload.');
    const reading = { at: Date.now(), value: next };
    if (version === scopeVersion) shared.set(scope, reading);
    return reading;
  })();

  inflight.set(scope, request);
  try {
    return await request;
  } finally {
    if (inflight.get(scope) === request) inflight.delete(scope);
  }
}

/**
 * @param clubUUID the resolved club UUID. Pass null while it is unknown; the
 *   hook stays idle rather than sending a slug to a uuid argument.
 */
export function useClubOperationsOverview(
  clubUUID: string | null | undefined
): ClubOperationsOverviewState {
  const viewerId = useUserStore((state) => state.user?.id || null);
  const [scopeEpoch, setScopeEpoch] = useState(scopeVersion);
  const scope = `${viewerId || 'unresolved'}:${scopeEpoch}:${clubUUID || ''}`;
  const currentScopeRef = useRef(scope);
  const [overview, setOverview] = useState<ClubOperationsOverview | null>(null);
  const [loading, setLoading] = useState(Boolean(clubUUID));
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [refreshedAt, setRefreshedAt] = useState<number | null>(null);
  const requestRef = useRef(0);
  const clubRef = useRef<string | null>(null);

  // The first account seen seeds the module observer; later calls only check
  // that it is subscribed.
  useEffect(() => observeScope(viewerId), [viewerId]);

  useEffect(() => {
    const changed = () => {
      requestRef.current += 1;
      setOverview(null);
      setRefreshedAt(null);
      setDenied(false);
      setError(null);
      setScopeEpoch(scopeVersion);
    };
    scopeListeners.add(changed);
    return () => {
      scopeListeners.delete(changed);
    };
  }, []);

  /**
   * @param silent do not show the loading state (a background refresh).
   * @param force skip the 15s shared answer. A bus event says something just
   *   changed, so reusing a cached read would leave the badge stale for up to
   *   SHARE_MS after the very action that changed it - which is the whole
   *   point of listening to the bus.
   */
  const load = useCallback(
    async ({ silent = false, force = true }: { silent?: boolean; force?: boolean } = {}) => {
      if (!clubUUID) return;
      const requestId = ++requestRef.current;
      if (!silent) setLoading(true);
      try {
        const next = await readOverview(clubUUID, scope, force);
        // A later request has already answered. Dropping this one keeps an
        // out-of-order reply from overwriting fresher numbers.
        if (requestId !== requestRef.current) return;
        setOverview(next.value);
        setDenied(false);
        setError(null);
        setRefreshedAt(next.at);
      } catch (loadError) {
        if (requestId !== requestRef.current) return;
        if (isAuthzError(loadError)) {
          setDenied(true);
          setOverview(null);
          setError(null);
        } else {
          reportError(loadError, 'ClubOperationsOverview.Load_failed');
          setError('Live Club Readings Are Unavailable Right Now.');
        }
      } finally {
        if (requestId === requestRef.current) setLoading(false);
      }
    },
    [clubUUID, scope]
  );

  // A club change must not leave the previous club's numbers on screen for a
  // beat: they are indistinguishable from this club's numbers.
  useEffect(() => {
    if (clubRef.current !== (clubUUID || null) || currentScopeRef.current !== scope) {
      currentScopeRef.current = scope;
      clubRef.current = clubUUID || null;
      requestRef.current += 1;
      setOverview(null);
      setDenied(false);
      setError(null);
      setRefreshedAt(null);
      setLoading(Boolean(clubUUID));
    }
  }, [clubUUID, scope]);

  useEffect(() => {
    if (!clubUUID) return;
    let disposed = false;
    let coalesce: ReturnType<typeof setTimeout> | null = null;

    // The first read of a mount may reuse a sibling's answer from the last
    // fifteen seconds; that is what stops the page and the rail asking twice.
    void load({ force: false });

    const poll = setInterval(() => {
      if (!disposed && document.visibilityState === 'visible') {
        void load({ silent: true, force: false });
      }
    }, POLL_MS);

    // A bus event says something just changed (force). A recheck says only
    // that something may have been missed: it may reuse an answer a sibling
    // or the visibility refresh read in the last fifteen seconds, and a
    // hidden tab leaves it to the visibility refresh. One timer serves both.
    let forceNext = false;
    const nudge = (force: boolean) => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      forceNext = forceNext || force;
      if (coalesce) return;
      coalesce = setTimeout(() => {
        coalesce = null;
        const forced = forceNext;
        forceNext = false;
        if (disposed || (typeof document !== 'undefined' && document.visibilityState === 'hidden'))
          return;
        void load({ silent: true, force: forced });
      }, COALESCE_MS);
    };
    const unsubs = BUS_EVENTS.map((event) =>
      masterBus.subscribe(event, (busEvent) => {
        const payload = busEvent?.payload as { clubId?: string } | undefined;
        if (payload?.clubId && payload.clubId !== clubUUID) return;
        nudge(true);
      })
    );
    const recheck = () => nudge(false);
    recheckListeners.add(recheck);

    return () => {
      disposed = true;
      // A navigation can abort the shared RPC after this reader has gone.
      // Its outcome belongs to the disposed route, not the next page.
      requestRef.current += 1;
      clearInterval(poll);
      if (coalesce) clearTimeout(coalesce);
      unsubs.forEach((unsub) => unsub());
      recheckListeners.delete(recheck);
    };
  }, [clubUUID, load]);

  const revalidate = useCallback(() => {
    return load({ silent: true, force: true });
  }, [load]);
  useVisibilityRefresh(revalidate);

  const refresh = useCallback(() => {
    void load({ force: true });
  }, [load]);

  return useMemo(
    () => ({ overview, loading, error, denied, refreshedAt, refresh }),
    [denied, error, loading, overview, refresh, refreshedAt]
  );
}
