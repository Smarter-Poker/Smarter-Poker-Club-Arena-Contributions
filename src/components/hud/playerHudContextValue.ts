/**
 * The Smarter HUD context value (2026-12-03): what one table's provider shares with its seat plates, its
 * key and its sheet. Null outside a provider, where every HUD component renders nothing.
 */
import { createContext, useContext } from 'react';
import type { PlayerHudView } from '../../hooks/usePlayerHud';

export interface HudSheetTarget {
  userId: string;
  name: string;
}

export interface PlayerHudContextValue {
  tableId: string;
  viewerId: string;
  /** The table's current hand number, when the page knows it (sent with a Report A HUD Problem). */
  handNumber: number | null;
  /** Whether this table is currently the foreground active table (true for single-table mounts). */
  active: boolean;
  hud: PlayerHudView;
  /** A seat plate reports who it belongs to; the returned function withdraws the report. */
  registerSeat: (userId: string) => () => void;
  sheet: HudSheetTarget | null;
  openSheet: (target: HudSheetTarget) => void;
  closeSheet: () => void;
  /** The viewer's own note tags on a seated opponent (empty when none); only the note's author has any. */
  noteTagsFor: (userId: string) => readonly string[];
}

export const PlayerHudContext = createContext<PlayerHudContextValue | null>(null);

export function usePlayerHudContext(): PlayerHudContextValue | null {
  return useContext(PlayerHudContext);
}
