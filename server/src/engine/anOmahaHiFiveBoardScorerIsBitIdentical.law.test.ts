/**
 * LAW: THE BOARD SCORER IS BIT-IDENTICAL, AND THE FLOP EV SAMPLE AND THE BIG-DRAW SAMPLE ARE UNCHANGED BY THE FAST PATHS (PLO-OWNER lead-13 lane cost,
 * 2026-12-02; docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md P20).
 *
 * omahaCbetRaiseIsPriced read 7.8 times its off decide on the tail law (aStagedOmahaOptionHasNoSlowTail): its raise
 * branch draws one omahaFlopEvCounts sample per heads-up c-bet node, and that sample scored every holding on every
 * runout with scoreOmahaHiPartial (100 five-card evaluations per PLO5 holding, the board triples re-derived each
 * time). The sample now scores its runout showdowns with the integer fast score (HorseOmahaFastScore: the same order,
 * equal hands equal), each pool holding's pairs once and each runout's triples once: 300 flops 3.6 s -> 1.0 s, and
 * every count is the same (only scores of one runout are compared). omahaBigDrawBetIsPricedOnHisResponse's
 * omahaBigDrawContinues reads the board once per sample through createOmahaHiBoardScorer (the board triples of a
 * three to five card board precomputed, the exact five-card tables): HorseEval's own value, bit for bit.
 *  - createOmahaHiBoardScorer equals scoreOmahaHiPartial on 60,000 random 4/5/6-card holdings on 3, 4 and 5 card
 *    boards, a scorer reused across boards included;
 *  - omahaFlopEvCounts on 60 deterministic flops (fields, shares, dead cards, a smaller river sample) serializes to
 *    the SHA-256 recorded from the code before the change (62da01fb...). A change to the sample fails it;
 *  - omahaBigDrawEquities (with its counts and bins) and omahaBigDrawContinues on 120 deterministic flops and turns
 *    serialize to the SHA-256 recorded before the change (1f5383a8...).
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Card } from '../types.js';
import { createOmahaHiBoardScorer, scoreOmahaHiPartial } from './HorseEval.js';
import { omahaFlopEvCounts, omahaFlopEvCountsResetCache } from './HorseOmahaFlopFacingBetEv.js';
import { omahaBigDrawContinues, omahaBigDrawEquities } from './HorseOmahaBigDrawAggression.js';

const R = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
const S = ['hearts', 'diamonds', 'clubs', 'spades'];
const stream = (seed: number) => () =>
  (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const shuffled = (rnd: () => number): Card[] => {
  const deck = R.flatMap((r) => S.map((s) => ({ rank: r, suit: s }) as Card));
  for (let j = deck.length - 1; j > 0; j--) {
    const k = Math.floor(rnd() * (j + 1));
    [deck[j], deck[k]] = [deck[k]!, deck[j]!];
  }
  return deck;
};

describe('LAW: the five-board Omaha scorer is bit-identical and the flop EV sample is unchanged', () => {
  it('equals scoreOmahaHiPartial on 60,000 random holdings on 3, 4 and 5 card boards', () => {
    const rnd = stream(7);
    const scorer = createOmahaHiBoardScorer();
    let diffs = 0;
    let n0 = 0;
    for (let i = 0; i < 6_000; i++) {
      const deck = shuffled(rnd);
      const board = deck.slice(0, 3 + (i % 3));
      scorer.setBoard(board);
      for (let h = 0; h < 10; h++) {
        const n = 4 + (h % 3);
        const hole = deck.slice(5 + h * 4, 5 + h * 4 + n);
        if (hole.length !== n) continue;
        n0++;
        if (scorer.score(hole) !== scoreOmahaHiPartial(hole, board)) diffs++;
      }
    }
    expect(n0).toBeGreaterThan(50_000);
    expect(diffs).toBe(0);
  });

  it('omahaFlopEvCounts serializes to the hash recorded before the change', () => {
    const rnd = stream(12345);
    const res: unknown[] = [];
    for (let i = 0; i < 60; i++) {
      const deck = shuffled(rnd);
      const n = i % 2 ? 5 : 4;
      const hole = deck.slice(0, n);
      const board = deck.slice(n, n + 3);
      const dead = i % 7 === 0 ? deck.slice(n + 3, n + 5) : [];
      const share = [0.5, 0.3, 0.7][i % 3]!;
      const A = i % 4;
      const field = {
        always: Array.from({ length: A % 3 }, (_, q) => 0.4 + 0.1 * q),
        behind: A === 3 ? 1 : 0,
        behindShare: 0.6,
      };
      omahaFlopEvCountsResetCache();
      const c = omahaFlopEvCounts(hole, board, dead, share, field, 0, i % 5 === 0 ? 3 : undefined);
      res.push(
        c === null
          ? null
          : Object.fromEntries(
              Object.entries(c).map(([k, v]) => [
                k,
                typeof v === 'function'
                  ? [0.1, 0.3, 0.5, 0.8].map((x) => {
                      try {
                        return (v as (s: number) => unknown)(x);
                      } catch {
                        return 'throw';
                      }
                    })
                  : v,
              ])
            )
      );
    }
    expect(createHash('sha256').update(JSON.stringify(res)).digest('hex')).toBe(
      '62da01fb502203080409cf17bf1eb501b825369eff85915681bb11ca722ee308'
    );
  });

  it('omahaBigDrawEquities and omahaBigDrawContinues serialize to the hash recorded before the change', () => {
    const rnd = stream(777);
    const res: unknown[] = [];
    for (let i = 0; i < 120; i++) {
      const deck = shuffled(rnd);
      const n = i % 2 ? 5 : 4;
      const hole = deck.slice(0, n);
      const board = deck.slice(n, n + 3 + (i % 3 === 0 ? 1 : 0));
      const counts = {
        binOf: (w: ArrayLike<number>, a: number, b: number) => (w[a]! + w[b - 1]!) % 3,
        won: [0, 0, 0],
        got: [0, 0, 0],
        binGot: [0, 0, 0],
        binWon: [0, 0, 0],
      };
      const e = omahaBigDrawEquities(hole, board, [], 300, i % 4 === 0 ? counts : undefined);
      res.push([e, i % 4 === 0 ? counts : null]);
      for (let q = 0; q < 6; q++)
        res.push(omahaBigDrawContinues(deck.slice(10 + q * 5, 10 + q * 5 + n), board, q % 2));
    }
    expect(createHash('sha256').update(JSON.stringify(res)).digest('hex')).toBe(
      '1f5383a8b983183fb39daf59dd9c8b1d72f04de110888b17ee2683b6a3e6f175'
    );
  });
});
