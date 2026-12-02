/**
 * CLUB ROSTER SERVICE
 * ============================================================================
 * The Players tab and everything it opens read through here.
 *
 * WHAT THIS REPLACES. ClubMembersPage used to assemble the roster itself, in
 * the component body: one select on club_members, then profiles fetched in
 * chunks of thirty because there is no foreign key between the two, then a
 * separate poll of `tables`, then a poll of `table_seats`, then a presence
 * channel -- five round trips and a 30 second timer to produce a list that
 * still had no downline counts, no wallets and no fees, because nothing on the
 * client could compute them.
 *
 * ca_club_members_overview answers all of it in one call, and does the parts
 * the client cannot: it walks the agent tree, it resolves a union to every club
 * beneath it, and it reads the seat table that RLS and the closed-tables bug
 * kept the page from seeing.
 *
 * NUMBERS ARRIVE AS STRINGS. PostgREST serialises `numeric` as a JSON string to
 * avoid the float precision loss that would come from a JS number -- a wallet
 * of 14428679.67 must not become 14428679.669999998. Every numeric column is
 * therefore run through `num()` on the way in, once, here, so no screen ever
 * does arithmetic on "0.00" and gets a string back.
 */

import { supabase } from '../lib/supabase';
import { normaliseRole, type ClubRole } from '../types/clubRoles';

/**
 * Ask a set-returning RPC for its money columns again as exact decimal text
 * (`*,amount_text:amount::text`), so a figure prints digit for digit instead
 * of passing through a JavaScript number (Dan 2026-11-13). A builder without a
 * column list (a non-PostgREST shim) is returned unchanged and its rows simply
 * carry no twins, so the display falls back to the number.
 */
export function selectTextTwins<T>(builder: T, columns: string): T {
  const select = (builder as { select?: (columns: string) => T } | null)?.select;
  return typeof select === 'function' ? select.call(builder, columns) : builder;
}

/** Successful SQL NULL is an explicit authorization/scope denial, not a read outage. */
export class MemberAccessDeniedError extends Error {
  constructor() {
    super('You Cannot View This Member');
    this.name = 'MemberAccessDeniedError';
  }
}

/** Each subpage read owns one deadline, including auth and response decoding. */
async function readMemberRpc(
  name: string,
  parameters: Record<string, unknown>,
  signal?: AbortSignal,
  /** A column list for a set-returning RPC, to read money columns as exact text too. */
  select?: string
): Promise<unknown> {
  const { computeRosterRetryDelay, isServerTerminatedRosterTimeout, runRosterReadWithRetry } =
    await import('../utils/rosterReadReliability');
  return runRosterReadWithRetry(
    async (attemptSignal) => {
      const executeRpc = async () => {
        let request = supabase.rpc(name, parameters);
        if (select) request = selectTextTwins(request, select);
        if (name === 'ca_club_member_detail' || name === 'ca_club_member_statistics') {
          request = request.setHeader('x-client-info', 'club-arena-member-results/2');
        }
        return await request.abortSignal(attemptSignal);
      };
      let { data, error } = await executeRpc();
      for (
        let retry = 0;
        retry < 2 && error && !attemptSignal.aborted && isServerTerminatedRosterTimeout(error);
        retry += 1
      ) {
        const delayMs = computeRosterRetryDelay(retry, 500, 1_500);
        await new Promise<void>((resolve, reject) => {
          if (attemptSignal.aborted) {
            reject(new DOMException('The roster request was superseded.', 'AbortError'));
            return;
          }
          const timer = setTimeout(() => {
            attemptSignal.removeEventListener('abort', onAbort);
            resolve();
          }, delayMs);
          const onAbort = () => {
            clearTimeout(timer);
            attemptSignal.removeEventListener('abort', onAbort);
            reject(new DOMException('The roster request was superseded.', 'AbortError'));
          };
          attemptSignal.addEventListener('abort', onAbort, { once: true });
        });
        ({ data, error } = await executeRpc());
      }
      if (error) throw error;
      return data;
    },
    { attempts: 1, timeoutMs: 40_000, signal }
  );
}

/** PostgREST hands back `numeric` as a string. Make it a number, exactly once. */
function num(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function nullableNum(value: unknown): number | null {
  return value === null || value === undefined ? null : num(value);
}

function isRosterCount(value: unknown): boolean {
  return (
    (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) &&
    Number.isSafeInteger(Number(value)) &&
    Number(value) >= 0
  );
}

/** An unreadable metric must never be rendered as a verified zero. */
function isMetric(value: unknown): boolean {
  return (
    (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) &&
    Number.isFinite(Number(value))
  );
}

function hasMetrics(value: unknown, fields: string[], nullable: string[] = []): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    fields.every(
      (key) =>
        isMetric((value as Record<string, unknown>)[key]) ||
        (nullable.includes(key) && (value as Record<string, unknown>)[key] === null)
    )
  );
}

const MAX_ROSTER_SEARCH_LENGTH = 120;

/** Keep hostile or accidentally pasted search payloads bounded at the client edge. */
export function normalizeRosterSearch(value: string | undefined): string {
  return (value ?? '').trim().slice(0, MAX_ROSTER_SEARCH_LENGTH);
}

export interface RosterCapabilities {
  can_view_financials: boolean;
  can_export: boolean;
  can_manage_members: boolean;
  can_view_notes: boolean;
}

export interface RosterSummary {
  viewer_role: ClubRole;
  capabilities: RosterCapabilities;
  counts: { total: number; online: number; seated: number; agents: number; admins: number };
  data_version: string | null;
  page_size: number;
}

