import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { usePlayerPreference } from '../hooks/usePlayerPreference';
import { useRecentRecipients } from '../hooks/useRecentRecipients';
import {
  cashierAmountInputValue,
  chipCents,
  formatCashierAmountInput,
} from '../utils/cashierAmount';
import {
  reserveCashierWalletOperation,
  clearCashierWalletOperation,
} from '../services/CashierWalletRecovery';
import CashierConservationReport from '../components/wallet/CashierConservationReport';
import CashierPendingOperations from '../components/wallet/CashierPendingOperations';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CASHIER PAGE — Universal Chip Transfer Hub (Facebook Dark)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 *  ALL chip movements happen through the Cashier via respective wallets.
 *
 *  Chip Flow: Union → Club Bank → Agent Wallet → Player Wallet → Games
 *
 *  Roles & Actions:
 *  - Union Owner: Mint in the Union Bank; member clubs cannot mint
 *  - Club Owner (standalone): Mint, Send to agents/players, History
 *  - Club Owner (in union): Send to agents/players, History (no mint)
 *  - Agent/Super Agent: Send to sub-agents/players, History
 *  - Sub Agent: Send to players, History
 *  - Player: Buy-in, Cash-out, History
 *
 *  Every single chip transaction is recorded with full audit trail.
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { isClubStaff, isAgentRole } from '../types/clubRoles';
import { holdsPlayerWallet } from '../components/wallet/walletRows';
import { readCashierMintScope } from '../services/cashierMintScope';
import { useNavigate, useSearchParams, useParams, useLocation } from 'react-router-dom';
import { withClubContext } from '../utils/clubScopedPath';
import { sanitizePostgrestFilterValue } from '../utils/postgrestFilter';
import { masterBus } from '../core/MasterBus';
import { useMasterBusChannel } from '../hooks/useMasterBusChannel';
import { useMasterBusSubscriptions } from '../hooks/useMasterBusSubscription';
import { useWalletStore } from '../stores/useWalletStore';
import { useAuthUser } from '../hooks/useAuthUser';
import { useBridgeRate } from '../hooks/useBridgeRate';
import { CashoutRefusedError, type CashoutRequest } from '../services/CashoutService';
import { CASHOUT_NOTE_LIMIT } from '../utils/cashoutNote';
import { validateCashoutAmount } from '../utils/cashoutAmount';
import { useCashoutScope, useCashoutScopeKey } from '../hooks/useCashoutScope';
import {
  runCashoutOperation,
  recoverCashoutOperation,
  confirmCashoutOperation,
  captureCashoutStart,
  assertCashoutStartCurrent,
  type CashoutStart,
} from '../services/CashoutOperation';
import {
  usePreparedCashoutOperations,
  isCashoutStartCurrent,
} from '../hooks/usePreparedCashoutOperations';
import { supabase } from '../lib/supabase';
import CashierClubSwitcher from '../components/club/CashierClubSwitcher';

import { useToast } from '../components/common/Toast';
import { resolveClubUUID } from '../utils/clubIdResolver';
import { SEND_DESTINATION_LABELS } from '../utils/cashierSendWallets';
import { useRecipientWalletBalances, walletOptionLabel } from '../hooks/useRecipientWalletBalances';
import {
  resolveTargetClub,
  readCachedQuickLinkClubs,
  fetchQuickLinkClubs,
  fetchClubChipBalances,
  clearClubChipBalanceCache,
} from '../utils/clubQuickLink';
import { checkSettlementLock } from '../utils/settlementLock';
import AgentPromoPanel from '../components/agent/AgentPromoPanel';
import CashoutRequestModal from '../components/wallet/CashoutRequestModal';
import { PromoPlayThroughProgress } from '../components/wallet/PromoPlayThroughProgress';
import DynamicWallet from '../components/wallet/DynamicWallet';
import WalletCashierModal from '../components/wallet/WalletCashierModal';
import {
  DEFAULT_CASHIER_WALLET,
  clubBankDestinationFor,
  clubBankRecipientWallets,
  type ClubBankRecipientWallet,
} from '../components/wallet/cashierModes';
import { canHoldAgentWallet } from '../components/wallet/walletRows';
import PlayerWalletModal from '../components/wallet/PlayerWalletModal';
import StandardContentLayout from '../components/layouts/StandardContentLayout';
import styles from './CashierPage.module.css';
import { useIsMounted } from '../hooks/useIsMounted';
import { retryFetch } from '../utils/retryFetch';
import { reportError } from '../utils/errorReporter';
import { formatPopupText } from '../utils/popupStyle';
import { CashierWorkspace } from '../components/wallet/CashierWorkspace';
import { ClubPageSection } from '../components/club/ClubPageSection';
import { compactChips, formatWalletChips } from '../utils/format';
import { enumToTitleCase, titleCase } from '../utils/titleCase';

type CashierAction = 'send' | 'distribute' | 'buyin' | 'cashout' | 'mint' | 'history';

interface Transaction {
  id: string;
  wallet_type: string;
  amount: number;
  type: string;
  category: string;
  description: string;
  created_at: string;
}

interface Recipient {
  id: string;
  searchText: string;
  username: string;
  role: string;
  balance: number;
  commissionRate?: number;
  isPrepaid?: boolean;
}

/** Hard ceiling mirrored from atomic_chip_transfer's own AMOUNT_EXCEEDS_LIMIT guard. */
export const MAX_CHIP_AMOUNT = 1_000_000_000_000;

/**
 * Validate a typed chip amount.
 *
 * TWO DECIMAL PLACES, because that is what a chip is here (2026-09-05, phase
 * 7). This used to refuse any fraction, and said why: "the per-club ledger
 * column (club_members.chip_balance) is an integer, so a fractional amount is
 * rounded on write while the sending side is debited the exact decimal". That
 * premise is false and was measured false - the column is `numeric(20,2)`, it
 * stores 12.34 exactly, and nothing rounds. Meanwhile the Trade cashier on the
 * same platform accepts 2dp and says "Chips Go To Two Decimal Places", so the
 * two cashiers disagreed about what a chip IS: an operator could send 0.50
 * from one screen and be refused it on the other.
 *
 * THE SHAPE IS CHECKED ON THE STRING, NOT THE FLOAT (launch audit
 * 2026-10-09, P-14 / P-20). This used to say the exponent rule "stays" while
 * `Number('1e9')` passed straight through: a billion chips from four
 * keystrokes was still accepted. Digits, an optional point and at most two
 * decimals are the only spelling of a chip amount; "1e9", "-5", "+5", ".5"
 * and "100abc" are all refused by the same rule. The ceiling still mirrors
 * the database's own AMOUNT_EXCEEDS_LIMIT guard.
 *
 * Two decimals are enforced on the spelling too. The arithmetic test
 * `Math.round(value * 100) !== value * 100` refused 9,175 of the first
 * 100,000 cent values ("1.10", "0.07", "0.55": binary floats, so 1.10 * 100 is
 * 110.00000000000001) with "Chips go to two decimal places" - amounts the
 * ledger column holds exactly. A regex on the typed text cannot be fooled by
 * float rounding.
 *
 * Thousands separators: "1,000" in its conventional grouping is read as one
 * thousand. Any other comma is refused with a message that names the comma,
 * because "Please enter a valid amount" blamed the sign.
 */
export function parseChipAmount(
  raw: string
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return { ok: false, error: 'Please enter an amount' };
  const grouped = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(trimmed);
  const spelled = grouped ? trimmed.replace(/,/g, '') : trimmed;
  if (spelled.includes(',')) {
    return { ok: false, error: 'Enter The Amount Without Commas' };
  }
  // numeric(20,2): more than two decimals cannot be stored exactly, and the
  // difference between what the operator typed and what the ledger keeps is
  // money created or destroyed.
  if (/^\d+\.\d{3,}$/.test(spelled)) {
    return { ok: false, error: 'Chips go to two decimal places' };
  }
  if (!/^\d+(\.\d{1,2})?$/.test(spelled)) {
    return { ok: false, error: 'Please enter a valid amount' };
  }
  const value = Number(spelled);
  if (!Number.isFinite(value) || value <= 0) {
    return { ok: false, error: 'Please enter a valid amount' };
  }
  if (value > MAX_CHIP_AMOUNT) {
    return { ok: false, error: 'Amount exceeds the maximum transfer limit' };
  }
  return { ok: true, value };
}

/** The Mint field takes whole chips, and "100.00" is not how a whole chip is typed. */
export const WHOLE_CHIPS = /^\d+$/;

/**
 * The Mint field's reader (regression review 2026-10-10, G-03). It accepts
 * exactly the spellings parseChipAmount accepts, conventional thousands
 * grouping included, and then requires whole chips: "1,000" is one thousand
 * here too, where the Mint branch used to test the raw text against
 * WHOLE_CHIPS and refuse it as "Mint Whole Chips Only", blaming the wrong
 * thing. "1.5" and "100.00" are still not whole chips.
 */
export function parseWholeChipAmount(
  raw: string
): { ok: true; value: number } | { ok: false; error: string } {
  const parsed = parseChipAmount(raw);
  if (!parsed.ok) return parsed;
  // parseChipAmount accepted the text, so any comma in it is conventional
  // grouping and stripping it leaves the digits that were typed.
  const spelled = (raw ?? '').trim().replace(/,/g, '');
  if (!WHOLE_CHIPS.test(spelled) || !Number.isInteger(parsed.value)) {
    return { ok: false, error: 'Mint Whole Chips Only' };
  }
  return parsed;
}

/**
 * crypto.randomUUID is not in every embedded webview, and fn_agent_wallet_send
 * takes `p_op_id uuid` - so the fallback must still BE a uuid or the one call
 * that moves the chips fails with a 22P02 on exactly the browsers that lack it.
 * Same shim as WalletCashierModal and CashierTradePage.
 */
