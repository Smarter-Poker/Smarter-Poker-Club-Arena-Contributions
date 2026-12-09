/**
 * LAW (cost) theOmahaPeopleTablesPerPlayerAreFast (option omahaPeopleTablesArePerPlayer, default OFF; PLO lead-16
 * 2026-12-08; ported from lead-15's thePeopleCellsPerBettorAreFast, fe52c2e6; named in HorseOptionCostProof). The option
 * is a different table behind the same reads (one frame per decision); with telemetry armed it also makes the same
 * decision once more with the option off for its per-hand receipt. On real PLO4/PLO5 nodes it reaches:
 *  1. total decide time ON / OFF < 3, telemetry off and on;
 *  2. worst case: no decision's ON time (best of 3) exceeds 3 x its OFF time (best of 3) + 5 ms;
 *  3. slow tail: p99 of the ON times <= 3 x p99 of the OFF times.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { turnPotDecide } from './HorseOmahaTurnPotPrior.test-support.js';
import { PEOPLE_TABLES_LIVE_BASE as BASE } from './HorseOmahaPeopleTables.test-support.js';

const RATIO = 3;
const ON = Object.freeze({ ...BASE, omahaPeopleTablesArePerPlayer: true });
type Node = { gs: any; player: any };
const load = (f: string, every = 1): Node[] =>
  gunzipSync(readFileSync(join(__dirname, `${f}.states.ndjson.gz`)))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Node)
    .filter(
      (n, i) =>
        i % every === 0 && ['plo4', 'plo5'].includes(String(n.gs.gameVariant ?? '').toLowerCase())
    );
const NODES: Node[] = [
  ...load('HorseOmahaTurnPotPrior'),
  ...load('HorseOmahaBluffRollIsPriced'),
  ...load('HorseOmahaPeopleRaiseFold'),
  ...load('HorseOptionTailCost'),
  ...load('HorseOmahaFacingBetPriced', 20),
];
const best3 = (f: () => void): number => {
  let b = Number.POSITIVE_INFINITY;
  for (let r = 0; r < 3; r++) {
    const t = performance.now();
    f();
    b = Math.min(b, performance.now() - t);
  }
  return b;
};
const p99 = (xs: number[]): number =>
  [...xs].sort((a, b) => a - b)[Math.floor(0.99 * (xs.length - 1))];

describe('LAW theOmahaPeopleTablesPerPlayerAreFast', () => {
  it('measures real PLO4/PLO5 nodes', () => {
    expect(NODES.length).toBeGreaterThanOrEqual(300);
  });

  for (const telemetry of [false, true])
    it(`telemetry ${telemetry ? 'on' : 'off'}: on costs under ${RATIO}x off in total`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of NODES) turnPotDecide(n, ON, false, 1, telemetry);
        },
        () => {
          for (const n of NODES) turnPotDecide(n, BASE, false, 1, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[omahaPeopleTablesArePerPlayer telemetry ${telemetry ? 'on' : 'off'}] ${NODES.length} decisions ratio ${cost.ratio.toFixed(2)}`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 600_000);

  it('worst case and slow tail (telemetry on, the receipt counterfactual included)', () => {
    const on: number[] = [];
    const off: number[] = [];
    const worst: string[] = [];
    NODES.forEach((n, i) => {
      const a = best3(() => turnPotDecide(n, ON, false, 1, true));
      const b = best3(() => turnPotDecide(n, BASE, false, 1, true));
      on.push(a);
      off.push(b);
      if (a > RATIO * b + 5) worst.push(`${i}: on ${a.toFixed(2)} ms off ${b.toFixed(2)} ms`);
    });
    console.info(
      `[omahaPeopleTablesArePerPlayer] median per-decision on/off ${[...on.map((x, k) => x / Math.max(1e-9, off[k]))].sort((x, y) => x - y)[Math.floor(on.length / 2)].toFixed(2)}, p99 on ${p99(on).toFixed(2)} ms, off ${p99(off).toFixed(2)} ms`
    );
    expect(worst).toEqual([]);
    expect(p99(on)).toBeLessThanOrEqual(RATIO * p99(off));
  }, 900_000);
});
