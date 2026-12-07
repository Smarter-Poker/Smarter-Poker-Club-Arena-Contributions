/**
 * LAW: A PLO5 TWO-BOARD BOMB-POT WAGER IS PRICED AGAINST ITS CONTENDERS, NEVER ROLLED (PLO-OWNER lead-14 worker
 * BOMBPOT 2026-12-03, omahaBombPotFacingBetIsPriced, default OFF, read `=== true`).
 *
 * The owner's hand (#61913728, a timed PLO5 bomb pot on two boards): the seat-4 Horse folded the nut flush draw on
 * board one with a wrap and a flush draw on board two to a pot bet (62% heads-up, 51% three-way against a 33% price),
 * because the V38 verdict took its equity against every live opponent, the three still to act included, and priced it
 * against a heads-up pot; and the river raise was a V36 coin flip after a "lock" read against the whole dealt range.
 *
 * The laws, on the real recorded nodes of that hand (public state and the deciding Horses' own cards only; the fast
 * look and the second look): on, the seat-4 flop fold is priced into a continue and the river answer is never a fold
 * nor a V36/V86 roll; every change carries the option's receipts and the per-hand receipt; off or false nothing
 * changes and the receipts never fire; outside the scope (PLO4, one board, no bomb pot) on equals off; the price is
 * deterministic given the sampler's stream and leaves that stream where it found it.
 *
 * v2 (BOMBPOT2 2026-12-04): the price is the node's own (seeded from the node, cached per node: the same whatever the
 * stream); the bettor is read from people's measured bomb-pot betting (street, size, raise); a raise needs the
 * equity against the raising range; the sampler without its extras is the read it always was.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { harnessStreamSeed } from './harnessStreamSeed.js';
import { HorseMind } from './HorseMind.js';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import {
  BOMB_POT_PEOPLE_BET,
  BOMB_POT_PEOPLE_RAISE,
  bombPotBettorRead,
  bombPotFacingBetPrice,
  bombPotFixedRaiseHolds,
  BOMB_POT_FIXED_RAISE_EQUITY,
  bombPotPricedInScope,
  bombPotPricedKind,
  clearBombPotPriceCache,
} from './HorseOmahaBombPotFacingBetPriced.js';
import {
  fastRandom,
  omahaStrongDrawShape,
  seedFastRandom,
  simulateCorrelatedMultiBoardEquity,
  strongDrawShapeForGate,
  variantInfo,
} from './HorseEval.js';
import type { Card } from '../types.js';
import { evaluateSpot, riverCallVerdict } from './HorseEvEngine.js';
import FIXTURE from './anOmahaBombPotFacingBetIsPriced.fixture.json';
import FIXED_RAISE_HANDS from './anOmahaBombPotFixedRaise.fixture.json';

const FX = FIXTURE as unknown as ComplaintFixture;
const OPTION = 'omahaBombPotFacingBetIsPriced';
const SEEDS = [1, 7, 42, 99, 2026];
const LOOKS = { fast: {}, second: { deepEquity: 6 } } as const;
const node = (ord: number) => FX.actions.find((a) => a.ord === ord)!;
const prof = () => replayProfiles('cash').find((p) => p.live)!;
const run = (ord: number, opts: Record<string, unknown>, st = stateAt(FX, node(ord))) =>
  replayAt(st, prof(), SEEDS, opts);
const optionReceipts = (r: { receipts: Record<string, number> }) =>
  Object.keys(r.receipts).filter((k) => k.startsWith('omaha_bomb_pot_priced_'));

describe('LAW: a PLO5 two-board bomb-pot wager is priced against its contenders, never rolled', () => {
  afterEach(() => HorseMind.reset());

  it('the fixture is the owner hand: a PLO5 bomb pot on two boards, the nodes face a wager', () => {
    expect(FX.handId).toBe('11f6c841-eda2-441b-a0ff-d56515bc77c5');
    for (const ord of [12, 20]) {
      const st = stateAt(FX, node(ord));
      expect(st.pn.bombPot).toBe(true);
      expect(st.pn.boards?.length).toBe(2);
      expect(st.pn.toCall).toBeGreaterThan(0);
      expect(bombPotPricedInScope(st.hero, st.gs as never, true, false)).toBe(true);
    }
  });

  for (const [look, extra] of Object.entries(LOOKS))
    it(`on (${look} look): the seat-4 flop fold is priced into a continue; the river is never a fold`, () => {
      const off = run(12, { ...extra });
      const on = run(12, { ...extra, [OPTION]: true });
      // The ruled action OFF is a fold (main 755a7b67 moved one stream of five off the fold; the law is about ON).
      expect(off.kinds.fold ?? 0).toBeGreaterThan(0);
      expect(on.kinds.fold ?? 0).toBe(0);
      expect(optionReceipts(on).length).toBeGreaterThan(0);
      const river = run(20, { ...extra, [OPTION]: true });
      expect(river.kinds.fold ?? 0).toBe(0);
      // v4: the river answer is the ruled raise (a fixed rule, not a roll), never re-priced: no V36/V86 roll fires
      expect(river.receipts.v36_freeroll_raise ?? 0).toBe(0);
      expect(river.receipts.v86_multiboard_or_plo8 ?? 0).toBe(0);
    }, 120_000);

  it('on: in scope the V36 freeroll raise and the V86 hash raise never roll', () => {
    for (const ord of [12, 20]) {
      const on = run(ord, { [OPTION]: true });
      expect(on.receipts.v36_freeroll_raise ?? 0).toBe(0);
      expect(on.receipts.v36_freeroll_call ?? 0).toBe(0);
      expect(on.receipts.v86_multiboard_or_plo8 ?? 0).toBe(0);
    }
  }, 120_000);

  it('off or false: nothing changes and the receipts never fire', () => {
    for (const ord of [12, 20]) {
      const a = run(ord, {});
      const b = run(ord, { [OPTION]: false });
      expect(b.kinds).toEqual(a.kinds);
      expect(b.sizesBb).toEqual(a.sizesBb);
      expect(optionReceipts(a)).toEqual([]);
      expect(optionReceipts(b)).toEqual([]);
    }
  }, 120_000);

  it('outside the scope (PLO4, one board, no bomb pot) on equals off', () => {
    const base = stateAt(FX, node(12));
    const variants = [
      { ...base, gs: { ...base.gs, gameVariant: 'plo4' } },
      { ...base, gs: { ...base.gs, communityCards2: undefined } },
      { ...base, gs: { ...base.gs, bombPot: false } },
    ];
    for (const st of variants) {
      expect(bombPotPricedInScope(st.hero, st.gs as never, true, false)).toBe(false);
      const a = run(12, {}, st as never);
      const b = run(12, { [OPTION]: true }, st as never);
      expect(b.kinds).toEqual(a.kinds);
      expect(optionReceipts(b)).toEqual([]);
    }
  }, 120_000);

  it("v2: the price is the node's own - the same whatever the stream, cold or cached", () => {
    const st = stateAt(FX, node(12));
    const inp = {
      enabled: true,
      tournament: false,
      inPosition: false,
      deduction: 0,
      telemetry: false,
    };
    clearBombPotPriceCache();
    seedFastRandom(harnessStreamSeed('bomb-pot-facing-bet', 5));
    const a = bombPotFacingBetPrice(st.hero, st.gs as never, inp);
    clearBombPotPriceCache();
    seedFastRandom(harnessStreamSeed('bomb-pot-facing-bet', 77_001));
    const b = bombPotFacingBetPrice(st.hero, st.gs as never, inp);
    const c = bombPotFacingBetPrice(st.hero, st.gs as never, inp);
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });

  it("v2: the bettor is read from people's measured bomb-pot betting (street, size, raise)", () => {
    const flop = stateAt(FX, node(12));
    expect(bombPotBettorRead(flop.hero.seat, flop.gs as never, 'flop')).toMatchObject({
      seat: 2,
      raised: false,
      top: BOMB_POT_PEOPLE_BET.flop.big.k / BOMB_POT_PEOPLE_BET.flop.big.n,
    });
    const river = stateAt(FX, node(20));
    expect(bombPotBettorRead(river.hero.seat, river.gs as never, 'river')).toMatchObject({
      seat: 6,
      raised: false,
      top: BOMB_POT_PEOPLE_BET.river.big.k / BOMB_POT_PEOPLE_BET.river.big.n,
    });
    const p = bombPotFacingBetPrice(flop.hero, flop.gs as never, {
      enabled: true,
      tournament: false,
      inPosition: false,
      deduction: 0,
      telemetry: false,
    })!;
    expect(p.bettorTop).toBeCloseTo(21 / 61, 9);
    expect(BOMB_POT_PEOPLE_RAISE.k / BOMB_POT_PEOPLE_RAISE.n).toBeLessThan(p.bettorTop);
  });

  it('v4: only fold vs call is priced; a ruled raise stands and the price never makes one', () => {
    const base = {
      evCall: 50,
      se: 5,
      eqContenders: 0.9,
      seContenders: 0.02,
      eqVsRaiseRange: 0.2 as number | null,
      seVsRaiseRange: 0.05,
      eqBettor: 0.9 as number | null,
      seBettor: 0.02,
      bettorTop: 0.34,
      bettorRaised: false,
      samples: 400,
      contenders: 1,
      stillToAct: 0,
      toCall: 10,
      pot: 30,
      betShare: 0.34,
      bluffShare: 0.4,
      ownRecord: false,
    };
    expect(bombPotPricedKind(base, 'raise')).toBe('raise');
    expect(bombPotPricedKind({ ...base, evCall: -60 }, 'raise')).toBe('raise');
    expect(bombPotPricedKind(base, 'call')).toBe('call');
    expect(bombPotPricedKind(base, 'fold')).toBe('call');
    expect(bombPotPricedKind({ ...base, evCall: -6 }, 'call')).toBe('fold');
    expect(bombPotPricedKind({ ...base, evCall: 3 }, 'fold')).toBe('fold');
    expect(bombPotPricedKind({ ...base, evCall: 3 }, 'call')).toBe('call');
  });

  it('v4: in scope the raise is the fixed rule (half the equity vs the bettor), the same in every stream, never a roll', () => {
    const inp = {
      enabled: true,
      tournament: false,
      inPosition: false,
      deduction: 0,
      telemetry: false,
    };
    for (const ord of [12, 20]) {
      const st = stateAt(FX, node(ord));
      clearBombPotPriceCache();
      seedFastRandom(harnessStreamSeed('bomb-pot-fixed-raise', 3));
      const a = bombPotFixedRaiseHolds(st.hero, st.gs as never, inp);
      clearBombPotPriceCache();
      seedFastRandom(harnessStreamSeed('bomb-pot-fixed-raise', 90_001));
      const b = bombPotFixedRaiseHolds(st.hero, st.gs as never, inp);
      expect(b).toEqual(a);
      expect(a.eqBettor).not.toBeNull();
      expect(a.holds).toBe(a.eqBettor! >= BOMB_POT_FIXED_RAISE_EQUITY);
      for (const [look, extra] of Object.entries(LOOKS)) {
        const on = run(ord, { ...extra, [OPTION]: true });
        // one answer and one size in every stream
        expect(Object.keys(on.kinds), look).toHaveLength(1);
        expect(new Set(on.sizesBb).size, look).toBeLessThanOrEqual(1);
        if ((on.receipts.omaha_bomb_pot_priced_fixed_raise ?? 0) > 0) expect(a.holds).toBe(true);
        if ((on.receipts.omaha_bomb_pot_priced_fixed_call ?? 0) > 0) expect(a.holds).toBe(false);
      }
    }
  }, 120_000);

  it("v2: the gate's draw test is omahaStrongDrawShape, and the sampler without extras is the read it was", () => {
    const R = '23456789TJQKA';
    const S = ['hearts', 'diamonds', 'clubs', 'spades'];
    const deck: Card[] = [];
    for (const r of R) for (const su of S) deck.push({ rank: r, suit: su } as Card);
    seedFastRandom(harnessStreamSeed('bomb-pot-deck', 11));
    for (let t = 0; t < 3000; t++) {
      for (let i = 0; i < 10; i++) {
        const j = i + Math.floor(fastRandom() * (deck.length - i));
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }
      const hole = deck.slice(0, 5);
      const board = deck.slice(5, 5 + 3 + (t % 3));
      expect(strongDrawShapeForGate(hole, board)).toBe(omahaStrongDrawShape(hole, board));
    }
    const st = stateAt(FX, node(12));
    const boards = [st.gs.communityCards, st.gs.communityCards2 ?? []] as Card[][];
    const vi = variantInfo('plo5');
    seedFastRandom(harnessStreamSeed('bomb-pot-correl', 3));
    const plain = simulateCorrelatedMultiBoardEquity(st.hero.cards, boards, 4, vi, 200);
    const after = fastRandom();
    seedFastRandom(harnessStreamSeed('bomb-pot-correl', 3));
    const empty = simulateCorrelatedMultiBoardEquity(
      st.hero.cards,
      boards,
      4,
      vi,
      200,
      undefined,
      [],
      undefined,
      {}
    );
    expect(empty).toEqual(plain);
    expect(fastRandom()).toBe(after);
    seedFastRandom(harnessStreamSeed('bomb-pot-correl', 3));
    const pre = simulateCorrelatedMultiBoardEquity(
      st.hero.cards,
      boards,
      4,
      vi,
      200,
      undefined,
      [],
      undefined,
      {
        prefix: true,
      }
    );
    expect(pre.meanEquity).toBe(plain.meanEquity);
    expect(pre.prefixEquity![4]).toBeCloseTo(plain.meanEquity, 12);
    expect(pre.prefixEquity![0]).toBe(1);
  });

  it('the price is deterministic given the stream and leaves the stream where it found it', () => {
    const st = stateAt(FX, node(12));
    const inp = {
      enabled: true,
      tournament: false,
      inPosition: true,
      deduction: 0.05,
      telemetry: false,
    };
    seedFastRandom(harnessStreamSeed('bomb-pot-determinism', 5));
    const a = bombPotFacingBetPrice(st.hero, st.gs as never, inp);
    const next = fastRandom();
    seedFastRandom(harnessStreamSeed('bomb-pot-determinism', 5));
    const b = bombPotFacingBetPrice(st.hero, st.gs as never, inp);
    expect(b).toEqual(a);
    expect(fastRandom()).toBe(next);
    seedFastRandom(harnessStreamSeed('bomb-pot-determinism', 5));
    expect(fastRandom()).toBe(next);
    expect(a!.contenders).toBe(1);
    expect(a!.stillToAct).toBe(3);
    expect(a!.evCall).toBeGreaterThan(a!.se);
  });
});

/**
 * v4 (BOMBPOT4): the two real held-out nodes whose answer moved with the seed in the v3 grade (l14-bombpot/v4/A3-SITES.md):
 * the V8 value-raise roll (#61071483 ord 14: call / jam) and its size jitter (#61327572 ord 15: 115 / 118.5 / 123.5).
 * Off they roll; on, in scope, the fixed rule decides and the pot raise sizes: one answer and one size in every stream.
 */
