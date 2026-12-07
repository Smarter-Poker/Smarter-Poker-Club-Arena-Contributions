/**
 * Test support for horseEstimatesAreSeededPerNode (PLO-OWNER lead-14 lane MCSEED 2026-12-04): real recorded postflop
 * Horse decisions (PLO4 / PLO5 cash Nov 24 - Dec 1, NLH cash Nov 22 - 29, NLH tournaments Nov 26 - Dec 3; public
 * state and the deciding Horse's OWN cards only, every other seat's cards absent, user ids replaced by seat names),
 * plus PLO6 nodes made from PLO5 ones (a sixth own card added, stated synthetic), with the live switch options of
 * 2026-12-03 23:5xZ; and one engine decide on a given seed of the shared stream that reports the estimate trace, the
 * live-stream draws the decision consumed and its Math.random calls.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import type { HorseDecision, SeatPlayer } from '../types.js';
import { enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  saveFastRandom,
  seedFastRandom,
  setSeededEstimateTrace,
  type SeededEstimateTraceEntry,
} from './HorseEval.js';

export interface SeededEstimateNode {
  k: string;
  gv: 'plo4' | 'plo5' | 'plo6' | 'nlh';
  mode: 'cash' | 'tournament';
  synthetic?: boolean;
  gs: HorseGameStateV2;
  player: SeatPlayer;
}

interface FixtureFile {
  opts: Record<string, unknown>;
  nodes: SeededEstimateNode[];
}

let cached: FixtureFile | null = null;
function fixture(): FixtureFile {
  if (cached) return cached;
  const lines = gunzipSync(
    readFileSync(join(__dirname, 'HorseEstimatesAreSeededPerNode.states.ndjson.gz'))
  )
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim());
  const head = JSON.parse(lines[0]!) as { opts: Record<string, unknown> };
  cached = {
    opts: head.opts,
    nodes: lines.slice(1).map((l) => JSON.parse(l) as SeededEstimateNode),
  };
  return cached;
}
export function loadSeededEstimateNodes(): SeededEstimateNode[] {
  return fixture().nodes;
}
/**
 * v2 nodes (lead-15 MCSEED2, from the v1 grade's own replay, PLO Nov 24 - Dec 1, same anonymisation): tag
 * 'position' = the 50 class-A-free PLO nodes whose ON raise SIZE changed by seed in v1 (S3b: the value-size band
 * hashed the live stream position); tag 'pin' = 40 nodes whose v1 ON estimate moved off a caller's own pinned
 * sample (the bare-overpair flop verdict seeds the stream by its cards). Decided with the same live options.
 */
export function loadSeededEstimateV2Nodes(): (SeededEstimateNode & { tag: 'position' | 'pin' })[] {
  return gunzipSync(
    readFileSync(join(__dirname, 'HorseEstimatesAreSeededPerNode.positionAndPin.ndjson.gz'))
  )
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .slice(1)
    .map((l) => JSON.parse(l) as SeededEstimateNode & { tag: 'position' | 'pin' });
}
/** The live switch options the nodes are decided with (2026-12-03 23:5xZ rows). */
export function seededEstimateLiveOpts(): Record<string, unknown> {
  return fixture().opts;
}

const MODS = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };
const STEP_CAP = 200_000;

function xorshiftNext(s: number): number {
  s ^= s << 13;
  s ^= s >>> 17;
  s ^= s << 5;
  return s >>> 0;
}
/** Steps from `from` to `to` on the shared xorshift32 stream, or -1 if not reached within the cap. */
export function streamStepsBetween(from: number, to: number, cap = STEP_CAP): number {
  let s = from >>> 0 || 1;
  if (s === to >>> 0) return 0;
  for (let k = 1; k <= cap; k++) {
    s = xorshiftNext(s);
    if (s === to >>> 0) return k;
  }
  return -1;
}

export interface SeededEstimateRun {
  decision: HorseDecision;
  trace: SeededEstimateTraceEntry[];
  /** Live-stream draws the decision consumed (-1: the stream was replaced, not advanced). */
  steps: number;
  mathRandomCalls: number;
  fired: ReadonlySet<string>;
  receipts: readonly string[];
}

/** One engine decide on a copy of the node on the given shared-stream seed; opponent memory empty. */
export function seededEstimateDecide(
  n: { player: SeatPlayer; gs: HorseGameStateV2 },
  opts: Record<string, unknown>,
  seed = 1,
  telemetry = false
): SeededEstimateRun {
  if (telemetry) enableBrainTelemetry();
  const player = structuredClone(n.player);
  const gs = structuredClone(n.gs);
  const trace: SeededEstimateTraceEntry[] = [];
  const realRandom = Math.random;
  let mathRandomCalls = 0;
  Math.random = () => {
    mathRandomCalls++;
    return realRandom();
  };
  HorseMind.reset();
  seedFastRandom(seed);
  const start = saveFastRandom();
  setSeededEstimateTrace(trace);
  try {
    const r = withDecisionFireScope(
      () =>
        HorseLogic.decide(
          player,
          gs,
          'grinder' as never,
          MODS as never,
          { ...opts, mind: false, telemetry } as never
        ) as HorseDecision
    );
    const end = saveFastRandom();
    return {
      decision: r.value,
      trace,
      steps: streamStepsBetween(start, end),
      mathRandomCalls,
      fired: r.fired,
      receipts: r.ruleReceipts.map((x) => x.receipt),
    };
  } finally {
    setSeededEstimateTrace(null);
    Math.random = realRandom;
  }
}

export const decisionKey = (d: { action: string; amount?: number }): string =>
  `${d.action}:${typeof d.amount === 'number' ? d.amount.toFixed(2) : '-'}`;
export const traceKey = (t: readonly SeededEstimateTraceEntry[]): string =>
  t.map((e) => `${e.site}:${e.key}:${e.value}:${e.seeded ? 1 : 0}`).join('|');
