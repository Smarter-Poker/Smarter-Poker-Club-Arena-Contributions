# The Fleet And The Stable Hand Count The Same Horses

Date: 2026-12-01. Lane: Horse Decisions, on the owner's order of 9:13 AM CST (claim posted to the Horse staffing owners). Engine change: `server/src/services/StableHand.ts`, `StableHandSnapshot.ts`, `HorseFleetManager.ts`. No migration.

## What Was Wrong

From 3 AM to 8 AM Chicago a Horse was seated alone at an empty table and stood up 26 to 55 seconds later, over and over. Sessions under three minutes with no hand dealt, per hour: 36, 30, 36, 17, 24 on 2026-11-30 and 52, 39, 28, 18, 26 on 2026-12-01, against 0 to 8 an hour by day. On 2026-12-01, 31 feeder tables were opened and closed for such seats, and 71 of the sits were at games the hourly plan had just admitted a start for. Each one is a buy-in and a cash-out a player can watch.

## Why It Broke

Every cap of the curve is a share of a host's eligible population. Two pieces of code use that cap, and each counted the population for itself from the day both shipped (#2927, 2026-09-04):

- The Stable Hand planner (`StableHandSnapshot.eligibleBodies`) counted the Horses among the active or approved members of the host's wallets: 1,000 on Midway Union. `stable_hand_beats` recorded `eligible_bodies` 1,000 and `cap_max` 30 on every beat from 4 AM to 8 AM on 2026-12-01.
- The fleet's seeder (`HorseFleetManager`, `eligibleByHost`) counted every member in its membership map with one of those wallets, people included: 1,177 on 2026-12-01 (1,000 Horses, 177 people).

At the relaunched activity scale (0.6) the night cap is 3% of the population: 30 bodies and 39 seats for the planner, 35 bodies and 45 seats for the seeder. The seeder bought every seat up to its numbers; the planner stood every seat above its own, thinnest table first, and the thinnest table is the one whose first chair was just bought. The room sat between 40 and 45 seats all night and never under 39. The gap was small when the two shipped and grew with every person who joined a union club.

By day the hourly table cap binds first, so the difference showed only at night.

## The Fix

One pure count, `StableHand.eligibleHorseBodies` (and `eligibleHorseBodiesForHost`): the members handed in, kept when they are Horses and hold one of the host's wallets, each body once. The planner's `eligibleBodies` and the seeder's `eligibleByHost` both call it with the members each has already read; the seeder adds no query (it uses the Horse id set the cycle already reads complete). The owner's ruling is unchanged: the cap is a share of the Horse population, so the seeder now stops at the planner's 30 bodies and 39 seats.

Every fail-open case of the seeder's cap stands: the controller switched off, a membership map that did not load (it is cleared, the count is 0, no cap), a population that reads as zero, a person short-handed at the table.

## Hardening

- `server/src/services/theFleetAndTheStableHandCountTheSameHorses.law.test.ts`: a host with 1,000 Horses and 177 people counts 1,000; both callers are pinned to the one function and the old every-member loop is refused; the seeder's cap and seat ceiling equal the planner's (30 and 39 at 4 AM), where counting every member gave 35 and 45; the seeder refuses the 31st body, which is the body the planner stands; the fail-open cases still give no cap. Fails on the old code.
- Similar paths: searched every caller of `nightCap`, `peakCap`, `occupancyTargetForHost`, `stableHandHostCaps` and every count of the membership map. The seeder's `eligibleByHost` was the only population not taken from the planner's count (`openPlannedTables` and the seat ceilings use the same caps and are corrected with it; `HorseCashPopulationPolicy` uses a nominal 10,000 for a fingerprint, not a cap).
- State the fix does not reach: none is stored. The next seeding cycle after the release computes the corrected cap; a room above it winds down through the planner as before.

## What Was Looked At And Not Changed

The variety walk calls a game started when its first Horse is seated (`varietyStartedHere`, `VarietyStartMemory.noteStarted`). That only clears the game's failed-start rest and its cannot-start mark, which is right whenever a seat succeeded: the game is one a Horse can sit in. It does not touch the first-owed clock or the drain. No wrong outcome was found, so nothing changed.

## What The First Night Should Show

From 3 AM to 8 AM Chicago: sessions under three minutes with no hand dealt fall from 17 to 52 an hour to the daytime level of 0 to 8; `stable_hand_beats.unique_live` at or under `cap_max` (30) and `live_seats` at or under 39 once the 3 AM taper ends, apart from people sitting down (a person is a body on the host); `winddowns_executed` near zero after the taper. The number of tables does not rise: the night cap still holds about six.
