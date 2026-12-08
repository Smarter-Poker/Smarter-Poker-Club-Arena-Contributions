/**
 * THE SMARTER HUD ROLLOUT, CLIENT SIDE (2026-12-06, wave 3 lane B).
 *
 * The browser reaches the rollout only through these database functions (wave 3 migration, lane A). Each is a
 * SECURITY DEFINER door that checks the caller itself; the staff doors refuse anyone who is not platform staff
 * (`fn_is_platform_admin()`), so the client guard on the staff page is presentation, never authority.
 *
 *   fn_player_hud_staff_overview()                          -> { ok, beta[], revoked[] }
 *   fn_player_hud_staff_find_player(p_query)                -> { ok, players[] }
 *   fn_player_hud_staff_set_beta(p_user_id, p_on)           -> { ok } | { ok: false, reason }
 *   fn_player_hud_staff_set_revoked(p_user_id, p_revoked, p_reason) -> { ok } | { ok: false, reason }
 *   fn_player_hud_staff_reports(p_limit)                    -> { ok, reports[] }
 *   fn_player_hud_report_problem(p_table_id, p_hand_number, p_opponent_id, p_message, p_context) -> { ok, id }
 *
 * Every function here returns an answer and never throws. "Could not tell" (a transport error, an answer
 * of the wrong shape) is its own outcome, never an empty list (CLAUDE.md 10.86 rule 2).
 */
import { supabase } from '../../lib/supabase';
import { runningBuildId } from '../../lib/buildIdentity';
import { HUD_REPORT_MAX_PNG_CHARS, HUD_REPORT_PNG_PREFIX } from './hudReportImage';
import type { PlayerHudFormat } from './playerHudTypes';

export const HUD_STAFF_OVERVIEW_RPC = 'fn_player_hud_staff_overview' as const;
export const HUD_STAFF_FIND_RPC = 'fn_player_hud_staff_find_player' as const;
export const HUD_STAFF_SET_BETA_RPC = 'fn_player_hud_staff_set_beta' as const;
export const HUD_STAFF_SET_REVOKED_RPC = 'fn_player_hud_staff_set_revoked' as const;
export const HUD_STAFF_REPORTS_RPC = 'fn_player_hud_staff_reports' as const;
export const HUD_REPORT_PROBLEM_RPC = 'fn_player_hud_report_problem' as const;

/** The database's own limits, mirrored so the form refuses before it sends. */
export const HUD_REPORT_MAX_CHARS = 1000;
export const HUD_FIND_MIN_CHARS = 2;
export const HUD_REVOKE_REASON_MIN_CHARS = 3;
export const HUD_REVOKE_REASON_MAX_CHARS = 200;

export interface HudStaffBetaRow {
  userId: string;
  username: string;
  addedAt: string | null;
}
export interface HudStaffRevokedRow {
  userId: string;
  username: string;
  reason: string;
  revokedAt: string | null;
}
export interface HudStaffPlayer {
  userId: string;
  username: string;
}
export interface HudStaffReport {
  hasScreenshot: boolean;
  id: string;
  userId: string | null;
  username: string;
  tableId: string | null;
  handNumber: number | null;
  opponentId: string | null;
  message: string;
  context: Record<string, unknown>;
  createdAt: string | null;
}

export type HudAnswer<T> = { ok: true; value: T } | { ok: false; reason: string; message: string };

const MESSAGES: Record<string, string> = {
  not_staff: 'Staff Only',
  signed_out: 'Sign In Again',
  rate_limited: 'Too Many Reports. Try Again In An Hour',
  too_long: 'That Is Too Long. Keep It Under 1,000 Characters',
  not_found: 'That Player Was Not Found',
  missing_attachment: 'This Report Has No Screenshot',
  invalid_screenshot: 'Choose A Valid Screenshot',
  beta_only: 'Screenshot Reports Are Available To Active HUD Testers',
  invalid_request: 'That Request Was Not Valid',
  reason_required: 'Write A Short Reason',
  unreadable: 'Could Not Read The Answer',
  transport: 'Could Not Reach The Server',
};

