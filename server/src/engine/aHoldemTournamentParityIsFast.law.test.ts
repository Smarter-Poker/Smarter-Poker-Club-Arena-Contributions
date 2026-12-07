/**
 * LAW: NLH TOURNAMENT PARITY, SHORT-STACK/PKO, TABLE-SHARED ICM CACHE & AGGRESSION ARE FAST (2026-12-06).
 *
 * Cost proof (`src/testing/relativeCost.ts`, `measureRelativeCost`, `ratio <= 4`, telemetry off and on) for:
 *   - `holdemTournamentPostflopParityIsPriced`
 *   - `holdemTournamentShortStackAndBountyIsPriced`
 *   - `holdemTournamentIcmCacheIsTableShared`
 *   - `holdemTournamentAggressionIsPriced`
 *
 * Plus a 9-seat table & multi-street MTT benchmark proving that `holdemTournamentIcmCacheIsTableShared`
 * (Steps 2 & 3) eliminates redundant per-seat Plackett-Luce clock population builds.
 */
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, SeatPlayer } from '../types.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { drainFires, enableBrainTelemetry, disarmBrainTelemetryForTest } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import {
  HorseLogic,
  resetHandRemoteFieldSnapshotCacheForTest,
  type HorseDecideOpts,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  createIcmEquityEstimator,
  icmEstimatorCacheStats,
  resetIcmEstimatorCacheForTest,
  withIcmTableSharedCache,
} from './IcmModel.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';

const RATIO_LIMIT = 4;
const c = (rank: string, suit: string): Card => ({ rank, suit }) as Card;

function makeSeat(seat: number, userId: string, cards: Card[], stack: number, bet = 0): SeatPlayer {
  return {
    seat,
    user_id: userId,
    username: userId,
    stack,
    bet,
    totalInvested: bet,
    cards,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
  } as never as SeatPlayer;
}

const TOURNEY_BASE = {
  schemaVersion: 1 as const,
  contextStatus: 'complete' as const,
  playersLeft: 24,
  spotsPaid: 9,
  payoutPct: [30, 20, 14, 10, 8, 6, 5, 4, 3],
  stacks: Array.from({ length: 24 }, (_, i) => 2500 + ((i * 521) % 5000)),
  stackByUser: { h1: 2500, v2: 3021, v3: 3542 },
  isPko: true,
  bountyFactor: 0.5,
  prizePoolCents: 50000,
  bountyPoolCents: 50000,
  startingStackChips: 10000,
  meanBountyCents: 2500,
  bountyByUser: { h1: 2500, v2: 3000, v3: 2500 },
  contextProvenance: {
    source: { tournamentId: 'bench-mtt' },
    projection: { tableId: 'tbl-1', handNumber: 101 },
  },
};

function buildNodes(): Array<{ player: SeatPlayer; gs: HorseGameStateV2 }> {
  const preHero = makeSeat(1, 'h1', [c('A', 'spades'), c('T', 'hearts')], 1600, 0);
  const preRaiser = makeSeat(2, 'v2', [], 2800, 220);
  const preBlind = makeSeat(3, 'v3', [], 2400, 100);
  const preGs = {
    players: [preHero, preRaiser, preBlind],
    communityCards: [],
    pot: 420,
    currentBet: 220,
    minRaise: 220,
    stage: 'preflop',
    gameVariant: 'nlh',
    bigBlind: 100,
    smallBlind: 50,
    ante: 100,
    bigBlindAnte: true,
    dealerSeat: 1,
    gameMode: 'tournament',
    format: 'mtt',
    stateSchemaVersion: 1,
    pots: [{ amount: 420, eligiblePlayers: ['h1', 'v2', 'v3'] }],
    legalActions: ['fold', 'call', 'raise', 'all_in'],
    actionHistory: [{ stage: 'preflop', seat: 2, userId: 'v2', action: 'raise', amount: 220 }],
    tournament: TOURNEY_BASE,
  } as never as HorseGameStateV2;

  const flopHero = makeSeat(1, 'h1', [c('K', 'spades'), c('Q', 'diamonds')], 2100, 0);
  const flopOpp = makeSeat(2, 'v2', [], 2600, 0);
  const flopGs = {
    players: [flopHero, flopOpp],
    communityCards: [c('K', 'hearts'), c('8', 'clubs'), c('3', 'spades')],
    pot: 600,
    currentBet: 0,
    minRaise: 100,
    stage: 'flop',
    gameVariant: 'nlh',
    bigBlind: 100,
    smallBlind: 50,
    dealerSeat: 1,
    gameMode: 'tournament',
    format: 'mtt',
    stateSchemaVersion: 1,
    pots: [{ amount: 600, eligiblePlayers: ['h1', 'v2'] }],
    legalActions: ['check', 'bet', 'all_in'],
    actionHistory: [],
    tournament: TOURNEY_BASE,
  } as never as HorseGameStateV2;

  const riverHero = makeSeat(1, 'h1', [c('K', 'clubs'), c('9', 'diamonds')], 1900, 0);
  const riverOpp = makeSeat(2, 'v2', [], 2400, 500);
  const riverGs = {
    players: [riverHero, riverOpp],
    communityCards: [
      c('A', 'spades'),
      c('K', 'hearts'),
      c('7', 'diamonds'),
      c('4', 'clubs'),
      c('2', 'spades'),
    ],
    pot: 1500,
    currentBet: 500,
    minRaise: 500,
    stage: 'river',
    gameVariant: 'nlh',
    bigBlind: 100,
    smallBlind: 50,
    dealerSeat: 1,
    gameMode: 'tournament',
    format: 'mtt',
    stateSchemaVersion: 1,
    pots: [{ amount: 1500, eligiblePlayers: ['h1', 'v2'] }],
    legalActions: ['fold', 'call', 'raise', 'all_in'],
    actionHistory: [{ stage: 'river', seat: 2, userId: 'v2', action: 'bet', amount: 500 }],
    tournament: TOURNEY_BASE,
  } as never as HorseGameStateV2;

  return [
    { player: preHero, gs: preGs },
    { player: flopHero, gs: flopGs },
    { player: riverHero, gs: riverGs },
  ];
}

