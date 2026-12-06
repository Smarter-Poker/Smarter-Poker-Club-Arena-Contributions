# The Smarter HUD: integrity signals from the public counts

Lane INTEGRITY-SIGNALS, 2026-12-03. Owner-approved addition to the Smarter HUD work (brief:
`docs/player-hud/BRIEF.md`): reuse the per-player public counts that already exist to help the platform's
existing integrity review spot soft play, pairs that get out of each other's way, one-directional results
between two accounts, and play that is more uniform than chance allows.

**Status: built, tested, and wired into the engine's observe-only integrity feed (lane INTEGRITY-WIRE,
2026-12-03; see "What is wired" below).** No handler, packet, table, migration, cron or page was added. Nothing
is applied, deployed or published, and it does nothing in production until BOTH the feed (`INTEGRITY_FEED=on`)
and the Smarter HUD recording switch (`playerHud.rollout`) are on.

| Piece                     | File                                                                                    |
| ------------------------- | --------------------------------------------------------------------------------------- |
| Pair signals (pure)       | `server/src/services/playerHud/integrity/pairSignals.ts`                                |
| One-account signal (pure) | `server/src/services/playerHud/integrity/soloSignals.ts`                                |
| Tail probabilities (pure) | `server/src/services/playerHud/integrity/tailMath.ts`                                   |
| Tests                     | `pairSignals.test.ts`, `soloSignals.test.ts`, `tailMath.test.ts` (same folder)          |
| Law                       | `integritySignalsTakeCountsOnly.law.test.ts` (same folder)                              |
| Law registry              | `docs/laws.d/server-src-services-playerHud-integrity-integritySignalsTakeCountsOnly.md` |
| Feed wiring               | `server/src/integrity/PublicCountReview.ts` (+ `PublicCountReview.test.ts`)             |
| Engine reader             | `server/src/integrity/PublicCountSources.ts`                                            |
| Default-OFF event sink    | `server/src/integrity/PublicCountEventSink.ts` (+ `PublicCountEventSink.test.ts`)       |
| Operator view             | `src/pages/AntiCheatPage.tsx`, `src/utils/antiCheatFlagReason.ts`                       |

## The rules these modules are held to

1. **One formula for every account.** The inputs are counts. There is no input that says what an account
   is, and none may be added. CLAUDE.md 10.5 makes every seat subject to the same integrity checks, and
   10.8 records the defect of a collusion scan that dropped pairs by kind of account. These modules cannot
   repeat it: they have nothing to filter on. Do not add a filter in front of them when wiring either.
2. **Operators only.** A signal is a reason for a person with the operator role to look at an account or a
   pair. It is not a finding and it takes no action. A result must never be shown to players, never be
   placed in a HUD packet or any packet a table client receives, and never be used to mark, label or
   single out a seat. The one-account signal in particular does not establish how an account is played and
   must not be used to say so to anyone at a table. The law test refuses an import of these modules from
   any player HUD source or from `server/src/handlers/playerHud.ts`.
3. **Public counts only.** The inputs are counters built from public actions, showdown lists and winners.
   Nothing dealt face down is read here or upstream of here.
4. **A signal is a net, not a fix** (CLAUDE.md 10.11, 10.12). These modules detect; they repair nothing,
   schedule nothing and write nothing. If a signal ever points at a defect in the platform's own play, the
   fix is in that code, not in a second job that reacts to the signal.

## What the existing integrity checks already detect

Read from this checkout on 2026-12-03. Database state was not read (this lane has no database access).

