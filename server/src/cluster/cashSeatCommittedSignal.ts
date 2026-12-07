/**
 * A CASH CHAIR WAS TAKEN AND ITS TABLE IS FULL (2026-11-22). In-process,
 * synchronous, never awaited, like seatBoundarySignals.
 *
 * Raised by a cash table engine at the two moments it already learns a chair
 * was taken: the player's client reporting its committed buy-in
 * (ServerTableEngine.noteSeatArrival, state `seated`) and the hand boundary
 * adopting a roster that gained a player (ServerTableEngineBase.adoptSeatRoster).
 * The fleet listens and asks for the game's line at once when the game is full
 * with nobody waiting (HorseLineOnArrival). One listener: the fleet of this
 * process. A listener that throws never reaches the table engine.
 */
type CashSeatCommittedListener = (tableId: string) => void;

let listener: CashSeatCommittedListener | null = null;
let loneHumanListener: CashSeatCommittedListener | null = null;
let wakeCashTableListener: CashSeatCommittedListener | null = null;

/** The fleet registers itself on start and clears itself on stop. */
export function onCashSeatCommitted(fn: CashSeatCommittedListener | null): void {
  listener = fn;
}

/** A cash table this engine deals just filled a chair. */
export function noteCashSeatCommitted(tableId: string | null | undefined): void {
  if (!tableId || !listener) return;
  try {
    listener(tableId);
  } catch {
    /* The table engine never pays for the fleet's answer. */
  }
}

/** The fleet registers a lone-human rescue listener on start and clears it on stop. */
export function onLoneHumanSeated(fn: CashSeatCommittedListener | null): void {
  loneHumanListener = fn;
}

/**
 * A human just took a seat at a cash table that is still below its deal
 * threshold (`committed.length < minPlayersToDeal()`). Notifies the fleet to
 * run a debounced targeted single-table rescue immediately instead of waiting
 * up to 30 seconds for the next seeding cycle.
 */
export function noteLoneHumanSeated(tableId: string | null | undefined): void {
  if (!tableId || !loneHumanListener) return;
  try {
    loneHumanListener(tableId);
  } catch {
    /* The table engine never pays for the fleet's answer. */
  }
}

/** GameServer registers a wake listener on start and clears it on stop. */
export function onWakeCashTable(fn: CashSeatCommittedListener | null): void {
  wakeCashTableListener = fn;
}

/** Wake a dormant cash table engine's waiting loop immediately after seating a player. */
export function wakeCashTable(tableId: string | null | undefined): void {
  if (!tableId || !wakeCashTableListener) return;
  try {
    wakeCashTableListener(tableId);
  } catch {
    /* Best-effort wake; the table engine's normal poll remains the backstop. */
  }
}
