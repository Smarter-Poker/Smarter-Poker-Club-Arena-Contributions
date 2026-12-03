/** Statistics: the Rivals cards, as NemesisPanel's FlowCard prints them. */
import '../../../../src/pages/stats/StatsWorkbench.css';
import '../../../../src/components/stats/NemesisPanel.css';
import { NAMES, Surface, mark, type FamilyProps } from './shared';

export default function NemesisFamily({ noted }: FamilyProps) {
  return (
    <div style={{ padding: 12 }}>
      <Surface id="nemesis-card">
        <div className="stats-workbench-surface nemesis-panel">
          <div className="nemesis-cards">
            {NAMES.map((name, i) => (
              <button
                key={name}
                type="button"
                className={`nemesis-card ${i === 0 ? 'is-nemesis' : 'is-target'}`}
              >
                <span className="nemesis-kind">{i === 0 ? 'Your Nemesis' : 'Your Target'}</span>
                <span className="nemesis-identity">
                  <span className="nemesis-avatar nemesis-avatar-fallback" aria-hidden="true">
                    {name.slice(0, 2).toUpperCase()}
                  </span>
                  <span className="nemesis-name">
                    {mark(noted)}
                    {name}
                  </span>
                </span>
                <span className={`nemesis-amount ${i === 0 ? 'is-down' : 'is-up'}`}>
                  {i === 0 ? '-' : '+'}12,450
                </span>
                <span className="nemesis-meta">1,204 Hands Together</span>
              </button>
            ))}
          </div>
        </div>
      </Surface>
    </div>
  );
}
