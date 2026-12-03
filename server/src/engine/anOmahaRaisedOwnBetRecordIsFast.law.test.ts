/**
 * LAW: THE RAISED-OWN-BET RECORD PRICE IS CHEAP (PLO-OWNER lead-12 worker FACERAISE 2026-12-01,
 * omahaRaisedOwnBetReadsRaiserRecord). It runs only on a heads-up flop/turn fold facing a raise of the Horse's own wager,
 * one street verdict (two with telemetry on and a narrow fold). Measured on the real decisions of its fixture, the
 * engine's own decide, on against off, telemetry off and on (src/testing/relativeCost.ts): on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  loadRaisedOwnBetNodes,
  raisedOwnBetDecide as decideWith,
  raisedOwnBetPacket,
  type RaisedOwnBetNode,
} from './HorseOmahaRaisedOwnBetRecord.test-support.js';
import { HUD_PACKET_VERSION, installDecisionHud } from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

const V = { v: HUD_PACKET_VERSION, pv: HUD_PROFILE_VERSION };
const raisedOwnBetDecide = (
  n: RaisedOwnBetNode,
  opts: Record<string, unknown>,
  _p: unknown,
  telemetry: boolean
) => decideWith(n, opts, installDecisionHud, raisedOwnBetPacket(n, V), telemetry);

const RATIO = 3;
const OPTION = 'omahaRaisedOwnBetReadsRaiserRecord';

describe('LAW: the raised-own-bet record price is cheap where it applies', () => {
  const nodes = loadRaisedOwnBetNodes();
  it('the measured decisions are its spots', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(30);
  });
  for (const telemetry of [false, true])
    it(`its decisions, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of nodes) raisedOwnBetDecide(n, { [OPTION]: true }, undefined, telemetry);
        },
        () => {
          for (const n of nodes) raisedOwnBetDecide(n, {}, undefined, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[raised own bet record telemetry ${telemetry ? 'on' : 'off'}] ${nodes.length} decisions: on ${(cost.subjectMs / nodes.length).toFixed(2)} ms, off ${(cost.referenceMs / nodes.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
