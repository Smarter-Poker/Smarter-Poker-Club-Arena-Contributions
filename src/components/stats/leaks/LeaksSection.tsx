/**
 * THE LEAKS SECTION OF PLAYER STATS (2026-12-03, lane STUDY of the Smarter HUD build).
 *
 * A player's own statistics, read for the handful of rates that sit furthest from typical play, each with one
 * key that opens the matching training page. Free for every player: these are the player's own numbers.
 *
 * #SmarterDesign (.claude/skills/smarter-design/SKILL.md): an `arena-case` with an `arena-section-title`,
 * one chrome ledger row per leak, chrome readout tiles for You / Typical / Sample, and an `arena-switch` key.
 * The explanation sits behind the painted chrome "?" (owner ruling 2026-11-27: explanations go behind a "?").
 *
 * DEFAULT OFF. The section asks the engine for the player's own packet (POST /hud/me). While the engine's
 * option is off the engine answers 404 and this component renders NOTHING: no case, no title, no placeholder.
 * It also renders nothing while the answer is on its way, so a page with the option off never flickers.
 *
 * LeaksSectionView is the whole presentation and owns no fetch; the tests and the screenshot harness mount it
 * with fixture reports.
 */
import { useEffect, useId, useMemo, useState } from 'react';
import { mediaUrl } from '../../../utils/mediaBase';
import {
  detectLeaks,
  LEAK_MIN_HANDS,
  type Leak,
  type LeakReport,
} from '../../../services/playerHud/leaks/detectLeaks';
import { LEAK_TRAINING } from '../../../services/playerHud/leaks/leakTraining';
import { openLeakTraining } from './openLeakTraining';
import {
  fetchOwnHudPacket,
  type OwnHudPacketResult,
} from '../../../services/playerHud/leaks/leaksService';
import type { PlayerHudFormat } from '../../../services/playerHud/playerHudTypes';
import { weeklyLeakSummary } from '../../../services/playerHud/leaks/weeklyLeaks';
import { WeeklyLeaksCard } from './WeeklyLeaksCard';
import './LeaksSection.css';

const rate = (value: number): string => `${value.toFixed(1)}%`;

export interface LeaksSectionViewProps {
  report: LeakReport;
  onTrain: (leak: Leak) => void;
}

export function LeaksSectionView({ report, onTrain }: LeaksSectionViewProps) {
  const titleId = useId();
  const helpId = useId();
  const [helpOpen, setHelpOpen] = useState(false);

  return (
    <section
      className="arena-case stats-leaks"
      aria-labelledby={titleId}
      data-state={report.status}
    >
      <h2 className="arena-section-title" id={titleId}>
        <span className="stats-leaks__name">Leaks</span>
        <small>{`${report.hands.toLocaleString()} Hands`}</small>
        <button
          type="button"
          className="stats-leaks__help"
          aria-label="About Leaks"
          aria-expanded={helpOpen}
          aria-controls={helpId}
          onClick={() => setHelpOpen((open) => !open)}
        >
          <img
            className="stats-leaks__helpicon"
            src={mediaUrl('images/header-help-v4.png')}
            alt=""
            draggable={false}
          />
        </button>
      </h2>

      {helpOpen && (
        <p className="stats-leaks__about" id={helpId}>
          {`Your Own Rates Compared With Typical Play In The Same Game. A Rate Is Listed Only When It Sits Well Away From Typical And Has Enough Hands Behind It. Nothing Is Listed Before ${LEAK_MIN_HANDS.toLocaleString()} Hands.`}
        </p>
      )}

      {report.status === 'thin' && (
        <div className="arena-ledger-row stats-leaks__state" role="status">
          <strong className="stats-leaks__statetitle">Play More Hands To See Your Leaks</strong>
          <span className="stats-leaks__statenote">
            {`${report.hands.toLocaleString()} Of ${LEAK_MIN_HANDS.toLocaleString()} Hands`}
          </span>
        </div>
      )}

      {report.status === 'clear' && (
        <div className="arena-ledger-row stats-leaks__state" role="status">
          <strong className="stats-leaks__statetitle">No Leaks Stand Out Right Now</strong>
          <span className="stats-leaks__statenote">Your Measured Rates Sit Close To Typical</span>
        </div>
      )}

      {report.status === 'leaks' && (
        <ol className="stats-leaks__rows">
          {report.leaks.map((leak, index) => (
            <li className="arena-ledger-row stats-leaks__row" key={leak.id} data-leak={leak.id}>
              <div className="stats-leaks__head">
                <h3 className="stats-leaks__title">{leak.title}</h3>
                <p className="stats-leaks__line">{leak.description}</p>
              </div>
              <dl className="stats-leaks__figures">
                <div className="arena-meter" data-tone="live">
                  <dt>{`Your ${leak.statLabel}`}</dt>
                  <dd>{rate(leak.value)}</dd>
                </div>
                <div className="arena-meter">
                  <dt>Typical</dt>
                  <dd>
                    {leak.populationMid === null
                      ? leak.direction === 'high'
                        ? 'Lower'
                        : 'Higher'
                      : rate(leak.populationMid)}
                  </dd>
                </div>
                <div className="arena-meter">
                  <dt>Sample</dt>
                  <dd>{leak.sample.toLocaleString()}</dd>
                </div>
              </dl>
              <div className="arena-switch stats-leaks__actions">
                <button
                  type="button"
                  className={
                    index === 0 ? 'stats-leaks__train stats-leaks__primary' : 'stats-leaks__train'
                  }
                  aria-label={`Train This: ${leak.title}, Opens ${LEAK_TRAINING[leak.id].label}`}
                  onClick={() => onTrain(leak)}
                >
                  Train This
                </button>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export interface LeaksSectionProps {
  format: PlayerHudFormat;
  family?: string;
  /** test seam: replaces the engine read */
  load?: (request: { format: PlayerHudFormat; family?: string }) => Promise<OwnHudPacketResult>;
}

export default function LeaksSection({
  format,
  family,
  load = fetchOwnHudPacket,
}: LeaksSectionProps) {
  const [result, setResult] = useState<OwnHudPacketResult | null>(null);

  useEffect(() => {
    let current = true;
    setResult(null);
    void load({ format, family })
      .then((answer) => {
        if (current) setResult(answer);
      })
      .catch(() => {
        if (current) setResult({ status: 'unknown' });
      });
    return () => {
      current = false;
    };
  }, [format, family, load]);

  const report = useMemo(
    () => (result?.status === 'ok' ? detectLeaks(result.packet) : null),
    [result]
  );
  // Your Leaks This Week (wave 3): the same packet read against its seven-day trend; no second request.
  const weekly = useMemo(
    () => (result?.status === 'ok' ? weeklyLeakSummary(result.packet) : null),
    [result]
  );

  // Not asked yet, not available (the engine's option is off), or unreadable: nothing renders.
  if (!report) return null;
  return (
    <>
      {weekly && <WeeklyLeaksCard summary={weekly} onTrain={openLeakTraining} />}
      <LeaksSectionView report={report} onTrain={openLeakTraining} />
    </>
  );
}
