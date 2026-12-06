import { describe, expect, it } from 'vitest';
import {
  memberClaimRpc,
  ownerClaimAmount,
  ownerClaimReceipt,
  ownerClaimQueuePreview,
} from '../../src/services/ownerWalletClaim';

describe('Owner wallet claim receipts', () => {
  it('quotes an exact nonnegative shortfall, including large original spellings', () => {
    expect(ownerClaimQueuePreview(0.3, 0.1)).toBe(
      'At Least 0.20 Will Be Collected From Future Available Chips.'
    );
    expect(ownerClaimQueuePreview('9007199254740993.27', 25.01)).toBe(
      'At Least 9,007,199,254,740,968.26 Will Be Collected From Future Available Chips.'
    );
    expect(ownerClaimQueuePreview('9007199254740993.27', '9007199254740993.26')).toBe(
      'At Least 0.01 Will Be Collected From Future Available Chips.'
    );
    expect(ownerClaimQueuePreview(0.06, 0.07)).toBe('');
    expect(ownerClaimQueuePreview('1.00', 1)).toBe('');
    expect(ownerClaimQueuePreview('9007199254740993.27', Number('9007199254740993.26'))).toBe(
      'The Receipt Will Show Any Amount Due From Future Available Chips.'
    );
  });
  it('compares every cent above the safe Javascript integer range', () => {
    const requested = ownerClaimAmount('900,719,925,474,099.91', 900719925474099.9);
    expect(requested).toBe('900719925474099.91');
    expect(
      ownerClaimReceipt(
        { collected_amount_text: '0.01', outstanding_amount_text: '900719925474099.90' },
        requested,
        'Club Bank'
      ).message
    ).toContain('900,719,925,474,099.90 Remains Due');
    expect(() =>
      ownerClaimReceipt(
        { collected_amount_text: '0.01', outstanding_amount_text: '900719925474099.91' },
        requested,
        'Club Bank'
      )
    ).toThrow();
  });
  it('reports a released balance and refuses to invent an incomplete receipt', () => {
    expect(
      ownerClaimReceipt(
        { collected_amount: 25, outstanding_amount: 0, cancelled_amount: 75 },
        100,
        'Club Bank'
      ).message
    ).toBe('Collected 25 Into Club Bank. Released 75.');
    expect(() => ownerClaimReceipt({ outstanding_amount: 0 }, 100, 'Club Bank')).toThrow();
  });
  it('reserves deferred member claims for the owner', () => {
    for (const role of ['agent', 'admin', 'co_owner', 'super_agent', 'player'])
      expect(memberClaimRpc(role)).toBe('fn_club_wallet_claim_back');
    expect(memberClaimRpc('owner')).toBe('fn_owner_wallet_claim_back');
  });
});
