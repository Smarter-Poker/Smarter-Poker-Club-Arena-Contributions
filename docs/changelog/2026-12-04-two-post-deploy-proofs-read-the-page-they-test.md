# Two post-deploy proofs read the page they test (2026-12-04)

The Client browser verification job of Post-Deploy E2E failed the same two
steps on every completed run since 2026-12-03 (runs 46983723156,
47011006105, 47233216590). Neither was a production defect; each proof had
drifted from the page it certifies.

## Agent transfer: the roster re-reads on its floor

`scripts/ci/qualify-agent-assignment-browser.mjs` transfers a player away
from an agent whose Player Management page is open and requires the page's
next `ca_club_members_page` answer to drop the player. Since 2026-12-01 a
scope change below the viewer is an automatic signal, and every automatic
re-read waits on the 180-second floor Dan set on 2026-10-25. The proof gave
it 45 seconds, so it failed whenever the page had last read less than about
two minutes before the transfer: "The open roster did not request a new
authorized page after the scope event".

The proof now waits for the floor still left when the scope event arrived,
plus the page's 800 ms signal debounce and 1.2 s settle, plus the same 45 s
allowance. The server answer is still required to exclude the player and the
row must still leave the screen without a reload.
`tests/the-agent-transfer-proof-waits-for-the-roster-floor.law.test.ts` pins
the proof's numbers to `liveRosterRefreshPolicy` and the page's debounces.

## Club Data realtime: the Players tools moved

`tests/e2e/club-data-deep.spec.ts` opened the Players page's "Metric
Definitions" disclosure to observe realtime with tools open and closed. That
disclosure moved to the Roster Export page, so the test waited 60 s for an
element that no longer exists. The Players tools are now its Columns
disclosure, offered to a viewer with the club's financial view; for any other
viewer the page is observed once, closed.
`tests/the-realtime-proof-opens-tools-the-page-has.law.test.ts` pins every
trigger the spec names to the page source that renders it.
