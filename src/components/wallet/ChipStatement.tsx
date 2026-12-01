/**
 * CHIP STATEMENT - a player can audit their own chips (phase 7, roadmap 9.5).
 *
 * "A standard nobody outside the team can check is half a standard, and this
 *  is also the cheapest support tool on the platform: 'where did my chips go'
 *  answers itself. Same for a club operator and their treasury."
 *
 * One RPC, fn_ca_chip_statement_page, answers three things and this renders them:
 *
 *   1. THE BALANCE NOW, per club and in total (scope=player), or the club's
 *      treasury (scope=club_treasury).
 *   2. THE LEGS, both directions, newest first, from this account's point of
 *      view: what came in, what went out, from or to what. The surface this
 *      replaces on the wallet page asked chip_ledger only for legs where the
 *      player was `performed_by` or `to_entity_id`, so every chip that LEFT
 *      the player - buy-ins, entries, rebuys - was invisible.
 *   3. THE AUDIT. The platform reads every wallet against the journal nightly
 *      (fn_ca_ledger_replay -> ca_account_snapshots). This shows that reading
 *      and the arithmetic since it: balance at reading + in - out = expected,
 *      against the balance now. The three numbers are the same three the
 *      platform's own control uses; the player is not shown a friendlier
 *      version of the truth.
 *
 * HORSES ARE PLAYERS (CLAUDE.md 10.5). The RPC binds scope=player to
 * auth.uid() and has no horse branch; this component has none either.
 *
 * Mobile first: one column at 375px, the audit line wraps, every tap target
 * is 44px.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import TournamentPaymentStatus from '../tournament/TournamentPaymentStatus';
import { SpadeConsole as PaintedConsole } from '../console/SpadeConsole';
import { ClubPageSection } from '../club/ClubPageSection';
import { useAuthUser } from '../../hooks/useAuthUser';
import { useCashoutScope, useCashoutScopeKey } from '../../hooks/useCashoutScope';
import { supabase } from '../../lib/supabase';
import { isAuthzError } from '../../utils/clubDashboard';
import { reportError } from '../../utils/errorReporter';
import { compactChips } from '../../utils/format';
import { titleCase } from '../../utils/titleCase';
import './ChipStatement.css';
import { WEEKLY_RECEIPT_CATEGORIES, WeeklyRakebackReceipt } from './WeeklyRakebackReceipt';

/**
 * THE RIVETED MASTER PAINTS TWO PLATES IN EVERY STATE (launch audit D-08 /
 * R-02, 2026-10-09). It has no flat closing cap: `foot="foot"` still drew the
 * bolted plates, with nothing on them, under every statement. So each console
 * here gives both plates a job. Refresh re-reads the first page (or checks
 * again after a refusal); the blue plate loads the earlier movements while
 * the journal has more, and says "Up To Date" when it does not. A plate that
 * cannot act is labelled and disabled, never blank.
 */
function statementPlates(opts: {
  refresh?: () => void;
  refreshLabel?: string;
  refreshing?: boolean;
  earlier?: () => void;
  hasMore?: boolean;
  loadingMore?: boolean;
}) {
  const canRefresh = Boolean(opts.refresh) && !opts.refreshing;
  const canLoadEarlier = Boolean(opts.earlier) && Boolean(opts.hasMore) && !opts.loadingMore;
  return {
    secondary: {
      label: opts.refreshLabel ?? 'Refresh',
      ink: canRefresh ? ('silver' as const) : ('muted' as const),
      disabled: !canRefresh,
      onClick: opts.refresh,
      'aria-label': opts.refreshLabel ?? 'Refresh The Statement',
    },
    /* Only a statement that loaded can be "Up To Date" (round 2, 2026-10-09):
       while it loads, after a refusal or a failed read, there is nothing to
       claim, so the plate names its control and stays dark. */
    primary: {
      label: !opts.earlier
        ? 'Earlier Movements'
        : opts.loadingMore
          ? 'Loading...'
          : opts.hasMore
            ? 'Load Earlier Movements'
            : 'Up To Date',
      ink: canLoadEarlier ? ('white' as const) : ('muted' as const),
      disabled: !canLoadEarlier,
      onClick: opts.earlier,
      'aria-label': !opts.earlier
        ? 'Earlier Movements'
        : opts.hasMore
          ? 'Load Earlier Movements'
          : 'Every Movement Is Shown',
    },
  };
}

export type StatementScope = 'player' | 'club_treasury';

export interface StatementLeg {
  id: string;
  at: string;
  direction: 'in' | 'out';
  amount: number;
  category: string;
  description: string | null;
  counterparty_type: string | null;
  counterparty_label: string | null;
  counterparty_id: string | null;
  club_id: string | null;
  table_id: string | null;
  tournament_id: string | null;
  hand_id: string | null;
  settlement_id: string | null;
}

export interface StatementAudit {
  status: 'reconciles' | 'does_not_reconcile' | 'no_reading_yet' | 'no_balance';
  detail?: string;
  read_at?: string;
  balance_at_reading?: number;
  reading_is_baseline?: boolean;
  cumulative_unexplained_at_reading?: number;
  in_since?: number;
  out_since?: number;
  legs_since?: number;
  expected_now?: number;
  balance_now?: number;
  unexplained?: number | null;
}