export type RosterFilter =
  | 'all'
  | 'mine'
  | 'seated'
  | 'online'
  | 'agents'
  | 'admins'
  | 'inactive_30'
  | 'inactive_60'
  | 'inactive_90'
  | 'high_fees';
export type RosterSort =
  | 'newest'
  | 'oldest'
  | 'hierarchy'
  | 'activity'
  | 'name'
  | 'downlines'
  | 'wallet'
  | 'fees';
export type RosterCursor = Record<string, string | number>;

export interface RosterQuery {
  search?: string;
  filter?: RosterFilter;
  sort?: RosterSort;
  cursor?: RosterCursor | null;
  limit?: number;
  signal?: AbortSignal;
}

export interface RosterPage {
  items: RosterMember[];
  next_cursor: RosterCursor | null;
  has_more: boolean;
  filtered_total: number;
}

export interface RosterMember {
  user_id: string;
  management_club_id: string | null;
  home_club_id: string | null;
  home_club_name: string | null;
  /** profiles.player_number. Guaranteed present by the 20260823_01 migration. */
  player_number: string | null;
  /** The Club Arena name. profiles.alias, with sane fallbacks. */
  alias: string;
  /** The account username. Lowercased by a database trigger; shown as-is. */
  username: string;
  display_name: string;
  avatar_url: string | null;
  role: ClubRole;
  role_rank: number;
  is_online: boolean;
  /** Specifically "sitting at a live table", as opposed to merely connected. */
  is_seated: boolean;
  chip_balance: number | null;
  player_wallet: number | null;
  agent_wallet: number | null;
  promo_wallet: number | null;
  /** Total rake this member has generated. */
  total_fees: number | null;
  downline_fees: number | null;
  /**
   * The money figures above as the exact decimal text Postgres holds
   * (ca_club_members_page's `<key>_text` twins), for display. Absent from
   * older servers and redacted wherever the number is redacted.
   */
  chip_balance_text?: string;
  player_wallet_text?: string;
  agent_wallet_text?: string;
  promo_wallet_text?: string;
  total_fees_text?: string;
  downline_fees_text?: string;
  total_hands: number | null;
  downline_direct: number | null;
  downline_total: number | null;
  upline_user_id: string | null;
  upline_name: string | null;
  joined_at: string | null;
  last_login: string | null;
  nickname: string | null;
  remark: string | null;
  /** Effective own-play rakeback, as a fraction; absent on older servers. */
  effective_rakeback_rate?: number | null;
  can_view_financials: boolean;
  can_view_notes: boolean;
  in_viewer_downline: boolean;
}

/**
 * Exported so the page's sessionStorage cache can be run through the SAME
 * defaulting the network path gets. A blob written by an earlier build (before
 * a field existed) used to be cast straight to RosterMember and rendered, and
 * the first `.toLocaleString()` on the missing field white-screened the tab on
 * every load until the user closed it.
 */
export function mapRosterRow(row: Record<string, unknown>): RosterMember {
  return {
    user_id: String(row.user_id ?? ''),
    management_club_id: (row.management_club_id as string) ?? (row.home_club_id as string) ?? null,
    home_club_id: (row.home_club_id as string) ?? null,
    home_club_name: (row.home_club_name as string) ?? null,
    player_number: (row.player_number as string) ?? null,
    alias: (row.alias as string) || 'Unknown',
    username: (row.username as string) || '',
    display_name: (row.display_name as string) || '',
    avatar_url: (row.avatar_url as string) || null,
    role: normaliseRole(row.role),
    role_rank: num(row.role_rank),
    is_online: row.is_online === true,
    is_seated: row.is_seated === true,
    chip_balance: nullableNum(row.chip_balance),
    player_wallet: nullableNum(row.player_wallet),
    agent_wallet: nullableNum(row.agent_wallet),
    promo_wallet: nullableNum(row.promo_wallet),
    total_fees: nullableNum(row.total_fees),
    downline_fees: nullableNum(row.downline_fees),
    ...exactTwins(row, ROSTER_MONEY_KEYS),
    total_hands: nullableNum(row.total_hands),
    downline_direct: nullableNum(row.downline_direct),
    downline_total: nullableNum(row.downline_total),
    upline_user_id: (row.upline_user_id as string) ?? null,
    upline_name: (row.upline_name as string) ?? null,
    joined_at: (row.joined_at as string) ?? null,
    last_login: (row.last_login as string) ?? null,
    nickname: (row.nickname as string) ?? null,
    remark: (row.remark as string) ?? null,
    effective_rakeback_rate:
      row.can_view_financials === true &&
      isMetric(row.effective_rakeback_rate) &&
      Number(row.effective_rakeback_rate) >= 0 &&
      Number(row.effective_rakeback_rate) <= 1
        ? Number(row.effective_rakeback_rate)
        : null,
    can_view_financials: row.can_view_financials === true,
    can_view_notes: row.can_view_notes === true,
    in_viewer_downline: row.in_viewer_downline === true,
  };
}

export interface MemberRange {
  /** Chicago calendar date, yyyy-mm-dd, inclusive at both ends. Both null means all recorded activity. */
  from: string | null;
  to: string | null;
}

export const RANGE_OVERALL: MemberRange = { from: null, to: null };

// Compatibility exports for existing roster consumers. Reporting screens share
// the same cached Chicago calendar used by Club Data and Union Data.
export {
  chicagoDay as isoDate,
  lastDaysRange,
  nextChicagoDay as nextMemberDay,
} from '../lib/clubDataDay';

