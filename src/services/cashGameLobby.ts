/**
 * THE MUST MOVE LOBBY - the client's half (Operation Table Stakes; Dan
 * 2026-09-05). One read (`fn_cash_game_lobby`) feeds the in-table lobby:
 * every table of the game with every chair and stack, the must-move list in
 * the order players joined the game, the waitlist count, the per-table
 * seat-change queues and the caller's own state. Two doors: request a seat
 * change (any table but Main 1, or a specific one) and take a request back.
 * The database decides everything; this file only asks and repeats.
 */

import { capture } from '../lib/analytics';
import { supabase } from '../lib/supabase';
import { awaitQueuedCashouts, hasQueuedCashout } from './queuedCashoutWatcher';
import { cashBuyInRefusalText } from '../lib/cashBuyIn';
import { PLATFORM_FROZEN_MESSAGE } from '../utils/platformFrozen';
import { masterBus } from '../core/MasterBus';

export interface LobbySeat {
  seat_number: number;
  user_id: string | null;
  alias: string | null;
  stack: number | string | null;
  is_sitting_out: boolean | null;
  joined_game_at: string | null;
}

export interface LobbyTable {
  id: string;
  name: string;
  role: 'main' | 'feeder' | string;
  main_index: number | null;
  lifecycle: 'opening' | 'live' | 'breaking' | 'closed' | string;
  status: string;
  max_players: number;
  seated: number;
  open_seats: number;
  seat_change_queue: number;
  seats: LobbySeat[];
}

/**
 * The chips on one table, for the lobby's table header (Dan 2026-10-15):
 * the TOTAL of every occupied chair's stack and the AVERAGE over those chairs.
 * Every seated player counts, horses included (CLAUDE.md 10.5). Summed in
 * cents so 0.1 + 0.2 never reads 0.30000000000000004; an empty table is 0/0.
 */
export function lobbyTableChips(table: Pick<LobbyTable, 'seats'>): {
  total: number;
  average: number;
  players: number;
} {
  let cents = 0;
  let players = 0;
  for (const s of table.seats ?? []) {
    if (!s?.user_id) continue;
    const n = Number(s.stack ?? 0);
    cents += Number.isFinite(n) ? Math.round(n * 100) : 0;
    players += 1;
  }
  return {
    total: cents / 100,
    // An average stack is whole chips, truncated (Dan 2026-11-14: "AVG STACK
    // SHOULDN'T USE DECIMALS"). The total keeps its cents.
    average: players > 0 ? Math.trunc(cents / players / 100) : 0,
    players,
  };
}

export interface LobbyListEntry {
  position: number;
  user_id: string;
  alias: string | null;
  table_id: string;
  table_name: string;
  role: string;
  main_index: number | null;
  joined_at: string;
}

export interface LobbySeatChangeRequest {
  id: string;
  to_table_id: string | null;
  created_at: string;
  position: number | null;
}

export interface LobbyPendingMove {
  id: string;
  to_table_id: string;
  to_table_name: string | null;
  to_role: string | null;
  to_main_index: number | null;
  reason: 'must_move' | 'break' | 'seat_change' | 'balance' | string;
  announced: boolean;
  swap: boolean;
  held: boolean;
}

export interface LobbyMe {
  user_id: string;
  seated: boolean;
  table_id: string | null;
  seat_number: number | null;
  stack: number | string | null;
  role: string | null;
  main_index: number | null;
  lifecycle: string | null;
  on_main_one: boolean | null;
  joined_game_at: string | null;
  must_move_position: number | null;
  seat_change: {
    available: boolean;
    used_at: string | null;
    request: LobbySeatChangeRequest | null;
  };
  pending_move: LobbyPendingMove | null;
  /** Not seated: the caller's place on the game's waitlist (Gate 4). */
  waitlist?: {
    waiting: number;
    position: number | null;
    on_list: boolean;
    reason?: string;
    queued_at?: string | null;
    minimum_entry?: number | string | null;
    reserved_table_id?: string | null;
    hold_expires_at?: string | null;
  } | null;
}