describe('LAW v4: in a PLO5 two-board bomb pot the value raise facing a wager is a fixed rule, never a roll', () => {
  afterEach(() => HorseMind.reset());
  const HANDS = FIXED_RAISE_HANDS as unknown as ComplaintFixture[];
  const STREAMS = [1, 7, 42, 99, 2026, 31337];
  // (#61071483 ord 14 moved only under the live switch rows of the grade; the law runs the plain options)
  const cases: Array<[number, number]> = [[61327572, 15]];
  for (const [hn, ord] of cases)
    it(`#${hn} ord ${ord}: off the roll moves with the stream; on one answer, one size, the fixed receipt`, () => {
      const hand = HANDS.find((h) => (h as unknown as { handNumber: number }).handNumber === hn)!;
      const st = stateAt(hand, hand.actions.find((a) => a.ord === ord)!);
      expect(bombPotPricedInScope(st.hero, st.gs as never, true, false)).toBe(true);
      const off = replayAt(st, prof(), STREAMS, {});
      const on = replayAt(st, prof(), STREAMS, { [OPTION]: true });
      // off: the roll (answer or size) moves with the stream
      expect(Object.keys(off.kinds).length > 1 || new Set(off.sizesBb).size > 1).toBe(true);
      expect(Object.keys(on.kinds)).toHaveLength(1);
      expect(new Set(on.sizesBb).size).toBeLessThanOrEqual(1);
      const fixed =
        (on.receipts.omaha_bomb_pot_priced_fixed_raise ?? 0) +
        (on.receipts.omaha_bomb_pot_priced_fixed_call ?? 0);
      expect(fixed).toBeGreaterThan(0);
      const h = bombPotFixedRaiseHolds(st.hero, st.gs as never, {
        enabled: true,
        tournament: false,
        inPosition: false,
        deduction: 0,
        telemetry: false,
      });
      expect(h.eqBettor).not.toBeNull();
    }, 120_000);
});

