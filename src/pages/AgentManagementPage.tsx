/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB ENGINE - Agent Management Page
 * ═══════════════════════════════════════════════════════════════════════════════
 * Admin dashboard for managing agents, commissions and payouts. Every agent
 * is prepaid with no credit line (Dan, October 2026).
 * Real Supabase integration - no demo data
 *
 * ── #ClubArenaConsole (2026-09-09) ────────────────────────────────────────
 * The page was a gradient header bar with two pill buttons, a four-tile
 * summary grid, a six-pill tab rail, a stack of rounded agent cards each
 * carrying an avatar disc, five capsule badges, a four-tile stat grid, a
 * three-tile wallet row and a drawn progress bar, and TWO BORDERED HTML
 * TABLES (credit limits, payables) that ran off the side of a 393px phone.
 * It is now printed on Dan's approved spade master: one console per section,
 * every figure a row on the black glass with its label in the master's lit
 * blue on the left and its value in engraved silver on the right, separated
 * by the engraved rule the master cuts between its own rows. The two tables
 * are one row per agent with their fields stacked as label/value pairs.
 *
 * WHAT DID NOT CHANGE, AND MUST NOT. This page moves real chips and changes
 * real permissions, so every one of these is byte-identical: handleCreateAgent,
 * handleSetCreditLimit, handleSuspendAgent, handleReinstateAgent,
 * handlePromoteAgent, executeBan (fn_ca_ban_club_player, its reason minimum
 * and its expiry options), AgentService.claimBackDistribution and its confirm
 * dialog, the ChipTransferModal / PlayerInviteModal / CommissionHistoryModal
 * wiring (userId, never agent.id), the QUERY_LIMITS cap notice, the swipe
 * handlers, the stagger timers, and every commission, rakeback and credit
 * figure. The authoritative credit writer also revokes this view immediately
 * when Postgres reports that the same user's management authority was removed.
 *
 * THE FIGURES STAY EXACT. `compactChips` is used for the COUNTS in the
 * summary. It is not used for the money: a credit limit, a credit draw and an
 * unsettled commission are the sums an operator sets and then pays, and
 * `compactChips` floors below 1,000 - it would print a 750.40 commission as
 * "750" on the screen the club pays it from. `formatMoney` is untouched.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { titleCase } from '../utils/titleCase';
import styles from './AgentManagementPage.module.css';
import StandardContentLayout from '../components/layouts/StandardContentLayout';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { ArenaState } from '../components/ops/ArenaOps';
import PageBar from '../components/help/PageBar';
import ConfirmModal from '@/components/common/ConfirmModal';
import { confirmDialog } from '../components/common/confirmDialog';
import { AgentService, type Agent, type ReversibleDistribution } from '@/services/AgentService';
import { MembershipService, type ClubMembership } from '@/services/MembershipService';
import { exportToCSV } from '../lib/export';
import { compactChips, fmt, fmtChips, timeAgo } from '../utils/format';
import { isAuthzError } from '../utils/clubDashboard';
import { useAuthUser } from '@/hooks/useAuthUser';
import { supabase } from '@/lib/supabase';
import { masterBus } from '../core/MasterBus';
import ChipTransferModal from '@/components/agent/ChipTransferModal';
import AgentTree from '@/components/agent/AgentTree';
import CommissionHistoryModal from '@/components/agent/CommissionHistoryModal';
import DistributionHistory from '@/components/agent/DistributionHistory';
import AgentAnalyticsDashboard from '@/components/agent/AgentAnalyticsDashboard';
import PlayerInviteModal from '@/components/agent/PlayerInviteModal';
import AgentCommissionDashboard from '@/components/agent/AgentCommissionDashboard';
import { useToast } from '@/components/common/Toast';
import AgentAssignmentPanel from '@/components/agent/AgentAssignmentPanel';
import AgentCashoutPanel from '@/components/agent/AgentCashoutPanel';
import { PlayerSearch } from '@/components/admin/PlayerSearch';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { useCoalescedRefresh } from '../hooks/useCoalescedRefresh';
import { useSwipeTabs } from '../hooks/useSwipeTabs';
import { resolveClubUUID } from '../utils/clubIdResolver';
import {
  adminRemovePlayerFromClubTables,
  liveSeatTableIds,
} from '../services/IntegrityActionService';
import { useIsMounted } from '../hooks/useIsMounted';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { reportError } from '../utils/errorReporter';

import { safeErrorMessage } from '../utils/safeErrorMessage';
import { QUERY_LIMITS } from '../lib/constants';
import { parseAgentPayablesPayload, type AgentPayables } from '../utils/agentManagementPayload';
import { chipCents } from '../utils/cashierAmount';
// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════

// No Credit Limits view: every agent is prepaid (Dan, October 2026).
type TabType = 'agents' | 'players' | 'hierarchy' | 'commissions' | 'payouts';

/**
 * What fn_ca_agent_payables returns, read from the commission rollup. The
 * superseded arithmetic this page printed before phase 3 (weekly rake times
 * commission rate) rode alongside for one release and came down 2026-09-04.
 */
const EMPTY_AGENT_FORM = {
  userId: '',
  role: 'agent' as const,
  parentAgentId: '',
  commissionRate: 50,
};

/*
 * A BACKGROUND RE-READ NEVER BLANKS THE AGENT ROSTER (2026-11-29).
 *
 * The roster reload behind every club_members row (each buy-in and cash-out
 * in a club writes chip_balance; ~1000 horses play in one), the reconnect
 * BALANCE_UPDATED and CLUB_UPDATED set `isLoading`, and `isLoading` replaced
 * the page with "Reading The Agent Network". The Add Agent, Transfer,
 * Commission and Invite dialogs unmounted with it and came back empty, so an
 * operator mid-entry lost the entry. A failed reload also put the whole page
 * behind the error state.
 *
 * Only the first read raises the loading state now. Background reads keep the
 * roster and every open dialog, keep the roster when they fail (and say so),
 * run one at a time with one queued, wait for a 30 s floor (ClubHomePage's
 * floor for the same feed) and never read while the tab is hidden. A definite
 * refusal (42501) still revokes, as every other reader here does.
 */
const AGENT_ROSTER_REFRESH_FLOOR_MS = 30_000;

/** The club's name as the route spells it; a raw UUID names nothing. */
function clubContext(clubId?: string): string | undefined {
  if (!clubId || /^[0-9a-f]{8}-/i.test(clubId)) return undefined;
  return clubId.replace(/[-_]/g, ' ');
}

