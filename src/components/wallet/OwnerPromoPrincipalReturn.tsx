import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import {
  clearCashierWalletOperation,
  reserveCashierWalletOperation,
} from '../../services/CashierWalletRecovery';
import {
  ORIGINAL_PROMO_WALLETS,
  ownerClaimAmount,
  ownerClaimCents,
  ownerClaimReceipt,
  type OwnerClaimReceipt,
} from '../../services/ownerWalletClaim';
import { exactChipFigure, parseTradeAmount } from '../../utils/cashierAmount';
import { reportError } from '../../utils/errorReporter';

const walletAction = 'fn_owner_return_promo_principal';
type SourceWallet = 'player_wallet' | 'agent_wallet';
interface Grant {
  grant_id: string;
  club_id: string;
  holder_id: string;
  source_wallet: SourceWallet;
  destination: keyof typeof ORIGINAL_PROMO_WALLETS;
  destination_id: string;
  funding_name?: string;
  granted_at?: string;
  grant_label?: string;
  available_amount_text: string;
  requestable_amount_text: string;
  remaining_principal_text: string;
}
interface ReturnReceipt extends OwnerClaimReceipt {
  success?: boolean;
  error?: string;
  op_id?: string;
  club_id?: string;
  holder_id?: string;
  union_id?: string | null;
  submitted_union_id?: string | null;
  grant_id?: string;
  source_wallet?: string;
  destination?: string;
  destination_id?: string;
  status?: string;
  requested_amount_text?: string;
  requested_amount?: string | number;
}
interface Props {
  actorId: string;
  clubId: string;
  memberId: string;
  sourceWallet: string;
  unionId?: string;
  disabled?: boolean;
  actionClassName: string;
  onComplete: () => void;
  onHistory?: () => void;
}

function validGrant(
  value: unknown,
  scope: Pick<Props, 'clubId' | 'memberId' | 'sourceWallet' | 'unionId'>
): value is Grant {
  if (!value || typeof value !== 'object') return false;
  const grant = value as Partial<Grant>;
  return (
    typeof grant.grant_id === 'string' &&
    Boolean(grant.grant_id) &&
    (grant.destination !== 'club_promo_wallet' || grant.destination_id === scope.clubId) &&
    (grant.destination !== 'union_promo_wallet' ||
      !scope.unionId ||
      grant.destination_id === scope.unionId) &&
    grant.club_id === scope.clubId &&
    grant.holder_id === scope.memberId &&
    grant.source_wallet === scope.sourceWallet &&
    typeof grant.destination_id === 'string' &&
    Boolean(grant.destination_id) &&
    typeof grant.destination === 'string' &&
    Object.prototype.hasOwnProperty.call(ORIGINAL_PROMO_WALLETS, grant.destination) &&
    [
      grant.available_amount_text,
      grant.requestable_amount_text,
      grant.remaining_principal_text,
    ].every((amount) => typeof amount === 'string' && /^\d+(\.\d{1,2})?$/.test(amount))
  );
}

export default function OwnerPromoPrincipalReturn(props: Props) {
  if (props.sourceWallet !== 'player_wallet' && props.sourceWallet !== 'agent_wallet') return null;
  return (
    <ReturnForm
      key={JSON.stringify([
        props.actorId,
        props.clubId,
        props.memberId,
        props.sourceWallet,
        props.unionId,
      ])}
      {...props}
    />
  );
}

