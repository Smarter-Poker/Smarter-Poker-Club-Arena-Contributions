/**
 * The Smarter HUD sheet's tabs (2026-12-03): at most four, and which tab each engine group is filed under.
 *
 * A phone has room for four keys in one row and a player has patience for no more, so a new group from the
 * engine never adds a tab. It is filed under the tab it reads with, as a titled section:
 *
 *   Preflop    preflop, then Short Stack (tournament formats), then Position
 *   Postflop   postflop
 *   Showdown   Versus You first (what this player has done against the viewer), then showdown, then any
 *              group this file has not met, so nothing the engine sends is ever dropped
 */
import type { PlayerHudGroup } from '../../services/playerHud/playerHudTypes';

export type HudTabId = 'preflop' | 'postflop' | 'showdown' | 'notes';
export type HudStatTabId = Exclude<HudTabId, 'notes'>;

export const HUD_TAB_LABEL: Record<HudTabId, string> = {
  preflop: 'Preflop',
  postflop: 'Postflop',
  showdown: 'Showdown',
  notes: 'Notes',
};

/** The last stat tab: where a group this file has not met is printed. */
export const HUD_LAST_STAT_TAB: HudStatTabId = 'showdown';

/** Which stat tab a known group is filed under, and where in it. */
const GROUP_PLACE: Record<string, { tab: HudStatTabId; order: number }> = {
  preflop: { tab: 'preflop', order: 0 },
  shortStack: { tab: 'preflop', order: 1 },
  position: { tab: 'preflop', order: 2 },
  postflop: { tab: 'postflop', order: 0 },
  versusYou: { tab: 'showdown', order: 0 },
  showdown: { tab: 'showdown', order: 1 },
};
const UNKNOWN_ORDER = 9;

export function hudGroupsForTab(
  groups: readonly PlayerHudGroup[],
  tab: HudStatTabId
): PlayerHudGroup[] {
  return groups
    .map((group, index) => ({
      group,
      index,
      place: GROUP_PLACE[group.id] ?? { tab: HUD_LAST_STAT_TAB, order: UNKNOWN_ORDER },
    }))
    .filter((entry) => entry.place.tab === tab && entry.group.stats.length > 0)
    .sort((a, b) => a.place.order - b.place.order || a.index - b.index)
    .map((entry) => entry.group);
}

/** A group is named by its tab only when it leads the tab and IS the tab; every other group is titled. */
export function hudGroupNeedsTitle(
  group: PlayerHudGroup,
  index: number,
  tab: HudStatTabId
): boolean {
  return !(index === 0 && group.id === tab);
}
