/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB ENGINE — Hand History Service
 * ═══════════════════════════════════════════════════════════════════════════════
 * Manages hand history data for replay and sharing
 * Real Supabase integration — no demo data
 */

import { supabase } from '../lib/supabase';
import type { Card } from '../types/database.types';
import { derivePositions } from '../utils/pokerPositions';
import { playerDisplayName, PLAYER_NAME_COLUMNS } from '../utils/playerDisplayName';
import { buildReplay, replayInputFromRow, type ReplayModel } from '../utils/handReplay';
import { anonymiseHandRow, handRowIsStampedAnonymous } from '../lib/anonymousHand';
import { reportError } from '../utils/errorReporter';
import { readLocalSession } from '../lib/authUtils';
import { DIAMOND_ARENA_CLUB_ID } from '../lib/constants';
import {
  fetchLightningRecentHands,
  fetchLightningSessionHandsPage,
  LIGHTNING_RECENT_HANDS_LIMIT,
} from '../lightning/lightningSessionApi';

/**
 * ONE SELECT LIST (2026-09-04). `getHand` and `getPlayerHands` each carried
 * their own, and they had drifted: `getHand` never selected `winners_by_board`
 * (so the replay could never show who won which run) and `getPlayerHands`
 * never selected `bomb_pot` (so the bomb-pot facts never reached the table's
 * Previous Hand). Every reader of a row selects this.
 */
export const HAND_HISTORY_COLUMNS = [
  'id',
  'created_at',
  'started_at',
  'table_id',
  'tournament_id',
  'hand_number',
  'pot_size',
  'community_cards',
  'community_cards2',
  'community_cards3',
  'rit_boards',
  'players',
  'actions',
  'winners',
  'winners_by_board',
  'game_variant',
  'small_blind',
  'big_blind',
  'rake_amount',
  'bbj_amount',
  'button_seat',
  'hole_cards',
  'showdown',
  'pots',
  'bomb_pot',
  /* KILL POTS (rule manifest kill-v1): the kill this hand played, set or
     cancelled. Written by the engine only on hands with kill facts; null on
     every other row. The column arrives with the kill-pots migration, which
     must be installed before this list ships. */
  'kill_pot',
].join(', ');

/**
 * Server-side arena scope without a retention-breaking foreign key.
 * `hand_history` is pruned while `ca_hand_facts` is retained indefinitely, so
 * the old PostgREST embed either cascaded away canonical facts or blocked the
 * supported prune. This self-only RPC joins by immutable hand UUID and applies
 * club/table/order/page in PostgreSQL before returning replay rows.
 */
export const HAND_HISTORY_ARENA_RPC = 'ca_own_hand_history_by_club';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════
//
// Round 38 RE-RUN cleanup: removed HandPlayerDB / HandActionDB / TableDB / HandDB
// and the methods that consumed them (getTableHands, getRecentWinningHands,
// searchHands, mapHandRecord). Those types described the legacy `hands` /
// `hand_players` / `hand_actions` tables, which are EMPTY in production
// (0 rows each) — see BUG 021 FIX comment on getPlayerHands. The canonical
// store is `hand_history` (5.15M rows) and its mapper is mapHandHistoryRow.
// Dead-code removal aligns with the "no stubs / no broken paths" rule.

export interface HandPlayer {
  seat: number;
  user_id: string;
  username: string;
  avatar_url: string | null;
  /**
   * Empty when the button is not among the occupied seats — a dead button, or
   * a row written before `button_seat` existed. A missing badge is honest; a
   * wrong one is not, and a wrong one is what this field held until
   * 2026-08-27. See the note on `buttonSeat` in mapHandHistoryRow.
   */
  position: 'UTG' | 'UTG+1' | 'UTG+2' | 'MP' | 'MP+1' | 'HJ' | 'CO' | 'BTN' | 'SB' | 'BB' | '';
  hole_cards: Card[];
  /**
   * YOUR OWN CARDS ON A HAND YOU DID NOT SHOW (2026-09-04). Read from
   * `ca_hand_facts.hole_cards` through its own-rows RLS policy, so it is only
   * ever filled on the viewer's row and only on hands they paid into. Never
   * merged into `hole_cards`: presence THERE is the table's reveal record.
   */
  private_hole_cards?: Card[];
  /**
   * PHASE 2 (2026-09-05): the viewer's own per-hand facts from `ca_hand_facts`
   * - the engine's all-in equity at the moment the money went in, what came
   * back, and what the equity said should have. Viewer's row only (RLS).
   */
  facts?: HeroHandFacts;
  final_hand?: string;
  result: number;
  is_winner: boolean;
  /**
   * SHOWDOWN POLISH 2026-08-25: the persisted reveal record (hand_history.
   * showdown, migration 20260825) — what the table actually SAW. mucked
   * entries carry no hand identity by design. Absent on hands that predate
   * the column or never reached showdown.
   */
  showdown_reveal?: {
    reveal_order: number;
    mucked: boolean;
    hand_name?: string;
    hand_description?: string;
  };
}

/**
 * The viewer's own row of `ca_hand_facts` for one hand, as the rundown reads
 * it. `all_in_equity` is a FRACTION (0..1); the writer stores the engine's
 * exact all-in equity against the known holdings at the first all-in point.
 * `ev_returned` is that fraction of the pot the viewer could win; `ev_net` is
 * `ev_returned - invested`; `net` is what actually happened. Null where the
 * hand had no all-in.
 */
export interface HeroHandFacts {
  was_all_in: boolean;
  all_in_street: string | null;
  all_in_at_risk: number | null;
  all_in_equity: number | null;
  ev_returned: number | null;
  ev_net: number;
  invested: number;
  returned: number;
  net: number;
  vpip: boolean;
  pfr: boolean;
  saw_flop: boolean;
  went_to_showdown: boolean;
  won_at_showdown: boolean;
}

export interface HandAction {
  player_id: string;
  /* These are the values the ENGINE STORES, verified in production over 11.8M
     action rows on 2026-08-23. This union previously read `'all-in'` while
     every row says `all_in`, and the mapper below cast straight through it, so
     the type was a lie the compiler happily enforced against nobody: anyone
     writing `a.action === 'all-in'` got silence and a branch that never ran.
     `discard` (74,631 rows, draw and pineapple games) was missing outright. */
  /* FORCED MONEY + RETURNS 2026-08-27: the engine now also records what it
     used to move silently — `sb`, `bb`, `ante`, `straddle`, `post` (a dead
     blind or a "post BB to enter") and `return` (an uncalled bet coming back).
     Adding them to the union is not cosmetic: this type is the contract every
     consumer narrows against, and the last time it disagreed with the database
     the mismatch was invisible for months. `return` carries a POSITIVE amount;
     the verb is what makes it money leaving the pot. */
  action:
    | 'fold'
    | 'check'
    | 'call'
    | 'bet'
    | 'raise'
    | 'all_in'
    | 'discard'
    | 'sb'
    | 'bb'
    | 'ante'
    | 'straddle'
    | 'post'
    | 'return';
  amount?: number;
  /** Stored as `stage`. `pineapple_discard` is a real street here. */
  street: 'preflop' | 'flop' | 'turn' | 'river' | 'pineapple_discard';
  timestamp: number;
  /**
   * PHASE 4 COMPLETION 2026-09-01 — the card thrown on a `discard` action,
   * and ONLY ever the viewer's own.
   *
   * Phase 4 taught the standalone replay which card you threw and stopped
   * there, so the hand-history panel that slides out AT THE TABLE - the
   * surface a player actually reviews the last hand on, mid-session - still
   * printed the word "discard" and nothing else. Same fetch, same RLS, same
   * map; it simply never reached this list.
   *
   * It carries no privacy decision of its own: `fetchOwnDiscards` reads
   * `hand_discards` through `hand_discards_read_own`, so the map it fills can
   * only ever hold the caller's rows. Absent on every other player's discard
   * and on every non-discard action.
   */
  discarded_card?: { rank: string; suit: string };
}

/** One winner of one pot, as stored. */
export interface HandWinner {
  user_id: string;
  /** Chips taken from the pot. NOT the player's net result. */
  amount: number;
  /** Potindex 0 is the main pot; higher indices are side pots. */
  pot_index: number;
  hand_name?: string;
}

