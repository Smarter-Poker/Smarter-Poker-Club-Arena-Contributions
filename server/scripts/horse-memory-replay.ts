/**
 * The production-shaped, memory-ON real-node replay of recorded Horse decisions (src/benchmark/MemoryOnRealNodeReplay.ts;
 * record: docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "P6"). Run from server/ in the checkout under test:
 *
 *   npx tsx scripts/horse-memory-replay.ts --job job.json --switch switch-rows.json --out out.jsonl \
 *     --history <dir of partNNNNN.jsonl.gz history rows> --betread <dir of p-YYYY-MM-DD.json people-export days> \
 *     [--arms a=optA+optB,b=optC] [--seeds 1,7,42] [--allow-memory-off] [--bands <traffic band file>]
 *
 * --bands: the Omaha people traffic band file (scripts/ops/people-traffic-bands.mjs; kept outside the repository). Every
 * output line then carries opponentBand top1 / top3 / rest / horse (ReplayTrafficBand.ts); without it every line says
 * `unbanded` and meta.bands is "none", so a grade can split "with and without the dominant player" only with the file.
 *
 * Without --history and --betread it refuses unless --allow-memory-off is given; the first output line names the mode
 * ({"meta": {"memory": "on" | "off", "betRead": "production" | "none", ...}}). It imports the engine only from this
 * checkout (tests/repo-code-imports-only-inside-the-repository.law.test.ts).
 */
import { createWriteStream, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { AsOfOpponentMemory, historyHandOf } from '../src/benchmark/ReplayOpponentMemory.js';
import {
  AsOfBetRead,
  replayJob,
  type PeopleExportDay,
  type ReplayJob,
  type SwitchRow,
} from '../src/benchmark/MemoryOnRealNodeReplay.js';
import { trafficBandMapsOf } from '../src/benchmark/ReplayTrafficBand.js';

const args = process.argv.slice(2);
const opt = (n: string): string | undefined => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const need = (n: string): string => {
  const v = opt(n);
  if (!v) throw new Error(`--${n} is required`);
  return v;
};

const job = JSON.parse(readFileSync(need('job'), 'utf8')) as ReplayJob;
const rows = JSON.parse(readFileSync(need('switch'), 'utf8')) as SwitchRow[];
const seeds = (opt('seeds') ?? '1,7,42').split(',').map(Number);
const armSpecs = Object.fromEntries(
  (opt('arms') ?? '')
    .split(',')
    .filter(Boolean)
    .map((s) => {
      const [arm, list] = s.split('=');
      return [arm!, (list ?? '').split('+').filter(Boolean)];
    })
);

let history: AsOfOpponentMemory | null = null;
const hd = opt('history');
if (hd) {
  const hands = [];
  for (const f of readdirSync(hd)
    .filter((n) => /^part\d+\.jsonl\.gz$/.test(n))
    .sort())
    for (const l of gunzipSync(readFileSync(join(hd, f)))
      .toString('utf8')
      .split('\n')) {
      if (!l.trim()) continue;
      const h = historyHandOf(JSON.parse(l) as Record<string, unknown>);
      if (h) hands.push(h);
    }
  history = new AsOfOpponentMemory(hands);
  console.error(`history hands ${hands.length}`);
}
let betRead: AsOfBetRead | null = null;
const bd = opt('betread');
if (bd) {
  const days: PeopleExportDay[] = readdirSync(bd)
    .filter((n) => /^p-\d{4}-\d{2}-\d{2}\.json$/.test(n))
    .sort()
    .map((n) => ({
      dayMs: Date.parse(`${n.slice(2, 12)}T00:00:00Z`),
      hands: JSON.parse(readFileSync(join(bd, n), 'utf8')),
    }));
  betRead = new AsOfBetRead(days);
}

const bf = opt('bands');
const bands = bf ? trafficBandMapsOf(JSON.parse(readFileSync(bf, 'utf8'))) : null;

const out = createWriteStream(need('out'));
const lines: string[] = [];
const { meta } = replayJob(job, rows, {
  seeds,
  armSpecs,
  memory: { history, betRead, allowMemoryOff: args.includes('--allow-memory-off') },
  bands,
  onLine: (line) => lines.push(JSON.stringify(line)),
});
out.write(`${JSON.stringify({ meta })}\n`);
for (const l of lines) out.write(`${l}\n`);
out.end(() =>
  console.error(
    `done ${lines.length} nodes; memory ${meta.memory}, bet-read ${meta.betRead}` +
      (betRead
        ? `; bet-read hands ${betRead.hands}, learned ${betRead.learned} (${betRead.learnedWithoutAShownCard} with no shown card)`
        : '')
  )
);
