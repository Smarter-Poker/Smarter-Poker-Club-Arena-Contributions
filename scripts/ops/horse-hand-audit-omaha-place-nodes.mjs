#!/usr/bin/env node
/**
 * Places a PLO hand audit's tier-A postflop rows at their decision node and carries the audit's own option prices
 * (2026-12-01). Committed port of the lane placer plo-postflop/src/build-job.py, which decided the audited-decision
 * replay's evidence from outside the repository and dropped the audit's EVs, so the scorer could only read verdicts.
 *
 *   node scripts/ops/horse-hand-audit-omaha-place-nodes.mjs --decisions <decisions.csv> --raw <audit raw dir>
 *        --extract <by-id extract dir> --out <prefix> --set <name> [--tables <range-tables.json>] [--no-prices]
 *
 * Writes <prefix>.job.json (hands from the SELECT-only by-id extract: Horse own cards only, as before),
 * <prefix>.nodes.jsonl (server/scripts/audited-decision-replay.ts --placed) and <prefix>.meta.jsonl (nodes + the audit
 * row's columns). Placement is build-job.py's: k = the index of that seat's voluntary horse_policy decision on that
 * street (recorded order); a row whose action at that place differs from the audit row is not placed (counted);
 * cls bad = MISTAKE, ok = CORRECT, unjudged otherwise; `better` = the kind of the audit's best option on a MISTAKE.
 *
 * prices (new): the audit's gradeDecision re-run at the node with the audit's population (measured on the same hands,
 * exactly as runAudit measures it) and opts.grid: {tol, oneStreet: {fold|check|call}, twoStreet: {...}, bet: [[bb added,
 * one-street EV, two-street EV]...], raise: [[street total bb, ...]...]}, all in bb. A node whose re-graded verdict or
 * taken EV differs from the csv row is still priced and counted under `priceDrift` (the csv came from another lib).
 * No card of anyone is written by this tool: prices are numbers.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHand } from './horse-hand-audit-omaha-lib/hand.mjs';
import { measurePopulation } from './horse-hand-audit-omaha-lib/pop.mjs';
import { gradeDecision, DEFAULTS } from './horse-hand-audit-omaha-lib/grade.mjs';

const VOL = new Set(['fold', 'check', 'call', 'bet', 'raise', 'all_in']);
const META_COLS = [
  'node',
  'best',
  'taken',
  'cost_bb',
  'gain_bb',
  'ev_taken_bb',
  'ev_best_bb',
  'mtype',
  'mclass',
  'pos',
  'into',
  'size',
  'facing_person',
  'opp_person',
];
const META2_COLS = ['verdict2', 'best2', 'ev_taken2_bb', 'ev_best2_bb', 'mtype2', 'mclass2'];

/** RFC 4180 csv (quotes, doubled quotes, newlines inside quotes) -> objects keyed by the header */
export function parseCsv(text) {
  const rows = [];
  let row = [],
    f = '',
    q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          f += '"';
          i++;
        } else q = false;
      } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(f);
      f = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(f);
      rows.push(row);
      row = [];
      f = '';
    } else f += c;
  }
  if (f !== '' || row.length) {
    row.push(f);
    rows.push(row);
  }
  const [head, ...rest] = rows.filter((r) => r.length > 1 || r[0] !== '');
  return rest.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}
const kind = (best) =>
  best?.startsWith('bet') ? 'bet' : best?.startsWith('raise') ? 'raise' : best || '';
const r4 = (x) => Math.round(x * 10000) / 10000;
const r6 = (x) => Math.round(x * 1e6) / 1e6;

/** the audit's prices at decision di of parsed hand h (null when the audit does not price it) */
export function pricesAt(h, di, tables, pop, opts = DEFAULTS) {
  const g = gradeDecision(h, di, tables, pop, { ...opts, grid: true });
  if (!g || !g.two) return null;
  const flat = (opts2) => {
    const o = {};
    for (const x of opts2)
      if ((x.a === 'fold' || x.a === 'check' || x.a === 'call') && o[x.a] === undefined)
        o[x.a] = r4(x.ev);
    return o;
  };
  const grid = (pts) =>
    pts?.length ? pts.map(([a, e1, e2]) => [r6(a), r4(e1), r4(e2)]) : undefined;
  const p = { tol: r4(g.tol), oneStreet: flat(g.options), twoStreet: flat(g.two.options) };
  const bet = grid(g.two.grid?.bet);
  const raise = grid(g.two.grid?.raise);
  if (bet) p.bet = bet;
  if (raise) p.raise = raise;
  return { prices: p, g };
}

