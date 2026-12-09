/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  pendingSessionSummary — carry the session result across the route change
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan, 2026-08-18: "when you leave table, it should always auto take you to the
 * lobby, your Session Complete should show up as a pop up in the lobby page."
 *
 * THE PROBLEM THIS SOLVES
 *
 * Every number in that modal lived in `useRef`s inside TablePage
 * (useTableSession.ts: sessionStartRef, handsPlayedRef, handsWonRef,
 * biggestPotRef, peakStackRef, sessionPLRef, totalRebuysRef) and was passed
 * straight into the modal as props. Nothing else held them: no store, no
 * localStorage, no DB row - the notification written on leave carries only P/L
 * and hand count, not duration, biggest pot, peak stack or rebuys.
 *
 * So the modal could only render while TablePage was still mounted, which is
 * exactly why it appeared ON the table. Navigate to the lobby first and the
 * refs die with the component, taking the summary with them.
 *
 * This is the handoff: TablePage publishes the finished payload the moment it
 * knows the result, then navigates. The host at the app root picks it up and
 * shows it wherever the player has landed.
 *
 * WHY A MODULE, NOT A STORE OR ROUTER STATE
 *
 *  - Router state (`navigate('/', { state })`) is lost on refresh and is
 *    awkward for the multi-table path, which does not always navigate.
 *  - A Zustand slice would work, but this is a one-shot value with a single
 *    producer and a single consumer; a small subscribe-able module keeps it
 *    obvious. Same shape as confirmDialog's module-level bridge.
 *
 * Cash summaries stay in memory. Unacknowledged tournament reports survive a
 * reload in this browser session, scoped to their authenticated owner.
 */

/**
 * A tournament result. Present ONLY for tournament sessions.
 *
 * Dan 2026-08-20: "tournaments are never displayed by chips, only what place
 * you finished and how much you made."
 *
 * Chip counts are meaningless once a tournament is over — tournament chips have
 * no cash value, you cannot leave the table with them, and a player who min-
 * cashed with a huge stack earlier still finished where they finished. The cash
 * summary's whole vocabulary (profit/loss, biggest pot, peak stack) is the wrong
 * language for that, so when this block is present the summary renders a
 * different modal entirely rather than filling chip tiles with zeroes.
 */
import { readLocalSession } from '../lib/authUtils';
import type { Card } from '../components/table/CardImage';
import type { DiamondRecapTarget } from './diamondCashSessionRecap';

export interface TournamentResult {
  /** Owner of the cached display report, never payment authorization. */
  userId?: string;
  /** Durable elimination generation; another entry may finish in the same event. */
  finishSequence?: string;
  /** Entry price including its fee, in the event currency. */
  buyInAmount?: number;
  /** Tournament name for the header, e.g. "Early Bird Freeroll". */
  name?: string;
  /** Finishing position. null while still in play or if the row is unreadable. */
  finishPlace: number | null;
  /**
   * A satellite bust's place and prize are provisional until the satellite
   * settles: the settlement ranks every bust again and pays the left over
   * (Dan 2026-12-08: 414b178c showed "19th, 0" for a recorded "20th, 2").
   * While true the card says Pending; the ranking host clears it from the
   * settled row.
   */
  resultProvisional?: boolean;
  /** Immutable satellite award. Ranked awards retain their place and equal qualifiers share an unranked result. */
  satelliteQualification?: {
    targetId: string;
    deliveryKind: 'seat' | 'ticket' | 'cash';
    amount: number;
  };
  /** Field size, for the "3rd of 128" line. null when unknown. */
  entrants: number | null;
  /** Prize money awarded for the finish. 0 for a non-cashing finish. */
  prize: number;
  /** Bounty/PKO winnings, separate from the finish prize. */
  bountyWinnings: number;
  /** Bounties collected — knockouts. */
  knockouts: number;
  rebuys: number;
  addOns: number;
  /**
   * MYSTERY BOUNTY (Dan sections 43 and 44), the chest half broken out.
   *
   * `bountyWinnings` above is every bounty this player collected, which in a
   * mystery event includes the flat bounties paid before the chests opened.
   * These three say how much of it came out of a chest, how many chests, and
   * the biggest single one - the number a player actually tells people about.
   *
   * IN CENTS, like everything the mystery engine emits, and divided by 100
   * exactly once at the render boundary. `bountyWinnings` is in whole chips
   * because it comes off `tournament_players.bounty_winnings`, which is a
   * numeric column; mixing the two units silently would report a 5,000 chest
   * as 500,000.
   *
   * Optional: an older payload, or any non-mystery event, simply has none.
   */
  mysteryBounties?: number;
  mysteryBountyCents?: number;
  largestMysteryBountyCents?: number;
  /**
   * Is this a Spin?
   *
   * Only the card's BRANDING turns on this — a Spin is still a tournament and
   * every number above means exactly the same thing. It exists because the
   * ranking card hard-coded the word SPIN into its banner for every event, so
   * a 128-runner MTT finished under a Spin badge.
   *
   * Resolved by `isSpinTournament` from the tournament row (it checks both
   * `variant` and `tournament_type`), never guessed from the event name.
   *
   * Optional, defaulting to false: an older payload simply is not a Spin, and
   * that is the safe direction — a real Spin missing its badge is a cosmetic
   * loss, an MTT wearing one is a lie.
   */
  isSpin?: boolean;
  isSatellite?: boolean;
  formatKind?: 'mtt' | 'sng' | 'spin' | 'unknown';
  /** The hole cards the hero held when they won the tournament. */
  winningCards?: Card[];
  /**
   * The finished tournament's id (2026-08-29, round 12). What Play Again
   * needs to be a real button: with the id, the ranking card can read the
   * origin game's club, stake and variant and seat the player straight into
   * the open sibling game - the supply audit proved one always exists for
   * every seat-first stake. Without it (an older payload), Play Again keeps
   * its list-navigation fallback.
   */
  tournamentId?: string;
}

