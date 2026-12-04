/**
 * THE SMARTER HUD DOCK (2026-12-03): what TablePage mounts once, inside <PlayerHudProvider>.
 * The one table key, and the player sheet when a plate has been tapped. Both render nothing unless the
 * engine has answered; see HudTableKey and HudPlayerSheet.
 */
import { HudTableKey } from './HudTableKey';
import { HudPlayerSheet } from './HudPlayerSheet';

export function PlayerHudDock() {
  return (
    <>
      <HudTableKey />
      <HudPlayerSheet />
    </>
  );
}

export default PlayerHudDock;
