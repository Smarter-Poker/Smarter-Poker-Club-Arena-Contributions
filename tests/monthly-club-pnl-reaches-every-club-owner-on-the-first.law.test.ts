/**
 * MONTHLY CLUB P&L REACHES EVERY CLUB OWNER ON THE 1ST (Dan 2026-12-03, binding)
 *
 * "A one-page summary every club owner gets on the 1st of each month. It goes
 *  out in Club Arena Messenger and has a view in the club dashboard. It covers
 *  rake, rakeback, union fees and net for the past month, for Midway Union
 *  clubs and standalone clubs alike."
 *
 * The month is never recomputed from hands: it is the sum of the club's
 * certified weekly club statements, union square-ups and credit notes, plus
 * the rakeback the club funded through its owner wallet. A week belongs to the
 * month of its last Pacific accounting day. It is sent once per club per month
 * from 6 AM Chicago on the 1st, only after every week of the month closed.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dir = 'supabase/migrations';
const name = readdirSync(dir).filter((file) => file.endsWith('_monthly_club_p_l_from_the_closed_weeks_and_agents_read_their.sql'));
if (name.length !== 1) throw new Error('Expected One Monthly Club P&L Migration');
const sql = readFileSync(`${dir}/${name[0]}`, 'utf8');
const code = sql.replace(/^--[^\n]*$/gm, '');
const fn = (sig: string) => {
  const start = code.indexOf(`CREATE OR REPLACE FUNCTION ${sig}`);
  if (start < 0) throw new Error(`Missing ${sig}`);
  const end = code.indexOf('$function$;', start);
  return code.slice(start, end);
};

describe('monthly club P&L reaches every club owner on the 1st', () => {
  it('is one transaction with a declared clock and live proof', () => {
    expect(code.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(code.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(code.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(sql).toMatch(/^-- periodic-work: \S/m);
    expect(sql).toMatch(/^-- @live-proof: .*monthly-club-pnl/m);
    expect(code).toContain(
      "cron.schedule('monthly-club-pnl', '15 * 1-7 * *', $cron$SELECT smarter_private.deliver_monthly_club_pnl()$cron$)"
    );
    expect(code).not.toMatch(/REFERENCES public\./);
  });

  it('sums the certified weekly closes and never estimates from hands', () => {
    const pnl = fn('smarter_private.monthly_club_pnl(');
    for (const doc of ['club_weekly_accounting', 'union_weekly_squareup', 'union_weekly_credit_note'])
      expect(pnl).toContain(`'${doc}'`);
    expect(pnl).toContain("round((d.b->>'rake_earned')::numeric, 2) - (d.b->>'rake_received')::numeric");
    expect(pnl).toContain("(d.b->>'total_paid_by_club')::numeric");
    expect(pnl).toContain("l.metadata->>'cascade' = 'rakeback-funding-v1' AND l.metadata->>'route' = 'owner_wallet'");
    expect(pnl).toContain("'net', sum(w.rake - w.union_share - w.eco - w.paid_by_club - w.owner_funded)");
    expect(pnl).not.toMatch(/hand_histories|poker_hands|ca_rake_events/);
  });

  it('puts a week in the month of its last Pacific accounting day', () => {
    const pnl = fn('smarter_private.monthly_club_pnl(');
    expect(pnl).toContain("generate_series(m + 1, (m + interval '1 month')::date, interval '1 day')");
    expect(pnl).toContain('extract(isodow FROM d) = 1');
    expect(pnl).toContain("(mon::timestamp AT TIME ZONE 'America/Los_Angeles') AS period_end");
  });

  it('sends once per club per month, from 6 AM Chicago on the 1st, only when closed', () => {
    const deliver = fn('smarter_private.deliver_monthly_club_pnl(');
    expect(code).toContain('PRIMARY KEY (club_id, month)');
    expect(deliver).toContain("now_ts AT TIME ZONE 'America/Chicago'");
    expect(deliver).toContain('extract(day FROM local_now) > 7 OR (extract(day FROM local_now) = 1 AND extract(hour FROM local_now) < 6)');
    expect(deliver).toContain('NOT EXISTS (SELECT FROM smarter_private.monthly_club_pnl_statements x WHERE x.club_id = s.club_id AND x.month = m)');
    expect(deliver).toContain("IF NOT (pnl->>'closed')::boolean THEN");
    expect(deliver).toContain('pg_advisory_xact_lock');
  });

  it('reaches the club owners and admins in Messenger, never a union hub or a fixture', () => {
    const deliver = fn('smarter_private.deliver_monthly_club_pnl(');
    expect(deliver).toContain("public.fn_accounting_invoice_party_users('club', club.id)");
    expect(deliver).toContain("smarter_private.fn_accounting_party_is_certification_only('club', club.id)");
    expect(deliver).toContain('NOT EXISTS (SELECT FROM public.unions u WHERE u.id = s.club_id)');
    expect(deliver).toContain('smarter_private.private_accounting_conversation(');
    expect(deliver).toContain('INSERT INTO public.social_messages');
    expect(deliver).toContain("'club_monthly_pnl'");
    expect(deliver).toContain("'/hub/messenger?conversation='");
  });

  it('names a standalone club and the union split on the page', () => {
    const body = fn('smarter_private.monthly_club_pnl_body(');
    for (const line of ['Rake: ', 'Rakeback Paid: ', 'Union Fees: ', 'Net: ', 'By Week'])
      expect(body).toContain(line);
    expect(body).toContain('Union Fees: 0.00 (Standalone Club)');
    expect(body).toContain('smarter_private.union_statement_figure(');
  });

  it('shows the dashboard view only to the club owners and admins', () => {
    const view = fn('public.fn_club_monthly_pnl(');
    expect(view).toContain('auth.uid()');
    expect(view).toContain("public.fn_accounting_invoice_party_users('club', p_club_id) u WHERE u.user_id = me");
    expect(code).toContain('REVOKE ALL ON FUNCTION public.fn_club_monthly_pnl(uuid, integer) FROM PUBLIC, anon, authenticated;');
    expect(code).toContain('REVOKE ALL ON FUNCTION smarter_private.deliver_monthly_club_pnl(timestamptz) FROM PUBLIC, anon, authenticated;');
    expect(code).not.toMatch(/GRANT EXECUTE ON FUNCTION smarter_private\.deliver_monthly_club_pnl\(timestamptz\) TO [^;]*authenticated/);
  });

  it('is on the club financials page for staff', () => {
    const page = readFileSync('src/pages/ClubFinancialsPage.tsx', 'utf8');
    expect(page).toContain('{clubId && isClubStaff(userRole) && <MonthlyClubPnl clubId={clubId} />}');
    const view = readFileSync('src/components/accounting/MonthlyClubPnl.tsx', 'utf8');
    expect(view).toContain("getClubMonthlyPnl(clubId, 6)");
    for (const label of ["'Rake'", "'Rakeback Paid'", "'Union Fees'", "'Net'"]) expect(view).toContain(label);
  });
});