export function offersResultReplay(result?: TournamentResult): boolean {
  return (
    result?.formatKind === 'sng' &&
    !result.isSpin &&
    !result.isSatellite &&
    !result.satelliteQualification
  );
}

export interface SessionSummaryPayload {
  /** Read the completed sitting's hand metrics at its original leave boundary. */
  handStatsTarget?: { tableId: string; userId: string; asOf: number };
  /** UI tab retired only after the player acknowledges the completed result. */
  closeTableId?: string;
  closeSeat?: number;
  /** Canonical seat generation shared by every window. */
  closeOccupancyId?: string;
  /** A seat rebuild knows the durable finish, not this device session counters. */
  resultOnly?: boolean;
  arenaAsset?: 'chips' | 'diamonds';
  /** Read the finished custody, never the counters from this page's mount. */
  diamondRecap?: DiamondRecapTarget;
  /** Elapsed session time in SECONDS (not a timestamp). */
  duration: number;
  handsPlayed: number;
  handsWon: number;
  totalRebuys: number;
  /** Net chips: what you left with minus everything you bought in for. */
  profitLoss: number;
  biggestPot: number;
  peakStack: number;
  /** Shown in the header when known, e.g. "NLH 1/2". */
  tableName?: string;
  /**
   * Set for tournament sessions. Its presence — not a boolean flag — is what
   * switches the modal, so a tournament can never render half a cash summary
   * because someone forgot to set the flag.
   */
  tournament?: TournamentResult;
  vpipPercent?: number;
  totalBuyIn?: number;
  sessionStart?: number;
  sessionEnd?: number;
  /**
   * True when the cashout was DEFERRED (mid-hand leave): `profitLoss` is an
   * estimate built from the live stack at the moment of leaving, not the
   * settled number — the true cashout lands at settlement, after this popup
   * is already on screen. The card annotates the money line so the estimate
   * is never mistaken for the settled figure. Cash sessions only; a
   * tournament payload never sets it.
   */
  plPending?: boolean;
  /**
   * Set alongside `plPending`: everything the app-root host needs to find the
   * settlement on its own. The engine's processLeavePending credits the true
   * post-hand stack via atomic_credit_wallet_and_log, which writes ONE
   * wallet_transactions row (category 'cashout', this table, this user) —
   * that row IS the settled number, and RLS already lets a user read their
   * own rows. TablePage cannot watch for it (it navigates away and unmounts
   * immediately after publishing), so the host polls while the card is open
   * and swaps the estimate for the settled figure when the row lands.
   */
  pendingCashout?: {
    tableId: string;
    userId: string;
    /** Epoch ms of the leave, used only to bound legacy ledger reads. */
    sinceMs: number;
    /** Exact seat generation for current chip and Diamond settlements. */
    occupancyId?: string;
    /** Current producers never fall back to an ambiguous legacy ledger read. */
    requireOccupancy?: boolean;
  };
}

