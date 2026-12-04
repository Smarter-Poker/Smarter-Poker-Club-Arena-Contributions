import { describe, expect, it } from 'vitest';
import { SOLO_THRESHOLDS, evaluateSoloSignals, type SoloCount } from './soloSignals.js';

const POSITIONS = ['BTN', 'CO', 'EP', 'SB', 'BB'] as const;
/** a life map with the given [n, hits] per position for one statistic */
function life(stat: string, cells: readonly SoloCount[]): Record<string, SoloCount> {
  const out: Record<string, SoloCount> = {};
  POSITIONS.forEach((p, i) => {
    if (cells[i]) out[`${stat}@${p}`] = cells[i];
  });
  return out;
}
const same = (n: number, hits: number): SoloCount[] => POSITIONS.map(() => [n, hits]);
/** five positions of 2,000 hands whose hit counts are 500 plus the given offsets (offsets sum to zero) */
const around = (offsets: readonly number[]): SoloCount[] => offsets.map((d) => [2000, 500 + d]);
/** the statistic and tail written out independently of the module, for offsets around 500 of 2,000 */
function expected(offsets: readonly number[]): { q: number; tail: number } {
  const q = offsets.reduce((s, d) => s + (d * d) / (2000 * 0.25 * 0.75), 0);
  return { q, tail: 1 - Math.exp(-q / 2) * (1 + q / 2) };
}

describe('thresholds are the documented ones', () => {
  it('pins every number docs/player-hud/INTEGRITY.md states', () => {
    expect(SOLO_THRESHOLDS).toEqual({ minCellVariance: 100, chance: 0.001 });
    expect(Object.isFrozen(SOLO_THRESHOLDS)).toBe(true);
  });
});

for (const [id, stat, title] of [
  ['uniformity.vpipByPosition', 'pf.vpip', 'VPIP'],
  ['uniformity.pfrByPosition', 'pf.pfr', 'PFR'],
] as const) {
  describe(id, () => {
    const signal = (cells: readonly SoloCount[]) => {
      const hit = evaluateSoloSignals(life(stat, cells)).signals.filter((s) => s.id === id);
      expect(hit).toHaveLength(1);
      return hit[0];
    };

    it('review: the same count in every position over 10,000 hands', () => {
      const s = signal(same(2000, 500));
      expect(s.status).toBe('review');
      expect(s.statistic).toBe(0);
      expect(s.chance).toBe(0);
      expect(s.score).toBe(1);
      expect(s.counts).toEqual({
        'BTN.n': 2000,
        'BTN.hits': 500,
        'CO.n': 2000,
        'CO.hits': 500,
        'EP.n': 2000,
        'EP.hits': 500,
        'SB.n': 2000,
        'SB.hits': 500,
        'BB.n': 2000,
        'BB.hits': 500,
        n: 10000,
        hits: 2500,
      });
      expect(s.reason).toBe(
        `${title} is 25.0%, 25.0%, 25.0%, 25.0%, 25.0% across BTN, CO, EP, SB, BB over 10,000 hands. Chance alone would leave the five positions this alike less than 1 in 1,000,000,000, even for a player who plays every position the same way. Review only: this does not establish how the account is played.`
      );
    });

    it('quiet: ordinary chance differences between positions played at one true rate', () => {
      // deviations of about one standard deviation (19 hands) each
      const s = signal(around([19, -12, 4, -25, 14]));
      expect(s.status).toBe('quiet');
      expect(s.score).toBe(0);
      expect(s.statistic).toBeCloseTo(expected([19, -12, 4, -25, 14]).q, 10);
      expect(s.reason).toContain('The positions differ at least as much as chance alone produces.');
    });

    it('quiet: a player who plays the button more than the blinds', () => {
      const s = signal([
        [2000, 900],
        [2000, 640],
        [6000, 1100],
        [2000, 560],
        [2000, 420],
      ]);
      expect(s.status).toBe('quiet');
      expect(s.statistic).toBeGreaterThan(400);
      expect(s.chance).toBeGreaterThan(0.999999);
    });

    it('boundary: offsets (3, -3, 1, -1, 0) are inside the bound, (3, -3, 2, -2, 0) are outside', () => {
      const inside = signal(around([3, -3, 1, -1, 0]));
      const want = expected([3, -3, 1, -1, 0]);
      expect(want.tail).toBeLessThan(0.0005);
      expect(inside.status).toBe('review');
      expect(inside.statistic).toBeCloseTo(want.q, 12);
      expect(inside.chance).toBeCloseTo(want.tail, 12);
      expect(inside.score).toBeCloseTo(1 - want.tail / 0.001, 9);

      const outside = signal(around([3, -3, 2, -2, 0]));
      const over = expected([3, -3, 2, -2, 0]);
      expect(over.tail).toBeGreaterThan(0.0005);
      expect(outside.status).toBe('quiet');
      expect(outside.chance).toBeCloseTo(over.tail, 12);
    });

    it('thin sample boundary: 400 hands a position at 50% is just enough, 399 in one is not', () => {
      // n * p * (1 - p) = 400 * 0.25 = 100 exactly
      expect(signal(same(400, 200)).status).toBe('review');
      const cells = same(400, 200);
      cells[2] = [399, 200];
      const s = signal(cells);
      expect(s.status).toBe('thin');
      expect(s.statistic).toBeNull();
      expect(s.chance).toBeNull();
      expect(s.reason).toBe(
        `Thin sample: the least-played position has 399 hands at an overall ${title} of 50.0%; too few to tell a real pattern from chance.`
      );
    });

    it('thin: identical counts on a small sample say nothing', () => {
      for (const cells of [same(10, 3), same(100, 25), same(500, 125), same(399, 199)])
        expect(signal(cells).status).toBe('thin');
    });

    it('thin: a rate of zero or one has no spread to measure', () => {
      expect(signal(same(5000, 0)).status).toBe('thin');
      expect(signal(same(5000, 5000)).status).toBe('thin');
    });

    it('thin: a missing or impossible position count', () => {
      const four = signal(same(2000, 500).slice(0, 4));
      expect(four.status).toBe('thin');
      expect(four.reason).toBe(`Thin sample: ${title} counts exist for 4 of the 5 positions.`);
      for (const bad of [
        [2000, 2001],
        [-1, 0],
        [2000.5, 500],
        [Number.NaN, 1],
      ] as SoloCount[]) {
        const cells = same(2000, 500);
        cells[0] = bad;
        expect(signal(cells).status, JSON.stringify(bad)).toBe('thin');
      }
    });
  });
}

