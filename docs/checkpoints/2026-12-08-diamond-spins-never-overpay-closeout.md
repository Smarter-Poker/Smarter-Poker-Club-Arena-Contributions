# Diamond Spins Never Return More Than They Take In: Audit, Fixes And Close-Out

Owner direction, Dan, December 8, 2026: audit every Diamond Spins game and the wheel for over-paying in any area, fix every bug, gap, stub, error, regression or wiring issue at its source, then work out why and how each broke and harden each so it cannot regress. Ruling the same day: keep the 150% earned-game guarantee and trim the wheel only enough that it can never return more than 100%.

## What Was Measured (Production, Before)

| Measure                                                  | Value                                                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------- |
| Paid contract 5 spins, 2026-11-11 to 2026-12-08          | 1,047 spins, 4,024.32 chips taken in, 4,218.67 chips paid (104.8%)        |
| Of which earned games                                    | 257 spins, 972.63 chips in, 1,667.08 paid (171%)                          |
| Exact long-run return of a paid spin, optimal Crash play | 120.4%                                                                    |
| Exact long-run return, Crash played honestly at 1.55     | 100.9%; worst state 108.6% (after a 0.5x prize)                           |
| Crash contract 6 best cash-out target                    | Auto at about 8.65x: worth 4.58x the award                                |
| Earned games realized per entry (contract 5)             | Crash 2.74x, Donkey Cross 1.52x, Mines 1.53x, Plinko about 1.5x           |
| Welcome and daily free spins                             | Inside their declared budgets (largest week 14 welcome spins, 7.50 chips) |

## Fixes (Owning Source, Fails Before, Passes After)

1. **The paid wheel returned more than it took in.** Owner: `fn_wheel_spin_v5_core` and `fn_wheel_v5_weights` (database), `wheelV5Model.ts` (client). Fix: paid wheel contract 6 (`fn_wheel_v6_weights`, `fn_wheel_spin_v6`, quote, horse adapter, release row), moving only the non-game base (1x Chips 29,600 to 17,050; 0.5x Chips to 10,851 / 10,849 / 10,850). Fails before: `tests/diamond-spins-never-return-more-than-they-take-in.law.test.ts` prices contract 5 the same way and finds it above 1.086 in its worst state. Passes after: every one of 17 states at most 0.999933; long run 0.9532.
2. **Crash contract 6 was exploitable.** Owner: `fn_crash_point_cents_v6` / `fn_crash_start`. Fix: Crash payout version 7 (`fn_crash_v7_terms`, `fn_crash_point_cents_v7`), every cash-out target worth at most max(1.05 B, L + 0.05 B), the same rule Donkey Cross v8 and Mines v9 already played. Fails before: 4.58x per award at the best target (measured over all 10,000 tickets in production SQL). Passes after: 11,160 targets proved at most R over all 2^48 rolls in the isolated harness, plus the TypeScript law.
3. **Rounding paid up.** Owner: the contract 5 core. The 150% guarantee, the 0.5x chip minimum and the half Diamonds card rounded up to the cent, so a 1-diamond spin's "0.5x" paid 1x and its game was guaranteed 200%. Fix: all three round down from contract 6. Passes after: the harness checks every spin at 1, 3, 7, 25, 99, 100 and 2,500 diamonds.
4. **The browser could not read a fixed contract.** Owner: `earnedWheelMinimum`, `wheelCardHalves`, `crashReceipt.ts`, `validBonusMinimum`, `DiamondGamesService`, `WheelBonusEntryService`. Each re-derived the guarantee, half card or Crash floor by the old rule and would have refused every contract 6 game. Fix: the server tags contract 6 guarantees and card picks (`wheel_contract_version`, `contract_version`), and the client applies the rule each receipt was sealed with. Passes after: `tests/unit/wheelV6PostgresContract.test.ts` verifies real PostgreSQL receipts (spins, Upgrade, both card parities, both Crash award kinds) with the browser verifiers.
5. **The law tested boards nobody plays.** Owner: `tests/the-games-never-pay-more-than-they-take-in.law.test.ts`. Five tests titled "live" looped over retired boards 4 and 6 after #10291 changed `PLINKO_LIVE_TABLES` to `[7]`. Fix: the titles now say retired, and a live-board test proves board 7 is worth at most 1.5 + 269/65536 of an earned base.

## Why And How Each Broke