| Check                                                      | Where                                                                                                                                                                                                                                                                                              | Reads                                                            | What it flags                                                                                                                                                                                                                                        | Where it lands                                                                                                                                                     |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pair chip flow (daily)                                     | `public.fn_ca_collusion_scan(p_days)`; latest body in `supabase/migrations/20261110152729_collusion_scan_index_plan_conservation_and_operational_alert.sql`, driver CTE replaced by `20261110234905_the_collusion_pair_flow_reads_the_window.sql`. Cron `ca-collusion-daily`, `20 4 * * *`, 7 days | `ca_hand_transfers` (winner, loser, amount per hand)             | A pair with at least 20 transfer rows, at least 5,000 chips net one way, and net / gross above 0.8                                                                                                                                                   | `ca_collusion_signals` (user_a the net receiver). `ca_detector_registry` holds the scan as `retired`, so it files no drift incident; the rows are the review queue |
| Repeat heads-up pairing                                    | `public.fn_ca_duel_pairing_scan(p_days)`, `supabase/migrations/20260901180000_ca_duel_repeat_pairing_signal.sql`                                                                                                                                                                                   | Completed duels                                                  | A pair that met at least 8 times with a win share of 0.8 or more                                                                                                                                                                                     | `ca_collusion_signals`, `detail->>'signal'` names the writer                                                                                                       |
| Lightning chip flow                                        | `public.fn_lightning_integrity_scan`, `supabase/migrations/20261008161509_...` and `20261009181945_...`                                                                                                                                                                                            | Persisted Lightning hands                                        | One-directional flow inside Lightning pools                                                                                                                                                                                                          | Its own tables, mirrored once per finding into `ca_collusion_signals` with `detail->>'signal' = 'lightning_chip_flow'`                                             |
| Legacy pair patterns                                       | `public.collusion_tracking`, `public.detect_collusion_pairs` (`supabase/migrations/20260420001907_phase3_collusion_tracking.sql`, `20260903180000_a_cleared_pair_stays_cleared.sql`); written by the worker `collusion-scan.ts`, which is not in this repository                                   | Seven pattern types, chip dump and timing correlation among them | Open rows are the club operator's queue                                                                                                                                                                                                              | `src/pages/AntiCheatPage.tsx`, collusion tab                                                                                                                       |
| Engine feed (observe only, off unless `INTEGRITY_FEED=on`) | `server/src/integrity/IntegrityFeed.ts`, fed from `ServerTableEngineSettlement.ts`                                                                                                                                                                                                                 | The last 5,000 hands in engine memory                            | `CollusionDetector.ts`: chip transfer direction, fold to the partner's aggression against a fixed 0.45 baseline, heads-up streets checked down; pair needs 20 shared hands and a blended score of 0.55. `BotDetector.ts`: decision timing regularity | A log line. `types.ts` has the unwired seam `toAntiCheatEvent`                                                                                                     |

`ca_collusion_scan_state` is named in the schema manifests (`scripts/ci/supabase-columns-manifest.json`:
`last_window_end`, `last_success_at`, `last_scanned_hands`, `last_findings`, `unscanned_from`, ...) but no
migration and no code in this checkout defines, reads or writes it. What maintains it could not be told
from here.

**What none of them measure, and these modules add.** Every existing pair check is about chips moving or
about how often two accounts meet. None compares how a player treats one opponent with how the same
player treats everyone else, which is what soft play is. The engine detector's fold signal uses one fixed
baseline for every player (0.45), so a player who folds a lot to everyone scores the same as one who folds
only to a partner. And the timing detector looks at decision speed, never at the decisions.

## What is wired (lane INTEGRITY-WIRE, 2026-12-03)

**Path.** `ServerTableEngineSettlement.ts` hands each saved hand to `integrityFeed.ingestRow` (unchanged; only
while `INTEGRITY_FEED=on`). Every 250 hands the feed runs `IntegrityFeed.analyzeAsync` as a detached background
task. After it has built its pair table, and before scoring, it now asks the public-count review
(`PublicCountReview.review(pairs.values())`) and then:

- passes the fired pairs to `scoreCollusionPairs(pairs, { pairReviews })` (`CollusionDetector.ts`), which flags each
  such pair for review with the review's reasons appended to the cluster's `reasons`, whether or not the detector's
  own score reached 0.55 and whatever the pair's shared hands in the 5,000-hand window (the signals have their own
  floors). An edge flagged only by the review contributes none of the detector's own sub-scores, and its
  `evidence.edges[]` entry carries `flaggedByThisDetector` and `publicCounts` (every signal's status, counts and
  chance figure per family that fired);
- adds one flag of the new type `play_pattern` (`types.ts`) per account whose one-account signal says review.
  `toAntiCheatEvent` maps it to `play_pattern_review`; `trustScoreDelta` ignores it (a prompt names no cause).

Reason codes are `publicCounts.<family>.<signal id>[.a|.b]`, plus `publicCounts.<family>.mutualSoftPlay` and
`publicCounts.notJudged.<family>` (weight 0) naming the signals of a fired pair that were too thin to judge. The
detail is the signal's plain sentence prefixed `Player A = <id>, Player B = <id>, game <family>.`

