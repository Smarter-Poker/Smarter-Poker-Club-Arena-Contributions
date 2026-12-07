#!/usr/bin/env node
/**
 * Smarter HUD stand-out audit (read-only; wave 3 lane D, 2026-12-06). One question: does any number the HUD would
 * DISPLAY separate the Horse seats from the people's seats? The owner's HUD rule is that nothing may say or let a
 * player infer "this seat is a Horse", and every seat already goes through the same formula; this report checks the
 * OUTPUT of that formula, after the shared sample-band caps (hands shown at most 500, a statistic's n at most 200),
 * the way a sharp player would see it.
 *
 * For every displayed figure it compares the two groups' distributions and prints a simple effect size:
 *   share figures (a seat is in a band or not: "500+" hands, a confidence level, an n at the 200 cap)
 *       Cohen's h = |2 asin(sqrt p1) - 2 asin(sqrt p2)|
 *   rate figures (VPIP, PFR, 3-Bet, Fold To 3-Bet in a format; VPIP, PFR, 3-Bet by position; Today's VPIP, PFR,
 *   3-Bet, WTSD; how uniform a seat's VPIP is across positions)
 *       Cohen's d = |mean1 - mean2| / pooled standard deviation, and the spread ratio sd1 / sd2
 * A figure SEPARATES the groups when its effect is at least the threshold (default 0.5, a "medium" effect) or, for a
 * rate, its spread ratio is outside [1/1.5, 1.5]. Fewer than --min-seats seats in either group reads "too few".
 * A rate is only displayed (and only compared) from 20 opportunities up, the HUD's own minimum sample.
 *
 * Source: the HUD's own stored profiles (opponent_hud_profiles for the lifetime hands, player_hud_format_profiles,
 * and player_hud_extra_profiles for By Position and Today), labelled by profiles.is_horse. Identification as data
 * only, in an operator report: the label never reaches a HUD code path or a player.
 *
 * Security invariants (the route of person-vs-horse-results.mjs):
 *   - one read-only WITH ... SELECT via `supabase db query --linked -o json --agent=no` (assertReadOnlySql refuses
 *     anything else), behind READ_ONLY_SESSION_PREFIX: the transaction is read only and stops after 60 seconds;
 *   - no user id, name or hand id leaves the query: each row is a group label, a kind, a family and counters;
 *   - never reads .env or database credentials, never writes.
 *
 * Usage: node scripts/ops/hud-horse-standout-report.mjs [--threshold 0.5] [--families nlh,plo4] [--limit 20000]
 *        [--min-seats 10] [--json] [--sql] [--from-json <file>] [--supabase-workdir <dir>]
 * How to read it: docs/player-hud/STANDOUT.md.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertReadOnlySql,
  parseSupabaseJsonOutput,
  resolveLinkedSupabaseWorkdir,
} from './holdem-blanket-scoreboard-lib.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');

export const STATEMENT_TIMEOUT_SECONDS = 60;
export const READ_ONLY_SESSION_PREFIX = `SET TRANSACTION READ ONLY; SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT_SECONDS}s'; `;
export const EXIT_USAGE = 64;
export const EXIT_FAILED = 70;

/** the HUD's own display rules (server/src/services/playerHud: PlayerHudBuilder.ts and the wave 3 sample bands) */
export const HANDS_SHOWN_CAP = 500;
export const SAMPLE_SHOWN_CAP = 200;
export const RAW_RATE_MIN_N = 20;
export const CONFIDENCE_FAIR_HANDS = 100;
export const CONFIDENCE_SOLID_HANDS = 500;
export const DEFAULT_THRESHOLD = 0.5;
export const SPREAD_RATIO_LIMIT = 1.5;
export const DEFAULT_MIN_SEATS = 10;
export const DEFAULT_LIMIT = 20_000;
export const MAX_LIMIT = 100_000;
const FAMILIES = ['nlh', 'plo4', 'plo5', 'plo6', 'plo8', 'flh', 'flo8', 'pineapple', 'short_deck'];
const POSITIONS = ['EP', 'MP', 'CO', 'BTN', 'SB', 'BB'];
const FORMAT_STATS = ['vpip', 'pfr', 'threeBet', 'foldTo3Bet'];
const POSITION_STATS = ['vpip', 'pfr', 'threeBet'];
const TODAY_STATS = ['vpip', 'pfr', 'threeBet', 'wtsd'];

