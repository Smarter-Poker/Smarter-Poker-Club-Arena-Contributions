# Player HUD integrity signals wired into the observe-only integrity feed (2026-12-03, lane INTEGRITY-WIRE)

The pure pair and one-account signals (`server/src/services/playerHud/integrity/`, lane INTEGRITY-SIGNALS) now run
inside the engine's existing observe-only integrity feed. Nothing is applied, deployed or published; in production
nothing happens until both `INTEGRITY_FEED=on` and the Smarter HUD switch `playerHud.rollout` records.

## What changed

- New `server/src/integrity/PublicCountReview.ts`: once per background analysis pass, for the pairs the feed
  already built, reads the lifetime public profile and the head-to-head record already in engine memory, runs the
  signals and returns fired pair reasons in the feed's `{ code, detail, weight }` shape, `play_pattern` flags for
  one-account reviews, and a coverage count (looked at, NOT JUDGED, quiet, fired, errors). Each pair or account is
  evaluated at most once per 6 hours (30 minutes for one with no record), at most 5,000 of each per pass, yielding
  the event loop every 200. Never throws.
- New `server/src/integrity/PublicCountSources.ts`: the engine reader (`playerHudRecording()` from
  `PlayerHudRollout.ts`, `OpponentHudStore.profile`, `versusStats`). Memory reads only.
- `IntegrityFeed.ts`: optional `publicCounts` option, run only in `analyzeAsync` after the pair table is built;
  the process singleton passes the engine reader. The flag log line prints `publicCounts.*` reasons in full and a
  coverage line follows each pass that looked at anything. `ingestRow` (the settlement call site) is unchanged.
- `CollusionDetector.ts`: `scoreCollusionPairs` takes optional `pairReviews` (by the now exported `pairKey`); a
  reviewed pair is flagged with those reasons appended, contributing none of the detector's own sub-scores if the
  detector did not flag it itself. Without the option the output is identical.
- `types.ts`: flag type `play_pattern` (`toAntiCheatEvent` -> `play_pattern_review`; no trust-score delta).
- Law `integritySignalsTakeCountsOnly.law.test.ts` rule 6: no file under `server/src/handlers`,
  `server/src/transport` or `server/src/services/playerHud` outside `integrity/` may import the signals or the
  wiring. Registry line updated.
- `docs/player-hud/INTEGRITY.md`: "What is wired", where an operator sees it (the engine log only), thresholds
  uncalibrated.

## Rules kept

One formula for every account (no kind-of-player input, no pair filter; CLAUDE.md 10.5, 10.8), observe only (no
money or seat write, no table, no sweep; 10.12), zero work with the HUD switch off, thin never reported as clear.

## Not done

Feed findings are still not persisted (`toAntiCheatEvent` unwired for every detector), so no operator page shows
them. Thresholds are not calibrated against production counts.
