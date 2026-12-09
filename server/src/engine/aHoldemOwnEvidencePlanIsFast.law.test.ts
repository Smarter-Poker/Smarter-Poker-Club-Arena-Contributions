/**
 * LAW: holdemFacingBetIsPlannedOnOwnEvidence IS CHEAP ON ITS WORST NODES (PLO lead-16 holdem-honest-v2, 2026-12-08).
 *
 * WHY. Its predecessor holdemFacingBetIsTwoSidedAndRecencyPriced read p99 3.15 (bar 3) on the per-node cost of the
 * 2026-12-08 grade (burls-grade, PR #12972): its exact turn equities ran on every heads-up turn facing bet it entered.
 * This option prices with a turn plan (more work per priced node than a showdown equity) and is held to the tail bars
 * of aStagedOmahaOptionHasNoSlowTail.law.test.ts on the nodes where that work actually runs: every heads-up NLH cash
 * turn or river node facing a wager in the repository's real hold'em tail node set (HorseHoldemTailCost.states.ndjson.gz,
 * the staged tail law's own nodes), each opponent given a lifetime HUD of his own (an honest and a loose profile,
 * alternately) so the option passes its evidence gate, decided with memory on; the nodes where it then PRICES (the
 * plan or the river price ran) are timed. Measured per node in the live order (off then on,
 * paired, five rounds, thread CPU less the major collection, bytes allocated; src/testing/tailCost.ts). Bars
 * (quotients, never milliseconds): tail <= 2, max <= 3, alloc <= 1.5, allocTail <= 2.
 *
 * Measured on the Mac 2026-12-08 (34 priced nodes of the 65 heads-up facing-wager nodes): tail 1.33-1.49, max
 * 1.32-1.45, alloc 1.14-1.19, allocTail 0.94-1.16 (max ms on 0.88, off 0.50). On the lean synthetic deep spots of the support file (off 0.17 ms a
 * decision) the same bars read tail 2.1-2.4: the plan's table costs about 0.2 ms wherever it runs.
 *
 * Where the cost is fixed at the source: no equity is computed for an unread bettor or where his evidence points away
 * from the only change the decision allows (the direction rule); the turn plan is computed by rank/suit classes, its
 * classes scored and sorted once per (river rank, flush suit) and not per river card.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { SeatPlayer } from '../types.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { measureTailCost, tailCostGaps, type TailBars } from '../testing/tailCost.js';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { holdemBetReadReset } from './HorseHoldemBetRead.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';
import {
  HONEST,
  LOOSE,
  ownEvidenceHudPacket,
} from './HorseHoldemFacingBetOwnEvidence.test-support.js';

const BARS: TailBars = { tail: 2, max: 3, alloc: 1.5, allocTail: 2 };
/** the whole priced fixture, on over off (src/testing/relativeCost.ts, the quotient every cost law reads): measured
 *  1.70 on the Mac 2026-12-08 (on 0.62 ms, off 0.36 ms a decision) */
const RATIO = 3;

