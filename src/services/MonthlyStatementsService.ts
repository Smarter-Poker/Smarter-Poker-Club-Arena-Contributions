/**
 * MONTHLY CLUB P&L AND AGENT SELF-SERVE (Dan 2026-12-03).
 *
 * Two read-only views over statements the server already certified:
 *
 *  - fn_club_monthly_pnl: a club's monthly P&L (rake, rakeback paid, union
 *    fees, net), summed from its certified weekly club statements. The same
 *    one-page statement goes to the owner, co-owners and admins in Club Arena
 *    Messenger on the 1st. Owners, co-owners and admins only.
 *  - fn_my_agent_statements: the signed-in agent's own wallet balance and the
 *    weekly agent statements already delivered to them. Agents are prepaid, so
 *    there is no credit line in it, ever.
 *
 * Nothing here computes a figure. The page shows what the server returned and
 * refuses a payload whose shape it cannot verify.
 */
import { supabase } from '../lib/supabase';
import { reportError } from '../utils/errorReporter';

export type MonthlyWeekStatus = 'closed' | 'no_play' | 'awaiting_close' | 'in_progress';
export type MonthlyState = 'sent' | 'closed' | 'awaiting_close' | 'in_progress';

export interface MonthlyPnlWeek {
  period_end: string;
  play_from: string;
  play_through: string;
  status: MonthlyWeekStatus;
  rake: number;
  rakeback: number;
  union_fees: number;
  net: number;
}

export interface MonthlyPnl {
  club_id: string;
  club_name: string;
  month: string;
  month_label: string;
  play_from: string;
  play_through: string;
  standalone: boolean;
  closed: boolean;
  state: MonthlyState;
  delivered_at: string | null;
  rake: number;
  union_share: number;
  eco: number;
  union_fees: number;
  rakeback: number;
  owner_funded_rakeback: number;
  net: number;
  weeks: MonthlyPnlWeek[];
}

export interface AgentBalance {
  club_id: string;
  club_name: string;
  role: string;
  status: string;
  agent_wallet_balance: number;
}

export interface AgentWeeklyStatement {
  club_id: string;
  club_name: string;
  period_start: string;
  period_end: string;
  conversation_id: string | null;
  delivered_at: string | null;
  commission_earned: number;
  rakeback_earned: number;
  sent_to_players: number;
  sent_to_agents: number;
  kept: number;
  own_play_commission: number;
  downline_commission: number;
}

export interface AgentSelfServe {
  balances: AgentBalance[];
  statements: AgentWeeklyStatement[];
}

const WEEK_STATUSES: ReadonlySet<string> = new Set([
  'closed',
  'no_play',
  'awaiting_close',
  'in_progress',
]);
const MONTH_STATES: ReadonlySet<string> = new Set([
  'sent',
  'closed',
  'awaiting_close',
  'in_progress',
]);

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const figure = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

/** A missing or malformed field refuses the whole payload; `what` names it for the report. */
function need<T>(value: T | null, what: string): T {
  if (value === null) {
    reportError(new Error(`statement field ${what} missing`), 'MonthlyStatementsService.parse');
    throw new Error('Statement Could Not Be Verified.');
  }
  return value;
}

function parseWeek(v: unknown): MonthlyPnlWeek {
  if (!isRow(v)) throw new Error('Monthly Statement Could Not Be Verified.');
  const status = need(text(v.status), 'week status');
  if (!WEEK_STATUSES.has(status))
    throw new Error('Monthly Statement Could Not Be Verified.');
  return {
    period_end: need(text(v.period_end), 'period end'),
    play_from: need(text(v.play_from), 'play from'),
    play_through: need(text(v.play_through), 'play through'),
    status: status as MonthlyWeekStatus,
    rake: need(figure(v.rake), 'week rake'),
    rakeback: need(figure(v.rakeback), 'week rakeback'),
    union_fees: need(figure(v.union_fees), 'week union fees'),
    net: need(figure(v.net), 'week net'),
  };
}

