/**
 * LAW: horseCoreEvIsDeterministic (default OFF, owner Mandate #1 2026-12-06) removes all core EV
 * indifference coin flips, wall-clock mood drift, size/strength jitter, V87 NLH hash rolls,
 * followsSolver hash deviation, and Omaha stream-position FNV hash rolls across every game.
 *
 * Verified across 50 random seeds and all 24 wall-clock hours on every covered path:
 *  1. HorseEvEngine.evaluateSpot (V38-mix): strict argmax EV, canonical tie-break
 *     check > call > bet > raise > fold (smaller wager on equal kind within 1e-9), zero spot.rand();
 *  2. HorseEvEngine.riverCallVerdict (V38-river-call-band): deterministic evCall >= 0, zero rand();
 *  3. HorsePersona.resolveIndifferenceTieBreak: jitter = 0 across 50 handKeys and streets;
 *  4. HorsePersona.followsSolver: deterministic true across 50 hand numbers;
 *  5. HorseLogic.decide across 24 wall-clock hours (moodOf neutral 0.5, zero Date.now() drift);
 *  6. HorseLogic.decide preflop V7-strength-jitter and V38-pf-call-band across 50 seeds;
 *  7. HorseLogic.decide postflop V9-snap pot size jitter across 50 seeds;
 *  8. HorseLogic.decide V87 NLH unit87 / v87SpotUnit sites across 50 seeds and distinct horse ids;
 *  9. HorseLogic.decide omahaValueSizeIsUnreadable / omahaSlowplayUnit across 50 stream states;
 * 10. Per-hand receipts (fast look and second look, telemetry neutrality) and flag-off byte-identity.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
  withSecondLookFireCapture,
} from './BrainTelemetry.js';
import { evaluateSpot, riverCallVerdict } from './HorseEvEngine.js';
import { fastRandom, saveFastRandom, seedFastRandom } from './HorseEval.js';
import { handOptionReceiptsOf } from './HorseHandOptionReceipts.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { nashV2CallProbability } from './HorseNashPushFoldV2.js';
import { followsSolver, resolveIndifferenceTieBreak } from './HorsePersona.js';
import { harnessStreamSeed } from './harnessStreamSeed.js';

// MECHANISM TEST (2026-12-08): this file pins how the option decides WHEN IT ACTS. Since the per-mode re-grade of
// 2026-12-08 the production table (HorseOptionModeEvidence.ts) refuses the option in the modes whose evidence is not
// met, so here every mode is read as MET. That the production table is obeyed is pinned by
// anOptionActsOnlyInAModeItsEvidenceIsMetFor.law.test.ts and aPremiumFourBetOneSizeStaysInItsGradedScope.law.test.ts.
vi.mock('./HorseOptionModeEvidence.js', async (original) => ({
  ...(await original<typeof import('./HorseOptionModeEvidence.js')>()),
  horseOptionActsInMode: () => true,
}));

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (text: string): Card[] => {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2) {
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]] });
  }
  return out;
};

const UNIT_MODS = {
  tightness: 1,
  aggression: 1,
  bluffFreq: 1,
  sizingMultiplier: 1,
};

afterEach(() => {
  drainFires();
  disarmBrainTelemetryForTest();
  HorseMind.reset();
});

function makePlayer(overrides: Partial<SeatPlayer> & { cards: Card[] }): SeatPlayer {
  return {
    seat: 1,
    user_id: 'horse-det-hero',
    username: 'Hero',
    stack: 200,
    bet: 0,
    totalInvested: 0,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    ...overrides,
  } as SeatPlayer;
}

const act = (
  stage: 'preflop' | 'flop' | 'turn' | 'river',
  seat: number,
  userId: string,
  action: 'check' | 'call' | 'bet' | 'raise' | 'fold',
  amount: number,
  timestamp = 1000
) => ({ stage, seat, userId, action, amount, timestamp });

function makeState(overrides: Partial<HorseGameStateV2>): HorseGameStateV2 {
  const hero = makePlayer({ cards: cards('AsKs') });
  const villain = makePlayer({ seat: 2, user_id: 'villain-1', username: 'Villain', cards: [] });
  return {
    stage: 'flop',
    pot: 20,
    currentBet: 0,
    minRaise: 2,
    bigBlind: 2,
    smallBlind: 1,
    toCall: 0,
    minRaiseTo: 2,
    maxRaiseTo: 200,
    dealerSeat: 1,
    communityCards: cards('Kd7c2s'),
    players: [hero, villain],
    actionHistory: [
      act('preflop', 1, hero.user_id, 'raise', 6, 1000),
      act('preflop', 2, villain.user_id, 'call', 6, 2000),
    ],
    gameVariant: 'nlh',
    bettingStructure: 'no_limit',
    stateSchemaVersion: 1,
    legalActions: ['check', 'bet'],
    publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
    ...overrides,
  } as HorseGameStateV2;
}

describe('LAW: horseCoreEvIsDeterministic eliminates stochastic EV mixing, hash jitter, and clock drift', () => {
  it('evaluateSpot (V38-mix): picks strict argmax EV across 50 seeds with 0 spot.rand() calls and canonical tie-break', () => {
    // Construct a spot where check and small bet sit inside MIX_WINDOW_POT (0.08 * pot)
    // so OFF mixes across seeds while ON always picks argmax EV with 0 rand() draws.
    const baseSpot = {
      equity: 0.42,
      pot: 100,
      toCall: 0,
      stack: 200,
      effectiveStack: 200,
      street: 'flop' as const,
      inPosition: true,
      opponents: 1,
      models: [{ foldMul: 1, canRespond: true }],
      realization: 0.9,
      minBet: 2,
      maxBet: 200,
      sizes: [0.33, 0.5, 0.75, 1.0],
      initiative: false,
    };

    const offPicks = new Set<string>();
    const onPicks = new Set<string>();
    let onRandCalls = 0;
    let sawMixResolved = false;

    for (let seed = 0; seed < 50; seed++) {
      seedFastRandom(harnessStreamSeed('v38-mix-law', seed));
      const vOff = evaluateSpot({ ...baseSpot, rand: fastRandom });
      offPicks.add(`${vOff.pick.kind}:${'amount' in vOff.pick ? vOff.pick.amount : 0}`);

      seedFastRandom(harnessStreamSeed('v38-mix-law', seed));
      const vOn = evaluateSpot({
        ...baseSpot,
        deterministicEv: true,
        rand: () => {
          onRandCalls++;
          return fastRandom();
        },
      });
      onPicks.add(`${vOn.pick.kind}:${'amount' in vOn.pick ? vOn.pick.amount : 0}`);
      expect(vOn.pick).toEqual(vOn.best);
      if (vOn.deterministicMixResolved) sawMixResolved = true;
    }

    expect(offPicks.size).toBeGreaterThan(1);
    expect(onPicks.size).toBe(1);
    expect(onRandCalls).toBe(0);
    expect(sawMixResolved).toBe(true);

    // Canonical exact-tie break: when check EV == bet EV (equity=0, opponents cannot respond -> fold=0, check=0, bet=0?
    // Test call == fold exact 0 EV tie: pot=100, toCall=50, award=150, equity=1/3 -> evCall=0, evFold=0 -> call > fold).
    const tieFacing = evaluateSpot({
      equity: 1 / 3,
      pot: 100,
      toCall: 50,
      stack: 200,
      effectiveStack: 200,
      street: 'river',
      inPosition: true,
      opponents: 1,
      realization: 1,
      minBet: 50,
      maxBet: 0,
      sizes: [],
      deterministicEv: true,
      rand: () => {
        throw new Error('spot.rand must not be called');
      },
    });
    expect(tieFacing.pick.kind).toBe('call');
  });

  it('riverCallVerdict (V38-river-call-band): deterministic evCall >= 0 across 50 seeds with 0 args.rand() calls', () => {
    // pot=100, toCall=100 => required = 0.50; equity=0.505 is inside +/-0.015 band with evCall > 0.
    // equity=0.495 is inside +/-0.015 band with evCall < 0; equity=0.500 has exact evCall == 0 (call).
    const offPlus = new Set<boolean>();
    const onPlus = new Set<boolean>();
    const onMinus = new Set<boolean>();
    let onRandCalls = 0;

    for (let seed = 0; seed < 50; seed++) {
      seedFastRandom(harnessStreamSeed('v38-river-band', seed));
      offPlus.add(
        riverCallVerdict({ equity: 0.504, pot: 100, toCall: 100, stack: 200, rand: fastRandom })
          .call
      );

      const p = riverCallVerdict({
        equity: 0.504,
        pot: 100,
        toCall: 100,
        stack: 200,
        deterministicEv: true,
        rand: () => {
          onRandCalls++;
          return 0.99;
        },
      });
      expect(p.deterministicBandResolved).toBe(true);
      onPlus.add(p.call);

      const m = riverCallVerdict({
        equity: 0.496,
        pot: 100,
        toCall: 100,
        stack: 200,
        deterministicEv: true,
        rand: () => {
          onRandCalls++;
          return 0.01;
        },
      });
      expect(m.deterministicBandResolved).toBe(true);
      onMinus.add(m.call);
    }

    expect(offPlus.size).toBe(2); // mixes across seeds when OFF
    expect([...onPlus]).toEqual([true]);
    expect([...onMinus]).toEqual([false]);
    expect(
      riverCallVerdict({
        equity: 0.5,
        pot: 100,
        toCall: 100,
        stack: 200,
        deterministicEv: true,
        rand: () => {
          onRandCalls++;
          return 0.99;
        },
      }).call
    ).toBe(true);
    expect(onRandCalls).toBe(0);
  });

  it('resolveIndifferenceTieBreak: jitter = 0 across 50 handKeys and streets when deterministicEv is true', () => {
    const offResults = new Set<boolean>();
    const onResultsPos = new Set<boolean>();
    const onResultsNeg = new Set<boolean>();

    for (let hand = 1; hand <= 50; hand++) {
      for (const street of ['flop', 'turn', 'river']) {
        offResults.add(resolveIndifferenceTieBreak(-0.005, 0.004, { handKey: hand, street }));
        onResultsPos.add(
          resolveIndifferenceTieBreak(-0.005, 0.005, {
            handKey: hand,
            street,
            deterministicEv: true,
          })
        );
        onResultsNeg.add(
          resolveIndifferenceTieBreak(-0.005, 0.004, {
            handKey: hand,
            street,
            deterministicEv: true,
          })
        );
      }
    }
    expect(offResults.size).toBe(2); // +/-0.02 BB hash jitter flips borderline tie-breaks when OFF
    expect([...onResultsPos]).toEqual([true]);
    expect([...onResultsNeg]).toEqual([false]);
  });

  it('followsSolver: returns deterministic true across 50 hand numbers when deterministicEv is true', () => {
    const offResults = new Set<boolean>();
    const onResults = new Set<boolean>();
    for (let hand = 1; hand <= 50; hand++) {
      offResults.add(followsSolver('horse-adh-1', hand, 'openjam:10', 0.65));
      onResults.add(followsSolver('horse-adh-1', hand, 'openjam:10', 0.65, true));
    }
    expect(offResults.size).toBe(2);
    expect([...onResults]).toEqual([true]);
  });

  it('HorseLogic.decide: 100% invariant across all 24 wall-clock hours (moodOf neutral 0.5) and 50 seeds on NLH V87, V9-snap, and preflop jitter', () => {
    // (a) 24 wall-clock hours stability on a real NLH decision (moodOf neutralized to 0.5)
    const heroNlh = makePlayer({
      seat: 1,
      user_id: 'horse-mood-clock-check',
      cards: cards('AsQh'),
      stack: 120,
    });
    const villainNlh = makePlayer({ seat: 2, user_id: 'human-v1', cards: [], stack: 120 });
    const gsNlh = makeState({
      stage: 'flop',
      pot: 30,
      currentBet: 0,
      toCall: 0,
      minRaise: 2,
      minRaiseTo: 2,
      maxRaiseTo: 120,
      dealerSeat: 1,
      communityCards: cards('Qd8c3s'),
      players: [heroNlh, villainNlh],
      legalActions: ['check', 'bet'],
      actionHistory: [
        act('preflop', 1, heroNlh.user_id, 'raise', 6, 1000),
        act('preflop', 2, villainNlh.user_id, 'call', 6, 2000),
        act('flop', 2, villainNlh.user_id, 'check', 0, 3000),
      ],
    });

    const hourAnswers = new Set<string>();
    for (let hour = 0; hour < 24; hour++) {
      seedFastRandom(harnessStreamSeed('mood-24h-fixed', 0));
      const d = HorseLogic.decide(
        structuredClone(heroNlh),
        structuredClone(gsNlh),
        'tag',
        UNIT_MODS,
        {
          mind: false,
          telemetry: false,
          v9Mood: true,
          horseCoreEvIsDeterministic: true,
          decisionTimeMs: Date.UTC(2026, 11, 6, hour, 30, 0),
        }
      );
      hourAnswers.add(`${d.action}:${d.amount ?? 0}`);
    }
    expect(hourAnswers.size).toBe(1);

    // (b) V87 NLH low-SPR commit size (unit87('lowspr')) + V9-snap stability across 50 seeds and distinct horse ids
    const heroLowSpr = makePlayer({
      seat: 1,
      user_id: 'horse-v87-lowspr-a',
      cards: cards('AhKh'),
      stack: 80,
    });
    const gsLowSpr = makeState({
      stage: 'flop',
      pot: 40, // SPR = 2.0 (in (1.3, 3.5] => v87LowSprCommit betSize with 0.55 + unit87('lowspr') * 0.2)
      currentBet: 0,
      toCall: 0,
      minRaise: 2,
      minRaiseTo: 2,
      maxRaiseTo: 80,
      dealerSeat: 1,
      communityCards: cards('Kc7d2s'),
      players: [heroLowSpr, makePlayer({ seat: 2, user_id: 'human-v2', cards: [], stack: 80 })],
      legalActions: ['check', 'bet'],
      actionHistory: [
        act('preflop', 1, heroLowSpr.user_id, 'raise', 20, 1000),
        act('preflop', 2, 'human-v2', 'call', 20, 2000),
        act('flop', 2, 'human-v2', 'check', 0, 3000),
      ],
    });

    const offLowSprSizes = new Set<number>();
    const onLowSprSizes = new Set<number>();
    for (let i = 0; i < 50; i++) {
      const uid = `horse-v87-id-${i}`;
      const pOff = { ...structuredClone(heroLowSpr), user_id: uid };
      const gOff = structuredClone(gsLowSpr);
      gOff.players[0] = pOff;
      gOff.actionHistory![0] = { ...gOff.actionHistory![0], userId: uid };
      seedFastRandom(harnessStreamSeed('v87-lowspr', i));
      const dOff = HorseLogic.decide(pOff, gOff, 'tag', UNIT_MODS, {
        mind: false,
        telemetry: false,
        decisionTimeMs: Date.UTC(2026, 11, 6, i % 24, 0, 0),
      });
      if (dOff.amount !== undefined) offLowSprSizes.add(dOff.amount);

      const pOn = { ...structuredClone(heroLowSpr), user_id: uid };
      const gOn = structuredClone(gsLowSpr);
      gOn.players[0] = pOn;
      gOn.actionHistory![0] = { ...gOn.actionHistory![0], userId: uid };
      seedFastRandom(harnessStreamSeed('v87-lowspr', i));
      const dOn = HorseLogic.decide(pOn, gOn, 'tag', UNIT_MODS, {
        mind: false,
        telemetry: false,
        horseCoreEvIsDeterministic: true,
        decisionTimeMs: Date.UTC(2026, 11, 6, i % 24, 0, 0),
      });
      expect(dOn.action).toBe('bet');
      onLowSprSizes.add(dOn.amount ?? 0);
    }
    expect(offLowSprSizes.size).toBeGreaterThan(1);
    expect(onLowSprSizes.size).toBe(1);

    // (c) Preflop V7-strength-jitter stability across 50 seeds and 24 hours on a borderline NLH open
    const heroPf = makePlayer({
      seat: 3,
      user_id: 'horse-pf-jitter',
      cards: cards('Jh8h'),
      stack: 200,
    });
    const gsPf = makeState({
      stage: 'preflop',
      pot: 3,
      currentBet: 2,
      toCall: 2,
      minRaise: 2,
      minRaiseTo: 4,
      maxRaiseTo: 200,
      dealerSeat: 5,
      communityCards: [],
      players: [
        makePlayer({ seat: 1, user_id: 'sb', cards: [], stack: 199, bet: 1 }),
        makePlayer({ seat: 2, user_id: 'bb', cards: [], stack: 198, bet: 2 }),
        heroPf,
        makePlayer({ seat: 4, user_id: 'co', cards: [], stack: 200 }),
        makePlayer({ seat: 5, user_id: 'btn', cards: [], stack: 200 }),
      ],
      actionHistory: [],
      legalActions: ['fold', 'call', 'raise'],
    });
    const onPfDecisions = new Set<string>();
    for (let i = 0; i < 50; i++) {
      seedFastRandom(harnessStreamSeed('pf-jitter-det', i));
      const dOn = HorseLogic.decide(
        structuredClone(heroPf),
        structuredClone(gsPf),
        'tag',
        UNIT_MODS,
        {
          mind: false,
          telemetry: false,
          horseCoreEvIsDeterministic: true,
          decisionTimeMs: Date.UTC(2026, 11, 6, i % 24, 0, 0),
        }
      );
      onPfDecisions.add(`${dOn.action}:${dOn.amount ?? 0}`);
    }
    expect(onPfDecisions.size).toBe(1);
  });

  it('omahaValueSizeIsUnreadable (omahaSlowplayUnit FNV draws): 50/50 deterministic size with zero stream-position variation and per-hand receipt', () => {
    // PLO4 river exact nut flush (AsKsQhJc on Ts7s3s4d2c), nothing to call, deep stack so full pot is not all-in.
    const heroPlo = makePlayer({
      seat: 1,
      user_id: 'horse-plo-nuts',
      cards: cards('AsKsQhJc'),
      stack: 400,
      bet: 0,
    });
    const villainPlo = makePlayer({
      seat: 2,
      user_id: 'human-plo-v',
      cards: [],
      stack: 400,
      bet: 0,
    });
    const gsPlo = makeState({
      gameVariant: 'plo4',
      bettingStructure: 'pot_limit',
      stage: 'river',
      pot: 60,
      currentBet: 0,
      toCall: 0,
      minRaise: 2,
      minRaiseTo: 2,
      maxRaiseTo: 60,
      dealerSeat: 1,
      communityCards: cards('Ts7s3s4d2c'),
      players: [heroPlo, villainPlo],
      legalActions: ['check', 'bet'],
      actionHistory: [
        act('preflop', 1, heroPlo.user_id, 'raise', 6, 1000),
        act('preflop', 2, villainPlo.user_id, 'call', 6, 2000),
        act('flop', 2, villainPlo.user_id, 'check', 0, 3000),
        act('flop', 1, heroPlo.user_id, 'bet', 12, 4000),
        act('flop', 2, villainPlo.user_id, 'call', 12, 5000),
        act('turn', 2, villainPlo.user_id, 'check', 0, 6000),
        act('turn', 1, heroPlo.user_id, 'bet', 12, 7000),
        act('turn', 2, villainPlo.user_id, 'call', 12, 8000),
        act('river', 2, villainPlo.user_id, 'check', 0, 9000),
      ],
    });

    const baseOpts = {
      mind: false,
      telemetry: false,
      omahaNutClassValueSize: true,
      omahaValueSizeIsUnreadable: true,
      decisionTimeMs: Date.UTC(2026, 11, 6, 12, 0, 0),
    };

    const offSizes = new Set<number>();
    const onSizes = new Set<number>();
    for (let seed = 0; seed < 50; seed++) {
      seedFastRandom(harnessStreamSeed('plo-nuts-size', seed));
      const dOff = HorseLogic.decide(
        structuredClone(heroPlo),
        structuredClone(gsPlo),
        'grinder',
        UNIT_MODS,
        baseOpts
      );
      if (dOff.amount !== undefined) offSizes.add(dOff.amount);

      seedFastRandom(harnessStreamSeed('plo-nuts-size', seed));
      const dOn = HorseLogic.decide(
        structuredClone(heroPlo),
        structuredClone(gsPlo),
        'grinder',
        UNIT_MODS,
        { ...baseOpts, horseCoreEvIsDeterministic: true }
      );
      expect(dOn.action).toBe('bet');
      onSizes.add(dOn.amount ?? 0);
    }
    expect(offSizes.size).toBeGreaterThan(1); // FNV hash over saveFastRandom() varies across stream states when OFF
    expect(onSizes.size).toBe(1); // 100% identical deterministic size when ON across all 50 seeds
    const singleDetSize = [...onSizes][0]!;
    expect(singleDetSize).toBeGreaterThanOrEqual(45);
    expect(singleDetSize).toBeLessThanOrEqual(60);

    // M-C5 regression guard: across distinct river nut spots, horseCoreEvIsDeterministic preserves the
    // calibrated full-pot vs 0.75..1.0 band mix (does NOT collapse every river nut hand to a 0.875x tell).
    const distinctSpotSizes = new Set<number>();
    const pots = [40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150];
    for (const potAmt of pots) {
      const gVar = structuredClone(gsPlo);
      gVar.pot = potAmt;
      gVar.maxRaiseTo = potAmt;
      const dVar = HorseLogic.decide(structuredClone(heroPlo), gVar, 'grinder', UNIT_MODS, {
        ...baseOpts,
        horseCoreEvIsDeterministic: true,
      });
      if (dVar.amount !== undefined)
        distinctSpotSizes.add(Math.round((dVar.amount / potAmt) * 1000));
    }
    expect(distinctSpotSizes.has(1000)).toBe(true); // full-pot kept on some nodes
    expect([...distinctSpotSizes].some((r) => r >= 750 && r < 1000)).toBe(true); // band sizes on others

    // Per-hand receipt & telemetry neutrality in BOTH fast look and second look
    enableBrainTelemetry();
    seedFastRandom(harnessStreamSeed('plo-nuts-receipt', 0));
    const silent = HorseLogic.decide(
      structuredClone(heroPlo),
      structuredClone(gsPlo),
      'grinder',
      UNIT_MODS,
      { ...baseOpts, horseCoreEvIsDeterministic: true, telemetry: false }
    );
    seedFastRandom(harnessStreamSeed('plo-nuts-receipt', 0));
    const fast = withDecisionFireScope(() =>
      HorseLogic.decide(structuredClone(heroPlo), structuredClone(gsPlo), 'grinder', UNIT_MODS, {
        ...baseOpts,
        horseCoreEvIsDeterministic: true,
        telemetry: true,
      })
    );
    expect(fast.value.action).toBe(silent.action);
    expect(fast.value.amount).toBe(silent.amount);
    const fastReceipts = handOptionReceiptsOf(fast.ruleReceipts) ?? [];
    expect(fastReceipts.some((r) => r.option === 'horseCoreEvIsDeterministic')).toBe(true);

    seedFastRandom(harnessStreamSeed('plo-nuts-receipt', 0));
    const deep = withSecondLookFireCapture(() =>
      HorseLogic.decide(structuredClone(heroPlo), structuredClone(gsPlo), 'grinder', UNIT_MODS, {
        ...baseOpts,
        horseCoreEvIsDeterministic: true,
        telemetry: true,
        deepEquity: 2,
      })
    );
    const deepReceipts = handOptionReceiptsOf(deep.ruleReceipts) ?? [];
    expect(deepReceipts.some((r) => r.option === 'horseCoreEvIsDeterministic')).toBe(true);

    // OFF emits zero receipts for horseCoreEvIsDeterministic
    seedFastRandom(harnessStreamSeed('plo-nuts-receipt', 0));
    const offScope = withDecisionFireScope(() =>
      HorseLogic.decide(structuredClone(heroPlo), structuredClone(gsPlo), 'grinder', UNIT_MODS, {
        ...baseOpts,
        horseCoreEvIsDeterministic: false,
        telemetry: true,
      })
    );
    expect(
      (handOptionReceiptsOf(offScope.ruleReceipts) ?? []).filter(
        (r) => r.option === 'horseCoreEvIsDeterministic'
      )
    ).toEqual([]);
  });

  it('flag-off byte-identity: false and undefined match byte-for-byte including RNG stream position', () => {
    const hero = makePlayer({ cards: cards('AdJd'), stack: 150 });
    const gs = makeState({
      pot: 24,
      communityCards: cards('Js9h4d'),
      players: [hero, makePlayer({ seat: 2, user_id: 'v-off', cards: [], stack: 150 })],
    });
    for (let seed = 0; seed < 20; seed++) {
      seedFastRandom(harnessStreamSeed('flag-off-id', seed));
      const a = HorseLogic.decide(structuredClone(hero), structuredClone(gs), 'tag', UNIT_MODS, {
        mind: false,
        telemetry: false,
        decisionTimeMs: Date.UTC(2026, 11, 6, 12, 0, 0),
      });
      const rngA = saveFastRandom();

      seedFastRandom(harnessStreamSeed('flag-off-id', seed));
      const b = HorseLogic.decide(structuredClone(hero), structuredClone(gs), 'tag', UNIT_MODS, {
        mind: false,
        telemetry: false,
        horseCoreEvIsDeterministic: false,
        decisionTimeMs: Date.UTC(2026, 11, 6, 12, 0, 0),
      });
      const rngB = saveFastRandom();

      const stripTimings = (d: unknown) =>
        JSON.stringify(d, (k, v) => (/[a-z]Ms$/.test(k) ? undefined : v));
      expect(stripTimings(b)).toBe(stripTimings(a));
      expect(rngB).toBe(rngA);
    }
  });

  it('NASH-call (decidePreflopV7Glue): deterministic nashCall >= 0.5 with zero fastRandom() draw when ON', () => {
    // Pick a mixed-frequency Nash BB call depth against a BTN open-jam in a 3-handed MTT with ante
    // where nashV2CallProbability is strictly inside (0.2, 0.8), so OFF flips across seeds while ON is fixed.
    let mixedDepthBB = 0;
    let mixedProb = 0;
    for (let d = 4; d <= 16; d += 0.25) {
      const p = nashV2CallProbability({
        hand: 'K9o',
        jammerBehind: 2,
        callerKind: 'bb',
        depthBB: d,
        anteBB: 0.375,
        bubble: 1,
      });
      if (p !== null && p > 0.25 && p < 0.75) {
        mixedDepthBB = d;
        mixedProb = p;
        break;
      }
    }
    expect(mixedDepthBB).toBeGreaterThan(0);

    const bb = 2;
    const effStack = Math.round(mixedDepthBB * bb * 100) / 100;
    const btn = makePlayer({
      seat: 1,
      user_id: 'mtt-btn-jammer',
      cards: [],
      stack: 0,
      bet: effStack,
      totalInvested: effStack,
      is_all_in: true,
    });
    const sb = makePlayer({
      seat: 2,
      user_id: 'mtt-sb-fold',
      cards: [],
      stack: effStack,
      bet: 1,
      totalInvested: 1,
      is_folded: true,
    });
    const hero = makePlayer({
      seat: 3,
      user_id: 'mtt-bb-hero',
      cards: cards('Kh9d'),
      stack: effStack - bb,
      bet: bb,
      totalInvested: bb,
    });
    const gs = makeState({
      stage: 'preflop',
      gameMode: 'tournament',
      pot: effStack + 3 + 0.75,
      currentBet: effStack,
      toCall: effStack - bb,
      ante: 0.25,
      bigBlind: bb,
      smallBlind: 1,
      minRaise: effStack,
      minRaiseTo: effStack * 2,
      maxRaiseTo: effStack,
      dealerSeat: 1,
      communityCards: [],
      players: [btn, sb, hero],
      legalActions: ['fold', 'call'],
      actionHistory: [
        act('preflop', 1, btn.user_id, 'raise', effStack, 1000),
        act('preflop', 2, sb.user_id, 'fold', 0, 2000),
      ],
    });
    // Mark BTN's shove as a full-raise all-in action in history so Nash call path fires.
    gs.actionHistory![0] = {
      stage: 'preflop',
      seat: 1,
      userId: btn.user_id,
      action: 'all_in',
      amount: effStack,
      isFullRaise: true,
      timestamp: 1000,
    };

    enableBrainTelemetry();
    const offActions = new Set<string>();
    const onActions = new Set<string>();
    let nashFires = 0;
    let sawZeroDrawSaving = false;
    for (let seed = 0; seed < 50; seed++) {
      seedFastRandom(harnessStreamSeed('nash-call-det', seed));
      const dOff = HorseLogic.decide(structuredClone(hero), structuredClone(gs), 'tag', UNIT_MODS, {
        mind: false,
        telemetry: false,
        decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
      });
      const rngOff = saveFastRandom();
      offActions.add(dOff.action);

      seedFastRandom(harnessStreamSeed('nash-call-det', seed));
      const dOnScope = withDecisionFireScope(() =>
        HorseLogic.decide(structuredClone(hero), structuredClone(gs), 'tag', UNIT_MODS, {
          mind: false,
          telemetry: true,
          horseCoreEvIsDeterministic: true,
          decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
        })
      );
      const rngOn = saveFastRandom();
      onActions.add(dOnScope.value.action);
      if (dOnScope.fired.has('nash_call_vs_jam')) nashFires++;
      // When OFF and ON pick the exact same action, computeThinkTime draws identically, so differing
      // RNG stream position proves NASH-call consumed 0 fastRandom() calls when ON (vs 1 when OFF).
      if (dOff.action === dOnScope.value.action && rngOff !== rngOn) sawZeroDrawSaving = true;
    }
    expect(nashFires).toBe(50);
    expect(offActions.size).toBe(2); // mixes call and fold across seeds when OFF
    expect([...onActions]).toEqual([mixedProb >= 0.5 ? 'call' : 'fold']);
    expect(sawZeroDrawSaving).toBe(true);
  });

  it('postflop action rolls and sizing jitter (NLH-overbet, VALUE/V7/CBET/V8-raise/CALLDOWN/V53/R8): 100% seed-invariant when ON', () => {
    // (a) NLH-overbet-value + NLH-overbet-size + MONSTER-size2:
    // Heads-up NLH river with nut full house (cat >= 7, !dominated21, equity >= 0.92).
    // OFF rolls fastRandom() < 0.35 (mixing 1.3-1.6x pot overbets with monsterFrac);
    // ON deterministically overbets at exact 1.45x pot midpoint across all 50 seeds.
    const heroNuts = makePlayer({
      seat: 1,
      user_id: 'nlh-river-nuts',
      cards: cards('AsAh'),
      stack: 400,
    });
    const villNuts = makePlayer({
      seat: 2,
      user_id: 'nlh-river-v',
      cards: [],
      stack: 400,
    });
    const gsOverbet = makeState({
      stage: 'river',
      pot: 100,
      currentBet: 0,
      toCall: 0,
      minRaise: 2,
      minRaiseTo: 2,
      maxRaiseTo: 400,
      dealerSeat: 1,
      communityCards: cards('AdKhKd7c2s'),
      players: [heroNuts, villNuts],
      legalActions: ['check', 'bet'],
      actionHistory: [
        act('preflop', 1, heroNuts.user_id, 'raise', 10, 1000),
        act('preflop', 2, villNuts.user_id, 'call', 10, 2000),
        act('flop', 2, villNuts.user_id, 'check', 0, 3000),
        act('flop', 1, heroNuts.user_id, 'bet', 20, 4000),
        act('flop', 2, villNuts.user_id, 'call', 20, 5000),
        act('turn', 2, villNuts.user_id, 'check', 0, 6000),
        act('turn', 1, heroNuts.user_id, 'bet', 20, 7000),
        act('turn', 2, villNuts.user_id, 'call', 20, 8000),
        act('river', 2, villNuts.user_id, 'check', 0, 9000),
      ],
    });
    const overbetOff = new Set<string>();
    const overbetOn = new Set<string>();
    for (let seed = 0; seed < 50; seed++) {
      seedFastRandom(harnessStreamSeed('nlh-overbet-det', seed));
      const dOff = HorseLogic.decide(
        structuredClone(heroNuts),
        structuredClone(gsOverbet),
        'tag',
        UNIT_MODS,
        {
          mind: false,
          telemetry: false,
          horseEstimatesAreSeededPerNode: true,
          decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
        }
      );
      overbetOff.add(`${dOff.action}:${dOff.amount ?? 0}`);

      seedFastRandom(harnessStreamSeed('nlh-overbet-det', seed));
      const dOn = HorseLogic.decide(
        structuredClone(heroNuts),
        structuredClone(gsOverbet),
        'tag',
        UNIT_MODS,
        {
          mind: false,
          telemetry: false,
          horseEstimatesAreSeededPerNode: true,
          horseCoreEvIsDeterministic: true,
          decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
        }
      );
      expect(dOn.action).toBe('bet');
      expect(dOn.amount).toBeGreaterThanOrEqual(135); // deterministic 1.45x pot overbet (145)
      overbetOn.add(`${dOn.action}:${dOn.amount ?? 0}`);
    }
    expect(overbetOff.size).toBeGreaterThan(1);
    expect(overbetOn.size).toBe(1);

    // (b) VALUE-size + V8-raise-size + CALLDOWN-mix + PLO R8pump-raise / R8pump-size:
    // Verify 100% seed invariance across 50 seeds with horseCoreEvIsDeterministic + horseEstimatesAreSeededPerNode.
    const heroValue = makePlayer({
      seat: 1,
      user_id: 'nlh-value-det',
      cards: cards('KhQd'),
      stack: 300,
    });
    const gsValue = makeState({
      stage: 'turn',
      pot: 40,
      currentBet: 0,
      toCall: 0,
      minRaise: 2,
      minRaiseTo: 2,
      maxRaiseTo: 300,
      dealerSeat: 1,
      communityCards: cards('Ks8c3d2h'),
      players: [heroValue, makePlayer({ seat: 2, user_id: 'v-val', cards: [], stack: 300 })],
      legalActions: ['check', 'bet'],
      actionHistory: [
        act('preflop', 1, heroValue.user_id, 'raise', 6, 1000),
        act('preflop', 2, 'v-val', 'call', 6, 2000),
        act('flop', 2, 'v-val', 'check', 0, 3000),
        act('flop', 1, heroValue.user_id, 'bet', 14, 4000),
        act('flop', 2, 'v-val', 'call', 14, 5000),
        act('turn', 2, 'v-val', 'check', 0, 6000),
      ],
    });
    const valOff = new Set<string>();
    const valOn = new Set<string>();
    for (let seed = 0; seed < 50; seed++) {
      seedFastRandom(harnessStreamSeed('value-size-det', seed));
      const dOff = HorseLogic.decide(
        structuredClone(heroValue),
        structuredClone(gsValue),
        'tag',
        UNIT_MODS,
        {
          mind: false,
          telemetry: false,
          horseEstimatesAreSeededPerNode: true,
          decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
        }
      );
      valOff.add(`${dOff.action}:${dOff.amount ?? 0}`);

      seedFastRandom(harnessStreamSeed('value-size-det', seed));
      const dOn = HorseLogic.decide(
        structuredClone(heroValue),
        structuredClone(gsValue),
        'tag',
        UNIT_MODS,
        {
          mind: false,
          telemetry: false,
          horseEstimatesAreSeededPerNode: true,
          horseSlowplayIsPriced: true,
          horseCoreEvIsDeterministic: true,
          decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
        }
      );
      valOn.add(`${dOn.action}:${dOn.amount ?? 0}`);
    }
    expect(valOff.size).toBeGreaterThan(1);
    expect(valOn.size).toBe(1);

    // (c) Facing a small river bet (CALLDOWN-mix): HU river facing <= 0.4x pot bet with bluff-catcher.
    const heroCalldown = makePlayer({
      seat: 1,
      user_id: 'nlh-calldown-det',
      cards: cards('JhTs'),
      stack: 200,
    });
    const villCalldown = makePlayer({
      seat: 2,
      user_id: 'v-cd',
      cards: [],
      stack: 170,
      bet: 30,
    });
    const gsCalldown = makeState({
      stage: 'river',
      pot: 100,
      currentBet: 30,
      toCall: 30,
      minRaise: 30,
      minRaiseTo: 60,
      maxRaiseTo: 200,
      dealerSeat: 1,
      communityCards: cards('KdJc7h4s2c'),
      players: [heroCalldown, villCalldown],
      legalActions: ['fold', 'call', 'raise'],
      actionHistory: [
        act('preflop', 1, heroCalldown.user_id, 'raise', 10, 1000),
        act('preflop', 2, villCalldown.user_id, 'call', 10, 2000),
        act('flop', 2, villCalldown.user_id, 'check', 0, 3000),
        act('flop', 1, heroCalldown.user_id, 'bet', 25, 4000),
        act('flop', 2, villCalldown.user_id, 'call', 25, 5000),
        act('turn', 2, villCalldown.user_id, 'check', 0, 6000),
        act('turn', 1, heroCalldown.user_id, 'check', 0, 7000),
        act('river', 2, villCalldown.user_id, 'bet', 30, 8000),
      ],
    });
    const cdOn = new Set<string>();
    for (let seed = 0; seed < 50; seed++) {
      seedFastRandom(harnessStreamSeed('calldown-det', seed));
      const dOn = HorseLogic.decide(
        structuredClone(heroCalldown),
        structuredClone(gsCalldown),
        'tag',
        UNIT_MODS,
        {
          mind: false,
          telemetry: false,
          horseEstimatesAreSeededPerNode: true,
          horseCoreEvIsDeterministic: true,
          decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
        }
      );
      cdOn.add(`${dOn.action}:${dOn.amount ?? 0}`);
    }
    expect(cdOn.size).toBe(1);

    // (d) PLO combo-draw pump raise (R8pump-raise + R8pump-size + V8-raise-size + R8ft/R8gen):
    const heroPloPump = makePlayer({
      seat: 1,
      user_id: 'plo-pump-det',
      cards: cards('AhKhQcJd'),
      stack: 300,
    });
    const villPloPump = makePlayer({
      seat: 2,
      user_id: 'v-plo-pump',
      cards: [],
      stack: 270,
      bet: 30,
    });
    const gsPloPump = makeState({
      gameVariant: 'plo4',
      bettingStructure: 'pot_limit',
      stage: 'flop',
      pot: 70,
      currentBet: 30,
      toCall: 30,
      minRaise: 30,
      minRaiseTo: 60,
      maxRaiseTo: 160,
      dealerSeat: 1,
      communityCards: cards('Th9h2c'),
      players: [heroPloPump, villPloPump],
      legalActions: ['fold', 'call', 'raise'],
      actionHistory: [
        act('preflop', 1, heroPloPump.user_id, 'raise', 7, 1000),
        act('preflop', 2, villPloPump.user_id, 'call', 7, 2000),
        act('flop', 2, villPloPump.user_id, 'bet', 30, 3000),
      ],
    });
    const ploPumpOn = new Set<string>();
    for (let seed = 0; seed < 50; seed++) {
      seedFastRandom(harnessStreamSeed('plo-pump-det', seed));
      const dOn = HorseLogic.decide(
        structuredClone(heroPloPump),
        structuredClone(gsPloPump),
        'lag',
        UNIT_MODS,
        {
          mind: false,
          telemetry: false,
          horseEstimatesAreSeededPerNode: true,
          horseCoreEvIsDeterministic: true,
          decisionTimeMs: Date.UTC(2026, 11, 7, 12, 0, 0),
        }
      );
      ploPumpOn.add(`${dOn.action}:${dOn.amount ?? 0}`);
    }
    expect(ploPumpOn.size).toBe(1);
  });

  it('census guard: NASH-call/push/call2, MONSTER-size/2, and all 22 postflop action & sizing jitter sites are wired under horseCoreEvIsDeterministic', () => {
    const census = JSON.parse(
      readFileSync(join(__dirname, 'HorseDecisionRollSites.census.json'), 'utf8')
    ) as {
      draws: Array<{ file: string; id?: string; text: string; replacement?: string }>;
    };
    const requiredIds = [
      'NASH-call',
      'NASH-push',
      'NASH-call2',
      'MONSTER-size',
      'MONSTER-size2',
      'NLH-overbet-value',
      'V53-river',
      'R8ft-semibluff-raise',
      'R8gen-raise',
      'ucr-checkraise-bluff',
      'u28-river-raise-bluff',
      'R8pump-raise',
      'CALLDOWN-mix',
      'NUT-size',
      'GTO-size',
      'NLH-overbet-size',
      'VALUE-size',
      'V7-size',
      'V86-value-size',
      'V53-size',
      'CBET-size',
      'V8-raise-size',
      'R8ft-size',
      'R8gen-size',
      'ucr-size',
      'u28-size',
      'R8pump-size',
    ];
    for (const id of requiredIds) {
      const entries = census.draws.filter((d) => d.file === 'engine/HorseLogic.ts' && d.id === id);
      expect(entries.length, `census must list ${id}`).toBeGreaterThan(0);
      for (const e of entries) {
        expect(
          e.replacement ?? '',
          `${id}: replacement must name horseCoreEvIsDeterministic`
        ).toContain('horseCoreEvIsDeterministic');
      }
    }
    // Verify the live HorseLogic.ts source gates every newly covered postflop site behind detCoreEv
    // and NASH-call behind opts.horseCoreEvIsDeterministic === true.
    const logic = readFileSync(join(__dirname, 'HorseLogic.ts'), 'utf8');
    const requiredSnippets = [
      'opts.horseCoreEvIsDeterministic === true || pfDet',
      '? nashCall >= 0.5',
      ': fastRandom() < nashCall',
      '0.5 + (detCoreEv ? 0.1 : fastRandom() * 0.2),',
      '0.4 + (detCoreEv ? 0.1 : fastRandom() * 0.2),',
      '? 0.32 + (detCoreEv ? 0.02 : fastRandom() * 0.04)',
      ': 0.24 + (detCoreEv ? 0.04 : fastRandom() * 0.08);',
      '0.7 + (detCoreEv ? 0.06 : fastRandom() * 0.12),',
      '(detCoreEv ? (nutClass15 || cat >= 7) && equity >= 0.92 : fastRandom() < 0.35)',
      '1.3 + (detCoreEv ? 0.15 : fastRandom() * 0.3),',
      '(sizeBase + 0.12 + protection + (detCoreEv ? 0.075 : fastRandom() * 0.15)) *',
      '(sizeBase + (detCoreEv ? 0.06 : fastRandom() * 0.12)) * ploDamp * exploitValueSize;',
      '0.85 + 0.15 * (detCoreEv ? 0.5 : v86Hash01(v86SeedKey, 8637)),',
      'if (freq53 > 0 && (detCoreEv ? freq53 >= 0.5 : fastRandom() < freq53)) {',
      '0.62 + (detCoreEv ? 0.065 : fastRandom() * 0.13),',
      '? 0.28 + (detCoreEv ? 0.03 : fastRandom() * 0.06)',
      ': 0.3 + (detCoreEv ? 0.05 : fastRandom() * 0.1);',
      '? 0.85 + (detCoreEv ? 0.125 : v86Hash01(v86SeedKey, 8640) * 0.25)',
      ': 0.7 + (detCoreEv ? 0.2 : fastRandom() * 0.4);',
      "if ((detCoreEv ? pFr >= 0.5 : fastRandom() < pFr) && !drawRaiseBarred('ft')) {",
      'currentBet + (pot + toCall) * (0.75 + (detCoreEv ? 0.125 : fastRandom() * 0.25));',
      'currentBet + (pot + toCall) * (0.8 + (detCoreEv ? 0.15 : fastRandom() * 0.3));',
      'params.bluffFreq * params.aggression * 0.25 * Math.min(1.2, bluffScale) >= 0.5',
      'currentBet + (pot + toCall) * (0.85 + (detCoreEv ? 0.125 : fastRandom() * 0.25));',
      'params.bluffFreq * 0.35 * Math.min(1.2, bluffScale) >= 0.5',
      'currentBet + (pot + toCall) * (1.0 + (detCoreEv ? 0.15 : fastRandom() * 0.3));',
      '(detCoreEv ? pumpAggro86 >= 0.5 : v86Hash01(v86SeedKey, 8632) < pumpAggro86) &&',
      '(pot + toCall) * (0.85 + (detCoreEv ? 0.075 : v86Hash01(v86SeedKey, 8633) * 0.15));',
      'catchScale * exploit.callDownMod >= 0.5',
    ];
    for (const s of requiredSnippets) {
      expect(logic, `HorseLogic.ts missing deterministic guard: ${s}`).toContain(s);
    }
  });
});
