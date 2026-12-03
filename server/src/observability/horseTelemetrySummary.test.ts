import { describe, expect, it } from 'vitest';
import {
  summarizeHorseActionClamped,
  summarizeHorseUpgradeAuthorities,
} from './horseTelemetrySummary.js';
import { computeHorseUpgradeActivationManifest } from '../engine/HorseUpgradeActivationManifest.js';

describe('horseTelemetrySummary', () => {
  it('separates expected strategy discipline clamps from commit-stage wager normalizations', () => {
    const summary = summarizeHorseActionClamped({
      total: 164,
      series: [
        { reason: 'above_max_raise', value: 0 },
        { reason: 'holdem_premium_preflop_raise', value: 64 },
        { reason: 'holdem_premium_postflop_bet', value: 31 },
        { reason: 'holdem_dominated_3bet_fold', value: 22 },
        { reason: 'plo_paired_board_fold', value: 19 },
        { reason: 'v58_plo6_river_fold', value: 11 },
        { reason: 'holdem_no_four_bet_bluff', value: 4 },
        { reason: 'v81_omaha_big_bet_call_fold', value: 4 },
        { reason: 'holdem_four_bettor_continues', value: 2 },
        { reason: 'v59_plo6_river_unpaired_fold', value: 2 },
        { reason: 'v58_plo6_river_raise_to_call', value: 1 },
        { reason: 'commit_wager_rules', value: 4 },
      ],
    });
    expect(summary).toEqual({
      total: 164,
      strategyDiscipline: 160,
      commitWagerNormalization: 4,
      aboveMaxRaise: 0,
      other: 0,
    });
  });

  it('classifies intentionally unselected dark-feature gates separately from unexpected refusals', () => {
    const manifest = computeHorseUpgradeActivationManifest();
    const summary = summarizeHorseUpgradeAuthorities(manifest);
    expect(summary.unexpectedRefusalCount).toBe(0);
    expect(summary.unexpectedRefusals).toEqual([]);
    expect(summary.intentionallyUnselected).toContain('features');
    expect(summary.intentionallyUnselected).toContain('tournamentFlags');
    expect(summary.intentionallyOffCount).toBeGreaterThanOrEqual(0);
    expect(summary.admittedCount).toBeGreaterThan(0);

    // Refused with reason=null/missing MUST be flagged as an unexpected refusal
    // (never silently classified as intentionally off). Only explicit intentional-off
    // reasons count as intentionallyOffCount, and reason='unselected' counts as
    // intentionallyUnselectedCount.
    const withBroken = summarizeHorseUpgradeAuthorities({
      authorities: {
        features: { status: 'refused', reason: 'unselected' },
        phase14: {
          'plo4-mtt': { status: 'refused', mode: 'off', reason: 'unselected' },
          'plo5-mtt': { status: 'refused', mode: 'off', reason: 'intentionally_off' },
          'plo6-mtt': { status: 'refused', mode: 'off', reason: null },
          'nlh-cash': { status: 'refused', mode: 'off' },
        },
        phase10: { status: 'refused', reason: 'hash_mismatch' },
        phase8: { status: 'admitted', reason: null },
      },
    });
    expect(withBroken).toEqual({
      admittedCount: 1,
      intentionallyUnselectedCount: 2,
      intentionallyOffCount: 1,
      unexpectedRefusalCount: 3,
      intentionallyUnselected: ['features', 'phase14.plo4-mtt'],
      unexpectedRefusals: [
        { authority: 'phase14.plo6-mtt', reason: null },
        { authority: 'phase14.nlh-cash', reason: null },
        { authority: 'phase10', reason: 'hash_mismatch' },
      ],
    });
  });
});