describe('the solo result', () => {
  it('an empty profile is thin twice and asks for nothing', () => {
    const r = evaluateSoloSignals({});
    expect(r.signals.map((s) => `${s.id}:${s.status}`)).toEqual([
      'uniformity.vpipByPosition:thin',
      'uniformity.pfrByPosition:thin',
    ]);
    expect(r.review).toBe(false);
    expect(r.score).toBe(0);
  });

  it('review when either statistic says so; the score is the stronger one', () => {
    const r = evaluateSoloSignals({
      ...life('pf.vpip', around([3, -3, 1, -1, 0])),
      ...life('pf.pfr', around([40, -31, 9, -30, 12])),
    });
    expect(r.signals.map((s) => s.status)).toEqual(['review', 'quiet']);
    expect(r.review).toBe(true);
    expect(r.score).toBe(r.signals[0].score);
  });

  it('reads the ten position counts and nothing else in the map', () => {
    const base = { ...life('pf.vpip', same(2000, 500)), ...life('pf.pfr', same(2000, 380)) };
    const noisy = {
      ...base,
      'pf.vpip': [10000, 2500] as SoloCount,
      'pf.vpip@d1': [1, 1] as SoloCount,
      'sd.wsd': [5, 5] as SoloCount,
      anything: [7, 7] as SoloCount,
    };
    expect(evaluateSoloSignals(noisy)).toEqual(evaluateSoloSignals(base));
  });

  it('is pure: the same counts give the same result and the map is not changed', () => {
    const map = life('pf.vpip', around([3, -3, 1, -1, 0]));
    const before = JSON.stringify(map);
    expect(evaluateSoloSignals(map)).toEqual(evaluateSoloSignals(map));
    expect(JSON.stringify(map)).toBe(before);
  });

  it('no reason contains an em dash', () => {
    for (const cells of [same(2000, 500), same(10, 3), around([19, -12, 4, -25, 14])])
      for (const s of evaluateSoloSignals(life('pf.vpip', cells)).signals)
        expect(
          [...s.reason].some((ch) => ch.charCodeAt(0) === 0x2014 || ch.charCodeAt(0) === 0x2013)
        ).toBe(false);
  });
});