export interface HandRecord {
  id: string;
  serial_number: string;
  table_id: string;
  table_name: string;
  arenaAsset?: 'chips' | 'diamonds';
  tournament_id?: string | null;
  /** Seats at the table, when the table row still exists. */
  table_max_seats?: number | null;
  /**
   * The hand was dealt at an anonymous table (`tables.is_anonymous`). Every
   * player on this record is already `Player <seat>` with no avatar; a
   * surface reads this to keep note markers, avatar lookups and anything
   * else keyed by user id switched off.
   */
  anonymous_table?: boolean;
  played_at: string;
  hand_number: number;
  total_hands: number;
  main_pot: number;
  side_pots: number[];
  community_cards: Card[];
  /** Round 2 (double board): board 2, empty on single-board hands. */
  community_cards2?: Card[];
  /** TRIPLE-BOARD BOMB POT 2026-08-27: board 3, empty below three boards. */
  community_cards3?: Card[];
  /**
   * BOMB POT FACTS (spec §20, 2026-08-28): the frozen trigger record —
   * why the hand was a bomb, the ante, boards dealt, and (when overridden)
   * the variant it was played as. Null on normal hands and rows that
   * predate the column.
   */
  bomb_pot?: {
    trigger_reason?: string;
    ante_amount?: number;
    board_count?: number;
    variant?: string;
  } | null;
  /**
   * COMPLETENESS PASS 2026-08-26: Run It Twice boards 2..N in run order
   * (board 1 is community_cards). Read from the first-class
   * hand_history.rit_boards column, with a fallback parse of the
   * `rit_board_N:` pseudo-actions for the rows that predate it. Empty on
   * single-run hands.
   */
  rit_boards?: Card[][];
  players: HandPlayer[];
  actions: HandAction[];
  /* Real per-winner amounts. Consumers used to reconstruct these by dividing
     main_pot by the number of winners, which is wrong on every split pot and
     on every hand with a side pot — and it was presented to the recipient of a
     shared hand as fact. The row has always carried the true figure. */
  winners: HandWinner[];
  /**
   * WHO WON EACH RUN (2026-09-04, column hand_history.winners_by_board). One
   * entry per (board, winner, half): the board index (1-based), the POST-RAKE
   * share the pot paid (written post-rake since 2026-09-04) and the hand name
   * ON THAT BOARD. Empty on single-board hands and on rows that predate the
   * column, in which case the surfaces fall back to the aggregate `winners`
   * and say so.
   */
  winners_by_board: {
    board: number;
    user_id: string;
    amount: number;
    hand_name?: string;
    /** HI-LO: the entry for the low half of a split pot (PLO8 / FLO8). */
    low?: boolean;
    /** 2026-09-13: which pot(s) this share came out of, main pot first, summing to amount. */
    pots?: Array<{ index: number; amount: number }>;
  }[];
  /** Rake taken from the pot, and the jackpot drop. Shown, not hidden. */
  rake: number;
  bbj_fee: number;
  game_type: string;
  stakes: string;
  /**
   * THE ONE RECONSTRUCTION (2026-09-04, Previous Hand second sweep). Every
   * surface that draws this hand - the table's Previous Hand list and modal,
   * the standalone archive, the replay - renders from this model, built once
   * here from the raw row by `buildReplay`. There is no second walk of the
   * action log anywhere downstream; the figures a player reads are these.
   */
  replay: ReplayModel;
}

// ═══════════════════════════════════════════════════════════════════════════════
// SERVICE
// ═══════════════════════════════════════════════════════════════════════════════

/** Dan 2026-10-25: the called-river mucks a hand's players may see. */
export const CALLED_RIVER_RPC = 'fn_ca_called_river_mucked_cards';

/**
 * Fold the called-river holdings into the row's `hole_cards`, the column every
 * surface already draws a showdown hand from. Only holders the engine ruled
 * MUCKED are added, and a holding already on the row is never replaced. The
 * showdown record keeps `mucked: true`, because that is what happened at the
 * table; the cards are now simply on record beside it.
 */
export function withCalledRiverMucks<T extends Record<string, any>>(
  row: T,
  holdings: Map<string, Card[]> | undefined
): T {
  if (!row || !holdings || holdings.size === 0) return row;
  const mucked = new Set(
    (Array.isArray(row.showdown) ? (row.showdown as any[]) : [])
      .filter((e) => e && e.mucked === true && typeof e.user_id === 'string')
      .map((e) => e.user_id as string)
  );
  const existing: Record<string, unknown[]> =
    row.hole_cards && typeof row.hole_cards === 'object' && !Array.isArray(row.hole_cards)
      ? (row.hole_cards as Record<string, unknown[]>)
      : {};
  const merged: Record<string, unknown[]> = { ...existing };
  let added = false;
  for (const [uid, cards] of holdings) {
    if (!mucked.has(uid) || !cards.length) continue;
    if (Array.isArray(merged[uid]) && merged[uid].length) continue;
    merged[uid] = cards;
    added = true;
  }
  return added ? { ...row, hole_cards: merged } : row;
}

/** What the archive reads from the hand's `tables` row, in one query. */
interface HandTableFacts {
  name?: string;
  maxSeats?: number;
  arenaAsset?: 'chips' | 'diamonds';
  /** `tables.is_anonymous`: every seat of a hand dealt here is `Player <seat>`. */
  anonymous?: boolean;
}

/**
 * THE TABLE READ FAILED, SO NOBODY IS NAMED. Whether these tables are
 * anonymous is not known, and "could not tell" must not read as "not
 * anonymous": the page would print real names over a table that promised
 * none. Every table asked about is treated as anonymous for this one read;
 * the next successful read shows the names again where they are allowed.
 */
function anonymityUnknown(ids: string[]): Map<string, HandTableFacts> {
  return new Map(ids.map((id) => [id, { anonymous: true }]));
}

class HandHistoryServiceClass {
  private async reviewRows(args: Record<string, unknown>): Promise<any[]> {
    const { data, error } = await supabase
      .rpc('ca_table_review_hands', args)
      .select(HAND_HISTORY_COLUMNS);
    if (error) throw error;
    return Array.isArray(data) ? data : [];
  }

  /**
   * Get a single hand by ID.
   *
   * Round 38 RE-RUN fix: previously queried `hands` (0 rows in prod) with a
   * nested join to `hand_players` and `hand_actions` (also 0 rows each). Result:
   * every call returned null, so the entire hand-replay feature (HandReplay
   * component + HandReplayerPage) was dead in production. Same root cause as
   * BUG 021 FIX in getPlayerHands.
   *
   * Fix: query `hand_history` (5.15M rows, the canonical store), use the
   * existing mapHandHistoryRow mapper, and resolve profile names from the
   * JSONB `players` array.
   */
  async getHand(
    handId: string,
    opts: { throwOnPrivateError?: boolean; includeObserved?: boolean } = {}
  ): Promise<HandRecord | null> {
    const result = await supabase
      .from('hand_history')
      .select(HAND_HISTORY_COLUMNS)
      .eq('id', handId)
      .maybeSingle();
    let { data } = result;
    const { error } = result;
    if (opts.includeObserved !== false && !error && !data) {
      try {
        [data] = await this.reviewRows({ p_hand_ids: [handId], p_limit: 1 });
      } catch (readError) {
        reportError(readError, 'HandHistoryService.getObservedHand');
      }
    }

    if (error || !data) {
      if (error) reportError(error, 'HandHistoryService.getHand_query');
      return null;
    }

    const userIds: string[] = [];
    for (const p of (data as any).players || []) if (p?.userId) userIds.push(p.userId);
    for (const w of (data as any).winners || []) if (w?.userId) userIds.push(w.userId);
    const rowAny = data as any;
    const [profileMap, discards, privateCards, tableNames, calledRiver] = await Promise.all([
      this.fetchProfileMap(userIds),
      this.fetchOwnDiscards([rowAny]),
      this.fetchOwnHoleCards([rowAny], opts.throwOnPrivateError),
      this.fetchTableNames([rowAny]),
      this.fetchCalledRiverMucks([rowAny]),
    ]);

    return this.mapHandHistoryRow(
      withCalledRiverMucks(rowAny, calledRiver.get(String(rowAny.id))),
      profileMap,
      discards,
      privateCards,
      tableNames
    );
  }

