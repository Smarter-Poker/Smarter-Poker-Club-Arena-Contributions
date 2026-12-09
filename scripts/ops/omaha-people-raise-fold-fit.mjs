#!/usr/bin/env node
/**
 * PEOPLE ANSWERING POSTFLOP RAISES, PLO4 / PLO5 cash (the table of HorseOmahaPeopleRaiseFold.ts). PLO lead-16 worker
 * people-tables 2026-12-08: the generator of the table in the repository (the live table,
 * HorseOmahaPeopleRaiseFold.data.ts, was fitted on 2026-12-01 by a lane script outside it, l12-value/src/fitleg.py,
 * which no longer exists), and its per-player block (option omahaPeopleTablesArePerPlayer, default OFF).
 *
 *   fit --export <export.json,...> [--out <live-shape.json>] [--per-player-out <HorseOmahaPeopleRaiseFold.perPlayer.data.ts>]
 *
 * Input: the rows of server/scripts/omaha-facing-bet-people-prior-export.sql (read-only; PLO4/PLO5 cash, no bomb pot, no
 * second board; public actions; the seat's is_horse). The table's definitions, read from the live table's header and
 * its readers (HorseOmahaPricedRules / HorseOmahaFlopRaisePriced):
 *   - a postflop RAISE is a wager over a wager already made on the street, by anyone (a Horse's or a person's);
 *   - each PERSON still in the hand who faces it answers once: his first action after it (fold, call or raise); an answer
 *     by a Horse, or with the Horse-policy origin, never enters;
 *   - key game|street|HU or MW (MW: more than one player besides the raiser not folded)|pot type (L limped, S single-
 *     raised, R 3-bet+: the preflop raises)|size (the raiser's added chips over the pot raise 2 x toCall + pot: small
 *     < 0.70, mid < 0.85, pot >= 0.85; allin when the raise or the answer is an all-in)|ip / oop (the answerer acts
 *     after / before the raiser on the street); every prefix from game|street down is its own parent cell;
 *   - cell [answers, folds].
 * Per player: the same answers by the answering PERSON (in memory only), PLO4 and PLO5 pooled per person
 * (server/scripts/omaha-people-tables-per-player.mjs). No hole card is read.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PerPlayerLedger } from './people-per-player-fit-lib.mjs';
import { readExportFiles } from './people-export-rows.mjs';

const STREETS = ['flop', 'turn', 'river'];
const WAGER = new Set(['bet', 'raise', 'all_in']);
export const raiseSizeOf = (share, allIn) =>
  allIn ? 'allin' : share < 0.7 ? 'small' : share < 0.85 ? 'mid' : 'pot';

/** The people answers to postflop raises of one export row: [{ game, street, keys[], fold, u }]. */
export function raiseAnswers(h) {
  const out = [];
  const gv = String(h.gv ?? '').toLowerCase();
  if (gv !== 'plo4' && gv !== 'plo5') return out;
  const P = new Map((h.players ?? []).map((p) => [Number(p.seat), p]));
  const folded = new Set();
  let preRaises = 0;
  let preLevel = 0;
  let st = '';
  let com = new Map();
  let level = 0;
  let order = [];
  let open = []; // raises waiting for answers: { raiser, key prefix fields, waiting: Set<seat>, allIn }
  for (const a of h.actions ?? []) {
    const seat = Number(a.seat);
    const act = String(a.action ?? '');
    const amt = Number(a.amount) || 0;
    if (a.stage !== st) {
      st = a.stage;
      com = new Map();
      level = 0;
      order = [];
      open = [];
    }
    if (['sb', 'bb', 'post', 'straddle'].includes(act) && !a.dead) {
      com.set(seat, (com.get(seat) ?? 0) + amt);
      level = Math.max(level, com.get(seat));
      if (st === 'preflop') preLevel = Math.max(preLevel, com.get(seat));
      continue;
    }
    if (!['fold', 'check', 'call', 'bet', 'raise', 'all_in'].includes(act)) continue;
    const mine = com.get(seat) ?? 0;
    let to = mine;
    if (act === 'call') to = mine + amt;
    else if (WAGER.has(act)) to = Math.max(mine, amt);
    if (st === 'preflop') {
      if ((act === 'raise' || act === 'bet' || act === 'all_in') && to > preLevel + 1e-9) {
        preRaises++;
        preLevel = to;
      }
    } else if (STREETS.includes(st)) {
      if (!order.includes(seat)) order.push(seat);
      // this action answers every open raise this seat was waiting on
      for (const r of open)
        if (r.waiting.has(seat)) {
          r.waiting.delete(seat);
          const p = P.get(seat);
          if (p && p.isHorse === false && a.origin !== 'horse_policy') {
            const allIn = r.allIn || act === 'all_in';
            out.push({
              game: gv,
              u: p.userId,
              fold: act === 'fold',
              keys: [
                st,
                r.mw ? 'MW' : 'HU',
                preRaises === 0 ? 'L' : preRaises === 1 ? 'S' : 'R',
                raiseSizeOf(r.share, allIn),
                order.indexOf(seat) > order.indexOf(r.raiser) ? 'ip' : 'oop',
              ],
            });
          }
        }
      if (WAGER.has(act) && to > level + 1e-9 && level > 0) {
        const pot = Number(a.pot);
        const toCall = level - mine;
        const put = to - mine;
        const live = (h.players ?? []).filter(
          (p) => !folded.has(Number(p.seat)) && Number(p.seat) !== seat
        );
        if (Number.isFinite(pot) && pot > 0)
          open.push({
            raiser: seat,
            share: put / Math.max(2 * toCall + pot, 1e-9),
            allIn: act === 'all_in',
            mw: live.length > 1,
            waiting: new Set(live.map((p) => Number(p.seat))),
          });
      }
    }
    if (act === 'fold') folded.add(seat);
    com.set(seat, Math.max(mine, to));
    level = Math.max(level, com.get(seat));
  }
  return out;
}

export function raiseFoldFit(rows) {
  const cells = {};
  const L = new PerPlayerLedger();
  let answers = 0;
  for (const h of rows)
    for (const x of raiseAnswers(h)) {
      answers++;
      for (let d = 1; d <= x.keys.length; d++) {
        const k = x.keys.slice(0, d).join('|');
        const c = (cells[`${x.game}|${k}`] ??= [0, 0]);
        c[0]++;
        if (x.fold) c[1]++;
        L.add(k, x.u, { n: 1, k: x.fold ? 1 : 0 });
      }
    }
  return {
    answers,
    cells: Object.fromEntries(Object.entries(cells).sort(([a], [b]) => (a < b ? -1 : 1))),
    ledger: L,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const argv = process.argv.slice(2);
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv[0] !== 'fit' || !arg('export')) {
    console.error('usage: fit --export <a.json,b.json> [--out <json>] [--per-player-out <ts>]');
    process.exit(2);
  }
  const rows = readExportFiles(String(arg('export')).split(','));
  const t = raiseFoldFit(rows);
  if (arg('out'))
    writeFileSync(
      arg('out'),
      JSON.stringify({ answers: t.answers, cells: t.cells }, null, 1) + '\n'
    );
  if (arg('per-player-out')) {
    const { writeRaiseFoldPerPlayer } =
      await import('../../server/scripts/omaha-people-tables-per-player.mjs');
    writeRaiseFoldPerPlayer(t.ledger, arg('per-player-out'), {
      hands: rows.length,
      answers: t.answers,
    });
  }
  console.log(
    JSON.stringify({ hands: rows.length, answers: t.answers, cells: Object.keys(t.cells).length })
  );
}
