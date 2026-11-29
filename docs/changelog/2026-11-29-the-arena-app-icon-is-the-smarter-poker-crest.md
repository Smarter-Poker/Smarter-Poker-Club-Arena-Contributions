# The arena's app icon is the Smarter.Poker crest (2026-11-29)

Dan supplied the new Smarter.Poker logo (the king crest with SMARTER .POKER) and
ruled that Club Arena uses it too: "YOU OWN THIS CODE BASE AND ANY AND ALL
CHOICES AND DECISIONS INSIDE OF IT".

What changed:

- Browser tab icon: the spade emoji is replaced by `public/smarter-crest-192.png`.
  The "your turn" badge in MultiTablePage still swaps in its own red-dot icon
  while a table needs the hero, and restores the crest afterwards.
- Home-screen icon (apple-touch) and the web app manifest: new
  `smarter-crest-180/192/512` icons on the arena background (#0a0a1a), plus a
  separate `smarter-crest-maskable-512` with the crest inside the 80% safe
  circle. The old single entry was a 1024px "CASINO" poker chip declared as
  512x512 "any maskable", with a checkerboard painted into its pixels.
- Native shells: every Android launcher icon (legacy, round and adaptive
  foreground), every Android splash, the iOS app icon and the iOS splash are
  regenerated from the crest. `resources/icon.png` and `resources/splash.png`
  match, and `scripts/native/make-resources.mjs` now reads the crest master at
  `resources/smarter-crest-source.png`, so `npm run cap:assets` reproduces them.

Left in place on purpose: `public/poker-chip-logo.webp` is Club JAQK's club
avatar (`clubs.avatar_url` for club 77777), and `poker-chip-logo.png` stays so
old installs and outside links that still name it do not 404.

Pinned by `tests/the-manifest-points-at-the-sub-path.law.test.ts` (first icon and
every icon under the arena's base).
