/**
 * THE ENGINE DOORS A SPECTATOR PROOF MAY SEE (2026-12-05, release custody)
 *
 * The spectator proofs refuse every request that could seat a player or move a
 * chip, and they used to read "any non-GET to the engine host except
 * /heartbeat" as such a request. The Smarter HUD (2026-12-03) asks the engine
 * for its packets with POST: /hud/table, /hud/player and /hud/me are reads
 * (server/src/handlers/playerHud.ts, "the engine's read endpoints"; nothing is
 * stored, and an observer is answered 403 or 404). From the first deploy that
 * carried the HUD client, the seat-move proof counted the table page's own
 * POST /hud/table as a refused participation write and Post-Deploy E2E went
 * red on every push (run 47421470707 and the six before it).
 *
 * The doors are named here once. A proof still aborts them (a controlled
 * browser sends the engine nothing it does not have to); it only stops calling
 * them participation. The law
 * tests/a-hud-read-is-not-a-participation-write.law.test.ts keeps this list
 * equal to the routes the HUD handler serves, so a fourth HUD door cannot
 * break the proofs again.
 */
export const ENGINE_HUD_READ_DOORS = ['/hud/table', '/hud/player', '/hud/me'] as const;

function normalized(pathname: string): string {
  return pathname.toLowerCase().replace(/\/+$/, '');
}

/** A POST the HUD reads with: never a seat, a chip or a stored row. */
export function isEngineHudRead(pathname: string): boolean {
  const path = normalized(pathname);
  return ENGINE_HUD_READ_DOORS.some((door) => path === door);
}

/** A non-GET engine request that is not participation: presence, or a HUD read. */
export function isEngineDoorThatIsNotParticipation(pathname: string): boolean {
  return normalized(pathname).endsWith('/heartbeat') || isEngineHudRead(pathname);
}
