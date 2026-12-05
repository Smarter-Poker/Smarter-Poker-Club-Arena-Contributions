#!/usr/bin/env node
// THE PEOPLE-IN-TOURNAMENTS FOLD TABLE behind holdemTournamentFirstBetIsPricedOnPeople
// (server/src/engine/HorseHoldemTournamentPeopleFoldTables.json; PLO-OWNER lead-14 worker MTTBET 2026-12-04).
//
// People's answers to a HORSE's first bet of a street, heads-up, in NLH tournaments (not all-in-or-fold, not
// satellites): by street (flop, turn, river) and size band (bet / pot before it: a <= 0.4, b <= 0.8, c <= 1.1, d >
// 1.1), counts of fold, raise (call otherwise) and the mean break-even fold of the bets answered. Plus each street's
// pooled fold and raise, and the between-person prior strength k of the fold (beta-binomial method of moments over
// people with at least 8 answers, flop and turn pooled) by which the option shrinks one opponent's own record.
// Public actions only: no hole card of anyone is read. Answers by PEOPLE only (the Horse population never enters).
//
// Input: one or more JSON files of hands in the shape scripts/ops/horse-hand-audit-holdem-lib.mjs buildHandsSql
// returns (mode 'tournament', peopleOnly), as {hands:[...]} or [...]. Hands outside [from, to) are skipped.
// usage: node scripts/ops/holdem-tournament-people-fold-fit.mjs --from <iso> --to <iso> --out <table.json> <hands.json>...
import { readFileSync, writeFileSync } from 'node:fs';
import { parseHand } from './horse-hand-audit-holdem-lib.mjs';

const args = process.argv.slice(2);
const opt = (n) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const from = Date.parse(opt('from'));
const to = Date.parse(opt('to'));
const out = opt('out');
if (!Number.isFinite(from) || !Number.isFinite(to) || !out || args.length === 0) {
  console.error('usage: --from <iso> --to <iso> --out <table.json> <hands.json>...');
  process.exit(2);
}
export const BANDS = [
  [0, 0.4, 'a'],
  [0.4, 0.8, 'b'],
  [0.8, 1.1, 'c'],
  [1.1, 1e9, 'd'],
];
const bandOf = (r) => BANDS.find(([lo, hi]) => r <= hi && (r > lo || lo === 0))[2];
const ANCHOR_OPPS = 10;
const cells = {};
const per = {};
const seen = new Set();
let hands = 0;
for (const f of args) {
  const raw = JSON.parse(readFileSync(f, 'utf8'));
  for (const r of Array.isArray(raw) ? raw : raw.hands) {
    const id = (r.hand ?? r).id;
    if (seen.has(id)) continue;
    seen.add(id);
    const H = parseHand(r);
    if (!H || !(H.ts >= from && H.ts < to) || !H.tour) continue;
    if ((r.hand ?? r).taof || H.stage?.satellite) continue;
    hands++;
    for (const d of H.decisions) {
      if (d.street === 'preflop' || !d.hu || d.aof || d.node !== 'vsBet') continue;
      const me = H.seats.get(d.seat);
      const bettor = d.aggr != null ? H.seats.get(d.aggr) : null;
      if (!me || me.horse || !bettor || !bettor.horse) continue;
      if (!(d.C > 0 && d.P > d.C)) continue;
      const key = `${d.street}:${bandOf(d.C / (d.P - d.C))}`;
      const c = (cells[key] ??= { n: 0, fold: 0, raise: 0, beSum: 0 });
      c.n++;
      c.beSum += d.C / d.P;
      if (d.kind === 'fold') c.fold++;
      else if (d.kind === 'raise') c.raise++;
      const p = ((per[d.street] ??= {})[me.uid] ??= [0, 0]);
      p[1]++;
      if (d.kind === 'fold') p[0]++;
    }
  }
}
const streets = {};
for (const st of ['flop', 'turn', 'river']) {
  const cs = Object.entries(cells).filter(([k]) => k.startsWith(`${st}:`)).map(([, c]) => c);
  const n = cs.reduce((a, c) => a + c.n, 0);
  if (n > 0)
    streets[st] = {
      n,
      fold: cs.reduce((a, c) => a + c.fold, 0),
      raise: cs.reduce((a, c) => a + c.raise, 0),
    };
}
// between-person prior strength (flop and turn pooled; people with >= 8 answers on a street)
let vObs = 0, vBin = 0, m = 0, np = 0;
const rows = [];
for (const st of ['flop', 'turn']) {
  if (!streets[st]) continue;
  const p = streets[st].fold / streets[st].n;
  for (const [f, n] of Object.values(per[st] ?? {})) if (n >= 8) rows.push({ r: f / n, p, n });
}
for (const x of rows) m += x.r - x.p;
m = rows.length ? m / rows.length : 0;
for (const x of rows) {
  vObs += (x.r - x.p - m) ** 2;
  vBin += (x.p * (1 - x.p)) / x.n;
  np++;
}
let k = null;
if (np >= 5) {
  const vb = vObs / (np - 1) - vBin / np;
  const pq = rows.reduce((a, x) => a + x.p * (1 - x.p), 0) / np;
  if (vb > 0) k = pq / vb - 1;
}
// no measurable between-person spread: the equilibrium convention of the tournament options (20 pseudo-answers)
const ownPriorOpps = k !== null && k > 0 ? +k.toFixed(1) : 20;
const table = {
  version: `nlh-tourney-people-${new Date(from).toISOString().slice(0, 10)}-${new Date(to).toISOString().slice(0, 10)}`,
  from: new Date(from).toISOString(),
  to: new Date(to).toISOString(),
  source:
    "people's answers to a Horse's first bet of a street, heads-up, NLH tournaments (not all-in-or-fold, not satellites); public actions only (scripts/ops/holdem-tournament-people-fold-fit.mjs)",
  hands,
  anchorOpps: ANCHOR_OPPS,
  ownPriorOpps,
  ownPriorPeople: np,
  bands: BANDS.map(([lo, hi, n]) => [lo, hi >= 1e9 ? 1e9 : hi, n]),
  cells: Object.fromEntries(
    Object.entries(cells)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, c]) => [key, { n: c.n, fold: c.fold, raise: c.raise, meanBe: +(c.beSum / c.n).toFixed(4) }])
  ),
  streets,
};
writeFileSync(out, JSON.stringify(table, null, 2) + '\n');
console.log(JSON.stringify({ hands, ownPriorOpps, people: np, streets }));
