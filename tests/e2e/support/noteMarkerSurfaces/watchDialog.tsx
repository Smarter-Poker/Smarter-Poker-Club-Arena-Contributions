/** The Ranking tab's "Watch This Player Live?" dialog, as WatchModal prints it. */
import '../../../../src/styles/tournament-lobby-3d.css';
import '../../../../src/components/tournament/details/RankingTab.css';
import { NAMES, Surface, mark, type FamilyProps } from './shared';

export default function WatchDialogFamily({ noted }: FamilyProps) {
  return (
    <div className="rk-overlay" role="presentation" style={{ gap: 12 }}>
      {NAMES.map((name) => (
        <Surface key={name} id="watch-dialog">
          <div className="rk-modal" role="dialog" aria-modal="true">
            <h3 className="rk-modal__title">Watch This Player Live?</h3>
            <div className="rk-modal__player">
              <span className="tl-avatar" aria-hidden="true">
                {name.slice(0, 2).toUpperCase()}
              </span>
              <span className="rk-modal__who">
                <span className="tl-name">
                  {mark(noted)}
                  {name}
                </span>
                <span className="tl-sub">Table 12</span>
              </span>
              <span className="rk-modal__stack">
                <span className="tl-num tl-num--accent">1,234,500</span>
                <span className="tl-sub">61 BB</span>
              </span>
            </div>
            <p className="rk-modal__note">
              Continue Watching When This Player Moves Tables. Every Table You Are Playing Stays
              Open.
            </p>
            <div className="rk-modal__actions">
              <button type="button" className="rk-btn rk-btn--ghost">
                Cancel
              </button>
              <button type="button" className="rk-btn rk-btn--go">
                Watch
              </button>
            </div>
          </div>
        </Surface>
      ))}
    </div>
  );
}