  /**
   * Resolve an already-authorized evidence page to renderable hand records.
   * `hand_history` RLS remains the authorization door; callers cannot widen
   * the evidence page because this method accepts only the exact ids returned
   * by the evidence RPC. Result order follows the requested keyset page.
   */
  async getHandsByIds(handIds: string[]): Promise<HandRecord[]> {
    const ids = [...new Set(handIds.map((id) => id.trim()).filter(Boolean))].slice(0, 100);
    if (ids.length === 0) return [];
    const { data, error } = await supabase
      .from('hand_history')
      .select(HAND_HISTORY_COLUMNS)
      .in('id', ids)
      .limit(ids.length);
    if (error || !data) {
      if (error) reportError(error, 'HandHistoryService.getHandsByIds_query');
      throw new Error(error?.message || 'Could not resolve Stats evidence hands');
    }
    const mapped = await this.mapPlayerHandRows(data as any[]);
    const byId = new Map(mapped.map((hand) => [hand.id, hand]));
    return ids.flatMap((id) => {
      const hand = byId.get(id);
      return hand ? [hand] : [];
    });
  }

  /** Resolve only the deal selected on this viewer's Lightning table. */
  async getPreviousLightningHand(
    viewer: string,
    room: string,
    deal: { id: string | null; number: number },
    receipt?: { archiveId: string | null }
  ): Promise<{ state: 'pending' | 'unavailable' } | { state: 'ready'; hand: HandRecord }> {
    if (readLocalSession({ allowExpired: true })?.userId !== viewer)
      throw new Error('Lightning viewer changed');
    let archiveId = receipt?.archiveId;
    let settled = !!receipt;
    if (!receipt) {
      const recent = await fetchLightningRecentHands({ poolSessionId: room });
      const exact = recent.find((row) =>
        deal.id ? row.handId === deal.id : row.handNumber === deal.number
      );
      settled = !!exact;
      archiveId = exact?.handHistoryId;
      // A review can stay open past the recent-session page. A current engine
      // archives by deal UUID. RLS and the number/participant checks below
      // still apply, including when a legacy row has a different archive id.
      if (!exact && recent.length === LIGHTNING_RECENT_HANDS_LIMIT) archiveId = deal.id;
    }
    if (readLocalSession({ allowExpired: true })?.userId !== viewer)
      throw new Error('Lightning viewer changed');
    if (archiveId) {
      const [hand] = await this.getHandsByIds([archiveId]);
      if (readLocalSession({ allowExpired: true })?.userId !== viewer)
        throw new Error('Lightning viewer changed');
      if (
        hand?.hand_number === deal.number &&
        hand.players.some((player) => player.user_id === viewer)
      )
        return { state: 'ready', hand };
    }
    return { state: settled ? 'unavailable' : 'pending' };
  }

  /**
   * Get hands for a player.
   *
   * BUG 021 FIX (2026-04-15): previously queried `hand_players` table (EMPTY — 0 rows) with a
   * nested join to `hands` (also empty). The canonical hand history store is `hand_history`
   * (5.1M rows in prod) with JSONB columns `players`, `actions`, `winners`. Rewrote to filter
   * by players JSONB containing the requested userId, then map JSONB → HandRecord inline.
   */
  async getPlayerHands(
    userId: string,
    limit = 50,
    opts: {
      /**
       * THE TABLE YOU ARE SITTING AT (Dan 2026-09-04: "doesn't display the
       * correct hands"). Without this, the live table's Previous Hand and
       * Hand History showed the player's last 50 hands ANYWHERE - other
       * stakes, other clubs, tournaments - interleaved by insert time. The
       * standalone Hand History page is the cross-table view and passes
       * nothing; a live table always passes its own id.
       */
      tableId?: string | null;
      gameMode?: 'cash' | 'tournament';
      /** Transport-certified full-hand observers, for the table's Previous Hand UI. */
      includeObserved?: boolean;
      /** Older physical-table hands, anchored independently of newly completed hands. */
      beforeHandNumber?: number | null;
      /** Lightning rooms are pool sessions, not hand_history.table_id values. */
      lightningPoolSessionId?: string | null;
      /**
       * PAGING (2026-09-04). The archive used to ask for `PAGE_SIZE * page`
       * rows and re-download every earlier page with each Load More. Rows
       * `offset .. offset + limit - 1`, in play order.
       */
      offset?: number;
      /**
       * THE ARENA (2026-09-19). The Diamond footer's Hand History door opens
       * the archive scoped to the arena club, and the scope is the SERVER's:
       * see HAND_HISTORY_ARENA_RPC. Null or absent is the cross-club view
       * the page has always shown. A UUID, never a slug: the facts row stores
       * the club id.
       */
      clubId?: string | null;
      /**
       * THE ASSET, FOR A CALLER THAT KNOWS THE ROOM AND NOT THE ROW (2026-09-20).
       *
       * The Diamond footer knows it is in the Diamond Arena; it does not carry a
       * club row. `'diamonds'` resolves to `DIAMOND_ARENA_CLUB_ID` because there
       * is exactly ONE club on this platform with that asset and it is the
       * platform arena - Dan 2026-09-11: the Diamond Arena is "ALL 'ONE OPEN
       * CLUB'" - verified against production on 2026-09-20, one row, the arena.
       * So the asset names a club, and the filter stays the server-side club
       * filter above rather than becoming a second mechanism.
       *
       * ONLY `'diamonds'` IS EXPRESSIBLE, and the type says so rather than
       * accepting `'chips'` and quietly ignoring it. `hand_history` has no
       * reachable asset column (no foreign key to `tables`; see
       * HAND_HISTORY_ARENA_RPC) and there are hundreds of chip clubs, so
       * "every chip hand" is not one club id and cannot be expressed as one.
       * CLAUDE.md 10.86 rule 1: an answer we cannot give must not be given a
       * well-formed shape. Making it unrepresentable is the strongest form of
       * that - it cannot be asked for at all.
       *
       * `clubId` wins if both are given, because it is the more specific
       * statement of the same thing.
       */
      asset?: 'diamonds' | null;
      /** Archive Reads Expose Failure Separately From A Successfully Empty History. */
      throwOnError?: boolean;
      /** Use Owned Retained Seeds To Bound The Cross-Table Archive Read. */
      indexedArchive?: boolean;
    } = {}
  ): Promise<HandRecord[]> {
    // BUG 021 Layer D (2026-04-16): Supabase JS `.contains('column', [{key: val}])` serializes
    // the object literal with unquoted keys, producing invalid JSON in PostgREST. Symptom:
    //   {"code":"22P02","details":"Expected string or '}', but found '['","message":"invalid input syntax for type json"}
    // Fix: pass a pre-stringified JSON string, which Supabase JS URL-encodes verbatim.
    const containmentJson = JSON.stringify([{ userId }]);
    const clubId =
      opts.clubId?.trim() || (opts.asset === 'diamonds' ? DIAMOND_ARENA_CLUB_ID : null);
    const offset = Math.max(0, Math.floor(opts.offset ?? 0));
    if (opts.lightningPoolSessionId) {
      // Resolve this viewer's settled session hands through the existing
      // authenticated door. Physical instances change between Lightning hands;
      // filtering their records by the pool-room UUID can never find them.
      const beforeHandNumber =
        typeof opts.beforeHandNumber === 'number' &&
        Number.isFinite(opts.beforeHandNumber) &&
        opts.beforeHandNumber > 0
          ? Math.floor(opts.beforeHandNumber)
          : null;
      if (
        readLocalSession({ allowExpired: true })?.userId !== userId ||
        (beforeHandNumber === null && offset >= LIGHTNING_RECENT_HANDS_LIMIT)
      )
        return [];
      try {
        const pageSize = Math.max(1, Math.floor(limit));
        const references =
          beforeHandNumber !== null
            ? await fetchLightningSessionHandsPage({
                poolSessionId: opts.lightningPoolSessionId,
                limit: Math.min(LIGHTNING_RECENT_HANDS_LIMIT, pageSize),
                beforeHandNumber,
              })
            : await fetchLightningRecentHands({
                poolSessionId: opts.lightningPoolSessionId,
                limit: Math.min(LIGHTNING_RECENT_HANDS_LIMIT, offset + pageSize),
              });
        if (readLocalSession({ allowExpired: true })?.userId !== userId) return [];
        const sliceStart = beforeHandNumber !== null ? 0 : offset;
        const ids = references
          .slice(sliceStart, sliceStart + pageSize)
          .flatMap((hand) => (hand.handHistoryId ? [hand.handHistoryId] : []));
        const hands = await this.getHandsByIds(ids);
        if (readLocalSession({ allowExpired: true })?.userId !== userId) return [];
        // getHandsByIds retains canonical RLS, private-card reads and the common
        // mapper. A missing/pruned history row is never fabricated from stats.
        return hands
          .filter((hand) => hand.players.some((player) => player.user_id === userId))
          .sort((a, b) => b.hand_number - a.hand_number);
      } catch (error) {
        if (opts.throwOnError) throw error;
        reportError(error, 'HandHistoryService.getPlayerHands_lightning_query');
        return [];
      }
    }
    if (opts.includeObserved && opts.tableId && !clubId) {
      try {
        return await this.mapPlayerHandRows(
          await this.reviewRows({
            p_table_id: opts.tableId,
            p_before:
              typeof opts.beforeHandNumber === 'number' &&
              Number.isFinite(opts.beforeHandNumber) &&
              opts.beforeHandNumber > 0
                ? opts.beforeHandNumber
                : null,
            p_limit: limit,
            p_game_mode: opts.gameMode ?? null,
            p_offset: offset,
          })
        );
      } catch (error) {
        if (opts.throwOnError) throw error;
        reportError(error, 'HandHistoryService.getTableReviewHands');
        return [];
      }
    }
    if (clubId) {
      const { data, error } = await supabase.rpc(
        opts.gameMode ? 'ca_own_hand_history_separated_by_club' : HAND_HISTORY_ARENA_RPC,
        {
          ...(opts.gameMode ? { p_game_mode: opts.gameMode } : {}),
          p_club_id: clubId,
          p_table_id: opts.tableId || null,
          p_limit: Math.max(1, Math.min(200, Math.floor(limit))),
          p_offset: offset,
        }
      );
      if (error || !data) {
        if (error) {
          if (opts.throwOnError) throw error;
          reportError(error, 'HandHistoryService.getPlayerHands_club_query');
        }
        return [];
      }
      return this.mapPlayerHandRows(
        (data as Array<{ hand?: unknown }>).map((row) => row?.hand).filter(Boolean) as any[]
      );
    }

    const floor =
      opts.indexedArchive && !opts.tableId
        ? await this.archiveHandNumberFloor(userId, offset + limit, containmentJson, opts.gameMode)
        : null;
    let query = supabase
      .from('hand_history')
      .select(HAND_HISTORY_COLUMNS)
      .contains('players', containmentJson);
    if (floor !== null)
      query = query.or(`hand_number.gte.${Math.trunc(floor)},hand_number.is.null`);
    if (opts.gameMode === 'cash') query = query.is('tournament_id', null);
    if (opts.gameMode === 'tournament') query = query.not('tournament_id', 'is', null);
    if (opts.tableId) query = query.eq('table_id', opts.tableId);
    if (
      opts.tableId &&
      typeof opts.beforeHandNumber === 'number' &&
      Number.isFinite(opts.beforeHandNumber) &&
      opts.beforeHandNumber > 0
    ) {
      query = query.lt('hand_number', opts.beforeHandNumber);
    }
    /* PLAY ORDER, NOT INSERT ORDER (Dan 2026-09-04: "un organized"). This
       sorted by created_at, which is when the ROW landed: the writer's retry
       queue drains failed inserts minutes later, so during any database
       blip hands landed out of order and stayed that way. hand_number is
       globally monotonic (GLOBAL_HAND_NUMBER_FLOOR) and is the play order. */
    query = query.order('hand_number', { ascending: false });
    const { data, error } = await (offset > 0
      ? query.range(offset, offset + limit - 1)
      : query.limit(limit));

    if (error || !data) {
      if (error) {
        if (opts.throwOnError) throw error;
        reportError(error, 'HandHistoryService.getPlayerHands_hand_history_query');
      }
      return [];
    }

    return this.mapPlayerHandRows(data as any[]);
  }

