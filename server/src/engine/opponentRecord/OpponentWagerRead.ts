/**
 * AGGREAD v2 — HIS WAGERS READ FROM HIS ONE RECORD (opponentWagerFrequencyPricesTheCall v2; lane AGGREAD, lead-15,
 * 2026-12-05; design l14-aggread/V2-DESIGN.md, bars BARS-V2.md a312887a). Pure and deterministic: no store, no draw.
 *
 * WHY v1 FAILED (root cause, docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md): v1 turned his wager FREQUENCY into his
 * non-value share (q = 1 - (1 - q0) f0 / rate): every wager above people's rate was presumed a bluff, so an honest
 * frequent bettor and a pure bluffer with the same counts read the same (a 70% honest bettor read 60% non-value), and
 * q was anchored on people's pooled 0.40 whatever he had shown.
 *
 * v2. Per cell (street x line x players) his wagers are value at rate v and non-value at rate b. The evidence:
 *  F  his first wagers (or raises of a bet) per opportunity:           wagers ~ Bin(opps, r),  r = v + b;
 *  S  his CALLED wagers that closed the street and were RESOLVED at showdown (the one record's `vsl`, shown or
 *     mucked): non-value ~ Bin(resolved, q), q = b / (v + b). The called sample is chosen by the CALLER's hand, not
 *     his, so it is taken as an unbiased sample of his composition on that line (stated assumption; bar C grades it);
 *  R  his folds when his first wager is raised: folds ~ Bin(raised, phi_v + (phi_b - phi_v) q) (people-measured).
 * Prior (people only, Nov 4-20): r ~ Beta(f0 kf, (1 - f0) kf); logit q | r ~ Normal(logit q0 + beta (logit r -
 * logit f0), tau). beta is the MEASURED relation of composition to frequency across people (v1 was beta = infinity in
 * effect: every extra wager a bluff). Shrink order: his own record in this game (weight 1) -> his record in the OTHER
 * games (the same cell, likelihood at the measured carry rhoF / rhoQ) -> people (the prior) -> theory (the price's
 * own reference when people's cell is unmeasured). Posterior on a fixed grid; q = posterior mean, band = its 16 / 84%
 * points. No count floor, no hand-count step, nothing keyed to a player.
 */
import type { HudFamily } from '../opponentHud/OpponentHudProfile.js';

export type WagerLine = 'stab' | 'lead' | 'raise';
/** His cells of one game: f `${s}.${line}.${hu|mw}` [opps, wagers]; s `${s}.${line}` [resolved, non-value];
 *  r `${s}.${hu|mw}` [raised, folded]; s in t|r. */
export interface WagerCells {
  f: Record<string, [number, number]>;
  s: Record<string, [number, number]>;
  r: Record<string, [number, number]>;
}
export interface WagerReadConstants {
  version: string;
  /** people's rate and prior strength per family per `${s}.${line}.${pl}` */
  f: Partial<Record<HudFamily, Record<string, [number, number]>>>;
  /** people's resolved non-value share and between-people logit sd per family per `${s}.${line}` */
  q: Partial<Record<HudFamily, Record<string, [number, number]>>>;
  /** measured slope of logit q on logit r across people, per family */
  beta: Partial<Record<HudFamily, number>>;
  /** fold to a raise of his first wager: [phi_v, phi_b] per family per street */
  phi: Partial<Record<HudFamily, Record<string, [number, number]>>>;
  /** measured carry of a player's deviation across games: rate, composition */
  rhoF: number;
  rhoQ: number;
}
export interface WagerRead {
  q: number;
  qLo: number;
  qHi: number;
  /** people's q for the cell (the unit the price's reference is moved from) */
  q0: number;
  /** evidence used: own game F opps, S resolved, R raised; other games' F opps + S resolved */
  n: [number, number, number, number];
}

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const logit = (p: number): number => {
  const x = Math.min(1 - 1e-6, Math.max(1e-6, p));
  return Math.log(x / (1 - x));
};
const cnt = (c: readonly number[] | undefined): [number, number] => {
  const n = c && fin(c[0]) && c[0] > 0 ? c[0] : 0;
  const h = c && fin(c[1]) ? Math.max(0, Math.min(n, c[1])) : 0;
  return [n, h];
};
const G = 48;
const GRID = Array.from({ length: G }, (_, i) => (i + 0.5) / G);
const LG = GRID.map(logit);
const L1 = GRID.map((x) => Math.log(x));
const L0 = GRID.map((x) => Math.log(1 - x));

/** The street key of a decision street. */
export const wagerStreetKey = (street: 'turn' | 'river'): 't' | 'r' =>
  street === 'turn' ? 't' : 'r';

/**
 * His read for one wager. `cells` = his cells per game (absent = none on file). Null when people's rate cell is not
 * measured for this game (the price stands as it is). `theoryQ0` = the price's own reference non-value share, the
 * prior centre when people's composition cell is not measured.
 */
