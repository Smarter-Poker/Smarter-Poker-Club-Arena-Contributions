/**
 * THE TOURNAMENT'S CURRENT BLIND LEVEL, AS THIS PROCESS KNOWS IT (2026-12-06).
 *
 * The tournament manager owns the level clock; a table engine deals hands at
 * the stakes on its own `tables` row and never learned the level NUMBER. The
 * free time bank per level (Dan 2026-12-06: "GIVE EACH PLAYER ONE TIME BANK
 * PER LEVEL, (THEY DO NOT CARRY OVER)") needs the number, so the manager
 * publishes it here every time it sets `currentLevel`, and the table engine
 * reads it when it deals.
 *
 * Unknown (no manager in this process yet) answers null, and a null level
 * grants nothing: a player is never handed a bank for a level nobody named.
 */
const levels = new Map<string, number>();

export function publishTournamentLevel(tournamentId: string, level: unknown): void {
  if (!tournamentId) return;
  const n = Number(level);
  if (Number.isSafeInteger(n) && n >= 0) levels.set(tournamentId, n);
}

export function tournamentLevelFor(tournamentId: string | null | undefined): number | null {
  if (!tournamentId) return null;
  return levels.get(tournamentId) ?? null;
}

export function forgetTournamentLevel(tournamentId: string): void {
  levels.delete(tournamentId);
}