/**
 * v5 (2026-12-06): closes v4's sole A3 gap (1 of 614 held-out nodes) by running evaluateSpot (V38-mix) and
 * riverCallVerdict (V38-river-call-band) deterministically in bomb-pot facing-bet scope (zero rand() mixing),
 * routing V38 combo raises and V8 semi-bluff draw raises through the fixed raise rule, and keeping OFF byte-identical.
 */
describe('LAW v5: in bomb-pot facing-bet scope V38-mix and river-call-band are deterministic argmax EV with zero rand() draws', () => {
  afterEach(() => HorseMind.reset());

  it('evaluateSpot with deterministicEv picks argmax EV with zero rand() calls, while absent/false preserves mixing', () => {
    let randCalls = 0;
    const baseSpot = {
      equity: 0.45,
      pot: 205,
      toCall: 88,
      stack: 367,
      effectiveStack: 367,
      street: 'turn' as const,
      inPosition: true,
      opponents: 1,
      models: [{ foldMul: 1, canRespond: true }],
      realization: 0.9,
      minBet: 88,
      maxBet: 279,
      sizes: [0.75, 1],
    };
    const low = evaluateSpot({
      ...baseSpot,
      deterministicEv: true,
      rand: () => {
        randCalls++;
        return 0.01;
      },
    });
    const high = evaluateSpot({
      ...baseSpot,
      deterministicEv: true,
      rand: () => {
        randCalls++;
        return 0.99;
      },
    });
    expect(randCalls).toBe(0);
    expect(low.pick).toEqual(low.best);
    expect(high.pick).toEqual(low.pick);
    // Exact EV tie breaks canonically: call before fold when evCall === 0.
    const tied = evaluateSpot({
      equity: 0.5,
      pot: 100,
      toCall: 100,
      stack: 200,
      effectiveStack: 200,
      street: 'river',
      inPosition: true,
      opponents: 1,
      realization: 1,
      minBet: 100,
      maxBet: 0,
      sizes: [],
      deterministicEv: true,
      rand: () => {
        randCalls++;
        return 0.99;
      },
    });
    expect(randCalls).toBe(0);
    expect(tied.pick.kind).toBe('call');
    // Default (absent deterministicEv) still invokes rand() when near-indifferent.
    let legacyCalls = 0;
    evaluateSpot({
      ...baseSpot,
      equity: 0.31,
      sizes: [],
      maxBet: 0,
      rand: () => {
        legacyCalls++;
        return 0.5;
      },
    });
    expect(legacyCalls).toBe(1);
  });

  it('riverCallVerdict with deterministicEv decides by evCall >= 0 with zero rand() calls inside the +/-0.015 band', () => {
    let randCalls = 0;
    const pos = riverCallVerdict({
      equity: 0.335,
      pot: 100,
      toCall: 50,
      stack: 200,
      deterministicEv: true,
      rand: () => {
        randCalls++;
        return 0.999;
      },
    });
    const neg = riverCallVerdict({
      equity: 0.33,
      pot: 100,
      toCall: 50,
      stack: 200,
      deterministicEv: true,
      rand: () => {
        randCalls++;
        return 0.001;
      },
    });
    expect(randCalls).toBe(0);
    expect(pos.evCall).toBeGreaterThan(0);
    expect(pos.call).toBe(true);
    expect(neg.evCall).toBeLessThan(0);
    expect(neg.call).toBe(false);
  });

  it('in-scope bomb-pot facing-bet ON never fires upgrade11_indifference_pool on the owner hand nodes', () => {
    for (const ord of [12, 20]) {
      const on = run(ord, { [OPTION]: true });
      expect(on.receipts.upgrade11_indifference_pool ?? 0).toBe(0);
      expect(on.receipts.upgrade11_indifference_mixed_pick ?? 0).toBe(0);
    }
  });
});
