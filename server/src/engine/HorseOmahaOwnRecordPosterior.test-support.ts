/**
 * Test support for omahaFacingBetOwnRecordPosteriorPrices (version 2 of the own record both ways): the committed real
 * turn and river facing-bet states, the engine's own decide, and the bettor's whole record plus his last shown bets
 * seeded in a fresh bet-read store.
 */
import type { HorseDecision } from '../types.js';
import {
  OMAHA_BET_READ_BUCKETS,
  omahaBetReadNewStore,
  omahaBetReadUseStore,
  omahaOwnRecentRecordSeed,
  omahaOwnShownRingSeed,
  type OmahaOwnRecentCell,
  type OmahaOwnShownBet,
} from './HorseOmahaBetRead.js';
import type { PricedState } from './HorseOmahaFacingBetPriced.test-support.js';
import { decideTurnLine } from './HorseOmahaTurnLinePeoplePrior.test-support.js';
import { ownBothStates } from './HorseOmahaOwnRecordBothWays.test-support.js';

export const OWN_POST_BASE = { omahaFacingBetPriorIsPeopleMeasured: true };
export const OWN_POST_ON = { ...OWN_POST_BASE, omahaFacingBetOwnRecordPosteriorPrices: true };
export const OWN_POST_READ = 'omaha_own_record_posterior_read';
export const OWN_POST_FOLDED = 'omaha_own_record_posterior_folded';
export const OWN_POST_CALLED = 'omaha_own_record_posterior_called';

/** Every committed turn and river first-wager state (version 1's set). */
export function ownPostStates(): PricedState[] {
  return ownBothStates();
}

/** A record: `nOld` older shown bets of which a share `oldValue` were value, then his last `nRing` shown bets of which a
 *  share `ringValue` were value (the ring, oldest first), spread evenly over the turn and river and the three sizes. */
export interface PostRecord {
  readonly cells: OmahaOwnRecentCell[];
  readonly ring: OmahaOwnShownBet[];
}
export function postRecord(
  nOld: number,
  oldValue: number,
  nRing: number,
  ringValue: number
): PostRecord {
  const cells: OmahaOwnRecentCell[] = [];
  for (const street of ['turn', 'river'] as const)
    for (const bucket of OMAHA_BET_READ_BUCKETS) {
      const o = nOld / 6;
      const r = nRing / 6;
      cells.push({
        street,
        bucket,
        full: { shown: o + r, value: o * oldValue + r * ringValue },
        recent: { shown: 0, value: 0 },
      });
    }
  const ring: OmahaOwnShownBet[] = [];
  const nValue = Math.round(nRing * ringValue);
  for (let i = 0; i < nRing; i++)
    ring.push({
      street: i % 2 === 0 ? 'turn' : 'river',
      bucket: OMAHA_BET_READ_BUCKETS[Math.floor(i / 2) % 3]!,
      // value bets spread evenly through the ring (a pure function of i)
      value: Math.floor(((i + 1) * nValue) / nRing) > Math.floor((i * nValue) / nRing),
      atMs: 1_000 + i,
    });
  return { cells, ring };
}

/** The engine's own decide with every opponent's record set to `rec` (an empty store otherwise). */
export function decideOwnPost(
  s: PricedState,
  opts: Record<string, boolean>,
  telemetry: boolean,
  rec: PostRecord | null
): HorseDecision {
  const before = omahaBetReadUseStore(omahaBetReadNewStore());
  try {
    if (rec)
      for (const p of s.gs.players ?? [])
        if (p.seat !== s.player.seat && p.user_id) {
          omahaOwnRecentRecordSeed(p.user_id, String(s.gs.gameVariant ?? ''), rec.cells);
          omahaOwnShownRingSeed(p.user_id, String(s.gs.gameVariant ?? ''), rec.ring);
        }
    return decideTurnLine(s.player, s.gs, false, telemetry, opts);
  } finally {
    omahaBetReadUseStore(before);
  }
}
