import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit } from '../types.js';
import { withDecisionFireScope, enableBrainTelemetry } from './BrainTelemetry.js';
import { saveFastRandom, seedFastRandom } from './HorseEval.js';
import {
  OMAHA_OWN_SHOWN_RING,
  omahaBetReadLearn,
  omahaBetReadReset,
  omahaOwnRecentRecordSeed,
  omahaOwnShownRecordOf,
  omahaOwnShownRingSeed,
  type OmahaBetReadAction,
  type OmahaBetReadHand,
} from './HorseOmahaBetRead.js';
import {
  OWN_POSTERIOR_Q,
  omahaOwnRecordPosterior,
  omahaOwnRecordPosteriorAnswer,
  ownPosteriorGammaP,
  ownPosteriorGammaQuantile,
} from './HorseOmahaOwnRecordPosterior.js';
import {
  decideOwnPost,
  OWN_POST_BASE,
  OWN_POST_CALLED,
  OWN_POST_FOLDED,
  OWN_POST_ON,
  OWN_POST_READ,
  ownPostStates,
  postRecord,
  type PostRecord,
} from './HorseOmahaOwnRecordPosterior.test-support.js';

const people = (): number => 0.35;
const asPost = (r: PostRecord) => ({
  full: r.cells.map((c) => ({
    street: c.street,
    bucket: c.bucket,
    shown: c.full.shown,
    value: c.full.value,
  })),
  ring: r.ring,
});
// the regime change of 2026-12-04: a long bluff-heavy record, then 40 value-only shown bets
const TURNED_VALUE = postRecord(200, 0.5, 40, 1);
const TURNED_BLUFF = postRecord(200, 1, 40, 0);

afterEach(() => omahaBetReadReset());

describe('omahaFacingBetOwnRecordPosteriorPrices: the posterior', () => {
  it('the regularized incomplete gamma and its quantile are exact on closed forms', () => {
    for (const x of [0.1, 1, 3, 10])
      expect(ownPosteriorGammaP(1, x)).toBeCloseTo(1 - Math.exp(-x), 12);
    // P(2, x) = 1 - e^-x (1 + x)
    for (const x of [0.5, 2, 7])
      expect(ownPosteriorGammaP(2, x)).toBeCloseTo(1 - Math.exp(-x) * (1 + x), 12);
    for (const [a, b, p] of [
      [1, 1, 0.5],
      [9.3, 25, 2 / 3],
      [40, 30, 1 / 3],
      [2.5, 8, 0.9],
    ] as const) {
      const q = ownPosteriorGammaQuantile(a, b, p);
      expect(ownPosteriorGammaP(a, q * b)).toBeCloseTo(p, 9);
    }
    expect(ownPosteriorGammaQuantile(1, 1, 0.5)).toBeCloseTo(Math.LN2, 9);
  });
  it("GUARD (root cause: the 1:1 mixture band of version 1 could not leave 1): bluff-heavy older bets, then 40 value bets: the 2/3-quantile of his scale is well below 1, where version 1's band on the same bets held far less", () => {
    const p = omahaOwnRecordPosterior(asPost(TURNED_VALUE), people)!;
    expect(p.ringN).toBe(40);
    expect(p.scaleHi).toBeLessThan(0.6);
    expect(p.scale).toBeLessThan(p.scaleHi);
  });
  it('GUARD (two-way): value-only older bets, then 40 bluffs: the 1/3-quantile of his scale is well above 1', () => {
    const p = omahaOwnRecordPosterior(asPost(TURNED_BLUFF), people)!;
    expect(p.scaleLo).toBeGreaterThan(1.3);
  });
  it('a player who did not change: with a long record the scale holds 1 between its 1/3- and 2/3-quantiles; with a short one it reaches only decisions near break-even (the people prior shrinks his short record, his ring is not shrunk)', () => {
    for (const v of [0.1, 0.3, 0.5, 0.62, 0.75, 0.9]) {
      const long = omahaOwnRecordPosterior(asPost(postRecord(1000, v, 40, v)), people)!;
      expect(long.scaleLo).toBeLessThan(1);
      expect(long.scaleHi).toBeGreaterThan(1);
      const short = omahaOwnRecordPosterior(asPost(postRecord(40, v, 40, v)), people)!;
      expect(short.scaleHi).toBeGreaterThan(0.93);
      expect(short.scaleLo).toBeLessThan(1);
    }
  });
  it('thin evidence acts less: 3 value bets after a long bluff record reach only decisions within 3% of break-even', () => {
    const few = omahaOwnRecordPosterior(asPost(postRecord(200, 0.5, 3, 1)), people)!;
    const many = omahaOwnRecordPosterior(asPost(TURNED_VALUE), people)!;
    expect(few.scaleHi).toBeGreaterThan(0.97);
    expect(few.scaleHi).toBeGreaterThan(many.scaleHi + 0.3);
  });
  it('no ring bet: no posterior (nothing is re-run)', () => {
    expect(omahaOwnRecordPosterior(asPost(postRecord(200, 0.5, 0, 0)), people)).toBeNull();
  });
  it('the decision rule is the posterior probability itself: P(scale <= scaleHi) = 2/3', () => {
    const p = omahaOwnRecordPosterior(asPost(TURNED_VALUE), people)!;
    expect(ownPosteriorGammaP(p.shape, p.scaleHi * p.rAll * p.rate)).toBeCloseTo(
      OWN_POSTERIOR_Q,
      9
    );
    expect(ownPosteriorGammaP(p.shape, p.scaleLo * p.rAll * p.rate)).toBeCloseTo(
      1 - OWN_POSTERIOR_Q,
      9
    );
  });
  it('the answer moves only a decision its edge contradicts, and never raises', () => {
    expect(omahaOwnRecordPosteriorAnswer(true, false)).toBe('fold');
    expect(omahaOwnRecordPosteriorAnswer(true, true)).toBeNull();
    expect(omahaOwnRecordPosteriorAnswer(false, true)).toBe('call');
    expect(omahaOwnRecordPosteriorAnswer(false, false)).toBeNull();
    expect(omahaOwnRecordPosteriorAnswer(true, null)).toBeNull();
  });
});

