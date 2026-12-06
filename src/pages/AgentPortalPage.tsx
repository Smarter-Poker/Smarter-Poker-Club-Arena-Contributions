/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  AGENT PORTAL PAGE — Agent Financial Command Center
 * ═══════════════════════════════════════════════════════════════════════════════
 *  Owns the routed agent wallet, commission ledger, invoice and transaction
 *  experience. Transfers use a scoped dialog and live updates arrive by bus.
 */

import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { useAuthUser } from '../hooks/useAuthUser';
import { useToast } from '../components/common/Toast';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { CreditService } from '../services/CreditService';
import { WalletService } from '../services/WalletService';
import { useIsMounted } from '../hooks/useIsMounted';
import TransactionLedgerView from '../components/common/TransactionLedgerView';
import AgentInvoicesPanel from '../components/agent/AgentInvoicesPanel';
import { reportError } from '../utils/errorReporter';
import { useUserStore } from '../stores/useUserStore';
import { resolveClubUUID } from '../utils/clubIdResolver';
import { SpadeConsole } from '../components/console/SpadeConsole';
import PageBar from '../components/help/PageBar';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { useClubStore } from '../stores/useClubStore';
import { compactChips, formatWalletChips } from '../utils/format';
import { exactChipFigure, parseTradeAmount, sumChips } from '../utils/cashierAmount';
import { safeErrorMessage } from '../utils/safeErrorMessage';
import { platformFrozenMessage } from '../utils/platformFrozen';
import { titleCase } from '../utils/titleCase';
import styles from './AgentPortalPage.module.css';
import '../components/ops/ArenaOps.css';
import './AgentPortalPage.css';

const SUMMARY = 'Wallets, Credit And Commission Control For The Selected Club.';

interface AgentWallet {
  agentBal: number;
  playerBal: number;
  promoBal: number;
  creditLimit: number;
  debt: number;
  isPrepaid: boolean;
}

interface CommissionDay {
  name: string;
  commissions: number;
}

const EMPTY_WALLET: AgentWallet = {
  agentBal: 0,
  playerBal: 0,
  promoBal: 0,
  creditLimit: 0,
  debt: 0,
  isPrepaid: false,
};

function finiteMoney(value: unknown, label: string): number {
  if (value === null || value === undefined || value === '')
    throw new Error(`${label} Could Not Be Verified`);
  const amount = Number(value);
  if (!Number.isFinite(amount)) throw new Error(`${label} Could Not Be Verified`);
  return amount;
}

function commissionRow(value: unknown): { amount: number; createdAt: Date } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Commission Entry Could Not Be Verified');
  }
  const row = value as Record<string, unknown>;
  const amount = finiteMoney(row.amount, 'Commission Amount');
  if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-7) {
    throw new Error('Commission Amount Could Not Be Verified');
  }
  if (typeof row.created_at !== 'string') {
    throw new Error('Commission Date Could Not Be Verified');
  }
  const createdAt = new Date(row.created_at);
  if (!Number.isFinite(createdAt.getTime())) {
    throw new Error('Commission Date Could Not Be Verified');
  }
  return { amount, createdAt };
}