  /**
   * HANDS AGAINST ONE OPPONENT (Smarter HUD sheet, 2026-12-05): the viewer's most recent hands in which
   * `opponentId` was also dealt in, newest first.
   *
   * The same door as every other reader: `hand_history` RLS returns only rows whose `players` contain the
   * signed-in viewer, the two-object containment is answered by the `players` GIN index, and the rows go
   * through the common mapper, so an opponent's cards appear only where the table saw them (the stored
   * reveal record and the called-river rule) and the viewer's own private cards only on the viewer's row.
   * A hand dealt at an anonymous table is left out: naming its opponent would undo the anonymity.
   * A failed read throws; it is never "no hands together".
   */
  async getHandsTogether(viewerId: string, opponentId: string, limit = 15): Promise<HandRecord[]> {
    if (!viewerId || !opponentId || viewerId === opponentId) return [];
    if (readLocalSession({ allowExpired: true })?.userId !== viewerId) return [];
    const wanted = Math.max(1, Math.min(30, Math.floor(limit) || 15));
    const both = JSON.stringify([{ userId: viewerId }, { userId: opponentId }]);
    const hands: HandRecord[] = [];
    const seen = new Set<string>();
    // A roster includes sitting-out chairs. A valid seat in the viewer's own deal facts proves
    // opponent_ids came from the actual deal. Select only IDs and keep both readers under RLS.
    const batch = Math.max(30, wanted);
    for (let start = 0; hands.length < wanted; start += batch) {
      const facts = await supabase
        .from('ca_hand_facts')
        .select('hand_id')
        .eq('user_id', viewerId)
        .gte('seat', 1)
        .lte('seat', 10)
        .gte('players_dealt', 2)
        .lte('players_dealt', 10)
        .contains('opponent_ids', [opponentId])
        .order('created_at', { ascending: false })
        .order('hand_id', { ascending: false })
        .range(start, start + batch - 1);
      if (facts.error) throw facts.error;
      const rows = facts.data ?? [];
      const ids = rows.map((row) => row.hand_id).filter((id) => !seen.has(id));
      for (const id of ids) seen.add(id);
      if (ids.length) {
        const { data, error } = await supabase
          .from('hand_history')
          .select(HAND_HISTORY_COLUMNS)
          .in('id', ids)
          .contains('players', both)
          .order('hand_number', { ascending: false });
        if (error) throw error;
        const history = await this.mapPlayerHandRows(data ?? []);
        for (const hand of history) {
          if (
            ids.includes(hand.id) &&
            !hand.anonymous_table &&
            hand.players.some((player) => player.user_id === viewerId) &&
            hand.players.some((player) => player.user_id === opponentId)
          )
            hands.push(hand);
        }
      }
      if (rows.length < batch) break;
    }
    return hands.sort((a, b) => b.hand_number - a.hand_number).slice(0, wanted);
  }

  /**
   * Any N distinct retained owned hands establish a conservative lower bound
   * for the globally newest N hand numbers. The index's insert-time order is
   * only a way to find seeds; the final query still orders by hand_number and
   * includes unindexed hands and nullable legacy numbers. Insufficient seeds
   * or an unavailable optimization retain the original authoritative read.
   */
  private async archiveHandNumberFloor(
    userId: string,
    required: number,
    containmentJson: string,
    gameMode?: 'cash' | 'tournament'
  ): Promise<number | null> {
    if (!Number.isSafeInteger(required) || required < 1) return null;
    const chunkSize = 1000;
    try {
      const seedIds = new Set<string>();
      // Each request respects PostgREST's row ceiling; page depth is not capped.
      for (let start = 0; start < required; start += chunkSize) {
        const end = Math.min(start + chunkSize, required) - 1;
        const seeds = gameMode
          ? supabase
              .from('ca_hand_player_stat')
              .select('hand_id')
              .eq('user_id', userId)
              .eq('is_cash', gameMode === 'cash')
          : supabase.from('ca_hand_player_idx').select('hand_id').eq('user_id', userId);
        let { data: indexed, error: indexError } = await seeds
          .order('created_at', { ascending: false })
          .order('hand_id', { ascending: true })
          .range(start, end);
        if (
          indexError &&
          gameMode &&
          ((indexError as { code?: string }).code === '42501' ||
            /permission denied/i.test(String(indexError.message || '')))
        ) {
          let fallback = supabase.from('ca_hand_facts').select('hand_id').eq('user_id', userId);
          fallback =
            gameMode === 'cash'
              ? fallback.is('tournament_id', null)
              : fallback.not('tournament_id', 'is', null);
          const fallbackRes = await fallback
            .order('created_at', { ascending: false })
            .order('hand_id', { ascending: true })
            .range(start, end);
          indexed = fallbackRes.data;
          indexError = fallbackRes.error;
        }
        if (indexError) {
          reportError(indexError, 'HandHistoryService.archive_seed_index');
          return null;
        }
        for (const row of indexed || []) {
          if (typeof row.hand_id === 'string' && row.hand_id.length > 0) seedIds.add(row.hand_id);
        }
        if ((indexed || []).length < end - start + 1) return null;
      }
      if (seedIds.size < required) return null;
      const ids = [...seedIds];
      const eligible = new Map<string, number>();
      for (let start = 0; start < ids.length; start += chunkSize) {
        const chunk = ids.slice(start, start + chunkSize);
        let retainedQuery = supabase
          .from('hand_history')
          .select('id, hand_number')
          .in('id', chunk)
          .contains('players', containmentJson)
          .limit(chunk.length);
        if (gameMode === 'cash') retainedQuery = retainedQuery.is('tournament_id', null);
        if (gameMode === 'tournament')
          retainedQuery = retainedQuery.not('tournament_id', 'is', null);
        const { data: retained, error: seedError } = await retainedQuery;
        if (seedError) {
          reportError(seedError, 'HandHistoryService.archive_seed_hands');
          return null;
        }
        for (const row of retained || []) {
          if (!chunk.includes(row.id) || row.hand_number === null || row.hand_number === undefined)
            continue;
          if (
            typeof row.hand_number !== 'number' &&
            (typeof row.hand_number !== 'string' || !/^-?\d+$/.test(row.hand_number))
          )
            continue;
          const number = Number(row.hand_number);
          if (Number.isSafeInteger(number)) eligible.set(row.id, number);
        }
      }
      const numbers = [...new Set(eligible.values())];
      return eligible.size >= required && numbers.length >= required
        ? numbers.reduce((floor, number) => Math.min(floor, number), Number.POSITIVE_INFINITY)
        : null;
    } catch (error) {
      reportError(error, 'HandHistoryService.archive_seed_read');
      return null;
    }
  }