export default function AgentManagementPage() {
  const { clubId } = useParams<{ clubId: string }>();
  const navigate = useNavigate();
  const { user } = useAuthUser();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const isMounted = useIsMounted();
  /* THE AGENTS ON SCREEN ARE THE AGENTS OF THE CLUB IN THE URL (2026-09-10).
     Every agents load was guarded by isMounted alone, so changing club while
     a read was in flight landed the previous club's credit limits, wallet
     balances and debt under the new club's header. Each load claims a
     ticket; a result whose ticket is no longer current is dropped. The
     ticket is reissued whenever the club changes. */
  const agentsLoadTicket = useRef(0);
  const accessRevoked = useRef(false);
  const claimAgentsLoad = useCallback(() => ++agentsLoadTicket.current, []);
  const agentsLoadIsCurrent = useCallback(
    (ticket: number) =>
      isMounted.current && !accessRevoked.current && ticket === agentsLoadTicket.current,
    [isMounted]
  );
  /* A roster ticket orders agent refreshes. A separate generation guards all
     sensitive readers together: payables, reversible sends, promotion
     candidates and modal-completion refreshes must also die when either the
     club/user scope changes or authority is revoked inside the same scope. */
  const scopeKey = `${user?.id || 'anonymous'}:${clubId || 'no-club'}`;
  const scopeKeyRef = useRef(scopeKey);
  const scopeGeneration = useRef(0);
  const resolvedClubUuidRef = useRef<string | null>(null);
  if (scopeKeyRef.current !== scopeKey) {
    scopeKeyRef.current = scopeKey;
    scopeGeneration.current += 1;
    accessRevoked.current = false;
    resolvedClubUuidRef.current = null;
  }
  const captureScope = useCallback(
    () => ({ key: scopeKeyRef.current, generation: scopeGeneration.current }),
    []
  );
  const scopeIsCurrent = useCallback(
    (scope: { key: string; generation: number }) =>
      isMounted.current &&
      !accessRevoked.current &&
      scope.key === scopeKeyRef.current &&
      scope.generation === scopeGeneration.current,
    [isMounted]
  );
  const invalidateScope = useCallback(() => {
    scopeGeneration.current += 1;
  }, []);
  // Declared before the coalescer so a tab return's listener runs first and
  // the return costs one read (see AGENT_ROSTER_REFRESH_FLOOR_MS).
  const requestQuietRefreshRef = useRef<() => void>(() => {});
  const refreshForActionRef = useRef<() => void>(() => {});
  useVisibilityRefresh(() => requestQuietRefreshRef.current());
  const [activeTab, setActiveTab] = useState<TabType>('agents');
  const activeTabRef = useRef(activeTab);
  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);
  const swipeHandlers = useSwipeTabs({
    tabs: ['agents', 'players', 'hierarchy', 'commissions', 'payouts'] as TabType[],
    activeTab,
    onTabChange: setActiveTab,
  });
  const [agents, setAgents] = useState<Agent[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /* A background roster read failed; the verified roster stays, marked. */
  const [rosterStale, setRosterStale] = useState(false);
  /* The first read of this club is out: a quiet read must not take its
     ticket, or its answer is dropped and the loading state never comes down. */
  const initialRosterTicket = useRef<number | null>(null);
  const quietRosterInFlight = useRef(false);
  const quietRosterQueued = useRef(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [transferAgentId, setTransferAgentId] = useState<string | null>(null);
  const [showCommissionModal, setShowCommissionModal] = useState(false);
  const [commissionAgentId, setCommissionAgentId] = useState<string | null>(null);
  const [commissionAgentName, setCommissionAgentName] = useState<string>('');
  const [showPlayerInviteModal, setShowPlayerInviteModal] = useState(false);
  // The agent's USER id, not the agents-table primary key. It used to hold
  // `agent.id` (the PK) and hand that to writes that wanted a user id.
  const [playerInviteAgentUserId, setPlayerInviteAgentUserId] = useState<string | null>(null);

  // Confirm modal state for destructive actions
  const [confirmAction, setConfirmAction] = useState<{
    type: 'promote';
    title: string;
    message: string;
    agentId?: string;
    newRole?: string;
  } | null>(null);
  /* The exclusion dialog collects what fn_ca_ban_club_player records: the
     reason an operator gives, and whether the exclusion ends. Until
     2026-09-04 the reason was a hardcoded sentence and the expiry was always
     never. */
  const [banTarget, setBanTarget] = useState<string | null>(null);
  const [banReason, setBanReason] = useState('');
  const [banDays, setBanDays] = useState<'' | '7' | '30' | '90'>('');
  const [banBusy, setBanBusy] = useState(false);

  // Create Agent Form State
  const [availableMembers, setAvailableMembers] = useState<ClubMembership[]>([]);
  const [isLoadingMembers, setIsLoadingMembers] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const creatingRef = useRef(false);
  const createModalTrapRef = useFocusTrap<HTMLDivElement>(showAddModal);
  const [newAgentForm, setNewAgentForm] = useState<{
    userId: string;
    role: 'super_agent' | 'agent' | 'sub_agent';
    parentAgentId: string;
    commissionRate: number;
  }>({ ...EMPTY_AGENT_FORM });

  // Animation state
  const [visibleAgents, setVisibleAgents] = useState<Set<string>>(new Set());

  // Clawback state
  const [recentDistributions, setRecentDistributions] = useState<ReversibleDistribution[]>([]);
  const [payables, setPayables] = useState<AgentPayables | null>(null);
  const [payablesError, setPayablesError] = useState<string | null>(null);
  const [clawbackProcessing, setClawbackProcessing] = useState<string | null>(null);
  const clawbackBusy = useRef(false);
  const clawbackOperationIds = useRef(new Map<string, string>());

  // Stagger animation for agents list
  const revokeAgentManagementAccess = useCallback(() => {
    // ClubMemberGuard still admits staff after an owner/admin is downgraded to
    // an agent. A 42501 from the credit writer is therefore a narrower,
    // authoritative revocation signal. Retire every pending reader and remove
    // all agent financial data and action state before leaving this route.
    accessRevoked.current = true;
    claimAgentsLoad();
    invalidateScope();
    setAgents([]);
    setActiveTab('agents');
    setIsLoading(false);
    setError(null);
    setShowAddModal(false);
    setShowTransferModal(false);
    setTransferAgentId(null);
    setShowCommissionModal(false);
    setCommissionAgentId(null);
    setCommissionAgentName('');
    setShowPlayerInviteModal(false);
    setPlayerInviteAgentUserId(null);
    setConfirmAction(null);
    setBanTarget(null);
    setBanReason('');
    setBanDays('');
    setBanBusy(false);
    setAvailableMembers([]);
    setIsLoadingMembers(false);
    setIsCreating(false);
    creatingRef.current = false;
    setNewAgentForm({ ...EMPTY_AGENT_FORM });
    setVisibleAgents(new Set());
    setRecentDistributions([]);
    setPayables(null);
    setPayablesError(null);
    setClawbackProcessing(null);
    clawbackBusy.current = false;
    clawbackOperationIds.current.clear();
    navigate(`/clubs/${clubId}/operations`, { replace: true });
  }, [claimAgentsLoad, clubId, invalidateScope, navigate]);

  // ── CRITICAL: Reset per-club state when navigating between clubs ──
  useEffect(() => {
    accessRevoked.current = false;
    invalidateScope();
    setActiveTab('agents');
    setError(null);
    setShowAddModal(false);
    setShowTransferModal(false);
    setTransferAgentId(null);
    setShowCommissionModal(false);
    setCommissionAgentId(null);
    setCommissionAgentName('');
    setShowPlayerInviteModal(false);
    setPlayerInviteAgentUserId(null);
    setConfirmAction(null);
    setBanTarget(null);
    setBanReason('');
    setBanDays('');
    setAvailableMembers([]);
    setIsLoadingMembers(false);
    setIsCreating(false);
    creatingRef.current = false;
    setNewAgentForm({ ...EMPTY_AGENT_FORM });
    setVisibleAgents(new Set());
    setRecentDistributions([]);
    setPayables(null);
    setPayablesError(null);
    setClawbackProcessing(null);
    clawbackBusy.current = false;
    clawbackOperationIds.current.clear();
  }, [clubId, invalidateScope, user?.id]);

  // Load agents from Supabase
  useEffect(() => {
    if (!clubId) return;

    setIsLoading(true);
    setError(null);
    setRosterStale(false);
    setAgents([]);
    const ticket = claimAgentsLoad();
    initialRosterTicket.current = ticket;

    AgentService.getAgents(clubId)
      .then((data) => {
        if (agentsLoadIsCurrent(ticket)) setAgents(data);
      })
      .catch((err) => {
        if (agentsLoadIsCurrent(ticket)) setError(safeErrorMessage(err));
      })
      .finally(() => {
        if (initialRosterTicket.current === ticket) initialRosterTicket.current = null;
        if (agentsLoadIsCurrent(ticket)) setIsLoading(false);
      });
    return () => {
      // A club change reissues the ticket so the read in flight is dropped.
      claimAgentsLoad();
    };
  }, [agentsLoadIsCurrent, claimAgentsLoad, clubId]);

  // Load recent distributions for clawback
  /* WHAT THIS USED TO BE. A client select on chip_transactions filtered to
     transaction_type in ('agent_to_player','promo_agent_to_player','send') -
     three types that have zero rows in that table, estate-wide - so the panel
     below has been empty on every club since it shipped, and the Clawback
     button under it has never been rendered once.

     fn_agent_wallet_reversible is the list the wallet cashier has been reading
     all along: the signed-in agent's own sends that are still inside their
     window, with seconds_left computed by the database. */
  const loadRecentDistributions = useCallback(async () => {
    if (!clubId || !user?.id) return;
    const requestScope = captureScope();
    try {
      const rows = await AgentService.reversibleDistributions(clubId);
      if (scopeIsCurrent(requestScope)) setRecentDistributions(rows);
    } catch (e) {
      reportError(e, 'AgentManagementPage.reversibleDistributions');
      if (!scopeIsCurrent(requestScope)) return;
      if (isAuthzError(e)) {
        revokeAgentManagementAccess();
        return;
      }
      if (scopeIsCurrent(requestScope)) setRecentDistributions([]);
    }
  }, [captureScope, clubId, revokeAgentManagementAccess, scopeIsCurrent, user?.id]);

  /* What the club actually owes, from the commission ledger. It needs a
     function because agent_commissions grants `authenticated` one read -
     their own rows - so a club owner cannot see any of this from the browser
     by any query. Loaded when the tab is opened, not on every page load: it
     aggregates a quarter of a million rows. */
  const loadPayables = useCallback(async () => {
    if (!clubId) return;
    const requestScope = captureScope();
    setPayablesError(null);
    try {
      const resolved = await resolveClubUUID(clubId);
      if (resolved && scopeIsCurrent(requestScope)) resolvedClubUuidRef.current = resolved;
      const { data, error } = await supabase.rpc('fn_ca_agent_payables', {
        p_club_id: resolved,
      });
      if (error) throw error;
      const verified = parseAgentPayablesPayload(data);
      if (scopeIsCurrent(requestScope)) setPayables(verified);
    } catch (e) {
      reportError(e, 'AgentManagementPage.payables');
      if (!scopeIsCurrent(requestScope)) return;
      if (isAuthzError(e)) {
        revokeAgentManagementAccess();
        return;
      }
      if (scopeIsCurrent(requestScope)) {
        setPayables(null);
        setPayablesError('The Commission Ledger Could Not Be Read');
      }
    }
  }, [captureScope, clubId, revokeAgentManagementAccess, scopeIsCurrent]);

  useEffect(() => {
    if (activeTab === 'payouts') loadPayables();
  }, [activeTab, loadPayables]);

  useEffect(() => {
    if (activeTab === 'players') loadRecentDistributions();
  }, [activeTab, loadRecentDistributions]);

  // Stagger animation for agents list. Keyed on WHO is listed, not on the
  // array: every background read builds a new array, and an identity key
  // faded every card out and back in on each one.
  const agentsRef = useRef(agents);
  useEffect(() => {
    agentsRef.current = agents;
  }, [agents]);
  const agentRosterSignature = agents.map((agent) => agent.id).join('|');
  useEffect(() => {
    const roster = agentsRef.current;
    if (roster.length === 0) return;
    setVisibleAgents(new Set());
    const timers = roster.map((agent, index) =>
      setTimeout(() => {
        setVisibleAgents((prev) => new Set(prev).add(agent.id));
      }, index * 60)
    );
    return () => timers.forEach((t) => clearTimeout(t));
  }, [agentRosterSignature]);

  // Load available members when modal opens
  useEffect(() => {
    if (!showAddModal || !clubId) return;

    const requestScope = captureScope();
    setIsLoadingMembers(true);
    MembershipService.getEligibleForPromotion(clubId)
      .then((members) => {
        if (scopeIsCurrent(requestScope)) setAvailableMembers(members);
      })
      .catch((err) => {
        if (!scopeIsCurrent(requestScope)) return;
        reportError(err, 'AgentManagementPage.Failed_to_load_eligible_members');
        if (isAuthzError(err)) {
          revokeAgentManagementAccess();
          return;
        }
        toastRef.current.error('Failed to load eligible members');
        setAvailableMembers([]);
      })
      .finally(() => {
        if (scopeIsCurrent(requestScope)) setIsLoadingMembers(false);
      });
  }, [captureScope, clubId, revokeAgentManagementAccess, scopeIsCurrent, showAddModal]);

  /* The background roster read: silent, one at a time, one queued. */
  const refreshRosterQuietlyRef = useRef<() => Promise<void>>(async () => {});
  const refreshRosterQuietly = useCallback(async () => {
    if (!clubId) return;
    // The first read is still out and will answer for this signal too.
    if (
      initialRosterTicket.current !== null &&
      initialRosterTicket.current === agentsLoadTicket.current
    )
      return;
    if (quietRosterInFlight.current) {
      quietRosterQueued.current = true;
      return;
    }
    quietRosterInFlight.current = true;
    const requestScope = captureScope();
    const ticket = claimAgentsLoad();
    try {
      const data = await AgentService.getAgents(clubId);
      if (!scopeIsCurrent(requestScope)) return;
      if (!agentsLoadIsCurrent(ticket)) return;
      setAgents(data);
      setRosterStale(false);
    } catch (err) {
      if (!scopeIsCurrent(requestScope) || !agentsLoadIsCurrent(ticket)) return;
      reportError(err, 'AgentManagementPage.Failed_to_reload_agents');
      if (isAuthzError(err)) {
        revokeAgentManagementAccess();
        return;
      }
      setRosterStale(true);
    } finally {
      quietRosterInFlight.current = false;
      if (quietRosterQueued.current && scopeIsCurrent(requestScope)) {
        quietRosterQueued.current = false;
        void refreshRosterQuietlyRef.current();
      }
    }
  }, [
    agentsLoadIsCurrent,
    captureScope,
    claimAgentsLoad,
    clubId,
    revokeAgentManagementAccess,
    scopeIsCurrent,
  ]);
  useEffect(() => {
    refreshRosterQuietlyRef.current = refreshRosterQuietly;
  }, [refreshRosterQuietly]);

  const quietRefresh = useCoalescedRefresh(
    () => {
      void refreshRosterQuietlyRef.current();
      // The reversible-send list is shown on the Players view only.
      if (activeTabRef.current === 'players') void loadRecentDistributions();
    },
    { minIntervalMs: AGENT_ROSTER_REFRESH_FLOOR_MS }
  );
  const { request: requestQuietRefresh, refreshNow: refreshQuietNow } = quietRefresh;
  useEffect(() => {
    requestQuietRefreshRef.current = requestQuietRefresh;
    refreshForActionRef.current = () =>
      document.visibilityState === 'hidden' ? requestQuietRefresh() : refreshQuietNow();
  }, [requestQuietRefresh, refreshQuietNow]);

  // Realtime subscription: club_members is a freshness signal for the roster
  useEffect(() => {
    if (!clubId) return;
    const requestScope = captureScope();
    let cancelled = false;
    const forThisClub = (event?: { payload?: unknown }) => {
      const eventClub = (event?.payload as { clubId?: unknown } | undefined)?.clubId;
      return (
        typeof eventClub !== 'string' ||
        !eventClub ||
        eventClub === clubId ||
        (resolvedClubUuidRef.current !== null && eventClub === resolvedClubUuidRef.current)
      );
    };
    const quietly = (event?: { payload?: unknown }) => {
      if (forThisClub(event)) requestQuietRefreshRef.current();
    };
    const afterAction = (event?: { payload?: unknown }) => {
      if (forThisClub(event)) refreshForActionRef.current();
    };

    const channelKey = `agent-mgmt-${clubId}`;
    let acquiredChannel: ReturnType<typeof masterBus.getOrCreateChannel> | null = null;

    const setupRealtime = async () => {
      const resolvedId = await resolveClubUUID(clubId);
      if (cancelled || !scopeIsCurrent(requestScope)) return;
      if (resolvedId) resolvedClubUuidRef.current = resolvedId;

      const channel = masterBus.getOrCreateChannel(channelKey);
      acquiredChannel = channel;
      channel
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'club_members',
            filter: `club_id=eq.${resolvedId}`,
          },
          () => {
            // Agents are club members with agent roles. A chip_balance tick on
            // any member lands here too, so it asks the floor, not the server.
            quietly();
          }
        )
        // wallet_transactions subscription removed (Phase 2 cost cut): the
        // canonical balance / commission state is derived via joins against
        // wallets and agent_commissions.
        //
        // PHASE 7 (2026-09-01): this comment used to name commission_records
        // and say it was "still in supabase_realtime". Neither was true - that
        // table held zero rows for its whole life, was never in the
        // publication, and is now dropped. A comment that points at a dead
        // table is how the next person wires a subscription to nothing.
        //
        // Bus 'BALANCE_UPDATED' / 'WALLET_REFRESHED' listeners below backstop
        // admin-side commission edits.
        .subscribe((status: string, err?: Error) => {
          if (status === 'CHANNEL_ERROR') {
            if (err)
              reportError(err?.message || err, 'AgentManagementPage._Realtime_channel_error');
          }
          if (status === 'TIMED_OUT') {
            console.warn('[AgentManagementPage] Realtime channel timed out');
          }
        });
    };

    masterBus.registerChannelFactory?.(channelKey, () => {
      if (!cancelled) void setupRealtime();
    });
    setupRealtime().catch((e) => console.warn('[AgentManagementPage] Realtime setup failed:', e));

    // Bus event listeners for cross-component sync. Balance ticks and the
    // reconnect BALANCE_UPDATED wait for the floor; a completed send, cashout
    // or agent change reads at once while the page is in view. The quiet
    // refresh also re-reads the reversible sends when the Players view is
    // open (Phase 13: a clawback or a new distribution changes that list).
    const unsubWallet = masterBus.subscribeDebounced('WALLET_REFRESHED', quietly, 300);
    const unsubBalance = masterBus.subscribeDebounced('BALANCE_UPDATED', quietly, 300);
    const unsubClub = masterBus.subscribeDebounced('CLUB_UPDATED', quietly, 300);
    // ── Ported from World Hub agent-dashboard.js: cross-page sync ──
    const unsubChipsDistributed = masterBus.subscribeDebounced(
      'CHIPS_DISTRIBUTED',
      afterAction,
      300
    );
    const unsubCashoutApproved = masterBus.subscribeDebounced('CASHOUT_APPROVED', afterAction, 300);
    const unsubCashoutCancelled = masterBus.subscribeDebounced(
      'CASHOUT_CANCELLED',
      afterAction,
      300
    );
    const unsubAgentUpdated = masterBus.subscribeDebounced('AGENT_UPDATED', afterAction, 300);

    return () => {
      cancelled = true;
      masterBus.removeChannelFactory?.(channelKey);
      if (acquiredChannel) {
        masterBus.removeRegisteredChannel(channelKey, acquiredChannel);
      }
      unsubWallet();
      unsubBalance();
      unsubClub();
      unsubChipsDistributed();
      unsubCashoutApproved();
      unsubCashoutCancelled();
      unsubAgentUpdated();
    };
  }, [captureScope, clubId, scopeIsCurrent]);

  // Stats summary
  const totalAgents = agents.length;
  const activeAgents = agents.filter((a) => a.status === 'active').length;
  const totalPlayers = agents.reduce((sum, a) => sum + a.totalPlayers, 0);
  const weeklyRake = chipCents(agents.reduce((sum, a) => sum + a.weeklyRakeGenerated, 0));

  // Format helpers
  /* One place the three agent roles are spelled. The Credit Limits table used
     a two-branch ternary over three roles, so every super_agent in that table
     was labelled "Sub-Agent" while the Agents tab above it, which gets the
     ternary right, called the same person a Super Agent. */
  const AGENT_ROLE_LABELS: Record<string, string> = {
    super_agent: 'Super Agent',
    agent: 'Agent',
    sub_agent: 'Sub-Agent',
  };

  /* The reasons fn_ca_ban_club_player can refuse, in the words an operator
     should read rather than the enum the function returns. */
  const BAN_REFUSALS: Record<string, string> = {
    no_player: 'No Player Was Selected.',
    cannot_ban_the_owner: 'The Club Owner Cannot Be Excluded From Their Own Club.',
    cannot_ban_club_staff: 'Club Staff Cannot Be Excluded. Change Their Role First.',
    not_a_member_of_this_club: 'That Player Is Not A Member Of This Club.',
  };

  const formatMoney = (amount: number) =>
    amount.toLocaleString('en-US', { minimumFractionDigits: 2 });
  // Commission and rakeback are payment rates, not chip counts. Preserve the
  // contract's tenth instead of rounding 32.5% into a different deal.
  const formatPercent = (rate: number) => `${(rate * 100).toFixed(1)}%`;
  /* Lifted verbatim out of the old header button so the foot's painted plate
     can call it. Same rows, same columns, same filename, same silent-catch. */
  const handleExportAgents = () => {
    try {
      exportToCSV(
        agents.map((a) => ({
          displayName: a.displayName || 'Unknown',
          role: a.role,
          status: a.status,
          commissionRate: formatPercent(a.commissionRate),
          totalPlayers: a.totalPlayers,
          weeklyRake: a.weeklyRakeGenerated,
        })),
        'agents_list.csv',
        [
          { key: 'displayName', label: 'Agent' },
          { key: 'role', label: 'Role' },
          { key: 'status', label: 'Status' },
          { key: 'commissionRate', label: 'Commission' },
          { key: 'totalPlayers', label: 'Players' },
          { key: 'weeklyRake', label: 'Weekly Rake' },
        ]
      );
    } catch (e) {
      reportError(e, 'AgentManagementPage.map');
      /* silent */
    }
  };

  // Suspend agent (optimistic UI with rollback)
  const handleSuspendAgent = async (agentId: string) => {
    const requestScope = captureScope();
    // Optimistic: update UI instantly for premium feel
    setAgents((prev) =>
      prev.map((a) => (a.id === agentId ? { ...a, status: 'suspended' as const } : a))
    );
    try {
      const success = await AgentService.updateAgentStatus(agentId, 'suspended', clubId);
      if (!scopeIsCurrent(requestScope)) return;
      if (success) {
        masterBus.emit('AGENT_UPDATED', {
          clubId: resolvedClubUuidRef.current || clubId || '',
          agentId,
        });
        masterBus.emit('ADMIN_ACTION', {
          action: 'agent_suspended',
          target: agentId,
          userId: user?.id,
        });
        toast.success('Agent suspended');
      } else {
        // Rollback: revert optimistic update
        setAgents((prev) =>
          prev.map((a) => (a.id === agentId ? { ...a, status: 'active' as const } : a))
        );
        toast.error('Failed to suspend agent');
      }
    } catch (err: unknown) {
      if (!scopeIsCurrent(requestScope)) return;
      if (isAuthzError(err)) {
        reportError(err, 'AgentManagementPage.status_authority_revoked', { clubId, agentId });
        revokeAgentManagementAccess();
        return;
      }
      // Rollback on network error
      setAgents((prev) =>
        prev.map((a) => (a.id === agentId ? { ...a, status: 'active' as const } : a))
      );
      toast.error(err instanceof Error ? err.message : 'Failed to suspend agent');
    }
  };

  // Reinstate agent (optimistic UI with rollback)
  const handleReinstateAgent = async (agentId: string) => {
    const requestScope = captureScope();
    // Optimistic: update UI instantly for premium feel
    setAgents((prev) =>
      prev.map((a) => (a.id === agentId ? { ...a, status: 'active' as const } : a))
    );
    try {
      const success = await AgentService.updateAgentStatus(agentId, 'active', clubId);
      if (!scopeIsCurrent(requestScope)) return;
      if (success) {
        masterBus.emit('AGENT_UPDATED', {
          clubId: resolvedClubUuidRef.current || clubId || '',
          agentId,
        });
        masterBus.emit('ADMIN_ACTION', {
          action: 'agent_reinstated',
          target: agentId,
          userId: user?.id,
        });
        toast.success('Agent reinstated');
      } else {
        // Rollback
        setAgents((prev) =>
          prev.map((a) => (a.id === agentId ? { ...a, status: 'suspended' as const } : a))
        );
        toast.error('Failed to reinstate agent');
      }
    } catch (err: unknown) {
      if (!scopeIsCurrent(requestScope)) return;
      if (isAuthzError(err)) {
        reportError(err, 'AgentManagementPage.status_authority_revoked', { clubId, agentId });
        revokeAgentManagementAccess();
        return;
      }
      // Rollback on network error
      setAgents((prev) =>
        prev.map((a) => (a.id === agentId ? { ...a, status: 'suspended' as const } : a))
      );
      toast.error(err instanceof Error ? err.message : 'Failed to reinstate agent');
    }
  };

  // Promote agent to super_agent (real Supabase call)
  const handlePromoteAgent = async (agentId: string, currentRole: string) => {
    const newRole = currentRole === 'agent' ? 'super_agent' : 'agent';
    const action = currentRole === 'agent' ? 'Promote to Super Agent' : 'Demote to Agent';
    setConfirmAction({
      type: 'promote',
      title: action,
      message: `${action}? This will change their permissions and hierarchy level.`,
      agentId,
      newRole,
    });
  };

  const executeConfirmAction = async () => {
    if (!confirmAction) return;
    const { type, agentId, newRole } = confirmAction;
    setConfirmAction(null);

    if (type === 'promote' && agentId && newRole) {
      const requestScope = captureScope();
      try {
        const success = await AgentService.updateAgentRole(
          agentId,
          newRole as 'super_agent' | 'agent' | 'sub_agent',
          clubId
        );
        if (!scopeIsCurrent(requestScope)) return;
        if (success) {
          setAgents((prev) =>
            prev.map((a) => (a.id === agentId ? { ...a, role: newRole as Agent['role'] } : a))
          );
          toast.success(
            `Agent role updated to ${newRole === 'super_agent' ? 'Super Agent' : 'Agent'}`
          );
          masterBus.emit('AGENT_UPDATED', {
            clubId: resolvedClubUuidRef.current || clubId || '',
            agentId,
          });
          masterBus.emit('ADMIN_ACTION', {
            action: newRole === 'super_agent' ? 'agent_promoted' : 'agent_demoted',
            target: agentId,
            details: { newRole },
            userId: user?.id,
          });
        } else {
          toast.error('Failed to update agent role');
        }
      } catch (err: unknown) {
        if (!scopeIsCurrent(requestScope)) return;
        if (isAuthzError(err)) {
          reportError(err, 'AgentManagementPage.role_authority_revoked', { clubId, agentId });
          revokeAgentManagementAccess();
          return;
        }
        toast.error(err instanceof Error ? err.message : 'Failed to update agent role');
      }
    }
  };

  /* THIS USED TO BE A SUCCESS TOAST AND NOTHING ELSE. The dialog collected
     the player id and dropped it; no operator who pressed this button had
     ever banned anybody.

     fn_ca_ban_club_player writes the blacklists row - which is not a label:
     atomic_table_buyin, atomic_table_rebuy and atomic_tournament_register all
     read that table, so the exclusion stops them buying in, rebuying and
     registering - and files the player_banned audit event. It deliberately
     does NOT delete the club_members row, because that row carries the
     player's chips, and it does not close a seat (CLAUDE.md 11.5). Both of
     those are reported back so the operator can act on them here. */
  const executeBan = async () => {
    const playerId = banTarget;
    if (!playerId || !clubId || banBusy) return;
    const requestScope = captureScope();
    const reason = banReason.trim();
    if (reason.length < 3) {
      toast.error('Say Why. The Reason Is Written To The Exclusion Record.');
      return;
    }
    setBanBusy(true);
    try {
      const resolved = await resolveClubUUID(clubId);
      const expiresAt = banDays
        ? new Date(Date.now() + Number(banDays) * 86_400_000).toISOString()
        : null;
      const { data, error } = await supabase.rpc('fn_ca_ban_club_player', {
        p_club_id: resolved,
        p_user_id: playerId,
        p_reason: reason,
        p_expires_at: expiresAt,
      });
      if (error) throw error;
      if (!scopeIsCurrent(requestScope)) return;
      const outcome = (data || {}) as {
        ok?: boolean;
        reason?: string;
        was_already_excluded?: boolean;
        chips_held?: number;
        credit_used?: number;
        live_seats?: number;
      };
      if (!outcome.ok) {
        toast.error(BAN_REFUSALS[outcome.reason || ''] || 'That Player Could Not Be Excluded.');
        return;
      }
      setBanTarget(null);
      setBanReason('');
      setBanDays('');
      toast.success(
        outcome.was_already_excluded
          ? 'That Player Was Already Excluded. The Exclusion Is Renewed.'
          : banDays
            ? `Player Excluded From This Club For ${banDays} Days.`
            : 'Player Excluded From This Club.'
      );
      if (outcome.live_seats) {
        const tableIds = await liveSeatTableIds(resolved, playerId);
        if (!scopeIsCurrent(requestScope)) return;
        const removal = await adminRemovePlayerFromClubTables(
          tableIds,
          playerId,
          'Excluded from the club by an administrator'
        );
        if (!scopeIsCurrent(requestScope)) return;
        toast.info(
          `Removed From ${fmt(removal.removed)} Tables; ${fmt(removal.pending)} Pending; ${fmt(removal.failed)} Failed. ${removal.firstError || ''}`.trim()
        );
      }
      if (Number(outcome.chips_held) > 0 || Number(outcome.credit_used) > 0) {
        toast.warning(
          `They Still Hold ${fmtChips(Number(outcome.chips_held) || 0)} Chips` +
            (Number(outcome.credit_used) > 0
              ? ` And Owe ${fmtChips(Number(outcome.credit_used))} On Credit`
              : '') +
            '. Settle That Before Removing Their Membership.'
        );
      }
      masterBus.emit('ADMIN_ACTION', {
        action: 'player_banned',
        target: playerId,
        userId: user?.id,
      });
    } catch (err: unknown) {
      if (!scopeIsCurrent(requestScope)) return;
      if (isAuthzError(err)) {
        reportError(err, 'AgentManagementPage.ban_authority_revoked', { clubId, playerId });
        revokeAgentManagementAccess();
        return;
      }
      toast.error(err instanceof Error ? err.message : 'That Player Could Not Be Excluded.');
    } finally {
      setBanBusy(false);
    }
  };

  // Create new agent (real Supabase call)
  const handleCreateAgent = async () => {
    if (!clubId || !newAgentForm.userId || creatingRef.current || isCreating) return;
    const requestScope = captureScope();

    // Every agent is prepaid; there is no credit line to assign (Dan, October 2026).
    if (newAgentForm.commissionRate <= 0 || newAgentForm.commissionRate > 70) {
      toast.error('Agent Rakeback Rate must be between 1% and 70%');
      return;
    }

    creatingRef.current = true;
    setIsCreating(true);
    try {
      const newAgent = await AgentService.createAgent({
        userId: newAgentForm.userId,
        clubId,
        role: newAgentForm.role,
        parentAgentId: newAgentForm.parentAgentId || undefined,
        // The player rakeback is the new agent's own choice (Dan, 2026-10-15).
        commissionRate: newAgentForm.commissionRate / 100, // Convert to decimal
      });

      if (!scopeIsCurrent(requestScope)) return;
      setAgents((prev) => [newAgent, ...prev]);
      setShowAddModal(false);
      masterBus.emit('AGENT_UPDATED', {
        clubId: resolvedClubUuidRef.current || clubId || '',
        agentId: newAgent.id,
      });
      setNewAgentForm({ ...EMPTY_AGENT_FORM });
    } catch (err: unknown) {
      if (!scopeIsCurrent(requestScope)) return;
      if (isAuthzError(err)) {
        reportError(err, 'AgentManagementPage.create_authority_revoked', { clubId });
        revokeAgentManagementAccess();
        return;
      }
      toast.error(
        `Failed to create agent: ${err instanceof Error ? err.message : 'Unknown Error'}`
      );
    } finally {
      creatingRef.current = false;
      if (scopeIsCurrent(requestScope)) setIsCreating(false);
    }
  };

  // Reset form when modal closes (blocked while a create request is in flight)
  const handleCloseModal = useCallback(() => {
    if (creatingRef.current || isCreating) return;
    setShowAddModal(false);
    setNewAgentForm({ ...EMPTY_AGENT_FORM });
  }, [isCreating]);

  useEffect(() => {
    if (!showAddModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (creatingRef.current || isCreating) return;
        e.preventDefault();
        handleCloseModal();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [showAddModal, isCreating, handleCloseModal]);

  const refreshAgentsForCurrentScope = async (
    source: 'retry' | 'transfer-complete' | 'player-added',
    showLoading = false
  ) => {
    if (!clubId) return;
    const requestScope = captureScope();
    const ticket = claimAgentsLoad();
    if (showLoading) {
      setIsLoading(true);
      setError(null);
    }
    try {
      const data = await AgentService.getAgents(clubId);
      if (!scopeIsCurrent(requestScope) || !agentsLoadIsCurrent(ticket)) return;
      setAgents(data);
      setRosterStale(false);
    } catch (err: unknown) {
      if (!scopeIsCurrent(requestScope) || !agentsLoadIsCurrent(ticket)) return;
      reportError(err, `AgentManagementPage.${source}`);
      if (isAuthzError(err)) {
        revokeAgentManagementAccess();
        return;
      }
      if (showLoading) setError(safeErrorMessage(err, 'Failed to reload agents'));
    } finally {
      if (showLoading && scopeIsCurrent(requestScope) && agentsLoadIsCurrent(ticket)) {
        setIsLoading(false);
      }
    }
  };

  // No club selected
  if (!clubId) {
    return (
      <StandardContentLayout className={`arena-workspace ${styles.page}`}>
        <ArenaState
          tone="empty"
          title="Choose A Club To Manage Agents"
          message="Agent Roles, Commissions, And Players Belong To One Club. Open This Tool From That Club's Operations Menu."
          actions={
            <button type="button" onClick={() => navigate('/')}>
              Return To Arena
            </button>
          }
        />
      </StandardContentLayout>
    );
  }

  const header = (
    <ArenaWorkspaceHeader
      area="operations"
      title="Agent Management"
      context={clubContext(clubId)}
      summary="Manage Agents, Commissions, And Payouts."
      steps={[
        {
          title: 'Agent Views',
          body: 'Agents, Players, Hierarchy, Commissions And Payouts Each Have Their Own View. Swipe Or Tap To Switch.',
          target: '[aria-label="Agent Views"]',
        },
        {
          title: 'Add Agent',
          body: 'Promote A Club Member To Agent And Set Their Commission. Export Downloads The Roster.',
        },
      ]}
    />
  );

  // Loading state
  if (isLoading) {
    return (
      <StandardContentLayout className={`arena-workspace ${styles.page}`}>
        {header}
        <ArenaState tone="loading" title="Loading" message="Reading The Agent Network" />
      </StandardContentLayout>
    );
  }

  // Error state
  if (error) {
    return (
      <StandardContentLayout className={`arena-workspace ${styles.page}`}>
        {header}
        <ArenaState
          tone="error"
          title="Agent Management"
          message={error}
          actions={
            <button
              type="button"
              onClick={() => {
                void refreshAgentsForCurrentScope('retry', true);
              }}
            >
              Retry
            </button>
          }
        />
      </StandardContentLayout>
    );
  }

  return (
    <StandardContentLayout className={`arena-workspace ${styles.page}`}>
      {/* #SmarterDesign (Dan 2026-11-27): the arena mast carries the title, the
          club and the chrome "?" help; the roster's own figures sit under it
          as chrome meters. */}
      {header}
      <PageBar
        title="Agent Management"
        titleAs={false}
        showHelp={false}
        metrics={[
          {
            label: 'Active Agents',
            value: `${compactChips(activeAgents)}/${compactChips(totalAgents)}`,
            tone: activeAgents > 0 ? 'live' : 'default',
          },
          { label: 'Total Players', value: compactChips(totalPlayers) },
          { label: 'Weekly Rake', value: formatMoney(weeklyRake), tone: 'live' },
          { label: 'Funding', value: 'Prepaid' },
        ]}
      >
        {rosterStale && (
          <p className="arena-ops-live" role="status">
            Could Not Refresh. Showing The Last Verified Roster.
          </p>
        )}
      </PageBar>
      <section className="arena-case arena-ops-case" aria-label="Agent Management">
        <h2 className="arena-section-title">
          Agent Network<small>{compactChips(totalAgents)} Agents</small>
        </h2>
        {/* AgentService.getAgents reads at most QUERY_LIMITS.MODERATE rows. A
            club at the cap sees exactly the cap, which used to look like the
            whole roster. */}
        {agents.length >= QUERY_LIMITS.MODERATE && (
          <p className="arena-ops-copy" role="status">
            Showing The First {fmt(QUERY_LIMITS.MODERATE)} Agents. The Club Has More; The Summary
            Counts Only These.
          </p>
        )}

        {/* Add Agent is the primary key; Export is always present and simply
            disabled with an empty roster. */}
        <div className="arena-switch arena-ops-keys arena-ops-primary">
          <button type="button" onClick={() => setShowAddModal(true)}>
            Add Agent
          </button>
          <button type="button" disabled={agents.length === 0} onClick={handleExportAgents}>
            Export
          </button>
        </div>

        {/* The five views are one chrome switch; the open view lights blue. */}
        <nav className="arena-switch arena-ops-keys" role="tablist" aria-label="Agent Views">
          {(['agents', 'players', 'hierarchy', 'commissions', 'payouts'] as TabType[]).map(
            (tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={activeTab === tab}
                onClick={() => setActiveTab(tab)}
              >
                {tab === 'agents' && 'Agents'}
                {tab === 'players' && 'Players'}
                {tab === 'hierarchy' && 'Hierarchy'}
                {tab === 'commissions' && 'Commissions'}
                {tab === 'payouts' && 'Payouts'}
              </button>
            )
          )}
        </nav>
      </section>

      {/* Tab Content - Swipeable */}
      <div className={styles.content} {...swipeHandlers}>
        {/* ═══════════════════════════════════════════════════════════════════════════════ */}
        {/* AGENTS TAB */}
        {/* ═══════════════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'agents' && (
          <section className="arena-case arena-ops-case" aria-label="Agents">
            <h2 className="arena-section-title">
              Agents<small>{agents.length === 0 ? 'Empty' : compactChips(agents.length)}</small>
            </h2>
            {agents.length === 0 ? (
              <ArenaState
                tone="empty"
                title="No Agents Yet"
                message="Promote A Member To Start The Agent Network For This Club."
              />
            ) : (
              <ol className="arena-ops-rows arena-ops-rows--single">
                {agents.map((agent) => (
                  /* THE STAGGER STILL PLAYS. Same `visibleAgents` set, same
                     step, same eight-pixel lift - it runs on the global
                     `animationsFadeInUp` keyframe now instead of a module
                     copy of it. */
                  <li
                    key={agent.id}
                    className={`arena-ledger-row ${styles.row}`}
                    style={
                      visibleAgents.has(agent.id)
                        ? {
                            opacity: 0,
                            transform: 'translateY(8px)',
                            animation: 'animationsFadeInUp 0.4s ease-out forwards',
                          }
                        : { opacity: 0, transform: 'translateY(8px)' }
                    }
                  >
                    <span className={styles.rowName}>{agent.displayName || 'Unknown Agent'}</span>
                    {/* Lit words, never capsules. */}
                    <span className={styles.rowFlags}>
                      <span className={styles.flag}>
                        {agent.role === 'super_agent'
                          ? 'Super Agent'
                          : agent.role === 'agent'
                            ? 'Agent'
                            : 'Sub-Agent'}
                      </span>
                      <span
                        className={styles.flag}
                        data-tone={agent.status === 'active' ? 'live' : 'danger'}
                      >
                        {agent.status}
                      </span>
                      {agent.parentAgentName && (
                        <span className={styles.flag} data-tone="muted">
                          Under: {agent.parentAgentName}
                        </span>
                      )}
                    </span>

                    <dl className="arena-ops-readings">
                      <div className="arena-meter">
                        <dt>Commission</dt>
                        <dd>{formatPercent(agent.commissionRate)}</dd>
                      </div>
                      <div className="arena-meter">
                        <dt>Rakeback</dt>
                        <dd>{formatPercent(agent.playerRakebackRate)}</dd>
                      </div>
                      <div className="arena-meter">
                        <dt>Players</dt>
                        <dd>
                          {fmt(agent.activePlayerCount)}/{fmt(agent.totalPlayers)}
                        </dd>
                      </div>
                      <div className="arena-meter" data-tone="live">
                        <dt>Weekly Rake</dt>
                        <dd>{formatMoney(agent.weeklyRakeGenerated)}</dd>
                      </div>
                      {/* Three balances used to sit beside one glyph and two
                          empty spans, so two of the three had no name. */}
                      <div className="arena-meter" data-tone="attention">
                        <dt className={styles.walletLabel}>Agent</dt>
                        <dd>{formatMoney(agent.businessBalance)}</dd>
                      </div>
                      <div className="arena-meter" data-tone="attention">
                        <dt className={styles.walletLabel}>Player</dt>
                        <dd>{formatMoney(agent.playerBalance)}</dd>
                      </div>
                      <div className="arena-meter" data-tone="attention">
                        <dt className={styles.walletLabel}>Promo</dt>
                        <dd>{formatMoney(agent.promoBalance)}</dd>
                      </div>
                    </dl>

                    <div className="arena-switch arena-ops-keys">
                      {agent.status === 'active' ? (
                        <>
                          <button type="button" onClick={() => handleSuspendAgent(agent.id)}>
                            Suspend
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setTransferAgentId(agent.userId);
                              setShowTransferModal(true);
                            }}
                          >
                            Transfer
                          </button>
                          {agent.role === 'agent' && (
                            <button
                              type="button"
                              onClick={() => handlePromoteAgent(agent.id, agent.role)}
                            >
                              Promote
                            </button>
                          )}
                          {agent.role === 'super_agent' && (
                            <button
                              type="button"
                              onClick={() => handlePromoteAgent(agent.id, agent.role)}
                            >
                              Demote
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setPlayerInviteAgentUserId(agent.userId);
                              setShowPlayerInviteModal(true);
                            }}
                          >
                            Add Player
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCommissionAgentId(agent.userId);
                              setCommissionAgentName(agent.displayName || 'Agent');
                              setShowCommissionModal(true);
                            }}
                          >
                            History
                          </button>
                        </>
                      ) : (
                        <button type="button" onClick={() => handleReinstateAgent(agent.id)}>
                          Reinstate
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>
        )}

        {/* ═══════════════════════════════════════════════════════════════════════════════ */}
        {/* PLAYERS TAB - Search and Manage Players */}
        {/* ═══════════════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'players' && (
          <div className={styles.playersSection}>
            <PlayerSearch
              /* Scopes the search to THIS club. The prop was declared on
                 PlayerSearch all along and never passed, so a staff member on
                 one club's Players tab searched every profile on the platform,
                 email included. */
              clubId={clubId}
              onPlayerSelect={(player) => {
                toast.info(`Selected: ${player.username}`);
              }}
              onBanPlayer={(playerId) => {
                setBanReason('');
                setBanDays('');
                setBanTarget(playerId);
              }}
              onViewProfile={(playerId) => {
                navigate(`/profile/${playerId}`);
              }}
            />

            {/* Sends this agent can still take back. The window, the amount
                already claimed back and the seconds left are all the
                database's, from fn_agent_wallet_reversible. */}
            {recentDistributions.length > 0 && (
              <section
                className="arena-case arena-ops-case"
                aria-label="Sends You Can Still Take Back"
              >
                <p className="arena-ops-eyebrow">Agent Wallet</p>
                <h2 className="arena-section-title">
                  Sends You Can Still Take Back
                  <small>{compactChips(recentDistributions.length)}</small>
                </h2>
                <ul className="arena-ops-rows arena-ops-rows--single">
                  {recentDistributions.map((tx) => {
                    const mins = Math.floor(tx.seconds_left / 60);
                    const secs = tx.seconds_left % 60;
                    const partial = Number(tx.claimed_back) > 0;
                    return (
                      <li key={tx.transaction_id} className={`arena-ledger-row ${styles.row}`}>
                        <span className={styles.rowName}>
                          {fmtChips(tx.remaining)} Chips To {tx.to_name}
                        </span>
                        <span className={styles.rowMeta}>
                          {partial
                            ? `${fmtChips(tx.claimed_back)} Of ${fmtChips(tx.amount)} Already Taken Back - `
                            : ''}
                          {/* Gold while the window is open, red inside the last
                            ten seconds. */}
                          <span
                            className={styles.countdown}
                            data-tone={tx.seconds_left <= 10 ? 'danger' : 'attention'}
                          >
                            {mins}:{String(secs).padStart(2, '0')} Left
                          </span>
                        </span>
                        <div className="arena-switch arena-ops-keys">
                          <button
                            type="button"
                            onClick={async () => {
                              if (clawbackBusy.current) return;
                              if (
                                !(await confirmDialog({
                                  title: 'Take This Send Back',
                                  message: `Take back ${fmtChips(tx.remaining)} chips from ${tx.to_name}? This returns them to your agent wallet.`,
                                  confirmText: 'Take It Back',
                                  variant: 'danger',
                                }))
                              )
                                return;
                              if (clawbackBusy.current) return;
                              clawbackBusy.current = true;
                              setClawbackProcessing(tx.transaction_id);
                              try {
                                const operationId =
                                  clawbackOperationIds.current.get(tx.transaction_id) ||
                                  crypto.randomUUID();
                                clawbackOperationIds.current.set(tx.transaction_id, operationId);
                                const result = await AgentService.claimBackDistribution(
                                  clubId!,
                                  tx.transaction_id,
                                  tx.remaining,
                                  'Taken back from the agent network console',
                                  operationId
                                );
                                if (result.success) {
                                  clawbackOperationIds.current.delete(tx.transaction_id);
                                  toast.success(
                                    `Took Back ${fmtChips(result.claimedBack || tx.remaining)} Chips.`
                                  );
                                  loadRecentDistributions();
                                } else {
                                  toast.error(result.error || 'That Claim Back Was Refused.');
                                }
                              } catch (err: unknown) {
                                if (isAuthzError(err)) {
                                  reportError(
                                    err,
                                    'AgentManagementPage.clawback_authority_revoked',
                                    {
                                      clubId,
                                      transactionId: tx.transaction_id,
                                    }
                                  );
                                  revokeAgentManagementAccess();
                                  return;
                                }
                                toast.error(
                                  err instanceof Error
                                    ? err.message
                                    : 'That Claim Back Was Refused.'
                                );
                              } finally {
                                clawbackBusy.current = false;
                                setClawbackProcessing(null);
                              }
                            }}
                            disabled={clawbackProcessing === tx.transaction_id}
                          >
                            {clawbackProcessing === tx.transaction_id ? 'Working' : 'Take Back'}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════════════════ */}
        {/* DISTRIBUTION HISTORY + AGENT ANALYTICS (Phase 4 - New Features) */}
        {/* ═══════════════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'players' && user && clubId && (
          <>
            <DistributionHistory userId={user.id} clubId={clubId} />
            <AgentAnalyticsDashboard userId={user.id} clubId={clubId} />
          </>
        )}

        {/* ═══════════════════════════════════════════════════════════════════════════════ */}
        {/* HIERARCHY TAB - Visual Tree View */}
        {/* ═══════════════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'hierarchy' && clubId && (
          <div className={styles.assignment}>
            <AgentAssignmentPanel clubId={clubId} />
          </div>
        )}

        {activeTab === 'hierarchy' && clubId && (
          <AgentTree
            clubId={clubId}
            onAgentClick={(agent) => {
              setCommissionAgentId(agent.id);
              setCommissionAgentName(agent.displayName || 'Agent');
              setShowCommissionModal(true);
            }}
            onTransferClick={(agent) => {
              /* agent.userId, NOT agent.id. ChipTransferModal matches its
                 recipient against club_members joined to users, so the agents
                 primary key that used to be sent here selected nobody: a
                 transfer started from the hierarchy tree opened on a blank
                 recipient, while the identical button on the Agents tab, which
                 has always sent userId, worked. */
              setTransferAgentId(agent.userId);
              setShowTransferModal(true);
            }}
          />
        )}

        {/* ═══════════════════════════════════════════════════════════════════════════════ */}
        {/* COMMISSIONS TAB */}
        {/* ═══════════════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'commissions' && (
          <div className={styles.commissionsSection}>
            <AgentCommissionDashboard clubId={clubId} />
          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════════════════ */}
        {/* PAYOUTS TAB */}
        {/* ═══════════════════════════════════════════════════════════════════════════════ */}
        {activeTab === 'payouts' && (
          <div className={styles.payoutsSection}>
            {/* Player Cashout Requests (wired to CashoutService) */}
            <AgentCashoutPanel clubId={clubId} arena />

            {/*
              THE SCHEDULE THIS BLOCK USED TO PRINT WAS THREE LINES OF STATIC
              JSX - Sunday 11:59 PM PST, Monday 4:00 AM, a 48-hour grace period
              - sitting next to a payouts table as though it described this
              club's settlement run. It described nothing; no settlement_periods
              row was read anywhere on the page. This club has no settlement
              period at all, which is worth an operator knowing, so the block
              now says what is actually true and links to the settlement page
              rather than reciting a timetable nobody maintains.
            */}

            {/* SIX COLUMNS OF COMMISSION ON A 393px PHONE, GONE. One row per
                agent with its fields stacked; every figure is the ledger's,
                unchanged. */}
            <section
              className="arena-case arena-ops-case"
              aria-label="What This Club Owes Its Agents"
            >
              <p className="arena-ops-eyebrow">Commission Ledger</p>
              <h2 className="arena-section-title">
                What This Club Owes Its Agents
                {payables && <small>{fmtChips(payables.total_owed)}</small>}
              </h2>
              {payablesError ? (
                <ArenaState tone="error" title="Commission Ledger" message={payablesError} />
              ) : !payables ? (
                <ArenaState tone="loading" title="Reading The Commission Ledger" />
              ) : (
                <>
                  <p className="arena-ops-copy">
                    Unsettled Commission Across {fmt(payables.agents)}{' '}
                    {payables.agents === 1 ? 'Agent' : 'Agents'}, From {fmt(payables.total_rows)}{' '}
                    Earned {payables.total_rows === 1 ? 'Row' : 'Rows'}
                  </p>
                  <ol className="arena-ops-rows arena-ops-rows--single">
                    {payables.rows.map((row) => (
                      <li key={row.agent_id} className={`arena-ledger-row ${styles.row}`}>
                        <span className={styles.rowName}>{row.name}</span>
                        <span className={styles.rowFlags}>
                          <span className={styles.flag}>
                            {AGENT_ROLE_LABELS[row.role] || row.role}
                          </span>
                        </span>
                        <dl className="arena-ops-readings">
                          <div className="arena-meter" data-tone="attention">
                            <dt>Owed</dt>
                            <dd>{fmtChips(row.owed)}</dd>
                          </div>
                          <div className="arena-meter">
                            <dt>Earned Rows</dt>
                            <dd>{fmt(row.rows_behind)}</dd>
                          </div>
                          <div className="arena-meter">
                            <dt>Oldest Unsettled</dt>
                            <dd>
                              {row.oldest_unsettled
                                ? timeAgo(row.oldest_unsettled)
                                : 'Nothing Owed'}
                            </dd>
                          </div>
                          <div className="arena-meter">
                            <dt>Funding</dt>
                            <dd>
                              {row.is_prepaid
                                ? 'Prepaid'
                                : `${fmtChips(row.credit_limit)} Credit Line (Tracking Only)`}
                            </dd>
                          </div>
                        </dl>
                      </li>
                    ))}
                  </ol>
                  {payables.agents > payables.rows.length && (
                    <p className="arena-ops-copy">
                      Showing The {fmt(payables.rows.length)} Agents Who Are Owed The Most, Of{' '}
                      {fmt(payables.agents)}. The Total Above Counts Every One Of Them.
                    </p>
                  )}
                </>
              )}
            </section>
          </div>
        )}
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════════════ */}
      {/* CREATE AGENT MODAL */}
      {/* ═══════════════════════════════════════════════════════════════════════════════ */}
      {showAddModal && (
        <div className={styles.modalOverlay} onClick={handleCloseModal}>
          <div
            ref={createModalTrapRef}
            className={`arena-case arena-ops-case ${styles.modal}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-agent-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="create-agent-modal-title" className="arena-section-title">
              Create New Agent
              <span className="arena-switch">
                <button
                  type="button"
                  aria-label="Close"
                  onClick={handleCloseModal}
                  disabled={isCreating}
                >
                  ×
                </button>
              </span>
            </h2>

            <div className={styles.modalBody}>
              {/* Member Selection */}
              <div className={styles.formGroup}>
                <label>Select Member To Promote *</label>
                {isLoadingMembers ? (
                  <ArenaState tone="loading" title="Loading Members..." />
                ) : availableMembers.length === 0 ? (
                  <ArenaState
                    tone="empty"
                    title="No Eligible Members Found"
                    message="Members Must Be Active And Not Already Agents."
                  />
                ) : (
                  <select
                    value={newAgentForm.userId}
                    onChange={(e) => setNewAgentForm({ ...newAgentForm, userId: e.target.value })}
                    className="arena-ops-well"
                  >
                    <option value="">Choose A Member To Promote...</option>
                    {availableMembers.map((m) => (
                      <option key={m.id} value={m.userId}>
                        {m.displayName || 'Unknown'}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Role Selection */}
              <div className={styles.formGroup}>
                <label>Agent Role *</label>
                <div className="arena-switch arena-ops-keys">
                  <button
                    type="button"
                    aria-pressed={newAgentForm.role === 'super_agent'}
                    onClick={() =>
                      setNewAgentForm({ ...newAgentForm, role: 'super_agent', parentAgentId: '' })
                    }
                  >
                    <span className={styles.roleLabel}>Super Agent</span>
                    <span className={styles.roleDesc}>Can Have Agents Under Them</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={newAgentForm.role === 'agent'}
                    onClick={() => setNewAgentForm({ ...newAgentForm, role: 'agent' })}
                  >
                    <span className={styles.roleLabel}>Agent</span>
                    <span className={styles.roleDesc}>Standard Agent Role</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={newAgentForm.role === 'sub_agent'}
                    onClick={() => setNewAgentForm({ ...newAgentForm, role: 'sub_agent' })}
                  >
                    <span className={styles.roleLabel}>Sub-Agent</span>
                    <span className={styles.roleDesc}>Under Another Agent</span>
                  </button>
                </div>
              </div>

              {/* Parent Agent (for sub-agents) */}
              {(newAgentForm.role === 'agent' || newAgentForm.role === 'sub_agent') &&
                agents.filter(
                  (a) =>
                    a.role === 'super_agent' ||
                    (newAgentForm.role === 'sub_agent' && a.role === 'agent')
                ).length > 0 && (
                  <div className={styles.formGroup}>
                    <label>
                      Parent Agent {newAgentForm.role === 'sub_agent' ? '*' : '(Optional)'}
                    </label>
                    <select
                      value={newAgentForm.parentAgentId}
                      onChange={(e) =>
                        setNewAgentForm({ ...newAgentForm, parentAgentId: e.target.value })
                      }
                      className="arena-ops-well"
                    >
                      <option value="">Select Parent Agent...</option>
                      {agents
                        .filter(
                          (a) =>
                            a.role === 'super_agent' ||
                            (newAgentForm.role === 'sub_agent' && a.role === 'agent')
                        )
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.displayName || 'Unknown'}
                          </option>
                        ))}
                    </select>
                  </div>
                )}

              {/* Commission Rate */}
              <div className={styles.formGroup}>
                <label>
                  Agent Rakeback Rate * <span className={styles.formHint}>(Max 70%)</span>
                </label>
                <div className={styles.sliderGroup}>
                  <input
                    type="range"
                    min="0"
                    max="70"
                    value={newAgentForm.commissionRate}
                    onChange={(e) =>
                      setNewAgentForm({ ...newAgentForm, commissionRate: Number(e.target.value) })
                    }
                    className={styles.slider}
                  />
                  <span className={styles.sliderValue}>{newAgentForm.commissionRate}%</span>
                </div>
                <p className={styles.fieldDesc}>
                  Percentage Of Rake This Agent Receives From The Club
                </p>
              </div>

              <p className={styles.fieldDesc}>
                This Rate Covers The Agent Account And Every Sub Agent Under Them. The Agent Sets
                The Rakeback Their Players Receive From Their Agent Dashboard.
              </p>

              <p className={styles.fieldDesc}>
                Every Agent Is Prepaid. They Send Only Chips They Already Hold.
              </p>

              {/* Summary */}
              <div className={styles.formSummary}>
                <h3 className="arena-ops-eyebrow">Agent Summary</h3>
                <div className={styles.summaryGrid}>
                  <div>
                    Role: <strong>{titleCase(newAgentForm.role.replace(/_/g, ' '))}</strong>
                  </div>
                  <div>
                    Agent Rakeback: <strong>{newAgentForm.commissionRate}%</strong>
                  </div>
                  <div>
                    Funding: <strong>Prepaid</strong>
                  </div>
                </div>
              </div>
            </div>

            <div className="arena-switch arena-ops-keys arena-ops-primary">
              <button
                type="button"
                onClick={handleCreateAgent}
                disabled={isCreating || !newAgentForm.userId}
              >
                {isCreating ? 'Creating...' : 'Create Agent'}
              </button>
              <button type="button" onClick={handleCloseModal} disabled={isCreating}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Chip Transfer Modal */}
      <ChipTransferModal
        isOpen={showTransferModal}
        onClose={() => {
          setShowTransferModal(false);
          setTransferAgentId(null);
        }}
        clubId={clubId || ''}
        recipientId={transferAgentId || undefined}
        onTransferComplete={() => {
          void refreshAgentsForCurrentScope('transfer-complete');
        }}
      />

      {/* Commission History Modal */}
      <CommissionHistoryModal
        isOpen={showCommissionModal}
        onClose={() => {
          setShowCommissionModal(false);
          setCommissionAgentId(null);
          setCommissionAgentName('');
        }}
        agentId={commissionAgentId || ''}
        agentName={commissionAgentName}
        clubId={resolvedClubUuidRef.current || clubId || ''}
      />

      {/* Player Invite Modal */}
      <PlayerInviteModal
        isOpen={showPlayerInviteModal}
        onClose={() => {
          setShowPlayerInviteModal(false);
          setPlayerInviteAgentUserId(null);
        }}
        agentUserId={playerInviteAgentUserId || ''}
        clubId={clubId || ''}
        onPlayerAdded={() => {
          void refreshAgentsForCurrentScope('player-added');
        }}
      />

      {/* Exclusion dialog: reason and expiry go to the record. */}
      {banTarget && (
        <div
          className={styles.modalOverlay}
          onClick={() => !banBusy && setBanTarget(null)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !banBusy) setBanTarget(null);
          }}
        >
          <div
            className={`arena-case arena-ops-case ${styles.modal}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="ban-dialog-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="ban-dialog-title" className="arena-section-title">
              Exclude Player From This Club
            </h3>
            <p className="arena-ops-copy">
              They Will Not Be Able To Buy In, Rebuy Or Register Here. Their Chips Stay In Their
              Wallet And Their Seat Is Not Closed.
            </p>
            <label className={styles.banField}>
              <span>Reason</span>
              <textarea
                className="arena-ops-well"
                value={banReason}
                onChange={(e) => setBanReason(e.target.value)}
                rows={3}
                maxLength={500}
                placeholder="What Happened"
              />
            </label>
            <label className={styles.banField}>
              <span>Expires</span>
              <select
                className="arena-ops-well"
                value={banDays}
                onChange={(e) => setBanDays(e.target.value as typeof banDays)}
              >
                <option value="">Never</option>
                <option value="7">In 7 Days</option>
                <option value="30">In 30 Days</option>
                <option value="90">In 90 Days</option>
              </select>
            </label>
            <div className="arena-switch arena-ops-keys arena-ops-primary">
              <button
                type="button"
                onClick={() => void executeBan()}
                disabled={banBusy || banReason.trim().length < 3}
              >
                {banBusy ? 'Excluding...' : 'Exclude Player'}
              </button>
              <button type="button" onClick={() => setBanTarget(null)} disabled={banBusy}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Modal */}
      <ConfirmModal
        isOpen={!!confirmAction}
        title={confirmAction?.title || 'Confirm'}
        message={confirmAction?.message || ''}
        variant="danger"
        onConfirm={executeConfirmAction}
        onCancel={() => setConfirmAction(null)}
      />
    </StandardContentLayout>
  );
}
