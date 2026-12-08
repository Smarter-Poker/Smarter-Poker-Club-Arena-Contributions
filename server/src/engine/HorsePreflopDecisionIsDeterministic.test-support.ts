/**
 * Test support for preflopDecisionIsDeterministic (PLO-OWNER lead-14 lane PREFLOPROLL 2026-12-04): real people-present
 * cash preflop Horse decisions (PLO4 / PLO5 Nov 24 - Dec 1, NLH Nov 22 - 29; tables and Lightning; public state and the
 * deciding Horse's OWN cards only, every other seat's cards absent, user ids replaced by seat names), tagged by the
 * class-A preflop draw the census replay reached (flip: the action changed between seeds; band: the V38 call band;
 * bluff: a 3-bet / squeeze / 4-bet bluff roll; size: a size draw; ltn: Lightning; plain), and one engine decide, fast
 * look or second look, on a given seed of the strategy stream.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import type { HorseDecision, SeatPlayer } from '../types.js';
import {
  enableBrainTelemetry,
  withDecisionFireScope,
  withSecondLookFireCapture,
} from './BrainTelemetry.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';

export interface PreflopDeterministicNode {
  k: string;
  tag: string;
  gv: 'plo4' | 'plo5' | 'nlh';
  lightning: boolean;
  gs: HorseGameStateV2;
  player: SeatPlayer;
}

export function loadPreflopDeterministicNodes(): PreflopDeterministicNode[] {
  return gunzipSync(
    readFileSync(join(__dirname, 'HorsePreflopDecisionIsDeterministic.states.ndjson.gz'))
  )
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as PreflopDeterministicNode);
}

const MODS = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };

/** One engine decide on a copy of the state, on the given seed and options; opponent memory empty. */
export function preflopDeterministicDecide(
  n: { player: SeatPlayer; gs: HorseGameStateV2 },
  opts: Record<string, unknown>,
  seed = 1,
  second = false,
  telemetry = true
): { decision: HorseDecision; fired: ReadonlySet<string> } {
  if (telemetry) enableBrainTelemetry();
  const player = structuredClone(n.player);
  const gs = structuredClone(n.gs);
  const run = (): HorseDecision => {
    HorseMind.reset();
    seedFastRandom(seed);
    return HorseLogic.decide(
      player,
      gs,
      'grinder' as never,
      MODS as never,
      { ...opts, mind: false, telemetry, ...(second ? { deepEquity: 2 } : {}) } as never
    ) as HorseDecision;
  };
  if (!second) {
    const r = withDecisionFireScope(run);
    return { decision: r.value, fired: r.fired };
  }
  const outer = withDecisionFireScope(() => withSecondLookFireCapture(run));
  return { decision: outer.value.value, fired: outer.value.fired };
}

export const decisionKey = (d: { action: string; amount?: number }): string =>
  `${d.action}:${typeof d.amount === 'number' ? d.amount.toFixed(2) : '-'}`;