  private async mapPlayerHandRows(data: any[]): Promise<HandRecord[]> {
    // Collect all user ids across all hands, including winners — needed to resolve display names
    const allUserIds: string[] = [];
    for (const row of data as any[]) {
      for (const p of row.players || []) if (p?.userId) allUserIds.push(p.userId);
      for (const w of row.winners || []) if (w?.userId) allUserIds.push(w.userId);
    }
    /* One query each for the whole page of hands. RLS narrows the discards
       and the private cards to this viewer's own rows, so the size of the
       result is bounded by how many of THEIR hands are on screen, not by how
       many players were in them. */
    const [profileMap, discardsByHand, privateByHand, tableNames, calledRiver] = await Promise.all([
      this.fetchProfileMap(allUserIds),
      this.fetchOwnDiscards(data as any[]),
      this.fetchOwnHoleCards(data as any[]),
      this.fetchTableNames(data as any[]),
      this.fetchCalledRiverMucks(data as any[]),
    ]);

    return data
      .map((d: any) =>
        this.mapHandHistoryRow(
          withCalledRiverMucks(d, calledRiver.get(String(d?.id))),
          profileMap,
          discardsByHand,
          privateByHand,
          tableNames
        )
      )
      .filter((h: HandRecord | null): h is HandRecord => h !== null);
  }

  /**
   * A HAND THAT CALLED THE RIVER IS SHOWN (Dan 2026-10-25).
   *
   * "WHEN A PLAYER CALLS A BET ON THE RIVER AND HIS HAND IS MUCKED, USERS
   * SHOULD STILL BE ABLE TO SEE THE HAND 'THEY FOLDED' INSIDE THE PREVIOUS
   * HAND. BUT ONLY IF THE HAND WAS 'CALLED' ON THE RIVER, IF THEY MUCK THE
   * HAND SHOULDN'T BE SHOWN."
   *
   * The engine never stores a mucked holding in `hand_history.hole_cards`, so
   * these come from `fn_ca_called_river_mucked_cards` (migration
   * 20261026004819), which applies the whole rule in the database: the reader
   * was dealt in, the holder's hand was ruled mucked at showdown, and the
   * holder's last river decision was a CALL. Checked-down and folded hands are
   * never returned. Only rows whose showdown record holds a muck are asked
   * about, so a page with none costs no call.
   *
   * Keyed hand id -> holder id -> cards. A failure returns nothing, which is
   * the rundown as it was before this rule: complete, with "Mucked" shown.
   */
  private async fetchCalledRiverMucks(
    rows: Array<{ id?: string | null; showdown?: unknown }>
  ): Promise<Map<string, Map<string, Card[]>>> {
    const out = new Map<string, Map<string, Card[]>>();
    const ids = [
      ...new Set(
        rows
          .filter(
            (r) =>
              r?.id &&
              Array.isArray(r.showdown) &&
              (r.showdown as any[]).some((e) => e && e.mucked === true)
          )
          .map((r) => String(r.id))
      ),
    ];
    if (ids.length === 0) return out;
    try {
      const { data, error } = await supabase.rpc(CALLED_RIVER_RPC, { p_hand_ids: ids });
      if (error) {
        reportError(error, 'HandHistoryService.fetchCalledRiverMucks');
        return out;
      }
      for (const r of (data as any[]) || []) {
        if (!r?.hand_id || !r?.user_id || !Array.isArray(r.hole_cards)) continue;
        const cards = (r.hole_cards as any[]).filter((c) => c && c.rank && c.suit) as Card[];
        if (cards.length === 0) continue;
        const hand = String(r.hand_id);
        if (!out.has(hand)) out.set(hand, new Map());
        out.get(hand)!.set(String(r.user_id), cards);
      }
    } catch (e) {
      reportError(e, 'HandHistoryService.fetchCalledRiverMucks_threw');
    }
    return out;
  }

