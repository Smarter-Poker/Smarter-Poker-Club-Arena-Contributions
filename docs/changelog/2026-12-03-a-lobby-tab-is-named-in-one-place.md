# A lobby tab is named in one place (incident 838c2142)

**Date:** 2026-12-03
**Incident:** `838c2142-05c1-450c-87ff-cb4be2c599c9`, `PostDeployVerificationIncomplete` (critical, escalated, open since 2026-11-10, 820 occurrences)

## What was failing

Post-Deploy E2E had no successful run in its last 60 (21 failed, 36 cancelled as superseded). Every failure on 2026-12-03 stopped at the same step, "Verify seat-move notices in the served spectator browser":

```
Error: locator.click: Test timeout of 150000ms exceeded.
  - waiting for getByRole('tab', { name: 'ALL', exact: true })
  at tests/e2e/production-seat-move-announcement.spec.ts:267
```

## Root cause

The approved Streamlined Chrome lobby (#12582, merged 2026-12-02 21:17 Chicago) relabelled the game-type tabs: `ALL` → `All Games`, `MTT'S` → `MTTs`, `LIMIT` → `Limit`, `SPINS` → `Spins`, `SIT N GO'S` → `Sit & Go`, `SATELLITES` → `Satellites`. The labels lived only in `ClubHomePage.tsx`, and fifteen browser specs had typed their own copies of the old ones.

- **20 tab locators in 9 spec files** still asked for the retired names. The production specs run only after deploy, never on the pull request, so the rename merged green and every post-deploy run after it failed.
- `diamond-arena-route.spec.ts` asserted the `ALL` tab is **absent**. After the rename that check passed no matter what the page showed.
- One copy had already been patched (#12636, `Limit`) by re-typing the new name, ready to break on the next relabel.
- A layout test injected the retired labels into its fixture, so it measured fit for text players no longer see.

## The fix

- **`src/components/lobby/gameTypeTabs.ts`** is the one place the labels are written. It holds `GameType`, `GAME_TYPE_TABS`, `CASH_TYPES`, `TOURNAMENT_TYPES`, the section labels and `tabsInSection()`. It is pure data, so the page, Vitest and Playwright all import it.
- **`ClubHomePage.tsx`** renders its tab strip from `tabsInSection()`, and **`LobbyGameSections.tsx`** renders its section buttons from `GAME_SECTION_LABELS`. The output is unchanged.
- **`tests/e2e/support/lobbyGameTabs.ts`** names a tab by game type: `lobbyTabLabel`, `lobbyGameTypeTab`, `lobbySectionTabLabels`, `lobbyTabKeyOf` and `openLobbyGameSection`. All of them read the module.
- **Every lobby tab reference in `tests/e2e`** (18 files) now goes through those helpers. That includes the preference proof's label→key map, the filter audit's label map, the realtime spec's cash tab scan, the section fixture and the vacuous absence check.

## Hardening

`tests/a-lobby-tab-is-named-in-one-place.law.test.ts`:

- checks that the module is self-consistent (every tab sits in exactly one section, and ALL is with cash);
- requires `ClubHomePage` and `LobbyGameSections` to render from the module and type no label of their own;
- requires the spec helpers, the preference proof and the section fixture to read the module;
- refuses any `getByRole('tab', { name: <literal> })` naming a current or retired lobby label anywhere in `tests/e2e`, and any literal array holding two or more labels that can only mean a lobby tab.

Measured: on the pre-fix tree the law fails three ways (page, helpers, specs). On this change it passes.

## Verified

- `npx tsc --noEmit -p tsconfig.app.json` is clean, and every changed spec passes a scoped strict typecheck.
- `npx playwright test --list` loads all 117 spec files (1,469 tests).
- 155 suites that read the touched files pass (6,861 tests), including the two unit suites that drive the real helpers against fake pages.
- Live acceptance is the incident's own: the Post-Deploy E2E run triggered by this merge.

## Part 2: the Game Status menu (same incident, found by the first fix's own verification)

The first Post-Deploy E2E run after #12650 (run 47223503782, on `2c3b36c3`) got past the tabs: the cash-tab realtime certification **passed** for the first time since #12582. The seat-move proof then stopped at the next lobby control:

```
waiting for getByLabel('Game Status', { exact: true }).getByRole('button', { name: 'All', exact: true })
```

#12582 had also turned the status chips into a `LobbyMenu`. The trigger shows the active choice, the options exist only while it is open, and the "everything" option reads `All Tables` (cash) or `All Statuses` (tournaments) where it used to read `All`.

- **`gameTypeTabs.ts`** also holds `GAME_STATUS_MENU_LABEL`, `ALL_STATUS_FILTERS`, `AllStatusFilter` and `allStatusesLabel(section)`, and `ClubHomePage` renders both status menus from them.
- **`lobbyGameTabs.ts`** gains `openLobbyStatusMenu`, `lobbyStatusOption`, `lobbyStatusTrigger`, `selectLobbyStatus`, `selectLobbyAllStatuses` and `lobbyAllStatusesLabel`. The helpers find the menu by its options group and open it the way a player does.
- **Fixed callers:** seat-move, natural-board-reveal and diamond-arena-route (all in Post-Deploy E2E), and the filter audit's three status interactions (`lobby-ui-proof.yml`). The section fixture, its cases file and the two hand-built chip strips in the mobile chrome spec now use the module's labels.
- **The law** also refuses literal `All Tables` / `All Statuses` / `Game Status` in `tests/e2e` and the retired `getByLabel('Game Status') … name: 'All'` chip. It catches all three specs that failed in production tonight.
- **Pin moved:** `club-lobby-premium-machine.test.ts` now reads the status list from the module.

A sweep of every accessible name #12582 removed against `tests/e2e` found nothing else still in use.