export function opponentWagerRead(
  cells: Partial<Record<HudFamily, WagerCells | undefined>>,
  family: HudFamily,
  street: 'turn' | 'river',
  line: WagerLine,
  players: 'hu' | 'mw',
  c: WagerReadConstants,
  theoryQ0: number
): WagerRead | null {
  const s = wagerStreetKey(street);
  const fk = `${s}.${line}.${players}`;
  const qk = `${s}.${line}`;
  const rk = `${s}.${players}`;
  const fc = c.f[family]?.[fk];
  if (!fc || !(fc[0] > 0 && fc[0] < 1) || !(fc[1] > 0)) return null;
  const [f0, kf] = fc;
  const qc = c.q[family]?.[qk];
  const q0 =
    qc && qc[0] > 0 && qc[0] < 1
      ? qc[0]
      : fin(theoryQ0)
        ? Math.min(0.99, Math.max(0.01, theoryQ0))
        : 0.5;
  const tau = qc && qc[1] > 0 ? qc[1] : 1;
  const beta = fin(c.beta[family]) ? (c.beta[family] as number) : 0;
  const ph = c.phi[family]?.[s];
  // likelihood weights per game: this game 1, the others at the measured carry
  let rF = 0;
  let wF = 0;
  let sN = 0;
  let sH = 0;
  let rN = 0;
  let rH = 0;
  const n: [number, number, number, number] = [0, 0, 0, 0];
  for (const fam of (Object.keys(cells) as HudFamily[]).sort()) {
    const x = cells[fam];
    if (!x) continue;
    const own = fam === family;
    const wf = own ? 1 : Math.max(0, c.rhoF);
    const wq = own ? 1 : Math.max(0, c.rhoQ);
    const [a, b] = cnt(x.f?.[fk]);
    const [d, e] = cnt(x.s?.[qk]);
    rF += wf * b;
    wF += wf * (a - b);
    sN += wq * (d - e);
    sH += wq * e;
    if (own) {
      const [g, h] = line === 'raise' ? [0, 0] : cnt(x.r?.[rk]);
      rN += g - h;
      rH += h;
      n[0] = a;
      n[1] = d;
      n[2] = g;
    } else n[3] += a + d;
  }
  const lf0 = logit(f0);
  const lq0 = logit(q0);
  const post = new Float64Array(G * G);
  let mx = -Infinity;
  for (let i = 0; i < G; i++) {
    const lr = (f0 * kf - 1) * L1[i]! + ((1 - f0) * kf - 1) * L0[i]! + rF * L1[i]! + wF * L0[i]!;
    const m = lq0 + beta * (LG[i]! - lf0);
    for (let j = 0; j < G; j++) {
      const z = (LG[j]! - m) / tau;
      let l = lr - 0.5 * z * z - L1[j]! - L0[j]! + sH * L1[j]! + sN * L0[j]!;
      if (ph && rH + rN > 0) {
        const p = Math.min(0.999, Math.max(0.001, ph[0] + (ph[1] - ph[0]) * GRID[j]!));
        l += rH * Math.log(p) + rN * Math.log(1 - p);
      }
      post[i * G + j] = l;
      if (l > mx) mx = l;
    }
  }
  const mq = new Float64Array(G);
  let tot = 0;
  for (let i = 0; i < G; i++)
    for (let j = 0; j < G; j++) {
      const w = Math.exp(post[i * G + j]! - mx);
      mq[j] = mq[j]! + w;
      tot += w;
    }
  let mean = 0;
  for (let j = 0; j < G; j++) mean += (mq[j]! / tot) * GRID[j]!;
  const quant = (p: number): number => {
    let acc = 0;
    for (let j = 0; j < G; j++) {
      const w = mq[j]! / tot;
      if (acc + w >= p) return (j + (p - acc) / w) / G;
      acc += w;
    }
    return 1;
  };
  return { q: mean, qLo: quant(0.16), qHi: quant(0.84), q0, n };
}

/** The price's reference non-value share moved by his read's logit offset from people's cell (theory unit bridge). */
export function wagerReadInPriceUnit(ref: number, read: WagerRead, at: number): number {
  const x = logit(ref) + logit(at) - logit(read.q0);
  return 1 / (1 + Math.exp(-x));
}

/** His cells of one game from his HUD profile (life counts, exact counters) and the one record's vsl section. */
export function wagerCellsOfProfile(p: {
  life?: Record<string, readonly number[]>;
  xc?: Record<string, number>;
  orec?: { vsl?: Record<string, readonly number[]> };
}): WagerCells {
  const f: WagerCells['f'] = {};
  const s: WagerCells['s'] = {};
  const r: WagerCells['r'] = {};
  for (const st of ['t', 'r'])
    for (const pl of ['hu', 'mw']) {
      for (const ln of ['stab', 'lead']) {
        const c = cnt(p.life?.[`${st}.${ln}.${pl}`]);
        if (c[0] > 0) f[`${st}.${ln}.${pl}`] = c;
      }
      const rb = cnt(p.life?.[`${st}.rBet.${pl}`]);
      if (rb[0] > 0) f[`${st}.raise.${pl}`] = rb;
      const o = p.xc?.[`${st}.fwr.${pl}.opps`] ?? 0;
      if (o > 0) r[`${st}.${pl}`] = cnt([o, p.xc?.[`${st}.fwr.${pl}.fold`] ?? 0]);
    }
  for (const [k, v] of Object.entries(p.orec?.vsl ?? {})) {
    const key = k.split('.').slice(0, 2).join('.');
    const c = cnt(v);
    const e = (s[key] ??= [0, 0]);
    e[0] += c[0];
    e[1] += c[1];
  }
  return { f, s, r };
}
