export interface SatellitePayoutEvidence {
  id: string;
  tournament_id: string;
  user_id: string;
  position?: number | null;
  source: string;
  amount: number | string;
  recorded_by: string | null;
  metadata: unknown;
}

type DeliveryKind = 'seat' | 'ticket' | 'cash' | 'remainder';
export type RecordedSatelliteAward =
  | { kind: 'unknown' }
  | { kind: DeliveryKind; amount: number; remainderAmount: number };

function positiveCents(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  // Postgres numeric can include trailing zeros. Never round a fractional cent into a match.
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(value).trim());
  if (!match) return null;
  const cents = Number(match[1] + (match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

function delivery(row: SatellitePayoutEvidence, targetId: unknown): DeliveryKind | null {
  const metadata =
    row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>)
      : null;
  if (
    typeof targetId === 'string' &&
    metadata?.satellite_target_id != null &&
    metadata.satellite_target_id !== targetId
  )
    return null;
  const claimed = metadata?.delivery_kind;
  if (row.source === 'satellite_remainder')
    return claimed == null || claimed === 'remainder' || claimed === 'cash' ? 'remainder' : null;
  if (row.source === 'satellite_ticket' && row.recorded_by === 'credit_and_log')
    return claimed == null || claimed === 'cash' ? 'cash' : null;
  if (typeof targetId !== 'string' || metadata?.satellite_target_id !== targetId) return null;
  if (row.source === 'satellite_seat') return claimed == null || claimed === 'seat' ? 'seat' : null;
  if (
    row.source === 'satellite_ticket' &&
    metadata.delivery_kind === 'ticket' &&
    typeof metadata.ticket_id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(metadata.ticket_id)
  )
    return 'ticket';
  return null;
}

/** Prove the whole standing from this player's immutable receipts. A capped field can pay both
 * a seat (or its substitute) and the left over to the same finishing position. */
export function recordedSatelliteAward(
  rows: readonly SatellitePayoutEvidence[],
  tournamentId: string,
  targetId: unknown,
  userId: string,
  amount: unknown,
  position?: number | null
): RecordedSatelliteAward {
  const total = positiveCents(amount);
  const own = rows.filter((row) => row.tournament_id === tournamentId && row.user_id === userId);
  if (total === null || own.length === 0 || own.length > 2) return { kind: 'unknown' };
  const hasPlace = Number.isSafeInteger(position) && Number(position) > 0;
  let primary: { kind: Exclude<DeliveryKind, 'remainder'>; cents: number } | undefined;
  let remainder = 0;
  for (const row of own) {
    // Single legacy awards can be unranked. Two rows require the same proven finishing place.
    if ((row.position != null || own.length > 1) && (!hasPlace || row.position !== position))
      return { kind: 'unknown' };
    const cents = positiveCents(row.amount);
    const kind = delivery(row, targetId);
    if (typeof row.id !== 'string' || !row.id || !kind || cents === null)
      return { kind: 'unknown' };
    if (kind === 'remainder') {
      if (remainder > 0) return { kind: 'unknown' };
      remainder = cents;
    } else {
      if (primary) return { kind: 'unknown' };
      primary = { kind, cents };
    }
  }
  if (own.length === 2 && own[0].id === own[1].id) return { kind: 'unknown' };
  if ((primary?.cents ?? 0) + remainder !== total) return { kind: 'unknown' };
  return primary
    ? { kind: primary.kind, amount: primary.cents / 100, remainderAmount: remainder / 100 }
    : { kind: 'remainder', amount: remainder / 100, remainderAmount: 0 };
}
