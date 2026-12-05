/**
 * Offline compiler for HorseRunItTwicePeople.data.ts (option horseRunItTwiceIsPriced).
 * Pure: rows in, curve out. It never runs inside the engine and reads no database;
 * the rows are people's (never Horses') run-it-twice answers exported from the
 * public action logs (action_audit_logs engine_rit_* joined to the public all-in
 * equity). The SQL, the export and the sha256 of each input live with the option's
 * criteria file (docs/horse-option-authority.d/horseRunItTwiceIsPriced.md).
 */
import { runItTwiceVarianceShare, type RunItTwiceRole } from './HorseRunItTwiceCell.js';
import type { RunItTwicePeopleCurve } from './HorseRunItTwicePeople.data.js';

export interface RunItTwicePeopleRow {
  role: RunItTwiceRole;
  /** 1 = once / declined; 2 = two runs / accepted; 3 = three runs */
  runs: number;
  equity: number;
  potBB: number;
  playersAllIn: number;
  /**
   * An opaque key for the person who gave the answer, used ONLY to cap one person's weight
   * (maxPersonShare). Required when the cap is on. Never written to the curve: the output holds
   * aggregates only.
   */
  person?: string;
}

/**
 * Version 2 of the curve: no one person may carry more than this share of the people's weight in
 * a cell (a grid node's kernel weight, the three-run weight, and the pooled rates alike).
 * WHY ONE FIFTH. Under the rank rule (HorseRunItTwicePriced) the share of Horses that answer yes
 * in a cell IS the cell's rate, so when one person's answers leave the data the share of Horses
 * that change their answer equals the shift of the rate. With a person capped at share S of the
 * weight, that shift is at most S / (1 - S). The declared replay bar allows at most 25% of
 * answers to change when the most frequent person is removed (CRITERIA-RIT2 item 7b):
 * S / (1 - S) <= 0.25 gives S <= 0.20. Declared before any curve was compiled with it.
 * WHY A CAP AND NOT ONE PERSON ONE VOTE. The answers a player meets at a table are weighted by
 * how much each person plays, so activity is kept as it is up to the cap; one vote each would let
 * a person with a single answer far from the cell count as much as a regular. In the Nov 20 rows
 * one person gave 45% of all answers and decided the responder side on his own.
 */
export const RIT_CURVE_MAX_PERSON_SHARE = 0.2;

/**
 * The largest weight one person may keep so that nobody exceeds `share` of the capped total:
 * the fixed point c = share x sum(min(w, c)). Infinity when nobody exceeds it already. When fewer
 * people than 1 / share carry weight the cap cannot be met by anyone, and the answer is 0: the
 * cell then has no people's weight and falls back to the pooled rate through the shrink.
 */
export function runItTwicePersonCap(weights: readonly number[], share: number): number {
  const sorted = weights.filter((w) => w > 0).sort((a, b) => b - a);
  let rest = sorted.reduce((sum, w) => sum + w, 0);
  if (!(rest > 0) || sorted[0] <= share * rest) return Infinity;
  for (let m = 1; m <= sorted.length; m++) {
    rest -= sorted[m - 1];
    const room = 1 - share * m;
    if (!(room > 1e-12)) return sorted[m] ?? 0;
    const c = (share * Math.max(0, rest)) / room;
    if (c >= (sorted[m] ?? 0)) return c;
  }
  return 0;
}

export const RIT_CURVE_VARIANCE_GRID: readonly number[] = Array.from(
  { length: 21 },
  (_, i) => i / 20
);
export const RIT_CURVE_POT_BB_GRID: readonly number[] = [10, 20, 40, 80, 160, 320, 640];
/** Kernel bandwidths and shrink strength, declared in the criteria file before any replay. */
export const RIT_CURVE_BANDWIDTH_VARIANCE = 0.2;
export const RIT_CURVE_BANDWIDTH_LN_POT = 0.8;
export const RIT_CURVE_SHRINK_STRENGTH = 10;

const round4 = (x: number) => Math.round(x * 10000) / 10000;