export const USAGE = `Usage: node scripts/ops/hud-horse-standout-report.mjs [options]

Does any number the Smarter HUD would display separate Horse seats from people's seats?

Options:
  --threshold <x>          Effect size at which a figure separates the groups (default ${DEFAULT_THRESHOLD})
  --families <a,b,...>     Game families to read (default all)
  --limit <n>              Most recently updated rows read per source (default ${DEFAULT_LIMIT}, at most ${MAX_LIMIT})
  --min-seats <n>          Fewest seats per group for a verdict (default ${DEFAULT_MIN_SEATS})
  --json                   Emit the report as JSON
  --sql                    Print the read-only SQL and exit
  --from-json <file>       Build the report from saved query output instead of querying
  --supabase-workdir <dir> Override the auto-resolved linked Supabase workdir
  -h, --help               Show this help text

Exits 0 when nothing separates, 1 when a figure separates the groups, ${EXIT_USAGE} on a wrong argument and
${EXIT_FAILED} when the read failed.
`;

export function parseArgs(argv) {
  const o = {
    threshold: DEFAULT_THRESHOLD,
    families: FAMILIES,
    limit: DEFAULT_LIMIT,
    minSeats: DEFAULT_MIN_SEATS,
    json: false,
    sql: false,
    fromJson: null,
    supabaseWorkdir: null,
    help: false,
  };
  const args = Array.isArray(argv) ? argv : [];
  const need = (i, name) => {
    if (args[i] === undefined) throw new Error(`${name} requires a value`);
    return args[i];
  };
  const positive = (name, raw, int) => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0 || (int && !Number.isInteger(n)))
      throw new Error(`${name} must be a positive ${int ? 'integer' : 'number'}`);
    return n;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') o.json = true;
    else if (a === '--sql') o.sql = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else if (a === '--threshold') o.threshold = positive(a, need(++i, a), false);
    else if (a === '--limit') o.limit = Math.min(MAX_LIMIT, positive(a, need(++i, a), true));
    else if (a === '--min-seats') o.minSeats = positive(a, need(++i, a), true);
    else if (a === '--families') {
      const fams = need(++i, a)
        .split(',')
        .map((f) => f.trim())
        .filter(Boolean);
      for (const f of fams) if (!FAMILIES.includes(f)) throw new Error(`Unknown family: ${f}`);
      if (!fams.length) throw new Error('--families needs at least one family');
      o.families = fams;
    } else if (a === '--from-json') o.fromJson = need(++i, a);
    else if (a === '--supabase-workdir') o.supabaseWorkdir = need(++i, a);
    else throw new Error(`Unknown argument: ${a}`);
  }
  return o;
}

/**
 * The one SELECT. Each row: src ('lifetime' | 'format' | 'position' | 'today'), family, fmt (format group or null),
 * horse (the group label), hands, c (the counters, or null for lifetime) and day (today rows). No id leaves it.
 */