export interface Statement {
  scope: StatementScope;
  entity_id: string;
  account: string;
  club_filter: string | null;
  balance_now: number;
  balance_exists: boolean;
  clubs: { club_id: string; club_name: string; balance: number }[];
  legs: StatementLeg[];
  has_more: boolean;
  next_before: string | null;
  next_cursor: StatementCursor | null;
  audit: StatementAudit;
  generated_at: string;
  ms: number;
}

export interface StatementCursor {
  at: string;
  id: string;
  direction: 'in' | 'out';
  account: string;
  club_filter: string | null;
}

/** The live journal vocabulary, in the player's words. Unknown categories are
 *  shown as they are, never hidden: a leg with a name nobody mapped is still a
 *  leg. */
const CATEGORY_LABEL: Record<string, string> = {
  buyin: 'Table Buy-In',
  addon: 'Add-On',
  rebuy: 'Rebuy',
  table_cashout: 'Table Cash-Out',
  settlement: 'Table Settlement',
  tournament_buyin: 'Tournament Entry',
  tournament_prize: 'Tournament Prize',
  bounty: 'Bounty',
  spin_entry: 'Spin Entry',
  spin_prize: 'Spin Prize',
  rake: 'Rake',
  rakeback: 'Rakeback',
  bbj_contribution: 'Jackpot Contribution',
  bbj_payout: 'Jackpot Payout',
  promo: 'Promo Chips',
  refund: 'Refund',
  tournament_refund: 'Tournament Refund',
  overlay: 'Overlay',
  adjustment: 'Adjustment',
  correction: 'Correction',
  /* A treasury-funded seat reads as the club funding a member, the human
     line's own words: a label of its own was printed only on those rows
     (tests/a-horse-is-never-named.law.test.ts, cashier launch B-5). */
  horse_funding: 'Chips From The Club',
  player_funding: 'Chips From The Club',
  transfer: 'Transfer',
  cashout: 'Cash-Out',
  deposit: 'Deposit',
  mint: 'Chips Issued',
};

const COUNTERPARTY_LABEL: Record<string, string> = {
  table_stack: 'A Table',
  prize_liability: 'A Prize Pool',
  player_wallet: 'A Player',
  club_treasury: 'The Club',
  union_wallet: 'The Union',
  union_bank: 'The Union Bank',
  bbj_pool: 'The Jackpot',
  spin_reserve: 'The Spin Reserve',
  promo_wallet: 'A Promo Wallet',
  agent_wallet: 'An Agent',
  escrow: 'Escrow',
  settlement_suspense: 'Settlement',
  system_mint: 'The Mint',
  system_burn: 'The Mint',
};

