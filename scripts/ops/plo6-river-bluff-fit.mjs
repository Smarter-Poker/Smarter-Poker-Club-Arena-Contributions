#!/usr/bin/env node
/**
 * PLO6 cash HEADS-UP RIVER BLUFF TABLES (PLO lead-16 worker plo6-bluff, 2026-12-08; owner order 2026-12-08 2:44 PM CST:
 * PLO6 Horse play is audited and improved fully). Feeds server/src/engine/HorsePlo6RiverBluffTables.json
 * (HorsePlo6RiverBluff.ts, option plo6RiverBluffIsPricedOnPeopleFolds).
 *
 *   fit --in <dir of pull files> --horses <json [{id}] of profiles.is_horse> --out <tables.json> --version <label>
 *                                                                          (run from server/ with node --import tsx)
 *
 * The pull files are SELECT-only extracts in the format of scripts/ops/omaha-facing-bet-range-fit.mjs `pull` (public
 * actions, and the hole cards of showdown entries with mucked = false only; never an unshown card).
 *
 * folds   PEOPLE's answers to a HORSE's first wager of a heads-up PLO6 river (the bluff is a Horse bet, so the data is
 *         people answering Horse bets only; an answer by a Horse never enters), by the bettor's line (agg / vsAgg /
 *         chk, read as the engine reads it: HorseOmahaPeopleFold.omahaPeopleFoldLineOf) and the size cell of the bet
 *         (a<40, b40-70, c70-110, d>110 per cent of the pot), and the same without the line (all). Each answer is
 *         counted once (one per hand). Every cell carries who answered: people, the top player's share (top1) and
 *         the top three's (top3). A cell is REFUSED when top1 > 1/3 or top3 > 2/3: one or three people's habits are
 *         not a population, and the engine then reads the line-and-size prior instead (HorsePlo6RiverBluff.ts).
 * ranges  the measured river ranges of omaha-river-opening-range-fit.mjs (checkfirst / ipstart / oopstart, split by
 *         whether the turn had a wager) fit on PEOPLE's shown PLO6 hands (six cards), with the same top1 / top3
 *         dominance per cell and the same refusal.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fitRiverOpeningRanges } from './omaha-river-opening-range-fit.mjs';

export const REFUSE_TOP1 = 1 / 3;
export const REFUSE_TOP3 = 2 / 3;
const FORCED = new Set(['sb', 'bb', 'ante', 'post', 'post_sb', 'post_bb', 'blind', 'small_blind', 'big_blind', 'straddle', 'bomb_ante', 'return']);
const W = (a) => a === 'bet' || a === 'raise' || a === 'all_in' || a === 'allin';
const sizeOf = (f) => (f < 0.4 ? 'a<40' : f < 0.7 ? 'b40-70' : f <= 1.1 ? 'c70-110' : 'd>110');
const r5 = (x) => Math.round(x * 1e5) / 1e5;

/** True when one player holds more than 1/3 of the cell or the top three more than 2/3. */
export function dominated(top1, top3) {
  return top1 > REFUSE_TOP1 || top3 > REFUSE_TOP3;
}

