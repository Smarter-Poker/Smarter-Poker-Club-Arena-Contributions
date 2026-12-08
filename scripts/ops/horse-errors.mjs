#!/usr/bin/env node
// scripts/ops/horse-errors.mjs
// Did the Horses err in this window? The three-source read of scripts/ops/horse-errors-lib.mjs, on its own.
//
//   node scripts/ops/horse-errors.mjs --since <ISO time> [--until <ISO time>] [--json] [--metrics-url <url>]
//                                     [--skip-metrics]
//
// Exit 0 CLEAN (all three sources read, all zero), 1 ERRORS, 3 UNKNOWN (a source was not read or the window holds
// no flush receipt), 2 could not run. Read-only: three SELECTs through `supabase db query --linked` and one GET.

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defaultQueryDb } from './horse-option-switch.mjs';
import { DEFAULT_METRICS_URL, formatHorseErrors, readHorseErrors } from './horse-errors-lib.mjs';

export const USAGE =
  'usage: node scripts/ops/horse-errors.mjs --since <ISO time> [--until <ISO time>] [--json] [--metrics-url <url>] [--skip-metrics]';

export function parseHorseErrorsArgs(argv) {
  const out = {
    since: null,
    until: null,
    json: false,
    metricsUrl: DEFAULT_METRICS_URL,
    skipMetrics: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') out.help = true;
    else if (a === '--json') out.json = true;
    else if (a === '--skip-metrics') out.skipMetrics = true;
    else if (a === '--since' || a === '--until' || a === '--metrics-url') {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      if (a === '--since') out.since = v;
      else if (a === '--until') out.until = v;
      else {
        const u = new URL(v);
        if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1')
          throw new Error('--metrics-url must be https');
        out.metricsUrl = u.toString();
      }
    } else throw new Error(`unknown argument ${a}`);
  }
  if (!out.help && !out.since) throw new Error('--since is required');
  return out;
}

export async function runHorseErrors(argv, deps = {}) {
  const stdout = deps.stdout ?? ((s) => process.stdout.write(`${s}\n`));
  let args;
  try {
    args = parseHorseErrorsArgs(argv);
  } catch (err) {
    stdout(`ERROR: ${err?.message || String(err)}\n${USAGE}`);
    return { exitCode: 2, report: null };
  }
  if (args.help) {
    stdout(USAGE);
    return { exitCode: 0, report: null };
  }
  const report = await readHorseErrors({
    since: args.since,
    until: args.until,
    queryDb: deps.queryDb ?? ((sql) => defaultQueryDb(sql)),
    ...(deps.fetchMetricsText ? { fetchMetricsText: deps.fetchMetricsText } : {}),
    metricsUrl: args.metricsUrl,
    skipMetrics: args.skipMetrics,
  });
  const lines = formatHorseErrors(report);
  stdout(args.json ? JSON.stringify(report, null, 2) : lines.join('\n'));
  if (args.json) stdout(lines.at(-1));
  return {
    exitCode: report.verdict === 'CLEAN' ? 0 : report.verdict === 'ERRORS' ? 1 : 3,
    report,
  };
}

const isDirectRun =
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  runHorseErrors(process.argv.slice(2))
    .then(({ exitCode }) => process.exit(exitCode))
    .catch((err) => {
      console.error(`ERROR: ${err?.message || String(err)}`);
      console.error('HORSE_ERRORS=UNKNOWN unread=read_failed');
      process.exit(2);
    });
}
