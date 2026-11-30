/**
 * LAW: THE WEEKLY PAYOUT BOOKS AT THE FIRST MINUTE AFTER THE 04:00 RESET
 * (2026-11-30, Monday payout due 04:00 Chicago, booked 04:17).
 *
 * Every book was prepared by 02:47 and certified by 03:37, yet from 04:06 the
 * booking lost the union book's key every minute: job 528 and the four
 * weekly-prep-shard jobs start together, spend the same ~1.4 s on
 * weekly_payout_scope_plan, and reach the union at the same instant, where
 * the shards kept refreshing, sweeping and republishing a book that had
 * nothing left to prepare. A single try-lock lost, the refusal was swallowed,
 * and nothing alerted. The shards now stand aside from prepared books, the
 * booking waits a few seconds for a busy key instead of losing the minute,
 * every left-out book carries its reason, and two alerts fire at the reset.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SQL = readFileSync(
  resolve(process.cwd(), 'supabase/migrations/20261130132634_weekly_payout_books_at_the_reset.sql'),
  'utf8'
);

describe('the weekly payout books at the reset (2026-11-30)', () => {
  it('is one transaction with timeouts, pinned preimages and a live proof', () => {
    expect(SQL.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(SQL.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(SQL).toContain("SET LOCAL lock_timeout = '5s';");
    expect(SQL).toContain("SET LOCAL statement_timeout = '10s';");
    expect(SQL).toMatch(/^-- @live-proof: /m);
    expect(SQL).not.toMatch(/@install-window/);
    for (const pin of [
      'c14b5c71d91f0119865cf0f64300f55e', // weekly_prep_shard
      '92fdeabcb6e44cb9b216446c60798774', // weekly_payout_next_round
      '59496ce422e881212b1474fcddd003f3', // weekly_payout_readiness_check
    ]) {
      expect(SQL).toContain(`'${pin}'`);
    }
    expect(SQL).toContain('IF k <> 1 THEN');
    expect(SQL).toContain("pg_get_functiondef(targets[i]::regprocedure) <> p");
    expect(SQL).toContain('IF m2 IS DISTINCT FROM m');
  });

  it('the preparation shards stand aside from a book whose plans are prepared, before recording a run', () => {
    const shard = SQL.indexOf(' SELECT COALESCE(jsonb_agg(x ORDER BY o)');
    expect(shard).toBeGreaterThan(0);
    const filter = SQL.slice(shard, SQL.indexOf('INSERT INTO smarter_private.weekly_prep_shard_runs$r$', shard));
    expect(filter).toContain(
      "WHERE smarter_private.weekly_prepared_payout_plans(x->>'kind',(x->>'id')::uuid,(x->>'period_start')::timestamptz,(x->>'period_end')::timestamptz) IS NOT TRUE;"
    );
    expect(filter).toContain('IF plan IS NULL OR jsonb_array_length(plan)=0 THEN RETURN; END IF;');
    // The filter takes no key of its own.
    expect(filter).not.toMatch(/advisory/);
  });

  it('the booking waits briefly for a busy key, with try-locks only, then proves the plans as before', () => {
    expect(SQL).toContain('FOR tries IN 1..80 LOOP');
    expect(SQL).toContain("EXIT WHEN pg_try_advisory_xact_lock(hashtextextended('union-accounting-scheduler',0));");
    expect(SQL).toContain("IF tries=80 THEN RETURN jsonb_build_object('stage','scheduler_busy'); END IF;");
    expect(SQL).toContain('FOR tries IN 1..40 LOOP');
    expect(SQL.match(/PERFORM pg_sleep\(0\.25\);/g)).toHaveLength(2);
    // The book key is the very key weekly_lock_prepared_payout takes.
    expect(SQL).toContain(
      "got:=pg_try_advisory_xact_lock(hashtextextended(CASE WHEN item->>'kind'='union' THEN 'union-accounting:' ELSE 'club-accounting:' END\n       ||((item->>'id')::uuid)::text||':'||extract(epoch FROM (item->>'period_start')::timestamptz)::text||':'||extract(epoch FROM (item->>'period_end')::timestamptz)::text,0));"
    );
    expect(SQL).toContain(
      "IF NOT got OR NOT smarter_private.weekly_lock_prepared_payout(item->>'kind',(item->>'id')::uuid,(item->>'period_start')::timestamptz,(item->>'period_end')::timestamptz) THEN"
    );
    // No blocking advisory lock is introduced anywhere in the rewrite.
    expect(SQL).not.toMatch(/pg_advisory_xact_lock\(/);
    expect(SQL).not.toMatch(/pg_advisory_lock\(/);
  });

  it('a book left out of a booking tick carries its reason instead of being swallowed', () => {
    const repls = SQL.slice(SQL.indexOf('repls := ARRAY['));
    expect(repls).not.toContain('EXCEPTION WHEN OTHERS THEN NULL;\n   END;\n  END LOOP;');
    expect(repls).toContain("'reason',CASE WHEN got THEN 'plans_not_prepared' ELSE 'scope_lock_busy' END");
    expect(repls).toContain("'reason',CASE WHEN pending THEN 'close_windows_pending' ELSE 'preparation_refused' END");
    expect(repls).toContain("'reason','error','sqlstate',SQLSTATE,'error',left(SQLERRM,300)");
    expect(repls).toContain(
      "RETURN jsonb_build_object('stage','rounds_waiting_for_preparation','ready',ready,'owed',plan,'waiting',why);"
    );
  });

  it('alerts five minutes after the payout time and resolves on booking', () => {
    expect(SQL).toContain("IF n>=due+interval '5 minutes' THEN");
    expect(SQL).toContain("'not-booked-after-reset:'||e::text,'WeeklyPayoutNotBookedAfterReset','firing','critical'");
    expect(SQL).toContain(
      "OR (n>=due+interval '5 minutes' AND n<due+interval '10 minutes'\n     AND NOT EXISTS(SELECT FROM public.weekly_accounting_payout_pauses p WHERE p.period_end=e AND p.instance_id='weekly-payout-rounds'))) THEN RETURN NULL; END IF;"
    );
    expect(SQL).toContain(
      "CASE WHEN n<due THEN 'not-ready-at-0330:' ELSE 'not-ready-at-0405:' END||e::text,CASE WHEN n<due THEN 'WeeklyPayoutNotReadyHalfHourBefore' ELSE 'WeeklyPayoutNotReadyAtReset' END"
    );
    expect(SQL).toContain(
      "ev.event_key IN('not-booked-after-reset:'||e::text,'not-ready-at-0405:'||e::text) AND ev.status='firing';"
    );
  });
});
