/**
 * A GUARANTEED MTT NOBODY HAS ENTERED IS CANCELLED AT ITS START, NOT DEALT (2026-12-07, built and switched off).
 *
 * services/humanDemandHorseSupply.ts rule C is the decision (guaranteedMttStartVerdict). This file is the one
 * effect it has: offering the event to the platform's one cancellation authority, atomic_cancel_tournament, which
 * refunds every entry in full through the refund entitlements each registration wrote (a horse exactly as a
 * person, CLAUDE.md 10.5), returns any ticket, reverses the fees, closes the event's banks at exact zero and
 * writes the immutable receipt, all in one transaction. Nothing here writes a wallet row, and nothing here repairs
 * anything afterwards (CLAUDE.md 10.9, 10.12): either the authority cancelled the event whole, or the event is
 * started exactly as it is today.
 *
 * The authority itself refuses an event that has started, launched or dealt a hand, so this can never void play.
 *
 * BEFORE THE ASK, ONE FRESH READ. The start decision may rest on a roster answer up to a minute old. A person who
 * registered in that minute, a seat somebody won in a satellite, or an unredeemed ticket for the event all mean
 * the event is wanted: it is not cancelled, and the caller starts it. A read that could not tell cancels nothing.
 *
 * WHAT IS LEFT (said plainly): a person whose registration commits between this read and the authority's row
 * locks is refunded in full by the same receipt and sees the event cancelled. The window is one request long.
 */
import { throughCancellationLane } from './cancellationLane.js';
import { isCancellationLaneBusy } from './emptyPastStartEvent.js';
import type { TournamentDemandNow } from '../services/tournamentHumanEntry.js';

export type UnattendedCancelOutcome =
  /** The authority cancelled it and its receipt says every bank is settled. */
  | { outcome: 'cancelled'; entrants: number; refundedCount: number; totalRefunded: number }
  /** Somebody wants it (a person, a satellite seat, a ticket): start it as today. */
  | { outcome: 'wanted'; why: 'person_entered' | 'satellite_entry' | 'ticket_pending' }
  /** Nobody at all is on the roster any more: the existing empty-event rule owns it. */
  | { outcome: 'empty' }
  /** The fresh read could not tell. Nothing was asked. */
  | { outcome: 'unknown' }
  /** The cancellation lane was busy for the whole bounded ask. Nothing was written. */
  | { outcome: 'lane_busy'; message: string }
  /** The authority refused, or answered with a receipt that is not a settled cancellation. */
  | { outcome: 'refused'; message: string }
  /** The owner stopped or the maintenance boundary arrived before the ask. */
  | { outcome: 'stopped' };

interface CancelReply {
  data?: unknown;
  error?: { code?: string | null; message?: string | null } | null;
}

export async function cancelUnattendedGuaranteedMtt(deps: {
  tournamentId: string;
  readDemand: (tournamentId: string) => Promise<TournamentDemandNow | null>;
  /** One call of atomic_cancel_tournament for this event. */
  cancel: () => PromiseLike<CancelReply>;
  canContinue: () => boolean;
  pause?: (ms: number) => Promise<void>;
}): Promise<UnattendedCancelOutcome> {
  if (!deps.canContinue()) return { outcome: 'stopped' };
  const demand = await deps.readDemand(deps.tournamentId);
  if (!deps.canContinue()) return { outcome: 'stopped' };
  if (demand === null) return { outcome: 'unknown' };
  if (demand.humanEntered) return { outcome: 'wanted', why: 'person_entered' };
  if (demand.satelliteEntry) return { outcome: 'wanted', why: 'satellite_entry' };
  if (demand.ticketPending) return { outcome: 'wanted', why: 'ticket_pending' };
  if (demand.entrants <= 0) return { outcome: 'empty' };

  const reply = await throughCancellationLane(deps.cancel, deps.pause, deps.canContinue);
  if (reply.error) {
    const message = String(reply.error.message ?? 'cancellation refused');
    return isCancellationLaneBusy(reply.error)
      ? { outcome: 'lane_busy', message }
      : { outcome: 'refused', message };
  }
  const receipt = (reply.data ?? null) as {
    fully_settled?: unknown;
    status?: unknown;
    refunded_count?: unknown;
    total_refunded?: unknown;
  } | null;
  if (!receipt || receipt.fully_settled !== true || receipt.status !== 'CANCELLED') {
    return {
      outcome: 'refused',
      message: 'the cancellation receipt is not a settled cancellation',
    };
  }
  return {
    outcome: 'cancelled',
    entrants: demand.entrants,
    refundedCount: Number(receipt.refunded_count) || 0,
    totalRefunded: Number(receipt.total_refunded) || 0,
  };
}