export function buildStandoutSql({ families = FAMILIES, limit = DEFAULT_LIMIT } = {}) {
  for (const f of families) if (!FAMILIES.includes(f)) throw new Error(`Unknown family: ${f}`);
  const n = Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit)));
  const fams = `ARRAY[${families.map((f) => `'${f}'`).join(',')}]::text[]`;
  return `WITH lifetime AS (
  SELECT 'lifetime'::text AS src, x.family, NULL::text AS fmt, coalesce(pr.is_horse, false) AS horse,
         x.hands, NULL::jsonb AS c, NULL::text AS day
    FROM public.opponent_hud_profiles x
    LEFT JOIN public.profiles pr ON pr.id::text = x.user_id
   WHERE x.family = ANY(${fams})
   ORDER BY x.updated_at DESC LIMIT ${n}
), formats AS (
  SELECT 'format'::text AS src, x.family, x.format AS fmt, coalesce(pr.is_horse, false) AS horse,
         x.hands, x.profile->'c' AS c, NULL::text AS day
    FROM public.player_hud_format_profiles x
    LEFT JOIN public.profiles pr ON pr.id::text = x.user_id
   WHERE x.user_id <> '#sync' AND x.family = ANY(${fams})
   ORDER BY x.updated_at DESC LIMIT ${n}
), extras AS (
  SELECT x.kind AS src, x.family, NULL::text AS fmt, coalesce(pr.is_horse, false) AS horse,
         x.hands, x.profile->'c' AS c, x.day::text AS day
    FROM public.player_hud_extra_profiles x
    LEFT JOIN public.profiles pr ON pr.id::text = x.user_id
   WHERE x.family = ANY(${fams})
   ORDER BY x.updated_at DESC LIMIT ${n}
), latest_day AS (
  SELECT max(day) AS day FROM extras WHERE src = 'today'
), seat_rows AS (
  SELECT * FROM lifetime
  UNION ALL SELECT * FROM formats
  UNION ALL SELECT e.* FROM extras e, latest_day d WHERE e.src = 'position' OR e.day = d.day
)
SELECT coalesce(json_agg(seat_rows), '[]'::json) AS rows FROM seat_rows`;
}

// ------------------------------------------------------------------------------------------------------------------
// What the HUD displays, per seat
// ------------------------------------------------------------------------------------------------------------------

export const shownHands = (h) => Math.min(HANDS_SHOWN_CAP, Math.max(0, Math.round(Number(h) || 0)));
export const confidenceOf = (h) =>
  !(h > 0) ? 0 : h < CONFIDENCE_FAIR_HANDS ? 1 : h < CONFIDENCE_SOLID_HANDS ? 2 : 3;
export function handsBand(h) {
  const v = shownHands(h);
  return v === 0 ? '0' : v < 100 ? '1-99' : v < HANDS_SHOWN_CAP ? '100-499' : '500+';
}
/** The displayed rate (percent) of a counter, or null when the HUD shows none (below the minimum sample). */
export function shownRate(c) {
  if (!Array.isArray(c) || c.length !== 2) return null;
  const [n, h] = c.map(Number);
  if (!(n >= RAW_RATE_MIN_N) || !Number.isFinite(h)) return null;
  return (100 * Math.min(n, Math.max(0, h))) / n;
}
const atCap = (c) => Array.isArray(c) && Number(c[0]) >= SAMPLE_SHOWN_CAP;

const sd = (xs) => {
  if (xs.length < 2) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Every displayed figure of every seat row, as { figure, kind: 'share' | 'rate', horse, value }. */
export function displayedFigures(rows) {
  const out = [];
  const push = (figure, kind, horse, value) => out.push({ figure, kind, horse, value });
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || typeof r !== 'object') continue;
    const horse = r.horse === true;
    const c = r.c && typeof r.c === 'object' ? r.c : {};
    const fam = String(r.family ?? '');
    if (r.src === 'lifetime') {
      for (const band of ['0', '1-99', '100-499', '500+'])
        push(
          `${fam} lifetime hands band ${band}`,
          'share',
          horse,
          handsBand(r.hands) === band ? 1 : 0
        );
      for (const level of [0, 1, 2, 3])
        push(
          `${fam} confidence level ${level}`,
          'share',
          horse,
          confidenceOf(Number(r.hands)) === level ? 1 : 0
        );
    } else if (r.src === 'format') {
      const g = `${fam} ${r.fmt}`;
      push(`${g} hands at 500+`, 'share', horse, shownHands(r.hands) >= HANDS_SHOWN_CAP ? 1 : 0);
      for (const s of FORMAT_STATS) {
        const v = shownRate(c[s]);
        if (v !== null) push(`${g} ${s}`, 'rate', horse, v);
        if (c[s]) push(`${g} ${s} n at 200+`, 'share', horse, atCap(c[s]) ? 1 : 0);
      }
    } else if (r.src === 'position') {
      const vpips = [];
      for (const p of POSITIONS)
        for (const s of POSITION_STATS) {
          const v = shownRate(c[`${s}@${p}`]);
          if (v === null) continue;
          push(`${fam} ${s} ${p}`, 'rate', horse, v);
          if (s === 'vpip') vpips.push(v);
        }
      // how uniform a seat's VPIP is across the positions the HUD shows a rate for
      if (vpips.length >= 3) push(`${fam} VPIP spread across positions`, 'rate', horse, sd(vpips));
    } else if (r.src === 'today') {
      push(
        `${fam} today hands at 500+`,
        'share',
        horse,
        shownHands(r.hands) >= HANDS_SHOWN_CAP ? 1 : 0
      );
      for (const s of TODAY_STATS) {
        const v = shownRate(c[s]);
        if (v !== null) push(`${fam} today ${s}`, 'rate', horse, v);
      }
    }
  }
  return out;
}

