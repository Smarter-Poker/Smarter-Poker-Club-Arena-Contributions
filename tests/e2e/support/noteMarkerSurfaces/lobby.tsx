/** The lobby game drawer: seat map tiles and the waiting list, as GameLobbyPanel prints them. */
import '../../../../src/components/lobby/GameLobbyPanel.css';
import '../../../../src/components/lobby/PremiumGameLobbyPanel.css';
import PlayerAvatar from '../../../../src/components/avatars/PlayerAvatar';
import { NAMES, Surface, mark, type FamilyProps } from './shared';

const CAPACITY = 6;

export default function LobbyFamily({ noted }: FamilyProps) {
  return (
    <div className="glp-backdrop" role="presentation">
      <div className="glp glp--cash">
        <div className="glp__scroll">
          <Surface id="lobby-seat">
            <section className="glp__section">
              <h3 className="glp__h">Seat Map</h3>
              <div className="glp__seatmap" data-orbit>
                {Array.from({ length: CAPACITY }).map((_, i) => {
                  const n = i + 1;
                  return (
                    <span
                      key={n}
                      style={{
                        left: 50 + 39 * Math.sin((i * 2 * Math.PI) / CAPACITY) + '%',
                        top: 50 - 36 * Math.cos((i * 2 * Math.PI) / CAPACITY) + '%',
                      }}
                      className={`glp__seat is-taken${noted ? ' player-note-anchor' : ''}`}
                    >
                      <PlayerAvatar name={'Seat ' + n} size="xs" />
                      <i>{n}</i>
                      <em>Taken</em>
                      {mark(noted, 12, 'player-note-marker--corner')}
                    </span>
                  );
                })}
              </div>
            </section>
          </Surface>
          <Surface id="lobby-waitlist">
            <section className="glp__section">
              <h3 className="glp__h">Waiting List</h3>
              <ol className="glp__waitlist">
                {NAMES.map((name, i) => (
                  <li key={name}>
                    <span className="glp__wl-pos">{i + 1}</span>
                    <span className="glp__wl-name">
                      {mark(noted, 12)}
                      {name}
                    </span>
                    <span className="glp__wl-time">12m</span>
                  </li>
                ))}
              </ol>
            </section>
          </Surface>
        </div>
      </div>
    </div>
  );
}
