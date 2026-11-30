/**
 * Test support for omahaRiverBluffRollIsPriced / omahaFlopTurnBluffRollIsPriced (PLO-OWNER lead-11 lane bluff
 * 2026-11-29): real PLO4/PLO5 cash Horse decisions with nothing to call, Nov 24-29 (public state and the deciding
 * Horse's OWN cards only, every other seat's cards absent, user ids replaced by seat names), tagged by the bluff roll
 * site the live engine reached (river_roll, river_mw_roll, ft_roll, ft_mw_roll, ft_probe) or a control
 * (river_other, ft_other), and one engine decide.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import type { HorseDecision, SeatPlayer } from '../types.js';
import { enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';

export interface BluffRollNode {
  k: string;
  tag: string;
  street: string;
  gv: string;
  gs: HorseGameStateV2;
  player: SeatPlayer;
}

export function loadBluffRollNodes(): BluffRollNode[] {
  return gunzipSync(readFileSync(join(__dirname, 'HorseOmahaBluffRollIsPriced.states.ndjson.gz')))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as BluffRollNode);
}

const MODS = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };

/** One engine decide on a copy of the state: opponent memory off, the given seed and options. */
export function bluffRollDecide(
  n: { player: SeatPlayer; gs: HorseGameStateV2 },
  opts: Record<string, unknown>,
  seed = 1,
  telemetry = true
): { decision: HorseDecision; fired: ReadonlySet<string> } {
  if (telemetry) enableBrainTelemetry();
  const run = (): HorseDecision => {
    HorseMind.reset();
    seedFastRandom(seed);
    return HorseLogic.decide(
      structuredClone(n.player),
      structuredClone(n.gs),
      'grinder' as never,
      MODS as never,
      { ...opts, mind: false, telemetry } as never
    ) as HorseDecision;
  };
  const r = withDecisionFireScope(run);
  return { decision: r.value, fired: r.fired };
}

export const isWager = (d: HorseDecision): boolean =>
  d.action === 'bet' || d.action === 'raise' || d.action === 'all_in';
