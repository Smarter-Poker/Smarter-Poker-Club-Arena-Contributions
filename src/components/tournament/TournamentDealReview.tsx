import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  cancelTournamentDealReview,
  castTournamentDealVote,
  castLegacyTournamentDealVote,
  formatDealCents,
  getTournamentDealReview,
  requestTournamentDealReview,
  type TournamentDealReviewState,
} from '../../services/TournamentDealService';
import { reportError } from '../../utils/errorReporter';
import './details/DetailOverviewTab.css';
import './TournamentDealReview.css';

interface Props {
  tournamentId: string;
  actorId: string;
  players: Array<{ user_id: string; username?: string | null }>;
  children?: ReactNode;
}
type Action = 'request' | 'vote' | 'cancel' | 'legacyVote';
const statusText = {
  legacy: 'A Deal Happens When Every Remaining Player Votes.',
  none: 'Request A Deal Review To Pause Play At A Safe Hand Boundary.',
  requested: 'Waiting For Play To Pause At A Safe Hand Boundary.',
  reviewing: 'Play Is Paused While Remaining Players Review This Split.',
  completed: 'Deal Review Is Closed. Check The Tournament Payment Status.',
  cancelled: 'Deal Review Was Cancelled. Play Resumes When The Table Confirms.',
  expired: 'Deal Review Expired. Play Resumes When The Table Confirms.',
};

function safeBigIntCents(value: string | null | undefined): bigint | null {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) return null;
  return BigInt(value);
}

function safeFormatDealCents(value: string | null | undefined): string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) return '--';
  try {
    return formatDealCents(value);
  } catch {
    return '--';
  }
}

function safeFormatChips(value: string | null | undefined): string {
  if (typeof value !== 'string' || !/^[0-9]+(?:\.[0-9]+)?$/.test(value.trim())) return '--';
  return value.trim();
}

function safeFormatDeadline(iso: string | null | undefined): string {
  if (!iso) return '--';
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? new Date(ts).toLocaleString() : '--';
}

