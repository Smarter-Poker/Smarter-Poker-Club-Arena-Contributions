import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import {
  ORIGINAL_PROMO_WALLETS,
  CLAIM_SOURCE_LABELS,
  type ClaimSource,
} from '../../services/ownerWalletClaim';
import { exactChipFigure } from '../../utils/cashierAmount';
import { CLAIM_DESTINATION_LABELS, type ClaimDestination } from './claimReturnWallets';

const sourceLabels = {
  ...CLAIM_SOURCE_LABELS,
  club_bank: 'Club Bank',
  club_promo_wallet: 'Club Promo Wallet',
};
const destinationLabels = {
  ...CLAIM_DESTINATION_LABELS,
  union_bank: 'Union Bank',
  union_promo_wallet: 'Union Promo Wallet',
};
const statusLabels: Record<string, string> = {
  queued: 'Queued',
  partially_collected: 'Partially Collected',
  collected: 'Collected',
  cancelled: 'Released',
  pending_review: 'Pending Review',
  unrecoverable: 'Grant Closed',
};
interface Claim {
  op_id: string;
  holder_id: string;
  holder_name?: string;
  grant_id?: string;
  source_wallet?: string;
  funding_name?: string;
  unrecoverable_amount_text?: string;
  source: ClaimSource | 'club_bank' | 'club_promo_wallet';
  destination: ClaimDestination | 'union_bank' | 'union_promo_wallet';
  requested_amount: string | number;
  collected_amount: string | number;
  outstanding_amount: string | number;
  cancelled_amount?: string | number;
  requested_amount_text?: string;
  collected_amount_text?: string;
  outstanding_amount_text?: string;
  cancelled_amount_text?: string;
  opened_at: string;
  status: string;
}

export default function OwnerWalletClaims({
  clubId = null,
  unionId,
  memberName,
  actionClassName,
}: {
  clubId?: string | null;
  unionId?: string;
  memberName: (id: string) => string | undefined;
  actionClassName: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [rows, setRows] = useState<Claim[] | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [cancelling, setCancelling] = useState('');
  const inFlight = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!expanded || (!clubId && !unionId)) return;
    let live = true;
    setRows(null);
    setError('');
    void (async () => {
      try {
        const { data, error: problem } = await supabase.rpc('fn_owner_wallet_claims', {
          p_club_id: clubId,
          ...(unionId ? { p_union_id: unionId } : {}),
        });
        if (problem || !Array.isArray(data)) throw new Error('Could Not Read Wallet Claims');
        if (live) setRows(data);
      } catch {
        if (live) setError('Could Not Read Wallet Claims. Refresh To Try Again.');
      }
    })();
    return () => {
      live = false;
    };
  }, [expanded, clubId, unionId, revision]);
  async function release(claim: Claim) {
    if (inFlight.current) return;
    inFlight.current = true;
    setCancelling(claim.op_id);
    setError('');
    try {
      const { data, error: problem } = await supabase.rpc('fn_cancel_owner_wallet_claim', {
        p_op_id: claim.op_id,
      });
      if (problem || !data?.success) throw new Error('The Release Could Not Be Verified');
      if (mounted.current) setRevision((value) => value + 1);
    } catch {
      if (mounted.current)
        setError('The Release Could Not Be Verified. Refresh To Check The Claim.');
    } finally {
      inFlight.current = false;
      if (mounted.current) setCancelling('');
    }
  }
  return (
    <section aria-label="Owner Wallet Claims">
      <button
        type="button"
        className={actionClassName}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        Pending And Recent Claims
      </button>
      {expanded && (
        <>
          <button
            type="button"
            className={actionClassName}
            disabled={Boolean(cancelling)}
            onClick={() => setRevision((value) => value + 1)}
          >
            Refresh Claims
          </button>
          {error && <p role="alert">{error}</p>}
          {!error && rows === null && <p role="status">Reading Claims...</p>}
          {rows?.length === 0 && <p>No Claims Recorded.</p>}
          {rows?.map((claim) => (
            <section key={claim.op_id}>
              <strong>{claim.holder_name || memberName(claim.holder_id) || 'Club Member'}</strong>
              <div>
                {claim.grant_id && 'Restricted Promo In '}
                {sourceLabels[claim.source_wallet as ClaimSource] ??
                  sourceLabels[claim.source] ??
                  claim.source}{' '}
                To{' '}
                {claim.grant_id && claim.destination in ORIGINAL_PROMO_WALLETS
                  ? ORIGINAL_PROMO_WALLETS[claim.destination as keyof typeof ORIGINAL_PROMO_WALLETS]
                  : (destinationLabels[claim.destination] ?? claim.destination)}
                {claim.funding_name ? ` · ${claim.funding_name}` : ''}
              </div>
              {claim.grant_id && <div>Grant {claim.grant_id}</div>}
              <div>
                {new Date(claim.opened_at).toLocaleString()} ·{' '}
                {statusLabels[claim.status] ?? claim.status}
              </div>
              <div>
                Requested {exactChipFigure(claim.requested_amount_text ?? claim.requested_amount)} ·
                Collected {exactChipFigure(claim.collected_amount_text ?? claim.collected_amount)} ·
                Outstanding{' '}
                {exactChipFigure(claim.outstanding_amount_text ?? claim.outstanding_amount)}
              </div>
              {Number(claim.cancelled_amount) > 0 && (
                <div>
                  Released {exactChipFigure(claim.cancelled_amount_text ?? claim.cancelled_amount!)}
                </div>
              )}
              {Number(claim.unrecoverable_amount_text) > 0 && (
                <div>
                  Grant Closed With {exactChipFigure(claim.unrecoverable_amount_text!)}{' '}
                  Unrecoverable
                </div>
              )}
              {Number(claim.outstanding_amount) > 0 && (
                <button
                  className={actionClassName}
                  type="button"
                  disabled={Boolean(cancelling)}
                  onClick={() => void release(claim)}
                >
                  {cancelling === claim.op_id
                    ? 'Releasing...'
                    : `Release Remaining ${exactChipFigure(claim.outstanding_amount_text ?? claim.outstanding_amount)}`}
                </button>
              )}
            </section>
          ))}
        </>
      )}
    </section>
  );
}
