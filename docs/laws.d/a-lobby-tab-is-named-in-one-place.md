# tests/a-lobby-tab-is-named-in-one-place.law.test.ts

Incident 838c2142 (2026-12-03): the lobby's game-type tab labels live only in `src/components/lobby/gameTypeTabs.ts`; ClubHomePage and LobbyGameSections render from it, and no browser spec may name a lobby tab (or a tab strip) by a literal, current or retired. Specs use `lobbyTabLabel` / `lobbySectionTabLabels` from `tests/e2e/support/lobbyGameTabs.ts`, so a relabel like #12582 can no longer break Post-Deploy E2E or make an absence check vacuous.
