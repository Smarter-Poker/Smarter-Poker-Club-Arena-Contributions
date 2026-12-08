/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  SATELLITES TAB — the events that feed this tournament
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Everything that reads or maps a satellite row lives in `useSatellites`,
 * which runs when this tab is open. The original Details and Satellites tabs each had
 * their own copy of the fetch and a byte-identical copy of the mapper, so the
 * mapper's three dead column reads were shipped twice. That file carries the
 * full account; the short version is that every satellite card in production
 * showed a prize pool of zero, no speed badge, a hardcoded "regular" structure
 * and no late-registration countdown, and each card cost its own round trip.
 *
 * This file is now presentation only: states, and a list.
 */
import { tournamentRowUnitCents, type TournamentTabProps } from './types';
import { DIAMOND_UNIT_CENTS } from '../../../../server/src/tournament/tournamentUnit';
import satelliteTicket from '../../lobby/console-art/ticket.webp';
import SatelliteCard from './SatelliteCard';
import { useSatellites } from './useSatellites';
import './SatellitesTab.css';

export default function SatellitesTab({ tournament, currentUserId }: TournamentTabProps) {
  const { cards, registration, loading, error, retry } = useSatellites(
    tournament?.id,
    currentUserId
  );

  if (loading) {
    return (
      <div className="tab-pane-content sat-state" role="status" aria-live="polite" aria-busy="true">
        Loading Satellites...
      </div>
    );
  }

  if (error) {
    return (
      /* role="alert" so the failure is announced, and a real retry so the tab
         is not a dead end -- the previous version set an error string and left
         the player with no way out but a page reload. */
      <div className="tab-pane-content sat-state sat-state--error" role="alert">
        <p className="sat-state__msg">{error}</p>
        <button type="button" className="sat-state__retry" onClick={retry}>
          Try Again
        </button>
      </div>
    );
  }

  if (cards.length === 0) {
    return (
      <div className="tab-pane-content sat-state sat-state--empty" role="status">
        <img src={satelliteTicket} alt="" width="88" height="70" />
        <h3>No Upcoming Satellites</h3>
        <p>No Qualifiers Are Scheduled For {tournament.name}.</p>
      </div>
    );
  }

  return (
    <div className="tab-pane-content sat-list">
      {cards.map((sat) => (
        <article key={sat.id} className="approved-satellite">
          <div className="console-ticket" aria-label="Satellite Qualifier">
            <small>Satellite Into</small>
            <strong className="ticket-title" aria-label="Seat Into">
              {tournament.name}
            </strong>
            <dl className="ticket-counts">
              <div>
                <dt>Admission</dt>
                <dd>
                  {sat.buyIn}{' '}
                  {tournamentRowUnitCents(sat) === DIAMOND_UNIT_CENTS ? 'Diamonds' : 'Chips'}
                </dd>
              </div>
              <div>
                <dt>Filled</dt>
                <dd>
                  {sat.registeredPlayers}
                  {sat.maxPlayers ? ` / ${sat.maxPlayers}` : ''}
                </dd>
              </div>
            </dl>
            <span className="ticket-qualifier">Seat Into {tournament.name}</span>
            <b className="ticket-start">
              {sat.startsWhenFull
                ? '◷  Starts When Full'
                : sat.startsAt
                  ? new Date(sat.startsAt).toLocaleString()
                  : 'Start Time Pending'}
            </b>
          </div>
          <details>
            <summary>Entry Details &amp; Registration</summary>
            <SatelliteCard
              onRegistered={retry}
              tournament={sat}
              /* `registration` is null when the batch query failed. Passing null
             makes the card fall back to its own lookup rather than render a
             live Register button at a player who is already in. */
              knownRegistration={registration ? Boolean(registration[sat.id]) : null}
            />
          </details>
        </article>
      ))}
    </div>
  );
}
