# The Players certification clicks the tool, never its pin (2026-12-01)

**Seen:** Post-Deploy E2E "Client browser verification" failed three Production Kings Club Players tests on every run since 2026-11-29 (search/filter/sort/navigation, the 375px control surface, the Player Record and Statistics subpages).

**Why it broke:** #12404 moved Roster Export and Change History into the "Poker Arena" menu, where every tool has a pin button named "Pin <tool>". The spec clicked `/Change History/i` and `/Roster Export/i`, which matched both the tool and its pin, so Playwright's strict mode refused the click. The app was correct; its certification could not pass.

**Fix:** the four locators use the anchored convention of `tests/e2e/routes/hamburger-menu.spec.ts`, `/^Tool(?:\s|$)/`.

**Hardened by:** `tests/unit/hamburgerToolLocatorsAreAnchored.test.ts` fails the build when any spec that opens the menu looks up a button inside it by an unanchored pattern (it flags all four original locators).