export function compileRunItTwicePeopleCurve(
  rows: readonly RunItTwicePeopleRow[],
  meta: { source: string; window: string; maxPersonShare?: number }
): RunItTwicePeopleCurve {
  const share = meta.maxPersonShare;
  if (share !== undefined) {
    if (!(share > 0 && share < 1)) throw new Error('maxPersonShare must be inside (0, 1)');
    if (rows.some((r) => typeof r.person !== 'string' || r.person === ''))
      throw new Error('maxPersonShare needs a person key on every row');
  }
  const ok = rows.filter(
    (r) =>
      (r.role === 'chooser' || r.role === 'responder') &&
      Number.isFinite(r.equity) &&
      Number.isFinite(r.potBB) &&
      r.potBB > 0 &&
      Number.isFinite(r.runs)
  );
  const lnPotGrid = RIT_CURVE_POT_BB_GRID.map((p) => round4(Math.log(p)));
  const build = (role: RunItTwiceRole) => {
    const mine = ok
      .filter((r) => r.role === role)
      .map((r) => ({
        v: runItTwiceVarianceShare(r.equity, r.playersAllIn),
        lp: Math.log(Math.max(1, r.potBB)),
        multi: r.runs > 1 ? 1 : 0,
        three: r.runs === 3 ? 1 : 0,
        person: r.person ?? '',
      }));
    if (share !== undefined) return buildCapped(mine, lnPotGrid, share);
    const n = mine.length;
    const pooledMulti = n ? mine.reduce((s, r) => s + r.multi, 0) / n : 0;
    const multis = mine.filter((r) => r.multi === 1);
    const pooledThree = multis.length ? multis.reduce((s, r) => s + r.three, 0) / multis.length : 0;
    const k = RIT_CURVE_SHRINK_STRENGTH;
    const pMulti: number[][] = [];
    const pThree: number[][] = [];
    const nEff: number[][] = [];
    for (const v of RIT_CURVE_VARIANCE_GRID) {
      const rm: number[] = [];
      const rt: number[] = [];
      const rn: number[] = [];
      for (const lp of lnPotGrid) {
        let w = 0;
        let wy = 0;
        let w3 = 0;
        let w3y = 0;
        for (const r of mine) {
          const kw = Math.exp(
            -0.5 * ((r.v - v) / RIT_CURVE_BANDWIDTH_VARIANCE) ** 2 -
              0.5 * ((r.lp - lp) / RIT_CURVE_BANDWIDTH_LN_POT) ** 2
          );
          w += kw;
          wy += kw * r.multi;
          if (r.multi) {
            w3 += kw;
            w3y += kw * r.three;
          }
        }
        rm.push(round4((wy + k * pooledMulti) / (w + k)));
        rt.push(round4((w3y + k * pooledThree) / (w3 + k)));
        rn.push(Math.round(w * 10) / 10);
      }
      pMulti.push(rm);
      pThree.push(rt);
      nEff.push(rn);
    }
    return {
      n,
      pooledMulti: round4(pooledMulti),
      pooledThree: round4(pooledThree),
      pMulti,
      pThree,
      nEff,
    };
  };
  return {
    version: share === undefined ? 1 : 2,
    source: meta.source,
    window: meta.window,
    ...(share === undefined ? {} : { maxPersonShare: share }),
    varianceGrid: RIT_CURVE_VARIANCE_GRID.map(round4),
    lnPotGrid,
    roles: { chooser: build('chooser'), responder: build('responder') },
  };
}

interface CappedRow {
  v: number;
  lp: number;
  multi: number;
  three: number;
  person: string;
}

/**
 * One role of the version 2 curve. The same kernel, grid and shrink as version 1; the only
 * difference is that the weight is summed per person first and each person's sum is capped
 * (runItTwicePersonCap) before the rate is taken. A person's own rate in the cell is kept; only
 * how much he counts is limited.
 */