/** One level of a player's upline, closest agent first (depth 1). */
export interface MemberUplineLevel {
  depth: number;
  user_id: string;
  name: string;
  player_number: string | null;
  role: ClubRole | null;
  /** false only for the club owner shown because the player has no agent. */
  assigned?: boolean;
}

export interface MemberDetail {
  identity: {
    user_id: string | null;
    player_number: string | null;
    alias: string | null;
    username: string | null;
    display_name: string | null;
    avatar_url: string | null;
    role: ClubRole;
    role_rank: number;
    nickname: string | null;
    remark: string | null;
    last_login: string | null;
    joined_at: string | null;
    home_club_id: string | null;
    home_club_name: string | null;
    upline_user_id: string | null;
    upline_name: string | null;
    upline_player_number: string | null;
  };
  presence: { is_online: boolean; is_seated: boolean };
  wallets:
    | ({
        chip_balance: number;
        player_wallet: number;
        agent_wallet: number;
        promo_wallet: number;
      } & ExactTwins<(typeof DETAIL_WALLET_KEYS)[number]>)
    | null;
  downline: { downline_direct: number; downline_total: number } | null;
  stats:
    | ({
        hands: number;
        mtt_hands: number;
        total_fee: number;
        mtt_fee: number;
        claimed_back: number;
        sent_out: number;
        total_winnings: number | null;
        mtt_winnings: number;
      } & ExactTwins<(typeof DETAIL_STATS_KEYS)[number]>)
    | null;
  activity_breakdown?: {
    downline: NonNullable<MemberDetail['stats']>;
    combined: NonNullable<MemberDetail['stats']>;
  };
  range: { from: string | null; to: string | null; is_overall: boolean };
  capabilities: {
    access: 'none' | 'identity' | 'downline' | 'staff' | 'service';
    can_view_financials: boolean;
    can_view_notes: boolean;
    can_edit_notes: boolean;
    can_manage_role: boolean;
  };
}

export interface MemberStatistics {
  authorized: boolean;
  /** Why not, when not: a member asking about a non-member vs. a role that may not look. */
  reason: 'not_member' | 'restricted' | null;
  variant: string;
  variants: string[];
  hands: number;
  hands_won: number;
  win_rate: number;
  vpip: number;
  pfr: number;
  /** 3-bets per hand dealt. The facts table has no 3-bet-opportunity flag. */
  three_bet: number;
  three_bets: number;
  /** Folds per open that was 3-bet: the two flags measure exactly this. */
  fold_to_three_bet: number;
  faced_three_bets: number;
  cbet: number;
  cbet_opportunities: number;
  net: number | null;
  fees: number;
  from: string | null;
  to: string | null;
  is_overall: boolean;
}

export interface DownlineMember {
  user_id: string;
  player_number: string | null;
  alias: string;
  username: string;
  role: ClubRole;
  role_rank: number;
  depth: number;
  chip_balance: number;
  total_fees: number;
  /** Exact decimal text of chip_balance and total_fees, for display. */
  chip_balance_text?: string;
  total_fees_text?: string;
  is_online: boolean;
}

/** Calendar periods use Chicago midnight; the current week starts Monday. */
export type WinLossPeriod = 'today' | 'week' | 'month' | 'overall';

/** One window of a member's results, in club chips. Positive is a win. */
export interface WinLossFigure {
  /** Signed cash hand results, after rake. */
  cash: number | null;
  /** Tournament money: prizes, bounties and refunds minus buy-ins, rebuys and add-ons. */
  mtt: number;
  /** cash + mtt. */
  net: number | null;
  /** Fees for this exact selected period, never lifetime roster totals. */
  fees?: number;
  downline_fees?: number;
  /**
   * The same figures as the exact decimal text Postgres returned (`::text`),
   * for display. A numeric(20,2) or unconstrained value can carry more digits
   * than a JavaScript number; the number fields stay for sign and sorting.
   */
  net_text?: string | null;
  fees_text?: string;
  downline_fees_text?: string;
  /** ca_club_member_win_loss's exact twins of cash and mtt. */
  cash_text?: string;
  mtt_text?: string;
}

/** Read the period summary's money columns as decimal text as well as numbers. */
export const PERIOD_SUMMARY_SELECT =
  '*,net_text:net::text,fees_text:fees::text,downline_fees_text:downline_fees::text';

/** Exact decimal text from a `::text` column, or undefined when absent or malformed. */
function decimalText(value: unknown): string | undefined {
  return typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())
    ? value.trim()
    : undefined;
}

/** The `<key>_text` twins a figure may carry: exact decimal text for display. */
export type ExactTwins<K extends string> = Partial<Record<`${K}_text`, string>>;

const ROSTER_MONEY_KEYS = [
  'chip_balance',
  'player_wallet',
  'agent_wallet',
  'promo_wallet',
  'total_fees',
  'downline_fees',
] as const;
const DETAIL_WALLET_KEYS = [
  'chip_balance',
  'player_wallet',
  'agent_wallet',
  'promo_wallet',
] as const;
const DETAIL_STATS_KEYS = [
  'total_fee',
  'mtt_fee',
  'total_winnings',
  'mtt_winnings',
  'claimed_back',
  'sent_out',
] as const;

const DOWNLINE_MONEY_KEYS = ['chip_balance', 'total_fees'] as const;

/** `*` plus each money column again as `<key>_text` (`::text`), for a set-returning RPC. */
export function textTwinSelect(keys: readonly string[]): string {
  return ['*', ...keys.map((key) => `${key}_text:${key}::text`)].join(',');
}

