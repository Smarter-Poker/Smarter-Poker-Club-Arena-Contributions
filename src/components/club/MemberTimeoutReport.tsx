import { useEffect, useState } from 'react';
import MemberTimeoutService, {
  TIMEOUT_REPORT_DAYS,
  timeoutReasonText,
  type MemberTimeoutReport as Report,
} from '../../services/MemberTimeoutService';
import { reportError } from '../../utils/errorReporter';
import { titleCase } from '../../utils/titleCase';
import '../../pages/MemberManagementPage.css';
import './MemberTimeoutReport.css';

/**
 * TIMEOUT REPORT ON THE PLAYER RECORD (Dan 2026-12-06)
 *
 * Coachtim68 said a satellite folded his KK when he tried to go all in and
 * kept auto-folding him while he was trying to act. The record could not show
 * an operator any of it. This card lists every fold or check the server made
 * for the player, with the event, the hand, their cards and why: the clock
 * ran out, they were sitting out, or their tap arrived late and was refused.
 * The figures above the list count each kind, and the player's own late or
 * unconfirmed taps are counted beside them.
 *
 * The RPC applies the record's access rule again, so a viewer who may not see
 * the record gets nothing (the card hides itself).
 */
function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Time Not Recorded';
  return date.toLocaleString('en-US', {
    timeZone: 'America/Chicago',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

export default function MemberTimeoutReport({
  clubId,
  userId,
  refreshKey = 0,
}: {
  clubId: string;
  userId: string;
  refreshKey?: number;
}) {
  const [days, setDays] = useState<number>(14);
  const scope = `${clubId}:${userId}:${days}`;
  type Result = {
    scope: string;
    state: 'loading' | 'ready' | 'error' | 'hidden';
    data: Report | null;
  };
  const [result, setResult] = useState<Result>({ scope, state: 'loading', data: null });
  const current: Result = result.scope === scope ? result : { scope, state: 'loading', data: null };

  useEffect(() => {
    const controller = new AbortController();
    setResult((previous) =>
      previous.scope === scope && previous.state === 'ready'
        ? previous
        : { scope, state: 'loading', data: null }
    );
    MemberTimeoutService.getMemberTimeouts(clubId, userId, days, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setResult({ scope, data, state: data ? 'ready' : 'hidden' });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        reportError(error, 'MemberTimeoutReport.Load');
        setResult({ scope, data: null, state: 'error' });
      });
    return () => controller.abort();
  }, [clubId, userId, days, scope, refreshKey]);

  if (current.state === 'hidden') return null;
  const data = current.data;
  const clock = data?.timeouts.filter((row) => row.reason === 'timeout').length ?? 0;
  const satOut = data?.timeouts.filter((row) => row.reason === 'sat_out').length ?? 0;
  const late =
    (data?.timeouts.filter((row) => row.reason === 'late_action_refused').length ?? 0) +
    (data?.lateTaps.reduce((sum, tap) => sum + tap.count, 0) ?? 0);

  return (
    <section
      className="mm-card mm-timeouts"
      aria-labelledby="mm-timeouts-title"
      aria-busy={current.state === 'loading'}
    >
      <h2 id="mm-timeouts-title" className="mm-card__title">
        Timeout Report
      </h2>
      <div
        className="arena-switch mm-timeouts__range"
        role="group"
        aria-label="Timeout Report Range"
      >
        {TIMEOUT_REPORT_DAYS.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={days === option}
            // Its own name: the record's ledger range above already owns "7 Days".
            aria-label={`Timeouts ${option} Days`}
            onClick={() => setDays(option)}
          >
            {option} Days
          </button>
        ))}
      </div>
      {current.state === 'error' ? (
        <p className="mm-timeouts__note" role="status">
          The Timeout Report Could Not Be Loaded.
        </p>
      ) : current.state === 'loading' || !data ? (
        <p className="mm-timeouts__note" role="status">
          Loading The Timeout Report...
        </p>
      ) : (
        <>
          <dl className="mm-timeouts__meters">
            <div className="arena-meter">
              <dt>Clock Ran Out</dt>
              <dd>{clock.toLocaleString()}</dd>
            </div>
            <div className="arena-meter">
              <dt>Sitting Out Folds</dt>
              <dd>{satOut.toLocaleString()}</dd>
            </div>
            <div className="arena-meter" data-tone={late > 0 ? 'live' : undefined}>
              <dt>Late Taps</dt>
              <dd>{late.toLocaleString()}</dd>
            </div>
          </dl>
          {data.timeouts.length === 0 ? (
            <p className="mm-timeouts__note" role="status">
              No Timeouts In The Last {data.days} Days.
            </p>
          ) : (
            <ol className="mm-timeouts__list">
              {data.timeouts.map((row, index) => (
                <li key={`${row.at}:${row.handNumber ?? index}`} className="arena-ledger-row">
                  <div className="mm-timeouts__line">
                    <span className="mm-timeouts__when">{formatWhen(row.at)}</span>
                    <span className="mm-timeouts__action">
                      {row.action === 'check' ? 'Checked' : 'Folded'}
                    </span>
                  </div>
                  <div className="mm-timeouts__reason">{timeoutReasonText(row)}</div>
                  <div className="mm-timeouts__meta">
                    {titleCase(row.tournamentName ?? row.tableName ?? 'Table Not Recorded')}
                    {row.handNumber !== null && ` · Hand ${row.handNumber}`}
                    {row.street && ` · ${titleCase(row.street)}`}
                    {row.holeCards && ` · ${row.holeCards}`}
                    {row.toCall !== null &&
                      row.toCall > 0 &&
                      ` · Facing ${row.toCall.toLocaleString()}`}
                  </div>
                </li>
              ))}
            </ol>
          )}
          <p className="mm-timeouts__note">
            Times Are Chicago Time. A Fold While Sitting Out Takes About One Second; A Clock That
            Ran Out Takes The Full Action Clock.
          </p>
        </>
      )}
    </section>
  );
}