function ReturnForm(props: Props) {
  const {
    actorId,
    clubId,
    memberId,
    sourceWallet,
    unionId,
    disabled,
    actionClassName,
    onComplete,
    onHistory,
  } = props;
  const [open, setOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const [grantId, setGrantId] = useState('');
  const [amount, setAmount] = useState('');
  const [readError, setReadError] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const busy = useRef(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setGrants(null);
    setReadError(false);
    void (async () => {
      try {
        const { data, error: failure } = await supabase.rpc('fn_owner_promo_principal_options', {
          p_club_id: clubId,
          p_member_id: memberId,
          p_wallet: sourceWallet,
          p_union_id: unionId ?? null,
        });
        if (
          failure ||
          !Array.isArray(data) ||
          !data.every((value) => validGrant(value, { clubId, memberId, sourceWallet, unionId }))
        ) {
          throw failure ?? new Error('Promo Grant Options Unavailable');
        }
        if (current) {
          setGrants(data);
          setGrantId(data.length === 1 ? data[0].grant_id : '');
        }
      } catch (cause) {
        if (current) {
          setReadError(true);
          reportError(cause, 'OwnerPromoPrincipalReturn.options');
        }
      }
    })();
    return () => {
      current = false;
    };
  }, [open, revision, clubId, memberId, sourceWallet, unionId]); // A change of authority or custody remounts this form.
  const grant = grants?.find((row) => row.grant_id === grantId);
  const parsed = parseTradeAmount(amount);
  const requested = parsed.ok ? ownerClaimAmount(amount, parsed.value) : null;
  const exceedsGrant =
    grant &&
    requested !== null &&
    ownerClaimCents(requested) > ownerClaimCents(grant.requestable_amount_text);
  const destinationName = grant
    ? [grant.funding_name || grant.destination_id, ORIGINAL_PROMO_WALLETS[grant.destination]].join(
        ' · '
      )
    : '';
  async function submit() {
    if (!grant || requested === null || exceedsGrant || disabled || busy.current) return;
    busy.current = true;
    setSending(true);
    setError('');
    setMessage('');
    const args = {
      p_club_id: clubId,
      p_member_id: memberId,
      p_wallet: sourceWallet,
      p_grant_id: grant.grant_id,
      p_amount: requested,
      p_union_id: unionId ?? null,
      p_reason: null,
    };
    let dispatched = false;
    try {
      const operation = await reserveCashierWalletOperation(actorId, clubId, walletAction, args);
      if (!operation) throw new Error('The Return Retry Key Could Not Be Reserved.');
      if (!active.current) return;
      dispatched = true;
      const { data, error: failure } = await supabase.rpc('fn_owner_return_promo_principal', {
        ...args,
        p_op_id: operation.operationId,
      });
      if (failure) throw failure;
      const receipt: ReturnReceipt | null = Array.isArray(data) ? data[0] : data;
      if (receipt?.success === false) {
        if (active.current) {
          setUncertain(false);
          setError(receipt.error || 'The Promo Return Was Refused.');
        }
        return;
      }
      if (
        !receipt?.success ||
        receipt.op_id !== operation.operationId ||
        receipt.club_id !== clubId ||
        receipt.holder_id !== memberId ||
        receipt.submitted_union_id !== (unionId ?? null) ||
        (unionId && receipt.union_id !== unionId) ||
        receipt.grant_id !== grant.grant_id ||
        receipt.source_wallet !== sourceWallet ||
        receipt.destination !== grant.destination ||
        receipt.destination_id !== grant.destination_id
      ) {
        throw new Error('Promo Return Receipt Does Not Match This Grant.');
      }
      const reported = String(receipt.requested_amount_text ?? receipt.requested_amount ?? '');
      if (
        ![
          'collected',
          'partially_collected',
          'queued',
          'cancelled',
          'unrecoverable',
          'pending_review',
        ].includes(receipt.status ?? '') ||
        !/^\d+(\.\d{1,2})?$/.test(reported) ||
        ownerClaimCents(reported) !== ownerClaimCents(requested)
      ) {
        throw new Error('Promo Return Request Could Not Be Verified.');
      }
      const verified = ownerClaimReceipt(
        receipt,
        requested,
        destinationName,
        'This Grant In This Wallet'
      );
      await clearCashierWalletOperation(operation);
      if (!active.current) return;
      setMessage(verified.message);
      setUncertain(false);
      setAmount('');
      setRevision((value) => value + 1);
      try {
        onComplete();
      } catch (cause) {
        reportError(cause, 'OwnerPromoPrincipalReturn.refresh');
      }
    } catch (cause) {
      if (active.current) {
        setUncertain(dispatched);
        setError(
          dispatched
            ? 'Receipt Unconfirmed. Retry This Same Return Or Check Pending And Recent Claims.'
            : 'The Return Retry Key Could Not Be Reserved. Try Again.'
        );
        reportError(cause, 'OwnerPromoPrincipalReturn.submit');
      }
    } finally {
      busy.current = false;
      if (active.current) setSending(false);
    }
  }

  return (
    <section aria-label="Restricted Promo Principal">
      <button
        type="button"
        className={actionClassName}
        aria-expanded={open}
        disabled={disabled || sending || uncertain}
        onClick={() => setOpen((value) => !value)}
      >
        Return Restricted Promo
      </button>
      {open && (
        <>
          {message && <p role="status">{message}</p>}
          {readError ? (
            <p role="alert">
              Promo Grants Could Not Be Read.{' '}
              <button
                type="button"
                className={actionClassName}
                onClick={() => setRevision((value) => value + 1)}
              >
                Retry Grant Lookup
              </button>
            </p>
          ) : grants === null ? (
            <p role="status">Reading Promo Grants…</p>
          ) : grants.length === 0 ? (
            <p>No Returnable Promo Grants In This Wallet.</p>
          ) : (
            <>
              <label>
                Promo Grant{' '}
                <select
                  value={grantId}
                  disabled={disabled || sending || uncertain}
                  onChange={(e) => {
                    setGrantId(e.target.value);
                    setAmount('');
                    setError('');
                    setMessage('');
                  }}
                >
                  <option value="">Choose A Grant</option>
                  {grants.map((item) => (
                    <option key={item.grant_id} value={item.grant_id}>
                      {item.grant_label || 'Grant'} · {ORIGINAL_PROMO_WALLETS[item.destination]} ·{' '}
                      {item.funding_name || item.destination_id}
                      {item.granted_at
                        ? ' · ' + new Date(item.granted_at).toLocaleDateString()
                        : ''}{' '}
                      · {item.grant_id}
                    </option>
                  ))}
                </select>
              </label>
              {grant && (
                <>
                  <p>Original Funder · {destinationName}</p>
                  <p>
                    Available In This Wallet {exactChipFigure(grant.available_amount_text)} ·
                    Available To Request {exactChipFigure(grant.requestable_amount_text)}
                  </p>
                  <label>
                    Promo Principal To Return{' '}
                    <input
                      type="text"
                      inputMode="decimal"
                      value={amount}
                      disabled={disabled || sending || uncertain}
                      onChange={(e) => {
                        setAmount(e.target.value);
                        setError('');
                        setMessage('');
                      }}
                    />
                  </label>
                  {amount.trim() && !parsed.ok && <p role="alert">{parsed.error}</p>}
                  {exceedsGrant ? (
                    <p role="alert">
                      The Request Exceeds This Grant’s Remaining Unclaimed Principal.
                    </p>
                  ) : (
                    requested !== null &&
                    ownerClaimCents(requested) > ownerClaimCents(grant.available_amount_text) && (
                      <p>The Remainder Can Only Be Collected From This Grant In This Wallet.</p>
                    )
                  )}
                  <button
                    type="button"
                    className={actionClassName}
                    disabled={disabled || sending || requested === null || Boolean(exceedsGrant)}
                    onClick={() => void submit()}
                  >
                    {sending
                      ? 'Submitting Return…'
                      : uncertain
                        ? 'Retry Same Return'
                        : 'Return To Original Funder'}
                  </button>
                </>
              )}
            </>
          )}
          {error && <p role="alert">{error}</p>}
          {onHistory && (uncertain || message || grants?.length === 0) && (
            <button type="button" className={actionClassName} onClick={onHistory}>
              View Return History
            </button>
          )}
        </>
      )}
    </section>
  );
}
