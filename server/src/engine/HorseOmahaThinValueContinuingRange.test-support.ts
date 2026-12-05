/**
 * Test support for omahaThinValueBetIsPricedOnContinuingRange (PLO-OWNER lead-12 worker VALUE2 2026-12-01): real
 * PLO4/PLO5 cash Horse decisions at the V7 thin-value site, heads-up on the flop or the turn with nothing to call,
 * against a person, Nov 24 - Dec 1, tables and Lightning (public state and the deciding Horse's OWN cards only, every
 * other seat's cards absent, user ids replaced by seat names): nodes where the memory-on replay of the live switch rows
 * changed the action with the option on (`changed_<off>_<on>`) and controls where it did not (`same_<street>`).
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

export interface ThinValueNode {
  k: string;
  tag: string;
  lightning: boolean;
  street: string;
  gv: string;
  gs: HorseGameStateV2;
  player: SeatPlayer;
}

export function loadThinValueNodes(): ThinValueNode[] {
  return gunzipSync(
    readFileSync(join(__dirname, 'HorseOmahaThinValueContinuingRange.states.ndjson.gz'))
  )
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as ThinValueNode);
}

const MODS = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };

/** One engine decide on a copy of the state (fast look, or the second look inside its capture); memory empty. */
export function thinValueDecide(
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