**Where an operator sees it today.** In the engine's log by default, and optionally on the club's Anti-Cheat Events tab (`src/pages/AntiCheatPage.tsx`) when the runtime setting `playerHud.integrityPublish` is switched to `1`:

1. **Engine log (always when `INTEGRITY_FEED=on` and `playerHud.rollout > 0`):** the feed's existing `[IntegrityFeed] N integrity flag(s) ...` warning line prints every `publicCounts.*` reason in full, and `public-count coverage this pass: ...` reports how many pairs and accounts were looked at, NOT JUDGED, quiet, fired, and errors.
2. **Optional `anti_cheat_events` sink (`PublicCountEventSink.ts`, default `0` OFF):** registered in `server/src/engine/runtimeSettings/registry.ts` as `playerHud.integrityPublish` (`integer`, `0..1`, compiled default `0`). It does **zero work** unless `INTEGRITY_FEED=on`, `playerHud.rollout > 0`, and `playerHud.integrityPublish === 1`. When turned on (`1`), `PublicCountEventSink` converts fired `play_pattern` (`play_pattern_review`) and `publicCounts.*` `collusion` (`collusion_suspicion`) flags via `toAntiCheatEvent` inside `IntegrityFeed.analyzeAsync` (detached background pass, never on the hand settlement path), deduplicated to **at most one insert per 24 hours per `(user_id, event_type, pair_key)`**, capped at 25 writes per pass and 50,000 remembered keys, with a 5-minute cooldown on insert errors so it never retries in a loop or throws.
3. **Operator Anti-Cheat Page (`src/pages/AntiCheatPage.tsx` and `src/utils/antiCheatFlagReason.ts`):** formats `publicCounts.*` reason codes (`softPlay.threeBet`, `softPlay.cbet`, `foldAnomaly.foldTo3Bet`, `foldAnomaly.foldToCbet`, `showdownFlow`, `mutualSoftPlay`) and `play_pattern` / `play_pattern_review` (`Position Uniformity Review`) into clear Title Case operator summaries without ever naming simulated players or account categories.

### Conservative initial calibration protocol (before setting `playerHud.integrityPublish = 1`)

1. Keep `playerHud.integrityPublish = 0` (its compiled default) through rollout `1` and initial rollout `2` observation.
2. Inspect the `[IntegrityFeed] public-count coverage this pass:` log lines over at least 7 days of real table traffic to measure empirical fire rates across `PAIR_THRESHOLDS` (`minPairOpportunities = 30`, `minRestOpportunities = 200`, `chance = 0.001`) and `SOLO_THRESHOLDS` (`minCellVariance = 100`, `chance = 0.001`).
3. Verify that multi-table heads-up specialists and friendly cash regulars do not produce noisy single-signal alerts; adjust `PAIR_THRESHOLDS` / `SOLO_THRESHOLDS` in a reviewed engine release if needed before publishing `playerHud.integrityPublish = 1`.
4. Remember the pre-rollback ordering rule in [`docs/player-hud/ROLLBACK.md`](./ROLLBACK.md): withdraw both `playerHud.rollout` and `playerHud.integrityPublish` from `ca_engine_runtime_settings_active` before rolling the engine back below the release that registered them.

**Inputs, all existing memory reads** (`PublicCountSources.ts`): `OpponentHudStore.profile(account, family)` (`life`,
`xc`) and `PlayerHudFormatStore`'s exported `versusStats(viewer, opponent, family)`. A profile or a record not warm
in memory reads as null: nothing is loaded, warmed or fetched for the review.

**Rules as wired, and the test that pins each.**

