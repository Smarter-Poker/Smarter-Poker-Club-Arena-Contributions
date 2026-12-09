import { readLocalSession } from '../lib/authUtils';
import { reportError } from '../utils/errorReporter';
import { peekSessionSummary, publishSessionSummary } from './pendingSessionSummary';
import { readSatelliteBustResult, SATELLITE_RERANK_MARGIN } from './satelliteBustResult';
import { subscribeTournamentStandings } from './tournamentStandingsUpdates';

/**
 * A SATELLITE BUST WAITS FOR THE SATELLITE (Dan 2026-12-08).
 *
 * Satellite 414b178c: the card read "19th, Total Payout 0" for a finish the
 * settlement recorded 40 seconds later as "20th, 2" (the left over). A player
 * who can still receive an award sees Pending until their exact cash-only
 * remainder receipt exists or the completed satellite confirms the result.
 * Driven by the tournament's own committed events
 * (subscribeTournamentStandings), never a timer. Loaded on demand by
 * TournamentRankingHost, which is in the entry chunk.
 *
 * Returns the stop function.
 */
export function watchSatelliteBust(
  tournamentId: string,
  userId: string,
  finishSequence?: string
): () => void {
  let stopped = false;
  let inFlight = false;
  let again = false;
  const controller = new AbortController();
  let unsubscribe: () => void = () => {};
  const stop = () => {
    if (stopped) return;
    stopped = true;
    controller.abort();
    unsubscribe();
  };
  const check = async (): Promise<void> => {
    if (stopped) return;
    if (inFlight) {
      again = true;
      return;
    }
    inFlight = true;
    try {
      const answer = await readSatelliteBustResult(
        tournamentId,
        userId,
        controller.signal,
        finishSequence
      );
      if (stopped) return;
      const current = peekSessionSummary();
      const t = current?.tournament;
      // The next entry can already be on screen before React cleans up this watch.
      if (
        !current ||
        !t?.isSatellite ||
        t.tournamentId !== tournamentId ||
        readLocalSession()?.userId !== userId ||
        (t.userId !== undefined && t.userId !== userId) ||
        t.finishSequence !== finishSequence ||
        t.satelliteQualification
      ) {
        stop();
        return;
      }
      const settle = (patch: Partial<typeof t>) =>
        publishSessionSummary({ ...current, tournament: { ...t, ...patch } }, false);
      if (answer.state === 'not_satellite') {
        if (t.resultProvisional === true) settle({ resultProvisional: false });
        stop();
        return;
      }
      if (answer.state === 'awaiting_result') {
        if (t.resultProvisional !== true) settle({ resultProvisional: true });
        return;
      }
      if (answer.state === 'open') {
        /* Only a finish that can still be paid waits. A bust far below the paid
           places, or one before the plan exists, cannot be paid by the
           settlement, so its card is the recorded bust. */
        const recorded = answer.recordedPlace ?? Number(t.finishPlace);
        const canStillBePaid =
          answer.awardDepth !== null &&
          Number.isSafeInteger(recorded) &&
          recorded > 0 &&
          recorded <= answer.awardDepth + SATELLITE_RERANK_MARGIN;
        if (!canStillBePaid) {
          if (t.resultProvisional === true) settle({ resultProvisional: false });
          if (answer.recordedPlace !== null) stop();
          return;
        }
        if (t.resultProvisional !== true) settle({ resultProvisional: true });
        return;
      }
      settle({ finishPlace: answer.place, prize: answer.prize, resultProvisional: false });
      stop();
    } catch (err) {
      if (!stopped)
        reportError(err, 'TournamentRankingHost.satellite_bust_result_read_failed', {
          tournamentId,
        });
    } finally {
      inFlight = false;
      if (again && !stopped) {
        again = false;
        void check();
      }
    }
  };
  unsubscribe = subscribeTournamentStandings(tournamentId, () => void check());
  void check();
  return stop;
}
