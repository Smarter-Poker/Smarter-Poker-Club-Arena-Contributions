import { usePlayerPreference } from '../hooks/usePlayerPreference';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  DISPUTE MANAGEMENT PAGE - Club Owner/Admin Dispute Dashboard
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Full dispute lifecycle management:
 * - View club casework or the signed-in player's own disputes with status filters
 * - Club staff can start review, resolve, and escalate club disputes
 * - Players can withdraw their own open or under-review disputes
 * - Open count badge for unresolved disputes
 * - Real-time updates via Supabase subscription
 *
 * #SmarterDesign (Dan 2026-11-27): the shared integrity header carries the
 * chrome mast, the live counts and the casework switch; the docket beneath it
 * is one thin chrome case - the status filters as a chrome switch that lights
 * the selected tab, the search in a dark well, every case a chrome ledger row,
 * and the review / resolve / escalate controls as chrome keys inside the
 * expanded case. Every loader guard, realtime channel, bus listener, keyboard
 * handler and aria contract of the page is kept; only the paint changed.
 */

import {
  useState,
  useEffect,
  useCallback,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useParams } from 'react-router-dom';
import { masterBus } from '../core/MasterBus';
import { useAuthUser } from '../hooks/useAuthUser';
import { useToast } from '../components/common/Toast';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { holdUnsavedWork } from '../lib/navigationGuard';
import ClubIntegrityHeader from '../components/club/ClubIntegrityHeader';
import {
  DisputeService,
  parseDisputeAdjustmentAmount,
  type Dispute,
  type DisputeStatus,
  type DisputeResolution,
} from '../services/DisputeService';
import './DisputeManagementPage.css';
import { ArenaState } from '../components/ops/ArenaOps';
import '../components/lobby/ArenaWorkspace.css';
import '../components/ops/ArenaOps.css';
import { titleCase } from '../utils/titleCase';
import { resolveClubUUID } from '../utils/clubIdResolver';
import { compactChips } from '../utils/format';

import { useIsMounted } from '../hooks/useIsMounted';
import { reportError } from '../utils/errorReporter';

type FilterTab = 'all' | 'open' | 'under_review' | 'resolved' | 'escalated';
const FILTER_TABS: FilterTab[] = ['all', 'open', 'under_review', 'resolved', 'escalated'];

interface DisputeSnapshot {
  scope: string;
  disputes: Dispute[];
}

interface DisputeRequestState {
  scope: string;
  loading: boolean;
  loadError: boolean;
}

