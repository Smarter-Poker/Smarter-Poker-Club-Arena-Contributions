/**
 * THE SATELLITE BUBBLE LINES, FROM THE FROZEN AWARD PLAN (Dan 2026-12-08).
 *
 * A satellite's award plan (tournament_satellite_entitlements, frozen when
 * entry closes) holds one `seat_or_cash` row per seat at positions 1..seats
 * and, when the pool does not divide into whole tickets, at most one `cash`
 * row for the left over at position seats + 1. When the field is smaller than
 * the seats the pool buys, the left over is folded into the last seat row and
 * there is no separate left-over place. A pool smaller than one ticket has no
 * seat at all: one `cash` row pays 1st.
 *
 * Satellite 414b178c froze 19 seats at 25 and a 2-chip left over for 20th.
 * The engine and the Horses both read the award depth (20) as the money line,
 * so at 20 left the table announced "Bubble Burst" and the Horses believed
 * they were in the money with a seat still to win. The left-over place is not
 * a seat: the bubble a satellite plays for is its last seat. These lines are
 * the one definition both the hand-for-hand stage and the Horses' tournament
 * context read.
 */

/**
 * A left over worth at least this share of one ticket is a prize worth
 * deciding hand for hand too (Dan 2026-12-08: "big left over gets
 * hand-for-hand"). 25%: satellite 8c42f15e's 10.50 left over on a 25 ticket
 * (42%) is a real prize a player should not lose to a faster table, while
 * 414b178c's 2 on 25 (8%) is not worth slowing every table for. Below the
 * share, hand-for-hand starts one off the seats as before.
 */
export const SATELLITE_LEFT_OVER_HAND_FOR_HAND_SHARE = 0.25;

export interface SatelliteAwardPlanRow {
  position?: number | string | null;
  award_kind?: string | null;
  ticket_value?: number | string | null;
  remainder_value?: number | string | null;
}

export interface SatelliteBubbleLines {
  /** Seats (seat_or_cash rows) the plan awards. */
  seats: number;
  /** Every place the plan pays: seats plus a separate left-over place. */
  awardDepth: number;
  /** The value of one seat ticket (0 when the plan has no seat). */
  ticketValue: number;
  /** The separate left-over cash place, or null when there is none. */
  leftOverPlace: number | null;
  /** The left-over value paid at leftOverPlace (0 when none). */
  leftOverValue: number;
  /**
   * The satellite's bubble: the last seat, or the single cash place of a
   * plan with no seat. Inside this line nothing reopens the deal.
   */
  paidLine: number;
  /**
   * The place hand-for-hand protects: the left-over place when it is worth
   * SATELLITE_LEFT_OVER_HAND_FOR_HAND_SHARE of a ticket, otherwise paidLine.
   * Hand-for-hand starts at handForHandLine + 1 left.
   */
  handForHandLine: number;
}

function money(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return 0;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Derive the bubble lines from the frozen plan rows. Returns null for a plan
 * that is not the shape the materializer writes (gaps, an unknown kind, a
 * cash row before a seat, more than one cash row, a negative or unreadable
 * value): an unreadable plan is UNKNOWN, never a guessed line.
 */
export function satelliteBubbleLines(
  rows: readonly SatelliteAwardPlanRow[] | null | undefined
): SatelliteBubbleLines | null {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const parsed: Array<{
    position: number;
    kind: 'seat_or_cash' | 'cash';
    ticket: number;
    remainder: number;
  }> = [];
  for (const row of rows) {
    const position = Number(row?.position);
    const kind = row?.award_kind;
    const ticket = money(row?.ticket_value);
    const remainder = money(row?.remainder_value);
    if (!Number.isSafeInteger(position) || position < 1) return null;
    if (kind !== 'seat_or_cash' && kind !== 'cash') return null;
    if (ticket === null || remainder === null) return null;
    parsed.push({ position, kind, ticket, remainder });
  }
  parsed.sort((a, b) => a.position - b.position);
  if (parsed.some((row, index) => row.position !== index + 1)) return null;
  const seats = parsed.filter((row) => row.kind === 'seat_or_cash').length;
  const cashRows = parsed.length - seats;
  // Seats first, then at most one cash place directly after them.
  if (cashRows > 1) return null;
  if (cashRows === 1 && parsed[parsed.length - 1].kind !== 'cash') return null;
  const ticketValue = parsed.reduce(
    (max, row) => (row.kind === 'seat_or_cash' ? Math.max(max, row.ticket) : max),
    0
  );
  const cashRow = cashRows === 1 ? parsed[parsed.length - 1] : null;
  const leftOverPlace = seats > 0 && cashRow && cashRow.remainder > 0 ? cashRow.position : null;
  const leftOverValue = leftOverPlace !== null && cashRow ? cashRow.remainder : 0;
  const paidLine = seats > 0 ? seats : parsed.length;
  const bigLeftOver =
    leftOverPlace !== null &&
    ticketValue > 0 &&
    leftOverValue >= SATELLITE_LEFT_OVER_HAND_FOR_HAND_SHARE * ticketValue;
  return {
    seats,
    awardDepth: parsed.length,
    ticketValue,
    leftOverPlace,
    leftOverValue,
    paidLine,
    handForHandLine: bigLeftOver && leftOverPlace !== null ? leftOverPlace : paidLine,
  };
}
