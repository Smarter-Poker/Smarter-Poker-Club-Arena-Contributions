/**
 * A LIVE TABLE IS NOT ALWAYS ON A /table/ URL (2026-12-01).
 *
 * The persistent table layer (src/components/table/PersistentTableLayer.tsx)
 * keeps every open table mounted, dealing and connected on every route: a
 * player can be in the lobby, the cashier or their profile while a hand is
 * live behind it. So "the URL is not /table/" proves nothing about whether a
 * reload would drop a player out of a hand.
 *
 * MultiTablePage holds this while any table tab is open; anything that would
 * replace the document on its own (the New Version Available auto-reload)
 * asks hasLiveTables() first. Each hold is released only by its own release
 * function, and releasing twice is harmless.
 */
const holds = new Set<symbol>();

/** Hold while a table is open. Returns the release for this hold only. */
export function holdLiveTables(): () => void {
  const hold = Symbol('live-table');
  holds.add(hold);
  return () => {
    holds.delete(hold);
  };
}

/** True while any table is held open in this document. */
export function hasLiveTables(): boolean {
  return holds.size > 0;
}