export interface CashGameLobby {
  game: {
    id: string;
    name: string;
    template_name: string | null;
    variant: string;
    sb: number | string;
    bb: number | string;
    handedness: number;
    state: string;
    must_move: boolean;
    enabled: boolean;
    last_tick_at: string | null;
    /**
     * A Classic game never moves its players (Dan 2026-10-24); the database's
     * own answer (fn_cash_game_never_moves_players, 20261024213758). Absent on
     * a database that predates it, which reads as false.
     */
    never_moves_players?: boolean;
  };
  tables: LobbyTable[];
  /**
   * The one table that stands for this game: its live Main 1 when it has one,
   * otherwise its oldest live table. LIGHTNING 2.0 PHASE 3 - a Lightning-capable
   * Cluster is created as a single FEEDER and has no Main 1 at all until a
   * second table opens beside it, so "which table is the main game" stopped
   * being a question a single row can answer. fn_cash_cluster_front_table
   * answers it once, server side, and every reader here asks that answer
   * rather than re-deriving it. Optional because a lobby payload read before
   * 20260921044045 does not carry it.
   */
  front_table_id?: string | null;
  must_move_list: LobbyListEntry[];
  waitlist: {
    waiting: number;
    /**
     * The names behind the count, in join order (2026-11-07,
     * 20261107140215): live rows only, up to 30, horses and people alike.
     * Absent on a payload read before that migration.
     */
    players?: LobbyWaitEntry[];
  };
  seat_changes_requested: number;
  me: LobbyMe | null;
  as_of: string;
}

export type SeatChangeAction =
  | 'moving'
  | 'swapping'
  | 'listed'
  | 'moved'
  | 'cancelled'
  | 'none'
  | string;

export interface SeatChangeResult {
  ok: boolean;
  action: SeatChangeAction;
  request_id: string | null;
  to_table_id: string | null;
  to_table_name: string | null;
  to_role: string | null;
  to_main_index: number | null;
  position: number | null;
  used_at: string | null;
}

/**
 * The name a table wears in the lobby: "Main 1", "Main 2", "Feeder" - except
 * for a game whose front table is a feeder, where that feeder IS the game and
 * calling it "Feeder" would name the game after one of its own parts. It reads
 * "Main Game" there, which is what every other sentence in this modal calls it.
 */
export function lobbyTableLabel(
  t: Pick<LobbyTable, 'id' | 'role' | 'main_index' | 'name'>,
  frontTableId?: string | null
): string {
  if (t.role === 'main' && t.main_index) return `Main ${t.main_index}`;
  if (frontTableId != null && t.id === frontTableId) return 'Main Game';
  if (t.role === 'feeder') return 'Feeder';
  return t.name || 'Table';
}

/**
 * Is this the main game - the one table a seat change never goes to or from.
 *
 * With a front table id (fn_cash_game_lobby supplies it) this is the server's
 * own answer. Without one it falls back to the pre-Lightning rule, so a
 * payload read before 20260921044045 keeps behaving exactly as it did; that
 * fallback cannot recognise a feeder-first Cluster's one table, which is why
 * the id exists.
 */
export function isMainOne(
  t: Pick<LobbyTable, 'id' | 'role' | 'main_index'>,
  frontTableId?: string | null
): boolean {
  if (frontTableId != null) return t.id === frontTableId;
  return t.role === 'main' && t.main_index === 1;
}

/**
 * THE FELT SAYS A MOVE IS COMING (Dan 2026-09-05). The sentence a player with
 * a pending move reads on the table until the move executes, in the engine's
 * own words (seatMoves.ts): "Seat Open On Main 2. Moving After This Hand."
 * A move always executes at the player's NEXT hand boundary - cash_seat_moves
 * carries no hands-until - so there is never an N to count down; the copy is
 * "After This Hand" and it stays up until the chair is at the other table.
 * Title Case, no em dash (the popup law in src/utils/popupStyle.ts).
 */
export function pendingMoveDestination(
  move: Pick<LobbyPendingMove, 'to_role' | 'to_main_index' | 'to_table_name'>
): string {
  if (move.to_role === 'main' && move.to_main_index) return `Main ${move.to_main_index}`;
  if (move.to_role === 'feeder') return 'Feeder';
  return move.to_table_name || 'Your New Table';
}

