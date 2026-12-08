/**
 * LAW: SHADOW ICM CACHE IS ISOLATED & RARE-SPOT ADMISSION PREFILTERS HOLD'EM 4-BET SPOTS (2026-12-08).
 *
 * Root causes verified live in production (audit #277 rollback, 2026-12-08T04:40Z):
 * 1. `IcmModel.ts`: shadow re-decisions run inside `withIcmTableSharedCacheReadOnly` so they never
 *    mutate live `mcEstimatorCache`, `mcSeatsServed`, live hit/build/eviction counters, or live
 *    `estimateMemo`. Previously, read-only misses discarded the built population immediately, causing
 *    `holdemTournamentIcmCacheIsTableShared` in shadow to suffer a 0% cache hit rate (acted calls only
 *    cached hero-keyed entries) and rebuild Plackett-Luce populations 10-30x per decision (34.57ms avg,
 *    129.52ms max -> self_disabled on 15/16 workers). A strictly isolated, bounded shadow LRU
 *    (`ICM_SHADOW_MC_ESTIMATOR_CACHE_MAX_ENTRIES = 16`, `ICM_SHADOW_MC_ESTIMATOR_CACHE_MAX_BYTES = 8 MiB`)
 *    gives shadow realistic table-shared and intra-decision reuse with zero contamination of live state.
 * 2. `HorseOptionShadowStage.ts`: `holdemPremiumFourBetIsOneSize` acts only on NLH preflop QQ+/AK
 *    facing exactly a 3-bet (~0.13% of preflop picks). Adding `eligible` using
 *    `HorseHoldemPremiumAggression.isHoldemPremiumFacingThreeBetPreflop` gives it rare-spot admission
 *    ahead of backlog and Horse-only caps with zero duplicated scope definition.
 */
import { describe, expect, it } from 'vitest';
import {
  ICM_SHADOW_MC_ESTIMATOR_CACHE_MAX_BYTES,
  ICM_SHADOW_MC_ESTIMATOR_CACHE_MAX_ENTRIES,
  createIcmEquityEstimator,
  icmEstimatorCacheStats,
  icmShadowEstimatorCacheStatsForTest,
  resetIcmEstimatorCacheForTest,
  withIcmTableSharedCache,
  withIcmTableSharedCacheReadOnly,
} from './IcmModel.js';
import { OPTION_SHADOW_STAGE, optionShadowStageEligibleOf } from './HorseOptionShadowStage.js';
import type { Card, SeatPlayer } from '../types.js';

const SUITS = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' } as const;
function c(rank: Card['rank'], suit: keyof typeof SUITS): Card {
  return { rank, suit: SUITS[suit] };
}

function makePreflopState(opts: {
  cards: Card[];
  raises: 0 | 1 | 2 | 3;
  stage?: string;
  variant?: string;
  heroAlready4Bet?: boolean;
}) {
  const hero: SeatPlayer = {
    seat: 1,
    user_id: 'horse-1',
    username: 'Horse1',
    stack: 1000,
    bet: opts.raises === 0 ? 10 : opts.raises === 1 ? 10 : opts.heroAlready4Bet ? 220 : 30,
    totalInvested: 0,
    cards: opts.cards,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
  };
  const villain: SeatPlayer = {
    seat: 2,
    user_id: 'person-2',
    username: 'Villain',
    stack: 900,
    bet: opts.raises === 0 ? 10 : opts.raises === 1 ? 30 : opts.raises === 2 ? 90 : 300,
    totalInvested: 0,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
  };
  const actionHistory: Array<{ seat: number; action: string; amount: number; stage: string }> = [];
  if (opts.raises >= 1) {
    actionHistory.push({ seat: 1, action: 'raise', amount: 30, stage: 'preflop' });
  }
  if (opts.raises >= 2) {
    actionHistory.push({ seat: 2, action: 'raise', amount: 90, stage: 'preflop' });
  }
  if (opts.heroAlready4Bet) {
    actionHistory.push({ seat: 1, action: 'raise', amount: 220, stage: 'preflop' });
  }
  if (opts.raises >= 3) {
    actionHistory.push({ seat: 2, action: 'raise', amount: 300, stage: 'preflop' });
  }
  const currentBet = opts.raises === 0 ? 10 : opts.raises === 1 ? 30 : opts.raises === 2 ? 90 : 300;
  return {
    player: hero,
    gameState: {
      gameVariant: opts.variant ?? 'nlh',
      stage: opts.stage ?? 'preflop',
      communityCards:
        opts.stage && opts.stage !== 'preflop' ? [c('A', 's'), c('7', 'd'), c('2', 'c')] : [],
      players: [hero, villain],
      pot: 120,
      currentBet,
      bigBlind: 10,
      actionHistory,
    },
  };
}

