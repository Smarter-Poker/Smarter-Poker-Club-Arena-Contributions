import { useEffect, useState } from 'react';
import { readLocalSession } from '../../lib/authUtils';
import { supabase } from '../../lib/supabase';
import type { TournamentResult } from '../../services/pendingSessionSummary';
import { reportError } from '../../utils/errorReporter';
import { runWithRequestDeadline } from '../../utils/requestDeadline';
import { recordedSatelliteAward } from './details/satelliteAwardEvidence';

/** The qualifier RPC proves the seat, ticket or substitute. A remainder paid
 * to that same place has its own receipt, including on previously saved cards. */
export function useFoldedSatelliteRemainder(result: TournamentResult): number | null {
  const { tournamentId, userId, finishPlace, finishSequence, satelliteQualification } = result;
  const { targetId, deliveryKind, amount } = satelliteQualification ?? {};
  const owner = readLocalSession()?.userId;
  const identity = JSON.stringify([
    owner,
    userId,
    tournamentId,
    finishSequence,
    finishPlace,
    targetId,
    deliveryKind,
    amount,
  ]);
  const [verified, setVerified] = useState<{ identity: string; remainder: number } | null>(null);

  useEffect(() => {
    if (
      !tournamentId ||
      !userId ||
      owner !== userId ||
      !targetId ||
      !deliveryKind ||
      !amount ||
      finishPlace == null ||
      !Number.isSafeInteger(finishPlace) ||
      finishPlace < 1
    )
      return;
    const controller = new AbortController();
    const read = async () => {
      const payouts = await runWithRequestDeadline(
        (s) =>
          supabase
            .from('tournament_payouts')
            .select('id,tournament_id,user_id,position,source,amount,recorded_by,metadata')
            .eq('tournament_id', tournamentId)
            .eq('user_id', userId)
            .in('source', ['satellite_seat', 'satellite_ticket', 'satellite_remainder'])
            .limit(3)
            .abortSignal(s),
        { signal: controller.signal }
      );
      if (payouts.error) throw payouts.error;
      if (
        payouts.data?.length !== 2 ||
        !payouts.data.some((p) => p.source === 'satellite_remainder')
      )
        return;

      const standing = await runWithRequestDeadline(
        (s) =>
          supabase
            .from('tournament_players')
            .select('position,prize,elimination_sequence')
            .eq('tournament_id', tournamentId)
            .eq('user_id', userId)
            .eq('position', finishPlace)
            .abortSignal(s)
            .maybeSingle(),
        { signal: controller.signal }
      );
      if (standing.error) throw standing.error;
      if (
        standing.data?.position !== finishPlace ||
        (finishSequence != null && String(standing.data.elimination_sequence) !== finishSequence)
      )
        return;
      const award = recordedSatelliteAward(
        payouts.data,
        tournamentId,
        targetId,
        userId,
        standing.data.prize,
        finishPlace
      );
      if (
        award.kind === deliveryKind &&
        award.amount === amount &&
        award.remainderAmount > 0 &&
        !controller.signal.aborted &&
        readLocalSession()?.userId === userId
      ) {
        setVerified({ identity, remainder: award.remainderAmount });
      }
    };
    void read().catch((error) => {
      if (!controller.signal.aborted)
        reportError(error, 'TournamentRankingCard.folded_satellite_receipt_read_failed', {
          tournamentId,
        });
    });
    return () => controller.abort();
  }, [
    identity,
    tournamentId,
    userId,
    owner,
    targetId,
    deliveryKind,
    amount,
    finishPlace,
    finishSequence,
  ]);

  return verified?.identity === identity ? verified.remainder : null;
}
