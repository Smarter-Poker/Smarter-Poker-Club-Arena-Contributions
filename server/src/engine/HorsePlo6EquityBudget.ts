/**
 * plo6EquityBudgetIsMeasured (default OFF) — PLO lead-16 worker plo6-bluff, 2026-12-08.
 * Owner order 2026-12-08 2:44 PM CST: PLO6 Horse play is audited and improved fully (this supersedes the 2026-11-19
 * "PLO6 never" notes for PLO6 work done under that order).
 *
 * SYMPTOM. PLO6 has the smallest Monte Carlo budget of any game (variantInfo: 120 samples; PLO5 170, PLO4 220, NLH
 * 450). Measured on 1,526 real PLO6 person-present Horse facing-bet nodes (30 days, the Horse's own cards): the
 * estimate's SD is 0.040 at 120 samples (0.057 at the governor's 60-sample floor), and 51 nodes sit within 2 SD of
 * the price, so the same node calls in one stream and folds in another. Re-seeding the estimates alone changed 217 of
 * 1,000 PLO6 mirror pairs (lane audit), more than any live PLO6 rule.
 *
 * WHY. The budget was set per variant by hand to stay inside a per-decision millisecond budget ("budgeted for <15ms
 * total"); six-card scoring is the most expensive path, so PLO6 got the smallest sample. That budget was never
 * measured against PLO6's decision margins, and the measured cost of a PLO6 postflop decision today is a few
 * milliseconds (median 1.7 ms, p99 6.1 ms), far under the budget it was cut for.
 *
 * FIX. In PLO6 high cash postflop decisions (one board, no bomb pot, not hi-lo, not fixed limit, not a tournament)
 * the decision runs at equity depth PLO6_EQUITY_BUDGET_DEPTH through the existing equity-depth bracket of the second
 * look (HorseEval.setEquityDepth): every estimate draws 2.5x the variant's samples (300), and the load governor still
 * applies after the multiplier. The depth is the largest whose measured decision cost stays under the 3x relative
 * cost law (depth 2: median 1.20 / p99 1.87; depth 3: 1.45 / 3.08). Determinism (the same node gets the same sample)
 * stays with horseEstimatesAreSeededPerNode, which already covers PLO6; this option is the budget only. Pure.
 */
import type { HorseGameStateV2 } from './HorseLogic.js';
import { omahaIsTournamentMode } from './HorseOmahaTournamentScope.js';

/** The PLO6 postflop equity depth (a multiple of the variant's own sample budget). */
export const PLO6_EQUITY_BUDGET_DEPTH = 2.5;

/** The depth the decision runs at: PLO6_EQUITY_BUDGET_DEPTH in scope with the option on, 1 otherwise. */
export function plo6EquityBudgetDepth(enabled: boolean, gs: HorseGameStateV2): number {
  if (enabled !== true) return 1;
  try {
    if (String(gs.gameVariant ?? '').toLowerCase() !== 'plo6') return 1;
    const stage = String(gs.stage ?? '');
    if (stage !== 'flop' && stage !== 'turn' && stage !== 'river') return 1;
    if (omahaIsTournamentMode(gs)) return 1;
    if (
      gs.variantRules?.splitLow8OrBetter ||
      (gs.boardCount ?? 1) !== 1 ||
      (gs.communityCards2?.length ?? 0) > 0 ||
      (gs.communityCards3?.length ?? 0) > 0 ||
      gs.bombPot === true ||
      gs.bettingStructure === 'fixed_limit'
    )
      return 1;
    return PLO6_EQUITY_BUDGET_DEPTH;
  } catch {
    return 1;
  }
}
