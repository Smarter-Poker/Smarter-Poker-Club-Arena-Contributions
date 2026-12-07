/**
 * LAW: THE SAME NODE GETS THE SAME ESTIMATE (PLO-OWNER lead-14 lane MCSEED 2026-12-04, horseEstimatesAreSeededPerNode).
 * Owner 2026-12-03: "the same spot must be decided the same way every time; no coin flips". The shared stream of
 * HorseEval (fastRandom) is time-seeded per process and shared by the class-A dice and the Monte Carlo estimates, so
 * before this option the same node priced its equity on a different sample on every run and a fully priced decision
 * could flip near its threshold (l14-mttbet T11: the priced bet size changed with the seed on 2 of 6 real nodes).
 *
 * On real recorded postflop Horse decisions (PLO4 / PLO5 / NLH cash, NLH tournaments; PLO6 made from PLO5 nodes),
 * decided by the engine's own HorseLogic.decide with the live switch options and the option ON, on five seeds of the
 * shared stream:
 *  1. every node's estimate trace (site, the call's input key, the value) is identical on the five seeds, and seeded;
 *  2. where the decision drew no class-A die from the shared stream (only the two public think-time draws, no
 *     Math.random), the action and the size are identical on the five seeds;
 *  3. the shared stream after the decision is the caller's stream advanced (never replaced): the class-A dice keep it;
 *  4. not vacuous: the equity entry is seeded on most nodes; with the option OFF the same estimates move with the seed;
 *  5. the node seed reads the own cards, every board card, the pot, the stacks and the action history, never a player
 *     id; the samplers that read the stream position start from the node seed (source);
 *  6. the per-hand receipt names the decision only with telemetry on and the option on.
 * Mutation-checked in the lane (plo-lead7-01TLQer8/l14-mcseed/BUILD.md): frame never opened, stream not restored,
 * node seed without the board, samplers / V32 handoff on the live stream, preflopEquity read from the shared cache.
 * v2 (lead-15 MCSEED2, 2026-12-05):
 *  7. POSITION READERS: inside a frame the decision units that hash the stream state (omahaValueSizeIsUnreadable's
 *     size band, omahaStrongHandSlowplayMix, omahaPricedMix) hash the node, never the live position: on the 50 real
 *     PLO nodes whose raise size changed by seed in v1, one action and one size on five seeds (OFF they move);
 *  8. CALLER PINS: a caller that pins the stream itself (the bare-overpair flop verdict) keeps its own sample: every
 *     estimate made under the pin is the OFF value on every seed; the pin closes when the caller restores the
 *     stream and never outlives the node's frame.
 * Mutants M7 (the size band keeps saveFastRandom()), M8 (pin ignored), M9 (pin never closed) each fail.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decisionKey,
  loadSeededEstimateNodes,
  loadSeededEstimateV2Nodes,
  seededEstimateDecide,
  seededEstimateLiveOpts,
  traceKey,
  type SeededEstimateRun,
} from './HorseEstimatesAreSeededPerNode.test-support.js';
import {
  holdemTourneyFirstBetDecide,
  loadHoldemTourneyFirstBetNodes,
} from './HorseHoldemTournamentFirstBetIsPricedOnPeople.test-support.js';
import { estimateNodeSeed, estimatesSeededInScope } from './HorseEstimateNodeSeed.js';
import {
  ESTIMATE_SITE,
  closeEstimateFrame,
  estimateCallerPinIsOpen,
  estimateNodeUnitState,
  openEstimateFrame,
  restoreFastRandom,
  saveFastRandom,
  seedFastRandom,
} from './HorseEval.js';
import type { Card } from '../types.js';

const SEEDS = [1, 7, 42, 101, 202];
/** horseActionTimeIsPublicOnly (live ON): after the action is decided the public think time advances the shared stream
 *  by exactly the two draws computeThinkTime would have taken (class C, no action or size). A decision with no
 *  class-A draw therefore advances the stream by exactly these two. */
const THINK_TIME_DRAWS = 2;
const ON = { horseEstimatesAreSeededPerNode: true };