export function categoryLabel(category: string): string {
  return (
    CATEGORY_LABEL[category] || category.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

/**
 * chip_ledger.from_label / to_label usually name the STORAGE the chips moved
 * through (`clubs.chip_treasury`, `bbj_pools.main_balance`), not a phrase for
 * a person. Those paths are given their account name here; a path this map
 * does not know is left off rather than printed, because a table and column
 * name is never copy (financial-admin-deep.spec.ts, RAW_ENUM_IN_COPY). A
 * label that is already words ("Tournament Entry Ticket") is shown as words.
 */
const COUNTERPARTY_ACCOUNT_LABEL: Record<string, string> = {
  'clubs.chip_treasury': 'Club Treasury',
  'clubs.promo_balance': 'Club Promo Wallet',
  'agents.promo_wallet_balance': 'Agent Promo Wallet',
  'union_wallets.chip_balance': 'Union Bank',
  'union_wallets.rake_wallet': 'Union Rake Wallet',
  'union_wallets.promo_wallet': 'Union Promo Wallet',
  'bbj_pools.main_balance': 'Jackpot Main Pool',
  'bbj_pools.backup_balance': 'Jackpot Backup Pool',
  'bbj_pools.promo_balance': 'Jackpot Promo Pool',
  'spin_bonus_pools.balance': 'Spin Pool',
  'tournaments.prize_pool': 'Prize Pool',
  'tournaments.prize_pool+total_rake': 'Prize Pool And Rake',
  'tournament_tickets.value': 'Tournament Ticket',
};

const STORAGE_PATH = /^[a-z][a-z0-9_]*\.[a-z0-9_+]+$/;

export function counterpartyDetail(label: string | null): string | null {
  const raw = (label || '').trim();
  if (!raw) return null;
  if (COUNTERPARTY_ACCOUNT_LABEL[raw]) return COUNTERPARTY_ACCOUNT_LABEL[raw];
  if (STORAGE_PATH.test(raw) || raw.includes('_')) return null;
  return titleCase(raw);
}

export function counterpartyLabel(leg: StatementLeg): string {
  const type = leg.counterparty_type || '';
  const base =
    COUNTERPARTY_LABEL[type] || type.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const detail = counterpartyDetail(leg.counterparty_label);
  if (!base) return detail || 'Unknown';
  return detail && detail !== base ? `${base} (${detail})` : base;
}

/**
 * A LINE SAYS WHAT HAPPENED, IN A PLAYER'S WORDS (2026-11-23).
 *
 * A member read nine "Reversal, To The Union (Union Promo Wallet)" lines under
 * one "Refund, From A Prize Pool" and told the owner her spin prizes had been
 * reversed. Nothing had been: an event she entered was refunded, and the promo
 * part of her entry went back to the fund that sponsored it. The journal's
 * category and storage names were printed where a sentence was owed.
 *
 * Only what the leg itself states is used, never a guess:
 *   - the promo return path writes category `reversal` with this exact
 *     description on every leg (fn_ca_promo_return_* since 20261116154719).
 *     The reason (refund, expiry, leaving the club) is NOT on the leg, so the
 *     line says where the promo went and does not claim why;
 *   - a `refund` whose counterparty is a prize pool is a tournament refund,
 *     and is named by its event when the event's name could be read.
 * Every other leg keeps the category and counterparty it always printed.
 */
export const PROMO_RETURN_DESCRIPTION = 'Promo Principal Returned To Original Fund';
export const PROMO_TICKET_RETURN_DESCRIPTION =
  'Original Promotional Principal Returned To Original Fund';

export const PROMO_RETURN_DESCRIPTIONS: ReadonlySet<string> = new Set([
  PROMO_RETURN_DESCRIPTION,
  PROMO_TICKET_RETURN_DESCRIPTION,
]);

const PROMO_SPONSOR_BY_STORAGE: Record<string, string> = {
  'union_wallets.promo_wallet': 'The Union Promo Wallet',
  'agents.promo_wallet_balance': 'An Agent Promo Wallet',
  'clubs.promo_balance': 'The Club Promo Wallet',
};

export function isPromoReturnLeg(leg: StatementLeg): boolean {
  return (
    leg.category === 'reversal' && PROMO_RETURN_DESCRIPTIONS.has((leg.description || '').trim())
  );
}

export interface StatementLegCopy {
  /** The bold line: what happened. */
  title: string;
  /** The small line: where the chips came from or went, "From ..." / "To ...". */
  route: string;
}

export function statementLegCopy(leg: StatementLeg, eventName?: string | null): StatementLegCopy {
  const side = leg.direction === 'in' ? 'From ' : 'To ';
  const event = titleCase((eventName || '').trim());
  if (isPromoReturnLeg(leg)) {
    const label = (leg.counterparty_label || '').trim();
    const sponsor = PROMO_SPONSOR_BY_STORAGE[label];
    if (leg.direction === 'out') {
      return {
        title: 'Promo Chips Returned To Sponsor',
        route: `To ${sponsor || counterpartyLabel(leg)}`,
      };
    }
    if (label === 'tournament_tickets.value') {
      return {
        title: 'Promo Chips Returned From Ticket',
        route: 'From A Refunded Tournament Ticket',
      };
    }
    return { title: 'Promo Chips Returned By A Member', route: `From ${counterpartyLabel(leg)}` };
  }
  const fromPrizePool = leg.counterparty_type === 'prize_liability';
  return {
    title:
      (leg.category === 'refund' || leg.category === 'tournament_refund') &&
      fromPrizePool &&
      leg.direction === 'in'
        ? 'Tournament Refund'
        : categoryLabel(leg.category || ''),
    route: fromPrizePool && event ? `${side}${event}` : `${side}${counterpartyLabel(leg)}`,
  };
}

/** The legs whose small line can name an event: the prize pool is theirs. */
function eventIdsToName(legs: readonly StatementLeg[], known: Record<string, string>): string[] {
  const ids = new Set<string>();
  for (const leg of legs) {
    if (leg.counterparty_type === 'prize_liability' && leg.tournament_id) {
      if (!(leg.tournament_id in known)) ids.add(leg.tournament_id);
    }
  }
  return [...ids];
}

/** Every statement figure is exact to the cent (Dan 2026-11-13). */
function statementChips(n: number | null | undefined): string {
  return compactChips(Number(n ?? 0));
}

const signedStatementChips = (direction: StatementLeg['direction'], n: number): string =>
  `${direction === 'in' ? '+' : '-'}${compactChips(n)}`;

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
};

type JsonRecord = Record<string, unknown>;

function objectValue(value: unknown, label: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} is invalid`);
  }
  return value as JsonRecord;
}

function textValue(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} is missing`);
  return value;
}

function nullableTextValue(value: unknown, label: string): string | null {
  if (value === null) return null;
  return textValue(value, label);
}

function finiteValue(value: unknown, label: string, minimum?: number): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    (minimum !== undefined && value < minimum)
  ) {
    throw new Error(`${label} is invalid`);
  }
  return value;
}

function timestampValue(value: unknown, label: string): string {
  const timestamp = textValue(value, label);
  if (!Number.isFinite(Date.parse(timestamp))) throw new Error(`${label} is invalid`);
  return timestamp;
}

function timestampMicros(timestamp: string): bigint {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(
    timestamp
  );
  if (!match) throw new Error('Statement timestamp is invalid');
  const atSecond = Date.parse(`${match[1]}${match[3]}`);
  if (!Number.isFinite(atSecond)) throw new Error('Statement timestamp is invalid');
  return BigInt(atSecond) * 1_000n + BigInt((match[2] ?? '').padEnd(6, '0'));
}

function nullableIdentity(value: unknown, label: string): string | null {
  if (value === null) return null;
  return textValue(value, label);
}

function parseCursor(
  raw: unknown,
  expectedAccount: string,
  expectedClub: string | null
): StatementCursor {
  const cursor = objectValue(raw, 'Statement cursor');
  const direction = cursor.direction;
  if (direction !== 'in' && direction !== 'out') {
    throw new Error('Statement cursor direction is invalid');
  }
  const parsed: StatementCursor = {
    at: timestampValue(cursor.at, 'Statement cursor timestamp'),
    id: textValue(cursor.id, 'Statement cursor identity'),
    direction,
    account: textValue(cursor.account, 'Statement cursor account'),
    club_filter: nullableIdentity(cursor.club_filter, 'Statement cursor club'),
  };
  if (parsed.account !== expectedAccount || parsed.club_filter !== expectedClub) {
    throw new Error('Statement cursor does not match this account and view');
  }
  return parsed;
}

