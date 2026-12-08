#!/usr/bin/env node
// scripts/ops/people-traffic-bands.mjs
// Writes the Omaha people TRAFFIC BAND file of a fit window (scripts/ops/people-traffic-band-lib.mjs): each person's
// rank by contribution to the Omaha people fit data per game (top1, top3, rest). Graders pass it to the replay
// (server/scripts/horse-memory-replay.ts --bands) and to the receipts scoreboard (--bands) so every changed decision is
// split into "against the dominant player" and "against everyone else" mechanically. Measurement only.
//
//   node scripts/ops/people-traffic-bands.mjs --betread <dir of p-YYYY-MM-DD.json people-export days>
//        --from YYYY-MM-DD --to YYYY-MM-DD --out <file OUTSIDE the repository>
//
// The days are the people export (omaha-facing-bet-people-prior-export.sql), the same input the Omaha people fits and
// the replay's --betread read. --to is exclusive. The file names people (account ids): it is refused inside the
// repository, and the summary printed names none (shares and counts only).
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bandsFileOf } from './people-traffic-band-lib.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function insideRepo(path) {
  const p = resolve(path);
  return p === REPO || p.startsWith(REPO + sep);
}

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => {
      const x = argv[++i];
      if (x === undefined) throw new Error(`${a} needs a value`);
      return x;
    };
    if (a === '--betread') o.betread = v();
    else if (a === '--from') o.from = v();
    else if (a === '--to') o.to = v();
    else if (a === '--out') o.out = v();
    else throw new Error(`unknown argument ${a}`);
  }
  for (const k of ['betread', 'from', 'to', 'out'])
    if (!o[k]) throw new Error(`--${k} is required`);
  for (const k of ['from', 'to'])
    if (!/^\d{4}-\d{2}-\d{2}$/.test(o[k])) throw new Error(`--${k}: YYYY-MM-DD`);
  if (!(o.from < o.to)) throw new Error('--from must be before --to');
  if (insideRepo(o.out))
    throw new Error('--out must be outside the repository (the file names people)');
  return o;
}

export function run(argv, log = (s) => process.stdout.write(`${s}\n`)) {
  const o = parseArgs(argv);
  const days = readdirSync(o.betread)
    .filter((n) => /^p-\d{4}-\d{2}-\d{2}\.json$/.test(n))
    .map((n) => [n.slice(2, 12), n])
    .filter(([d]) => d >= o.from && d < o.to)
    .sort();
  if (!days.length) throw new Error('no people-export day in the window');
  const hands = days.flatMap(([, n]) => JSON.parse(readFileSync(join(o.betread, n), 'utf8')));
  const file = bandsFileOf(hands, { from: o.from, to: o.to });
  writeFileSync(o.out, `${JSON.stringify(file, null, 1)}\n`);
  for (const [g, v] of Object.entries(file.games))
    log(
      `${g}: ${v.total} contributions by ${v.people} people; top1 ${(v.top1Share * 100).toFixed(1)}%, top3 ${(v.top3Share * 100).toFixed(1)}%`
    );
  return file;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    run(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`Error: ${e.message}\n`);
    process.exitCode = 64;
  }
}
