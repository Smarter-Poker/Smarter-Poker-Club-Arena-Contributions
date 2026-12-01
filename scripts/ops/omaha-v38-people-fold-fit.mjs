#!/usr/bin/env node
/**
 * PLO4 / PLO5 cash HEADS-UP PEOPLE-ONLY FOLD TO A FIRST FLOP OR TURN WAGER, BY LINE, POT TYPE AND SIZE (PLO-OWNER
 * lead-11 lane bluff, 2026-11-29). Feeds server/src/engine/HorseOmahaV38PeopleFoldTables.json
 * (HorseOmahaV38PeopleFold.ts, option omahaFlopTurnBluffIsLinePriced).
 *
 *   fit --in <dir>[,<dir>...] --out <tables.json> --version <label> [--keep-fold <tables.json>]
 *
 * Also fits the LEAD cells (PLO-OWNER lead-12 lane line2, 2026-12-01): the chance a PERSON wagers with nothing to call
 * heads-up, first to act or checked to, by game | street | role | his line | pot type. The line price reads them as
 * the chance a check (or a called bet) reaches the next street with the Horse first to bet. --keep-fold keeps the
 * fold cells of an existing table unchanged and fits only the lead cells.
 *
 * Input: SELECT-only hand-audit extracts (public actions only are read; the shown-card columns hc / sd are deleted on
 * read and never used): rows {id, created_at, gv, bomb, cc2, rit, pl: [[seat, userId, stack, name, isHorse]...],
 * ac: [[seat, stage, action, amount, origin, dead, pot, toCall, userId]...]}.
 *
 * One answer per spot: a heads-up street (two players live), the first wager of the street, and the answer of the
 * other player when that player is a PERSON (profiles.is_horse false in the row, and the action not made by the Horse
 * policy). A Horse answer never enters a cell; the stored HUD population rows are not read. The bettor may be anyone.
 * Cells: game | street | line | pot | size. line = the bettor's line as the engine reads it: agg (he made the last
 * bet / raise / all-in of the street before; preflop for the flop), vsAgg (the other player did), chk (nobody did);
 * pot = L limped, S single-raised, R re-raised (preflop raises 0 / 1 / 2+); size of B over the pot P before it (a<40,
 * b40-70, c70-110, d>110). Parents: line 'all' and pot 'all'. Each cell keeps n answers, folds, raises and eq = the sum
 * of the equilibrium fold B / (P + B) of the bets answered.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : dflt;
};
const FORCED = new Set([
  'sb',
  'bb',
  'ante',
  'post',
  'post_sb',
  'post_bb',
  'blind',
  'straddle',
  'bomb_ante',
]);
const WAGER = new Set(['bet', 'raise', 'all_in', 'allin']);
export const sizeOf = (f) =>
  f < 0.4 ? 'a<40' : f < 0.7 ? 'b40-70' : f <= 1.1 ? 'c70-110' : 'd>110';
const STREETS = ['preflop', 'flop', 'turn', 'river'];

/** Public decisions of one hand with the pot before each and the street's wager level. */
export function decisionsOf(h) {
  const level = { preflop: 0, flop: 0, turn: 0, river: 0 };
  const com = new Map();
  let dead = 0;
  const folded = new Set();
  const seats = new Set((h.pl ?? []).map((p) => Number(p[0])));
  const out = [];
  for (const a of h.ac ?? []) {
    const [seat, stage, act0, amt0, origin, dd] = a;
    const act = String(act0 ?? '').toLowerCase();
    if (!(stage in level)) continue;
    const s = Number(seat);
    const amt = Number(amt0 ?? 0);
    const k = `${s}|${stage}`;
    const c = com.get(k) ?? 0;
    if (!FORCED.has(act)) {
      const live = [...seats].filter((x) => !folded.has(x)).length;
      const pot = [...com.values()].reduce((x, y) => x + y, 0) + dead;
      const raise =
        act === 'bet' ||
        act === 'raise' ||
        ((act === 'all_in' || act === 'allin') && amt > level[stage] + 1e-9);
      out.push({
        seat: s,
        street: stage,
        act,
        amt: raise ? amt - c : amt,
        pot,
        raise,
        live,
        level: level[stage],
        origin: origin ?? null,
      });
    }
    if (act === 'fold') folded.add(s);
    else if (dd === true || act === 'ante' || act === 'bomb_ante') dead += amt;
    else if (WAGER.has(act)) {
      if (amt > level[stage] + 1e-9) level[stage] = amt;
      com.set(k, Math.max(c, amt));
    } else if (
      act === 'call' ||
      act === 'sb' ||
      act === 'bb' ||
      act === 'post' ||
      act === 'straddle' ||
      act === 'blind'
    ) {
      com.set(k, c + amt);
      if (c + amt > level[stage]) level[stage] = c + amt;
    }
  }
  return out;
}

export function lineOf(d, prev, seat) {
  let last = null;
  for (const x of d) if (x.street === prev && x.raise) last = x.seat;
  return last === null ? 'chk' : last === seat ? 'agg' : 'vsAgg';
}

