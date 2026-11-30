/**
 * LAW: THE TURN RANGE PROTECTION IS PRICED (PLO-OWNER lead-11 lane l11-river 2026-11-29, omahaStrongHandCheckIsPriced v2,
 * HorseOmahaStrongHandCheckRange.ts). In PLO4/PLO5 cash on the turn, heads-up in a single-raised pot with nothing to
 * call, a final value bet is priced beside the check with each branch's river on people's measured play; the check is
 * taken only when EV(check) > EV(bet) (Phi of the difference over its error is reported). Off is identical to absent, no record is people exactly,
 * his own record moves the rates as an odds ratio (always a rate), a change is only bet -> check, the draw is a hash
 * (no random stream), nothing outside the spot is touched, and the source carries no identity and no clamp.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Card, CardRank, HorseDecision, SeatPlayer } from '../types.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind, OmahaLifetimeStreetRecordMemory } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import {
  OMAHA_STRONG_HAND_CHECK_BLUFF_SHRINK,
  OMAHA_STRONG_HAND_CHECK_PEOPLE,
  OMAHA_STRONG_HAND_CHECK_RECORD_PRIOR_OPPS,
  omahaStrongHandCheckBluffShareAt,
  omahaStrongHandCheckPeopleBluffShare,
  omahaStrongHandCheckPhi,
  omahaStrongHandCheckRange,
  omahaStrongHandCheckRangeRule,
  omahaStrongHandCheckRangeSpot,
  omahaStrongHandCheckRateOf,
  omahaStrongHandCheckRecordRatio,
} from './HorseOmahaStrongHandCheckRange.js';

const SUIT: Record<string, Card['suit']> = {
  h: 'hearts',
  d: 'diamonds',
  c: 'clubs',
  s: 'spades',
} as Record<string, Card['suit']>;
function cards(text: string): Card[] {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push({ rank: text[i] as CardRank, suit: SUIT[text[i + 1]] });
  return out;
}
const VILLAIN = '10000000-0000-4000-8000-00000000rv11';
const TIMING_KEYS = new Set(['latencyMs', 'elapsedMs', 'simulationMs', 'policyMs', 'thinkTime']);
interface Spot {
  hero: SeatPlayer;
  gs: HorseGameStateV2;
}
/**
 * Heads-up turn. `ip`: the hero (seat 2) acts after the villain checked; else the hero (seat 1) is first to act.
 * `raises`: preflop raises (1 = single-raised). `facing` > 0: the villain bet that much on this street.
 */
