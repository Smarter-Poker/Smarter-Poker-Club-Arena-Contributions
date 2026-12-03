# The Note Post-It Shows Wherever A Noted Player's Name Is Printed

2026-12-02

## What Changed

Since 2026-11-04 a seat at the table shows a small post-it when the viewer
holds a private note on that opponent. That was the only place it showed. A
player who had written a note on somebody could not tell from the hand review,
the lobby, a search result, a profile or a tournament list that it was the same
person.

The same post-it is now drawn inline beside the name on those surfaces. It
wears the colour the player chose for the note and the default brass
otherwise, with the same hex values as the seat marker. It is an image with
the label "You Have A Note On This Player". It is not a button and takes no
taps.

## The Shared Piece

`src/components/common/PlayerNoteMarker.tsx`, its stylesheet and one hook hold
three things:

- `PlayerNoteMarker` is the glyph. Props are `color`, `size` (14px by default)
  and `className`.
- `useNoteMarkerLookup` (`src/hooks/useNoteMarkerLookup.ts`) is called once per surface and answers the note colour
  for a player id, or null. A list asks it per row, so a field of several
  hundred costs one subscription.
- `NotedPlayerMark` is the glyph for one player id, for a surface with one or
  two names on it.

All three read `usePlayerNoteMarkers`, which keeps one shared feed per
signed-in viewer, so no surface adds a read of its own. The lookup never
answers for the viewer's own id, answers nothing for a signed-out reader, and
answers nothing when the surface says its table is anonymous. At an anonymous
table the feed is not even opened.

The viewer is the signed-in player from the user store unless the surface
passes one. That matters in hand review: `HandDetailView` takes a
`currentUserId` that says whose rows to light, which is null on the operator
page and is the sender on a shared replay, so it is not the viewer.

## Surfaces Wired

- Hand detail (`src/components/handdetail/HandDetailView.tsx`): the name on
  every action row and every showdown row. This one component is what the club
  Hand Review page (`src/pages/ClubHandReviewPage.tsx`), the hand archive, the
  Hand History panel, the Bad Beat hand detail, the replay page and the detail
  tab of Previous Hand all draw, so each of them gets the marker without an
  edit of its own.
- Previous Hand summary (`src/components/table/HandDetailModal.tsx`): the name
  on each showdown row. The viewer's own "Your Cards" row is not marked.
- Game drawer in the lobby (`src/components/lobby/GameLobbyPanel.tsx`): the
  seat map tile of a noted player carries the post-it on its corner, and a
  noted player's row in the waiting list carries it before the name. The seat
  map prints no names, only "Taken", so the tile is where the marker goes. It
  is positioned out of the flow so the tile keeps its size.
- Find A Player (`src/components/modals/FindPlayerModal.tsx`): the name on
  each result.
- Player profile (`src/pages/PublicProfilePage.tsx`, the page at
  `/profile/:userId` that Find A Player opens): after the name in the header.
- Tournament Entries (`src/components/tournament/details/EntriesTab.tsx`) and
  Ranking (`src/components/tournament/details/RankingTab.tsx`): the name on
  each row.

## Anonymous Tables

A marker beside "Player 4" would say who Player 4 is, so:

- The game drawer marks nobody when the game carries the Anonymous rule, and
  nobody in a Lightning pool.
- `HandDetailView` and `HandDetailModal` take a new optional `anonymousTable`
  prop that withholds every marker. The hand record itself carries no
  anonymous flag, so the caller has to say. `TablePage` knows
  (`tableState.isAnonymous`) but belongs to another change in flight, so the
  one line `anonymousTable={tableState.isAnonymous}` on its `HandDetailModal`
  is left for the merge. Until then the prop defaults to false.

## Surfaces Skipped

- The profile sheet opened from the table (`ClubProfileModal`): it is only
  ever mounted for the viewer's own account, and a note on yourself is never
  marked.
- The Find A Player suggestion list (the autocomplete under the field): it is
  a typing aid, and the result the player picks is marked.
- The street facts chips inside the hand detail (made hand and equity per
  street): the same players are named on the action rows directly beneath.
- The Rewards, Unions and Tables tabs of a tournament and the Watch
  confirmation on Ranking: not attempted in this pass. Entries and Ranking are
  the two lists a player reads for who is in the field.
- The Tables tab of a tournament and the tournament info panel print table
  names and counts, not player rows.

## Layout

Every name the marker sits in already clips or wraps on its own: the hand
detail and tournament names are single-line ellipsis cells with `min-width: 0`,
the Previous Hand name wraps, the search result and profile names break
anywhere, and the seat tile marker is out of the flow. The marker comes before
the name in the clipped cells so the ellipsis takes the end of the name, never
the marker. This was reasoned from the stylesheets; it was not measured in a
browser at 375px.

## Tests

- `tests/components/player-note-marker.test.tsx`: the glyph, the lookup, the
  own-id, signed-out and anonymous rules, and the colour values against the
  seat marker's.
- `tests/components/note-markers-in-hand-review.test.tsx`: hand detail and
  Previous Hand summary, including the operator view and an anonymous table.
- Added cases in `tests/components/GameLobbyPanelWaitlistRefresh.test.tsx`,
  `tests/components/FindPlayerLocator.test.tsx`,
  `tests/components/publicProfilePageIsPinned.test.tsx` and
  `tests/unit/tournamentLobbyReviewPass.test.tsx`.
- `tests/player-identity-casino-realism.test.ts` pinned the profile heading as
  one source line. It now pins that the name opens the heading, which is the
  same intent with room for the marker after it.