- **Mechanism.** PR #10291 (merged 2026-11-09) shipped three payout increases in one delivery: the 150% guarantee on every earned game, the small chip slots from 0.2x/0.25x/0.3x to 0.5x, and Crash contract 6 floored at 2.50x. Each was checked on its own (a game's ladder, a receipt's guarantee), and #10407 then re-weighted the wheel to 25% games without pricing those games as played.
- **Missing guard.** Nothing priced the paid spin as a whole. The wheel's activation guard proved only the draw table at 0.80 with each game valued at 1x its entry, and the games law proved each game's gross return, so a 1.55x game and a 4.58x Crash passed both. The same PR re-pointed the Plinko law loops from `PLINKO_LIVE_TABLES` to hard-coded retired boards, so the live board was never tested. At runtime, `fn_crash_start`, `fn_crash_decide` and the choice doors skip the pool conservation check for wheel-funded rounds (each game's own pool cannot hold a 150% guarantee), and #10304 added union-bank funding for wheel prize shortfalls, so overpayment was absorbed rather than refused.
- **Other places the same mechanism can occur.** Any future change to the paid weights, the prize or Upgrade tables, a Plinko board, the guarantee, a Crash point function, a choice ladder or the release contract.

## Hardening

- **Database, where it is released.** `fn_diamond_spins_worst_played_return()` computes the worst state from the installed functions. Constraint triggers `diamond_wheel_release_never_overpays` and `plinko_activation_never_overpays` refuse any release or board that would exceed 1. The migration refuses to install unless the bound holds (at most 0.99994) and every patched function matches its production preimage (md5).
- **Build.** `tests/diamond-spins-never-return-more-than-they-take-in.law.test.ts` prices all 17 states in exact integers from the live mirrors, pins the mirror to the migration SQL, proves Crash v7 over every entry and both award kinds, and refuses any later migration that touches a payout input until the proof is re-made.
- **Harness.** `scripts/dev/test-accounting-delivery.sh` installs the migration on the captured fixture and runs `tests/sql/diamond-spins-never-overpay.sql` (1,400 real contract 6 spins, card picks, both Crash award kinds flown and cashed, old-tab refusal, permissions) and the concurrent-spin race on `fn_wheel_spin_v6`; every money leg rolls back.
- **Not covered by a gate.** The runtime per-pool conservation check stays bypassed for wheel-funded rounds by design; the bound is now proven at the wheel level instead. A `CREATE OR REPLACE` of `fn_wheel_v6_weights` would not fire the release trigger; the build law and the harness catch it.

## Found, Not Changed (Outside The Payout Fix)

- Horse accounts left 11 earned-game rounds open and 9 earned awards unplayed during a burst on 2026-11-02 (plus one award each for two other accounts), holding about 17,000 chips of round reservations and 12,000 of award reservations. Nothing was overpaid. Settling them pays house chips to horse wallets, which is the horse lane's decision.

- The nightly schema snapshot (`scripts/ci/supabase-schema-manifest.json`) does not list `fn_wheel_spin_v5` or `fn_wheel_spin_v5_core`, both live in production since 2026-11-10. This branch's fragment declares them so the migration gate reads the truth; the snapshot generator's omission is outside this change.

## Second Sweep (After Release, 2026-12-08 Evening)

The post-release sweep read the live quote, the operator books and the horse driver against what shipped.

6. **Horses left earned games unfinished.** Owner: `readRoster` in `server/src/services/HorseDiamondSpinsDriver.ts`. Eleven earned rounds and nine awards had sat open since 2026-11-02, holding 25,813 chips of Mines reservations and smaller amounts elsewhere. Why and how: the roster read only horse wallets below the seat bar and then looked for open work among them, so a horse paid back above its bar in the middle of a game was never asked to finish it, although the file header promised it would be. Fix: a door `loadMembersWithOpenWork` returns every horse membership at the host's wallets with an unplayed card, award or round whatever its balance, and the roster merges it; `nextStep` already finishes work without a new spin. Fails before (old driver) and passes after: `a horse finishes every game it started, whatever its wallet holds now` in `HorseDiamondSpinsDriver.test.ts`. Hardening: that test runs in the engine suite; the guard covers every writer because the roster is the only way the driver acts.
7. **The owner's books measured the wrong intake.** Owner: `fn_diamond_game_metrics` and `fn_diamond_game_state`. Why and how: every earned game is funded by the wheel through `wheel_allocated_diamonds`, and the game doors counted it as taken in, but these two readers counted direct intake only, so the console showed Crash at a 2,418% realized return and its take as a loss, and the metrics invariant would have raised a false critical drift incident (Mines was already past it on that measure). Fix: migration `20261209012000` makes both read the doors' figure on md5-checked preimages; dry-run on production gives Crash 1.0351, Plinko 0.8794, Mines 0.7822, Donkey Cross 0.8111 lifetime with every invariant true. Hardening: `tests/diamond-game-books-count-what-the-wheel-funded.law.test.ts` refuses any later game-pool door or reader that reads `intake_diamonds` without `wheel_allocated_diamonds`.

8. **A patched function left the collision checker stale.** Owner: `20261208213000` (this close-out's own migration). Why and how: it pinned and patched nine functions on md5 preimages but never declared the md5s it left installed, so `scripts/ci/check-migration-preimage-collisions.mjs` still believed an October md5 for `fn_diamond_game_state` and refused the next correct pin (CI on #12998). Fix: `20261209012000` declares all nine post-images and accepts the stale October md5 only as a recognised checker state, with its exact-text counts as the real gate. Hardening: `tests/a-patched-function-declares-its-post-image.law.test.ts` fails the build for any pinned function without a declared post-image from that migration on.

The earlier "Found, Not Changed" item about the horse rounds is resolved by fix 6: the driver finishes them on its next pass after the engine release that carries it.

## Release Order

Client first (it reads contracts 5 and 6 and Crash 6 and 7, and follows the server quote), then the migration. A tab still on contract 5 is refused before any diamonds move and told to refresh.
