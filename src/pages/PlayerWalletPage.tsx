/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  PLAYER WALLET PAGE / THE CASHIER DESK
 *
 *  Dan 2026-10-16: "when you click the wallet (in the global header) inside
 *  the club arena, it needs a complete upgrade and enhancement to be like what
 *  you created with the pages within this chat ... balances aren't centered or
 *  font sized correctly inside their frames and there are too many flat basic
 *  and boring button's frames and fonts."
 *
 *  So the wallet opens on the routed Cashier's desk: the same workspace head,
 *  the same hairline rows, the same inks, and the painted Cashier action dock
 *  for its actions. Every figure on it is live DOM text off the ledger.
 *
 *  Dan 2026-09-04: "this entire wallet page needs a full audit, enhancement,
 *  improvement, bug hunt and optimization ... make sure that wallets can send
 *  and receive, as well as earn."
 *
 *  What this page does now, and where each thing actually goes:
 *    WALLETS  Diamonds, Player, Promo and Business plates (rendered art, live
 *             bays) - useWalletStore -> WalletService / DiamondService.
 *    SEND     Diamonds to an accepted friend: POST /api/store/diamond-transfer
 *             (World Hub, server-authoritative, friend + age + velocity gated).
 *             Chips: the selected club cashier, with club-scoped authority.
 *    RECEIVE  Your player number and profile link, plus every credit that
 *             landed in your diamond ledger (`diamond_transactions`, RLS-scoped
 *             to the caller).
 *    EARN     Daily login claim: POST /api/rewards/daily-login, read through
 *             GET /api/rewards/progress. Lifetime earned / spent from the
 *             diamond ledger. Doors to Rakeback, Challenges, Bonuses, Promotions.
 *    LEDGER   TransactionHistory (wallet_transactions) + chip_ledger audit.
 *
 *  Add Chips / Cash Out are CLUB operations (an agent or the club cashier moves
 *  chips), so with a club in context they open that club's cashier. Without one
 *  they open the sheet that says so. They no longer end in a dead endpoint.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { formatWalletChips } from '../utils/format';
import { useState, useEffect, useRef, useCallback, useMemo, type RefObject } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { readClubContextParam, withClubContext } from '../utils/clubScopedPath';
import { resolvePageClubId } from '../utils/resolvePageClubId';
import { masterBus } from '../core/MasterBus';
import { supabase } from '../lib/supabase';
import { useWalletStore } from '../stores/useWalletStore';
import { useUserStore } from '../stores/useUserStore';
import { useAuthUser } from '../hooks/useAuthUser';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { useDiamondWalletSummary } from '../hooks/useDiamondWalletSummary';
import { readCashierOnlineState } from '../services/CashierResilience';
import { useIsMounted } from '../hooks/useIsMounted';
import { holdUnsavedWork } from '../lib/navigationGuard';
import { useToast } from '../components/common/Toast';
import DiamondsToChipsButton from '../components/games/DiamondsToChipsButton';
import {
  addChipsMessagePath,
  readAnyUplineAgentTarget,
  readUplineAgentId,
} from '../services/AddChipsRequest';
import { confirmDialog } from '../components/common/confirmDialog';
import { TransactionHistory } from '../components/wallet/TransactionHistory';
import DepositWithdrawModal from '../components/wallet/DepositWithdrawModal';
import DisputeSubmitModal from '../components/wallet/DisputeSubmitModal';
import RewardsOverlayPortal from '../components/rewards/RewardsOverlayPortal';
import { CashierWorkspace } from '../components/wallet/CashierWorkspace';
import ChipStatement from '../components/wallet/ChipStatement';
import DiamondArenaStatement from '../components/wallet/DiamondArenaStatement';
import DiamondFlowPanel from '../components/wallet/DiamondFlowPanel';
import {
  DiamondService,
  type DiamondLifetimeStats,
  type DiamondWalletSummary,
} from '../services/DiamondService';
import { DIAMOND_ARENA_SLUG } from '../lib/constants';
import { useDiamondFreerollCountdown } from '../hooks/useNextDiamondFreeroll';
import { storeFetch } from './marketplace/marketplaceShared';
import { playerDisplayName, PLAYER_NAME_COLUMNS } from '../utils/playerDisplayName';
import { formatPopupText } from '../utils/popupStyle';
import { mediaUrl } from '../utils/mediaBase';
import { reportError } from '../utils/errorReporter';
import { useRealtimeFinancials } from '../hooks/useRealtimeFinancials';
import { useDiamondLedger, type DiamondLedgerRow } from '../hooks/useDiamondLedger';
/* The paged tail both diamond panes render. `DIAMOND_LEDGER_PAGE` moved in
   there with the end line that reads it, so this page no longer imports it. */
import { DiamondLedgerMore } from '../components/wallet/DiamondLedgerMore';
import { uuid } from '../utils/uuid';
import { PromoPlayThroughProgress } from '../components/wallet/PromoPlayThroughProgress';
import './PlayerWalletPage.css';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import '../components/ops/ArenaOps.css';
import './PlayerWalletArena.css';
import RewardGateway from '../components/member-rewards/RewardGateway';
import { publicOrigin } from '../lib/appBase';
import { copyText as copyTextShared } from '../lib/share';

type WalletTab = 'overview' | 'send' | 'receive' | 'earn' | 'history';
type WalletType = 'BUSINESS' | 'PLAYER' | 'PROMO';

/** One list, module scope, used by both the tablist and its keyboard handler. */
const WALLET_TABS: WalletTab[] = ['overview', 'send', 'receive', 'earn', 'history'];
const TAB_LABEL: Record<WalletTab, string> = {
  overview: 'Wallets',
  send: 'Send',
  receive: 'Receive',
  earn: 'Earn',
  history: 'Ledger',
};

const HERO_ART = mediaUrl('images/wallet/value-vault-hero-v1.webp');
/* Each wallet row wears its own emblem, CUT FROM ITS APPROVED PLATE rather
   than drawn: the round emblem of wallet-diamonds-square-v1, -player-wallet-,
   -promo-wallet- and -agent-wallet-square-v1 at full resolution, faded at its
   rim onto the desk's black so no partial frame shows (2026-10-16). */
const EMBLEM_ROOT = `${import.meta.env.BASE_URL}assets/club-buttons/wallets/emblems`;
const EMBLEM = {
  DIAMONDS: `${EMBLEM_ROOT}/wallet-emblem-diamonds-v1.webp`,
  PLAYER: `${EMBLEM_ROOT}/wallet-emblem-player-v1.webp`,
  PROMO: `${EMBLEM_ROOT}/wallet-emblem-promo-v1.webp`,
  BUSINESS: `${EMBLEM_ROOT}/wallet-emblem-agent-v1.webp`,
} as const;

/**
 * The floor is ONE diamond. This was 10, with a comment claiming the World Hub
 * route refused less; read on 2026-09-13, `send_wallet_diamond_transfer`
 * (the RPC behind /api/store/diamond-transfer since #1696) refuses only
 * `p_amount <= 0`, and the anti-farming cap governs the rest. Ten was an
 * invention that refused sends the platform allows.
 */
const MIN_DIAMOND_SEND = 1;

/**
 * Chip figures keep both cent digits or none (launch audit 2026-10-09, P-24).
 * A bare `toLocaleString()` printed 12.30 as "12.3" and would print 12.345 as
 * "12.345"; a wallet figure is whole, or it is exactly two places.
 */
const fmtNum = (n: number) => {
  const safe = Number.isFinite(n) ? n : 0;
  const cents = Math.round(safe * 100);
  return cents % 100 === 0
    ? (cents / 100).toLocaleString()
    : (cents / 100).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
};

/**
 * What the wallet head may claim about the ledger (launch audit 2026-10-09,
 * P-15). "Synchronized" used to be printed unconditionally, read failed or
 * not. The store keeps the last snapshot through a failed refresh and exposes
 * no error flag, so each read this page starts is settled against the
 * store's own stamp: a forced read that did not advance it failed, a cached
 * read is only trusted inside the store's freshness window.
 */
type LedgerReadState = 'reading' | 'synced' | 'unavailable';
/** Mirrors BALANCE_FRESH_MS in useWalletStore (not exported from there). */
const WALLET_STORE_FRESH_MS = 30_000;
const LEDGER_STATUS: Record<
  LedgerReadState | 'offline',
  { status: string; ink: 'green' | 'gold' | 'red' }
> = {
  reading: { status: 'Wallet Ledger // Reading', ink: 'gold' },
  synced: { status: 'Wallet Ledger // Synced', ink: 'green' },
  unavailable: { status: 'Wallet Ledger // Unavailable', ink: 'gold' },
  offline: { status: 'Wallet Ledger // Offline', ink: 'red' },
};

// ═══════════════════════════════════════════════════════════════════════════════
// ANIMATED COUNTER HOOK
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * AUDIT 2026-08-25. Two defects, both of the class DynamicWallet's own counter
 * documents at length:
 *
 *  1. A NON-FINITE TARGET WAS PERMANENT. `NaN - 0` is NaN, `NaN === 0` is
 *     false, so the animation ran, `Math.round(NaN)` committed NaN, and
 *     `prevTarget` was then set to NaN at the end of the frame - after which
 *     every later target computed `NaN - NaN` and the figure was stuck at
 *     "NaN" for the life of the page. `balances[type].total` comes from a
 *     store fed by a network read; one `undefined` is all it takes.
 *
 *  2. THE START POINT WENT STALE ON EVERY INTERRUPTION. `prevTarget` was only
 *     written in the FINAL frame, and the cleanup cancels the animation the
 *     moment the target moves. So a balance that changed twice in under 800ms -
 *     which is exactly what a buy-in followed by its bus refresh looks like -
 *     started its second animation from the value BEFORE the first, and the
 *     number visibly jumped backwards before running forwards again.
 *     `currentRef` now tracks what is actually on screen, written by the frame
 *     that draws it.
 *
 *  3. (2026-09-04) REDUCED MOTION IS A SETTING, NOT A SUGGESTION. A player who
 *     asked the OS for no motion got 800ms of rolling digits on every balance
 *     change. The counter now snaps for them.
 */