function refused<T>(reason: string): HudAnswer<T> {
  return { ok: false, reason, message: MESSAGES[reason] ?? 'That Did Not Go Through' };
}

const text = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : fallback;
const textOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value ? value : null;
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** One call through supabase.rpc, folded to ok/refused/could-not-tell. */
async function call(
  name: string,
  args: Record<string, unknown> | undefined
): Promise<HudAnswer<Record<string, unknown>>> {
  try {
    const { data, error } = args ? await supabase.rpc(name, args) : await supabase.rpc(name);
    if (error) return refused('transport');
    const row = record(data);
    if (row.ok === true) return { ok: true, value: row };
    if (row.ok === false) return refused(text(row.reason, 'unreadable') || 'unreadable');
    return refused('unreadable');
  } catch {
    return refused('transport');
  }
}

function list<T>(value: unknown, read: (row: Record<string, unknown>) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const out: T[] = [];
  for (const raw of value) {
    const row = read(record(raw));
    if (row) out.push(row);
  }
  return out;
}

export async function fetchHudStaffOverview(): Promise<
  HudAnswer<{ beta: HudStaffBetaRow[]; revoked: HudStaffRevokedRow[] }>
> {
  const answer = await call(HUD_STAFF_OVERVIEW_RPC, undefined);
  if (!answer.ok) return answer;
  const beta = list(answer.value.beta, (r) =>
    typeof r.user_id === 'string'
      ? {
          userId: r.user_id,
          username: text(r.username, 'Player'),
          addedAt: textOrNull(r.added_at),
        }
      : null
  );
  const revoked = list(answer.value.revoked, (r) =>
    typeof r.user_id === 'string'
      ? {
          userId: r.user_id,
          username: text(r.username, 'Player'),
          reason: text(r.reason),
          revokedAt: textOrNull(r.revoked_at),
        }
      : null
  );
  if (!beta || !revoked) return refused('unreadable');
  return { ok: true, value: { beta, revoked } };
}

export async function findHudStaffPlayers(query: string): Promise<HudAnswer<HudStaffPlayer[]>> {
  const q = query.trim();
  if (q.length < HUD_FIND_MIN_CHARS) return { ok: true, value: [] };
  const answer = await call(HUD_STAFF_FIND_RPC, { p_query: q });
  if (!answer.ok) return answer;
  const players = list(answer.value.players, (r) =>
    typeof r.user_id === 'string'
      ? { userId: r.user_id, username: text(r.username, 'Player') }
      : null
  );
  return players ? { ok: true, value: players } : refused('unreadable');
}

export async function setHudStaffBeta(userId: string, on: boolean): Promise<HudAnswer<true>> {
  const answer = await call(HUD_STAFF_SET_BETA_RPC, { p_user_id: userId, p_on: on });
  return answer.ok ? { ok: true, value: true } : answer;
}

export async function setHudStaffRevoked(
  userId: string,
  revoked: boolean,
  reason: string
): Promise<HudAnswer<true>> {
  const why = reason.trim();
  if (revoked && why.length < HUD_REVOKE_REASON_MIN_CHARS) return refused('reason_required');
  const answer = await call(HUD_STAFF_SET_REVOKED_RPC, {
    p_user_id: userId,
    p_revoked: revoked,
    p_reason: why.slice(0, HUD_REVOKE_REASON_MAX_CHARS),
  });
  return answer.ok ? { ok: true, value: true } : answer;
}

export async function fetchHudStaffReports(limit = 50): Promise<HudAnswer<HudStaffReport[]>> {
  const answer = await call(HUD_STAFF_REPORTS_RPC, { p_limit: limit });
  if (!answer.ok) return answer;
  const reports = list(answer.value.reports, (r) =>
    r.id !== undefined && r.id !== null
      ? {
          id: String(r.id),
          hasScreenshot: r.has_screenshot === true,
          userId: textOrNull(r.user_id),
          username: text(r.username, 'Player'),
          tableId: textOrNull(r.table_id),
          handNumber:
            typeof r.hand_number === 'number' && Number.isFinite(r.hand_number)
              ? r.hand_number
              : null,
          opponentId: textOrNull(r.opponent_id),
          message: text(r.message),
          context: record(r.context),
          createdAt: textOrNull(r.created_at),
        }
      : null
  );
  return reports ? { ok: true, value: reports } : refused('unreadable');
}

