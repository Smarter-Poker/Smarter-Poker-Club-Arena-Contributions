# Delivery Checkpoint — Lobby Streamlined Chrome Redesign

- **Date:** 2026-12-02 (America/Chicago)
- **Authorization & Scope:** Owner-approved **Streamlined Chrome** redesign for the shared Cash Games and Tournaments lobbies (`src/pages/ClubHomePage.tsx`, serving `/clubs/:clubId` and `/clubs/:clubId/lobby`). Authorized for implementation, push, protected merge, `publish-club-arena.yml` publication, and live verification.
- **Component Classification:** `client` only (zero `server/**`, `supabase/**`, or `package.json` changes; no engine cutover or maintenance window dependency).
- **Visual Reference:** `/Users/smarter.poker/Downloads/Streamlined-Chrome-Approved-Mockup.png` (and chat-attached mockup).
- **Owned Checkout & Branch:**
  - Worktree: `/Volumes/SmarterWork/agent-work/extreme-capacity/streamlined-chrome-b3b7a1ee/wt` (SSD2 `extreme-capacity`)
  - Evidence archive: `/Volumes/SmarterArchives/agent-evidence/extreme-archive/streamlined-chrome-b3b7a1ee` (SSD2 `extreme-archive`)
  - Branch: `agent/agy-b3b7a1ee/streamlined-chrome-lobby`
  - Base `origin/main`: `dfe484d1cb36f058716647353c29a3eaab6c7a83` (includes `#12557` Nov 29 leather & chrome global header and `#12556`).
  - Operation owner: Antigravity conversation `b3b7a1ee-4ae3-45b7-b925-c2b9d2a92977`.
  - Note on handoff ZIP: The 451,280-byte ChatGPT ZIP was not present on disk or attached; owner instructed direct implementation against the approved mockup and spec. Existing unapproved draft PR #12562 (`claude/lobby-streamlined-chrome-deck`) was inspected read-only and preserved untouched.

## Policy Reading Receipt

- `node /Users/smarter.poker/Documents/agent-policy.mjs read` executed and read in full:
  - `policyVersion`: `2.9`
  - `manifestSHA256`: `67e3aa330dfdfca7c185175488d9f75ee87867aed1b6ea57765d2348aa1845e6`
  - `emittedAt`: `2026-12-03T00:44:01.160Z`
- Also read: `PUBLISHING.md`, `.agent/architecture/deploy-paths.md`, `docs/VERIFIED-DELIVERY-ROUTES-2026-11-09.md`, `scripts/agent-push.sh`, `scripts/guard-merged-branch.sh`, `.husky/pre-push`.

## Implemented Changes

- `src/components/lobby/LobbyBrowseControls.tsx` & `LobbyBrowseControls.css`: accessible `LobbyMenu` dropdown (capture-phase Escape with focus return and `stopImmediatePropagation`, outside `pointerdown` dismissal, `aria-haspopup`/`aria-expanded`/`aria-controls`), `IconFilterSliders`, `IconFavoriteStar`, `sortKeyShortLabel`, `statusMenuSummaryLabel`.
- `src/components/lobby/LobbyStreamlinedChrome.css`: scoped `.lobby-controls[data-layout='streamlined']` chrome styling:
  - Joined Cash Games / Tournaments beveled chrome selector with glowing blue selected half.
  - Continuous dark metallic category strip (`All Games | NLH | PLO | Limit` and `MTTs | Spins | Sit & Go | Satellites`) with hairline dividers and blue active underline.
  - Compact Status / Favorites / Filters chrome row with >= 44px touch targets and white resting icons turning blue when active.
  - Visible section title and `Sort:` dropdown directly above the game list.
  - Zero `:hover` selectors; lifts `overflow: visible`, resets `#lobby-game-section-controls` `container-type: normal`, and raises `z-index: 50` while a dropdown is open so menus stay clickable across the controls/game-card boundary.
