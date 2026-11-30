/**
 * Test support for omahaRiverCheckedTurnBetReadsHisLineFrequency (PLO-OWNER lead-11 lane LINEREC 2026-11-29): the
 * committed real river facing-bet states the people-measured price reads, the engine's own decide, and a lifetime
 * street record that serves the bettor a stated checked-line record (the same seam OPPONENT-HUD serves live).
 */
import type { HorseDecision } from '../types.js';
import { HorseMind } from './HorseMind.js';
import { loadPricedStates, type PricedState } from './HorseOmahaFacingBetPriced.test-support.js';
import { omahaPeoplePriorFlopPotOf } from './HorseOmahaPeoplePriorHidden.js';
import { decideTurnLine } from './HorseOmahaTurnLinePeoplePrior.test-support.js';

export const RIVER_LINE_BASE = { omahaFacingBetPriorIsPeopleMeasured: true };
export const RIVER_LINE_ON = {
  ...RIVER_LINE_BASE,
  omahaRiverCheckedTurnBetReadsHisLineFrequency: true,
};
export const RIVER_LINE_RECEIPT = 'omaha_river_line_frequency_read';
export const RIVER_LINE_CALLED = 'omaha_river_line_frequency_called';

export interface RiverLineState extends PricedState {
  pot: string;
  turnChecked: boolean;
}

/** Every committed river state with its pot type and whether its turn checked through. */
export function riverLineStates(): RiverLineState[] {
  return loadPricedStates()
    .filter((s) => s.gs.stage === 'river')
    .map((s) => {
      const h = (s.gs.actionHistory ?? []) as Array<{
        stage?: unknown;
        action?: string;
        amount?: number;
      }>;
      const turnChecked = !h.some(
        (a) =>
          String(a?.stage) === 'turn' &&
          (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') &&
          Number(a.amount) > 0
      );
      return { ...s, pot: omahaPeoplePriorFlopPotOf(s.gs.actionHistory as never), turnChecked };
    });
}

/** The engine's own decide with every opponent's river checked-line record set to `record` (null: no record) and,
 *  optionally, his pooled heads-up river record set to `pooled`. */
export function decideRiverLine(
  s: PricedState,
  opts: Record<string, boolean>,
  telemetry: boolean,
  record: { bets: number; opps: number } | null,
  pooled: { bets: number; opps: number } | null = null
): HorseDecision {
  HorseMind.setOmahaLifetimeStreetRecordProvider({
    unopenedWagerRecord: (_u, _g, street, players) =>
      pooled && street === 'river' && players === 'hu' ? { ...pooled } : null,
    checkedLineWagerRecord: (_u, _g, street) =>
      record && street === 'river' ? { ...record } : null,
  });
  try {
    return decideTurnLine(s.player, s.gs, false, telemetry, opts);
  } finally {
    HorseMind.setOmahaLifetimeStreetRecordProvider(null);
  }
}