export default function TournamentDealReview({ tournamentId, actorId, players, children }: Props) {
  const [review, setReview] = useState<TournamentDealReviewState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ proposalId: string | null; text: string } | null>(null);
  const alive = useRef(false);
  const request = useRef(0);
  const context = useRef(0);
  const busyRef = useRef(false);
  const contextAbort = useRef<AbortController | null>(null);
  const proposalAuthoritySeen = useRef(false);

  const refresh = useCallback(async () => {
    if (busyRef.current) return;
    const mine = ++request.current;
    setLoading(true);
    try {
      const next = await getTournamentDealReview(
        tournamentId,
        actorId,
        contextAbort.current?.signal
      );
      if (!alive.current || mine !== request.current) return;
      if (next.state === 'legacy' && proposalAuthoritySeen.current)
        throw new Error('Deal Review Changed. Please Retry.');
      if (next.state !== 'legacy') proposalAuthoritySeen.current = true;
      setReview(next);
      setError(null);
    } catch (failure) {
      if (!alive.current || mine !== request.current) return;
      reportError(failure, 'TournamentDealReview.proposal');
      setReview(null);
      setError(
        failure instanceof Error ? failure.message : 'Could Not Load This Review. Please Retry.'
      );
    } finally {
      if (alive.current && mine === request.current) setLoading(false);
    }
  }, [tournamentId, actorId]);

  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    contextAbort.current = controller;
    ++context.current;
    busyRef.current = false;
    setBusy(null);
    setError(null);
    setReview(null);
    setNotice(null);
    proposalAuthoritySeen.current = false;
    void refresh();
    const timer = setInterval(() => void refresh(), 15_000);
    return () => {
      alive.current = false;
      controller.abort();
      ++context.current;
      ++request.current;
      clearInterval(timer);
    };
  }, [refresh]);

  const current =
    review?.tournamentId === tournamentId && review.actorId === actorId ? review : null;
  const proposal = current?.state === 'reviewing' ? current.proposal : null;
  const perform = async (action: Action) => {
    if (!current || loading || busyRef.current) return;
    if (action === 'vote' && (!proposal || proposal.voterIds.includes(actorId))) return;
    if (
      action === 'legacyVote' &&
      (current.state !== 'legacy' || current.legacyVoterIds?.includes(actorId))
    )
      return;
    if (action === 'request' && ['requested', 'reviewing'].includes(current.state)) return;
    if (action === 'cancel' && !['requested', 'reviewing'].includes(current.state)) return;
    const actionContext = context.current;
    busyRef.current = true;
    setBusy(action);
    ++request.current;
    setNotice(null);
    try {
      if (action === 'legacyVote')
        await castLegacyTournamentDealVote(current, contextAbort.current?.signal);
      else if (action === 'request')
        await requestTournamentDealReview(tournamentId, actorId, contextAbort.current?.signal);
      else if (action === 'cancel')
        await cancelTournamentDealReview(current, contextAbort.current?.signal);
      else await castTournamentDealVote(proposal!, contextAbort.current?.signal);
      if (!alive.current || actionContext !== context.current) return;
      setNotice({
        proposalId: action === 'vote' ? proposal!.proposalId : null,
        text:
          action === 'legacyVote'
            ? 'Your Deal Vote Was Recorded.'
            : action === 'vote'
              ? 'Your Vote Was Recorded For The Reviewed Split.'
              : action === 'request'
                ? 'Your Review Request Was Recorded.'
                : 'The Review Status Was Confirmed.',
      });
    } catch (failure) {
      if (!alive.current || actionContext !== context.current) return;
      reportError(failure, 'TournamentDealReview.' + action);
      setNotice({
        proposalId: action === 'vote' ? proposal!.proposalId : null,
        text:
          failure instanceof Error
            ? failure.message
            : 'Could Not Confirm This Action. Checking The Current Review.',
      });
    } finally {
      if (alive.current && actionContext === context.current) {
        busyRef.current = false;
        setBusy(null);
        // Unknown responses only trigger a read. Neither requests nor votes are automatically repeated.
        void refresh();
      }
    }
  };

  const names = new Map(players.map((player) => [player.user_id, player.username]));
  const dealCentsBig = proposal ? safeBigIntCents(proposal.dealCents) : null;
  let allocatedCentsBig: bigint | null = proposal ? 0n : null;
  if (proposal) {
    for (const share of proposal.shares) {
      const shareCents = safeBigIntCents(share.amountCents);
      if (shareCents === null || allocatedCentsBig === null) {
        allocatedCentsBig = null;
        break;
      }
      allocatedCentsBig += shareCents;
    }
  }
  const proposalReconciled =
    dealCentsBig !== null &&
    allocatedCentsBig !== null &&
    dealCentsBig > 0n &&
    allocatedCentsBig === dealCentsBig;
  const reconciledPercentLabel =
    dealCentsBig !== null && allocatedCentsBig !== null && dealCentsBig > 0n
      ? `${proposalReconciled ? 100 : Number((allocatedCentsBig * 100n) / dealCentsBig)}%`
      : '--';

  return (
    <section className="tl-panel dov-deal deal-review" aria-label="Review Final Table Deal">
      <div className="dov-deal__head">
        <h3 className="dov-deal__label">Final Table Deal</h3>
        {current?.state === 'legacy' && (
          <span>
            {current.legacyVoterIds?.length ?? 0}/{players.length} Votes
          </span>
        )}
        {proposal && (
          <span>
            {proposal.voterIds.length}/{proposal.shares.length} Votes For This Split
          </span>
        )}
      </div>
      {children}
      {loading && (
        <p role="status" aria-live="polite">
          Checking The Current Review...
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && (
        <p role="status" aria-live="polite">
          {notice.proposalId && proposal && proposal.proposalId !== notice.proposalId
            ? 'The Split Changed. Review The Latest Split Before Voting Again.'
            : notice.text}
        </p>
      )}
      {current && (
        <>
          <p role="status" aria-live="polite">
            {statusText[current.state]}
          </p>
          {current.state === 'legacy' &&
            (current.legacyVoterIds?.includes(actorId) ? (
              <p>Your Vote Is In.</p>
            ) : (
              <button
                type="button"
                className="dov-deal__btn"
                disabled={loading || busy !== null}
                onClick={() => void perform('legacyVote')}
              >
                {busy === 'legacyVote' ? 'Voting...' : 'Vote For Deal'}
              </button>
            ))}
          {['requested', 'reviewing'].includes(current.state) && current.expiresAt && (
            <p>
              {current.state === 'reviewing' ? 'Review Ends At: ' : 'Request Expires At: '}
              <time dateTime={current.expiresAt}>{safeFormatDeadline(current.expiresAt)}</time>
            </p>
          )}
          {['none', 'completed', 'cancelled', 'expired'].includes(current.state) && (
            <button
              type="button"
              className="dov-deal__btn"
              disabled={loading || busy !== null}
              onClick={() => void perform('request')}
            >
              {busy === 'request' ? 'Requesting Review...' : 'Request Deal Review'}
            </button>
          )}
        </>
      )}
      {proposal && (
        <>
          <p>Review Every Player's Proposed Payment Before Agreeing.</p>
          <dl className="deal-review__totals">
            <div>
              <dt>Finalized Prize Pool</dt>
              <dd>{safeFormatDealCents(proposal.poolCents)}</dd>
            </div>
            <div>
              <dt>Remaining Deal Pool</dt>
              <dd>{safeFormatDealCents(proposal.dealCents)}</dd>
            </div>
          </dl>
          <table className="deal-review__shares">
            <caption>Proposed Split</caption>
            <thead>
              <tr>
                <th scope="col">Player</th>
                <th scope="col">Payment</th>
              </tr>
            </thead>
            <tbody>
              {proposal.shares.map((share) => (
                <tr key={share.userId}>
                  <th scope="row">
                    {names.get(share.userId) || share.userId}
                    {share.userId === actorId ? ' (You)' : ''}
                    <small>Stack: {safeFormatChips(share.chips)}</small>
                  </th>
                  <td>{safeFormatDealCents(share.amountCents)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="deal-review__reconciliation">
                <th scope="row">
                  Total Allocated
                  <small>
                    {proposalReconciled
                      ? '100% Of Remaining Pool Accounted For'
                      : `${reconciledPercentLabel} Of Remaining Pool Accounted For`}
                  </small>
                </th>
                <td>
                  {allocatedCentsBig !== null
                    ? `${safeFormatDealCents(allocatedCentsBig.toString())} (${reconciledPercentLabel})`
                    : '--'}
                </td>
              </tr>
            </tfoot>
          </table>
          {!proposalReconciled && (
            <p role="alert">
              Proposed Split Does Not Reconcile With The Remaining Pool. Refresh Before Voting.
            </p>
          )}
          {proposal.voterIds.includes(actorId) ? (
            <p>Your Vote Is Recorded For This Split.</p>
          ) : (
            <button
              type="button"
              className="dov-deal__btn"
              disabled={loading || busy !== null || !proposalReconciled}
              onClick={() => void perform('vote')}
            >
              {busy === 'vote' ? 'Recording Your Vote...' : 'Agree To This Split'}
            </button>
          )}
        </>
      )}
      {current && ['requested', 'reviewing'].includes(current.state) && (
        <button
          type="button"
          className="dov-deal__btn"
          disabled={loading || busy !== null}
          onClick={() => void perform('cancel')}
        >
          {busy === 'cancel' ? 'Cancelling Review...' : 'Cancel Deal Review'}
        </button>
      )}
      {!current && !loading && (
        <button type="button" className="dov-deal__btn" onClick={() => void refresh()}>
          Retry Deal Review
        </button>
      )}
    </section>
  );
}