export function placeNodes({
  decisionsCsv,
  rawRows,
  extractHands,
  setName,
  tables,
  withPrices = true,
  opts = DEFAULTS,
}) {
  const names = new Map();
  for (const h of rawRows) names.set(h.id, new Map((h.pl ?? []).map((p) => [p[3], [p[0], p[1]]])));
  const ext = new Map(extractHands.map((h) => [h.handId, h]));
  let parsed = null,
    pop = null;
  if (withPrices) {
    const seen = new Set();
    parsed = new Map();
    const hands = [];
    for (const r of rawRows) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      const h = parseHand(r);
      if (!['plo4', 'plo5'].includes(h.gv) || !(h.hasPerson && h.hasHorse)) continue;
      hands.push(h);
      parsed.set(h.id, h);
    }
    pop = measurePopulation(hands);
  }
  const occ = new Map();
  const bad = {};
  const count = (k) => (bad[k] = (bad[k] ?? 0) + 1);
  const nodes = [];
  const placed = new Map();
  const priceStats = { priced: 0, notLocated: 0, unpriced: 0, priceDrift: 0 };
  for (const r of decisionsCsv) {
    const key = `${r.hand_id}|${r.horse}|${r.street}`;
    const k = occ.get(key) ?? 0;
    occ.set(key, k + 1);
    if (r.tier !== 'A' || !['flop', 'turn', 'river'].includes(r.street)) continue;
    const h = ext.get(r.hand_id);
    const nm = names.get(r.hand_id)?.get(r.horse);
    if (!h || !nm) {
      count('no hand');
      continue;
    }
    const [seat, uid] = nm;
    if (!(uid in (h.horseHoleCards ?? {}))) {
      count('no own cards');
      continue;
    }
    const acts = (h.actions ?? []).filter(
      (a) =>
        a.origin === 'horse_policy' && a.seat === seat && a.stage === r.street && VOL.has(a.action)
    );
    if (k >= acts.length) {
      count('k out of range');
      continue;
    }
    const a = acts[k];
    let rec = a.action;
    if (rec === 'raise' && (a.publicNode ?? {}).toCall === 0) rec = 'bet';
    if (
      rec !== r.action &&
      !(r.action === 'raise' && (rec === 'bet' || rec === 'raise')) &&
      rec !== 'all_in'
    ) {
      count(`action ${rec} vs ${r.action}`);
      continue;
    }
    const cls = r.verdict === 'MISTAKE' ? 'bad' : r.verdict === 'CORRECT' ? 'ok' : 'unjudged';
    const node = {
      hand: r.hand_id,
      seat,
      street: r.street,
      k,
      recorded: { action: rec, amount: a.amount ?? null },
      verdict: `${r.verdict} ${r.mclass ?? ''}`.trim(),
      cls,
      finding: r.mtype || null,
    };
    const b = kind(r.best);
    if (cls === 'bad' && b) node.better = [b];
    if (withPrices) {
      const ph = parsed.get(r.hand_id);
      let di = -1;
      if (ph) {
        let j = -1;
        for (let i = 0; i < ph.decisions.length; i++) {
          const d = ph.decisions[i];
          if (d.u === uid && d.street === r.street && d.origin !== 'forced' && ++j === k) {
            di = i;
            break;
          }
        }
      }
      if (di < 0) priceStats.notLocated++;
      else {
        const res = pricesAt(ph, di, tables, pop, opts);
        if (!res) priceStats.unpriced++;
        else {
          node.prices = res.prices;
          priceStats.priced++;
          if (res.g.verdict !== r.verdict || Math.abs(res.g.evTaken - Number(r.ev_taken_bb)) > 0.05)
            priceStats.priceDrift++;
        }
      }
    }
    node.meta = Object.fromEntries(
      [...META_COLS, ...META2_COLS.filter((c) => c in r)].map((c) => [c, r[c]])
    );
    nodes.push(node);
    if (!placed.has(r.hand_id)) placed.set(r.hand_id, []);
    placed.get(r.hand_id).push({ ord: a.ord, seat, street: r.street, k });
  }
  const job = {
    set: setName,
    hands: [...placed].map(([hid, ns]) => ({ hand: ext.get(hid), nodes: ns })),
  };
  return { job, nodes, notPlaced: bad, priceStats };
}

function main(argv) {
  const opt = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const need = (n) => {
    const v = opt(n);
    if (!v) throw new Error(`--${n} is required`);
    return v;
  };
  const here = dirname(fileURLToPath(import.meta.url));
  const tables = JSON.parse(
    readFileSync(
      opt('tables') ?? join(here, 'horse-hand-audit-omaha-lib', 'range-tables.json'),
      'utf8'
    )
  );
  const readDir = (d) =>
    readdirSync(d)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .flatMap((f) => JSON.parse(readFileSync(join(d, f), 'utf8')));
  const out = need('out');
  const res = placeNodes({
    decisionsCsv: parseCsv(readFileSync(need('decisions'), 'utf8')),
    rawRows: readDir(need('raw')),
    extractHands: readDir(need('extract')).map((x) => x.hand),
    setName: need('set'),
    tables,
    withPrices: !argv.includes('--no-prices'),
  });
  writeFileSync(`${out}.job.json`, JSON.stringify(res.job));
  writeFileSync(
    `${out}.nodes.jsonl`,
    res.nodes.map(({ meta, ...n }) => JSON.stringify(n)).join('\n') + (res.nodes.length ? '\n' : '')
  );
  writeFileSync(
    `${out}.meta.jsonl`,
    res.nodes.map((n) => JSON.stringify(n)).join('\n') + (res.nodes.length ? '\n' : '')
  );
  console.log(
    JSON.stringify({
      placed: res.nodes.length,
      hands: res.job.hands.length,
      notPlaced: res.notPlaced,
      prices: res.priceStats,
    })
  );
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  main(process.argv.slice(2));