function main() {
  if (argv[0] !== 'fit') {
    console.error(
      'usage: fit --in <dir>[,<dir>] --out <json> --version <label> [--keep-fold <json>]'
    );
    process.exit(2);
  }
  const cells = {};
  const add = (key, fold, raise, eq) => {
    const c = (cells[key] ??= { n: 0, fold: 0, raise: 0, eq: 0 });
    c.n++;
    c.fold += fold;
    c.raise += raise;
    c.eq += eq;
  };
  const lead = {};
  const addLead = (key, bet) => {
    const c = (lead[key] ??= { n: 0, bet: 0 });
    c.n++;
    c.bet += bet;
  };
  const seen = new Set();
  let read = 0,
    used = 0,
    from = null,
    to = null;
  for (const dir of String(arg('in')).split(',')) {
    for (const f of readdirSync(dir)
      .filter((x) => x.endsWith('.json'))
      .sort()) {
      let rows;
      try {
        rows = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      } catch {
        continue;
      }
      if (!Array.isArray(rows)) continue;
      for (const h of rows) {
        delete h.hc;
        delete h.sd;
        if (seen.has(h.id)) continue;
        seen.add(h.id);
        read++;
        const v = String(h.gv ?? '').toLowerCase();
        if (v !== 'plo4' && v !== 'plo5') continue;
        if (h.bomb === true || h.cc2 || (Array.isArray(h.rit) && h.rit.length)) continue;
        const horse = new Map((h.pl ?? []).map((p) => [Number(p[0]), p[4] === true]));
        const d = decisionsOf(h);
        used++;
        const t = String(h.created_at);
        if (!from || t < from) from = t;
        if (!to || t > to) to = t;
        const pf = d.filter((x) => x.street === 'preflop' && x.raise).length;
        const pot = pf === 0 ? 'L' : pf === 1 ? 'S' : 'R';
        // LEAD cells (omahaFlopTurnBluffIsLinePriced, the line price's check-through chances): a heads-up street with
        // nothing to call; the PERSON first to act ('first') or checked to ('checkedTo'); bet = he wagers.
        for (const st of ['flop', 'turn', 'river']) {
          const sd = d.filter((x) => x.street === st);
          if (!sd.length || sd[0].live !== 2 || sd[0].level !== 0) continue;
          const prev = STREETS[STREETS.indexOf(st) - 1];
          const take = (x, role) => {
            if (!x || horse.get(x.seat) !== false || x.origin === 'horse_policy') return;
            const line = lineOf(d, prev, x.seat);
            const bet = x.raise ? 1 : 0;
            addLead(`${v}|${st}|${role}|all|all`, bet);
            addLead(`${v}|${st}|${role}|${line}|all`, bet);
            addLead(`${v}|${st}|${role}|${line}|${pot}`, bet);
          };
          take(sd[0], 'first');
          if (sd[0].act === 'check' && sd[1] && sd[1].seat !== sd[0].seat && sd[1].level === 0)
            take(sd[1], 'checkedTo');
        }
        for (const st of ['flop', 'turn']) {
          const sd = d.filter((x) => x.street === st);
          const i = sd.findIndex((x) => x.raise);
          if (i < 0) continue;
          const b = sd[i];
          if (b.level !== 0 || b.live !== 2 || !(b.pot > 0) || !(b.amt > 0)) continue;
          const r = sd.slice(i + 1).find((x) => x.seat !== b.seat);
          // people only: a responder who is a Horse, or an answer the Horse policy made, never enters a cell
          if (!r || horse.get(r.seat) !== false || r.origin === 'horse_policy') continue;
          const line = lineOf(d, STREETS[STREETS.indexOf(st) - 1], b.seat);
          const sz = sizeOf(b.amt / b.pot);
          const fold = r.act === 'fold' ? 1 : 0;
          const raise = r.raise ? 1 : 0;
          const eq = b.amt / (b.pot + b.amt);
          add(`${v}|${st}|all|all|${sz}`, fold, raise, eq);
          add(`${v}|${st}|all|${pot}|${sz}`, fold, raise, eq);
          add(`${v}|${st}|${line}|${pot}|${sz}`, fold, raise, eq);
        }
      }
    }
  }
  for (const c of Object.values(cells)) c.eq = Math.round(c.eq * 1e4) / 1e4;
  // --keep-fold <tables.json>: keep the fold cells (and their source) of an existing table; fit only the lead cells
  const keep = arg('keep-fold', null) ? JSON.parse(readFileSync(arg('keep-fold'), 'utf8')) : null;
  const out = {
    version: arg('version', 'v1'),
    note: 'People-only answers (responder not a Horse, answer not by the Horse policy) to the first wager of a heads-up PLO4/PLO5 cash flop or turn, by game, street, bettor line, pot type and size; eq = sum of the equilibrium fold B/(P+B) of the bets answered. scripts/ops/omaha-v38-people-fold-fit.mjs.',
    source: { from, to, handsRead: read, handsUsed: used },
    sizes: { 'a<40': [0, 0.4], 'b40-70': [0.4, 0.7], 'c70-110': [0.7, 1.1], 'd>110': [1.1, null] },
    cells: Object.fromEntries(Object.entries(cells).sort(([a], [b]) => (a < b ? -1 : 1))),
    leadNote:
      'People-only first-in decisions with nothing to call on a heads-up flop, turn or river: role first (first to act) or checkedTo (the other player checked first), the actor line (agg / vsAgg / chk as the cells above), pot type; n decisions, bet = how many wagered.',
    leadSource: { from, to, handsRead: read, handsUsed: used },
    lead: Object.fromEntries(Object.entries(lead).sort(([a], [b]) => (a < b ? -1 : 1))),
  };
  if (keep) {
    out.note = keep.note;
    out.source = keep.source;
    out.cells = keep.cells;
  }
  writeFileSync(arg('out'), JSON.stringify(out, null, 1) + '\n');
  console.log(JSON.stringify({ read, used, cells: Object.keys(cells).length, from, to }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
