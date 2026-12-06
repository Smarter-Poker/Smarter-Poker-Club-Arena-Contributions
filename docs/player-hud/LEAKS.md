# The Smarter HUD: leaks and training links

Lane STUDY, 2026-12-03. The "Leaks" section of Player Stats reads the player's OWN statistics (the popup
packet the engine serves at `POST /hud/me`) and lists up to five rates that sit well away from typical play,
each with one "Train This" key. It is free for every player and is hidden unless the engine answers.

| Piece                | File                                                                                      |
| -------------------- | ----------------------------------------------------------------------------------------- |
| Detection (pure)     | `src/services/playerHud/leaks/detectLeaks.ts`                                             |
| Leak to training map | `src/services/playerHud/leaks/leakTraining.ts`                                            |
| Engine read          | `src/services/playerHud/leaks/leaksService.ts`                                            |
| Section              | `src/components/stats/leaks/LeaksSection.tsx`, `LeaksSection.css`, `openLeakTraining.ts`  |
| Mount                | `src/pages/PlayerStatsPage.tsx` (one lazy import, one render)                             |
| Tests                | `tests/unit/playerHudLeaks.test.ts`, `tests/components/player-hud-leaks-section.test.tsx` |
| Screenshot harness   | `docs/player-hud/harness/`                                                                |

## Thresholds: when nothing is said

A leak is never named on a thin sample. Three gates, all in `detectLeaks.ts`:

1. **The packet.** Fewer than `LEAK_MIN_HANDS` = 300 lifetime hands in the game family, or the engine's
   sample meter below `LEAK_MIN_CONFIDENCE` = 2 ("fair"), and nothing is analysed. The section shows "Play
   More Hands To See Your Leaks".
2. **The statistic.** Each rule needs its own minimum number of opportunities (the `n` behind the rate), in
   the table below. A rate with fewer is skipped, however extreme.
3. **The engine's population read.** When the engine marks a rate `tone: 'mid'` (inside the population's
   middle band for the same game family and format) or on the other side, the rule does not fire, whatever
   the reference numbers below say. The engine has the live population; this file does not.

The rate itself arrives already shrunk toward the population (`(hits + k * prior) / (n + k)`), so a small
sample is also pulled toward typical before any rule sees it.

## The rule table

Each row is one entry of `LEAK_RULES`. "Fires at" is inclusive. Middles are in percent, NLH / PLO4 / PLO5.

| Id                   | Row title                            | Statistic (packet id)                                                 | Formats                          | Min opportunities | Reference middle   | Fires at                                                                             |
| -------------------- | ------------------------------------ | --------------------------------------------------------------------- | -------------------------------- | ----------------- | ------------------ | ------------------------------------------------------------------------------------ |
| `vpipHigh`           | Plays Too Many Hands                 | VPIP (`vpip`)                                                         | all                              | 300               | 24 / 34 / 40       | middle + 12 points or more                                                           |
| `passivePreflop`     | Too Passive Before The Flop          | PFR (`pfr`) against VPIP (`vpip`)                                     | all                              | 300 each          | 18 / 20 / 22 (PFR) | VPIP minus PFR of 16 / 22 / 26 points or more                                        |
| `foldToThreeBetHigh` | Folds Too Often To 3-Bets            | Fold To 3-Bet (`foldTo3Bet`, `foldToThreeBet`, `foldTo3bet`, `f3bet`) | all                              | 40                | 55 / 50 / 48       | middle + 13 points or more                                                           |
| `threeBetLow`        | Rarely 3-Bets                        | 3-Bet (`threeBet`, `3bet`)                                            | all                              | 150               | 7 / 6 / 6          | middle - 3.5 points or less                                                          |
| `foldToCbetHigh`     | Folds Too Often To Continuation Bets | Fold To C-Bet (`foldToCbetFlop`, `foldToCbet`)                        | all                              | 50                | 45 / 40 / 40       | middle + 15 points or more                                                           |
| `showdownHigh`       | Goes To Showdown Too Often           | WTSD (`wtsd`)                                                         | all                              | 100               | 27 / 28 / 29       | middle + 8 points or more                                                            |
| `showdownLow`        | Goes To Showdown Too Rarely          | WTSD (`wtsd`)                                                         | all                              | 100               | 27 / 28 / 29       | middle - 8 points or less                                                            |
| `shortShoveLow`      | Shoves Too Rarely When Short         | Shove Rate (`shoveUnder10`, `shove10To15`, `shove`)                   | tournament, sng, spin, satellite | 40                | 38 / 34 / 34       | middle - 18 points or less (`shove` only when `tone: 'low'` or live middle is known) |

Ranking: each leak is scored by how far past its line it sits, in units of its own margin (the passive rule
by its gap over its line), highest first, ties in table order, at most five shown.

To add a leak: add a row to `LEAK_RULES`, a `LeakId`, an entry in `LEAK_TRAINING`, and a row here (the unit
test fails until the doc names it).

### Honest limits of these numbers

