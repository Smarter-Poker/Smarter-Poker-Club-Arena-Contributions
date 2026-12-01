# The Players certification clicks the tool, never its pin (2026-12-01)

**Seen:** Post-Deploy E2E "Client browser verification" failed three Production Kings Club Players tests on every run since 2026-11-29 (search/filter/sort/navigation, the 375px control surface, the Player Record and Statistics subpages).

**Why it broke:** #12404 moved Roster Export and Change History into the "Poker Arena" menu, where every tool has a pin button named "Pin <tool>". The spec clicked `/Change History/i` and `/Roster Export/i`, which matched both the tool and its pin, so Playwright's strict mode refused the click. The app was correct; its certification could not pass.

**Fix:** the four locators use the anchored convention of `tests/e2e/routes/hamburger-menu.spec.ts`, `/^Tool(?:\s|$)/`.

**Hardened by:** `tests/unit/hamburgerToolLocatorsAreAnchored.test.ts` fails the build when any spec that opens the menu looks up a button inside it by an unanchored pattern (it flags all four original locators).

## Then: the certification acts on a settled page

With the pins fixed, the suite reached Roster Export for the first time since 2026-11-29 and failed one test: zero aborted directory reads expected, one found. Reproduced on production in the owner's browser, the same menu navigation mounts Roster Export once and reads once. The run's own timeline shows the step choosing the Name sort 0.3 s into the page's first read, so the app cancelled the obsolete read on purpose. `completeNextPageRead` now waits for pending directory reads before it acts, pinned by `tests/unit/productionPlayersCertificationActsOnSettledReads.test.ts`.
