# A dialog hears Escape from its first paint

`useDialogEscape` added its key listener in a passive effect, which React runs
after the dialog is already on screen. An Escape pressed in between was dropped.
It showed up as a random failure of `UnionDetailPage.clubSelector.test.tsx` on
pull request 12859, which did not touch that page.

The listener is now added in a layout effect, in the same commit that puts the
dialog in the document. `tests/unit/useDialogEscape.test.tsx` presses Escape at
that exact moment; it fails on the passive version.
