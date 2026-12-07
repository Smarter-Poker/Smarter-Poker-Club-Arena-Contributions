# 2026-12-06: the HUD's table hookup leaves TablePage, and the post-it scenes wait for portraits separately

## The HUD hookup
Every HUD change on 2026-12-06 collided with another lane's edit of `src/pages/TablePage.tsx` on the lines around
`PlayerHudProvider` (three merge conflicts in one day). The table page now mounts `TableHud`
(`src/components/hud/TableHud.tsx`) with the raw facts (user id, seat, hand number, foreground) and the HUD decides
the rest beside the HUD: only a seated viewer asks for stats (`tableHudViewerId`), and a tournament move carries the
session recap (`followTableHud`). Behaviour is unchanged; `clientWiringHardening20261206.test.tsx` now pins the gate
on the helper and that the table page no longer mounts the provider itself.

## The post-it scene flake
`tests/e2e/support/thePostItSeat/sceneCases.ts` `settle()` judged motion and portrait sizing in one 8 s budget. On a
loaded WebKit runner the per-portrait art read outlasted it (CI on PR #12738: `unsizedPortraits` 5 and 8, nothing else
moving), failing a correct scene. Portrait sizing now has its own 20 s wait and its own failure message
(`portraitsNeverSized`); motion keeps the 8 s budget after it. The one scene test that had no own timeout now sets 60 s.
