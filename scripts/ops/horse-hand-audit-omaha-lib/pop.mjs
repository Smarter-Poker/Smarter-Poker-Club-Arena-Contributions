// Measured population rates from the hands being audited (every player, people and Horses; identity-free).
// They give the fold equity of bets and raises and the preflop range widths. Cells are shrunk toward a coarser cell.
import { sizeBucket } from './hand.mjs';
const SHRINK = 30;
export function measurePopulation(hands) {
  const c = new Map();
  const add = (k, hit) => {
    const x = c.get(k) ?? { n: 0, k: 0 };
    x.n++;
    if (hit) x.k++;
    c.set(k, x);
  };
  for (const h of hands) {
    if (h.bomb || h.rit) continue;
    const ds = h.decisions;
    // street openings: does the first player to act check, and when he does, does the street check through
    for (const st of ['flop', 'turn', 'river']) {
      const sd = ds.filter((x) => x.street === st);
      if (!sd.length) continue;
      const into = sd[0].live <= 2 ? 'hu' : 'mw';
      add(`firstcheck|${h.gv}|${st}|${into}`, sd[0].act === 'check');
      if (sd[0].act === 'check')
        add(
          `cthru|${h.gv}|${st}|${into}`,
          sd.every((x) => x.act === 'check')
        );
    }
    for (let i = 0; i < ds.length; i++) {
      const d = ds[i];
      if (d.street === 'preflop') {
        const k = Math.min(d.k, 3);
        if (d.toCall > 0 || k > 0) {
          add(`pf|${h.gv}|${k}|raise`, d.isRaise);
          add(`pf|${h.gv}|${k}|cont`, d.act !== 'fold');
        }
      }
      if (!d.isRaise) continue;
      // responders up to the next raise: did every one fold?
      const seen = new Set();
      let any = false,
        resp = 0;
      // responder type: 'p' when a person is among the players still to respond, else 'h' (grading only; the audit
      // prices a wager against the field it actually faced)
      const rt = d.liveUids.some((x) => x !== d.u && h.byUid.get(x) && !h.byUid.get(x).isHorse)
        ? 'p'
        : 'h';
      for (let j = i + 1; j < ds.length; j++) {
        const e = ds[j];
        if (e.street !== d.street) break;
        if (e.u === d.u || seen.has(e.u)) break;
        seen.add(e.u);
        resp++;
        if (e.act !== 'fold') {
          any = true;
          break;
        }
      }
      if (!resp) continue;
      const into = d.live <= 2 ? 'hu' : 'mw';
      if (d.street === 'preflop') add(`pffold|${h.gv}|${Math.min(d.k, 3)}|${into}|${rt}`, !any);
      else if (d.firstWager)
        add(
          `fold|${h.gv}|${d.street}|${sizeBucket(d.amt / Math.max(d.pot, 1e-9))}|${into}|${rt}`,
          !any
        );
      else add(`rfold|${h.gv}|${d.street}|${into}|${rt}`, !any);
    }
    measureContinuation(h, add, c);
  }
  return c;
}
/**
 * TWO-STREET CELLS (2026-12-01, SCORER2). The one-street price gives the check and call branches no later-street value
 * and prices a Horse's raise with rfold, which counts EVERY responder after ANY raise when a person is live (Horses
 * folding to people's raises sit in the "people" cell: Nov 20-24, people folding to a Horse's PLO5 flop raise .289 n90
 * vs the cell's .323; turn .429 n42 vs .487). The two-street price (grade.mjs, `two`) reads these cells, measured on
 * the audited hands themselves from public actions only, identity-free, keyed
 * c2|<what>|<type p/h>|<game>|<street>|<hu/mw>|<line>|<pot type sr/rr or size bucket>, where <line> is how the
 * street before ended (pf = the flop; x checked through; b a wager called; r a raise called): a player who called a raise
 * last street folds far less to the next bet than the unconditional cell says, so every continuation cell is read in the
 * line the priced option leads to. Shrinkage (SHRINK): the cell -> the same line over both pot types (or sizes) -> every
 * line pooled -> the default the caller passes (for fb: the one-street foldToBet of the same size):
 *   ct    a player checked to (every earlier player this street checked) bets          type = that player
 *   first the first player to act on the street bets                                    type = that player
 *   size  pot share of a first wager (mean of n, sum; line-free)                        type = the bettor
 *   fb    every responder to a HORSE's first wager folds (keyed by size bucket)          'p' if a person responds
 *   rvb   the first responder to a HORSE's first wager raises it                        type = the responder
 *   fr    every responder to a HORSE's postflop raise folds (up to the next raise; the rfold rule with the raiser
 *         fixed to a Horse)                                                            'p' if a person responds
 * The c2| prefix shares no prefix with the one-street keys, so every one-street rate is unchanged.
 */
export const potTypeAt = (h, di) =>
  h.decisions.slice(0, di).filter((e) => e.street === 'preflop' && e.isRaise && e.amt > h.bb + 1e-9)
    .length >= 2
    ? 'rr'
    : 'sr';
