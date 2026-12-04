import { describe, expect, it } from 'vitest';
import {
  PAIR_THRESHOLDS,
  evaluatePairSignals,
  pairFieldCounts,
  pairSignalReasons,
  pairVersusCounts,
  type IntegrityCount,
  type PairFieldCounts,
  type PairSide,
  type PairSignal,
  type PairSignalId,
  type PairSignalInput,
  type PairVersusCounts,
} from './pairSignals.js';

const NO_FIELD: PairFieldCounts = {
  threeBet: null,
  foldTo3Bet: null,
  cbet: null,
  foldToCbet: null,
  showdown: null,
};
const side = (versus: PairVersusCounts | null, field: Partial<PairFieldCounts> = {}): PairSide => ({
  versus,
  field: { ...NO_FIELD, ...field },
});
const EMPTY = side(null);
/** the field count whose "everyone else" part is `rest` once the pair count is taken out */
const fieldOf = (pair: IntegrityCount, rest: IntegrityCount): IntegrityCount => [
  pair[0] + rest[0],
  pair[1] + rest[1],
];
function one(input: PairSignalInput, id: PairSignalId, actor: 'a' | 'b' | null = 'a'): PairSignal {
  const hit = evaluatePairSignals(input).signals.filter(
    (s) => s.id === id && (id === 'showdownFlow' || s.actor === actor)
  );
  expect(hit).toHaveLength(1);
  return hit[0];
}

describe('thresholds are the documented ones', () => {
  it('pins every number docs/player-hud/INTEGRITY.md states', () => {
    expect(PAIR_THRESHOLDS).toEqual({
      minPairOpportunities: 30,
      minRestOpportunities: 200,
      softPlayRatio: [1, 2],
      rateGap: [1, 4],
      minPairShowdowns: 20,
      minRestShowdowns: 100,
      showdownShare: [4, 5],
      chance: 0.001,
    });
    expect(Object.isFrozen(PAIR_THRESHOLDS)).toBe(true);
  });
});

describe('softPlay.threeBet', () => {
  const REST: IntegrityCount = [1000, 80]; // 8.0% against everyone else
  const input = (pair: IntegrityCount, rest: IntegrityCount = REST): PairSignalInput => ({
    a: side({ threeBet: pair }, { threeBet: fieldOf(pair, rest) }),
    b: EMPTY,
  });

  it('fires: 0 of 90 against the partner, 8% against everyone else', () => {
    const s = one(input([90, 0]), 'softPlay.threeBet');
    expect(s.status).toBe('fires');
    expect(s.actor).toBe('a');
    expect(s.score).toBe(1);
    expect(s.counts).toEqual({
      pairOpportunities: 90,
      pairHits: 0,
      restOpportunities: 1000,
      restHits: 80,
    });
    expect(s.chance).toBeCloseTo(0.0005506865395042196, 14);
    expect(s.reason).toBe(
      "Player A 3-bet Player B's opens 0 times in 90 chances (0.0%), against 80 in 1000 (8.0%) versus everyone else. If Player A treated Player B like everyone else, a count this low would arise about 1 in 1,816."
    );
  });

  it('does not fire: 0 of 80 is still within 1 in 1,000 of chance', () => {
    const s = one(input([80, 0]), 'softPlay.threeBet');
    expect(s.status).toBe('quiet');
    expect(s.score).toBe(0);
    expect(s.chance).toBeCloseTo(0.0012677283066568675, 14);
  });

  it('thin: 29 chances against the partner, however extreme', () => {
    const s = one(input([29, 0], [5000, 2500]), 'softPlay.threeBet');
    expect(s.status).toBe('thin');
    expect(s.chance).toBeNull();
    expect(s.reason).toBe('Thin sample: 29 chances against Player B (30 needed).');
  });

  it('thin: 199 chances against everyone else', () => {
    const s = one(input([90, 0], [199, 100]), 'softPlay.threeBet');
    expect(s.status).toBe('thin');
    expect(s.reason).toBe('Thin sample: 199 chances against everyone else (200 needed).');
  });

  it('boundary: exactly half of the usual rate fires, one more hit does not', () => {
    // rest 500 / 1000 = 50%; 100 / 400 = 25% is exactly half, 101 / 400 is above half
    const at = one(input([400, 100], [1000, 500]), 'softPlay.threeBet');
    expect(at.status).toBe('fires');
    expect(at.score).toBe(0.5);
    const over = one(input([400, 101], [1000, 500]), 'softPlay.threeBet');
    expect(over.status).toBe('quiet');
    expect(over.chance).toBeLessThan(1e-20); // chance is not what stopped it: the ratio gate is
  });

  it('a player who never 3-bets anyone cannot fire', () => {
    expect(one(input([500, 0], [1000, 0]), 'softPlay.threeBet').status).toBe('quiet');
  });

  it('no head-to-head record is thin, not zero', () => {
    const s = one({ a: side(null, { threeBet: [1000, 80] }), b: EMPTY }, 'softPlay.threeBet');
    expect(s.status).toBe('thin');
    expect(s.reason).toBe("No head-to-head record of Player A's play against Player B exists.");
  });
});