interface TailNode {
  tag: string;
  gs: HorseGameStateV2;
  player: SeatPlayer;
}
const NODES: TailNode[] = gunzipSync(
  readFileSync(join(__dirname, 'HorseHoldemTailCost.states.ndjson.gz'))
)
  .toString('utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l) as TailNode);
const opponentOf = (n: TailNode) =>
  n.gs.players.filter((p) => p.seat !== n.player.seat && !p.is_folded);
/** heads-up cash turn and river nodes facing a wager */
const FACING = NODES.filter((n) => {
  if (!n.tag.startsWith('cash_') || (n.gs.stage !== 'turn' && n.gs.stage !== 'river')) return false;
  const live = opponentOf(n);
  if (live.length !== 1) return false;
  const owed =
    Math.max(Number(n.gs.currentBet ?? 0), Number(live[0]!.bet ?? 0)) - Number(n.player.bet ?? 0);
  return owed > 0;
});
/** every such opponent a HUD of his own: the honest and the loose profile, alternately */
function installEvidence(): void {
  const pk = ownEvidenceHudPacket(HUD_PACKET_VERSION, HUD_PROFILE_VERSION);
  const opp: Record<string, unknown> = {};
  FACING.forEach((n, i) => {
    opp[opponentOf(n)[0]!.user_id] = i % 2 === 0 ? pk.opp[HONEST] : pk.opp[LOOSE];
  });
  installDecisionHud({ ...pk, opp } as never);
}
const decide = (n: TailNode, on: boolean, telemetry: boolean) => {
  const player = structuredClone(n.player);
  const gs = structuredClone(n.gs);
  HorseMind.reset();
  seedFastRandom(1);
  return withDecisionFireScope(() =>
    HorseLogic.decide(
      player,
      gs,
      'grinder' as never,
      {} as never,
      {
        mind: true,
        telemetry,
        holdemRiverFacingBetPriorIsPeopleMeasured: true,
        ...(on ? { holdemFacingBetIsPlannedOnOwnEvidence: true } : {}),
      } as never
    )
  );
};
const PRICED = [
  'holdem_own_evidence_call',
  'holdem_own_evidence_fold',
  'holdem_own_evidence_stands',
  'holdem_own_evidence_unpriced',
];

afterEach(() => {
  drainFires();
  holdemBetReadReset();
  clearDecisionHud();
  HorseMind.reset();
});

describe('LAW: holdemFacingBetIsPlannedOnOwnEvidence is cheap where it prices', () => {
  enableBrainTelemetry();
  const priced = (): TailNode[] => {
    installEvidence();
    return FACING.filter((n) => {
      const r = decide(n, true, true);
      return PRICED.some((p) => r.fired.has(p));
    });
  };

  it('the measured nodes are real nodes where it prices, turn plans among them', () => {
    const p = priced();
    expect(FACING.length).toBeGreaterThanOrEqual(60);
    expect(p.length).toBeGreaterThanOrEqual(20);
    expect(p.filter((n) => n.gs.stage === 'turn').length).toBeGreaterThanOrEqual(10);
  });

  for (const telemetry of [false, true])
    it(`tail, max and allocation within the bars (telemetry ${telemetry ? 'on' : 'off'})`, () => {
      const p = priced();
      const m = measureTailCost(
        p,
        (n) => decide(n, false, telemetry),
        (n) => decide(n, true, telemetry)
      );
      const r = tailCostGaps(m, BARS);
      const top = (v: number[]) => Math.max(...v).toFixed(2);
      console.info(
        `[holdemFacingBetIsPlannedOnOwnEvidence telemetry ${telemetry ? 'on' : 'off'}] ${p.length} priced nodes of ${FACING.length}: tail ${r.tail.toFixed(2)} max ${r.max.toFixed(2)} alloc ${r.alloc.toFixed(2)} allocTail ${r.allocTail.toFixed(2)} (max ms on ${top(m.on.map((x) => x.ms))} off ${top(m.off.map((x) => x.ms))})`
      );
      expect(r.gaps).toEqual([]);
    }, 300_000);

  it('the priced fixture as a whole costs at most RATIO times off (relativeCost.ts)', () => {
    const p = priced();
    const cost = measureRelativeCost(
      () => {
        for (const n of p) decide(n, true, false);
      },
      () => {
        for (const n of p) decide(n, false, false);
      },
      { warmupRounds: 1, rounds: 3 }
    );
    console.info(
      `[holdemFacingBetIsPlannedOnOwnEvidence] ${p.length} priced nodes: on ${(cost.subjectMs / p.length).toFixed(2)} ms, off ${(cost.referenceMs / p.length).toFixed(2)} ms, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
    );
    expect(cost.ratio).toBeLessThan(RATIO);
  }, 300_000);
});