  /**
   * THE VIEWER'S OWN CARDS ON EVERY HAND THEY PAID INTO (2026-09-04).
   *
   * `hand_history.hole_cards` is showdown-only by the server's design (a
   * mucked hand is never written there, so nobody can mine an opponent's
   * folded range). `ca_hand_facts.hole_cards` is the store built for the
   * other question - "what did I have?" - and it is read here the same way
   * `fetchOwnDiscards` reads `hand_discards`: NO USER ID IN THE QUERY. The
   * table's RLS policy (`ca_hand_facts_own_read`, user_id = auth.uid()) is what
   * narrows the result to the caller, so a bug here cannot widen it
   * (`tests/previous-hand-shows-this-tables-hands.law.test.ts` pins that the
   * query never names a user). Since 2026-09-10 the MAPPER is the second lock:
   * it reads the viewer from the local session and drops any row that is not
   * theirs, so a policy regression handing back an opponent's row for the
   * same hand cannot end as their hole cards drawn on the rundown. A viewer
   * whose id cannot be read gets no private cards at all.
   *
   * Keyed by hand_history id (`ca_hand_facts.hand_id` IS that id). Absent for
   * hands before the facts table existed (2026-08-21, no backfill) and for
   * hands the viewer folded for free (the writer NULLs cards nobody paid into).
   */
  private async fetchOwnHoleCards(
    rows: Array<{ id?: string | null }>,
    throwOnError = false
  ): Promise<Map<string, { user_id: string; cards: Card[]; facts: HeroHandFacts }>> {
    const out = new Map<string, { user_id: string; cards: Card[]; facts: HeroHandFacts }>();
    const ids = [...new Set(rows.map((r) => r?.id).filter(Boolean))] as string[];
    if (ids.length === 0) return out;
    const viewerId = readLocalSession()?.userId;
    if (!viewerId) return out;
    try {
      /* Phase 2: the same row carries the all-in equity and EV facts, so the
         rundown's "All-In" block costs no extra query. */
      const { data, error } = await supabase
        .from('ca_hand_facts')
        .select(
          'hand_id, user_id, hole_cards, was_all_in, all_in_street, all_in_at_risk, all_in_equity, ev_returned, ev_net, invested, returned, net, vpip, pfr, saw_flop, went_to_showdown, won_at_showdown'
        )
        .in('hand_id', ids);
      if (error) {
        // A rundown without your own folded cards is the pre-2026-09-04 rundown,
        // which is complete and correct about the table. Never fail history for it.
        if (throwOnError) throw error;
        reportError(error, 'HandHistoryService.fetchOwnHoleCards');
        return out;
      }
      if (readLocalSession()?.userId !== viewerId) return out;
      const num = (v: unknown): number | null =>
        v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v);
      for (const d of data || []) {
        const row = d as any;
        if (!row?.hand_id || !row?.user_id) continue;
        // Never map a row that is not the viewer's, whatever the policy said.
        if (String(row.user_id) !== viewerId) continue;
        /* A row with cards nulled (folded for free) still carries the facts. */
        const cards = Array.isArray(row.hole_cards)
          ? ((row.hole_cards as any[]).filter((c) => c && c.rank && c.suit) as Card[])
          : [];
        const facts: HeroHandFacts = {
          was_all_in: row.was_all_in === true,
          all_in_street: typeof row.all_in_street === 'string' ? row.all_in_street : null,
          all_in_at_risk: num(row.all_in_at_risk),
          all_in_equity: num(row.all_in_equity),
          ev_returned: num(row.ev_returned),
          ev_net: num(row.ev_net) ?? 0,
          invested: num(row.invested) ?? 0,
          returned: num(row.returned) ?? 0,
          net: num(row.net) ?? 0,
          vpip: row.vpip === true,
          pfr: row.pfr === true,
          saw_flop: row.saw_flop === true,
          went_to_showdown: row.went_to_showdown === true,
          won_at_showdown: row.won_at_showdown === true,
        };
        out.set(String(row.hand_id), { user_id: String(row.user_id), cards, facts });
      }
    } catch (e) {
      reportError(e, 'HandHistoryService.fetchOwnHoleCards_threw');
      if (throwOnError) throw e;
    }
    return out;
  }

  /**
   * THE TABLE'S NAME AND ITS SIZE (2026-09-04; size added 2026-09-06).
   *
   * `table_name` was the literal string 'Table' on every record, and the
   * archive printed it as every card's title. One query for the page's
   * distinct tables.
   *
   * The SIZE rides along on the same query because `hand_history` does not
   * carry it and the tracker export has to write `N-max`. It wrote a constant
   * 9, which is wrong for most of this fleet - 3-max, heads-up and 6-max
   * tables all exported as full ring, and a tracker's heads-up statistics are
   * a different game. A recycled table row simply yields no size, and the
   * writer falls back to what the seats prove.
   */
  private async fetchTableNames(
    rows: Array<{ table_id?: string | null }>
  ): Promise<Map<string, HandTableFacts>> {
    const out = new Map<string, HandTableFacts>();
    const ids = [...new Set(rows.map((r) => r?.table_id).filter(Boolean))] as string[];
    if (ids.length === 0) return out;
    try {
      const { data, error } = await supabase
        .from('tables')
        .select('id, name, max_players, is_anonymous, arena:clubs!fk_tables_club_id(asset)')
        .in('id', ids);
      if (error) {
        reportError(error, 'HandHistoryService.fetchTableNames');
        return anonymityUnknown(ids);
      }
      for (const t of data || []) {
        const row = t as any;
        if (!row?.id) continue;
        const entry: HandTableFacts = {};
        if (typeof row.name === 'string' && row.name.trim()) entry.name = row.name.trim();
        const arena = Array.isArray(row.arena) ? row.arena[0] : row.arena;
        if (arena?.asset === 'chips' || arena?.asset === 'diamonds') entry.arenaAsset = arena.asset;
        const seats = Number(row.max_players);
        if (Number.isFinite(seats) && seats > 0) entry.maxSeats = seats;
        /* The table's own promise, read with its name. A hand dealt there is
           mapped as the live table showed it (see mapHandHistoryRow). */
        if (row.is_anonymous === true) entry.anonymous = true;
        if (entry.name || entry.maxSeats || entry.arenaAsset || entry.anonymous)
          out.set(String(row.id), entry);
      }
    } catch (e) {
      reportError(e, 'HandHistoryService.fetchTableNames_threw');
      return anonymityUnknown(ids);
    }
    return out;
  }

  // Round 38 RE-RUN cleanup: deleted 3 dead methods that queried the empty
  // `hands` / `hand_players` tables and had ZERO callers in the codebase:
  //   - getTableHands(tableId)
  //   - getRecentWinningHands(userId)
  //   - searchHands(filters)
  // If any of these features is wanted later, re-add via hand_history +
  // mapHandHistoryRow (the canonical pattern used by getPlayerHands and getHand).

  // ─────────────────────────────────────────────────────────────────────────────
  // HELPERS
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * BUG 021 FIX — map a row from `hand_history` (the canonical prod source) to a HandRecord.
   * hand_history stores players + actions + winners as JSONB with camelCase keys
   * (userId, not user_id). We compute result per hand by looking up the player in winners[]
   * and subtracting their total invested from actions[].
   */
  /* No `requestingUserId` parameter any more, on purpose. It existed only to
     feed an `isMe || isWinner` hole-card gate that hid holdings the table had
     already been shown (see the hole_cards comment below). Reintroducing a
     per-viewer argument here is how that bug comes back: the row already
     encodes what is public, so the mapper must not second-guess it. */
  /**
   * PHASE 4 2026-09-01 - the viewer's own discarded cards, for the hands about
   * to be rendered.
   *
   * THERE IS NO USER ID IN THIS QUERY, and that is the design rather than an
   * omission. `hand_discards` is read through `hand_discards_read_own`
   * (auth.uid() = user_id), so asking for "every discard in these hands"
   * returns exactly the caller's own and nothing else. The privacy of the
   * variant's one private card is enforced by Postgres, not by this method
   * remembering to filter - which is the difference between a rule and a
   * habit. A bug here cannot widen it.
   *
   * Keyed `<table_id>:<hand_number>` because that is the pair the replay has
   * in hand; `id` is a hand_history primary key and means nothing to this
   * table.
   */
  private async fetchOwnDiscards(
    rows: Array<{ table_id?: string | null; hand_number?: number | null }>
  ): Promise<Map<string, { seat: number; card: { rank: string; suit: string } }>> {
    const out = new Map<string, { seat: number; card: { rank: string; suit: string } }>();
    const tableIds = [...new Set(rows.map((r) => r?.table_id).filter(Boolean))] as string[];
    const handNumbers = [
      ...new Set(rows.map((r) => Number(r?.hand_number)).filter((n) => Number.isFinite(n))),
    ];
    if (tableIds.length === 0 || handNumbers.length === 0) return out;
    try {
      const { data, error } = await supabase
        .from('hand_discards')
        .select('table_id, hand_number, seat_number, discarded_card')
        .in('table_id', tableIds)
        .in('hand_number', handNumbers);
      if (error) {
        // A replay without the discard is the pre-2026-09-01 replay, which is
        // a complete and correct hand. Never fail the history for it.
        reportError(error, 'HandHistoryService.fetchOwnDiscards');
        return out;
      }
      /* `.in(table).in(hand_number)` is the cross product of the page; only
         the exact (table, hand) pairs that are ON the page are kept, so a
         same-numbered hand at another of the viewer's tables cannot land on
         the wrong hand. */
      const wanted = new Set(rows.map((r) => `${r?.table_id}:${Number(r?.hand_number)}`));
      for (const d of data || []) {
        const row = d as any;
        const card = row?.discarded_card;
        if (!card?.rank || !card?.suit) continue;
        if (!wanted.has(`${row.table_id}:${Number(row.hand_number)}`)) continue;
        out.set(`${row.table_id}:${row.hand_number}`, {
          seat: Number(row.seat_number) || 0,
          card,
        });
      }
    } catch (e) {
      reportError(e, 'HandHistoryService.fetchOwnDiscards_threw');
    }
    return out;
  }

  private mapHandHistoryRow(
    storedRow: any,
    resolvedProfiles: Map<string, { username: string; avatar_url: string | null }>,
    discardsByHand?: Map<string, { seat: number; card: { rank: string; suit: string } }>,
    privateByHand?: Map<string, { user_id: string; cards: Card[]; facts: HeroHandFacts }>,
    tableNames?: Map<string, HandTableFacts>
  ): HandRecord | null {
    if (!storedRow?.id) return null;
    /**
     * A HAND FROM AN ANONYMOUS TABLE STAYS ANONYMOUS (2026-12-02).
     *
     * This mapper is the one door every archived hand passes through on its
     * way to Previous Hand, the Hand History page, the replayer, the share
     * sheet and the tracker export. The stored row carries each player's real
     * username, and the profiles read on top of it carries the current arena
     * name and avatar, so a table that showed `Player 4` on the felt was
     * printed with everybody's name the moment the hand was reviewed.
     *
     * So the identity is scrubbed HERE, before anything is built: the row's
     * names become seat names and the resolved profiles are dropped. Nothing
     * downstream can forget, because nothing downstream is handed a name.
     * Uniform for every seat, the viewer's included, exactly as the engine's
     * `seatIdentity` is: no viewer id enters this mapper (see above), and the
     * surfaces already light the viewer's own row by user id.
     */
    /* The hand's own stamp (written by the engine since 2026-12-02) decides
       without the table; the table check covers hands written before it. */
    const anonymousTable =
      handRowIsStampedAnonymous(storedRow) ||
      tableNames?.get(String(storedRow.table_id))?.anonymous === true;
    const row = anonymousTable ? anonymiseHandRow(storedRow) : storedRow;
    const profileMap: typeof resolvedProfiles = anonymousTable ? new Map() : resolvedProfiles;
    const jsonbPlayers: any[] = Array.isArray(row.players) ? row.players : [];
    const jsonbActions: any[] = Array.isArray(row.actions) ? row.actions : [];
    const jsonbWinners: any[] = Array.isArray(row.winners) ? row.winners : [];

    /**
     * THE BUTTON. `row.button_seat` is written by the engine on every hand and
     * was never selected here; this read it from `players[].isButton`, a field
     * NOTHING in the codebase has ever written, so it fell back to seat 1 on
     * every hand and every position badge the table drew was wrong.
     *
     * `isButton` is kept only as a floor for a hypothetical row shape; it has
     * never resolved in production.
     */
    const buttonSeat: number | null = Number.isFinite(Number(row?.button_seat))
      ? Number(row.button_seat)
      : ((jsonbPlayers.find((p) => p?.isButton)?.seat as number | undefined) ?? null);

    /**
     * Positions come from `derivePositions`, which is the one correct
     * derivation in this codebase. The local `getPositionName` it replaced did
     * `(seat - buttonSeat + playerCount) % playerCount` — modular arithmetic on
     * RAW seat numbers, which is wrong the moment seating is sparse, and a
     * six-handed hand on seats 1, 2, 3, 5, 8, 9 is the normal case here.
     * `pokerPositions.ts` was written for exactly this and says so in its own
     * header; this file simply never used it.
     */
    const positionBySeat = derivePositions(
      jsonbPlayers.map((p) => Number(p?.seat)).filter((s) => Number.isFinite(s)),
      buttonSeat
    );

    /**
     * PER-PLAYER NET, rebuilt properly.
     *
     * This used to sum `actions[].amount` for what a player invested. The
     * engine writes that field as the raise-TO level for bet/raise/all_in and
     * as the chips added for call (HandController.ts:600-724), so the sum
     * double-counts every re-raise: on production hand 3048511 it makes
     * HighRoller's investment 174.10 against a true 161.10, and his net is
     * shown 13 chips worse than it was.
     *
     * `buildReplay` differences each to-level against what that seat already
     * had in on the street, and adds the blinds the action log never records.
     * Measured across the 4,000 most recent live hands it lands on the stored
     * `pot_size` on 99.18%; the naive sum lands on it only when nobody raised.
     *
     * Where a hand carries an ante or a straddle — recorded in no column and no
     * action — neither method is exact, but this one is short by the forced
     * money rather than long by every raise.
     */
    /* The viewer's own discard for THIS hand, if there is one.
    
       Resolved through the SEAT the row carries rather than through a viewer
       id passed down from the caller. That is deliberate: this mapper used to
       take a `requestingUserId` and the comment above records what it cost -
       a per-viewer argument here is how a card-visibility gate gets rebuilt in
       the mapper, wrongly. It needs no such argument. The map holds only the
       viewer's rows because Postgres allows nothing else, and the seat says
       which player in this hand they were. */
    const ownDiscard = discardsByHand?.get(`${row.table_id}:${row.hand_number}`);
    const discardedCards: Record<string, { rank: string; suit: string }> = {};
    if (ownDiscard) {
      const seated = jsonbPlayers.find((p) => Number(p?.seat) === ownDiscard.seat);
      if (seated?.userId) discardedCards[String(seated.userId)] = ownDiscard.card;
    }

    /* The viewer's own unrevealed cards for THIS hand, keyed by their user id
       for the model. The map holds only the caller's rows (RLS), so this is
       at most one entry. */
    const ownPrivate = privateByHand?.get(String(row.id));
    const privateHoleCards: Record<string, Card[]> = {};
    if (ownPrivate && ownPrivate.cards.length)
      privateHoleCards[ownPrivate.user_id] = ownPrivate.cards;

    /* ONE MAPPER, EVERY FIELD. This used to hand buildReplay half its inputs
       (no extra boards, no showdown record, no pots, no per-board winners, no
       jackpot fee) and keep only `net` from the result. The replay hook read
       the same row with a different half. The model built here is now THE
       model every surface renders; see HandRecord.replay. */
    const replay = buildReplay(
      replayInputFromRow(row, {
        discardedCards,
        privateHoleCards,
        /* The seat art travels on the model, so the replay, the Previous Hand
           sheet and every shared link drawn from this record show it. */
        avatars: Object.fromEntries(
          jsonbPlayers.map((p: any) => [
            String(p?.userId || ''),
            profileMap.get(String(p?.userId || ''))?.avatar_url ?? null,
          ])
        ),
      })
    );
    /* The model resolves the button the same way (`replayInputFromRow`); the
       `players[].isButton` floor above is kept for the position badges on the
       legacy per-player shape only. */
    replay.arenaAsset = tableNames?.get(String(row.table_id))?.arenaAsset;
    if (anonymousTable) replay.anonymousTable = true;
    const netByUser = new Map(replay.players.map((p) => [p.userId, p.net]));

    const buildResult = (userId: string): number => netByUser.get(userId) ?? 0;

    /* The hand's hole cards live in their own JSONB column, keyed by user id:
       { "<uuid>": [{ rank: 'A', suit: 'spades' }, ...] }. See the server's
       handHistory.ts `hole_cards: holeCardsPayload`. */
    const holeCardsByUser: Record<string, unknown[]> =
      row && typeof (row as any).hole_cards === 'object' && (row as any).hole_cards
        ? ((row as any).hole_cards as Record<string, unknown[]>)
        : {};

    const privateForPlayer = (uid: string): Card[] | undefined =>
      ownPrivate &&
      ownPrivate.user_id === uid &&
      ownPrivate.cards.length &&
      !holeCardsByUser[uid]?.length
        ? ownPrivate.cards
        : undefined;
    const factsForPlayer = (uid: string): HeroHandFacts | undefined =>
      ownPrivate && ownPrivate.user_id === uid ? ownPrivate.facts : undefined;

    /* SHOWDOWN POLISH 2026-08-25: the reveal record, keyed by user id. */
    const showdownByUser = new Map<string, any>();
    if (Array.isArray((row as any).showdown)) {
      for (const e of (row as any).showdown as any[]) {
        if (e && typeof e.user_id === 'string') showdownByUser.set(e.user_id, e);
      }
    }

    const players: HandPlayer[] = jsonbPlayers.map((p: any): HandPlayer => {
      const uid: string = p?.userId || '';
      const profile = profileMap.get(uid);
      const isWinner = jsonbWinners.some((w) => w?.userId === uid);
      /* PRESENCE IS THE REVEAL FLAG. The server writes `hole_cards` ONLY for
         showdown-revealed holdings — see server/src/services/supabase/
         handHistory.ts, which builds holeCardsByUser from `showdownResults`
         alone and deliberately never persists a mucked hand. So a user id
         appearing as a key in that object is itself proof the table saw the
         cards face up, and no further gate is needed or correct.
         The one addition (Dan 2026-10-25): a mucked hand that CALLED the river
         is folded in by `withCalledRiverMucks` before this mapper runs, so it
         reaches every surface the same way a shown hand does.
         `players[].cards` is the legacy fallback; it is `[]` on every
         production row, so it can only ever contribute nothing. */
      /* `players[].cards` used to be read here as a fallback. The server
         writes it as `[]` on every row (ServerTableEngineSettlement), so the
         branch could only ever contribute nothing, and a reader who trusted
         the shape would have been trusting a field that is never filled.
         Deleted 2026-09-04. */
      const revealed: unknown[] =
        Array.isArray(holeCardsByUser[uid]) && holeCardsByUser[uid].length
          ? holeCardsByUser[uid]
          : [];
      return {
        seat: Number(p?.seat) || 0,
        user_id: uid,
        username: profile?.username || p?.username || (uid ? uid.slice(0, 8) : 'Unknown'),
        avatar_url: profile?.avatar_url || null,
        position: (positionBySeat[Number(p?.seat) || 0] ?? '') as HandPlayer['position'],
        /* 2026-08-23 (Dan, with a screenshot): the Showdown block drew two grey
           card backs for every villain who reached showdown and LOST. This line
           gated the stored holdings behind `isMe || isWinner`, so a losing
           showdown hand — cards the whole table had just watched turn over —
           was mapped to `[]` and rendered as face-down placeholders. Measured
           on production over six hours: 9,407 of 17,025 stored holdings (55%)
           belonged to a non-winner and were discarded between the row and the
           screen. The gate is now gone: see `revealed` above for why presence
           in the column is the only reveal check that is actually true. */
        hole_cards: revealed as Card[],
        private_hole_cards: privateForPlayer(uid),
        facts: factsForPlayer(uid),
        final_hand: jsonbWinners.find((w) => w?.userId === uid)?.hand?.name || undefined,
        result: buildResult(uid),
        is_winner: isWinner,
        showdown_reveal: showdownByUser.has(uid)
          ? {
              reveal_order: Number(showdownByUser.get(uid)?.reveal_order) || 0,
              mucked: showdownByUser.get(uid)?.mucked === true,
              hand_name: showdownByUser.get(uid)?.hand_name || undefined,
              hand_description: showdownByUser.get(uid)?.hand_description || undefined,
            }
          : undefined,
      };
    });

    /* COMPLETENESS PASS 2026-08-26: Run It Twice boards 2..N. The first-class
       column (migration 20260826_hand_history_rit_boards) is authoritative;
       rows that predate it carry the boards as `rit_board_N:<cards>`
       pseudo-actions inside `actions`, which this parses back out. Either
       way the pseudo-entries are FILTERED from the action list below — they
       used to leak into every replay's action feed as a bogus system entry. */
    const ritPseudo = /^rit_board_(\d+):/;
    let rit_boards: Card[][] = [];
    if (Array.isArray((row as any).rit_boards) && (row as any).rit_boards.length > 0) {
      rit_boards = ((row as any).rit_boards as unknown[][]).map(
        (b) => (Array.isArray(b) ? b : []) as Card[]
      );
    } else {
      rit_boards = jsonbActions
        .map((a: any) => {
          const m = typeof a?.action === 'string' ? ritPseudo.exec(a.action) : null;
          if (!m) return null;
          return {
            run: Number(m[1]),
            cards: String(a.action)
              .slice(m[0].length)
              .split(',')
              .map((c) => c.trim())
              .filter(Boolean) as unknown as Card[],
          };
        })
        .filter((b): b is { run: number; cards: Card[] } => b !== null && b.cards.length > 0)
        .sort((x, y) => x.run - y.run)
        .map((b) => b.cards);
    }

    const actions: HandAction[] = jsonbActions
      .filter((a: any) => !(typeof a?.action === 'string' && ritPseudo.test(a.action)))
      .map(
        (a: any): HandAction => ({
          player_id: a?.userId || '',
          action: (a?.action as HandAction['action']) || 'fold',
          amount: typeof a?.amount === 'number' ? a.amount : undefined,
          street: (a?.stage as HandAction['street']) || 'preflop',
          /* The thrown card, on the viewer's own discard row. `discardedCards`
             is keyed by user id and holds nothing but this viewer's rows (see
             fetchOwnDiscards), so the lookup is the whole gate. */
          discarded_card:
            a?.action === 'discard' ? discardedCards[String(a?.userId || '')] : undefined,
          timestamp:
            typeof a?.timestamp === 'number' ? a.timestamp : new Date(row.created_at).getTime(),
        })
      );

    const winners: HandWinner[] = jsonbWinners.map((w: any) => ({
      user_id: w?.userId || '',
      amount: typeof w?.amount === 'number' ? w.amount : Number(w?.amount) || 0,
      pot_index: typeof w?.potIndex === 'number' ? w.potIndex : 0,
      hand_name: typeof w?.hand?.name === 'string' ? w.hand.name : undefined,
    }));

    const sb = Number(row.small_blind) || 0;
    const bb = Number(row.big_blind) || 0;
    const stakes = sb > 0 && bb > 0 ? `${sb}/${bb}` : '1/2';

    /* The stored pot breakdown, when the row has it: index 0 is the main pot,
       the rest are side pots. `side_pots` was a hard-coded `[]` while `pots`
       was selected and ignored. */
    const storedPots: number[] = Array.isArray((row as any).pots)
      ? ((row as any).pots as any[]).map((p) => Number(p?.amount) || 0).filter((n) => n > 0)
      : [];

    return {
      id: row.id,
      /* The hand number is the serial a player quotes; `row.id` (a uuid) was
         printed as "SN: <uuid>" on the replay. */
      serial_number: String(Number(row.hand_number) || row.id),
      table_id: row.table_id,
      table_name: tableNames?.get(String(row.table_id))?.name || 'Table',
      arenaAsset: tableNames?.get(String(row.table_id))?.arenaAsset,
      tournament_id: row.tournament_id ?? null,
      /* The table's real seat count, for the tracker export's `N-max`. Absent
         when the table row has been recycled; the writer then derives a floor
         from the occupied seats rather than assuming one. */
      table_max_seats: tableNames?.get(String(row.table_id))?.maxSeats ?? null,
      anonymous_table: anonymousTable,
      // Play time, not insert time: a retry-queued row lands minutes later.
      played_at: (row as any).started_at || row.created_at,
      hand_number: Number(row.hand_number) || 1,
      /* Unknown from one row. Was the literal 1, which printed "6145364 / 1"
         on the replay header. 0 means "not known"; readers print the number
         alone when it is 0. */
      total_hands: 0,
      main_pot: storedPots.length > 0 ? storedPots[0] : Number(row.pot_size) || 0,
      side_pots: storedPots.slice(1),
      community_cards: Array.isArray(row.community_cards) ? row.community_cards : [],
      community_cards2: Array.isArray((row as any).community_cards2)
        ? (row as any).community_cards2
        : [],
      community_cards3: Array.isArray((row as any).community_cards3)
        ? (row as any).community_cards3
        : [],
      bomb_pot:
        (row as any).bomb_pot && typeof (row as any).bomb_pot === 'object'
          ? (row as any).bomb_pot
          : null,
      rit_boards,
      players,
      actions,
      winners,
      winners_by_board: Array.isArray((row as any).winners_by_board)
        ? ((row as any).winners_by_board as any[])
            .filter((w) => w && typeof w === 'object' && w.userId)
            .map((w) => {
              const pots = Array.isArray(w.pots)
                ? (w.pots as any[])
                    .filter((p) => p && typeof p === 'object')
                    .map((p) => ({ index: Number(p.index) || 0, amount: Number(p.amount) || 0 }))
                : [];
              return {
                board: Number(w.board) || 1,
                user_id: String(w.userId),
                amount: Number(w.amount) || 0,
                hand_name: typeof w.handName === 'string' ? w.handName : undefined,
                low: w.low === true,
                ...(pots.length ? { pots } : {}),
              };
            })
        : [],
      rake: Number(row.rake_amount) || 0,
      bbj_fee: Number((row as any).bbj_amount) || 0,
      game_type: (row.game_variant || 'nlh').toUpperCase(),
      stakes,
      replay,
    };
  }

  // Round 38 RE-RUN cleanup: deleted private mapHandRecord(HandDB) — only
  // consumer was the now-deleted dead methods (getTableHands /
  // getRecentWinningHands / searchHands). The active mapper is
  // mapHandHistoryRow above.

  /**
   * Batch-fetch profiles for a list of user_ids
   */
  private async fetchProfileMap(
    userIds: string[]
  ): Promise<Map<string, { username: string; avatar_url: string | null }>> {
    const map = new Map<string, { username: string; avatar_url: string | null }>();
    if (userIds.length === 0) return map;

    try {
      const unique = [...new Set(userIds)];
      const { data } = await supabase
        .from('profiles')
        .select(`id, ${PLAYER_NAME_COLUMNS}, avatar_url:arena_avatar_url`)
        .in('id', unique);

      for (const p of data || []) {
        map.set(p.id, { username: playerDisplayName(p), avatar_url: p.avatar_url });
      }
    } catch (err: unknown) {
      reportError(err, 'HandHistoryService.fetchProfileMap');
      // Non-critical — names will fall back to truncated user_id
    }

    return map;
  }

  /* `saveHandToSupabase` was deleted 2026-09-04. It wrote to `hands`,
     `hand_players` and `hand_actions` - the three legacy tables this file's own
     header records as EMPTY in production - and had no caller anywhere in the
     client, the server or the tests beyond an existence assertion. The engine
     is the only writer of hand history, into `hand_history`. */
}

export const handHistoryService = new HandHistoryServiceClass();
export const HandHistoryService = handHistoryService;
export default handHistoryService;
