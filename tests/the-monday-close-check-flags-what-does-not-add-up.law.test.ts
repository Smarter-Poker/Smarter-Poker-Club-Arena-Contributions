/**
 * LAW: THE MONDAY CLOSE CHECK FLAGS WHAT DOES NOT ADD UP, THE SETTLEMENT
 * SUMMARY GOES OUT ONCE, AND A PAST-DUE CREDIT BILL READS OVERDUE
 *
 * Owner, Dan 2026-12-03. After the 4 AM Chicago Monday run every payout is
 * checked against the books (players, agents, clubs, the union square-up), and
 * at 10 AM Monday every member club owner must hold this week's square-up in
 * Messenger. A mismatch reaches the union owner in Messenger and as a critical
 * Production Alert (the daily digest's rising-alert rule), never by text. Each
 * Monday the union owner and every member club owner get one settlement
 * summary card. Nothing marked weekly agent credit bills overdue; on Dec 3
 * every open bill was past due and read pending.
 */
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const FILE = '20261203041312_monday_close_check_and_weekly_settlement_summary.sql';

describe('the Monday close check', () => {
  const corpus = migrationCorpus();
  const file = corpus.find((m) => m.name === FILE);

  it('exists and checks every payout tier, the square-up and its delivery', () => {
    expect(file, `${FILE} missing`).toBeDefined();
    const sql = file!.sql;
    for (const check of [
      'player_not_paid',
      'player_paid_twice',
      'player_round_total',
      'agent_commission_differs',
      'agent_round_total',
      'club_rakeback_differs',
      'union_share_total',
      'square_up_amount_or_direction',
      'square_up_union_share_total',
      'square_up_not_delivered_by_monday_morning',
    ]) {
      expect(sql, check).toContain(`'${check}'`);
    }
    // Delivery is judged at 10 AM Chicago: six hours after the 4 AM run.
    expect(sql).toMatch(/p_now\s*>=\s*v_due\s*\+\s*interval\s*'6 hours'/);
  });

  it('flags to the union owner in Messenger and as a critical alert, never by text', () => {
    const sql = file!.sql;
    expect(sql).toMatch(
      /fn_record_operational_alert\('weekly-payout'[\s\S]*'MondayCloseCheckMismatch'[\s\S]*'critical'/
    );
    expect(sql).toContain('fn_invoice_reminder_conversation');
    expect(sql).not.toMatch(/\bsms\b|twilio|send_text/i);
  });

  it('sends one settlement summary per recipient per week, naming no agent', () => {
    const sql = file!.sql;
    expect(sql).toMatch(/PRIMARY KEY \(period_end, union_id, recipient_id\)/);
    expect(sql).toMatch(
      /INSERT INTO smarter_private\.weekly_settlement_summaries[\s\S]*ON CONFLICT DO NOTHING/
    );
    expect(sql).toContain('Agent Bill');
    const body =
      /FUNCTION smarter_private\.weekly_settlement_summary_body[\s\S]*?\$function\$([\s\S]*?)\$function\$/.exec(
        sql
      )?.[1] ?? '';
    expect(body).not.toMatch(/agents\s+a\b|display_name|username|full_name/);
  });

  it('marks a past-due unpaid credit bill overdue, and the schedule runs both', () => {
    const sql = file!.sql;
    const body =
      /FUNCTION smarter_private\.mark_overdue_credit_bills[\s\S]*?\$function\$([\s\S]*?)\$function\$/.exec(
        sql
      )?.[1] ?? '';
    expect(body).toMatch(/UPDATE public\.credit_invoices ci\s+SET status='overdue'/);
    expect(body).toMatch(/ci\.due_date < p_now/);
    expect(body).toMatch(/amount_remaining,0\) > 0\.005/);
    expect(body).toMatch(/SET status='overdue', overdue_at=COALESCE\(i\.overdue_at,p_now\)/);
    expect(sql).toMatch(
      /cron\.schedule\('weekly-close-check', '7,37 \* \* \* \*',[\s\S]*mark_overdue_credit_bills\(\)[\s\S]*weekly_close_tick\(\)/
    );
    // No later migration unschedules it.
    const later = corpus.filter((m) => m.name > FILE);
    for (const m of later) {
      expect(m.sql, m.name).not.toMatch(
        /jobname\s*=\s*'weekly-close-check'[\s\S]{0,40}unschedule|unschedule\('weekly-close-check'\)/
      );
    }
  });
});
