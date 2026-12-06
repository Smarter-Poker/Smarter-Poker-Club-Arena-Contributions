import { describe, expect, it } from 'vitest';
import {
  memberClaimRpc,
  ownerClaimAmount,
  ownerClaimReceipt,
} from '../../src/services/ownerWalletClaim';

describe('Owner wallet claim receipts', () => {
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
  it('reserves deferred claims for the owner managing another holder', () => {
    for (const role of ['agent', 'admin', 'co_owner', 'super_agent', 'player'])
      expect(memberClaimRpc(role, false)).toBe('fn_club_wallet_claim_back');
    expect(memberClaimRpc('owner', true)).toBe('fn_club_wallet_claim_back');
    expect(memberClaimRpc('owner', false)).toBe('fn_owner_wallet_claim_back');
  });
});