function useAnimatedNumber(target: number, duration = 800) {
  const safeTarget = Number.isFinite(target) ? target : 0;
  const [display, setDisplay] = useState(safeTarget);
  /** What the screen is showing RIGHT NOW, not what it last settled on. */
  const currentRef = useRef(safeTarget);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const start = currentRef.current;
    const delta = safeTarget - start;
    const reduceMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!Number.isFinite(delta) || delta === 0 || reduceMotion) {
      currentRef.current = safeTarget;
      setDisplay(safeTarget);
      return;
    }

    let startTime: number | null = null;
    const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

    const animate = (now: number) => {
      if (startTime === null) startTime = now;
      const progress = Math.min((now - startTime) / duration, 1);
      const eased = easeOutCubic(progress);
      const next = Math.round(start + delta * eased);
      currentRef.current = next;
      setDisplay(next);
      if (progress < 1) {
        rafRef.current = requestAnimationFrame(animate);
      } else {
        currentRef.current = safeTarget;
        setDisplay(safeTarget);
        rafRef.current = null;
      }
    };
    rafRef.current = requestAnimationFrame(animate);

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [safeTarget, duration]);

  return display;
}

// ═══════════════════════════════════════════════════════════════════════════════
// WALLET CONFIG
// ═══════════════════════════════════════════════════════════════════════════════

const WALLET_CONFIG: Record<
  WalletType,
  { label: string; name: string; description: string; cssClass: string; emblem: string }
> = {
  PLAYER: {
    label: 'Player',
    name: 'Player Wallet',
    description: 'Table Buy-Ins And Gameplay',
    cssClass: 'player',
    emblem: EMBLEM.PLAYER,
  },
  PROMO: {
    label: 'Promo',
    name: 'Promo Wallet',
    description: 'Bonuses And Rewards',
    cssClass: 'promo',
    emblem: EMBLEM.PROMO,
  },
  BUSINESS: {
    label: 'Business',
    name: 'Agent Wallet',
    description: 'Commissions And Settlements',
    cssClass: 'business',
    emblem: EMBLEM.BUSINESS,
  },
};

// ═══════════════════════════════════════════════════════════════════════════════
// WALLET ROW - one hairline desk row per wallet, the balance on the right
// ═══════════════════════════════════════════════════════════════════════════════

/*
 * THE BALANCE SITS WHERE THE CASHIER PUTS A BALANCE (Dan 2026-10-16). The
 * plates printed their figure into a painted bay, and at a phone width the bay
 * and the figure never agreed: the number sat high and left in a slot drawn
 * for something larger. A desk row has no bay to miss. The emblem is on the
 * left, the wallet's name and what it is for in the middle, and the balance is
 * one right-aligned figure at the row's own type size, exactly as the Cashier
 * prints a player's chips. Available and Locked keep their own line under the
 * name, and the article's aria-label still announces all three.
 */
export function WalletPlate({
  type,
  available,
  locked,
  total,
  totalOfAll,
}: {
  type: WalletType;
  available: number;
  locked: number;
  total: number;
  totalOfAll: number;
}) {
  const config = WALLET_CONFIG[type];
  const animatedAvail = useAnimatedNumber(available);
  const animatedLocked = useAnimatedNumber(locked);
  const animatedTotal = useAnimatedNumber(total);
  const sharePct = totalOfAll > 0 ? Math.min((total / totalOfAll) * 100, 100) : 0;

  return (
    <article
      className={`wallet-row arena-ledger-row ${config.cssClass}`}
      aria-label={`${config.label} Wallet: ${fmtNum(available)} Available, ${fmtNum(locked)} Locked, ${fmtNum(total)} Total`}
    >
      <div className="wallet-row__main">
        <img
          className="wallet-row__art"
          src={config.emblem}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
        />
        <div className="wallet-row__info">
          <span className="wallet-row__name">{config.name}</span>
          <span className="wallet-row__sub">{config.description}</span>
        </div>
        <div className="wallet-row__figure">
          <span className="wallet-row__value">{fmtNum(animatedTotal)}</span>
          {/* "Balance", never "Total Balance". tests/wallet-display-ledger,
              under "wallet separation and honest labels", pins that this page
              does not call a sum a Total Balance - the wallets are separate
              and not all of a total is playable. This figure is one wallet's
              own available + locked. */}
          <span className="wallet-row__label">Balance</span>
        </div>
      </div>
      <dl className="wallet-row__split">
        <div>
          <dt>Available</dt>
          <dd className="is-live">{fmtNum(animatedAvail)}</dd>
        </div>
        <div>
          <dt>Locked</dt>
          <dd>{fmtNum(animatedLocked)}</dd>
        </div>
      </dl>
      {/* What part of every chip this player holds sits in this wallet. */}
      <div className="wallet-row__meter" aria-hidden="true">
        <div className="wallet-row__meter-fill" style={{ width: `${sharePct}%` }} />
      </div>
    </article>
  );
}

/**
 * THE DIAMONDS PLATE PRINTS THREE FIGURES AND OPENS THE ARENA (phase 2).
 *
 * THE DIAMOND ARENA IS DIAMONDS ONLY. NO CHIPS, EVER. (Dan, 2026-09-13.) The
 * arena's figures are diamonds, so they belong on the diamonds plate - and
 * "NOTHING CAN BE COPY PASTED OR OVERLAPPED" forbids a second copy of this
 * plate for them. The bay keeps the one figure the artwork was drawn around,
 * On Hand; the footer carries Sendable and In The Arena as the same
 * label/value rows the chip plates use; the two doors sit beside each other.
 *
 * The summary has three outcomes and the plate shows all three: reading
 * ("..."), failed ("Unavailable" - never a zero that means unknown), known.
 * The arena door tells the truth about the arena: open (sit down), a seat
 * already held (return to it), or closed (no live control, a plain sentence).
 *
 * SIT DOWN FROM THE WALLET (phase 3). The door is a funnel, decided by three
 * facts the summary carries: is the arena open, does the player hold a seat,
 * and can they afford the cheapest eligible seat (fn_poker_diamond_buyin's
 * own predicate, so the number is never a seat that function would refuse).
 *
 *   seated              -> Return To The Diamond Arena      (the lobby)
 *   open, can afford    -> Sit Down In The Diamond Arena    (the lobby)
 *   open, short by N    -> Buy Diamonds To Sit Down, N More (the store,
 *                          with next=/clubs/diamond-arena so the store offers
 *                          the way back once the diamonds land)
 *   closed              -> a sentence, and the next freeroll countdown when
 *                          one is scheduled (a freeroll costs nothing)
 */