type Listener = (payload: SessionSummaryPayload | null) => void;

let pending: SessionSummaryPayload | null = null;
const listeners = new Set<Listener>();

const acknowledgedCashCompletions = new Set<string>();
function cashCompletionKey(payload: SessionSummaryPayload | null): string | null {
  const owner = readLocalSession()?.userId;
  const generation =
    payload?.closeOccupancyId || payload?.pendingCashout?.occupancyId || payload?.sessionStart;
  return owner && payload?.closeTableId && generation !== undefined
    ? `${owner}:${payload.closeTableId}:${generation}`
    : null;
}
let completionChannel: BroadcastChannel | null = null;
let channelAttempted = false;
function summaryChannel(): BroadcastChannel | null {
  if (channelAttempted) return completionChannel;
  channelAttempted = true;
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  try {
    completionChannel = new BroadcastChannel('club-arena-session-completion-v1');
    completionChannel.onmessage = (event: MessageEvent) => {
      const envelope = event.data;
      const owner = readLocalSession()?.userId;
      if (!owner || envelope?.owner !== owner || !envelope.payload?.closeTableId) return;
      publishSessionSummary(envelope.payload, false);
    };
  } catch {
    /* This device still receives the server's seat-left event. */
  }
  return completionChannel;
}
function broadcastCompletion(payload: SessionSummaryPayload): void {
  const owner = readLocalSession()?.userId;
  if (!owner || !payload.closeTableId) return;
  try {
    summaryChannel()?.postMessage({ owner, payload });
  } catch {
    /* Local display survives. */
  }
}

function emit(): void {
  persistTournamentReports();
  for (const l of listeners) {
    try {
      l(pending);
    } catch {
      /* one broken listener must never block the others */
    }
  }
}

/**
 * Later publishes must not swallow an unacknowledged TOURNAMENT card
 * (Dan 2026-08-30: "IT SHOULD NEVER 'AUTO CLOSE', USER MUST CLICK THE 'X'").
 * A second table's exit used to overwrite `pending` outright, so the ranking
 * card - place, medal, prize - vanished mid-read, which from the felt reads
 * as the card auto-closing. Held publishes wait here and surface when the X
 * clears the card in front of them.
 */
let heldQueue: SessionSummaryPayload[] = [];
const acknowledgedTournamentIds = new Set<string>();
let loadedReportUserId: string | null = null;
function tournamentReportKey(
  result: Pick<TournamentResult, 'tournamentId' | 'userId' | 'finishSequence'> | undefined
): string | null {
  return result?.tournamentId
    ? `${result.userId ?? 'unknown'}:${result.tournamentId}:${result.finishSequence ?? 'unknown'}`
    : null;
}

function reportStorageKey(): string | null {
  const userId = readLocalSession()?.userId;
  return userId ? `club-arena-finish-reports-v1:${userId}` : null;
}
function persistTournamentReports(): void {
  try {
    const key = reportStorageKey();
    if (!key) return;
    const userId = readLocalSession()?.userId;
    const reports = [pending, ...heldQueue].filter(
      (p): p is SessionSummaryPayload =>
        !!p?.tournament?.tournamentId && p.tournament.userId === userId
    );
    sessionStorage.setItem(
      key,
      JSON.stringify({ version: 1, reports, acknowledged: [...acknowledgedTournamentIds] })
    );
  } catch {
    /* Storage failure must not interrupt an in-memory report. */
  }
}
function restoreTournamentReports(): void {
  const owner = readLocalSession()?.userId ?? null;
  if (owner !== loadedReportUserId) {
    pending = null;
    heldQueue = [];
    acknowledgedTournamentIds.clear();
    loadedReportUserId = owner;
  }
  if (pending) return;
  try {
    const key = reportStorageKey();
    if (!key) return;
    const stored = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (stored?.version !== 1 || !Array.isArray(stored.reports)) return;
    const userId = readLocalSession()?.userId;
    const reports = stored.reports.filter(
      (p: SessionSummaryPayload) =>
        !!p?.tournament &&
        p.tournament.userId === userId &&
        typeof p.tournament.tournamentId === 'string'
    );
    pending = reports.shift() ?? null;
    heldQueue = reports;
    for (const id of stored.acknowledged ?? [])
      if (typeof id === 'string') acknowledgedTournamentIds.add(id);
  } catch {
    /* A corrupt cache cannot manufacture a result. */
  }
}

