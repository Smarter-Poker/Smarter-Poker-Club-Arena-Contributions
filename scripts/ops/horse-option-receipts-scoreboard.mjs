#!/usr/bin/env node
// scripts/ops/horse-option-receipts-scoreboard.mjs
// THE OPTION RECEIPTS SCOREBOARD (2026-12-01, PLO-OWNER lead-12, worker AUDITALL). Read-only, run on demand.
// Method: horse-option-receipts-scoreboard-lib.mjs and docs/ops/horse-option-receipts-scoreboard.md.
//
//   node scripts/ops/horse-option-receipts-scoreboard.mjs [--since <ISO>] [--until <ISO>] [--person <id prefix>]
//        [--json] [--out <board.md>] [--save-json <rows.json>] [--from-json <rows.json>] [--supabase-workdir <dir>]
//        [--bands <traffic band file, scripts/ops/people-traffic-bands.mjs>]
//
// For every Horse option ON (or on_shadow) now: since its worker pickup, the decisions it acted in (flush counters,
// tables / Lightning), the decisions and hands it changed with a person (per-hand receipts, #12468), by direction,
// and the Horses' net in those hands; per game (PLO4, PLO5, NLH) the people-bettor cells (Horse field fold share vs
// break-even, zero-equity bluff profit); per person the result against the Horses and the Horses' answers to his
// bets; and the EXPLOIT FLAGS (a person over +2 SE on 500+ hands, a cell whose zero-equity bluff profits by > 2 SE),
// each with the command that runs the every-decision audit for it. Default window: the 14 days before --until.
// --person <prefix> prints only that person's hand ids in the window (to keep his rows of an audit's decisions.csv).
// SELECT only, behind SET TRANSACTION READ ONLY (the hand audits' route); no hole-card or showdown column is read.
//
// Exit: 0 no exploit flag, 1 at least one exploit flag, 2 no hand with a person in the window, 64 usage, 70 a read
// failed. It writes nothing anywhere but --out / --save-json, and never repeats itself.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keysetSql, readPaged } from './horse-audit-paged-read.mjs';
import { PLAYER_PROFILE_ID } from './horse-hand-audit-holdem-lib.mjs';
import { queryReadOnly } from './horse-hand-audit-omaha.mjs';
import { actedReceiptsFor } from './horse-option-shadow-watch-lib.mjs';
import {
  ACTING_STATES,
  PICKUP_WINDOW_MS,
  bettorCells,
  counterFeatures,
  exploitFlags,
  formatReport,
  handOf,
  iso,
  optionBoard,
  peopleBets,
  personBoard,
  pickupsOf,
} from './horse-option-receipts-scoreboard-lib.mjs';
import { bandMapsOf } from './people-traffic-band-lib.mjs';

const DAY = 86_400_000;
const CHUNK_HOURS = 6;
export const DEFAULT_DAYS = 14;
export const MAX_DAYS = 31;
const OPTION_RE = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;

