import ArenaWorkspaceHeader from '../../components/lobby/ArenaWorkspaceHeader';
import { clubDataRequestedRangeError, clubDataOldestDay } from '../../lib/clubDataRange';
import ClubDataSourceDetails, {
  type ClubDataSourceRow,
} from '../../components/club/ClubDataSourceDetails';
import ClubDataReportGuide from '../../components/club/ClubDataReportGuide';
import { useClubDataFilters } from '../../hooks/useClubDataFilters';
import { parseWeeklyPlayerResults, parseWeeklyCollection } from '../../utils/unionStatementBoard';
import { unionEcoRows, unionEcoComponents } from '../../utils/unionEco';
import { usePlayerPreference } from '../../hooks/usePlayerPreference';
import ClubDataReconciliation from '../../components/club/ClubDataReconciliation';
import type { ClubDataReconciliation as Reconciliation } from '../../lib/clubDataReconciliation';
/**
 * CLUB DATA
 * ============================================================================
 * The club owner's real-time view of what their club is generating, and what
 * they owe the union at the end of the week.
 *
 * Data comes from two RPCs, both gated server-side by
 * ca_can_view_whole_club_report (owner / co-owner / admin, or platform admin;
 * since 20261017204111 never an agent of any rank - agents read their own and
 * their downline's figures on the Club Data screen):
 *
 *   ca_club_data_snapshot     summary tiles + one row per game, and the same
 *                             summary for the equal-length window immediately
 *                             before it, so a headline number can be read
 *                             against what it was. Cash figures come from the
 *                             club_table_daily rollup because expanding rake
 *                             attribution live over a fourteen-day window does
 *                             not finish inside the statement timeout;
 *                             tournaments and spins are computed live.
 *   ca_club_player_breakdown  per-player net and rake over the same window.
 *                             The per-game list cannot answer "which of my
 *                             players is winning", which is the question a club
 *                             owner actually asks.
 *   ca_club_union_invoices    the weekly square-up statements the union issues
 *                             every Monday.
 *
 * The client gate below is cosmetic. The RPCs raise 42501 on their own.
 *
 * THE DAY: all Data windows use America/Los_Angeles calendar midnight.
 * Union accounting and standalone net-flow reports retain distinct financial
 * definitions, stated by accounting_basis. The calendar selects inclusive
 * first/last dates; readers and exports use the following midnight as the
 * exclusive upper boundary. Chicago clock labels display those real instants,
 * including the 23-hour and 25-hour Pacific days at daylight-saving changes.
 */

import {
  CLUB_DATA_TIME_ZONE,
  CLUB_DATA_ZONE_LABEL,
  addCalendarDays,
  chicagoBoundaryStamp,
  chicagoClock,
  clubDataDayBasis,
  clubDataDayOn,
  clubDataDayRule,
  clubDataWindow,
  clubDataWindowLabel,
  coverageNotices,
  coverageWindowLabel,
  isCalendarDate,
  isUnionClubAnswer,
  UNION_BASIS_DEFINITIONS,
  type ClubDataCoverage,
  type ClubDataDayBasis,
} from '../../lib/clubDataDay';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { sizedStorageUrl, generateAvatarSvg } from '../../utils/avatarGenerator';
import { useClubGameHost } from '../../hooks/useClubGameHost';
import { useAuthUser } from '../../hooks/useAuthUser';
import { resolveClubUUID, isUUID } from '../../utils/clubIdResolver';
import { isAuthzError } from '../../utils/clubDashboard';
import { reportError } from '../../utils/errorReporter';
import { downloadCsv, csvEscape } from '../../utils/downloadCsv';
import {
  fetchClubDataExport,
  isClubDataExportAbort,
  type ClubDataExportProgress,
} from '../../utils/clubDataExport';
import { retryFetch } from '../../utils/retryFetch';
import { uuid } from '../../utils/uuid';
import {
  clubDataQueryKey,
  readClubDataCache,
  removeClubDataCaches,
  writeClubDataCache,
} from '../../lib/clubDataCache';
import {
  auditClubDataSnapshot,
  formatClubDataAge,
  isVerifiedClubDataSnapshot,
  preserveExpandedClubDataRows,
} from '../../lib/clubDataIntegrity';
import { useMasterBusChannel } from '../../hooks/useMasterBusChannel';
import { useMasterBusSubscriptions } from '../../hooks/useMasterBusSubscription';
import type { BusEventType } from '../../core/MasterBus';
import { useVirtualScroll } from '../../hooks/useVirtualScroll';
import RakeSnapshotPanel from '../../components/club/RakeSnapshotPanel';
import DataHelpTip from '../../components/club/DataHelpTip';
import ClubRakebackVerifiedSoFar from '../../components/club/ClubRakebackVerifiedSoFar';
import type { RakeScope } from '../../services/ClubRakeSnapshotService';
import type { ConsoleInk } from '../../components/console/SpadeConsole';
import { ClubPageSection as SpadeConsole } from '../../components/club/ClubPageSection';
import { titleCase } from '../../utils/titleCase';
import { compactChips } from '../../utils/format';
import ClubHitRunPanel from './ClubHitRunPanel';
import styles from './ClubDataPage.module.css';
import ClubDataRangeCalendar from '../../components/club/ClubDataRangeCalendar';
import { useClubDataDayRollover } from '../../hooks/useClubDataDayRollover';
import {
  CLUB_DATA_PRESETS,
  clubDataRangeDays,
  readClubDataPreset,
  readClubDataRange,
  writeClubDataRange,
} from '../../lib/clubDataRange';
import {
  CLUB_DATA_PACIFIC_INCOMPLETE_COPY,
  isClubDataPacificIncomplete,
  CLUB_GAMES_UNAVAILABLE_COPY,
  CLUB_PLAYERS_UNAVAILABLE_COPY,
  clubDataListState,
  clubDataReadFailure,
} from './clubDataReadOutcome';

type GameFilter = 'ALL' | 'HOLDEM' | 'OMAHA' | 'MIXED' | 'MTT' | 'SNG';
type StakesFilter = 'ALL' | 'MICRO' | 'SMALL' | 'MID' | 'HIGH';
type GameSort = 'recent' | 'fee' | 'winnings' | 'hands';

interface SnapshotRow {
  kind: string;
  id: string;
  name: string;
  variant: string;
  game_class: string;
  stakes_tier: string;
  blinds: string | null;
  rake_percent: number | null;
  started_at: string | null;
  status: string | null;
  creator_id: string | null;
  creator_name: string | null;
  creator_avatar: string | null;
  fee: number;
  fee_exact?: number;
  winnings: number;
  hands: number;
  players: number;
}

interface SnapshotSummary {
  reconciliation?: Reconciliation | null;
  games: number;
  total_winnings: number;
  mtt_winnings: number;
  /** Entries and payouts so far of MTTs that have not finished (20261022120121). */
  running_mtt_entries?: number;
  running_mtt_fee?: number;
  tournament_winnings?: number;
  tournament_fee?: number;
  cash_winnings: number;
  fee: number;
  cash_fee?: number;
  mtt_fee?: number;
  hands: number;
  /** Chips seated players hold now (union basis: shown, not in winnings). */
  on_felt?: number;
}

interface Snapshot {
  range: { start: string; end: string; days: number };
  previous_range: { start: string; end: string; days: number };
  filters: { game: GameFilter; stakes: StakesFilter; search: string | null };
  summary: SnapshotSummary;
  // the same summary for the window immediately before this one, same filters
  previous: SnapshotSummary;
  // pct fields are null when the prior window is zero: there is no baseline to
  // be a percentage of, and "+100%" against nothing would be a lie
  delta: {
    fee_pct: number | null;
    games_pct: number | null;
    winnings_abs: number;
    fee_abs: number;
  };
  rows: SnapshotRow[];
  row_count: number;
  union_id: string | null;
  data_updated_at: string | null;
  generated_at: string;
  accounting_basis?: string;
  day_basis?: string;
  /** fn_ca_club_acct_coverage (union basis only). */
  accounting_coverage?: ClubDataCoverage | null;
  previous_coverage?: ClubDataCoverage | null;
}

interface PlayerRow {
  user_id: string;
  username: string;
  avatar_url: string | null;
  net: number;
  cash_net: number;
  tournament_net: number;
  rake: number;
  hands: number;
}

interface PlayerBreakdown {
  range: { start: string; end: string; days: number };
  // per-player rake comes from the daily rollup, which only finalises complete
  // UTC days, so today is not in it. Surfaced rather than quietly short.
  rake_complete_through: string | null;
  totals: { players: number; net: number; rake: number; hands: number };
  players: PlayerRow[];
  player_count: number;
  generated_at: string;
}

interface PageCursor {
  [key: string]: string | number;
}

interface GamePage {
  contract: 'ca_club_game_page.v2';
  contract_version: 2;
  club_id: string;
  requested_start: string;
  requested_end: string;
  requested_game: GameFilter;
  requested_stakes: StakesFilter;
  requested_search: string | null;
  requested_sort: GameSort;
  requested_cursor: PageCursor | null;
  requested_limit: number;
  sort: GameSort;
  rows: SnapshotRow[];
  next_cursor: PageCursor | null;
  has_more: boolean;
  filtered_count?: number | null;
  generated_at: string;
}

interface PlayerPage {
  contract: 'ca_club_player_page.v2';
  contract_version: 2;
  club_id: string;
  requested_start: string;
  requested_end: string;
  requested_sort: PlayerSort;
  requested_search: string | null;
  requested_cursor: PageCursor | null;
  requested_limit: number;
  sort: PlayerSort;
  rows: PlayerRow[];
  next_cursor: PageCursor | null;
  has_more: boolean;
  filtered_count: number;
  generated_at: string;
}

interface InvoiceRow {
  invoice_id: string;
  status: string;
  /** Derived by the server: unpaid and past due_at. */
  overdue: boolean;
  paid_total: number;
  outstanding: number;
  issued_at: string;
  due_at: string | null;
  amount: number;
  direction: string | null;
  period_start: string | null;
  period_end: string | null;
  breakdown: Record<string, unknown> | null;
  message_sent: boolean;
}

const GAME_FILTERS: Array<{ id: GameFilter; label: string }> = [
  { id: 'ALL', label: 'ALL' },
  { id: 'HOLDEM', label: "Hold'em" },
  { id: 'OMAHA', label: 'Omaha' },
  { id: 'MIXED', label: 'Mixed' },
  { id: 'MTT', label: 'MTT' },
  // 'SNG' is a sit-and-go, which starts when its seats fill; it is not a
  // heads-up game and this chip has said so since it was written. The filter
  // matches ca_club_game_page's own game_class 'SNG'.
  { id: 'SNG', label: 'Sit & Go' },
];

const STAKES_FILTERS: Array<{ id: StakesFilter; label: string }> = [
  { id: 'MICRO', label: 'Micro' },
  { id: 'SMALL', label: 'Small' },
  { id: 'MID', label: 'Mid' },
  { id: 'HIGH', label: 'High' },
];

const GAME_SORTS: Array<{ id: GameSort; label: string }> = [
  { id: 'recent', label: 'Most Recent' },
  { id: 'fee', label: 'Highest Fee' },
  { id: 'winnings', label: 'Highest Net' },
  { id: 'hands', label: 'Most Hands' },
];

type PlayerSort = 'winners' | 'losers' | 'rake' | 'hands';

const PLAYER_SORTS: Array<{ id: PlayerSort; label: string }> = [
  { id: 'winners', label: 'Biggest Winners' },
  { id: 'losers', label: 'Biggest Losers' },
  { id: 'rake', label: 'Most Rake' },
  { id: 'hands', label: 'Most Hands' },
];

const REFRESH_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
const PLAYER_REQUEST_TIMEOUT_MS = 25_000;
const PLAYER_PAGE_SIZE = 100;
const GAME_PAGE_SIZE = 100;
const DATA_ROW_HEIGHT = 92;
const DATA_VIEWPORT_HEIGHT = 736;
const COLD_READ_ATTEMPT_TIMEOUT_MS = 12_000;
/** The quiet window a burst of realtime rows has to settle into one refresh. */
const EVENT_REFRESH_DEBOUNCE_MS = 750;
/*
 * THE EVENT REFRESH IS FLOORED AT THE PAGE'S OWN 60 SECONDS (2026-11-29).
 *
 * Every club_members row (each buy-in and cash-out writes chip_balance; a club
 * runs ~1000 horses) queued a refresh of the whole page - ledger, players and
 * union statement - that the old 5 s ceiling then fired, so a busy club re-read
 * all of it about every five seconds and wiped every cached view each time.
 * The 60 s poll also ran while the tab was hidden. This is a finance page and
 * its stated freshness is REFRESH_MS: background reads now happen at most once
 * per REFRESH_MS from every source together (poll, realtime, bus, tab return),
 * the first signal after a quiet minute waits only the quiet window above, a
 * queued refresh is never pushed back by later rows, nothing reads while the
 * tab is hidden (one read on return if anything was missed), and the 2-minute
 * caches expire on their own instead of on every row.
 */
const COLD_READ_RETRY_DELAY_MS = 350;
const CLUB_DATA_BUS_EVENTS: BusEventType[] = [
  'CLUB_UPDATED',
  'BALANCE_UPDATED',
  'TABLE_UPDATED',
  'TABLE_CLOSED',
  'TABLE_CREATED',
  'TOURNAMENT_UPDATED',
  'MEMBER_ROLE_CHANGED',
];
/* Only feeds that can deliver. `tables` and `tournaments` left the realtime
   publication in 20260919141903: those joins answered SUBSCRIBED, delivered
   nothing, and were counted here as two "live" feeds. Table and tournament
   changes reach this page through the bus events below and the 60 s poll. */
type RealtimeFeed = 'invoices' | 'members';
type RealtimeFeedState = 'connecting' | 'live' | 'degraded';
const INITIAL_REALTIME_FEEDS: Record<RealtimeFeed, RealtimeFeedState> = {
  invoices: 'connecting',
  members: 'connecting',
};
const REALTIME_FEED_COUNT = Object.keys(INITIAL_REALTIME_FEEDS).length;

interface CachedGameLedger {
  snapshot: Snapshot;
  cursor: PageCursor | null;
  hasMore: boolean;
}

interface PrefetchedGamePage {
  key: string;
  rows: SnapshotRow[];
  nextCursor: PageCursor | null;
  hasMore: boolean;
}

interface PrefetchedGameRequest {
  key: string;
  promise: Promise<PrefetchedGamePage | null>;
}

interface CachedPlayerLedger {
  players: PlayerBreakdown;
  cursor: PageCursor | null;
  hasMore: boolean;
}

/** The Rake Snapshot's basis, said beside a union club's invoice-basis figures. */
const AGENT_RAKE_PRODUCTION_NOTE =
  'Invoice Headlines Include All Recorded Fees. Agent Rows Show Gross Cash Rake By Seat Club And Downline In Pacific Midnight Days.';

/** What a money tile shows when there is no figure to show. Never "0.00". */
const NO_VALUE = '-';

type AbortableRequest<T> = PromiseLike<T> & {
  abortSignal?: (signal: AbortSignal) => AbortableRequest<T>;
};

function withTimeout<T>(
  request: AbortableRequest<T>,
  message: string,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error(message));
    }, timeoutMs);
  });
  const abortableRequest =
    typeof request.abortSignal === 'function' ? request.abortSignal(controller.signal) : request;

  return Promise.race([Promise.resolve(abortableRequest), timeout])
    .catch((error: unknown) => {
      if (timedOut) throw new Error(message);
      throw error;
    })
    .finally(() => {
      if (timer) clearTimeout(timer);
    });
}

/**
 * A newly scaled-to-zero database connection can cancel the first reporting
 * statement while a later attempt succeeds. Production contention can outlive
 * two attempts (the health probe and even a one-row club-name read have timed
 * out together), so first paint gets four bounded attempts. These RPCs are
 * read-only and each attempt owns its AbortSignal. Continuation reads may use
 * fewer attempts because already-rendered rows remain usable.
 */
function coldRead<T>(
  request: () => AbortableRequest<T>,
  message: string,
  maxRetries: number,
  isMountedRef: MutableRefObject<boolean>
): Promise<T> {
  // isMountedRef is required, not optional: a ladder that outlives the page
  // keeps sending full-window reporting scans after the operator has left,
  // up to three more per read. Every caller already drops a result once the
  // page is gone (stale() reads cancelledRef), so stopping here loses nothing.
  return retryFetch(() => withTimeout(request(), message, COLD_READ_ATTEMPT_TIMEOUT_MS), {
    maxRetries,
    baseDelayMs: COLD_READ_RETRY_DELAY_MS,
    isMountedRef,
    shouldRetryError: (error) => !isClubDataPacificIncomplete(error),
  });
}

/**
 * A RETRY LADDER BELONGS TO THE QUERY THAT STARTED IT (2026-11-06).
 *
 * coldRead stops retrying when the page unmounts, but a read whose query had
 * already been retired (the operator changed sort, range or filter, or a newer
 * load superseded it) kept retrying anyway: the outgoing Recent prefetch fired
 * its backoff retry after a switch to Highest Fee, adding another reporting
 * scan for a view nobody was looking at. Every caller already drops a stale
 * result, so ending the ladder early loses nothing. This also made the
 * metric-sort continuation test flaky on loaded CI runners, where that orphan
 * retry landed mid-assertion.
 */
function whileCurrent(
  mountedRef: MutableRefObject<boolean>,
  isStale: () => boolean
): MutableRefObject<boolean> {
  return {
    get current() {
      return mountedRef.current && !isStale();
    },
    set current(_value: boolean) {
      // Read-only view: mount state is owned by mountedRef.
    },
  };
}

/**
 * Every timestamp on this page is Chicago time and the range chip is badged
 * Chicago Time. A bare local time with no marker made "updated 19:42" look
 * like it preceded a range ending "today". A malformed value reads "Unknown".
 */
function zonedTime(iso: string): string {
  const clock = chicagoClock(iso);
  return clock ? `${clock} ${CLUB_DATA_ZONE_LABEL}` : 'Unknown';
}

function recentCursor(rows: SnapshotRow[]): PageCursor | null {
  const last = rows[rows.length - 1];
  if (!last?.started_at) return null;
  const epoch = Date.parse(last.started_at) / 1000;
  if (!Number.isFinite(epoch)) return null;
  return { value: epoch, time: epoch, kind: last.kind, id: last.id };
}

