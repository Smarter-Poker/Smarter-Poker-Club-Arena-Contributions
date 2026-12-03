# Global header: centred wordmark, larger left controls, sharp on legacy iOS installs

Owner report, 2026-12-02 (iPhone Home Screen app): the top chrome rail of the
global header was soft, the header was not balanced, the left controls were too
small and "Smarter.Poker" was not in the middle.

## Blur

The header has no CSS blur. An installed Home Screen icon keeps the status-bar
presentation it was added with. Icons added while the site declared
`black-translucent` run the page beneath the status bar, and there iOS 26+
draws its scroll-edge blur about 40pt past the bar. No page element can switch
it off in that state (https://github.com/rexdotsh/ios-pwa-top-blur).

Only for the iOS installed app with `safe-area-inset-top` above 0, the black
band and the padding of `.header` grow together by 32px, so the frame starts
below the blur. With inset 0 the `min()` term is 0 and nothing moves. The
same rule ships on World Hub and Commander.

## Balance

The frame's side tracks are identical, which puts the wordmark on the centre
line at every width. Their shared minimum is the room the action buttons need
(action count times 24px below 600px, times 44px from 600px), so a narrow
screen gives up wordmark width and never touch targets.

Measured in Chromium on the shared World Hub skin with five actions:

| Width | Wordmark centre offset | Back width | Smallest target |
| ----- | ---------------------- | ---------- | --------------- |
| 320   | 0.0px                  | 46px       | 24px            |
| 393   | 0.0px (was 26.5 left)  | 53px (41)  | 27.5px          |
| 600   | 0.0px                  | 80px       | 44.8px          |
| 1440  | 0.0px (was 56 left)    | 172px      | 95px            |

Guards: `tests/globalHeaderLegacyInstallClearance.test.ts` and the track
assertion in `tests/unit/GlobalHeaderNav.test.ts`.