function spot(
  variant: string,
  hole: string,
  board: string,
  o: {
    ip?: boolean;
    raises?: number;
    facing?: number;
    stage?: 'turn' | 'river' | 'flop';
    mode?: string;
  } = {}
): Spot {
  const ip = o.ip === true;
  const raises = o.raises ?? 1;
  const facing = o.facing ?? 0;
  const stage = o.stage ?? 'turn';
  const pre = 15;
  const pot0 = 60;
  const heroSeat = ip ? 2 : 1;
  const vilSeat = ip ? 1 : 2;
  const mk = (seat: number, me: boolean): SeatPlayer =>
    ({
      seat,
      user_id: me ? 'hero' : VILLAIN,
      username: me ? 'h' : 'v',
      stack: me ? 370 : 370 - facing,
      bet: me ? 0 : facing,
      totalInvested: me ? 30 : 30 + facing,
      cards: me ? cards(hole) : [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: me,
    }) as SeatPlayer;
  const players = [mk(1, heroSeat === 1), mk(2, heroSeat === 2)];
  const history: Array<Record<string, unknown>> = [];
  if (raises === 0)
    history.push(
      { stage: 'preflop', seat: 2, userId: 'x', action: 'call', amount: 1 },
      { stage: 'preflop', seat: 1, userId: 'x', action: 'check', amount: 0 }
    );
  for (let r = 0; r < raises; r++)
    history.push({
      stage: 'preflop',
      seat: r % 2 ? 1 : 2,
      userId: 'x',
      action: 'raise',
      amount: pre,
    });
  if (raises > 0)
    history.push({
      stage: 'preflop',
      seat: raises % 2 ? 1 : 2,
      userId: 'x',
      action: 'call',
      amount: pre,
    });
  history.push(
    { stage: 'flop', seat: 1, userId: 'x', action: 'bet', amount: pre },
    { stage: 'flop', seat: 2, userId: 'x', action: 'call', amount: pre }
  );
  if (stage === 'river')
    history.push(
      { stage: 'turn', seat: 1, userId: 'x', action: 'check', amount: 0 },
      { stage: 'turn', seat: 2, userId: 'x', action: 'check', amount: 0 }
    );
  if (ip && stage !== 'flop')
    history.push({ stage, seat: vilSeat, userId: VILLAIN, action: 'check', amount: 0 });
  if (facing > 0)
    history.push({ stage, seat: vilSeat, userId: VILLAIN, action: 'bet', amount: facing });
  const n = stage === 'flop' ? 3 : stage === 'turn' ? 4 : 5;
  const gs = {
    players,
    communityCards: cards(board).slice(0, n),
    pot: pot0 + facing,
    currentBet: facing,
    toCall: facing,
    minRaiseTo: facing > 0 ? facing * 2 : 2,
    maxRaiseTo: facing > 0 ? Math.min(370, pot0 + 3 * facing) : pot0,
    legalActions: facing > 0 ? ['fold', 'call', 'raise', 'all_in'] : ['check', 'bet', 'all_in'],
    stage,
    gameVariant: variant,
    bettingStructure: 'pot_limit',
    gameMode: o.mode ?? 'cash',
    bigBlind: 2,
    dealerSeat: 2,
    actionHistory: history.map((a, k) => ({ ...a, timestamp: k })),
  };
  return { hero: players[heroSeat - 1], gs: gs as unknown as HorseGameStateV2 };
}
const BOARD = 'Ah7d2c9s3h';
const SET = 'AsAd8c6hKd';
const TWO = 'Ac7s5d4hJc';
const WEAK = 'KsQdJc8h6d';
const HANDS = [SET, TWO, WEAK];
const IN: Spot[] = HANDS.flatMap((h) => [
  spot('plo5', h, BOARD),
  spot('plo5', h, BOARD, { ip: true }),
  spot('plo4', h.slice(0, 8), BOARD),
  spot('plo4', h.slice(0, 8), BOARD, { ip: true }),
]);
const OUT: Spot[] = HANDS.flatMap((h) => [
  spot('plo5', h, BOARD, { stage: 'river' }),
  spot('plo5', h, BOARD, { stage: 'flop' }),
  spot('plo5', h, BOARD, { facing: 40 }),
  spot('plo5', h, BOARD, { raises: 0 }),
  spot('plo5', h, BOARD, { raises: 2 }),
]);
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const bet = (amount: number): HorseDecision => ({ action: 'bet', amount, thinkTime: 1 });
function bettor(): OmahaLifetimeStreetRecordMemory {
  const m = new OmahaLifetimeStreetRecordMemory();
  for (const game of ['plo4', 'plo5', 'plo6'])
    for (const street of ['flop', 'turn', 'river'])
      for (const players of ['hu', 'mw'] as const)
        for (let i = 0; i < 400; i++) m.note(VILLAIN, game, street, players, true);
  return m;
}
function decide(s: Spot, opts: Record<string, unknown>, seed: number): string {
  const c = copy(s);
  seedFastRandom(seed * 7919 + 33);
  HorseMind.reset();
  const d = HorseLogic.decide(c.hero, c.gs as never, 'balanced', {}, {
    observeMind: false,
    omahaFacingBetEv: true,
    ...opts,
  } as never);
  return JSON.stringify(d, (k, v) => (TIMING_KEYS.has(k) ? 0 : v));
}
afterEach(() => {
  HorseMind.setOmahaLifetimeStreetRecordProvider(null);
  HorseMind.reset();
  vi.restoreAllMocks();
});

describe('omahaStrongHandCheckIsPriced v2: the spot and the price', () => {
  it('1. the spot: heads-up single-raised turn with nothing to call, both positions; nothing else', () => {
    for (const s of IN) {
      const sp = omahaStrongHandCheckRangeSpot(s.hero, s.gs);
      expect(sp).not.toBeNull();
      expect(sp!.inPosition).toBe(s.hero.seat === 2);
    }
    for (const s of OUT) expect(omahaStrongHandCheckRangeSpot(s.hero, s.gs)).toBeNull();
    const six = spot('plo5', SET, BOARD);
    six.gs.gameVariant = 'plo6';
    six.hero.cards = cards(SET + '2d');
    expect(omahaStrongHandCheckRangeSpot(six.hero, six.gs)).toBeNull();
    const tour = spot('plo5', SET, BOARD, { mode: 'tournament' });
    expect(omahaStrongHandCheckRangeSpot(tour.hero, tour.gs)).toBeNull();
  });

  it('2. off, or a decision that is not a bet: the same object; outside the spot: the same object', () => {
    for (const s of IN) {
      const d = bet(40);
      expect(omahaStrongHandCheckRangeRule(d, s.hero, s.gs, false, 0.05, () => null).decision).toBe(
        d
      );
      const chk: HorseDecision = { action: 'check', thinkTime: 1 };
      expect(
        omahaStrongHandCheckRangeRule(chk, s.hero, s.gs, true, 0.05, () => null).decision
      ).toBe(chk);
    }
    for (const s of OUT) {
      const d = bet(40);
      expect(omahaStrongHandCheckRangeRule(d, s.hero, s.gs, true, 0.05, () => null).decision).toBe(
        d
      );
    }
  });

  it('3. no record: people exactly; the bluff share is people shown air shrunk to z / (1 + 2z) by k', () => {
    for (const v of ['plo4', 'plo5'] as const) {
      const P = OMAHA_STRONG_HAND_CHECK_PEOPLE[v];
      expect(omahaStrongHandCheckRecordRatio(P.riverUnopened.rate, null)).toEqual({
        ratio: 1,
        weight: 0,
        n: 0,
      });
      expect(
        omahaStrongHandCheckRecordRatio(P.riverUnopened.rate, { bets: 0, opps: 0 }).ratio
      ).toBe(1);
      for (const c of [P.riverChecked, P.riverCalled, P.turnStab]) {
        const eq = c.size / (1 + 2 * c.size);
        const k = OMAHA_STRONG_HAND_CHECK_BLUFF_SHRINK;
        expect(omahaStrongHandCheckPeopleBluffShare(c)).toBeCloseTo(
          (c.air + k * eq) / (c.shown + k),
          12
        );
        expect(omahaStrongHandCheckRateOf(c.rate, 1)).toBeCloseTo(c.rate, 12);
      }
    }
  });

  it('4. his record moves the rate as an odds ratio by n / (n + k): always a rate, monotone in his bets', () => {
    const pop = OMAHA_STRONG_HAND_CHECK_PEOPLE.plo5.riverUnopened.rate;
    const k = OMAHA_STRONG_HAND_CHECK_RECORD_PRIOR_OPPS;
    let last = -1;
    for (const bets of [0, 10, 50, 100, 200, 400]) {
      const r = omahaStrongHandCheckRecordRatio(pop, { bets, opps: 400 });
      expect(r.weight).toBeCloseTo(400 / (400 + k), 12);
      const his = (bets + k * pop) / (400 + k);
      expect(r.ratio).toBeCloseTo(his / (1 - his) / (pop / (1 - pop)), 10);
      for (const p of [0.01, 0.3, 0.9, 0.999]) {
        const x = omahaStrongHandCheckRateOf(p, r.ratio);
        expect(x).toBeGreaterThan(0);
        expect(x).toBeLessThan(1);
      }
      expect(r.ratio).toBeGreaterThan(last);
      last = r.ratio;
    }
    // above people's rate his extra bets are non-value; below it his bets are value in proportion
    const q0 = 0.2;
    expect(omahaStrongHandCheckBluffShareAt(0.3, 0.3, q0)).toBeCloseTo(q0, 12);
    expect(omahaStrongHandCheckBluffShareAt(0.6, 0.3, q0)).toBeCloseTo(1 - (0.3 * 0.8) / 0.6, 12);
    expect(omahaStrongHandCheckBluffShareAt(0.15, 0.3, q0)).toBeCloseTo(0.1, 12);
    expect(omahaStrongHandCheckBluffShareAt(1, 0.3, q0)).toBeLessThan(1);
  });

  it('5. the check is taken only when EV(check) > EV(bet), and only for a value bet; Phi(dEV / error) is reported', () => {
    expect(omahaStrongHandCheckPhi(0)).toBeCloseTo(0.5, 7);
    expect(omahaStrongHandCheckPhi(1.959964)).toBeCloseTo(0.975, 4);
    expect(omahaStrongHandCheckPhi(-1.959964)).toBeCloseTo(0.025, 4);
    let priced = 0;
    for (const s of IN) {
      const sp = omahaStrongHandCheckRangeSpot(s.hero, s.gs)!;
      const v = omahaStrongHandCheckRange(s.hero, s.gs, sp, 40, 0.05, null, null, 0.5);
      if (!v) continue;
      priced++;
      expect(v.error).toBeGreaterThan(0);
      expect(v.pCheck).toBeCloseTo(omahaStrongHandCheckPhi((v.evCheck - v.evBet) / v.error), 1);
      const own = omahaStrongHandCheckRange(s.hero, s.gs, sp, 40, 0.05, null, null)!;
      expect(own.action).toBe(own.value && own.evCheck > own.evBet ? 'check' : 'bet');
      const never = omahaStrongHandCheckRange(s.hero, s.gs, sp, 40, 0.05, null, null, 1);
      expect(never!.action).toBe('bet');
      const always = omahaStrongHandCheckRange(s.hero, s.gs, sp, 40, 0.05, null, null, -1);
      expect(always!.action).toBe(always!.value ? 'check' : 'bet');
    }
    expect(priced).toBeGreaterThan(0);
  });

  it('6. a frequent river bettor: both rivers meet more bets and more bluffs (his record is line-blind), so each river term rises', () => {
    let priced = 0;
    for (const s of IN) {
      const sp = omahaStrongHandCheckRangeSpot(s.hero, s.gs)!;
      const pop = omahaStrongHandCheckRange(s.hero, s.gs, sp, 40, 0.05, null, null, 0.5);
      const hot = omahaStrongHandCheckRange(
        s.hero,
        s.gs,
        sp,
        40,
        0.05,
        { bets: 400, opps: 400 },
        null,
        0.5
      );
      if (!pop || !hot || !pop.value) continue;
      priced++;
      expect(pop.ratio).toBe(1);
      expect(hot.ratio).toBeGreaterThan(1);
      expect(hot.riverCheck).toBeGreaterThan(pop.riverCheck);
      expect(hot.riverBet).toBeGreaterThan(pop.riverBet);
    }
    expect(priced).toBeGreaterThan(0);
  });

  it('6b. his fold record moves the bet side: a player who never folds is bet into, a folder is checked to more', () => {
    let priced = 0;
    for (const s of IN) {
      const sp = omahaStrongHandCheckRangeSpot(s.hero, s.gs)!;
      const none = { foldSmall: { folds: 0, opps: 400 }, foldBig: { folds: 0, opps: 400 } };
      const all = { foldSmall: { folds: 400, opps: 400 }, foldBig: { folds: 400, opps: 400 } };
      const pop = omahaStrongHandCheckRange(s.hero, s.gs, sp, 40, 0.05, null, null, 0.5);
      const station = omahaStrongHandCheckRange(s.hero, s.gs, sp, 40, 0.05, null, null, 0.5, {
        turn: none,
        river: none,
      });
      const nit = omahaStrongHandCheckRange(s.hero, s.gs, sp, 40, 0.05, null, null, 0.5, {
        turn: all,
        river: all,
      });
      if (!pop || !station || !nit || !pop.value) continue;
      priced++;
      expect(pop.foldTurnRatio).toBe(1);
      expect(station.foldTurnRatio).toBeLessThan(1);
      expect(nit.foldTurnRatio).toBeGreaterThan(1);
      expect(station.evCheck - station.evBet).toBeLessThan(pop.evCheck - pop.evBet);
    }
    expect(priced).toBeGreaterThan(0);
  });

  it('7. a change is only bet -> check, deterministic, the amount removed', () => {
    for (const s of IN)
      for (const rec of [null, { bets: 400, opps: 400 }]) {
        const d = bet(40);
        const a = omahaStrongHandCheckRangeRule(d, s.hero, s.gs, true, 0.05, () => rec);
        const b = omahaStrongHandCheckRangeRule(d, s.hero, s.gs, true, 0.05, () => rec);
        expect(JSON.stringify(a.decision)).toBe(JSON.stringify(b.decision));
        if (a.changed) {
          expect(a.decision.action).toBe('check');
          expect(a.decision.amount).toBeUndefined();
        } else expect(a.decision).toBe(d);
      }
  });

  it('8. the people table: rates are rates, the curve is sorted, the provenance hashes are stated', () => {
    for (const v of ['plo4', 'plo5'] as const) {
      const P = OMAHA_STRONG_HAND_CHECK_PEOPLE[v];
      for (const x of [P.turnStab, P.riverChecked, P.riverCalled, P.riverUnopened]) {
        expect(x.rate).toBeGreaterThan(0);
        expect(x.rate).toBeLessThan(1);
        expect(x.n).toBeGreaterThan(100);
      }
      for (const c of [P.turnAnswer, P.riverAnswer])
        for (let i = 1; i < c.length; i++) expect(c[i].share).toBeGreaterThan(c[i - 1].share);
    }
    const src = readFileSync(
      new URL('./HorseOmahaStrongHandCheckRange.ts', import.meta.url),
      'utf8'
    );
    expect(src).toMatch(/OMAHA_STRONG_HAND_CHECK_PEOPLE_SHA256 =\s*'[0-9a-f]{64}'/);
    expect(src).toMatch(/OMAHA_STRONG_HAND_CHECK_PEOPLE_RECORD_SHA256 =\s*'[0-9a-f]{64}'/);
  });

  it('9. source law: no identity, no random stream, no clamp', () => {
    const src = readFileSync(
      new URL('./HorseOmahaStrongHandCheckRange.ts', import.meta.url),
      'utf8'
    );
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    for (const banned of [
      'is_horse',
      'isHorse',
      'person',
      'username',
      'user_id',
      'Math.random',
      'clamp(',
    ])
      expect(code.includes(banned), banned).toBe(false);
  });
});

describe('omahaStrongHandCheckIsPriced v2: decision level', () => {
  const ON = { omahaStrongHandCheckIsPriced: true };
  it('10. off is identical to absent with a heavy record, and never reads it', () => {
    HorseMind.setOmahaLifetimeStreetRecordProvider(bettor());
    const spy = vi.spyOn(HorseMind, 'omahaStabDefenceRecordOf');
    for (const s of [...IN, ...OUT])
      for (const seed of [1, 2])
        expect(decide(s, { omahaStrongHandCheckIsPriced: false }, seed)).toBe(decide(s, {}, seed));
    expect(spy).not.toHaveBeenCalled();
  });

  it('11. outside the spot, PLO6 and tournaments decide alike with the option on', () => {
    HorseMind.setOmahaLifetimeStreetRecordProvider(bettor());
    for (const s of OUT) expect(decide(s, ON, 1)).toBe(decide(s, {}, 1));
    for (const base of IN.slice(0, 4)) {
      const six = copy(base);
      six.gs.gameVariant = 'plo6';
      six.hero.cards = [...six.hero.cards, ...cards('2d')];
      six.gs.players[six.hero.seat - 1].cards = six.hero.cards;
      expect(decide(six, ON, 1)).toBe(decide(six, {}, 1));
      const tour = copy(base);
      tour.gs.gameMode = 'tournament';
      expect(decide(tour, ON, 1)).toBe(decide(tour, {}, 1));
    }
  });

  it('12. on: only legal actions, never a fold with nothing to call, never a raise of the bet it priced', () => {
    HorseMind.setOmahaLifetimeStreetRecordProvider(bettor());
    for (const s of IN)
      for (const seed of [1, 2, 3]) {
        const on = JSON.parse(decide(s, ON, seed)) as HorseDecision;
        const off = JSON.parse(decide(s, {}, seed)) as HorseDecision;
        expect(['check', 'bet', 'all_in']).toContain(on.action);
        if (on.action !== off.action) {
          expect(on.action).toBe('check');
          expect(['bet', 'all_in']).toContain(off.action);
        }
      }
  });
});
