/**
 * Tournament details: Entries, Ranking, Rewards, Unions and the My Players
 * card. Row markup as EntriesTab, RankingTab, RewardsTab and UnionsTab print
 * it, on their real stylesheets; MyPlayersCard is the real component.
 */
import '../../../../src/styles/tournament-lobby-3d.css';
import '../../../../src/components/tournament/details/HeroPin.css';
import '../../../../src/components/tournament/details/EntriesTab.css';
import '../../../../src/components/tournament/details/RankingTab.css';
import '../../../../src/components/tournament/details/RewardsTab.css';
import '../../../../src/components/tournament/details/UnionsTab.css';
import MyPlayersCard from '../../../../src/components/tournament/details/MyPlayersCard';
import type { MyPlayersSummary } from '../../../../src/components/tournament/details/myPlayersSummary';
import { NAMES, Surface, idFor, mark, type FamilyProps } from './shared';

const initials = (name: string) => name.slice(0, 2).toUpperCase();

export default function TournamentFamily({ noted }: FamilyProps) {
  const summary: MyPlayersSummary = {
    mode: 'finished',
    entered: 2,
    alive: 0,
    bestRank: 0,
    totalChips: 0,
    players: NAMES.map((username, i) => ({
      userId: idFor(noted, i),
      username,
      avatarUrl: null,
      state: 'out' as const,
      rank: null,
      position: 14 + i,
      chips: 0,
      tableId: null,
      tableName: null,
    })),
    byTable: new Map(),
  };
  return (
    <div className="details-content" style={{ padding: 8 }}>
      <Surface id="entries">
        <section className="tl-panel et-panel">
          <ol className="tl-list tl-scroll et-scroll">
            {NAMES.map((name, i) => (
              <li key={name} className="tl-row et-row">
                <span className="tl-rank et-ordinal">{`#${(i + 118).toLocaleString()}`}</span>
                <span className="tl-avatar" aria-hidden="true">
                  {initials(name)}
                </span>
                <span className="et-identity">
                  <span className="tl-name">
                    {mark(noted)}
                    {name}
                  </span>
                  <span className="tl-sub et-id">1A2B3C4D</span>
                </span>
                <span className="et-marks">
                  <span className="tl-badge tl-badge--action" title="Re-Entry">
                    RE
                  </span>
                  <span className="tl-badge">2 Rebuys</span>
                </span>
              </li>
            ))}
          </ol>
        </section>
      </Surface>

      <Surface id="ranking">
        <ul className="tl-list tl-scroll rk-list">
          {NAMES.map((name, i) => (
            <li key={name} className="rk-item">
              <div className="tl-row rk-row rk-row--static">
                <span className="tl-rank rk-rank">{(i + 12).toLocaleString()}</span>
                <span className="tl-avatar rk-avatar" aria-hidden="true">
                  {initials(name)}
                </span>
                <span className="rk-main">
                  <span className="rk-nameline">
                    <span className="tl-name">
                      {mark(noted)}
                      {name}
                    </span>
                    <span className="rk-table-number">Table 12</span>
                    <span className="tl-badge">Yours</span>
                  </span>
                  <span className="rk-subline">
                    <span className="tl-sub rk-sub">Seat 4</span>
                    <span className="tl-badge">1 Rebuy</span>
                  </span>
                  <span className="tl-meter rk-meter" aria-hidden="true">
                    <span className="tl-meter__fill" style={{ width: '60%' }} />
                  </span>
                </span>
                <span className="rk-nums">
                  <span className="tl-num">1,234,500</span>
                  <span className="tl-sub rk-bb">61 BB</span>
                </span>
              </div>
            </li>
          ))}
        </ul>
      </Surface>

      <section className="tl-panel rw-payouts">
        <Surface id="rewards-satellite">
          <ul className="tl-list rw-list">
            {NAMES.map((name, i) => (
              <li key={name} className="tl-row rw-row">
                <span className="tl-rank rw-rank">{i === 0 ? 'Seat' : '9th'}</span>
                <span className="rw-row__mid">
                  <span className="tl-name">
                    {mark(noted)}
                    {name}
                  </span>
                  <span className="tl-badge rw-tag">Ticket Winner</span>
                </span>
                <span className="tl-num tl-num--accent rw-prize">Ticket 100</span>
              </li>
            ))}
          </ul>
        </Surface>
        <Surface id="rewards-ladder">
          <ul className="tl-list rw-list">
            {NAMES.map((name, i) => (
              <li
                key={name}
                className={`tl-row rw-row rw-row--podium rw-row--p${i + 1}${i ? ' rw-row--bubble' : ''}`}
              >
                <span className="tl-rank rw-rank tl-rank--podium">{i === 0 ? '1st' : '2nd'}</span>
                <span className="rw-row__mid">
                  <span className="rw-who">
                    <span className="tl-name rw-who__name">
                      {mark(noted)}
                      {name}
                    </span>
                    <span className="rw-pct">17.32%</span>
                  </span>
                  {i === 1 && (
                    <span className="tl-badge tl-badge--mute rw-tag">Last Paid Place</span>
                  )}
                </span>
                <span className="rw-award" aria-label="Winnings Breakdown">
                  <span className="rw-pct">Place Prize 1,741</span>
                  <span className="rw-pct">Bounties 412.50</span>
                  <span className="tl-num tl-num--accent rw-prize">Total 2,153.50</span>
                </span>
              </li>
            ))}
          </ul>
        </Surface>
        <Surface id="rewards-bounty">
          <ul className="tl-list rw-list">
            {NAMES.map((name, i) => (
              <li key={name} className="tl-row rw-row">
                <span className="tl-rank rw-rank">{i === 0 ? 'In Play' : '41st'}</span>
                <span className="rw-row__mid">
                  <span className="tl-name rw-who__name">
                    {mark(noted)}
                    {name}
                  </span>
                </span>
                <span className="rw-award" aria-label="Winnings Breakdown">
                  <span className="rw-pct">Bounties 112.50</span>
                  <span className="tl-num tl-num--accent rw-prize">Total 112.50</span>
                </span>
              </li>
            ))}
          </ul>
        </Surface>
      </section>

      <Surface id="unions">
        <ul className="tl-list tl-scroll un-clubs">
          <li className="un-card">
            <ul className="tl-list un-roster">
              {NAMES.map((name) => (
                <li key={name} className="un-roster__item">
                  <div className="tl-row un-player">
                    <span className="tl-avatar un-face" aria-hidden="true">
                      {initials(name)}
                    </span>
                    <span className="un-player__id">
                      <span className="tl-name">
                        {mark(noted)}
                        {name}
                      </span>
                      <span className="tl-sub">12,400 Chips, Table 3</span>
                    </span>
                    <span className="tl-badge tl-badge--ok">Registered</span>
                  </div>
                </li>
              ))}
            </ul>
          </li>
        </ul>
      </Surface>

      <Surface id="my-players">
        <MyPlayersCard summary={summary} tournamentId="t-1" />
      </Surface>
    </div>
  );
}
