/**
 * THE LOBBY'S GAME-TYPE TABS: ONE DEFINITION, READ BY THE PAGE AND BY EVERY
 * TEST THAT CLICKS THEM (incident 838c2142, 2026-12-03).
 *
 * The Streamlined Chrome redesign (#12582, approved December 2, 2026)
 * relabelled these tabs ALL -> All Games, MTT'S -> MTTs, LIMIT -> Limit,
 * SPINS -> Spins, SIT N GO'S -> Sit & Go and SATELLITES -> Satellites. The
 * labels lived only in ClubHomePage.tsx, and fifteen production browser specs
 * had typed their own copies, so every Post-Deploy E2E run after the merge
 * failed at "getByRole('tab', { name: 'ALL' })" and one absence check
 * (diamond-arena-route) went silently vacuous. This file is now the only
 * place a tab's label is written; ClubHomePage renders it and
 * tests/e2e/support/lobbyGameTabs.ts reads it, so a rename moves both.
 * Pinned by tests/a-lobby-tab-is-named-in-one-place.law.test.ts.
 *
 * Pure data: no React, no browser API, so Playwright and Vitest import it.
 */

/**
 * Dan 2026-08-20: "remove Mixed games from the action bar."
 * Dan 2026-08-25: "WE DON'T HAVE MIXED CASH GAMES."
 *
 * MIXED stays in the GameType union as cashKind's LAST RESORT - the bucket a
 * variant nobody has classified falls into - and it has no tab, so a table
 * that reaches it is reachable only from ALL. That makes it a diagnostic, not
 * a category: every variant this platform actually deals (nlh, plo4/5/6/8,
 * short_deck, pineapple) is classified above it, and anything landing here is
 * a variant someone shipped without telling the lobby about it.
 */
export type GameType =
  | 'ALL'
  | 'HOLDEM'
  | 'OMAHA'
  | 'LIMIT'
  | 'MIXED'
  | 'MTT'
  | 'SNG'
  | 'SPIN'
  | 'SATELLITE';

/** A game type that has a tab (MIXED deliberately has none). */
export type LobbyTabKey = Exclude<GameType, 'MIXED'>;

export const GAME_TYPE_TABS: ReadonlyArray<{ key: LobbyTabKey; label: string }> = [
  /* STREAMLINED CHROME (approved owner design, December 2, 2026):
     Title-case category tabs across Cash Games and Tournaments. */
  { key: 'ALL', label: 'All Games' },
  { key: 'MTT', label: 'MTTs' },
  { key: 'HOLDEM', label: 'NLH' },
  { key: 'OMAHA', label: 'PLO' },
  { key: 'LIMIT', label: 'Limit' },
  { key: 'SPIN', label: 'Spins' },
  { key: 'SNG', label: 'Sit & Go' },
  { key: 'SATELLITE', label: 'Satellites' },
];

export const CASH_TYPES: GameType[] = ['HOLDEM', 'OMAHA', 'LIMIT', 'MIXED'];
export const TOURNAMENT_TYPES: GameType[] = ['MTT', 'SNG', 'SPIN', 'SATELLITE'];

export type LobbyGameSectionKey = 'cash' | 'tournaments';

/** The two collapsible section headers above the tabs (LobbyGameSections). */
export const GAME_SECTION_LABELS: Readonly<Record<LobbyGameSectionKey, string>> = {
  cash: 'Cash Games',
  tournaments: 'Tournaments',
};

/** Which section shows a tab: ALL lives with the cash tabs. */
export function gameSectionOf(key: GameType): LobbyGameSectionKey {
  return TOURNAMENT_TYPES.includes(key) ? 'tournaments' : 'cash';
}

/** The tabs a section shows, in the order the page renders them. */
export function tabsInSection(section: LobbyGameSectionKey): LobbyTabKey[] {
  return GAME_TYPE_TABS.filter((tab) =>
    section === 'cash'
      ? tab.key === 'ALL' || CASH_TYPES.includes(tab.key)
      : TOURNAMENT_TYPES.includes(tab.key)
  ).map((tab) => tab.key);
}

export function gameTypeTabLabel(key: LobbyTabKey): string {
  const tab = GAME_TYPE_TABS.find((t) => t.key === key);
  if (!tab) throw new Error(`No lobby tab for game type ${key}`);
  return tab.label;
}

/**
 * THE GAME STATUS MENU (Streamlined Chrome, #12582). The status chips became
 * a LobbyMenu: the trigger shows the active choice, and the options exist
 * only while it is open. Its "everything" option reads All Tables on the cash
 * side and All Statuses on the tournament side (it read "All" before).
 * Post-Deploy E2E stopped here right after the tab rename was fixed
 * (incident 838c2142), so these labels live here too and specs reach the
 * menu through tests/e2e/support/lobbyGameTabs.ts.
 */
export const GAME_STATUS_MENU_LABEL = 'Game Status';

export type AllStatusFilter = 'ALL' | 'RUNNING' | 'OPEN_REGISTRATION' | 'LATE_REG' | 'STARTING_SOON';

/** The All Games tab's status options; 'ALL' renders as allStatusesLabel(section). */
export const ALL_STATUS_FILTERS: ReadonlyArray<{ key: AllStatusFilter; label: string }> = [
  { key: 'ALL', label: 'All' },
  { key: 'RUNNING', label: 'Running' },
];

/** The menu's "everything" option, by section. */
export function allStatusesLabel(section: LobbyGameSectionKey): string {
  return section === 'tournaments' ? 'All Statuses' : 'All Tables';
}