export function DiamondPlate({
  diamonds,
  summary,
  nextFreerollAt,
  onBuy,
  onBuyToSitDown,
  onArena,
}: {
  diamonds: number;
  summary: DiamondWalletSummary | null | undefined;
  /**
   * Test seam for the freeroll clock: a number or null fixes the start and
   * issues no read; omitted, the plate reads the next freeroll itself while
   * it is mounted (the Overview tab), and only when the arena exists.
   */
  nextFreerollAt?: number | null;
  onBuy: () => void;
  onBuyToSitDown: () => void;
  onArena: () => void;
}) {
  const animated = useAnimatedNumber(diamonds);
  const animatedSendable = useAnimatedNumber(summary ? summary.sendable : diamonds);
  const animatedInArena = useAnimatedNumber(summary ? summary.inArena : 0);
  const figure = (value: number) =>
    summary === undefined ? '...' : summary === null ? 'Unavailable' : fmtNum(value);
  const arena = summary?.arena ?? null;
  const arenaOpen = Boolean(arena && (arena.cashGamesEnabled || arena.tournamentsEnabled));
  const seated = Boolean(summary && summary.inArena > 0);
  const minSeat = arena?.minCashBuyIn ?? null;
  const short =
    arenaOpen && !seated && minSeat !== null && diamonds < minSeat ? minSeat - diamonds : 0;
  const arenaLabel = seated
    ? 'Return To The Diamond Arena'
    : short > 0
      ? `Buy Diamonds To Sit Down, ${fmtNum(short)} More`
      : arenaOpen
        ? 'Sit Down In The Diamond Arena'
        : 'Diamond Arena Opens Soon';
  /* One database read a minute, one tick a second, a re-read when the clock
     runs out - the same countdown the Home card runs. */
  const freeroll = useDiamondFreerollCountdown(
    nextFreerollAt !== undefined ? nextFreerollAt : arena ? undefined : null
  );
  const freerollIn = freeroll.startsAt == null ? null : freeroll.text;
  return (
    <article
      className="wallet-row arena-ledger-row diamonds"
      aria-label={`Diamonds: ${fmtNum(diamonds)} On Hand, ${figure(summary?.sendable ?? diamonds)} Sendable, ${figure(summary?.inArena ?? 0)} In The Arena`}
    >
      <div className="wallet-row__main">
        <img
          className="wallet-row__art"
          src={EMBLEM.DIAMONDS}
          alt=""
          aria-hidden="true"
          decoding="async"
        />
        <div className="wallet-row__info">
          <span className="wallet-row__name">Diamonds</span>
          <span className="wallet-row__sub">Seats, VIP, Perks And Gifts</span>
        </div>
        <div className="wallet-row__figure">
          <span className="wallet-row__value is-diamond">{fmtNum(animated)}</span>
          <span className="wallet-row__label">Diamonds On Hand</span>
        </div>
      </div>
      <dl className="wallet-row__split">
        <div>
          <dt>Sendable</dt>
          <dd className="is-live">{figure(animatedSendable)}</dd>
        </div>
        <div>
          <dt>In The Arena</dt>
          <dd>{figure(animatedInArena)}</dd>
        </div>
      </dl>
      {/* The two doors are the painted Cashier plate, the same art as the
          Cashier's Request Cash Out, never a drawn button. */}
      <div className="wallet-row__doors arena-switch arena-ops-keys">
        <button type="button" className="wallet-plate__cta" onClick={onBuy}>
          Buy Diamonds
        </button>
        {arena &&
          (arenaOpen || seated ? (
            <button
              type="button"
              className="wallet-plate__cta is-lit"
              onClick={short > 0 ? onBuyToSitDown : onArena}
            >
              {arenaLabel}
            </button>
          ) : (
            /* Closed: a sentence, not a dead button. A control that never
               works teaches a player the page is broken. */
            <span className="wallet-row__note" role="status">
              {arenaLabel}
            </span>
          ))}
      </div>
      {arena && !arenaOpen && !seated && freerollIn !== null && (
        <div className="wallet-row__desc" role="status">
          Next Diamond Freeroll In {freerollIn}. A Freeroll Costs Nothing To Enter.
        </div>
      )}
      {arena && arenaOpen && minSeat !== null && short === 0 && !seated && (
        <div className="wallet-row__desc">
          The Cheapest Seat Is {fmtNum(minSeat)} Diamonds
          {arena.cheapestTable ? ` (${arena.cheapestTable.name})` : ''}. You Can Sit Down Now.
        </div>
      )}
      <div className="wallet-row__desc">
        {summary?.collateral
          ? `${fmtNum(summary.collateral)} Bought Recently Are Held Until The Refund Window Closes And Cannot Be Sent. `
          : ''}
        Diamonds Buy Your Seat In The Diamond Arena And Spend On VIP, Table Perks, Throwables And
        Club Shop Items. Send To Friends From The Send Tab.
      </div>
    </article>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES USED BY THE SEND / RECEIVE / EARN PANES
// ═══════════════════════════════════════════════════════════════════════════════

interface FriendOption {
  id: string;
  name: string;
}

/* The Receive and Send ledgers are one query in two directions; the paging,
   the unique-key tiebreaker and the merge-on-refresh live in the hook. */

interface RewardsProgress {
  earnedToday: number;
  dailyCap: number;
  dailyRemaining: number;
  loginStreak: number;
  /** `null` when the route could not read the ledger: unknown, not "no". */
  loginClaimedToday: boolean | null;
  /** What the next claim pays, from the catalog's streak rule. */
  nextLoginReward: number;
  multiplier: number;
  isVip: boolean;
  /** The route degraded somewhere; some figures above are floors, not facts. */
  partial: boolean;
}

interface DailyClaimResponse {
  success: boolean;
  claimed?: boolean;
  alreadyClaimed?: boolean;
  awarded?: number;
  diamondsAwarded?: number;
  streak?: number;
  message?: string;
  reason?: string;
  error?: string;
}

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN PAGE COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════

interface WalletAccountScope {
  userId: string | undefined;
  epoch: number;
}

export default function PlayerWalletPage() {
  const { user } = useAuthUser();
  const accountScope = useRef<WalletAccountScope>({ userId: user?.id, epoch: 0 });
  if (accountScope.current.userId !== user?.id) {
    accountScope.current = { userId: user?.id, epoch: accountScope.current.epoch + 1 };
  }
  // Unknown transfers retain their original request per account and exact intent.
  // Switching players resets the UI, never a possibly committed request.
  const sendRequests = useRef(new Map<string, string>());
  return (
    <PlayerWalletAccount
      key={user?.id ?? 'signed-out'}
      accountScope={accountScope}
      sendRequests={sendRequests}
    />
  );
}

function PlayerWalletAccount({
  accountScope,
  sendRequests,
}: {
  accountScope: RefObject<WalletAccountScope>;
  sendRequests: RefObject<Map<string, string>>;
}) {
  useRealtimeFinancials();
  useEffect(() => {
    document.title = 'Wallet | Smarter Poker';
  }, []);

  const navigate = useNavigate();
  const toast = useToast();
  const { user } = useAuthUser();
  const { balances, diamonds, loadBalances: storeLoadBalances, loadDiamonds } = useWalletStore();
  const [ledgerRead, setLedgerRead] = useState<LedgerReadState>('reading');
  const [isOnline, setIsOnline] = useState(readCashierOnlineState);
  useEffect(() => {
    const online = () => setIsOnline(true);
    const offline = () => setIsOnline(false);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    setIsOnline(readCashierOnlineState());
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
    };
  }, []);
  /**
   * Every balance read this page starts goes through here so the head's
   * status word is the read's real outcome (P-15). The store's promise
   * resolves on failure too; the stamp is the evidence. It keeps the store
   * action's name and signature so every call site below reads as before.
   */
  const loadBalances = useCallback(
    async (userId: string, opts?: { force?: boolean }) => {
      const before = useWalletStore.getState()._balancesAt;
      await storeLoadBalances(userId, opts);
      if (!ownsAccount()) return;
      const after = useWalletStore.getState();
      const held = after._balancesUserId === userId && after._balancesAt > 0;
      const advanced = after._balancesAt > before;
      const servedFromCache =
        !opts?.force && held && Date.now() - after._balancesAt < WALLET_STORE_FRESH_MS;
      setLedgerRead(held && (advanced || servedFromCache) ? 'synced' : 'unavailable');
    },
    [storeLoadBalances]
  );
  /**
   * A dispute is filed AGAINST A CLUB, and this page is not club-scoped, so
   * the Dispute button used to open a modal hard-wired to `clubId=""`.
   * DisputeService writes that straight through to a uuid column, so every
   * dispute filed from the wallet page failed with 22P02 (invalid input syntax
   * for type uuid) and the player was told "Failed To Submit Dispute. Please
   * Try Again" for something that could never succeed however many times they
   * tried. The club the player last entered is the honest context; with no club
   * at all there is nothing to dispute against, and the button says so instead
   * of opening. The same context decides where Add Chips and Cash Out go.
   */
  const lastEnteredClubId = useUserStore((s) => s.currentClubId);
  /* ...unless the URL names one. The hamburger stamps `?club=` on the Wallet
     link from inside a club, and a player who opened the wallet from Deep
     Stack Society expects Add Chips, Cash Out and Raise A Dispute to mean
     Deep Stack Society - not whichever club the store last remembered. The
     param is resolved (slug or code -> UUID) and never falls back on its own:
     an unresolvable club yields null here and the store's answer stands. */
  const location = useLocation();
  const [urlClubId, setUrlClubId] = useState<string | null>(null);
  const urlClubPromiseRef = useRef<Promise<string | null> | null>(null);
  useEffect(() => {
    const requested = readClubContextParam(location.search);
    if (!requested || requested === DIAMOND_ARENA_SLUG) {
      urlClubPromiseRef.current = null;
      setUrlClubId(null);
      return;
    }
    let cancelled = false;
    const pending = resolvePageClubId({ routeClubId: requested, allowFallback: false });
    urlClubPromiseRef.current = pending;
    void pending.then((id) => {
      if (urlClubPromiseRef.current === pending) urlClubPromiseRef.current = null;
      if (!cancelled) setUrlClubId(id);
    });
    return () => {
      cancelled = true;
    };
  }, [location.search]);
  const rawClubId = urlClubId ?? lastEnteredClubId;
  const currentClubId = rawClubId === DIAMOND_ARENA_SLUG ? null : rawClubId;
  /* The Daily Challenges door carries on the club the URL names, spelled
     exactly as the URL spelled it - the same club, and the same rule, as the
     Rewards rail on this page - so Daily Challenges opens inside that club and
     its Back To Arena door returns there. The store's remembered club is right
     for Add Chips and Cash Out, which need some club; it is wrong here: a
     wallet opened at arena level opens Daily Challenges at arena level, not
     scoped to a club the player did not come from, under a UUID in the
     address bar. */
  const linkClubId = readClubContextParam(location.search);
  const playerNumber = useUserStore((s) => s.user?.player_number ?? null);
  // force: the tab has been hidden and is now back. The freshness window exists
  // to make navigation free, not to serve a number that may be minutes old to
  // somebody who just returned and is looking straight at it.
  useVisibilityRefresh(() => {
    if (user?.id) {
      loadBalances(user.id, { force: true });
      loadDiamonds(user.id, { force: true });
      void loadWalletSummary();
    }
  });

  /* THE DIAMOND WALLET IN ONE READ (phase 1): on hand, sendable, collateral,
     diamonds in Diamond Arena custody, the arena's open flags. `undefined`
     while reading, `null` when the read failed, never a fabricated zero. */
  const isMounted = useIsMounted();
  const accountEpoch = accountScope.current.epoch;
  const ownsAccount = () =>
    isMounted.current &&
    accountScope.current.epoch === accountEpoch &&
    accountScope.current.userId === user?.id;
  const { summary: walletSummary, load: loadWalletSummary } = useDiamondWalletSummary(
    user?.id,
    isMounted
  );
  /* What a send will actually be allowed: the RPC refuses purchased diamonds
     still inside the refund window. When the summary is unknown the on-hand
     figure stands, and the server remains the final word. */
  const sendable = walletSummary ? walletSummary.sendable : diamonds;
  const heldCollateral = walletSummary ? walletSummary.collateral : 0;

  const [activeTab, setActiveTab] = useState<WalletTab>('overview');
  const [showDepositModal, setShowDepositModal] = useState(false);
  const [showWithdrawModal, setShowWithdrawModal] = useState(false);
  const [showDisputeModal, setShowDisputeModal] = useState(false);

  // ── Send diamonds ──
  const [friends, setFriends] = useState<FriendOption[] | null>(null);
  const [friendsError, setFriendsError] = useState(false);
  const [recipientId, setRecipientId] = useState('');
  const [sendAmount, setSendAmount] = useState('');
  const [isSending, setIsSending] = useState(false);
  const sendInFlightRef = useRef(false);
  const hasWalletWork = Boolean(
    recipientId ||
    sendAmount.trim() ||
    isSending ||
    showDepositModal ||
    showWithdrawModal ||
    showDisputeModal
  );
  useEffect(() => (hasWalletWork ? holdUnsavedWork() : undefined), [hasWalletWork]);
  /**
   * ONE KEY PER SEND INTENT. /api/store/diamond-transfer REFUSES a request
   * without `X-Idempotency-Key` (400 "Invalid Transfer Request"), which is
   * what every send from this page got between #1696 (2026-09-09) and today:
   * storeFetch never sent one. The key is minted on the press, reused by a
   * retry of the same intent (the route answers 503 "Retry With The Same
   * Request ID" when a receipt is unconfirmed), cleared on success, and
   * rotated only after a `definitive` refusal - the StoreTab pattern.
   */

  // ── Receive ──
  const {
    rows: incoming,
    error: incomingError,
    hasMore: incomingHasMore,
    loadingMore: incomingLoadingMore,
    load: loadIncoming,
  } = useDiamondLedger(user?.id, 'in', isMounted);
  const [copied, setCopied] = useState<'id' | 'link' | null>(null);

  /* ── The send side of the same ledger ──
     A completed transfer used to leave no trace a player could see: the toast
     is gone in seconds, Receive filters to credits, and the Ledger tab reads
     the CHIP tables, so a sent diamond appeared on no surface in the wallet.
     This is the record, and the send handler refreshes it on success. */
  const {
    rows: sent,
    error: sentError,
    hasMore: sentHasMore,
    loadingMore: sentLoadingMore,
    load: loadSent,
  } = useDiamondLedger(user?.id, 'out', isMounted);

  // ── Earn ──
  const [progress, setProgress] = useState<RewardsProgress | null>(null);
  const [progressError, setProgressError] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [claimedToday, setClaimedToday] = useState(false);
  /* Three outcomes, three shapes: `undefined` still reading, `null` the read
     failed (10.86: never a zero that means "unknown"), an object the truth. */
  const [lifetime, setLifetime] = useState<DiamondLifetimeStats | null | undefined>(undefined);

  // Load wallet data
  useEffect(() => {
    if (user?.id) {
      loadBalances(user.id);
      loadDiamonds(user.id);
    }
  }, [user?.id, loadBalances, loadDiamonds]);

  // ── Realtime wallet updates: now GLOBAL, not page-scoped ──────────────────
  //
  // A `user-wallet-<uid>` channel used to live here, subscribing to `wallets`
  // filtered by user_id and calling loadBalances/loadDiamonds. It was removed on
  // 2026-08-24 for two reasons, which are the same bug seen from two sides:
  //
  //  1. It was PAGE-SCOPED. Its cleanup called removeRegisteredChannel, so
  //     leaving /wallet tore the subscription down and returning re-negotiated
  //     it - precisely the "re-sync every time you change pages" behaviour this
  //     pass exists to remove.
  //  2. It was the ONLY live `wallets` listener in the app. Sitting anywhere
  //     else - Home, the lobby, a table - a balance changed server-side reached
  //     the player not at all.
  //
  // The identical, user-filtered listener now lives in PostgresSyncHooks'
  // `global_db_sync:<userId>` channel, created once at sign-in and never torn
  // down by navigation. It emits BALANCE_UPDATED, which useGlobalBalanceSync
  // (mounted in App.tsx) already consumes debounced and turns into a single
  // authoritative refetch. So this page keeps live updates, gets them without
  // re-subscribing, and every OTHER page gains them too.

  // ── Bus Listeners ──
  // Visible tab only; hidden tabs catch up via useVisibilityRefresh.
  useEffect(() => {
    if (!user?.id) return;
    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const unsubs = [
      masterBus.subscribeDebounced(
        'BALANCE_UPDATED',
        () => {
          if (isHidden()) return;
          loadBalances(user.id, { force: true });
          loadDiamonds(user.id, { force: true });
        },
        500
      ),
      masterBus.subscribeDebounced(
        'WALLET_REFRESHED',
        () => {
          if (isHidden()) return;
          loadBalances(user.id, { force: true });
          loadDiamonds(user.id, { force: true });
        },
        500
      ),
      masterBus.subscribeDebounced(
        'CHIPS_ADDED',
        () => {
          if (isHidden()) return;
          loadBalances(user.id, { force: true });
        },
        500
      ),
      // Refresh when new chip_ledger transactions arrive. (The `as any` cast
      // this listener once needed is gone: 'TRANSACTION_LOGGED' is in the
      // BusEventType union now.)
      masterBus.subscribeDebounced(
        'TRANSACTION_LOGGED',
        () => {
          if (isHidden()) return;
          loadBalances(user.id, { force: true });
          loadDiamonds(user.id, { force: true });
        },
        1000
      ),
    ];
    return () => unsubs.forEach((fn) => fn());
  }, [user?.id, loadBalances, loadDiamonds]);

  // ── Keyboard navigation for tabs (Arrow Left/Right, Home, End) ──
  // WALLET_TABS is module scope: it was rebuilt on every render and closed over
  // by a useCallback that did not list it, which is a stale-closure trap left
  // armed for whoever adds a fourth tab.
  const handleTabKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const idx = WALLET_TABS.indexOf(activeTab);
      const next =
        e.key === 'Home'
          ? WALLET_TABS[0]
          : e.key === 'End'
            ? WALLET_TABS[WALLET_TABS.length - 1]
            : e.key === 'ArrowRight'
              ? WALLET_TABS[(idx + 1) % WALLET_TABS.length]
              : WALLET_TABS[(idx - 1 + WALLET_TABS.length) % WALLET_TABS.length];
      setActiveTab(next);
      document.getElementById(`wallet-tab-${next}`)?.focus();
    },
    [activeTab]
  );

  const totalBalance = balances.BUSINESS.total + balances.PLAYER.total + balances.PROMO.total;
  const animatedTotal = useAnimatedNumber(totalBalance, 1000);
  const animatedDiamonds = useAnimatedNumber(diamonds, 800);

  // ═══════════════════ SEND DIAMONDS TO A FRIEND ═══════════════════
  /*
   * The transfer route only pays ACCEPTED friends, so the recipient picker is
   * the friend list and nothing else. A free-text id box would let a player
   * type a stranger's id, press Send, and be refused with a 403 they could
   * not act on. Both directions of `friendships` count as a friendship.
   */
  const loadFriends = useCallback(async () => {
    if (!user?.id) return;
    try {
      /* EVERY FRIEND, NOT THE FIRST 500 (2026-10-17). Each direction was read
         with .limit(500), and the profile names with one .in() over every id,
         which PostgREST also caps at 1,000 rows: a player with 1,118 accepted
         friends saw 502 of them in this picker. Each direction now pages to
         its end on the unique id, and the names are read in chunks. */
      const FRIEND_PAGE = 500;
      const readSide = async (side: 'out' | 'in'): Promise<string[]> => {
        const found: string[] = [];
        for (let from = 0; from < 50_000; from += FRIEND_PAGE) {
          const page =
            side === 'out'
              ? await supabase
                  .from('friendships')
                  .select('id, friend_id')
                  .eq('user_id', user.id)
                  .eq('status', 'accepted')
                  .order('id', { ascending: true })
                  .range(from, from + FRIEND_PAGE - 1)
              : await supabase
                  .from('friendships')
                  .select('id, user_id')
                  .eq('friend_id', user.id)
                  .eq('status', 'accepted')
                  .order('id', { ascending: true })
                  .range(from, from + FRIEND_PAGE - 1);
          if (page.error) throw page.error;
          const rows = (page.data || []) as Array<{ friend_id?: string; user_id?: string }>;
          for (const row of rows) {
            const id = side === 'out' ? row.friend_id : row.user_id;
            if (id) found.push(id);
          }
          if (rows.length < FRIEND_PAGE) break;
        }
        return found;
      };
      const [out, inn] = await Promise.all([readSide('out'), readSide('in')]);
      const ids = Array.from(new Set([...out, ...inn])).filter((id) => id && id !== user.id);
      if (ids.length === 0) {
        if (ownsAccount()) {
          setFriends([]);
          setFriendsError(false);
        }
        return;
      }
      const NAME_CHUNK = 200;
      const profiles: unknown[] = [];
      for (let i = 0; i < ids.length; i += NAME_CHUNK) {
        const { data, error: e3 } = await supabase
          .from('profiles')
          .select(`id, ${PLAYER_NAME_COLUMNS}, player_number`)
          .in('id', ids.slice(i, i + NAME_CHUNK));
        if (e3) throw e3;
        profiles.push(...(data || []));
      }
      const options: FriendOption[] = profiles
        .map((p) => {
          const row = p as unknown as Record<string, unknown> & {
            id: string;
            player_number?: number;
          };
          const name = playerDisplayName(row as never) || 'Player';
          return {
            id: row.id,
            name: row.player_number ? `${name} (#${row.player_number})` : name,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      if (ownsAccount()) {
        setFriends(options);
        setFriendsError(false);
      }
    } catch (err) {
      reportError(err, 'PlayerWalletPage.loadFriends');
      if (ownsAccount()) {
        setFriends([]);
        setFriendsError(true);
      }
    }
  }, [user?.id, isMounted]);

  useEffect(() => {
    // The Receive pane needs the list too: it names who each gift came from.
    if ((activeTab === 'send' || activeTab === 'receive') && friends === null) void loadFriends();
  }, [activeTab, friends, loadFriends]);

  /* WHO THE GIFT WAS WITH. `send_wallet_diamond_transfer` writes a generic
     description ("Diamonds Sent To A Friend") and puts the other player's id
     in metadata; the hook surfaces that id and this page, which already holds
     the friend list, turns it into a name. A friend since unfriended, or a
     row with no counterparty, keeps the ledger's own line. */
  const friendNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const f of friends || []) m.set(f.id, f.name);
    return m;
  }, [friends]);
  const describeRow = useCallback(
    (row: DiamondLedgerRow, verb: 'Sent To' | 'Received From') => {
      const name = row.counterpartyId ? friendNameById.get(row.counterpartyId) : undefined;
      // Phase 6: the ledger's own player line, never the raw description.
      return name ? `${verb} ${name}` : formatPopupText(row.line || row.label);
    },
    [friendNameById]
  );

  const handleSendDiamonds = async () => {
    if (!user?.id) return;
    if (sendInFlightRef.current) return;
    const amount = Math.floor(Number(sendAmount));
    if (!recipientId) {
      toast.error('Choose A Friend To Send To');
      return;
    }
    if (!Number.isFinite(amount) || amount < MIN_DIAMOND_SEND) {
      toast.error('Enter A Whole Number Of Diamonds');
      return;
    }
    if (amount > sendable) {
      toast.error(
        heldCollateral > 0 && amount <= diamonds
          ? `Only ${fmtNum(sendable)} Diamonds Can Be Sent Right Now. ${fmtNum(heldCollateral)} Bought Recently Are Held Until The Refund Window Closes`
          : `You Only Have ${fmtNum(diamonds)} Diamonds`
      );
      return;
    }
    const friend = friends?.find((f) => f.id === recipientId);
    const ok = await confirmDialog({
      title: 'Send Diamonds',
      message: `Send ${fmtNum(amount)} Diamonds To ${friend?.name || 'This Friend'}? Diamond Gifts Cannot Be Reversed.`,
      confirmText: 'Send',
      variant: 'default',
    });
    if (!ok || !ownsAccount() || sendInFlightRef.current) return;
    sendInFlightRef.current = true;
    setIsSending(true);
    const intentScope = `${user.id}:${recipientId}:${amount}`;
    const requestId = sendRequests.current.get(intentScope) ?? uuid();
    sendRequests.current.set(intentScope, requestId);
    try {
      /* The route returns the transfer row itself (`send_wallet_diamond_transfer`):
         { success, amount, recipient_id, request_id, ... }. */
      const data = await storeFetch<{
        success: true;
        amount?: number;
        recipient_id?: string;
      }>('/api/store/diamond-transfer', {
        body: { recipientId, amount },
        idempotencyKey: requestId,
        expectedUserId: user.id,
      });
      sendRequests.current.delete(intentScope);
      if (!ownsAccount()) return;
      toast.success(
        `Sent ${fmtNum(Number(data.amount) || amount)} Diamonds To ${friend?.name || 'Your Friend'}`
      );
      if (ownsAccount()) setSendAmount('');
      /* THE SEND CONFIRMS ITSELF. The toast is gone in seconds and the credit
         landed in someone else's ledger, so without this the player has no
         standing evidence the transfer happened. `refresh` merges the new row
         in at the top rather than resetting, so a player who had paged back
         through their sends keeps their place. */
      void loadSent('refresh');
      loadDiamonds(user.id, { force: true });
      masterBus.emit('BALANCE_UPDATED', { source: 'diamond_gift_sent', userId: user.id });
    } catch (err) {
      /* storeFetch throws with the server's own sentence (friend-only, the
         anti-farming cap, refund collateral). That sentence IS the
         explanation; show it. A DEFINITIVE refusal (400/401/403/404/422)
         finishes this attempt, so the next press is a new intent with a new
         key. Anything else - a 5xx, a 503 "Transfer Not Yet Confirmed", a
         dropped connection - may be a transfer that COMMITTED and lost its
         receipt, so the key is kept and the same press replays it. */
      const e = err as Error & { definitive?: boolean };
      if (e?.definitive) sendRequests.current.delete(intentScope);
      if (!ownsAccount()) return;
      const text = e instanceof Error && e.message ? e.message : 'Send Failed. Please Try Again';
      toast.error(formatPopupText(text));
    } finally {
      sendInFlightRef.current = false;
      if (ownsAccount()) setIsSending(false);
    }
  };

  // ═══════════════════ RECEIVE ═══════════════════

  /* The Send pane's own record, loaded when the pane opens. */
  useEffect(() => {
    if (activeTab === 'send' && sent === null) void loadSent('reset');
  }, [activeTab, sent, loadSent]);

  useEffect(() => {
    if (activeTab === 'receive' && incoming === null) void loadIncoming('reset');
  }, [activeTab, incoming, loadIncoming]);

  // A credit that lands while the pane is open should appear without a reload.
  useEffect(() => {
    if (activeTab !== 'receive' || !user?.id) return;
    return masterBus.subscribeDebounced(
      'BALANCE_UPDATED',
      () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        void loadIncoming('refresh');
      },
      1500
    );
  }, [activeTab, user?.id, loadIncoming]);

  const profileLink = useMemo(() => {
    if (!user?.id) return '';
    // A profile link is a WEB link on every target: the public origin, never
    // the webview's own (capacitor://localhost), with the web sub-path.
    return `${publicOrigin()}/hub/club-arena/profile/${user.id}`;
  }, [user?.id]);

  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current) {
        clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = null;
      }
    };
  }, []);

  const copyText = async (text: string, which: 'id' | 'link') => {
    try {
      if (!(await copyTextShared(text, 'PlayerWalletPage.copy'))) throw new Error('no clipboard');
      if (!ownsAccount()) return;
      setCopied(which);
      toast.success(which === 'id' ? 'Player ID Copied' : 'Profile Link Copied');
      if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = setTimeout(() => {
        copyResetTimerRef.current = null;
        if (ownsAccount()) setCopied(null);
      }, 2000);
    } catch {
      // No clipboard permission (older WebViews, some in-app browsers). The
      // text is on screen and selectable; say so instead of failing silently.
      if (ownsAccount()) toast.info('Select The Text To Copy It');
    }
  };

  // ═══════════════════ EARN ═══════════════════
  const loadProgress = useCallback(async () => {
    if (!user?.id) return;
    try {
      const data = await storeFetch<RewardsProgress & { success: boolean }>(
        '/api/rewards/progress',
        { expectedUserId: user.id }
      );
      if (ownsAccount()) {
        setProgress({
          earnedToday: Number(data.earnedToday) || 0,
          dailyCap: Number(data.dailyCap) || 0,
          dailyRemaining: Number(data.dailyRemaining) || 0,
          loginStreak: Number(data.loginStreak) || 0,
          loginClaimedToday:
            typeof data.loginClaimedToday === 'boolean' ? data.loginClaimedToday : null,
          nextLoginReward: Number(data.nextLoginReward) || 0,
          multiplier: Number(data.multiplier) || 1,
          isVip: Boolean(data.isVip),
          partial: Boolean(data.partial),
        });
        /* The route knows whether today is claimed; the button should not
           wait for a click to find out. `true` only - `null` (could not tell)
           leaves the button live, because refusing a claim on a read failure
           would cost a real player a real payout. */
        if (data.loginClaimedToday === true) setClaimedToday(true);
        setProgressError(false);
      }
    } catch (err) {
      reportError(err, 'PlayerWalletPage.loadProgress');
      if (ownsAccount()) setProgressError(true);
    }
  }, [user?.id, isMounted]);

  const lifetimeSeqRef = useRef(0);
  const loadLifetime = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!user?.id) return;
      const seq = ++lifetimeSeqRef.current;
      if (!options?.silent) setLifetime(undefined);
      const stats = await DiamondService.getLifetimeStats(user.id);
      if (ownsAccount() && lifetimeSeqRef.current === seq) {
        if (stats !== null || !options?.silent) setLifetime(stats);
      }
    },
    [user?.id, isMounted]
  );

  useEffect(() => {
    if (activeTab === 'earn' && progress === null && !progressError) void loadProgress();
  }, [activeTab, progress, progressError, loadProgress]);

  useEffect(() => {
    if (activeTab === 'earn' && lifetime === undefined) void loadLifetime();
    // `lifetime` is deliberately not a dependency: it is reset to undefined by
    // loadLifetime itself, and re-running on every settle would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, loadLifetime]);

  /* A claim, a gift or a purchase changes the lifetime figures; re-sum them
     while the pane is open rather than serving the number from before. */
  useEffect(() => {
    if (activeTab !== 'earn' || !user?.id) return;
    return masterBus.subscribeDebounced(
      'BALANCE_UPDATED',
      () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        void loadLifetime({ silent: true });
      },
      1500
    );
  }, [activeTab, user?.id, loadLifetime]);

  const handleClaimDaily = async () => {
    if (!user?.id || claiming) return;
    setClaiming(true);
    try {
      /* The route answers 200 for "already claimed today" with success:true
         and alreadyClaimed:true, and 200 success:false for "not eligible" /
         "temporarily unavailable". storeFetch throws on success:false, so the
         soft outcomes arrive here and the hard ones arrive in the catch. */
      const data = await storeFetch<DailyClaimResponse>('/api/rewards/daily-login', {
        body: {},
        expectedUserId: user.id,
      });
      if (!ownsAccount()) return;
      if (data.claimed) {
        toast.success(
          `+${fmtNum(data.awarded ?? data.diamondsAwarded ?? 0)} Diamonds Claimed${data.streak && data.streak > 1 ? ` (${data.streak}-Day Streak)` : ''}`
        );
        setClaimedToday(true);
        loadDiamonds(user.id, { force: true });
        masterBus.emit('BALANCE_UPDATED', { source: 'daily_login', userId: user.id });
      } else if (data.alreadyClaimed) {
        toast.info('Today Is Already Claimed. Come Back Tomorrow');
        setClaimedToday(true);
      } else {
        toast.info(formatPopupText(data.message || 'Nothing To Claim Right Now'));
      }
      void loadProgress();
    } catch (err) {
      const text =
        err instanceof Error && err.message ? err.message : 'Claim Failed. Please Try Again';
      if (ownsAccount()) toast.error(formatPopupText(text));
    } finally {
      if (ownsAccount()) setClaiming(false);
    }
  };

  // ═══════════════════ ADD CHIPS / CASH OUT ═══════════════════
  /*
   * Chips enter and leave a player's wallet through a CLUB: an agent or the
   * club cashier moves them. With a club in context the honest destination is
   * that club's cashier page, which performs the operation. Without one, the
   * sheet explains who to ask. Neither path ends in the dead FUNDING_ENDPOINT.
   */
  /* ADD CHIPS ASKS YOUR AGENT (owner, 2026-12-05): with a club in context it
     opens the conversation with the agent this player is under, the request
     waiting as ghost text (services/AddChipsRequest.ts). A member with no
     agent in that club still goes to the club cashier. */
  const [askingAgent, setAskingAgent] = useState(false);
  const goAddChips = async () => {
    if (askingAgent) return;
    setAskingAgent(true);
    try {
      let resolvedClub = currentClubId;
      if (!resolvedClub && urlClubPromiseRef.current) {
        const awaited = await urlClubPromiseRef.current;
        if (!ownsAccount()) return;
        if (awaited && awaited !== DIAMOND_ARENA_SLUG) resolvedClub = awaited;
      }
      if (resolvedClub) {
        const currentClubId = resolvedClub;
        const agentId = user?.id ? await readUplineAgentId(user.id, currentClubId) : null;
        if (!ownsAccount()) return;
        if (agentId) navigate(addChipsMessagePath(agentId));
        else navigate(`/clubs/${currentClubId}/cashier`);
        return;
      }
      if (user?.id) {
        const fallback = await readAnyUplineAgentTarget(user.id);
        if (!ownsAccount()) return;
        if (fallback.agentId) {
          navigate(addChipsMessagePath(fallback.agentId));
          return;
        }
        if (fallback.clubId) {
          navigate(`/clubs/${fallback.clubId}/cashier`);
          return;
        }
      }
      setShowDepositModal(true);
    } finally {
      if (ownsAccount()) setAskingAgent(false);
    }
  };
  const goCashOut = async () => {
    let resolvedClub = currentClubId;
    if (!resolvedClub && urlClubPromiseRef.current) {
      const awaited = await urlClubPromiseRef.current;
      if (!ownsAccount()) return;
      if (awaited && awaited !== DIAMOND_ARENA_SLUG) resolvedClub = awaited;
    }
    if (resolvedClub) navigate(`/clubs/${resolvedClub}/cashier`);
    else setShowWithdrawModal(true);
  };
  const goBuyDiamonds = () => navigate('/marketplace?tab=diamonds');
  /* The arena is entered as the club it is (CarouselSection does the same). */
  const goDiamondArena = () => navigate(`/clubs/${DIAMOND_ARENA_SLUG}`);
  /* Short of the cheapest seat: the store, carrying the way back. The
     marketplace validates `next` with safeInAppRedirect and offers
     "Continue To The Diamond Arena" once the diamonds land. */
  const goBuyDiamondsToSitDown = () =>
    navigate(
      `/marketplace?tab=diamonds&next=${encodeURIComponent(`/clubs/${DIAMOND_ARENA_SLUG}`)}`
    );

  const escrow = balances.PLAYER.locked;
  /** Offline outranks whatever the last read said: nothing is live. */
  const ledgerState: LedgerReadState | 'offline' = isOnline ? ledgerRead : 'offline';

  return (
    <div className="wallet-page arena-workspace" data-arena-surface="wallet">
      {/* #SmarterDesign (Dan 2026-11-27): the arena mast carries the title and
          the chrome "?", whose panel holds what the wallet is for. */}
      <ArenaWorkspaceHeader
        area="cashier"
        title="Wallet"
        summary="Your Chip Balance, Where It Sits, And Every Transfer In Or Out."
      />
      <CashierWorkspace
        compact
        title="Wallet"
        summary="Your Chip Balance, Where It Sits, And Every Transfer In Or Out."
        hasVisibleTitle
      >
        {/* ═══════════ THE BALANCE - one centred figure, the Cashier's ink ═══════════ */}
        <section
          className="wallet-balance arena-case arena-ops-case"
          aria-labelledby="vault-hero-title"
        >
          <img
            className="wallet-balance__art"
            src={HERO_ART}
            alt=""
            aria-hidden="true"
            fetchPriority="high"
            decoding="async"
          />
          {/* "Total Balance" was a lie of omission. This figure is BUSINESS +
              PLAYER + PROMO, and only the PLAYER wallet buys into a game: an
              agent with 40,000 in commissions and 200 in chips read "Total
              Balance 40,200" and then could not sit down for 400. Different
              accounts do not become one balance by being summed, so the label
              says what the sum IS and the playable figure is stated beside it. */}
          <h2 id="vault-hero-title" className="wallet-balance__label">
            All Wallets Combined
          </h2>
          <div className="wallet-balance__figure" aria-live="polite">
            {formatWalletChips(animatedTotal)}
          </div>
          <dl className="wallet-balance__meta">
            <div className="wallet-balance__item is-live arena-meter">
              <dt>Playable Now</dt>
              <dd>{formatWalletChips(balances.PLAYER.available)}</dd>
            </div>
            <div className="wallet-balance__item is-diamond arena-meter">
              <dt>Diamonds</dt>
              {/* A READOUT, not a control. The Buy Diamonds plate below is the
                  control. */}
              <dd className="hero-diamonds">
                <span aria-label={`${animatedDiamonds.toLocaleString()} Diamonds`}>
                  {animatedDiamonds.toLocaleString()}
                </span>
              </dd>
            </div>
            {escrow > 0 && (
              <div className="wallet-balance__item is-held arena-meter">
                <dt>In Escrow</dt>
                <dd>{formatWalletChips(escrow)} Chips Secured At The Table</dd>
              </div>
            )}
            {walletSummary && walletSummary.inArena > 0 && (
              <div className="wallet-balance__item is-held arena-meter">
                <dt>In The Arena</dt>
                <dd>{fmtNum(walletSummary.inArena)} Diamonds At Your Diamond Arena Seat</dd>
              </div>
            )}
          </dl>
        </section>

        {/* ═══════════ THE ACTION DOCK - the painted Cashier dock art ═══════════
            The Cashier's own dock, printed with this wallet's four doors. Its
            line says what the ledger read actually returned (launch audit
            2026-10-09, P-15): Synced, Reading, Unavailable or Offline. Send,
            Receive and Earn are the tabs directly below, so they are not
            printed twice. */}
        <div className="wallet-dock arena-case arena-ops-case">
          <div className={`wallet-dock__line is-${LEDGER_STATUS[ledgerState].ink}`} role="status">
            {LEDGER_STATUS[ledgerState].status.replace(' // ', ' ')}
          </div>
          <div
            className="wallet-dock__actions arena-switch arena-ops-keys"
            role="group"
            aria-label="Wallet Actions"
          >
            <button
              type="button"
              className="wallet-dock__action is-lit"
              onClick={() => void goAddChips()}
              aria-busy={askingAgent}
            >
              Add Chips
            </button>
            <button type="button" className="wallet-dock__action" onClick={goCashOut}>
              Cash Out
            </button>
            <button
              type="button"
              className="wallet-dock__action"
              onClick={() => navigate('/transactions')}
              aria-label="Full History"
            >
              History
            </button>
            <button
              type="button"
              className="wallet-dock__action"
              onClick={() => setShowDisputeModal(true)}
              disabled={!currentClubId}
              title={
                currentClubId ? 'Raise A Dispute' : 'Enter A Club First To Raise A Dispute There'
              }
            >
              Dispute
            </button>
          </div>
        </div>

        {/* THE OTHER WAY TO GET CHIPS (Dan 2026-09-10). The cashier is where a
          player comes when they have none, so the door belongs here too: it
          shows only when this club's host has a game open and the player holds
          enough diamonds to get in. */}
        {currentClubId ? (
          <DiamondsToChipsButton
            clubId={currentClubId}
            size="large"
            className="wallet-diamond-games"
            onGo={(to) => navigate(to)}
          />
        ) : null}

        {/* ═══════════ TABS ═══════════ */}
        <div
          className="wallet-tabs arena-switch"
          role="tablist"
          aria-label="Wallet Sections"
          onKeyDown={handleTabKeyDown}
        >
          {WALLET_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              /* `id` added 2026-08-25. The panel below points back here with
               aria-labelledby, and without an id that reference dangled. */
              id={`wallet-tab-${tab}`}
              role="tab"
              tabIndex={activeTab === tab ? 0 : -1}
              aria-selected={activeTab === tab}
              aria-controls={`wallet-panel-${tab}`}
              className={activeTab === tab ? 'active' : ''}
              onClick={() => setActiveTab(tab)}
            >
              {TAB_LABEL[tab]}
            </button>
          ))}
        </div>

        {/* ═══════════ TAB CONTENT ═══════════ */}
        {/* One panel element, re-identified as the active tab changes, is the
          correct shape for a tablist that renders only the selected pane. */}
        <div
          className="wallet-content"
          id={`wallet-panel-${activeTab}`}
          role="tabpanel"
          aria-labelledby={`wallet-tab-${activeTab}`}
        >
          {/* WALLETS */}
          {activeTab === 'overview' && (
            <div className="wallet-rows arena-case arena-ops-case">
              <PromoPlayThroughProgress clubId={currentClubId} />
              <DiamondPlate
                diamonds={diamonds}
                summary={walletSummary}
                onBuy={goBuyDiamonds}
                onBuyToSitDown={goBuyDiamondsToSitDown}
                onArena={goDiamondArena}
              />
              {(Object.keys(WALLET_CONFIG) as WalletType[]).map((type) => (
                <WalletPlate
                  key={type}
                  type={type}
                  available={balances[type].available}
                  locked={balances[type].locked}
                  total={balances[type].total}
                  totalOfAll={totalBalance}
                />
              ))}
            </div>
          )}

          {/* SEND */}
          {activeTab === 'send' && (
            <div className="wallet-grid">
              <section
                className="vault-panel arena-case arena-ops-case"
                aria-labelledby="send-diamonds-title"
              >
                <h3 id="send-diamonds-title" className="vault-panel__title arena-section-title">
                  Send Diamonds To A Friend
                </h3>
                <p className="vault-panel__sub">
                  Diamonds Move Instantly To Any Accepted Friend. Gifts Cannot Be Reversed.
                </p>
                <div className="vault-form">
                  <label className="vault-field">
                    <span className="vault-field__label">Recipient</span>
                    <select
                      className="vault-select arena-ops-well"
                      value={recipientId}
                      onChange={(e) => setRecipientId(e.target.value)}
                      disabled={friends === null || friends.length === 0}
                    >
                      <option value="">
                        {friends === null
                          ? 'Loading Friends...'
                          : friends.length === 0
                            ? friendsError
                              ? 'Could Not Load Friends'
                              : 'No Accepted Friends Yet'
                            : 'Choose A Friend'}
                      </option>
                      {(friends || []).map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="vault-field">
                    <span className="vault-field__label">Amount (Diamonds)</span>
                    <input
                      className="vault-input arena-ops-well"
                      type="number"
                      inputMode="numeric"
                      min={MIN_DIAMOND_SEND}
                      max={Math.max(MIN_DIAMOND_SEND, sendable)}
                      step={1}
                      placeholder={`${MIN_DIAMOND_SEND}`}
                      value={sendAmount}
                      onChange={(e) => setSendAmount(e.target.value)}
                    />
                  </label>
                  <div className="vault-form__row">
                    <span className="vault-form__hint">
                      {walletSummary === null
                        ? `On Hand: ${fmtNum(diamonds)} Diamonds (Sendable Amount Could Not Be Read)`
                        : `Sendable: ${fmtNum(sendable)} Diamonds`}
                      {heldCollateral > 0
                        ? `. ${fmtNum(heldCollateral)} Bought Recently Are Held Until The Refund Window Closes`
                        : ''}
                    </span>
                    <button
                      type="button"
                      className="vault-btn primary"
                      onClick={handleSendDiamonds}
                      disabled={isSending || !recipientId || !sendAmount}
                    >
                      {isSending ? 'Sending...' : 'Send Diamonds'}
                    </button>
                  </div>
                  {friends !== null && friends.length === 0 && !friendsError && (
                    <p className="vault-form__hint">
                      Add Friends From The{' '}
                      <button
                        type="button"
                        className="vault-link"
                        onClick={() => navigate('/friends')}
                      >
                        Friends Page
                      </button>{' '}
                      To Send Them Diamonds.
                    </p>
                  )}
                  {friendsError && (
                    <p className="vault-form__hint" role="alert">
                      Your Friend List Could Not Be Loaded.{' '}
                      <button
                        type="button"
                        className="vault-link"
                        onClick={() => void loadFriends()}
                      >
                        Retry
                      </button>
                    </p>
                  )}
                </div>
              </section>

              <section
                className="vault-panel arena-case arena-ops-case"
                aria-labelledby="club-chip-transfer-title"
              >
                <h3
                  id="club-chip-transfer-title"
                  className="vault-panel__title arena-section-title"
                >
                  Manage Club Chips
                </h3>
                <p className="vault-panel__sub">
                  Chips Belong To Their Club. Open The Club Cashier To View Your Balance And
                  Available Transfers.
                </p>
                <button
                  type="button"
                  className="vault-btn primary"
                  onClick={() =>
                    navigate(currentClubId ? `/clubs/${currentClubId}/cashier` : '/cashier')
                  }
                >
                  Open Club Cashier
                </button>
              </section>

              {/* THE SEND CONFIRMS ITSELF.
                A completed transfer used to leave no trace the player could
                go back to: the toast expires, the Receive pane filters to
                credits, and the Ledger tab reads the CHIP tables, so a sent
                diamond appeared on no surface in this wallet. */}
              <section
                className="vault-panel arena-case arena-ops-case"
                aria-labelledby="sent-title"
              >
                <h3 id="sent-title" className="vault-panel__title arena-section-title">
                  Diamonds You Have Sent
                </h3>
                <p className="vault-panel__sub">
                  Every Gift You Have Sent, Newest First. A Refund Appears Here Too, Because A
                  Returned Gift Is Part Of The Same Story.
                </p>
                {sent === null && <div className="vault-empty">Loading Your Sends...</div>}
                {sent !== null && sentError && sent.length === 0 && (
                  <div className="vault-empty" role="alert">
                    Could Not Load Your Sends.{' '}
                    <button
                      type="button"
                      className="vault-link"
                      onClick={() => void loadSent('reset')}
                    >
                      Retry
                    </button>
                  </div>
                )}
                {sent !== null && !sentError && sent.length === 0 && (
                  <div className="vault-empty">
                    You Have Not Sent Any Diamonds Yet. Pick A Friend Above.
                  </div>
                )}
                {sent !== null && sent.length > 0 && (
                  <ul className="incoming-list">
                    {sent.map((row) => (
                      <li key={row.id} className="incoming-row arena-ledger-row">
                        <div className="incoming-row__body">
                          <span className="incoming-row__label">{formatPopupText(row.label)}</span>
                          <span className="incoming-row__desc">{describeRow(row, 'Sent To')}</span>
                        </div>
                        <div className="incoming-row__side">
                          {/* The sign comes from the ROW, not from the pane. A
                            refund sits in this list and is a credit; printing
                            a bare minus on everything here would tell a player
                            their returned diamonds had left again. */}
                          <span
                            className={`incoming-row__amount${row.amount < 0 ? ' is-outgoing' : ''}`}
                          >
                            {row.amount < 0 ? '-' : '+'}
                            {fmtNum(Math.abs(row.amount))}
                          </span>
                          <time className="incoming-row__time" dateTime={row.createdAt}>
                            {new Date(row.createdAt).toLocaleDateString(undefined, {
                              month: 'short',
                              day: 'numeric',
                            })}
                          </time>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                {/* The tail: the prefetch sentinel, the retry after a failed
                  later page, the manual control, and the end line. One
                  component, because Receive below carries the same four. */}
                <DiamondLedgerMore
                  rowCount={sent === null ? 0 : sent.length}
                  hasMore={sentHasMore}
                  loadingMore={sentLoadingMore}
                  error={sentError}
                  onLoadMore={() => void loadSent('more')}
                  moreLabel="Load Older Sends"
                  errorLabel="Could Not Load Older Sends."
                  endLine={`That Is Every Diamond You Have Sent. ${fmtNum(sent?.length ?? 0)} Entries.`}
                />
              </section>
            </div>
          )}

          {/* RECEIVE */}
          {activeTab === 'receive' && user?.id && (
            <div className="wallet-grid">
              <section
                className="vault-panel arena-case arena-ops-case"
                aria-labelledby="receive-title"
              >
                <h3 id="receive-title" className="vault-panel__title arena-section-title">
                  Receive Diamonds And Chips
                </h3>
                <p className="vault-panel__sub">
                  Friends Send Diamonds From Their Wallet. Chips Arrive From Your Club Cashier Or
                  Agent.
                </p>
                <dl className="receive-ids">
                  <div className="receive-ids__row arena-ledger-row">
                    <dt>Player Number</dt>
                    <dd>
                      <span className="receive-ids__value">
                        {playerNumber ? `#${playerNumber}` : 'Assigned After First Login'}
                      </span>
                    </dd>
                  </div>
                  <div className="receive-ids__row arena-ledger-row">
                    <dt>Player ID</dt>
                    <dd>
                      <code className="receive-ids__value mono">{user.id}</code>
                      <button
                        type="button"
                        className="vault-btn small"
                        onClick={() => void copyText(user.id, 'id')}
                        aria-label="Copy Player ID"
                      >
                        {copied === 'id' ? 'Copied' : 'Copy'}
                      </button>
                    </dd>
                  </div>
                  <div className="receive-ids__row arena-ledger-row">
                    <dt>Profile Link</dt>
                    <dd>
                      <code className="receive-ids__value mono">{profileLink}</code>
                      <button
                        type="button"
                        className="vault-btn small"
                        onClick={() => void copyText(profileLink, 'link')}
                        aria-label="Copy Profile Link"
                      >
                        {copied === 'link' ? 'Copied' : 'Copy'}
                      </button>
                    </dd>
                  </div>
                </dl>
                <div className="vault-form__row">
                  <span className="vault-form__hint">
                    Share Your Profile So Friends Can Add You, Then Send.
                  </span>
                  <button type="button" className="vault-btn" onClick={() => navigate('/friends')}>
                    Manage Friends
                  </button>
                </div>
              </section>

              <section
                className="vault-panel arena-case arena-ops-case"
                aria-labelledby="incoming-title"
              >
                <h3 id="incoming-title" className="vault-panel__title arena-section-title">
                  Diamonds Received
                </h3>
                <p className="vault-panel__sub">
                  Every Credit That Landed In Your Diamond Ledger, Newest First.
                </p>
                {incoming === null && <div className="vault-empty">Loading Your Ledger...</div>}
                {/* The FIRST read failed, so there is nothing to show. */}
                {incoming !== null && incomingError && incoming.length === 0 && (
                  <div className="vault-empty" role="alert">
                    Could Not Load Incoming Diamonds.{' '}
                    <button
                      type="button"
                      className="vault-link"
                      onClick={() => void loadIncoming('reset')}
                    >
                      Retry
                    </button>
                  </div>
                )}
                {incoming !== null && !incomingError && incoming.length === 0 && (
                  <div className="vault-empty">
                    No Diamonds Received Yet. Claim Your Daily Login From The Earn Tab.
                  </div>
                )}
                {incoming !== null && incoming.length > 0 && (
                  <ul className="incoming-list">
                    {incoming.map((row) => (
                      <li key={row.id} className="incoming-row arena-ledger-row">
                        <div className="incoming-row__body">
                          <span className="incoming-row__label">{formatPopupText(row.label)}</span>
                          <span className="incoming-row__desc">
                            {describeRow(row, 'Received From')}
                          </span>
                        </div>
                        <div className="incoming-row__side">
                          <span className="incoming-row__amount">+{fmtNum(row.amount)}</span>
                          <time className="incoming-row__time" dateTime={row.createdAt}>
                            {new Date(row.createdAt).toLocaleDateString(undefined, {
                              month: 'short',
                              day: 'numeric',
                            })}
                          </time>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                {/* The tail, the same component the Send pane uses: a sentinel
                  that starts the next page a screenful early, the retry for a
                  later page that failed (the pages already read stay), the
                  manual control that is never taken away, and the line that
                  says the ledger has ended. Before any of it the pane simply
                  stopped at 25 rows and a player could not tell a full ledger
                  from a truncated one. */}
                <DiamondLedgerMore
                  rowCount={incoming === null ? 0 : incoming.length}
                  hasMore={incomingHasMore}
                  loadingMore={incomingLoadingMore}
                  error={incomingError}
                  onLoadMore={() => void loadIncoming('more')}
                  moreLabel="Load Older Diamonds"
                  errorLabel="Could Not Load Older Diamonds."
                  endLine={`That Is Every Diamond You Have Received. ${fmtNum(incoming?.length ?? 0)} Credits.`}
                />
              </section>
            </div>
          )}

          {/* EARN */}
          {activeTab === 'earn' && (
            <div className="wallet-grid">
              <RewardGateway lane="missions" wallet inline>
                <section
                  className="vault-panel accent arena-case arena-ops-case"
                  aria-labelledby="daily-title"
                >
                  <h3 id="daily-title" className="vault-panel__title arena-section-title">
                    Daily Login Reward
                  </h3>
                  <p className="vault-panel__sub">
                    Claim Once A Day. The Payout Climbs With Your Streak, Up To 25 Diamonds.
                    {progress && progress.nextLoginReward > 0 && !claimedToday
                      ? ` Your Next Claim Pays ${fmtNum(progress.nextLoginReward)}.`
                      : ''}
                    {progress && claimedToday && progress.nextLoginReward > 0
                      ? ` Tomorrow Pays ${fmtNum(progress.nextLoginReward)}.`
                      : ''}
                  </p>
                  {progress?.partial && (
                    <p className="vault-panel__sub" role="status">
                      Some Of These Figures Could Not Be Read Just Now And May Be Low. The Claim
                      Itself Is Unaffected.
                    </p>
                  )}
                  <dl className="earn-stats">
                    <div className="earn-stat arena-meter">
                      <dt>Streak</dt>
                      <dd>
                        {progress
                          ? `${fmtNum(progress.loginStreak)} Days`
                          : progressError
                            ? 'Unavailable'
                            : 'Checking'}
                      </dd>
                    </div>
                    <div className="earn-stat arena-meter">
                      <dt>Earned Today</dt>
                      <dd>
                        {progress
                          ? `${fmtNum(progress.earnedToday)} / ${fmtNum(progress.dailyCap)}`
                          : progressError
                            ? 'Unavailable'
                            : 'Checking'}
                      </dd>
                    </div>
                    <div className="earn-stat arena-meter">
                      <dt>Multiplier</dt>
                      <dd>
                        {progress
                          ? `${progress.multiplier}x${progress.isVip ? ' VIP' : ''}`
                          : progressError
                            ? 'Unavailable'
                            : 'Checking'}
                      </dd>
                    </div>
                  </dl>
                  {progress && progress.dailyCap > 0 && (
                    <div
                      className="earn-meter"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={progress.dailyCap}
                      aria-valuenow={Math.min(progress.earnedToday, progress.dailyCap)}
                      aria-label="Diamonds Earned Today"
                    >
                      <div
                        className="earn-meter__fill"
                        style={{
                          width: `${Math.min(100, (progress.earnedToday / progress.dailyCap) * 100)}%`,
                        }}
                      />
                    </div>
                  )}
                  <div className="vault-form__row">
                    <span className="vault-form__hint">
                      {progressError ? (
                        <>
                          Reward Status Is Unavailable.{' '}
                          <button
                            type="button"
                            className="vault-link"
                            onClick={() => {
                              setProgressError(false);
                              void loadProgress();
                            }}
                          >
                            Retry
                          </button>
                        </>
                      ) : (
                        'Diamonds Land In Your Wallet Instantly.'
                      )}
                    </span>
                    <button
                      type="button"
                      className="vault-btn primary"
                      onClick={handleClaimDaily}
                      disabled={claiming || claimedToday}
                    >
                      {claiming
                        ? 'Claiming...'
                        : claimedToday
                          ? 'Claimed Today'
                          : 'Claim Daily Diamonds'}
                    </button>
                  </div>
                </section>
              </RewardGateway>

              <section
                className="vault-panel arena-case arena-ops-case"
                aria-labelledby="lifetime-title"
              >
                <h3 id="lifetime-title" className="vault-panel__title arena-section-title">
                  Lifetime Diamonds
                </h3>
                <p className="vault-panel__sub">
                  From Your Diamond Ledger. Earned Is Every Credit; Spent Is Every Debit.
                </p>
                <dl className="earn-stats">
                  <div className="earn-stat arena-meter">
                    <dt>Earned</dt>
                    <dd className="positive">
                      {lifetime
                        ? fmtNum(lifetime.lifetimeEarned)
                        : lifetime === null
                          ? 'Unavailable'
                          : 'Checking'}
                    </dd>
                  </div>
                  <div className="earn-stat arena-meter">
                    <dt>Spent</dt>
                    <dd>
                      {lifetime
                        ? fmtNum(lifetime.lifetimeSpent)
                        : lifetime === null
                          ? 'Unavailable'
                          : 'Checking'}
                    </dd>
                  </div>
                  <div className="earn-stat arena-meter">
                    <dt>On Hand</dt>
                    <dd className="diamond">{fmtNum(diamonds)}</dd>
                  </div>
                </dl>
                {lifetime === null && (
                  <p className="vault-form__hint" role="alert">
                    Your Lifetime Totals Could Not Be Read.{' '}
                    <button
                      type="button"
                      className="vault-link"
                      onClick={() => void loadLifetime()}
                    >
                      Retry
                    </button>
                  </p>
                )}
              </section>

              {/* Phase 5: the split behind Earned and Spent - every diamond by
                what it bought and by where it came from, summed in SQL over
                the whole ledger. DIAMONDS ONLY. */}
              <section
                className="vault-panel span2 arena-case arena-ops-case"
                aria-labelledby="flow-title"
              >
                <h3 id="flow-title" className="vault-panel__title arena-section-title">
                  Where Your Diamonds Go
                </h3>
                <p className="vault-panel__sub">
                  Every Diamond You Spent, By What It Bought. Every Diamond You Earned, By Where It
                  Came From. Summed From Your Whole Ledger.
                </p>
                <DiamondFlowPanel userId={user?.id} />
              </section>

              <section
                className="vault-panel span2 arena-case arena-ops-case"
                aria-labelledby="earn-more-title"
              >
                <h3 id="earn-more-title" className="vault-panel__title arena-section-title">
                  More Ways To Earn
                </h3>
                <div className="earn-doors">
                  <button
                    type="button"
                    className="earn-door arena-ledger-row"
                    onClick={() => navigate('/rakeback')}
                  >
                    <span className="earn-door__title">Rakeback</span>
                    <span className="earn-door__sub">Chips Back On Every Raked Hand You Play.</span>
                  </button>
                  <button
                    type="button"
                    className="earn-door arena-ledger-row"
                    onClick={() => navigate(withClubContext('/challenges', linkClubId))}
                  >
                    <span className="earn-door__title">Daily Challenges</span>
                    <span className="earn-door__sub">Complete Missions For Diamond Payouts.</span>
                  </button>
                  <button
                    type="button"
                    className="earn-door arena-ledger-row"
                    onClick={() => navigate('/bonuses')}
                  >
                    <span className="earn-door__title">Bonuses</span>
                    <span className="earn-door__sub">
                      Your Daily Club Arena Bonus And Club Promotions.
                    </span>
                  </button>
                  <button
                    type="button"
                    className="earn-door arena-ledger-row"
                    onClick={() => navigate('/promotions')}
                  >
                    <span className="earn-door__title">Promotions</span>
                    <span className="earn-door__sub">
                      Club Promos, Leaderboards And Prize Pools.
                    </span>
                  </button>
                  <button
                    type="button"
                    className="earn-door arena-ledger-row"
                    onClick={() => navigate('/achievements')}
                  >
                    <span className="earn-door__title">Achievements</span>
                    <span className="earn-door__sub">Milestones, Badges, And Unlock Progress.</span>
                  </button>
                  <button
                    type="button"
                    className="earn-door arena-ledger-row"
                    onClick={() => navigate('/vip')}
                  >
                    <span className="earn-door__title">VIP Status</span>
                    <span className="earn-door__sub">Membership And Included Benefits.</span>
                  </button>
                </div>
              </section>
            </div>
          )}

          {/* LEDGER */}
          {activeTab === 'history' && user?.id && (
            <div className="wallet-grid single">
              <section
                className="vault-panel arena-case arena-ops-case"
                aria-labelledby="ledger-title"
              >
                <h3 id="ledger-title" className="vault-panel__title arena-section-title">
                  Wallet Ledger
                </h3>
                <TransactionHistory walletId={user.id} limit={50} />
              </section>
              {/* Phase 7 (roadmap 9.5): a statement the player can AUDIT, not a
                feed. The feed this replaces asked chip_ledger for legs where the
                player was performed_by or to_entity_id, so every chip that LEFT
                the player was invisible. The statement shows both directions and
                the nightly reading the balance is checked against. */}
              <section className="vault-panel vault-panel--statement" aria-labelledby="audit-title">
                <h3 id="audit-title" className="vault-panel__title arena-section-title">
                  Chip Statement
                </h3>
                <ChipStatement scope="player" />
              </section>
              {/* Phase 4: the Diamond Arena's own statement - every session,
                every buy-in and cash-out, and that each one reconciles. Read
                only; the live paths are atomic. DIAMONDS ONLY. */}
              <section
                className="vault-panel arena-case arena-ops-case"
                aria-labelledby="arena-statement-title"
              >
                <h3 id="arena-statement-title" className="vault-panel__title arena-section-title">
                  Diamond Arena Statement
                </h3>
                <p className="vault-panel__sub">
                  Every Buy-In And Cash-Out At Your Diamond Arena Seats, And Whether Each One
                  Reconciles With Your Wallet.
                </p>
                <DiamondArenaStatement userId={user.id} />
              </section>
            </div>
          )}
        </div>
      </CashierWorkspace>

      {/* ═══════════ MODALS ═══════════ */}
      <RewardsOverlayPortal>
        <DepositWithdrawModal
          isOpen={showDepositModal}
          onClose={() => setShowDepositModal(false)}
          mode="deposit"
          userId={user?.id || ''}
          currentBalance={balances.PLAYER.available}
          onComplete={() => user?.id && loadBalances(user.id, { force: true })}
        />
        <DepositWithdrawModal
          isOpen={showWithdrawModal}
          onClose={() => setShowWithdrawModal(false)}
          mode="withdraw"
          userId={user?.id || ''}
          currentBalance={balances.PLAYER.available}
          onComplete={() => user?.id && loadBalances(user.id, { force: true })}
        />
        <DisputeSubmitModal
          isOpen={showDisputeModal && Boolean(currentClubId)}
          onClose={() => setShowDisputeModal(false)}
          clubId={currentClubId ?? ''}
        />
      </RewardsOverlayPortal>
    </div>
  );
}
