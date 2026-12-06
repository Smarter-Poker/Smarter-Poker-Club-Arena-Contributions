/**
 * The Anti-Cheat Flags tab printed each flag's `reason` as raw JSON, cut off
 * mid-key. describeFlagReason turns every shape the detectors write into a
 * sentence a reviewer can act on, and hands back the other accounts so the
 * row can link to them (2026-10-22).
 */
import { describe, expect, it } from 'vitest';

import {
  describeAntiCheatEventDetails,
  describeFlagReason,
  describePublicCountCode,
  formatIntegrityTypeLabel,
} from '../../src/utils/antiCheatFlagReason';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe('describeFlagReason', () => {
  it('reads a v3 same-device, same-hands flag', () => {
    const v = describeFlagReason(
      JSON.stringify({
        detector: 'multi_account_v3',
        evidence: ['same_device', 'same_hands'],
        other_user_ids: [A],
        shared_hands: 14,
        hand_numbers: [1001, 1002],
      })
    );
    expect(v.summary).toBe('Same Device · 14 Hands Played Together');
    expect(v.otherIds).toEqual([A]);
    expect(v.handNumbers).toEqual([1001, 1002]);
  });

  it('reads a v3 two-address flag', () => {
    const v = describeFlagReason(
      JSON.stringify({
        detector: 'multi_account_v3',
        evidence: ['shared_household_ips'],
        other_user_ids: [B],
        shared_ips: 3,
      })
    );
    expect(v.summary).toBe('3 Shared Home Addresses');
    expect(v.otherIds).toEqual([B]);
  });

  it('reads a v2 same-table flag', () => {
    const v = describeFlagReason(
      JSON.stringify({
        detector: 'multi_account_v2',
        evidence: 'same_table_same_ip',
        other_user_ids: [A],
      })
    );
    expect(v.summary).toBe('Same Table From The Same Address');
  });

  it('labels the retired v1 check as retired', () => {
    const v = describeFlagReason(
      JSON.stringify({
        detector: 'multi_account_ip_match_v1',
        account_count: 3,
        other_user_ids: [A, B],
      })
    );
    expect(v.summary).toBe('Same IP Address As 2 Other Accounts (Retired Check)');
    expect(v.otherIds).toEqual([A, B]);
  });

  it('never prints raw JSON and passes plain sentences through', () => {
    expect(describeFlagReason('Owner beta testing').summary).toBe('Owner beta testing');
    expect(describeFlagReason(null).summary).toBe('No Reason Recorded');
    expect(describeFlagReason('{"detector":"chip_dump_v1"}').summary).not.toContain('{');
  });

  it('formats publicCounts.* reason codes and play_pattern / play_pattern_review into Title Case without naming account types', () => {
    expect(formatIntegrityTypeLabel('play_pattern')).toBe('Position Uniformity Review');
    expect(formatIntegrityTypeLabel('play_pattern_review')).toBe('Position Uniformity Review');
    expect(formatIntegrityTypeLabel('collusion_suspicion')).toBe('Collusion Review');

    const expectedCodes: Array<[string, string]> = [
      ['publicCounts.nlh.softPlay.threeBet.a', 'Soft Play On 3-Bet Rate (NLH)'],
      ['publicCounts.plo4.softPlay.cbet.b', 'Soft Play On Continuation-Bet Rate (PLO4)'],
      ['publicCounts.plo5.foldAnomaly.foldTo3Bet.a', 'Unusual Fold Rate To Partner 3-Bets (PLO5)'],
      [
        'publicCounts.nlh.foldAnomaly.foldToCbet.b',
        'Unusual Fold Rate To Partner Continuation Bets (NLH)',
      ],
      ['publicCounts.plo4.showdownFlow', 'One-Directional Showdown Win Share (PLO4)'],
      ['publicCounts.nlh.mutualSoftPlay', 'Mutual Soft Play Pattern (NLH)'],
      ['publicCounts.nlh.uniformity.vpipByPosition', 'Position Uniformity Review (VPIP) (NLH)'],
    ];
    for (const [code, label] of expectedCodes) {
      expect(describePublicCountCode(code)).toBe(label);
      expect(label).not.toMatch(/horse|bot|ai|house|sim/i);
    }
    expect(describePublicCountCode('publicCounts.nlh.notJudged')).toBeNull();

    const flagView = describeFlagReason(
      JSON.stringify({
        player_id: A,
        user_ids: [A, B],
        hands_analyzed: 120,
        reasons: [
          { code: 'publicCounts.plo5.softPlay.threeBet.a', detail: 'd', weight: 0.8 },
          { code: 'publicCounts.plo5.mutualSoftPlay', detail: 'd', weight: 0 },
          { code: 'publicCounts.notJudged.plo5', detail: 'thin', weight: 0 },
        ],
      })
    );
    expect(flagView.summary).toBe(
      'Soft Play On 3-Bet Rate (PLO5) · Mutual Soft Play Pattern (PLO5) · 120 Hands Reviewed'
    );
    expect(flagView.otherIds).toEqual([B]);

    const evView = describeAntiCheatEventDetails(
      'play_pattern_review',
      {
        flag_type: 'play_pattern',
        user_ids: [A],
        hands_analyzed: 2000,
        reasons: [{ code: 'publicCounts.nlh.uniformity.pfrByPosition', detail: 'd', weight: 0.9 }],
      },
      A
    );
    expect(evView.summary).toBe('Position Uniformity Review (PFR) (NLH) · 2,000 Hands Reviewed');
    expect(evView.otherIds).toEqual([]);
  });
});