describe('omahaFacingBetOwnRecordPosteriorPrices: the count-based layer the learner keeps', () => {
  const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
  const cards = (text: string): Card[] => {
    const out: Card[] = [];
    for (let i = 0; i + 1 < text.length; i += 2)
      out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]!]! });
    return out;
  };
  const board = cards('KhQs8d7c3h');
  const set = cards('KdKcAs4d2h');
  const air = cards('Js9c6h5d2s');
  const hand = (key: string, uid: string, c: Card[], at: number): OmahaBetReadHand => ({
    handKey: key,
    variant: 'plo5',
    mode: 'cash',
    actions: [
      { stage: 'preflop', userId: uid, action: 'raise', amount: 6, origin: 'player' },
      { stage: 'preflop', userId: `c-${key}`, action: 'call', amount: 6, origin: 'player' },
      { stage: 'flop', userId: `c-${key}`, action: 'check', amount: 0, origin: 'player' },
      { stage: 'flop', userId: uid, action: 'check', amount: 0, origin: 'player' },
      { stage: 'turn', userId: `c-${key}`, action: 'check', amount: 0, origin: 'player' },
      { stage: 'turn', userId: uid, action: 'check', amount: 0, origin: 'player' },
      { stage: 'river', userId: `c-${key}`, action: 'check', amount: 0, origin: 'player' },
      { stage: 'river', userId: uid, action: 'bet', amount: 8, origin: 'player' },
      { stage: 'river', userId: `c-${key}`, action: 'call', amount: 8, origin: 'player' },
    ] as OmahaBetReadAction[],
    board,
    shown: new Map([
      [uid, c],
      [`c-${key}`, cards('2c3d4h5s6c')],
    ]),
    showdown: [
      { user_id: uid, mucked: false },
      { user_id: `c-${key}`, mucked: false },
    ],
    boardCount: 1,
    speed: null,
    handTimestampMs: at,
  });
  it('GUARD (the learner writes it): every learned shown river first bet goes into his ring, newest 40 kept, in hand-time order', () => {
    for (let i = 0; i < 30; i++) omahaBetReadLearn(hand(`a${i}`, 'u1', air, 1_000_000 + i * 1000));
    for (let i = 0; i < 20; i++) omahaBetReadLearn(hand(`b${i}`, 'u1', set, 2_000_000 + i * 1000));
    const rec = omahaOwnShownRecordOf('u1', 'plo5')!;
    expect(rec.ring.length).toBe(OMAHA_OWN_SHOWN_RING);
    expect(rec.ring.every((b) => b.street === 'river')).toBe(true);
    // the oldest 10 bluffs fell out: 20 bluffs then 20 value bets
    expect(rec.ring.filter((b) => !b.value).length).toBe(20);
    expect(rec.ring.slice(20).every((b) => b.value)).toBe(true);
    for (let i = 1; i < rec.ring.length; i++)
      expect(rec.ring[i]!.atMs).toBeGreaterThanOrEqual(rec.ring[i - 1]!.atMs);
    // a hand learned late goes to its own place, and the newest 40 by hand time are kept
    omahaBetReadLearn(hand('late', 'u1', set, 1_025_500));
    const r2 = omahaOwnShownRecordOf('u1', 'plo5')!;
    expect(r2.ring.length).toBe(OMAHA_OWN_SHOWN_RING);
    for (let i = 1; i < r2.ring.length; i++)
      expect(r2.ring[i]!.atMs).toBeGreaterThanOrEqual(r2.ring[i - 1]!.atMs);
  });
  it('the seam keeps the same order and cap; a bettor with no row has no record', () => {
    omahaOwnRecentRecordSeed('u2', 'plo5', postRecord(10, 0.5, 0, 0).cells);
    omahaOwnShownRingSeed(
      'u2',
      'plo5',
      Array.from({ length: 50 }, (_, i) => ({
        street: 'turn' as const,
        bucket: 'mid' as const,
        value: i >= 25,
        atMs: 100 - i,
      }))
    );
    const r = omahaOwnShownRecordOf('u2', 'plo5')!;
    expect(r.ring.length).toBe(OMAHA_OWN_SHOWN_RING);
    expect(r.ring[0]!.atMs).toBe(61);
    expect(r.ring.filter((b) => b.value).length).toBe(15);
    expect(omahaOwnShownRecordOf('nobody', 'plo5')).toBeNull();
  });
});

