import { describe, expect, it } from 'vitest';
import { gradeProbe } from './HorseGradeHarness.js';
import {
  PEOPLE_HOLDEM_BLUFF_SHARES_V2 as B,
  peopleHoldemBluffBounds,
} from './PeopleHoldemBluffShares.v2.js';
import { PEOPLE_HOLDEM_FREQUENCIES_V1 as T } from './PeopleHoldemFrequencies.v1.js';
import {
  gradePeopleHoldemPolicy,
  peopleHoldemBluffCell,
  peopleHoldemBluffShare,
  peopleHoldemChoice,
  type PeopleHoldemBluffVariant,
  type PeopleHoldemPolicyOptions,
} from './PeopleHoldemOpponent.js';

process.env.EQUITY_GOVERNOR = 'off';

type Seen = Parameters<NonNullable<PeopleHoldemPolicyOptions['onDecision']>>[0];
const run = (
  bluff: PeopleHoldemBluffVariant | undefined,
  seats: number,
  deals: number,
  seed: number,
  onDecision?: (e: Seen) => void
) =>
  gradeProbe({
    variant: 'nlh',
    seats,
    stackBB: 100,
    deals,
    seed,
    base: {},
    on: {},
    noop: false,
    policy: gradePeopleHoldemPolicy(bluff ? { bluff, onDecision } : { onDecision }),
  });
const isWager = (e: Seen) =>
  e.action === 'bet' ||
  e.action === 'raise' ||
  (e.action === 'all_in' && e.seat.stack > e.seat.toCall);

describe("the people opponent's bluff shares (PeopleHoldemBluffShares.v2)", () => {
  it('records where it came from and leaves version 1 as the frequency table', () => {
    expect(B.version).toBe('people-holdem-bluff-v2-20261205');
    expect(B.frequencies).toBe(T.version);
    expect(B.source.windowStartUtc < B.source.windowEndUtc).toBe(true);
    expect(B.source.query).toMatch(/^scripts\/sql\/.+\.sql$/);
    for (const h of [B.source.querySha256, B.source.definitionSha256, B.source.evidenceSha256])
      expect(h).toMatch(/^[0-9a-f]{64}$/);
  });
  it('pins nine cells of counts that add up, each on at least 30 shown wagers', () => {
    const keys = Object.keys(B.cells).sort();
    expect(keys).toEqual(
      ['flop', 'river', 'turn'].flatMap((st) =>
        ['bet_checked_to', 'bet_first', 'raise'].map((n) => `${st}.${n}`)
      )
    );
    expect(Object.keys(B.bounds).sort()).toEqual(keys);
    for (const k of keys) {
      const [wagers, people, foldedOut, shown, peopleShown, bluffs, noDraw, orWeak, tn, tk, tb] = B
        .cells[k]! as number[];
      expect(shown!, k).toBeGreaterThanOrEqual(B.minShown);
      expect(foldedOut! + shown!, k).toBeLessThanOrEqual(wagers!);
      expect(peopleShown!, k).toBeLessThanOrEqual(people!);
      expect(noDraw!, k).toBeLessThanOrEqual(bluffs!);
      expect(bluffs!, k).toBeLessThanOrEqual(orWeak!);
      expect(orWeak!, k).toBeLessThanOrEqual(shown!);
      expect(tk!, k).toBeLessThanOrEqual(tn!);
      expect(tb!, k).toBeLessThanOrEqual(tk!);
      // there are no draws on the river
      if (k.startsWith('river.')) expect(noDraw, k).toBe(bluffs);
    }
  });
  it('the pinned bounds are the arithmetic of the counts: LOW the shown share, HIGH every unseen wager a bluff', () => {
    for (const [k, c] of Object.entries(B.cells)) {
      const [low, high] = B.bounds[k]!;
      expect(peopleHoldemBluffBounds(c), k).toEqual([low, high]);
      const [wagers, , , shown, , bluffs] = c as number[];
      // LOW is never above the shown share, HIGH never below the ceiling with everyone in
      expect(low, k).toBeLessThanOrEqual(bluffs! / shown! + 0.0005);
      expect(high, k).toBeGreaterThanOrEqual(1 - (shown! - bluffs!) / wagers! - 0.0005);
      expect(low, k).toBeGreaterThanOrEqual(0);
      expect(high, k).toBeLessThan(1);
      expect(low, k).toBeLessThan(high);
    }
    // the worked example of the docs: the flop stab
    expect(B.bounds['flop.bet_checked_to']).toEqual([0.198, 0.833]);
  });
  it('gives a share only where one was measured, and none at all to `people`', () => {
    const stab = { family: 'unbet' as const, street: 'flop', keys: ['OTHER', 'checked_to', 'hu'] };
    const lead = { family: 'unbet' as const, street: 'turn', keys: ['SELF', 'first', 'hu'] };
    const raise = { family: 'face_bet' as const, street: 'river', keys: ['small', 'hu'] };
    expect(peopleHoldemBluffCell(stab)).toBe('flop.bet_checked_to');
    expect(peopleHoldemBluffCell(lead)).toBe('turn.bet_first');
    expect(peopleHoldemBluffCell(raise)).toBe('river.raise');
    expect(peopleHoldemBluffShare('low', stab)).toBe(B.bounds['flop.bet_checked_to']![0]);
    expect(peopleHoldemBluffShare('high', stab)).toBe(B.bounds['flop.bet_checked_to']![1]);
    expect(peopleHoldemBluffShare('high', raise)).toBe(B.bounds['river.raise']![1]);
    for (const spot of [stab, lead, raise]) expect(peopleHoldemBluffShare(undefined, spot)).toBe(0);
    for (const v of ['low', 'high'] as const) {
      expect(
        peopleHoldemBluffShare(v, { family: 'face_raise', street: 'flop', keys: ['hu'] })
      ).toBe(0);
      expect(
        peopleHoldemBluffShare(v, { family: 'pre_first_in', street: 'preflop', keys: ['hu'] })
      ).toBe(0);
      expect(
        peopleHoldemBluffShare(v, { family: 'pre_face_open', street: 'preflop', keys: ['ring'] })
      ).toBe(0);
    }
  });
});