function newOpId(): string {
  try {
    const c = globalThis.crypto as Crypto | undefined;
    if (c?.randomUUID) return c.randomUUID();
  } catch {
    /* fall through to the shim */
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** Non-wallet amounts retain the console reading; balances use formatWalletChips. */
const chipFigure = compactChips;

const CATEGORY_LABELS: Record<string, string> = {
  buyin: 'Buy-In',
  cashout: 'Cash-Out',
  rake: 'Rake',
  prize: 'Prize',
  rebuy: 'Rebuy',
  addon: 'Add-On',
  mint: 'Mint',
  settlement: 'Settlement',
  commission: 'Commission',
  // 'TIP' intentionally absent: dealer tipping was removed on 2026-08-20
  // and no row has ever carried this category. Both readers fall back to the
  // raw category string, so a legacy row would still render.
  INSURANCE: 'Insurance',
  funding: 'Funding',
  promotion: 'Promotion',
  promo: 'Promo Bonus',
  bbj: 'Bad Beat Jackpot',
  /* A refill from the club reads as the human transfer it is: a label of
     its own named the rows only one kind of member receives (B-5). */
  horse_refill: 'Transfer',
  transfer: 'Transfer',
  deposit: 'Deposit',
  withdrawal: 'Withdrawal',
  refund: 'Refund',
  bonus: 'Bonus',
};

import { useCashierHistory } from '../hooks/useCashierHistory';

import { safeErrorMessage } from '../utils/safeErrorMessage';
import { platformFrozenMessage } from '../utils/platformFrozen';
import { playerDisplayName, PLAYER_NAME_COLUMNS } from '../utils/playerDisplayName';
export default function CashierPage({ embeddedClubId }: { embeddedClubId?: string } = {}) {
  const { user } = useAuthUser();
  const [params] = useSearchParams();
  const { clubId } = useParams<{ clubId?: string }>();
  const key = useCashoutScopeKey(
    user?.id,
    JSON.stringify([embeddedClubId ?? clubId, params.toString()])
  );
  return <CashierContent key={key} embeddedClubId={embeddedClubId} />;
}

function CashierContent({ embeddedClubId }: { embeddedClubId?: string }) {
  useEffect(() => {
    document.title = 'Cashier | Smarter Poker';
  }, []);

  const navigate = useNavigate();
  const { hash } = useLocation();
  const [searchParams] = useSearchParams();
  const { clubId: routeClubId } = useParams<{ clubId?: string }>();
  const tableId = searchParams.get('table');
  const clubId = embeddedClubId || routeClubId || searchParams.get('club');

  const { user } = useAuthUser();
  const isCashoutCurrent = useCashoutScope(user?.id, JSON.stringify([clubId, tableId]));
  const cashoutBusy = useRef(false);
  const cashoutActionInFlight = useRef<symbol | null>(null);

  /* `balances` is deliberately NOT destructured any more. It is the GLOBAL
     player wallet, and the last three things on this page that read it were all
     quoting the wrong account: the Send guard, the Send preview and the Max
     preset. Every chip figure here is now either the per-club balance
     (myClubChips, what a cashout debits) or the agent wallet (myAgentWallet,
     what a send debits). Leaving it destructured is an invitation to reach for
     it again. */
  const { loadBalances: loadWalletBalances } = useWalletStore();
  const [walletRevision, setWalletRevision] = useState(0);
  const loadBalances = useCallback(
    async (userId: string, force = false) => {
      await loadWalletBalances(userId, { force });
      setWalletRevision((revision) => revision + 1);
    },
    [loadWalletBalances]
  );
  // The live diamonds-per-chip rate fn_mint_chips_from_diamonds charges at.
  const { diamondsPerChip: mintRate, failed: mintRateFailed } = useBridgeRate();
  const toast = useToast();

  const [action, setActionState] = useState<CashierAction>('send');
  const tableRouteOnly = !!tableId && (action === 'buyin' || action === 'cashout');
  const [amount, setAmountState] = useState('');
  const [cashoutNote, setCashoutNoteState] = useState('');
  const preparationAmount = validateCashoutAmount(amount);
  const cashoutPreparations = usePreparedCashoutOperations(
    action === 'cashout' && !tableId && user?.id && clubId && preparationAmount.ok
      ? [
          {
            key: 'request',
            intent: {
              userId: user.id,
              playerId: user.id,
              clubId,
              targetId: user.id,
              kind: 'cashout_request',
              amount: preparationAmount.amount,
              note: cashoutNote,
            },
          },
        ]
      : [],
    isCashoutCurrent,
    null
  );
  const setCashoutNote = (value: string) => {
    cashoutPreparations.invalidate();
    setCashoutNoteState(value);
  };
  const setAmount = (value: string) => {
    cashoutPreparations.invalidate();
    const previousAmount =
      action === 'mint' ? parseWholeChipAmount(amount) : parseChipAmount(amount);
    if (!previousAmount.ok) {
      setMessage((previous) =>
        previous?.type === 'error' && previous.text === previousAmount.error ? null : previous
      );
    }
    setAmountState(value);
  };
  const setAction = (value: CashierAction) => {
    cashoutPreparations.invalidate();
    setActionState(value);
  };
  const [isProcessing, setIsProcessing] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const cooldownRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Rate limiting: minimum 2s between financial actions (beyond the 3s cooldown)
  const lastActionRef = useRef<number>(0);
  /**
   * 2026-08-27: idempotency keys for the CURRENT money intent, one per action.
   * Minted per INTENT, not per call: held across a failed attempt so a retry
   * of the same send/cashout/distribution replays server-side instead of
   * debiting twice, and rotated when the inputs change (a corrected amount is
   * a NEW intent - replaying the old key would move the wrong number). Every
   * success path here clears the inputs, so success rotates them too via the
   * effect below the input state. Pattern: WalletCashierModal.doSend.
   */
  const sendOpIdRef = useRef<string>(newOpId());
  const promoOpIdRef = useRef<string>(newOpId());
  /**
   * The Mint tab's p_op_id (launch audit 2026-10-09, S-03). This tab used to
   * mint through WalletService.mintChips, which minted a FRESH
   * X-Idempotency-Key inside every call: a mint that committed and lost its
   * response, followed by the natural retry, burned the diamonds twice. Same
   * pattern as ChipMintModal now: minted once per attempt, held across a
   * failure, cleared only when a mint lands or the amount changes.
   */
  const mintOpIdRef = useRef<string | null>(null);
  const RATE_LIMIT_MS = 2000;

  const [message, setMessage] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);
  const [cashoutConfirm, setCashoutConfirm] = useState<{
    show: boolean;
    value: number;
    start?: CashoutStart<'cashout_request'>;
  }>({ show: false, value: 0 });
  const cashoutConfirmationVisible =
    cashoutConfirm.show && isCashoutStartCurrent(cashoutConfirm.start ?? null);
  const [showCashoutModal, setShowCashoutModal] = useState(false);

  // Send confirmation for high-value transfers (≥10K)
  const [sendConfirm, setSendConfirm] = useState<{
    show: boolean;
    value: number;
    recipientId: string;
    recipientName: string;
    destination?: ClubBankRecipientWallet;
  }>({ show: false, value: 0, recipientId: '', recipientName: '' });

  /* High-value Send confirm dialog focus management (launch audit 2026-10-09,
     P-05): the dialog element takes focus, Tab is trapped inside it, Escape
     closes it unless a send is in flight, and focus returns to the word
     control that opened it. Ported from CashierTradePage. */
  const sendDialogRef = useRef<HTMLDivElement | null>(null);
  const sendDialogTriggerRef = useRef<HTMLElement | null>(null);
  const sendDialogWasOpenRef = useRef(false);

  const isMounted = useIsMounted();

  // ── /cashier with no club in the URL ─────────────────────────────────────
  // The table menu links here without a club param. Every data effect below
  // bails on `!clubId`, but loadingContext stays true, so the page used to
  // sit on a skeleton forever. Resolve the user's club (same rule as the
  // lobby quick links) and redirect; only show the empty state if they
  // genuinely have no club.
  const [hasNoClubs, setHasNoClubs] = useState(false);
  useEffect(() => {
    if (clubId || !user?.id) return;
    let live = true;
    (async () => {
      let target = resolveTargetClub(readCachedQuickLinkClubs(user.id));
      if (!target) target = resolveTargetClub(await fetchQuickLinkClubs(user.id));
      if (!live) return;
      if (target) {
        const query = new URLSearchParams(searchParams);
        query.delete('walletTools');
        navigate(
          { pathname: `/clubs/${target.id}/cashier`, search: query.toString(), hash },
          { replace: true }
        );
      } else setHasNoClubs(true);
    })();
    return () => {
      live = false;
    };
  }, [clubId, user?.id, navigate, searchParams, hash]);

  // Auto-dismiss success/error messages after 8s
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), 8000);
    return () => clearTimeout(t);
  }, [message]);

  // Rate limiting: 3s cooldown after each action
  const startCooldown = useCallback(() => {
    setCooldown(3);
    if (cooldownRef.current) clearInterval(cooldownRef.current);
    cooldownRef.current = setInterval(() => {
      setCooldown((prev) => {
        if (prev <= 1) {
          clearInterval(cooldownRef.current!);
          cooldownRef.current = null;
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  }, []);

  // Cleanup cooldown interval on unmount
  useEffect(() => {
    return () => {
      if (cooldownRef.current) clearInterval(cooldownRef.current);
    };
  }, []);

  // Role state. 'player' is the one spelling of "not yet known" - the club
  // switch reset below uses it too, and canSend/canMint/canDistribute all
  // read it as no permission.
  const [userRole, setUserRole] = useState<string>('player');
  /**
   * The role read FAILED (launch audit 2026-10-09, P-01). Not null means the
   * viewer's role in this club is unknown: no tab set is rendered, nothing
   * auto-selects and DynamicWallet keeps its skeleton, because an owner whose
   * club_members read timed out is not a plain member - they are a person we
   * could not identify yet. The Trade page already treats this class of
   * failure as a failure ("A failure has to look like a failure").
   */
  const [contextError, setContextError] = useState<string | null>(null);
  // Dan 2026-08-23: the Club Bank row opens the Club Bank Cashier here too, so
  // the control means the same thing on every surface it appears on.
  const [activeCashier, setActiveCashier] = useState<
    'club_bank' | 'promo_wallet' | 'agent_wallet' | null
  >(null);
  // Dan 2026-08-24: "PLAYER WALLET NEEDS TO BE FULLY CLICKABLE AND OPEN TO SEE
  // ALL TRANSACTIONS AND OTHER AVAILABLE DATA WHEN CLICKED." The row opens the
  // member's own statement - a read-only view, so it is not an activeCashier.
  const [showPlayerWallet, setShowPlayerWallet] = useState(false);
  const [standaloneMintClub, setStandaloneMintClub] = useState<string | null>(null);
  const [isUnionOwner, setIsUnionOwner] = useState(false);
  const [clubName, setClubName] = useState('');
  /**
   * agents.agent_wallet_balance for the viewer IN THIS CLUB - the account the
   * Send tab actually spends (see handleAction's 'send' branch).
   *
   * Null while unknown, never 0: a figure we could not read must not refuse a
   * send the server would have allowed, and must not authorise one it will
   * refuse. The Send preview and the Max preset both read this, because
   * balances.PLAYER.available is the GLOBAL wallet and has nothing to do with
   * the chips this action moves.
   */
  const [myAgentWallet, setMyAgentWallet] = useState<number | null>(null);

  // Send chips state
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [selectedRecipient, setSelectedRecipient] = useState('');
  // Any change to what is being moved is a NEW intent - fresh keys.
  useEffect(() => {
    sendOpIdRef.current = newOpId();
    promoOpIdRef.current = newOpId();
    mintOpIdRef.current = null;
  }, [amount, selectedRecipient]);
  const [loadingRecipients, setLoadingRecipients] = useState(false);
  const recipientsRequestRef = useRef(0);
  const [recipientSearch, setRecipientSearch] = useState('');
  const recipientSearchRef = useRef<HTMLInputElement>(null);

  const { recentIds } = useRecentRecipients(user?.id, clubId || null, 'cashier');
  const filteredRecipients = useMemo(() => {
    const candidates =
      action === 'send'
        ? recipients.filter((r) => r.id !== user?.id || holdsPlayerWallet(r.role))
        : recipients;
    if (!recipientSearch.trim())
      return [...candidates].sort(
        (a, b) =>
          (recentIds.includes(a.id) ? recentIds.indexOf(a.id) : Infinity) -
            (recentIds.includes(b.id) ? recentIds.indexOf(b.id) : Infinity) ||
          a.username.localeCompare(b.username)
      );
    const q = recipientSearch.trim().toLowerCase();
    return candidates.filter(
      (r) => r.searchText.includes(q) || (r.id === user?.id && 'you'.includes(q))
    );
  }, [recipients, recipientSearch, user?.id, action, recentIds]);

  // A filtered-out recipient must never remain the hidden destination.
  useEffect(() => {
    if (selectedRecipient && !filteredRecipients.some((row) => row.id === selectedRecipient))
      setSelectedRecipient('');
  }, [filteredRecipients, selectedRecipient]);

  // Buy Chips entry point (audit s21/s34: the server-priced purchase flow
  // worked end-to-end but nothing in the UI could reach it).

  // ── This user's chip balance IN THIS CLUB ─────────────────────────────────
  // Chips are per club. The cashout modal was being handed
  // balances.PLAYER.available — the GLOBAL wallet — while the server debits
  // club_members.chip_balance for this club, so the same screen showed two
  // different "chip balance" figures and the modal's Max button could prefill
  // an amount the server always rejects.
  const [myClubChips, setMyClubChips] = useState<number | null>(null);
  const [clubChipsNonce, setClubChipsNonce] = useState(0);
  useEffect(() => {
    if (!user?.id || !clubId) return;
    let live = true;
    (async () => {
      const resolved = (await resolveClubUUID(clubId)) || clubId;
      const map = await fetchClubChipBalances(user.id);
      /* NULL map = the read FAILED with nothing cached (Cashier audit
         2026-08-27). Collapsing that into 0 told the cashout modal the
         player has no chips in this club: Max prefilled 0 and the local
         amount check refused every cashout without asking the server. The
         null state ("Still loading your club balance") already renders for
         exactly this; keep it. A missing membership ROW in a map that DID
         load is still a real zero. */
      if (live && isMounted.current) {
        setMyClubChips(map === null ? null : (map.get(resolved) ?? 0));
      }
    })();
    return () => {
      live = false;
    };
  }, [user?.id, clubId, clubChipsNonce]);

  const [txFilter, setTxFilter] = usePlayerPreference('CashierPage:txFilter', 'all');
  const [txPage, setTxPage] = useState(1);
  const TX_PAGE_SIZE = 25;

  // Distribute rate limit: 1 per 10 seconds
  const lastDistributeRef = useRef(0);
  const DISTRIBUTE_RATE_LIMIT_MS = 10_000;

  // Pending cashout state (U-02 FIX: show escrow status)
  const [pendingCashouts, setPendingCashouts] = useState<
    { id: string; amount: number; status: string; created_at: string }[]
  >([]);
  const pendingCashoutScope = useRef<(() => boolean) | null>(null);
  const visiblePendingCashouts = pendingCashoutScope.current?.() ? pendingCashouts : [];
  // U-01: Loading context state — shows skeleton during initial club data fetch
  const [loadingContext, setLoadingContext] = useState(true);

  // Recipient cache ref — avoids re-fetching on every tab switch (60s TTL)
  const recipientsCacheRef = useRef<{ data: Recipient[]; ts: number; clubId: string } | null>(null);
  const RECIPIENT_CACHE_TTL = 60_000;

  // ── CRITICAL: Reset per-club state when navigating between clubs ──
  // Prevents financial state (userRole, pending cashouts) from carrying over.
  useEffect(() => {
    setAction('send');
    setAmount('');
    setCashoutNote('');
    setIsProcessing(false);
    setCooldown(0);
    setMessage(null);
    setCashoutConfirm({ show: false, value: 0 });
    setShowCashoutModal(false);
    setSendConfirm({ show: false, value: 0, recipientId: '', recipientName: '' });
    setLoadingContext(true);
    setContextError(null);
    setUserRole('player');
    setStandaloneMintClub(null);
    setIsUnionOwner(false);
    setSelectedRecipient('');
    setPendingCashouts([]);
    recipientsCacheRef.current = null;
    setTxPage(1);
    // Not knowing the new club's chip balance yet is different from it being
    // zero: null keeps the cashout Max button from prefilling the PREVIOUS
    // club's figure during the switch.
    setMyClubChips(null);
    setRecipients([]);
    setClubName('');
    // Chips are per club, and so is the float. Carrying the previous club's
    // agent wallet across a switch would quote a balance this club cannot spend.
    setMyAgentWallet(null);
  }, [clubId]);

  // Guards every async loader below against a club switch landing mid-flight.
  // Without it a slow response for club A could resolve AFTER club B is on
  // screen and overwrite B's role, union status, club name and recipient list.
  // That is not cosmetic: userRole/isUnionOwner drive canSend/canMint/
  // canDistribute and the tab set, so a stale 'owner' hands someone a Mint tab
  // in a club where they are a member; and clubName is written verbatim into
  // the ChipFlowService audit trail, so a send could be recorded against the
  // wrong club's name. DynamicWallet already uses this exact pattern.
  // Declared ABOVE every loader effect on purpose. React runs effects in
  // declaration order: with the bump below the loadUserContext effect, each
  // mount and club switch captured the version, bumped it, and then threw
  // its own role read away as stale, so staff saw the player Cashier.
  const transferBusy = useRef(false);
  const authorityEpoch = useRef(0);
  const memberAuthoritySnapshot = useRef<{ clubId: string; role: string; status: string } | null>(
    null
  );
  const transferView = useRef({ userId: user?.id, clubId });
  if (transferView.current.userId !== user?.id || transferView.current.clubId !== clubId)
    transferView.current = { userId: user?.id, clubId };
  const contextVersionRef = useRef(0);
  useEffect(() => {
    contextVersionRef.current += 1;
  }, [clubId]);

  // ─────────────────────────────────────────────────────────────────────────────
  // LOAD ROLE, UNION STATUS, AND RECIPIENTS
  // ─────────────────────────────────────────────────────────────────────────────

  useEffect(() => {
    if (!clubId || !user?.id) return;
    setLoadingContext(true);
    loadUserContext();
  }, [clubId, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load pending cashouts
  useEffect(() => {
    if (!clubId || !user?.id) return;
    loadPendingCashouts();
  }, [clubId, user?.id, action, isCashoutCurrent]); // eslint-disable-line react-hooks/exhaustive-deps

  // NOTE: WALLET_REFRESHED is handled by the combined subscriber at line ~710
  // (removed duplicate subscription that was here)

  const [pendingCashoutError, setPendingCashoutError] = useState(false);
  const pendingCashoutGeneration = useRef(0);
  const loadPendingCashouts = useCallback(async () => {
    if (!clubId || !user?.id || !isCashoutCurrent()) return;
    const generation = ++pendingCashoutGeneration.current;
    const current = () => isCashoutCurrent() && generation === pendingCashoutGeneration.current;
    try {
      const resolvedId = await resolveClubUUID(clubId);
      if (!current()) return;
      const { data, error } = await retryFetch(
        () =>
          supabase
            .from('cashout_requests')
            .select('id, amount, status, created_at')
            .eq('club_id', resolvedId)
            .eq('player_id', user.id)
            .in('status', ['pending'])
            .order('created_at', { ascending: false })
            .then((r) => r),
        { maxRetries: 2, isMountedRef: isMounted }
      );
      if (error) throw error;
      if (current()) {
        pendingCashoutScope.current = isCashoutCurrent;
        setPendingCashoutError(false);
        setPendingCashouts(data || []);
      }
    } catch (e) {
      reportError(e, 'CashierPage.then');
      if (current()) {
        pendingCashoutScope.current = isCashoutCurrent;
        setPendingCashouts([]);
        setPendingCashoutError(true);
        setMessage({
          type: 'error',
          text: 'Pending Cashouts Could Not Be Verified. Refresh To Try Again.',
        });
      }
    }
  }, [clubId, user?.id, isCashoutCurrent]);

  const loadUserContext = async () => {
    if (!clubId || !user?.id) return;
    const myVersion = contextVersionRef.current;
    const stale = () => contextVersionRef.current !== myVersion;
    /* WHICH READ FAILED IS SAID (regression review 2026-10-10, G-04). A
       failed `clubs` read hides the cashier too (union_id gates Mint and the
       distribute route), but the role read succeeded, so it must not be
       reported as one. */
    let failedRead: 'role' | 'club' = 'role';
    try {
      const resolvedId = await resolveClubUUID(clubId);
      if (!isMounted.current || stale()) return;

      // PERF: Parallelize role + club data queries (was 4 sequential, now 2 parallel)
      const [memberResult, clubResult, floatResult] = await Promise.all([
        // Query 1: user role
        retryFetch(
          () =>
            supabase
              .from('club_members')
              .select('role, status')
              .eq('club_id', resolvedId)
              .eq('user_id', user.id)
              .maybeSingle()
              .then((r) => r),
          { maxRetries: 2, isMountedRef: isMounted }
        ),
        // Query 2: club name + union_id (combined — was 2 separate queries)
        retryFetch(
          () =>
            supabase
              .from('clubs')
              .select('name, union_id')
              .eq('id', resolvedId)
              .maybeSingle()
              .then((r) => r),
          { maxRetries: 2, isMountedRef: isMounted }
        ),
        // Query 3: the agent wallet the Send tab spends. Staff hold one too -
        // the Club Bank funds it, and fn_agent_wallet_send refuses every caller
        // who has not been funded, owners included.
        retryFetch(
          () =>
            supabase
              .from('agents')
              .select('agent_wallet_balance, status, is_prepaid, credit_limit, credit_used')
              .eq('club_id', resolvedId)
              .eq('user_id', user.id)
              .maybeSingle()
              .then((r) => r),
          { maxRetries: 2, isMountedRef: isMounted }
        ),
      ]);
      if (!isMounted.current || stale()) return;

      /* `retryFetch` RETURNS a result with `.error` set rather than throwing.
         Reading only `.data` rendered an owner, admin or agent whose role read
         failed as a plain member - no Send, Distribute or Mint tab, an empty
         recipient list, a one-row wallet - with nothing on screen saying
         anything had failed. A role we could not read is unknown, not
         'member'. (Launch audit 2026-10-09, P-01.) */
      if (memberResult?.error) throw memberResult.error;
      if (clubResult?.error) {
        failedRead = 'club';
        throw clubResult.error;
      }

      memberAuthoritySnapshot.current = {
        clubId: resolvedId || clubId,
        role: memberResult?.data?.role || 'player',
        status: memberResult?.data?.status || 'active',
      };
      let role =
        memberResult?.data?.status && !['active', 'approved'].includes(memberResult.data.status)
          ? 'player'
          : memberResult?.data?.role || 'player';
      if (isAgentRole(role) && floatResult?.data?.status && floatResult.data.status !== 'active')
        role = 'player';
      setUserRole(role);
      setClubName(clubResult?.data?.name || '');
      setContextError(null);
      // A row that does not exist is a float of zero. A row we could not READ
      // is unknown, and stays null so the pre-flight check below cannot refuse
      // a send the server would have allowed.
      setMyAgentWallet(
        floatResult?.error
          ? null
          : floatResult?.data
            ? Number(floatResult.data.agent_wallet_balance) || 0
            : 0
      );

      // Union check — derived from combined query above
      const detectedUnionId = clubResult?.data?.union_id;
      if (detectedUnionId) {
        setStandaloneMintClub(null);
        // Only need 1 more query: union owner check
        /* `retryFetch` RETURNS the Supabase result with `error` set rather
           than throwing, so reading only `data` made a failed union lookup
           indistinguishable from "you are not the union owner" - the operator
           silently lost Mint gating and the distribute path with nothing said.
           Refusing is still the safe default; being told is the difference. */
        const { data: unionData, error: unionErr } = await retryFetch(
          () =>
            supabase
              .from('unions')
              .select('owner_id')
              .eq('id', detectedUnionId)
              .maybeSingle()
              .then((r) => r),
          { maxRetries: 2, isMountedRef: isMounted }
        );
        if (!isMounted.current || stale()) return;
        if (unionErr) {
          reportError(unionErr, 'CashierPage.union_owner_lookup_failed');
          setIsUnionOwner(false);
          setMessage({
            type: 'error',
            text: 'Your Union Role Could Not Be Read, So Union Actions Are Hidden. Refresh To Try Again.',
          });
        } else {
          setIsUnionOwner(unionData?.owner_id === user.id);
        }
      } else {
        setIsUnionOwner(false);
        const mintScope =
          clubResult?.data?.union_id === null &&
          ['owner', 'co_owner', 'admin'].includes(role) &&
          resolvedId
            ? await readCashierMintScope(resolvedId)
            : null;
        if (!isMounted.current || stale()) return;
        setStandaloneMintClub(mintScope === 'club' ? resolvedId : null);
      }
    } catch (e) {
      reportError(e, 'CashierPage.loadUserContext');
      if (isMounted.current && !stale()) {
        setContextError(
          failedRead === 'club'
            ? 'The Club Could Not Be Read.'
            : 'Your Cashier Role Could Not Be Read.'
        );
      }
    } finally {
      /* A STALE LOAD MUST NOT CLEAR THE NEXT CLUB'S LOADING STATE (launch
         audit 2026-10-09, P-02). Switch A -> B while A's role read is in
         flight: A's response is discarded above as stale, but this finally
         used to run regardless and set loadingContext=false while B was still
         loading. The tab clamp then ran against the player tab set and moved
         an owner from Send to Buy-In, and DynamicWallet painted the one-row
         player wallet for them. */
      if (isMounted.current && !stale()) setLoadingContext(false);
    }
  };

  /** The Retry word control under the role-read failure. */
  const retryUserContext = () => {
    contextVersionRef.current += 1;
    setContextError(null);
    setMessage(null);
    setLoadingContext(true);
    setSendConfirm({ show: false, value: 0, recipientId: '', recipientName: '' });
    void loadUserContext();
  };

  /** True until the viewer's role in this club is actually known. */
  const roleUnknown = loadingContext || contextError !== null;

  /** The typed amount read by the one rule that moves money (G-01). */
  const typedAmount = parseChipAmount(amount);
  const typedChips = typedAmount.ok ? typedAmount.value : null;
  const fieldAmount = action === 'mint' ? parseWholeChipAmount(amount) : typedAmount;
  const amountInvalid = amount.trim() !== '' && !fieldAmount.ok;
  const duplicateAmountMessage =
    message && amountInvalid && !fieldAmount.ok && message.text === fieldAmount.error;
  const amountFeedback =
    amountInvalid && !fieldAmount.ok ? (
      <p id="cashier-amount-validation" className="sc-copy sc-ink--red" role="status">
        {formatPopupText(fieldAmount.error)}
      </p>
    ) : null;

  const closeSendConfirm = useCallback(() => {
    setSendConfirm({ show: false, value: 0, recipientId: '', recipientName: '' });
  }, []);

  /**
   * SEND CONFIRM DIALOG KEYBOARD AND SCROLL (launch audit 2026-10-09, P-05).
   * The >=10K confirm was a div with role="dialog" on the OVERLAY (whose click
   * closes it), no focus move, no Tab trap, no Escape and no focus return, so a
   * keyboard user could Tab behind it and had no way out but Cancel. Same
   * effect as CashierTradePage: focus lands on the dialog, Tab cycles inside
   * it, Escape closes it unless the send is in flight, body scroll is locked,
   * and focus goes back to the Confirm Send control that opened it.
   */
  useEffect(() => {
    if (!sendConfirm.show) return;
    const frame = window.requestAnimationFrame(() => {
      const dialog = sendDialogRef.current;
      if (dialog && !dialog.contains(document.activeElement)) dialog.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!isProcessing) closeSendConfirm();
        return;
      }
      if (e.key !== 'Tab' || !sendDialogRef.current) return;
      const focusable = Array.from(
        sendDialogRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled), input:not(:disabled):not([tabindex="-1"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
        )
      );
      if (!focusable.length) {
        e.preventDefault();
        sendDialogRef.current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (!sendDialogRef.current.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && (active === first || active === sendDialogRef.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [sendConfirm.show, isProcessing, closeSendConfirm]);

  useEffect(() => {
    if (sendDialogWasOpenRef.current && !sendConfirm.show) {
      window.requestAnimationFrame(() => sendDialogTriggerRef.current?.focus());
    }
    sendDialogWasOpenRef.current = sendConfirm.show;
  }, [sendConfirm.show]);

  // Load recipients when "Send" or "Distribute" tab is active
  // MUST include userRole + isUnionOwner — loadRecipients uses them for role-based filtering
  useEffect(() => {
    if ((action === 'send' || action === 'distribute') && user?.id && clubId) {
      loadRecipients();
    }
  }, [action, user?.id, clubId, userRole, isUnionOwner]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadRecipients = async (forceRefresh = false) => {
    if (!user?.id || !clubId) return;
    const myVersion = contextVersionRef.current;
    const stale = () => contextVersionRef.current !== myVersion;

    // Check cache — skip fetch if fresh data exists (60s TTL)
    if (
      !forceRefresh &&
      recipientsCacheRef.current &&
      recipientsCacheRef.current.clubId === clubId &&
      Date.now() - recipientsCacheRef.current.ts < RECIPIENT_CACHE_TTL
    ) {
      setRecipients(recipientsCacheRef.current.data);
      return;
    }
    // The latest request owns the spinner. A superseded (stale) request
    // returns early, and before this the spinner it raised was never lowered.
    const recipientsSeq = ++recipientsRequestRef.current;
    const recipientsCurrent = () =>
      isMounted.current && !stale() && recipientsRequestRef.current === recipientsSeq;
    setLoadingRecipients(true);
    try {
      const resolvedId = await resolveClubUUID(clubId);
      if (!recipientsCurrent()) return;
      // Determine which roles this user can send to
      let roleFilter: string[];
      // 'admin' was missing from every branch, so a club admin fell through to
      // the else below and was told "regular members can't send chips" - on a
      // page whose own comment two lines down says admins see everyone.
      if (isClubStaff(userRole) || isUnionOwner) {
        roleFilter = [
          'owner',
          'co_owner',
          'admin',
          'agent',
          'super_agent',
          'sub_agent',
          'member',
          'player',
        ];
      } else if (userRole === 'agent' || userRole === 'super_agent') {
        roleFilter = [
          'owner',
          'co_owner',
          'admin',
          'agent',
          'super_agent',
          'sub_agent',
          'member',
          'player',
        ];
      } else if (userRole === 'sub_agent') {
        roleFilter = ['sub_agent', 'member', 'player'];
      } else {
        // Regular members can't send chips
        if (recipientsCurrent()) {
          setRecipients([]);
          setLoadingRecipients(false);
        }
        return;
      }

      /**
       * ── WHO THIS PAGE MAY SEND TO (Dan 2026-08-25, binding) ───────────────
       *
       * "Super Agents, Agents, and Sub Agents should ONLY EVER SEE their
       *  downlines, and their downline agents' downlines. Nobody else. Owners,
       *  Co Owners and Admins should see everyone."
       *
       * The agent-scoped branch here was BROKEN, not merely divergent.
       * `ca_club_my_downline` returns a TABLE - one row per downline AGENT,
       * with columns (agent_id, path, depth, username, ...). This code read the
       * response as an object and asked it for `.scoped` and `.user_ids`, which
       * are not fields it has ever had. Both came back undefined, so
       * `downlineIds` became `[]`, `effectiveDownline` became `[user.id]`, and
       * the query filtered the whole club down to the viewer themselves.
       *
       * Net effect in production: every super agent, agent and sub agent opened
       * the Send tab and found exactly one recipient - their own name - which
       * fn_agent_wallet_send then refuses as a self-send. The tab was unusable
       * for the three roles it exists for, and looked like an empty club.
       *
       * fn_club_cashier_members answers the question in the database, walking
       * the same recursive club_members.agent_id edge that
       * fn_club_cashier_can_transact refuses on - and it is the SAME source the
       * Cashier Trade grid and the Wallet Cashier modal already read, so all
       * three surfaces and the server now agree by construction rather than by
       * three separate hand-rolled attempts.
       *
       * Staff keep the paged club_members read: fn_club_cashier_scope returns
       * 'all' for owner/co_owner/admin, which is the same set, and a union
       * owner who is not a club member has no club_members row at all and would
       * be handed an empty list by the RPC.
       */
      const agentScoped = ['super_agent', 'agent', 'sub_agent'].includes(userRole);

      type RecipientRow = {
        user_id: string;
        role: string;
        display_name: string | null;
        nickname: string | null;
        chip_balance: number | null;
      };
      let members: RecipientRow[] = [];

      if (agentScoped) {
        const { data: scoped, error: scopedErr } = await retryFetch(
          () => supabase.rpc('fn_club_cashier_members', { p_club_id: resolvedId }).then((r) => r),
          { maxRetries: 2, isMountedRef: isMounted }
        );
        if (!isMounted.current || stale()) return;
        // A read that failed is not an empty downline. Say so rather than
        // rendering "no recipients" over a network error.
        if (scopedErr) throw scopedErr;
        members = ((scoped || []) as Array<Record<string, unknown>>)
          // The directory includes the agent's own player wallet.
          .map((m) => ({
            user_id: String(m.user_id),
            role: String(m.role || 'player'),
            display_name: (m.name as string) || null,
            nickname: (m.username as string) || null,
            chip_balance: Number(m.chip_balance) || 0,
          }));
      } else {
        // PostgREST caps a response at 1,000 rows and .limit(500) capped it
        // lower still, with no ORDER BY - so on a 588-member club, 88 people
        // vanished in whatever order Postgres happened to return, and the most
        // recently added members are exactly the ones that fall off the end.
        // Pages through in a deterministic order instead.
        const PAGE = 500;
        const MAX_RECIPIENTS = 10000;
        const collected: Array<Record<string, unknown>> = [];
        for (let from = 0; from < MAX_RECIPIENTS; from += PAGE) {
          const query = supabase
            .from('club_members')
            .select('user_id, role, display_name, nickname, chip_balance, agent_id')
            .eq('club_id', resolvedId)
            .in('role', roleFilter)
            .in('status', ['active', 'approved'])
            .order('joined_at', { ascending: true })
            .order('user_id', { ascending: true })
            .range(from, from + PAGE - 1);

          /* A FAILED PAGE IS NOT THE END OF THE LIST. Reading only `data` made
             an error look like "that was the last page", so the recipient list
             for a chip send ended early - or empty - and a member simply was
             not there to send to, with nothing on screen saying why. */
          const { data: page, error: pageErr } = await retryFetch(() => query.then((r) => r), {
            maxRetries: 2,
            isMountedRef: isMounted,
          });
          if (!isMounted.current || stale()) return;
          if (pageErr) {
            reportError(pageErr, 'CashierPage.recipient_page_failed');
            throw new Error(
              'The member list could not be loaded in full. Refresh before sending, so you are not choosing from a partial list.'
            );
          }
          collected.push(...((page || []) as Array<Record<string, unknown>>));
          if (!page || page.length < PAGE) break;
        }
        members = collected as unknown as RecipientRow[];
      }

      // Read authoritative profile status for every member, including members
      // whose membership already supplies a name. Name spelling never means deleted.
      // Profile and commission chunks remain independent concurrent reads.
      const needNames = members.map((m) => m.user_id);
      const profileMap: Record<string, string> = {};
      const profileSearchMap: Record<string, string> = {};
      const deletedRecipientIds = new Set<string>();
      const CHUNK_SIZE = 200;
      const nameChunks: string[][] = [];
      for (let i = 0; i < needNames.length; i += CHUNK_SIZE) {
        nameChunks.push(needNames.slice(i, i + CHUNK_SIZE));
      }

      // Fetch commission rates for agent-type recipients
      const agentUserIds = members
        .filter((m) => ['agent', 'super_agent', 'sub_agent'].includes(m.role))
        .map((m) => m.user_id);
      const agentMap: Record<string, { commission_rate: number; is_prepaid: boolean }> = {};

      const namesPromise = Promise.all(
        nameChunks.map((chunk) =>
          retryFetch(
            () =>
              supabase
                .from('profiles')
                .select(`id, status, player_number, ${PLAYER_NAME_COLUMNS}`)
                .in('id', chunk)
                .then((r) => r),
            { maxRetries: 2, isMountedRef: isMounted }
          )
        )
      );

      const agentsPromise =
        agentUserIds.length > 0
          ? retryFetch(
              () =>
                supabase
                  .from('agents')
                  .select('user_id, commission_rate, is_prepaid')
                  .in('user_id', agentUserIds)
                  .eq('club_id', resolvedId)
                  .then((r) => r),
              { maxRetries: 2, isMountedRef: isMounted }
            ).then(
              (r) => r,
              (error) => {
                reportError(error, 'CashierPage.loadRecipients.agents');
                return { data: null };
              }
            )
          : Promise.resolve({ data: null });

      const [nameResults, agentResult] = await Promise.all([namesPromise, agentsPromise]);
      if (!isMounted.current || stale()) return;

      for (const { data: profiles, error: profileError } of nameResults) {
        if (profileError) throw profileError;
        if (profiles) {
          for (const p of profiles) {
            profileMap[p.id] = playerDisplayName(p);
            profileSearchMap[p.id] = [profileMap[p.id], p.username, p.alias, p.player_number]
              .filter((value) => value !== null && value !== undefined)
              .join(' ');
            if (p.status === 'deleted') deletedRecipientIds.add(p.id);
          }
        }
      }

      {
        const { data: agentRecords } = agentResult;
        if (agentRecords) {
          for (const a of agentRecords) {
            agentMap[a.user_id] = {
              commission_rate: a.commission_rate || 0,
              is_prepaid: a.is_prepaid || false,
            };
          }
        }
      }

      const list: Recipient[] = members
        .filter((m) => m.user_id && !deletedRecipientIds.has(m.user_id))
        .map((m) => ({
          id: m.user_id,
          searchText: [
            m.display_name,
            m.nickname,
            profileSearchMap[m.user_id],
            m.user_id,
            m.role,
            enumToTitleCase(m.role),
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase(),
          username: m.display_name || m.nickname || profileMap[m.user_id] || 'Player',
          role: m.role,
          balance: m.chip_balance || 0,
          commissionRate: agentMap[m.user_id]?.commission_rate,
          isPrepaid: agentMap[m.user_id]?.is_prepaid,
        }))
        .sort((a: Recipient, b: Recipient) => {
          const order: Record<string, number> = {
            agent: 0,
            super_agent: 0,
            sub_agent: 1,
            member: 2,
            player: 2,
          };
          return (order[a.role] ?? 3) - (order[b.role] ?? 3);
        });

      if (recipientsCurrent()) {
        setRecipients(list);
        setSelectedRecipient((current) => (list.some((r) => r.id === current) ? current : ''));
        // Update cache
        recipientsCacheRef.current = { data: list, ts: Date.now(), clubId };
      }
    } catch (err: unknown) {
      if (!recipientsCurrent()) return;
      // A failed status read cannot leave a previously verified recipient payable.
      recipientsCacheRef.current = null;
      setRecipients([]);
      setSelectedRecipient('');
      reportError(err, 'CashierPage.Failed_to_load_recipients');
      toast.error(err instanceof Error ? err.message : 'Failed to load eligible recipients');
    } finally {
      if (isMounted.current && recipientsRequestRef.current === recipientsSeq)
        setLoadingRecipients(false);
    }
  };

  // ─────────────────────────────────────────────────────────────────────────────
  // LOAD TRANSACTIONS
  // ─────────────────────────────────────────────────────────────────────────────

  const readTransactions = useCallback(async (): Promise<Transaction[]> => {
    if (!user?.id || !clubId) return [];
    const historyClubId = (await resolveClubUUID(clubId)) || clubId;
    // Query BOTH wallet_transactions AND chip_ledger for complete history
    const [wtResult, clResult] = await Promise.all([
      retryFetch(
        () =>
          supabase
            .from('wallet_transactions')
            .select(
              'id, user_id, wallet_type, amount, type, category, description, related_entity_id, created_at'
            )
            .eq('user_id', user.id)
            // wallet_transactions has no club column; the cashier passes the
            // club as related_entity_id. Rows with no entity (mints, global
            // adjustments) are kept rather than hidden — the alternative is
            // silently dropping records the user is entitled to see.
            .or(
              `related_entity_id.eq.${sanitizePostgrestFilterValue(historyClubId)},related_entity_id.is.null`
            )
            .order('created_at', { ascending: false })
            .limit(50)
            .then((r) => r),
        { maxRetries: 2, isMountedRef: isMounted }
      ),
      retryFetch(
        () =>
          supabase
            .from('chip_ledger')
            .select(
              'id, performed_by, from_type, from_label, from_entity_id, to_type, to_label, to_entity_id, amount, category, description, created_at, club_id'
            )
            // from_entity_id was missing here while the RLS policy allows it
            // (performed_by OR from_entity_id OR to_entity_id), so chips moved
            // OUT of this user by an admin or the system were readable but
            // never requested — they simply vanished from their history.
            .or(
              `performed_by.eq.${sanitizePostgrestFilterValue(user.id)},to_entity_id.eq.${sanitizePostgrestFilterValue(user.id)},from_entity_id.eq.${sanitizePostgrestFilterValue(user.id)}`
            )
            // Scope to THIS club. Chips are per club, but this query had no
            // club filter at all, so every club's cashier showed the same
            // global history — and the CSV export inherited it.
            .eq('club_id', historyClubId)
            .order('created_at', { ascending: false })
            .limit(50)
            .then((r) => r),
        { maxRetries: 2, isMountedRef: isMounted }
      ),
    ]);

    if (wtResult?.error) throw wtResult.error;
    if (clResult?.error) throw clResult.error;
    if (!Array.isArray(wtResult?.data) || !Array.isArray(clResult?.data)) {
      throw new Error('Transaction history response is incomplete');
    }

    // Merge and deduplicate — chip_ledger entries get converted to transaction format
    // These original R2 producers atomically wrote an exact-club canonical
    // chip ledger but left their PLAYER journal club NULL. Use that already
    // club-filtered ledger for these legacy events, including parent debits.
    // Generic commissions, global adjustments and global wallet history stay.
    const wtData = ((wtResult?.data || []) as any[]).filter(
      (tx) =>
        !(
          tx.related_entity_id == null &&
          tx.wallet_type === 'PLAYER' &&
          tx.category === 'commission' &&
          ((tx.type === 'credit' &&
            (tx.description === 'Recorded weekly commission budget received' ||
              tx.description ===
                'Recorded weekly commission budget received (owner-authorized legacy week)')) ||
            (tx.type === 'debit' &&
              (tx.description === 'Recorded weekly commission budget passed to child agent' ||
                tx.description ===
                  'Recorded weekly commission budget passed to child agent (owner-authorized legacy week)')))
        )
    );
    const clData = (clResult?.data || []).map((entry: any) => ({
      id: entry.id,
      user_id: user.id,
      wallet_type: 'PLAYER',
      amount: entry.amount,
      // Direction is who the chips moved BETWEEN, not who clicked the button.
      // Keying off performed_by rendered every self-initiated credit (a mint
      // to yourself, a refill you triggered) as a debit with a leading minus
      // — money coming in displayed as money going out.
      // A move between two OTHER accounts that this user only performed (a
      // claim from a member into the club bank, a distribution) never touched
      // this user's wallet. It is listed as managed, without a sign, instead of
      // a debit of a wallet that did not change.
      type:
        entry.to_entity_id === user.id
          ? 'credit'
          : entry.from_entity_id === user.id
            ? 'debit'
            : 'managed',
      category: entry.category,
      // The ledger's automatic audit note ("auto-audited club_members...
      // delta") is an internal trace, not a sentence for a player.
      description:
        entry.description && !/^auto-audited /i.test(entry.description)
          ? entry.description
          : `${enumToTitleCase(entry.from_label || entry.from_type || 'Account')} To ${enumToTitleCase(entry.to_label || entry.to_type || 'Account')}`,
      related_entity_id: entry.to_entity_id,
      created_at: entry.created_at,
      _source: 'chip_ledger',
      _from: entry.from_label,
      _to: entry.to_label,
    }));

    // ── Cross-source dedupe ────────────────────────────────────────────
    // The two tables record the SAME economic events with independent id
    // spaces, so deduplicating by `id` (as this did) never removed anything:
    // measured in production, 626 of 1,326 chip_ledger rows have a
    // same-second, same-amount wallet_transactions twin for the same user.
    // Every one of those was listed twice, and the CSV export double-counted
    // with it. wallet_transactions is the authoritative ledger (the mint and
    // transfer RPCs write it), so a chip_ledger row is dropped when a
    // wallet_transactions row already describes the same movement.
    const econKey = (amount: unknown, createdAt: string) =>
      `${Math.abs(Number(amount) || 0)}@${new Date(createdAt).toISOString().slice(0, 19)}`;
    const authoritative = new Set(wtData.map((tx) => econKey(tx.amount, tx.created_at)));

    const seen = new Set<string>();
    const merged = [...wtData, ...clData]
      .filter((tx) => {
        if (tx._source === 'chip_ledger' && authoritative.has(econKey(tx.amount, tx.created_at))) {
          return false;
        }
        if (seen.has(tx.id)) return false;
        seen.add(tx.id);
        return true;
      })
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, 100);

    return merged;
  }, [user?.id, clubId]);

  const {
    transactions,
    loading: loadingTx,
    error: txError,
    load: loadTransactions,
  } = useCashierHistory({ userId: user?.id, clubId, read: readTransactions });

  useEffect(() => {
    if (action === 'history') loadTransactions();
  }, [action, loadTransactions]);

  // ─────────────────────────────────────────────────────────────────────────────
  // REALTIME WALLET SUBSCRIPTION (#1: Using Channel Registry)
  // ─────────────────────────────────────────────────────────────────────────────
  // Subscribes to both wallets and wallet_transactions tables for live updates

  // Initial load
  useEffect(() => {
    if (!user?.id) return;
    loadBalances(user.id);
    loadTransactions();
  }, [user?.id, loadBalances, loadTransactions]);

  const refreshCashierAuthority = useCallback(
    (payload?: unknown) => {
      const change = payload as
        | {
            clubId?: string;
            userId?: string;
            agentId?: string;
            eventType?: string;
            new?: { club_id?: string; role?: string; status?: string | null };
            old?: { club_id?: string };
          }
        | undefined;
      const prior = memberAuthoritySnapshot.current;
      // Ignore bare SUBSCRIBED / empty signals before the initial context read
      // has established memberAuthoritySnapshot; otherwise initial channel join
      // aborts the in-flight mount load and double-fetches.
      if (!change && !prior) return;
      const targetUserId = change?.userId ?? change?.agentId;
      if (targetUserId && user?.id && targetUserId !== user.id) return;
      const changedClub = change?.clubId || change?.new?.club_id || change?.old?.club_id;
      if (changedClub && prior && changedClub !== prior.clubId) return;
      if (
        change?.eventType === 'UPDATE' &&
        prior &&
        change.new?.role === prior.role &&
        (change.new.status || 'active') === prior.status
      )
        return;
      const invalidate = () => {
        authorityEpoch.current += 1;
        contextVersionRef.current += 1;
        setLoadingContext(true);
        setSendConfirm({ show: false, value: 0, recipientId: '', recipientName: '' });
        void loadUserContext();
      };
      // A bare signal (a channel (re)subscribing, the tab coming back, a bus
      // event with no row) says nothing about the role. Read it, and retire the
      // view only if it actually changed: bumping the epoch on every resubscribe
      // hid a committed send's confirmation and left the form filled, inviting a
      // second real send, and stranded the recipient list on "Loading".
      if (!change?.new && prior && user?.id) {
        const isAgentRole = ['agent', 'super_agent', 'sub_agent'].includes(prior.role);
        void Promise.all([
          supabase
            .from('club_members')
            .select('role,status')
            .eq('club_id', prior.clubId)
            .eq('user_id', user.id)
            .maybeSingle(),
          isAgentRole
            ? supabase
                .from('agents')
                .select('status')
                .eq('club_id', prior.clubId)
                .eq('user_id', user.id)
                .maybeSingle()
            : Promise.resolve({ data: null, error: null }),
        ]).then(([memberRes, agentRes]) => {
          if (memberRes.error || agentRes.error) return;
          const data = memberRes.data;
          const now = memberAuthoritySnapshot.current;
          if (!now || now.clubId !== prior.clubId) return;
          const agentSuspended = isAgentRole && agentRes.data && agentRes.data.status !== 'active';
          if (
            !agentSuspended &&
            data &&
            (data.role || 'player') === now.role &&
            (data.status || 'active') === now.status
          )
            return;
          invalidate();
        });
        return;
      }
      invalidate();
    },
    [loadUserContext, user?.id]
  );
  useMasterBusChannel({
    channelName: user?.id && clubId ? `advanced-cashier-authority-${user.id}-${clubId}` : null,
    table: 'club_members',
    filter: user?.id ? `user_id=eq.${user.id}` : null,
    event: '*',
    enabled: !!user?.id && !!clubId,
    onPayload: refreshCashierAuthority,
    onSubscriptionStatus: (status) => {
      if (status === 'SUBSCRIBED') refreshCashierAuthority();
    },
  });
  useMasterBusSubscriptions(['MEMBER_ROLE_CHANGED', 'AGENT_UPDATED'], refreshCashierAuthority);

  // The existing own-account realtime stream announces receipts from other
  // browsers too. Refresh money without invalidating authority or the send form.
  useMasterBusSubscriptions(
    ['BALANCE_UPDATED'],
    (payload) => {
      const event = payload as { userId?: string };
      if (!user?.id || (event?.userId && event.userId !== user.id)) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      clearClubChipBalanceCache();
      void loadBalances(user.id, true);
      setClubChipsNonce((value) => value + 1);
      if (action === 'history') void loadTransactions();
    },
    { debounce: 200 }
  );

  // ─────────────────────────────────────────────────────────────────────────────
  // DETERMINE AVAILABLE TABS
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * co_owner and admin were MISSING from this list while being present in
   * every other rule around it: loadRecipients hands them the whole club
   * (isClubStaff), the Financial quick links render on `canSend`, and
   * fn_agent_wallet_send admits both roles outright. So two roles were given a
   * recipient list, a funded agent wallet and a server that would accept the
   * send, and no Send tab to do it from. Asked through the one helper that
   * knows what "runs the club" means, exactly as canMint already does.
   */
  const canSend = isClubStaff(userRole) || isAgentRole(userRole) || isUnionOwner;
  const canMint =
    !roleUnknown && !!standaloneMintClub && ['owner', 'co_owner', 'admin'].includes(userRole);

  // The Club Bank row routes here, and it renders for owner / co_owner / admin
  // / super_agent — so all four must have the tab, or the row would open a tab
  // that does not exist and the clamp below would bounce them elsewhere.
  const canDistribute =
    ['owner', 'co_owner', 'admin', 'super_agent', 'agent'].includes(userRole) || isUnionOwner;

  const tabs = useMemo(() => {
    const t: CashierAction[] = [];
    if (canSend) t.push('send');
    if (canDistribute) t.push('distribute');
    // Buy-In only routes the player to a table, so it is only a tab when the
    // URL names one (launch audit 2026-10-09, P-06). Without `?table=` the
    // panel took an amount, printed Confirm Buy-In and then said "No table
    // selected": a dead end dressed as a live control.
    if (tableId) t.push('buyin');
    t.push('cashout');
    if (canMint) t.push('mint');
    t.push('history');
    return t;
  }, [canSend, canDistribute, canMint, tableId]);

  // `action` defaults to 'send', but a plain player has no Send tab. Left
  // unclamped the tablist had no selected tab (every roving tabindex was -1,
  // so Tab could not reach it) and the Send panel rendered for someone with
  // no permission to use it and an always-empty recipient list.
  // Gated on loadingContext: userRole starts at 'member', so for the first
  // moments of every visit `tabs` is the player set. Clamping during that
  // window moved an owner off Send onto Buy-In and left them there once the
  // real role arrived. Only correct an impossible tab once the role is known.
  useEffect(() => {
    if (roleUnknown) return;
    if (tabs.length > 0 && !tabs.includes(action)) setAction(tabs[0]);
  }, [tabs, action, roleUnknown]);

  const tabLabels: Record<CashierAction, string> = {
    send: 'Send',
    distribute: 'Distribute',
    buyin: 'Buy-In',
    cashout: 'Cash-Out',
    mint: 'Mint',
    history: 'History',
  };

  // ─────────────────────────────────────────────────────────────────────────────
  // HANDLE ACTIONS
  // ─────────────────────────────────────────────────────────────────────────────

  // Helper to notify the parent World Hub and the local Master Bus of a balance change
  const notifyWalletChange = (targetUserId: string, chipAmount: number) => {
    try {
      // 1. Notify local React app via MasterBus for instant sync
      // NOTE: Do not pass stale balance values here — the receiver should
      // re-query from Supabase to get the latest actual balance
      masterBus.emit('WALLET_REFRESHED', {
        walletType: 'PLAYER',
        available: 0,
        total: 0,
      });

      // 2. Emit balance updated event (handled by MasterBus)
      masterBus.emit('BALANCE_UPDATED', {
        source: 'cashier',
        userId: targetUserId,
        amount: chipAmount,
      });
    } catch (e) {
      reportError(e, 'CashierPage.Failed_to_notify_of_wallet_change');
    }
  };

  const selectedRecipientData = useMemo(() => {
    return recipients.find((r) => r.id === selectedRecipient);
  }, [recipients, selectedRecipient]);

  /**
   * DISTRIBUTE PAYS THE WALLET THE SENDER CHOSE (Dan 2026-10-11: "CLUB OWNERS
   * CAN PLAY AND HAVE CHIPS SENT TO THEIR PLAYER WALLETS").
   *
   * For the four bank roles Distribute spends the Club Bank through
   * fn_club_bank_send, which credits whichever wallet it is asked to. It used
   * to be asked by ROLE - `canHoldAgentWallet(role) ? 'agent_wallet' :
   * 'player_wallet'` - so an owner (including the sender themselves, who is on
   * this list) could only ever be paid into their float, never into the wallet
   * they play from. A recipient holding both wallets now offers both.
   * Owner update 2026-10-15: agent sends honor the same wallet choice.
   */
  const distributeViaClubBank =
    ['owner', 'co_owner', 'admin', 'super_agent'].includes(userRole) || isUnionOwner;
  const [distributeWallet, setDistributeWallet] = useState<ClubBankRecipientWallet | null>(null);
  useEffect(() => {
    setDistributeWallet(null);
  }, [selectedRecipient]);
  const selfPlayerFunding =
    selectedRecipient === user?.id && (action === 'send' || !distributeViaClubBank);
  const distributeWallets: ClubBankRecipientWallet[] = selectedRecipientData
    ? clubBankRecipientWallets(selectedRecipientData.role).filter(
        (wallet) => !selfPlayerFunding || wallet === 'player_wallet'
      )
    : [];
  const distributeDestination: ClubBankRecipientWallet = selfPlayerFunding
    ? 'player_wallet'
    : selectedRecipientData
      ? clubBankDestinationFor(selectedRecipientData.role, distributeWallet)
      : 'player_wallet';
  // Each wallet the recipient holds, with its current balance (Dan 2026-10-15:
  // "AND IT SHOULD HAVE THERE CURRENT CHIP BALANCES AS WELL").
  const distributeBalances = useRecipientWalletBalances(clubId, selectedRecipientData?.id);

  // ── Keyboard navigation for tabs (Arrow Left/Right, Home/End) ──
  const tabNavRef = useRef<HTMLElement | null>(null);
  const handleTabKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const idx = Math.max(0, tabs.indexOf(action));
      const next =
        e.key === 'Home'
          ? tabs[0]
          : e.key === 'End'
            ? tabs[tabs.length - 1]
            : e.key === 'ArrowRight'
              ? tabs[(idx + 1) % tabs.length]
              : tabs[(idx - 1 + tabs.length) % tabs.length];
      if (!next) return;
      setAction(next);
      setMessage(null);
      // Focus the new tab button, found inside this tablist rather than
      // wherever document.querySelector happens to land first.
      const btn = tabNavRef.current?.querySelector<HTMLElement>(`#cashier-tab-${next}`);
      btn?.focus();
    },
    [tabs, action]
  );

  const showCashoutResult = (value: number, receipt: CashoutRequest) => {
    setCashoutNote('');
    setMessage({
      type: 'success',
      text:
        receipt.status === 'pending'
          ? `Cashout requested. ${chipFigure(value)} chips are held for review. Your invoice is available in Messenger.`
          : `This cashout is already ${receipt.status}. Check its invoice for details.`,
    });
    if (user?.id) void loadBalances(user.id);
    void loadPendingCashouts();
  };

  const submitCashout = async (value: number, start: CashoutStart<'cashout_request'>) => {
    if (!user?.id || !clubId) throw new Error('The Cashout Account Or Club Changed');
    assertCashoutStartCurrent(start);
    if (cashoutBusy.current) throw new Error('This Cashout Request Is Already Being Checked');
    cashoutBusy.current = true;
    try {
      const recovery = await recoverCashoutOperation(start);
      assertCashoutStartCurrent(start);
      const receipt = recovery.found ? recovery.result : await runCashoutOperation(start);
      assertCashoutStartCurrent(start);
      showCashoutResult(value, receipt);
    } finally {
      cashoutBusy.current = false;
    }
  };

  const handleAction = async (override?: {
    value?: number;
    recipientId?: string;
    destination?: ClubBankRecipientWallet;
  }) => {
    if (cashoutActionInFlight.current || cashoutBusy.current || transferBusy.current) return;
    // At a table, Buy-In and Cash-Out move no money here: both are done at the
    // table itself (atomic_table_buyin, and leaving the seat). There is no
    // amount to type, so go straight there.
    if (tableRouteOnly) {
      if (action === 'cashout')
        setMessage({ type: 'info', text: 'Leave The Table To Cash Out - Taking You There Now.' });
      navigate(`/table/${tableId}`);
      return;
    }
    const isTransfer = action === 'send';
    if (isTransfer && (!canSend || roleUnknown)) return;
    if (isTransfer) transferBusy.current = true;
    const owningView = transferView.current;
    const owningAuthority = authorityEpoch.current;
    const transferCurrent = () =>
      isMounted.current &&
      transferView.current === owningView &&
      authorityEpoch.current === owningAuthority;
    const cashoutActionToken = action === 'cashout' && !tableId ? Symbol('cashout-action') : null;
    if (cashoutActionToken) cashoutActionInFlight.current = cashoutActionToken;
    try {
      // A chip goes to two decimal places (club_members.chip_balance is
      // numeric(20,2)); parseChipAmount holds that rule, the exponent rule and
      // the ceiling. Cashouts have their own validator. The Mint tab alone
      // takes whole chips, checked in its branch below.
      /* THE TYPED TEXT IS ALWAYS READ (regression review 2026-10-10, G-01).
         The high-value Send confirm hands back the figure it showed, and this
         used to validate only String(override.value): "1e9" typed into the
         field became 1000000000 before parseChipAmount ever saw the spelling.
         The typed amount is now checked on its spelling here too, and must be
         the figure the dialog confirmed. */
      if (override?.value !== undefined && action !== 'cashout') {
        const typed = parseChipAmount(amount);
        if (!typed.ok) {
          setMessage({ type: 'error', text: typed.error });
          return;
        }
        if (typed.value !== override.value) {
          setMessage({ type: 'error', text: 'The Amount Changed. Confirm The Send Again' });
          return;
        }
      }
      const input = override?.value !== undefined ? String(override.value) : amount;
      const cashoutAmount = action === 'cashout' ? validateCashoutAmount(input) : null;
      const parsed = cashoutAmount
        ? cashoutAmount.ok
          ? { ok: true as const, value: cashoutAmount.amount }
          : cashoutAmount
        : parseChipAmount(input);
      if (!parsed.ok) {
        setMessage({ type: 'error', text: parsed.error });
        return;
      }
      const value = parsed.value;
      let cashoutStart: CashoutStart<'cashout_request'> | null = null;
      if (action === 'cashout' && !tableId) {
        const prepared = cashoutPreparations.get('request', 'cashout_request');
        if (!prepared || !preparationAmount.ok || preparationAmount.amount !== value) {
          if (isCashoutCurrent())
            setMessage({ type: 'error', text: 'Wait For This Cashout Request To Be Verified' });
          return;
        }
        try {
          cashoutStart = captureCashoutStart(prepared);
        } catch (error) {
          if (isCashoutCurrent()) setMessage({ type: 'error', text: safeErrorMessage(error) });
          return;
        }
      }
      // The confirmation modal captured what the user agreed to; use that rather
      // than re-reading live state that a realtime refresh may have changed.
      const recipientIdForAction = override?.recipientId ?? selectedRecipient;
      if (!user?.id) return;

      // A past verified hold remains recoverable if balance or settlement has
      // since changed. Only exact absence reaches the existing new-money gates.
      if (cashoutStart) {
        setIsProcessing(true);
        setMessage(null);
        try {
          const recovery = await recoverCashoutOperation(cashoutStart);
          assertCashoutStartCurrent(cashoutStart);
          if (recovery.found) {
            showCashoutResult(value, recovery.result);
            setAmount('');
            setIsProcessing(false);
            return;
          }
        } catch (error) {
          if (isCashoutStartCurrent(cashoutStart))
            setMessage({ type: 'error', text: safeErrorMessage(error) });
          if (isCashoutCurrent()) setIsProcessing(false);
          return;
        }
        setIsProcessing(false);
      }

      // Rate limit: block rapid successive actions (2s minimum)
      const now = Date.now();
      if (now - lastActionRef.current < RATE_LIMIT_MS) {
        setMessage({ type: 'error', text: 'Please wait before submitting another action' });
        return;
      }

      setIsProcessing(true);
      setMessage(null);

      // Cashout custody is validated atomically by its own transaction.
      // Settlement admission applies only to the other cashier actions.
      if (clubId && action !== 'cashout') {
        try {
          const lockResult = await checkSettlementLock(cashoutStart?.clubId ?? clubId);
          if (cashoutStart) assertCashoutStartCurrent(cashoutStart);
          if (lockResult.locked) {
            if (isMounted.current)
              setMessage({
                type: 'error',
                text: `Chip movements are frozen during settlement (${lockResult.reason || 'Monday 4AM payout in progress'}). Please try again after settlement completes.`,
              });
            if (isMounted.current) setIsProcessing(false);
            return;
          }
        } catch (e) {
          reportError(e, 'CashierPage');
          if (cashoutStart) {
            if (isCashoutStartCurrent(cashoutStart))
              setMessage({ type: 'error', text: safeErrorMessage(e) });
            if (isCashoutCurrent()) setIsProcessing(false);
            return;
          }
          // Preserve the existing behavior of unrelated cashier actions.
        }
      }

      try {
        if (action === 'send') {
          // ─── SEND CHIPS ───
          if (!recipientIdForAction) {
            if (isMounted.current) setMessage({ type: 'error', text: 'Please select a recipient' });
            if (isMounted.current) setIsProcessing(false);
            return;
          }
          // Stamp the rate limiter only once the submission is actually valid,
          // so a rejected attempt does not lock out the corrected retry.
          lastActionRef.current = now;

          const recipient = recipients.find((r) => r.id === recipientIdForAction);

          /**
           * ── SENDS COME OUT OF THE AGENT WALLET (Dan 2026-08-25, binding) ────
           *
           * "Any chips sent or claimed back transact from the Agent Wallet."
           *
           * This branch used to be a THIRD money path, and not one that obeyed
           * that sentence:
           *
           *   - it checked `balances.PLAYER.available`, the viewer's GLOBAL
           *     wallet, which has nothing to do with this club's chips;
           *   - ChipFlowService.agentToPlayer moved the agent's own PLAYER
           *     wallet, not agents.agent_wallet_balance (its own doc comment says
           *     so: "from their own PLAYER wallet");
           *   - ChipFlowService.clubToAgent moved the OWNER'S personal wallet,
           *     not clubs.chip_treasury, despite being named for the club bank;
           *   - none of the three carried an idempotency key, so a response lost
           *     on the way back was indistinguishable from a send that never
           *     happened, and the obvious retry sent a second time;
           *   - none of them asked whether the recipient was in the caller's
           *     downline, so the only scoping was the (broken) recipient list.
           *
           * It is now the same one call the Trade grid and the Wallet Cashier
           * make: fn_agent_wallet_send. One transaction, one chip_transactions
           * row, one op_id, a downline check before any money moves, and a ten
           * minute clawback window the Claim Back surfaces can act on.
           *
           * Owner update 2026-10-15: p_destination is the sender's explicit
           * choice, validated against the wallets the recipient holds.
           */
          if (myAgentWallet !== null && myAgentWallet < value) {
            if (isMounted.current)
              setMessage({
                type: 'error',
                text: `Insufficient chips in your agent wallet. Available: ${formatWalletChips(myAgentWallet)}`,
              });
            if (isMounted.current) setIsProcessing(false);
            return;
          }

          const resolvedForTransfer = (await resolveClubUUID(clubId!)) || clubId!;
          const sendArgs = {
            p_club_id: resolvedForTransfer,
            p_to_user_id: recipientIdForAction,
            p_amount: value,
            p_destination: override?.destination ?? distributeDestination,
            p_reason: 'Cashier Send',
          };
          const operation = await reserveCashierWalletOperation(
            user.id,
            resolvedForTransfer,
            'fn_agent_wallet_send',
            sendArgs
          );
          if (!operation)
            throw new Error('Transfer Identity Could Not Be Saved. No Request Was Submitted');
          if (!transferCurrent()) return;
          sendOpIdRef.current = operation.operationId;
          const { data: sendData, error: sendError } = await supabase.rpc('fn_agent_wallet_send', {
            ...sendArgs,
            p_op_id: sendOpIdRef.current,
          });
          if (sendError) throw sendError;
          const sendRes = (Array.isArray(sendData) ? sendData[0] : sendData) as {
            success?: boolean;
            error?: string;
            replayed?: boolean;
          } | null;
          // The RPC reports a refusal as { success: false, error }. The old path
          // had no result check at all, so a refusal printed "Sent 500 chips".
          if (!sendRes?.success) {
            // A definitive refusal moved nothing, so its journal entry closes.
            if (sendRes && sendRes.success === false) await clearCashierWalletOperation(operation);
            throw new Error(sendRes?.error || 'The Cashier Refused That Send');
          }

          await clearCashierWalletOperation(operation);
          // The money moved: always report it in the view that asked. Only a
          // changed club or page retires the message, never an authority
          // refresh, or the user sees nothing and sends a second time.
          if (!isMounted.current || transferView.current !== owningView) return;
          if (isMounted.current)
            setMessage({
              type: 'success',
              text: sendRes.replayed
                ? `That send had already gone through. ${chipFigure(value)} chips are with ${recipient?.username || 'them'}`
                : `Sent ${chipFigure(value)} chips to ${recipient?.username || 'them'} from your agent wallet`,
            });
          toast.success(
            `Sent ${chipFigure(value)} Chips To ${recipient?.username || 'Player'}`,
            undefined,
            undefined,
            operation.operationId
          );
          clearClubChipBalanceCache();
          setClubChipsNonce((n) => n + 1);
          loadBalances(user.id);
          loadUserContext(); // the agent wallet figure on screen just changed
          loadRecipients(true); // Force refresh — a send just changed recipient balances; skip the 60s cache
          setSelectedRecipient('');
          notifyWalletChange(user.id, value);
          notifyWalletChange(recipientIdForAction, value);
        } else if (action === 'mint') {
          // ─── MINT CHIPS ───
          // Whole chips, checked on the spelling: "100.00" is not how a whole
          // chip is typed, and 1.5 would be charged and credited as something
          // other than what this page said.
          if (!canMint || !standaloneMintClub) return;
          const whole = parseWholeChipAmount(input);
          if (!whole.ok || whole.value !== value) {
            if (isMounted.current)
              setMessage({ type: 'error', text: whole.ok ? 'Mint Whole Chips Only' : whole.error });
            if (isMounted.current) setIsProcessing(false);
            return;
          }
          /**
           * ONE MINT PATH (launch audit 2026-10-09, S-03). This tab used to go
           * through WalletService.mintChips -> /api/club-arena/mint-chips with
           * a fresh X-Idempotency-Key minted INSIDE every call, so a mint that
           * committed and lost its response was retried as a second mint. It
           * now makes the same call ChipMintModal makes: fn_mint_chips_from_
           * diamonds, which takes an advisory lock on p_op_id before deducting
           * anything and replays the original receipt for a key it has seen.
           * The key is held in mintOpIdRef across a failure and cleared only
           * when a mint lands or the amount changes. The union lock (a club in
           * a union cannot mint; only the union owner can) is the server's
           * rule and is not re-implemented here.
           *
           * The RPC prices in diamonds: chips x diamondsPerChip. The rate is a
           * whole number of diamonds per chip (useBridgeRate refuses anything
           * else), so whole chips always price to whole diamonds, and the
           * server's round(diamonds / rate, 2) is exactly the chips typed.
           */
          if (!mintRate) {
            if (isMounted.current)
              setMessage({
                type: 'error',
                text: mintRateFailed
                  ? 'Mint Rate Unavailable. Refresh To Try Again.'
                  : 'Reading Mint Rate. Try Again In A Moment.',
              });
            if (isMounted.current) setIsProcessing(false);
            return;
          }
          const diamondsRequired = value * mintRate;
          if (!Number.isSafeInteger(diamondsRequired) || diamondsRequired <= 0) {
            if (isMounted.current)
              setMessage({ type: 'error', text: 'That Mint Does Not Price To Whole Diamonds' });
            if (isMounted.current) setIsProcessing(false);
            return;
          }
          lastActionRef.current = now;
          if (!mintOpIdRef.current) mintOpIdRef.current = newOpId();
          try {
            const resolvedForMint = standaloneMintClub;
            const permission = await readCashierMintScope(resolvedForMint);
            if (!transferCurrent()) return;
            if (permission !== 'club') {
              setStandaloneMintClub(null);
              throw new Error('Mint Rights Could Not Be Verified');
            }
            const { data: mintData, error: mintError } = await supabase.rpc(
              'fn_mint_chips_from_diamonds',
              {
                p_club_id: resolvedForMint,
                p_diamonds: diamondsRequired,
                p_op_id: mintOpIdRef.current,
              }
            );
            if (!transferCurrent()) return;
            if (mintError) throw mintError;
            const mintRes = (Array.isArray(mintData) ? mintData[0] : mintData) as {
              success?: boolean;
              error?: string;
              replayed?: boolean;
              scope?: string;
              chips?: number;
            } | null;
            if (mintRes?.success !== true || mintRes.scope !== 'club')
              throw new Error(mintRes?.error || 'Mint Outcome Needs Verification');
            // Landed. The next press is a new mint, so it needs a new key.
            mintOpIdRef.current = null;
            const minted = Number(mintRes.chips) || value;
            const bank = 'Club Bank';
            if (isMounted.current)
              setMessage({
                type: 'success',
                text: mintRes.replayed
                  ? `That Mint Had Already Gone Through. ${chipFigure(minted)} Chips Are In The ${bank}`
                  : `Minted ${chipFigure(minted)} Chips Into The ${bank}`,
              });
          } catch (mintErr) {
            reportError(mintErr, 'CashierPage.mint');
            // The key is kept: the retry of this exact mint must present the
            // same p_op_id so the server replays instead of minting again.
            if (isMounted.current)
              setMessage({
                type: 'error',
                text: safeErrorMessage(mintErr, 'Minting Failed. Please Try Again.'),
              });
            if (isMounted.current) setIsProcessing(false);
            return;
          }
          loadBalances(user.id);
          masterBus.emit('BALANCE_UPDATED', { source: 'chip_mint', userId: user.id });
          notifyWalletChange(user.id, value);
        } else if (action === 'buyin') {
          // ─── TABLE BUY-IN ───
          // AUDIT P1-2 FIX: This Cashier action previously called lockForBuyIn
          // (WalletService → atomic_deduct_wallet_and_log, a REAL wallet debit)
          // and then merely navigated to the table — it never called
          // atomic_table_buyin, never inserted a table_seats row, and never
          // notified the engine. That debited the wallet with no corresponding
          // stack anywhere (orphaned debit) and forced the player to buy in a
          // SECOND time via the in-table BuyInModal. The premature debit and its
          // (misleading) chip_ledger write are removed: NO money moves in the
          // Cashier. The player is routed to the table, where the authoritative
          // in-table buy-in RPC (atomic_table_buyin) is the single point at which
          // funds move and a seat is atomically created.
          if (!tableId) {
            if (isMounted.current)
              setMessage({ type: 'error', text: 'No table selected for buy-in.' });
            if (isMounted.current) setIsProcessing(false);
            return;
          }
          navigate(`/table/${tableId}`);
        } else if (action === 'cashout') {
          // ─── CASH OUT ───
          // BUG-02 FIX: Two distinct flows:
          // 1) If at a table (tableId present) → unlock chips from table
          // 2) If no table → request-cashout API (escrow → agent approval)

          if (tableId) {
            // AUDIT M17: the Cashier used to move this money itself — it called
            // unlockFromTable with the amount the PLAYER TYPED, which credited the
            // wallet through a generic credit RPC with no offsetting debit
            // anywhere. There is no seat-stack decrement on that path at all; the
            // store only adjusted `locked` optimistically, client-side. It was
            // inert solely because RLS refused the credit, and it would have
            // become an unlimited mint the moment anyone widened that grant.
            //
            // This now mirrors the 'buyin' branch above exactly, and for the same
            // reason: NO money moves in the Cashier. The player is routed to the
            // table. CHIP CONTINUITY (2026-09-04): there is no partial cash-out
            // at a cash table any more - chips come off the felt only when the
            // player leaves, through the engine's leave path (which may hold
            // them for the stay clock). The only honest copy is "leave to cash
            // out".
            if (isMounted.current)
              setMessage({
                type: 'info',
                text: 'Leave The Table To Cash Out - Taking You There Now.',
              });
            navigate(`/table/${tableId}`);
          } else {
            if (!cashoutStart) throw new Error('The Cashout Start Could Not Be Verified');
            assertCashoutStartCurrent(cashoutStart);

            // Cashout debits club_members.chip_balance for THIS club
            // (fn_request_cashout), so it must be checked against the per-club
            // figure. balances.PLAYER.available is the GLOBAL wallet — using it
            // here let a player request a cashout the server always rejects, and
            // blocked one it would have allowed. Send is deliberately left on the
            // global figure because atomic_chip_transfer really does debit that.
            clearClubChipBalanceCache();
            const snapshot = await fetchClubChipBalances(user.id);
            assertCashoutStartCurrent(cashoutStart);
            const resolvedClub = await resolveClubUUID(clubId!);
            assertCashoutStartCurrent(cashoutStart);
            const available = snapshot === null ? null : (snapshot.get(resolvedClub) ?? 0);
            if (available === null) {
              if (isMounted.current)
                setMessage({ type: 'error', text: 'Still loading your club balance - try again.' });
              if (isMounted.current) setIsProcessing(false);
              return;
            }
            if (available < value) {
              if (isMounted.current)
                setMessage({
                  type: 'error',
                  text: `Insufficient chips in this club. Available: ${available !== null ? formatWalletChips(available) : 'unavailable'}`,
                });
              if (isMounted.current) setIsProcessing(false);
              return;
            }

            if (value >= 10000) {
              setCashoutConfirm({ show: true, value, start: cashoutStart });
              setIsProcessing(false);
              return;
            }

            // Stamp the rate limiter for this money action too. Moving the stamp
            // out of the top of handleAction (so a rejected submit no longer
            // locked out the retry) left cashout — the one path that actually
            // moves money from here — with no 2s throttle at all.
            lastActionRef.current = now;

            // Call CashoutService directly for unified audit logging, notifications, and DB RPC logic
            let cashoutFailed = false;
            try {
              if (!clubId) throw new Error('Club ID is missing');
              await submitCashout(value, cashoutStart);
              assertCashoutStartCurrent(cashoutStart);
            } catch (err: unknown) {
              cashoutFailed = true;
              if (isCashoutStartCurrent(cashoutStart)) {
                if (err instanceof CashoutRefusedError && err.code === 'P0001')
                  toast.warning(err.message, 15000);
                setMessage({
                  type: 'error',
                  text:
                    // Maintenance break refusal is definitive (2026-10-16).
                    platformFrozenMessage(err) ??
                    ((err instanceof Error ? err.message : String(err)) ||
                      'Cashout request failed.'),
                });
              }
            }
            // A failed cashout used to fall through to the blanket setAmount('')
            // below, wiping what the user typed while showing them an error they
            // are meant to retry.
            if (cashoutFailed) {
              if (isMounted.current) setIsProcessing(false);
              return;
            }
          }
        }
        setAmount('');
      } catch (error: unknown) {
        if (
          cashoutStart
            ? isCashoutStartCurrent(cashoutStart)
            : isTransfer
              ? transferCurrent()
              : isMounted.current
        )
          setMessage({
            type: 'error',
            text:
              // Maintenance break refusal is definitive (2026-10-16).
              platformFrozenMessage(error) ??
              ((error instanceof Error ? error.message : String(error)) ||
                'Transaction failed. Please try again.'),
          });
      }
      if (isMounted.current) setIsProcessing(false);
      startCooldown(); // Rate limit
    } finally {
      if (isTransfer) {
        transferBusy.current = false;
      }
      if (isMounted.current) setIsProcessing(false);
      if (cashoutActionToken && cashoutActionInFlight.current === cashoutActionToken) {
        cashoutActionInFlight.current = null;
      }
    }
  };

  // Process high-value cashout after ConfirmModal approval
  const processHighValueCashout = async (value: number) => {
    const start = cashoutConfirm.start;
    if (
      !user?.id ||
      !cashoutConfirm.show ||
      value !== cashoutConfirm.value ||
      !start ||
      !isCashoutStartCurrent(start)
    )
      return;
    // 2026-08-27: this path had no double-submit guard. setIsProcessing is
    // React state and applies after a render, so two taps on the confirm
    // modal inside one frame both reached the RPC (with, before today, two
    // different op ids). Same 2s ref limiter the non-modal cashout path
    // already stamps.
    const nowHV = Date.now();
    if (nowHV - lastActionRef.current < 2000) return;
    lastActionRef.current = nowHV;
    setCashoutConfirm({ show: false, value: 0 });
    setIsProcessing(true);
    try {
      // Confirmation is a new explicit observation of the original operation,
      // not a fresh payment intent. A different tab may have completed its hold.
      const recovery = await confirmCashoutOperation(start);
      assertCashoutStartCurrent(start);
      if (recovery.found) {
        showCashoutResult(value, recovery.result);
        setAmount('');
        setIsProcessing(false);
        return;
      }
      // Per-club figure: this is the high-value cashout path and the server
      // debits club_members.chip_balance.
      clearClubChipBalanceCache();
      const currentChips = await fetchClubChipBalances(user.id);
      assertCashoutStartCurrent(start);
      const currentClubUuid = clubId ? await resolveClubUUID(clubId) : null;
      assertCashoutStartCurrent(start);
      const available =
        currentChips === null || !currentClubUuid ? null : (currentChips.get(currentClubUuid) ?? 0);
      if (available === null || available < value) {
        if (isMounted.current)
          setMessage({
            type: 'error',
            text: `Insufficient chips in this club. Available: ${available !== null ? formatWalletChips(available) : 'unavailable'}`,
          });
        if (isMounted.current) setIsProcessing(false);
        return;
      }
      if (!clubId) {
        if (isMounted.current) setMessage({ type: 'error', text: 'Club ID is missing' });
        if (isMounted.current) setIsProcessing(false);
        return;
      }

      // Use CashoutService directly (same as normal cashout path) — no World Hub API dependency
      await submitCashout(value, start);
      assertCashoutStartCurrent(start);
      setAmount('');
    } catch (error: unknown) {
      if (isCashoutStartCurrent(start)) {
        if (error instanceof CashoutRefusedError && error.code === 'P0001')
          toast.warning(error.message, 15000);
        setMessage({
          type: 'error',
          text:
            (error instanceof Error ? error.message : String(error)) ||
            'Cashout failed. Please try again.',
        });
      }
    }
    if (isCashoutCurrent()) setIsProcessing(false);
    startCooldown();
  };

  // THE RATE IS A ROW (Dan 2026-09-07: 1 diamond = $0.01, 1 chip = $1.00).
  // The mint quote reads fn_ca_bridge_rate (mintRate above), the same function
  // fn_mint_chips_from_diamonds charges at. It used to print a literal 1 per
  // 100 chips left over from 2026-08-21, a hundredth of one percent of the
  // live price.
  const preset = [100, 500, 1000, 5000];

  const filteredTransactions = useMemo(
    () =>
      txFilter === 'all'
        ? transactions
        : txFilter === 'credit'
          ? transactions.filter((t) => t.type === 'credit')
          : txFilter === 'debit'
            ? transactions.filter((t) => t.type === 'debit')
            : transactions.filter((t) => t.category === txFilter),
    [transactions, txFilter]
  );

  // ─────────────────────────────────────────────────────────────────────────────
  // CSV EXPORT LOGIC
  // ─────────────────────────────────────────────────────────────────────────────
  /**
   * One CSV cell, quoted and de-weaponised.
   *
   * Only the description used to be quoted, and nothing was protected against
   * formula injection. Descriptions are partly attacker-controlled — they carry
   * usernames ("alice -> bob") and free-text transfer notes — so a value
   * beginning with = + - @ or a leading tab/CR is executed as a formula the
   * moment a club owner opens this audit trail in Excel or Sheets. Prefixing a
   * single quote is the standard neutralisation (OWASP CSV injection); it is
   * invisible in the spreadsheet and preserved in plain text.
   */
  const csvCell = (value: unknown): string => {
    let str = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
    return `"${str.replace(/"/g, '""')}"`;
  };

  const exportCSV = () => {
    if (filteredTransactions.length === 0) {
      // The History panel renders no {message} block, so this error was
      // invisible — Export on an empty filter looked like a dead button.
      setMessage({ type: 'error', text: 'No transactions to export' });
      toast.info('No transactions to export');
      return;
    }

    const headers = ['Date', 'Time', 'Type', 'Category', 'Amount', 'Wallet', 'Description'];
    const rows = filteredTransactions.map((tx) => {
      const date = new Date(tx.created_at).toLocaleDateString();
      const time = new Date(tx.created_at).toLocaleTimeString();
      const typeText =
        tx.type === 'credit' ? 'Credit' : tx.type === 'managed' ? 'Managed' : 'Debit';
      const categoryText =
        CATEGORY_LABELS[tx.category] ||
        (tx.category || tx.type || '').replace(/_/g, ' ').toUpperCase();

      return [date, time, typeText, categoryText, tx.amount, tx.wallet_type, tx.description || '']
        .map(csvCell)
        .join(',');
    });

    // CRLF per RFC 4180, and a BOM so Excel reads it as UTF-8 instead of
    // mangling every non-ASCII username in the audit trail.
    const csvContent = '\uFEFF' + [headers.map(csvCell).join(','), ...rows].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute(
      'download',
      `audit_trail_${txFilter}_${new Date().toISOString().split('T')[0]}.csv`
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    // Prevent blob URL memory leak — release after download triggers
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // ─────────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────────

  // No club in the URL: either we are still resolving one to redirect to, or
  // the user genuinely has no club. Previously this state fell through to the
  // main render, where every data effect had bailed and the skeleton never
  // cleared — an permanent loading page reachable from the table menu.
  if (!clubId) {
    return (
      <StandardContentLayout className={styles.page}>
        <CashierWorkspace
          title="Cashier"
          summary="Move Chips Between Your Club Wallets, Answer Chip Requests, Redeem Tickets And Check Every Ledger Entry."
          pill={hasNoClubs ? 'No Club' : 'Loading'}
          pillTone={hasNoClubs ? 'danger' : 'default'}
          className={styles.console}
        >
          <div className={styles.glass}>
            {hasNoClubs ? (
              <>
                <p className="sc-copy">
                  The Cashier Belongs To A Club - Chips Are Held Per Club, So There Is No Cashier
                  Until You Join One.
                </p>
                <button
                  type="button"
                  className={`${styles.wordAction} sc-ink--blue`}
                  onClick={() => navigate('/')}
                >
                  Find A Club
                </button>
              </>
            ) : (
              <p className={`${styles.loading} sc-copy sc-ink--muted`} aria-busy="true">
                Finding Your Club
              </p>
            )}
          </div>
        </CashierWorkspace>
      </StandardContentLayout>
    );
  }

  const Layout = embeddedClubId ? 'div' : StandardContentLayout;
  return (
    <Layout
      className={
        embeddedClubId ? styles.inlineTools : `${styles.page} arena-workspace arena-cashier`
      }
    >
      {!embeddedClubId && (
        <ArenaWorkspaceHeader
          area="cashier"
          title="Cashier"
          context={clubName}
          subtitle={
            !roleUnknown && ['agent', 'sub_agent', 'super_agent'].includes(userRole)
              ? undefined
              : 'Club Wallets'
          }
        />
      )}
      {/* ── Wallet Display: compact live balances using the cashier directory layout. ── */}
      {!embeddedClubId && user?.id && clubId && (
        <section className={`${styles.walletHeader} arena-case`} aria-label="Wallet Balances">
          <h2 className="arena-section-title">Wallet Balances</h2>
          <DynamicWallet
            cashierLedger
            showArtwork={false}
            actionClassName={styles.wordAction}
            refreshKey={walletRevision}
            userId={user.id}
            clubId={clubId}
            /**
             * WALLET SEPARATION LAW (Dan 2026-08-20). This is the CLUB
             * cashier — the screen for moving THIS club's chips. It used to
             * flip to the union panel whenever the viewer happened to own the
             * union, replacing Club Bank with Union Bank on the very screen
             * where a mint or a payout is authorised. Owning the union does
             * not make its treasury this club's balance. Union funds are
             * managed on the union's own surfaces; never here.
             */
            variant="club"
            // Dan 2026-08-23: which rows exist is the viewer's role, not a
            // second variant. A player sees one wallet here, an agent three,
            // and only owner/co-owner/admin/super agent see the Club Bank.
            role={userRole}
            // userRole starts at 'member' and hydrates from club_members. Until
            // it lands, normaliseRole reads it as 'player' and the panel would
            // show one row and then pop three more in underneath. The skeleton
            // holds instead.
            roleReady={!roleUnknown}
            onBuyDiamonds={() => navigate(withClubContext('/vip', clubId))}
            // Dan 2026-08-23: clicking Club Bank opens the Club Bank Cashier.
            // It opens the SAME modal here as it does in the lobby - an earlier
            // version routed to this page's own distribute tab, which meant the
            // row's own hint ("Tap For The Club Bank Cashier") described
            // something that did not happen.
            onOpenPlayerWallet={() => setShowPlayerWallet(true)}
            onOpenPromoWallet={() => setActiveCashier('promo_wallet')}
            onOpenAgentWallet={() => setActiveCashier('agent_wallet')}
            onOpenClubBank={() => setActiveCashier('club_bank')}
            onOpenBBJ={() => clubId && navigate(`/clubs/${clubId}/jackpot`)}
          />
          {/* "Get Chips" (diamonds -> chips) REMOVED 2026-08-19.
              Chips can NEVER be bought with diamonds — product rule, Dan.
              Diamonds are the global purchasable currency; chips are per-club
              gambling balance and the two must never convert. The endpoint now
              returns 410 and the underlying RPCs have EXECUTE revoked from
              every application role, so this was the last of three layers.
              Do not reinstate without an explicit product decision. */}
        </section>
      )}

      {/* Club Bank Cashier — the same modal the lobby opens. Role-gated inside,
          and gated again by fn_can_use_club_bank on every read and write. */}
      {clubId && (
        <>
          <WalletCashierModal
            isOpen={!!activeCashier}
            onClose={() => setActiveCashier(null)}
            clubId={clubId}
            role={userRole}
            walletType={activeCashier || DEFAULT_CASHIER_WALLET}
          />
          <PlayerWalletModal
            isOpen={showPlayerWallet}
            onClose={() => setShowPlayerWallet(false)}
            clubId={clubId}
          />
        </>
      )}

      <CashierWorkspace
        inline={Boolean(embeddedClubId)}
        hasVisibleTitle
        title="Cashier"
        summary="Move Chips Between Your Club Wallets, Answer Chip Requests, Redeem Tickets And Check Every Ledger Entry."
        context={titleCase(clubName || 'Club Wallet')}
        pill="Manual"
        className={styles.console}
      >
        <div className={styles.glass}>
          {/* Loading context skeleton — shown INSIDE content area, NOT blocking tabs/nav */}

          {/* ── Club context bar — which club's cashier, with multi-club switcher ── */}
          {!embeddedClubId && clubId && <CashierClubSwitcher clubId={clubId} clubName={clubName} />}
          {!embeddedClubId && (
            <>
              <CashierPendingOperations
                actionClassName={styles.wordAction}
                key={`${user?.id}:${clubId}`}
                userId={user?.id}
                clubId={clubId || null}
              />

              <CashierConservationReport
                key={`${user?.id}:${clubId}:${userRole}`}
                userId={user?.id}
                clubId={clubId || null}
                role={userRole}
                ready={!roleUnknown}
                getAuthorityEpoch={() => authorityEpoch.current}
                actionClassName={styles.wordAction}
              />
            </>
          )}

          {/* Action Tabs */}
          {/* No tab set while the role is unknown: an owner whose role read
            failed must not be handed the player tabs (P-01). */}
          {!contextError && (
            <nav
              ref={tabNavRef}
              className={`${styles.tabNav} arena-switch`}
              role="tablist"
              aria-label={embeddedClubId ? 'Wallet Operations' : 'Cashier Actions'}
              aria-busy={roleUnknown || undefined}
              onKeyDown={handleTabKeyDown}
            >
              {tabs.map((act) => (
                <button
                  key={act}
                  id={`cashier-tab-${act}`}
                  role="tab"
                  tabIndex={action === act ? 0 : -1}
                  aria-selected={action === act}
                  aria-controls={
                    action === act && !roleUnknown ? `cashier-panel-${act}` : undefined
                  }
                  className={`${styles.tab} ${action === act ? 'sc-ink--blue' : 'sc-ink--muted'}`}
                  onClick={() => {
                    setAction(act);
                    setMessage(null);
                  }}
                >
                  {tabLabels[act]}
                </button>
              ))}
            </nav>
          )}

          {/* Financial Quick Links — visible to owners/admins/agents */}
          {canSend && clubId && (
            <div className={styles.quickLinks}>
              {/* These were raw <a href="/clubs/..."> tags. The app mounts under
                basename="/hub/club-arena" (main.tsx), and a plain href is NOT
                basename-aware — so every one of them resolved to
                smarter.poker/clubs/<id>/disputes, a path that does not exist.
                All three chips were dead links to routes that were present and
                working the whole time.
                react-router's navigate() applies the basename, and it keeps the
                SPA mounted instead of triggering a full document load that drops
                the realtime subscriptions this page opens. Same pattern already
                used for the jackpot link above. */}
              <button
                type="button"
                onClick={() => clubId && navigate(`/clubs/${clubId}/disputes`)}
                className={`${styles.quickLink} sc-ink--blue`}
              >
                Disputes
              </button>
              <button
                type="button"
                onClick={() => clubId && navigate(`/clubs/${clubId}/financials`)}
                className={`${styles.quickLink} sc-ink--blue`}
              >
                Financials
              </button>
            </div>
          )}

          {/* Agent Promo Panel — visible to agents only */}
          {(userRole === 'agent' || userRole === 'super_agent' || userRole === 'sub_agent') &&
            clubId &&
            user?.id && (
              <AgentPromoPanel
                actionClassName={styles.wordAction}
                clubId={clubId}
                userId={user.id}
                role={userRole}
                onDistribute={() => loadBalances(user.id)}
              />
            )}

          {/* Context Loading Skeleton — shown inside content while role/union data loads */}
          {loadingContext && (
            <p className={`${styles.loading} sc-copy sc-ink--muted`} aria-busy="true">
              Loading Your Cashier
            </p>
          )}

          {/* The role read failed: say so, offer Retry, render no money panel. */}
          {contextError && !loadingContext && (
            <p className="sc-copy sc-ink--red" role="alert">
              {contextError}{' '}
              <button type="button" className={styles.wordInline} onClick={retryUserContext}>
                Retry
              </button>
            </p>
          )}

          {/* ═══ SEND CHIPS ═══ */}
          {/* `canSend` guard added: `action` defaults to 'send', so a plain player
            — who has no Send tab at all — was shown a fully rendered Send Chips
            panel with a permanently empty recipient dropdown. */}
          {action === 'send' && canSend && !roleUnknown && (
            <section
              className={`${styles.panel} arena-case`}
              id="cashier-panel-send"
              role="tabpanel"
              aria-labelledby="cashier-tab-send"
            >
              <h2 className={`${styles.panelTitle} sc-ink--silver`}>Send Chips</h2>
              <div className={styles.stack}>
                {/* Names the ACCOUNT and the SCOPE, both of which this line used to
                  get wrong: it said "your wallet" (it is the agent wallet) and it
                  described the recipients by role when the real rule is the
                  downline. Staff see everyone; the three agent roles see their
                  downline and their downline agents' downlines, nobody else. */}
                <div className="sc-copy">
                  Send Chips From Your Agent Wallet To{' '}
                  {isClubStaff(userRole) || isUnionOwner
                    ? 'Anyone In This Club'
                    : 'Your Downline, And Their Downlines'}
                  . You Can Claim A Send Back For Ten Minutes.
                </div>

                {/* Recipient Select */}
                <div className={styles.formGroup}>
                  <label className="sc-label sc-ink--blue" htmlFor="cashier-send-search">
                    Send To
                  </label>
                  <input
                    id="cashier-send-search"
                    ref={recipientSearchRef}
                    type="search"
                    placeholder="Search Name, Number, Handle, Or Role..."
                    className={styles.input}
                    style={{ marginBottom: '8px' }}
                    value={recipientSearch}
                    onChange={(e) => setRecipientSearch(e.target.value)}
                    aria-label="Search Recipients"
                  />
                  {recipientSearch && (
                    <button
                      type="button"
                      className={styles.searchClear}
                      onClick={() => {
                        setRecipientSearch('');
                        recipientSearchRef.current?.focus();
                      }}
                    >
                      Clear Search
                    </button>
                  )}
                  <p className="sc-copy sc-ink--muted" role="status">
                    {filteredRecipients
                      .filter((row) => row.id !== user?.id || holdsPlayerWallet(row.role))
                      .length.toLocaleString()}{' '}
                    Results
                  </p>
                  {selectedRecipientData && (
                    <section
                      className={styles.recipientContext}
                      aria-label="Selected Player Wallet Context"
                    >
                      <strong>{selectedRecipientData.username}</strong>
                      <span>Player Wallet: {formatWalletChips(selectedRecipientData.balance)}</span>
                      <span>Destination: {SEND_DESTINATION_LABELS[distributeDestination]}</span>
                      {canHoldAgentWallet(selectedRecipientData.role) && (
                        <span>The Player Wallet Above Is Separate From Their Agent Wallet.</span>
                      )}
                    </section>
                  )}
                  {loadingRecipients ? (
                    <p className={`${styles.loading} sc-copy sc-ink--muted`} aria-busy="true">
                      Loading Recipients
                    </p>
                  ) : (
                    <select
                      className={styles.select}
                      value={selectedRecipient}
                      onChange={(e) => setSelectedRecipient(e.target.value)}
                      aria-label="Send To Recipient"
                    >
                      <option value="">Select Recipient</option>
                      {/* Agents may fund their own player wallet. */}
                      {filteredRecipients
                        .filter((r) => r.id !== user?.id || holdsPlayerWallet(r.role))
                        .map((r) => {
                          const isAgent = ['agent', 'super_agent', 'sub_agent'].includes(r.role);
                          const roleTag =
                            r.role === 'owner'
                              ? 'Owner'
                              : r.role === 'co_owner'
                                ? 'Co-Owner'
                                : r.role === 'admin'
                                  ? 'Admin'
                                  : r.role === 'super_agent'
                                    ? 'SA'
                                    : r.role === 'agent'
                                      ? 'AGT'
                                      : r.role === 'sub_agent'
                                        ? 'SUB'
                                        : '';
                          const commInfo =
                            isAgent && r.commissionRate
                              ? ` ${(r.commissionRate * 100).toFixed(1)}%`
                              : '';
                          const typeInfo = isAgent ? (r.isPrepaid ? ' PP' : ' CR') : '';
                          return (
                            <option key={r.id} value={r.id}>
                              {roleTag ? `[${roleTag}${commInfo}${typeInfo}] ` : ''}
                              {r.username} (Bal: {formatWalletChips(r.balance)})
                            </option>
                          );
                        })}
                    </select>
                  )}
                </div>

                {distributeWallets.length > 1 && (
                  <div
                    className={styles.presetGrid}
                    role="radiogroup"
                    aria-label="Recipient Wallet"
                  >
                    {distributeWallets.map((wallet) => (
                      <button
                        key={wallet}
                        type="button"
                        role="radio"
                        aria-checked={distributeDestination === wallet}
                        className={styles.presetBtn}
                        disabled={isProcessing}
                        onClick={() => setDistributeWallet(wallet)}
                      >
                        {walletOptionLabel(
                          SEND_DESTINATION_LABELS[wallet],
                          distributeBalances,
                          wallet
                        )}
                      </button>
                    ))}
                  </div>
                )}

                <div className={styles.formGroup}>
                  <label className="sc-label sc-ink--blue" htmlFor="cashier-send-amount">
                    Amount
                  </label>
                  <input
                    id="cashier-send-amount"
                    aria-invalid={amountInvalid}
                    aria-describedby={amountInvalid ? 'cashier-amount-validation' : undefined}
                    className={styles.input}
                    type="text"
                    placeholder="0"
                    value={formatCashierAmountInput(amount)}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setAmount(cashierAmountInputValue(e.target.value))
                    }
                    min={0.01}
                    step={0.01}
                    max={MAX_CHIP_AMOUNT}
                    inputMode="decimal"
                  />
                  {amountFeedback}
                </div>

                {/* Quick amounts */}
                <div className={styles.presetGrid} role="group" aria-label="Send Amount Presets">
                  {preset.map((val) => (
                    <button
                      key={val}
                      className={styles.presetBtn}
                      onClick={() => setAmount(val.toString())}
                    >
                      {chipFigure(val)}
                    </button>
                  ))}
                  {/* Max is the AGENT WALLET, because that is the account
                    fn_agent_wallet_send debits. It used to prefill the global
                    player wallet, which for most staff is a completely different
                    (usually larger) number, so Max produced an amount the server
                    refused every time. Disabled until the figure is known rather
                    than offering a confident 0. */}
                  <button
                    className={styles.presetBtn}
                    disabled={myAgentWallet === null}
                    onClick={() => myAgentWallet !== null && setAmount(String(myAgentWallet))}
                  >
                    Max
                  </button>
                </div>

                {/* Preview. The "before" figure is the AGENT WALLET, the account
                  this send debits - it quoted the global player wallet, so the
                  two lines described a movement between two accounts neither of
                  which was involved. Suppressed entirely while the float is
                  unknown rather than projecting a subtraction from nothing. */}
                {selectedRecipientData && typedChips !== null && myAgentWallet !== null && (
                  <div className={styles.rows}>
                    <div className={styles.row}>
                      <span className="sc-label sc-ink--blue">Your Agent Wallet</span>
                      <span className={`${styles.value} sc-ink--silver`}>
                        {formatWalletChips(myAgentWallet)} →{' '}
                        {formatWalletChips(chipCents(Math.max(0, myAgentWallet - typedChips)))}
                      </span>
                    </div>
                    <div className={styles.row}>
                      <span className="sc-label sc-ink--blue">
                        {selectedRecipientData.username}
                      </span>
                      <span className={`${styles.value} sc-ink--silver`}>
                        {distributeDestination === 'agent_wallet'
                          ? `Agent Wallet Receives ${chipFigure(typedChips)} Chips`
                          : `${formatWalletChips(selectedRecipientData.balance)} → ${formatWalletChips(chipCents(selectedRecipientData.balance + typedChips))}`}
                      </span>
                    </div>
                    <div className={styles.row}>
                      <span className="sc-label sc-ink--blue">Claim Back Window</span>
                      <span className={`${styles.value} sc-ink--silver`}>Ten Minutes</span>
                    </div>
                  </div>
                )}

                {message && !duplicateAmountMessage && (
                  <div
                    className={`sc-copy ${message.type === 'success' ? 'sc-ink--green' : message.type === 'error' ? 'sc-ink--red' : ''}`}
                  >
                    {formatPopupText(message.text)}
                  </div>
                )}

                <button
                  type="button"
                  className={`${styles.wordAction} sc-ink--white`}
                  aria-label={`Send ${amount || '0'} Chips To Selected Recipient`}
                  onClick={(event) => {
                    // The spelling rule, never parseFloat (G-01): "1e9" is
                    // refused here, not turned into a billion-chip confirm.
                    const parsed = parseChipAmount(amount);
                    if (!parsed.ok) {
                      setMessage({ type: 'error', text: parsed.error });
                      return;
                    }
                    const value = parsed.value;
                    if (value >= 10000 && selectedRecipientData) {
                      sendDialogTriggerRef.current = event.currentTarget;
                      setSendConfirm({
                        show: true,
                        value,
                        recipientId: selectedRecipient,
                        recipientName: selectedRecipientData.username,
                        destination: distributeDestination,
                      });
                    } else {
                      handleAction();
                    }
                  }}
                  disabled={isProcessing || cooldown > 0 || !amount || !selectedRecipient}
                >
                  {isProcessing ? 'Processing...' : 'Confirm Send'}
                </button>
              </div>
            </section>
          )}

          {/* ═══ DISTRIBUTE CHIPS ═══ */}
          {action === 'distribute' && canDistribute && !roleUnknown && (
            <section
              className={`${styles.panel} arena-case`}
              id="cashier-panel-distribute"
              role="tabpanel"
              aria-labelledby="cashier-tab-distribute"
            >
              <h2 className={`${styles.panelTitle} sc-ink--silver`}>Distribute Chips</h2>
              <div className={styles.stack}>
                <div className="sc-copy">
                  {['owner', 'co_owner', 'admin', 'super_agent'].includes(userRole) || isUnionOwner
                    ? 'Distribute Chips Directly To Players Or Agents From The Club Bank. Each Distribution Is Logged With A Full Audit Trail.'
                    : 'Distribute Chips To Your Downline From Your Agent Wallet. Each Distribution Is Logged With A Full Audit Trail.'}
                </div>

                {/* Player Selector */}
                <div className={styles.formGroup}>
                  <label className="sc-label sc-ink--blue" htmlFor="cashier-distribute-search">
                    Recipient
                  </label>
                  <input
                    id="cashier-distribute-search"
                    ref={recipientSearchRef}
                    type="search"
                    placeholder="Search Name, Number, Handle, Role, Or You..."
                    className={styles.input}
                    style={{ marginBottom: '8px' }}
                    value={recipientSearch}
                    onChange={(e) => setRecipientSearch(e.target.value)}
                    aria-label="Search Distribute Recipients"
                  />
                  {recipientSearch && (
                    <button
                      type="button"
                      className={styles.searchClear}
                      onClick={() => {
                        setRecipientSearch('');
                        recipientSearchRef.current?.focus();
                      }}
                    >
                      Clear Search
                    </button>
                  )}
                  <p className="sc-copy sc-ink--muted" role="status">
                    {filteredRecipients.length.toLocaleString()} Results
                  </p>
                  {selectedRecipientData && (
                    <section
                      className={styles.recipientContext}
                      aria-label="Selected Player Wallet Context"
                    >
                      <strong>{selectedRecipientData.username}</strong>
                      <span>Player Wallet: {formatWalletChips(selectedRecipientData.balance)}</span>
                      <span>Destination: {SEND_DESTINATION_LABELS[distributeDestination]}</span>
                      {distributeDestination !== 'player_wallet' && (
                        <span>
                          The Player Wallet Above Is Separate From Their{' '}
                          {SEND_DESTINATION_LABELS[distributeDestination]}.
                        </span>
                      )}
                    </section>
                  )}
                  {distributeWallets.length > 1 && (
                    <div
                      className={styles.presetGrid}
                      role="radiogroup"
                      aria-label="Distribute Into Which Wallet"
                    >
                      {distributeWallets.map((wallet) => (
                        <button
                          key={wallet}
                          type="button"
                          role="radio"
                          aria-checked={distributeDestination === wallet}
                          className={`${styles.presetBtn} ${distributeDestination === wallet ? 'sc-ink--blue' : 'sc-ink--muted'}`}
                          onClick={() => setDistributeWallet(wallet)}
                        >
                          {walletOptionLabel(
                            `Into ${SEND_DESTINATION_LABELS[wallet]}`,
                            distributeBalances,
                            wallet
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                  {loadingRecipients ? (
                    <p className={`${styles.loading} sc-copy sc-ink--muted`} aria-busy="true">
                      Loading Recipients
                    </p>
                  ) : (
                    <select
                      className={styles.select}
                      value={selectedRecipient}
                      onChange={(e) => setSelectedRecipient(e.target.value)}
                      aria-label="Distribute To Player"
                    >
                      <option value="">Select Player...</option>
                      {filteredRecipients.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.id === user?.id ? '(You) ' : ''}
                          {r.username} ({enumToTitleCase(r.role)}) - {formatWalletChips(r.balance)}{' '}
                          Chips
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                {/* Amount */}
                <div className={styles.formGroup}>
                  <label className="sc-label sc-ink--blue" htmlFor="cashier-distribute-amount">
                    Amount
                  </label>
                  <input
                    id="cashier-distribute-amount"
                    aria-invalid={amountInvalid}
                    aria-describedby={amountInvalid ? 'cashier-amount-validation' : undefined}
                    className={styles.input}
                    type="text"
                    placeholder="Enter Chip Amount"
                    value={formatCashierAmountInput(amount)}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setAmount(cashierAmountInputValue(e.target.value))
                    }
                    min={0.01}
                    step={0.01}
                    max={MAX_CHIP_AMOUNT}
                    inputMode="decimal"
                  />
                  {amountFeedback}
                </div>

                {message && !duplicateAmountMessage && (
                  <div
                    className={`sc-copy ${message.type === 'success' ? 'sc-ink--green' : message.type === 'error' ? 'sc-ink--red' : ''}`}
                  >
                    {formatPopupText(message.text)}
                  </div>
                )}

                {/* Execute Button */}
                <button
                  className={`${styles.wordAction} sc-ink--white`}
                  disabled={isProcessing || cooldown > 0 || !selectedRecipient || !amount}
                  onClick={async () => {
                    const parsed = parseChipAmount(amount);
                    if (!parsed.ok) {
                      setMessage({ type: 'error', text: parsed.error });
                      return;
                    }
                    const value = parsed.value;
                    if (!user?.id || !selectedRecipient) return;
                    if (transferBusy.current || roleUnknown || !canDistribute) return;
                    const owningView = transferView.current;
                    const owningAuthority = authorityEpoch.current;
                    const transferCurrent = () =>
                      isMounted.current &&
                      transferView.current === owningView &&
                      authorityEpoch.current === owningAuthority;

                    // DISTRIBUTE RATE LIMIT — prevent rapid-fire distributions (10s cooldown)
                    const now = Date.now();
                    const elapsed = now - lastDistributeRef.current;
                    if (elapsed < DISTRIBUTE_RATE_LIMIT_MS) {
                      const waitSec = Math.ceil((DISTRIBUTE_RATE_LIMIT_MS - elapsed) / 1000);
                      setMessage({
                        type: 'error',
                        text: `Please wait ${waitSec}s before distributing again`,
                      });
                      return;
                    }

                    transferBusy.current = true;
                    setIsProcessing(true);
                    setMessage(null);

                    // SETTLEMENT FREEZE CHECK — Block distributions during settlement
                    if (clubId) {
                      try {
                        const lockResult = await checkSettlementLock(clubId);
                        if (lockResult.locked) {
                          if (isMounted.current)
                            setMessage({
                              type: 'error',
                              text: `Chip movements are frozen during settlement (${lockResult.reason || 'settlement in progress'}). Please try again after settlement completes.`,
                            });
                          transferBusy.current = false;
                          if (isMounted.current) setIsProcessing(false);
                          return;
                        }
                      } catch (e) {
                        reportError(e, 'CashierPage');
                        // Non-blocking: if settlement check fails, allow the action to proceed
                      }
                    }

                    try {
                      /**
                       * THE TAB NOW DOES WHAT ITS OWN COPY SAYS (audit 2026-08-27).
                       *
                       * The card reads "Distribute Chips ... From The Club Bank",
                       * but this called the distribute-promo World Hub route,
                       * whose RPC (transfer_promo_agent_to_player) debits
                       * club_members.promo_balance - a pool that is zero for
                       * every member in production and that nothing funds. The
                       * tab has NEVER moved a chip: zero ledger rows of that
                       * type exist.
                       *
                       * It now routes by the caller's role onto the two
                       * canonical RPCs. The four bank roles spend the CLUB BANK
                       * (fn_club_bank_send - self-send permitted there, which is
                       * how an owner funds their own float); an agent spends
                       * their AGENT WALLET (fn_agent_wallet_send, downline
                       * enforced server-side). Both derive the destination from
                       * the recipient's role and write one ledger row.
                       * promoOpIdRef is the page's per-INTENT key: held across a
                       * failed attempt, rotated when the inputs change.
                       */
                      const resolvedForDistribute =
                        (await resolveClubUUID(clubId || '')) || clubId || '';
                      const recipientRow = recipients.find((r) => r.id === selectedRecipient);
                      const viaClubBank = distributeViaClubBank;
                      const transferAction = viaClubBank
                        ? 'fn_club_bank_send'
                        : 'fn_agent_wallet_send';
                      const distArgs = {
                        p_club_id: resolvedForDistribute,
                        p_to_user_id: selectedRecipient,
                        p_amount: value,
                        // The wallet chosen above, out of the ones this
                        // recipient holds (distributeDestination).
                        p_destination: distributeDestination,
                        p_reason: viaClubBank
                          ? 'Distributed From The Club Bank'
                          : 'Distributed From The Agent Wallet',
                      };
                      const operation = await reserveCashierWalletOperation(
                        user.id,
                        resolvedForDistribute,
                        transferAction,
                        distArgs
                      );
                      if (!operation)
                        throw new Error(
                          'Transfer Identity Could Not Be Saved. No Request Was Submitted'
                        );
                      if (!transferCurrent()) return;
                      promoOpIdRef.current = operation.operationId;
                      const { data: distData, error: distError } = await supabase.rpc(
                        transferAction,
                        {
                          ...distArgs,
                          p_op_id: promoOpIdRef.current,
                        }
                      );
                      if (distError) throw distError;
                      const distRes = (Array.isArray(distData) ? distData[0] : distData) as {
                        success?: boolean;
                        error?: string;
                      } | null;
                      if (!distRes?.success) {
                        // A definitive refusal moved nothing; its journal entry closes.
                        if (distRes && distRes.success === false)
                          await clearCashierWalletOperation(operation);
                        throw new Error(distRes?.error || 'The Cashier Refused That Distribution');
                      }
                      await clearCashierWalletOperation(operation);
                      // The money moved: report it unless the view itself changed.
                      if (!isMounted.current || transferView.current !== owningView) return;
                      const recipient = recipientRow;
                      toast.success(
                        `Distributed ${chipFigure(value)} Chips To ${recipient?.username || 'Player'}`,
                        undefined,
                        undefined,
                        operation.operationId
                      );
                      clearClubChipBalanceCache();
                      setClubChipsNonce((n) => n + 1);
                      if (isMounted.current)
                        setMessage({
                          type: 'success',
                          text: `Distributed ${chipFigure(value)} chips to ${recipient?.username || 'player'}`,
                        });
                      masterBus.emit('CHIPS_DISTRIBUTED', {
                        clubId: resolvedForDistribute || clubId || '',
                        amount: value,
                        userId: selectedRecipient,
                      });

                      // chip_ledger narration REMOVED (2026-08-15): server-owned
                      // now; the distribution RPC writes wallet_transactions.
                      setAmount('');
                      setSelectedRecipient('');
                      loadBalances(user.id);
                      loadRecipients(true); // Force refresh — distribution just changed recipient balances
                      // Notify both sender and recipient for cross-page sync
                      notifyWalletChange(user.id, value);
                      notifyWalletChange(selectedRecipient, value);
                      startCooldown();
                      lastDistributeRef.current = Date.now();
                    } catch (err: unknown) {
                      // The live RPCs (fn_club_bank_send / fn_agent_wallet_send)
                      // return a sentence in `error`. The substring remaps that
                      // used to sit here ('Rate limit', 'Insufficient promo',
                      // 'Player not found', 'Agent not found') belonged to the
                      // removed promo route and could relabel a club-bank
                      // refusal as a promo one. The server's reason is printed.
                      const msg =
                        // Maintenance break refusal is definitive (2026-10-16).
                        platformFrozenMessage(err) ??
                        ((err instanceof Error ? err.message : String(err)) ||
                          'Distribution failed');
                      if (transferCurrent()) setMessage({ type: 'error', text: msg });
                    } finally {
                      transferBusy.current = false;
                      if (isMounted.current) setIsProcessing(false);
                    }
                  }}
                >
                  {isProcessing
                    ? 'Distributing...'
                    : cooldown > 0
                      ? `Wait ${cooldown}s`
                      : `Distribute ${typedChips !== null ? chipFigure(typedChips) : '0'} Chips`}
                </button>
              </div>
            </section>
          )}

          {/* ═══ BUY-IN / CASH-OUT / MINT ═══ */}
          {(action === 'buyin' || action === 'cashout' || action === 'mint') && !roleUnknown && (
            <section
              className={`${styles.panel} arena-case`}
              id={`cashier-panel-${action}`}
              role="tabpanel"
              aria-labelledby={`cashier-tab-${action}`}
            >
              <h2 className={`${styles.panelTitle} sc-ink--silver`}>
                {action === 'cashout' && cashoutConfirmationVisible
                  ? 'Escrow Verification'
                  : action === 'buyin'
                    ? 'Table Buy-In'
                    : action === 'cashout'
                      ? 'Cash Out'
                      : 'Mint Chips'}
              </h2>
              {action === 'cashout' && cashoutConfirmationVisible ? (
                <div className={styles.stack}>
                  <h3 className={`${styles.subTitle} sc-ink--silver`}>
                    Security Verification Required
                  </h3>
                  <p className="sc-copy">
                    You Are Requesting A High-Value Cashout Of{' '}
                    <strong className="sc-ink--blue">
                      {chipFigure(cashoutConfirm.value)} Chips
                    </strong>
                    .<br />
                    This Amount Triggers Our Mandatory Escrow Protocols To Ensure Player Security.
                  </p>

                  {/* These three rows previously rendered "Anti-Money Laundering
                    (AML) Check Passed" and "Identity Verification Confirmed"
                    with green ticks, hardcoded. No AML or identity check is
                    performed here or in cashoutService.requestCashout — the app
                    was asserting a compliance result it had never computed, at
                    the exact moment of a large withdrawal. Replaced with what
                    actually happens to the request. The ink carries the state
                    (green done, gold still to come); no tick glyph, no icon box. */}
                  <div className={styles.rows}>
                    <div className={styles.row}>
                      <span className="sc-copy sc-ink--green">
                        Request Amount Confirmed Against Your Club Balance
                      </span>
                    </div>
                    <div className={styles.row}>
                      <span className="sc-copy sc-ink--blue">
                        Chips Will Be Held After You Confirm This Request
                      </span>
                    </div>
                    <div className={styles.row}>
                      <span className="sc-copy sc-ink--blue">
                        Club Agent Review Follows The Verified Hold
                      </span>
                    </div>
                  </div>

                  <div className={styles.wordRow}>
                    <button
                      className={`${styles.wordAction} sc-ink--silver`}
                      onClick={() => {
                        cashoutPreparations.invalidate();
                        setCashoutConfirm({ show: false, value: 0 });
                      }}
                      disabled={isProcessing}
                    >
                      Cancel
                    </button>
                    <button
                      className={`${styles.wordAction} sc-ink--white`}
                      onClick={() => processHighValueCashout(cashoutConfirm.value)}
                      disabled={
                        isProcessing || !isCashoutStartCurrent(cashoutConfirm.start ?? null)
                      }
                    >
                      {isProcessing ? 'Processing...' : 'Confirm Secure Cashout'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className={styles.stack}>
                  {action === 'cashout' && !tableId && clubId && (
                    <PromoPlayThroughProgress clubId={clubId} />
                  )}
                  {action === 'cashout' && cashoutPreparations.error && (
                    <p className="sc-copy sc-ink--red" role="status">
                      {cashoutPreparations.error}{' '}
                      <button
                        type="button"
                        className={styles.wordInline}
                        onClick={cashoutPreparations.invalidate}
                      >
                        Refresh
                      </button>
                    </p>
                  )}
                  {/* U-02 FIX: Show pending cashouts when on cashout tab */}
                  {action === 'cashout' &&
                    pendingCashoutScope.current?.() &&
                    pendingCashoutError && (
                      <p className="sc-copy sc-ink--red" role="status">
                        Pending Cashouts Are Unavailable.{' '}
                        <button
                          type="button"
                          className={styles.wordInline}
                          onClick={() => void loadPendingCashouts()}
                        >
                          Refresh
                        </button>
                      </p>
                    )}
                  {action === 'cashout' && visiblePendingCashouts.length > 0 && (
                    <div className={styles.rows}>
                      <span className="sc-label sc-ink--blue">Pending Cashouts</span>
                      {visiblePendingCashouts.map((pc) => (
                        <div key={pc.id} className={styles.row}>
                          <span className={`${styles.value} sc-ink--silver`}>
                            {chipFigure(pc.amount)} Chips
                          </span>
                          <span className="sc-label sc-ink--blue">
                            {pc.status === 'pending' ? 'Awaiting Agent' : 'Processing'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Open full CashoutRequestModal for premium step-tracker experience */}
                  {action === 'cashout' && !tableId && clubId && user?.id && (
                    <button
                      className={`${styles.wordAction} sc-ink--blue`}
                      onClick={() => setShowCashoutModal(true)}
                    >
                      Manage Cashout Requests
                    </button>
                  )}

                  {/* Cashout context info */}
                  {action === 'cashout' && !tableId && (
                    <div className="sc-copy">
                      Your Chips Will Be Held In Escrow Until Your Assigned Agent Approves The
                      Cashout.
                    </div>
                  )}

                  <div className={styles.formGroup} hidden={tableRouteOnly}>
                    <label className="sc-label sc-ink--blue" htmlFor="cashier-amount">
                      {action === 'mint' ? 'Chips To Mint' : 'Amount'}
                    </label>
                    {/* Mint takes whole chips (a digit keypad is right); every
                      other amount goes to two decimals, so the phone keypad
                      must have a decimal key and the browser must not flag
                      12.34 as invalid (P-04). */}
                    <input
                      id="cashier-amount"
                      aria-invalid={amountInvalid}
                      aria-describedby={amountInvalid ? 'cashier-amount-validation' : undefined}
                      className={styles.input}
                      type="text"
                      placeholder="0"
                      value={formatCashierAmountInput(amount)}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setAmount(cashierAmountInputValue(e.target.value))
                      }
                      min={action === 'mint' ? 1 : 0.01}
                      step={action === 'mint' ? 1 : 0.01}
                      max={MAX_CHIP_AMOUNT}
                      inputMode={action === 'mint' ? 'numeric' : 'decimal'}
                    />
                    {amountFeedback}
                  </div>

                  {action === 'cashout' && !tableId && (
                    <div className={styles.formGroup}>
                      <label className="sc-label sc-ink--blue" htmlFor="cashier-cashout-note">
                        Note For Agent (Optional)
                      </label>
                      <textarea
                        id="cashier-cashout-note"
                        className={styles.input}
                        value={cashoutNote}
                        onChange={(event) => setCashoutNote(event.target.value)}
                        maxLength={CASHOUT_NOTE_LIMIT}
                        rows={3}
                        disabled={isProcessing}
                        placeholder="Any Message For Your Agent..."
                      />
                    </div>
                  )}

                  {action === 'mint' && amount && (
                    <div className="sc-copy">
                      {mintRate
                        ? `${Math.round((parseFloat(amount || '0') || 0) * mintRate).toLocaleString()} Diamonds Required (${mintRate.toLocaleString()} Diamonds Per Chip)`
                        : mintRateFailed
                          ? 'Mint Rate Unavailable'
                          : 'Reading Mint Rate...'}
                    </div>
                  )}

                  {/* Presets. A player's cashout carries none (Dan 2026-10-23): the
                      player types the amount they want to cash out. */}
                  <div
                    className={styles.presetGrid}
                    hidden={tableRouteOnly || action === 'cashout'}
                  >
                    {preset.map((val) => (
                      <button
                        key={val}
                        className={styles.presetBtn}
                        onClick={() => setAmount(val.toString())}
                      >
                        {chipFigure(val)}
                      </button>
                    ))}
                    {action === 'cashout' && (
                      <button
                        type="button"
                        className={styles.presetBtn}
                        // Per-club, matching what fn_request_cashout debits. This
                        // prefilled the GLOBAL wallet figure, which for most users
                        // is far larger than their balance in this club, so "Max"
                        // produced an amount the server always rejected. Disabled
                        // until the club figure is known, rather than offering 0.
                        disabled={myClubChips === null}
                        onClick={() => setAmount(String(Math.floor(myClubChips ?? 0)))}
                      >
                        Max
                      </button>
                    )}
                  </div>

                  {message && !duplicateAmountMessage && (
                    <div
                      className={`sc-copy ${message.type === 'success' ? 'sc-ink--green' : message.type === 'error' ? 'sc-ink--red' : ''}`}
                    >
                      {formatPopupText(message.text)}
                    </div>
                  )}

                  <button
                    type="button"
                    className={`${styles.wordAction} sc-ink--white`}
                    // Called through a wrapper: passing the handler directly hands
                    // React's MouseEvent in as the override argument.
                    onClick={() => handleAction()}
                    disabled={
                      isProcessing ||
                      cooldown > 0 ||
                      (!amount && !tableRouteOnly) ||
                      (action === 'cashout' &&
                        !tableId &&
                        !cashoutPreparations.get('request', 'cashout_request'))
                    }
                  >
                    {isProcessing
                      ? 'Processing...'
                      : action === 'buyin'
                        ? 'Go To Table To Buy In'
                        : action === 'cashout'
                          ? tableId
                            ? 'Go To Table To Cash Out'
                            : 'Check Or Request Cashout'
                          : 'Confirm Mint'}
                  </button>

                  {tableId && (
                    <p className="sc-copy sc-ink--muted">Returning To Table After Transaction</p>
                  )}
                </div>
              )}
            </section>
          )}

          {/* ═══ TRANSACTION HISTORY ═══ */}
          {action === 'history' && !roleUnknown && (
            <section
              className={`${styles.panel} arena-case`}
              id="cashier-panel-history"
              role="tabpanel"
              aria-labelledby="cashier-tab-history"
            >
              <h2 className={`${styles.panelTitle} sc-ink--silver`}>Transaction History</h2>
              <button
                type="button"
                className={styles.txFilterBtn}
                onClick={() => void loadTransactions({ force: true })}
              >
                Refresh History
              </button>
              <div className={styles.txContainer}>
                {/* Filters */}
                <div className={styles.txFilters}>
                  {['all', 'credit', 'debit', 'transfer', 'buyin', 'cashout', 'rake', 'prize'].map(
                    (f) => (
                      <button
                        key={f}
                        type="button"
                        aria-pressed={txFilter === f}
                        className={`${styles.txFilterBtn} ${txFilter === f ? 'sc-ink--blue' : 'sc-ink--muted'}`}
                        onClick={() => {
                          setTxFilter(f);
                          setTxPage(1);
                        }}
                      >
                        {f === 'all'
                          ? 'All'
                          : f === 'credit'
                            ? 'Credits'
                            : f === 'debit'
                              ? 'Debits'
                              : CATEGORY_LABELS[f] || enumToTitleCase(f)}
                      </button>
                    )
                  )}
                  <button className={styles.txExportBtn} onClick={exportCSV}>
                    Export CSV
                  </button>
                </div>

                {txError && (
                  <div role="alert" className={`${styles.alertRow} sc-copy sc-ink--red`}>
                    <span>{txError}</span>
                    <button
                      type="button"
                      className={styles.txExportBtn}
                      onClick={() => loadTransactions({ force: true })}
                    >
                      Retry History
                    </button>
                  </div>
                )}
                {loadingTx && transactions.length === 0 ? (
                  <p className={`${styles.loading} sc-copy sc-ink--muted`} aria-busy="true">
                    Loading Transactions
                  </p>
                ) : txError && transactions.length === 0 ? null : filteredTransactions.length ===
                  0 ? (
                  <div className={styles.txEmpty}>
                    <span className={`${styles.txEmptyTitle} sc-ink--silver`}>
                      No Transactions Recorded Yet
                    </span>
                    <span className="sc-copy sc-ink--muted">
                      Your Buy-Ins, Cashouts, And Chip Transfers Will Appear Here.
                    </span>
                  </div>
                ) : (
                  <>
                    <div className={styles.txList}>
                      {filteredTransactions
                        .slice(0, txPage * TX_PAGE_SIZE)
                        .map((tx: any, idx: number) => (
                          <div
                            key={tx.id}
                            className={styles.txRow}
                            style={{ animationDelay: `${idx * 0.05}s` }}
                          >
                            <div className={styles.txDetails}>
                              <span className={`${styles.txCategory} sc-ink--silver`}>
                                {CATEGORY_LABELS[tx.category] ||
                                  enumToTitleCase(tx.category || tx.type)}
                              </span>
                              <span className={`${styles.txDesc} sc-ink--muted`}>
                                {formatPopupText(tx.description)}
                              </span>
                            </div>
                            <div className={styles.txAmounts}>
                              <span
                                className={`${styles.txAmount} ${tx.type === 'credit' ? 'sc-ink--green' : tx.type === 'managed' ? 'sc-ink--silver' : 'sc-ink--red'}`}
                              >
                                {tx.type === 'credit' ? '+' : tx.type === 'managed' ? '' : '-'}
                                {chipFigure(Math.abs(tx.amount))}
                              </span>
                              <span className={`${styles.txWallet} sc-ink--blue`}>
                                {tx.type === 'managed'
                                  ? 'Managed'
                                  : enumToTitleCase(tx.wallet_type)}
                              </span>
                            </div>
                            <span className={`${styles.txTime} sc-ink--muted`}>
                              {new Date(tx.created_at).toLocaleDateString([], {
                                month: 'short',
                                day: 'numeric',
                              })}{' '}
                              {new Date(tx.created_at).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </span>
                          </div>
                        ))}
                    </div>
                    {/* Pagination — Load More */}
                    {filteredTransactions.length > txPage * TX_PAGE_SIZE && (
                      <button
                        className={styles.loadMoreBtn}
                        onClick={() => setTxPage((p) => p + 1)}
                        aria-label="Load More Transactions"
                      >
                        Load More ({filteredTransactions.length - txPage * TX_PAGE_SIZE} Remaining)
                      </button>
                    )}
                  </>
                )}
              </div>
            </section>
          )}
        </div>
      </CashierWorkspace>

      {/* Cashout Request Modal — Full step tracker UX */}
      {clubId && user?.id && (
        <CashoutRequestModal
          isOpen={showCashoutModal}
          onClose={() => setShowCashoutModal(false)}
          playerId={user.id}
          clubId={clubId}
          // Per-club chips, matching what request-cashout.js actually checks.
          currentBalance={myClubChips}
          onComplete={() => {
            loadBalances(user.id);
            loadPendingCashouts();
            clearClubChipBalanceCache();
            setClubChipsNonce((n) => n + 1);
          }}
        />
      )}

      {/* Send Confirmation Modal for high-value transfers (≥10K) */}
      {sendConfirm.show && (
        <div
          className={styles.modalOverlay}
          onClick={() => {
            if (!isProcessing) closeSendConfirm();
          }}
        >
          <div
            ref={sendDialogRef}
            className={styles.consoleDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="send-confirm-title"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <ClubPageSection
              onClose={
                isProcessing
                  ? undefined
                  : () =>
                      setSendConfirm({ show: false, value: 0, recipientId: '', recipientName: '' })
              }
              eyebrow="Protected Transfer"
              title="Confirm Transfer"
              titleId="send-confirm-title"
              subtitle={`${compactChips(sendConfirm.value)} Chips To ${sendConfirm.recipientName}`}
              pill="Verify"
              pillInk="blue"
              foot="plates"
              className="arena-case arena-transfer-review"
              plates={{
                secondary: {
                  label: 'Cancel',
                  onClick: () =>
                    setSendConfirm({
                      show: false,
                      value: 0,
                      recipientId: '',
                      recipientName: '',
                    }),
                },
                primary: {
                  label: isProcessing ? 'Sending' : 'Confirm Send',
                  ink: 'blue',
                  disabled: isProcessing,
                  onClick: () => {
                    // Send exactly what the user was shown and agreed to.
                    // This used to call handleAction() with no arguments, which
                    // re-read `amount` and `selectedRecipient` from live state —
                    // a realtime-driven refresh between opening and confirming
                    // could send a different amount to a different person than
                    // the modal displayed. sendConfirm.recipientId was captured
                    // for exactly this and was never read.
                    const confirmed = {
                      value: sendConfirm.value,
                      recipientId: sendConfirm.recipientId,
                      destination: sendConfirm.destination,
                    };
                    setSendConfirm({
                      show: false,
                      value: 0,
                      recipientId: '',
                      recipientName: '',
                    });
                    handleAction(confirmed);
                  },
                },
              }}
            >
              <div className={styles.glass}>
                <div className="arena-transfer-amount">
                  <small>Chip Amount</small>
                  <strong>{chipFigure(sendConfirm.value)}</strong>
                </div>
                <dl className="arena-transfer-lines">
                  <div>
                    <dt>From</dt>
                    <dd>Agent Wallet</dd>
                  </div>
                  <div>
                    <dt>Recipient</dt>
                    <dd>{sendConfirm.recipientName}</dd>
                  </div>
                  <div>
                    <dt>Recipient Wallet</dt>
                    <dd>
                      {titleCase(
                        (sendConfirm.destination ?? distributeDestination).replace(/_/g, ' ')
                      )}
                    </dd>
                  </div>
                  {myAgentWallet !== null && (
                    <div>
                      <dt>Available After Transfer</dt>
                      <dd>{formatWalletChips(chipCents(myAgentWallet - sendConfirm.value))}</dd>
                    </div>
                  )}
                </dl>
                <p className="sc-copy sc-ink--red">
                  {/* THE SAME SCREEN SAYS "Claim Back Window: Ten Minutes" three
                  hundred lines up. This warning said the opposite - "This
                  Action Cannot Be Undone" - on a send the page itself
                  advertises as reversible, which is not a scarier warning, it
                  is a false one: an operator who believed it would not go
                  looking for the Claim Back that could still save them. */}
                  You Can Claim This Back For Ten Minutes, And Not After That. Please Verify The
                  Amount And Recipient.
                </p>
              </div>
            </ClubPageSection>
          </div>
        </div>
      )}
    </Layout>
  );
}