| Rule                                                                                                                                                                                                                                                                                  | Pinned by                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Operators only: no file under `server/src/handlers`, `server/src/transport` or `services/playerHud` (outside `integrity/`) imports the signals or the wiring                                                                                                                          | `integritySignalsTakeCountsOnly.law.test.ts` rule 6           |
| No kind-of-player input or pair filter: the reader takes account ids and a family only; the same counts give the same reasons for any ids; every reviewed pair is flagged                                                                                                             | `PublicCountReview.test.ts` ("one formula for every account") |
| Observe only: no database client, write, timer or scheduler in the wiring; no new table or sweep                                                                                                                                                                                      | `PublicCountReview.test.ts`                                   |
| Zero work when the HUD switch is off: one call of `playerHudRecording()`, nothing read, nothing remembered                                                                                                                                                                            | `PublicCountReview.test.ts` ("switch off")                    |
| Bounded when on: a pair or account is evaluated at most once per `PUBLIC_COUNT_REVIEW.recheckMs` (6 hours; 30 minutes for one with no record yet); at most 5,000 pairs and 5,000 accounts per pass; the event loop is yielded every 200 evaluations; at most 200,000 remembered times | `PublicCountReview.test.ts` ("bounded")                       |
| Never on the settlement path: `ingestRow` does not touch it; it runs only inside the detached `analyzeAsync`                                                                                                                                                                          | `PublicCountReview.test.ts` ("a throw anywhere")              |
| Never throws into the feed: reader, review or port failures yield no finding and are counted                                                                                                                                                                                          | `PublicCountReview.test.ts` ("a throw anywhere")              |
| Thin is never clear: nothing is emitted for a thin, quiet or unrecorded pair; the coverage line counts them as NOT JUDGED                                                                                                                                                             | `PublicCountReview.test.ts` ("a thin pair ...")               |

**Thresholds are uncalibrated.** Every constant in `PAIR_THRESHOLDS`, `SOLO_THRESHOLDS` and `PUBLIC_COUNT_REVIEW` is
derived from arithmetic, not from production counts. Nobody has seen the real fire rate. Read the false-positive
section below before acting on any line.

Not covered by the wiring: the synchronous `IntegrityFeed.analyze()` (used by tests) does not run the review;
pairs that never sat together inside the feed's 5,000-hand window are not looked at.

## Where a new signal would plug in (historical design note; the engine-feed route is now built)

**Recommended: the engine feed.** The counts live in engine memory, so no database read is needed.

- File `server/src/integrity/CollusionDetector.ts`, function `scoreCollusionPairs(pairs, opts)`. It builds
  one flag per cluster with a `reasons` array of `{ code, detail, weight }`. `pairSignalReasons(result)`
  returns exactly that shape. A wiring would, for each pair it already scores (and for pairs the HUD
  signals fire on by themselves), call `evaluatePairSignals` and append the reasons.
- Its caller is `IntegrityFeed.analyzeAsync` in `server/src/integrity/IntegrityFeed.ts`, which already
  yields to the event loop between chunks. The solo signal would sit beside `scoreBotAccum(botAccum)` in
  the same function, one call of `evaluateSoloSignals(profile.life)` per player in the window.
- The inputs come from two stores: `OpponentHudStore.profile(userId, family)` for `life` and `xc`
  (`pairFieldCounts(life, xc)`), and the versus cache of
  `server/src/services/playerHud/PlayerHudFormatStore.ts` for the pair. That store's public reader today
  is `versusStats(viewerId, opponentId, family)`, which returns rows with ids `vs.<key>`, `n` and `hits`;
  a wiring maps them to `{ <key>: [n, hits] }`, or reads the profile and passes it through
  `pairVersusCounts(player, partner, profile)`, which refuses a profile handed over the wrong way round.
