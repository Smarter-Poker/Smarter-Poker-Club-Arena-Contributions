# The post-it scene settles after the portraits are sized (2026-12-05)

Lane: club-arena-client

## What was wrong

`the-post-it-is-never-under-the-plate.spec.ts` (WebKit, "6-max: an all-in wager
never rests over the post-it, on any chair") failed at random on unrelated pull
requests (CSS Beat general shards 8/10 and 9/10 on #12691, #12674, #12669 and
#12612; green on a re-run for #12675 and #12680):

    desktop 6-max chair 4: a clear wager moved (plain 611.9,113.2,..., noted 611.9,135.9,...)

The top chair, its wager and its post-it were 22.7px apart as a whole between
the two mounts the test compares, and which mount was higher changed from one
attempt to the next.

The Playwright trace of run 47535071764 shows the two states. Before:
`--sp-art-rise: 22px`, `--sp-top-seat-shift: -60.799px`, no
`--sp-opponent-art-scale` on any opponent portrait. After: `47px`,
`-39.065px`, and `--sp-opponent-art-scale: 1.333125` on all five. The table
sizes every opponent's portrait from the art's painted pixels
(`opponentAvatarLayout`), which it reads after the image arrives; the larger
portrait then rises further and the top chair is placed again. `settle()`
waited for two quiet frames, and on a loaded runner the table is quiet for
longer than that before the read lands, so one mount was measured before the
portraits were sized and the other after.

The table itself always ends in the same place. Only the measurement was early.

## What changed

`settle()` in `tests/e2e/support/thePostItSeat/sceneCases.ts` no longer counts
a frame as quiet while a loaded opponent portrait has not been given its size.
A scene that never sizes them fails with the count in its message. No
assertion, retry or timeout changed. Tests only.

## Proof

Art responses delayed by 150 to 450 ms (a local knob, not committed), WebKit,
the three 6-max cases: 7 of 12 failed before, with the same coordinates CI
reports; 36 of 36 passed after. Whole spec: Chromium 83 of 83. WebKit 80 of 83
on the Mac, with and without the delay; the three that fail ("Tab never
reached a post-it") fail the same way on unchanged main on this Mac and pass on
the Linux runners.

## Not changed

On a desktop the top chair visibly drops by about 22px a moment after the
portraits load. That is the product's own first paint and is left to the table
lane.