function rowComesAfterCursor(leg: StatementLeg, cursor: StatementCursor): boolean {
  const legAt = timestampMicros(leg.at);
  const cursorAt = timestampMicros(cursor.at);
  if (legAt !== cursorAt) return legAt < cursorAt;
  if (leg.id !== cursor.id) return leg.id < cursor.id;
  return leg.direction > cursor.direction;
}

function rowsAreOrdered(previous: StatementLeg, current: StatementLeg): boolean {
  const previousAt = timestampMicros(previous.at);
  const currentAt = timestampMicros(current.at);
  if (previousAt !== currentAt) return previousAt > currentAt;
  if (previous.id !== current.id) return previous.id > current.id;
  return previous.direction < current.direction;
}

interface StatementPageExpectation {
  scope: StatementScope;
  clubId: string | null;
  userId: string;
  requestedCursor: StatementCursor | null;
  pageSize: number;
  seenRows?: ReadonlySet<string>;
}

/** Treat an RPC success as untrusted input. A statement is only paintable when
 * its account, view, arithmetic, row order and continuation all belong to the
 * exact read that requested it. */
function parseStatementPage(raw: unknown, expected: StatementPageExpectation): Statement {
  const page = objectValue(raw, 'Statement response');
  const expectedEntity = expected.scope === 'player' ? expected.userId : expected.clubId;
  if (!expectedEntity) throw new Error('Statement account identity is missing');
  const expectedClub = expected.clubId ?? null;
  const expectedAccount =
    expected.scope === 'player'
      ? `player_wallet:${expected.userId}:club_members.chip_balance`
      : `club_treasury:${expectedEntity}:clubs.chip_treasury`;
  if (
    page.scope !== expected.scope ||
    page.entity_id !== expectedEntity ||
    page.account !== expectedAccount ||
    page.club_filter !== expectedClub
  ) {
    throw new Error('Statement response does not match this account and view');
  }
  if (typeof page.balance_exists !== 'boolean' || typeof page.has_more !== 'boolean') {
    throw new Error('Statement response shape is invalid');
  }
  const balanceNow = finiteValue(page.balance_now, 'Statement balance');
  if (!Array.isArray(page.clubs) || !Array.isArray(page.legs)) {
    throw new Error('Statement response arrays are invalid');
  }
  if (page.legs.length > expected.pageSize) throw new Error('Statement page is oversized');

  const clubIds = new Set<string>();
  const clubs = page.clubs.map((rawClub) => {
    const club = objectValue(rawClub, 'Statement club');
    const clubId = textValue(club.club_id, 'Statement club identity');
    if (clubIds.has(clubId)) throw new Error('Statement club is duplicated');
    clubIds.add(clubId);
    return {
      club_id: clubId,
      club_name: textValue(club.club_name, 'Statement club name'),
      balance: finiteValue(club.balance, 'Statement club balance'),
    };
  });

  const identities = new Set(expected.seenRows ?? []);
  const legs = page.legs.map((rawLeg) => {
    const leg = objectValue(rawLeg, 'Statement row');
    const direction = leg.direction;
    if (direction !== 'in' && direction !== 'out')
      throw new Error('Statement direction is invalid');
    const parsed: StatementLeg = {
      id: textValue(leg.id, 'Statement row identity'),
      at: timestampValue(leg.at, 'Statement row timestamp'),
      direction,
      amount: finiteValue(leg.amount, 'Statement row amount', 0),
      category: textValue(leg.category, 'Statement row category'),
      description: nullableTextValue(leg.description, 'Statement row description'),
      counterparty_type: nullableTextValue(leg.counterparty_type, 'Statement counterparty type'),
      counterparty_label: nullableTextValue(leg.counterparty_label, 'Statement counterparty label'),
      counterparty_id: nullableIdentity(leg.counterparty_id, 'Statement counterparty identity'),
      club_id: nullableIdentity(leg.club_id, 'Statement row club'),
      table_id: nullableIdentity(leg.table_id, 'Statement table identity'),
      tournament_id: nullableIdentity(leg.tournament_id, 'Statement tournament identity'),
      hand_id: nullableIdentity(leg.hand_id, 'Statement hand identity'),
      settlement_id: nullableIdentity(leg.settlement_id, 'Statement settlement identity'),
    };
    if (expectedClub && parsed.club_id !== expectedClub) {
      throw new Error('Statement row does not match this club');
    }
    const identity = `${parsed.id}:${parsed.direction}`;
    if (identities.has(identity)) throw new Error('Statement row is duplicated');
    identities.add(identity);
    if (expected.requestedCursor && !rowComesAfterCursor(parsed, expected.requestedCursor)) {
      throw new Error('Statement page does not continue from its requested cursor');
    }
    return parsed;
  });
  for (let index = 1; index < legs.length; index += 1) {
    if (!rowsAreOrdered(legs[index - 1], legs[index])) {
      throw new Error('Statement rows are out of order');
    }
  }

  const nextBefore =
    page.next_before === null ? null : timestampValue(page.next_before, 'Statement continuation');
  const nextCursor =
    page.next_cursor === null ? null : parseCursor(page.next_cursor, expectedAccount, expectedClub);
  if (page.has_more) {
    const last = legs[legs.length - 1];
    if (
      !last ||
      !nextCursor ||
      nextCursor.at !== last.at ||
      nextCursor.id !== last.id ||
      nextCursor.direction !== last.direction ||
      nextBefore !== last.at
    ) {
      throw new Error('Statement continuation does not match the last row');
    }
  } else if (nextCursor !== null) {
    throw new Error('Statement continuation is inconsistent');
  }

  const rawAudit = objectValue(page.audit, 'Statement audit');
  const status = rawAudit.status;
  if (
    status !== 'reconciles' &&
    status !== 'does_not_reconcile' &&
    status !== 'no_reading_yet' &&
    status !== 'no_balance'
  ) {
    throw new Error('Statement audit status is invalid');
  }
  const audit: StatementAudit = { status };
  if (rawAudit.detail !== undefined)
    audit.detail = textValue(rawAudit.detail, 'Statement audit detail');
  if (rawAudit.read_at !== undefined)
    audit.read_at = timestampValue(rawAudit.read_at, 'Statement audit reading');
  if (rawAudit.reading_is_baseline !== undefined) {
    if (typeof rawAudit.reading_is_baseline !== 'boolean')
      throw new Error('Statement audit baseline is invalid');
    audit.reading_is_baseline = rawAudit.reading_is_baseline;
  }
  const auditNumbers = [
    'balance_at_reading',
    'cumulative_unexplained_at_reading',
    'in_since',
    'out_since',
    'expected_now',
    'balance_now',
  ] as const;
  for (const key of auditNumbers) {
    if (rawAudit[key] !== undefined)
      audit[key] = finiteValue(rawAudit[key], `Statement audit ${key}`);
  }
  if (rawAudit.legs_since !== undefined) {
    const count = finiteValue(rawAudit.legs_since, 'Statement audit movement count', 0);
    if (!Number.isSafeInteger(count)) throw new Error('Statement audit movement count is invalid');
    audit.legs_since = count;
  }
  if (rawAudit.unexplained !== undefined) {
    audit.unexplained =
      rawAudit.unexplained === null
        ? null
        : finiteValue(rawAudit.unexplained, 'Statement audit difference');
  }
  if (audit.balance_now !== undefined && audit.balance_now !== balanceNow) {
    throw new Error('Statement audit balance does not match the statement');
  }
  if (status === 'no_reading_yet') {
    if (audit.balance_now !== balanceNow) throw new Error('Statement audit balance is missing');
  } else if (
    !audit.read_at ||
    audit.balance_at_reading === undefined ||
    audit.in_since === undefined ||
    audit.out_since === undefined ||
    audit.legs_since === undefined ||
    audit.expected_now === undefined ||
    audit.balance_now === undefined ||
    (status !== 'no_balance' && audit.unexplained === undefined)
  ) {
    throw new Error('Statement audit is incomplete');
  }

  return {
    scope: expected.scope,
    entity_id: expectedEntity,
    account: expectedAccount,
    club_filter: expectedClub,
    balance_now: balanceNow,
    balance_exists: page.balance_exists,
    clubs,
    legs,
    has_more: page.has_more,
    next_before: nextBefore,
    next_cursor: nextCursor,
    audit,
    generated_at: timestampValue(page.generated_at, 'Statement generation time'),
    ms: finiteValue(page.ms, 'Statement duration', 0),
  };
}

