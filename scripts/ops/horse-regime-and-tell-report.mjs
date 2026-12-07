#!/usr/bin/env node
// scripts/ops/horse-regime-and-tell-report.mjs
// Observation-only 48h Human Regime-Shift & Horse Predictability Tell diagnostic (2026-12-06).
// Security invariant: SELECTs only behind SET TRANSACTION READ ONLY, zero unshown hole cards, never reads .env.
// Exit: 0 observation complete (non-gating), 64 usage error, 70 read/IO failure.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertReadOnlySql } from './holdem-blanket-scoreboard-lib.mjs';
import { queryReadOnly } from './horse-hand-audit-holdem.mjs';
import {
  DEFAULT_GAMES,
  DEFAULT_NET_THRESHOLD_BB,
  DEFAULT_WINDOW_HOURS,
  buildCohortSql,
  buildHandsSql,
  buildRegimeAndTellReport,
  formatRegimeAndTellMarkdown,
  validateGames,
} from './horse-regime-and-tell-report-lib.mjs';

export const USAGE = `Usage: node scripts/ops/horse-regime-and-tell-report.mjs [options]
  --since <ISO>              Window start (default: 48h before --until)
  --until <ISO>              Window end (default: now)
  --games <csv>              Comma-separated variants (default: plo4,plo5)
  --net-threshold-bb <num>   Cohort |net bb| threshold (default: 500)
  --sql                      Print read-only SQL queries and exit 0
  --from-json <file>         Build report from saved { cohortRows, hands } JSON
  --save-json <file>         Save raw { cohortRows, hands } JSON
  --json                     Print structured report JSON
  --out <file>               Write markdown report to file
  --supabase-workdir <dir>   Linked Supabase workdir
`;

export function parseArgs(argv) {
  const o = {
    since: null,
    until: null,
    games: [...DEFAULT_GAMES],
    netThresholdBb: DEFAULT_NET_THRESHOLD_BB,
    sql: false,
    fromJson: null,
    saveJson: null,
    json: false,
    out: null,
    supabaseWorkdir: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} requires a value`);
      return v;
    };
    const instant = () => {
      const v = val();
      const t = Date.parse(v);
      if (!/(Z|[+-]\d{2}:?\d{2})$/.test(v) || !Number.isFinite(t)) {
        throw new Error(`${a} requires an ISO instant with timezone`);
      }
      return t;
    };
    if (a === '--since') o.since = instant();
    else if (a === '--until') o.until = instant();
    else if (a === '--games') o.games = validateGames(val().split(','));
    else if (a === '--net-threshold-bb') {
      const n = Number(val());
      if (!Number.isFinite(n) || n < 0) throw new Error('--net-threshold-bb must be >= 0');
      o.netThresholdBb = n;
    } else if (a === '--sql') o.sql = true;
    else if (a === '--from-json') o.fromJson = val();
    else if (a === '--save-json') o.saveJson = val();
    else if (a === '--json') o.json = true;
    else if (a === '--out') o.out = val();
    else if (a === '--supabase-workdir') o.supabaseWorkdir = val();
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return o;
}

export function runRegimeAndTellReport(argv, deps = {}) {
  const out = deps.stdout ?? ((s) => process.stdout.write(`${s}\n`));
  const err = deps.stderr ?? ((s) => process.stderr.write(`${s}\n`));
  let o;
  try {
    o = parseArgs(argv);
    if (o.help) {
      out(USAGE);
      return 0;
    }
  } catch (e) {
    err(`Error: ${e.message}`);
    return 64;
  }

  const untilMs = o.until ?? (deps.now ? deps.now() : Date.now());
  const sinceMs = o.since ?? untilMs - DEFAULT_WINDOW_HOURS * 3_600_000;
  if (!(sinceMs < untilMs)) {
    err('Error: --since must be before --until');
    return 64;
  }

  const cohortSql = buildCohortSql({
    sinceMs,
    untilMs,
    games: o.games,
    netThresholdBb: o.netThresholdBb,
  });
  const handsSql = buildHandsSql({ sinceMs, untilMs, games: o.games });
  assertReadOnlySql(cohortSql);
  assertReadOnlySql(handsSql);

  if (o.sql) {
    out(`SET TRANSACTION READ ONLY; SET LOCAL statement_timeout = '60s';\n-- COHORT\n${cohortSql};\n-- HANDS\n${handsSql};`);
    return 0;
  }

  let cohortRows;
  let hands;
  try {
    if (o.fromJson) {
      const raw = JSON.parse(readFileSync(resolve(o.fromJson), 'utf8'));
      cohortRows = Array.isArray(raw?.cohortRows) ? raw.cohortRows : [];
      hands = Array.isArray(raw?.hands) ? raw.hands : [];
    } else {
      const q = deps.query ?? ((sql) => queryReadOnly(sql, { supabaseWorkdir: o.supabaseWorkdir }));
      cohortRows = q(cohortSql);
      hands = q(handsSql);
      if (o.saveJson) {
        writeFileSync(resolve(o.saveJson), JSON.stringify({ cohortRows, hands }, null, 1));
      }
    }
  } catch (e) {
    err(`Read failed: ${e.message}`);
    return 70;
  }

  const report = buildRegimeAndTellReport({
    sinceMs,
    untilMs,
    games: o.games,
    netThresholdBb: o.netThresholdBb,
    cohortRows,
    hands,
  });
  const md = formatRegimeAndTellMarkdown(report);
  if (o.out) writeFileSync(resolve(o.out), md + '\n');
  out(o.json ? JSON.stringify(report, null, 2) : md);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runRegimeAndTellReport(process.argv.slice(2));
}
