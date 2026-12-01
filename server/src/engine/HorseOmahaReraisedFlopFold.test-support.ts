/**
 * Test support for omahaReraisedFlopFoldIsPriced (PLO-OWNER lead-12 worker RR-FLOP 2026-12-01): real recorded PLO4/PLO5
 * cash flop decisions in RE-RAISED pots facing a wager (heads-up and multiway, tables and Lightning; Oct 27 - Dec 1),
 * public state and the deciding Horse's OWN cards only (every other seat's cards stripped, user ids replaced by seat
 * names), the live decision options of Dec 1 12:00Z, and the recorded action. Built by the lane's generator
 * (plo-lead7-01TLQer8/l12-rrflop/src/genfix.mts): the nodes where the option changes the decision with opponent memory
 * off (fast look or second look) and folds it leaves alone as controls.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import type { SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';

export interface ReraisedFlopFoldNode {
  k: string;
  /** flop.rr.<table|lightning>.<plo4|plo5> */
  tag: string;
  recorded: string;
  gs: HorseGameStateV2;
  player: SeatPlayer;
  opts: Record<string, unknown>;
}

export function loadReraisedFlopFoldNodes(): ReraisedFlopFoldNode[] {
  return gunzipSync(readFileSync(join(__dirname, 'HorseOmahaReraisedFlopFold.states.ndjson.gz')))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as ReraisedFlopFoldNode);
}
