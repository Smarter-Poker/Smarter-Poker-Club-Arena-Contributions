import { exactChipFigure } from '../utils/cashierAmount';

export function memberClaimRpc(role: string) {
  return role === 'owner' ? 'fn_owner_wallet_claim_back' : 'fn_club_wallet_claim_back';
}

export interface OwnerClaimReceipt {
  collected_amount?: number | string;
  outstanding_amount?: number | string;
  cancelled_amount?: number | string;
  collected_amount_text?: string;
  outstanding_amount_text?: string;
  cancelled_amount_text?: string;
  unrecoverable_amount?: number | string;
  unrecoverable_amount_text?: string;
}

// Preserve hundredths across JSON and PostgREST for amounts above the normal cashier range.
export function ownerClaimAmount(input: string, value: number): number | string {
  if (value <= 1e9) return value;
  const [whole, fraction = ''] = input.trim().replace(/,/g, '').split('.');
  return BigInt(whole).toString() + (fraction ? '.' + fraction.padEnd(2, '0') : '');
}

export function ownerClaimCents(input: string | number | undefined): bigint {
  const str = String(input ?? '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(str))
    throw new Error('Claim Receipt Is Incomplete. Retry This Same Claim To Check Its Status.');
  const [whole, fraction = ''] = str.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

export function ownerClaimReceipt(
  receipt: OwnerClaimReceipt,
  requested: number | string,
  destination: string,
  outstandingSource = 'Future Available Chips'
) {
  const collected = receipt.collected_amount_text ?? receipt.collected_amount;
  const outstanding = receipt.outstanding_amount_text ?? receipt.outstanding_amount;
  const released = receipt.cancelled_amount_text ?? receipt.cancelled_amount ?? 0;
  const closed = receipt.unrecoverable_amount_text ?? receipt.unrecoverable_amount ?? 0;
  if (
    ownerClaimCents(collected) +
      ownerClaimCents(outstanding) +
      ownerClaimCents(released) +
      ownerClaimCents(closed) !==
    ownerClaimCents(requested)
  ) {
    throw new Error(
      'Claim Totals Could Not Be Verified. Retry This Same Claim To Check Its Status.'
    );
  }
  const base = `Collected ${exactChipFigure(collected!)} Into ${destination}.`;
  return {
    collected: Number(collected),
    message:
      ownerClaimCents(closed) > 0n
        ? `${base} ${exactChipFigure(closed)} Is No Longer Recoverable From This Grant.`
        : ownerClaimCents(released) > 0n
          ? `${base} Released ${exactChipFigure(released)}.`
          : ownerClaimCents(outstanding) > 0n
            ? `${base} ${exactChipFigure(outstanding!)} Remains Due From ${outstandingSource}.`
            : base,
  };
}

export const ORIGINAL_PROMO_WALLETS = {
  club_promo_wallet: 'Club Promo Wallet',
  promo_wallet: 'Agent Promo Wallet',
  union_promo_wallet: 'Union Promo Wallet',
} as const;

export const OWNER_CLAIM_SOURCES = [
  'player_wallet',
  'agent_wallet',
  'promo_wallet',
  'member_promo_wallet',
] as const;
export type ClaimSource = (typeof OWNER_CLAIM_SOURCES)[number];
export const CLAIM_SOURCE_LABELS: Record<ClaimSource, string> = {
  player_wallet: 'Player Wallet',
  agent_wallet: 'Agent Wallet',
  promo_wallet: 'Agent Promo Wallet',
  member_promo_wallet: 'Member Promo Wallet',
};

/** An owner can request more than is held. Only quote a shortfall to an exact cent. */
export function ownerClaimQueuePreview(
  requested: string | number,
  available: string | number
): string {
  // A legacy numeric response can be too large to distinguish adjacent hundredths.
  if (
    !/^\d+(?:\.\d{1,2})?$/.test(String(available)) ||
    (typeof available === 'number' && available >= 2 ** 46)
  ) {
    return Number(requested) < Number(available)
      ? ''
      : 'The Receipt Will Show Any Amount Due From Future Available Chips.';
  }
  const due = ownerClaimCents(requested) - ownerClaimCents(available);
  if (due <= 0n) return '';
  const amount = (due / 100n).toString() + '.' + (due % 100n).toString().padStart(2, '0');
  return `At Least ${exactChipFigure(amount)} Will Be Collected From Future Available Chips.`;
}
