/**
 * LAW: EVERY STAGED OMAHA OPTION IS TIMED NODE BY NODE ON REAL WORST-CASE NODES, WITH A TAIL BAR AND AN ALLOCATION BAR
 * (PLO-OWNER lead-13 lane cost, 2026-12-02; docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md "a mean-ratio cost law hides
 * a rare slow node").
 *
 * WHY. omahaBarrelPlanRollIsPriced re-decided live in 74.17 and 107.96 ms (2 of 2,119) and
 * omahaHiddenBetsArePricedAsGiveUps in 127.32 and 56.34 ms (2 of 12,298), while their cost laws read a whole-fixture
 * quotient of 1.0-1.9. Timed per node on 11,282 real heads-up flop/turn nodes the options added nothing to the tail
 * (barrel plan PLO5 p99.9 19.6 ms on vs 20.6 off, cold; the readings were major garbage collections inside the
 * re-decision), but a whole-fixture quotient could not have shown a slow node had there been one, and could not have
 * told one from a collection. This law can: every option in OPTION_SHADOW_STAGE that is re-decided in PLO4/PLO5 after
 * the flop (the ones a watch-only read and an ON switch reach), its companions on as the stage passes them, on the
 * node set HorseOptionTailCost.states.ndjson.gz (180 real PLO4/PLO5 cash decisions: the slowest heads-up flop and
 * turn nodes with nothing to call and facing a turn bet of the cold timing, the barrel plan injected on turn nodes,
 * hash-sampled controls of each class, multiway flop/turn and river nodes; public state and the Horse's own cards
 * only), measured per node in the live order (off then on, paired), five rounds, thread CPU less the major
 * collection, bytes allocated; every figure is the median of the five per-round figures (src/testing/tailCost.ts). Bars (quotients, never milliseconds): TAIL tail mean on/off <= 2, MAX max on/off <= 3,
 * ALLOC mean bytes on/off <= 1.5, ALLOC TAIL tail mean of bytes on/off <= 2 (a burst on a few nodes hides in a mean:
 * the first source mutation, 12 MB allocated at each barrel-plan yield, read 1.36 on the mean). Measured on the Mac 2026-12-02 (cold, 11,282 nodes): barrel plan alloc 0.96-1.00,
 * E 1.07-1.13. MUTATION-CHECKED below: a slow path on 1% of nodes and an allocating loop each break it.
 * A new staged Omaha option is covered by being staged; nothing to register.
 *
 * HOLD'EM (2026-12-02, lead-13): every hold'em staged option (holdemStage entries, cash, Lightning and tournament,
 * every street they are staged on) under the same bars on HorseHoldemTailCost.states.ndjson.gz: every Horse decision
 * in the hands of the repository's hold'em fixtures (297 decisions, preflop to river, 20 of them tournament; public
 * state and the Horse's own cards only).
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OPTION_SHADOW_STAGE } from './HorseOptionShadowStage.js';
import { barrelPlanRollDecide } from './HorseOmahaBarrelPlanRollIsPriced.test-support.js';
import type { SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { measureTailCost, tailCostGaps, type TailBars } from '../testing/tailCost.js';

const BARS: TailBars = { tail: 2, max: 3, alloc: 1.5, allocTail: 2 };

/**
 * FOUND BY THIS LAW ON ITS FIRST RUN (2026-12-02; the first four default OFF, no switch row, none in watch): their own
 * computation is the tail (Mac, 180 nodes, quotients tail / max / alloc). Each is held to its own ceiling (twice
 * its measured tail and max) so it cannot grow, and must meet BARS before it takes a switch row: fix it, then take it
 * off this list. The list may only shrink (a new name here is refused below).
 */
const KNOWN_SLOW_TAIL: Readonly<Record<string, { tail: number; max: number }>> = Object.freeze({
  // 2026-12-02 follow-up: 3.78 -> 2.57 (paired five-round median in the law; 1.62 measured alone). The board is now
  // read once per sample; what remains is its 700-sample x 3-runout equity (about 5 ms on the nodes it prices).
  omahaBigDrawBetIsPricedOnHisResponse: { tail: 2.57, max: 2.68 },
  // its flop call tree's measured-range sample (already on the integer fast score): 1.69-2.27 paired median, 2.47 with
  // the first version's per-node minimum. Not fixed; fix before a switch row.
  omahaFlopRealizationIsPriced: { tail: 2.47, max: 2.56 },
  // LIVE ON (lead-13 ruling 2026-12-02): 2.10 on a hosted shard with the per-node minimum; paired five-round median
  // 1.33-1.37 on the Mac (max 1.44-1.58). Kept here with its measured tail until its switch row is off (RETIRE: 0
  // acted receipts in 14 days), then dropped.
  omahaMathCorePlo5Flop: { tail: 1.37, max: 1.58 },
  // FOUND when the law was extended to hold'em (2026-12-03, both default OFF, no switch row): the paired median reads
  // 1.82-2.24 (on 5.8 ms where off is 1.7 ms) and 1.46-2.43; their own pricing is the tail. Fix before a switch row.
  holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced: { tail: 2.24, max: 1.98 },
  holdemMultiwayOpeningBluffIsPriced: { tail: 2.43, max: 2.6 },
});
// Taken off (2026-12-02): omahaCbetRaiseIsPriced 7.75 -> 1.31 (its flop EV sample on the fast score, counts
// byte-identical); omahaMultiwayValueBetIsPriced 1.28-1.51 under the paired median (2.33 only with the per-node
// minimum of the first version of this law).
const KNOWN_SLOW_TAIL_MAX = 5;