/** Cohen's h of two proportions. */
export const cohensH = (p1, p2) =>
  Math.abs(2 * Math.asin(Math.sqrt(p1)) - 2 * Math.asin(Math.sqrt(p2)));
/** Cohen's d of two samples (pooled standard deviation); 0 when both are constant and equal. */
export function cohensD(a, b) {
  if (a.length < 2 || b.length < 2) return 0;
  const pooled = Math.sqrt(
    ((a.length - 1) * sd(a) ** 2 + (b.length - 1) * sd(b) ** 2) / (a.length + b.length - 2)
  );
  const diff = Math.abs(mean(a) - mean(b));
  if (pooled === 0) return diff === 0 ? 0 : Number.POSITIVE_INFINITY;
  return diff / pooled;
}

export function buildReport(
  rows,
  { threshold = DEFAULT_THRESHOLD, minSeats = DEFAULT_MIN_SEATS } = {}
) {
  const by = new Map();
  for (const f of displayedFigures(rows)) {
    let e = by.get(f.figure);
    if (!e) by.set(f.figure, (e = { figure: f.figure, kind: f.kind, horse: [], people: [] }));
    (f.horse ? e.horse : e.people).push(f.value);
  }
  const figures = [];
  for (const e of by.values()) {
    const row = {
      figure: e.figure,
      kind: e.kind,
      seats: { horse: e.horse.length, people: e.people.length },
      horse:
        e.kind === 'share' ? { share: mean(e.horse) } : { mean: mean(e.horse), sd: sd(e.horse) },
      people:
        e.kind === 'share' ? { share: mean(e.people) } : { mean: mean(e.people), sd: sd(e.people) },
      effect: null,
      spreadRatio: null,
      verdict: 'too few',
    };
    if (e.horse.length >= minSeats && e.people.length >= minSeats) {
      if (e.kind === 'share') row.effect = cohensH(mean(e.horse), mean(e.people));
      else {
        row.effect = cohensD(e.horse, e.people);
        const sp = sd(e.people);
        row.spreadRatio =
          sp > 0 ? sd(e.horse) / sp : sd(e.horse) > 0 ? Number.POSITIVE_INFINITY : 1;
      }
      const spreadOff =
        row.spreadRatio !== null &&
        (row.spreadRatio > SPREAD_RATIO_LIMIT || row.spreadRatio < 1 / SPREAD_RATIO_LIMIT);
      row.verdict = row.effect >= threshold || spreadOff ? 'SEPARATES' : 'blends';
    }
    figures.push(row);
  }
  const rank = (r) => (r.verdict === 'SEPARATES' ? 2 : r.verdict === 'blends' ? 1 : 0);
  figures.sort(
    (a, b) =>
      rank(b) - rank(a) || (b.effect ?? -1) - (a.effect ?? -1) || a.figure.localeCompare(b.figure)
  );
  return {
    threshold,
    minSeats,
    figures,
    separating: figures.filter((f) => f.verdict === 'SEPARATES').length,
  };
}

const fmt = (x, d = 2) =>
  x === null || x === undefined ? '-' : Number.isFinite(x) ? x.toFixed(d) : 'inf';