/** People's answers to Horse first wagers on a heads-up PLO6 river, by line and size; pure on its inputs. */
export function fitPlo6RiverFolds(rows, horses) {
  const HORSE = horses instanceof Set ? horses : new Set(horses);
  const cells = new Map();
  const add = (key, u, fold, raise, eq) => {
    const c = cells.get(key) ?? { n: 0, fold: 0, raise: 0, eq: 0, by: new Map() };
    c.n++;
    c.fold += fold;
    c.raise += raise;
    c.eq += eq;
    c.by.set(u, (c.by.get(u) ?? 0) + 1);
    cells.set(key, c);
  };
  let used = 0;
  for (const h of rows) {
    if (String(h.gv).toLowerCase() !== 'plo6') continue;
    if (h.bomb === true || h.cc2 || (Array.isArray(h.rit) && h.rit.length)) continue;
    const uidOf = new Map((h.pl ?? []).map((p) => [Number(p[0]), p[1]]));
    const acts = [];
    let rit = false;
    for (const a of h.ac ?? []) {
      const [seat, stage, act0, amt0, , pot, , auid, origin] = a;
      const act = String(act0 ?? '').toLowerCase();
      if (act.startsWith('rit_board')) rit = true;
      if (FORCED.has(act)) continue;
      const u = auid ?? uidOf.get(Number(seat));
      if (!u || !['preflop', 'flop', 'turn', 'river'].includes(stage)) continue;
      acts.push({ u, stage, act, amt: Number(amt0 ?? 0), pot: pot == null ? null : Number(pot), origin: origin ?? null });
    }
    if (rit) continue;
    const folded = new Set(acts.filter((x) => x.act === 'fold' && x.stage !== 'river').map((x) => x.u));
    const live = [...new Set((h.pl ?? []).map((p) => p[1]))].filter((u) => !folded.has(u));
    if (live.length !== 2) continue;
    const river = acts.filter((x) => x.stage === 'river');
    if (!river.length) continue;
    const i = W(river[0].act) ? 0 : river[0].act === 'check' && river[1] && W(river[1].act) ? 1 : -1;
    if (i < 0) continue;
    const b = river[i];
    const r = river[i + 1];
    // a HORSE bet answered by a PERSON only
    if (!HORSE.has(b.u) || !r || r.u === b.u || HORSE.has(r.u) || r.origin === 'horse_policy') continue;
    if (!(b.pot > 0) || !(b.amt > 0)) continue;
    used++;
    let last = null;
    for (const x of acts) if (x.stage === 'turn' && W(x.act)) last = x.u;
    const line = last === null ? 'chk' : last === b.u ? 'agg' : 'vsAgg';
    const size = sizeOf(b.amt / b.pot);
    const fold = r.act === 'fold' ? 1 : 0;
    const raise = W(r.act) ? 1 : 0;
    const eq = b.amt / (b.pot + b.amt);
    add(`plo6|river|all|${size}`, r.u, fold, raise, eq);
    add(`plo6|river|${line}|${size}`, r.u, fold, raise, eq);
  }
  const out = {};
  for (const [k, c] of [...cells].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const xs = [...c.by.values()].sort((a, b) => b - a);
    const top1 = r5(xs[0] / c.n);
    const top3 = r5((xs[0] + (xs[1] ?? 0) + (xs[2] ?? 0)) / c.n);
    out[k] = { n: c.n, fold: c.fold, raise: c.raise, eq: r5(c.eq), people: xs.length, top1, top3, refused: dominated(top1, top3) };
  }
  return { cells: out, used };
}

/** The whole table, pure on its inputs. */
export async function fitPlo6RiverBluff(rows, horses, version = 'test') {
  const folds = fitPlo6RiverFolds(rows, horses);
  const ranges = await fitRiverOpeningRanges(rows, horses, version, ['plo6']);
  const rangeCells = {};
  for (const [k, c] of Object.entries(ranges.cells))
    rangeCells[k] = { ...c, refused: dominated(c.top1 ?? 1, c.top3 ?? 1) };
  return {
    version,
    note: 'Measured by scripts/ops/plo6-river-bluff-fit.mjs from PLO6 cash hand_history. folds: PEOPLE answering a HORSE first wager on a heads-up river (answers counted once), by bettor line and size. ranges: PEOPLE shown PLO6 river hands (omaha-river-opening-range-fit.mjs, six cards). A cell is refused when its top player holds more than 1/3 of it or the top three more than 2/3; the engine then reads the line-and-size prior.',
    source: { ...ranges.source, foldAnswersUsed: folds.used },
    refuse: { top1: r5(REFUSE_TOP1), top3: r5(REFUSE_TOP3) },
    binEdges: ranges.binEdges,
    folds: folds.cells,
    ranges: rangeCells,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    if (i >= 0 && argv[i + 1] !== undefined) return argv[i + 1];
    throw new Error(`--${name} is required`);
  };
  if (argv[0] !== 'fit') {
    console.log('usage: fit --in <dir> --horses <json> --out <tables.json> --version <label>');
    return;
  }
  const horses = JSON.parse(readFileSync(resolve(arg('horses')), 'utf8')).map((r) => r.id);
  if (!horses.length) throw new Error('--horses is empty: the people-only cells need the Horse list');
  const dir = resolve(arg('in'));
  const rows = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    let r;
    try { r = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { continue; }
    if (Array.isArray(r)) for (const h of r) rows.push(h);
  }
  const tables = await fitPlo6RiverBluff(rows, horses, arg('version'));
  writeFileSync(resolve(arg('out')), JSON.stringify(tables, null, 1) + '\n');
  console.log(JSON.stringify({ source: tables.source, folds: tables.folds, ranges: Object.fromEntries(Object.entries(tables.ranges).map(([k, c]) => [k, [c.n, c.shown, c.people, c.top1, c.top3, c.refused]])) }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