describe('LAW: the same node gets the same estimate (horseEstimatesAreSeededPerNode)', () => {
  const nodes = loadSeededEstimateNodes();
  const live = seededEstimateLiveOpts();
  const onRuns = new Map<string, SeededEstimateRun[]>();
  const onOf = (k: string): SeededEstimateRun[] => {
    let r = onRuns.get(k);
    if (!r) {
      const n = nodes.find((x) => x.k === k)!;
      r = SEEDS.map((s) => seededEstimateDecide(n, { ...live, ...ON }, s));
      onRuns.set(k, r);
    }
    return r;
  };

  it('the fixture holds >= 100 real postflop nodes per game and mode, and PLO6 nodes, all in scope', () => {
    const by = (gv: string, mode: string) =>
      nodes.filter((n) => n.gv === gv && n.mode === mode && !n.synthetic).length;
    expect(by('plo4', 'cash')).toBeGreaterThanOrEqual(100);
    expect(by('plo5', 'cash')).toBeGreaterThanOrEqual(100);
    expect(by('nlh', 'cash')).toBeGreaterThanOrEqual(100);
    expect(by('nlh', 'tournament')).toBeGreaterThanOrEqual(100);
    expect(nodes.filter((n) => n.gv === 'plo6').length).toBeGreaterThanOrEqual(20);
    for (const n of nodes) expect(estimatesSeededInScope(n.gs), n.k).toBe(true);
  });

  it('ON: every estimate trace is identical and seeded on five seeds; the shared stream is advanced, never replaced', () => {
    const moved: string[] = [];
    const replaced: string[] = [];
    for (const n of nodes) {
      const runs = onOf(n.k);
      if (new Set(runs.map((r) => traceKey(r.trace))).size !== 1) moved.push(n.k);
      for (const r of runs) {
        if (r.steps < 0) replaced.push(n.k);
        // v2: an estimate made under a caller's own pin (the Omaha bare-overpair flop verdict seeds the stream by its
        // cards) keeps the caller's sample and is not re-seeded; it is identical on the five seeds (checked above) and
        // equal to the OFF value (LAW v2 below). Every other estimate is seeded by the node.
        for (const e of r.trace)
          if (!e.seeded)
            expect(
              n.gv !== 'nlh' &&
                (n.gs.communityCards ?? []).length === 3 &&
                e.site === ESTIMATE_SITE.SIM,
              `${n.k}: an unseeded estimate outside a caller pin`
            ).toBe(true);
      }
    }
    expect(moved, 'nodes whose estimate moved with the shared stream').toEqual([]);
    expect([...new Set(replaced)], 'nodes whose decision replaced the shared stream').toEqual([]);
  }, 600_000);

  it('ON: where the decision drew no class-A die from the shared stream, one action and one size on five seeds', () => {
    expect(live.horseActionTimeIsPublicOnly).toBe(true);
    let pure = 0;
    const flipped: string[] = [];
    for (const n of nodes) {
      const runs = onOf(n.k);
      if (runs.some((r) => r.steps !== THINK_TIME_DRAWS || r.mathRandomCalls !== 0)) continue;
      pure++;
      if (new Set(runs.map((r) => decisionKey(r.decision))).size !== 1) flipped.push(n.k);
    }
    expect(flipped).toEqual([]);
    expect(pure, 'decisions with no class-A draw').toBeGreaterThanOrEqual(50);
  }, 600_000);

  const OFF_PAGE_NODES = 120;
  it('not vacuous: the equity entry is seeded on most nodes; OFF, the same estimates move with the seed', () => {
    const withSim = nodes.filter((n) =>
      onOf(n.k)[0]!.trace.some((e) => e.site === ESTIMATE_SITE.SIM)
    );
    expect(withSim.length).toBeGreaterThanOrEqual(Math.floor(nodes.length * 0.5));
    let movedOff = 0;
    // a page of fixture nodes (an array of decisions, not a source window): enough to show OFF estimates move
    for (const n of withSim.slice(0, OFF_PAGE_NODES)) {
      const a = seededEstimateDecide(n, live, 1);
      const b = seededEstimateDecide(n, live, 7);
      for (const e of [...a.trace, ...b.trace]) expect(e.seeded).toBe(false);
      if (traceKey(a.trace) !== traceKey(b.trace)) movedOff++;
    }
    expect(movedOff).toBeGreaterThanOrEqual(30);
  }, 600_000);

  it('the node seed reads own cards, every board card, pot, stacks and history; never a player id', () => {
    const swap = (c: Card): Card => ({
      ...c,
      suit: (c.suit === 'hearts' ? 'spades' : 'hearts') as Card['suit'],
    });
    for (const n of nodes.slice(0, 60)) {
      const base = estimateNodeSeed(n.player, n.gs);
      const variants: Array<[string, () => number]> = [
        [
          'own card',
          () =>
            estimateNodeSeed(
              { ...n.player, cards: [swap(n.player.cards[0]!), ...n.player.cards.slice(1)] },
              n.gs
            ),
        ],
        [
          'board card',
          () =>
            estimateNodeSeed(n.player, {
              ...n.gs,
              communityCards: [
                ...n.gs.communityCards.slice(0, -1),
                swap(n.gs.communityCards.at(-1)!),
              ],
            }),
        ],
        ['pot', () => estimateNodeSeed(n.player, { ...n.gs, pot: n.gs.pot + 1 })],
        [
          'stack',
          () =>
            estimateNodeSeed(n.player, {
              ...n.gs,
              players: n.gs.players.map((p, i) => (i === 0 ? { ...p, stack: p.stack + 1 } : p)),
            }),
        ],
        [
          'history',
          () =>
            estimateNodeSeed(n.player, {
              ...n.gs,
              actionHistory: [
                ...(n.gs.actionHistory ?? []),
                { seat: 1, action: 'check', amount: 0, stage: n.gs.stage } as never,
              ],
            }),
        ],
      ];
      for (const [what, f] of variants) expect(f(), `${n.k} ${what}`).not.toBe(base);
      const renamed = { ...n.player, user_id: 'someone-else', username: 'x' };
      expect(
        estimateNodeSeed(renamed, {
          ...n.gs,
          players: n.gs.players.map((p) => ({ ...p, user_id: 'y' })),
        }),
        n.k
      ).toBe(base);
    }
  });

  it('source: the samplers start from the node seed and the V32 handoff takes the seeded stream', () => {
    const src = (f: string) => readFileSync(join(__dirname, f), 'utf8');
    for (const [f, site] of [
      ['multiway/JointRangeSampler.ts', 'JOINT'],
      ['omaha/OmahaVariantSampler.ts', 'OVAR'],
      ['remainingVariants/RemainingVariantSampler.ts', 'RVAR'],
    ] as const) {
      expect(src(f), f).toContain(`estimateStreamStart(ESTIMATE_SITE.${site})`);
      expect(src(f), f).not.toMatch(/saveFastRandom\(\)/);
    }
    // preflopEquity read inside a frame takes its input-seeded cache, never the history-filled shared one (not reached
    // on the fixture's postflop nodes, so the source is the guard)
    expect(src('HorseEval.ts')).toMatch(
      /if \(estimateFrameSeed !== 0 && estimateEntryDepth === 0 && !estimateCallerPinOpen\) \{\s*estimateSeededCalls\+\+;\s*const hit = preflopEquitySeededCache\.get\(key\);/
    );
    expect(src('HorseLogic.ts')).toMatch(
      /rand:\s*estimateStreamFor\(ESTIMATE_SITE\.GTO32,[^)]*\)\s*\?\?\s*fastRandom/
    );
  });

  it('the per-hand receipt names the decision with telemetry and the option on, never with the option off', () => {
    let named = 0;
    for (const n of nodes.slice(0, 80)) {
      const on = seededEstimateDecide(n, { ...live, ...ON }, 1, true);
      const off = seededEstimateDecide(n, live, 1, true);
      expect(off.receipts.includes('horse_estimates_seeded_decided'), n.k).toBe(false);
      if (on.receipts.includes('horse_estimates_seeded_decided')) named++;
      // listening changes nothing: telemetry on and off decide alike
      expect(decisionKey(seededEstimateDecide(n, { ...live, ...ON }, 1, false).decision), n.k).toBe(
        decisionKey(on.decision)
      );
    }
    expect(named).toBeGreaterThanOrEqual(40);
  }, 600_000);
});