export function parseArgs(argv) {
  const o = {
    since: null,
    until: Date.now(),
    person: null,
    json: false,
    out: null,
    saveJson: null,
    fromJson: null,
    supabaseWorkdir: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    const time = () => {
      const t = Date.parse(val());
      if (!Number.isFinite(t)) throw new Error(`${a}: not a time`);
      return t;
    };
    if (a === '--since') o.since = time();
    else if (a === '--until') o.until = time();
    else if (a === '--person') {
      o.person = val().toLowerCase();
      if (!/^[0-9a-f-]{4,36}$/.test(o.person))
        throw new Error('--person: 4-36 characters of an account id');
    } else if (a === '--json') o.json = true;
    else if (a === '--out') o.out = val();
    else if (a === '--save-json') o.saveJson = val();
    else if (a === '--from-json') o.fromJson = val();
    else if (a === '--supabase-workdir') o.supabaseWorkdir = val();
    else if (a === '--bands') o.bands = val();
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (o.since === null) o.since = o.until - DEFAULT_DAYS * DAY;
  if (!(o.since < o.until)) throw new Error('--since must be before --until');
  if (o.until - o.since > MAX_DAYS * DAY) throw new Error(`at most ${MAX_DAYS} days`);
  return o;
}

export const switchSql = () =>
  `select option, state, updated_at from public.ca_horse_style_switch where state in (${ACTING_STATES.map(lit).join(',')}) order by option`;

export function auditRowsSql(options) {
  const names = options.filter((x) => OPTION_RE.test(x));
  if (!names.length) return null;
  return `select option, new_state, changed_at from public.ca_horse_style_switch_audit where option in (${names.map(lit).join(',')}) order by changed_at`;
}

/** Worker pickup rows in the 30 minutes after each switch write (one statement per 12 writes). */
export function pickupSqls(writes) {
  const out = [];
  for (let i = 0; i < writes.length; i += 12) {
    const part = writes.slice(i, i + 12);
    const cond = part
      .map(
        (w) =>
          `(r.collected_at >= ${lit(iso(w.t))}::timestamptz and r.collected_at < ${lit(iso(w.t + PICKUP_WINDOW_MS))}::timestamptz and e->>'feature' = ${lit(`option_switch_${w.option}_${w.state}_seen`)})`
      )
      .join(' or ');
    out.push(
      `select e->>'feature' feature, r.worker_id::text worker, r.collected_at from public.horse_brain_flush_receipts r, jsonb_array_elements(r.fires) e where ${cond}`
    );
  }
  return out;
}

/** Hourly acted counters (and their Lightning copies) in one chunk. */
export function counterSql([a, b], features) {
  const ors = [
    ...(features.keys.length ? [`e->>'feature' in (${features.keys.map(lit).join(',')})`] : []),
    ...features.prefixes.map(
      (p) => `e->>'feature' like ${lit(`${p.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)}`
    ),
  ];
  if (!ors.length) return null;
  return `select date_trunc('hour', r.collected_at) as hour, e->>'feature' as feature, sum((e->>'fires')::bigint) fires
from public.horse_brain_flush_receipts r, jsonb_array_elements(r.fires) e
where r.collected_at >= ${lit(iso(a))}::timestamptz and r.collected_at < ${lit(iso(b))}::timestamptz and (${ors.join(' or ')})
group by 1, 2`;
}

/** Per-hand option receipts of the cash hands in one chunk (rows exist only for hands a person was dealt into). */
export function receiptSql([a, b]) {
  return `select r.hand_id, r.receipt, r.decisions, h.created_at, h.game_variant gv,
 exists (select 1 from public.lightning_hand lh where lh.hand_history_id = h.id) lightning
from public.hand_history h join public.ca_horse_hand_receipts r on r.hand_id = h.id
where h.created_at >= ${lit(iso(a))}::timestamptz and h.created_at < ${lit(iso(b))}::timestamptz
  and h.tournament_id is null and h.has_human = true`;
}

/** One keyset page of PLO4/PLO5/NLH cash hands with a person: public actions and winners, no card column. */
export function handSql({ from, to, after = null, limit }) {
  const page = keysetSql(after, { limit });
  return `select h.id, h.created_at, h.game_variant gv, h.big_blind bb, h.button_seat btn, h.pot_size pot,
 (h.bomb_pot is not null) bomb, h.community_cards2 cc2,
 exists (select 1 from public.lightning_hand lh where lh.hand_history_id = h.id) lightning,
 (select jsonb_agg(jsonb_build_array(p->'seat', p->>'userId', p->'stack', null,
    coalesce((select pr.is_horse from public.profiles pr where pr.id = ${PLAYER_PROFILE_ID('p')}), false),
    exists (select 1 from public.profiles pk where pk.id = ${PLAYER_PROFILE_ID('p')})))
    from jsonb_array_elements(h.players) p) pl,
 (select jsonb_agg(jsonb_build_array(a->'seat', a->>'stage', a->>'action', a->'amount', a->>'origin', a->'dead',
    a->'publicNode'->'pot', a->'publicNode'->'toCall', a->>'userId') order by o)
    from jsonb_array_elements(h.actions) with ordinality t(a, o)) ac,
 (select jsonb_agg(jsonb_build_object('userId', w->>'userId', 'amount', w->'amount'))
    from jsonb_array_elements(case when jsonb_typeof(h.winners) = 'array' then h.winners else '[]'::jsonb end) w) w
from public.hand_history h
where h.created_at >= ${lit(iso(from))}::timestamptz and h.created_at < ${lit(iso(to))}::timestamptz
  and h.game_variant in ('plo4','plo5','nlh') and h.tournament_id is null and h.has_human = true
  and h.bomb_pot is null and coalesce(cardinality(h.community_cards2), 0) = 0
  ${page.where}
${page.order}`;
}

const chunksOf = (a, b, hours = CHUNK_HOURS) => {
  const c = [];
  for (let t = a; t < b; t += hours * 3600_000) c.push([t, Math.min(b, t + hours * 3600_000)]);
  return c;
};

/** Every read of one run (the --save-json shape). */
export function readAll(o, q) {
  const switchRows = q(switchSql());
  const options = [...new Set(switchRows.map((r) => r.option))].filter((x) => OPTION_RE.test(x));
  const aSql = auditRowsSql(options);
  const auditRows = aSql ? q(aSql) : [];
  const writes = [];
  for (const r of switchRows) {
    const t = auditRows
      .filter((x) => x.option === r.option && x.new_state === r.state)
      .map((x) => Date.parse(x.changed_at))
      .sort((x, y) => x - y)
      .pop();
    writes.push({ option: r.option, state: r.state, t: t ?? Date.parse(r.updated_at) });
  }
  const pickupRows = pickupSqls(writes.filter((w) => Number.isFinite(w.t))).flatMap((s) => q(s));
  const features = counterFeatures(options.map((x) => actedReceiptsFor(x)));
  const counterRows = [];
  for (const c of chunksOf(o.since, o.until, 24)) {
    const s = counterSql(c, features);
    if (s) counterRows.push(...q(s));
  }
  const receiptRows = chunksOf(o.since, o.until, 24).flatMap((c) => q(receiptSql(c)));
  const handRows = readPaged({
    chunks: chunksOf(o.since, o.until),
    sqlFor: ([a, b], after, limit) => handSql({ from: a, to: b, after, limit }),
    query: q,
    keyOf: (r) => ({ ts: r.created_at, id: r.id }),
  });
  return { switchRows, auditRows, pickupRows, counterRows, receiptRows, handRows };
}

/** The report of one run from its rows (no I/O). */
export function buildBoard(o, rows, { actedFor = (x) => actedReceiptsFor(x) } = {}) {
  // saved rows (--from-json) may cover a wider span than this run's window: read only [since, until)
  const inWindow = (r) => {
    const t = Date.parse(String(r.created_at).replace(' ', 'T').replace(/\+00$/, 'Z'));
    return t >= o.since && t < o.until;
  };
  const hands = rows.handRows.filter(inWindow).map(handOf).filter(Boolean);
  const handsById = new Map(hands.map((h) => [h.id, h]));
  const picks = pickupsOf(rows);
  const options = optionBoard({
    picks,
    receiptRows: rows.receiptRows.filter(inWindow),
    handsById,
    counterRows: rows.counterRows,
    actedFor,
    fromMs: o.since,
    toMs: o.until,
    bandMaps: o.bands ? bandMapsOf(JSON.parse(readFileSync(o.bands, 'utf8'))) : null,
  });
  const cells = bettorCells(hands.flatMap(peopleBets));
  const persons = personBoard(hands);
  const flags = exploitFlags({ persons, cells, fromMs: o.since, toMs: o.until });
  const notes = [];
  if (
    !rows.receiptRows.some((r) => options.some((x) => String(r.receipt).startsWith(`${x.option}:`)))
  )
    notes.push(
      'No per-hand receipt of any ON option in the window: the serving build may predate #12468; the option lines below are flush counters only (what is missing is named per option).'
    );
  return { hands: hands.length, options, cells, persons, flags, notes };
}

export function runBoard(argv, deps = {}) {
  const out = deps.stdout ?? ((s) => process.stdout.write(`${s}\n`));
  const err = deps.stderr ?? ((s) => process.stderr.write(`${s}\n`));
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    err(`Error: ${e.message}`);
    return 64;
  }
  if (o.help) {
    out(
      readFileSync(fileURLToPath(import.meta.url), 'utf8')
        .split('\n')
        .slice(1, 22)
        .map((l) => l.replace(/^\/\/ ?/, ''))
        .join('\n')
    );
    return 0;
  }
  let rows;
  try {
    if (o.fromJson) rows = JSON.parse(readFileSync(o.fromJson, 'utf8'));
    else {
      const q = deps.query ?? ((sql) => queryReadOnly(sql, { supabaseWorkdir: o.supabaseWorkdir }));
      rows = readAll(o, q);
      if (o.saveJson) writeFileSync(o.saveJson, JSON.stringify(rows));
    }
  } catch (e) {
    err(`Failed reading: ${String(e?.message ?? e).slice(0, 400)}`);
    return 70;
  }
  const board = buildBoard(o, rows, deps);
  if (o.person) {
    for (const p of board.persons.filter((x) => x.uid.toLowerCase().startsWith(o.person)))
      out(`${p.uid.slice(0, 8)} ${p.gv} ${p.hands} hands: ${p.handIds.join(' ')}`);
    return 0;
  }
  const md = formatReport({ fromMs: o.since, toMs: o.until, ...board });
  if (o.out) writeFileSync(o.out, `${md.join('\n')}\n`);
  if (o.json)
    out(
      JSON.stringify(
        {
          since: iso(o.since),
          until: iso(o.until),
          hands: board.hands,
          notes: board.notes,
          flags: board.flags,
          options: board.options.map((x) => ({ ...x, pickup: { ...x.pickup } })),
          cells: board.cells,
          persons: board.persons.map(({ handIds, nets, ...p }) => ({
            ...p,
            uid: p.uid.slice(0, 8),
          })),
        },
        null,
        1
      )
    );
  else for (const l of md) out(l);
  if (!board.hands) return 2;
  return board.flags.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runBoard(process.argv.slice(2));
}
