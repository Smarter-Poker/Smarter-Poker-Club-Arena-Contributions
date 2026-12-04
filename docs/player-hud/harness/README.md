# Leaks section screenshot harness

Renders the real `LeaksSectionView` (the Leaks section of Player Stats) with fixture packets run through the
real detector, inside a `.stats-page.arena-workspace` root with the stylesheets the route loads, and saves
a screenshot of every state at 375x812 and 1440x900.

```bash
bash docs/player-hud/harness/run-shots.sh /tmp/hud-screens        # optional second argument: port (5247)
```

Output: `leaks-<state>-375.png` and `leaks-<state>-1440.png` for the states `leaks`, `help` (the "?" open),
`tournament`, `thin` and `clear`. The run exits 1 if a state did not mount, the page scrolls sideways, or a
tile's label or figure sits within 3px of its rim.

| File                                      | What it is                                                                            |
| ----------------------------------------- | ------------------------------------------------------------------------------------- |
| `leaks-harness.html`, `leaks-harness.tsx` | the page; `?state=` picks the fixture                                                 |
| `vite.leaks.mjs`                          | the repository's Vite config with file watching and HMR off                           |
| `shot.mjs`                                | the capture, with `playwright-core` and the system Chrome (`CHROME_PATH` to override) |
| `run-shots.sh`                            | starts the server, captures, stops the server                                         |

Notes:

- Nothing here is imported by the app or shipped in the bundle.
- Roboto Condensed must be installed on the machine or the labels measure wrong. The page does not fetch
  fonts from the network.
- The harness shows the section alone. It does not call the engine; the default-off behaviour is covered by
  `tests/components/player-hud-leaks-section.test.tsx`.
- The capture prints one `404` console line on its first page. No request Playwright reports (scripts,
  styles, images) answered 400 or above when checked on 2026-12-03; a browser's own favicon request is the
  likely source, and it was not traced further.