/**
 * Copy each well-formed `<key>_text` twin the server sent (Dan 2026-11-13: real
 * figures print whole). A twin only travels with a present number of the same
 * value, so a missing, malformed or redacted twin is simply left out and the
 * display falls back to the number.
 */
function exactTwins<K extends string>(source: unknown, keys: readonly K[]): ExactTwins<K> {
  const row = (source && typeof source === 'object' ? source : {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const key of keys) {
    if (typeof row[key] !== 'number') continue;
    const text = decimalText(row[`${key}_text`]);
    if (text !== undefined) out[`${key}_text`] = text;
  }
  return out as ExactTwins<K>;
}

export interface MemberWinLoss {
  as_of: string | null;
  today: WinLossFigure;
  week: WinLossFigure;
  month: WinLossFigure;
  overall: WinLossFigure;
}

/**
 * Win / loss reads own a deadline like every other roster read. Without one a
 * stalled request left the Players list on "..." and the record card on
 * "Loading Win And Loss..." for as long as the socket stayed open. Transient
 * failures retry with the shared jittered backoff; access and validation
 * errors return at once.
 */
const WIN_LOSS_READ = { timeoutMs: 15_000, attempts: 2 } as const;

/** Keep the transport's code and status so the retry policy can classify it. */
function winLossError(error: { message?: string; code?: string; status?: number }): Error {
  return Object.assign(new Error(error.message || 'Could not load win and loss.'), {
    code: error.code,
    status: error.status,
  });
}

function winLossFigure(value: unknown): WinLossFigure {
  const row = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    cash: row.cash === null ? null : num(row.cash),
    mtt: num(row.mtt),
    net: row.net === null ? null : num(row.net),
    ...exactTwins(row, ['cash', 'mtt', 'net'] as const),
  };
}

