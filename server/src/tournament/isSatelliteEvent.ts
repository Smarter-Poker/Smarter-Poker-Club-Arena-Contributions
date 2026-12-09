/** Tournament identity from a persisted event or a partial projection of its fields.
 * A target links a feeder to its next tournament. A tournament name, the size
 * of a prize pool, and an advertised seat count do not establish that link.
 */
export interface SatelliteIdentity {
  format_contract?: unknown;
  variant?: unknown;
  tournament_type?: unknown;
  satellite_target_id?: unknown;
  satellite_target?: unknown;
}

export function isSatelliteEvent(row: SatelliteIdentity | null | undefined): boolean {
  if (!row) return false;
  return (
    row.format_contract === 'seat-first-satellite-v1' ||
    String(row.variant ?? '').toLowerCase() === 'satellite' ||
    String(row.tournament_type ?? '').toUpperCase() === 'SATELLITE' ||
    Boolean(row.satellite_target_id || row.satellite_target)
  );
}
