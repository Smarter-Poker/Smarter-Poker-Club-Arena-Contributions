/**
 * Test support for omahaTurnBetPriorIsPotTypeSplit (PLO-OWNER lead-12 worker RR-TURN 2026-12-01): real PLO4/PLO5 cash
 * Horse turn decisions facing a wager in a RE-RAISED pot (the 96-hour audit of Nov 27 - Dec 1 and the 31-day turn set
 * of Oct 27 - Nov 26), tables and Lightning: the public state and the deciding Horse's OWN cards only (every other
 * seat's cards absent, account ids replaced by seat names), tagged with what the option does there (call: the served
 * price folds and the option calls; same: no change) and controls in single-raised pots. One engine decide, the fast
 * look or the second look (deep equity, inside the second-look capture), opponent memory empty.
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
import { FLOP_RAISE_FIXTURE } from './HorseOmahaFlopRaisePriced.test-support.js';

export interface TurnPotNode {
  k: string;
  /** call: the option turns the served fold into a call here; same: it changes nothing; sr: a single-raised control;
   *  bline: a re-raised turn bet after a flop wager (the served price stands there) */
  tag: 'call' | 'same' | 'sr' | 'bline';
  lightning: boolean;
  multiway: boolean;
  gv: string;
  gs: HorseGameStateV2;
  player: SeatPlayer;
}

export function loadTurnPotNodes(): TurnPotNode[] {
  return gunzipSync(readFileSync(join(__dirname, 'HorseOmahaTurnPotPrior.states.ndjson.gz')))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as TurnPotNode);
}

/** The served facing-bet prices the option sits inside: #12116 (heads-up), A and B (multiway). */
export const TURN_POT_BASE: Readonly<Record<string, boolean>> = Object.freeze({
  omahaFacingBetPriorIsPeopleMeasured: true,
  omahaPeoplePriorCountsHiddenBets: true,
  omahaTurnFacingBetPriorIsLineSplit: true,
  omahaRiverBetPriorIsPotTypeSplit: true,
});
export const TURN_POT_ON: Readonly<Record<string, boolean>> = Object.freeze({
  ...TURN_POT_BASE,
  omahaTurnBetPriorIsPotTypeSplit: true,
});
const MODS = { tightness: 0.98, aggression: 1.18, bluffFreq: 0.91, sizingMultiplier: 0.94 };

/** One engine decide on a copy of the state on the live PLO4/PLO5 rows of the flop raise fixture plus `opts`. */
export function turnPotDecide(
  n: { player: SeatPlayer; gs: HorseGameStateV2 },
  opts: Readonly<Record<string, boolean>>,
  second = false,
  seed = 1,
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
      {
        ...FLOP_RAISE_FIXTURE.opts,
        ...opts,
        mind: false,
        telemetry,
        ...(second ? { deepEquity: 2 } : {}),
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

/** A call: 'call', or an all-in for no more than the call (a whole-stack call is recorded as an all-in). */
export const isCall = (
  d: HorseDecision,
  n: { player: SeatPlayer; gs: HorseGameStateV2 }
): boolean => {
  if (d.action === 'call') return true;
  if (d.action !== 'all_in') return false;
  const toCall = Math.max(0, (n.gs.currentBet ?? 0) - (n.player.bet ?? 0));
  return (n.player.stack ?? 0) <= toCall + 0.005;
};
