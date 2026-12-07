# The lobby Sort row fits a phone

Dan, 2026-12-06: "remove this 'cash games' text overlay thats covering the buttons on mobile view."

The Sort row gained the Active Now, All Games and Quick Seat keys, which do not
shrink. The "Cash Games" title beside them could shrink to nothing but never
wrapped, so its text printed over Active Now. With the title gone, Sort still
ran past the right edge at 320, 375 and 393px.

- 900px and below: the title is not shown when the keys are on the row. The lit
  Cash Games key above already says it. Tournaments has no keys and keeps its title.
- 480px and below: tighter gaps and no divider, so the keys and Sort fit.
- 359px and below: only the sort choice is shown; the button keeps its spoken name.
- Desktop is unchanged.

The browser fixture did not draw the three keys, which is why nothing caught it.
It does now, and `tests/e2e/support/lobbyGameSectionsCases.ts` refuses any
overlap or overflow on the row.
