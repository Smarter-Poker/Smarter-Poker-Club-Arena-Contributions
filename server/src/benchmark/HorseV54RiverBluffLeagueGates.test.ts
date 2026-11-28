/**
 * V54 RIVER BLUFF — STANDING CARDS AND TELEMETRY GATES (2026-10-24)
 *
 * Split from monolithic server/src/benchmark/HorseV54RiverBluff.test.ts so the
 * heavy 6,000-pair Hold'em and PLO6 matchups run on independent fast Vitest
 * shards without stalling Shard 2/8. Zero dropped tests or assertions.
 *
 * Verifies:
 *  1. All four V54 cards are on the standing card, arm A = { v54RiverBluff: true }, arm B = {}.
 *  2. Every card's arm A reaches the V54 gates in league hands with telemetry on.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { LEAGUE_MATCHUPS, runMatchup } from './HorseLeague.js';
import { drainFires, enableBrainTelemetry } from '../engine/BrainTelemetry.js';
import { HorseMind } from '../engine/HorseMind.js';
import {
  V54_BENCHMARK_SEED,
  V54_BENCHMARK_TIMEOUT_MS,
  V54_CARDS,
} from './HorseV54RiverBluff.test-support.js';

enableBrainTelemetry();

describe(
  'V54 river bluff is measured in every variant',
  { timeout: V54_BENCHMARK_TIMEOUT_MS },
  () => {
    beforeAll(() => {
      enableBrainTelemetry();
      drainFires();
    });
    afterEach(() => {
      HorseMind.reset();
      drainFires();
    });
    afterAll(() => {
      drainFires();
    });

    it('every V54 card is on the standing card with the flag on in arm A', () => {
      for (const [name, variant] of V54_CARDS) {
        const card = LEAGUE_MATCHUPS.find((m) => m.name === name);
        expect(card, `${name} is missing from the standing card`).toBeDefined();
        expect(card!.variant).toBe(variant);
        expect(card!.pairs).toBe(6000);
        expect(card!.a).toEqual({ v54RiverBluff: true });
        expect(card!.b).toEqual({});
      }
    });

    it.each(V54_CARDS.map(([name]) => name))(
      '%s: arm A reaches the V54 gates in league hands',
      async (name) => {
        const card = LEAGUE_MATCHUPS.find((m) => m.name === name)!;
        drainFires();
        await runMatchup({ ...card, a: { ...card.a, telemetry: true } }, 40, V54_BENCHMARK_SEED);
        const v54 = drainFires().filter((r) => r.feature.startsWith('v54_river_bluff'));
        expect(v54.reduce((n, r) => n + r.fires, 0)).toBeGreaterThan(0);
      }
    );
  }
);