export const ClubRosterService = {
  async getSummary(clubId: string, signal?: AbortSignal): Promise<RosterSummary | null> {
    const { runRosterReadWithRetry } = await import('../utils/rosterReadReliability');
    return runRosterReadWithRetry(
      async (attemptSignal) => {
        let request = supabase.rpc('ca_club_members_summary', { p_club_id: clubId });
        if (typeof (request as any).abortSignal === 'function') {
          request = (request as any).abortSignal(attemptSignal);
        }
        const { data, error } = await request;
        if (error) throw error;
        if (data === null) return null;
        const d = data as Record<string, any>;
        if (
          !d ||
          typeof d !== 'object' ||
          typeof d.viewer_role !== 'string' ||
          !d.capabilities ||
          !d.counts ||
          !['can_view_financials', 'can_export', 'can_manage_members', 'can_view_notes'].every(
            (key) => typeof d.capabilities[key] === 'boolean'
          ) ||
          !['total', 'online', 'seated', 'agents', 'admins'].every((key) =>
            isRosterCount(d.counts[key])
          )
        )
          throw new Error('The Roster Summary Response Was Incomplete');
        return {
          viewer_role: normaliseRole(d.viewer_role),
          capabilities: {
            can_view_financials: d.capabilities?.can_view_financials === true,
            can_export: d.capabilities?.can_export === true,
            can_manage_members: d.capabilities?.can_manage_members === true,
            can_view_notes: d.capabilities?.can_view_notes === true,
          },
          counts: {
            total: num(d.counts?.total),
            online: num(d.counts?.online),
            seated: num(d.counts?.seated),
            agents: num(d.counts?.agents),
            admins: num(d.counts?.admins),
          },
          data_version: d.data_version ?? null,
          page_size: Math.max(20, Math.min(num(d.page_size) || 80, 200)),
        };
      },
      { signal, timeoutMs: 8_000 }
    );
  },

  /** Data opens individual records; upline and club matches must not crowd them out. */
  async getDataPlayerMatches(
    clubId: string,
    query: Pick<RosterQuery, 'search' | 'signal'> = {}
  ): Promise<{ items: RosterMember[] }> {
    const data = await readMemberRpc(
      'ca_club_data_player_search',
      {
        p_club_id: clubId,
        p_search: normalizeRosterSearch(query.search),
        p_limit: 20,
      },
      query.signal
    );
    if (
      !data ||
      typeof data !== 'object' ||
      !('items' in data) ||
      !Array.isArray(data.items) ||
      data.items.length > 20 ||
      !data.items.every(
        (row: unknown) =>
          !!row &&
          typeof row === 'object' &&
          'user_id' in row &&
          typeof row.user_id === 'string' &&
          row.user_id.length > 0 &&
          'can_view_financials' in row &&
          row.can_view_financials === true
      )
    ) {
      throw new Error('The Player Search Response Was Incomplete');
    }
    return { items: data.items.map((row: Record<string, unknown>) => mapRosterRow(row)) };
  },

  async getRosterPage(clubId: string, query: RosterQuery = {}): Promise<RosterPage> {
    const { computeRosterRetryDelay, isServerTerminatedRosterTimeout, runRosterReadWithRetry } =
      await import('../utils/rosterReadReliability');
    return runRosterReadWithRetry(
      async (attemptSignal) => {
        const executeRpc = async () => {
          let request = supabase.rpc('ca_club_members_page', {
            p_club_id: clubId,
            p_search: normalizeRosterSearch(query.search),
            p_filter: query.filter ?? 'all',
            p_sort: query.sort ?? 'newest',
            p_cursor: query.cursor ?? null,
            p_limit: query.limit ?? 80,
          });
          if (typeof (request as any).abortSignal === 'function') {
            request = (request as any).abortSignal(attemptSignal);
          }
          return await request;
        };
        let { data, error } = await executeRpc();
        for (
          let retry = 0;
          retry < 2 && error && !attemptSignal.aborted && isServerTerminatedRosterTimeout(error);
          retry += 1
        ) {
          // SQLSTATE 57014/55P03 means Postgres itself already canceled the
          // statement at its role statement_timeout (8s), so no abandoned query
          // remains running on the server. Retry up to twice within the 40s window.
          const delayMs = computeRosterRetryDelay(retry, 500, 1_500);
          await new Promise<void>((resolve, reject) => {
            if (attemptSignal.aborted) {
              reject(new DOMException('The roster request was superseded.', 'AbortError'));
              return;
            }
            const timer = setTimeout(() => {
              attemptSignal.removeEventListener('abort', onAbort);
              resolve();
            }, delayMs);
            const onAbort = () => {
              clearTimeout(timer);
              attemptSignal.removeEventListener('abort', onAbort);
              reject(new DOMException('The roster request was superseded.', 'AbortError'));
            };
            attemptSignal.addEventListener('abort', onAbort, { once: true });
          });
          ({ data, error } = await executeRpc());
        }
        if (error) throw error;
        const d = data as Record<string, any>;
        if (
          !d ||
          typeof d !== 'object' ||
          !Array.isArray(d.items) ||
          typeof d.has_more !== 'boolean' ||
          !isRosterCount(d.filtered_total) ||
          Number(d.filtered_total) < d.items.length ||
          !d.items.every(
            (row: unknown) =>
              row !== null &&
              typeof row === 'object' &&
              'user_id' in row &&
              typeof row.user_id === 'string' &&
              row.user_id.length > 0
          ) ||
          (d.has_more &&
            (!d.next_cursor || typeof d.next_cursor !== 'object' || Array.isArray(d.next_cursor)))
        )
          throw new Error('The Roster Page Response Was Incomplete');
        return {
          items: Array.isArray(d.items)
            ? d.items.map((row: Record<string, unknown>) => mapRosterRow(row))
            : [],
          next_cursor: d.next_cursor && typeof d.next_cursor === 'object' ? d.next_cursor : null,
          has_more: d.has_more === true,
          filtered_total: num(d.filtered_total),
        };
      },
      // Give one request the complete release budget. Aborting fetch does not
      // guarantee that Postgres stops the already-started query: two 20s
      // attempts repeatedly left the first query running, started a competing
      // copy, and then abandoned that copy too. A single patient attempt lets
      // transient pool pressure clear without multiplying database work and
      // still leaves the page time to expose its explicit retry control.
      { attempts: 1, signal: query.signal, timeoutMs: 40_000 }
    );
  },

  /**
   * The whole Players tab in one call. `clubId` must already be a UUID --
   * callers resolve a slug with utils/clubIdResolver first, because this
   * service has no opinion about routing.
   */
  async getRoster(clubId: string, signal?: AbortSignal): Promise<RosterMember[]> {
    const data = await readMemberRpc(
      'ca_club_members_overview',
      { p_club_id: clubId },
      signal,
      textTwinSelect(ROSTER_MONEY_KEYS)
    );
    if (!Array.isArray(data)) throw new Error('The Roster Response Was Incomplete');
    return data.map((row: Record<string, unknown>) => mapRosterRow(row));
  },

  /**
   * Win / loss for one member: Today, This Week, This Month and Overall
   * (ca_club_member_win_loss). Null when the viewer may not see this member's
   * financials - the same rule that hides the record's wallets.
   */
  /**
   * Every agent above the player, closest first (Dan 2026-10-21). NULL from
   * SQL means the viewer may not see the record's financial view.
   */
  async getMemberUplineChain(
    clubId: string,
    userId: string,
    signal?: AbortSignal
  ): Promise<MemberUplineLevel[] | null> {
    const data = await readMemberRpc(
      'ca_club_member_upline_chain',
      { p_club_id: clubId, p_user_id: userId },
      signal
    );
    if (data === null || data === undefined) return null;
    if (!Array.isArray(data)) throw new Error('The Upline Response Was Incomplete');
    return data
      .filter(
        (row): row is Record<string, unknown> =>
          !!row && typeof row === 'object' && typeof (row as any).user_id === 'string'
      )
      .map((row) => ({
        depth: num(row.depth),
        user_id: row.user_id as string,
        name: typeof row.name === 'string' && row.name.trim() !== '' ? row.name : 'Unnamed Agent',
        player_number:
          row.player_number === null || row.player_number === undefined
            ? null
            : String(row.player_number),
        role: row.role ? normaliseRole(row.role) : null,
        // The owner fallback is display-only, not club_members.agent_id.
        assigned: typeof row.assigned === 'boolean' ? row.assigned : undefined,
      }))
      .sort((a, b) => a.depth - b.depth);
  },

  async getMemberWinLoss(
    clubId: string,
    userId: string,
    signal?: AbortSignal
  ): Promise<MemberWinLoss | null> {
    const { runRosterReadWithRetry } = await import('../utils/rosterReadReliability');
    const data = await runRosterReadWithRetry(
      async (attemptSignal) => {
        let request = supabase
          .rpc('ca_club_member_win_loss', {
            p_club_id: clubId,
            p_user_id: userId,
          })
          .setHeader('x-client-info', 'club-arena-member-results/2');
        if (typeof (request as any).abortSignal === 'function') {
          request = (request as any).abortSignal(attemptSignal);
        }
        const { data: rows, error } = await request;
        if (error) throw winLossError(error);
        return rows as unknown;
      },
      { ...WIN_LOSS_READ, signal }
    );
    if (!data || typeof data !== 'object') return null;
    const row = data as Record<string, unknown>;
    return {
      as_of: (row.as_of as string) ?? null,
      today: winLossFigure(row.today),
      week: winLossFigure(row.week),
      month: winLossFigure(row.month),
      overall: winLossFigure(row.overall),
    };
  },

  /**
   * Net win / loss for up to 100 members over one window
   * (ca_club_members_win_loss). Members the viewer may not see are simply
   * absent from the map.
   */
  async getMembersWinLoss(
    clubId: string,
    userIds: string[],
    period: WinLossPeriod,
    signal?: AbortSignal
  ): Promise<Map<string, WinLossFigure>> {
    const out = new Map<string, WinLossFigure>();
    const ids = [...new Set(userIds.filter(Boolean))];
    const { runRosterReadWithRetry } = await import('../utils/rosterReadReliability');
    for (let start = 0; start < ids.length; start += 100) {
      const batch = ids.slice(start, start + 100);
      const data = await runRosterReadWithRetry(
        async (attemptSignal) => {
          let request = supabase
            .rpc('ca_club_members_period_summary', {
              p_club_id: clubId,
              p_user_ids: batch,
              p_period: period,
            })
            .select(PERIOD_SUMMARY_SELECT)
            .setHeader('x-client-info', 'club-arena-member-results/2');
          if (typeof (request as any).abortSignal === 'function') {
            request = (request as any).abortSignal(attemptSignal);
          }
          const { data: rows, error } = await request;
          if (error) throw winLossError(error);
          return rows as unknown;
        },
        { ...WIN_LOSS_READ, signal }
      );
      if (!Array.isArray(data)) {
        throw new Error('The Period Summary Response Was Incomplete');
      }
      for (const row of data as Array<Record<string, unknown>>) {
        if (typeof row.user_id === 'string') {
          const validFee = (value: unknown) =>
            (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) &&
            Number.isFinite(Number(value));
          if (!validFee(row.fees) || !validFee(row.downline_fees))
            throw new Error('The Period Fee Response Was Incomplete');
          const netText = row.net === null ? null : decimalText(row.net_text);
          const feesText = decimalText(row.fees_text);
          const downlineText = decimalText(row.downline_fees_text);
          out.set(row.user_id, {
            ...winLossFigure(row),
            fees: num(row.fees),
            downline_fees: num(row.downline_fees),
            ...(netText !== undefined ? { net_text: netText } : {}),
            ...(feesText !== undefined ? { fees_text: feesText } : {}),
            ...(downlineText !== undefined ? { downline_fees_text: downlineText } : {}),
          });
        }
      }
    }
    return out;
  },

  async getMemberDetail(
    clubId: string,
    userId: string,
    range: MemberRange = RANGE_OVERALL,
    signal?: AbortSignal
  ): Promise<MemberDetail> {
    const data = await readMemberRpc(
      'ca_club_member_detail',
      {
        p_club_id: clubId,
        p_user_id: userId,
        p_from: range.from,
        p_to: range.to,
      },
      signal
    );
    if (data === null) throw new MemberAccessDeniedError();
    if (!data || typeof data !== 'object' || !('identity' in data)) {
      throw new Error('The Member Response Was Incomplete');
    }
    const d = (data ?? {}) as Record<string, any>;
    // Removed/deleted members have an intentionally minimal SQL sentinel.
    // It is an unavailable record, not a malformed financial envelope.
    if (d.identity && typeof d.identity === 'object' && d.identity.user_id === null)
      throw new MemberAccessDeniedError();
    // SQL deliberately redacts the three sensitive objects to null for an
    // identity-only viewer. A populated object must carry every owning SQL metric.
    const sensitive = d.capabilities?.can_view_financials === true;
    if (
      (d.identity !== null &&
        (!d.identity ||
          typeof d.identity !== 'object' ||
          Array.isArray(d.identity) ||
          typeof d.identity.user_id !== 'string' ||
          d.identity.user_id.length === 0)) ||
      (d.stats !== null && !['hands', 'mtt_hands'].every((key) => isRosterCount(d.stats?.[key]))) ||
      (d.downline !== null &&
        !['downline_direct', 'downline_total'].every((key) => isRosterCount(d.downline?.[key]))) ||
      !d.capabilities ||
      !['none', 'identity', 'downline', 'staff', 'service'].includes(d.capabilities.access) ||
      !['can_view_financials', 'can_view_notes', 'can_edit_notes', 'can_manage_role'].every(
        (key) => typeof d.capabilities[key] === 'boolean'
      ) ||
      !d.presence ||
      typeof d.presence.is_online !== 'boolean' ||
      typeof d.presence.is_seated !== 'boolean' ||
      !d.range ||
      !('from' in d.range) ||
      !('to' in d.range) ||
      typeof d.range.is_overall !== 'boolean' ||
      !['wallets', 'downline', 'stats'].every((key) => key in d) ||
      ![
        ['wallets', ['chip_balance', 'player_wallet', 'agent_wallet', 'promo_wallet']],
        ['downline', ['downline_direct', 'downline_total']],
        [
          'stats',
          [
            'hands',
            'mtt_hands',
            'total_fee',
            'mtt_fee',
            'claimed_back',
            'sent_out',
            'total_winnings',
            'mtt_winnings',
          ],
        ],
      ].every(([key, fields]) =>
        d[key as string] === null
          ? !sensitive
          : hasMetrics(
              d[key as string],
              fields as string[],
              key === 'stats' ? ['total_winnings'] : []
            )
      )
    )
      throw new Error('The Member Response Was Incomplete');
    const breakdown = d.activity_breakdown;
    if (
      breakdown !== undefined &&
      (!sensitive ||
        !['downline', 'combined'].every(
          (group) =>
            hasMetrics(
              breakdown?.[group],
              ['hands', 'mtt_hands', ...DETAIL_STATS_KEYS],
              ['total_winnings']
            ) && ['hands', 'mtt_hands'].every((key) => isRosterCount(breakdown?.[group]?.[key]))
        ))
    )
      throw new Error('The Agent Activity Breakdown Was Incomplete');
    const activityStats = (source: Record<string, any>): NonNullable<MemberDetail['stats']> => ({
      hands: num(source.hands),
      mtt_hands: num(source.mtt_hands),
      total_fee: num(source.total_fee),
      mtt_fee: num(source.mtt_fee),
      claimed_back: num(source.claimed_back),
      sent_out: num(source.sent_out),
      total_winnings: source.total_winnings === null ? null : num(source.total_winnings),
      mtt_winnings: num(source.mtt_winnings),
      ...exactTwins(source, DETAIL_STATS_KEYS),
    });
    return {
      identity: {
        user_id: d.identity?.user_id ?? null,
        player_number: d.identity?.player_number ?? null,
        alias: d.identity?.alias ?? null,
        username: d.identity?.username ?? null,
        display_name: d.identity?.display_name ?? null,
        avatar_url: d.identity?.avatar_url ?? null,
        role: normaliseRole(d.identity?.role),
        role_rank: num(d.identity?.role_rank),
        nickname: d.identity?.nickname ?? null,
        remark: d.identity?.remark ?? null,
        last_login: d.identity?.last_login ?? null,
        joined_at: d.identity?.joined_at ?? null,
        home_club_id: d.identity?.home_club_id ?? null,
        home_club_name: d.identity?.home_club_name ?? null,
        upline_user_id: d.identity?.upline_user_id ?? null,
        upline_name: d.identity?.upline_name ?? null,
        upline_player_number: d.identity?.upline_player_number ?? null,
      },
      presence: {
        is_online: d.presence?.is_online === true,
        is_seated: d.presence?.is_seated === true,
      },
      wallets: d.wallets
        ? {
            chip_balance: num(d.wallets?.chip_balance),
            player_wallet: num(d.wallets?.player_wallet),
            agent_wallet: num(d.wallets?.agent_wallet),
            promo_wallet: num(d.wallets?.promo_wallet),
            ...exactTwins(d.wallets, DETAIL_WALLET_KEYS),
          }
        : null,
      downline: d.downline
        ? {
            downline_direct: num(d.downline?.downline_direct),
            downline_total: num(d.downline?.downline_total),
          }
        : null,
      stats: d.stats
        ? {
            hands: num(d.stats?.hands),
            mtt_hands: num(d.stats?.mtt_hands),
            total_fee: num(d.stats?.total_fee),
            mtt_fee: num(d.stats?.mtt_fee),
            claimed_back: num(d.stats?.claimed_back),
            sent_out: num(d.stats?.sent_out),
            total_winnings: d.stats?.total_winnings === null ? null : num(d.stats?.total_winnings),
            mtt_winnings: num(d.stats?.mtt_winnings),
            ...exactTwins(d.stats, DETAIL_STATS_KEYS),
          }
        : null,
      ...(breakdown
        ? {
            activity_breakdown: {
              downline: activityStats(breakdown.downline),
              combined: activityStats(breakdown.combined),
            },
          }
        : {}),
      range: {
        from: d.range?.from ?? null,
        to: d.range?.to ?? null,
        is_overall: d.range?.is_overall !== false,
      },
      capabilities: {
        access: d.capabilities?.access ?? 'none',
        can_view_financials: d.capabilities?.can_view_financials === true,
        can_view_notes: d.capabilities?.can_view_notes === true,
        can_edit_notes: d.capabilities?.can_edit_notes === true,
        can_manage_role: d.capabilities?.can_manage_role === true,
      },
    };
  },

  async getMemberStatistics(
    clubId: string,
    userId: string,
    variant: string | null = null,
    range: MemberRange = RANGE_OVERALL,
    signal?: AbortSignal
  ): Promise<MemberStatistics> {
    const data = await readMemberRpc(
      'ca_club_member_statistics',
      {
        p_club_id: clubId,
        p_user_id: userId,
        p_variant: variant,
        p_from: range.from,
        p_to: range.to,
      },
      signal
    );
    if (
      !data ||
      typeof data !== 'object' ||
      !('authorized' in data) ||
      typeof data.authorized !== 'boolean'
    ) {
      throw new Error('The Statistics Response Was Incomplete');
    }
    const d = (data ?? {}) as Record<string, any>;
    if (
      d.authorized === true &&
      (!['hands', 'hands_won', 'three_bets', 'faced_three_bets', 'cbet_opportunities'].every(
        (key) => isRosterCount(d[key])
      ) ||
        !hasMetrics(
          d,
          [
            'hands',
            'hands_won',
            'win_rate',
            'vpip',
            'pfr',
            'three_bet',
            'three_bets',
            'fold_to_three_bet',
            'faced_three_bets',
            'cbet',
            'cbet_opportunities',
            'net',
            'fees',
          ],
          ['net']
        ) ||
        typeof d.variant !== 'string' ||
        !Array.isArray(d.variants) ||
        !d.variants.every((value: unknown) => typeof value === 'string') ||
        !('from' in d) ||
        !('to' in d) ||
        typeof d.is_overall !== 'boolean')
    )
      throw new Error('The Statistics Response Was Incomplete');
    return {
      authorized: d.authorized === true,
      reason: d.reason === 'not_member' || d.reason === 'restricted' ? d.reason : null,
      variant: d.variant ?? 'all',
      variants: Array.isArray(d.variants) ? d.variants.filter(Boolean) : [],
      hands: num(d.hands),
      hands_won: num(d.hands_won),
      win_rate: num(d.win_rate),
      vpip: num(d.vpip),
      pfr: num(d.pfr),
      three_bet: num(d.three_bet),
      three_bets: num(d.three_bets),
      fold_to_three_bet: num(d.fold_to_three_bet),
      faced_three_bets: num(d.faced_three_bets),
      cbet: num(d.cbet),
      cbet_opportunities: num(d.cbet_opportunities),
      net: d.net === null ? null : num(d.net),
      fees: num(d.fees),
      from: d.from ?? null,
      to: d.to ?? null,
      is_overall: d.is_overall !== false,
    };
  },

  async getDownline(
    clubId: string,
    userId: string,
    signal?: AbortSignal,
    range: MemberRange = RANGE_OVERALL
  ): Promise<DownlineMember[]> {
    const data = await readMemberRpc(
      'ca_club_member_downline_in_range',
      {
        p_club_id: clubId,
        p_user_id: userId,
        p_from: range.from,
        p_to: range.to,
      },
      signal,
      textTwinSelect(DOWNLINE_MONEY_KEYS)
    );
    if (!Array.isArray(data)) throw new Error('The Downline Response Was Incomplete');
    return data.map((row: Record<string, unknown>) => ({
      user_id: String(row.user_id ?? ''),
      player_number: (row.player_number as string) ?? null,
      alias: (row.alias as string) || 'Unknown',
      username: (row.username as string) || '',
      role: normaliseRole(row.role),
      role_rank: num(row.role_rank),
      depth: num(row.depth),
      chip_balance: num(row.chip_balance),
      total_fees: num(row.total_fees),
      ...exactTwins(row, DOWNLINE_MONEY_KEYS),
      is_online: row.is_online === true,
    }));
  },

  async getGrantableRoles(
    clubId: string,
    userId: string,
    signal?: AbortSignal
  ): Promise<ClubRole[]> {
    const data = await readMemberRpc(
      'ca_club_grantable_roles',
      {
        p_club_id: clubId,
        p_target_user_id: userId,
      },
      signal
    );
    if (!data || typeof data !== 'object' || !('roles' in data) || !Array.isArray(data.roles)) {
      throw new Error('The Role Options Response Was Incomplete');
    }
    return data.roles.map(normaliseRole);
  },

  async exportRoster(
    clubId: string,
    query: Pick<RosterQuery, 'search' | 'filter' | 'sort'>,
    userIds: string[] | null = null,
    signal?: AbortSignal
  ): Promise<{ rows: Record<string, unknown>[]; row_count: number; audit_id: string }> {
    const { runWithRequestDeadline } = await import('../utils/requestDeadline');
    const data = await runWithRequestDeadline(
      async (signal) => {
        const { data, error } = await supabase
          .rpc('ca_club_members_export', {
            p_club_id: clubId,
            p_search: normalizeRosterSearch(query.search),
            p_filter: query.filter ?? 'all',
            p_sort: query.sort ?? 'newest',
            p_user_ids: userIds,
          })
          .abortSignal(signal);
        if (error) throw error;
        return data;
      },
      { timeoutMs: 40_000, signal }
    );
    const d = (data ?? {}) as Record<string, any>;
    if (d.success !== true) throw new Error(d.error || 'Roster export failed');
    if (
      !Array.isArray(d.rows) ||
      !d.rows.every(
        (row: unknown) =>
          row !== null &&
          typeof row === 'object' &&
          !Array.isArray(row) &&
          'user_id' in row &&
          typeof row.user_id === 'string' &&
          row.user_id.trim().length > 0
      ) ||
      typeof d.audit_id !== 'string' ||
      d.audit_id.trim().length === 0 ||
      !isRosterCount(d.row_count) ||
      Number(d.row_count) !== d.rows.length
    )
      throw new Error('The Roster Export Response Was Incomplete');
    return {
      rows: Array.isArray(d.rows) ? d.rows : [],
      row_count: num(d.row_count),
      audit_id: String(d.audit_id ?? ''),
    };
  },

  async updateMemberNotes(
    clubId: string,
    userId: string,
    nickname: string,
    remark: string,
    requestId: string
  ): Promise<{ nickname: string | null; remark: string | null; replayed: boolean }> {
    const { runWithRequestDeadline } = await import('../utils/requestDeadline');
    const data = await runWithRequestDeadline(
      async (signal) => {
        const { data, error } = await supabase
          .rpc('ca_club_member_notes_update', {
            p_club_id: clubId,
            p_target_user_id: userId,
            p_nickname: nickname,
            p_remark: remark,
            p_request_id: requestId,
          })
          .abortSignal(signal);
        if (error) throw error;
        return data;
      },
      { timeoutMs: 40_000 }
    );
    const d = (data ?? {}) as Record<string, any>;
    if (d.success !== true) throw new Error(d.error || 'Member note update failed');
    return {
      nickname: d.nickname ?? null,
      remark: d.remark ?? null,
      replayed: d.replayed === true,
    };
  },
};

export default ClubRosterService;
