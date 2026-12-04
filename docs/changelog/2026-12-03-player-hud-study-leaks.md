# The Smarter HUD, lane STUDY: Leaks on Player Stats, measurement queries, terms note (2026-12-03)

Part of the four-lane Smarter HUD build (`docs/player-hud/BRIEF.md`). Not published; default off.

## What was added

- **Leak detection** (`src/services/playerHud/leaks/detectLeaks.ts`): a pure function over the player's own
  popup packet (`PlayerHudPlayerPacket`). Eight rules in one table (`LEAK_RULES`): plays too many hands, too
  passive before the flop, folds too often to 3-bets, rarely 3-bets, folds too often to continuation bets,
  goes to showdown too often, goes to showdown too rarely, and (tournament formats) shoves too rarely when
  short. Each leak carries a one-sentence description of what the numbers show, the statistic, the player's
  rate, the population middle and the sample. Nothing is said under 300 hands, under the engine's "fair"
  sample meter, under a rule's own opportunity floor, or when the engine places the rate in the middle of
  its population. Thresholds: `docs/player-hud/LEAKS.md`.
- **Leak to training** (`leakTraining.ts`): each leak opens `/hub/training/preflop-charts` or `/hub/training`,
  the two training routes this repository already links to. Gaps are listed in `LEAKS.md`.
- **Engine read** (`leaksService.ts`): `POST /hud/me` with the player's bearer token; 404 is "not available",
  anything unreadable is "unknown", neither is retried.
- **The section** (`src/components/stats/leaks/LeaksSection.tsx`, `.css`): #SmarterDesign, mobile first. An
  `arena-case` titled Leaks, one chrome ledger row per leak (up to five) with three chrome readout tiles
  (yours, typical, sample) and one "Train This" key; the top leak's key is the one lit primary. The
  explanation sits behind the painted chrome "?". Empty state "Play More Hands To See Your Leaks".
- **Mount**: `src/pages/PlayerStatsPage.tsx` lazy-loads the section for a player viewing their own stats,
  outside presentation mode. Nothing renders unless the engine answers the packet.
- **Documents**: `docs/player-hud/LEAKS.md`, `MEASUREMENT.md` (read-only fairness queries, not run),
  `TERMS-NOTE.md` (a disclosure paragraph for the owner to place; no legal page edited),
  `docs/player-hud/harness/` (screenshot harness).
- **Tests**: `tests/unit/playerHudLeaks.test.ts`, `tests/components/player-hud-leaks-section.test.tsx`.

## What it does not do

- It changes nothing for any player while the engine's `playerVipHud` option is off: the engine answers 404
  and the section does not render.
- No database read or write, no Realtime subscription, no migration.
- The "Typical" figures are written reference middles, not measured from this platform; the packet contract
  carries no population middle. See "Honest limits" in `LEAKS.md`.
