#!/usr/bin/env node
/**
 * PLO4 / PLO5 cash HEADS-UP PEOPLE-ONLY FOLD TO AN OPENING BET, TURN AND RIVER (PLO-OWNER lead-7 lane plo-bluffs,
 * 2026-11-26; owner order "the stats need to be used against human players, not horses"). Feeds
 * server/src/engine/HorseOmahaPeopleFoldTables.json (HorseOmahaPeopleFold.ts).
 *
 *   fit --in <dir of pull files> --horses <json [{id}] of profiles.is_horse> --out <tables.json> --version <label>
 *
 * The pull files are the SELECT-only extracts of scripts/ops/omaha-facing-bet-range-fit.mjs `pull` (public actions
 * only are read here; no hole card is used). The Horse list is `select id from profiles where is_horse` (read-only).
 *
 * One answer per spot: a heads-up street (two players live), the first wager of the street (nothing to call before
 * it), and the answer of the other player when that player is a PERSON (not in the Horse list). Horse answers never
 * enter a cell (a responder in the Horse list, or an answer whose recorded origin is 'horse_policy' where the pull
 * carries it; over the 2026-11-19 to 11-26 window no turn or river action by a non-Horse account had that origin, so
 * the two filters agree there); the stored HUD population rows are not read (they are almost all Horse play). The
 * bettor may be a Horse or a person. Cells: game | street | the bettor's line, read exactly as the engine reads it
 * (lineOf = HorseOmahaPeopleFold.omahaPeopleFoldLineOf: agg: the bettor made the LAST bet / raise / all-in of the
 * street before; vsAgg: the other player did; chk: nobody did) | size (a<40, b40-70, c70-110, d>110 per cent of the pot),
 * and the same without the line ("all"). Each cell keeps n answers, folds, raises, and eq = the sum over its answers
 * of the equilibrium fold B / (P + B) of the bet answered (the fold a minimum-defence player gives that bet).
 *
 * omahaPeopleTablesArePerPlayer (PLO lead-16, 2026-12-08; per-person grouping ported from lead-15 fe52c2e6 / 75103270):
 *   fit --export <export.json,...> --per-player-out <HorseOmahaPeopleFold.perPlayer.data.ts> [--out <tables.json>]
 * reads the rows of server/scripts/omaha-facing-bet-people-prior-export.sql (people-export-rows.mjs; the Horse list is
 * the export's own is_horse) and writes the same cells fitted over PEOPLE (the answering person counted once; PLO4 and
 * PLO5 pooled per person) beside the live table, through server/scripts/omaha-people-tables-per-player.mjs.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { PerPlayerLedger } from './people-per-player-fit-lib.mjs';
import { horsesOfExport, readExportFiles, toFoldPullRow } from './people-export-rows.mjs';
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
  'small_blind',
  'big_blind',
  'straddle',
  'bomb_ante',
  'return',
]);
const TO = new Set(['bet', 'raise', 'all_in', 'allin']);
const INC = new Set([
  'call',
  'sb',
  'bb',
  'post',
  'post_sb',
  'post_bb',
  'blind',
  'small_blind',
  'big_blind',
  'straddle',
  'ante',
  'bomb_ante',
]);
const STREETS = ['preflop', 'flop', 'turn', 'river'];
const WAGER_ACTS = new Set(['bet', 'raise', 'all_in', 'allin']);
const sizeOf = (f) => (f < 0.4 ? 'a<40' : f < 0.7 ? 'b40-70' : f <= 1.1 ? 'c70-110' : 'd>110');

function decisionsOf(h) {
  const pl = h.pl ?? [];
  const uidOf = new Map(pl.map((p) => [Number(p[0]), p[1]]));
  const level = { preflop: 0, flop: 0, turn: 0, river: 0 };
  const com = new Map();
  let dead = 0;
  const folded = new Set();
  const out = [];
  for (const a of h.ac ?? []) {
    const [seat, stage, act0, amt0, dd, pnPot, , auid, origin] = a;
    const act = String(act0 ?? '').toLowerCase();
    if (act.startsWith('rit_board')) return null;
    if (!(stage in level)) continue;
    const amt = Number(amt0 ?? 0);
    const u = auid ?? uidOf.get(Number(seat));
    if (!u) continue;
    const k = `${u}|${stage}`;
    const c = com.get(k) ?? 0;
    if (!FORCED.has(act)) {
      const live = pl.filter((p) => !folded.has(p[1])).length;
      let pot = [...com.values()].reduce((x, y) => x + y, 0) + dead;
      if (pnPot != null) pot = Number(pnPot);
      const raise =
        act === 'bet' ||
        act === 'raise' ||
        ((act === 'all_in' || act === 'allin') && amt > level[stage] + 1e-9);
      out.push({
        u,
        street: stage,
        act,
        amt,
        pot,
        raise,
        live,
        streetLevel: level[stage],
        origin: origin ?? null,
      });
    }
    if (act === 'fold') folded.add(u);
    else if (dd === true || act === 'ante' || act === 'bomb_ante') dead += amt;
    else if (TO.has(act)) {
      if (amt > level[stage] + 1e-9) level[stage] = amt;
      com.set(k, Math.max(c, amt));
    } else if (INC.has(act)) {
      com.set(k, c + amt);
      if (c + amt > level[stage]) level[stage] = c + amt;
    }
  }
  return out;
}

/**
 * The bettor's line exactly as the engine reads it (HorseOmahaPeopleFold.omahaPeopleFoldLineOf): the player who made
 * the LAST bet / raise / all-in of the street before is the aggressor (agg), anyone else faces him (vsAgg), and with
 * no wager it is chk. Review t5 (2026-11-26): this fit used to file 'agg' when the bettor made ANY wager on the street
 * before (bet, raised over, called), a different cell from the one the engine reads.
 */
