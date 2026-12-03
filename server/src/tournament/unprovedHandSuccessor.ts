/**
 * AN UNPROVED HAND BELONGS TO A SUCCESSOR GENERATION (2026-10-06).
 *
 * A tournament hand whose authoritative commit was never proved leaves its
 * F06 permit in phase `attempted` on an engine that has been fenced and
 * stopped. Three doors are then shut for as long as the manager keeps its
 * lease generation:
 *
 *   1. the stopped engine will never settle again, so the permit never clears;
 *   2. the manager refuses to replace an engine that still holds a permit;
 *   3. `fn_ca_resume_hand_submission` refuses the generation that retained the
 *      hand ("the original generation ... is never its own successor"), and
 *      `fn_f06_abort_abandoned_generation` refuses a generation that is live.
 *
 * On 2026-10-06 a database stall left 78 tables of two events in exactly this
 * state. Every hand was retained and replayable; the recovery asked the same
 * closed door every fifteen seconds for an hour and forty minutes, because the
 * only thing the platform's own resolution needs - a different lease
 * generation - was something only a process restart ever supplied.
 *
 * So the manager hands the event to a successor generation itself. Nothing is
 * settled, voided or reconstructed here: the successor meets the retained
 * hand at admission and takes the door that was always designed for it.
 */
export interface RetainedPermitView {
  readonly phase: string;
  readonly binding: { readonly lease_generation: string };
}

export function unprovedHandNeedsSuccessorGeneration(input: {
  permit: RetainedPermitView | null | undefined;
  managerLeaseGeneration: string | null | undefined;
  engineReleasedProcessOwnership: boolean;
}): boolean {
  const { permit, managerLeaseGeneration } = input;
  if (!permit || !managerLeaseGeneration) return false;
  if (!input.engineReleasedProcessOwnership) return false;
  // Every other phase has an owner in this generation: unknown, reserved and
  // terminated are retired by the stopped-original custody path.
  if (permit.phase !== 'attempted') return false;
  return permit.binding.lease_generation === managerLeaseGeneration;
}

/**
 * AN UNRETAINED ORIGINAL STOP ALSO BELONGS TO A SUCCESSOR GENERATION (2026-12-02).
 *
 * When a tournament table engine dies with an unretained HandContinuationLane
 * (e.g. hand_continuation_unproven), performStop() joins every owned writer and
 * then rejects with "retains unproven original hand custody" BEFORE releasing
 * its process slot, memoizing that rejected teardownPromise. No same-generation
 * retry of engine.stop() can ever resolve or release process ownership.
 *
 * Incident 153d749a (table 6d0887b5, tournament ebce6aa9): recovery threw on
 * !hasReleasedProcessOwnership() and blindly retried the memoized rejection 22
 * times over 304s until GameServer.STUCK_TOURNAMENT_TABLE_MS (300s) requested
 * a successor drain, guaranteeing PokerTablesFrozen fired at 300s.
 *
 * Requesting the successor drain immediately once stop() has settled in this
 * irreversible state preserves every custody guard (no live hands interrupted,
 * no claimed seat-move boundary, no settlement in flight, exact attempted
 * permit of this lease generation) while eliminating the 5-minute retry stall.
 */
export function unretainedOriginalStopNeedsSuccessorGeneration(input: {
  permit: RetainedPermitView | null | undefined;
  managerLeaseGeneration: string | null | undefined;
  engineReleasedProcessOwnership: boolean;
  engineRetainsUnprovenOriginalHandCustody: boolean;
  engineHasClaimedTournamentMoveBoundary: boolean;
  engineHasSettlementInFlight: boolean;
}): boolean {
  const { permit, managerLeaseGeneration } = input;
  if (!permit || !managerLeaseGeneration) return false;
  if (input.engineReleasedProcessOwnership) return false;
  if (!input.engineRetainsUnprovenOriginalHandCustody) return false;
  if (input.engineHasClaimedTournamentMoveBoundary) return false;
  if (input.engineHasSettlementInFlight) return false;
  if (permit.phase !== 'attempted') return false;
  return permit.binding.lease_generation === managerLeaseGeneration;
}

/**
 * A SUCCESSOR DRAIN HELD ONLY BY PARKED TABLES CAN NEVER FINISH (2026-12-02).
 *
 * The drain waits for every running table to reach a hand boundary, which is
 * right while a table has cards in front of its players. A table that is
 * parked by design with no decision clock running has nobody to wait for: if
 * it is still not at a boundary it is holding something this generation
 * cannot resolve, and the drain would wait on it for ever. On 2026-12-02
 * three events (572 players) sat exactly there for twenty minutes.
 *
 * Returns the tables holding the drain, only once the drain is older than
 * `overdueMs` AND every one of them is parked that way. One table still
 * playing a hand returns null: a long hand is never a wedge.
 */
export const SUCCESSOR_DRAIN_OVERDUE_MS = 3 * 60_000;

export interface SuccessorDrainTableView {
  isRunning(): boolean;
  isBetweenHands(): boolean;
  isPreparedOriginalParkedForSuccessor?(): boolean;
  isPausedByDesign?(): boolean;
  hasLiveDecisionClock?(): boolean;
}

export function successorDrainHeldOnlyByParkedTables(input: {
  requestedAtMs: number;
  handoffIssued: boolean;
  nowMs: number;
  tables: Iterable<readonly [string, SuccessorDrainTableView]>;
  overdueMs?: number;
}): string[] | null {
  if (input.handoffIssued || !(input.requestedAtMs > 0)) return null;
  if (input.nowMs - input.requestedAtMs < (input.overdueMs ?? SUCCESSOR_DRAIN_OVERDUE_MS))
    return null;
  const holding: string[] = [];
  for (const [tableId, table] of input.tables) {
    if (!table.isRunning()) continue;
    if (table.isBetweenHands() || table.isPreparedOriginalParkedForSuccessor?.() === true) continue;
    if (table.isPausedByDesign?.() !== true || table.hasLiveDecisionClock?.() !== false)
      return null;
    holding.push(tableId);
  }
  return holding.length > 0 ? holding : null;
}

export interface HandBoundaryView {
  isRunning(): boolean;
  isBetweenHands(): boolean;
}

/**
 * The hand-off stops every table of the event. A table with cards in the air
 * finishes the hand in front of its players first; a stopped engine has none.
 */
export function everyOtherTableIsAtAHandBoundary<E extends HandBoundaryView>(
  engines: Iterable<E>,
  stoppedOriginal: E
): boolean {
  for (const engine of engines) {
    if (engine === stoppedOriginal || !engine.isRunning()) continue;
    if (!engine.isBetweenHands()) return false;
  }
  return true;
}