export async function fetchHudReportImage(reportId: string): Promise<HudAnswer<string>> {
  const result = await call('fn_player_hud_staff_report_screenshot', { p_report_id: reportId });
  if (!result.ok) return result;
  const png = result.value.png;
  if (
    typeof png !== 'string' ||
    !png.startsWith('iVBORw0KGgo') ||
    png.length > HUD_REPORT_MAX_PNG_CHARS ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(png)
  )
    return refused('unreadable');
  return { ok: true, value: HUD_REPORT_PNG_PREFIX + png };
}

export interface HudProblemReport {
  attachment?: { preview: string; requestId: string };
  tableId: string;
  handNumber: number | null;
  opponentId: string | null;
  message: string;
  context: Record<string, unknown>;
}

export async function sendHudProblemReport(
  report: HudProblemReport
): Promise<HudAnswer<{ id: string | null }>> {
  const message = report.message.trim();
  if (!message) return refused('invalid_request');
  if (message.length > HUD_REPORT_MAX_CHARS) return refused('too_long');
  const attachment = report.attachment;
  if (
    attachment &&
    (!attachment.preview.startsWith(HUD_REPORT_PNG_PREFIX) ||
      attachment.preview.length - HUD_REPORT_PNG_PREFIX.length > HUD_REPORT_MAX_PNG_CHARS)
  ) {
    return refused('invalid_screenshot');
  }
  const answer = await call(
    attachment ? 'fn_player_hud_report_with_screenshot' : HUD_REPORT_PROBLEM_RPC,
    {
      ...(attachment && {
        p_png: attachment.preview.slice(HUD_REPORT_PNG_PREFIX.length),
        p_request_id: attachment.requestId,
      }),
      p_table_id: report.tableId,
      p_hand_number:
        typeof report.handNumber === 'number' && Number.isFinite(report.handNumber)
          ? Math.trunc(report.handNumber)
          : null,
      p_opponent_id: report.opponentId,
      p_message: message,
      p_context: report.context,
    }
  );
  if (!answer.ok) return answer;
  return { ok: true, value: { id: answer.value.id != null ? String(answer.value.id) : null } };
}

export const HUD_REPORT_SENT = 'Thanks. Your HUD Report Was Sent';

export function hudReportContext(
  format: PlayerHudFormat | null,
  family: string | null
): Record<string, unknown> {
  const width = typeof window !== 'undefined' ? window.innerWidth : 0;
  const height = typeof window !== 'undefined' ? window.innerHeight : 0;
  return {
    build: runningBuildId(),
    viewport: `${Math.round(width)}x${Math.round(height)}`,
    format: format ?? null,
    game: family ?? null,
  };
}

/** The context a report carries, printed as one short line (build, screen, format, game). */
export function hudReportContextLine(context: Record<string, unknown>): string {
  const parts: string[] = [];
  const build = typeof context.build === 'string' ? context.build.slice(0, 9) : '';
  if (build) parts.push(`Build ${build}`);
  if (typeof context.viewport === 'string' && context.viewport) parts.push(context.viewport);
  if (typeof context.format === 'string' && context.format) parts.push(context.format);
  if (typeof context.game === 'string' && context.game) parts.push(context.game);
  return parts.join(' · ');
}

/** "1 Player", "3 Players", "-- Players" while unknown: a count and its noun, singular for exactly one. */
export function hudCountLabel(n: number | null, singular: string, plural: string): string {
  if (n === null || !Number.isFinite(n)) return `-- ${plural}`;
  return `${n.toLocaleString('en-US')} ${n === 1 ? singular : plural}`;
}