export default function DisputeManagementPage() {
  const { clubId } = useParams();
  const { user } = useAuthUser();
  const toast = useToast();

  const scopeKey = clubId
    ? `account:${user?.id ?? 'signed-out'}:club:${clubId}`
    : `account:${user?.id ?? 'signed-out'}:personal`;
  const [snapshot, setSnapshot] = useState<DisputeSnapshot | null>(null);
  const [requestState, setRequestState] = useState<DisputeRequestState>({
    scope: scopeKey,
    loading: true,
    loadError: false,
  });
  const [activeTab, setActiveTab] = usePlayerPreference<FilterTab>(
    'DisputeManagementPage:activeTab',
    'all'
  );
  const [resolving, setResolving] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [escalating, setEscalating] = useState<string | null>(null);
  const [withdrawing, setWithdrawing] = useState<string | null>(null);
  const [resolutionText, setResolutionText] = useState('');
  const [adjustmentAmount, setAdjustmentAmount] = useState('');
  const [adjustmentType, setAdjustmentType] = useState<'credit' | 'debit' | 'none'>('none');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = usePlayerPreference(
    'DisputeManagementPage:searchQuery',
    ''
  );
  const isMounted = useIsMounted();
  const requestVersionRef = useRef(0);
  const inFlightRef = useRef<{ scope: string; requestId: number } | null>(null);
  const activeScopeRef = useRef(scopeKey);
  activeScopeRef.current = scopeKey;

  const disputes = snapshot?.scope === scopeKey ? snapshot.disputes : [];
  const stateForScope: DisputeRequestState =
    requestState.scope === scopeKey
      ? requestState
      : { scope: scopeKey, loading: true, loadError: false };
  const { loading, loadError } = stateForScope;

  // ── CRITICAL: Reset per-club state when navigating between clubs ──
  useEffect(() => {
    setResolving(null);
    setReviewing(null);
    setEscalating(null);
    setWithdrawing(null);
    setResolutionText('');
    setAdjustmentAmount('');
    setAdjustmentType('none');
    setExpandedId(null);
    setRequestState({ scope: scopeKey, loading: true, loadError: false });
  }, [scopeKey]);

  const loadDisputes = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!clubId && !user?.id) {
        setSnapshot(null);
        setRequestState({ scope: scopeKey, loading: false, loadError: false });
        return;
      }
      const isSilent = options?.silent === true;
      const requestScope = scopeKey;
      if (inFlightRef.current?.scope === requestScope) return;
      const requestId = ++requestVersionRef.current;
      inFlightRef.current = { scope: requestScope, requestId };
      const isCurrent = () =>
        isMounted.current &&
        activeScopeRef.current === requestScope &&
        requestVersionRef.current === requestId;

      if (!isSilent) {
        setRequestState({ scope: requestScope, loading: true, loadError: false });
      }
      try {
        if (clubId) {
          // Club-scoped: load disputes for this club
          const data = await DisputeService.getClubDisputes(clubId);
          if (isCurrent()) {
            setSnapshot({ scope: requestScope, disputes: data });
            setRequestState((current) =>
              current.scope === requestScope ? { ...current, loadError: false } : current
            );
          }
        } else if (user?.id) {
          // Global route (/disputes): load user's own disputes
          const data = await DisputeService.getMyDisputes(user.id);
          if (isCurrent()) {
            setSnapshot({ scope: requestScope, disputes: data });
            setRequestState((current) =>
              current.scope === requestScope ? { ...current, loadError: false } : current
            );
          }
        }
      } catch (err) {
        reportError(err, 'DisputeManagementPage.Load_failed');
        if (isCurrent() && !isSilent) {
          setSnapshot({ scope: requestScope, disputes: [] });
          setRequestState((current) =>
            current.scope === requestScope ? { ...current, loadError: true } : current
          );
          toast.error('Failed to load disputes');
        }
      } finally {
        if (inFlightRef.current?.requestId === requestId) inFlightRef.current = null;
        if (isCurrent()) {
          setRequestState((current) =>
            current.scope === requestScope ? { ...current, loading: false } : current
          );
        }
      }
    },
    [clubId, isMounted, scopeKey, toast, user?.id]
  );

  useVisibilityRefresh(() => loadDisputes({ silent: true }));

  useEffect(() => {
    loadDisputes();
  }, [loadDisputes]);

  // Hold NewVersionBanner auto-reload while an operator is drafting a resolution.
  const hasResolutionDraft = Boolean(
    resolutionText.trim() || adjustmentAmount.trim() || adjustmentType !== 'none' || resolving
  );
  useEffect(() => (hasResolutionDraft ? holdUnsavedWork() : undefined), [hasResolutionDraft]);

  // Real-time subscription
  const loadDisputesRef = useRef(loadDisputes);
  loadDisputesRef.current = loadDisputes;
  const resolvedClubIdRef = useRef<string | null>(null);
  useEffect(() => {
    resolvedClubIdRef.current = null;
  }, [clubId]);

  useEffect(() => {
    if (!clubId) return; // RT subscription only for club-scoped route
    let isMounted = true;
    let acquiredChannel: ReturnType<typeof masterBus.getOrCreateChannel> | null = null;
    const channelKey = `disputes-${clubId}`;

    const setupRealtime = async () => {
      const resolvedId = await resolveClubUUID(clubId);
      if (!isMounted) return;
      resolvedClubIdRef.current = resolvedId;

      const channel = masterBus.getOrCreateChannel(channelKey);
      acquiredChannel = channel;
      channel
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'disputes', filter: `club_id=eq.${resolvedId}` },
          () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            void loadDisputesRef.current({ silent: true });
          }
        )
        .subscribe((status: string, err?: Error) => {
          if (status === 'CHANNEL_ERROR') {
            if (err)
              reportError(err?.message || err, 'DisputeManagementPage._Realtime_channel_error');
          }
          if (status === 'TIMED_OUT') {
            console.warn('[DisputeManagementPage] Realtime channel timed out');
          }
        });
    };

    masterBus.registerChannelFactory?.(channelKey, () => {
      if (isMounted) void setupRealtime();
    });
    setupRealtime().catch((e) => console.warn('[DisputeManagementPage] Realtime setup failed:', e));

    return () => {
      isMounted = false;
      masterBus.removeChannelFactory?.(channelKey);
      if (acquiredChannel) {
        masterBus.removeRegisteredChannel(channelKey, acquiredChannel);
      }
    };
  }, [clubId]);

  // Balance changes may resolve disputes; the database subscription also refreshes.
  useEffect(() => {
    const unsubBalance = masterBus.subscribeDebounced(
      'BALANCE_UPDATED',
      (event) => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        const eventClub = event?.payload?.clubId;
        if (
          clubId &&
          eventClub &&
          eventClub !== clubId &&
          (!resolvedClubIdRef.current || eventClub !== resolvedClubIdRef.current)
        ) {
          return;
        }
        void loadDisputes({ silent: true });
      },
      500
    );
    return () => {
      unsubBalance();
    };
  }, [clubId, loadDisputes]);

  const handleStartReview = async (disputeId: string) => {
    if (!clubId || !user?.id || reviewing) return;
    const actionScope = scopeKey;
    const isCurrent = () => isMounted.current && activeScopeRef.current === actionScope;
    setReviewing(disputeId);
    try {
      await DisputeService.startReview(disputeId, user.id);
      if (!isCurrent()) return;
      toast.success('Dispute now under review');
      void loadDisputes();
    } catch (err) {
      reportError(err, 'DisputeManagementPage.Start_review_failed');
      if (isCurrent()) toast.error('Failed to start review');
    }
    if (isCurrent()) setReviewing(null);
  };

  const handleResolve = async (disputeId: string) => {
    if (!clubId) return;
    if (!resolutionText.trim()) {
      toast.error('Please enter a resolution');
      return;
    }
    const parsedAdjustment =
      adjustmentType === 'none' ? undefined : parseDisputeAdjustmentAmount(adjustmentAmount);
    if (parsedAdjustment === null) {
      toast.error('Enter A Positive Adjustment In Whole Chip Cents');
      return;
    }
    const actionScope = scopeKey;
    const isCurrent = () => isMounted.current && activeScopeRef.current === actionScope;
    setResolving(disputeId);
    try {
      const resolution: DisputeResolution = {
        resolution: resolutionText.trim(),
        adjustmentType,
        adjustmentAmount: parsedAdjustment,
      };
      await DisputeService.resolveDispute(disputeId, user?.id || '', resolution);
      if (!isCurrent()) return;
      toast.success('Dispute resolved');
      setResolutionText('');
      setAdjustmentAmount('');
      setAdjustmentType('none');
      setExpandedId(null);
      void loadDisputes();
    } catch (err) {
      reportError(err, 'DisputeManagementPage.Resolve_failed');
      if (isCurrent()) toast.error('Failed to resolve dispute');
    }
    if (isCurrent()) setResolving(null);
  };

  const handleEscalate = async (disputeId: string) => {
    if (!clubId || escalating) return;
    const actionScope = scopeKey;
    const isCurrent = () => isMounted.current && activeScopeRef.current === actionScope;
    setEscalating(disputeId);
    try {
      await DisputeService.escalateDispute(disputeId, 'Escalated by admin for further review');
      if (!isCurrent()) return;
      toast.success('Dispute escalated');
      void loadDisputes();
    } catch (err) {
      reportError(err, 'DisputeManagementPage.Escalate_failed');
      if (isCurrent()) toast.error('Failed to escalate');
    }
    if (isCurrent()) setEscalating(null);
  };

  const handleWithdraw = async (disputeId: string) => {
    if (!user?.id || clubId || withdrawing) return;
    const actionScope = scopeKey;
    const isCurrent = () => isMounted.current && activeScopeRef.current === actionScope;
    setWithdrawing(disputeId);
    try {
      await DisputeService.withdrawDispute(disputeId, user.id);
      if (!isCurrent()) return;
      toast.success('Dispute withdrawn');
      setExpandedId(null);
      void loadDisputes();
    } catch (err) {
      reportError(err, 'DisputeManagementPage.Withdraw_failed');
      if (isCurrent()) toast.error('Failed to withdraw dispute');
    }
    if (isCurrent()) setWithdrawing(null);
  };

  const filtered = (
    activeTab === 'all' ? disputes : disputes.filter((d) => d.status === activeTab)
  ).filter((d) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      (d.submitterName || '').toLowerCase().includes(q) ||
      (d.reason || '').toLowerCase().includes(q) ||
      (d.targetType || '').toLowerCase().includes(q) ||
      String(d.amount || 0).includes(q)
    );
  });

  /** Returns SLA time remaining as a human-readable string (e.g., "18h left") */
  const getSlaRemaining = (createdAt: string): { text: string; urgent: boolean } | null => {
    const created = new Date(createdAt).getTime();
    const slaMs = 72 * 60 * 60 * 1000; // 72 hours
    const remaining = created + slaMs - Date.now();
    if (remaining <= 0) return { text: 'SLA Breached', urgent: true };
    const hours = Math.floor(remaining / (60 * 60 * 1000));
    if (hours < 12) return { text: `${hours}h Left`, urgent: true };
    return { text: `${hours}h Left`, urgent: false };
  };

  const statusCounts = {
    all: disputes.length,
    open: disputes.filter((d) => d.status === 'open').length,
    under_review: disputes.filter((d) => d.status === 'under_review').length,
    resolved: disputes.filter((d) => d.status === 'resolved').length,
    escalated: disputes.filter((d) => d.status === 'escalated').length,
  };

  /* The status prints as a word in the smarter.poker inks rather than in a
     drawn badge: gold while it waits, blue under review, chrome once
     resolved, red when escalated, muted when withdrawn. */
  const getStatusBadge = (status: DisputeStatus) => (
    <span className="dmp__status" data-status={status}>
      {titleCase(status.replace(/_/g, ' '))}
    </span>
  );

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, current: FilterTab) => {
    const currentIndex = FILTER_TABS.indexOf(current);
    let nextIndex = currentIndex;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % FILTER_TABS.length;
    else if (event.key === 'ArrowLeft')
      nextIndex = (currentIndex - 1 + FILTER_TABS.length) % FILTER_TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = FILTER_TABS.length - 1;
    else return;
    event.preventDefault();
    const next = FILTER_TABS[nextIndex];
    setActiveTab(next);
    requestAnimationFrame(() => document.getElementById(`dispute-filter-${next}`)?.focus());
  };

  return (
    <div className="dispute-management-page arena-workspace">
      <ClubIntegrityHeader
        clubId={clubId}
        active="disputes"
        title={clubId ? 'Dispute Resolution Desk' : 'My Disputes'}
        description={
          clubId
            ? 'Investigate Club Transaction Disputes, Monitor The 72-Hour Service Window, And Record A Defensible Resolution.'
            : 'Track The Status, Evidence, And Resolution Of Disputes Filed From Your Account.'
        }
        metrics={[
          {
            label: 'Open',
            value: statusCounts.open,
            tone: statusCounts.open ? 'active' : 'neutral',
          },
          { label: 'Reviewing', value: statusCounts.under_review },
          {
            label: 'Escalated',
            value: statusCounts.escalated,
            tone: statusCounts.escalated ? 'risk' : 'neutral',
          },
        ]}
      />
      <section
        className="arena-case arena-ops-case dmp__docket"
        aria-labelledby="dispute-docket-name"
      >
        <p className="arena-ops-eyebrow">Live Case Docket</p>
        {/* The heading and the docket region are named by the title alone. The
            status pill sat inside the h2, so both were announced as "Club
            Disputes Clear" / "Club Disputes 2 Open", a name that changed with
            the count; post-deploy financial-admin-deep could no longer find the
            "Club Disputes" heading (run 46128787571). The pill stays readable
            content right after the name. */}
        <h2
          id="dispute-docket-title"
          className="arena-section-title"
          aria-labelledby="dispute-docket-name"
        >
          <span id="dispute-docket-name">{clubId ? 'Club Disputes' : 'Account Disputes'}</span>
          <small className="dmp__pill" data-open={statusCounts.open > 0 || undefined}>
            {statusCounts.open > 0 ? `${statusCounts.open} Open` : 'Clear'}
          </small>
        </h2>

        {/* Filter Tabs */}
        <div
          className="arena-switch arena-ops-keys dmp__tabs"
          role="tablist"
          aria-label="Filter Disputes By Status"
        >
          {FILTER_TABS.map((tab) => (
            <button
              key={tab}
              id={`dispute-filter-${tab}`}
              type="button"
              role="tab"
              aria-selected={activeTab === tab}
              aria-controls="dispute-case-panel"
              tabIndex={activeTab === tab ? 0 : -1}
              onClick={() => setActiveTab(tab)}
              onKeyDown={(event) => handleTabKeyDown(event, tab)}
            >
              {tab === 'under_review' ? 'Reviewing' : tab.charAt(0).toUpperCase() + tab.slice(1)}
              {statusCounts[tab] > 0 && <span className="dmp__tab-count">{statusCounts[tab]}</span>}
            </button>
          ))}
        </div>

        {/* Search */}
        <div className="dmp__search">
          <label htmlFor="dispute-search" className="arena-ops-eyebrow">
            Search Cases
          </label>
          <input
            id="dispute-search"
            type="text"
            className="arena-ops-well"
            placeholder="Player, Reason, Target, Or Amount"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        {/* Disputes List */}
        <div
          id="dispute-case-panel"
          className="dmp__panel"
          role="tabpanel"
          aria-labelledby={`dispute-filter-${activeTab}`}
        >
          {loading ? (
            <ArenaState tone="loading" title="Loading Disputes..." />
          ) : loadError ? (
            <ArenaState
              tone="error"
              title="Dispute Docket Unavailable"
              message="The Live Case Feed Could Not Be Loaded. No Dispute Records Were Changed."
              actions={
                <button type="button" onClick={() => void loadDisputes()}>
                  Retry Case Feed
                </button>
              }
            />
          ) : filtered.length === 0 ? (
            <ArenaState
              tone="empty"
              title="Docket Clear"
              message={
                activeTab === 'all'
                  ? 'No Disputes Have Been Filed.'
                  : titleCase(`No ${activeTab.replace(/_/g, ' ')} Disputes Match This View.`)
              }
            />
          ) : (
            <ul className="arena-ops-rows arena-ops-rows--single">
              {filtered.map((dispute) => (
                <li key={dispute.id} className="arena-ledger-row dmp__case">
                  <button
                    type="button"
                    className="dmp__case-head"
                    aria-expanded={expandedId === dispute.id}
                    aria-controls={`dispute-case-${dispute.id}`}
                    onClick={() => {
                      const newId = expandedId === dispute.id ? null : dispute.id;
                      setExpandedId(newId);
                      // Reset form state when switching cards to prevent stale data carry-over
                      if (newId !== expandedId) {
                        setResolutionText('');
                        setAdjustmentAmount('');
                        setAdjustmentType('none');
                      }
                    }}
                  >
                    <span className="dmp__case-meta">
                      {getStatusBadge(dispute.status)}
                      <span className="dmp__amount">{compactChips(dispute.amount)} Chips</span>
                    </span>
                    <span className="dmp__case-target">
                      <span className="dmp__target-type">
                        {titleCase(dispute.targetType.replace(/_/g, ' '))}
                      </span>
                      <span className="dmp__submitter" data-player-name>
                        By {titleCase(dispute.submitterName)}
                      </span>
                    </span>
                    <span className="dmp__case-date">
                      {new Date(dispute.createdAt).toLocaleDateString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                      {(dispute.status === 'open' || dispute.status === 'under_review') &&
                        (() => {
                          const sla = getSlaRemaining(dispute.createdAt);
                          if (!sla) return null;
                          return (
                            <span className="dmp__sla" data-urgent={sla.urgent || undefined}>
                              {sla.text}
                            </span>
                          );
                        })()}
                    </span>
                  </button>

                  <p className="arena-ops-copy dmp__reason">
                    <span className="dmp__reason-label">Reason:</span> {titleCase(dispute.reason)}
                  </p>

                  {dispute.resolution && (
                    <p className="arena-ops-copy dmp__reason">
                      <span className="dmp__reason-label">Resolution:</span>{' '}
                      {titleCase(dispute.resolution)}
                    </p>
                  )}

                  {/* Expanded Actions */}
                  {expandedId === dispute.id &&
                    (dispute.status === 'open' || dispute.status === 'under_review') && (
                      <div className="dmp__actions" id={`dispute-case-${dispute.id}`}>
                        {clubId ? (
                          <div className="dmp__form">
                            {dispute.status === 'open' && (
                              <div className="arena-switch arena-ops-keys">
                                <button
                                  type="button"
                                  onClick={() => handleStartReview(dispute.id)}
                                  disabled={reviewing === dispute.id}
                                >
                                  {reviewing === dispute.id ? 'Reviewing...' : 'Start Review'}
                                </button>
                              </div>
                            )}
                            <textarea
                              className="arena-ops-well"
                              aria-label="Resolution Notes"
                              placeholder="Enter Resolution Notes..."
                              value={resolutionText}
                              onChange={(e) => setResolutionText(e.target.value)}
                              rows={2}
                            />
                            <div className="dmp__adjust">
                              <select
                                className="arena-ops-well"
                                aria-label="Balance Adjustment Type"
                                value={adjustmentType}
                                onChange={(e) => setAdjustmentType(e.target.value as any)}
                              >
                                <option value="none">No Adjustment</option>
                                <option value="credit">Credit Player</option>
                                <option value="debit">Debit Player</option>
                              </select>
                              {adjustmentType !== 'none' && (
                                <input
                                  className="arena-ops-well"
                                  aria-label="Balance Adjustment Amount"
                                  type="number"
                                  inputMode="decimal"
                                  min="0.01"
                                  step="0.01"
                                  placeholder="Amount"
                                  value={adjustmentAmount}
                                  onChange={(e) => setAdjustmentAmount(e.target.value)}
                                />
                              )}
                            </div>
                            <div className="arena-switch arena-ops-keys arena-ops-primary">
                              <button
                                type="button"
                                onClick={() => handleResolve(dispute.id)}
                                disabled={resolving === dispute.id}
                              >
                                {resolving === dispute.id ? 'Resolving...' : 'Resolve Dispute'}
                              </button>
                              <button
                                type="button"
                                className="dmp__danger"
                                onClick={() => handleEscalate(dispute.id)}
                                disabled={escalating === dispute.id}
                              >
                                {escalating === dispute.id ? 'Escalating...' : 'Escalate'}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="arena-switch arena-ops-keys">
                            <button
                              type="button"
                              className="dmp__danger"
                              onClick={() => handleWithdraw(dispute.id)}
                              disabled={withdrawing === dispute.id}
                            >
                              {withdrawing === dispute.id ? 'Withdrawing...' : 'Withdraw Dispute'}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
