/**
 * Test support for holdemFlopFirstBetIsPriced (PLO-OWNER lead-14 worker NLHFLOP 2026-12-03): real NLH cash Horse
 * decisions where a flop coin-flip site is reached, heads-up, in hands with a person, Nov 29 - Dec 3, tables and
 * Lightning (public state and the deciding Horse's OWN cards only, every other seat's cards absent, user ids replaced
 * by seat names), tagged by the site the memory-on replay priced (`site_<site>`) and controls (`same_<street>`).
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

export interface HoldemFlopFirstBetNode {
  k: string;
  tag: string;
  lightning: boolean;
  street: string;
  gv: string;
  gs: HorseGameStateV2;
  player: SeatPlayer;
}

export function loadHoldemFlopFirstBetNodes(): HoldemFlopFirstBetNode[] {
  return gunzipSync(
    readFileSync(join(__dirname, 'HorseHoldemFlopFirstBetIsPriced.states.ndjson.gz'))
  )
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as HoldemFlopFirstBetNode);
}

const MODS = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };

/** One engine decide on a copy of the state (fast look, or the second look inside its capture); memory empty. */
export function holdemFlopFirstBetDecide(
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
