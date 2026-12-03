import type { Locator, Page } from '@playwright/test';
import {
  GAME_SECTION_LABELS,
  GAME_STATUS_MENU_LABEL,
  GAME_TYPE_TABS,
  allStatusesLabel,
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

/**
 * THE GAME STATUS MENU (incident 838c2142). Since #12582 the status choices
 * live inside a LobbyMenu whose options exist only while it is open, and the
 * "everything" choice reads All Tables (cash) or All Statuses (tournaments).
 * These helpers open it the way a player does and name every option from
 * src/components/lobby/gameTypeTabs.ts.
 */
export function lobbyStatusOptions(scope: Page | Locator): Locator {
  return scope.getByRole('group', {
    name: `${GAME_STATUS_MENU_LABEL} Options`,
    exact: true,
    includeHidden: true,
  });
}

/** The trigger that owns the options group (its preceding sibling in LobbyMenu). */
export function lobbyStatusTrigger(scope: Page | Locator): Locator {
  return lobbyStatusOptions(scope).locator('xpath=preceding-sibling::button[1]');
}

export async function openLobbyStatusMenu(scope: Page | Locator): Promise<Locator> {
  const trigger = lobbyStatusTrigger(scope);
  await trigger.waitFor({ state: 'visible', timeout: 30_000 });
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  const options = lobbyStatusOptions(scope);
  await options.waitFor({ state: 'visible', timeout: 10_000 });
  return options;
}

/** An option in the status menu by its rendered label (hidden or shown). */
export function lobbyStatusOption(scope: Page | Locator, label: string): Locator {
  return lobbyStatusOptions(scope).getByRole('button', {
    name: label,
    exact: true,
    includeHidden: true,
  });
}

/** The "everything" option's label for a section, or for a tab's section. */
export function lobbyAllStatusesLabel(sectionOrTab: LobbyGameSectionKey | LobbyTabKey): string {
  const section =
    sectionOrTab === 'cash' || sectionOrTab === 'tournaments'
      ? sectionOrTab
      : gameSectionOf(sectionOrTab);
  return allStatusesLabel(section);
}

/** Open the menu, choose a status by label, and return that option. */
export async function selectLobbyStatus(scope: Page | Locator, label: string): Promise<Locator> {
  await openLobbyStatusMenu(scope);
  const option = lobbyStatusOption(scope, label);
  await option.click();
  return option;
}

/** Choose "everything" (All Tables / All Statuses) for a section or tab. */
export async function selectLobbyAllStatuses(
  scope: Page | Locator,
  sectionOrTab: LobbyGameSectionKey | LobbyTabKey
): Promise<Locator> {
  return selectLobbyStatus(scope, lobbyAllStatusesLabel(sectionOrTab));
}
