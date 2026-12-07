/**
 * YOUR WEEK: THE WEEKLY LEAKS SUMMARY ON PLAYER STATS (2026-12-06, Smarter HUD wave 3).
 *
 * The player's own leaks (detectLeaks) read against the last seven days (weeklyLeaks.ts): how many moved
 * closer to typical this week, how many moved further, how many held steady, and one row per leak with the
 * same training link the Leaks section opens. Own statistics only; it is mounted by LeaksSection from the
 * packet that section already read, so it adds no request.
 *
 * #SmarterDesign: an arena-case with an arena-section-title, three arena-meter tiles, one arena-ledger-row per
 * leak and an arena-switch key. Renders nothing for a thin sample (the Leaks section already asks for hands).
 */
import { useId } from 'react';
import type { Leak } from '../../../services/playerHud/leaks/detectLeaks';
import { LEAK_TRAINING } from '../../../services/playerHud/leaks/leakTraining';
import {
  WEEKLY_MOVE_WORDS,
  type WeeklyLeakSummary,
} from '../../../services/playerHud/leaks/weeklyLeaks';
import './WeeklyLeaksCard.css';

export interface WeeklyLeaksCardProps {
  summary: WeeklyLeakSummary;
  onTrain: (leak: Leak) => void;
}

export function WeeklyLeaksCard({ summary, onTrain }: WeeklyLeaksCardProps) {
  const titleId = useId();
  if (summary.status === 'thin') return null;
  return (
    <section className="arena-case stats-weekly" aria-labelledby={titleId}>
      <h2 className="arena-section-title" id={titleId}>
        <span className="stats-weekly__name">Your Leaks This Week</span>
        <small>Last 7 Days</small>
      </h2>
      {summary.status === 'clear' ? (
        <div className="arena-ledger-row stats-weekly__state" role="status">
          <strong className="stats-weekly__statetitle">No Leaks Stand Out This Week</strong>
          <span className="stats-weekly__statenote">Keep An Eye Here As You Play</span>
        </div>
      ) : (
        <>
          <dl className="stats-weekly__meters">
            <div className="arena-meter" data-tone="live">
              <dt>Closer</dt>
              <dd>{summary.closer.toLocaleString()}</dd>
            </div>
            <div className="arena-meter">
              <dt>Further</dt>
              <dd>{summary.further.toLocaleString()}</dd>
            </div>
            <div className="arena-meter">
              <dt>Steady</dt>
              <dd>{summary.steady.toLocaleString()}</dd>
            </div>
          </dl>
          <ol className="stats-weekly__rows">
            {summary.rows.map(({ leak, move }) => (
              <li
                className="arena-ledger-row stats-weekly__row"
                key={leak.id}
                data-leak={leak.id}
                data-move={move}
              >
                <div className="stats-weekly__head">
                  <h3 className="stats-weekly__title">{leak.title}</h3>
                  <p className="stats-weekly__move">{WEEKLY_MOVE_WORDS[move]}</p>
                </div>
                <div className="arena-switch stats-weekly__actions">
                  <button
                    type="button"
                    className="stats-weekly__train"
                    aria-label={`Train: ${leak.title}, Opens ${LEAK_TRAINING[leak.id].label}`}
                    onClick={() => onTrain(leak)}
                  >
                    Train
                  </button>
                </div>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

export default WeeklyLeaksCard;
