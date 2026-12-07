/**
 * MEMBER TIMEOUT REPORT (Dan 2026-12-06)
 *
 * Reads public.ca_club_member_timeouts: every server-made fold or check for a
 * member in the last 7, 14 or 30 days, with the hand, their cards and why,
 * plus the member's own taps that the client logged as late or unconfirmed.
 * The RPC applies the record's access rule itself and answers NULL to a
 * viewer who may not see it, which this service returns as null (hidden),
 * never as an empty report.
 */
import { supabase } from '../lib/supabase';

export type TimeoutReason = 'timeout' | 'sat_out' | 'late_action_refused' | string;

export interface MemberTimeoutRow {
  at: string;
  handNumber: number | null;
  tournamentName: string | null;
  tableName: string | null;
  holeCards: string | null;
  handClass: string | null;
  street: string | null;
  action: 'fold' | 'check' | string;
  toCall: number | null;
  beatSeconds: number | null;
  reason: TimeoutReason;
  lateByMs: number | null;
}

export interface MemberLateTap {
  at: string;
  code: string;
  count: number;
}

export interface MemberTimeoutReport {
  days: number;
  timeouts: MemberTimeoutRow[];
  lateTaps: MemberLateTap[];
}

export const TIMEOUT_REPORT_DAYS = [7, 14, 30] as const;

function numberOrNull(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** "Kh Kd" from the engine's [{rank, suit}] card list; null when unreadable. */
export function formatHoleCards(value: unknown): string | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const suitLetter: Record<string, string> = {
    hearts: 'h',
    diamonds: 'd',
    clubs: 'c',
    spades: 's',
  };
  const cards = value.map((card) => {
    const c = (card && typeof card === 'object' ? card : {}) as Record<string, unknown>;
    const rank = textOrNull(c.rank);
    const suit = suitLetter[String(c.suit ?? '').toLowerCase()];
    return rank && suit ? `${rank}${suit}` : null;
  });
  return cards.every(Boolean) ? cards.join(' ') : null;
}

/** Parse the RPC's jsonb; null means the viewer may not see this record. */
export function parseMemberTimeoutReport(data: unknown): MemberTimeoutReport | null {
  if (!data || typeof data !== 'object') return null;
  const row = data as Record<string, unknown>;
  const timeouts = Array.isArray(row.timeouts) ? row.timeouts : [];
  const lateTaps = Array.isArray(row.late_taps) ? row.late_taps : [];
  return {
    days: numberOrNull(row.days) ?? 14,
    timeouts: timeouts.map((entry) => {
      const t = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
      return {
        at: String(t.at ?? ''),
        handNumber: numberOrNull(t.hand_number),
        tournamentName: textOrNull(t.tournament_name),
        tableName: textOrNull(t.table_name),
        holeCards: formatHoleCards(t.hole_cards),
        handClass: textOrNull(t.hand_class),
        street: textOrNull(t.street),
        action: String(t.action ?? ''),
        toCall: numberOrNull(t.to_call),
        beatSeconds: numberOrNull(t.beat_seconds),
        reason: String(t.reason ?? 'timeout'),
        lateByMs: numberOrNull(t.late_by_ms),
      };
    }),
    lateTaps: lateTaps.map((entry) => {
      const t = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
      return {
        at: String(t.at ?? ''),
        code: String(t.code ?? ''),
        count: numberOrNull(t.count) ?? 1,
      };
    }),
  };
}

/** Plain-English reason, Title Case, no em dashes. */
export function timeoutReasonText(row: Pick<MemberTimeoutRow, 'reason' | 'lateByMs'>): string {
  if (row.reason === 'late_action_refused') {
    return row.lateByMs !== null
      ? `Tap Arrived ${(row.lateByMs / 1000).toFixed(1)} Seconds Late And Was Refused`
      : 'Tap Arrived Late And Was Refused';
  }
  if (row.reason === 'sat_out') return 'Folded While Sitting Out';
  return 'Clock Ran Out';
}

const MemberTimeoutService = {
  async getMemberTimeouts(
    clubId: string,
    userId: string,
    days: number,
    signal?: AbortSignal
  ): Promise<MemberTimeoutReport | null> {
    let request = supabase
      .rpc('ca_club_member_timeouts', { p_club_id: clubId, p_user_id: userId, p_days: days })
      .setHeader('x-client-info', 'club-arena-member-timeouts/1');
    if (signal && typeof (request as any).abortSignal === 'function') {
      request = (request as any).abortSignal(signal);
    }
    const { data, error } = await request;
    if (error) {
      throw Object.assign(new Error(error.message || 'Could Not Load The Timeout Report'), {
        code: (error as any).code,
      });
    }
    return parseMemberTimeoutReport(data);
  },
};

export default MemberTimeoutService;
