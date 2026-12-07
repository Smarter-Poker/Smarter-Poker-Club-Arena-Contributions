/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  FINANCIAL ADMIN HUB — Single-Pane-of-Glass Financial Operations
 * ═══════════════════════════════════════════════════════════════════════════════
 *  Central admin page consolidating all financial management tools.
 *  Quick links to: Drift Incidents, Health, Disputes, Rate Audit,
 *  Settlement History, Settlement Center, and verified club financial exports.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { useAuthUser } from '../hooks/useAuthUser';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { useToast } from '../components/common/Toast';
import { ResponsiveContainer, AreaChart, Area, XAxis } from 'recharts';
import { useIsMounted } from '../hooks/useIsMounted';
import { reportError } from '../utils/errorReporter';
import UnionOpsPanel from '../components/union/UnionOpsPanel';
import { UnionOpsService } from '../services/UnionOpsService';
import { clubScoped, useFinancialAdminScope } from '../hooks/useFinancialAdminScope';
import { SpadeConsole } from '../components/console/SpadeConsole';
import PageBar from '../components/help/PageBar';
import { compactChips } from '../utils/format';
import { titleCase } from '../utils/titleCase';
import './AdminDashboardPage.css';
import styles from './FinancialAdminHub.module.css';

interface HubStats {
  openIncidents: number | null;
  openDisputes: number;
  rateChanges: number;
}

interface HubReading {
  stats: HubStats;
  incidentStatus: 'ready' | 'not_authorized' | 'unavailable';
  revenue: { day: string; amount: number }[];
  revenueTotal: number;
  windowStart: string;
  windowEnd: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

const REVENUE_CONTRACT = 'ca_financial_admin_revenue_series_v1';
const REVENUE_BASIS = 'cash_rake_plus_tournament_fees';
const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const STRICT_NUMERIC = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const CREDIT_ADMIN_ROLES = new Set(['owner', 'co_owner', 'admin']);

function parseLedgerNumber(value: unknown): number {
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new Error('Revenue Amount Could Not Be Verified');
  }
  if (typeof value === 'string' && !STRICT_NUMERIC.test(value)) {
    throw new Error('Revenue Amount Could Not Be Verified');
  }
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) throw new Error('Revenue Amount Could Not Be Verified');
  return parsed;
}

function formatUtcDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${value}T00:00:00Z`));
}

function parseRevenueSeries(
  value: unknown,
  expectedClubId: string | null,
  platformWide: boolean
): Pick<HubReading, 'revenue' | 'revenueTotal' | 'windowStart' | 'windowEnd'> {
  if (!isRecord(value)) throw new Error('Revenue Series Was Not Returned');
  const expectedScope = platformWide ? 'platform' : 'club';
  if (
    value.contract !== REVENUE_CONTRACT ||
    value.basis !== REVENUE_BASIS ||
    value.includes_live_day !== false ||
    value.scope !== expectedScope ||
    value.club_id !== expectedClubId ||
    value.range_days !== 7 ||
    typeof value.range_start !== 'string' ||
    typeof value.range_end !== 'string' ||
    !Array.isArray(value.daily) ||
    value.daily.length !== 7 ||
    typeof value.generated_at !== 'string' ||
    (value.data_updated_at !== null && typeof value.data_updated_at !== 'string')
  ) {
    throw new Error('Revenue Series Contract Could Not Be Verified');
  }

  const startMs = Date.parse(`${value.range_start}T00:00:00Z`);
  const endMs = Date.parse(`${value.range_end}T00:00:00Z`);
  const generatedMs = Date.parse(value.generated_at);
  const updatedMs = value.data_updated_at === null ? null : Date.parse(value.data_updated_at);
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    !Number.isFinite(generatedMs) ||
    (updatedMs !== null && !Number.isFinite(updatedMs)) ||
    endMs !== startMs + 6 * 86400000
  ) {
    throw new Error('Revenue Series Window Could Not Be Verified');
  }

  let unroundedTotal = 0;
  const revenue = value.daily.map((row, index) => {
    if (!isRecord(row) || typeof row.d !== 'string')
      throw new Error('Revenue Day Could Not Be Verified');
    const expectedDate = new Date(startMs + index * 86400000).toISOString().slice(0, 10);
    const cashRake = parseLedgerNumber(row.cash_rake);
    const tournamentFees = parseLedgerNumber(row.tournament_fees);
    const amount = parseLedgerNumber(row.revenue);
    if (row.d !== expectedDate || Math.abs(cashRake + tournamentFees - amount) > 0.000001)
      throw new Error('Revenue Day Could Not Be Verified');
    unroundedTotal += amount;
    const date = new Date(`${row.d}T00:00:00Z`);
    return { day: `${DAY_LABELS[date.getUTCDay()]} ${date.getUTCDate()}`, amount };
  });

  const revenueTotal = parseLedgerNumber(value.period_total);
  if (Math.abs(Math.round(unroundedTotal * 100) / 100 - revenueTotal) > 0.000001) {
    throw new Error('Revenue Period Total Could Not Be Verified');
  }

  return {
    revenue,
    revenueTotal,
    windowStart: value.range_start,
    windowEnd: value.range_end,
  };
}

/* staffOnly: shown to platform staff only (scope.isPlatformStaff); the route
   behind it is closed by PlatformStaffGuard and every door checks again. */
const NAV_ITEMS: Array<{
  label: string;
  description: string;
  path?: string;
  clubPath?: string;
  platformLabel?: string;
  platformDescription?: string;
  tone: 'blue' | 'red' | 'gold' | 'silver';
  staffOnly?: boolean;
  preserveClubScope?: boolean;
  requiresClubScope?: boolean;
  requiresCreditClubRole?: boolean;
  requiresDriftAccess?: boolean;
}> = [
  {
    label: 'Diamond Staff Desk',
    description: 'Diamond Games, Incidents, Books And Adjustments',
    path: '/diamond-staff-desk',
    tone: 'blue',
    staffOnly: true,
  },
  {
    label: 'Rabbit Hunt Desk',
    description: 'Correct One Rabbit Hunt Reveal Charge, Audited Under Your Name',
    path: '/rabbit-hunt-desk',
    tone: 'blue',
    staffOnly: true,
  },
  {
    label: 'Smarter HUD Desk',
    description: 'Beta List, HUD Removals And Problem Reports From The Table',
    path: '/hud-staff-desk',
    tone: 'blue',
    staffOnly: true,
  },
  {
    label: 'Drift Incidents',
    description: 'Ledger Drift Detection And 20-Minute Reconciliation Queue',
    path: '/financial-incidents',
    tone: 'red',
    requiresDriftAccess: true,
  },
  {
    label: 'System Health',
    description: 'Server-Owned Financial Integrity Controls',
    path: '/financial-health',
    tone: 'blue',
    staffOnly: true,
  },
  {
    label: 'Club Disputes',
    description: 'Open Club Disputes Needing Resolution',
    // The unscoped route is the signed-in person's own casework. It is not a
    // platform-wide admin queue, so the platform presentation names that
    // narrower contract while a selected club opens the guarded club queue.
    path: '/disputes',
    clubPath: 'disputes',
    platformLabel: 'My Disputes',
    platformDescription: 'Your Submitted Disputes And Resolution Status',
    tone: 'gold',
  },
  {
    label: 'Rate Audit Trail',
    description: 'Commission & Rake Rate Change History',
    path: '/rate-audit',
    tone: 'silver',
    preserveClubScope: true,
  },
  {
    label: 'Agent Portal',
    description: 'Your Wallets, Credit Line, Commissions And Invoices',
    path: '/agent-portal',
    tone: 'blue',
    // AgentPortalPage resolves the signed-in person's record in the selected
    // club. A platform-wide scope has no honest agent wallet to open.
    requiresClubScope: true,
  },
  {
    label: 'Credit Admin',
    description: 'Set & Adjust Agent Credit Limits',
    path: '/credit-admin',
    tone: 'gold',
    preserveClubScope: true,
    requiresCreditClubRole: true,
  },
  {
    label: 'Settlement History',
    description: 'Weekly Settlement Cycles & Revenue Trends',
    path: '/settlement-history',
    tone: 'blue',
    preserveClubScope: true,
    requiresClubScope: true,
  },
  {
    label: 'Settlement Center',
    description: 'Weekly Accounting & Verified Transaction Records',
    path: '/settlement-dashboard',
    tone: 'silver',
    preserveClubScope: true,
  },
  {
    label: 'CSV Exports',
    description: 'Export Exact Club Financial Records',
    // Club Financials owns the verified, club-authorized exact CSV. There is
    // no honest platform-wide equivalent, so this door is absent until the
    // financial scope has named one club.
    clubPath: 'financials',
    tone: 'silver',
  },
];

export default function FinancialAdminHub() {
  const navigate = useNavigate();
  const { user } = useAuthUser();
  const toast = useToast();
  const isMounted = useIsMounted();

  const [reading, setReading] = useState<HubReading | null>(null);
  const [loadedStatsScope, setLoadedStatsScope] = useState<string | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [visibleCards, setVisibleCards] = useState<Set<number>>(new Set());
  const [visibleNavs, setVisibleNavs] = useState<Set<number>>(new Set());
  const statsRequest = useRef(0);
  /* WHOSE MONEY (2026-09-10). rake_records was read with a 7-day filter and
     no club, so the revenue chart summed every club's rake RLS let the viewer
     see into one operator's dashboard; disputes and the two rate-audit counts
     had the same shape. The scope names the club (or the platform, for
     platform staff) and every club-keyed read below is filtered to it. */
  const scope = useFinancialAdminScope();
  const scopeStatus = scope.status;
  const scopeClubId = scope.clubId;
  const scopePlatformWide = scope.platformWide;
  const statsScope = `${user?.id || ''}:${scopeStatus}:${scopeClubId || ''}:${scopePlatformWide}`;
  const statsScopeRef = useRef(statsScope);
  statsScopeRef.current = statsScope;
  const ownsStats = loadedStatsScope === statsScope;
  const stats = ownsStats ? (reading?.stats ?? null) : null;
  const revenueData = ownsStats ? (reading?.revenue ?? []) : [];

  /* WHICH UNION (2026-09-24). The union operations panel below was rendered
     with no union and fell back to one hardcoded union (Midway), so this hub
     reviewed and swept that union's books whatever the staff member
     meant. The union is now chosen here only from the exact overseer-authorized
     server list, and until one is chosen no panel exists to read or run
     anything. Discoverability or platform staff status is not authority. */
  const [unionOptions, setUnionOptions] = useState<Array<{ id: string; name: string }>>([]);
  const [unionOptionsStatus, setUnionOptionsStatus] = useState<'loading' | 'ready' | 'error'>(
    'loading'
  );
  const [selectedUnionId, setSelectedUnionId] = useState('');
  const selectedUnion = unionOptions.find((u) => u.id === selectedUnionId) ?? null;
  const unionRequest = useRef(0);

  const loadUnionOptions = useCallback(async () => {
    const viewerId = user?.id;
    const requestScope = statsScope;
    const request = ++unionRequest.current;
    const isCurrent = () =>
      isMounted.current &&
      request === unionRequest.current &&
      statsScopeRef.current === requestScope;
    if (!viewerId || scopeStatus !== 'ready' || scope.userId !== viewerId) return;
    setUnionOptionsStatus('loading');
    setUnionOptions([]);
    setSelectedUnionId('');
    try {
      const unions = await UnionOpsService.getOverseerUnionOptions();
      if (!isCurrent()) return;
      setUnionOptions(unions);
      setUnionOptionsStatus('ready');
    } catch (e) {
      reportError(e, 'FinancialAdminHub.loadUnionOptions');
      if (isCurrent()) setUnionOptionsStatus('error');
    }
  }, [isMounted, scope.userId, scopeStatus, statsScope, user?.id]);

  useEffect(() => {
    unionRequest.current += 1;
    setUnionOptions([]);
    setSelectedUnionId('');
    setUnionOptionsStatus(scopeStatus === 'ready' ? 'loading' : 'error');
  }, [statsScope, scopeStatus]);

  useEffect(() => {
    if (scopeStatus === 'ready') void loadUnionOptions();
  }, [scopeStatus, loadUnionOptions]);

  // Every result belongs to one signed-in viewer, one club scope and one
  // captured seven-day window. A failed financial source fails the reading;
  // the separately authorized drift queue is isolated and becomes explicitly
  // unavailable rather than erasing otherwise verified club figures.
  const loadedStatsScopeRef = useRef<string | null>(null);
  loadedStatsScopeRef.current = loadedStatsScope;

  const loadStats = useCallback(
    async (options?: { background?: boolean }) => {
      const viewerId = user?.id;
      if (!viewerId || scopeStatus !== 'ready' || scope.userId !== viewerId) return;
      const requestScope = statsScope;
      const isBackground =
        options?.background === true && loadedStatsScopeRef.current === requestScope;
      const request = ++statsRequest.current;
      const isCurrent = () =>
        isMounted.current &&
        request === statsRequest.current &&
        statsScopeRef.current === requestScope;
      if (!isBackground) {
        setLoading(true);
        setStatsError(null);
        setReading(null);
        setLoadedStatsScope(null);
      }
      const scopeKey = {
        status: scopeStatus,
        clubId: scopeClubId,
        platformWide: scopePlatformWide,
      };
      try {
        const [disputeResult, commResult, rakeResult, rakeDataResult, incidentAccessResult] =
          await Promise.all([
            clubScoped(
              supabase
                .from('disputes')
                .select('*', { count: 'exact', head: true })
                .in('status', ['open', 'under_review', 'escalated']),
              /* error bound by disputeResult below */
              scopeKey
            ),
            clubScoped(
              supabase.from('commission_rate_audit').select('*', { count: 'exact', head: true }),
              /* error bound by commResult below */
              scopeKey
            ),
            clubScoped(
              supabase.from('rake_rate_audit').select('*', { count: 'exact', head: true }),
              /* error bound by rakeResult below */
              scopeKey
            ),
            supabase.rpc('ca_financial_admin_revenue_series', {
              p_club_id: scopePlatformWide ? null : scopeClubId,
              p_days: 7,
            }),
            supabase.rpc('fn_ca_can_view_drift_console'),
          ]);
        const named = [
          ['Disputes', disputeResult],
          ['Commission Rates', commResult],
          ['Rake Rates', rakeResult],
          ['Revenue', rakeDataResult],
        ] as const;
        for (const [name, result] of named) {
          if (result.error) throw new Error(`${name} Could Not Be Read`);
        }
        for (const [name, result] of [
          ['Disputes', disputeResult],
          ['Commission Rates', commResult],
          ['Rake Rates', rakeResult],
        ] as const) {
          if (
            typeof result.count !== 'number' ||
            !Number.isInteger(result.count) ||
            result.count < 0
          ) {
            throw new Error(`${name} Count Was Not Returned`);
          }
        }
        const revenueReading = parseRevenueSeries(
          rakeDataResult.data,
          scopePlatformWide ? null : scopeClubId,
          scopePlatformWide
        );

        let incidentStatus: HubReading['incidentStatus'] = 'unavailable';
        let openIncidents: number | null = null;
        if (incidentAccessResult.error) {
          reportError(incidentAccessResult.error, 'FinancialAdminHub.Incident_access_failed');
        } else if (incidentAccessResult.data === false) {
          incidentStatus = 'not_authorized';
        } else if (incidentAccessResult.data === true) {
          if (!isCurrent()) return;
          const incidentResult = await supabase.rpc('fn_ca_incident_dashboard', {
            p_status: null,
            p_limit: 500,
          });
          if (incidentResult.error) {
            reportError(incidentResult.error, 'FinancialAdminHub.Incident_read_failed');
          } else if (!Array.isArray(incidentResult.data)) {
            reportError(
              new Error('Drift Incidents Were Not Returned'),
              'FinancialAdminHub.Incident_read_failed'
            );
          } else if (
            incidentResult.data.some(
              (incident) =>
                !isRecord(incident) ||
                typeof incident.status !== 'string' ||
                (incident.club_id != null && typeof incident.club_id !== 'string')
            )
          ) {
            reportError(
              new Error('Drift Incidents Could Not Be Verified'),
              'FinancialAdminHub.Incident_read_failed'
            );
          } else {
            const verifiedIncidents = incidentResult.data as Array<{
              status: string;
              club_id: string | null;
            }>;
            openIncidents = verifiedIncidents.filter(
              (incident) =>
                incident.status !== 'resolved' &&
                (scopePlatformWide || incident.club_id === scopeClubId)
            ).length;
            incidentStatus = 'ready';
          }
        } else {
          reportError(
            new Error('Drift Incident Access Could Not Be Verified'),
            'FinancialAdminHub.Incident_access_failed'
          );
        }
        if (!isCurrent()) return;

        setReading({
          stats: {
            openIncidents,
            openDisputes: disputeResult.count!,
            rateChanges: commResult.count! + rakeResult.count!,
          },
          incidentStatus,
          ...revenueReading,
        });
        setLoadedStatsScope(requestScope);
        setStatsError(null);
      } catch (err) {
        reportError(err, 'FinancialAdminHub.Stats_load_failed');
        if (isCurrent() && !isBackground) {
          setStatsError('Financial Status Could Not Be Verified. No All Clear Is Being Shown.');
          setReading(null);
          setLoadedStatsScope(requestScope);
          toast.error('Failed to load financial stats');
        }
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [
      isMounted,
      scope.userId,
      scopeStatus,
      scopeClubId,
      scopePlatformWide,
      statsScope,
      toast,
      user?.id,
    ]
  );

  const loadStatsRef = useRef(loadStats);
  loadStatsRef.current = loadStats;

  useVisibilityRefresh(() => void loadStatsRef.current({ background: true }));

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  // Bus & realtime listeners: only open after authorized scope is ready,
  // coalesce into one debounced visibility-aware background refresh, and keep
  // verified KPIs and Financial Tools mounted.
  useEffect(() => {
    if (scopeStatus !== 'ready' || !user?.id || scope.userId !== user.id) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let missedWhileHidden = false;
    const scheduleBackground = (busEvent?: { payload?: unknown }) => {
      const payload = busEvent?.payload as { clubId?: string } | undefined;
      if (!scopePlatformWide && scopeClubId && payload?.clubId && payload.clubId !== scopeClubId) {
        return;
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        missedWhileHidden = true;
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void loadStatsRef.current({ background: true });
      }, 1000);
    };
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden' && missedWhileHidden) {
        missedWhileHidden = false;
        scheduleBackground();
      }
    };
    const subscribeBus = (
      eventName: 'BALANCE_UPDATED' | 'FINANCIAL_ALERT',
      handler: (ev?: { payload?: unknown }) => void
    ) =>
      typeof masterBus.subscribe === 'function'
        ? masterBus.subscribe(eventName, handler)
        : masterBus.subscribeDebounced(eventName, handler, 0);
    const unsubBalance = subscribeBus('BALANCE_UPDATED', scheduleBackground);
    const unsubAlert = subscribeBus('FINANCIAL_ALERT', scheduleBackground);

    let channel: ReturnType<typeof masterBus.getOrCreateChannel> | null = null;
    const channelKey = `financial-admin-hub-disputes:${scopePlatformWide ? 'platform' : (scopeClubId ?? 'none')}`;
    if (scopePlatformWide || scopeClubId) {
      channel = masterBus.getOrCreateChannel(channelKey);
      const filterConfig =
        !scopePlatformWide && scopeClubId
          ? {
              event: '*' as const,
              schema: 'public',
              table: 'disputes',
              filter: `club_id=eq.${scopeClubId}`,
            }
          : { event: '*' as const, schema: 'public', table: 'disputes' };
      channel
        .on('postgres_changes', filterConfig, () => scheduleBackground())
        .subscribe((status: string, err?: Error) => {
          if (status === 'CHANNEL_ERROR') {
            if (err) reportError(err?.message || err, 'FinancialAdminHub._Realtime_channel_error');
          }
          if (status === 'TIMED_OUT') {
            console.warn('[FinancialAdminHub] Realtime channel timed out');
          }
        });
    }
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      unsubBalance();
      unsubAlert();
      if (channel) masterBus.removeRegisteredChannel(channelKey, channel);
    };
  }, [scopeStatus, scope.userId, user?.id, scopeClubId, scopePlatformWide]);

  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    setVisibleCards(new Set());
    [0, 1, 2].forEach((i) => {
      timers.push(setTimeout(() => setVisibleCards((prev) => new Set(prev).add(i)), i * 80));
    });
    setVisibleNavs(new Set());
    NAV_ITEMS.forEach((_, i) => {
      timers.push(setTimeout(() => setVisibleNavs((prev) => new Set(prev).add(i)), 300 + i * 60));
    });
    return () => timers.forEach(clearTimeout);
  }, []);

  const kpiRows = stats
    ? [
        ...(reading?.incidentStatus === 'ready' && stats.openIncidents !== null
          ? [
              {
                label: 'Loaded Drift Incidents',
                value: stats.openIncidents,
                alert: stats.openIncidents > 0,
              },
            ]
          : []),
        { label: 'Open Disputes', value: stats.openDisputes, alert: stats.openDisputes > 0 },
        { label: 'Rate Changes', value: stats.rateChanges, alert: false },
      ]
    : [];

  const systemStatus = statsError
    ? 'System Status Unverified'
    : !stats
      ? 'Reading Financial Status'
      : reading?.incidentStatus === 'unavailable'
        ? 'Incident Status Unavailable'
        : (stats.openIncidents ?? 0) > 0 || stats.openDisputes > 0
          ? 'Attention Required'
          : 'Scope Reading Complete';

  if (scope.status !== 'ready' || scope.userId !== user?.id) {
    return (
      <div className={styles.page}>
        <SpadeConsole
          family="spade"
          crest="flat"
          title="Financial Admin Hub"
          pill="Access"
          pillInk="gold"
          plates={{
            secondary: { label: 'Back', onClick: () => navigate(-1) },
            primary: {
              label: scope.status === 'loading' ? 'Checking' : 'Retry Access',
              onClick: scope.reload,
              disabled: scope.status === 'loading',
            },
          }}
        >
          <p className="sc-copy sc-copy--center" role="status">
            {scope.message || 'Verifying Your Financial Access'}
          </p>
        </SpadeConsole>
      </div>
    );
  }

  return (
    <main className={styles.page}>
      <h1 className={styles.srOnly}>Financial Admin Hub</h1>
      {/* Dan, 2026-10-17: "PAGES DON'T NEED TITLES LIKE THIS". The eyebrow and
          the descriptive subtitle moved behind the painted "?"; the head keeps
          its title and its live pill. */}
      <PageBar
        title="Financial Admin Hub"
        titleAs={false}
        summary="Central Command For Financial Operations In Your Authorized Scope."
      />
      <SpadeConsole
        family="spade"
        crest="flat"
        title="Financial Admin Hub"
        pill={statsError ? 'Unverified' : loading ? 'Reading' : 'Live'}
        pillInk={statsError ? 'red' : loading ? 'gold' : 'blue'}
        plates={{
          secondary: { label: 'Back', onClick: () => navigate(-1) },
          primary: {
            label: loading ? 'Reading' : 'Refresh',
            onClick: () => void loadStats(),
            disabled: loading,
          },
        }}
      >
        {statsError ? (
          <div className={styles.statusBlock} role="alert">
            <p className="sc-copy sc-copy--center">{statsError}</p>
            <button type="button" className={styles.litAction} onClick={() => void loadStats()}>
              Retry Financial Reading
            </button>
          </div>
        ) : loading || !stats ? (
          <p className="sc-copy sc-copy--center" role="status">
            Reading The Authorized Financial Scope
          </p>
        ) : (
          <>
            <section className={styles.metrics} aria-label="Financial Status">
              {kpiRows.map((row, idx) => (
                <div
                  className={styles.metricRow}
                  data-visible={visibleCards.has(idx)}
                  key={row.label}
                >
                  <span className="sc-label sc-ink--blue">{row.label}</span>
                  <strong className={row.alert ? 'sc-ink--red' : 'sc-ink--silver'}>
                    {compactChips(row.value)}
                  </strong>
                </div>
              ))}
            </section>

            {revenueData.length > 0 && (
              <section className={styles.revenue} aria-label="Seven Complete Days Revenue">
                <div className={styles.sectionHeading}>
                  <span className="sc-label sc-ink--blue">Seven Complete Days Revenue</span>
                  <strong className="sc-ink--silver">
                    {compactChips(reading?.revenueTotal ?? 0)} Chips
                  </strong>
                </div>
                <div
                  className={styles.chart}
                  role="group"
                  aria-label="Seven Complete Days Revenue Chart"
                >
                  <ResponsiveContainer
                    width="100%"
                    height="100%"
                    initialDimension={{ width: 280, height: 132 }}
                  >
                    <AreaChart data={revenueData} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}>
                      <XAxis
                        dataKey="day"
                        axisLine={false}
                        tickLine={false}
                        tick={{ fill: '#9aa5b3', fontSize: 10 }}
                      />
                      <Area
                        type="monotone"
                        dataKey="amount"
                        stroke="#45adff"
                        strokeWidth={3}
                        fill="#1877f2"
                        fillOpacity={0.22}
                        isAnimationActive
                        animationDuration={1500}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </section>
            )}

            <section aria-labelledby="financial-tools-heading">
              <h2 id="financial-tools-heading" className={styles.glassHeading}>
                Financial Tools
              </h2>
              <nav className={styles.toolRows} aria-label="Financial Tools">
                {NAV_ITEMS.map((item, idx) =>
                  (item.staffOnly && !scope.isPlatformStaff) ||
                  (item.requiresCreditClubRole &&
                    (!scopeClubId || !CREDIT_ADMIN_ROLES.has(scope.clubRole || ''))) ||
                  (item.requiresDriftAccess && reading?.incidentStatus !== 'ready') ||
                  (item.requiresClubScope && !scopeClubId) ||
                  (item.clubPath && !scopeClubId && !item.path) ? null : (
                    <Link
                      key={item.label}
                      to={
                        item.clubPath && scopeClubId
                          ? `/clubs/${encodeURIComponent(scopeClubId)}/${item.clubPath}`
                          : item.preserveClubScope && scopeClubId
                            ? `${item.path}?club=${encodeURIComponent(scopeClubId)}`
                            : item.path!
                      }
                      className={`${styles.toolRow} ${styles[`tone${titleCase(item.tone)}`]}`}
                      data-visible={visibleNavs.has(idx)}
                    >
                      <span className={styles.toolCopy}>
                        <strong>
                          {!scopeClubId && item.platformLabel ? item.platformLabel : item.label}
                        </strong>
                        <small>
                          {!scopeClubId && item.platformDescription
                            ? item.platformDescription
                            : item.description}
                        </small>
                      </span>
                      <span className={styles.openWord}>Open</span>
                    </Link>
                  )
                )}
              </nav>
            </section>

            <div className={styles.statusRows}>
              <div className={styles.statusRow}>
                <span>Financial Engine</span>
                <strong>Version Three</strong>
              </div>
              <div className={styles.statusRow}>
                <span>System Status</span>
                <strong
                  className={
                    systemStatus === 'Attention Required'
                      ? 'sc-ink--gold'
                      : systemStatus === 'Incident Status Unavailable'
                        ? 'sc-ink--red'
                        : 'sc-ink--blue'
                  }
                >
                  {systemStatus}
                </strong>
              </div>
              {reading && (
                <div className={styles.statusRow}>
                  <span>Reading Window</span>
                  <strong className="sc-ink--muted">
                    Through {formatUtcDate(reading.windowEnd)} UTC
                  </strong>
                </div>
              )}
            </div>
          </>
        )}
      </SpadeConsole>

      <SpadeConsole
        family="spade"
        crest="spade"
        eyebrow="Authorized Union"
        title="Union Operations"
        pill={selectedUnion ? 'Selected' : 'Choose'}
        pillInk={unionOptionsStatus === 'error' ? 'red' : 'blue'}
        foot="foot"
      >
        <label className={styles.selectLabel} htmlFor="financial-admin-union">
          Union
        </label>
        <select
          id="financial-admin-union"
          className={styles.select}
          value={selectedUnion ? selectedUnion.id : ''}
          disabled={unionOptionsStatus !== 'ready'}
          onChange={(event) => setSelectedUnionId(event.target.value)}
        >
          <option value="">
            {unionOptionsStatus === 'loading' ? 'Loading Unions' : 'Choose An Authorized Union'}
          </option>
          {unionOptions.map((union) => (
            <option key={union.id} value={union.id}>
              {titleCase(union.name)}
            </option>
          ))}
        </select>
        {unionOptionsStatus === 'error' ? (
          <div className={styles.statusBlock} role="alert">
            <p className="sc-copy sc-copy--center">Unions Could Not Be Loaded</p>
            <button type="button" className={styles.litAction} onClick={loadUnionOptions}>
              Retry Union List
            </button>
          </div>
        ) : unionOptionsStatus === 'ready' && unionOptions.length === 0 ? (
          <p className="sc-copy sc-copy--center">No Authorized Unions Available</p>
        ) : !selectedUnion ? (
          <p className="sc-copy sc-copy--center">
            Choose An Authorized Union To See Its Operations
          </p>
        ) : (
          <UnionOpsPanel key={selectedUnion.id} unionId={selectedUnion.id} canRun />
        )}
      </SpadeConsole>
    </main>
  );
}