describe('softPlay.cbet', () => {
  const REST: IntegrityCount = [1000, 600]; // 60.0%
  const input = (pair: IntegrityCount, rest: IntegrityCount = REST): PairSignalInput => ({
    a: EMPTY,
    b: side({ cbet: pair }, { cbet: fieldOf(pair, rest) }),
  });

  it('fires at the minimum sample: 9 of 30 against 60%', () => {
    const s = one(input([30, 9]), 'softPlay.cbet', 'b');
    expect(s.status).toBe('fires');
    expect(s.actor).toBe('b');
    expect(s.score).toBeCloseTo(0.5, 12);
    expect(s.chance).toBeCloseTo(0.0008563919557253047, 14);
    expect(s.reason).toBe(
      'Player B continuation-bet into Player A on the flop 9 times in 30 chances (30.0%), against 600 in 1000 (60.0%) versus everyone else. If Player B treated Player A like everyone else, a count this low would arise about 1 in 1,168.'
    );
  });

  it('does not fire: 10 of 30', () => {
    const s = one(input([30, 10]), 'softPlay.cbet', 'b');
    expect(s.status).toBe('quiet');
    expect(s.reason).toContain('Not far enough below the usual rate to stand out.');
  });

  it('thin: 29 chances; and 199 against everyone else', () => {
    expect(one(input([29, 0]), 'softPlay.cbet', 'b').status).toBe('thin');
    expect(one(input([30, 0], [199, 150]), 'softPlay.cbet', 'b').status).toBe('thin');
  });

  it('boundary: with the ratio satisfied both times, the chance bound alone decides', () => {
    // 8% against everyone else; 0 of 100 and 1 of 100 are both under half of that rate
    const rest: IntegrityCount = [1000, 80];
    const zero = one(input([100, 0], rest), 'softPlay.cbet', 'b');
    expect(zero.status).toBe('fires');
    const single = one(input([100, 1], rest), 'softPlay.cbet', 'b');
    expect(single.status).toBe('quiet');
    expect(single.chance).toBeCloseTo(0.0023193151325439487, 14);
  });
});

