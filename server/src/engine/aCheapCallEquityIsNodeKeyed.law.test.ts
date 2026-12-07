/**
 * LAW: A TOKEN-PRICE OMAHA CALL IS NOT A COIN FLIP (PLO-OWNER lead-15 worker FIND15, 2026-12-05,
 * omahaCheapCallEquityIsNodeKeyed, default OFF; docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md P31).
 *
 * The derived token-price spots of HorseTokenCallPriceVariants (the real PLO6 node of hand 58466632 replayed as PLO4
 * and PLO5): on the node-mixed stream (#12701) the scaled bar folded "plo5 6d Qs 4d 9c Jd" in 16 of 200 streams,
 * because the equity it prices is a small Monte Carlo sample on the shared stream. With the option the estimate is
 * drawn from a stream keyed by the node at 3x the budget: every profile takes ONE action at every one of 200 streams,
 * and that action is never a fold. Out of scope (PLO6, a price of 0.15 or more, tournaments) the option changes
 * nothing. An acted decision names the option per hand. On costs less than 3x off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import {
  horseNodes,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import FIXTURE from './fixtures/horse-plo6-token-priced-call-58466632.json';
import type { Card, CardRank, CardSuit } from '../types.js';

const ORD = 17;
const SEAT = 3;
const ON = { omahaCheapCallEquityIsNodeKeyed: true };
const MIXED_200 = Array.from({ length: 200 }, (_, i) => i + 1);
const SUITS: Record<string, CardSuit> = { h: 'hearts', d: 'diamonds', c: 'clubs', s: 'spades' };
const cards = (t: string): Card[] =>
  t.split(' ').map((c) => ({ rank: c[0] as CardRank, suit: SUITS[c[1]] }));

function spot(variant: string, hole: string, edit?: (fx: any, node: any) => void) {
  const fx = structuredClone(FIXTURE) as any;
  fx.variant = variant;
  fx.hole = { [String(SEAT)]: cards(hole) };
  for (const a of fx.actions) {
    if (!a.publicNode) continue;
    a.publicNode.variant = variant;
    if (a.ord === ORD && edit) edit(fx, a.publicNode);
  }
  const f = fx as ComplaintFixture;
  return stateAt(f, horseNodes(f).find((n) => n.ord === ORD)!);
}
const kinds = (st: ReturnType<typeof spot>, opts: Record<string, unknown>, seeds = MIXED_200) =>
  replayProfiles(st.pn.mode).map((p) => replayAt(st, p, seeds, opts));

describe('LAW: a token-price Omaha call is priced on a node-keyed estimate (omahaCheapCallEquityIsNodeKeyed)', () => {
  afterEach(() => HorseMind.reset());

  it.each([
    ['plo4', '2d Qs 7d Kh'],
    ['plo5', '6d Qs 4d 9c Jd'],
    ['plo5', 'Kd 7s 4c 7d Td'],
  ] as const)(
    '%s %s: one action per profile over 200 node-mixed streams, never a fold',
    (variant, hole) => {
      for (const r of kinds(spot(variant, hole), ON)) {
        expect(Object.keys(r.kinds), r.profile).toHaveLength(1);
        expect(r.kinds.fold ?? 0, r.profile).toBe(0);
        expect(r.receipts.omaha_token_call_equity_node_keyed, r.profile).toBe(200);
      }
    },
    300_000
  );

  it('control: without the option the same plo5 spot folds in some streams (the option is the fix)', () => {
    const folds = kinds(spot('plo5', '6d Qs 4d 9c Jd'), {}).reduce(
      (n, r) => n + (r.kinds.fold ?? 0),
      0
    );
    expect(folds).toBeGreaterThan(0);
  }, 300_000);

  const SEEDS_30 = MIXED_200.slice(0, 30);
  it.each([
    ['plo6 is never touched (owner)', () => spot('plo6', '6d Qs 4d 9c Jd 2c')],
    [
      'a price of 0.15 or more',
      () =>
        spot('plo5', '6d Qs 4d 9c Jd', (_f, n) => {
          n.seats.find((s: number[]) => s[0] === SEAT)[1] = 40;
        }),
    ],
    [
      'a tournament',
      () =>
        spot('plo5', '6d Qs 4d 9c Jd', (f, n) => {
          f.fmt = 'tour';
          for (const a of f.actions) if (a.publicNode) a.publicNode.mode = 'tournament';
          n.mode = 'tournament';
        }),
    ],
  ] as const)(
    'out of scope (%s): identical on and off, no receipt',
    (_name, make) => {
      const st = make();
      const on = kinds(st, ON, SEEDS_30);
      const off = kinds(st, {}, SEEDS_30);
      expect(on.map((r) => r.actions)).toEqual(off.map((r) => r.actions));
      for (const r of on) expect(r.receipts.omaha_token_call_equity_node_keyed ?? 0).toBe(0);
    },
    300_000
  );

  it('on costs less than 3x off on the in-scope spots (measureRelativeCost)', () => {
    const sts = [
      spot('plo4', '2d Qs 7d Kh'),
      spot('plo5', '6d Qs 4d 9c Jd'),
      spot('plo5', 'Kd 7s 4c 7d Td'),
    ];
    const p = replayProfiles('cash')[0];
    const cost = measureRelativeCost(
      () => {
        for (const st of sts) replayAt(st, p, [1, 2], ON);
      },
      () => {
        for (const st of sts) replayAt(st, p, [1, 2], {});
      }
    );
    console.info(`[token call node-keyed equity] ratio ${cost.ratio.toFixed(2)} (limit 3)`);
    expect(cost.ratio).toBeLessThan(3);
  }, 300_000);
});