- **The reference middles are not measured from this platform, and are now the fallback only.** Since lane
  ENGINE-INTEGRATE (2026-12-03) every statistic of the packet carries `mid`: the population prior of the same
  game family that the engine shrank the rate toward and judged the `tone` against, in percent to one decimal.
  `detectLeaks` measures from, and prints as "Typical", in this order: a middle the caller passes
  (`options.populationMid`), the packet's `mid`, then the written reference figure. Each leak says which one
  it used (`midSource`: `caller`, `packet` or `reference`). The written figure is used only when the packet
  carries no `mid` for the statistic: an engine build older than the field, or a statistic the population has
  no figure for. The engine's population is per game family across every format; it keeps no middle per format.
- **Statistic ids.** The contract names example ids (`vpip`, `pfr`, `threeBet`, `wtsd`, `cbetFlop`,
  `foldToCbetFlop`, `shove`) and no id for fold to 3-bet. The rule accepts the four spellings listed above;
  if the engine lane chose another, that rule is silent until its id is added to the row.
- **The short-stack rule separates short-stack bands from all-stack open shoves.** For `shoveUnder10` and
  `shove10To15` (under 10 BB and 10 to 15 BB), it scores against the reference middle (`38 / 34 / 34`
  minus `18` points) whenever the packet carries no `mid`. Unbanded `shove` counts deep-stack opens too
  (`toneOnlyStatIds: ['shove']`), so it never uses the short-stack reference middle and speaks only when
  the engine marks `tone: 'low'` or a live/packet middle is supplied for `shove`.
- **A leak describes; it does not instruct.** Every sentence states a rate and the typical rate beside it
  (BRIEF hard rule 3). The unit test refuses "should", "must", "try" and similar in any title or sentence.

## Training links

Training lives in the World Hub, a different application. A leak opens either a `/hub/...` path that this
repository already links to from shipped code (the unit test opens the witness file and fails if the path is
no longer in it), or a World Hub training game, `/hub/training/play/<gameId>`, named by its id in the World
Hub's `src/data/TRAINING_LIBRARY.js`. Each game below was read from World Hub main and its page opened on
smarter.poker on 2026-12-05.

| Leak                 | Opens                              | Proof                                                                      |
| -------------------- | ---------------------------------- | -------------------------------------------------------------------------- |
| `vpipHigh`           | `/hub/training/preflop-charts`     | `src/pages/DiamondEarnPage.tsx` (`gto_chart_study.href`)                   |
| `passivePreflop`     | `/hub/training/preflop-charts`     | same                                                                       |
| `foldToThreeBetHigh` | `/hub/training/play/cash-007`      | World Hub game `cash-007`, 3-Bet Pots (pots reraised preflop)              |
| `threeBetLow`        | `/hub/training/play/cash-007`      | World Hub game `cash-007`, 3-Bet Pots (pots reraised preflop)              |
| `foldToCbetHigh`     | `/hub/training/play/cash-003`      | World Hub game `cash-003`, Defense Matrix (facing bets across streets)     |
| `showdownHigh`       | `/hub/training/play/bluff-catcher` | World Hub game `bluff-catcher`, Bluff Catcher (which river calls are good) |
| `showdownLow`        | `/hub/training/play/adv-012`       | World Hub game `adv-012`, MDF Defender (how often a range must defend)     |
| `shortShoveLow`      | `/hub/training/play/mtt-001`       | World Hub game `mtt-001`, Push/Fold Mastery                                |

The key appends `?source=club-arena-leaks&leak=<id>` so the World Hub can deep-link later without a change
here. It opens the page in a hub tab beside the tables when the player is seated (`OPEN_HUB_TAB`, the same
route the Leak Finder key uses) and otherwise in the browser.

### Gaps

1. **3-bet defence and 3-betting.** Sent to Preflop Charts until 2026-12-05; both now open the World Hub game
   `cash-007` (3-Bet Pots, "Play hands in pots that were reraised preflop"), read from World Hub main
   `src/data/TRAINING_LIBRARY.js` on 2026-12-05. `cash-008` (4-Bet Wars) was considered and not used: it
   trains the decision after a 4-bet, which neither leak measures.
2. **Facing a continuation bet, showdown frequency and short-stack shoving** were general-hub links until
   2026-12-05 and now open the World Hub games above.
3. **A World Hub game id is checked in the World Hub, not here.** This repository's CI cannot read the
   World Hub, so the World Hub pins every game the Leaks section links to, `cash-007` included, in
   `__tests__/club-arena-hud-training-games-stay-real.test.mjs` (World Hub #3694, `cash-007` added in
   #3711). Renaming or retiring one of those ids fails World Hub CI; change the id here in the same change.
4. **Personal Assistant Leak Finder** (`/hub/personal-assistant/leaks`, linked from this page already). It is
   an analysis page, not a drill, and already has its own key on Player Stats, so it is not a "Train This"
   destination.

A new destination is one line in `leakTraining.ts` plus its witness or World Hub game id, and a row here.

## Default off

The section asks `POST /hud/me` once per view of the player's own stats. While the engine's `playerVipHud`
option is off the engine answers 404, the service reports `unavailable`, and the component renders nothing:
no case, no title, no placeholder, including while the request is in flight. An unreadable answer
(`unknown`: network, timeout, another status, a malformed body) also renders nothing and is never retried.

One thing to know before the switch: with the option off, each signed-in view of a player's own stats page
makes one request that the engine answers 404, and a browser prints a failed request in its console. No
request is made for a signed-out visitor.
