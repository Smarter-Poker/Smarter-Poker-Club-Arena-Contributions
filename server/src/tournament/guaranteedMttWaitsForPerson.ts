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