export function formatReportText(report) {
  const lines = [
    `Smarter HUD stand-out audit: ${report.separating} of ${report.figures.length} displayed figures separate Horse seats from people's seats`,
    `(effect threshold ${report.threshold}, spread ratio outside [${fmt(1 / SPREAD_RATIO_LIMIT)}, ${SPREAD_RATIO_LIMIT}], at least ${report.minSeats} seats per group)`,
    '',
    'verdict    effect  spread  horse            people           seats(h/p)  figure',
  ];
  for (const f of report.figures) {
    const side = (s) =>
      f.kind === 'share'
        ? `share ${fmt(s.share)}`.padEnd(16)
        : `${fmt(s.mean, 1)} sd ${fmt(s.sd, 1)}`.padEnd(16);
    lines.push(
      `${f.verdict.padEnd(10)} ${fmt(f.effect).padStart(6)}  ${fmt(f.spreadRatio).padStart(6)}  ${side(f.horse)} ${side(f.people)} ${`${f.seats.horse}/${f.seats.people}`.padEnd(11)} ${f.figure}`
    );
  }
  return lines.join('\n');
}

/** Run the one SELECT on the linked project (each CLI call is its own read-only connection). */
export function queryReadOnly(
  sql,
  { cwd = REPO_ROOT, supabaseWorkdir = null, spawn = spawnSync } = {}
) {
  const safeSql = assertReadOnlySql(sql);
  const linkedWorkdir =
    supabaseWorkdir ??
    resolveLinkedSupabaseWorkdir({
      cwd,
      gitCommonDirRunner: (dir) =>
        execFileSync('git', ['rev-parse', '--git-common-dir'], {
          cwd: dir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 5_000,
        }),
    });
  const args = ['db', 'query', '--linked', '-o', 'json', '--agent=no'];
  if (linkedWorkdir) args.push('--workdir', linkedWorkdir);
  args.push(`${READ_ONLY_SESSION_PREFIX}${safeSql}`);
  const res = spawn('supabase', args, {
    cwd: linkedWorkdir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: (STATEMENT_TIMEOUT_SECONDS + 30) * 1000,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || `exit code ${String(res.status)}`).trim();
    throw new Error(`Supabase query failed: ${detail}`);
  }
  return parseSupabaseJsonOutput(res.stdout);
}

/** The query output (or a saved copy) to the seat rows: [{ rows: [...] }] or the rows themselves. */
export function rowsFromOutput(raw) {
  if (Array.isArray(raw) && raw.length === 1 && raw[0] && Array.isArray(raw[0].rows))
    return raw[0].rows;
  if (raw && Array.isArray(raw.rows)) return raw.rows;
  if (Array.isArray(raw)) return raw;
  throw new Error('Unrecognised query output: expected [{ rows: [...] }]');
}

export function runCli(argv, deps = {}) {
  const stdout = deps.stdout ?? ((s) => process.stdout.write(`${s}\n`));
  const stderr = deps.stderr ?? ((s) => process.stderr.write(`${s}\n`));
  let o;
  try {
    o = parseArgs(argv);
    if (o.help) {
      stdout(USAGE);
      return 0;
    }
  } catch (err) {
    stderr(`Error: ${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return EXIT_USAGE;
  }
  try {
    const sql = buildStandoutSql(o);
    if (o.sql) {
      stdout(sql);
      return 0;
    }
    const query = deps.query ?? queryReadOnly;
    const raw = o.fromJson
      ? JSON.parse(readFileSync(o.fromJson, 'utf8'))
      : query(sql, { supabaseWorkdir: o.supabaseWorkdir });
    const report = buildReport(rowsFromOutput(raw), {
      threshold: o.threshold,
      minSeats: o.minSeats,
    });
    stdout(o.json ? JSON.stringify(report, null, 2) : formatReportText(report));
    return report.separating > 0 ? 1 : 0;
  } catch (err) {
    stderr(`Failed: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT_FAILED;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runCli(process.argv.slice(2));
}
