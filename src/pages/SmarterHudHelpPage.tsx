/**
 * WHAT IS THE SMARTER HUD (2026-12-06, wave 3 lane B): a short help page in #SmarterDesign.
 *
 * One plain sentence per statistic, read from the ONE map every reader shares
 * (src/services/playerHud/hudStatExplanations.ts), who can see your numbers, that your own stats are free,
 * that notes and tags are private, and how to hide the HUD. Opened from the table's HUD key (in a new tab,
 * so the table keeps running) and from Player Stats.
 *
 * It prints no player's number: it is a page away from the table, and a page away from the table never
 * gets an opponent's stats.
 */
import { Link } from 'react-router-dom';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { ArenaRow } from '../components/ops/ArenaOps';
import '../components/lobby/ArenaWorkspace.css';
import '../components/ops/ArenaOps.css';
import { HUD_HELP_SECTIONS, hudHelpStats } from '../services/playerHud/hudHelpContent';
import { hudCountLabel } from '../services/playerHud/hudRolloutService';

export default function SmarterHudHelpPage() {
  const stats = hudHelpStats();
  return (
    <div className="arena-workspace">
      <ArenaWorkspaceHeader
        area="stats"
        title="What Is The Smarter HUD"
        context="Smarter HUD"
        subtitle="Every Number In One Plain Sentence"
        summary="What The Smarter HUD Shows, Who Can See Your Numbers And How To Hide It."
      />

      <section className="arena-case arena-ops-case" aria-labelledby="smarter-hud-what">
        <h2 id="smarter-hud-what" className="arena-section-title">
          What It Is
        </h2>
        <p className="arena-ops-copy">{HUD_HELP_SECTIONS.what}</p>
      </section>

      <section className="arena-case arena-ops-case" aria-labelledby="smarter-hud-who">
        <h2 id="smarter-hud-who" className="arena-section-title">
          Who Can See Your Numbers
        </h2>
        <p className="arena-ops-copy">{HUD_HELP_SECTIONS.who}</p>
      </section>

      <section className="arena-case arena-ops-case" aria-labelledby="smarter-hud-mine">
        <h2 id="smarter-hud-mine" className="arena-section-title">
          Your Own Stats Are Free
        </h2>
        <p className="arena-ops-copy">{HUD_HELP_SECTIONS.mine}</p>
        <div className="arena-switch arena-ops-keys">
          <Link to="/stats">Open Player Stats</Link>
        </div>
      </section>

      <section className="arena-case arena-ops-case" aria-labelledby="smarter-hud-notes">
        <h2 id="smarter-hud-notes" className="arena-section-title">
          Notes And Tags Are Private
        </h2>
        <p className="arena-ops-copy">{HUD_HELP_SECTIONS.notes}</p>
      </section>

      <section className="arena-case arena-ops-case" aria-labelledby="smarter-hud-hide">
        <h2 id="smarter-hud-hide" className="arena-section-title">
          How To Hide The HUD
        </h2>
        <p className="arena-ops-copy">{HUD_HELP_SECTIONS.hide}</p>
      </section>

      <section className="arena-case arena-ops-case" aria-labelledby="smarter-hud-stats">
        <h2 id="smarter-hud-stats" className="arena-section-title">
          What Each Number Means
          <small>{hudCountLabel(stats.length, 'Number', 'Numbers')}</small>
        </h2>
        <ul className="arena-ops-rows" data-testid="smarter-hud-stats">
          {stats.map((stat) => (
            <li key={stat.id}>
              <ArenaRow title={stat.label} line={stat.line} data-stat={stat.id} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
