# 2026-12-03: the Smarter HUD, lane INTEGRITY-SIGNALS (integrity signals from the public counts)

Owner-approved addition to the Smarter HUD work (brief: `docs/player-hud/BRIEF.md`): reuse the per-player public
counts that already exist to help the platform's existing integrity review spot soft play, collusion pairs, chip
dumping and play that is more uniform than chance allows. Full description, thresholds and false-positive risks:
`docs/player-hud/INTEGRITY.md`.

Nothing is wired, applied, deployed or published by this lane. No existing file was changed.

## What was added

- `server/src/services/playerHud/integrity/pairSignals.ts` (pure): from two players' versus counters
  (`PlayerHudVersusProfile.ts`) and their lifetime counts, nine explainable signals per pair. `softPlay.threeBet`
  and `softPlay.cbet` (far fewer 3-bets or continuation bets against the partner than against everyone else),
  `foldAnomaly.foldTo3Bet` and `foldAnomaly.foldToCbet` (folds far more or far less to the partner), each in both
  directions, and `showdownFlow` (one side wins at least four in five of the showdowns the two decide, and the
  other side does far worse against this one player than against everyone else; a count of showdowns, not chips).
  Each signal is `thin`, `quiet` or `fires` and carries a score, the counts and a plain sentence.
- `server/src/services/playerHud/integrity/soloSignals.ts` (pure): from one account's lifetime counts, a neutral
  `review` signal when VPIP or PFR is more alike across the five positions than chance allows. Same formula for
  every account; operators only; it never names a cause.
- `server/src/services/playerHud/integrity/tailMath.ts` (pure): the exact binomial tails and the chi-square(4)
  lower tail both use.
- Tests beside them: `pairSignals.test.ts`, `soloSignals.test.ts`, `tailMath.test.ts`.
- Law `server/src/services/playerHud/integrity/integritySignalsTakeCountsOnly.law.test.ts` with
  `docs/laws.d/server-src-services-playerHud-integrity-integritySignalsTakeCountsOnly.md`.
- `docs/player-hud/INTEGRITY.md`: what the existing integrity checks detect (`fn_ca_collusion_scan`,
  `fn_ca_duel_pairing_scan`, `fn_lightning_integrity_scan`, the legacy `collusion_tracking` queue, the engine's
  observe-only `IntegrityFeed`), where a new signal would plug in (`scoreCollusionPairs` in
  `server/src/integrity/CollusionDetector.ts`, called from `IntegrityFeed.analyzeAsync`), every threshold and the
  false-positive risks.

## Rules it is held to

- One formula for every account: counts in, no kind-of-player input (CLAUDE.md 10.5, 10.8).
- Operators only: a result is never shown to players, never placed in a HUD packet, never used to mark a seat.
- Public counts only: nothing dealt face down is read.
- A signal is a net, not a fix (CLAUDE.md 10.11, 10.12): these modules write, schedule and repair nothing.

## Verification

- `cd server && npx vitest run src/services/playerHud/integrity/`: 4 files, 79 tests passed.
- Type-check of the lane's seven files only, with the server's compiler options
  (`npx tsc --noEmit --skipLibCheck --target ES2022 --module ESNext --moduleResolution bundler --lib ES2022 --strict
--esModuleInterop --forceConsistentCasingInFileNames --resolveJsonModule src/services/playerHud/integrity/*.ts`):
  exit 0. The full `npx tsc --noEmit` of `server/` was NOT run by this lane (shared box short of memory); it is
  left to the lead.
- `npx prettier --check` and `npx eslint` on the folder: clean.
- `npx vitest run tests/law-registry.law.test.ts` (repo root), with the new law's registry file present: 1 file,
  2,298 tests passed.
- The solo signal's false-review rate was checked by simulation (4,000,000 accounts per case): 0.00047 to 0.00053
  against the designed 0.0005.

## Not done

- No wiring into the engine feed or the daily scan; no migration; no operator page; no persistence.
- No calibration against production counts: the real fire rate is unknown until it is run over real profiles.
