import { isSatelliteEvent } from '../../server/src/tournament/isSatelliteEvent';
import { supabase } from '../lib/supabase';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { parseSatelliteAwardPlan } from '../components/tournament/details/useSatelliteAwardPlan';

/** A bust this close to the paid places can still move into them when the
 *  settlement ranks every bust again; anything deeper cannot be paid. */
export const SATELLITE_RERANK_MARGIN = 1;

/**
 * The satellite result card follows committed awards.
 *
 * Satellite 414b178c: KingFish busted with 20 left and his card read "19th,
 * Total Payout 0". The bust commit's place is provisional; the satellite
 * settlement (fn_settle_satellite_qualifiers, 40 seconds later) ranked every
 * bust again and paid the 2-chip left over, recording "20th, 2". The card had
 * taken the provisional figures as the result and never looked again.
 *
 * A chip satellite can now pay a cash-only left over in the bust transaction.
 * That player's exact payout receipt makes their result final early. Everyone
 * else near the seats waits for the tournament's settlement.
 */
export type SatelliteBustResult =
  | { state: 'not_satellite' }
  | { state: 'awaiting_result' }
  /** Not settled yet. `awardDepth` is the deepest place the frozen plan pays
   *  (seats plus a left-over place); null before the plan exists. */
  | { state: 'open'; awardDepth: number | null; recordedPlace: number | null }
  | { state: 'settled'; place: number; prize: number };

interface EventRow {
  status?: string | null;
  variant?: string | null;
  tournament_type?: string | null;
  satellite_target_id?: string | null;
  satellite_target?: string | null;
}

export { isSatelliteEvent };

export async function readSatelliteBustResult(
  tournamentId: string,
  userId: string,
  signal: AbortSignal,
  finishSequence?: string
): Promise<SatelliteBustResult> {
  const { data: event, error: eventError } = await runWithRequestDeadline(
    (s) =>
      supabase
        .from('tournaments')
        .select(
          'status, format_contract, variant, tournament_type, satellite_target_id, satellite_target'
        )
        .eq('id', tournamentId)
        .abortSignal(s)
        .maybeSingle(),
    { signal }
  );
  if (eventError) throw eventError;
  const row = event as EventRow | null;
  if (!isSatelliteEvent(row)) return { state: 'not_satellite' };
  const status = String(row?.status ?? '').toUpperCase();
  // A cancelled satellite has its own exit (tournamentCancellationExit).
  if (status === 'CANCELLED') return { state: 'not_satellite' };
  const { data: entry, error: entryError } = await runWithRequestDeadline(
    (s) =>
      supabase
        .from('tournament_players')
        .select('position, prize, elimination_sequence')
        .eq('tournament_id', tournamentId)
        .eq('user_id', userId)
        .abortSignal(s)
        .maybeSingle(),
    { signal }
  );
  if (entryError) throw entryError;
  // Re-entry reuses this player's row. A sequenced report can settle only from its own bust.
  if (
    finishSequence !== undefined &&
    (entry?.elimination_sequence == null || String(entry.elimination_sequence) !== finishSequence)
  )
    return { state: 'awaiting_result' };
  const rawPlace = Number((entry as { position?: unknown } | null)?.position);
  const place = Number.isSafeInteger(rawPlace) && rawPlace >= 1 ? rawPlace : null;
  const rawPrize = (entry as { prize?: unknown } | null)?.prize;
  const prize = rawPrize == null ? NaN : Number(rawPrize);
  if (status !== 'COMPLETED') {
    const { data: rawPlan, error: planError } = await runWithRequestDeadline(
      (s) =>
        supabase
          .rpc('fn_ca_satellite_award_plan', { p_tournament_id: tournamentId })
          .abortSignal(s),
      { signal }
    );
    if (planError) throw planError;
    const plan = parseSatelliteAwardPlan(rawPlan);
    // The chip bust writer commits this receipt and the standings together.
    // A standing alone can still be provisional, including for Diamond events.
    if (
      plan &&
      place !== null &&
      place === plan.seats + 1 &&
      place === plan.remainderPosition &&
      prize > 0 &&
      prize === plan.remainderValue
    ) {
      const { data: receipt, error } = await runWithRequestDeadline(
        (s) =>
          supabase
            .from('tournament_payouts')
            .select('id')
            .eq('tournament_id', tournamentId)
            .eq('user_id', userId)
            .eq('source', 'satellite_remainder')
            .eq('position', place)
            .eq('amount', prize)
            .eq('idempotency_key', `tourney:${tournamentId}:satellite_remainder:place:${place}`)
            .abortSignal(s)
            .maybeSingle(),
        { signal }
      );
      if (error) throw error;
      if (receipt?.id) return { state: 'settled', place, prize };
    }
    const awardDepth = plan
      ? plan.seats +
        (plan.remainderPosition !== null && plan.remainderPosition > plan.seats ? 1 : 0)
      : null;
    return { state: 'open', awardDepth, recordedPlace: place };
  }
  // A completed satellite with no recorded place for this player is not yet
  // readable as a result; the card stays Pending rather than guess.
  if (place === null || !Number.isFinite(prize) || prize < 0) return { state: 'awaiting_result' };
  return { state: 'settled', place, prize };
}