export function pendingMoveNotice(move: LobbyPendingMove | null | undefined): string | null {
  if (!move) return null;
  const where = pendingMoveDestination(move);
  if (move.reason === 'break') {
    return `This Table Is Closing. Moving To ${where} After This Hand.`;
  }
  /* THE ROOM EVENED THE TABLES (Dan 2026-09-05). Same words the engine uses
     (seatMoves.ts): the felt and the lobby must never describe one move two
     ways. It is not a promotion and it is not a closure, so it says neither. */
  if (move.reason === 'balance') {
    return `Balancing The Tables. Moving To ${where} After This Hand.`;
  }
  if (move.reason === 'seat_change') {
    if (move.held) return 'Seat Change: Waiting For The Other Table To Finish Its Hand.';
    return `Seat Change Granted. ${move.swap ? 'Swapping' : 'Moving'} To ${where} After This Hand.`;
  }
  return `Seat Open On ${where}. Moving After This Hand.`;
}

/**
 * THE LIST HAS NAMES (Dan 2026-09-05). One row per player on the must-move
 * list, in the order the database posted (position ascending, whatever order
 * the JSON arrived in), with the name the lobby read for them, the table they
 * sit at, and whether the row is the viewer's own. A missing alias reads
 * "Player", never blank and never a uuid.
 */
export interface MustMoveListRow {
  key: string;
  position: number;
  name: string;
  tableLabel: string;
  me: boolean;
}

/** One name on a game's waiting list, as fn_cash_game_lobby returns it. */
export interface LobbyWaitEntry {
  position: number;
  user_id: string;
  alias: string | null;
}

export interface WaitingListRow {
  key: string;
  position: number;
  name: string;
  me: boolean;
}

/** The waiting list as the lobby prints it: join order, a name for everyone. */
export function waitingListRows(
  list: ReadonlyArray<LobbyWaitEntry> | null | undefined,
  viewerId: string | null | undefined
): WaitingListRow[] {
  return [...(list ?? [])]
    .sort((a, b) => Number(a.position) - Number(b.position))
    .map((e) => ({
      key: e.user_id,
      position: Number(e.position),
      name: (e.alias ?? '').trim() || 'Player',
      me: Boolean(viewerId && e.user_id === viewerId),
    }));
}

export function mustMoveListRows(
  list: ReadonlyArray<LobbyListEntry> | null | undefined,
  viewerId: string | null | undefined
): MustMoveListRow[] {
  return [...(list ?? [])]
    .sort((a, b) => Number(a.position) - Number(b.position))
    .map((e) => ({
      key: e.user_id,
      position: Number(e.position),
      name: (e.alias ?? '').trim() || 'Player',
      /* No front table id: fn_cash_game_must_move_list excludes the front
         table by construction, so no row here can be it. */
      tableLabel: lobbyTableLabel({
        id: e.table_id,
        role: e.role,
        main_index: e.main_index,
        name: e.table_name,
      }),
      me: Boolean(viewerId && e.user_id === viewerId),
    }));
}

export async function fetchCashGameLobby(gameId: string): Promise<CashGameLobby> {
  const { data, error } = await supabase.rpc('fn_cash_game_lobby', { p_game_id: gameId });
  if (error) throw error;
  return data as CashGameLobby;
}

/**
 * The refusals the door names, in the player's words (Title Case, no em
 * dash - the popup law in src/utils/popupStyle.ts applies the case; these
 * only need to be sentences).
 */
/**
 * Where a cash game is being played now, for a page whose table the engine no
 * longer hosts (src/lib/deadTableRecovery.ts): the caller's own seat in the
 * game when they hold one, else the game's front table. Null for a game that
 * is switched off or has no live table.
 */
export function cashGameSuccessorTable(lobby: CashGameLobby | null | undefined): string | null {
  if (!lobby) return null;
  if (lobby.me?.seated && lobby.me.table_id) return lobby.me.table_id;
  if (lobby.game?.enabled === false) return null;
  if (lobby.front_table_id) return lobby.front_table_id;
  return (lobby.tables ?? []).find((t) => t.lifecycle === 'live')?.id ?? null;
}

