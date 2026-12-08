/**
 * THE SMARTER HUD STAT BOARD (2026-12-03): the tabs and the big numbers of one player's packet.
 *
 * At most four tabs: Preflop, Postflop, Showdown and, for an opponent, Notes. Every number prints with
 * its name (the client's own wording, playerHudText.ts), its tone, the typical figure for players of the
 * same game when the engine sent one, and the number of chances behind it. The engine's groups are filed
 * under the three stat tabs (hudTabs.ts): Short Stack and Position under Preflop, Versus You at the top of
 * Showdown, and a group this client has not met as a titled section under the last stat tab, so nothing
 * is dropped and no fifth tab appears. Rates only: nothing here suggests an action.
 *
 * WAVE 3 (2026-12-06). An OPPONENT's count at the engine's band prints "500+" / "200+" (hudSampleBands.ts);
 * the viewer's own numbers (My Stats, `own`) are never banded by the engine and print their true counts. Tapping a
 * statistic's name opens its one-line meaning under the number (hudStatExplanations.ts), one at a time,
 * through a button that says whether it is open (aria-expanded). The tabs are proper tabs: one tab stop,
 * the arrow keys, Home and End move between them, and the panel is named by the tab that is open.
 */
import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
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
import { hudHandsShown, hudSampleShown } from '../../services/playerHud/hudSampleBands';
import { hudStatExplanation } from '../../services/playerHud/hudStatExplanations';
import './PlayerHud.css';

/** The one-line meaning of a statistic: the shared map first, the sheet's general sentence otherwise. */
function hudTileExplanation(stat: Pick<PlayerHudStat, 'id' | 'label'>): string {
  return hudStatExplanation(stat.id) ?? hudExplain(stat);
}

interface TileExplain {
  open: boolean;
  onToggle: () => void;
  /** id of the line the button controls */
  lineId: string;
}

/** The statistic's name: a button that opens its meaning in place. */
function TileLabel({ stat, explain }: { stat: PlayerHudStat; explain: TileExplain }) {
  return (
    <button
      type="button"
      className="hud-tile__label hud-tile__label-button"
      aria-expanded={explain.open}
      aria-controls={explain.lineId}
      onClick={explain.onToggle}
    >
      {hudStatLabel(stat)}
    </button>
  );
}

function TileExplanation({ stat, explain }: { stat: PlayerHudStat; explain: TileExplain }) {
  if (!explain.open) return null;
  return (
    <span className="hud-tile__explain" id={explain.lineId} role="note">
      {hudTileExplanation(stat)}
    </span>
  );
}

/** A sample as printed: banded for an opponent, the true count for the viewer's own numbers. */
function sampleText(n: number, own: boolean): string {
  return own ? hudCount(n) : hudSampleShown(n);
}

function StatTile({
  stat,
  explain,
  own,
}: {
  stat: PlayerHudStat;
  explain: TileExplain;
  own: boolean;
}) {
  // A count (hands played together) is not a rate: it prints as a whole number with no tone.
  if (hudIsCount(stat)) {
    return (
      <li className="hud-tile hud-tile--count" data-tone="none" data-explained={explain.open}>
        <TileLabel stat={stat} explain={explain} />
        <span className="hud-tile__value">{sampleText(stat.n, own)}</span>
        <TileExplanation stat={stat} explain={explain} />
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
    <li className="hud-tile" data-tone={band.tone ?? 'none'} data-explained={explain.open}>
      <TileLabel stat={stat} explain={explain} />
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
      <span className="hud-tile__chances">{sampleText(stat.n, own)} Chances</span>
      {trend && <span className="hud-tile__trend">{trend}</span>}
      <TileExplanation stat={stat} explain={explain} />
    </li>
  );
}

export function HudSampleLine({
  hands,
  confidence,
  own = false,
}: {
  hands: number;
  confidence: number;
  /** The viewer's own numbers: the true hand count, never the opponent band. */
  own?: boolean;
}) {
  return (
    <p className="hud-sample">
      <span className="hud-meter hud-meter--large" data-confidence={confidence} aria-hidden="true">
        <span className="hud-meter__light" />
        <span className="hud-meter__light" />
        <span className="hud-meter__light" />
      </span>
      <span className="hud-sample__words">
        {hudSampleWord(confidence)}
        <span className="hud-sample__hands">
          {own ? hudCount(hands) : hudHandsShown(hands)} {own ? 'Hands' : 'Hands Together'}
        </span>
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
  /** The viewer's own numbers (My Stats): true counts, never the opponent band. */
  own?: boolean;
}

export function HudStatBoard({
  packet,
  helpOpen,
  notes,
  hasNote = false,
  noteDotColor = null,
  initialTab = 'preflop',
  own = false,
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
  /** The one statistic whose meaning is open, as `<group>-<stat>`; switching tabs closes it. */
  const [explained, setExplained] = useState<string | null>(null);
  const tabRefs = useRef(new Map<HudTabId, HTMLButtonElement>());
  const choose = (id: HudTabId) => {
    setChosen(id);
    setExplained(null);
  };
  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const at = tabs.indexOf(tab);
    const next =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? tabs[(at + 1) % tabs.length]
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? tabs[(at - 1 + tabs.length) % tabs.length]
          : event.key === 'Home'
            ? tabs[0]
            : event.key === 'End'
              ? tabs[tabs.length - 1]
              : null;
    if (!next) return;
    event.preventDefault();
    choose(next);
    tabRefs.current.get(next)?.focus();
  };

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
            tabIndex={tab === id ? 0 : -1}
            ref={(element) => {
              if (element) tabRefs.current.set(id, element);
              else tabRefs.current.delete(id);
            }}
            className="hud-tabs__tab"
            onClick={() => choose(id)}
            onKeyDown={onTabKey}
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
        tabIndex={0}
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
                {group.stats.map((stat) => {
                  const key = `${group.id}-${stat.id}`;
                  return (
                    <StatTile
                      key={stat.id}
                      stat={stat}
                      own={own}
                      explain={{
                        open: explained === key,
                        onToggle: () => setExplained((open) => (open === key ? null : key)),
                        lineId: `${baseId}-explain-${key}`,
                      }}
                    />
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

export default HudStatBoard;
