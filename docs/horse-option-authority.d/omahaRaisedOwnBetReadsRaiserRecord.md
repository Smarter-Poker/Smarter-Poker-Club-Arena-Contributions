# omahaRaisedOwnBetReadsRaiserRecord: Authority For The Live Switch

**State: OFF** (dark): source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261201181242_horse_option_register_raised_own_bet_reads_raiser_record`, no switch row; switchable `off / shadow / on_shadow / on`; scopable per game with `horse.omahaGameScope.omahaRaisedOwnBetReadsRaiserRecord`. **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5 (2026-12-01).** The pre-registered over-call bar A4(i) FAILS as written for version 2 (the only shipped version; one build, one grading by lead ruling): with the option on, the fold rate after a raise of the Horse's own flop bet falls below the zero-equity break-even by more than 2 SE in three cells (HUD replay: one frequent raiser's small flop bets 48.0% -> 39.1% against 53.0%, z -4.3; his half-pot flop bets 23.5% -> 18.3% against 54.6%, already below with the option off; other people's half-pot flop bets 52.3% -> 40.7% against 55.2%, z -2.7). Root cause of the failure: 35 of the 44 added calls are draws, priced on their equity against the raiser's value raises; the indifference bound limits pure bluff-catchers only, and a break-even bar for a zero-equity raise counts every added continue as an over-call wherever the cell already sits near it. The added calls' matched realised value is positive (+38.81 +/- 6.75 bb per added call, n 44). Not for shadow or on. Version 1 (a range of the strongest W x rho of holdings) failed the same bar more widely and never shipped.

Built 2026-12-01 by PLO-OWNER lead-12 worker FACERAISE (session 01BNteGY) on Dan's order of 11:43 AM CST Dec 1 (a frequent PLO5 player's account of how he beats the Horses, treated as a hypothesis and measured on public data; every fix general). Version 2 by lead-12 ruling of 1:45 PM CST. Lane record: `plo-lead7-01TLQer8/l12-faceraise/BUILD.md` (bars `BARS-V2.md`, sha256 3d2cb3a3b1b17df229ae5df6dcd14312c5f7541a6d5eb1972b439456b5e0e7ff).

## The Defect It Answers

Thirty days of public PLO4/PLO5 cash hands with people (Nov 1 - Dec 1; public actions, shown cards only, the deciding Horse's own cards): people raise a Horse's first flop/turn wager 7.3% (n 7,778); one frequent player 11.3% (n 7,671), 18.9% when the bet is under 0.4 pot (people 9.1%; z +9.9), 17.6% on boards whose high card is nine or lower. After a SMALL heads-up Horse bet is raised the Horse folds 69.2% (n 406) against a zero-equity break-even of 52.7% (z +7.2), and 65.9% against 49.1% to everybody else (z +4.7): a raise of a small Horse bet profits before its cards are seen (+1.07 / +0.84 pot per raise). The Horse folds as often to the frequent raiser (56.8%) as to people (57.1%): the folding decisions (the flop V40 pressure cap, the turn facing-bet verdict) price the raise with one stated row for every raiser. The Horse's small bets are also capped (size tell: 13.4% strong on the flop against 35.9% at half pot; 26.9% on the turn against 51.3% / 57.7%; cells for the bet-side owners in the lane's out/value-cells.md).

## What It Does

PLO4/PLO5 cash (tables and Lightning, one board, high only, no bomb pot, pot limit), heads-up, the flop or the turn, the Horse made the street's first wager and faces exactly one raise, and the call does not commit its whole stack: a FOLD the rules arrive at is priced once more by the street's own facing-bet verdict (flop `omahaFlopFacingBetEvVerdict` with the 3-river sample of `OMAHA_RERAISED_FLOP_FOLD_RIVERS`; turn `omahaFacingBetEvVerdict`) with the verdict's own value region and ONE non-value share q of the raiser's range, the same arithmetic for every raiser:

- rho_p: people's raise rate facing a first wager of this street x size band x board high card (`OMAHA_RAISED_OWN_BET_PEOPLE_RAISE`, every person, 30 days).
- q_p: people's SHOWN non-value share (one pair or worse) of such raises, street x size band (`OMAHA_RAISED_OWN_BET_PEOPLE_NON_VALUE`).
- rho: the raiser's own lifetime public raise rate there (decision HUD `f|t.rBet.<band>`), shrunk toward rho_p by n / (n + k) with the statistic's own k; no record = rho_p exactly; read at its narrow side (one SE lower, the SE combining his binomial part and people's cell through the prior weight).
- q = 1 - min(rho, (1 - q_p) x rho_p) / rho: his value raises are taken to come at people's value rate, so raises beyond people's rate are the non-value part (rho = rho_p gives q_p; a rarer raiser, fewer).
- Two evidence caps (each is a measured or priced upper bound on the evidence for q, never a limit on any Horse action, a frequency cap or a blanket rule): q is at most his own SHOWN non-value share of raises of this size (decision HUD `x.valueShare`, raise line, shrunk toward 1 - q_p by its n) when he has shown raises, and at most the call's bluff-catcher indifference share paid / (paid + winnable) (beyond it a hand with no equity against his value raises would call: the break-even of a pure bluff). Receipt `omaha_raised_own_bet_record_indifference_bound` when the second bound is the one that holds.

Where the verdict calls with that q, the Horse calls the amount to call; otherwise the fold stands. Fold -> call only; never a raise; never a call of the whole stack (version 1's seven whole-stack flips are out of scope); the owner's nut-only turn raise and out-of-position draw raise rules are untouched. Wrapped around `omahaFacingBetEvRule`, so the fast and second look and every call site carry it. No identity input, no unshown card, no size rule, no clamp of its own.

## What Was Measured (version 2)

- Real-node replay with the raiser's as-of public counts installed as the decision HUD packet (1,009 heads-up flop/turn decisions facing a person's raise of the Horse's own first wager, Nov 1 - Dec 1, live options of Dec 1 12:00Z, memory off): fold -> call 44 (all on the flop; 0 on the turn; 0 whole-stack calls); people's cell alone 37. A4(i) above; A4(ii) +38.81 +/- 6.75 bb per added call (matched live calls in the same raiser x street x size x Horse class cell; n 44).
- Memory-on real-node replay (repo `scripts/horse-memory-replay.ts`, seeds 1/7/42; the tool installs no HUD packet): fold -> call 38; A4(i) other people's half-pot flop 53.5% -> 40.7% against 55.2% (z -2.7) FAIL, frequent raiser half-pot 23.5% -> 18.3% (baseline below) FAIL, other cells pass; A4(ii) +39.11 +/- 6.91 bb per added call (n 38).
- Fixed harness (HU 100 bb, 4,000 deals x seeds 311/312, new probe kinds; Horses' bb/100). Without a HUD packet: small-bet raiser bot profit with the option on PLO4 +15.34 +/- 9.43 (off +16.84), PLO5 +5.56 +/- 11.82 (off +6.48); low-board small-bet raiser PLO4 +4.29 +/- 9.13, PLO5 +11.27 +/- 11.49; value-only raiser ON minus no-op PLO4 +0.58 +/- 0.62, PLO5 +0.71 +/- 2.31; people PLO4 0.00, PLO5 -0.58 +/- 2.37. With the raiser's own record installed as the decision HUD packet: Horses ON minus OFF against the small-bet raiser PLO4 +2.46 +/- 3.05, PLO5 +0.60 +/- 3.17; low-board raiser -0.48 +/- 2.10 / +0.11 +/- 2.13; value-only raiser -0.43 +/- 2.13 / +1.93 +/- 2.02. Every pre-registered harness bar holds, but the option diverges in only 0 to 21 of 8,000 deals per card: THIN, the harness cannot judge it.

## What Was Measured (version 3 recalibration — 2026-12-06, branch `agent/horse-recency-wave2-ad3eb4de`)

- Root-cause fix in `HorseOmahaRaisedOwnBetRecord.ts`: v2 fired whenever `q >= 0` even with zero raiser samples (`nv.n === 0`) or `q <= s.priorBluff` (`q = 0`), substituting `omahaFlopFacingBetEvVerdict(0)` for live V40 folds against tight/unknown raisers (producing 37 of 44 replay flips in v2's people-only cell). Version 3 requires both positive raiser evidence and excess non-value raise frequency (`nv.n > 0 && q > s.priorBluff`) before re-pricing a fold, leaving tight and unobserved raisers on the baseline fold untouched.
- Strictly causal memory-ON people-only replay (Nov 28 - Dec 6, 2026: 4,452 warm-up + 1,414 evaluation hands, `EQUITY_GOVERNOR=off`, exact live production switch stack as baseline): across 591 PLO5 and 29 PLO4 flop/turn decisions, `0` spurious flips, `0` errors, `0` missing receipts.
- Cost law (`anOmahaRaisedOwnBetRecordIsFast.law.test.ts`, limit 3.0): dropped from `1.67 / 1.98` to **`1.11 / 1.13`** (telemetry off / on). Behaviour & receipt law (`anOmahaRaisedOwnBetRecordIsPriced.law.test.ts`): 7/7 passing. Stays OFF until shadow and full A4/realized-EV re-grading establish Evidence MET.

## Tests

`anOmahaRaisedOwnBetRecordIsPriced.law.test.ts` (real decisions with the raiser's as-of public counts, fast and second look, tables and Lightning; folds become calls on the flop and the turn verdict is reached on real turn folds; every change is a call short of the whole stack; off/false unchanged; the record moves the price in its direction; identity never enters; game scope 5), `anOmahaRaisedOwnBetRecordIsFast.law.test.ts` (cost, limit 3: 1.11 / 1.13 in v3; was 1.67 / 1.98 in v2).

## Watch And Rollback

- Any option receipt outside PLO4/PLO5 cash heads-up flop/turn, any raise, whole-stack call or call -> fold change, any error, breaker trip or decision over 50 ms: roll back.
- Added calls against people realising below 0 by more than 2 SE after 30 such calls, or the fold rate after a raised Horse flop bet below the zero-equity break-even by more than 2 SE: roll back.

## Prior anchor

- Baseline: people's measured raise rate per street x size band x board high card and people's shown non-value share per street x size band (every person, 30 days, public actions and shown cards).
- Own record: the raiser's lifetime public raise rate at that size band and his shown raises (decision HUD), shrunk by n; the HUD's equilibrium anchor reader replaces the people prior when the anchor mode is on.
- No unshown cards: at decision time the option reads the public state, the decision HUD packet and the deciding Horse's own cards only. No identity input.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer a65e649867c; source placed verdict-only; arm A vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 5; unchanged 2692; unjudged 5; set PLO-hand-audit-2026-11-20-to-24; scorer a65e649867c; source placed verdict-only; arm A vs off; replayed 2697 of 2697
- Note (2026-12-01): the audited sets hold almost no heads-up flop/turn decision facing a raise of the Horse's own wager, so the rows say little; the evidence is the two real-node replays above.
