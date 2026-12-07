/**
 * WHICH EVENTS START FRESH AFTER A DEMAND HOLD (2026-12-07; tournament/guaranteedMttWaitsForPerson.ts explains
 * the rule). A leaf module with no imports, so the tournament manager can read it without loading the
 * cancellation lane. Empty for the whole life of an engine whose setting is 0 or 1.
 *
 * It is not the record of the hold: that is public.tournament_demand_holds. The discovery pass fills this from
 * the board's answer each time it releases a hold, a restarted engine included, immediately before it offers the
 * event to the start authority.
 */
const freshStarts = new Set<string>();
const FRESH_STARTS_MAX = 2_000;

/** The discovery pass released this event's hold: its launch stamps its own instant, not the advertised start. */
export function markStartsFreshAfterDemandHold(tournamentId: string): void {
  if (!tournamentId) return;
  if (freshStarts.size >= FRESH_STARTS_MAX) freshStarts.clear();
  freshStarts.add(tournamentId);
}

/** Read by the manager's launch. False for every event the hold never touched (all of them, switched off). */
export function startsFreshAfterDemandHold(tournamentId: unknown): boolean {
  return typeof tournamentId === 'string' && freshStarts.has(tournamentId);
}

/** Tests only. */
export function resetDemandHoldStartsForTests(): void {
  freshStarts.clear();
}
