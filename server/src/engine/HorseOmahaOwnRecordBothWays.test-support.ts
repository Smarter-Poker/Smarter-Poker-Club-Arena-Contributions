/**
 * Test support for omahaFacingBetOwnRecordPricesBothWays: the committed real turn and river facing-bet states, the
 * engine's own decide, and the bettor's record (older bets and recent bets) seeded in a fresh bet-read store.
 */
import type { HorseDecision } from '../types.js';
import {
  OMAHA_BET_READ_BUCKETS,
  omahaBetReadNewStore,
  omahaBetReadUseStore,
  omahaOwnRecentRecordSeed,
  type OmahaOwnRecentCell,
} from './HorseOmahaBetRead.js';
import { loadPricedStates, type PricedState } from './HorseOmahaFacingBetPriced.test-support.js';
import { decideTurnLine } from './HorseOmahaTurnLinePeoplePrior.test-support.js';

export const OWN_BOTH_BASE = { omahaFacingBetPriorIsPeopleMeasured: true };
export const OWN_BOTH_ON = { ...OWN_BOTH_BASE, omahaFacingBetOwnRecordPricesBothWays: true };
export const OWN_BOTH_READ = 'omaha_own_record_both_ways_read';
export const OWN_BOTH_FOLDED = 'omaha_own_record_both_ways_folded';
export const OWN_BOTH_CALLED = 'omaha_own_record_both_ways_called';

/** Every committed turn and river first-wager state. */
export function ownBothStates(): PricedState[] {
  return loadPricedStates().filter((s) => s.gs.stage === 'turn' || s.gs.stage === 'river');
}

/**
 * His record as cells: `nOld` older shown bets of which `oldValue` (a share) were value, and `nRecent` recent ones of
 * which `recentValue` were value, spread evenly over the turn and river and the three sizes.
 */
export function recordCells(
  nOld: number,
  oldValue: number,
  nRecent: number,
  recentValue: number
): OmahaOwnRecentCell[] {
  const out: OmahaOwnRecentCell[] = [];
  for (const street of ['turn', 'river'] as const)
    for (const bucket of OMAHA_BET_READ_BUCKETS) {
      const o = nOld / 6;
      const r = nRecent / 6;
      out.push({
        street,
        bucket,
        full: { shown: o + r, value: o * oldValue + r * recentValue },
        recent: { shown: r, value: r * recentValue },
      });
    }
  return out;
}

/** The engine's own decide with every opponent's record set to `cells` (an empty store otherwise). */
export function decideOwnBoth(
  s: PricedState,
  opts: Record<string, boolean>,
  telemetry: boolean,
  cells: readonly OmahaOwnRecentCell[] | null
): HorseDecision {
  const before = omahaBetReadUseStore(omahaBetReadNewStore());
  try {
    if (cells)
      for (const p of s.gs.players ?? [])
        if (p.seat !== s.player.seat && p.user_id)
          omahaOwnRecentRecordSeed(p.user_id, String(s.gs.gameVariant ?? ''), cells);
    return decideTurnLine(s.player, s.gs, false, telemetry, opts);
  } finally {
    omahaBetReadUseStore(before);
  }
}