/** how the street before `street` ended in hand h: pf (flop), x (no wager), b (a wager, no raise), r (raised) */
export function lineBefore(h, street) {
  if (street === 'flop') return 'pf';
  const prev = { turn: 'flop', river: 'turn' }[street];
  const n = h.decisions.filter((e) => e.street === prev && e.isRaise).length;
  return n === 0 ? 'x' : n === 1 ? 'b' : 'r';
}
function measureContinuation(h, add, c) {
  if (h.bomb || h.rit) return;
  const ds = h.decisions;
  const typ = (u) => (h.byUid.get(u)?.isHorse ? 'h' : 'p');
  for (let i = 0; i < ds.length; i++) {
    const d = ds[i];
    if (d.street === 'preflop' || d.origin === 'forced') continue;
    const into = d.live <= 2 ? 'hu' : 'mw';
    const lineAt = lineBefore(h, d.street);
    const tail = `${h.gv}|${d.street}|${into}|${lineAt}|${potTypeAt(h, i)}`;
    if (d.toCall === 0 && d.streetLevel === 0) {
      const before = ds.slice(0, i).filter((e) => e.street === d.street && e.origin !== 'forced');
      if (!before.length) add(`c2|first|${typ(d.u)}|${tail}`, d.isRaise);
      else if (before.every((e) => e.act === 'check')) add(`c2|ct|${typ(d.u)}|${tail}`, d.isRaise);
    }
    if (d.firstWager) {
      const k = `c2|size|${typ(d.u)}|${h.gv}|${d.street}|${into}|${potTypeAt(h, i)}`;
      const x = c.get(k) ?? { n: 0, k: 0, sum: 0 };
      x.n++;
      x.sum += Math.min(3, (d.amt - d.myCom) / Math.max(d.pot, 1e-9));
      c.set(k, x);
    }
    if (!d.isRaise || !h.byUid.get(d.u)?.isHorse) continue;
    const resp = [];
    const seen = new Set();
    for (let j = i + 1; j < ds.length; j++) {
      const e = ds[j];
      if (e.street !== d.street || e.u === d.u || seen.has(e.u)) break;
      seen.add(e.u);
      resp.push(e);
      if (e.act !== 'fold') break;
    }
    if (!resp.length) continue;
    if (d.firstWager) {
      add(`c2|rvb|${typ(resp[0].u)}|${tail}`, resp[0].isRaise);
      add(
        `c2|fb|${resp.some((e) => typ(e.u) === 'p') ? 'p' : 'h'}|${h.gv}|${d.street}|${into}|${lineAt}|${sizeBucket((d.amt - d.myCom) / Math.max(d.pot, 1e-9))}`,
        resp.every((e) => e.act === 'fold')
      );
    } else
      add(
        `c2|fr|${resp.some((e) => typ(e.u) === 'p') ? 'p' : 'h'}|${tail}`,
        resp.every((e) => e.act === 'fold')
      );
  }
}
const pooledMemo = new WeakMap();
/** {n, k} pooled over every key with this prefix; memoised per population map (a measured map is never edited) */
function pooled(pop, prefix) {
  let m = pooledMemo.get(pop);
  if (!m) pooledMemo.set(pop, (m = new Map()));
  let p = m.get(prefix);
  if (!p) {
    p = [...pop]
      .filter(([k]) => k.startsWith(prefix))
      .reduce((a, [, v]) => ({ n: a.n + v.n, k: a.k + v.k }), { n: 0, k: 0 });
    m.set(prefix, p);
  }
  return p;
}
export function rate(pop, key, parentKey, dflt) {
  const x = pop.get(key) ?? { n: 0, k: 0 };
  let prior = dflt;
  if (parentKey) {
    const p = pooled(pop, parentKey);
    if (p.n > 0) prior = (p.k + SHRINK * dflt) / (p.n + SHRINK);
  }
  return (x.k + SHRINK * prior) / (x.n + SHRINK);
}
/** a two-street cell (measureContinuation): cell -> same line, both pot types (sizes) -> every line -> dflt */
export const contRate = (pop, what, typ, gv, st, into, line, last, dflt) => {
  const base = `c2|${what}|${typ}|${gv}|${st}|${into}|`;
  const allLines = rate(pop, base, base, dflt);
  return rate(pop, `${base}${line}|${last}`, `${base}${line}|`, allLines);
};
/** mean pot share of a first wager in the cell, shrunk the same way toward dflt */
export function contSize(pop, typ, gv, st, into, pt, dflt = 0.6) {
  const cell = (q) => pop.get(`c2|size|${typ}|${gv}|${st}|${into}|${q}`) ?? { n: 0, sum: 0 };
  const x = cell(pt);
  const p = ['sr', 'rr'].map(cell).reduce((a, v) => ({ n: a.n + v.n, sum: a.sum + v.sum }), {
    n: 0,
    sum: 0,
  });
  const prior = (p.sum + SHRINK * dflt) / (p.n + SHRINK);
  return (x.sum + SHRINK * prior) / (x.n + SHRINK);
}
// the cell for the responder type is shrunk toward the same cell over both types
export const foldToBet = (pop, gv, st, bucket, into, rt) =>
  rate(pop, `fold|${gv}|${st}|${bucket}|${into}|${rt}`, `fold|${gv}|${st}|${bucket}|${into}|`, 0.4);
export const foldToRaise = (pop, gv, st, into, rt) =>
  rate(pop, `rfold|${gv}|${st}|${into}|${rt}`, `rfold|${gv}|${st}|${into}|`, 0.3);
export const pfFoldToRaise = (pop, gv, k, into, rt) =>
  rate(
    pop,
    `pffold|${gv}|${Math.min(k, 3)}|${into}|${rt}`,
    `pffold|${gv}|${Math.min(k, 3)}|${into}|`,
    0.3
  );
export const pfRaiseRate = (pop, gv, k) => rate(pop, `pf|${gv}|${Math.min(k, 3)}|raise`, null, 0.1);
export const pfContRate = (pop, gv, k) => rate(pop, `pf|${gv}|${Math.min(k, 3)}|cont`, null, 0.4);
export const firstCheck = (pop, gv, st, into) =>
  rate(pop, `firstcheck|${gv}|${st}|${into}`, `firstcheck|${gv}|${st}|`, 0.5);
export const checkThrough = (pop, gv, st, into) =>
  rate(pop, `cthru|${gv}|${st}|${into}`, `cthru|${gv}|${st}|`, 0.5);