describe('the choice rule (peopleHoldemChoice)', () => {
  const GRID = 20_000;
  const qs = Array.from({ length: GRID }, (_, i) => (i + 0.5) / GRID);
  const rates = [
    { fold: 0, raise: 0.348 },
    { fold: 0.459, raise: 0.074 },
    { fold: 0.578, raise: 0.087 },
    { fold: 0, raise: 0.687 },
  ];
  it('with no bluff share is version 1, comparison for comparison', () => {
    for (const rate of rates)
      for (const facing of [false, true])
        for (const canWager of [false, true])
          for (const q of [
            0,
            0.01,
            rate.fold,
            0.5,
            1 - rate.raise - 1e-12,
            1 - rate.raise,
            0.999,
            1,
          ]) {
            // version 1's rule, written out as it stood on 2026-12-01
            const v1 = !facing
              ? q >= 1 - rate.raise && canWager
                ? 'wager'
                : 'pass'
              : q < rate.fold
                ? 'fold'
                : q >= 1 - rate.raise && canWager
                  ? 'wager'
                  : 'pass';
            expect(peopleHoldemChoice(q, rate, 0, facing, canWager)).toEqual({
              kind: v1,
              bluff: false,
            });
          }
  });
  it('keeps the wager share and the fold share whatever the bluff share, and bluffs with the weakest holdings', () => {
    for (const rate of rates)
      for (const facing of [false, true]) {
        if (!facing && rate.fold > 0) continue;
        for (const b of [0.043, 0.198, 0.5, 0.833]) {
          let fold = 0;
          let wager = 0;
          let bluff = 0;
          let maxBluffQ = 0;
          let minValueQ = 1;
          let minFoldQ = 1;
          for (const q of qs) {
            const c = peopleHoldemChoice(q, rate, b, facing, true);
            if (c.kind === 'fold') {
              fold++;
              minFoldQ = Math.min(minFoldQ, q);
            } else if (c.kind === 'wager') {
              wager++;
              if (c.bluff) {
                bluff++;
                maxBluffQ = Math.max(maxBluffQ, q);
              } else minValueQ = Math.min(minValueQ, q);
            }
          }
          const tag = `fold ${rate.fold} raise ${rate.raise} b ${b} facing ${facing}`;
          expect(wager / GRID, tag).toBeCloseTo(rate.raise, 3);
          expect(fold / GRID, tag).toBeCloseTo(facing ? rate.fold : 0, 3);
          expect(bluff / wager, tag).toBeCloseTo(b, 2);
          // the bluffs are the weakest holdings of all: below every fold and every value wager
          expect(maxBluffQ, tag).toBeLessThan(minValueQ);
          if (facing && rate.fold > 0) expect(maxBluffQ, tag).toBeLessThan(minFoldQ);
        }
      }
  });
  it('a seat that cannot wager does not bluff: it folds its fold share and passes the rest', () => {
    let fold = 0;
    for (const q of qs) {
      const c = peopleHoldemChoice(q, { fold: 0.459, raise: 0.074 }, 0.833, true, false);
      expect(c.kind).not.toBe('wager');
      if (c.kind === 'fold') fold++;
    }
    expect(fold / GRID).toBeCloseTo(0.459, 3);
  });
  it('when the only wager left is an all-in that merely calls, the weakest holdings fold instead of calling off', () => {
    const rate = { fold: 0.459, raise: 0.074 };
    expect(peopleHoldemChoice(0.001, rate, 0.833, true, true, true)).toEqual({
      kind: 'wager',
      bluff: true,
    });
    expect(peopleHoldemChoice(0.001, rate, 0.833, true, true, false)).toEqual({
      kind: 'fold',
      bluff: false,
    });
    // the strongest still get their chips in, as in version 1
    expect(peopleHoldemChoice(0.999, rate, 0.833, true, true, false).kind).toBe('wager');
  });
});