describe('Shadow ICM cache isolation & rare-spot admission laws', () => {
  it('reuses table-shared populations across calls and seats inside shadow read-only mode with zero live cache mutation', () => {
    resetIcmEstimatorCacheForTest();
    const stacks = Array.from({ length: 60 }, (_, i) => 2000 + (i % 9) * 300);
    const payouts = [1000, 600, 400, 250, 150, 100];
    const mutable = [0, 1, 2, 3, 4, 5];

    // Acted call populates only hero-keyed live entry (tableShared = false).
    withIcmTableSharedCache(false, () => {
      const liveHero = createIcmEquityEstimator(
        stacks,
        payouts,
        0,
        mutable,
        1000,
        'live-seat-0',
        false
      );
      liveHero.estimate(stacks);
    });
    const liveSnap = icmEstimatorCacheStats();
    expect(liveSnap.builds).toBe(1);
    expect(liveSnap.size).toBe(1);

    // Shadow re-decision runs with tableShared = true inside withIcmTableSharedCacheReadOnly.
    withIcmTableSharedCache(true, () => {
      withIcmTableSharedCacheReadOnly(() => {
        const e0 = createIcmEquityEstimator(stacks, payouts, 0, mutable, 1000, 'shadow-0', true);
        const r0a = e0.estimate(stacks);
        const r0b = e0.estimate(stacks);
        expect(r0b.equity).toBe(r0a.equity);

        // Second call for another seat at the same table MUST hit shadowMcEstimatorCache, not rebuild!
        const e1 = createIcmEquityEstimator(stacks, payouts, 1, mutable, 1000, 'shadow-1', true);
        const r1 = e1.estimate(stacks);
        expect(Number.isFinite(r1.equity)).toBe(true);

        // Repeat for all remaining seats: 1 total build, 5 hits in shadow cache.
        for (let seat = 2; seat < mutable.length; seat++) {
          const es = createIcmEquityEstimator(
            stacks,
            payouts,
            seat,
            mutable,
            1000,
            `shadow-${seat}`,
            true
          );
          expect(Number.isFinite(es.estimate(stacks).equity)).toBe(true);
        }
      });
    });

    // Live cache stats and seat accounting are 100% unchanged (N-M12 strictly preserved).
    expect(icmEstimatorCacheStats()).toEqual(liveSnap);

    // Shadow cache built ONCE and hit 5 times across seats, with memo growth accounted strictly in shadow bytes.
    const shadowStats = icmShadowEstimatorCacheStatsForTest();
    expect(shadowStats.builds).toBe(1);
    expect(shadowStats.hits).toBe(5);
    expect(shadowStats.size).toBe(1);
    expect(shadowStats.bytes).toBeGreaterThan(0);
    resetIcmEstimatorCacheForTest();
  });

  it('never mutates a warm live table-shared entry when shadow hits it (on_shadow isolation)', () => {
    resetIcmEstimatorCacheForTest();
    const stacks = Array.from({ length: 24 }, (_, i) => 1800 + i * 150);
    const payouts = [500, 300, 200, 100];
    const mutable = [0, 1, 2];

    withIcmTableSharedCache(true, () => {
      const liveShared = createIcmEquityEstimator(stacks, payouts, 0, mutable, 400, 'live-0', true);
      liveShared.estimate(stacks);
      const liveSnap = icmEstimatorCacheStats();

      withIcmTableSharedCacheReadOnly(() => {
        const hitEst = createIcmEquityEstimator(stacks, payouts, 1, mutable, 400, 'shadow-1', true);
        const alt = stacks.slice();
        alt[1] += 250;
        alt[0] -= 250;
        hitEst.estimate(alt);
      });

      // Zero mutation to live hits, builds, bytes (no memo write into live pop), or seats.
      expect(icmEstimatorCacheStats()).toEqual(liveSnap);
      expect(icmShadowEstimatorCacheStatsForTest().builds).toBe(0);
    });
    resetIcmEstimatorCacheForTest();
  });

  it('bounds the isolated shadow cache at its entry and byte ceilings for both shared and hero misses', () => {
    resetIcmEstimatorCacheForTest();
    const payouts = [500, 300, 200, 100];
    const mutable = [0, 1];
    const liveSnap = icmEstimatorCacheStats();

    withIcmTableSharedCacheReadOnly(() => {
      for (let k = 0; k < ICM_SHADOW_MC_ESTIMATOR_CACHE_MAX_ENTRIES + 8; k++) {
        const stacks = Array.from({ length: 20 }, (_, i) => 1500 + i * 100 + k * 7);
        const tableShared = k % 2 === 0;
        const est = createIcmEquityEstimator(
          stacks,
          payouts,
          0,
          mutable,
          400,
          `s-${k}`,
          tableShared
        );
        est.estimate(stacks);
        // Immediate second call hits shadow cache.
        const est2 = createIcmEquityEstimator(
          stacks,
          payouts,
          0,
          mutable,
          400,
          `s-${k}`,
          tableShared
        );
        est2.estimate(stacks);
      }
    });

    expect(icmEstimatorCacheStats()).toEqual(liveSnap);
    const shadowStats = icmShadowEstimatorCacheStatsForTest();
    expect(shadowStats.size).toBeLessThanOrEqual(ICM_SHADOW_MC_ESTIMATOR_CACHE_MAX_ENTRIES);
    expect(shadowStats.bytes).toBeLessThanOrEqual(ICM_SHADOW_MC_ESTIMATOR_CACHE_MAX_BYTES);
    expect(shadowStats.evictions).toBeGreaterThanOrEqual(8);
    expect(shadowStats.hits).toBe(ICM_SHADOW_MC_ESTIMATOR_CACHE_MAX_ENTRIES + 8);
    resetIcmEstimatorCacheForTest();
  });

  it('admits holdemPremiumFourBetIsOneSize rare spots ONLY for NLH preflop QQ+/AK facing exactly a 3-bet', () => {
    expect(typeof OPTION_SHADOW_STAGE.holdemPremiumFourBetIsOneSize?.eligible).toBe('function');

    const eligibleCases: Card[][] = [
      [c('A', 's'), c('A', 'h')],
      [c('K', 's'), c('K', 'd')],
      [c('Q', 'c'), c('Q', 'h')],
      [c('A', 's'), c('K', 's')],
      [c('A', 'd'), c('K', 'c')],
    ];
    for (const cards of eligibleCases) {
      const { player, gameState } = makePreflopState({ cards, raises: 2 });
      for (const action of ['raise', 'all_in', 'call']) {
        expect(
          optionShadowStageEligibleOf(['holdemPremiumFourBetIsOneSize'], player, gameState, {
            action,
            amount: action === 'raise' ? 210 : 90,
          })
        ).toEqual(['holdemPremiumFourBetIsOneSize']);
      }
    }

    // Non-premiums (JJ, AQs, 72o), non-3-bet raise counts (0, 1, 3), hero already 4-bet, postflop, or Omaha => NOT eligible.
    const ineligibleInputs = [
      makePreflopState({ cards: [c('J', 's'), c('J', 'h')], raises: 2 }),
      makePreflopState({ cards: [c('A', 's'), c('Q', 's')], raises: 2 }),
      makePreflopState({ cards: [c('7', 'c'), c('2', 'd')], raises: 2 }),
      makePreflopState({ cards: [c('A', 's'), c('A', 'h')], raises: 0 }),
      makePreflopState({ cards: [c('A', 's'), c('A', 'h')], raises: 1 }),
      makePreflopState({ cards: [c('A', 's'), c('A', 'h')], raises: 3 }),
      makePreflopState({ cards: [c('A', 's'), c('A', 'h')], raises: 2, heroAlready4Bet: true }),
      makePreflopState({ cards: [c('A', 's'), c('A', 'h')], raises: 2, stage: 'flop' }),
      makePreflopState({ cards: [c('A', 's'), c('A', 'h')], raises: 2, variant: 'plo4' }),
    ];
    for (const { player, gameState } of ineligibleInputs) {
      expect(
        optionShadowStageEligibleOf(['holdemPremiumFourBetIsOneSize'], player, gameState, {
          action: 'raise',
          amount: 210,
        })
      ).toEqual([]);
    }
  });
});
