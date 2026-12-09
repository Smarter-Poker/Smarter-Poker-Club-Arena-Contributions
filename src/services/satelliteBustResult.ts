import { supabase } from '../lib/supabase';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { parseSatelliteAwardPlan } from '../components/tournament/details/useSatelliteAwardPlan';

/** A bust this close to the paid places can still move into them when the
 *  settlement ranks every bust again; anything deeper cannot be paid. */
export const SATELLITE_RERANK_MARGIN = 1;

/**
 * A SATELLITE BUST IS SETTLED BY THE SATELLITE, NOT AT THE BUST (Dan 2026-12-08).
 *
 * Satellite 414b178c: KingFish busted with 20 left and his card read "19th,
 * Total Payout 0". The bust commit's place is provisional; the satellite
 * settlement (fn_settle_satellite_qualifiers, 40 seconds later) ranked every
 * bust again and paid the 2-chip left over, recording "20th, 2". The card had
 * taken the provisional figures as the result and never looked again.
 *
 * This answers one question for the card: is this tournament a satellite that
 * has not settled yet ('open'), has it settled (the recorded place and prize),
 * or is it not a satellite at all. Reads only; the settlement is the authority.
 */
export type SatelliteBustResult =
  | { state: 'not_satellite' }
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

export function isSatelliteEvent(row: EventRow | null | undefined): boolean {
  return (
    !!row &&
    (String(row.variant ?? '').toLowerCase() === 'satellite' ||
      String(row.tournament_type ?? '').toUpperCase() === 'SATELLITE' ||
      Boolean(row.satellite_target_id || row.satellite_target))
  );
}

export async function readSatelliteBustResult(
  tournamentId: string,
  userId: string,
  signal: AbortSignal
): Promise<SatelliteBustResult> {
  const { data: event, error: eventError } = await runWithRequestDeadline(
    (s) =>
      supabase
        .from('tournaments')
        .select('status, variant, tournament_type, satellite_target_id, satellite_target')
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
        .select('position, prize')
        .eq('tournament_id', tournamentId)
        .eq('user_id', userId)
        .abortSignal(s)
        .maybeSingle(),
    { signal }
  );
  if (entryError) throw entryError;
  const rawPlace = Number((entry as { position?: unknown } | null)?.position);
  const place = Number.isSafeInteger(rawPlace) && rawPlace >= 1 ? rawPlace : null;
  const prize = Number((entry as { prize?: unknown } | null)?.prize);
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
    const awardDepth = plan
      ? plan.seats +
        (plan.remainderPosition !== null && plan.remainderPosition > plan.seats ? 1 : 0)
      : null;
    return { state: 'open', awardDepth, recordedPlace: place };
  }
  // A completed satellite with no recorded place for this player is not yet
  // readable as a result; the card stays Pending rather than guess.
  if (place === null || !Number.isFinite(prize) || prize < 0)
    return { state: 'open', awardDepth: null, recordedPlace: null };
  return { state: 'settled', place, prize };
}