describe('LAW: omahaFacingBetOwnRecordPosteriorPrices acts both ways on real states, receipts only where it changes', () => {
  enableBrainTelemetry();
  const states = ownPostStates();
  const run = (on: boolean, rec: PostRecord) =>
    states.map((s) =>
      withDecisionFireScope(() => decideOwnPost(s, on ? OWN_POST_ON : OWN_POST_BASE, true, rec))
    );
  it('GUARD: he turned value-only: calls become folds; he turned bluffer: folds become calls; no raise is produced', () => {
    for (const [rec, receipt, to] of [
      [TURNED_VALUE, OWN_POST_FOLDED, 'fold'],
      [TURNED_BLUFF, OWN_POST_CALLED, 'call'],
    ] as const) {
      const off = run(false, rec);
      const on = run(true, rec);
      let changed = 0;
      for (let i = 0; i < states.length; i++) {
        const a = off[i]!.value.action;
        const b = on[i]!.value.action;
        const fired = on[i]!.fired;
        if (a !== b) {
          changed++;
          expect(to === 'fold' ? ['fold'] : ['call', 'all_in']).toContain(b);
          expect(fired.has(receipt)).toBe(true);
        } else {
          expect(fired.has(OWN_POST_FOLDED) || fired.has(OWN_POST_CALLED)).toBe(false);
        }
        if (fired.has(OWN_POST_FOLDED) || fired.has(OWN_POST_CALLED))
          expect(fired.has(OWN_POST_READ)).toBe(true);
      }
      expect(changed).toBeGreaterThan(0);
    }
  }, 600_000);
  it('a player who did not change: no decision changes', () => {
    const rec = postRecord(200, 0.62, 40, 0.62);
    const off = run(false, rec);
    const on = run(true, rec);
    for (let i = 0; i < states.length; i++) expect(on[i]!.value.action).toBe(off[i]!.value.action);
  }, 600_000);
  it('option off: never read', () => {
    for (const r of run(false, TURNED_VALUE)) expect(r.fired.has(OWN_POST_READ)).toBe(false);
  }, 600_000);
  it('the option draws nothing from the strategy stream: the stream ends where option-off ends it', () => {
    for (const s of states.slice(0, 60)) {
      seedFastRandom(12345);
      decideOwnPost(s, OWN_POST_BASE, false, TURNED_VALUE);
      const off = saveFastRandom();
      seedFastRandom(12345);
      decideOwnPost(s, OWN_POST_ON, false, TURNED_VALUE);
      expect(saveFastRandom()).toBe(off);
    }
  }, 600_000);
});
