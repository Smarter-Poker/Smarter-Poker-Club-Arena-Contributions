# The Players certification checks the export receipt on an open Change History

**Date:** 2026-12-01
**Area:** Players (production certification), e2e hygiene

## What broke

#12404 moved Roster Export and Change History off Player Management into the
Hamburger Menu and removed `const history = page.locator('.player-history')`
from "loads the real roster once and completes search, filter, sort, and player
navigation", but left the lines that used it. With the DOM library a bare
`history` type-checks as `window.history`, so nothing caught it; in
Playwright's Node runner it is a ReferenceError. Once the locator collision
(#12466) and the abort race (#12473) stopped failing the test earlier, every
Post-Deploy E2E run failed here.

## The fix

Roster Export and Change History are separate pages now, so the step that
proves an export's live receipt reaches an open history view keeps Change
History open, and subscribed, in the main tab and runs the export in a second
tab of the same session, with its own request probe (no failures, no aborts,
no page or console errors). The history assertions (New Changes Are Available,
the `history_changed` signal and its four keys, the export recorded under
History Type: Exports, no alert) run on the open history page; the test then
returns to Players and opens a player from a settled roster.

## Hardening

`tests/unit/e2eSpecsNeverReadABrowserGlobalInNode.test.ts` lints every e2e
file for DOM globals that collide with ordinary local names (history, status,
name, screen, ...) used outside code handed to the browser (page.evaluate,
addInitScript, waitForFunction and kin). It reports the five broken lines in
the pre-fix spec and is clean across all 70 e2e files after the fix.
