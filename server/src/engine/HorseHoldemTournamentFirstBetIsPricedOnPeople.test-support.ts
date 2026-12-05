/**
 * Test support for holdemTournamentFirstBetIsPricedOnPeople (PLO-OWNER lead-14 worker MTTBET 2026-12-04): real NLH
 * TOURNAMENT Horse decisions with nothing to call, in hands with a person, Nov 26 20Z - Dec 3 20Z (the grade's held-out
 * window; public state and the deciding Horse's OWN cards only, every other seat's cards absent, user ids replaced by
 * seat names), tagged by what the memory-on replay saw with the option on: bet_<street> (the priced bet),
 * stands_<street> (priced, the check stands), unpriced (a live pay jump the context cannot price), multiway.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import type { HorseDecision, SeatPlayer } from '../types.js';
import {
  enableBrainTelemetry,
  withDecisionFireScope,
  withSecondLookFireCapture,
  type DecisionTournamentNote,
} from './BrainTelemetry.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';

export interface HoldemTourneyFirstBetNode {
  k: string;
  tag: string;
  street: string;
  gs: HorseGameStateV2;
  player: SeatPlayer;
}

export function loadHoldemTourneyFirstBetNodes(): HoldemTourneyFirstBetNode[] {
  return gunzipSync(
    readFileSync(join(__dirname, 'HorseHoldemTournamentFirstBetIsPricedOnPeople.states.ndjson.gz'))
  )
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as HoldemTourneyFirstBetNode);
}

const MODS = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };

/** One engine decide on a copy of the state (fast look, or the second look inside its capture); memory empty (mind off
 * unless opts.mind is true: the tournament barrel rolls are reached only with the mind on). */
export function holdemTourneyFirstBetDecide(
  n: { player: SeatPlayer; gs: HorseGameStateV2 },
  opts: Record<string, unknown>,
  seed = 1,
  second = false,
  telemetry = true
): { decision: HorseDecision; fired: ReadonlySet<string>; note: DecisionTournamentNote | null } {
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
      { mind: false, ...opts, telemetry, ...(second ? { deepEquity: 2 } : {}) } as never
    ) as HorseDecision;
  };
  if (!second) {
    const r = withDecisionFireScope(run);
    return { decision: r.value, fired: r.fired, note: r.tournamentNote };
  }
  const outer = withDecisionFireScope(() => withSecondLookFireCapture(run));
  return { decision: outer.value.value, fired: outer.value.fired, note: null };
}
