/**
 * LAW - A CANCELLED OR REJECTED CLUB AD IS REFUNDED
 *
 * 2026-12-07. fn_club_ad_cancel and fn_ad_campaign_review refund diamonds under
 * a browser session, and fn_guard_profile_privileged_columns named neither. The
 * retired referral doors must stay unnamed: referrals are paid elsewhere.
 */
import { describe, expect, it } from 'vitest';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

const MIG = migrationText('20261207192637_a_cancelled_or_rejected_club_ad_is_refunded.sql');
const code = (s: string) => s.replace(/--[^\n]*/g, ' ');

describe('LAW: a cancelled or rejected club ad is refunded', () => {
  it('the guard names both refund doors, with the route pinned', () => {
    expect(MIG).toContain("OR v_stack ~ 'function (public[.])?fn_club_ad_cancel[(]'");
    expect(MIG).toContain("OR v_stack ~ 'function (public[.])?fn_ad_campaign_review[(]'$new$;");
    for (const pin of [
      '72e2618ba48dfce102735eeb3df659fa',
      'f293a12171b25be3e5fe9fc6bfa1e07a',
      '0e1a37eff7ff4da786cd187ba6b5c77b',
      'bafb1db7899ce1bf1be40826321238c9',
      '21c3363d685fc70145533747c0efc008',
      '090792c2badce829e97bd265fa47d0b1',
    ])
      expect(code(MIG)).toContain(pin);
    expect(code(MIG)).not.toMatch(/GRANT\s|UPDATE\s+public\.profiles|INSERT\s+INTO/i);
  });

  it('no migration admits the retired referral doors', () => {
    const admits = migrationNames()
      .filter((n) => n >= '20261205')
      .filter((n) =>
        /v_stack ~ 'function \(public\[\.\]\)\?(redeem_referral_code|fn_claim_referral_milestone)/.test(
          code(migrationText(n))
        )
      );
    expect(admits).toEqual([]);
  });
});