describe.each(['low', 'high'] as const)(
  'the people opponent bluffs (probe people-bluff-%s nlh)',
  (v) => {
    it('plays the measured frequencies in every cell it plays often, and its declared share of the wagers is its weakest holdings', async () => {
      const tally = new Map<
        string,
        { n: number; fold: number; raise: number; target: [number, number] }
      >();
      const shares = new Map<string, { wagers: number; bluffs: number; share: number }>();
      const faceRaise = { n: 0, fold: 0, expected: 0 };
      const bad: string[] = [];
      let illegal = 0;
      const note = (e: Seen) => {
        const t = tally.get(e.rate.key) ?? {
          n: 0,
          fold: 0,
          raise: 0,
          target: [e.rate.fold, e.rate.raise] as [number, number],
        };
        t.n++;
        if (e.action === 'fold') t.fold++;
        if (isWager(e)) t.raise++;
        tally.set(e.rate.key, t);
        if (!e.seat.legalActions.includes(e.action) && !(e.action === 'call' && e.seat.toCall <= 0))
          illegal++;
        if (e.spot.family === 'face_raise') {
          faceRaise.n++;
          faceRaise.expected += e.rate.fold;
          if (e.action === 'fold') faceRaise.fold++;
        }
        const cell = peopleHoldemBluffCell(e.spot);
        if (e.bluffShare !== (cell ? B.bounds[cell]![v === 'low' ? 0 : 1] : 0))
          bad.push(`${e.rate.asked}: share ${e.bluffShare}`);
        if (e.bluff && !isWager(e)) bad.push(`${e.rate.asked}: a bluff that is not a wager`);
        if (e.bluff && !(e.q < e.rate.raise * e.bluffShare))
          bad.push(`${e.rate.asked}: a bluff at rank ${e.q}`);
        if (cell && isWager(e)) {
          const s = shares.get(cell) ?? { wagers: 0, bluffs: 0, share: e.bluffShare };
          s.wagers++;
          if (e.bluff) s.bluffs++;
          shares.set(cell, s);
        }
      };
      const r2 = await run(v, 2, 3000, 11, note);
      const r6 = await run(v, 6, 1200, 12, note);
      expect(r2.illegal + r6.illegal + r2.truncated + r6.truncated + illegal).toBe(0);
      expect(bad).toEqual([]);
      const often = [...tally].filter(([, t]) => t.n >= 150);
      expect(often.length).toBeGreaterThanOrEqual(6);
      expect(often.some(([k]) => k.startsWith('unbet.'))).toBe(true);
      expect(often.some(([k]) => k.startsWith('face_bet.'))).toBe(true);
      const off: string[] = [];
      for (const [k, t] of often) {
        // three binomial standard errors of the played share plus two points for the warm-up and ties
        const tol = (p: number) => 0.02 + 3 * Math.sqrt((p * (1 - p)) / t.n);
        if (Math.abs(t.fold / t.n - t.target[0]) > tol(t.target[0]))
          off.push(
            `${k} fold ${(t.fold / t.n).toFixed(3)} vs ${t.target[0].toFixed(3)} (n ${t.n})`
          );
        if (Math.abs(t.raise / t.n - t.target[1]) > tol(t.target[1]))
          off.push(
            `${k} wager ${(t.raise / t.n).toFixed(3)} vs ${t.target[1].toFixed(3)} (n ${t.n})`
          );
      }
      expect(off).toEqual([]);
      // the played bluff share of the wagers, per bluff cell with at least 100 wagers
      const played = [...shares].filter(([, s]) => s.wagers >= 100);
      expect(played.length).toBeGreaterThanOrEqual(3);
      for (const [k, s] of played) {
        const tol = 0.04 + 3 * Math.sqrt((s.share * (1 - s.share)) / s.wagers);
        expect(
          Math.abs(s.bluffs / s.wagers - s.share),
          `${k} ${s.bluffs}/${s.wagers}`
        ).toBeLessThan(tol);
      }
      // raised (bluffs among them), the seat folds the measured fold-to-raise share of the cells it was in
      expect(faceRaise.n).toBeGreaterThanOrEqual(40);
      const p = faceRaise.expected / faceRaise.n;
      expect(Math.abs(faceRaise.fold / faceRaise.n - p)).toBeLessThan(
        0.05 + 3 * Math.sqrt((p * (1 - p)) / faceRaise.n)
      );
    }, 900_000);

    it('is the same hand for hand on one seed, and is not `people`', async () => {
      const log = (into: string[]) => (e: Seen) =>
        void into.push(`${e.rate.asked}:${e.action}:${e.amount ?? ''}`);
      const a: string[] = [];
      const b: string[] = [];
      const plain: string[] = [];
      const ra = await run(v, 2, 150, 7, log(a));
      const rb = await run(v, 2, 150, 7, log(b));
      await run(undefined, 2, 150, 7, log(plain));
      expect(a.length).toBeGreaterThan(200);
      expect(b).toEqual(a);
      expect(rb).toEqual(ra);
      expect(a).not.toEqual(plain);
    }, 300_000);
  }
);

describe('`people` itself', () => {
  it('never bluffs: no decision carries a bluff share, and every wager is from the top of the cell', async () => {
    let decisions = 0;
    const bad: string[] = [];
    await run(undefined, 2, 300, 5, (e) => {
      decisions++;
      if (e.bluffShare !== 0 || e.bluff) bad.push(`${e.rate.asked}: share ${e.bluffShare}`);
      if (isWager(e) && !(e.q >= 1 - e.rate.raise)) bad.push(`${e.rate.asked}: wager at ${e.q}`);
    });
    expect(decisions).toBeGreaterThan(300);
    expect(bad).toEqual([]);
  }, 300_000);
});