describe('foldAnomaly.foldTo3Bet and foldAnomaly.foldToCbet', () => {
  const REST: IntegrityCount = [1000, 500]; // 50.0%
  const input = (
    key: 'foldTo3Bet' | 'foldToCbet',
    pair: IntegrityCount,
    rest: IntegrityCount = REST
  ): PairSignalInput => ({
    a: side({ [key]: pair }, { [key]: fieldOf(pair, rest) }),
    b: EMPTY,
  });

  for (const [id, key] of [
    ['foldAnomaly.foldTo3Bet', 'foldTo3Bet'],
    ['foldAnomaly.foldToCbet', 'foldToCbet'],
  ] as const) {
    it(`${id} fires when he folds far more: 31 of 40 against 50%`, () => {
      const s = one(input(key, [40, 31]), id);
      expect(s.status).toBe('fires');
      expect(s.counts).toEqual({
        pairOpportunities: 40,
        pairHits: 31,
        restOpportunities: 1000,
        restHits: 500,
        foldsMore: 1,
        foldsFewer: 0,
      });
      expect(s.chance).toBeCloseTo(0.00033977412749663927, 14);
      expect(s.score).toBeCloseTo(0.55, 12);
      expect(s.reason).toContain(
        'Player A folds much more often to Player B than to everyone else'
      );
      expect(s.reason).toContain('about 1 in 2,943');
    });

    it(`${id} fires when he folds far less: 9 of 40 against 50%`, () => {
      const s = one(input(key, [40, 9]), id);
      expect(s.status).toBe('fires');
      expect(s.counts.foldsFewer).toBe(1);
      expect(s.counts.foldsMore).toBe(0);
      expect(s.reason).toContain(
        'Player A folds much less often to Player B than to everyone else'
      );
    });

    it(`${id} does not fire: 30 of 40 and 10 of 40 clear the gap but not the chance bound`, () => {
      // two-sided: each tail must be under 0.0005; 30 of 40 is 0.00111
      const hi = one(input(key, [40, 30]), id);
      expect(hi.status).toBe('quiet');
      expect(hi.chance).toBeCloseTo(0.0011107168866146822, 14);
      expect(hi.counts.foldsMore).toBe(0);
      expect(one(input(key, [40, 10]), id).status).toBe('quiet');
    });

    it(`${id} is thin under 30 chances or under 200 against everyone else`, () => {
      expect(one(input(key, [29, 29]), id).status).toBe('thin');
      expect(one(input(key, [40, 40], [199, 0]), id).status).toBe('thin');
    });

    it(`${id} boundary: a gap of exactly 25 points fires, one fold fewer does not`, () => {
      // 45 / 60 = 75% is exactly 25 points over 50%; 44 / 60 is 23.3 points, with a chance (0.0002) under the bound
      const at = one(input(key, [60, 45]), id);
      expect(at.status).toBe('fires');
      expect(at.score).toBe(0.5);
      const under = one(input(key, [60, 44]), id);
      expect(under.status).toBe('quiet');
      expect(under.chance).toBeCloseTo(0.00019702162136305077, 14);
    });
  }

  it('the reason names what was folded to', () => {
    expect(one(input('foldTo3Bet', [40, 31]), 'foldAnomaly.foldTo3Bet').reason).toContain(
      "Player A folded to Player B's 3-bets 31 times in 40 chances (77.5%), against 500 in 1000 (50.0%) versus everyone else."
    );
    expect(one(input('foldToCbet', [40, 31]), 'foldAnomaly.foldToCbet').reason).toContain(
      "Player A folded to Player B's flop continuation bets 31 times in 40 chances (77.5%)"
    );
  });
});