interface Props {
  scope: StatementScope;
  /** Required for club_treasury; optional club filter for a player. */
  clubId?: string | null;
  pageSize?: number;
  title?: string;
  /** #SmarterDesign (Dan 2026-11-27): print in the arena workspace's thin
   *  chrome case instead of the painted riveted console. The Transaction
   *  History page opts in (and so do the Tournament Payments under it); the
   *  wallet and the Financials page keep the painted console. Frame only:
   *  every figure, format and hook is the same either way. */
  arena?: boolean;
  /**
   * A changed value re-reads the newest movements IN PLACE: new legs join the
   * top, every page Load More already brought stays, and the balance and audit
   * take the fresh answer. Remounting with a new key did the same read but
   * dropped every loaded page and the scroll (2026-11-29). If the fresh page
   * does not meet what is on screen (more new legs than one page), the
   * statement is read again from the top so no movement is ever skipped.
   */
  refreshKey?: number;
}

interface BoundProps extends Props {
  actorId: string;
  viewKey: string;
}

function ChipStatementRows({
  scope,
  clubId,
  pageSize = 50,
  title,
  actorId,
  viewKey,
  arena = false,
  refreshKey,
}: BoundProps) {
  const SpadeConsole = (arena ? ClubPageSection : PaintedConsole) as typeof ClubPageSection;
  const [statement, setStatement] = useState<Statement | null>(null);
  const [legs, setLegs] = useState<StatementLeg[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const requestSequence = useRef(0);
  const loadingMoreRef = useRef(false);
  const isScopeCurrent = useCashoutScope(actorId, viewKey);

  const load = useCallback(
    async (cursor: StatementCursor | null, seenRows: ReadonlySet<string> = new Set()) => {
      const { data, error: rpcError } = await supabase.rpc('fn_ca_chip_statement_page', {
        p_scope: scope,
        p_club_id: clubId || null,
        p_cursor: cursor,
        p_limit: pageSize,
      });
      if (rpcError) throw rpcError;
      return parseStatementPage(data, {
        scope,
        clubId: clubId ?? null,
        userId: actorId,
        requestedCursor: cursor,
        pageSize,
        seenRows,
      });
    },
    [scope, clubId, pageSize, actorId]
  );

  const firstReadSequence = useRef(0);
  const firstReadSince = useCallback(
    (sequenceAtStart: number) => firstReadSequence.current > sequenceAtStart,
    []
  );
  const loadFirst = useCallback(async () => {
    const request = ++requestSequence.current;
    firstReadSequence.current = request;
    const current = () => requestSequence.current === request && isScopeCurrent();
    loadingMoreRef.current = false;
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    setMoreError(null);
    setDenied(false);
    setStatement(null);
    setLegs([]);
    if (!isScopeCurrent()) {
      setLoading(false);
      setError('The Statement Account Could Not Be Verified');
      return;
    }
    try {
      const s = await load(null);
      if (!current()) return;
      setStatement(s);
      setLegs(s.legs || []);
    } catch (e) {
      if (!current()) return;
      if (isAuthzError(e)) {
        setDenied(true);
      } else {
        // A discarded error read as "no movements", which on a statement is
        // the one answer that must never be guessed.
        reportError(e, 'ChipStatement.load');
        setError('The Statement Could Not Be Loaded');
      }
    } finally {
      if (current()) setLoading(false);
    }
  }, [load, isScopeCurrent]);

  const loadMore = useCallback(async () => {
    if (!statement?.has_more || !statement.next_cursor || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    const cursor = statement.next_cursor;
    const seenRows = new Set(legs.map((leg) => `${leg.id}:${leg.direction}`));
    const request = ++requestSequence.current;
    const current = () => requestSequence.current === request && isScopeCurrent();
    setLoadingMore(true);
    setMoreError(null);
    try {
      const s = await load(cursor, seenRows);
      if (!current()) return;
      setStatement((prev) =>
        prev ? { ...prev, has_more: s.has_more, next_cursor: s.next_cursor } : s
      );
      setLegs((prev) => [...prev, ...(s.legs || [])]);
    } catch (e) {
      if (!current()) return;
      reportError(e, 'ChipStatement.loadMore');
      setMoreError('More Of The Statement Could Not Be Loaded');
    } finally {
      if (current()) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [statement, legs, load, isScopeCurrent]);

  const statementRef = useRef<Statement | null>(null);
  statementRef.current = statement;
  const legsRef = useRef<StatementLeg[]>([]);
  legsRef.current = legs;
  const headRefreshOwedRef = useRef(false);
  // Its own counter: a Load More started while a head read is on its way must
  // not discard it, and a newer head read supersedes an older one. A full read
  // from the top (loadFirst, scope change) still wins over both.
  const headSequence = useRef(0);
  const refreshHead = useCallback(async () => {
    // A Load More in flight owns the cursor; the head read follows it.
    if (loadingMoreRef.current) {
      headRefreshOwedRef.current = true;
      return;
    }
    if (!statementRef.current) {
      // Nothing verified on screen (first read, or it failed): read it whole.
      void loadFirst();
      return;
    }
    const firstRead = requestSequence.current;
    const request = ++headSequence.current;
    const current = () =>
      headSequence.current === request && !firstReadSince(firstRead) && isScopeCurrent();
    const shown = legsRef.current;
    try {
      const s = await load(null);
      if (!current()) return;
      const identity = (leg: StatementLeg) => `${leg.id}:${leg.direction}`;
      const freshLegs = s.legs || [];
      if (shown.length > 0) {
        const known = new Set(shown.map(identity));
        if (!freshLegs.some((leg) => known.has(identity(leg)))) {
          // More new legs than one page, or the journal no longer meets what
          // is on screen: read from the top rather than leave a gap.
          void loadFirst();
          return;
        }
        setLegs((prev) => {
          const onScreen = new Set(prev.map(identity));
          const fresh = freshLegs.filter((leg) => !onScreen.has(identity(leg)));
          if (fresh.length === 0) return prev;
          return [...fresh, ...prev].sort((a, b) => (rowsAreOrdered(a, b) ? -1 : 1));
        });
        setStatement((prev) =>
          prev
            ? { ...s, legs: prev.legs, has_more: prev.has_more, next_cursor: prev.next_cursor }
            : s
        );
      } else {
        // An empty statement takes the fresh page whole, without a loading flash.
        setStatement(s);
        setLegs(freshLegs);
      }
    } catch (e) {
      if (!current()) return;
      // The statement on screen stays: it is the last verified read.
      reportError(e, 'ChipStatement.refreshHead');
    }
  }, [load, loadFirst, isScopeCurrent, firstReadSince]);

  useEffect(() => {
    if (!loadingMore && headRefreshOwedRef.current) {
      headRefreshOwedRef.current = false;
      void refreshHead();
    }
  }, [loadingMore, refreshHead]);

  const firstRefreshKeyRef = useRef(refreshKey);
  useEffect(() => {
    if (refreshKey === undefined || refreshKey === firstRefreshKeyRef.current) return;
    firstRefreshKeyRef.current = refreshKey;
    void refreshHead();
  }, [refreshKey, refreshHead]);

  useEffect(() => {
    const sequence = requestSequence;
    if (scope === 'club_treasury' && !clubId) {
      ++requestSequence.current;
      ++headSequence.current;
      setLoading(false);
      setStatement(null);
      setLegs([]);
      setDenied(false);
      setError('Choose A Club To View Its Treasury Statement');
      return;
    }
    void loadFirst();
    const heads = headSequence;
    return () => {
      ++sequence.current;
      ++heads.current;
      loadingMoreRef.current = false;
    };
  }, [loadFirst, scope, clubId]);

  /* Event names for the prize-pool legs. A read that fails or returns nothing
     leaves the line saying "A Prize Pool", exactly as before; an empty name is
     remembered so the same event is not asked for again. */
  const [eventNames, setEventNames] = useState<Record<string, string>>({});
  useEffect(() => {
    const ids = eventIdsToName(legs, eventNames);
    if (ids.length === 0) return;
    let cancelled = false;
    void (async () => {
      const found: Record<string, string> = Object.fromEntries(ids.map((id) => [id, '']));
      try {
        const { data, error: readError } = await supabase
          .from('tournaments')
          .select('id, name')
          .in('id', ids);
        if (!readError && Array.isArray(data)) {
          for (const row of data) {
            if (row && typeof row.id === 'string' && typeof row.name === 'string') {
              found[row.id] = row.name;
            }
          }
        }
      } catch {
        /* The line keeps its prize-pool wording. */
      }
      if (!cancelled && isScopeCurrent()) setEventNames((prev) => ({ ...found, ...prev }));
    })();
    return () => {
      cancelled = true;
    };
  }, [legs, eventNames, isScopeCurrent]);

  const audit = statement?.audit;
  const auditTone = useMemo(() => {
    if (!audit) return 'neutral';
    if (audit.status === 'reconciles') return 'good';
    if (audit.status === 'does_not_reconcile') return 'bad';
    return 'neutral';
  }, [audit]);

  const heading = titleCase(
    title || (scope === 'player' ? 'Your Chip Statement' : 'Treasury Statement')
  );
  const canRetry = scope === 'player' || Boolean(clubId);

  if (loading) {
    return (
      <SpadeConsole
        arena={arena || undefined}
        className="chip-statement"
        family="riveted"
        eyebrow="Club Arena"
        title={heading}
        pill="Loading"
        pillInk="blue"
        foot="plates"
        plates={statementPlates({ refresh: loadFirst, refreshing: true })}
        aria-busy="true"
      >
        <div className="chip-statement__empty">Loading Your Statement...</div>
      </SpadeConsole>
    );
  }
  if (denied) {
    return (
      <SpadeConsole
        arena={arena || undefined}
        className="chip-statement"
        family="riveted"
        eyebrow="Club Arena"
        title={heading}
        pill="Restricted"
        pillInk="red"
        foot="plates"
        plates={statementPlates({ refresh: loadFirst, refreshLabel: 'Check Again' })}
      >
        <div className="chip-statement__empty">
          This Statement Is Available To Club Owners, Admins And Super Agents.
        </div>
      </SpadeConsole>
    );
  }
  if (error || !statement) {
    return (
      <SpadeConsole
        arena={arena || undefined}
        className="chip-statement"
        family="riveted"
        eyebrow="Club Arena"
        title={heading}
        pill="Unavailable"
        pillInk="red"
        foot="plates"
        plates={statementPlates({
          refresh: canRetry ? () => void loadFirst() : undefined,
          refreshLabel: 'Try Again',
        })}
      >
        <div className="chip-statement__empty" role="alert">
          <div>{error || 'The Statement Could Not Be Loaded'}</div>
        </div>
      </SpadeConsole>
    );
  }

  return (
    <>
      <SpadeConsole
        arena={arena || undefined}
        className="chip-statement"
        family="riveted"
        eyebrow="Club Arena"
        title={heading}
        pill={auditTone === 'good' ? 'Reconciled' : auditTone === 'bad' ? 'Review' : 'Statement'}
        pillInk={auditTone === 'good' ? 'green' : auditTone === 'bad' ? 'red' : 'blue'}
        foot="plates"
        plates={statementPlates({
          refresh: () => void loadFirst(),
          earlier: () => void loadMore(),
          hasMore: statement.has_more,
          loadingMore,
        })}
        data-scope={scope}
      >
        <header className="chip-statement__header">
          <div className="chip-statement__balance">
            <span className="chip-statement__balance-label">Balance Now</span>
            <span className="chip-statement__balance-value">
              {statementChips(statement.balance_now)}
            </span>
          </div>
        </header>

        {scope === 'player' && statement.clubs.length > 1 && (
          <ul className="chip-statement__clubs" aria-label="Balance By Club">
            {statement.clubs.map((c) => (
              <li key={c.club_id} className="chip-statement__club">
                <span>{titleCase(c.club_name)}</span>
                <span>{statementChips(c.balance)}</span>
              </li>
            ))}
          </ul>
        )}

        {audit && (
          <div
            className={`chip-statement__audit chip-statement__audit--${auditTone}`}
            role="status"
          >
            {audit.status === 'reconciles' && (
              <>
                <strong>Reconciles.</strong> Read At {when(audit.read_at || '')} As{' '}
                {statementChips(audit.balance_at_reading)}, Plus {statementChips(audit.in_since)}{' '}
                In, Minus {statementChips(audit.out_since)} Out (
                {audit.legs_since?.toLocaleString()} Movements) Equals{' '}
                {statementChips(audit.expected_now)}, Which Is Your Balance.
              </>
            )}
            {audit.status === 'does_not_reconcile' && (
              <>
                <strong>Does Not Reconcile.</strong> Read At {when(audit.read_at || '')} As{' '}
                {statementChips(audit.balance_at_reading)}, Plus {statementChips(audit.in_since)}{' '}
                In, Minus {statementChips(audit.out_since)} Out Should Be{' '}
                {statementChips(audit.expected_now)}; The Balance Is{' '}
                {statementChips(audit.balance_now)}. Difference {statementChips(audit.unexplained)}.
                The Platform Makes This Same Comparison Every Night And Files It When It Fails.
              </>
            )}
            {audit.status === 'no_reading_yet' && (
              <>
                <strong>No Reading Yet.</strong> This Wallet Has Not Yet Been Read By The Nightly
                Ledger Check. The Movements Below Are Complete; The Comparison Arrives After The
                Next 06:40 UTC Reading.
              </>
            )}
            {audit.status === 'no_balance' && (
              <>
                <strong>No Balance.</strong> There Is No Wallet Row To Compare The Journal Against.
              </>
            )}
          </div>
        )}

        {legs.length === 0 ? (
          <div className="chip-statement__empty">No Chip Movements Yet.</div>
        ) : (
          <ol className="chip-statement__legs" aria-label="Chip Movements" tabIndex={0}>
            {legs.map((leg) => {
              const copy = statementLegCopy(
                leg,
                leg.tournament_id ? eventNames[leg.tournament_id] : null
              );
              return (
                <li
                  key={`${leg.id}:${leg.direction}`}
                  className={`chip-statement__leg chip-statement__leg--${leg.direction}`}
                >
                  <div className="chip-statement__leg-main">
                    <span className="chip-statement__leg-category">{copy.title}</span>
                    <span
                      className={`chip-statement__leg-amount chip-statement__leg-amount--${leg.direction}`}
                    >
                      {signedStatementChips(leg.direction, leg.amount)}
                    </span>
                  </div>
                  <div className="chip-statement__leg-meta">
                    <span>{copy.route}</span>
                    <time dateTime={leg.at}>{when(leg.at)}</time>
                  </div>
                  {scope === 'player' && WEEKLY_RECEIPT_CATEGORIES.has(leg.category) && (
                    <WeeklyRakebackReceipt ledgerId={leg.id} />
                  )}
                </li>
              );
            })}
          </ol>
        )}

        {moreError && (
          <div className="chip-statement__more-error sc-ink--red" role="alert">
            {moreError}
          </div>
        )}

        <footer className="chip-statement__footer">
          Generated {when(statement.generated_at)} From The Chip Journal. Every Line Is A Journal
          Leg; Nothing Is Summarised Away.
          {scope === 'player' && (
            <>
              {' '}
              The Balance Is Your Wallet Only: Chips Sitting On A Table Or In A Tournament Are Not
              In It Until They Come Back, And Promo Chips Are A Separate Wallet.
            </>
          )}
        </footer>
      </SpadeConsole>
      {scope === 'player' && (
        <TournamentPaymentStatus clubId={clubId ?? null} arena={arena || undefined} />
      )}
    </>
  );
}

export default function ChipStatement({
  scope,
  clubId,
  pageSize = 50,
  title,
  arena = false,
  refreshKey,
}: Props) {
  const SpadeConsole = (arena ? ClubPageSection : PaintedConsole) as typeof ClubPageSection;
  const { user, isHydrating } = useAuthUser();
  const limit = Number.isFinite(pageSize) ? Math.min(200, Math.max(1, Math.trunc(pageSize))) : 50;
  const heading = titleCase(
    title || (scope === 'player' ? 'Your Chip Statement' : 'Treasury Statement')
  );
  const viewIdentity = JSON.stringify(['chip-statement', scope, clubId ?? null, limit]);
  const scopeKey = useCashoutScopeKey(user?.id, viewIdentity);

  if (!user?.id) {
    return (
      <SpadeConsole
        arena={arena || undefined}
        className="chip-statement"
        family="riveted"
        eyebrow="Club Arena"
        title={heading}
        pill={isHydrating ? 'Loading' : 'Unavailable'}
        pillInk={isHydrating ? 'blue' : 'red'}
        foot="plates"
        plates={statementPlates({ refreshing: isHydrating })}
        aria-busy={isHydrating || undefined}
      >
        <div className="chip-statement__empty" role={isHydrating ? 'status' : 'alert'}>
          {isHydrating ? 'Loading Your Statement...' : 'Sign In To View This Statement.'}
        </div>
      </SpadeConsole>
    );
  }

  if (scope === 'club_treasury' && !clubId) {
    return (
      <SpadeConsole
        arena={arena || undefined}
        className="chip-statement"
        family="riveted"
        eyebrow="Club Arena"
        title={heading}
        pill="Unavailable"
        pillInk="red"
        foot="plates"
        plates={statementPlates({})}
      >
        <div className="chip-statement__empty" role="alert">
          Choose A Club To View Its Treasury Statement.
        </div>
      </SpadeConsole>
    );
  }

  return (
    <ChipStatementRows
      key={scopeKey}
      scope={scope}
      clubId={clubId}
      pageSize={limit}
      title={title}
      actorId={user.id}
      viewKey={viewIdentity}
      arena={arena}
      refreshKey={refreshKey}
    />
  );
}
