/**
 * THE SMARTER HUD STAT BOARD (2026-12-03): the tabs and the big numbers of one player's packet.
 *
 * At most four tabs: Preflop, Postflop, Showdown and, for an opponent, Notes. Every number prints with
 * its name (the client's own wording, playerHudText.ts), its tone, the typical figure for players of the
 * same game when the engine sent one, and the number of chances behind it. The engine's groups are filed
 * under the three stat tabs (hudTabs.ts): Short Stack and Position under Preflop, Versus You at the top of
 * Showdown, and a group this client has not met as a titled section under the last stat tab, so nothing
 * is dropped and no fifth tab appears. Rates only: nothing here suggests an action.
 */
import { useId, useMemo, useState, type ReactNode } from 'react';
import type { PlayerHudPlayerPacket, PlayerHudStat } from '../../services/playerHud/playerHudTypes';
import { HUD_TAB_LABEL, hudGroupNeedsTitle, hudGroupsForTab, type HudTabId } from './hudTabs';
import {
  HUD_HELP_INTRO,
  HUD_HELP_PLATE,
  HUD_HELP_TONES,
  hudCount,
  hudExplain,
  hudGroupLabel,
  hudIsCount,
  hudRate,
  hudSampleWord,
  hudStatLabel,
  hudTrendWord,
  hudTypicalLine,
} from '../../services/playerHud/playerHudText';
import { hudStatBand } from '../../services/playerHud/hudStatRanges';
import './PlayerHud.css';

function StatTile({ stat }: { stat: PlayerHudStat }) {
  // A count (hands played together) is not a rate: it prints as a whole number with no tone.
  if (hudIsCount(stat)) {
    return (
      <li className="hud-tile hud-tile--count" data-tone="none">
        <span className="hud-tile__label">{hudStatLabel(stat)}</span>
        <span className="hud-tile__value">{hudCount(stat.n)}</span>
      </li>
    );
  }
  // One shared range table decides colour, mark, weight and word (hudStatRanges.ts); a thin sample is neutral.
  const band = hudStatBand(stat);
  const tone = band.word;
  const trend = hudTrendWord(stat.trend);
  const typical = stat.pct === null ? '' : hudTypicalLine(stat.mid ?? null);
  // A rate the engine judged typical says so once: "Typical 24.0%", not the word twice.
  const typicalInTone = !band.ranged && band.tone === 'mid' && !!typical;
  return (
    <li className="hud-tile" data-tone={band.tone ?? 'none'}>
      <span className="hud-tile__label">{hudStatLabel(stat)}</span>
      <span className="hud-tile__value">
        {hudRate(stat.pct)}
        {stat.pct !== null && <span className="hud-tile__unit">%</span>}
      </span>
      {(tone || typical) && (
        <span className="hud-tile__meta">
          {tone && (
            <span className="hud-tile__tone">
              <span className="hud-tone-mark" data-tone={band.tone ?? 'none'} aria-hidden="true" />
              {typicalInTone ? typical : tone}
            </span>
          )}
          {typical && !typicalInTone && <span className="hud-tile__typical">{typical}</span>}
        </span>
      )}
      <span className="hud-tile__chances">{hudCount(stat.n)} Chances</span>
      {trend && <span className="hud-tile__trend">{trend}</span>}
    </li>
  );
}

export function HudSampleLine({ hands, confidence }: { hands: number; confidence: number }) {
  return (
    <p className="hud-sample">
      <span className="hud-meter hud-meter--large" data-confidence={confidence} aria-hidden="true">
        <span className="hud-meter__light" />
        <span className="hud-meter__light" />
        <span className="hud-meter__light" />
      </span>
      <span className="hud-sample__words">
        {hudSampleWord(confidence)}
        <span className="hud-sample__hands">{hudCount(hands)} Hands</span>
      </span>
    </p>
  );
}

export interface HudStatBoardProps {
  packet: PlayerHudPlayerPacket;
  /** The chrome "?" is pressed: explain each statistic of the open tab instead of printing it. */
  helpOpen: boolean;
  /** The Notes tab's content; omit it and the board has three tabs. */
  notes?: ReactNode;
  /** True when the viewer holds a saved note, colour or tag on this opponent. */
  hasNote?: boolean;
  /** Optional swatch colour for the saved-note dot (falls back to --hud-tag). */
  noteDotColor?: string | null;
  initialTab?: HudTabId;
}

export function HudStatBoard({
  packet,
  helpOpen,
  notes,
  hasNote = false,
  noteDotColor = null,
  initialTab = 'preflop',
}: HudStatBoardProps) {
  const baseId = useId();
  const tabs = useMemo<HudTabId[]>(
    () =>
      notes ? ['preflop', 'postflop', 'showdown', 'notes'] : ['preflop', 'postflop', 'showdown'],
    [notes]
  );
  const [chosen, setChosen] = useState<HudTabId>(initialTab);
  const tab = tabs.includes(chosen) ? chosen : 'preflop';
  const groups = tab === 'notes' ? [] : hudGroupsForTab(packet.groups, tab);

  return (
    <div className="hud-board">
      <div className="hud-tabs" role="tablist" aria-label="Player HUD Sections">
        {tabs.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`${baseId}-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`${baseId}-panel`}
            className="hud-tabs__tab"
            onClick={() => setChosen(id)}
          >
            {HUD_TAB_LABEL[id]}
            {id === 'notes' && hasNote && (
              <span
                className="hud-tabs__dot"
                data-testid="hud-notes-dot"
                style={noteDotColor ? { backgroundColor: noteDotColor } : undefined}
                aria-hidden="true"
              />
            )}
          </button>
        ))}
      </div>
      <div
        className="hud-board__panel"
        role="tabpanel"
        id={`${baseId}-panel`}
        aria-labelledby={`${baseId}-tab-${tab}`}
      >
        {helpOpen ? (
          <div className="hud-help" data-testid="hud-help">
            <p className="hud-help__intro">{HUD_HELP_INTRO}</p>
            <p className="hud-help__intro">{HUD_HELP_TONES}</p>
            {tab === 'notes' ? (
              <p className="hud-help__intro">
                Notes Are Private To You. Pick A Colour And Tags, Write What You Saw And Save.
              </p>
            ) : (
              <dl className="hud-help__list">
                {groups.flatMap((group) =>
                  group.stats.map((stat) => (
                    <div className="hud-help__row" key={`${group.id}-${stat.id}`}>
                      <dt>{hudStatLabel(stat)}</dt>
                      <dd>{hudExplain(stat)}</dd>
                    </div>
                  ))
                )}
              </dl>
            )}
            <p className="hud-help__intro">{HUD_HELP_PLATE}</p>
          </div>
        ) : tab === 'notes' ? (
          notes
        ) : groups.length === 0 ? (
          <p className="hud-board__empty">No Numbers Here Yet. They Appear As Hands Are Played.</p>
        ) : (
          groups.map((group, index) => (
            <section className="hud-group" key={group.id}>
              {/* A group that leads its own tab is named by the tab; every other group is titled. */}
              {hudGroupNeedsTitle(group, index, tab) && (
                <h3 className="hud-group__title">{hudGroupLabel(group)}</h3>
              )}
              <ul className="hud-group__tiles">
                {group.stats.map((stat) => (
                  <StatTile key={stat.id} stat={stat} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

export default HudStatBoard;
