/**
 * Test support for omahaRaisedOwnBetReadsRaiserRecord (PLO-OWNER lead-12 worker FACERAISE 2026-12-01): real recorded
 * PLO4/PLO5 cash flop and turn decisions where a Horse faces a PERSON's raise of its own first wager heads-up (tables and
 * Lightning; 2026-11-01 .. 2026-12-01), public state and the deciding Horse's OWN cards only (every other seat's cards
 * stripped, user ids replaced by seat names), the live decision options of Dec 1 12:00Z, the recorded action, and the
 * raiser's as-of PUBLIC raise counts facing a first wager (the decision HUD statistics f|t.rBet.<band>, [faced,
 * raised]) that production attaches to the request. Built by the lane's generator (plo-lead7-01TLQer8/l12-faceraise/
 * src/gr.mts): the nodes where the option changes the decision (fast or second look) and decisions it leaves alone.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import type { SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { flopCapDecide } from './HorseOmahaFlopPressureCap.test-support.js';

export interface RaisedOwnBetNode {
  k: string;
  /** <flop|turn>.raised.<table|lightning>.<plo4|plo5> */
  tag: string;
  recorded: string;
  gs: HorseGameStateV2;
  player: SeatPlayer;
  opts: Record<string, unknown>;
  raiserSeat: number;
  /** the raiser's as-of public counts: stat -> [faced, raised] */
  hud: Record<string, [number, number]>;
}

export function loadRaisedOwnBetNodes(): RaisedOwnBetNode[] {
  return gunzipSync(readFileSync(join(__dirname, 'HorseOmahaRaisedOwnBetRecord.states.ndjson.gz')))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as RaisedOwnBetNode);
}

/** The decision HUD packet production attaches, holding the raiser's counts (keyed by the state's own user id);
 *  `versions` are the packet and profile versions (the tests pass the HUD's own constants: this file does not import the
 *  HUD, which only its decision readers may). */
export function raisedOwnBetPacket(
  n: RaisedOwnBetNode,
  versions: { v: number; pv: number },
  hud: Record<string, [number, number]> = n.hud,
  id?: string
) {
  const raiser = n.gs.players.find((p) => p.seat === n.raiserSeat);
  const family = (n.player.cards ?? []).length === 5 ? 'plo5' : 'plo4';
  return {
    v: versions.v,
    family,
    pv: versions.pv,
    pri: {},
    opp: { [id ?? raiser?.user_id ?? 'none']: { hands: 1, eff: hud, rc: {} } },
  };
}

/** The engine's own decide on the node with a packet installed by the given installer (as the worker installs it). */
export function raisedOwnBetDecide(
  n: RaisedOwnBetNode,
  opts: Record<string, unknown>,
  install: (packet: unknown) => void,
  packet: unknown,
  telemetry = true,
  state: { gs: HorseGameStateV2; player: SeatPlayer } = n
) {
  install(packet);
  try {
    return flopCapDecide(state.player, state.gs, { ...n.opts, ...opts }, 1, telemetry);
  } finally {
    install(null);
  }
}
