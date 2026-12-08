/**
 * LAW: THE HOLD'EM FLOP C-BET ROLL AND HEADS-UP PURE-BLUFF ROLL ARE PRICED ON PEOPLE'S FOLD, NOT ROLLED, WHEN THE OPTION
 * IS ON (PLO-OWNER lead-14 worker VALUE-RANDVAL 2026-12-03, holdemBluffRollIsPricedOnPeople, default OFF). NLH cash
 * heads-up, nothing to call, real nodes (tables and Lightning, fast look and second look): every seed that reaches a
 * site gets the same priced answer; where the answer is final (a bet, or the pure-bluff check) every seed plays the
 * same action and size; each site is reached on the real nodes (a site sent back to its roll fails here); off,
 * nothing of the option fires; a tournament is out of scope. The price itself: a bet only when the lower-bound gain
 * clears the fold's error, and his fold is people's table scaled by his record.
 */
import { describe, expect, it } from 'vitest';
import {
  holdemBluffRollGainLowerBound,
  holdemBluffRollOnPeopleVerdict,
  holdemPeopleFlopFoldMultiplier,
} from './HorseHoldemBluffRollOnPeople.js';
import {
  holdemBluffRollDecide,
  loadHoldemBluffRollNodes,
} from './HorseHoldemBluffRollIsPricedOnPeople.test-support.js';

const ON = { holdemBluffRollIsPricedOnPeople: true };
const SITE = /^(?:second_look_)?holdem_bluff_roll_people_(cbet|purebluff)_(bet|check)$/;
const ANY = /^(?:second_look_)?holdem_bluff_roll_people_/;
const SEEDS = [1, 2, 3, 4, 5];

describe("LAW: the hold'em bluff rolls are priced on people's fold (holdemBluffRollIsPricedOnPeople)", () => {
  const nodes = loadHoldemBluffRollNodes();
  it('the fixture holds site nodes of both sites and controls, tables and Lightning', () => {
    expect(nodes.filter((n) => n.tag === 'site_cbet').length).toBeGreaterThanOrEqual(2);
    expect(nodes.filter((n) => n.tag === 'site_purebluff').length).toBeGreaterThanOrEqual(2);
    expect(nodes.filter((n) => n.tag.startsWith('same_')).length).toBeGreaterThanOrEqual(2);
    expect(nodes.some((n) => n.lightning)).toBe(true);
  });
  for (const second of [false, true])
    it(`on: every seed reaching a site gets the same priced answer and, where final, the same action and size (${second ? 'second' : 'fast'} look); off: nothing fires`, () => {
      const sites = new Set<string>();
      for (const n of nodes) {
        const off = holdemBluffRollDecide(n, {}, 1, second);
        expect([...off.fired].some((f) => ANY.test(f))).toBe(false);
        const reached = SEEDS.map((s) => holdemBluffRollDecide(n, ON, s, second))
          .map((r) => ({ r, m: [...r.fired].map((f) => SITE.exec(f)).filter((x) => x !== null) }))
          .filter((x) => x.m.length > 0);
        if (!reached.length) continue;
        // per site: every seed that reaches it gets the same answer (a roll between two sites may decide whether the
        // later site is reached at all; that roll is not the option's)
        const answer = new Map<string, string>();
        const final = new Map<string, { action: string; amount: number }>();
        for (const x of reached) {
          for (const m of x.m) {
            sites.add(m![1]);
            const seen = answer.get(m![1]);
            if (seen === undefined) answer.set(m![1], m![2]);
            else expect(m![2], `${n.k}: the ${m![1]} answer is seed-invariant`).toBe(seen);
          }
          const last = x.m[x.m.length - 1]!;
          if (last[2] === 'bet' || last[1] === 'purebluff') {
            const got = { action: x.r.decision.action, amount: x.r.decision.amount ?? 0 };
            const was = final.get(`${last[1]}:${last[2]}`);
            if (was === undefined) final.set(`${last[1]}:${last[2]}`, got);
            else
              expect(
                got,
                `${n.k}: the final ${last[1]} action and size are seed-invariant`
              ).toEqual(was);
          }
        }
      }
      for (const s of ['cbet', 'purebluff']) expect(sites.has(s), `site ${s} reached`).toBe(true);
    }, 600_000);
  it('a tournament is out of scope', () => {
    for (const n of nodes.filter((x) => x.tag.startsWith('site_'))) {
      const gs = { ...structuredClone(n.gs), gameMode: 'tournament' };
      const r = holdemBluffRollDecide({ player: n.player, gs } as never, ON, 1, false);
      expect([...r.fired].some((f) => ANY.test(f))).toBe(false);
    }
  });
  it('the price: the lower bound charges the called part and the check, and a bet must clear the fold error', () => {
    // pure air: the fold alone must pay the risk
    expect(holdemBluffRollGainLowerBound(0.5, 0, 0.5)).toBeCloseTo(0.5 - 0.25, 9);
    // equity above the fold does not make a bluff better than the check (his folds take what the Horse beats)
    expect(holdemBluffRollGainLowerBound(0.3, 0.4, 0.5)).toBeLessThan(0);
    // break-even fold with no equity: no edge, the verdict checks
    const empty = { recent: null, lifetime: null, riverRecent: null };
    const v = holdemBluffRollOnPeopleVerdict('flop', [], 1, 0.45, empty, 10);
    expect(v.ratio).toBeNull();
    // a player who never folds drives his flop fold below people's
    const ppl = holdemPeopleFlopFoldMultiplier('agg', 0.33);
    const never = holdemBluffRollOnPeopleVerdict(
      'flop',
      [{ seat: 1, stage: 'preflop', action: 'raise' }],
      1,
      0,
      { recent: { folds: 0, opps: 200 }, lifetime: null, riverRecent: null },
      10
    );
    expect(ppl.m).toBeGreaterThan(1);
    expect(never.ratio).toBeNull();
  });
});