- Both stores run only while their options are armed (`playerVipHud` and the lifetime profile's own), and
  the feed only while `INTEGRITY_FEED=on`. A wiring must keep all three default states and must add no
  per-hand database write (brief rule 6).

**Alternative: the daily SQL scan.** `fn_ca_collusion_scan` could gain a second writer the way
`fn_ca_duel_pairing_scan` did: a function that reads the versus table and inserts into
`ca_collusion_signals` with `detail->>'signal'` set to its own name, leaving the chip-flow `qualified`
CTE alone. That needs the versus table to exist (it is a draft, unapplied migration,
`supabase/migrations/20261203195942_player_hud_format_and_versus_profiles.sql`) and the arithmetic of
`pairSignals.ts` restated in SQL, with a test that the two agree. It is a migration and was not written.

**Operator surface.** `src/pages/AntiCheatPage.tsx` (collusion tab) is where a club operator reads pair
findings today. No operator view of these signals was built.

## Shared rules of the pair signals

Input, for two players A and B:

- `a.versus`: how A has played against B. This is the counter map `c` of the versus profile whose
  **viewer is B and whose opponent is A** (a versus profile records the opponent's play in hands the
  viewer was dealt into; `server/src/services/playerHud/PlayerHudVersusProfile.ts`). Null when missing.
- `a.field`: A's lifetime counts against everybody: `pf.3bet`, `pf.f3bet`, `f.cbet`, the `f.cbr.*`
  answers to a flop continuation bet, and `sd.wsd`.
- `b.versus`, `b.field`: the same, the other way round.

"Against everyone else" is the field count minus the pair count, never below zero. Every signal has three
outcomes: `thin` (not enough of a sample: the default), `quiet` (enough of a sample, nothing unusual),
`fires`. A signal carries its id, a score (0 unless it fires), whose play it describes, the counts, the
chance figure, and one or two plain sentences.

A signal fires only when BOTH an effect-size gate and a chance gate pass. The effect gates are integer
cross-multiplication, so a boundary is exact. The chance gate is an exact binomial tail: "if this player
treated the partner like everyone else, a count this far out would arise less than 1 time in 1,000".

Constants are `PAIR_THRESHOLDS` in `pairSignals.ts` and are pinned by the tests.

| Constant               | Value | Meaning                                                              |
| ---------------------- | ----- | -------------------------------------------------------------------- |
| `minPairOpportunities` | 30    | Chances one player had against the other, per statistic              |
| `minRestOpportunities` | 200   | Chances the same player had against everyone else                    |
| `softPlayRatio`        | 1/2   | Soft play: rate against the partner at most half the usual rate      |
| `rateGap`              | 1/4   | Fold anomaly and showdown comparison: rates at least 25 points apart |
| `minPairShowdowns`     | 20    | Showdowns between the two, and showdowns one of them won             |
| `minRestShowdowns`     | 100   | The losing side's showdowns against everyone else                    |
| `showdownShare`        | 4/5   | Winning side's share of the showdowns the two decided                |
| `chance`               | 0.001 | Chance bound (each tail gets half of it where the test is two-sided) |

## The pair signals

Each of the first four is evaluated twice: A toward B, and B toward A.

### `softPlay.threeBet`

A 3-bets B's opens far less often than A 3-bets everyone else's.

- Pair count: versus `threeBet` = [A's first decisions facing B's open as the only raise, A raised].
- Field count: `pf.3bet`.
- Fires when: pair chances >= 30, rest chances >= 200, rest hits > 0, pair rate <= 1/2 of the rest rate,
  and P(X <= pair hits | pair chances, rest rate) <= 0.001.
- Score: 1 - pair rate / rest rate (0.5 at the gate, 1 when A never did it).
- Worked: 0 of 90 against 80 of 1,000 (8%) fires (about 1 in 1,816). 0 of 80 does not (1 in 789).

### `softPlay.cbet`

A continuation-bets into B far less often than into everyone else.

- Pair count: versus `cbet` = [A was the last preflop raiser on an unopened flop with B live and not
  all-in, A bet]. Field count: `f.cbet`.
- Same gates and score as above.
- Worked: 9 of 30 against 600 of 1,000 (60%) fires (about 1 in 1,168). 10 of 30 does not.

### `foldAnomaly.foldTo3Bet` and `foldAnomaly.foldToCbet`

A folds to B's 3-bets (or flop continuation bets) far more, or far less, often than to everyone else's.

- Pair counts: versus `foldTo3Bet` = [A opened and B 3-bet, A folded]; versus `foldToCbet` = [B
  continuation-bet and A answered, A folded]. Field counts: `pf.f3bet`; the sum of
  `f.cbr.<hu|mw>.<size>.opps` and `.fold`.
- Fires when: pair chances >= 30, rest chances >= 200, the two rates differ by at least 25 points, and
  the binomial tail on that side is <= 0.0005 (two-sided, so each side gets half of 0.001).
- The counts say which way (`foldsMore` or `foldsFewer`). Folding far more reads as getting out of the
  partner's way. Folding far less reads as paying the partner off, and matters most beside a
  `showdownFlow` signal in the same direction.
- Score: gap / 0.5, capped at 1 (0.5 at the gate).
- Worked, against 500 of 1,000 (50%): 31 of 40 fires (about 1 in 2,943), 30 of 40 does not (the gap is met,
  the chance is 1 in 900). 45 of 60 fires at a gap of exactly 25 points; 44 of 60 does not.

### `showdownFlow`

One of the two wins nearly every showdown the two decide between them, and the other wins far fewer
showdowns against this one player than against everyone else. **It counts showdowns, not chips.** It is a
proxy for one-directional flow, available without reading any amount, and it is meant to be read beside
the chip-flow scan above, which measures the chips themselves.

- Pair counts: versus `showdownWon` and `showdownLost` (the same showdowns seen from one side). Either
  side's record serves; when both exist the one with more showdowns is used. A record whose two halves
  disagree on the number of showdowns is ignored.
- Field count: the losing side's `sd.wsd`.
- Fires when: showdowns >= 20; showdowns won by one of the two >= 20; the losing side has >= 100
  showdowns against everyone else; the winning side took >= 4/5 of the decided showdowns; the losing
  side's win rate against the partner is at least 25 points under its rate against everyone else; and
  P(X >= winner's wins | decided, 1/2) <= 0.001.
- Score: 2 x winning share - 1 (0.6 at four in five).
- Worked: 20 of 24 with the losing side at 50% elsewhere fires (about 1 in 1,295). 19 of 24 does not. At
  the minimum of 20, 18 to 2 fires and 17 to 3 does not. The same 20 of 24 does not fire when the losing
  side wins only 20% of showdowns against everyone.
- A split pot counts as a win for each side (that is how the versus counter is defined), so "decided"
  can count a split twice.

### The pair result

`evaluatePairSignals(input)` returns the nine signals in a fixed order, the fired ones, `score` (the
strongest fired score; corroboration is the list, not a sum), `mutualSoftPlay` (a soft-play signal fired
in both directions) and `handsTogether`.

## The one-account signal

`evaluateSoloSignals(life)` takes one thing: the `life` map of an account's lifetime public profile. It
returns `review`, `quiet` or `thin` for two statistics, and nothing about cause.

**What it measures.** The profile keeps VPIP and PFR per position (BTN, CO, EP, SB, BB) as [hands dealt
there, hands played or raised]. Even a player who plays every position at exactly one rate shows
differences between positions, because each hand is its own chance event. The homogeneity statistic

    Q = sum over the five positions of (hits - n * p)^2 / (n * p * (1 - p)),   p = all hits / all hands

measures that wander. For independent decisions at one common rate it follows the chi-square distribution
with 4 degrees of freedom; when the true rates differ by position (nearly every real player) it is larger.
A Q far below what chance produces means the five counts sit closer to one rate than independent decisions
could leave them: the pattern of a fixed quota or cycle.

| Id                          | Statistic    |
| --------------------------- | ------------ | --- | --- | --- | --- |
| `uniformity.vpipByPosition` | `pf.vpip@BTN | CO  | EP  | SB  | BB` |
| `uniformity.pfrByPosition`  | `pf.pfr@BTN  | CO  | EP  | SB  | BB` |

- `thin` unless all five positions hold a valid count and the least-played position has
  n x p x (1 - p) >= 100 (`SOLO_THRESHOLDS.minCellVariance`): at least 400 hands in every position, more
  when the rate is far from one half. In practice several thousand lifetime hands in one game family. An
  account seen in fewer than five positions (a heads-up specialist) is always thin.
- `review` when P(chi-square(4) <= Q) <= 0.0005. The chance bound is 0.001 (`SOLO_THRESHOLDS.chance`)
  shared by the two statistics.
- Score: 1 - chance / 0.001 (0.5 at the bound, 1 for identical counts).
- Worked, five positions of 2,000 hands at 25%: hit counts 500 + (3, -3, 1, -1, 0) review; 500 + (3, -3,
  2, -2, 0) do not. Five positions of 400 hands with 200 hits each review; make one of them 399 hands and
  it is thin.

**Checked by simulation** (4,000,000 simulated accounts per case, each playing every position at one true
rate with independent decisions, so every `review` is a false one): the share that reached `review` on
one statistic was 0.00047 (five positions of 540 hands at 25%), 0.00051 (400 hands at 50%), 0.00053
(600, 600, 1,800, 600, 600 at 25%), 0.00049 (1,000, 1,000, 4,000, 1,000, 1,000 at 12%) and 0.00048 (2,000
each at 30%), against the designed 0.0005. The simulation script is not in the repository.

**What it cannot see.** An account whose decisions are random draws at position-independent rates looks
exactly like chance, because it is chance; this signal says nothing about it. An account that plays
positions differently is never flagged, however it decides. The signal is narrow on purpose: it has a low
false-review rate and low reach. Two other uniformity ideas were considered and left out: bet sizes
landing in one size band (pressing the pot button does that for anyone) and identical rates across stack
depths (three cells are too few for the chance arithmetic to hold on whole-number counts).

## False-positive risks

Read these before acting on any signal. Every one of them is a reason the output is a review prompt and
not a finding.

- **Friends who avoid each other.** Two players who know each other and simply do not want to play big
  pots against one another produce `softPlay` and "folds more" signals in both directions. That is soft
  play in the plain sense, and many rooms treat it as a rules matter rather than as cheating; it is not
  chip dumping and it is not evidence of shared hole information. `mutualSoftPlay` marks this shape.
- **Heads-up regulars.** Two players who mostly meet heads-up have field counts dominated by each other,
  so "everyone else" is small (often thin) and is drawn from different games. Heads-up play also has
  very different 3-bet, continuation-bet and fold rates from a full table, so a pair that plays heads-up
  against each other and six-handed against the rest can differ by 25 points for honest reasons. The
  counts do not carry table size per pair; check `handsTogether` and the formats before reading anything.
- **Position and seat order.** The versus counters do not record position. Two players who usually sit so
  that one opens from early position into the other's blind meet in spots where honest rates differ from
  the player's all-position average.
- **A real skill or style mismatch.** A tight player facing one very aggressive opponent folds more to
  that opponent's 3-bets for good reason. `showdownFlow` guards against "loses to everybody" with its
  comparison to the losing side's own record, but a specific exploit can still be honest.
- **Coverage is uneven.** Versus profiles are kept only for viewers who hold HUD access, and are pruned
  after 90 days without a hand together (`PLAYER_HUD_VERSUS_RETENTION_MS`). For most pairs one direction
  or both are missing and the signals stay thin. Absence of a signal is not a clearance.
- **Counting windows differ.** The lifetime profile counts from an account's first hand; a versus
  profile counts from when the viewer first held access. "Everyone else" therefore includes older play.
  A player whose style changed over time can differ from the lifetime rate for that reason alone.
- **Many pairs, many tests.** Nine pair signals at a 1 in 1,000 chance bound each, over every pair with
  enough of a sample: some will fire by chance alone. The production pair-flow scan saw about 246,000
  pairs in one 7-day window (`20261110234905` header); only a small share reach these sample floors, but
  expect chance fires and require corroboration (a second signal, or the chip-flow scan) before a case.
- **The rest rate is treated as exact.** With 200 or more chances its own uncertainty is small but not
  zero; near the gates a signal can flip on a handful of hands.
- **Showdowns are not chips.** One-sided showdown counts with small pots mean little, and a dumping pair
  can move chips without a showdown (bet and fold). `showdownFlow` alone is weak.
- **The one-account signal** fires by chance about once in a thousand accounts that have enough hands and
  truly play every position alike, and it says nothing about why an account's counts are that even. It
  must never reach a table.

## Tests

`cd server && npx vitest run src/integrity src/services/playerHud/integrity`

Every signal has exact fixtures for fires, does not fire, thin sample and boundary, with the expected
chance figures computed independently (exact binomial sums; the chi-square closed form written out in the
test). The law test pins: no kind-of-player word in any executable token or in any key or sentence of a
result; the exported functions' parameter lists; identical results whatever else is stuck on the input;
no card, hole-card or hand-row token; a fixed import list with no database, network, clock, timer, random
source, file or log; and no import of the signals from the player HUD sources or its handler.

## Remaining future work

- `playerHud.integrityPublish` ships at compiled default `0` (OFF) until empirical fire rates from the `[IntegrityFeed]` coverage log are reviewed under the calibration protocol above; non-public-count detectors (`BotDetector`, legacy `CollusionDetector` edges without `publicCounts.*` reasons) remain log-only.
- No new database table, migration, cron or realtime publication is added by the sink; it writes bounded, 24-hour deduplicated rows to the existing `anti_cheat_events` table only when `playerHud.integrityPublish = 1`.
- No SQL restatement of the pair arithmetic for `fn_ca_collusion_scan`.
