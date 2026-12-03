/**
 * MONTHLY CLUB P&L (Dan 2026-12-03): "a one-page summary every club owner
 * gets on the 1st of each month ... with a view in the club dashboard".
 *
 * The month is the sum of the club's certified weekly club statements (rake,
 * rakeback paid, union fees, net), as smarter_private.monthly_club_pnl builds
 * it. A month already sent to Messenger shows exactly what was sent. The
 * current month shows the weeks closed so far. Owners, co-owners and admins
 * only: anyone else gets nothing rendered, because the server refuses them.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArenaReadings, ArenaRow, ArenaState, type ArenaReading } from '../ops/ArenaOps';
import {
  MonthlyStatementsService,
  type MonthlyPnl,
  type MonthlyWeekStatus,
} from '../../services/MonthlyStatementsService';
import { exactChips } from '../../utils/format';
import { isAuthzError } from '../../utils/clubDashboard';
import { reportError } from '../../utils/errorReporter';

const chips = (n: number) => exactChips(n);

/** A calendar date ('2026-11-29') named without a time zone shift. */
export function calendarDay(day: string, withYear = false): string {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    ...(withYear ? { year: 'numeric' } : {}),
  });
}

const WEEK_STATUS: Record<MonthlyWeekStatus, string> = {
  closed: 'Closed',
  no_play: 'No Play',
  awaiting_close: 'Awaiting Close',
  in_progress: 'In Progress',
};

function stateLine(p: MonthlyPnl): string {
  switch (p.state) {
    case 'sent':
      return p.delivered_at
        ? `Sent To Messenger On ${new Date(p.delivered_at).toLocaleDateString('en-US', {
            timeZone: 'America/Chicago',
            month: 'short',
            day: 'numeric',
          })}`
        : 'Sent To Messenger';
    case 'closed':
      return 'All Weeks Closed';
    case 'awaiting_close':
      return 'Waiting For The Last Weekly Close';
    default:
      return 'Month In Progress: Weeks Closed So Far';
  }
}

export default function MonthlyClubPnl({ clubId }: { clubId: string }) {
  const request = useRef(0);
  const [months, setMonths] = useState<MonthlyPnl[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);

  const load = useCallback(async () => {
    const op = ++request.current;
    setError(null);
    setMonths(null);
    try {
      const rows = await MonthlyStatementsService.getClubMonthlyPnl(clubId, 6);
      if (op !== request.current) return;
      setMonths(rows);
      // Open on the last finished month when it exists, else the current one.
      const finished = rows.find((r) => r.state !== 'in_progress');
      setSelected((finished ?? rows[0])?.month ?? null);
    } catch (e) {
      if (op !== request.current) return;
      if (isAuthzError(e)) {
        setHidden(true);
        return;
      }
      reportError(e, 'MonthlyClubPnl.load');
      setError(e instanceof Error ? e.message : 'Monthly P&L Unavailable');
    }
  }, [clubId]);

  useEffect(() => {
    void load();
    return () => {
      request.current++;
    };
  }, [load]);

  if (hidden) return null;

  let body: ReactNode;
  if (error) {
    body = (
      <ArenaState
        tone="error"
        title="Monthly P&L Unavailable"
        message={error}
        actions={
          <button type="button" onClick={() => void load()}>
            Retry
          </button>
        }
      />
    );
  } else if (!months) {
    body = <ArenaState tone="loading" title="Loading Monthly P&L" />;
  } else if (months.length === 0) {
    body = (
      <ArenaState
        tone="empty"
        title="No Monthly P&L Yet"
        message="The First Statement Follows The Club's First Certified Weekly Close."
      />
    );
  } else {
    const p = months.find((m) => m.month === selected) ?? months[0];
    const readings: ArenaReading[] = [
      { id: 'rake', label: 'Rake', value: chips(p.rake) },
      {
        id: 'rakeback',
        label: 'Rakeback Paid',
        value: chips(p.rakeback),
        sub:
          p.owner_funded_rakeback > 0
            ? `${chips(p.owner_funded_rakeback)} Funded Through The Owner Wallet`
            : undefined,
      },
      {
        id: 'union_fees',
        label: 'Union Fees',
        value: chips(p.union_fees),
        sub: p.standalone
          ? 'Standalone Club'
          : `Union Share ${chips(p.union_share)}, ECO ${chips(p.eco)}`,
      },
      {
        id: 'net',
        label: 'Net',
        value: chips(p.net),
        tone: p.net < 0 ? 'danger' : 'live',
      },
    ];
    body = (
      <>
        <div className="arena-switch" role="tablist" aria-label="Month">
          {months.map((m) => (
            <button
              key={m.month}
              type="button"
              role="tab"
              aria-selected={m.month === p.month}
              onClick={() => setSelected(m.month)}
            >
              {m.month_label}
            </button>
          ))}
        </div>
        <p className="arena-ops-copy">
          {`${p.month_label}: Play From ${calendarDay(p.play_from)} Through ${calendarDay(p.play_through, true)} (Pacific). ${stateLine(p)}.`}
        </p>
        <ArenaReadings readings={readings} label={`Monthly P&L ${p.month_label}`} />
        <ol className="arena-ops-rows arena-ops-rows--single" aria-label="By Week">
          {p.weeks.map((w, i) => (
            <li key={w.period_end}>
              <ArenaRow
                index={i + 1}
                title={`${calendarDay(w.play_from)} To ${calendarDay(w.play_through)}`}
                line={`Rake ${chips(w.rake)} - Rakeback ${chips(w.rakeback)} - Union Fees ${chips(w.union_fees)}`}
                signal={w.status === 'closed' || w.status === 'no_play' ? chips(w.net) : WEEK_STATUS[w.status]}
                signalLabel={
                  w.status === 'closed' || w.status === 'no_play'
                    ? `${WEEK_STATUS[w.status]}, Net ${chips(w.net)}`
                    : WEEK_STATUS[w.status]
                }
                signalTone={
                  w.status === 'closed' ? 'live' : w.status === 'awaiting_close' ? 'attention' : undefined
                }
              />
            </li>
          ))}
        </ol>
        <p className="arena-ops-copy">
          Summed From The Club's Certified Weekly Statements. Net Is Rake Less Union Fees Less
          Rakeback Paid.
        </p>
      </>
    );
  }

  return (
    <section className="arena-case arena-ops-case" aria-label="Monthly P&L">
      <h2 className="arena-section-title">
        Monthly P&amp;L<small>Sent To Owners And Admins On The 1st</small>
      </h2>
      {body}
    </section>
  );
}