export async function resolveCashGameLiveTable(gameId: string): Promise<string | null> {
  return cashGameSuccessorTable(await fetchCashGameLobby(gameId));
}

export const SEAT_CHANGE_REFUSALS: Record<string, string> = {
  SEAT_CHANGE_NOT_FROM_MAIN: 'The Main Game Has No Seat Change.',
  SEAT_CHANGE_NEVER_TO_MAIN: 'The Main Game Fills In Must Move Order Only.',
  SEAT_CHANGE_USED: 'You Have Used Your Seat Change For This Game.',
  SEAT_CHANGE_TABLE_CLOSING: 'This Table Is Closing And The Game Is Already Moving You.',
  SEAT_CHANGE_TABLE_UNAVAILABLE: 'That Table Is Not Open In This Game.',
  SEAT_CHANGE_SAME_TABLE: 'You Are Already At That Table.',
  SEAT_CHANGE_NO_OTHER_TABLE: 'There Is No Other Table To Change To Yet.',
  SEAT_CHANGE_MANUAL_GAME: 'A Manual Table Has No Seat Change.',
  SEAT_CHANGE_CLUSTER_CONVERTING: 'This Game Is Converting To Lightning. Seat Changes Are Paused.',
  MOVE_PENDING: 'You Are Already Being Moved.',
  NOT_IN_GAME: 'You Are Not Seated In This Game.',
  // Maintenance break refusal is definitive (2026-10-16).
  PLATFORM_FROZEN: PLATFORM_FROZEN_MESSAGE,
};

/** Turn a door's exception into the sentence the player reads. */
export function seatChangeRefusalText(err: unknown): string {
  const msg = String((err as { message?: string })?.message ?? err ?? '');
  const code = msg.split(':')[0]?.trim();
  return (code && SEAT_CHANGE_REFUSALS[code]) || 'Seat Change Not Available Right Now.';
}

export async function requestSeatChange(
  gameId: string,
  toTableId: string | null
): Promise<SeatChangeResult> {
  const { data, error } = await supabase.rpc('fn_cash_seat_change_request', {
    p_game_id: gameId,
    p_to_table_id: toTableId,
  });
  if (error) throw error;
  if (data?.ok !== true) throw new Error(String(data?.reason ?? 'Seat change was not confirmed'));
  const hasRequest = typeof data.request_id === 'string' && data.request_id.trim().length > 0;
  const moving = ['moving', 'swapping', 'moved'].includes(data.action);
  const hasDestination = typeof data.to_table_id === 'string' && data.to_table_id.trim().length > 0;
  const listed =
    data.action === 'listed' && Number.isSafeInteger(data.position) && data.position > 0;
  if (!hasRequest || !(moving ? hasDestination : listed))
    throw new Error('Seat change was not confirmed');
  return data as SeatChangeResult;
}

export async function cancelSeatChange(
  gameId: string
): Promise<{ ok: boolean; cancelled: number }> {
  const { data, error } = await supabase.rpc('fn_cash_seat_change_cancel', { p_game_id: gameId });
  if (error) throw error;
  if (data?.ok !== true)
    throw new Error(String(data?.reason ?? 'Seat change cancellation was not confirmed'));
  if (!Number.isSafeInteger(data.cancelled) || data.cancelled < 0)
    throw new Error('Seat change cancellation was not confirmed');
  return data as { ok: boolean; cancelled: number };
}

/** Leaving a game queue also releases the table offers belonging to it. */
export async function leaveCashGameWaitlist(
  gameId: string
): Promise<{ ok: true; cancelled: number; released_offers: number }> {
  const { data, error } = await supabase.rpc('fn_cash_game_leave_waitlist', { p_game_id: gameId });
  if (error) throw error;
  if (
    data?.ok !== true ||
    !Number.isSafeInteger(data.cancelled) ||
    data.cancelled < 0 ||
    !Number.isSafeInteger(data.released_offers) ||
    data.released_offers < 0
  )
    throw new Error('Waitlist cancellation was not confirmed');
  masterBus.emit('WAITLIST_CHANGED', undefined as void);
  return data;
}

