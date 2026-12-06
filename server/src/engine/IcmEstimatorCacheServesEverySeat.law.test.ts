/**
 * LAW: THE ICM CLOCK-POPULATION CACHE IS KEYED BY WHAT THE POPULATION IS BUILT FROM, SIZED BY THE SEATS IT SERVES,
 * BUILT WITHOUT WORK THAT CANNOT REACH A PAID PLACE, AND COUNTED IN EVERY LIVE DECISION (MTTCOST15, PLO-OWNER lead-15,
 * 2026-12-05; docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md "the tournament estimator was rebuilt on most decisions").
 *
 * WHY. In the 63-64 table MTTs (Dec 4 02-04Z and 14-16Z) 7-11% of hold'em Horse decisions took over 50 ms because
 * IcmModel's Monte Carlo population was rebuilt on most tournament decisions (4-12 ms a build, 0.07 ms a hit). Replayed on
 * the real Dec 4 decision stream (217,778 decisions, 8 workers, 20 s context refresh) the old cache hit 8.6%: a constant
 * 32 entries under more seats than that per worker, a key holding the live count (a table-local all-in changed it
 * although construction reads it only through the trial count), and a full logarithm and sort over the remote field
 * per trial to keep its paid-place prefix. Every value stays bit-identical: the population is seeded from the hero
 * index, so one seat's population can never be shared with another's.
 *
 * 1 KEY: a change to any construction input (hero, field length, payout curve, mutable slots, any remote stack,
 *   effective trials) gives a new key; a live-count or cap change that leaves the trial count unchanged does not.
 * 2 CAPACITY: 64 seats at one worker each keep their population warm (the old constant 32 evicted them); the cap is
 *   at least 2 entries per seat served; 10,000 seats never take it past its entry and byte ceilings.
 * 3 SELECTION: the fast construction equals the pre-2026-12-05 construction value for value on random and adversarial
 *   fields.
 * 4 TELEMETRY: a live tournament decision counts its builds and hits (icm_mc_estimator_build_seen / _hit_seen).
 * Mutation-checked (lane l15-mttcost): hero dropped from the key, live count re-added, a constant cap of 32, the
 * pre-filter skipping a clock that can reach the paid prefix, the decision's count call removed: each fails this law.
 * (The pre-filter's two acceptance guards back each other up: removing either alone changes no value.)
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildMonteCarloEquityEstimatorUncachedForTest,
  createIcmEquityEstimator,
  fillClockPopulationForTest,
  fillClockPopulationReferenceForTest,
  icmEstimatorCacheCapacity,
  icmEstimatorCacheStats,
  ICM_MC_ESTIMATOR_CACHE_MAX_BYTES,
  ICM_MC_ESTIMATOR_CACHE_MAX_ENTRIES,
  monteCarloEstimatorKeyForTest,
  resetIcmEstimatorCacheForTest,
} from './IcmModel.js';
import { disarmBrainTelemetryForTest, drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import type { SeatPlayer } from '../types.js';

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x1_0000_0000;
  };
}
const ladder = (n: number) => {
  const w = Array.from({ length: n }, (_, i) => 1 / (i + 1.5));
  const t = w.reduce((a, b) => a + b, 0);
  return w.map((x) => (100 * x) / t);
};
const field = (n: number, seed: number) => {
  const r = lcg(seed);
  return Array.from({ length: n }, () => Math.round(2_000 + r() * 40_000));
};

beforeEach(() => resetIcmEstimatorCacheForTest());

describe('1 the key is what construction reads', () => {
  const base = field(300, 1);
  const local = [292, 293, 294, 295, 296, 297, 298, 299];
  const pay = ladder(45);
  const key = (s = base, p = pay, h = 294, m = local, cap?: number) =>
    monteCarloEstimatorKeyForTest(s, p, h, m, cap);

  it('every construction input moves the key, and the hero index moves the values', () => {
    const k = key();
    expect(key(base, pay, 295)).not.toBe(k);
    expect(key(base, pay.slice(0, 44))).not.toBe(k);
    expect(key(base, pay, 294, [...local, 10])).not.toBe(k);
    const remote = [...base];
    remote[17] += 1;
    expect(key(remote)).not.toBe(k);
    expect(key(base, pay, 294, local, 300)).not.toBe(k);
    expect(key([...base, 5_000])).not.toBe(k);
    // The seed is drawn from the hero index: two seats of one table never share a population.
    const a = buildMonteCarloEquityEstimatorUncachedForTest(base, pay, 294, local);
    const b = buildMonteCarloEquityEstimatorUncachedForTest(base, pay, 295, local);
    const v = [...base];
    v[295] = v[294];
    // Equal stacks in symmetric seats: the same true equity, different Monte Carlo values (different streams).
    expect(Object.is(a.estimate(v).equity, b.estimate(v).equity)).toBe(false);
  });

  it('a live-count or cap change that leaves the trial count unchanged reuses the population, value for value', () => {
    const k = key();
    const busted = [...base];
    busted[296] = 0; // 299 live: 802 trials against 800 at 300 live, so this one must build anew (below)
    const big = field(150, 2); // 1,200 trials at 150 and at 149 live
    const bl = [142, 143, 144, 145, 146, 147, 148, 149];
    const bp = ladder(23);
    const k150 = monteCarloEstimatorKeyForTest(big, bp, 144, bl);
    const b149 = [...big];
    b149[146] = 0;
    expect(monteCarloEstimatorKeyForTest(b149, bp, 144, bl)).toBe(k150);
    expect(monteCarloEstimatorKeyForTest(big, bp, 144, bl, 5_000)).toBe(k150);
    expect(monteCarloEstimatorKeyForTest(big, bp, 144, bl, 1_200)).toBe(k150);
    const shared = createIcmEquityEstimator(big, bp, 144, bl);
    expect(createIcmEquityEstimator(b149, bp, 144, bl)).toBe(shared);
    const fresh = buildMonteCarloEquityEstimatorUncachedForTest(b149, bp, 144, bl);
    for (const v of [b149, big])
      for (const prefix of [undefined, 96, 400])
        expect(shared.estimate(v, prefix)).toEqual(fresh.estimate(v, prefix));
    // A live change that moves the trial count still builds anew.
    expect(key(busted)).not.toBe(k);
  });
});

describe('2 the cache is sized by the seats it serves', () => {
  it('64 seats at one worker (8 tables x 8 Horses) stay warm between their decisions', () => {
    const pay = ladder(86);
    const tables = Array.from({ length: 8 }, (_, t) => field(576, 100 + t));
    const local = Array.from({ length: 8 }, (_, i) => 568 + i);
    const round = () => {
      for (let t = 0; t < 8; t++)
        for (const seat of local)
          createIcmEquityEstimator(tables[t], pay, seat, local, undefined, `t${t}s${seat}`);
    };
    round();
    const first = icmEstimatorCacheStats();
    expect(first.builds).toBe(64);
    round();
    const second = icmEstimatorCacheStats();
    expect(second.hits - first.hits).toBe(64);
    expect(second.builds).toBe(64);
    expect(second.bytes).toBeLessThanOrEqual(ICM_MC_ESTIMATOR_CACHE_MAX_BYTES);
    expect(icmEstimatorCacheCapacity()).toBeGreaterThanOrEqual(2 * 64);
  });

  it('the cap is at least two entries per seat served, up to its ceiling', () => {
    for (let seat = 0; seat < 400; seat++) {
      createIcmEquityEstimator(
        field(40, 7),
        ladder(6),
        30,
        [30, 31, 32, 33],
        undefined,
        `seat-${seat}`
      );
      const seats = seat + 1;
      expect(icmEstimatorCacheCapacity()).toBeGreaterThanOrEqual(
        Math.min(ICM_MC_ESTIMATOR_CACHE_MAX_ENTRIES, 2 * seats)
      );
    }
  });

  it('10,000 seats never take the cache past its entry or byte ceiling', () => {
    const pay = ladder(30);
    const local = [192, 193, 194, 195, 196, 197, 198, 199];
    let peak = 0;
    for (let i = 0; i < 10_000; i++) {
      const f = Array.from({ length: 200 }, (_, idx) => 5_000 + idx * 10 + i);
      createIcmEquityEstimator(f, pay, 192 + (i % 8), local, 128, `s${i}`);
      const st = icmEstimatorCacheStats();
      peak = Math.max(peak, st.bytes);
      expect(st.size).toBeLessThanOrEqual(ICM_MC_ESTIMATOR_CACHE_MAX_ENTRIES);
      expect(st.seats).toBeLessThanOrEqual(ICM_MC_ESTIMATOR_CACHE_MAX_ENTRIES);
    }
    expect(peak).toBeLessThanOrEqual(ICM_MC_ESTIMATOR_CACHE_MAX_BYTES);
  }, 120_000);
});

describe('3 the fast construction is the old construction', () => {
  type Case = { stacks: number[]; mutable: number; prizes: number; hero: number; trials: number };
  const cases: Case[] = [];
  const r = lcg(4242);
  for (let i = 0; i < 40; i++) {
    const n = 12 + Math.floor(r() * 600);
    const stacks = Array.from({ length: n }, () =>
      Math.round(1 + r() * 60_000 * (r() < 0.1 ? 50 : 1))
    );
    cases.push({
      stacks,
      mutable: Math.min(9, n - 2),
      prizes: 1 + Math.floor(r() * n * 0.4),
      hero: n - 3,
      trials: 96 + Math.floor(r() * 400),
    });
  }
  // adversarial: equal stacks (tied clocks), k = 1, k = remote - 1, k = remote, k = 0, one remote, huge and tiny stacks
  cases.push({ stacks: Array(300).fill(10_000), mutable: 9, prizes: 45, hero: 295, trials: 300 });
  cases.push({ stacks: field(500, 5), mutable: 9, prizes: 1, hero: 495, trials: 200 });
  cases.push({ stacks: field(60, 6), mutable: 9, prizes: 50, hero: 55, trials: 400 });
  cases.push({ stacks: field(60, 7), mutable: 9, prizes: 51, hero: 55, trials: 400 });
  cases.push({ stacks: field(60, 8), mutable: 9, prizes: 0, hero: 55, trials: 400 });
  cases.push({ stacks: [500, 900, 1_000, 2_000], mutable: 3, prizes: 3, hero: 2, trials: 500 });
  cases.push({
    stacks: [...field(200, 9).map((s, i) => (i % 2 ? s * 1e7 : s / 1e4))],
    mutable: 9,
    prizes: 30,
    hero: 195,
    trials: 300,
  });
  it.each(cases.map((c, i) => [i, c] as const))('case %i', (_, c) => {
    const n = c.stacks.length;
    const slots = new Int32Array(n);
    const drawStacks = new Float64Array(n);
    let fixed = 0;
    for (let i = 0; i < n; i++) {
      const m = i >= n - c.mutable ? i - (n - c.mutable) : -1;
      slots[i] = m;
      drawStacks[i] = c.stacks[i];
      if (m < 0) fixed++;
    }
    const cap = Math.min(fixed, c.prizes);
    const outA = [new Float64Array(c.trials * c.mutable), new Float64Array(c.trials * cap)];
    const outB = [new Float64Array(c.trials * c.mutable), new Float64Array(c.trials * cap)];
    fillClockPopulationReferenceForTest(
      c.hero,
      n,
      c.prizes,
      c.trials,
      slots,
      drawStacks,
      fixed,
      c.mutable,
      cap,
      outA[0],
      outA[1]
    );
    fillClockPopulationForTest(
      c.hero,
      n,
      c.prizes,
      c.trials,
      slots,
      drawStacks,
      fixed,
      c.mutable,
      cap,
      outB[0],
      outB[1]
    );
    for (const k of [0, 1]) {
      let same = outA[k].length === outB[k].length;
      for (let i = 0; same && i < outA[k].length; i++) same = Object.is(outA[k][i], outB[k][i]);
      expect(same).toBe(true);
    }
  });
});

describe('4 a live tournament decision counts its builds and hits', () => {
  it('the first decision builds, the same decision again hits, and both are counted', () => {
    const node = gunzipSync(readFileSync(join(__dirname, 'HorseHoldemTailCost.states.ndjson.gz')))
      .toString('utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map(
        (l) => JSON.parse(l) as { k: string; tag: string; player: SeatPlayer; gs: HorseGameStateV2 }
      )
      .find((n) => n.tag === 'tournament_preflop' && n.gs.players.length === 9)!;
    expect(node).toBeDefined();
    const decideOnce = () => {
      const gs = structuredClone(node.gs);
      const totals = gs.players.map((p) => p.stack + p.totalInvested);
      const remote = field(120, 77);
      const pay = ladder(20);
      gs.pots ??= [
        {
          amount: gs.pot,
          eligiblePlayers: gs.players.filter((p) => !p.is_folded).map((p) => p.user_id),
        },
      ] as never;
      gs.tournament = {
        ...(gs.tournament as object),
        schemaVersion: 1,
        contextStatus: 'complete',
        contextIssues: [],
        sourceAgeMs: 0,
        tournamentId: 'law',
        playersLeft: remote.length + totals.length,
        entrants: remote.length + totals.length,
        spotsPaid: pay.length,
        payoutPct: pay,
        stacks: [...remote, ...totals].sort((a, b) => b - a),
        stackByUser: Object.fromEntries(gs.players.map((p, i) => [p.user_id, totals[i]])),
        prizePoolCents: 1_000_000,
        bountyPoolCents: 0,
        satellite: false,
        satelliteSeats: 0,
        isPko: false,
        isBounty: false,
        isMysteryBounty: false,
        mysteryBountyStage: 'none',
        mysteryMeanCents: 0,
        meanBountyCents: 0,
        bountyByUser: {},
        bountyFactor: 0,
        reentryOpen: false,
        rebuyOpen: false,
        addOnPeriodOpen: false,
        reloadsUsed: 0,
        addOnTaken: false,
        rebuyAffordable: false,
        addOnAffordable: false,
        maxReentries: 0,
        maxRebuys: 0,
      } as never;
      HorseMind.reset();
      seedFastRandom(1);
      HorseLogic.decide(structuredClone(node.player), gs, 'balanced', {}, {
        mind: false,
        telemetry: true,
      } as never);
    };
    enableBrainTelemetry();
    try {
      drainFires();
      decideOnce();
      const first = new Map(drainFires().map((r) => [r.feature, r.fires]));
      expect(first.get('phase7_tournament_utility') ?? 0).toBeGreaterThan(0);
      expect(first.get('icm_mc_estimator_build_seen') ?? 0).toBeGreaterThan(0);
      decideOnce();
      const second = new Map(drainFires().map((r) => [r.feature, r.fires]));
      expect(second.get('icm_mc_estimator_hit_seen') ?? 0).toBeGreaterThan(0);
      expect(second.get('icm_mc_estimator_build_seen') ?? 0).toBe(0);
    } finally {
      drainFires();
      disarmBrainTelemetryForTest();
    }
  }, 60_000);
});
