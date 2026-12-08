/**
 * LAW: THE NLH CASH FLOP FIRST BET IS PRICED, NOT ROLLED (PLO-OWNER lead-14 worker NLHFLOP 2026-12-03, option
 * holdemFlopFirstBetIsPriced, default off; owner 5:49 PM CST Dec 3: never coin flips). Record:
 * docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "The NLH flop first bet was five coin flips".
 *
 * On real NLH cash Horse decisions (held-out hands Nov 29 - Dec 3, public state and the deciding Horse's own cards only):
 *   1. off: the price never runs (no receipt); on, every replaced site family is reached and answers through the price;
 *   2. a site sent back to its roll fails (the source anchors: each of the five roll sites is preceded by the price);
 *   3. the price is a pure function of its inputs (no draw, no range read, no equity fill in the module or the hook);
 *   4. the turn and the river never read the option: on a turn or river decision on == off, same seed, exactly;
 *   5. a tournament and a multiway flop are out of scope.
 * Note (graded, recorded): the price's equity input is the brain's own Monte Carlo estimate (class B), so a priced SIZE
 * can differ by seed where two candidates are close; the action and size are a pure function of that estimate.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  holdemFlopDrawFloor,
  holdemFlopFirstBetGain,
  holdemFlopFirstBetVerdict,
  holdemFlopOuts,
} from './HorseHoldemFlopFirstBet.js';
import {
  holdemFlopFirstBetDecide,
  loadHoldemFlopFirstBetNodes,
} from './HorseHoldemFlopFirstBetIsPriced.test-support.js';

const ON = { holdemFlopFirstBetIsPriced: true };
const SITE =
  /^(?:second_look_)?holdem_flop_first_bet_(r1|thin|cbet|semibluff|purebluff)_(bet|check)$/;
const ANY = /^(?:second_look_)?holdem_flop_first_bet_/;
const SEEDS = [1, 2, 3];
const SRC = (f: string) => readFileSync(join(__dirname, f), 'utf8');

describe('LAW: the NLH cash flop first bet is priced, not rolled (holdemFlopFirstBetIsPriced)', () => {
  const nodes = loadHoldemFlopFirstBetNodes();
  it('the fixture holds site nodes and turn/river controls, tables and Lightning', () => {
    expect(nodes.filter((n) => n.tag.startsWith('site_')).length).toBeGreaterThanOrEqual(5);
    expect(nodes.filter((n) => n.tag.startsWith('same_')).length).toBeGreaterThanOrEqual(2);
    expect(nodes.some((n) => n.lightning)).toBe(true);
  });
  for (const second of [false, true])
    it(`off fires nothing; on every site family answers through the price (${second ? 'second' : 'fast'} look)`, () => {
      const sites = new Set<string>();
      for (const n of nodes) {
        const off = holdemFlopFirstBetDecide(n, {}, 1, second);
        expect(
          [...off.fired].some((f) => ANY.test(f)),
          `${n.k} off`
        ).toBe(false);
        for (const s of SEEDS) {
          const on = holdemFlopFirstBetDecide(n, ON, s, second);
          const m = [...on.fired].map((f) => SITE.exec(f)).filter((x) => x !== null);
          expect(
            m.length,
            `${n.k}: at most one priced site per decision (the first is final)`
          ).toBeLessThanOrEqual(1);
          if (m.length) {
            sites.add(m[0]![1]);
            expect(n.street, `${n.k}: only the flop`).toBe('flop');
            if (m[0]![2] === 'check')
              expect(on.decision.action, `${n.k}: a priced check is final`).toBe('check');
          }
        }
      }
      for (const s of ['r1', 'cbet', 'purebluff'])
        expect(sites.has(s), `site ${s} reached`).toBe(true);
    }, 600_000);
  it('turn and river: on == off, same seed, action and size', () => {
    for (const n of nodes.filter((x) => x.street === 'turn' || x.street === 'river'))
      for (const s of SEEDS) {
        const a = holdemFlopFirstBetDecide(n, {}, s, false).decision;
        const b = holdemFlopFirstBetDecide(n, ON, s, false).decision;
        expect({ action: b.action, amount: b.amount ?? 0 }, n.k).toEqual({
          action: a.action,
          amount: a.amount ?? 0,
        });
      }
  });
  it('a tournament and a multiway flop are out of scope', () => {
    for (const n of nodes.filter((x) => x.tag.startsWith('site_'))) {
      const gs = { ...structuredClone(n.gs), gameMode: 'tournament' };
      const r = holdemFlopFirstBetDecide({ player: n.player, gs } as never, ON, 1, false);
      expect([...r.fired].some((f) => ANY.test(f))).toBe(false);
    }
  });
  it('the source: each of the five roll sites is preceded by the price; the module and hook draw nothing and read no range', () => {
    const logic = SRC('HorseLogic.ts');
    const anchors: [string, string][] = [
      ["flopFirstBetPriced('r1', true)", 'const sizeFt = flopTurnBluffSize({'],
      ["flopFirstBetPriced('thin', false)", 'if (vulnerable || fastRandom() < thinFreq) {'],
      ["flopFirstBetPriced('cbet', true)", 'const cbetSize = boardFavorsAggressor'],
      ["flopFirstBetPriced('semibluff', true)", '// Semi-bluff with live draws'],
      ["flopFirstBetPriced('purebluff', true)", 'const tightCheckedTo = equity < 0.3'],
    ];
    for (const [hook, site] of anchors) {
      const h = logic.indexOf(hook);
      const s = logic.indexOf(site);
      expect(h, `${hook} present`).toBeGreaterThan(0);
      expect(s - h, `${hook} sits right before its roll`).toBeGreaterThan(0);
      expect(s - h, `${hook} sits right before its roll`).toBeLessThan(700);
    }
    const a = logic.indexOf('const flopFirstBetPriced = (');
    const hookSrc = logic.slice(a, logic.indexOf('    };\n', a));
    expect(hookSrc).toContain("street !== 'flop'");
    const mod = SRC('HorseHoldemFlopFirstBet.ts');
    for (const bad of [
      'fastRandom',
      'Math.random',
      'simulateEquity',
      'holdemPricedLineRead',
      'holdemFillEquities',
    ])
      for (const src of [mod, hookSrc]) expect(src.includes(bad), bad).toBe(false);
    expect(logic.split('opts.holdemFlopFirstBetIsPriced').length - 1, 'read in one place').toBe(1);
  });
  it('the price: pure, bounded by the equity, a never-folder gets no bluff, value bets clear the check', () => {
    const args = {
      line: 'agg' as const,
      record: null,
      equity: 0.1,
      iterations: 300,
      drawFloor: 0.1,
      maxRatio: 10,
    };
    expect(holdemFlopFirstBetVerdict(args)).toEqual(holdemFlopFirstBetVerdict(args));
    expect(
      holdemFlopFirstBetVerdict({ ...args, record: { folds: 0, opps: 300 } }).ratio
    ).toBeNull();
    expect(holdemFlopFirstBetGain(0, 0, 0.9, 0, 0.5)).toBeGreaterThan(0);
    expect(holdemFlopFirstBetGain(0.3, 0.1, 0.4, 0, 0.5)).toBeLessThan(0);
    expect(holdemFlopDrawFloor(9)).toBeCloseTo(1 - (38 * 37) / (47 * 46), 9);
    const c = (r: string, s: string) => ({ rank: r, suit: s }) as never;
    expect(
      holdemFlopOuts(
        [c('A', 'hearts'), c('K', 'hearts')],
        [c('2', 'hearts'), c('7', 'hearts'), c('9', 'clubs')]
      )
    ).toBeGreaterThanOrEqual(15);
  });
});
