import { useEffect, useState } from 'react';
import { useMasterBusSubscriptions } from '../../hooks/useMasterBusSubscription';
import { reportError } from '../../utils/errorReporter';
import { supabase } from '../../lib/supabase';
import { runWithRequestDeadline } from '../../utils/requestDeadline';
import { formatWalletChips } from '../../utils/format';
import type { ClubRole } from '../../types/clubRoles';
import '../../pages/MemberManagementPage.css';

type Credit = { limit: number };

/** Read the agreement, never add borrowed capacity to a wallet balance. */
export default function MemberCreditWalletRows({
  clubId,
  userId,
  role,
  revision,
}: {
  clubId: string;
  userId: string;
  role: ClubRole;
  revision: string | number;
}) {
  const [result, setResult] = useState<{
    key: string;
    credit: Credit | null;
    failed: boolean;
    /** A re-read failed; the terms shown are the previous successful read. */
    stale?: boolean;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useMasterBusSubscriptions(['AGENT_UPDATED'], (payload) => {
    const change = payload as { clubId?: string; agentId?: string } | null;
    if (change?.clubId && change.clubId !== clubId) return;
    if (change?.agentId && change.agentId !== userId) return;
    setAttempt((value) => value + 1);
  });
  // A record refresh does not change the owner of verified terms. Keep the
  // same card mounted while its replacement read is pending, but never carry
  // another member's (or role's) credit line into a new scope.
  const key = `${clubId}:${userId}:${role}`;
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      // True once the server has answered: an answer without valid terms for
      // this member and role withdraws the line. Only an unanswered read
      // (transport, deadline, server error) keeps the verified one.
      let answered = false;
      try {
        const { data, error } = await runWithRequestDeadline(
          (signal) =>
            supabase
              .from('agents')
              .select('club_id,user_id,role,is_prepaid,credit_limit')
              .eq('club_id', clubId)
              .eq('user_id', userId)
              .eq('status', 'active')
              .abortSignal(signal)
              .maybeSingle(),
          { signal: controller.signal }
        );
        if (error) throw error;
        answered = true;
        if (
          !data ||
          data.club_id !== clubId ||
          data.user_id !== userId ||
          data.role !== role ||
          typeof data.is_prepaid !== 'boolean' ||
          data.credit_limit == null ||
          !Number.isFinite(Number(data.credit_limit)) ||
          Number(data.credit_limit) < 0
        ) {
          throw new Error('Credit Terms Could Not Be Read');
        }
        if (!controller.signal.aborted)
          setResult({
            key,
            failed: false,
            credit: data.is_prepaid ? null : { limit: Number(data.credit_limit) },
          });
      } catch (error) {
        if (!controller.signal.aborted) {
          reportError(error, 'MemberCreditWalletRows.read');
          // A failed re-read is unknown, not "no credit line": verified terms
          // for this same member and role stay on screen, marked stale.
          setResult((previous) =>
            !answered && previous?.key === key && !previous.failed
              ? { ...previous, stale: true }
              : { key, credit: null, failed: true }
          );
        }
      }
    })();
    return () => controller.abort();
  }, [key, clubId, userId, role, revision, attempt]);
  if (result?.key !== key) return <p role="status">Loading Credit Line...</p>;
  if (result.failed)
    return (
      <p role="status">
        Credit Line Unavailable.{' '}
        <button type="button" onClick={() => setAttempt((value) => value + 1)}>
          Retry Credit Line
        </button>
      </p>
    );
  const staleNote = result.stale ? (
    <p className="mm-range__caption" role="status">
      Could Not Refresh The Credit Line. Showing The Previous Successful Read.{' '}
      <button type="button" onClick={() => setAttempt((value) => value + 1)}>
        Retry Credit Line
      </button>
    </p>
  ) : null;
  if (!result.credit) return staleNote;
  return (
    <section className="mm-card mm-stats" aria-label="Credit Tracking">
      <h2 className="mm-card__title">Credit Tracking</h2>
      <p className="mm-range__caption">
        Tracking Only. Weekly Invoices Use The Agent Wallet Before Rakeback.
      </p>
      {staleNote}
      {([['Credit Line', result.credit.limit]] as const).map(([label, amount]) => (
        <div className="mm-stat" key={label}>
          <span className="mm-stat__label">{label}</span>
          <span className="mm-stat__value">{formatWalletChips(amount)}</span>
        </div>
      ))}
    </section>
  );
}