describe('showdownFlow', () => {
  /** A's record against B: showdownWon = A won, showdownLost = B won */
  const input = (
    n: number,
    wonA: number,
    wonB: number,
    loserRest: IntegrityCount = [200, 100]
  ): PairSignalInput => {
    const loserWon = Math.min(wonA, wonB);
    const field = { showdown: fieldOf([n, loserWon], loserRest) };
    return {
      a: side({ showdownWon: [n, wonA], showdownLost: [n, wonB] }, wonA < wonB ? field : {}),
      b: side(null, wonA < wonB ? {} : field),
    };
  };

  it('fires: 20 of 24 one way, and the losing side wins half of the showdowns against everyone else', () => {
    const s = one(input(24, 20, 4), 'showdownFlow');
    expect(s.status).toBe('fires');
    expect(s.actor).toBe('b');
    expect(s.score).toBeCloseTo(2 / 3, 12);
    expect(s.counts).toEqual({
      showdowns: 24,
      wonByA: 20,
      wonByB: 4,
      loserRestShowdowns: 200,
      loserRestWon: 100,
    });
    expect(s.chance).toBeCloseTo(0.000771939754486084, 15);
    expect(s.reason).toBe(
      'Player A won 20 of the 24 showdowns the two decided between them (83.3%). Player B won 4 of 24 showdowns against Player A (16.7%), against 100 of 200 (50.0%) versus everyone else. Between two evenly matched players a split this one-sided would arise about 1 in 1,295. This counts showdowns, not chips.'
    );
  });

  it('the direction follows the counts: the same split the other way names A as the losing side', () => {
    const s = one(input(24, 4, 20), 'showdownFlow');
    expect(s.status).toBe('fires');
    expect(s.actor).toBe('a');
  });

  it('does not fire: 19 of 24 is under four in five', () => {
    expect(one(input(24, 19, 5), 'showdownFlow').status).toBe('quiet');
  });

  it('does not fire: the losing side loses to everyone (20% elsewhere against 16.7% here)', () => {
    const s = one(input(24, 20, 4, [200, 40]), 'showdownFlow');
    expect(s.status).toBe('quiet');
    expect(s.reason).toContain('Not one-sided enough to stand out.');
  });

  it('thin: 19 showdowns between them; and 99 showdowns against everyone else', () => {
    const few = one(input(19, 19, 0), 'showdownFlow');
    expect(few.status).toBe('thin');
    expect(few.reason).toBe(
      'Thin sample: 19 showdowns between the two, 19 won by one of them (20 needed).'
    );
    const rest = one(input(24, 24, 0, [99, 99]), 'showdownFlow');
    expect(rest.status).toBe('thin');
    expect(rest.reason).toBe(
      'Thin sample: Player B has 99 showdowns against everyone else (100 needed).'
    );
  });

  it('thin: 20 showdowns of which only 19 were won by either of the two', () => {
    expect(one(input(20, 19, 0), 'showdownFlow').status).toBe('thin');
  });

  it('boundary at the minimum sample: 18 of 20 fires, 17 of 20 does not (the chance bound)', () => {
    expect(one(input(20, 18, 2), 'showdownFlow').status).toBe('fires');
    const s = one(input(20, 17, 3), 'showdownFlow');
    expect(s.status).toBe('quiet');
    expect(s.chance).toBeCloseTo(0.0012884140014648438, 15);
  });

  it('boundary: a share of exactly four in five fires, one fewer does not', () => {
    const at = one(input(30, 24, 6), 'showdownFlow');
    expect(at.status).toBe('fires');
    expect(at.score).toBeCloseTo(0.6, 12);
    expect(one(input(30, 23, 7), 'showdownFlow').status).toBe('quiet');
  });

  it('boundary: the losing side must be exactly 25 points under its usual rate', () => {
    // 32 to 8 of 40: the losing side wins 20% here
    expect(one(input(40, 32, 8, [200, 90]), 'showdownFlow').status).toBe('fires'); // 45% elsewhere, 25 points
    expect(one(input(40, 32, 8, [200, 89]), 'showdownFlow').status).toBe('quiet'); // 44.5% elsewhere
  });

  it('reads the record from either side and takes the one that holds more showdowns', () => {
    const field = { showdown: fieldOf([24, 4], [200, 100]) };
    // only B's record exists (B as the opponent): showdownWon = B won
    const fromB = one(
      { a: side(null), b: side({ showdownWon: [24, 4], showdownLost: [24, 20] }, field) },
      'showdownFlow'
    );
    expect(fromB.status).toBe('fires');
    expect(fromB.actor).toBe('b');
    expect(fromB.counts.wonByA).toBe(20);
    // both exist; A's is older and shorter
    const both = one(
      {
        a: side({ showdownWon: [10, 9], showdownLost: [10, 1] }),
        b: side({ showdownWon: [24, 4], showdownLost: [24, 20] }, field),
      },
      'showdownFlow'
    );
    expect(both.counts.showdowns).toBe(24);
  });

  it('no record, or a record whose two halves disagree, is thin', () => {
    expect(one({ a: EMPTY, b: EMPTY }, 'showdownFlow').status).toBe('thin');
    expect(
      one({ a: side({ showdownWon: [24, 20], showdownLost: [23, 4] }), b: EMPTY }, 'showdownFlow')
        .reason
    ).toBe('No head-to-head showdown record exists for this pair.');
  });
});