- `src/components/lobby/AdvancedFilters.tsx`: added optional `cashVisibility` controls (`Show Empty Tables` across cash tabs, `Include Limit` on `All Games`) rendered inside a dedicated `Cash Visibility` section while keeping `All Games` strictly in `sortOnly` mode so Hold'em-specific filters are never exposed or silently edited on `All Games`.
- `src/pages/ClubHomePage.tsx`: wired `LobbyMenu`, Title Case category tabs, compact Status / Favorites / Filters row, Favorites active on `All Games` while keeping shared `?game=` links reachable, Cash Visibility inside `AdvancedFilters`, and visible `Sort:` dropdown through `selectSortKey` / `lobbySortBridge`.
- Updated unit/law/E2E tests and added Streamlined Chrome behavioral & visual regression coverage:
  - `tests/cash-lobby-active-defaults.law.test.tsx`
  - `tests/club-lobby-premium-machine.test.ts`
  - `tests/unit/allTabScope.test.ts`
  - `tests/unit/clubHomeLightningJoinRoute.test.tsx`
  - `tests/unit/clubHomeTaglineAndWizardClose.phase2.test.tsx`
  - `tests/unit/lobbySweep20260826.test.ts`
  - `tests/unit/lobbyTournamentBoardDesign.test.ts`
  - `tests/e2e/helpers/lobby-game-sections-fixture.mjs`
  - `tests/e2e/support/lobbyGameSections.ts`
  - `tests/e2e/support/lobbyGameSectionsCases.ts`

## Defects Caught And Fixed During Verification

1. **Escape key leaking from open `LobbyMenu` to parent dialogs**: Caught by unit test when `?game=` opened preview panel. Fixed in `LobbyBrowseControls.tsx` by handling `Escape` on capture-phase `document` with `stopImmediatePropagation()` before restoring focus to `.lobby-menu__trigger`.
2. **Desktop 1280px status popup clipped at controls/game-card boundary**: Caught by Chromium `document.elementFromPoint` hit-test in `lobbyGameSectionsCases.ts`. Root causes: inherited `#lobby-game-section-controls { container: premium-lobby-controls / inline-size }` creating a stacking context and `.lobby-controls { overflow: hidden }` clipping the menu at the bottom of the controls block. Fixed in `LobbyStreamlinedChrome.css` with `container-type: normal` and `overflow: visible` on `.lobby-controls[data-layout='streamlined']`.
3. **Resting Filters icon color**: Visual inspection of 393px screenshot showed Filters sliders icon inheriting blue instead of white at rest. Fixed with `color: inherit` on `.quickprefs__row--status svg` so it stays crisp white at rest and glows blue when `.is-set`.

## Verification Evidence

- `npx tsc -p tsconfig.app.json --noEmit`: PASS
- `npx vitest run` (12 lobby unit & law files, 146 tests): PASS (`146/146`)
- `npx playwright test tests/e2e/css/club-lobby-sticky-selector.spec.ts tests/e2e/mobile-lobby-chrome.spec.ts -g "Streamlined Chrome|desktop keeps the complete selector|mobile filters return only"`: PASS (`10/10`, Chromium + WebKit at `320px`, `375px`, `393px`, `1280px`)
- Real 393px WebKit & Chromium renders visually compared to `/Users/smarter.poker/Downloads/Streamlined-Chrome-Approved-Mockup.png`:
  - `/Volumes/SmarterArchives/agent-evidence/extreme-archive/streamlined-chrome-b3b7a1ee/pw-out-v5/mobile-lobby-chrome-Stream-47d70-ck-renders-cleanly-at-393px-webkit-footer/streamlined-cash-393.png`
  - `/Volumes/SmarterArchives/agent-evidence/extreme-archive/streamlined-chrome-b3b7a1ee/pw-out-v5/mobile-lobby-chrome-Stream-47d70-ck-renders-cleanly-at-393px-webkit-footer/streamlined-tournaments-393.png`
- `npm run build && npm run test:performance`: PASS (`desktop /hub/club-arena/ cls=0.009 overflow=0px`, mobile/tablet `cls=0.000 overflow=0px`)
- `node scripts/ci/check-ui-dollar.mjs`: PASS (`8812` files)
- `node scripts/ci/check-title-case.mjs` & `check-nav-title-case.mjs`: PASS
- `tests/no-hover-effects.law.test.ts`: PASS (`5/5`)

## Remaining Delivery Steps

- Commit via ordinary hooks, push via `bash scripts/agent-push.sh`, open PR with `Lane: club-arena-client`, verify all required CI checks, protected squash merge, watch `publish-club-arena.yml` to terminal success, and verify both live `build-info.json` endpoints + live Cash Games and Tournaments lobbies.