function buildCapped(mine: readonly CappedRow[], lnPotGrid: readonly number[], share: number) {
  const people = [...new Set(mine.map((r) => r.person))].sort();
  const index = new Map(people.map((p, i) => [p, i] as const));
  const who = mine.map((r) => index.get(r.person) as number);
  /** sum(min(w, c) x own rate) / sum(min(w, c)), with the capped weight */
  const capped = (w: readonly number[], wy: readonly number[]) => {
    const c = runItTwicePersonCap(w, share);
    let sw = 0;
    let swy = 0;
    for (let i = 0; i < w.length; i++) {
      if (!(w[i] > 0)) continue;
      const kept = Math.min(w[i], c);
      sw += kept;
      swy += kept * (wy[i] / w[i]);
    }
    return { sw, swy };
  };
  const zeros = () => new Array<number>(people.length).fill(0);
  const n = mine.length;
  const cnt = zeros();
  const cntMulti = zeros();
  const cntThree = zeros();
  mine.forEach((r, j) => {
    cnt[who[j]] += 1;
    cntMulti[who[j]] += r.multi;
    cntThree[who[j]] += r.three;
  });
  const pm = capped(cnt, cntMulti);
  const pt = capped(cntMulti, cntThree);
  const pooledMulti = pm.sw > 0 ? pm.swy / pm.sw : 0;
  const pooledThree = pt.sw > 0 ? pt.swy / pt.sw : 0;
  const k = RIT_CURVE_SHRINK_STRENGTH;
  const pMulti: number[][] = [];
  const pThree: number[][] = [];
  const nEff: number[][] = [];
  for (const v of RIT_CURVE_VARIANCE_GRID) {
    const rm: number[] = [];
    const rt: number[] = [];
    const rn: number[] = [];
    for (const lp of lnPotGrid) {
      const w = zeros();
      const wy = zeros();
      const w3 = zeros();
      const w3y = zeros();
      mine.forEach((r, j) => {
        const kw = Math.exp(
          -0.5 * ((r.v - v) / RIT_CURVE_BANDWIDTH_VARIANCE) ** 2 -
            0.5 * ((r.lp - lp) / RIT_CURVE_BANDWIDTH_LN_POT) ** 2
        );
        w[who[j]] += kw;
        wy[who[j]] += kw * r.multi;
        if (r.multi) {
          w3[who[j]] += kw;
          w3y[who[j]] += kw * r.three;
        }
      });
      const a = capped(w, wy);
      const b = capped(w3, w3y);
      rm.push(round4((a.swy + k * pooledMulti) / (a.sw + k)));
      rt.push(round4((b.swy + k * pooledThree) / (b.sw + k)));
      rn.push(Math.round(a.sw * 10) / 10);
    }
    pMulti.push(rm);
    pThree.push(rt);
    nEff.push(rn);
  }
  return {
    n,
    pooledMulti: round4(pooledMulti),
    pooledThree: round4(pooledThree),
    pMulti,
    pThree,
    nEff,
  };
}

/** The data file's text, deterministic for the same rows. */
export function renderRunItTwicePeopleCurveFile(curve: RunItTwicePeopleCurve): string {
  return (
    '/**\n * GENERATED by compileRunItTwicePeopleCurve (HorseRunItTwicePriced, option horseRunItTwiceIsPriced).\n' +
    ' * People only (never Horses), identity-free aggregates. Do not edit by hand: re-run the compiler.\n */\n' +
    'export interface RunItTwicePeopleRoleCurve {\n  readonly n: number;\n  readonly pooledMulti: number;\n  readonly pooledThree: number;\n' +
    '  readonly pMulti: readonly (readonly number[])[];\n  readonly pThree: readonly (readonly number[])[];\n  readonly nEff: readonly (readonly number[])[];\n}\n' +
    'export interface RunItTwicePeopleCurve {\n  readonly version: 1 | 2;\n  readonly source: string;\n  readonly window: string;\n' +
    "  /** version 2: no one person above this share of a cell's weight (compileRunItTwicePeopleCurve) */\n  readonly maxPersonShare?: number;\n" +
    '  readonly varianceGrid: readonly number[];\n  readonly lnPotGrid: readonly number[];\n' +
    '  readonly roles: { readonly chooser: RunItTwicePeopleRoleCurve; readonly responder: RunItTwicePeopleRoleCurve };\n}\n' +
    `export const RUN_IT_TWICE_PEOPLE_CURVE: RunItTwicePeopleCurve = ${JSON.stringify(curve)};\n`
  );
}
