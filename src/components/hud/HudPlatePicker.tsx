/**
 * THE SMARTER HUD PLATE PICKER (2026-12-03): "Choose Plate Stats".
 *
 * The viewer picks up to four statistics for the seat plates, one choice for cash games and one for
 * tournament formats. The list is this table's game's own (PLAYER_HUD_PLATE_ALLOWED mirrors the engine),
 * the choice lives on this device and the signed-in account (PlayerHudService, the account copy wins),
 * and the first two picked are the two a phone
 * plate prints. Nothing picked means the standard plate. A sheet, so it wears the console
 * (HudSheetFrame, .claude/skills/club-arena-console).
 */
import { useEffect, useState } from 'react';
import {
  PLAYER_HUD_PLATE_MAX,
  playerHudPlateAllowed,
  playerHudPlateGroup,
  readPlayerHudPlateChoice,
  subscribePlayerHudPlateChoice,
  writePlayerHudPlateChoice,
} from '../../services/playerHud/PlayerHudService';
import type { PlayerHudFormat } from '../../services/playerHud/playerHudTypes';
import { hudPlatePickerLine, hudStatLabel } from '../../services/playerHud/playerHudText';
import { HudSheetFrame } from './HudSheetFrame';
import './PlayerHud.css';

export interface HudPlatePickerProps {
  family: string;
  format: PlayerHudFormat;
  onBack: () => void;
  onClose: () => void;
}

export function HudPlatePicker({ family, format, onBack, onClose }: HudPlatePickerProps) {
  const group = playerHudPlateGroup(format);
  const allowed = playerHudPlateAllowed(family, format);
  const [chosen, setChosen] = useState(() => readPlayerHudPlateChoice(group));
  useEffect(
    () => subscribePlayerHudPlateChoice(() => setChosen(readPlayerHudPlateChoice(group))),
    [group]
  );
  // A choice made at another game keeps its ids; this table shows only the ones its game serves.
  const picked = chosen.filter((id) => allowed.includes(id));
  const full = picked.length >= PLAYER_HUD_PLATE_MAX;

  const toggle = (id: string) => {
    const next = picked.includes(id) ? picked.filter((one) => one !== id) : [...picked, id];
    writePlayerHudPlateChoice(group, next);
  };

  return (
    <HudSheetFrame
      compact
      eyebrow="Smarter HUD"
      title="Choose Plate Stats"
      onClose={onClose}
      closeLabel="Close Choose Plate Stats"
    >
      <div className="hud-picker">
        {allowed.length === 0 ? (
          <p className="hud-locked__line">This Game Uses The Standard Plate.</p>
        ) : (
          <>
            <p className="hud-locked__line hud-locked__line--soft">{hudPlatePickerLine(group)}</p>
            <div className="hud-picker__grid" role="group" aria-label="Plate Stats">
              {allowed.map((id) => {
                const order = picked.indexOf(id);
                const on = order >= 0;
                return (
                  <button
                    key={id}
                    type="button"
                    className="hud-key-button hud-picker__stat"
                    aria-pressed={on}
                    disabled={!on && full}
                    onClick={() => toggle(id)}
                  >
                    <span className="hud-picker__order" aria-hidden="true">
                      {on ? order + 1 : ''}
                    </span>
                    <span className="hud-picker__name">{hudStatLabel({ id, label: id })}</span>
                  </button>
                );
              })}
            </div>
          </>
        )}
        <div className="hud-keys">
          <button type="button" className="hud-key-button" onClick={onBack}>
            Back
          </button>
          <button
            type="button"
            className="hud-key-button"
            disabled={picked.length === 0}
            onClick={() => writePlayerHudPlateChoice(group, [])}
          >
            Use Standard
          </button>
        </div>
      </div>
    </HudSheetFrame>
  );
}

export default HudPlatePicker;
