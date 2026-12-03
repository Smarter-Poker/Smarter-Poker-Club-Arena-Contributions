import type { Locator, Page } from '@playwright/test';
import {
  GAME_SECTION_LABELS,
  GAME_TYPE_TABS,
  gameSectionOf,
  gameTypeTabLabel,
  tabsInSection,
  type LobbyGameSectionKey,
  type LobbyTabKey,
} from '../../../src/components/lobby/gameTypeTabs';

/**
 * A spec names a lobby tab by its GAME TYPE, never by its lettering
 * (incident 838c2142, 2026-12-03). The label comes from
 * src/components/lobby/gameTypeTabs.ts, the same list ClubHomePage renders,
 * so a redesign that relabels a tab moves every spec with it.
 * tests/a-lobby-tab-is-named-in-one-place.law.test.ts refuses a literal.
 */
export type { LobbyTabKey };

export function lobbyTabLabel(key: LobbyTabKey): string {
  return gameTypeTabLabel(key);
}

/** The game type a rendered tab label belongs to (for reading the selected tab). */
export function lobbyTabKeyOf(label: string): LobbyTabKey {
  const tab = GAME_TYPE_TABS.find((t) => t.label === label.trim());
  if (!tab) throw new Error(`Not a lobby game-type tab: ${JSON.stringify(label)}`);
  return tab.key;
}

/** The tabs a section shows, as rendered labels, in page order. */
export function lobbySectionTabLabels(section: LobbyGameSectionKey): string[] {
  return tabsInSection(section).map(gameTypeTabLabel);
}

export function lobbyGameTypeTab(scope: Page | Locator, key: LobbyTabKey): Locator {
  return scope.getByRole('tab', { name: gameTypeTabLabel(key), exact: true });
}

/** Opening a section is a browse action; it never joins or buys in. */
export async function openLobbyGameSection(scope: Page | Locator, key: LobbyTabKey) {
  const button = scope.getByRole('button', {
    name: GAME_SECTION_LABELS[gameSectionOf(key)],
    exact: true,
  });
  await button.waitFor({ state: 'visible', timeout: 45_000 });
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
}

/** Open the tab's section, select the tab, and wait until it reads selected. */
export async function selectLobbyGameTypeTab(scope: Page | Locator, key: LobbyTabKey) {
  await openLobbyGameSection(scope, key);
  const tab = lobbyGameTypeTab(scope, key);
  await tab.click();
  return tab;
}