describe('the pair result', () => {
  const soft = (pair: IntegrityCount): PairSide =>
    side({ threeBet: pair, hands: [900, 300] }, { threeBet: fieldOf(pair, [1000, 80]) });

  it('lists nine signals in a fixed order and nothing fires on empty input', () => {
    const r = evaluatePairSignals({ a: EMPTY, b: EMPTY });
    expect(r.signals.map((s) => `${s.id}:${s.actor}`)).toEqual([
      'softPlay.threeBet:a',
      'softPlay.cbet:a',
      'foldAnomaly.foldTo3Bet:a',
      'foldAnomaly.foldToCbet:a',
      'softPlay.threeBet:b',
      'softPlay.cbet:b',
      'foldAnomaly.foldTo3Bet:b',
      'foldAnomaly.foldToCbet:b',
      'showdownFlow:null',
    ]);
    expect(r.signals.every((s) => s.status === 'thin' && s.score === 0)).toBe(true);
    expect(r.fired).toEqual([]);
    expect(r.score).toBe(0);
    expect(r.mutualSoftPlay).toBe(false);
    expect(r.handsTogether).toBeNull();
  });

  it('mutual soft play needs both directions', () => {
    const oneWay = evaluatePairSignals({ a: soft([90, 0]), b: soft([90, 8]) });
    expect(oneWay.fired.map((s) => `${s.id}:${s.actor}`)).toEqual(['softPlay.threeBet:a']);
    expect(oneWay.mutualSoftPlay).toBe(false);
    expect(oneWay.score).toBe(1);
    expect(oneWay.handsTogether).toBe(900);
    const both = evaluatePairSignals({ a: soft([90, 0]), b: soft([400, 4]) });
    expect(both.fired.map((s) => `${s.id}:${s.actor}`)).toEqual([
      'softPlay.threeBet:a',
      'softPlay.threeBet:b',
    ]);
    expect(both.mutualSoftPlay).toBe(true);
  });

  it('counts that are not counts are ignored, never read as a rate', () => {
    const bad = [
      [90, 91],
      [-1, 0],
      [90.5, 0],
      [Number.NaN, 0],
    ] as IntegrityCount[];
    for (const pair of bad) {
      const r = evaluatePairSignals({
        a: side({ threeBet: pair }, { threeBet: [1090, 80] }),
        b: EMPTY,
      });
      expect(r.fired, JSON.stringify(pair)).toEqual([]);
      expect(r.signals[0].status).toBe('thin');
    }
  });

  it('a lifetime profile that is behind the pair record is thin, not negative', () => {
    const s = one(
      { a: side({ threeBet: [90, 0] }, { threeBet: [50, 10] }), b: EMPTY },
      'softPlay.threeBet'
    );
    expect(s.status).toBe('thin');
    expect(s.counts.restOpportunities).toBe(0);
  });

  it('is pure: the same input gives the same result and the input is not changed', () => {
    const input: PairSignalInput = { a: soft([90, 0]), b: soft([90, 8]) };
    const before = JSON.stringify(input);
    const first = evaluatePairSignals(input);
    const second = evaluatePairSignals(input);
    expect(second).toEqual(first);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('fired signals become flag reasons: a code, the sentence and the score', () => {
    const r = evaluatePairSignals({ a: soft([90, 0]), b: soft([90, 8]) });
    expect(pairSignalReasons(r)).toEqual([
      { code: 'softPlay.threeBet.a', detail: r.fired[0].reason, weight: 1 },
    ]);
    expect(pairSignalReasons(evaluatePairSignals({ a: EMPTY, b: EMPTY }))).toEqual([]);
  });

  it('no reason contains an em dash', () => {
    const r = evaluatePairSignals({ a: soft([90, 0]), b: soft([29, 0]) });
    for (const s of r.signals)
      expect(
        [...s.reason].some((ch) => ch.charCodeAt(0) === 0x2014 || ch.charCodeAt(0) === 0x2013)
      ).toBe(false);
  });
});

describe('reading the existing profiles', () => {
  it('field counts come from the lifetime maps; a missing statistic is null, not zero', () => {
    const life: Record<string, IntegrityCount> = {
      'pf.3bet': [900, 72],
      'pf.f3bet': [120, 66],
      'f.cbet': [300, 180],
      'sd.wsd': [210, 104],
    };
    const exact = {
      'f.cbr.hu.small.opps': 40,
      'f.cbr.hu.small.fold': 12,
      'f.cbr.hu.pot.opps': 10,
      'f.cbr.hu.pot.fold': 7,
      'f.cbr.mw.half.opps': 25,
      'f.cbr.mw.half.fold': 14,
      'f.cbr.mw.half.call': 9,
      'pf.vpip.sh.opps': 5000,
    };
    expect(pairFieldCounts(life, exact)).toEqual({
      threeBet: [900, 72],
      foldTo3Bet: [120, 66],
      cbet: [300, 180],
      foldToCbet: [75, 33],
      showdown: [210, 104],
    });
    expect(pairFieldCounts({}, null)).toEqual(NO_FIELD);
    expect(pairFieldCounts({}, {}).foldToCbet).toEqual([0, 0]);
  });

  it('a versus profile is read only in its own direction', () => {
    const c = { threeBet: [90, 0] as [number, number] };
    // viewer V, opponent O: the profile records O's play against V
    const profile = { viewer: 'V', opponent: 'O', c };
    expect(pairVersusCounts('O', 'V', profile)).toBe(c);
    expect(pairVersusCounts('V', 'O', profile)).toBeNull();
    expect(pairVersusCounts('O', 'X', profile)).toBeNull();
    expect(pairVersusCounts('O', 'V', null)).toBeNull();
  });
});