describe('LAW v2: position readers hash the node; caller pins keep their own sample (horseEstimatesAreSeededPerNode)', () => {
  const v2 = loadSeededEstimateV2Nodes();
  const live = seededEstimateLiveOpts();
  const pure = (r: SeededEstimateRun) => r.steps === THINK_TIME_DRAWS && r.mathRandomCalls === 0;

  it('the node unit is the node and the site, never the live position; off a frame it is the live position', () => {
    const prev = openEstimateFrame(0x1234567);
    try {
      seedFastRandom(11);
      const a = estimateNodeUnitState(0x51);
      seedFastRandom(987654321);
      expect(estimateNodeUnitState(0x51)).toBe(a);
      expect(estimateNodeUnitState(0x52)).not.toBe(a);
    } finally {
      closeEstimateFrame(prev);
    }
    seedFastRandom(31337);
    expect(estimateNodeUnitState(0x51)).toBe(saveFastRandom());
  });

  it('a caller pin closes when the caller restores its stream and never outlives the frame', () => {
    const prev = openEstimateFrame(0x2468ace);
    try {
      const saved = saveFastRandom();
      seedFastRandom(4242);
      expect(estimateCallerPinIsOpen()).toBe(true);
      seedFastRandom(4343);
      restoreFastRandom(saved);
      expect(estimateCallerPinIsOpen(), 'restoring the saved stream closes the pin').toBe(false);
      seedFastRandom(77);
      expect(estimateCallerPinIsOpen()).toBe(true);
    } finally {
      closeEstimateFrame(prev);
    }
    expect(estimateCallerPinIsOpen(), 'the frame closes any pin').toBe(false);
    seedFastRandom(5);
    expect(estimateCallerPinIsOpen(), 'no pin outside a frame').toBe(false);
    openEstimateFrame(0x1357);
    try {
      expect(estimateCallerPinIsOpen(), 'a new frame starts with no pin').toBe(false);
    } finally {
      closeEstimateFrame(0);
    }
  });

  it('ON: the 50 real PLO nodes whose raise size moved with the stream position get one action and one size', () => {
    const nodes = v2.filter((n) => n.tag === 'position');
    expect(nodes.length).toBeGreaterThanOrEqual(50);
    let free = 0;
    let offMoves = 0;
    const flipped: string[] = [];
    for (const n of nodes) {
      const on = SEEDS.map((s) => seededEstimateDecide(n, { ...live, ...ON }, s));
      if (!on.every(pure)) continue;
      free++;
      if (new Set(on.map((r) => decisionKey(r.decision))).size !== 1) flipped.push(n.k);
      const off = SEEDS.map((s) => seededEstimateDecide(n, live, s));
      if (new Set(off.map((r) => decisionKey(r.decision))).size > 1) offMoves++;
    }
    expect(flipped, 'a node whose action or size still moves with the seed under ON').toEqual([]);
    expect(free, 'class-A-free position nodes').toBeGreaterThanOrEqual(30);
    expect(offMoves, 'not vacuous: OFF, the same nodes move with the seed').toBeGreaterThanOrEqual(
      5
    );
  }, 900_000);

  it('ON: every estimate under a caller pin is the OFF value on every seed; the pin is closed after the decision', () => {
    const nodes = v2.filter((n) => n.tag === 'pin');
    expect(nodes.length).toBeGreaterThanOrEqual(30);
    let pinned = 0;
    const moved: string[] = [];
    for (const n of nodes) {
      for (const s of SEEDS) {
        const on = seededEstimateDecide(n, { ...live, ...ON }, s);
        expect(estimateCallerPinIsOpen(), `${n.k}: pin left open`).toBe(false);
        const under = on.trace.filter((e) => !e.seeded);
        if (under.length === 0) continue;
        pinned++;
        const off = new Map(
          seededEstimateDecide(n, live, s).trace.map((e) => [`${e.site}:${e.key}`, e.value])
        );
        for (const e of under)
          if (off.get(`${e.site}:${e.key}`) !== e.value)
            moved.push(`${n.k} seed ${s} site ${e.site}`);
      }
    }
    expect(moved, 'a pinned estimate that differs from its OFF value').toEqual([]);
    expect(
      pinned,
      'not vacuous: node-seeds where a caller pin governed an estimate'
    ).toBeGreaterThanOrEqual(100);
  }, 900_000);

  it('ON: T11 (#12663 holdemTournamentFirstBetIsPricedOnPeople) gets 10/10 identical action and size across seeds 1-5 on fast and second look', () => {
    const t11Nodes = loadHoldemTourneyFirstBetNodes().filter(
      (n) => n.tag === 'bet_flop' || n.tag === 'bet_turn'
    );
    expect(t11Nodes.length).toBe(5);
    const t11Seeds = [1, 2, 3, 4, 5];
    let stableCells = 0;
    let totalCells = 0;
    for (const second of [false, true]) {
      for (const n of t11Nodes) {
        totalCells++;
        const runs = t11Seeds.map((s) =>
          holdemTourneyFirstBetDecide(
            n,
            { holdemTournamentFirstBetIsPricedOnPeople: true, ...ON },
            s,
            second
          )
        );
        const keys = new Set(runs.map((r) => `${r.decision.action}:${r.decision.amount ?? ''}`));
        expect(
          keys.size,
          `${n.k} (${second ? 'second' : 'fast'} look): must be 1 action and 1 size across seeds 1-5`
        ).toBe(1);
        stableCells++;
      }
    }
    expect(stableCells).toBe(10);
    expect(totalCells).toBe(10);
  }, 120_000);
});