/** The sentence for a seat-change outcome, matching the engine's notices. */
export function seatChangeOutcomeText(r: SeatChangeResult, tableLabel: string | null): string {
  const where = tableLabel ?? 'Your New Table';
  switch (r.action) {
    case 'moving':
      return `Seat Change Granted. Moving To ${where} After This Hand.`;
    case 'swapping':
      return `Seat Change Granted. Swapping To ${where} After This Hand.`;
    case 'listed':
      return r.position
        ? `Added To The List. You Are Number ${r.position} For ${where}.`
        : `Added To The List For ${where}.`;
    default:
      return 'Seat Change Requested.';
  }
}

/** The answer of the game door (fn_cash_game_join): where to sit, or the place held. */
export interface CashGameJoinResult {
  ok: boolean;
  action: 'seated' | 'seat' | 'waitlisted' | string;
  table_id?: string | null;
  table_name?: string | null;
  seat_number?: number | null;
  role?: string | null;
  main_index?: number | null;
  open_seats?: number | null;
  position?: number | null;
  waiting?: number | null;
  tables?: number | null;
  opening_hold_since?: string | null;
}

/**
 * JOIN GAME (Gate 4): the game decides the table - the shortest live Main
 * with an unreserved chair, then the feeder; none, and the caller's place is
 * held on the game's waitlist, where the OPEN rule counts them as a buyer.
 * Seating itself stays the table's own buy-in door.
 */
function captureAdmission(event: string, properties: Record<string, unknown>): void {
  try {
    capture(event, properties);
  } catch {
    /* Optional analytics never changes admission. */
  }
}

export async function joinCashGame(gameId: string): Promise<CashGameJoinResult> {
  const started = Date.now();
  captureAdmission('cash_game_admission_started', { game_id: gameId });
  try {
    // A leave finishing its last hand returns its seat and chips first.
    if (hasQueuedCashout()) await awaitQueuedCashouts();
    const { data, error } = await supabase.rpc('fn_cash_game_join', { p_game_id: gameId });
    if (error) throw error;
    if (data?.ok !== true) {
      const refusalErr = new Error(
        String(data?.reason ?? data?.error ?? data?.action ?? 'Game admission was not confirmed')
      ) as Error & { cooldownSeconds?: number };
      if (typeof data?.cooldown_seconds === 'number' && Number.isFinite(data.cooldown_seconds)) {
        refusalErr.cooldownSeconds = data.cooldown_seconds;
      }
      throw refusalErr;
    }
    if (
      !['seat', 'seated', 'waitlisted'].includes(data.action) ||
      (data.action !== 'waitlisted' && (typeof data.table_id !== 'string' || !data.table_id.trim()))
    ) {
      throw new Error('Game admission did not name a destination or queue place');
    }
    captureAdmission('cash_game_admission_completed', {
      duration_ms: Math.max(0, Date.now() - started),
      outcome: data.action,
      table_id: data.table_id ?? null,
    });
    masterBus.emit('WAITLIST_CHANGED', undefined as void);
    return data as CashGameJoinResult;
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const code =
      Object.keys(JOIN_GAME_REFUSALS).find((key) => message.includes(key)) ?? 'UNCONFIRMED';
    captureAdmission('cash_game_admission_failed', {
      duration_ms: Math.max(0, Date.now() - started),
      error_code: code,
    });
    throw error;
  }
}

export const JOIN_GAME_REFUSALS: Record<string, string> = {
  GAME_CLOSED: 'This Game Is Not Taking Players.',
  GAME_NOT_FOUND: 'This Game Is No Longer Here.',
  // An operator stopped Lightning joins; nothing is held (2026-10-24).
  LIGHTNING_JOINS_DISABLED: 'Lightning Is Not Taking New Players Right Now.',
  NOT_AUTHENTICATED: 'Sign In To Join A Game.',
  // Maintenance break refusal is definitive (2026-10-16).
  PLATFORM_FROZEN: PLATFORM_FROZEN_MESSAGE,
};

