---
group: Preflop And The VPIP Floor
options: [vpipFloorLimpOnlyTenHandWindow]
guards:
  [HorseVpipFloorLimpOnlyTenHandWindow.test.ts, aVpipFloorTenHandWindowIsScopedByGame.law.test.ts]
---

### vpipFloorLimpOnlyTenHandWindow (PR #12226)

- Symptom: ten-hand tables (Action and Madness judging) stayed on the old floor: `vpip_floor_limp_only_not_governed_ten_hand_window` fired 20,683 times, and the floor there still widened ranges and called raises.
- Why: #11290 exempted a table known to be judged at ten hands or fewer on purpose (integrator decision 2026-11-18: limping tops out near 51% VPIP). Class K7 (an exemption kept after its reason was measured).
- How it got there: dac0fbe7b1b8 (#11290), `vpipFloorLimpOnlyTenHandTable`.
- Fix: the option governs those tables like every other floored table, confined to the games published in `horse.vpipFloorTenHandWindowGame.<variant>` (#12226).
- Guard: `HorseVpipFloorLimpOnlyTenHandWindow.test.ts` and `aVpipFloorTenHandWindowIsScopedByGame.law.test.ts`. Bypass of both call sites of `vpipFloorLimpOnlyTenHandWindowOn`: 11 tests fail.
- Gaps: none found.
