import { reportError } from '../utils/errorReporter';
import { peekSessionSummary, publishSessionSummary } from './pendingSessionSummary';
import { readSatelliteBustResult, SATELLITE_RERANK_MARGIN } from './satelliteBustResult';
import { subscribeTournamentStandings } from './tournamentStandingsUpdates';

/**
 * A SATELLITE BUST WAITS FOR THE SATELLITE (Dan 2026-12-08).
 *
 * Satellite 414b178c: the card read "19th, Total Payout 0" for a finish the
 * settlement recorded 40 seconds later as "20th, 2" (the left over). The bust
 * commit's place is provisional in a satellite and the left over is paid only
 * at the settlement, so a bust that can still be paid is marked provisional
 * (the card says Pending) until the satellite completes, then the card shows
 * the recorded place and prize. A bust that cannot be paid stays as recorded.
 * Driven by the tournament's own committed events
 * (subscribeTournamentStandings), never a timer. Loaded on demand by
 * TournamentRankingHost, which is in the entry chunk.
 *
 * Returns the stop function.
 */
export function watchSatelliteBust(tournamentId: string, userId: string): () => void {
  let stopped = false;
  let inFlight = false;
  let again = false;
  const controller = new AbortController();
  let unsubscribe: () => void = () => {};
  const stop = () => {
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
      const answer = await readSatelliteBustResult(tournamentId, userId, controller.signal);
      if (stopped) return;
      const current = peekSessionSummary();
      const t = current?.tournament;
      if (!current || !t || t.tournamentId !== tournamentId || t.satelliteQualification) {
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
