import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
// The review row is styled by the Bankroll Challenge page sheet; importing it
// here makes that a contract rather than chunk luck (classNamesResolve law).
import '../../pages/BankrollChallengePage.css';
import {
  SIGNUP_BONUS_EXISTING_REASON,
  SIGNUP_BONUS_REVIEW_ANSWER,
} from '../../config/bankrollChallengeRules';
// The reason line, keys, confirm strip and answer are styled by the page sheet.

/**
 * OWNER REVIEW OF A HELD SIGNUP (Dan, 2026-12-03 16:23).
 *
 * The signup bonus is for new players only, so a new account on a phone
 * number or device that already has an older account is held. Two real people
 * can share one phone or tablet; the KINGS CLUB owner and the Midway Union
 * owner may rule on a held signup here. The database decides who may rule
 * (public.fn_bankroll_challenge_review) and the signup door still applies every
 * other rule; this only asks and prints the answer.
 *
 * Tolerates a board that predates the review fields: with none of them it
 * renders nothing.
 */
export interface SignupReviewRow {
  user_id: string;
  username: string | null;
  bonus: string;
  existing_reason?: string | null;
  same_network?: boolean | null;
  review?: { decision: 'approved' | 'denied'; decided_at: string | null } | null;
}

type Decision = 'approved' | 'denied';
type Step = { state: 'idle' } | { state: 'confirm'; decision: Decision } | { state: 'busy' };

interface ReviewAnswer {
  success?: boolean;
  status?: string;
  door?: { success?: boolean; status?: string } | null;
}

const HELD = new Set(['existing_player', 'review_denied', 'approved_by_owner']);

/** A green result is reserved for a confirmed payout. */
type AnswerTone = 'live' | 'danger' | 'attention' | 'neutral';
const STATUS_DOT: Record<AnswerTone, string> = {
  live: 'online',
  danger: 'busy',
  attention: 'away',
  neutral: 'offline',
};

interface Answer {
  text: string;
  tone: AnswerTone;
}

const UNPAID_DOOR_ANSWERS = new Set([
  'waiting_for_club_join',
  'not_a_member_yet',
  'phone_not_verified',
  'email_not_verified',
  'signup_promo_device_required',
  'signup_promo_phone_required',
  'signup_promo_identity_used',
  'disburse_refused',
  'door_failed',
]);

const REVIEW_REFUSALS = new Set([
  'not_allowed',
  'invalid_request',
  'invalid_user',
  'frozen',
  'outside_the_law',
  'already_paid',
  'not_held',
]);

function answerLine(decision: Decision, answer: ReviewAnswer | null): Answer {
  if (!answer || answer.success !== true || answer.status !== decision) {
    return {
      text:
        answer?.status && REVIEW_REFUSALS.has(answer.status)
          ? SIGNUP_BONUS_REVIEW_ANSWER[answer.status]
          : 'The Review Could Not Be Saved. Try Again.',
      tone: 'neutral',
    };
  }
  if (decision === 'denied') return { text: 'Denied. No Chips Will Be Paid.', tone: 'danger' };
  const door = answer.door?.status ?? '';
  if ((door === 'granted' && answer.door?.success === true) || door === 'already_claimed') {
    return { text: SIGNUP_BONUS_REVIEW_ANSWER[door], tone: 'live' };
  }
  return {
    text: UNPAID_DOOR_ANSWERS.has(door)
      ? SIGNUP_BONUS_REVIEW_ANSWER[door]
      : 'Approval Saved. Payment Has Not Been Confirmed.',
    tone: 'attention',
  };
}