interface TailNode {
  k: string;
  tag: string;
  plan?: boolean;
  street: string;
  gv: string;
  gs: HorseGameStateV2;
  player: SeatPlayer;
}
const NODES: TailNode[] = gunzipSync(
  readFileSync(join(__dirname, 'HorseOptionTailCost.states.ndjson.gz'))
)
  .toString('utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l) as TailNode);

const HOLDEM_NODES: TailNode[] = gunzipSync(
  readFileSync(join(__dirname, 'HorseHoldemTailCost.states.ndjson.gz'))
)
  .toString('utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l) as TailNode);

/**
 * The hold'em staged options, with the companions the stage passes: every entry staged in a game other than PLO4/PLO5.
 * FOUND 2026-12-05 (lane MCSEED): the filter read 'no game 4/5', so an entry staged in both families
 * (horseEstimatesAreSeededPerNode: PLO4/PLO5 and NLH cash / Lightning / tournament) was timed on the Omaha nodes only
 * and its hold'em tail was never measured. A mixed entry is now timed on both node sets.
 */
const HOLDEM_STAGED = Object.entries(OPTION_SHADOW_STAGE)
  .filter(([, e]) => e.games.some((g) => g !== 4 && g !== 5))
  .map(([name, e]) => ({ name, companions: [...(e.companions ?? [])] }));

/** The staged options re-decided in PLO4/PLO5 after the flop, with the companions the stage passes. */
const STAGED = Object.entries(OPTION_SHADOW_STAGE)
  .filter(
    ([, e]) =>
      e.games.some((g) => g === 4 || g === 5) &&
      (!e.streets || e.streets.some((s) => s === 'flop' || s === 'turn' || s === 'river'))
  )
  .map(([name, e]) => ({ name, companions: [...(e.companions ?? [])] }));

const decide = (n: TailNode, opts: Record<string, unknown>) =>
  barrelPlanRollDecide(n, opts, 1, n.plan, false, false);

describe('LAW: every staged Omaha option has no slow tail and no allocation burst on real worst-case nodes', () => {
  it('the node set holds every class it is meant to', () => {
    expect(NODES.length).toBeGreaterThanOrEqual(150);
    for (const tag of [
      'worst_bp_flop',
      'worst_bp_turn',
      'worst_e',
      'hu_e',
      'mw_turn',
      'hu_river',
      'mw_river',
    ])
      expect(
        NODES.some((n) => n.tag === tag),
        tag
      ).toBe(true);
    expect(NODES.some((n) => n.plan === true)).toBe(true);
    expect(NODES.some((n) => n.gv === 'plo4') && NODES.some((n) => n.gv === 'plo5')).toBe(true);
  });

  it('it covers the two options whose live re-decisions were slow, and every staged postflop Omaha option', () => {
    const names = STAGED.map((s) => s.name);
    expect(names).toContain('omahaBarrelPlanRollIsPriced');
    expect(names).toContain('omahaHiddenBetsArePricedAsGiveUps');
    expect(names.length).toBeGreaterThanOrEqual(20);
  });

  it('the known-slow list only names staged options and only shrinks', () => {
    const names = new Set([...STAGED, ...HOLDEM_STAGED].map((x) => x.name));
    for (const n of Object.keys(KNOWN_SLOW_TAIL)) expect(names.has(n), n).toBe(true);
    expect(Object.keys(KNOWN_SLOW_TAIL).length).toBeLessThanOrEqual(KNOWN_SLOW_TAIL_MAX);
  });

  // MUTATION CHECK: the bars break on a slow path at 1% of the nodes and on an allocating loop (the two ways an option
  // can hurt the tail); the base is a real option's own measurement
  it('mutation: a slow path on 2 of 60 nodes, or an allocating loop, breaks the bars', () => {
    const base = { omahaNoDrawRaiseOutOfPosition: true };
    const sub = NODES.slice(0, 60);
    // a busy loop on this thread for `ms` of wall time (all of it on the thread's own CPU)
    const spin = (ms: number) => {
      const t = performance.now();
      while (performance.now() - t < ms) {
        /* computing */
      }
    };
    const sink: unknown[][] = [];
    const clean = measureTailCost(
      sub,
      (n) => decide(n, base),
      (n) => decide(n, base)
    );
    expect(tailCostGaps(clean, BARS).gaps).toEqual([]);
    const offMax = Math.max(...clean.off.map((s) => s.ms));
    const slow = measureTailCost(
      sub,
      (n) => decide(n, base),
      (n) => {
        const r = decide(n, base);
        if (n === sub[7] || n === sub[29]) spin(offMax * 6);
        return r;
      }
    );
    expect(tailCostGaps(slow, BARS).gaps.join(' ')).toMatch(/max|tail/);
    const offBytes = clean.off.reduce((a, s) => a + s.bytes, 0) / clean.off.length;
    const alloc = measureTailCost(
      sub,
      (n) => decide(n, base),
      (n) => {
        const r = decide(n, base);
        const junk: unknown[] = [];
        for (let i = 0; i < offBytes / 16; i++) junk.push({ i });
        sink[0] = junk;
        return r;
      }
    );
    expect(tailCostGaps(alloc, BARS).gaps.join(' ')).toMatch(/allocation/);
    // and a burst on one node in sixty breaks the allocation tail though the mean holds
    const burst = measureTailCost(
      sub,
      (n) => decide(n, base),
      (n) => {
        const r = decide(n, base);
        if (n === sub[11] || n === sub[23] || n === sub[41]) {
          const junk: unknown[] = [];
          for (let i = 0; i < offBytes / 8; i++) junk.push({ i });
          sink[0] = junk;
        }
        return r;
      }
    );
    expect(tailCostGaps(burst, BARS).gaps.join(' ')).toMatch(/allocation tail/);
  }, 300_000);

  for (const { name, companions } of STAGED)
    it(`${name}: tail, max and allocation within the bars`, () => {
      const on = { [name]: true, ...Object.fromEntries(companions.map((c) => [c, true])) };
      const off = Object.fromEntries(companions.map((c) => [c, true]));
      const m = measureTailCost(
        NODES,
        (n) => decide(n, off),
        (n) => decide(n, { ...off, ...on })
      );
      const known = KNOWN_SLOW_TAIL[name];
      const r = tailCostGaps(
        m,
        known ? { ...BARS, tail: 2 * known.tail, max: 2 * known.max } : BARS
      );
      const top = (v: number[]) => Math.max(...v).toFixed(1);
      console.info(
        `[tail ${name}] ${NODES.length} nodes: tail ${r.tail.toFixed(2)} max ${r.max.toFixed(2)} alloc ${r.alloc.toFixed(2)} allocTail ${r.allocTail.toFixed(2)} spread ${r.tailSpread.toFixed(2)} (max ms on ${top(m.on.map((s) => s.ms))} off ${top(m.off.map((s) => s.ms))})${known ? ' KNOWN_SLOW_TAIL' : ''}`
      );
      expect(r.gaps).toEqual([]);
    }, 300_000);
});

describe("LAW: every staged hold'em option has no slow tail and no allocation burst on real nodes", () => {
  it("the hold'em node set holds every street, cash and tournament", () => {
    expect(HOLDEM_NODES.length).toBeGreaterThanOrEqual(250);
    for (const tag of ['cash_preflop', 'cash_flop', 'cash_turn', 'cash_river', 'tournament_river'])
      expect(
        HOLDEM_NODES.some((n) => n.tag === tag),
        tag
      ).toBe(true);
    expect(HOLDEM_STAGED.length).toBeGreaterThanOrEqual(10);
    // every entry staged in a hold'em game is timed on the hold'em nodes, mixed (Omaha + hold'em) entries included
    const holdemNamed = Object.entries(OPTION_SHADOW_STAGE)
      .filter(([, e]) => e.games.some((g) => typeof g === 'string' && g.startsWith('nlh')))
      .map(([name]) => name);
    expect(holdemNamed).toContain('horseEstimatesAreSeededPerNode');
    for (const name of holdemNamed)
      expect(
        HOLDEM_STAGED.some((s) => s.name === name),
        name
      ).toBe(true);
  });
  for (const { name, companions } of HOLDEM_STAGED)
    it(`${name}: tail, max and allocation within the bars`, () => {
      const on = { [name]: true, ...Object.fromEntries(companions.map((c) => [c, true])) };
      const off = Object.fromEntries(companions.map((c) => [c, true]));
      const m = measureTailCost(
        HOLDEM_NODES,
        (n) => decide(n, off),
        (n) => decide(n, { ...off, ...on })
      );
      const known = KNOWN_SLOW_TAIL[name];
      const r = tailCostGaps(
        m,
        known ? { ...BARS, tail: 2 * known.tail, max: 2 * known.max } : BARS
      );
      const top = (v: number[]) => Math.max(...v).toFixed(1);
      console.info(
        `[tail ${name}] ${HOLDEM_NODES.length} hold'em nodes: tail ${r.tail.toFixed(2)} max ${r.max.toFixed(2)} alloc ${r.alloc.toFixed(2)} allocTail ${r.allocTail.toFixed(2)} (max ms on ${top(m.on.map((s) => s.ms))} off ${top(m.off.map((s) => s.ms))})${known ? ' KNOWN_SLOW_TAIL' : ''}`
      );
      expect(r.gaps).toEqual([]);
    }, 300_000);
});