/* ------------------------------------------------------------------------------------------------------------
 * VALUE 2: HELD THROUGH LATE REGISTRATION (2026-12-07, built and switched off).
 *
 * services/humanDemandHorseSupply.ts decides ('hold_open'); these are the effects.
 *
 * THE HOLD IS WRITTEN ON THE BOARD, ONCE. public.tournament_demand_holds carries one row per held event: when
 * the hold began and when it closes. The launch monitors (fn_tournament_metrics, fn_tournament_launch_lateness_
 * metrics, fn_ca_launch_health) read that row through fn_ca_tournament_demand_start and measure a held event from
 * the end of its hold (its release, or its close), never from its advertised start. So a deliberate hold does not
 * page and an event that is still not started or cancelled after its hold ends pages exactly as before. An event
 * whose hold could not be recorded is NOT held: it is started as it is today, because an unrecorded hold would
 * page as a start nobody made.
 *
 * NOTHING IS KEPT ONLY IN MEMORY. The engine's decision is re-derived from the event's own row and roster every
 * pass; a restarted engine records the same hold again (the first row wins) and reads the release the same way.
 *
 * A HELD EVENT STARTS FRESH. When a person enters, the hold is released and the event is offered to the normal
 * start authority. It never played a hand, so its real start is that moment: startsFreshAfterDemandHold tells
 * the manager's launch not to book the advertised start as started_at (the database then stamps the launch's own
 * instant), so level 1 begins then, every entrant holds a full starting stack, and late registration, rebuys and
 * the add-on run their normal length from the real start.
 * ---------------------------------------------------------------------------------------------------------- */

/** How often a held event's roster is read fresh for a person. A person who enters is started within this. */
export const GUARANTEED_MTT_HOLD_DEMAND_READ_MS = 15_000;
/** Consecutive fresh reads that could not tell before a held event is started as it is today. */
export const GUARANTEED_MTT_HOLD_UNKNOWN_READS = 4;

interface RpcReply {
  data?: unknown;
  error?: { code?: string | null; message?: string | null } | null;
}

export type DemandHoldRecord =
  /** The board holds an open hold for this event, closing at `holdUntilMs` (the first recorded close wins). */
  | { outcome: 'held'; holdUntilMs: number }
  /** The board says this event's hold was already released: it is started, never held again. */
  | { outcome: 'released' }
  /** The database refused (not registering, not an MTT, a close out of range) or the write failed. */
  | { outcome: 'refused'; message: string };

/** Record (or re-read) the hold. One call of fn_ca_tournament_demand_hold_record. */
export async function recordDemandHold(
  record: () => PromiseLike<RpcReply>
): Promise<DemandHoldRecord> {
  let reply: RpcReply;
  try {
    reply = await record();
  } catch (err) {
    return { outcome: 'refused', message: err instanceof Error ? err.message : String(err) };
  }
  if (reply.error) return { outcome: 'refused', message: String(reply.error.message ?? 'refused') };
  const row = (reply.data ?? null) as {
    ok?: unknown;
    reason?: unknown;
    hold_until?: unknown;
    released_at?: unknown;
  } | null;
  if (!row || row.ok !== true)
    return { outcome: 'refused', message: String(row?.reason ?? 'the hold was not recorded') };
  if (row.released_at !== null && row.released_at !== undefined) return { outcome: 'released' };
  const holdUntilMs = Date.parse(String(row.hold_until ?? ''));
  if (!Number.isFinite(holdUntilMs))
    return { outcome: 'refused', message: 'the recorded hold has no readable close' };
  return { outcome: 'held', holdUntilMs };
}

/**
 * Release the hold because the event is about to be started. One call of fn_ca_tournament_demand_hold_release.
 * true the board held this event (it starts fresh), false it never did, null could not tell (it starts as any
 * late start does today).
 */
export async function releaseDemandHold(
  release: () => PromiseLike<RpcReply>
): Promise<boolean | null> {
  try {
    const reply = await release();
    if (reply.error) return null;
    const row = (reply.data ?? null) as { held?: unknown } | null;
    if (!row || typeof row.held !== 'boolean') return null;
    return row.held;
  } catch {
    return null;
  }
}

export {
  markStartsFreshAfterDemandHold,
  startsFreshAfterDemandHold,
  resetDemandHoldStartsForTests,
} from './demandHoldStarts.js';