export default function SignupBonusReview({
  row,
  canReview,
  onDone,
}: {
  row: SignupReviewRow;
  canReview: boolean;
  onDone: () => void | Promise<void>;
}) {
  const [step, setStep] = useState<Step>({ state: 'idle' });
  const [result, setResult] = useState<Answer | null>(null);
  const submitting = useRef(false);

  const paid = row.bonus === 'paid' || row.bonus === 'paid_by_signup_campaign';
  // The board returns the saved ruling separately from payment or club status.
  const decision =
    row.review?.decision ??
    (row.bonus === 'review_denied'
      ? 'denied'
      : row.bonus === 'approved_by_owner'
        ? 'approved'
        : null);
  const held = HELD.has(row.bonus) || decision != null;
  const reason = row.existing_reason ? SIGNUP_BONUS_EXISTING_REASON[row.existing_reason] : null;
  const flagged = row.same_network === true && !held && !paid;
  const name = row.username ?? 'This Player';
  const mayApprove = canReview && held && !paid && decision !== 'approved';
  const mayDeny = canReview && held && !paid && decision !== 'denied';
  const mayConfirm =
    step.state === 'confirm' && (step.decision === 'approved' ? mayApprove : mayDeny);

  useEffect(() => {
    if (step.state === 'confirm' && !mayConfirm) setStep({ state: 'idle' });
  }, [mayConfirm, step.state]);

  if (!held && !flagged && !result) return null;

  const rule = async (decision: Decision) => {
    if (submitting.current || (decision === 'approved' ? !mayApprove : !mayDeny)) return;
    submitting.current = true;
    setStep({ state: 'busy' });
    setResult(null);
    let answer: ReviewAnswer | null = null;
    try {
      const { data, error } = await supabase.rpc('fn_bankroll_challenge_review', {
        p_user_id: row.user_id,
        p_decision: decision,
        p_note: null,
      });
      answer = error ? null : ((data as ReviewAnswer | null) ?? null);
    } catch {
      answer = null;
    }
    setResult(answerLine(decision, answer));
    try {
      await onDone();
    } catch {
      console.warn('[SignupBonusReview] board refresh failed after review');
    } finally {
      submitting.current = false;
      setStep({ state: 'idle' });
    }
  };

  return (
    <div className="bankroll-challenge-page__review" data-review-row={row.user_id}>
      {held && (
        <p className="bankroll-challenge-page__note">
          {decision === 'denied'
            ? 'Denied By Owner'
            : decision === 'approved'
              ? 'Approved By Owner'
              : 'Held For Review'}
          {reason ? `: ${reason}` : ''}
          {row.same_network === true ? ', Same Network As An Older Account' : ''}
        </p>
      )}
      {flagged && (
        <p className="bankroll-challenge-page__note">Flag Only: Same Network As An Older Account</p>
      )}

      {step.state === 'idle' && (mayApprove || mayDeny) && (
        <div
          className={
            mayApprove
              ? 'arena-switch arena-ops-keys arena-ops-primary'
              : 'arena-switch arena-ops-keys'
          }
        >
          {mayApprove && (
            <button
              type="button"
              onClick={() => setStep({ state: 'confirm', decision: 'approved' })}
            >
              Approve And Pay 25 Chips
            </button>
          )}
          {mayDeny && (
            <button type="button" onClick={() => setStep({ state: 'confirm', decision: 'denied' })}>
              Deny
            </button>
          )}
        </div>
      )}

      {step.state === 'confirm' && mayConfirm && (
        <div
          className="bankroll-challenge-page__confirm-strip"
          role="group"
          aria-label="Confirm Review"
        >
          <p className="bankroll-challenge-page__confirm">
            {step.decision === 'approved'
              ? `Approve ${name} And Pay 25 Chips From The Union Promo Wallet?`
              : `Deny ${name}? No Signup Chips Will Be Paid To This Account.`}
          </p>
          <div className="arena-switch arena-ops-keys arena-ops-primary">
            <button type="button" onClick={() => void rule(step.decision)}>
              {step.decision === 'approved' ? 'Confirm Approve' : 'Confirm Deny'}
            </button>
            <button type="button" onClick={() => setStep({ state: 'idle' })}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {step.state === 'busy' && (
        <div className="arena-switch arena-ops-keys">
          <button type="button" disabled>
            Working
          </button>
        </div>
      )}

      {result && (
        <p className="bankroll-challenge-page__answer" data-tone={result.tone} role="status">
          <span className={`status-dot ${STATUS_DOT[result.tone]}`} aria-hidden="true" />
          {result.text}
        </p>
      )}
    </div>
  );
}