export function lineOf(d, prev, u) {
  let last = null;
  for (const x of d) if (x.street === prev && WAGER_ACTS.has(x.act)) last = x.u;
  return last === null ? 'chk' : last === u ? 'agg' : 'vsAgg';
}

async function main() {
  if (argv[0] !== 'fit') {
    console.error('usage: fit --in <dir> --horses <json> --out <json> --version <label>');
    process.exit(2);
  }
  const dir = arg('in');
  const exportRows = arg('export') ? readExportFiles(String(arg('export')).split(',')) : null;
  const HORSE = exportRows
    ? horsesOfExport(exportRows)
    : new Set(JSON.parse(readFileSync(arg('horses'), 'utf8')).map((r) => r.id));
  const cells = {};
  // omahaPeopleTablesArePerPlayer: the same answers by the answering PERSON (in memory only), games pooled
  const PPL = new PerPlayerLedger();
  const add = (key, fold, raise, eq, person) => {
    if (person !== undefined)
      PPL.add(key.slice(key.indexOf('|') + 1), person, { n: 1, fold, raise, eq });
    const c = (cells[key] ??= { n: 0, fold: 0, raise: 0, eq: 0 });
    c.n++;
    c.fold += fold;
    c.raise += raise;
    c.eq += eq;
  };
  let read = 0;
  let used = 0;
  let from = null;
  let to = null;
  const batches = exportRows
    ? [exportRows.map(toFoldPullRow)]
    : readdirSync(dir)
        .filter((x) => x.endsWith('.json'))
        .sort()
        .map((f) => {
          try {
            return JSON.parse(readFileSync(join(dir, f), 'utf8'));
          } catch {
            return null;
          }
        });
  for (const rows of batches) {
    if (!Array.isArray(rows)) continue;
    for (const h of rows) {
      read++;
      const v = String(h.gv ?? '').toLowerCase();
      if (v !== 'plo4' && v !== 'plo5') continue;
      if (h.bomb === true || h.cc2 || (Array.isArray(h.rit) && h.rit.length)) continue;
      const d = decisionsOf(h);
      if (!d) continue;
      used++;
      const t = String(h.created_at);
      if (!from || t < from) from = t;
      if (!to || t > to) to = t;
      for (const st of ['turn', 'river']) {
        const sd = d.filter((x) => x.street === st);
        const prev = STREETS[STREETS.indexOf(st) - 1];
        const i = sd.findIndex((x) => x.raise);
        if (i < 0) continue;
        const b = sd[i];
        if (b.streetLevel !== 0 || b.live !== 2 || !(b.pot > 0) || !(b.amt > 0)) continue;
        const r = sd[i + 1];
        // people only: a responder in the Horse list, or an answer the Horse policy made, never enters a cell
        if (!r || r.u === b.u || HORSE.has(r.u) || r.origin === 'horse_policy') continue;
        const line = lineOf(d, prev, b.u);
        const ratio = b.amt / b.pot;
        const fold = r.act === 'fold' ? 1 : 0;
        const raise = r.raise ? 1 : 0;
        const eq = b.amt / (b.pot + b.amt);
        add(`${v}|${st}|all|${sizeOf(ratio)}`, fold, raise, eq, r.u);
        add(`${v}|${st}|${line}|${sizeOf(ratio)}`, fold, raise, eq, r.u);
      }
    }
  }
  for (const c of Object.values(cells)) c.eq = Math.round(c.eq * 1e4) / 1e4;
  const out = {
    version: arg('version', 'v1'),
    note: 'People-only answers (responder not a Horse) to the first wager of a heads-up PLO4/PLO5 cash turn or river, by game, street, bettor line and size; eq = sum of the equilibrium fold B/(P+B) of the bets answered. scripts/ops/omaha-people-fold-fit.mjs.',
    source: { from, to, handsRead: read, handsUsed: used },
    sizes: { 'a<40': [0, 0.4], 'b40-70': [0.4, 0.7], 'c70-110': [0.7, 1.1], 'd>110': [1.1, null] },
    cells: Object.fromEntries(Object.entries(cells).sort(([a], [b]) => (a < b ? -1 : 1))),
  };
  if (arg('out')) writeFileSync(arg('out'), JSON.stringify(out, null, 1) + '\n');
  if (arg('per-player-out')) {
    const { writeAnswerTablePerPlayer } =
      await import('../../server/scripts/omaha-people-tables-per-player.mjs');
    writeAnswerTablePerPlayer(
      PPL,
      arg('per-player-out'),
      'OMAHA_PEOPLE_FOLD_PER_PLAYER',
      'scripts/ops/omaha-people-fold-fit.mjs',
      'HorseOmahaPeopleFold.ts and HorseOmahaV38PeopleFold.ts',
      { handsRead: read, handsUsed: used }
    );
  }
  console.log(JSON.stringify({ read, used, cells: Object.keys(cells).length, from, to }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