export function hasAcknowledgedTournamentReport(
  tournamentId: string,
  userId: string,
  finishSequence?: string
): boolean {
  restoreTournamentReports();
  const key = tournamentReportKey({ tournamentId, userId, finishSequence });
  return key !== null && acknowledgedTournamentIds.has(key);
}

/** A delayed elimination callback must not reopen an acknowledged report. */
export function dismissSessionSummary(closeTable?: (tableId: string, seat: number) => void): void {
  const cashKey = cashCompletionKey(pending);
  if (cashKey) acknowledgedCashCompletions.add(cashKey);
  const tableId = pending?.closeTableId;
  const seat = pending?.closeSeat ?? 0;
  const id = tournamentReportKey(pending?.tournament);
  if (id) acknowledgedTournamentIds.add(id);
  clearSessionSummary();
  if (tableId) closeTable?.(tableId, seat);
}

/** Publish a finished session. Called by TablePage immediately before it navigates. */
export function publishSessionSummary(payload: SessionSummaryPayload, broadcast = true): void {
  restoreTournamentReports();
  const cashKey = cashCompletionKey(payload);
  if (cashKey && acknowledgedCashCompletions.has(cashKey)) return;
  // A later seat-left observation is an estimate, never a replacement for the
  // settled result already received for this exact occupancy in another window.
  if (
    cashKey &&
    cashKey === cashCompletionKey(pending) &&
    pending?.plPending !== true &&
    payload.plPending === true
  )
    return;
  if (broadcast) broadcastCompletion(payload);
  const id = tournamentReportKey(payload.tournament);
  if (id && acknowledgedTournamentIds.has(id)) return;
  if (pending?.tournament) {
    if (
      id
        ? id === tournamentReportKey(pending.tournament)
        : payload.tournament?.tournamentId === pending.tournament.tournamentId
    ) {
      /* Same event re-publishing (the bust path fires once early, once with
         the settled row): MERGE, never downgrade - a place or prize already
         on screen must not be replaced with a null. */
      pending = {
        ...payload,
        handStatsTarget: payload.handStatsTarget ?? pending.handStatsTarget,
        tournament: {
          ...payload.tournament!,
          finishPlace: payload.tournament!.finishPlace ?? pending.tournament.finishPlace,
          /* A satellite's settled result replaces its provisional one outright:
             the settled prize is the recorded one even where it is lower. */
          prize:
            pending.tournament.resultProvisional === true &&
            payload.tournament!.resultProvisional === false
              ? payload.tournament!.prize
              : payload.tournament!.prize || pending.tournament.prize,
        },
      };
      emit();
      return;
    }
    /* A different session finished while the ranking card is up: hold it. */
    heldQueue = [
      ...heldQueue.filter((q) =>
        id ? tournamentReportKey(q.tournament) !== id : q.tableName !== payload.tableName
      ),
      payload,
    ];
    persistTournamentReports();
    return;
  }
  pending = payload;
  emit();
}

/** Read without consuming (used for the host's initial state). */
export function peekSessionSummary(): SessionSummaryPayload | null {
  restoreTournamentReports();
  return pending;
}

/**
 * The settlement landed: replace the estimated P/L with the settled figure
 * and drop the "Pending Settlement" annotation. No-op if the popup was
 * already dismissed (the one-shot value is gone — there is nothing to
 * correct) or if the payload is not the pending one it was found for.
 */
export function settlePendingSummary(
  settledProfitLoss: number,
  expectedCashout?: SessionSummaryPayload['pendingCashout']
): void {
  if (pending === null || !pending.plPending) return;
  if (expectedCashout) {
    const current = pending.pendingCashout;
    if (
      !current ||
      current.tableId !== expectedCashout.tableId ||
      current.userId !== expectedCashout.userId ||
      current.sinceMs !== expectedCashout.sinceMs ||
      current.occupancyId !== expectedCashout.occupancyId
    )
      return;
  }
  pending = {
    ...pending,
    profitLoss: settledProfitLoss,
    plPending: false,
    pendingCashout: undefined,
  };
  broadcastCompletion(pending);
  emit();
}

/** Clear it. Called when the player dismisses the popup. A publish that was
 *  held behind an unacknowledged tournament card surfaces now. */
export function clearSessionSummary(): void {
  if (pending === null) return;
  pending = heldQueue.shift() ?? null;
  emit();
}

/** Subscribe to changes. Returns an unsubscribe function. */
export function subscribeSessionSummary(listener: Listener): () => void {
  summaryChannel();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
