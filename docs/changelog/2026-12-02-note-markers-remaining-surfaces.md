# The Note Post-It On The Remaining Surfaces, Measured At Phone Width

2026-12-02

## What Changed

The private note post-it (`src/components/common/PlayerNoteMarker.tsx`) was
wired into hand review, the lobby drawer, Find A Player results, the profile
header and the tournament Entries and Ranking tabs earlier today
(`2026-12-02-note-markers-everywhere.md`). That pass left several lists
unwired and was checked only by jsdom component tests, which lay nothing out.

This change wires the remaining lists, renders every marker surface in a real
browser at 375 and 390 pixels, and fixes what the render found.

The rules are unchanged: the marker sits beside the name, never on the
viewer's own row, never where a surface is showing an anonymous table, and
only where the surface already holds a real player user id. No surface reads
anything new to get an id. Every surface uses the same shared lookup
(`useNoteMarkerLookup`), which reads the viewer's one shared note feed.

## Surfaces Wired

Tournament details:

- Rewards tab (`src/components/tournament/details/RewardsTab.tsx`): the
  satellite award rows, the finisher named on each paid place, and the rows
  under "Bounty Winnings Outside The Place Payouts".
- Unions tab (`UnionsTab.tsx`): each player in a club's roster.
- Ranking tab's "Watch This Player Live?" dialog (`RankingTab.tsx`): the
  player named in it.
- My Players card (`MyPlayersCard.tsx`), shown on Details, Ranking and
  Rewards: each of the viewer's players.

Table side:

- Tournament information panel
  (`src/components/tournament/TournamentInfoPanel.tsx`): the Player cell of the
  ranking table. Its rows carry `user_id` already.
- Operator "Seated Players" list (`src/components/club/TableOperationsPanel.tsx`):
  after "Seat N:" and before the name. Its rows carry `user_id` already.
- Friend invite picker (`src/components/table/OnlineFriendInvitePicker.tsx`).

Search and social:

- Find A Player suggestion list (`src/components/modals/FindPlayerModal.tsx`):
  each suggestion is a full search result with an id, so it is marked the same
  way as the result rows.
- Search page player results (`src/pages/SearchPage.tsx`), not on the viewer's
  own card.
- Friends page (`src/pages/FriendsPage.tsx`): friend rows and incoming request
  rows.
- Friend list panel on the profile page
  (`src/components/social/FriendListPanel.tsx`).

Club and statistics:

- Player Management roster card (`src/pages/ClubMembersPage.tsx`, `MemberRow`):
  before the alias.
- Leaderboard (`src/pages/LeaderboardPage.tsx`): podium places, ranking rows
  and tournament statistics rows.
- Rivals cards on the statistics page (`src/components/stats/NemesisPanel.tsx`).

## Surfaces Skipped

- `src/components/waitlist/WaitlistManager.tsx`: nothing in `src/` imports it,
  so it is never on screen.
- The Rivals table under the Rivals cards and the other statistics tables:
  the two cards name the players that matter; the table was left alone to
  keep the change small.
- Tournament Tables and Bounties tabs: they print table names, counts and
  prize tiers, not player rows with ids.
- Agent, cashier, wallet, credit, blacklist, anti-cheat, audit and admin
  lists: operator money and integrity tools, where a personal note glyph was
  not clearly right. Not attempted.
- The Player Management record page for one member
  (`MemberManagementPage.tsx`) and its downline list: not attempted.
- The hamburger menu, announcement banner and own profile page print the
  viewer's own name.
- Leaderboard "You" row: the viewer's own.

## What The Phone Render Found

A new browser spec, `tests/e2e/css/note-markers-fit-their-rows.spec.ts`,
renders each surface at 375x667 and 390x844 with a 24 character name and a
three character name, once with the post-it and once without, and compares.
All previously wired surfaces and all new ones are covered: 22 surfaces in 15
families.

It found two defects, both in the shared stylesheet, and both are fixed there
(`src/components/common/PlayerNoteMarker.css`):

1. A long name that wraps left the post-it alone on a line. The marker was an
   inline-block. An inline-block is a place a line may break, so on a surface
   whose names break anywhere (the leaderboard at phone width, and any search,
   Find A Player, profile or roster name too long for its line) the browser
   broke after the glyph before it broke inside the name. The glyph took a
   line to itself and the row grew by a whole line: 25 pixels on a leaderboard
   row. Chromium and WebKit both did this. The marker is now a plain inline
   box whose only width is its padding, with the glyph positioned over that
   padding. A plain inline box adds no break, so the name starts on the same
   line as the glyph and wraps exactly as it did without it.
2. The Previous Hand summary row grew by one pixel at 375. Its name cell is a
   flex row, so the marker is a flex item there, and a 14 pixel square on a
   12 pixel name made the line a pixel taller. The marker's block margins are
   now negative, which keeps the square from adding height and sits its foot
   just under the baseline as before.

The glyph itself, its colours, its tilt, its shadow and its label are
unchanged. `PlayerNoteMarker` now also sets a `--player-note-size` custom
property when a size other than 14 is asked for, because an inline box takes
its width from padding and not from `width`.

With those two fixes every surface holds at both widths: the post-it is
inside the viewport and its row, no clipping ancestor cuts it, it is clear of
the name text and of every neighbouring cell, the row and its list are the
same height with and without it, every other cell stays where it was (cells
that follow the name on its own line may only move along it), a name that was
clipped with an ellipsis is still clipped, and nothing scrolls sideways.

Each surface was also looked at as a picture at both widths. Nothing else
needed changing. Two things worth knowing that are not defects of the marker:
in the Ranking row a 24 character name is cut to about eight characters at
375 pixels by the table name and the badge beside it, with or without the
post-it; and in the My Players card the name sits in the middle of the row
because that row spreads its three cells apart.

## How The Spec Works

It needs no login and no dev server. Each family of surfaces is one esbuild
bundle (`tests/e2e/helpers/note-marker-surfaces-fixture.mjs`) of a file under
`tests/e2e/support/noteMarkerSurfaces/`. Hand review (the real
`HandDetailModal`, both tabs), the Player Management card (the real
`MemberRow`), the My Players card and the painted console are the real
components. The other families print the component's own row markup around
the real `PlayerNoteMarker` on the surface's real stylesheets, because those
components cannot mount without their data reads. A family file that drifts
from its component's markup would measure the wrong thing, so a change to a
row's markup should be copied into its family file.

Run it with the repository's Playwright configuration:

```bash
CI=1 npx playwright test tests/e2e/css/note-markers-fit-their-rows.spec.ts --project=chromium
```

`CI=1` only tells the configuration not to start the Vite dev server, which
this spec never talks to.

`NOTE_MARKER_SHOTS=<existing folder>` also saves a picture of every surface.

It is not yet selected by any project in `playwright.config.ts` or by a CI
job; that wiring is left to a separate change.

## Tests

- `tests/e2e/css/note-markers-fit-their-rows.spec.ts`: 32 cases, passing in
  Chromium and in WebKit.
- `tests/components/note-markers-remaining-surfaces.test.tsx`: the My Players
  card marks a noted player, not the viewer and nobody for a signed-out
  reader.
- Existing tests of every touched surface pass unchanged, including
  `tests/components/player-note-marker.test.tsx`.
