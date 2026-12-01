/**
 * Test support for omahaBarrelPlanRollIsPriced (PLO-OWNER lead-12 lane random
 * 2026-12-01): 111 real PLO4/PLO5 cash Horse decisions, Nov 24 - Dec 1, tables and Lightning (public state and the
 * deciding Horse's OWN cards only, every other seat's cards absent, user ids replaced by seat names), tagged by the roll
 * site the live engine reached in the memory-on replay (r6_cont / r6_giveup: the V7 barrel plan with the plan the test
 * injects; r4: V86 persona probe; r5: V86 nut combo-draw pump; r8_ft / r8_semibluff / r8_pump: the three flop
 * semi-bluff raise rolls facing a wager, which the option must leave alone) or a control, and one engine decide, fast look or second look.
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
import { horsePlanHandKey } from './HorseDecisionEffects.js';
import { horsePlanContextKey } from './HorsePlanHandIdentity.js';

export interface BarrelPlanRollNode {
  k: string;
  tag: string;
  plan?: boolean;
  lightning: boolean;
  street: string;
  gv: string;
  gs: HorseGameStateV2;
  player: SeatPlayer;
}

export function loadBarrelPlanRollNodes(): BarrelPlanRollNode[] {
  return gunzipSync(
    readFileSync(join(__dirname, 'HorseOmahaBarrelPlanRollIsPriced.states.ndjson.gz'))
  )
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as BarrelPlanRollNode);
}

const MODS = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };
/** The second look's plan identity (the live worker passes mindPlanContext; the fast look keys on the history). */
const PLAN_CONTEXT = Object.freeze({
  version: 1 as const,
  hand: Object.freeze({
    version: 1 as const,
    tableId: '00000000-0000-4000-8000-000000000007',
    handNumber: 1000007,
  }),
});

/**
 * One engine decide on a copy of the state, the given seed and options. plan: the barrel plan injected first
 * (undefined: none). second: the second look (inside the second-look capture, deep equity, the plan keyed on the
 * plan context as the live worker does); its receipts are the captured keys. Opponent memory empty.
 */
export function barrelPlanRollDecide(
  n: { player: SeatPlayer; gs: HorseGameStateV2 },
  opts: Record<string, unknown>,
  seed = 1,
  plan?: boolean,
  second = false,
  telemetry = true
): { decision: HorseDecision; fired: ReadonlySet<string> } {
  if (telemetry) enableBrainTelemetry();
  const player = structuredClone(n.player);
  const gs = structuredClone(n.gs);
  const run = (): HorseDecision => {
    HorseMind.reset();
    seedFastRandom(seed);
    if (plan !== undefined) {
      const key = second ? horsePlanContextKey(PLAN_CONTEXT) : horsePlanHandKey(gs.actionHistory);
      if (key === null) throw new Error('barrelPlanRollDecide: no plan key');
      HorseMind.notePlan(key, player.user_id, plan);
    }
    return HorseLogic.decide(
      player,
      gs,
      'grinder' as never,
      MODS as never,
      {
        ...opts,
        mind: plan !== undefined,
        telemetry,
        ...(second ? { deepEquity: 2, mindPlanContext: PLAN_CONTEXT } : {}),
      } as never
    ) as HorseDecision;
  };
  if (!second) {
    const r = withDecisionFireScope(run);
    return { decision: r.value, fired: r.fired };
  }
  const outer = withDecisionFireScope(() => withSecondLookFireCapture(run));
  return { decision: outer.value.value, fired: outer.value.fired };
}

export const isWager = (d: HorseDecision): boolean =>
  d.action === 'bet' || d.action === 'raise' || d.action === 'all_in';
export const decisionKey = (d: { action: string; amount?: number }): string =>
  `${d.action}:${typeof d.amount === 'number' ? d.amount.toFixed(2) : '-'}`;