function runBatch(nodes: ReturnType<typeof buildNodes>, opts: HorseDecideOpts, telemetry: boolean) {
  if (telemetry) enableBrainTelemetry();
  else disarmBrainTelemetryForTest();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    seedFastRandom(101 + i);
    seedHorseTimingRandom(101 + i);
    seedHorseBetSizeRandom(101 + i);
    HorseLogic.decide(
      n.player,
      n.gs,
      'balanced',
      {},
      {
        mind: false,
        phase8Postflop: 'off',
        telemetry,
        ...opts,
      }
    );
  }
  drainFires();
}

afterEach(() => {
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
  resetIcmEstimatorCacheForTest();
  resetHandRemoteFieldSnapshotCacheForTest();
  drainFires();
  disarmBrainTelemetryForTest();
});

describe('LAW: all 4 NLH tournament options stay within relative cost <= 4 (telemetry off & on)', () => {
  const nodes = buildNodes();
  const ALL_ON: HorseDecideOpts = {
    holdemTournamentPostflopParityIsPriced: true,
    holdemTournamentShortStackAndBountyIsPriced: true,
    holdemTournamentIcmCacheIsTableShared: true,
    holdemTournamentAggressionIsPriced: true,
  };

  for (const telemetry of [false, true]) {
    it(`combined ON vs OFF (telemetry ${telemetry ? 'on' : 'off'}) stays <= ${RATIO_LIMIT}x`, () => {
      const cost = measureRelativeCost(
        () => runBatch(nodes, ALL_ON, telemetry),
        () => runBatch(nodes, {}, telemetry)
      );
      console.info(
        `[nlh tourney parity all-4 telemetry ${telemetry ? 'on' : 'off'}] ratio=${cost.ratio.toFixed(2)} (limit ${RATIO_LIMIT})`
      );
      expect(cost.ratio).toBeLessThan(RATIO_LIMIT);
    }, 120_000);
  }

  it('9-seat MTT benchmark: table-shared ICM cache eliminates 8 of 9 clock builds and cuts build latency dramatically', () => {
    const stacks = Array.from({ length: 120 }, (_, i) => 2000 + ((i * 997) % 14000));
    const payouts = Array.from({ length: 30 }, (_, i) => Math.max(0.5, 22 / (i + 1)));
    const localSeats = [0, 1, 2, 3, 4, 5, 6, 7, 8];

    resetIcmEstimatorCacheForTest();
    const t0 = performance.now();
    for (const heroIdx of localSeats) {
      const est = createIcmEquityEstimator(
        stacks,
        payouts,
        heroIdx,
        localSeats,
        400,
        `unshared-${heroIdx}`,
        false
      );
      est.estimate(stacks);
    }
    const unsharedMs = performance.now() - t0;
    const unsharedStats = icmEstimatorCacheStats();

    resetIcmEstimatorCacheForTest();
    const t1 = performance.now();
    withIcmTableSharedCache(true, () => {
      for (const heroIdx of localSeats) {
        const est = createIcmEquityEstimator(
          stacks,
          payouts,
          heroIdx,
          localSeats,
          400,
          `shared-${heroIdx}`
        );
        est.estimate(stacks);
      }
    });
    const sharedMs = performance.now() - t1;
    const sharedStats = icmEstimatorCacheStats();

    console.info(
      `[ICM 9-seat 120-left benchmark] unshared=${unsharedMs.toFixed(2)}ms (builds=${unsharedStats.builds}, hits=${unsharedStats.hits}) vs shared=${sharedMs.toFixed(2)}ms (builds=${sharedStats.builds}, hits=${sharedStats.hits}) speedup=${(unsharedMs / Math.max(0.01, sharedMs)).toFixed(2)}x`
    );
    expect(unsharedStats.builds).toBe(9);
    expect(sharedStats.builds).toBe(1);
    expect(sharedStats.hits).toBe(8);
    expect(sharedMs).toBeLessThan(unsharedMs);
  });
});
