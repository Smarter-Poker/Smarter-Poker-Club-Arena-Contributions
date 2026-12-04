# The Live Proof Looks At The Seat (Player Notes, Wave 2)

**Date:** 2026-12-03
**Files:** `tests/e2e/gameplay-customization-runtime.spec.ts`,
`tests/e2e/support/seatNoteMarkerProof.ts` (new)

## Why

The owner's report was that the sticky note did not show on the players he had
notes on. The post-deploy journey already wrote a note on an opponent, read it
back from the database, proved the opponent could not read it, reopened the
editor and cleared it. It never looked at the seat. Two rendering defects went
past it for that reason: the post-it painted under the name plate
(2026-12-02), then dimmed with a folded seat (2026-12-03). A stored row says
nothing about what is painted.

## What The Journey Now Asserts On The Deployed Table

In the same flow, on the same two temporary accounts, with no new writes:

1. Before any note exists: the table's own read of the player's noted
   opponents has been answered, it names nobody, and no seat carries a post-it.
2. After Save: the opponent's seat carries one post-it and no other seat does,
   within 15 s. It is inside the viewport, the topmost paint across its box,
   and at full strength (the product of every opacity up to the page is 1, no
   ancestor filters it). Its colour class matches the `color_label` stored on
   the note. It sits inside `.seat__avatar-wrap` and has an accessible name.
3. After a reload of the same table: the reloaded page's read of noted
   opponents names the opponent, and the post-it passes the same measurement
   again. This is the "I never see it again" case: painted from the database,
   not from the session that wrote it. The editor is then reopened on the
   reloaded page and still shows the saved text (the existing assertion).
4. After the note is cleared: no seat carries a post-it within 15 s; still none
   minutes later on the same page (nothing late painted it back); and after
   the journey's existing cold reload the page's read names nobody and no seat
   is marked.

The opponent's state is never read. In this projection the opponent is the
acting player; if a later projection folds or sits them out, the full-strength
assertion still applies.

## How "Topmost Paint" Is Measured

`elementFromPoint` only answers with elements that take pointer events, and the
name plate of the seat whose turn it is does not take them. So for one
synchronous read every element of the post-it's own seat is made to take them
(a temporary attribute and rule, removed before the function returns). Layers
outside the seat are tested as they are: a transparent animation layer is not
a cover, a dialog still is. The post-it is found by its class only, so it may
be a picture or carry a button.

Every wait has a named bound and fails as a sentence, for example:
`After Save: the post-it should be on screen, the topmost paint across its box
and at full strength within 15000 ms, but it was covered: painted over by
seat__name-text, seat__stack.`

## Where It Runs And Who Reads It

`post-deploy-e2e.yml`, job `production-e2e` ("Client browser verification"),
step "Run the specs that need a deployed page", as
`run_suite gameplay-customization-runtime.json ... --project=chromium
--grep=production.routed.gameplay.customization.mobile.table.art --retries=0`.
The additions are inside that one test, so the grep, the project and the
Phase 1 coverage contract (exactly one spec with this title) are unchanged.
It is not a merge gate: it runs after `Publish Club Arena` completes, from the
published commit. A failure turns that job red; `post-deploy-verdict` records
it in `public.operational_alert_events` as `PostDeployVerificationIncomplete`
(source `club-arena.post-deploy-e2e`), the Phase 1 customization verdict does
not certify, and `check-main-is-green` sees the red workflow on main.

## Verification

- The production journey was NOT run from this lane: it needs the production
  certification accounts and repository secrets.
- Type-checked in isolation (`tsc` on the spec file with the app settings plus
  Node types): no errors. `eslint` and `prettier --check`: clean.
- The measurement helper was run in Chrome against the real `SeatSlot` markup
  (acting, folded, away, sitting out, waiting; plain and red; 390 px and
  1280 px) under the real table stylesheets: `ok` in all twenty. Against
  hand-built faults it answered `covered` (the acting seat's plate moved over
  the post-it with pointer events off; a sheet over the page), `dim` (an
  ancestor at 0.45 opacity; an ancestor greyscale filter), `offscreen` and
  `empty`, and `ok` for a post-it that carries a 44 px button. The read
  witness ignored a single-note read and another player's read. 30 of 30.
- `tests/unit/postDeployE2EConcurrency.test.ts`,
  `phase1CustomizationCertificateCoverage.test.ts`,
  `customizationCommerceCertification.test.ts`, `seatNoteMarkerMarkup.test.tsx`
  and the three laws that scan e2e support: green.