/**
 * GAME_BARRED IS NOT IN THE TABLE ABOVE ON PURPOSE (2026-09-05). The door
 * raises `GAME_BARRED:<seconds>` for a player booted for low VPIP, and the
 * number is the whole message - "you may rejoin in 4 minutes" is an answer,
 * "the game could not seat you right now" is not. `cashBuyInRefusalText`
 * already writes that sentence for the buy-in door's identical VPIP_BARRED,
 * so this asks IT rather than keeping a second copy of the wording and the
 * seconds-to-minutes arithmetic: two copies of one sentence is how the two
 * doors end up telling a player different things about the same bar.
 *
 * Until today this fell through to the generic line, so the Take A Chair
 * button on CashClusterHUD refused a barred player without ever saying why
 * or for how long, while the buy-in modal three taps away said both.
 */
export function joinGameRefusalText(err: unknown): string {
  const msg = String((err as { message?: string })?.message ?? err ?? '');
  const code = msg.split(':')[0]?.trim();
  const mapped = code ? JOIN_GAME_REFUSALS[code] : undefined;
  if (mapped) return mapped;
  /* Only the bar is delegated. Asking the buy-in translator about EVERY
     refusal would let a buy-in sentence answer a join question. */
  if (code === 'GAME_BARRED') {
    return cashBuyInRefusalText(msg) || 'You Cannot Rejoin This Game Yet.';
  }
  /* NO CHAIR IS HELD FOR A PLAYER WHO CANNOT PAY FOR IT (Dan 2026-10-12). The
     door raises `INSUFFICIENT_CHIPS:<least buy-in>` before it holds anything,
     and the figure is the answer, so it is said. */
  if (code === 'INSUFFICIENT_CHIPS') {
    const need = Number(msg.split(':')[1]);
    return Number.isFinite(need) && need > 0
      ? `Not Enough Chips In Your Active Club Wallet. You Need At Least ${need.toLocaleString('en-US', { maximumFractionDigits: 2 })} Chips To Join This Game. Chips In Other Clubs Are Separate.`
      : 'Not Enough Chips In Your Active Club Wallet To Join This Game. Chips In Other Clubs Are Separate.';
  }
  if (code === 'INSUFFICIENT_SETTLED_DIAMONDS') {
    const need = Number(msg.split(':')[1]);
    return Number.isSafeInteger(need) && need > 0
      ? `Not Enough Settled Diamonds. You Need At Least ${need.toLocaleString('en-US')} Diamonds To Join This Game.`
      : 'Not Enough Settled Diamonds To Join This Game.';
  }
  if (code === 'diamond_debt_requires_settlement')
    return 'Settle Your Outstanding Diamonds Before Joining This Game.';
  if (code === 'waitlist_cooldown' || code === 'WAITLIST_COOLDOWN') {
    const secsFromProp =
      (err as { cooldownSeconds?: unknown })?.cooldownSeconds ??
      (err as { cooldown_seconds?: unknown })?.cooldown_seconds;
    const secsFromMsg = Number(msg.split(':')[1]);
    const secs =
      typeof secsFromProp === 'number' && Number.isFinite(secsFromProp) && secsFromProp > 0
        ? Math.ceil(secsFromProp)
        : Number.isFinite(secsFromMsg) && secsFromMsg > 0
          ? Math.ceil(secsFromMsg)
          : null;
    return secs !== null
      ? `Please Wait ${secs}s Before Re-Joining The Waitlist.`
      : 'Please Wait Before Re-Joining The Waitlist.';
  }
  if (code === 'SESSION_REVOKED') return 'Your Session Has Ended. Sign In Again To Join This Game.';
  return 'The Game Could Not Seat You Right Now.';
}

/** The waitlist sentence (OPORD 1.4 s18.3: "Next table opens when one more player sits"). */
export function waitlistedText(r: CashGameJoinResult): string {
  const pos = r.position ? `You Are Number ${r.position}` : 'You Are On The List';
  return r.opening_hold_since
    ? `${pos}. The Next Table Opens When One More Player Sits.`
    : `${pos} On The Waitlist. You Will Be Seated At The Next Open Chair.`;
}
