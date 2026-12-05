# The Leaks section opens a real drill for every leak (2026-12-05)

Four of the eight leaks on Player Stats ("Folds Too Often To Continuation Bets", both showdown leaks, and
too few short-stack shoves) opened the general training hub, because no drill route was linked anywhere in
this repository. The drills exist in the World Hub's training library; they now open directly:

- foldToCbetHigh: `/hub/training/play/cash-003` (Defense Matrix)
- showdownHigh: `/hub/training/play/bluff-catcher` (Bluff Catcher)
- showdownLow: `/hub/training/play/adv-012` (MDF Defender)
- shortShoveLow: `/hub/training/play/mtt-001` (Push/Fold Mastery)

Each id was read from World Hub main (`src/data/TRAINING_LIBRARY.js`) and its page opened on smarter.poker.
A destination is now either a path witnessed in this repository or a named World Hub game id
(`src/services/playerHud/leaks/leakTraining.ts`); `tests/unit/playerHudLeaks.test.ts` pins both kinds and that
no leak falls back to the general hub. Rows: `docs/player-hud/LEAKS.md`.