export default function AgentPortalPage() {
  const navigate = useNavigate();
  const { user } = useAuthUser();
  const toast = useToast();
  const currentClubId = useUserStore((state) => state.currentClubId);
  const [walletError, setWalletError] = useState<string | null>(null);
  const renderScope = JSON.stringify([user?.id, currentClubId]);
  const walletScope = useRef(renderScope);
  walletScope.current = renderScope;
  const walletRequest = useRef(0);
  const commissionRequest = useRef(0);
  const transferRequest = useRef(0);
  const walletIdentity = useRef<{ scope: string; clubId: string } | null>(null);
  const [loadedWalletScope, setLoadedWalletScope] = useState<string | null>(null);

  const [wallet, setWallet] = useState<AgentWallet>(EMPTY_WALLET);
  const [commissionData, setCommissionData] = useState<CommissionDay[]>([]);
  const [commissionError, setCommissionError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [transferAmount, setTransferAmount] = useState('');
  const [isTransferring, setIsTransferring] = useState(false);
  const transferInFlight = useRef(false);
  const [visibleSections, setVisibleSections] = useState<Set<number>>(new Set());
  const [agentClubId, setAgentClubId] = useState<string | null>(null);
  const [agentPkId, setAgentPkId] = useState<string | null>(null); // agents.id PK (different from auth.uid)
  const isMounted = useIsMounted();
  const walletReady = loadedWalletScope === renderScope && !!agentClubId;
  // The mast names the club the wallet resolved to, from the membership
  // already held; with none held the line stays blank.
  const clubName = useClubStore(
    (state) => state.memberships.find((m) => m.club?.id === agentClubId)?.club?.name
  );
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusRef = useRef<Element | null>(null);

  useVisibilityRefresh(() => loadData());

  useEffect(() => {
    walletRequest.current += 1;
    commissionRequest.current += 1;
    transferRequest.current += 1;
    setTransferModalOpen(false);
    setTransferAmount('');
    setWallet(EMPTY_WALLET);
    setWalletError(null);
    setCommissionData([]);
    setCommissionError(null);
    setLoadedWalletScope(null);
    setAgentClubId(null);
    setAgentPkId(null);
    walletIdentity.current = null;
    loadData();
    // Stagger animations — clean up timers on unmount
    const timers = [0, 1, 2, 3, 4].map((i) =>
      setTimeout(() => {
        if (isMounted.current) setVisibleSections((prev) => new Set(prev).add(i));
      }, i * 80)
    );
    return () => timers.forEach(clearTimeout);
    // This effect intentionally restarts only when the signed-in wallet scope changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, currentClubId]);

  useEffect(() => {
    if (!transferModalOpen) return undefined;
    returnFocusRef.current = document.activeElement;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !transferInFlight.current) {
        setTransferModalOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const root = dialogRef.current;
      if (!root) return;
      const focusable = Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), [href]:not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((element) => element.offsetParent !== null || element === document.activeElement);
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !root.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !root.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.body.style.overflow = 'hidden';
    const timer = window.setTimeout(() => cancelRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = '';
      const back = returnFocusRef.current as HTMLElement | null;
      if (back && typeof back.focus === 'function' && document.contains(back)) back.focus();
    };
  }, [transferModalOpen]);

  // Bus listeners
  useEffect(() => {
    const unsub1 = masterBus.subscribeDebounced('BALANCE_UPDATED', () => loadWallet(), 1000);
    return () => {
      unsub1();
    };
    // The bus listener is rebound to the exact signed-in club scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, currentClubId]);

  // RT subscription: auto-refresh when agent wallet changes in Supabase
  useEffect(() => {
    if (!user?.id || !agentPkId) return;
    const channelKey = `agent-portal-${user.id}-${agentPkId}`;
    const channel = masterBus
      .getOrCreateChannel(channelKey)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'agents', filter: `user_id=eq.${user.id}` },
        () => {
          if (isMounted.current) loadWallet();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'agent_commissions',
          filter: `user_id=eq.${user.id}`,
        },
        () => {
          if (isMounted.current) loadCommissionHistory();
        }
      )
      .subscribe((status: string, err?: Error) => {
        if (status === 'CHANNEL_ERROR') {
          if (err) reportError(err?.message || err, 'AgentPortalPage._Realtime_channel_error');
        }
        if (status === 'TIMED_OUT') {
          console.warn('[AgentPortalPage] Realtime channel timed out');
        }
      });
    return () => {
      masterBus.removeRegisteredChannel(channelKey, channel);
    };
    // Realtime identity is the signed-in user, selected club, and resolved agent record.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, currentClubId, agentPkId]);

  const loadingRef = useRef<string | null>(null);

  const loadData = async () => {
    const scope = renderScope;
    if (!user?.id || !isMounted.current || scope !== walletScope.current) return;
    if (loadingRef.current === scope) return;
    loadingRef.current = scope;
    setLoading(true);
    try {
      // loadWallet FIRST — it resolves the agents.id PK needed by AgentInvoicesPanel
      await loadWallet();
      await loadCommissionHistory();
    } finally {
      if (loadingRef.current === scope) loadingRef.current = null;
      if (isMounted.current && walletScope.current === scope) setLoading(false);
    }
  };

  const loadWallet = async (): Promise<string | null> => {
    const scope = renderScope;
    if (!user?.id || !isMounted.current || scope !== walletScope.current) return null;
    const request = ++walletRequest.current;
    const isCurrent = () =>
      isMounted.current && scope === walletScope.current && request === walletRequest.current;
    setAgentClubId(null);
    setLoadedWalletScope(null);
    setWallet(EMPTY_WALLET);
    setWalletError(null);
    walletIdentity.current = null;
    try {
      if (!currentClubId) throw new Error('Choose A Club Before Using Your Wallet');
      const resolvedClub = await resolveClubUUID(currentClubId);
      if (!resolvedClub) throw new Error('Choose A Valid Club Before Using Your Wallet');
      const query = supabase
        .from('agents')
        .select('id, club_id, agent_wallet_balance, promo_wallet_balance, credit_limit')
        // user.id is auth.users.id, NOT agents.id (PK) — query by user_id
        .eq('user_id', user.id)
        .eq('club_id', resolvedClub);
      const { data, error } = await query.maybeSingle();

      if (error || !data) throw new Error('Open Your Club Before Using The Agent Wallet');
      const { data: member, error: memberError } = await supabase
        .from('club_members')
        .select('chip_balance')
        .eq('club_id', data.club_id)
        .eq('user_id', user.id)
        .maybeSingle();
      if (memberError || !member) throw memberError || new Error('Player Wallet Not Found');

      // Use the resolved agents.id PK — CreditService uses .eq('id', agentId) internally.
      // Debt is part of the reading. If it cannot be read, zero would be a
      // false all-clear, so the entire wallet remains unavailable.
      const calculatedDebt = await CreditService.calculateDebt(data.id);
      if (typeof calculatedDebt.isPrepaid !== 'boolean') {
        throw new Error('Credit Type Could Not Be Verified');
      }
      const nextWallet = {
        agentBal: finiteMoney(data.agent_wallet_balance, 'Business Wallet'),
        playerBal: finiteMoney(member.chip_balance, 'Play Wallet'),
        promoBal: finiteMoney(data.promo_wallet_balance, 'Promo Wallet'),
        creditLimit: finiteMoney(calculatedDebt.creditLimit, 'Credit Limit'),
        debt: finiteMoney(calculatedDebt.debtOwed, 'Debt'),
        isPrepaid: calculatedDebt.isPrepaid,
      };

      if (!isCurrent()) return null;
      setWalletError(null);
      walletIdentity.current = { scope, clubId: data.club_id };
      setLoadedWalletScope(scope);
      setAgentPkId(data.id); // Triggers RT subscription re-creation with correct filter
      if (data.club_id) setAgentClubId(data.club_id);
      setWallet(nextWallet);
      return data.id;
    } catch (err) {
      if (isCurrent()) {
        setWallet(EMPTY_WALLET);
        setWalletError(
          safeErrorMessage(err, 'The Agent Wallet Could Not Be Verified. Nothing Has Been Changed.')
        );
        setAgentClubId(null);
        setAgentPkId(null);
        setLoadedWalletScope(scope);
        walletIdentity.current = null;
        setCommissionData([]);
        setCommissionError(null);
      }
      reportError(err, 'AgentPortalPage.loadWallet_error');
      return null;
    }
  };

  const loadCommissionHistory = async () => {
    // SWEEP #3 (2026-07-23): repointed off the phantom commission_ledger table.
    // agent_commissions is keyed by auth user_id (not agents.id PK), so no PK
    // resolution is needed here; `amount` is the per-hand commission earned.
    const scope = renderScope;
    const identity = walletIdentity.current;
    if (
      !user?.id ||
      !isMounted.current ||
      scope !== walletScope.current ||
      identity?.scope !== scope
    )
      return;
    const request = ++commissionRequest.current;
    const isCurrent = () =>
      isMounted.current && scope === walletScope.current && request === commissionRequest.current;
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const windowEnd = new Date();
    const windowStart = new Date(windowEnd.getTime() - 7 * 86400000);
    try {
      const { data, error } = await supabase
        .from('agent_commissions')
        .select('amount, created_at')
        .eq('user_id', user.id)
        .eq('club_id', identity.clubId)
        .gte('created_at', windowStart.toISOString())
        .lte('created_at', windowEnd.toISOString())
        .order('created_at', { ascending: true })
        .limit(5000);
      if (!isCurrent()) return;
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error('Commission History Was Not Returned');

      if (data.length > 0) {
        const grouped: Record<string, number> = {};
        data.forEach((entry) => {
          const { amount, createdAt } = commissionRow(entry);
          if (createdAt < windowStart || createdAt > windowEnd) {
            throw new Error('Commission Date Was Outside The Requested Window');
          }
          const day = createdAt.toLocaleDateString('en-US', { weekday: 'short' });
          grouped[day] = (grouped[day] || 0) + amount;
        });
        setCommissionData(days.map((day) => ({ name: day, commissions: grouped[day] || 0 })));
      } else {
        setCommissionData(days.map((day) => ({ name: day, commissions: 0 })));
      }
      setCommissionError(null);
    } catch (err) {
      reportError(err, 'AgentPortalPage.Commission_history_error');
      if (isCurrent()) {
        setCommissionData([]);
        setCommissionError(
          safeErrorMessage(
            err,
            'Commission History Could Not Be Read. No Zero Total Is Being Shown.'
          )
        );
      }
    }
  };

  const handleTransfer = async () => {
    const scope = renderScope;
    const viewerId = user?.id;
    const clubId = agentClubId;
    if (transferInFlight.current) return;
    const parsed = parseTradeAmount(transferAmount);
    if (!parsed.ok) {
      if (isMounted.current) toast.error(parsed.error);
      return;
    }
    const amount = parsed.value;
    if (
      !viewerId ||
      !clubId ||
      !walletReady ||
      scope !== walletScope.current ||
      walletIdentity.current?.scope !== scope ||
      walletIdentity.current.clubId !== clubId
    ) {
      if (isMounted.current) toast.error('Enter a valid amount');
      return;
    }
    const request = ++transferRequest.current;
    const isCurrent = () =>
      isMounted.current &&
      request === transferRequest.current &&
      scope === walletScope.current &&
      viewerId === user?.id &&
      walletIdentity.current?.scope === scope &&
      walletIdentity.current.clubId === clubId;
    // A committed request may already have reduced this display. The RPC must
    // decide insufficiency after replay lookup, so the same intent can recover.
    transferInFlight.current = true;
    setIsTransferring(true);
    try {
      const success = await WalletService.agentSelfTransfer(clubId, amount);
      if (!isCurrent()) return;
      if (success) {
        if (isMounted.current)
          toast.success(`Transferred ${exactChipFigure(amount)} Chips To Play Wallet`);
        setTransferModalOpen(false);
        setTransferAmount('');
        await loadWallet();
        masterBus.emit('BALANCE_UPDATED', { source: 'agent_transfer', userId: viewerId });
      } else {
        if (isMounted.current) toast.error('Transfer failed');
      }
    } catch (err) {
      reportError(err, 'AgentPortalPage.transfer_failed');
      if (isCurrent())
        toast.error(
          // Maintenance break refusal is definitive (2026-10-16).
          platformFrozenMessage(err) ?? 'Transfer Failed: ' + safeErrorMessage(err, 'Try Again')
        );
    } finally {
      transferInFlight.current = false;
      if (isMounted.current) setIsTransferring(false);
    }
  };

  /* #SmarterDesign (batch A2, 2026-11-28). The page wears the arena
     workspace: Back a chrome key above the finance mast, the scope on the
     live line, each section a thin chrome case under its title. Every word,
     figure, handler and guard is the one the painted consoles printed. The
     transfer dialog is a popup and keeps its painted console. */
  const back = (
    <div className="arena-switch arena-ops-keys agent-portal__back">
      <button type="button" onClick={() => navigate(-1)}>
        Back
      </button>
    </div>
  );
  // Dan, 2026-10-17: "PAGES DON'T NEED TITLES LIKE THIS". What this page is
  // lives behind the chrome "?"; the live line keeps the wallet scope.
  const mast = (
    <ArenaWorkspaceHeader
      area="finance"
      title="Agent Command Center"
      context={clubName || undefined}
      summary={SUMMARY}
    />
  );

  if (loading) {
    return (
      <main className="agent-portal arena-workspace" aria-busy="true">
        {back}
        {mast}
        <PageBar
          title="Agent Command Center"
          titleAs={false}
          showHelp={false}
          status="Reading"
          statusTone="attention"
        />
        <section className="arena-case arena-ops-case agent-portal__case">
          <h2 className="arena-section-title">Agent Wallets</h2>
          <p className="agent-portal__state" role="status">
            Reading The Selected Club Wallets And Commissions
          </p>
          <div className="arena-switch arena-ops-keys arena-ops-primary">
            <button type="button" disabled>
              Reading
            </button>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="agent-portal arena-workspace">
      {back}
      {mast}
      <PageBar
        title="Agent Command Center"
        titleAs={false}
        showHelp={false}
        status={walletError ? 'Unavailable' : walletReady ? 'Scoped' : 'Closed'}
        statusTone={walletError ? 'danger' : walletReady ? 'live' : 'attention'}
      />
      {walletError ? (
        <section className="arena-case arena-ops-case agent-portal__case">
          <h2 className="arena-section-title">Agent Wallets</h2>
          <p className="agent-portal__state agent-portal__state--error" role="alert">
            {titleCase(walletError)}
          </p>
          <div className="arena-switch arena-ops-keys arena-ops-primary">
            <button type="button" onClick={() => navigate('/clubs')}>
              Open Clubs
            </button>
          </div>
        </section>
      ) : (
        <>
          <section
            className="arena-case arena-ops-case agent-portal__case agent-portal__reveal"
            aria-label="Agent Wallets"
            data-visible={visibleSections.has(1)}
          >
            <h2 className="arena-section-title">Agent Wallets</h2>
            <dl className="agent-portal__meters">
              <div className="arena-meter">
                <dt>Business Wallet</dt>
                <dd className="agent-portal__meter-note">Commissions And Settlements</dd>
                <dd className="agent-portal__meter-value">{formatWalletChips(wallet.agentBal)}</dd>
              </div>
              <div className="arena-meter">
                <dt>Play Wallet</dt>
                <dd className="agent-portal__meter-note">Selected Club Balance</dd>
                <dd className="agent-portal__meter-value agent-portal__ink--live">
                  {formatWalletChips(wallet.playerBal)}
                </dd>
              </div>
              <div className="arena-meter">
                <dt>Promo Wallet</dt>
                <dd className="agent-portal__meter-note">Non-Cashable Giveaways</dd>
                <dd className="agent-portal__meter-value agent-portal__ink--pending">
                  {formatWalletChips(wallet.promoBal)}
                </dd>
              </div>
            </dl>
            <div className="arena-switch arena-ops-keys arena-ops-primary">
              <button
                type="button"
                onClick={() => setTransferModalOpen(true)}
                disabled={!walletReady || isTransferring}
              >
                Transfer To Play
              </button>
            </div>
          </section>

          <section
            className="arena-case arena-ops-case agent-portal__case agent-portal__reveal"
            aria-label="Credit Line"
            data-visible={visibleSections.has(2)}
          >
            <h2 className="arena-section-title">Credit Line</h2>
            <div className="agent-portal__row arena-ledger-row">
              <span>Tracking Amount</span>
              <b>{wallet.isPrepaid ? 'Prepaid' : formatWalletChips(wallet.creditLimit)}</b>
            </div>
            <div className="agent-portal__row arena-ledger-row">
              <span>Wallet Shortfall</span>
              <b className="agent-portal__ink--error">
                {formatWalletChips(wallet.isPrepaid ? 0 : wallet.debt)}
              </b>
            </div>
            {!wallet.isPrepaid && wallet.debt > 0 && (
              <div className="agent-portal__row agent-portal__debt arena-ledger-row" role="status">
                <span>
                  <strong className="agent-portal__ink--error">Top-Up Before Rakeback</strong>
                  <small>
                    {formatWalletChips(wallet.debt)} Chips Needed To Restore The Agent Wallet.
                    Weekly Invoices Exclude Rakeback And Appear Below.
                  </small>
                </span>
              </div>
            )}
          </section>
        </>
      )}

      <section className="agent-portal__child" aria-label="Agent Invoices">
        <AgentInvoicesPanel agentId={agentPkId} />
      </section>

      <section className="arena-case arena-ops-case agent-portal__case">
        <h2 className="arena-section-title">Commission Ledger</h2>
        <p className="agent-portal__status">
          Seven Day Window
          <span
            className={commissionError ? 'agent-portal__ink--error' : 'agent-portal__ink--live'}
          >
            {commissionError ? 'Error' : 'Live'}
          </span>
        </p>
        {!walletReady ? (
          <p className="agent-portal__state" role="status">
            Commission History Is Unavailable Until The Wallet Scope Is Verified
          </p>
        ) : commissionError ? (
          <div className="agent-portal__state-block" role="alert">
            <p className="agent-portal__state agent-portal__state--error">
              {titleCase(commissionError)}
            </p>
            <div className="arena-switch arena-ops-keys arena-ops-primary">
              <button type="button" onClick={loadCommissionHistory}>
                Retry Commission Reading
              </button>
            </div>
          </div>
        ) : (
          <div
            className="agent-portal__rows agent-portal__reveal"
            data-visible={visibleSections.has(3)}
          >
            {commissionData.map((day) => (
              <div className="agent-portal__row arena-ledger-row" key={day.name}>
                <span>{day.name}</span>
                <b>{compactChips(day.commissions)} Chips</b>
              </div>
            ))}
            <div className="agent-portal__total">
              Total: {compactChips(sumChips(commissionData.map((day) => day.commissions)))} Chips
            </div>
          </div>
        )}
      </section>

      <section
        className="arena-case arena-ops-case agent-portal__case agent-portal__ledger"
        aria-label="My Transactions"
      >
        <h2 className="arena-section-title">My Transactions</h2>
        <TransactionLedgerView
          userId={user?.id}
          clubId={agentClubId || undefined}
          limit={15}
          arena
        />
      </section>

      {transferModalOpen &&
        createPortal(
          <div
            className={styles.modalBackdrop}
            role="presentation"
            onClick={() => {
              if (!transferInFlight.current) setTransferModalOpen(false);
            }}
          >
            <div
              ref={dialogRef}
              className={styles.modalDialog}
              role="dialog"
              aria-modal="true"
              aria-labelledby="agent-transfer-title"
              aria-describedby="agent-transfer-description"
              aria-busy={isTransferring || undefined}
              onClick={(event) => event.stopPropagation()}
            >
              <SpadeConsole
                family="spade"
                crest="flat"
                as="div"
                onClose={isTransferring ? undefined : () => setTransferModalOpen(false)}
                eyebrow="Selected Club"
                title="Transfer To Play Wallet"
                titleId="agent-transfer-title"
                pill={isTransferring ? 'Working' : 'Ready'}
                pillInk={isTransferring ? 'gold' : 'blue'}
                plates={{
                  secondary: {
                    label: 'Cancel',
                    buttonRef: cancelRef,
                    onClick: () => setTransferModalOpen(false),
                    disabled: isTransferring,
                  },
                  primary: {
                    label: isTransferring ? 'Transferring' : 'Transfer',
                    onClick: handleTransfer,
                    disabled: isTransferring || !transferAmount || !walletReady,
                  },
                }}
              >
                <p id="agent-transfer-description" className="sc-copy sc-copy--center">
                  Available: {formatWalletChips(wallet.agentBal)} Chips
                </p>
                <label className={styles.amountLabel} htmlFor="agent-transfer-amount">
                  Amount
                </label>
                <input
                  id="agent-transfer-amount"
                  className={styles.amountInput}
                  type="text"
                  inputMode="decimal"
                  placeholder="Amount"
                  value={transferAmount}
                  onChange={(event) => setTransferAmount(event.target.value)}
                />
              </SpadeConsole>
            </div>
          </div>,
          document.body
        )}
    </main>
  );
}