export function parseMonthlyPnl(v: unknown): MonthlyPnl {
  if (!isRow(v)) throw new Error('Monthly Statement Could Not Be Verified.');
  const state = need(text(v.state), 'state');
  if (!MONTH_STATES.has(state)) throw new Error('Monthly Statement Could Not Be Verified.');
  if (!Array.isArray(v.weeks)) throw new Error('Monthly Statement Could Not Be Verified.');
  return {
    club_id: need(text(v.club_id), 'club'),
    club_name: text(v.club_name) ?? 'Club',
    month: need(text(v.month), 'month'),
    month_label: need(text(v.month_label), 'month label'),
    play_from: need(text(v.play_from), 'play from'),
    play_through: need(text(v.play_through), 'play through'),
    standalone: v.standalone === true,
    closed: v.closed === true,
    state: state as MonthlyState,
    delivered_at: text(v.delivered_at),
    rake: need(figure(v.rake), 'rake'),
    union_share: need(figure(v.union_share), 'union share'),
    eco: need(figure(v.eco), 'eco'),
    union_fees: need(figure(v.union_fees), 'union fees'),
    rakeback: need(figure(v.rakeback), 'rakeback'),
    owner_funded_rakeback: figure(v.owner_funded_rakeback) ?? 0,
    net: need(figure(v.net), 'net'),
    weeks: v.weeks.map(parseWeek),
  };
}

function parseBalance(v: unknown): AgentBalance {
  if (!isRow(v)) throw new Error('Agent Balance Could Not Be Verified.');
  return {
    club_id: need(text(v.club_id), 'club'),
    club_name: text(v.club_name) ?? 'Club',
    role: text(v.role) ?? 'agent',
    status: text(v.status) ?? 'active',
    agent_wallet_balance: need(figure(v.agent_wallet_balance), 'balance'),
  };
}

function parseStatement(v: unknown): AgentWeeklyStatement {
  if (!isRow(v)) throw new Error('Agent Statement Could Not Be Verified.');
  const amount = (key: string) => need(figure(v[key]), key);
  return {
    club_id: need(text(v.club_id), 'club'),
    club_name: text(v.club_name) ?? 'Club',
    period_start: need(text(v.period_start), 'period start'),
    period_end: need(text(v.period_end), 'period end'),
    conversation_id: text(v.conversation_id),
    delivered_at: text(v.delivered_at),
    commission_earned: amount('commission_earned'),
    rakeback_earned: amount('rakeback_earned'),
    sent_to_players: amount('sent_to_players'),
    sent_to_agents: amount('sent_to_agents'),
    kept: amount('kept'),
    own_play_commission: amount('own_play_commission'),
    downline_commission: amount('downline_commission'),
  };
}

export function parseAgentSelfServe(v: unknown): AgentSelfServe {
  if (!isRow(v) || v.success !== true || !Array.isArray(v.balances) || !Array.isArray(v.statements))
    throw new Error('Agent Statements Could Not Be Verified.');
  return { balances: v.balances.map(parseBalance), statements: v.statements.map(parseStatement) };
}

export const MonthlyStatementsService = {
  async getClubMonthlyPnl(clubId: string, months = 6): Promise<MonthlyPnl[]> {
    const { data, error } = await supabase.rpc('fn_club_monthly_pnl', {
      p_club_id: clubId,
      p_months: months,
    });
    if (error) throw error;
    if (!isRow(data) || data.success !== true || !Array.isArray(data.months)) {
      const e = new Error('Monthly Statement Could Not Be Verified.');
      reportError(e, 'MonthlyStatementsService.getClubMonthlyPnl');
      throw e;
    }
    return data.months.map(parseMonthlyPnl);
  },

  async getMyAgentStatements(clubId?: string, limit = 26): Promise<AgentSelfServe> {
    const { data, error } = await supabase.rpc('fn_my_agent_statements', {
      p_club_id: clubId ?? null,
      p_limit: limit,
    });
    if (error) throw error;
    return parseAgentSelfServe(data);
  },
};
