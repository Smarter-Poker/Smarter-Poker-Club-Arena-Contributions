/** Leaderboard: a podium place, a ranking row and a tournament stats row, as LeaderboardPage prints them. */
import '../../../../src/pages/LeaderboardPage.css';
import PlayerAvatar from '../../../../src/components/avatars/PlayerAvatar';
import { NAMES, Surface, mark, type FamilyProps } from './shared';

export default function LeaderboardFamily({ noted }: FamilyProps) {
  return (
    <div className="leaderboard-page" data-arena-surface="leaderboard-console">
      <div className="leaderboard-list">
        <Surface id="leaderboard-podium">
          <div className="podium-section">
            {NAMES.map((name, i) => (
              <div key={name}>
                <div className="podium-place" role="button" tabIndex={0}>
                  <span className="entry-rank">#{i + 1}</span>
                  <PlayerAvatar
                    name={name}
                    size="sm"
                    level={1}
                    showPresence={false}
                    showLevelBadge={false}
                    showVipRing={false}
                  />
                  <div className="entry-info">
                    <span className="entry-name">
                      {mark(noted, 12)}
                      {name}
                    </span>
                    <span className="entry-vip-tag">VIP</span>
                  </div>
                  <div className="entry-value positive">+12,450.50</div>
                </div>
              </div>
            ))}
          </div>
        </Surface>
        <Surface id="leaderboard-row">
          {NAMES.map((name, i) => (
            <div key={name} className="leaderboard-entry" role="button" tabIndex={0}>
              <span className="entry-rank">#{i + 4}</span>
              <div className="entry-avatar">
                <span>{name[0]}</span>
              </div>
              <div className="entry-info">
                <span className="entry-name">
                  {mark(noted, 12)}
                  {name}
                  <span className="entry-vip-tag">VIP</span>
                  <span className="hot-streak-badge">Rising</span>
                </span>
              </div>
              <div className="entry-value positive">
                <span className="payout-badge">Paid 1.2K Chips</span>
                +12,450.50
              </div>
            </div>
          ))}
        </Surface>
        <Surface id="leaderboard-tournament-stats">
          <div className="tournament-stats-scroll">
            {NAMES.map((name, i) => (
              <div key={name} className="tournament-stats-entry" role="button" tabIndex={0}>
                <div className="stats-cell player-cell">
                  <span className="rank-badge">#{i + 1}</span>
                  <div className="entry-avatar">
                    <span>{name[0]}</span>
                  </div>
                  <span className="player-name">
                    {mark(noted, 12)}
                    {name}
                  </span>
                </div>
                <div className="stats-cell" data-label="Tournaments">
                  124
                </div>
                <div className="stats-cell wins" data-label="Wins">
                  7
                </div>
                <div className="stats-cell" data-label="Final Tables">
                  21
                </div>
                <div className="stats-cell" data-label="ITM">
                  40
                </div>
                <div className="stats-cell prizes" data-label="Total Prizes">
                  18.4K
                </div>
                <div className="stats-cell roi positive" data-label="ROI">
                  +12.4%
                </div>
                <div className="stats-cell" data-label="Biggest Win">
                  4.1K
                </div>
              </div>
            ))}
          </div>
        </Surface>
      </div>
    </div>
  );
}