/** settlement_invoices.status reached the owner raw: "awaiting_payment". */
function invoiceStatusLabel(status: string): string {
  return String(status)
    .split('_')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** " (30.0%)" when both figures are real, empty string otherwise. A rakeback
 *  share is a RATE, and a rate keeps one decimal (Dan 2026-09-13): rounding
 *  32.5% to 33% misstates the number a club owner is paid on. */
function splitPct(part: unknown, whole: unknown): string {
  const p = Number(part);
  const w = Number(whole);
  if (!Number.isFinite(p) || !Number.isFinite(w) || w === 0) return '';
  return ` (${((p / w) * 100).toFixed(1)}%)`;
}

function toISODate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function money(n: number | null | undefined): string {
  return compactChips(Number(n || 0));
}

function compactInt(n: number | null | undefined): string {
  return Number(n || 0).toLocaleString('en-US');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isExactCent(value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const cents = value * 100;
  return Number.isSafeInteger(Math.round(cents)) && Math.abs(cents - Math.round(cents)) <= 1e-6;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSnapshotExportRow(value: unknown): value is SnapshotRow {
  if (!isRecord(value)) return false;
  return (
    typeof value.kind === 'string' &&
    value.kind.length > 0 &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.name === 'string' &&
    value.name.length > 0 &&
    typeof value.variant === 'string' &&
    value.variant.length > 0 &&
    typeof value.game_class === 'string' &&
    value.game_class.length > 0 &&
    typeof value.stakes_tier === 'string' &&
    value.stakes_tier.length > 0 &&
    isStringOrNull(value.blinds) &&
    (value.rake_percent === null ||
      (typeof value.rake_percent === 'number' && Number.isFinite(value.rake_percent))) &&
    isStringOrNull(value.started_at) &&
    (value.started_at === null || Number.isFinite(Date.parse(value.started_at))) &&
    isStringOrNull(value.status) &&
    isStringOrNull(value.creator_id) &&
    isStringOrNull(value.creator_name) &&
    isStringOrNull(value.creator_avatar) &&
    isExactCent(value.fee) &&
    (value.fee_exact === undefined ||
      (typeof value.fee_exact === 'number' &&
        Number.isFinite(value.fee_exact) &&
        Number.isSafeInteger(Math.trunc(value.fee_exact * 100)))) &&
    isExactCent(value.winnings) &&
    isNonNegativeInteger(value.hands) &&
    isNonNegativeInteger(value.players)
  );
}

function isPlayerExportRow(value: unknown): value is PlayerRow {
  if (!isRecord(value)) return false;
  if (
    typeof value.user_id !== 'string' ||
    value.user_id.length === 0 ||
    typeof value.username !== 'string' ||
    value.username.length === 0 ||
    !isStringOrNull(value.avatar_url) ||
    !isExactCent(value.net) ||
    !isExactCent(value.cash_net) ||
    !isExactCent(value.tournament_net) ||
    !isExactCent(value.rake) ||
    !isNonNegativeInteger(value.hands)
  ) {
    return false;
  }
  return (
    Math.round(value.net * 100) ===
    Math.round(value.cash_net * 100) + Math.round(value.tournament_net * 100)
  );
}

function isInvoiceRow(value: unknown): value is InvoiceRow {
  if (!isRecord(value)) return false;
  if (
    typeof value.invoice_id !== 'string' ||
    value.invoice_id.length === 0 ||
    typeof value.status !== 'string' ||
    value.status.length === 0 ||
    typeof value.overdue !== 'boolean' ||
    !isExactCent(value.paid_total) ||
    value.paid_total < 0 ||
    !isExactCent(value.outstanding) ||
    value.outstanding < 0 ||
    typeof value.issued_at !== 'string' ||
    !Number.isFinite(Date.parse(value.issued_at)) ||
    !isStringOrNull(value.due_at) ||
    (value.due_at !== null && !Number.isFinite(Date.parse(value.due_at))) ||
    !isExactCent(value.amount) ||
    !isStringOrNull(value.direction) ||
    !isStringOrNull(value.period_start) ||
    (value.period_start !== null && !Number.isFinite(Date.parse(value.period_start))) ||
    !isStringOrNull(value.period_end) ||
    (value.period_end !== null && !Number.isFinite(Date.parse(value.period_end))) ||
    !(value.breakdown === null || isRecord(value.breakdown)) ||
    typeof value.message_sent !== 'boolean'
  ) {
    return false;
  }
  try {
    if (value.breakdown) {
      const fields = value.breakdown as Record<string, unknown>;
      parseWeeklyPlayerResults(fields);
      const collection = parseWeeklyCollection(fields);
      if (
        collection &&
        (Math.abs(Math.round(collection.net_after_advances * 100)) !==
          Math.abs(Math.round(value.amount * 100)) ||
          value.direction !==
            (collection.net_after_advances > 0
              ? 'club owes union'
              : collection.net_after_advances < 0
                ? 'union owes club'
                : 'square'))
      )
        return false;
    }
  } catch {
    return false;
  }
  const amountCents = Math.abs(Math.round(value.amount * 100));
  if (
    value.applied_credits != null &&
    (!isExactCent(value.applied_credits) || value.applied_credits < 0)
  )
    return false;
  const paidCents =
    Math.round(value.paid_total * 100) + Math.round(Number(value.applied_credits ?? 0) * 100);
  return Math.round(value.outstanding * 100) === Math.max(amountCents - paidCents, 0);
}

/**
 * A UNION CLUB'S READER CLAMPS THE LAST DAY TO THE ACCOUNTING DAY STILL OPEN
 * (stage 2). Until an answer states the basis, this page asks for the
 * calendar day; between midnight and 02:00 Chicago that is one day past the
 * open accounting day, so a union club answers for the day before. True when
 * `answeredEnd` is exactly that clamp of `requestedEnd`: the answer is not
 * an error, it tells the page its basis, and the page re-reads the window it
 * actually holds instead of painting or caching one it did not ask for.
 */
function isAccountingDayClamp(answeredEnd: unknown, requestedEnd: string): boolean {
  const open = clubDataDayOn('accounting');
  return answeredEnd === open && requestedEnd > open;
}

function isValidDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isValidRange(value: unknown): value is Snapshot['range'] {
  if (!isRecord(value)) return false;
  if (
    typeof value.start !== 'string' ||
    typeof value.end !== 'string' ||
    !isNonNegativeInteger(value.days) ||
    value.days < 1 ||
    value.days > 93
  ) {
    return false;
  }
  const start = Date.parse(`${value.start}T00:00:00Z`);
  const end = Date.parse(`${value.end}T00:00:00Z`);
  return (
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    Math.round((end - start) / 86_400_000) + 1 === value.days
  );
}

function isSnapshotSummary(value: unknown): value is SnapshotSummary {
  if (!isRecord(value)) return false;
  return (
    isNonNegativeInteger(value.games) &&
    isNonNegativeInteger(value.hands) &&
    isExactCent(value.total_winnings) &&
    isExactCent(value.mtt_winnings) &&
    isExactCent(value.cash_winnings) &&
    isExactCent(value.fee) &&
    (value.cash_fee === undefined || isExactCent(value.cash_fee)) &&
    (value.mtt_fee === undefined || isExactCent(value.mtt_fee))
  );
}

function isImmediatelyPrecedingRange(
  current: Snapshot['range'],
  previous: Snapshot['previous_range']
): boolean {
  const currentStart = Date.parse(`${current.start}T00:00:00Z`);
  const previousEnd = Date.parse(`${previous.end}T00:00:00Z`);
  return current.days === previous.days && previousEnd + 86_400_000 === currentStart;
}

function isExactAbsoluteDelta(actual: unknown, current: number, previous: number): boolean {
  return (
    isExactCent(actual) &&
    Math.round(actual * 100) === Math.round(current * 100) - Math.round(previous * 100)
  );
}

function isExactPercentageDelta(actual: unknown, current: number, previous: number): boolean {
  if (previous === 0) return actual === null;
  if (typeof actual !== 'number' || !Number.isFinite(actual)) return false;
  const expected = Math.round(((current - previous) / Math.abs(previous)) * 1_000) / 10;
  return Math.abs(actual - expected) <= 1e-9;
}

function isPageCursor(value: unknown): value is PageCursor | null {
  if (value === null) return true;
  if (!isRecord(value) || Object.keys(value).length === 0) return false;
  return Object.values(value).every(
    (part) =>
      (typeof part === 'string' && part.length > 0) ||
      (typeof part === 'number' && Number.isFinite(part))
  );
}

interface ExpectedRange {
  start: string;
  end: string;
}

interface ExpectedSnapshotRequest extends ExpectedRange {
  game: GameFilter;
  stakes: StakesFilter;
  search: string | null;
}

interface ExpectedGamePageRequest extends ExpectedSnapshotRequest {
  clubId: string;
  sort: GameSort;
  cursor: PageCursor | null;
  limit: number;
}

interface ExpectedPlayerPageRequest extends ExpectedRange {
  clubId: string;
  sort: PlayerSort;
  search: string | null;
  cursor: PageCursor | null;
  limit: number;
}

function isExactPageCursor(value: unknown, expected: PageCursor | null): boolean {
  if (!isPageCursor(value)) return false;
  if (value === null || expected === null) return value === expected;
  const actualKeys = Object.keys(value).sort();
  const expectedKeys = Object.keys(expected).sort();
  return (
    actualKeys.length === expectedKeys.length &&
    actualKeys.every((key, index) => key === expectedKeys[index] && value[key] === expected[key])
  );
}

function isExactRequestedRange(
  value: unknown,
  expected: ExpectedRange
): value is Snapshot['range'] {
  return isValidRange(value) && value.start === expected.start && value.end === expected.end;
}

function isVerifiedSnapshot(value: unknown, expected: ExpectedSnapshotRequest): value is Snapshot {
  if (!isVerifiedClubDataSnapshot(value) || !isRecord(value)) return false;
  const rows = value.rows;
  const delta = value.delta;
  const filters = value.filters;
  if (
    !isExactRequestedRange(value.range, expected) ||
    !isValidRange(value.previous_range) ||
    !isRecord(filters) ||
    filters.game !== expected.game ||
    filters.stakes !== expected.stakes ||
    filters.search !== expected.search ||
    !isSnapshotSummary(value.summary) ||
    !isSnapshotSummary(value.previous) ||
    !isRecord(delta)
  ) {
    return false;
  }
  return (
    isImmediatelyPrecedingRange(value.range, value.previous_range) &&
    isExactPercentageDelta(delta.fee_pct, value.summary.fee, value.previous.fee) &&
    isExactPercentageDelta(delta.games_pct, value.summary.games, value.previous.games) &&
    isExactAbsoluteDelta(
      delta.winnings_abs,
      value.summary.total_winnings,
      value.previous.total_winnings
    ) &&
    isExactAbsoluteDelta(delta.fee_abs, value.summary.fee, value.previous.fee) &&
    Array.isArray(rows) &&
    rows.every(isSnapshotExportRow) &&
    isNonNegativeInteger(value.row_count) &&
    isStringOrNull(value.union_id) &&
    isStringOrNull(value.data_updated_at) &&
    (value.data_updated_at === null || isValidDate(value.data_updated_at)) &&
    isValidDate(value.generated_at)
  );
}

// Exported for the request-receipt regression harness as well as this page.
// eslint-disable-next-line react-refresh/only-export-components
export function isVerifiedGamePage(
  value: unknown,
  expected: ExpectedGamePageRequest
): value is GamePage {
  if (!isRecord(value) || !Array.isArray(value.rows)) return false;
  const identities = value.rows.map((row) => {
    if (!isSnapshotExportRow(row)) return '';
    return `${row.kind}:${row.id}`;
  });
  return (
    identities.every(Boolean) &&
    new Set(identities).size === identities.length &&
    value.contract === 'ca_club_game_page.v2' &&
    value.contract_version === 2 &&
    value.club_id === expected.clubId &&
    value.requested_start === expected.start &&
    value.requested_end === expected.end &&
    value.requested_game === expected.game &&
    value.requested_stakes === expected.stakes &&
    value.requested_search === expected.search &&
    value.requested_sort === expected.sort &&
    isExactPageCursor(value.requested_cursor, expected.cursor) &&
    value.requested_limit === expected.limit &&
    value.sort === expected.sort &&
    isPageCursor(value.next_cursor) &&
    typeof value.has_more === 'boolean' &&
    (!value.has_more || value.next_cursor !== null) &&
    (value.filtered_count === undefined ||
      value.filtered_count === null ||
      (isNonNegativeInteger(value.filtered_count) && value.filtered_count >= value.rows.length)) &&
    isValidDate(value.generated_at)
  );
}

function isVerifiedPlayerBreakdown(
  value: unknown,
  expected: ExpectedRange
): value is PlayerBreakdown {
  if (!isRecord(value) || !isRecord(value.totals) || !Array.isArray(value.players)) return false;
  const totals = value.totals;
  const playerIds = value.players.map((row) => (isPlayerExportRow(row) ? row.user_id : ''));
  return (
    isExactRequestedRange(value.range, expected) &&
    isStringOrNull(value.rake_complete_through) &&
    (value.rake_complete_through === null || isValidDate(value.rake_complete_through)) &&
    isNonNegativeInteger(totals.players) &&
    isExactCent(totals.net) &&
    isExactCent(totals.rake) &&
    isNonNegativeInteger(totals.hands) &&
    isNonNegativeInteger(value.player_count) &&
    totals.players === value.player_count &&
    value.player_count >= value.players.length &&
    playerIds.every(Boolean) &&
    new Set(playerIds).size === playerIds.length &&
    isValidDate(value.generated_at)
  );
}

// Exported for the request-receipt regression harness as well as this page.
// eslint-disable-next-line react-refresh/only-export-components
export function isVerifiedPlayerPage(
  value: unknown,
  expected: ExpectedPlayerPageRequest
): value is PlayerPage {
  if (!isRecord(value) || !Array.isArray(value.rows)) return false;
  const playerIds = value.rows.map((row) => (isPlayerExportRow(row) ? row.user_id : ''));
  return (
    playerIds.every(Boolean) &&
    new Set(playerIds).size === playerIds.length &&
    value.contract === 'ca_club_player_page.v2' &&
    value.contract_version === 2 &&
    value.club_id === expected.clubId &&
    value.requested_start === expected.start &&
    value.requested_end === expected.end &&
    value.requested_sort === expected.sort &&
    value.requested_search === expected.search &&
    isExactPageCursor(value.requested_cursor, expected.cursor) &&
    value.requested_limit === expected.limit &&
    value.sort === expected.sort &&
    isPageCursor(value.next_cursor) &&
    typeof value.has_more === 'boolean' &&
    (!value.has_more || value.next_cursor !== null) &&
    isNonNegativeInteger(value.filtered_count) &&
    value.filtered_count >= value.rows.length &&
    isValidDate(value.generated_at)
  );
}

function isVerifiedCachedGameLedger(
  value: unknown,
  expected: ExpectedSnapshotRequest
): value is CachedGameLedger {
  return (
    isRecord(value) &&
    isVerifiedSnapshot(value.snapshot, expected) &&
    isPageCursor(value.cursor) &&
    typeof value.hasMore === 'boolean' &&
    (!value.hasMore || value.cursor !== null)
  );
}

function isVerifiedCachedPlayerLedger(
  value: unknown,
  expected: ExpectedRange
): value is CachedPlayerLedger {
  return (
    isRecord(value) &&
    isVerifiedPlayerBreakdown(value.players, expected) &&
    isPageCursor(value.cursor) &&
    typeof value.hasMore === 'boolean' &&
    (!value.hasMore || value.cursor !== null)
  );
}

/**
 * The window every exported row belongs to, as two exact instants, so a file
 * read on its own says which accounting period it is ([start, end), UTC ISO).
 */
interface ExportWindow {
  start: string;
  end: string;
  club: string;
  first: string;
  last: string;
  game: string;
  stakes: string;
  search: string;
  timeZone: string;
}
const reportCsvHeaders = [
  'source_id',
  'report_club_id',
  'report_start_date_inclusive',
  'report_end_date_inclusive',
  'game_filter',
  'stakes_filter',
  'search_filter',
  'report_time_zone',
];
const reportCsvValues = (window: ExportWindow) => [
  window.club,
  window.first,
  window.last,
  window.game,
  window.stakes,
  window.search,
  window.timeZone,
];

function rowsToCsv(rows: SnapshotRow[], window: ExportWindow): string {
  const esc = csvEscape;
  const head = [
    'started_at',
    'kind',
    'name',
    'variant',
    'blinds',
    'rake_percent',
    'hands',
    'players',
    'fee',
    'winnings',
    ...reportCsvHeaders,
    'window_start',
    'window_end',
  ];
  const lines = rows.map((r) =>
    [
      r.started_at,
      r.kind,
      r.name,
      r.variant,
      r.blinds,
      r.rake_percent,
      r.hands,
      r.players,
      r.fee_exact ?? r.fee,
      r.winnings,
      r.id,
      ...reportCsvValues(window),
      window.start,
      window.end,
    ]
      .map(esc)
      .join(',')
  );
  return [head.join(','), ...lines].join('\n');
}

function playersToCsv(rows: PlayerRow[], window: ExportWindow): string {
  const esc = csvEscape;
  const head = [
    'user_id',
    'username',
    'hands',
    'rake',
    'net',
    'cash_net',
    'tournament_net',
    ...reportCsvHeaders,
    'window_start',
    'window_end',
  ];
  const lines = rows.map((r) =>
    [
      r.user_id,
      r.username,
      r.hands,
      r.rake,
      r.net,
      r.cash_net,
      r.tournament_net,
      r.user_id,
      ...reportCsvValues(window),
      window.start,
      window.end,
    ]
      .map(esc)
      .join(',')
  );
  return [head.join(','), ...lines].join('\n');
}

export default function ClubDataPage({
  inline = false,
  onClose,
}: { inline?: boolean; onClose?: () => void } = {}) {
  const navigate = useNavigate();
  const params = useParams<{ clubId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, isHydrating } = useAuthUser();
  // Every protected read is account-scoped, not profile-object-scoped.
  // IdentityDNA may replace the same user's object when delayed profile
  // hydration or token renewal lands. Depending on that object restarted the
  // first-page load and collapsed an operator's expanded ledger back to 100.
  const userId = user?.id ?? null;

  const clubParam = params.clubId || searchParams.get('club') || '';

  const [clubUuid, setClubUuid] = useState<string | null>(isUUID(clubParam) ? clubParam : null);
  const [clubName, setClubName] = useState<string>('');
  const gameHost = useClubGameHost(clubUuid, !!userId && !isHydrating);
  const preset = readClubDataPreset(searchParams);
  // Every Data report begins on the Pacific calendar day; verified answers
  // retain their distinct accounting or net-flow financial basis.
  const [dayBasis, setDayBasis] = useState<ClubDataDayBasis>('pacific');
  const dayBasisRef = useRef<ClubDataDayBasis>('pacific');
  dayBasisRef.current = dayBasis;
  const [endDate, setEndDate] = useState<string>(
    () => readClubDataRange(searchParams, clubDataDayOn('pacific'))?.end ?? clubDataDayOn('pacific')
  );
  const [customStart, setCustomStart] = useState<string | null>(
    () => readClubDataRange(searchParams, clubDataDayOn('pacific'))?.start ?? null
  );
  const endPinnedRef = useRef(false);
  endPinnedRef.current = searchParams.has('dataEnd') || searchParams.has('dataUntil');
  const reportRangeError = clubDataRequestedRangeError(searchParams, clubDataDayOn('pacific'));
  const [editingDates, setEditingDates] = useState(false);
  const routeDatesKey = searchParams.toString();
  const handledRouteDates = useRef(routeDatesKey);
  const selectReportDates = useCallback(
    (first: string | null, last: string, days = preset) => {
      setCustomStart(first);
      setEndDate(last);
      const next = writeClubDataRange(
        searchParams,
        first,
        last,
        clubDataDayOn(dayBasisRef.current),
        days
      );
      handledRouteDates.current = next.toString();
      setSearchParams(next);
    },
    [searchParams, setSearchParams, preset]
  );
  useEffect(() => {
    if (handledRouteDates.current === routeDatesKey) return;
    handledRouteDates.current = routeDatesKey;
    const requested = readClubDataRange(
      new URLSearchParams(routeDatesKey),
      clubDataDayOn(dayBasisRef.current)
    );
    setCustomStart(requested?.start ?? null);
    setEndDate(requested?.end ?? clubDataDayOn(dayBasisRef.current));
  }, [routeDatesKey]);

  const endDateRef = useRef(endDate);
  endDateRef.current = endDate;
  // Which reads a clamped answer is waiting to repeat (see the [dayBasis]
  // effect), and whether the clamped read was foreground (it raised the
  // skeleton, so its re-read must own and clear it) or background (it never
  // raised it, so its re-read must not raise it either).
  type BasisReread = 'foreground' | 'background' | null;
  const basisRereadRef = useRef<{ games: BasisReread; players: BasisReread }>({
    games: null,
    players: null,
  });
  // The newest reads, for the [dayBasis] effect declared before them.
  const loadRef = useRef<(showSpinner: boolean, preserveOnError?: boolean) => Promise<boolean>>(
    async () => false
  );
  const loadPlayersRef = useRef<(preserveOnError?: boolean) => Promise<boolean>>(async () => false);
  const {
    game,
    setGame,
    effectiveStakes: stakes,
    stakesApply,
    setStakes,
    searchInput,
    setSearchInput,
    clearFilters,
  } = useClubDataFilters(inline ? 'club/ClubDataSimplePage' : 'club/ClubDataPage');
  const [gameSort, setGameSort] = usePlayerPreference<GameSort>(
    'club/ClubDataPage:gameSort',
    'recent'
  );
  const [search, setSearch] = useState(() => searchInput.trim());
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [sourceRow, setSourceRow] = useState<{ key: string; row: ClubDataSourceRow } | null>(null);
  const [, setGameCursor] = useState<PageCursor | null>(null);
  const [gamesHasMore, setGamesHasMore] = useState(false);
  const [gamesLoadingMore, setGamesLoadingMore] = useState(false);
  const [gamesPageError, setGamesPageError] = useState<string | null>(null);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [showInvoiceDetail, setShowInvoiceDetail] = useState(false);
  const [showInvoiceHistory, setShowInvoiceHistory] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [invoicesError, setInvoicesError] = useState<string | null>(null);
  const [invoicesLoading, setInvoicesLoading] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<ClubDataExportProgress | null>(null);
  const [ledgerSource, setLedgerSource] = useState<'cold' | 'cached' | 'live' | 'degraded'>('cold');
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState<string | null>(null);
  // Existing bookmarked report links open their tools directly. The everyday layout
  // always stays in place when a viewer expands the additional reporting controls.
  const reportToolsOpen = inline || searchParams.get('view') === 'advanced';
  const setReportToolsOpen = (open: boolean) => {
    const params = new URLSearchParams(searchParams);
    params.set('view', open ? 'advanced' : 'simple');
    if (!open) {
      params.set('dataTab', 'games');
      saveTab('games');
    }
    setSearchParams(params, { replace: true });
  };
  const [savedTab, saveTab] = usePlayerPreference<'games' | 'players'>(
    'club/ClubDataPage:tab',
    'games'
  );
  const tab =
    searchParams.get('dataTab') === 'games'
      ? 'games'
      : searchParams.get('dataTab') === 'players'
        ? 'players'
        : savedTab;
  const setTab = (next: 'games' | 'players') => {
    saveTab(next);
    const params = new URLSearchParams(searchParams);
    params.set('dataTab', next);
    setSearchParams(params, { replace: true });
  };
  const openReportBreakdown = (next: 'games' | 'players') => {
    saveTab(next);
    const params = new URLSearchParams(searchParams);
    params.set('dataTab', next);
    if (inline) params.set('report', 'open');
    else params.set('view', 'advanced');
    setSearchParams(params, { replace: true });
    requestAnimationFrame(() => {
      const target = next === 'games' ? gamesTabRef.current : playersTabRef.current;
      target?.focus();
    });
  };
  /** Read by the poll/visibility handlers, which must not re-register per tab. */
  const tabRef = useRef<'games' | 'players'>('games');
  useEffect(() => {
    tabRef.current = tab;
  }, [tab]);
  const [players, setPlayers] = useState<PlayerBreakdown | null>(null);
  const [playersLoading, setPlayersLoading] = useState(false);
  const [playersError, setPlayersError] = useState<string | null>(null);
  const [playerSort, setPlayerSort] = usePlayerPreference<PlayerSort>(
    'club/ClubDataPage:playerSort',
    'winners'
  );
  const [, setPlayerCursor] = useState<PageCursor | null>(null);
  const [playersHasMore, setPlayersHasMore] = useState(false);
  const [playersLoadingMore, setPlayersLoadingMore] = useState(false);
  const [playersPageError, setPlayersPageError] = useState<string | null>(null);
  const [lastVerifiedAt, setLastVerifiedAt] = useState<number | null>(null);
  const [rakeRefreshKey, setRakeRefreshKey] = useState(0);
  const [lastRequestMs, setLastRequestMs] = useState<number | null>(null);
  const [telemetryClock, setTelemetryClock] = useState(() => Date.now());
  const [realtimeFeeds, setRealtimeFeeds] =
    useState<Record<RealtimeFeed, RealtimeFeedState>>(INITIAL_REALTIME_FEEDS);
  const [realtimeRetries, setRealtimeRetries] = useState<Record<RealtimeFeed, number>>({
    invoices: 0,
    members: 0,
  });
  /**
   * Which snapshot scopes this viewer actually holds. Club is a given - the
   * page itself is gated on ca_can_view_club_finances. Union and Downline are
   * asked for, because offering a chip that can only answer "no" is worse than
   * not offering it. The database re-checks all three regardless.
   */
  const [rakeScopes, setRakeScopes] = useState<RakeScope[]>(['club']);

  // cancelledRef guards UNMOUNT. It cannot tell a stale response from a fresh
  // one, and this page reloads on six different inputs plus a 60s poll plus
  // every visibilitychange - so tapping HOLDEM then OMAHA could land the older
  // payload last, leaving the chips saying one thing and the money another.
  // A version per request fixes the ordering; the ref still handles unmount.
  const loadVersion = useRef(0);
  // THE SKELETON BELONGS TO A FOREGROUND REQUEST, AND ONLY TO A FOREGROUND ONE.
  // `loadVersion` orders every request, background polls included, and the
  // clause that clears `loading` used to be gated on it: only the NEWEST
  // request could put the skeleton away. On a quiet club that is the same
  // thing. On Shark Club it is not, and on 2026-09-06 it locked the page.
  //
  // Measured that day: a ranked sort over that club's 14-day window is ~1.7s
  // warm and 15.5s cold, and `queueEventRefresh` starts a background read on
  // any realtime row touching tables, tournaments, invoices or members - which
  // on a club running 90k tournaments a fortnight is a near-continuous stream.
  // So every read was superseded before it could finish, every `finally` saw
  // itself as stale, and `setLoading(false)` was never reached by anybody.
  // `loading` stayed true for the life of the page. Nothing looked broken:
  // rows rendered, the sort chips answered, and "Load More Games - 100 Of
  // 90,372" sat there reading exactly as it does when it works, disabled,
  // for 180 seconds (Post-Deploy E2E club-data-deep.spec.ts:147, red on five
  // consecutive runs of `main`).
  //
  // A background poll must not be able to strand a flag it is not allowed to
  // raise. This version is written only by requests that asked for the
  // spinner, so a newer FOREGROUND load still wins the ordering the comment in
  // the `finally` describes, and a heartbeat can neither raise the skeleton nor
  // keep it up.
  const spinnerVersion = useRef(0);
  const backgroundLedgerInFlight = useRef(false);
  /* The players ledger has its own everything, and had the same two faults.
     `playersLoading` was cleared only by the newest read of any kind, and
     `loadMorePlayers` refuses to run while it is true - so once a background
     refresh stranded it, clicking Load More Players did nothing at all and the
     label sat on "Load More Players - 100 Of 571" (Post-Deploy E2E
     club-data-deep.spec.ts:185, the failure left standing after the games
     ledger was fixed). Same rule, same shape. */
  const playersSpinnerVersion = useRef(0);
  // Realtime may not supersede any read of the same player question,
  // including first paint before verified rows exist. Track the owning version
  // so an older foreground response cannot release a newer sort's request.
  const playersReadInFlight = useRef<number | null>(null);
  const coldPlayersRead = useRef<{ version: number; result: Promise<boolean> } | null>(null);
  /* AND A REFRESH IS NOT A NEW QUESTION.
     Both Load More paths captured the read version and threw their page away
     if anything bumped it while the request was out - including the 60s poll
     and every realtime row, which are refreshes of the SAME query. The check
     is right for a sort or filter change, where the page genuinely belongs to
     a ledger nobody is looking at any more; it is wrong for a refresh, where
     the operator asked for the next page of exactly what is on screen. These
     move only when the QUESTION changes. */
  const gamesQueryEpoch = useRef(0);
  const playersQueryEpoch = useRef(0);
  const playersVersion = useRef(0);
  const invoicesVersion = useRef(0);
  const resolveVersion = useRef(0);
  const clubNameVersion = useRef(0);
  const gamesMoreRef = useRef(false);
  const snapshotRef = useRef<Snapshot | null>(null);
  const verifiedGameSummaryRef = useRef<{
    scope: string;
    sort: GameSort;
    snapshot: Snapshot;
  } | null>(null);
  const gameCursorRef = useRef<PageCursor | null>(null);
  const prefetchedGamePageRef = useRef<PrefetchedGamePage | null>(null);
  const prefetchedGameRequestRef = useRef<PrefetchedGameRequest | null>(null);
  const playersRef = useRef<PlayerBreakdown | null>(null);
  const playerCursorRef = useRef<PageCursor | null>(null);
  const playersMoreRef = useRef(false);
  const exportControllerRef = useRef<AbortController | null>(null);
  const exportGenerationRef = useRef(0);
  const exportViewKeyRef = useRef('');
  const restoredGameKeyRef = useRef<string | null>(null);
  const restoredGameCacheHitRef = useRef(false);
  const restoredPlayerKeyRef = useRef<string | null>(null);
  const restoredInvoiceKeyRef = useRef<string | null>(null);
  const eventRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingEventRefreshRef = useRef({ ledger: false, invoices: false });
  /* When the last background cycle (or the first read of this question)
     started, and whether a signal arrived while the tab was hidden. */
  const lastBackgroundReadAtRef = useRef(0);
  const eventRefreshDeferredRef = useRef(false);
  const drainEventRefreshRef = useRef<() => void>(() => {});
  const cancelledRef = useRef(false);
  // The inverse of cancelledRef, in the shape retryFetch reads, so no read
  // ladder retries after unmount.
  const mountedRef = useRef(false);
  const manualRefreshingRef = useRef(false);
  const manualRefreshVersion = useRef(0);
  const observedUtcDayRef = useRef(clubDataDayOn('pacific'));
  const gamesTabRef = useRef<HTMLButtonElement>(null);
  const playersTabRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelledRef.current = false;
    mountedRef.current = true;
    return () => {
      cancelledRef.current = true;
      mountedRef.current = false;
      manualRefreshVersion.current += 1;
      exportGenerationRef.current += 1;
      exportControllerRef.current?.abort();
      exportControllerRef.current = null;
      if (eventRefreshTimerRef.current) clearTimeout(eventRefreshTimerRef.current);
      eventRefreshTimerRef.current = null;
    };
  }, []);
  useEffect(() => {
    snapshotRef.current = snapshot;
    // Both verified Data bases use the same Pacific calendar day.
    if (isUnionClubAnswer(snapshot)) setDayBasis('accounting');
    else if (clubDataDayBasis(snapshot) === 'pacific') setDayBasis('pacific');
  }, [snapshot]);
  // Every new club or account begins on the current Pacific day.
  useEffect(() => {
    setDayBasis('pacific');
  }, [clubUuid, userId]);
  // When the answer moves the day (a union club between midnight and 02:00
  // Chicago), an owner pinned to "today" follows; a chosen past day stays.
  useEffect(() => {
    const today = clubDataDayOn(dayBasis);
    const previousToday = observedUtcDayRef.current;
    observedUtcDayRef.current = today;
    const cur = endDateRef.current;
    const moves = cur > today || (!endPinnedRef.current && cur === previousToday);
    if (cur > today) setCustomStart(null);
    setEndDate((current) =>
      current > today || (!endPinnedRef.current && current === previousToday) ? today : current
    );
    // A clamped answer kept the skeleton up for the re-read the move causes.
    // If 02:00 passed in between, the end does not move: read again here so
    // the skeleton never waits for the next poll.
    const pending = basisRereadRef.current;
    basisRereadRef.current = { games: null, players: null };
    if (!moves) {
      // A background poll's re-read stays a background read: it never raises
      // the skeleton its own request did not raise.
      if (pending.games === 'foreground') void loadRef.current(true);
      else if (pending.games === 'background') void loadRef.current(false, true);
      if (pending.players === 'foreground') void loadPlayersRef.current();
      else if (pending.players === 'background') void loadPlayersRef.current(true);
    }
  }, [dayBasis]);
  useEffect(() => {
    playersRef.current = players;
  }, [players]);

  useClubDataDayRollover(dayBasis, (today) => {
    const previousToday = observedUtcDayRef.current;
    observedUtcDayRef.current = today;
    setEndDate((current) =>
      current > today || (!endPinnedRef.current && current === previousToday) ? today : current
    );
  });

  // debounce the search box so typing does not fire an RPC per keystroke
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 350);
    return () => clearTimeout(t);
  }, [searchInput]);

  const startDate = useMemo(() => {
    if (customStart !== null) return customStart;
    const d = new Date(`${endDate}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - (preset - 1));
    return toISODate(d);
  }, [endDate, preset, customStart]);

  const expectedGameSnapshot = useMemo<ExpectedSnapshotRequest>(
    () => ({
      start: startDate,
      end: endDate,
      game,
      stakes,
      search: search || null,
    }),
    [startDate, endDate, game, stakes, search]
  );
  const expectedPlayerRange = useMemo<ExpectedRange>(
    () => ({ start: startDate, end: endDate }),
    [startDate, endDate]
  );

  const isToday = endDate >= clubDataDayOn(dayBasis);

  const gameCacheKey = useMemo(
    () =>
      clubDataQueryKey({
        kind: 'games',
        startDate,
        endDate,
        game,
        stakes,
        search,
        gameSort,
      }),
    [startDate, endDate, game, stakes, search, gameSort]
  );
  const playerCacheKey = useMemo(
    () => clubDataQueryKey({ kind: 'players', startDate, endDate, playerSort }),
    [startDate, endDate, playerSort]
  );
  const gameScopeKey = [userId, clubUuid, gameCacheKey, reportRangeError].join(':');
  const gameSummaryScope = JSON.stringify([
    userId,
    clubUuid,
    startDate,
    endDate,
    game,
    stakes,
    search,
  ]);
  const playerScopeKey = [userId, clubUuid, playerCacheKey, reportRangeError].join(':');
  const invoiceCacheKey = 'kind=invoices';
  const exportViewKey = [
    userId,
    clubParam,
    clubUuid,
    tab,
    startDate,
    endDate,
    tab === 'players' ? playerSort : game,
    tab === 'players' ? '' : stakes,
    tab === 'players' ? '' : search,
    tab === 'players' ? '' : gameSort,
    reportRangeError,
  ].join(':');

  // A complete financial export belongs to the exact painted question. Abort
  // before paint when the viewer, route, tab, range, filter or sort changes.
  useLayoutEffect(() => {
    if (exportViewKeyRef.current === exportViewKey) return;
    exportViewKeyRef.current = exportViewKey;
    const active = exportControllerRef.current;
    if (!active) return;
    exportControllerRef.current = null;
    exportGenerationRef.current += 1;
    active.abort();
    setExporting(false);
    setExportProgress(null);
    setExportNote(null);
  }, [exportViewKey]);

  // Invalidate every account-and-club-scoped value before the browser paints a
  // new route or signed-in account. A normal effect runs after paint; that left
  // one frame where changing the route or account showed the outgoing viewer's
  // money under the incoming identity.
  useLayoutEffect(() => {
    loadVersion.current += 1;
    // A load still in flight for the OUTGOING club must not be able to put the
    // incoming club's skeleton away when it lands.
    spinnerVersion.current = loadVersion.current;
    backgroundLedgerInFlight.current = false;
    gamesQueryEpoch.current += 1;
    playersQueryEpoch.current += 1;
    playersVersion.current += 1;
    playersSpinnerVersion.current = playersVersion.current;
    playersReadInFlight.current = null;
    coldPlayersRead.current = null;
    invoicesVersion.current += 1;
    resolveVersion.current += 1;
    clubNameVersion.current += 1;
    setClubUuid(isUUID(clubParam) ? clubParam : null);
    setClubName('');
    setSnapshot(null);
    snapshotRef.current = null;
    verifiedGameSummaryRef.current = null;
    setGameCursor(null);
    gameCursorRef.current = null;
    prefetchedGamePageRef.current = null;
    prefetchedGameRequestRef.current = null;
    setGamesHasMore(false);
    setGamesLoadingMore(false);
    setGamesPageError(null);
    setInvoices([]);
    setPlayers(null);
    playersRef.current = null;
    setPlayerCursor(null);
    playerCursorRef.current = null;
    setPlayersHasMore(false);
    setPlayersLoadingMore(false);
    setPlayersPageError(null);
    setError(null);
    setInvoicesError(null);
    setPlayersError(null);
    setExportNote(null);
    setRefreshNote(null);
    manualRefreshVersion.current += 1;
    manualRefreshingRef.current = false;
    setManualRefreshing(false);
    setLedgerSource('cold');
    setLastVerifiedAt(null);
    setLastRequestMs(null);
    setRealtimeFeeds(INITIAL_REALTIME_FEEDS);
    setRakeScopes(['club']);
    restoredGameKeyRef.current = null;
    restoredGameCacheHitRef.current = false;
    restoredPlayerKeyRef.current = null;
    restoredInvoiceKeyRef.current = null;
    if (eventRefreshTimerRef.current) clearTimeout(eventRefreshTimerRef.current);
    eventRefreshTimerRef.current = null;
    pendingEventRefreshRef.current = { ledger: false, invoices: false };
    eventRefreshDeferredRef.current = false;
    setShowInvoiceDetail(false);
    setShowInvoiceHistory(false);
    setLoading(Boolean(clubParam));
    setPlayersLoading(false);
    setInvoicesLoading(false);
  }, [clubParam, userId]);

  // Resolve a club code or slug only after auth restoration. A protected club
  // lookup that races the session can return "not found" for a valid club and
  // never retry when the user arrives.
  useEffect(() => {
    let cancelled = false;
    if (!clubParam || isUUID(clubParam) || isHydrating || !userId) return;
    const myVersion = ++resolveVersion.current;
    const stale = () => cancelled || resolveVersion.current !== myVersion;
    withTimeout(resolveClubUUID(clubParam), 'Club lookup timed out')
      .then((uuid) => {
        if (stale()) return;
        // isUUID, not truthiness: resolveClubUUID returns the INPUT unchanged
        // when it cannot resolve, so this branch was unreachable and the
        // comment below described a fix the code did not implement - a bad club
        // code went straight into ca_club_data_snapshot as p_club_id.
        if (isUUID(uuid)) {
          setClubUuid(uuid);
          return;
        }
        // A club code that resolves to nothing used to leave clubUuid null with
        // no error set, and load() bails before its try/finally - so `loading`
        // stayed true and the page showed skeleton rows forever with no way
        // out. Same failure shape as the messenger's "Loading your clubs...".
        setClubUuid(null);
        setError('Club Not Found.');
        setLoading(false);
      })
      .catch((err) => {
        reportError(err, 'ClubDataPage.resolve_club');
        if (stale()) return;
        setError('Club Not Found.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [clubParam, isHydrating, userId]);

  useEffect(() => {
    if (!clubUuid || isHydrating || !userId) return;
    let cancelled = false;
    const myVersion = ++clubNameVersion.current;
    const stale = () => cancelled || clubNameVersion.current !== myVersion;
    withTimeout(
      supabase.from('clubs').select('name').eq('id', clubUuid).maybeSingle(),
      'Club name request timed out'
    ).then(
      ({ data, error: clubNameError }) => {
        if (stale()) return;
        if (clubNameError) {
          reportError(clubNameError, 'ClubDataPage.club_name');
          setClubName('');
          return;
        }
        setClubName(data?.name || '');
      },
      (err: unknown) => {
        if (!stale()) reportError(err, 'ClubDataPage.club_name');
      }
    );
    return () => {
      cancelled = true;
    };
  }, [clubUuid, isHydrating, userId]);

  const load = useCallback(
    async (
      showSpinner: boolean,
      preserveOnError = false,
      allowSortSummary = false
    ): Promise<boolean> => {
      if (
        !clubUuid ||
        isHydrating ||
        !userId ||
        reportRangeError ||
        restoredGameKeyRef.current !== gameScopeKey
      )
        return false;
      // Pagination owns its cursor while it is in flight. A heartbeat is a
      // recovery mechanism, not a reason to supersede that operator action.
      if (preserveOnError && gamesMoreRef.current) return true;
      // A second background read while the first is still out cannot make the
      // ledger any fresher - it can only add another full-window scan beside
      // the one already running, and take the ordering away from it. The
      // recovery poll and the realtime drain both come back within a minute.
      if (!showSpinner && backgroundLedgerInFlight.current) return true;
      const requestStartedAt = performance.now();
      const myVersion = ++loadVersion.current;
      const stale = () =>
        cancelledRef.current ||
        loadVersion.current !== myVersion ||
        restoredGameKeyRef.current !== gameScopeKey;
      // A foreground query change (range, filter, search, or sort) owns a new
      // cursor. Explicitly retire any older page request before it becomes
      // stale; a stale request intentionally cannot clear UI owned by a newer
      // request, which previously left "Loading More Games" locked forever.
      if (gamesMoreRef.current) {
        gamesMoreRef.current = false;
        setGamesLoadingMore(false);
      }
      if (!preserveOnError) gamesQueryEpoch.current += 1;
      if (showSpinner) {
        spinnerVersion.current = myVersion;
        setLoading(true);
        backgroundLedgerInFlight.current = false;
      } else {
        backgroundLedgerInFlight.current = true;
      }
      setGamesPageError(null);
      // Sorting changes row order, not the verified totals. Reuse only the
      // immediately preceding successful query's same-user/club/filter scope.
      // A same-sort refresh (manual, heartbeat or realtime) always reads anew
      // and retires this handoff before starting, including on failure.
      const heldSummary = verifiedGameSummaryRef.current;
      const sortOnlySummary =
        allowSortSummary &&
        gameSort !== 'recent' &&
        heldSummary?.scope === gameSummaryScope &&
        heldSummary.sort !== gameSort
          ? heldSummary.snapshot
          : null;
      if (!sortOnlySummary) verifiedGameSummaryRef.current = null;
      // Set when the answer only told the page its day basis; the re-read it
      // causes owns the skeleton, so this one does not take it down.
      let basisReread = false;
      try {
        // The snapshot already owns the optimized recent-row query. Running a
        // second 42k-row page sort beside it doubled cold database pressure and
        // could cancel both statements before the first paint. Recent is the
        // default view, so let one bounded RPC return its summary, count, and
        // first 100 rows. A fresh ranked scope still reads both contracts; a
        // sort-only transition needs only the authenticated ranked-page RPC.
        const snapshotRequest = sortOnlySummary
          ? Promise.resolve({ data: sortOnlySummary, error: null })
          : coldRead(
              () =>
                supabase.rpc('ca_club_data_snapshot_v2', {
                  p_club_id: clubUuid,
                  p_start: startDate,
                  p_end: endDate,
                  p_game: game,
                  p_stakes: stakes,
                  p_search: search || null,
                  // Keep first paint inside the production-proven 100-row budget.
                  // The next Recent slice is warmed only after these rows settle,
                  // so a continuation can never make the initial ledger heavier.
                  p_limit: gameSort === 'recent' ? GAME_PAGE_SIZE : 1,
                }),
              'Club data request timed out',
              3,
              whileCurrent(mountedRef, stale)
            );
        const pageRequest =
          gameSort === 'recent'
            ? Promise.resolve(null)
            : coldRead(
                () =>
                  supabase.rpc('ca_club_game_page', {
                    p_club_id: clubUuid,
                    p_start: startDate,
                    p_end: endDate,
                    p_game: game,
                    p_stakes: stakes,
                    p_search: search || null,
                    p_sort: gameSort,
                    p_cursor: null,
                    // Metric ordering must aggregate Shark Club's 43k+ game
                    // window before it can rank anything. Fetch the next
                    // visible slice in the same pass so the first Load More
                    // does not repeat that expensive sort in every open tab.
                    p_limit: GAME_PAGE_SIZE * 2,
                  }),
                'Club games request timed out',
                3,
                whileCurrent(mountedRef, stale)
              );
        const [snapshotResult, pageResult] = await Promise.all([snapshotRequest, pageRequest]);
        if (stale()) return false;
        const rpcError = snapshotResult.error || pageResult?.error;
        const data = snapshotResult.data;
        const page = pageResult?.data as GamePage | null | undefined;
        if (rpcError) {
          if (isClubDataPacificIncomplete(rpcError)) {
            reportError(rpcError, 'ClubDataPage.pacific_coverage');
            removeClubDataCaches(userId, clubUuid);
            setSnapshot(null);
            setPlayers(null);
            setPlayersError(CLUB_DATA_PACIFIC_INCOMPLETE_COPY);
            setLedgerSource('cold');
            setError(CLUB_DATA_PACIFIC_INCOMPLETE_COPY);
          } else if (isAuthzError(rpcError)) {
            setError('You Need To Be An Owner Or Admin Of This Club To See Its Data.');
            removeClubDataCaches(userId, clubUuid);
            setLedgerSource('cold');
          } else {
            reportError(rpcError, 'ClubDataPage.snapshot_rpc');
            // Keep the last verified ledger only when one is actually held.
            // With nothing held, "could not load" must say so, not render as
            // an empty Games list (clubDataReadOutcome.ts).
            const outcome = clubDataReadFailure({
              preserveOnError,
              holdingVerifiedData: snapshotRef.current !== null,
              message: CLUB_GAMES_UNAVAILABLE_COPY,
            });
            setError(outcome.error);
            if (outcome.degraded) setLedgerSource('degraded');
            if (outcome.clearData) setSnapshot(null);
          }
          if (isAuthzError(rpcError)) setSnapshot(null);
          return false;
        } else if (
          dayBasisRef.current !== 'accounting' &&
          isRecord(data) &&
          clubDataDayBasis(data) === 'accounting' &&
          isRecord(data.range) &&
          isAccountingDayClamp(data.range.end, endDate)
        ) {
          // A union club answered for the open accounting day. Adopt its basis;
          // the [dayBasis] effect moves the pinned end there and reads again.
          basisReread = true;
          basisRereadRef.current.games = showSpinner ? 'foreground' : 'background';
          setDayBasis('accounting');
          return false;
        } else if (
          !isVerifiedSnapshot(data, expectedGameSnapshot) ||
          (gameSort !== 'recent' &&
            !isVerifiedGamePage(page, {
              ...expectedGameSnapshot,
              clubId: clubUuid,
              sort: gameSort,
              cursor: null,
              limit: GAME_PAGE_SIZE * 2,
            }))
        ) {
          // A transport-level success is not a financial success. Only a fully
          // reconciled payload may replace the last verified rows, become
          // "Live", or enter the short-lived cache.
          reportError(
            new Error('snapshot payload did not pass verified integrity'),
            'ClubDataPage.snapshot_shape'
          );
          const outcome = clubDataReadFailure({
            preserveOnError,
            holdingVerifiedData: snapshotRef.current !== null,
            message: CLUB_GAMES_UNAVAILABLE_COPY,
          });
          setError(outcome.error);
          if (outcome.degraded) setLedgerSource('degraded');
          if (outcome.clearData) setSnapshot(null);
          return false;
        } else {
          const snapshot = data as Snapshot;
          const currentRows = snapshotRef.current?.rows || [];
          const keepExpandedMetricRows =
            gameSort !== 'recent' && preserveOnError && currentRows.length > GAME_PAGE_SIZE;
          const refreshedRows =
            gameSort === 'recent'
              ? snapshot.rows
              : keepExpandedMetricRows
                ? page!.rows
                : page!.rows.slice(0, GAME_PAGE_SIZE);
          const rows = preserveExpandedClubDataRows(currentRows, refreshedRows, preserveOnError);
          const nextSnapshot = {
            ...snapshot,
            rows,
            row_count: Number(page?.filtered_count ?? snapshot.row_count),
          };
          if (!isVerifiedSnapshot(nextSnapshot, expectedGameSnapshot)) {
            reportError(
              new Error('composed snapshot did not pass verified integrity'),
              'ClubDataPage.snapshot_shape'
            );
            const outcome = clubDataReadFailure({
              preserveOnError,
              holdingVerifiedData: snapshotRef.current !== null,
              message: CLUB_GAMES_UNAVAILABLE_COPY,
            });
            setError(outcome.error);
            if (outcome.degraded) setLedgerSource('degraded');
            if (outcome.clearData) setSnapshot(null);
            return false;
          }
          const keptExpandedRows = rows.length > refreshedRows.length;
          const prefetchedRows =
            gameSort !== 'recent' && !keepExpandedMetricRows
              ? page!.rows.slice(GAME_PAGE_SIZE)
              : [];
          prefetchedGamePageRef.current = prefetchedRows.length
            ? {
                key: gameCacheKey,
                rows: prefetchedRows,
                nextCursor: page!.next_cursor || null,
                hasMore: Boolean(page!.has_more),
              }
            : null;
          const nextCursor = keptExpandedRows
            ? gameCursorRef.current
            : gameSort === 'recent'
              ? recentCursor(rows)
              : page!.next_cursor || null;
          const nextHasMore = Number(nextSnapshot.row_count) > rows.length;
          setError(null);
          setSnapshot(nextSnapshot);
          snapshotRef.current = nextSnapshot;
          verifiedGameSummaryRef.current = {
            scope: gameSummaryScope,
            sort: gameSort,
            snapshot: nextSnapshot,
          };
          setGameCursor(nextCursor);
          gameCursorRef.current = nextCursor;
          setGamesHasMore(nextHasMore);
          setLedgerSource('live');
          setLastVerifiedAt(Date.now());
          const cachedSnapshot = prefetchedRows.length
            ? { ...nextSnapshot, rows: [...rows, ...prefetchedRows] }
            : nextSnapshot;
          if (isVerifiedSnapshot(cachedSnapshot, expectedGameSnapshot)) {
            writeClubDataCache<CachedGameLedger>(userId, clubUuid, gameCacheKey, {
              snapshot: cachedSnapshot,
              cursor: prefetchedRows.length ? page!.next_cursor || null : nextCursor,
              hasMore: prefetchedRows.length ? Boolean(page!.has_more) : nextHasMore,
            });
          }

          // Recent first paint is intentionally lighter than the ranked sorts.
          // Warm its continuation only after the authoritative 100-row snapshot
          // is visible. Load More can await this exact in-flight request, so it
          // never starts a duplicate query when the operator gets there first.
          if (gameSort === 'recent' && !keptExpandedRows && nextCursor && nextHasMore) {
            const prefetchKey = gameCacheKey;
            const prefetchPromise = coldRead(
              () =>
                supabase.rpc('ca_club_game_page', {
                  p_club_id: clubUuid,
                  p_start: startDate,
                  p_end: endDate,
                  p_game: game,
                  p_stakes: stakes,
                  p_search: search || null,
                  p_sort: 'recent',
                  p_cursor: nextCursor,
                  p_limit: GAME_PAGE_SIZE,
                }),
              'Recent games prefetch timed out',
              1,
              whileCurrent(mountedRef, stale)
            )
              .then(({ data: prefetchedData, error: prefetchError }) => {
                const prefetchPage = prefetchedData as GamePage | null;
                if (
                  prefetchError ||
                  !isVerifiedGamePage(prefetchPage, {
                    ...expectedGameSnapshot,
                    clubId: clubUuid,
                    sort: 'recent',
                    cursor: nextCursor,
                    limit: GAME_PAGE_SIZE,
                  })
                )
                  return null;
                return {
                  key: prefetchKey,
                  rows: prefetchPage.rows,
                  nextCursor: prefetchPage.next_cursor || null,
                  hasMore: Boolean(prefetchPage.has_more),
                } satisfies PrefetchedGamePage;
              })
              .catch(() => null);
            prefetchedGameRequestRef.current = { key: prefetchKey, promise: prefetchPromise };
            void prefetchPromise.then((prefetchedPage) => {
              if (stale() || prefetchedGameRequestRef.current?.promise !== prefetchPromise) return;
              prefetchedGameRequestRef.current = null;
              if (!prefetchedPage) return;
              const prefetchedSnapshot = {
                ...nextSnapshot,
                rows: [...rows, ...prefetchedPage.rows],
              };
              if (!isVerifiedSnapshot(prefetchedSnapshot, expectedGameSnapshot)) return;
              prefetchedGamePageRef.current = prefetchedPage;
              writeClubDataCache<CachedGameLedger>(userId, clubUuid, prefetchKey, {
                snapshot: prefetchedSnapshot,
                cursor: prefetchedPage.nextCursor,
                hasMore: prefetchedPage.hasMore,
              });
            });
          } else {
            prefetchedGameRequestRef.current = null;
          }
          return true;
        }
      } catch (err) {
        if (stale()) return false;
        reportError(err, 'ClubDataPage.snapshot_request');
        const outcome = clubDataReadFailure({
          preserveOnError,
          holdingVerifiedData: snapshotRef.current !== null,
          message: 'Club Data Took Too Long To Respond. Try Again.',
        });
        setError(outcome.error);
        if (outcome.degraded) setLedgerSource('degraded');
        if (outcome.clearData) setSnapshot(null);
        return false;
      } finally {
        if (!showSpinner && loadVersion.current === myVersion)
          backgroundLedgerInFlight.current = false;
        // Only the newest request may report the latency it measured. A
        // background poll that finished first used to pull the skeleton out
        // from under a load the user had just started, leaving stale rows
        // looking settled.
        if (!stale()) {
          setLastRequestMs(Math.max(0, Math.round(performance.now() - requestStartedAt)));
        }
        // The skeleton comes down when the request that RAISED it settles, or
        // when a newer foreground load has taken it over - never on the
        // ordering of background polls, which is what left it up for ever.
        // See the note beside `spinnerVersion`.
        if (
          !cancelledRef.current &&
          showSpinner &&
          spinnerVersion.current === myVersion &&
          !basisReread
        ) {
          setLoading(false);
        }
      }
    },
    [
      clubUuid,
      startDate,
      endDate,
      game,
      stakes,
      search,
      gameSort,
      expectedGameSnapshot,
      gameSummaryScope,
      isHydrating,
      userId,
      gameCacheKey,
      gameScopeKey,
      reportRangeError,
    ]
  );

  useLayoutEffect(() => {
    if (!clubUuid || isHydrating || !userId) return;
    const restoreKey = gameScopeKey;
    if (restoredGameKeyRef.current === restoreKey) return;
    restoredGameKeyRef.current = restoreKey;
    // Retire the outgoing query before restoring the incoming cached view.
    // Its reads, prefetch and pagination must not own the new sort's cursor
    // or release a loading flag raised by the new query.
    gamesQueryEpoch.current += 1;
    loadVersion.current += 1;
    spinnerVersion.current = loadVersion.current;
    backgroundLedgerInFlight.current = false;
    gamesMoreRef.current = false;
    prefetchedGamePageRef.current = null;
    prefetchedGameRequestRef.current = null;
    setGamesLoadingMore(false);
    setGamesPageError(null);
    setGameCursor(null);
    gameCursorRef.current = null;
    restoredGameCacheHitRef.current = false;
    if (reportRangeError) {
      snapshotRef.current = null;
      verifiedGameSummaryRef.current = null;
      setSnapshot(null);
      setGamesHasMore(false);
      setError(null);
      setLedgerSource('cold');
      setLastVerifiedAt(null);
      setLastRequestMs(null);
      setLoading(false);
      return;
    }
    const cached = readClubDataCache<CachedGameLedger>(userId, clubUuid, gameCacheKey);
    if (!isVerifiedCachedGameLedger(cached, expectedGameSnapshot)) {
      if (cached) removeClubDataCaches(userId, clubUuid);
      // Outgoing rows and money answer a different question. Only a verified
      // cache for this exact query may remain painted while it revalidates.
      setSnapshot(null);
      snapshotRef.current = null;
      setGamesHasMore(false);
      setError(null);
      setLedgerSource('cold');
      setLastVerifiedAt(null);
      setLastRequestMs(null);
      setLoading(true);
      return;
    }
    restoredGameCacheHitRef.current = true;
    setSnapshot(cached.snapshot);
    snapshotRef.current = cached.snapshot;
    setGameCursor(cached.cursor);
    gameCursorRef.current = cached.cursor;
    setGamesHasMore(cached.hasMore);
    setLoading(false);
    setError(null);
    setLedgerSource('cached');
    const generatedAt = Date.parse(cached.snapshot.generated_at);
    setLastVerifiedAt(Number.isFinite(generatedAt) ? generatedAt : Date.now());
  }, [
    clubUuid,
    expectedGameSnapshot,
    gameCacheKey,
    gameScopeKey,
    isHydrating,
    userId,
    reportRangeError,
  ]);

  useEffect(() => {
    if (!snapshot) return;
    const tick = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        setTelemetryClock(Date.now());
      }
    };
    tick();
    const id = setInterval(tick, 1_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [snapshot]);

  useEffect(() => {
    if (!clubUuid || isHydrating || !userId) return;
    const restored = restoredGameCacheHitRef.current;
    void load(!restored, restored, true);
  }, [load, clubUuid, gameCacheKey, isHydrating, userId]);

  // Players are fetched only when that tab is open. It is a second scan over
  // the same window and there is no reason to pay for it on every visit.
  const loadPlayers = useCallback(
    async (preserveOnError = false): Promise<boolean> => {
      if (
        !clubUuid ||
        isHydrating ||
        !userId ||
        reportRangeError ||
        restoredPlayerKeyRef.current !== playerScopeKey
      )
        return false;
      // Pagination owns the cursor while it is in flight. A heartbeat is a
      // recovery mechanism, not a reason to invalidate that user action.
      if (preserveOnError && playersMoreRef.current) return true;
      // A second background read cannot make the ledger fresher than the one
      // already out; it can only take the ordering away from it.
      // Manual recovery joins the first read's result, so other completed
      // reports cannot announce success while Players is still unresolved.
      if (preserveOnError && coldPlayersRead.current?.version === playersVersion.current)
        return coldPlayersRead.current.result;
      if (preserveOnError && playersReadInFlight.current !== null) return true;
      if (!preserveOnError) playersQueryEpoch.current += 1;
      const myVersion = ++playersVersion.current;
      playersReadInFlight.current = myVersion;
      const stale = () =>
        cancelledRef.current ||
        playersVersion.current !== myVersion ||
        restoredPlayerKeyRef.current !== playerScopeKey;
      // Player sort changes establish a new cursor and supersede pagination.
      // Retire the old spinner here because its now-stale finally block must
      // not mutate state owned by this newer request.
      if (playersMoreRef.current) {
        playersMoreRef.current = false;
        setPlayersLoadingMore(false);
      }
      // Silent recovery must not make the operator's manual recovery control
      // unavailable. When verified rows already exist, keep them interactive
      // while the newest background request owns the reconciliation.
      const showSpinner = !preserveOnError || !playersRef.current;
      let settleColdRead: ((success: boolean) => void) | undefined;
      let readSucceeded = false;
      let basisReread = false;
      if (showSpinner) {
        playersSpinnerVersion.current = myVersion;
        setPlayersLoading(true);
        const result = new Promise<boolean>((resolve) => {
          settleColdRead = resolve;
        });
        coldPlayersRead.current = { version: myVersion, result };
      }
      setPlayersError(null);
      setPlayersPageError(null);
      try {
        const [breakdownResult, pageResult] = await Promise.all([
          coldRead(
            () =>
              supabase.rpc('ca_club_player_breakdown', {
                p_club_id: clubUuid,
                p_start: startDate,
                p_end: endDate,
                p_limit: 1,
              }),
            'Player totals request timed out',
            3,
            whileCurrent(mountedRef, stale)
          ),
          coldRead(
            () =>
              supabase.rpc('ca_club_player_page', {
                p_club_id: clubUuid,
                p_start: startDate,
                p_end: endDate,
                p_sort: playerSort,
                p_search: null,
                p_cursor: null,
                p_limit: PLAYER_PAGE_SIZE,
              }),
            'Player data request timed out',
            3,
            whileCurrent(mountedRef, stale)
          ),
        ]);
        if (stale()) return false;
        const rpcError = breakdownResult.error || pageResult.error;
        const data = breakdownResult.data;
        const page = pageResult.data as PlayerPage | null;
        if (rpcError) {
          if (isClubDataPacificIncomplete(rpcError)) {
            reportError(rpcError, 'ClubDataPage.pacific_player_coverage');
            removeClubDataCaches(userId, clubUuid);
            setPlayers(null);
            setSnapshot(null);
            setLedgerSource('cold');
            setError(CLUB_DATA_PACIFIC_INCOMPLETE_COPY);
            setPlayersError(CLUB_DATA_PACIFIC_INCOMPLETE_COPY);
          } else if (isAuthzError(rpcError)) {
            setPlayersError('You Need To Be An Owner Or Admin Of This Club To See Player Data.');
            removeClubDataCaches(userId, clubUuid);
          } else {
            reportError(rpcError, 'ClubDataPage.players_rpc');
            const outcome = clubDataReadFailure({
              preserveOnError,
              holdingVerifiedData: playersRef.current !== null,
              message: CLUB_PLAYERS_UNAVAILABLE_COPY,
            });
            setPlayersError(outcome.error);
            if (outcome.clearData) setPlayers(null);
          }
          if (isAuthzError(rpcError)) setPlayers(null);
          return false;
        } else if (
          dayBasisRef.current !== 'accounting' &&
          isRecord(data) &&
          isRecord(data.range) &&
          isAccountingDayClamp(data.range.end, endDate)
        ) {
          // The player readers keep their shape and state no basis; the same
          // clamp tells the page this is a union club. Re-read, never paint.
          basisReread = true;
          basisRereadRef.current.players = showSpinner ? 'foreground' : 'background';
          setDayBasis('accounting');
          return false;
        } else if (
          !isVerifiedPlayerBreakdown(data, expectedPlayerRange) ||
          !isVerifiedPlayerPage(page, {
            ...expectedPlayerRange,
            clubId: clubUuid,
            sort: playerSort,
            search: null,
            cursor: null,
            limit: PLAYER_PAGE_SIZE,
          }) ||
          page.filtered_count !== data.player_count
        ) {
          reportError(
            new Error('player payload did not pass verified integrity'),
            'ClubDataPage.players_shape'
          );
          const outcome = clubDataReadFailure({
            preserveOnError,
            holdingVerifiedData: playersRef.current !== null,
            message: CLUB_PLAYERS_UNAVAILABLE_COPY,
          });
          setPlayersError(outcome.error);
          if (outcome.clearData) setPlayers(null);
          return false;
        } else {
          const breakdown = data as PlayerBreakdown;
          const rows = preserveExpandedClubDataRows(
            playersRef.current?.players || [],
            page.rows,
            preserveOnError
          );
          const playerCount = Number(page.filtered_count ?? breakdown.player_count);
          const keptExpandedRows = rows.length > page.rows.length;
          const nextPlayers = { ...breakdown, players: rows, player_count: playerCount };
          if (!isVerifiedPlayerBreakdown(nextPlayers, expectedPlayerRange)) {
            reportError(
              new Error('composed player payload did not pass verified integrity'),
              'ClubDataPage.players_shape'
            );
            const outcome = clubDataReadFailure({
              preserveOnError,
              holdingVerifiedData: playersRef.current !== null,
              message: CLUB_PLAYERS_UNAVAILABLE_COPY,
            });
            setPlayersError(outcome.error);
            if (outcome.clearData) setPlayers(null);
            return false;
          }
          const nextCursor = keptExpandedRows ? playerCursorRef.current : page.next_cursor || null;
          const nextHasMore = playerCount > rows.length;
          setPlayersError(null);
          setPlayers(nextPlayers);
          playersRef.current = nextPlayers;
          setPlayerCursor(nextCursor);
          playerCursorRef.current = nextCursor;
          setPlayersHasMore(nextHasMore);
          writeClubDataCache<CachedPlayerLedger>(userId, clubUuid, playerCacheKey, {
            players: nextPlayers,
            cursor: nextCursor,
            hasMore: nextHasMore,
          });
          readSucceeded = true;
          return true;
        }
      } catch (err) {
        if (stale()) return false;
        reportError(err, 'ClubDataPage.players_request');
        const outcome = clubDataReadFailure({
          preserveOnError,
          holdingVerifiedData: playersRef.current !== null,
          message: 'Player Data Took Too Long To Respond. Try Again.',
        });
        setPlayersError(outcome.error);
        if (outcome.clearData) setPlayers(null);
        return false;
      } finally {
        settleColdRead?.(readSucceeded);
        if (coldPlayersRead.current?.version === myVersion) coldPlayersRead.current = null;
        if (playersReadInFlight.current === myVersion) playersReadInFlight.current = null;
        // The skeleton comes down when the request that RAISED it settles, or
        // when a newer foreground load has taken it over. Never on the
        // ordering of background polls. See `spinnerVersion`.
        if (
          !cancelledRef.current &&
          showSpinner &&
          playersSpinnerVersion.current === myVersion &&
          !basisReread
        ) {
          setPlayersLoading(false);
        }
      }
    },
    [
      clubUuid,
      startDate,
      endDate,
      playerSort,
      expectedPlayerRange,
      isHydrating,
      userId,
      playerCacheKey,
      playerScopeKey,
      reportRangeError,
    ]
  );

  useLayoutEffect(() => {
    // A rejected date question retires player reads even while its tab is hidden.
    if (reportRangeError) {
      if (restoredPlayerKeyRef.current !== playerScopeKey) {
        restoredPlayerKeyRef.current = playerScopeKey;
        playersQueryEpoch.current += 1;
        playersVersion.current += 1;
        playersSpinnerVersion.current = playersVersion.current;
        playersReadInFlight.current = null;
        coldPlayersRead.current = null;
        playersMoreRef.current = false;
      }
      playersRef.current = null;
      playerCursorRef.current = null;
      setPlayers(null);
      setPlayerCursor(null);
      setPlayersHasMore(false);
      setPlayersLoadingMore(false);
      setPlayersPageError(null);
      setPlayersError(null);
      setPlayersLoading(false);
      return;
    }
    if (tab !== 'players') return;
    if (!clubUuid || isHydrating || !userId) return;
    const restoreKey = playerScopeKey;
    let preserveExistingRows = true;
    if (restoredPlayerKeyRef.current !== restoreKey) {
      // A cached sort still asks a new question. Retire outgoing reads and
      // pagination before restoring its rows, even if its refresh is silent.
      restoredPlayerKeyRef.current = restoreKey;
      playersQueryEpoch.current += 1;
      playersVersion.current += 1;
      playersSpinnerVersion.current = playersVersion.current;
      playersReadInFlight.current = null;
      coldPlayersRead.current = null;
      playersMoreRef.current = false;
      setPlayersLoadingMore(false);
      setPlayersPageError(null);
      const cached = readClubDataCache<CachedPlayerLedger>(userId, clubUuid, playerCacheKey);
      if (isVerifiedCachedPlayerLedger(cached, expectedPlayerRange)) {
        setPlayers(cached.players);
        playersRef.current = cached.players;
        setPlayerCursor(cached.cursor);
        playerCursorRef.current = cached.cursor;
        setPlayersHasMore(cached.hasMore);
        setPlayersLoading(false);
        setPlayersError(null);
      } else {
        // A new range/sort is a different ledger. Do not mistake rows from the
        // previous query for an expanded window that should survive refresh.
        preserveExistingRows = false;
        setPlayers(null);
        playersRef.current = null;
        setPlayerCursor(null);
        playerCursorRef.current = null;
        setPlayersHasMore(false);
      }
    }
    void loadPlayers(preserveExistingRows);
  }, [
    tab,
    loadPlayers,
    clubUuid,
    expectedPlayerRange,
    isHydrating,
    userId,
    playerCacheKey,
    playerScopeKey,
    reportRangeError,
  ]);

  loadRef.current = (showSpinner: boolean, preserveOnError = false) =>
    load(showSpinner, preserveOnError);
  loadPlayersRef.current = (preserveOnError = false) => loadPlayers(preserveOnError);

  const loadMoreGames = useCallback(async () => {
    if (
      !clubUuid ||
      gamesMoreRef.current ||
      loading ||
      isHydrating ||
      !userId ||
      restoredGameKeyRef.current !== gameScopeKey
    )
      return;
    const myEpoch = gamesQueryEpoch.current;
    const stale = () =>
      cancelledRef.current ||
      gamesQueryEpoch.current !== myEpoch ||
      restoredGameKeyRef.current !== gameScopeKey;
    let prefetched = prefetchedGamePageRef.current;
    const pendingPrefetch = prefetchedGameRequestRef.current;
    if (!prefetched && pendingPrefetch?.key === gameCacheKey) {
      gamesMoreRef.current = true;
      setGamesLoadingMore(true);
      setGamesPageError(null);
      try {
        prefetched = await pendingPrefetch.promise;
        if (stale()) return;
        if (prefetched) prefetchedGamePageRef.current = prefetched;
      } finally {
        if (!stale()) {
          gamesMoreRef.current = false;
          setGamesLoadingMore(false);
        }
      }
    }
    const current = snapshotRef.current;
    if (prefetched?.key === gameCacheKey && prefetched.rows.length && current) {
      const known = new Set(current.rows.map((row) => `${row.kind}:${row.id}`));
      const nextSnapshot = {
        ...current,
        rows: [
          ...current.rows,
          ...prefetched.rows.filter((row) => !known.has(`${row.kind}:${row.id}`)),
        ],
      };
      prefetchedGamePageRef.current = null;
      if (!isVerifiedSnapshot(nextSnapshot, expectedGameSnapshot)) {
        reportError(
          new Error('prefetched game page did not pass verified integrity'),
          'ClubDataPage.games_page_shape'
        );
        setGamesPageError('Could Not Load More Games.');
        return;
      }
      setSnapshot(nextSnapshot);
      snapshotRef.current = nextSnapshot;
      setGameCursor(prefetched.nextCursor);
      gameCursorRef.current = prefetched.nextCursor;
      setGamesHasMore(prefetched.hasMore);
      writeClubDataCache<CachedGameLedger>(userId, clubUuid, gameCacheKey, {
        snapshot: nextSnapshot,
        cursor: prefetched.nextCursor,
        hasMore: prefetched.hasMore,
      });
      return;
    }
    const cursor = gameCursorRef.current;
    if (!cursor || !gamesHasMore) return;
    gamesMoreRef.current = true;
    setGamesLoadingMore(true);
    setGamesPageError(null);
    try {
      // Recent ordering is the one PostgreSQL is most likely to cancel on a
      // cold cache. The first screen is already visible, so two safe read-only
      // retries are preferable to turning a transient cancellation into a
      // dead Load More control.
      const { data, error: pageError } = await coldRead(
        () =>
          supabase.rpc('ca_club_game_page', {
            p_club_id: clubUuid,
            p_start: startDate,
            p_end: endDate,
            p_game: game,
            p_stakes: stakes,
            p_search: search || null,
            p_sort: gameSort,
            p_cursor: cursor,
            p_limit: GAME_PAGE_SIZE,
          }),
        'More games request timed out',
        2,
        whileCurrent(mountedRef, stale)
      );
      if (stale()) return;
      if (isClubDataPacificIncomplete(pageError)) {
        reportError(pageError, 'ClubDataPage.pacific_pagination_coverage');
        removeClubDataCaches(userId, clubUuid);
        setSnapshot(null);
        setPlayers(null);
        setLedgerSource('cold');
        setError(CLUB_DATA_PACIFIC_INCOMPLETE_COPY);
        setPlayersError(CLUB_DATA_PACIFIC_INCOMPLETE_COPY);
        return;
      }
      const page = data as GamePage | null;
      if (
        pageError ||
        !isVerifiedGamePage(page, {
          ...expectedGameSnapshot,
          clubId: clubUuid,
          sort: gameSort,
          cursor,
          limit: GAME_PAGE_SIZE,
        })
      ) {
        if (pageError && !isAuthzError(pageError))
          reportError(pageError, 'ClubDataPage.games_page_rpc');
        setGamesPageError(
          isAuthzError(pageError)
            ? 'You No Longer Have Access To This Club\u2019s Data.'
            : 'Could Not Load More Games.'
        );
        if (isAuthzError(pageError)) {
          removeClubDataCaches(userId, clubUuid);
          setSnapshot(null);
          setGamesHasMore(false);
        }
        return;
      }
      const current = snapshotRef.current;
      if (current) {
        const known = new Set(current.rows.map((row) => `${row.kind}:${row.id}`));
        const nextSnapshot = {
          ...current,
          rows: [
            ...current.rows,
            ...page.rows.filter((row) => !known.has(`${row.kind}:${row.id}`)),
          ],
        };
        if (!isVerifiedSnapshot(nextSnapshot, expectedGameSnapshot)) {
          reportError(
            new Error('composed game page did not pass verified integrity'),
            'ClubDataPage.games_page_shape'
          );
          setGamesPageError('Could Not Load More Games.');
          return;
        }
        setSnapshot(nextSnapshot);
        snapshotRef.current = nextSnapshot;
      }
      setGameCursor(page.next_cursor || null);
      gameCursorRef.current = page.next_cursor || null;
      setGamesHasMore(Boolean(page.has_more));
    } catch (pageError) {
      if (stale()) return;
      reportError(pageError, 'ClubDataPage.games_page_request');
      setGamesPageError('Could Not Load More Games.');
    } finally {
      if (!stale()) {
        gamesMoreRef.current = false;
        setGamesLoadingMore(false);
      }
    }
  }, [
    clubUuid,
    gamesHasMore,
    isHydrating,
    userId,
    startDate,
    endDate,
    game,
    stakes,
    search,
    gameSort,
    expectedGameSnapshot,
    gameCacheKey,
    gameScopeKey,
    loading,
  ]);

  const loadMorePlayers = useCallback(async () => {
    // A passive pagination effect may still hold the preceding render's
    // cursor after the sort changed. Read the cursor restored for this query.
    const cursor = playerCursorRef.current;
    if (
      !clubUuid ||
      !cursor ||
      !playersRef.current ||
      restoredPlayerKeyRef.current !== playerScopeKey ||
      !playersHasMore ||
      playersMoreRef.current ||
      playersLoading ||
      isHydrating ||
      !userId
    )
      return;
    playersMoreRef.current = true;
    setPlayersLoadingMore(true);
    setPlayersPageError(null);
    const myEpoch = playersQueryEpoch.current;
    const stale = () =>
      cancelledRef.current ||
      playersQueryEpoch.current !== myEpoch ||
      restoredPlayerKeyRef.current !== playerScopeKey;
    try {
      const { data, error: pageError } = await withTimeout(
        supabase.rpc('ca_club_player_page', {
          p_club_id: clubUuid,
          p_start: startDate,
          p_end: endDate,
          p_sort: playerSort,
          p_search: null,
          p_cursor: cursor,
          p_limit: PLAYER_PAGE_SIZE,
        }),
        'More players request timed out',
        PLAYER_REQUEST_TIMEOUT_MS
      );
      if (stale()) return;
      if (isClubDataPacificIncomplete(pageError)) {
        reportError(pageError, 'ClubDataPage.pacific_pagination_coverage');
        removeClubDataCaches(userId, clubUuid);
        setSnapshot(null);
        setPlayers(null);
        setLedgerSource('cold');
        setError(CLUB_DATA_PACIFIC_INCOMPLETE_COPY);
        setPlayersError(CLUB_DATA_PACIFIC_INCOMPLETE_COPY);
        return;
      }
      const page = data as PlayerPage | null;
      if (
        pageError ||
        !isVerifiedPlayerPage(page, {
          ...expectedPlayerRange,
          clubId: clubUuid,
          sort: playerSort,
          search: null,
          cursor,
          limit: PLAYER_PAGE_SIZE,
        })
      ) {
        if (pageError && !isAuthzError(pageError))
          reportError(pageError, 'ClubDataPage.players_page_rpc');
        setPlayersPageError(
          isAuthzError(pageError)
            ? 'You No Longer Have Access To This Club\u2019s Player Data.'
            : 'Could Not Load More Players.'
        );
        if (isAuthzError(pageError)) {
          removeClubDataCaches(userId, clubUuid);
          setPlayers(null);
          setPlayersHasMore(false);
        }
        return;
      }
      const current = playersRef.current;
      if (current) {
        const known = new Set(current.players.map((row) => row.user_id));
        const nextPlayers = {
          ...current,
          players: [...current.players, ...page.rows.filter((row) => !known.has(row.user_id))],
        };
        if (!isVerifiedPlayerBreakdown(nextPlayers, expectedPlayerRange)) {
          reportError(
            new Error('composed player page did not pass verified integrity'),
            'ClubDataPage.players_page_shape'
          );
          setPlayersPageError('Could Not Load More Players.');
          return;
        }
        setPlayers(nextPlayers);
        playersRef.current = nextPlayers;
      }
      setPlayerCursor(page.next_cursor || null);
      playerCursorRef.current = page.next_cursor || null;
      setPlayersHasMore(Boolean(page.has_more));
    } catch (pageError) {
      if (stale()) return;
      reportError(pageError, 'ClubDataPage.players_page_request');
      setPlayersPageError('Could Not Load More Players.');
    } finally {
      if (!stale()) {
        playersMoreRef.current = false;
        setPlayersLoadingMore(false);
      }
    }
  }, [
    clubUuid,
    playersHasMore,
    playersLoading,
    isHydrating,
    userId,
    startDate,
    endDate,
    playerSort,
    expectedPlayerRange,
    playerScopeKey,
  ]);

  // ca_club_player_page owns ordering before it applies the keyset cursor. A
  // client sort here would corrupt page boundaries (and was why "losers"
  // previously meant the least-positive row from the top-winners slice).
  const allPlayers = useMemo(() => players?.players || [], [players]);
  // Every player is ranked - horses are players too (CLAUDE.md 10.5) and
  // nothing here may filter one out or say which rows are which.
  const sortedPlayers = allPlayers;

  const playerTotals = useMemo(() => (players ? { ...players.totals } : null), [players]);

  const gameRows = snapshot?.rows || [];
  const gameVirtual = useVirtualScroll(gameRows, {
    itemHeight: DATA_ROW_HEIGHT,
    viewportHeight: DATA_VIEWPORT_HEIGHT,
    buffer: 6,
  });
  const playerVirtual = useVirtualScroll(sortedPlayers, {
    itemHeight: DATA_ROW_HEIGHT,
    viewportHeight: DATA_VIEWPORT_HEIGHT,
    buffer: 6,
  });
  const resetGameVirtual = gameVirtual.reset;
  const resetPlayerVirtual = playerVirtual.reset;

  useEffect(() => {
    resetGameVirtual();
  }, [startDate, endDate, game, stakes, search, gameSort, resetGameVirtual]);
  useEffect(() => {
    resetPlayerVirtual();
  }, [startDate, endDate, playerSort, resetPlayerVirtual]);
  useEffect(() => {
    if (tab === 'games' && gamesHasMore && gameVirtual.endIndex >= gameRows.length - 8) {
      void loadMoreGames();
    }
  }, [tab, gamesHasMore, gameVirtual.endIndex, gameRows.length, loadMoreGames]);
  // THE TRIGGER READS allPlayers.length, NOT sortedPlayers.length.
  //
  // Whether more rows exist on the SERVER is a fact about what has been
  // fetched, not about what is currently displayed. A future on-screen filter
  // that narrows sortedPlayers below allPlayers must never drive this: keying
  // the trigger on a filtered length turns the filter into a fetch loop, since
  // a short filtered list re-triggers "load more" forever while the true
  // fetched count never changes.
  useEffect(() => {
    if (tab === 'players' && playersHasMore && playerVirtual.endIndex >= allPlayers.length - 8) {
      void loadMorePlayers();
    }
  }, [tab, playersHasMore, playerVirtual.endIndex, allPlayers.length, loadMorePlayers]);

  // Roll `endDate` forward across the reporting midnight. It was set once at mount, so
  // a page left open overnight polled YESTERDAY's window forever: the owner
  // watched live rake stop growing and the forward arrow silently arm itself.
  // Only for someone still pinned to today - a deliberate step back stays.
  const pinToToday = useCallback(() => {
    const today = clubDataDayOn(dayBasisRef.current);
    const previousToday = observedUtcDayRef.current;
    observedUtcDayRef.current = today;
    setEndDate((cur) =>
      cur > today || (!endPinnedRef.current && cur === previousToday) ? today : cur
    );
  }, []);

  /**
   * One schedule for every background read (see the note beside REFRESH_MS).
   * A queued refresh is never moved: a later signal rides it. It is due a
   * floor after the last background cycle, and a signal after a quiet floor
   * waits only `quietWindowMs` so a burst of rows lands as one read. While
   * the tab is hidden nothing is scheduled; the signal is kept for the return.
   */
  const scheduleBackgroundRefresh = useCallback((quietWindowMs: number) => {
    if (eventRefreshTimerRef.current) return;
    if (document.visibilityState === 'hidden') {
      eventRefreshDeferredRef.current = true;
      return;
    }
    const floorWait = lastBackgroundReadAtRef.current + REFRESH_MS - Date.now();
    eventRefreshTimerRef.current = setTimeout(
      () => drainEventRefreshRef.current(),
      Math.max(quietWindowMs, floorWait, 0)
    );
  }, []);

  // near-real-time: the 60 s verified poll, and a tab return after a quiet minute
  useEffect(() => {
    if (!clubUuid || isHydrating || !userId) return;
    // This question was just read (the first read, or the one a filter change
    // started): the next background cycle is due a full floor from now.
    lastBackgroundReadAtRef.current = Date.now();
    const id = setInterval(() => {
      pendingEventRefreshRef.current.ledger = true;
      scheduleBackgroundRefresh(0);
    }, REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const missed = eventRefreshDeferredRef.current;
      eventRefreshDeferredRef.current = false;
      // Away for a floor or more: the ledger and the statement are both due.
      if (Date.now() - lastBackgroundReadAtRef.current >= REFRESH_MS) {
        pendingEventRefreshRef.current = { ledger: true, invoices: true };
        scheduleBackgroundRefresh(0);
      } else if (missed) {
        scheduleBackgroundRefresh(0);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // `load` and `loadPlayers` change exactly when the question does (club,
    // window, filter, sort), and that read restarts the floor above.
  }, [clubUuid, isHydrating, userId, load, loadPlayers, scheduleBackgroundRefresh]);

  /**
   * Resolve the snapshot scopes once per club. Neither read returns money:
   * ca_can_oversee_union answers a boolean and fn_my_agent_roles answers which
   * clubs the viewer is an agent in.
   *
   * EVERY ERROR IS BOUND AND ACTED ON. The first version of this destructured
   * only `data` and swallowed the rest in a bare catch, which the
   * discarded-error ratchet caught and was right to: a refusal and a timeout
   * produced the same outcome - the chip silently absent - so an operator who
   * genuinely oversees a union would be told, by omission, that they do not,
   * and nothing anywhere would record why.
   *
   * The two cases are not the same and are no longer treated the same. A
   * REFUSAL is an answer: this viewer does not hold that scope, the chip stays
   * off, and there is nothing to report. Any OTHER failure is a failure: the
   * chip still stays off, because offering a scope we could not confirm would
   * hand the operator a button that only refuses, but it is reported so the
   * absence is visible somewhere other than the screen.
   */
  useEffect(() => {
    if (!clubUuid || isHydrating || !userId) return;
    let dead = false;
    void (async () => {
      const next: RakeScope[] = [];
      try {
        const { data: unionRow, error: unionErr } = await supabase
          .from('union_clubs')
          .select('union_id')
          .eq('club_id', clubUuid)
          .maybeSingle();
        if (unionErr) {
          if (!isAuthzError(unionErr)) reportError(unionErr, 'ClubDataPage.scope_union_lookup');
        } else {
          const uid = (unionRow as { union_id?: string } | null)?.union_id;
          if (uid) {
            const { data: canOversee, error: overseeErr } = await supabase.rpc(
              'ca_can_oversee_union',
              { p_union_id: uid }
            );
            if (overseeErr) {
              if (!isAuthzError(overseeErr)) {
                reportError(overseeErr, 'ClubDataPage.scope_union_oversight');
              }
            } else if (canOversee === true) {
              next.push('union');
            }
          }
        }
      } catch (err) {
        // A thrown request - offline, aborted, a client-side failure before the
        // response existed - never reaches the error field above.
        reportError(err, 'ClubDataPage.scope_union_lookup');
      }

      // Club is unconditional: this page is already gated on
      // ca_can_view_whole_club_report, so reaching here IS the club answer.
      next.push('club');

      try {
        const { data: roles, error: rolesErr } = await supabase.rpc('fn_my_agent_roles');
        if (rolesErr) {
          // not_an_agent is the ordinary answer for most viewers, not a fault.
          if (!isAuthzError(rolesErr) && !/not_an_agent/i.test(String(rolesErr.message ?? ''))) {
            reportError(rolesErr, 'ClubDataPage.scope_agent_roles');
          }
        } else {
          const mine = (roles as Array<{ club_id?: string }> | null) || [];
          if (mine.some((r) => r?.club_id === clubUuid)) next.push('agent');
        }
      } catch (err) {
        reportError(err, 'ClubDataPage.scope_agent_roles');
      }

      if (!dead) setRakeScopes(next);
    })();
    return () => {
      dead = true;
    };
  }, [clubUuid, isHydrating, userId]);

  const loadInvoices = useCallback(async (): Promise<boolean> => {
    if (!clubUuid || isHydrating || !userId) return false;
    const myVersion = ++invoicesVersion.current;
    const stale = () => cancelledRef.current || invoicesVersion.current !== myVersion;
    setInvoicesLoading(true);
    try {
      const { data, error: invErr } = await withTimeout(
        supabase.rpc('ca_club_union_invoices', { p_club_id: clubUuid, p_limit: 8 }),
        'Union statement request timed out'
      );
      if (stale()) return false;
      if (invErr) {
        if (!isAuthzError(invErr)) reportError(invErr, 'ClubDataPage.invoices_rpc');
        setInvoicesError(
          isAuthzError(invErr)
            ? 'You Do Not Have Access To This Club\u2019s Union Statements.'
            : 'Could Not Refresh Your Union Statement.'
        );
        // Keep the last verified statement for a transient refresh failure.
        // Authorization failures are different: stale financial data must not
        // survive after access is revoked.
        if (isAuthzError(invErr)) setInvoices([]);
        if (isAuthzError(invErr)) removeClubDataCaches(userId, clubUuid);
        return false;
      } else {
        if (!Array.isArray(data) || !data.every(isInvoiceRow)) {
          reportError(
            new Error('Union statement response was invalid'),
            'ClubDataPage.invoices_shape'
          );
          setInvoicesError('Could Not Refresh Your Union Statement.');
          return false;
        }
        setInvoicesError(null);
        const rows = data as InvoiceRow[];
        setInvoices(rows);
        writeClubDataCache<InvoiceRow[]>(userId, clubUuid, invoiceCacheKey, rows);
        return true;
      }
    } catch (err) {
      if (stale()) return false;
      reportError(err, 'ClubDataPage.invoices_rpc');
      setInvoicesError('Could Not Refresh Your Union Statement.');
      return false;
    } finally {
      if (!stale()) setInvoicesLoading(false);
    }
  }, [clubUuid, isHydrating, userId]);

  useEffect(() => {
    if (!clubUuid || isHydrating || !userId) return;
    const restoreKey = `${userId}:${clubUuid}:${invoiceCacheKey}`;
    if (restoredInvoiceKeyRef.current !== restoreKey) {
      restoredInvoiceKeyRef.current = restoreKey;
      const cached = readClubDataCache<InvoiceRow[]>(userId, clubUuid, invoiceCacheKey);
      if (cached) {
        setInvoices(cached);
        setInvoicesLoading(false);
      }
    }
    // A tab return re-reads the statement with the ledger, on the same floor
    // (the visibility listener beside the 60 s poll), not on every return.
    void loadInvoices();
  }, [clubUuid, isHydrating, userId, loadInvoices]);

  /**
   * Realtime is a low-latency invalidation signal, not a second source of
   * financial truth. Keep the verified rows on screen and let the short-lived
   * caches expire on their own. A burst of rows is one authoritative RPC
   * refresh on the shared floor; the 60-second poll above remains the
   * recovery path if the websocket is unavailable.
   *
   * A debounce that restarts on every event is a promise, not a schedule:
   * Shark Club writes continuously, so a restarting 750 ms timer never fired.
   * A queued refresh here is never re-armed by a later row.
   */
  const queueEventRefresh = useCallback(
    (scope: 'ledger' | 'invoices' | 'all') => {
      if (!clubUuid || isHydrating || !userId) return;
      if (scope === 'ledger' || scope === 'all') pendingEventRefreshRef.current.ledger = true;
      if (scope === 'invoices' || scope === 'all') pendingEventRefreshRef.current.invoices = true;
      scheduleBackgroundRefresh(EVENT_REFRESH_DEBOUNCE_MS);
    },
    [clubUuid, isHydrating, userId, scheduleBackgroundRefresh]
  );

  const drainEventRefresh = useCallback(() => {
    eventRefreshTimerRef.current = null;
    if (!clubUuid || isHydrating || !userId) return;
    if (document.visibilityState === 'hidden') {
      eventRefreshDeferredRef.current = true;
      return;
    }
    // refreshAll already requests every authoritative source. Leave these
    // flags queued and drain them once that bounded foreground cycle ends,
    // instead of superseding it and extending the disabled state by a
    // second full retry budget.
    if (manualRefreshingRef.current) return;
    const pending = pendingEventRefreshRef.current;
    if (!pending.ledger && !pending.invoices) return;
    // Re-check the 60s background floor in case a deliberate filter/range change
    // or manual refresh ran after this timer was armed.
    const remaining = lastBackgroundReadAtRef.current + REFRESH_MS - Date.now();
    if (remaining > 0) {
      scheduleBackgroundRefresh(remaining);
      return;
    }
    pendingEventRefreshRef.current = { ledger: false, invoices: false };
    lastBackgroundReadAtRef.current = Date.now();
    if (pending.ledger) {
      pinToToday();
      void load(false, true);
      // The Players tab was once never refreshed by any trigger, so the tiles
      // ticked over every minute above a list frozen at whenever it was opened.
      if (tabRef.current === 'players') void loadPlayers(true);
    }
    if (pending.invoices) void loadInvoices();
  }, [clubUuid, isHydrating, userId, load, loadPlayers, loadInvoices, pinToToday]);
  useEffect(() => {
    drainEventRefreshRef.current = drainEventRefresh;
  }, [drainEventRefresh]);

  const realtimeFilter = clubUuid ? `club_id=eq.${clubUuid}` : null;
  const realtimeEnabled = Boolean(clubUuid && userId && !isHydrating);
  const markRealtimeStatus = useCallback((feed: RealtimeFeed, status: string) => {
    const next: RealtimeFeedState =
      status === 'SUBSCRIBED'
        ? 'live'
        : status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED'
          ? 'degraded'
          : 'connecting';
    setRealtimeFeeds((current) =>
      current[feed] === next ? current : { ...current, [feed]: next }
    );
  }, []);

  useMasterBusChannel({
    channelName: clubUuid ? `club-data-invoices-${clubUuid}` : null,
    restartKey: realtimeRetries.invoices,
    table: 'settlement_invoices',
    filter: realtimeFilter,
    event: '*',
    onPayload: () => queueEventRefresh('invoices'),
    onSubscriptionError: (status) => {
      markRealtimeStatus('invoices', status);
      queueEventRefresh('invoices');
    },
    onSubscriptionStatus: (status) => markRealtimeStatus('invoices', status),
    enabled: realtimeEnabled,
  });
  useMasterBusChannel({
    channelName: clubUuid ? `club-data-members-${clubUuid}` : null,
    restartKey: realtimeRetries.members,
    table: 'club_members',
    filter: realtimeFilter,
    event: '*',
    onPayload: () => queueEventRefresh('all'),
    onSubscriptionError: (status) => {
      markRealtimeStatus('members', status);
      queueEventRefresh('all');
    },
    onSubscriptionStatus: (status) => markRealtimeStatus('members', status),
    enabled: realtimeEnabled,
  });

  useMasterBusSubscriptions(
    CLUB_DATA_BUS_EVENTS,
    (payload) => {
      const eventClubId =
        payload && typeof payload === 'object' && 'clubId' in payload
          ? String((payload as { clubId?: unknown }).clubId || '')
          : '';
      if (eventClubId && eventClubId !== clubUuid) return;
      queueEventRefresh('all');
    },
    { debounce: 750 }
  );

  const integrity = useMemo(() => (snapshot ? auditClubDataSnapshot(snapshot) : null), [snapshot]);
  const liveFeedCount = useMemo(
    () => Object.values(realtimeFeeds).filter((state) => state === 'live').length,
    [realtimeFeeds]
  );
  const integrityNeedsAttention = Boolean(
    integrity &&
    (integrity.level === 'attention' ||
      ledgerSource === 'degraded' ||
      (lastRequestMs !== null && lastRequestMs > COLD_READ_ATTEMPT_TIMEOUT_MS))
  );

  const shiftRange = useCallback(
    (direction: -1 | 1) => {
      const d = new Date(`${endDate}T00:00:00Z`);
      const days = clubDataRangeDays(startDate, endDate);
      d.setUTCDate(d.getUTCDate() + direction * days);
      const next = toISODate(d);
      const today = clubDataDayOn(dayBasisRef.current);
      observedUtcDayRef.current = today;
      const last = next > today ? today : next;
      selectReportDates(customStart !== null ? addCalendarDays(last, 1 - days) : null, last);
    },
    [endDate, startDate, customStart, selectReportDates]
  );

  const refreshAll = useCallback(async () => {
    if (manualRefreshingRef.current || !clubUuid || isHydrating || !userId) return;
    const myRefresh = ++manualRefreshVersion.current;
    const ownsRefresh = () => !cancelledRef.current && manualRefreshVersion.current === myRefresh;
    manualRefreshingRef.current = true;
    // A deliberate full read starts the background floor over and supersedes
    // any previously armed background timer.
    lastBackgroundReadAtRef.current = Date.now();
    if (eventRefreshTimerRef.current) {
      clearTimeout(eventRefreshTimerRef.current);
      eventRefreshTimerRef.current = null;
    }
    setRakeRefreshKey((current) => current + 1);
    // Verified RPC reads and live joins are independent. The same deliberate
    // recovery action must restart failed feeds, without disturbing live ones.
    const failed = (Object.keys(realtimeFeeds) as RealtimeFeed[]).filter(
      (feed) => realtimeFeeds[feed] === 'degraded'
    );
    if (failed.length) {
      setRealtimeRetries((current) => {
        const next = { ...current };
        for (const feed of failed) next[feed]++;
        return next;
      });
      setRealtimeFeeds((current) => {
        const next = { ...current };
        for (const feed of failed) next[feed] = 'connecting';
        return next;
      });
    }
    setManualRefreshing(true);
    setRefreshNote('Refreshing Club Ledger.');
    try {
      const requests: Array<Promise<boolean>> = [load(true, true), loadInvoices()];
      if (tab === 'players') requests.push(loadPlayers(true));
      const outcomes = await Promise.all(requests);
      if (ownsRefresh()) {
        setRefreshNote(
          outcomes.every(Boolean)
            ? 'Club Ledger Refreshed.'
            : 'Refresh Finished With Some Data Unavailable.'
        );
      }
    } finally {
      if (ownsRefresh()) {
        manualRefreshingRef.current = false;
        setManualRefreshing(false);
        const pending = pendingEventRefreshRef.current;
        if (pending.ledger || pending.invoices) {
          scheduleBackgroundRefresh(EVENT_REFRESH_DEBOUNCE_MS);
        }
      }
    }
  }, [
    clubUuid,
    isHydrating,
    userId,
    load,
    loadInvoices,
    loadPlayers,
    tab,
    realtimeFeeds,
    scheduleBackgroundRefresh,
  ]);

  const exportCsv = useCallback(async () => {
    // The window comes from the verified answer this export belongs to: the
    // reader's own boundary instants when it states them (union basis),
    // otherwise the selection on the basis that answer was given on. With no
    // verified answer for this window there is no export (the control is
    // disabled too): a basis is never guessed into a file.
    const answered = snapshotRef.current;
    if (!clubUuid || exporting || !answered) return;
    const coverage = answered.accounting_coverage;
    const instant = (at: string | undefined) =>
      at && Number.isFinite(Date.parse(at)) ? new Date(at).toISOString() : null;
    const computed = clubDataWindow(startDate, endDate, clubDataDayBasis(answered));
    const controller = new AbortController();
    const generation = ++exportGenerationRef.current;
    const viewKey = exportViewKey;
    exportControllerRef.current = controller;
    setExporting(true);
    setExportNote(null);
    setExportProgress({ stage: 'preparing', loaded: 0, total: null });
    const csvWindow: ExportWindow = {
      timeZone:
        clubDataDayBasis(snapshot) === 'calendar' ? 'America/Chicago' : 'America/Los_Angeles',
      club: clubUuid,
      first: startDate,
      last: endDate,
      game: tab === 'players' ? 'ALL' : game,
      stakes: tab === 'players' ? 'ALL' : stakes,
      search: tab === 'players' ? '' : search,
      start: instant(coverage?.window_start) ?? computed?.start.toISOString() ?? '',
      end: instant(coverage?.window_end) ?? computed?.end.toISOString() ?? '',
    };
    // The file name carries the pair the owner picked: first day, and the
    // boundary the window stops at.
    const fileWindow = `${startDate}_to_${addCalendarDays(endDate, 1)}`;
    const ownsExport = () =>
      !cancelledRef.current &&
      exportControllerRef.current === controller &&
      exportGenerationRef.current === generation &&
      exportViewKeyRef.current === viewKey &&
      !controller.signal.aborted;
    try {
      const requestId = uuid();
      if (tab === 'players') {
        const rows = await fetchClubDataExport<PlayerRow>({
          rpc: supabase.rpc.bind(supabase),
          startRpc: 'ca_club_player_export_start',
          startArgs: {
            p_club_id: clubUuid,
            p_start: startDate,
            p_end: endDate,
            p_sort: playerSort,
          },
          requestId,
          signal: controller.signal,
          validateRow: isPlayerExportRow,
          rowKey: (row) => row.user_id,
          onProgress: (progress) => {
            if (ownsExport()) setExportProgress(progress);
          },
        });
        if (!ownsExport()) return;
        const downloaded = await downloadCsv(
          `club_players_${fileWindow}.csv`,
          playersToCsv(rows, csvWindow),
          ownsExport
        );
        if (!ownsExport()) return;
        if (!downloaded) {
          setExportNote('This Browser Could Not Start The Download.');
        } else {
          setExportNote(`Exported All ${compactInt(rows.length)} Players.`);
        }
        return;
      }

      const rows = await fetchClubDataExport<SnapshotRow>({
        rpc: supabase.rpc.bind(supabase),
        startRpc: 'ca_club_game_export_start',
        startArgs: {
          p_club_id: clubUuid,
          p_start: startDate,
          p_end: endDate,
          p_game: game,
          p_stakes: stakes,
          p_search: search || null,
          p_sort: gameSort,
        },
        requestId,
        signal: controller.signal,
        validateRow: isSnapshotExportRow,
        rowKey: (row) => `${row.kind}:${row.id}`,
        onProgress: (progress) => {
          if (ownsExport()) setExportProgress(progress);
        },
      });
      if (!ownsExport()) return;
      const downloaded = await downloadCsv(
        `club_data_${fileWindow}.csv`,
        rowsToCsv(rows, csvWindow),
        ownsExport
      );
      if (!ownsExport()) return;
      if (!downloaded) {
        setExportNote('This Browser Could Not Start The Download.');
      } else {
        setExportNote(`Exported All ${compactInt(rows.length)} Games.`);
      }
    } catch (e) {
      if (
        exportControllerRef.current !== controller ||
        exportGenerationRef.current !== generation ||
        exportViewKeyRef.current !== viewKey
      ) {
        return;
      }
      if (isClubDataExportAbort(e)) {
        setExportNote('Export Cancelled. No Partial File Was Downloaded.');
      } else {
        reportError(e, 'ClubDataPage.export_prepare');
        setExportNote(
          'The Complete Export Could Not Be Prepared. No Partial File Was Downloaded. Try Again.'
        );
      }
    } finally {
      if (
        !cancelledRef.current &&
        exportControllerRef.current === controller &&
        exportGenerationRef.current === generation &&
        exportViewKeyRef.current === viewKey
      ) {
        setExporting(false);
        setExportProgress(null);
      }
      if (
        exportControllerRef.current === controller &&
        exportGenerationRef.current === generation
      ) {
        exportControllerRef.current = null;
      }
    }
  }, [
    clubUuid,
    exporting,
    tab,
    startDate,
    endDate,
    playerSort,
    game,
    stakes,
    search,
    gameSort,
    exportViewKey,
  ]);

  const cancelExport = useCallback(() => {
    const active = exportControllerRef.current;
    if (!active) return;
    exportControllerRef.current = null;
    exportGenerationRef.current += 1;
    active.abort();
    setExporting(false);
    setExportProgress(null);
    setExportNote('Export Cancelled. No Partial File Was Downloaded.');
  }, []);

  /**
   * The RPC is asked for 8 statements and nothing orders the result, so
   * `invoices[0]` was "whatever came back first" - if it ever returns
   * ascending, the headline square-up figure is the OLDEST of eight. Sort
   * here rather than trusting the row order of a function we do not own.
   */
  const latestInvoice = useMemo(
    () =>
      [...invoices].sort((a, b) =>
        String(b.issued_at || '').localeCompare(String(a.issued_at || ''))
      )[0] || null,
    [invoices]
  );
  /**
   * The RPC is asked for EIGHT statements and rendered one. An owner disputing
   * a square-up ("was I charged this last week too?") had no history anywhere
   * in the app, while seven rows of already-paid-for data were discarded on
   * every load. Same sort as latestInvoice, so the two cannot disagree.
   */
  const olderInvoices = useMemo(
    () =>
      [...invoices]
        .sort((a, b) => String(b.issued_at || '').localeCompare(String(a.issued_at || '')))
        .slice(1),
    [invoices]
  );

  const summary = snapshot?.summary;
  // Every label states the basis the visible answer was given on, including
  // older Chicago answers during a compatible rollout;
  // before an answer, the basis "today" is counted on.
  const answerBasis: ClubDataDayBasis = snapshot ? clubDataDayBasis(snapshot) : dayBasis;
  // The window by its real boundaries: the reader's own instants when it
  // stated them, otherwise the selection on this club's basis.
  const completeWindowLabel =
    (snapshot && coverageWindowLabel(snapshot.accounting_coverage)) ||
    clubDataWindowLabel(startDate, endDate, answerBasis);
  const windowLabel = isToday
    ? completeWindowLabel.replace(/ To .*$/, ' To Now')
    : completeWindowLabel;
  const notices = coverageNotices(snapshot?.accounting_coverage);
  const unionBasis = answerBasis === 'accounting';
  const filtersActive = game !== 'ALL' || stakes !== 'ALL' || search.trim() !== '';
  const weeklyPlayerResults = useMemo(() => {
    if (!latestInvoice?.breakdown) return null;
    try {
      return parseWeeklyPlayerResults(latestInvoice.breakdown);
    } catch {
      return null;
    }
  }, [latestInvoice]);
  const collection = useMemo(() => {
    if (!latestInvoice?.breakdown) return null;
    try {
      return parseWeeklyCollection(latestInvoice.breakdown);
    } catch {
      return null;
    }
  }, [latestInvoice]);
  const unionOwesClub = latestInvoice?.direction === 'union owes club';
  const delta = snapshot?.previous_coverage?.complete === false ? undefined : snapshot?.delta;
  const prevRange = snapshot?.previous_range;

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    let next: 'games' | 'players' | null = null;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp' || event.key === 'Home') {
      next = 'games';
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === 'End') {
      next = 'players';
    }
    if (!next) return;
    event.preventDefault();
    setTab(next);
    requestAnimationFrame(() => {
      (next === 'games' ? gamesTabRef : playersTabRef).current?.focus();
    });
  };

  // "Vs Prev 14 Days" under a headline number. Null pct means the prior window was
  // zero, and nothing is a percentage of nothing - so nothing is shown.
  const prevDaysCount = prevRange?.days ?? preset;
  const prevWindowLabel = prevRange
    ? clubDataWindowLabel(prevRange.start, prevRange.end, answerBasis) ||
      `${prevRange.start} To ${prevRange.end}`
    : '';
  const prevDays = `${prevDaysCount} Day${prevDaysCount === 1 ? '' : 's'}`;
  const pctNote = (pct: number | null | undefined) => {
    if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) return null;
    // The RPC rounds to one decimal; rounding again here means a hand-rolled
    // caller cannot push 33.33333333333333% into a 93px tile.
    const v = Math.round(Number(pct) * 10) / 10;
    const cls = v > 0 ? 'sc-ink--green' : v < 0 ? 'sc-ink--red' : 'sc-ink--muted';
    return (
      <span
        className={`${styles.delta} ${cls}`}
        title={prevRange ? `Previous Period ${prevWindowLabel}` : undefined}
      >
        {v > 0 ? '+' : ''}
        {/* prevRange, not `preset`: the preset flips the instant the button is
            tapped while the snapshot is still the old window, so this read
            "Vs Prev 1d" over a 14-day comparison for the whole fetch. */}
        {`${v}% Vs Prev ${prevDays}`}
      </span>
    );
  };

  const absNote = (abs: number | null | undefined) => {
    if (abs === null || abs === undefined || !Number.isFinite(Number(abs))) return null;
    const v = Number(abs);
    const cls = v > 0 ? 'sc-ink--green' : v < 0 ? 'sc-ink--red' : 'sc-ink--muted';
    return (
      <span
        className={`${styles.delta} ${cls}`}
        title={prevRange ? `Previous Period ${prevWindowLabel}` : undefined}
      >
        {v > 0 ? '+' : ''}
        {`${money(v)} Vs Prev ${prevDays}`}
      </span>
    );
  };

  if (isHydrating && !user) {
    return (
      <div className={styles.page}>
        <SpadeConsole
          eyebrow="Club Intelligence"
          title="Opening Club Data"
          pill="Checking"
          pillInk="blue"
          crest="flat"
          family="spade"
          foot="foot"
          className={styles.console}
          aria-busy="true"
        >
          <p className={`sc-copy ${styles.note}`} role="status">
            Restoring Your Verified Club Access.
          </p>
        </SpadeConsole>
      </div>
    );
  }
  if (!user) {
    return (
      <div className={styles.page}>
        <SpadeConsole
          eyebrow="Permission Gate"
          title="Sign In To View Club Data"
          pill="Restricted"
          pillInk="red"
          crest="flat"
          family="shark"
          foot="plates"
          className={styles.console}
          plates={{
            primary: { label: 'Go Back', onClick: () => navigate('/') },
          }}
        >
          <p className={`sc-copy ${styles.note}`}>
            Financial And Player Analytics Are Restricted To Authenticated Club Operators.
          </p>
        </SpadeConsole>
      </div>
    );
  }
  if (!clubParam) {
    /* Dan 2026-08-25: the footer stays on this state deliberately. Landing on
       "No Club Selected" with no navigation is a dead end - the bar is the way
       out, and it can resolve a club of its own even when the route gave none. */
    return (
      <div className={styles.page}>
        <SpadeConsole
          eyebrow="Club Context Required"
          title="Choose A Club To View Its Data"
          pill="Choose Club"
          pillInk="gold"
          crest="spade"
          family="spade"
          className={styles.console}
          plates={{
            secondary: { label: 'Find Clubs', onClick: () => navigate('/search') },
            primary: { label: 'Return To Arena', onClick: () => navigate('/') },
          }}
        >
          <p className={`sc-copy ${styles.note}`}>
            Revenue, Rake, Player Results, And Union Invoices Belong To A Specific Club. Open Club
            Data From That Club's Operations Menu.
          </p>
        </SpadeConsole>
      </div>
    );
  }

  const syncing = loading && !snapshot;
  /* What the Games list shows. "empty" needs a verified payload with zero
     rows; no payload and no request in flight is "unavailable", never an
     empty list (clubDataReadOutcome.ts, CLAUDE.md 10.86 rule 1). */
  const gamesListView = clubDataListState({
    loading,
    error,
    rowCount: snapshot ? snapshot.rows.length : null,
  });
  /* A failed first read used to sit under a green "Live Club Ledger" lamp:
     ledgerSource stays 'cold' on an error, and cold read as live. */
  const failed = !snapshot && gamesListView === 'unavailable';
  const statusWord = syncing
    ? 'Syncing'
    : failed
      ? 'Offline'
      : ledgerSource === 'cached'
        ? 'Cached'
        : ledgerSource === 'degraded'
          ? 'Delayed'
          : 'Live';
  const statusInk: ConsoleInk = syncing
    ? 'blue'
    : failed
      ? 'red'
      : ledgerSource === 'cached'
        ? 'gold'
        : ledgerSource === 'degraded'
          ? 'red'
          : 'green';
  const statusLine = syncing
    ? 'Synchronizing Ledger'
    : failed
      ? 'Ledger Unavailable'
      : ledgerSource === 'cached'
        ? 'Recent Verified Snapshot'
        : ledgerSource === 'degraded'
          ? 'Live Refresh Delayed'
          : 'Live Club Ledger';
  const clubLabel = clubName ? titleCase(clubName) : '';
  const invoicePill = latestInvoice
    ? latestInvoice.overdue
      ? 'Overdue'
      : invoiceStatusLabel(latestInvoice.status)
    : 'Unavailable';
  const invoicePillInk: ConsoleInk = latestInvoice
    ? latestInvoice.overdue
      ? 'red'
      : latestInvoice.status === 'paid'
        ? 'green'
        : 'gold'
    : 'muted';
  const ledgerPill =
    tab === 'games'
      ? snapshot
        ? `${compactChips(snapshot.row_count)} Games`
        : undefined
      : players
        ? `${compactChips(players.player_count)} Players`
        : undefined;

  return (
    <div
      className={`${styles.page} arena-workspace ${styles.simple}`}
      data-page="club-data"
      data-inline-report={inline || undefined}
      data-club-data-mode="simple"
      data-report-tools={reportToolsOpen ? 'open' : 'closed'}
    >
      {sourceRow?.key === gameScopeKey && clubUuid && (
        <ClubDataSourceDetails
          row={sourceRow.row}
          clubId={clubUuid}
          start={startDate}
          end={endDate}
          onClose={() => setSourceRow(null)}
        />
      )}
      {!inline && (
        <>
          <ArenaWorkspaceHeader area="data" title="Club Data" context={clubLabel} />
          <header className={styles.simpleHeader}>
            <button
              type="button"
              className={styles.word}
              onClick={() => navigate(-1)}
              aria-label="Go Back To Club"
            >
              Back
            </button>

            <div className="arena-switch">
              <button
                type="button"
                aria-controls="club-report-details club-report-ledger-tools"
                aria-expanded={reportToolsOpen}
                onClick={() => setReportToolsOpen(!reportToolsOpen)}
              >
                Report Tools
              </button>
            </div>
          </header>
        </>
      )}
      {!reportToolsOpen && (
        <div className={styles.simpleStatus}>
          <span role="status">{statusLine}</span>
          <button
            type="button"
            className={styles.word}
            onClick={() => void refreshAll()}
            disabled={manualRefreshing || !clubUuid || isHydrating}
            aria-label="Refresh Simple Club Data"
          >
            {manualRefreshing ? 'Refreshing' : 'Refresh'}
          </button>
          {exporting && (
            <button type="button" className={styles.word} onClick={cancelExport}>
              Cancel Export
            </button>
          )}
          {exportNote && <p role="status">{exportNote}</p>}
        </div>
      )}
      <div className={styles.srOnly} role="status" aria-live="polite" aria-atomic="true">
        {refreshNote ||
          exportNote ||
          (exportProgress?.stage === 'preparing'
            ? 'Preparing Complete Export.'
            : exportProgress?.total !== null && exportProgress
              ? `Exporting ${compactInt(exportProgress.loaded)} Of ${compactInt(exportProgress.total)} Rows.`
              : '')}
      </div>

      {/* ── Club pulse: the reporting window and the headline figures ──── */}
      <SpadeConsole
        eyebrow="Performance Ledger"
        title="Club Pulse"
        titleId="club-data-pulse-title"
        pill={
          loading
            ? 'Syncing'
            : !snapshot
              ? 'Unavailable'
              : ledgerSource === 'cached'
                ? 'Cached'
                : ledgerSource === 'degraded'
                  ? 'Delayed'
                  : 'Live'
        }
        pillInk={
          loading
            ? 'blue'
            : !snapshot
              ? 'red'
              : ledgerSource === 'cached'
                ? 'gold'
                : ledgerSource === 'degraded'
                  ? 'red'
                  : 'green'
        }
        crest="spade"
        family="spade"
        foot="foot"
        className={styles.console}
        aria-labelledby="club-data-pulse-title"
      >
        <section className={styles.block} aria-label="Reporting Period">
          <span className={`sc-label sc-ink--blue ${styles.blockLabel}`}>Reporting Window</span>
          <div className={styles.rangeBar}>
            <button
              type="button"
              className={`${styles.word} ${styles.arrow} sc-ink--white`}
              onClick={() => shiftRange(-1)}
              aria-label="Previous Period"
              disabled={
                addCalendarDays(startDate, -clubDataRangeDays(startDate, endDate)) <
                clubDataOldestDay(clubDataDayOn('pacific'))
              }
            >
              Prev
            </button>
            <button
              type="button"
              className={`${styles.word} sc-ink--silver ${styles.rangeChip}`}
              aria-label="Select Date Range"
              aria-expanded={editingDates}
              onClick={() => setEditingDates(true)}
            >
              <span>{windowLabel}</span>
              <span className={`sc-label sc-ink--blue ${styles.rangeTz}`}>
                {CLUB_DATA_ZONE_LABEL}
              </span>
            </button>
            <button
              type="button"
              className={`${styles.word} ${styles.arrow} sc-ink--white`}
              onClick={() => shiftRange(1)}
              disabled={isToday}
              aria-label="Next Period"
            >
              Next
            </button>
          </div>

          {reportRangeError && (
            <p role="alert" className={styles.note}>
              {reportRangeError}
            </p>
          )}
          <ClubDataReportGuide
            start={startDate}
            end={endDate}
            basis={answerBasis}
            union={unionBasis}
          />

          {editingDates && (
            <ClubDataRangeCalendar
              start={startDate}
              end={endDate}
              today={clubDataDayOn(dayBasis)}
              zoneLabel={
                answerBasis === 'accounting'
                  ? 'Pacific Accounting Dates'
                  : answerBasis === 'pacific'
                    ? 'Pacific Calendar Dates'
                    : 'Chicago Calendar Dates'
              }
              onClose={() => setEditingDates(false)}
              onApply={(first, last) => {
                selectReportDates(first, last);
                setEditingDates(false);
              }}
            />
          )}
          <DataHelpTip alert={Boolean(notices.incomplete)}>
            <p>{clubDataDayRule(answerBasis)}.</p>
            {snapshot && answerBasis === 'accounting' && <p>{UNION_BASIS_DEFINITIONS}</p>}
            {unionBasis && (
              <p>
                Unfinished MTT Entries Are Buy-Ins For MTTs Not Yet Finished, Included In Total
                Winnings. On The Felt Now Is Not Added To Total Winnings.
              </p>
            )}
            {notices.provisional && <p role="status">{notices.provisional}</p>}
            {notices.incomplete && (
              <p className="sc-ink--red" role="alert">
                {notices.incomplete}
              </p>
            )}
          </DataHelpTip>
          {/* role="group" + aria-pressed, not a tablist. These control no tabpanel,
          and the stakes row is a TOGGLE - tapping the active chip clears it,
          which is impossible for a tab and leaves a tablist with nothing
          selected. A screen reader was told "tab 3 of 6" for a filter. */}
          <div className={styles.words} role="group" aria-label="Date Range">
            {(reportToolsOpen
              ? CLUB_DATA_PRESETS
              : CLUB_DATA_PRESETS.filter((p) => p <= 14 || p === preset)
            ).map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={customStart === null && preset === p}
                className={`${styles.word} ${customStart === null && preset === p ? 'sc-ink--white' : 'sc-ink--muted'}`}
                onClick={() => {
                  selectReportDates(null, clubDataDayOn(dayBasisRef.current), p);
                }}
              >
                {p === 1 ? '1 Day' : `${p} Days`}
              </button>
            ))}
          </div>
        </section>

        {/* ZEROS ARE A LIE ON THIS PAGE (Dan 2026-08-25).
          money(undefined) is "0", so any failed RPC - an authz refusal, a
          timeout, a shapeless payload - painted "Games 0, Total Winnings 0.00,
          Fee 0.00" in confident green with the real message buried in the list
          below. On the screen that answers "what do I owe the union", a zero
          has to mean zero. Dashes while there is no snapshot to read. */}
        <dl className={styles.rows} aria-busy={loading} aria-label="Club Performance Summary">
          <div className={`${styles.dataRow} ${styles.figureRow}`}>
            <dt className={`sc-label sc-ink--blue ${styles.dataLabel}`}>Games</dt>
            <dd className={`sc-ink--silver ${styles.figure}`}>
              {summary ? compactChips(summary.games) : NO_VALUE}
            </dd>
            {summary && <dd className={styles.figureMeta}>{pctNote(delta?.games_pct)}</dd>}
          </div>
          <div className={`${styles.dataRow} ${styles.figureRow}`}>
            <dt className={`sc-label sc-ink--blue ${styles.dataLabel}`}>Total Winnings</dt>
            <dd
              className={`${styles.figure} ${summary && Number(summary.total_winnings) < 0 ? 'sc-ink--red' : 'sc-ink--green'}`}
            >
              {summary ? money(summary.total_winnings) : NO_VALUE}
            </dd>
            {summary && <dd className={styles.figureMeta}>{absNote(delta?.winnings_abs)}</dd>}
            {summary && unionBasis && typeof summary.on_felt === 'number' && (
              <dd className={`sc-ink--muted ${styles.figureMeta}`}>
                On The Felt Now {money(summary.on_felt)}
              </dd>
            )}
          </div>
          <div className={`${styles.dataRow} ${styles.figureRow}`}>
            <dt className={`sc-label sc-ink--blue ${styles.dataLabel}`}>MTT Winnings</dt>
            <dd
              className={`${styles.figure} ${summary && Number(summary.mtt_winnings) < 0 ? 'sc-ink--red' : 'sc-ink--green'}`}
            >
              {summary ? money(summary.mtt_winnings) : NO_VALUE}
            </dd>
            {summary &&
              summary.running_mtt_entries !== undefined &&
              Number.isFinite(Number(summary.running_mtt_entries)) && (
                <dd className={`sc-ink--muted ${styles.figureMeta}`}>
                  Unfinished MTT Entries {money(summary.running_mtt_entries)}
                </dd>
              )}
          </div>
          <div className={`${styles.dataRow} ${styles.figureRow}`}>
            <dt className={`sc-label sc-ink--blue ${styles.dataLabel}`}>Fee</dt>
            <dd className={`sc-ink--silver ${styles.figure}`}>
              {summary ? money(summary.fee) : NO_VALUE}
            </dd>
            {/* cash_fee and mtt_fee are already in the payload and rendered
              nowhere. Cash rake is a percentage of pots; MTT fee is a fixed cut
              of buy-ins. Blending them into one number meant an owner deciding
              "more tournaments or more cash tables" could not answer it from
              the page that exists to answer it. Dan 2026-08-25. */}
            {summary &&
              Number.isFinite(Number(summary.cash_fee)) &&
              Number.isFinite(Number(summary.mtt_fee)) && (
                <dd className={`sc-ink--muted ${styles.figureMeta}`}>
                  {money(summary.cash_fee)} Cash -{' '}
                  {money(summary.tournament_fee ?? summary.mtt_fee)} Tournaments
                </dd>
              )}
            {summary && <dd className={styles.figureMeta}>{pctNote(delta?.fee_pct)}</dd>}
          </div>
        </dl>

        {/* The tiles are filtered by the game/stakes/search chips, which are only
          RENDERED on the Games tab. Switching to Players left Omaha-only totals
          sitting above a whole-club per-player breakdown with nothing saying
          so. Say so. */}
        {snapshot && (
          <ClubDataReconciliation
            basis={snapshot.accounting_basis}
            coverage={snapshot.accounting_coverage}
            range={snapshot.range}
            reconciliation={summary?.reconciliation}
            generatedAt={snapshot.generated_at}
            onGames={() => openReportBreakdown('games')}
            onPlayers={() => openReportBreakdown('players')}
            onHistory={
              latestInvoice
                ? () => {
                    if (!inline) setReportToolsOpen(true);
                    setShowInvoiceDetail(true);
                    setShowInvoiceHistory(true);
                    requestAnimationFrame(() =>
                      document.getElementById('club-data-statement')?.focus()
                    );
                  }
                : undefined
            }
          />
        )}
        {summary && filtersActive && (
          <p className={`sc-copy ${styles.note}`} role="status">
            These Totals Are Filtered{game !== 'ALL' ? ` - ${titleCase(game)}` : ''}
            {stakes !== 'ALL' ? ` - ${titleCase(stakes)}` : ''}
            {search ? ` - "${titleCase(search)}"` : ''}.
            {tab === 'players' ? ' The Player Breakdown Below Is Not.' : ''}
          </p>
        )}
      </SpadeConsole>

      <div id="club-report-details" className={styles.advancedOnly} hidden={!reportToolsOpen}>
        {/* ── The union statement ────────────────────────────────────────── */}
        {(latestInvoice || invoicesError) && (
          <SpadeConsole
            eyebrow={unionOwesClub ? 'Union Owes You' : 'Weekly Square-Up'}
            title="Union Statement"
            titleId="club-data-statement-title"
            id="club-data-statement"
            tabIndex={-1}
            pill={invoicePill}
            pillInk={invoicePillInk}
            crest="flat"
            family="spade"
            foot="foot"
            className={styles.console}
            aria-labelledby="club-data-statement-title"
            aria-busy={invoicesLoading}
          >
            {invoicesError && (
              <div className={styles.stateRow} role="alert">
                <span className={`sc-copy sc-ink--red ${styles.stateCopy}`}>
                  {invoicesError}
                  {latestInvoice ? ' Showing The Last Verified Statement.' : ''}
                </span>
                <button
                  type="button"
                  className={`${styles.word} sc-ink--white`}
                  onClick={() => void loadInvoices()}
                  disabled={invoicesLoading}
                >
                  {invoicesLoading ? 'Refreshing' : 'Try Again'}
                </button>
              </div>
            )}

            {latestInvoice && (
              <>
                <div className={styles.rows}>
                  {/* `direction` was read for the LABEL and ignored by the styling, so
                   an invoice where the union owes the club rendered in the red that
                   means "you owe", above a bare unsigned figure. Direction decides
                   the colour and the sign; status only decides whether it is settled. */}
                  <div className={`${styles.dataRow} ${styles.figureRow}`}>
                    <span className={`sc-label sc-ink--blue ${styles.dataLabel}`}>
                      {collection && latestInvoice.outstanding === 0
                        ? 'Remaining Balance'
                        : unionOwesClub
                          ? 'Owed To You'
                          : 'You Owe'}
                    </span>
                    <span
                      className={`${styles.figure} ${styles.figureBig} ${
                        latestInvoice.status === 'paid'
                          ? 'sc-ink--silver'
                          : unionOwesClub
                            ? 'sc-ink--green'
                            : Number(latestInvoice.amount) > 0
                              ? 'sc-ink--red'
                              : 'sc-ink--silver'
                      }`}
                    >
                      {collection && latestInvoice.outstanding === 0
                        ? ''
                        : unionOwesClub
                          ? '+'
                          : Number(latestInvoice.amount) > 0
                            ? '-'
                            : ''}
                      {money(
                        collection
                          ? latestInvoice.outstanding
                          : Math.abs(Number(latestInvoice.amount) || 0)
                      )}
                    </span>
                  </div>
                  <div className={styles.dataRow}>
                    <span className={`sc-label sc-ink--blue ${styles.dataLabel}`}>Period</span>
                    <span className={`sc-ink--silver ${styles.dataValue}`}>
                      {latestInvoice.period_start && latestInvoice.period_end
                        ? `${chicagoBoundaryStamp(latestInvoice.period_start)} To ${chicagoBoundaryStamp(latestInvoice.period_end)} ${CLUB_DATA_ZONE_LABEL}`
                        : 'Unknown'}
                    </span>
                  </div>
                  {latestInvoice.due_at && (
                    <div className={styles.dataRow}>
                      <span className={`sc-label sc-ink--blue ${styles.dataLabel}`}>Due</span>
                      <span className={`sc-ink--silver ${styles.dataValue}`}>
                        {chicagoBoundaryStamp(latestInvoice.due_at)} {CLUB_DATA_ZONE_LABEL}
                      </span>
                    </div>
                  )}
                  {latestInvoice.status && (
                    <div className={styles.dataRow}>
                      <span className={`sc-label sc-ink--blue ${styles.dataLabel}`}>Status</span>
                      <span className={`sc-ink--silver ${styles.dataValue}`}>
                        {invoiceStatusLabel(latestInvoice.status)}
                      </span>
                    </div>
                  )}
                  {/* PHASE 6 (2026-09-04): ca_club_union_invoices has computed
                   `overdue`, `paid_total` and `outstanding` since it was written
                   and this card rendered none of them, so the one question an
                   owner opens a statement to answer - how much of this is still
                   owed, and is it late - was on the wire and not on the screen.
                   Paid is only shown once something has been paid; outstanding is
                   shown whenever the statement is not settled. */}
                  {latestInvoice.overdue && (
                    <div className={styles.dataRow}>
                      <span className={`sc-label sc-ink--red ${styles.dataLabel}`}>Overdue</span>
                      <span className={`sc-ink--red ${styles.dataValue}`}>
                        {latestInvoice.due_at
                          ? `Since ${String(latestInvoice.due_at).slice(0, 10)}`
                          : 'Past Due'}
                      </span>
                    </div>
                  )}
                  {Number(latestInvoice.paid_total) > 0 && (
                    <div className={styles.dataRow}>
                      <span className={`sc-label sc-ink--blue ${styles.dataLabel}`}>Paid</span>
                      <span className={`sc-ink--green ${styles.dataValue}`}>
                        {money(Number(latestInvoice.paid_total))}
                      </span>
                    </div>
                  )}
                  {latestInvoice.status !== 'paid' && Number(latestInvoice.outstanding) > 0 && (
                    <div className={styles.dataRow}>
                      <span className={`sc-label sc-ink--blue ${styles.dataLabel}`}>
                        Outstanding
                      </span>
                      <span className={`sc-ink--gold ${styles.dataValue}`}>
                        {money(Number(latestInvoice.outstanding))}
                      </span>
                    </div>
                  )}
                </div>

                {showInvoiceDetail && latestInvoice.breakdown && (
                  <div className={styles.rows} id="club-data-invoice-detail">
                    <span className={`sc-label sc-ink--blue ${styles.blockLabel}`}>
                      Statement Detail
                    </span>
                    <p className="sc-copy">
                      {collection
                        ? 'The Weekly Invoice Includes Player Win/Loss And Club Rakeback. Advances Apply At Issue.'
                        : 'Negative Player Net Loss Means Players Won. Full Weekly Net Is A Summary, Not An Additional Payment Request. The Unpaid Balance Follows The Statement Direction.'}
                    </p>
                    {[
                      // The figures come from the invoice; the percentages used to be
                      // literals, so any club on a non-standard deal got a label that
                      // contradicted its own numbers. Derive them or omit them.
                      ['Rake Generated', latestInvoice.breakdown.rake_generated],
                      [
                        `Your Rakeback${splitPct(latestInvoice.breakdown.rakeback_due, latestInvoice.breakdown.rake_generated)}`,
                        latestInvoice.breakdown.rakeback_due,
                      ],
                      [
                        `Union Fee Kept${splitPct(latestInvoice.breakdown.union_fee_kept, latestInvoice.breakdown.rake_generated)}`,
                        latestInvoice.breakdown.union_fee_kept,
                      ],
                      ['Player Win/Loss', latestInvoice.breakdown.players_won],
                      ['Cash Player Net Loss', weeklyPlayerResults?.cash_net_loss ?? null],
                      [
                        'Tournament Player Net Loss',
                        weeklyPlayerResults?.tournament_net_loss ?? null,
                      ],
                      ['Total Player Net Loss', weeklyPlayerResults?.total_net_loss ?? null],
                      ['Less Club Rakeback Credit', weeklyPlayerResults?.rakeback_credit ?? null],
                      ['ECO Charge Or Credit', weeklyPlayerResults?.eco_charge ?? null],
                      [
                        collection
                          ? 'Weekly Activity Including ECO (Informational)'
                          : 'Full Weekly Net (Positive Club Owes)',
                        weeklyPlayerResults?.weekly_net_due_to_union ?? null,
                      ],
                      ...(collection
                        ? [
                            [
                              'Player Result After Rakeback (Positive Club Owes)',
                              collection.net_before_advances,
                            ],
                            [
                              'Invoice At Issue After Advances (Positive Club Owes)',
                              collection.net_after_advances,
                            ],
                          ]
                        : []),
                      ['Remaining Unpaid Balance', latestInvoice.outstanding],
                      ['Settled In Chips', latestInvoice.breakdown.settled_in_chips],
                      ['Combined ECO Adjustment', latestInvoice.breakdown.eco_amount],
                      ...unionEcoRows(latestInvoice.breakdown),
                      ...(unionEcoComponents(latestInvoice.breakdown) || []).map((eco) => [
                        `${eco.activity === 'cash' ? 'Cash' : 'Tournament'} ECO Base (${(eco.rate * 100).toFixed(1)}%)`,
                        eco.base,
                      ]),
                      ['Payments Received', latestInvoice.breakdown.presettled],
                    ].map(([label, value]) => (
                      <div className={styles.dataRow} key={String(label)}>
                        <span className={`sc-copy ${styles.lineLabel}`}>{String(label)}</span>
                        {/* money(Number('n/a')) is NaN, and NaN is falsy, so a corrupt
                          line item printed as a real zero. Show that it is missing. */}
                        <span className={`sc-ink--silver ${styles.dataValue}`}>
                          {value !== null && value !== undefined && Number.isFinite(Number(value))
                            ? money(Number(value))
                            : NO_VALUE}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {showInvoiceHistory && olderInvoices.length > 0 && (
                  <div className={styles.rows} id="club-data-invoice-history">
                    <span className={`sc-label sc-ink--blue ${styles.blockLabel}`}>
                      Earlier Statements
                    </span>
                    {olderInvoices.map((inv) => (
                      <div className={styles.dataRow} key={inv.invoice_id}>
                        <span className={`sc-copy ${styles.lineLabel}`}>
                          {inv.period_start && inv.period_end
                            ? `${chicagoBoundaryStamp(inv.period_start)} To ${chicagoBoundaryStamp(inv.period_end)}`
                            : 'Unknown'}
                        </span>
                        <span
                          className={`${inv.direction === 'union owes club' ? 'sc-ink--green' : 'sc-ink--silver'} ${styles.dataValue}`}
                        >
                          {inv.direction === 'union owes club' ? '+' : '-'}
                          {Number.isFinite(Number(inv.amount))
                            ? money(Math.abs(Number(inv.amount)))
                            : NO_VALUE}
                          {inv.status ? ` - ${invoiceStatusLabel(inv.status)}` : ''}
                          {inv.overdue ? ' - Overdue' : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div className={styles.words}>
                  <button
                    type="button"
                    className={`${styles.word} ${latestInvoice.breakdown ? 'sc-ink--white' : 'sc-ink--muted'}`}
                    onClick={() => setShowInvoiceDetail((v) => !v)}
                    disabled={!latestInvoice.breakdown}
                    title={latestInvoice.breakdown ? undefined : 'No Line Detail On This Statement'}
                    aria-expanded={latestInvoice.breakdown ? showInvoiceDetail : undefined}
                    aria-controls={latestInvoice.breakdown ? 'club-data-invoice-detail' : undefined}
                  >
                    {!latestInvoice.breakdown
                      ? 'No Statement Detail'
                      : showInvoiceDetail
                        ? 'Hide Statement'
                        : 'View Statement'}
                  </button>
                  {olderInvoices.length > 0 && (
                    <button
                      type="button"
                      className={`${styles.word} sc-ink--white`}
                      onClick={() => setShowInvoiceHistory((v) => !v)}
                      aria-expanded={showInvoiceHistory}
                      aria-controls="club-data-invoice-history"
                    >
                      {showInvoiceHistory
                        ? 'Hide Earlier Statements'
                        : `Earlier Statements (${olderInvoices.length})`}
                    </button>
                  )}
                </div>
              </>
            )}
          </SpadeConsole>
        )}

        {/* ── The ledger: games and players ──────────────────────────────── */}
      </div>
      {/* HIT AND RUN (owner 2026-11-06): members owing hands before leaving. */}
      <div id="club-report-ledger-tools" className={styles.advancedOnly} hidden={!reportToolsOpen}>
        {/* ── The ledger head: status, the two page actions, the export notes ── */}
        <SpadeConsole
          eyebrow={clubLabel || 'Club Intelligence'}
          title="Report Status"
          titleId="club-data-title"
          pill={statusWord}
          pillInk={statusInk}
          crest="spade"
          family="spade"
          className={styles.console}
          aria-labelledby="club-data-title"
          plates={{
            secondary: {
              label: manualRefreshing ? 'Refreshing' : 'Refresh',
              onClick: () => void refreshAll(),
              disabled: manualRefreshing || !clubUuid || isHydrating,
              'aria-label': 'Refresh Club Ledger',
            },
            primary: {
              label: exporting ? 'Cancel Export' : 'Export CSV',
              ink: exporting ? 'red' : 'white',
              onClick: () => {
                if (exporting) cancelExport();
                else void exportCsv();
              },
              disabled:
                !exporting &&
                (tab === 'players' ? !sortedPlayers.length || !snapshot : !snapshot?.rows?.length),
              'aria-label': exporting ? 'Cancel CSV Export' : 'Export As CSV',
              title: exporting ? 'Cancel CSV Export' : 'Export As CSV',
            },
          }}
        >
          <div className={styles.headRow}>
            <button
              type="button"
              className={`${styles.word} sc-ink--muted`}
              onClick={onClose ?? (() => navigate(-1))}
              aria-label="Go Back"
            >
              Back
            </button>
            <span className={`${styles.statusLine} sc-ink--${statusInk}`} aria-live="polite">
              <span className={styles.statusLight} aria-hidden="true" />
              <span>{statusLine}</span>
            </span>
          </div>
          <div className={styles.rows}>
            <div className={styles.dataRow}>
              <span className={`sc-label sc-ink--blue ${styles.dataLabel}`}>Cash Updated</span>
              <span className={`sc-ink--silver ${styles.dataValue}`}>
                {snapshot?.data_updated_at
                  ? zonedTime(snapshot.data_updated_at)
                  : loading
                    ? 'Loading Live Records'
                    : 'Live Records Ready'}
              </span>
            </div>
          </div>
          {(ledgerSource === 'cached' || ledgerSource === 'degraded') && snapshot && (
            <p className={`sc-copy ${styles.note}`} role="status">
              {ledgerSource === 'cached'
                ? 'Showing A Recent Verified Snapshot While Live Numbers Refresh.'
                : 'Live Refresh Is Delayed. Showing The Last Verified Snapshot And Retrying Automatically.'}
            </p>
          )}
          {exportNote && (
            <p className={`sc-copy ${styles.note}`} role="status">
              {exportNote}
            </p>
          )}
          {exportProgress && (
            <p className={`sc-copy ${styles.note}`} role="status" aria-live="polite">
              {exportProgress.stage === 'preparing'
                ? 'Preparing An Exact Snapshot For Export...'
                : `Downloading ${compactInt(exportProgress.loaded)} Of ${compactInt(exportProgress.total)} Rows...`}
            </p>
          )}
        </SpadeConsole>

        {/* Rake production and invoice results retain their own financial
          definitions, while this Data panel shares the Pacific date window. */}
        {clubUuid && unionBasis && (
          <DataHelpTip label="About Agent Rake Production">
            <p data-testid="rake-snapshot-basis">{AGENT_RAKE_PRODUCTION_NOTE}</p>
          </DataHelpTip>
        )}
        {clubUuid && !reportRangeError && (
          <RakeSnapshotPanel
            reportBasis="pacific"
            reportRange={{ start: startDate, end: endDate }}
            unframed
            clubId={clubUuid}
            userId={userId}
            scopes={rakeScopes}
            active={reportToolsOpen && !reportRangeError}
            refreshToken={rakeRefreshKey}
          />
        )}

        {clubUuid && <ClubRakebackVerifiedSoFar clubId={clubUuid} />}

        {/* ── Data integrity ─────────────────────────────────────────────── */}
        <SpadeConsole
          eyebrow="Operator Trust Layer"
          title="Data Integrity"
          titleId="club-data-integrity-title"
          pill={!snapshot ? 'Checking' : integrityNeedsAttention ? 'Recovery Active' : 'Verified'}
          pillInk={!snapshot ? 'muted' : integrityNeedsAttention ? 'red' : 'green'}
          crest="flat"
          family="spade"
          foot="foot"
          className={`${styles.console} ${integrityNeedsAttention ? styles.integrityAttention : ''}`}
          aria-labelledby="club-data-integrity-title"
        >
          <dl className={styles.rows}>
            <div className={styles.dataRow}>
              <dt className={`sc-label sc-ink--blue ${styles.dataLabel}`}>Payload Checks</dt>
              <dd className={`sc-ink--silver ${styles.dataValue}`}>
                {integrity ? `${integrity.passed} / ${integrity.checks}` : NO_VALUE}
              </dd>
            </div>
            <div className={styles.dataRow}>
              <dt className={`sc-label sc-ink--blue ${styles.dataLabel}`}>Live Feeds</dt>
              <dd className={`sc-ink--silver ${styles.dataValue}`}>
                {realtimeEnabled ? `${liveFeedCount} / ${REALTIME_FEED_COUNT}` : 'Standby'}
              </dd>
            </div>
            <div className={styles.dataRow}>
              <dt className={`sc-label sc-ink--blue ${styles.dataLabel}`}>Last Verified</dt>
              <dd className={`sc-ink--silver ${styles.dataValue}`}>
                {lastVerifiedAt ? formatClubDataAge(telemetryClock - lastVerifiedAt) : 'Checking'}
              </dd>
            </div>
            <div className={styles.dataRow}>
              <dt className={`sc-label sc-ink--blue ${styles.dataLabel}`}>Ledger Read</dt>
              <dd className={`sc-ink--silver ${styles.dataValue}`}>
                {lastRequestMs === null ? 'Checking' : `${lastRequestMs.toLocaleString()}ms`}
              </dd>
            </div>
          </dl>
          <p className={`sc-copy ${styles.note}`}>
            {integrity?.issues.length
              ? `${integrity.issues.length} Integrity Check${integrity.issues.length === 1 ? '' : 's'} Need Review. Verified Rows Stay Visible While Recovery Runs.`
              : liveFeedCount < REALTIME_FEED_COUNT && realtimeEnabled
                ? 'The 60-Second Verified Poll Remains Active While Live Feeds Reconnect.'
                : 'Internal Totals Reconcile. Live Invalidations And The 60-Second Verified Poll Are Active.'}
          </p>
          {integrity?.issues.length ? (
            <ul className={`sc-copy ${styles.issues}`}>
              {integrity.issues.map((issue) => (
                <li key={issue}>{titleCase(issue)}</li>
              ))}
            </ul>
          ) : null}
        </SpadeConsole>
      </div>
      <ClubHitRunPanel clubId={clubUuid} className={styles.console} />
      <SpadeConsole
        eyebrow="Games And Players"
        title="Ledger"
        titleId="club-data-ledger-title"
        pill={ledgerPill}
        pillInk="blue"
        crest="flat"
        family="spade"
        foot="foot"
        className={styles.console}
        aria-labelledby="club-data-ledger-title"
      >
        <div
          hidden={!reportToolsOpen}
          className={`${styles.words} ${styles.tabs}`}
          role="tablist"
          aria-label="View"
        >
          <button
            ref={gamesTabRef}
            type="button"
            role="tab"
            id="club-data-tab-games"
            aria-controls="club-data-panel-games"
            aria-selected={tab === 'games'}
            tabIndex={tab === 'games' ? 0 : -1}
            className={`${styles.word} ${styles.tab} ${tab === 'games' ? 'sc-ink--white' : 'sc-ink--muted'}`}
            onClick={() => setTab('games')}
            onKeyDown={onTabKeyDown}
          >
            Games
          </button>
          <button
            ref={playersTabRef}
            type="button"
            role="tab"
            id="club-data-tab-players"
            aria-controls="club-data-panel-players"
            aria-selected={tab === 'players'}
            tabIndex={tab === 'players' ? 0 : -1}
            className={`${styles.word} ${styles.tab} ${tab === 'players' ? 'sc-ink--white' : 'sc-ink--muted'}`}
            onClick={() => setTab('players')}
            onKeyDown={onTabKeyDown}
          >
            Players
          </button>
        </div>

        {tab === 'games' && (
          <div
            className={styles.panel}
            role={reportToolsOpen ? 'tabpanel' : 'region'}
            id="club-data-panel-games"
            aria-label={reportToolsOpen ? undefined : 'Games'}
            aria-labelledby={reportToolsOpen ? 'club-data-tab-games' : undefined}
            tabIndex={0}
          >
            <label className={styles.searchField}>
              <span className={styles.srOnly}>Search Games</span>
              <input
                id="club-data-search"
                className={`sc-ink--silver ${styles.searchInput}`}
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search Game, Creator ID Or Player ID"
              />
            </label>

            <div className={styles.words} role="group" aria-label="Game Type">
              {GAME_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  aria-pressed={game === f.id}
                  className={`${styles.word} ${game === f.id ? 'sc-ink--white' : 'sc-ink--muted'}`}
                  onClick={() => setGame(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {stakesApply && (
              <div className={styles.words} role="group" aria-label="Stakes">
                {STAKES_FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={stakes === f.id}
                    className={`${styles.word} ${stakes === f.id ? 'sc-ink--white' : 'sc-ink--muted'}`}
                    onClick={() => setStakes((cur) => (cur === f.id ? 'ALL' : f.id))}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            )}

            <div
              hidden={!reportToolsOpen}
              className={styles.words}
              role="group"
              aria-label="Sort Games"
            >
              {GAME_SORTS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={gameSort === option.id}
                  className={`${styles.word} ${gameSort === option.id ? 'sc-ink--white' : 'sc-ink--muted'}`}
                  onClick={() => setGameSort(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>

            {filtersActive && (
              <div className={styles.stateRow}>
                <span className={`sc-copy ${styles.stateCopy}`}>
                  {snapshot
                    ? `${compactInt(snapshot.row_count)} Matching Game${Number(snapshot.row_count) === 1 ? '' : 's'}`
                    : loading
                      ? 'Finding Matching Games'
                      : 'Matching Games Unavailable'}
                </span>
                <button
                  type="button"
                  className={`${styles.word} sc-ink--white`}
                  onClick={() => {
                    clearFilters();
                    setSearch('');
                  }}
                >
                  Reset Filters
                </button>
              </div>
            )}

            <div
              ref={gameVirtual.containerRef}
              className={`${styles.list} ${styles.virtualList}`}
              role={snapshot?.rows.length ? 'list' : undefined}
              aria-busy={loading}
              aria-label="Games"
              tabIndex={0}
            >
              {gamesListView === 'loading' && (
                <>
                  <span className={styles.srOnly} role="status">
                    Loading Games
                  </span>
                  <div className={styles.skeletonRow} aria-hidden="true" />
                  <div className={styles.skeletonRow} aria-hidden="true" />
                  <div className={styles.skeletonRow} aria-hidden="true" />
                </>
              )}

              {gamesListView === 'unavailable' && (
                <div className={styles.stateRow} role="alert">
                  <span className={`sc-copy sc-ink--red ${styles.stateCopy}`}>
                    {error || CLUB_GAMES_UNAVAILABLE_COPY}
                  </span>
                  <button
                    type="button"
                    className={`${styles.word} sc-ink--white`}
                    onClick={() => void load(true, true)}
                  >
                    Try Again
                  </button>
                </div>
              )}

              {gamesListView === 'empty' && (
                <p className={`sc-copy sc-copy--center ${styles.empty}`}>
                  No Games In This Period.
                </p>
              )}

              {!error && gameVirtual.paddingTop > 0 && (
                <div
                  className={styles.virtualSpacer}
                  aria-hidden="true"
                  style={{ height: gameVirtual.paddingTop }}
                />
              )}

              {!error &&
                gameVirtual.visibleItems.map((row, virtualIndex) => {
                  // Intl, not padStart (CLAUDE.md §5.5) - and padStart could not
                  // see an Invalid Date, so a malformed started_at rendered
                  // "NaN:NaN". en-GB + the Club Data zone gives the same 24h HH:MM
                  // and DD/MM this was hand-rolling, with the guard for free.
                  const started = row.started_at ? new Date(row.started_at) : null;
                  const validStart = started && Number.isFinite(started.getTime()) ? started : null;
                  const hhmm = validStart
                    ? validStart.toLocaleTimeString('en-GB', {
                        timeZone: CLUB_DATA_TIME_ZONE,
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : '--:--';
                  const ddmm = validStart
                    ? validStart.toLocaleDateString('en-GB', {
                        timeZone: CLUB_DATA_TIME_ZONE,
                        day: '2-digit',
                        month: '2-digit',
                      })
                    : '';
                  const hostLabel = gameHost || clubName || 'Club Name Unavailable';
                  const gameName = titleCase(row.name);

                  return (
                    <div
                      className={styles.row}
                      key={`${row.kind}-${row.id}`}
                      role="listitem"
                      aria-posinset={gameVirtual.startIndex + virtualIndex + 1}
                      aria-setsize={snapshot?.row_count}
                    >
                      <div className={styles.rowTime}>
                        <span className={`sc-ink--silver ${styles.rowTimeMain}`}>{hhmm}</span>
                        <span className={`sc-ink--muted ${styles.rowTimeSub}`}>{ddmm}</span>
                      </div>

                      <div className={styles.avatarWrap}>
                        <span
                          className={`sc-ink--silver ${styles.avatarFallback}`}
                          aria-hidden="true"
                        >
                          {hostLabel.slice(0, 1).toUpperCase()}
                        </span>
                        <span className={`sc-ink--muted ${styles.rowId}`} title={hostLabel}>
                          By {hostLabel}
                        </span>
                      </div>

                      <div className={styles.rowMain}>
                        <button
                          type="button"
                          className={`${styles.word} ${styles.rowName}`}
                          onClick={() => setSourceRow({ key: gameScopeKey, row })}
                          title="View Game Source"
                        >
                          {gameName}
                        </button>
                        <span className={styles.rowTags}>
                          {row.rake_percent !== null && (
                            <span className={`sc-label sc-ink--blue ${styles.tag}`}>
                              {Number(row.rake_percent)}%
                            </span>
                          )}
                          <span className={`sc-label sc-ink--blue ${styles.tag}`}>
                            {titleCase(row.kind === 'CASH' ? row.variant : row.kind)}
                          </span>
                        </span>
                        {row.blinds && (
                          <span className={`sc-ink--muted ${styles.rowSub}`}>
                            Blinds: {row.blinds}
                          </span>
                        )}
                        {!row.blinds && row.players > 0 && (
                          <span className={`sc-ink--muted ${styles.rowSub}`}>
                            {compactInt(row.players)} Players
                          </span>
                        )}
                      </div>

                      <div className={styles.rowFee}>
                        <span className={`sc-ink--silver ${styles.rowFeeValue}`}>
                          {money(row.fee)}
                        </span>
                        <span className={`sc-label sc-ink--blue ${styles.rowFeeLabel}`}>Fee</span>
                        <span
                          className={`${styles.rowWin} ${row.winnings < 0 ? 'sc-ink--red' : 'sc-ink--green'}`}
                        >
                          {money(row.winnings)}
                        </span>
                      </div>
                    </div>
                  );
                })}

              {!error && gameVirtual.paddingBottom > 0 && (
                <div
                  className={styles.virtualSpacer}
                  aria-hidden="true"
                  style={{ height: gameVirtual.paddingBottom }}
                />
              )}
            </div>

            {gamesPageError && (
              <div className={styles.stateRow} role="alert">
                <span className={`sc-copy sc-ink--red ${styles.stateCopy}`}>{gamesPageError}</span>
                <button
                  type="button"
                  className={`${styles.word} sc-ink--white`}
                  onClick={() => void loadMoreGames()}
                  disabled={gamesLoadingMore || loading}
                >
                  {gamesLoadingMore ? 'Loading' : 'Try Again'}
                </button>
              </div>
            )}

            {snapshot && !error && (gamesHasMore || gamesLoadingMore) && (
              <div className={styles.words}>
                <button
                  type="button"
                  className={`${styles.word} sc-ink--white`}
                  onClick={() => void loadMoreGames()}
                  disabled={gamesLoadingMore || loading}
                >
                  {gamesLoadingMore
                    ? 'Loading More Games'
                    : `Load More Games - ${compactInt(snapshot.rows.length)} Of ${compactInt(snapshot.row_count)}`}
                </button>
              </div>
            )}

            {snapshot && (
              <p className={`sc-copy ${styles.note}`}>
                {clubLabel ? `${clubLabel} - ` : ''}
                Loaded {compactInt(snapshot.rows.length)} Of {compactInt(snapshot.row_count)} Games
                {snapshot.data_updated_at
                  ? ` - Cash Data Updated ${zonedTime(snapshot.data_updated_at)}`
                  : ''}
              </p>
            )}
          </div>
        )}

        {tab === 'players' && (
          <div
            className={styles.panel}
            role="tabpanel"
            id="club-data-panel-players"
            aria-labelledby="club-data-tab-players"
            aria-busy={playersLoading}
            tabIndex={0}
          >
            <div className={styles.words} role="group" aria-label="Sort Players">
              {PLAYER_SORTS.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  aria-pressed={playerSort === o.id}
                  className={`${styles.word} ${playerSort === o.id ? 'sc-ink--white' : 'sc-ink--muted'}`}
                  onClick={() => setPlayerSort(o.id)}
                >
                  {o.label}
                </button>
              ))}
            </div>

            {playerTotals && (
              <div className={styles.totals}>
                <span className={`sc-ink--silver ${styles.totalsItem}`}>
                  {compactInt(playerTotals.players)} Players
                </span>
                <span
                  className={`${styles.totalsItem} ${Number(playerTotals.net) < 0 ? 'sc-ink--red' : 'sc-ink--green'}`}
                >
                  {money(playerTotals.net)} Net
                </span>
                <span className={`sc-ink--silver ${styles.totalsItem}`}>
                  {money(playerTotals.rake)} {unionBasis ? 'Fee' : 'Rake'}
                </span>
              </div>
            )}

            <div
              ref={playerVirtual.containerRef}
              className={`${styles.list} ${styles.virtualList}`}
              role={sortedPlayers.length ? 'list' : undefined}
              aria-busy={playersLoading}
              aria-label="Players"
              tabIndex={0}
            >
              {playersLoading && !players && !playersError && (
                <>
                  <span className={styles.srOnly} role="status">
                    Loading Players
                  </span>
                  <div className={styles.skeletonRow} aria-hidden="true" />
                  <div className={styles.skeletonRow} aria-hidden="true" />
                  <div className={styles.skeletonRow} aria-hidden="true" />
                </>
              )}

              {playersError && (
                <div className={styles.stateRow} role="alert">
                  <span className={`sc-copy sc-ink--red ${styles.stateCopy}`}>{playersError}</span>
                  <button
                    type="button"
                    className={`${styles.word} sc-ink--white`}
                    onClick={() => void loadPlayers(true)}
                  >
                    Try Again
                  </button>
                </div>
              )}

              {!playersLoading && !playersError && players && sortedPlayers.length === 0 && (
                <p className={`sc-copy sc-copy--center ${styles.empty}`}>
                  No Player Activity In This Period.
                </p>
              )}

              {!playersError && playerVirtual.paddingTop > 0 && (
                <div
                  className={styles.virtualSpacer}
                  aria-hidden="true"
                  style={{ height: playerVirtual.paddingTop }}
                />
              )}

              {!playersError &&
                playerVirtual.visibleItems.map((pl, i) => {
                  const playerName = titleCase(pl.username);
                  return (
                    <div
                      className={styles.playerRow}
                      key={pl.user_id}
                      role="listitem"
                      aria-posinset={playerVirtual.startIndex + i + 1}
                      aria-setsize={players?.player_count}
                    >
                      <span className={`sc-ink--blue ${styles.playerRank}`}>
                        {playerVirtual.startIndex + i + 1}
                      </span>

                      <div className={styles.avatarWrap}>
                        {pl.avatar_url ? (
                          <img
                            className={styles.avatar}
                            src={sizedStorageUrl(pl.avatar_url, 40)}
                            alt=""
                            loading="lazy"
                            onError={(e) => {
                              e.currentTarget.onerror = null;
                              e.currentTarget.src = generateAvatarSvg(
                                pl.user_id,
                                pl.username || '?'
                              );
                            }}
                          />
                        ) : (
                          <span
                            className={`sc-ink--silver ${styles.avatarFallback}`}
                            aria-hidden="true"
                          >
                            {(pl.username || '?').slice(0, 1).toUpperCase()}
                          </span>
                        )}
                      </div>

                      <div className={styles.rowMain}>
                        <span className={`sc-ink--silver ${styles.rowName}`} title={playerName}>
                          {playerName}
                        </span>
                        <span className={`sc-ink--muted ${styles.rowSub}`}>
                          {compactInt(pl.hands)} Hands &middot; {money(pl.rake)}{' '}
                          {unionBasis ? 'Fee' : 'Rake'}
                        </span>
                      </div>

                      <div className={styles.rowFee}>
                        <span
                          className={`${styles.rowFeeValue} ${pl.net < 0 ? 'sc-ink--red' : 'sc-ink--green'}`}
                        >
                          {money(pl.net)}
                        </span>
                        <span className={`sc-label sc-ink--blue ${styles.rowFeeLabel}`}>Net</span>
                      </div>
                    </div>
                  );
                })}

              {!playersError && playerVirtual.paddingBottom > 0 && (
                <div
                  className={styles.virtualSpacer}
                  aria-hidden="true"
                  style={{ height: playerVirtual.paddingBottom }}
                />
              )}
            </div>

            {playersPageError && (
              <div className={styles.stateRow} role="alert">
                <span className={`sc-copy sc-ink--red ${styles.stateCopy}`}>
                  {playersPageError}
                </span>
                <button
                  type="button"
                  className={`${styles.word} sc-ink--white`}
                  onClick={() => void loadMorePlayers()}
                  disabled={playersLoadingMore || playersLoading}
                >
                  {playersLoadingMore ? 'Loading' : 'Try Again'}
                </button>
              </div>
            )}

            {players && !playersError && (playersHasMore || playersLoadingMore) && (
              <div className={styles.words}>
                <button
                  type="button"
                  className={`${styles.word} sc-ink--white`}
                  onClick={() => void loadMorePlayers()}
                  disabled={playersLoadingMore || playersLoading}
                >
                  {playersLoadingMore
                    ? 'Loading More Players'
                    : `Load More Players - ${compactInt(sortedPlayers.length)} Of ${compactInt(players.player_count)}`}
                </button>
              </div>
            )}

            {players && !playersError && (
              <DataHelpTip label="About These Player Figures">
                <p>
                  A Positive Net Means The Player Is Up.
                  {unionBasis
                    ? " Union Invoice Basis: Net Is The Player's Total Winnings And Fee Is The Rake Credited For The Player, In This Window."
                    : ''}
                  {(() => {
                    // Sliced, not compared raw: this is typed `string` and a
                    // timestamp would both fail the comparison - silently
                    // suppressing the caveat exactly when it matters - and print
                    // its time component into the sentence.
                    const through = String(players.rake_complete_through || '').slice(0, 10);
                    return through && through < endDate
                      ? ` Per-Player Rake Is Complete Through ${through}. Today's Rake Lands In Tomorrow's Rollup.`
                      : '';
                  })()}
                  {players.player_count > sortedPlayers.length
                    ? ` Loaded ${compactInt(sortedPlayers.length)} Of ${compactInt(players.player_count)} Players, Ordered By ${PLAYER_SORTS.find((option) => option.id === playerSort)?.label || 'Server Rank'}.`
                    : ''}
                </p>
              </DataHelpTip>
            )}
          </div>
        )}
      </SpadeConsole>
    </div>
  );
}
