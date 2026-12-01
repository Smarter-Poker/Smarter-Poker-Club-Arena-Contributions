/**
 * LAW: A LOCK QUEUE NEVER STALLS THE SCHEMA CACHE, AN INTERNAL ERROR NEVER
 * STRANDS A RAKE, AND A CERTIFICATION CLUB NEVER BLOCKS THE WEEKLY CLOSE
 * (2026-11-30, migration 20261130132056).
 *
 * 03:22 Chicago, 2026-11-30: the hourly union inventory precompute ran an
 * unbounded TRUNCATE, queued ACCESS EXCLUSIVE behind the Monday weekly books
 * for 178 s, and every reader behind it - PostgREST's schema cache included -
 * stalled. 18,570 PGRST002 in three minutes; a hand exhausted its retries,
 * seven settlements blocked, the horse policy and the pager went dark.
 * 02:06 Chicago: a 0.09 rake was held terminal for a plpgsql_check internal
 * error (XX000) and, its feeder table closed, could never be asked again.
 * 04:35 Chicago: three certification clubs' weekly statements had no
 * deliverable people of record and failed the weekly club accounting.
 *
 * What this pins:
 *   1. Small staging tables clear without ACCESS EXCLUSIVE. The large
 *      snapshot resets with NOWAIT in a phase that returns through every
 *      existing weekly caller; populate requires that reset to commit first.
 *   2. XX000 is retried a bounded number of times by both bankers, and
 *      bank_refusal_is_transient itself is not widened.
 *   3. The re-ask after a money-law change reaches held obligations of closed
 *      tables, through the same banker, with no timer or sweeper.
 *   4. Only a statement with both parties made entirely of reserved
 *      certification identities is record-only; any other empty party refuses.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const DIR = join(resolve(__dirname, '..'), 'supabase/migrations');
const LAW = '20261130132056_a_lock_queue_never_stalls_the_schema_cache_and_an_internal_e.sql';
const sql = readFileSync(join(DIR, LAW), 'utf8');
const PROJECTION = '20261130214012_closed_table_held_obligations_rejoin_the_projection_pass.sql';
const projection = readFileSync(join(DIR, PROJECTION), 'utf8');

/** Strip SQL line comments so a commented example never satisfies or trips a pin. */
const code = (text: string) => text.replace(/--[^\n]*/g, '');

describe('a lock queue never stalls the schema cache', () => {
  it('the lock helper never queues and never changes the caller timeout', () => {
    const start = sql.indexOf(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_try_lock_for_truncate'
    );
    expect(start).toBeGreaterThan(0);
    const body = sql.slice(start, sql.indexOf('$function$;', start));
    expect(body).toContain('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE NOWAIT');
    expect(body).toContain('WHEN lock_not_available THEN');
    expect(body).not.toContain('set_config');
    expect(body.match(/EXECUTE format\(/g)?.length).toBe(1);
  });

  it('staging never retains an exclusive cleanup lock through later computation', () => {
    const news = [...code(sql).matchAll(/\$n\$([\s\S]*?)\$n\$/g)].map((m) => m[1]);
    expect(news.filter((n) => /TRUNCATE\s+public\./.test(n))).toEqual([]);
    for (const table of ['layers', 'layer_rows', 'layer_issues']) {
      expect(
        news.filter((n) =>
          n.includes(`DELETE FROM public.union_pnl_inventory_seal_${table} WHERE true;`)
        )
      ).toHaveLength(2);
    }
  });

  it('the large snapshot resets only in a separate phase and preserves active work', () => {
    const start = sql.indexOf(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_union_pnl_inventory_snapshot_prepare'
    );
    const body = sql.slice(start, sql.indexOf('$function$;', start));
    expect(body).toContain("RETURN 'snapshot_cache_commit_required'");
    expect(body).toContain("RAISE EXCEPTION 'inventory_snapshot_has_unsealed_boundary'");
    expect(body).toContain('fn_try_lock_for_truncate');
    expect(body).toMatch(
      /TRUNCATE public\.union_pnl_inventory_seal_snapshot_head,public\.union_pnl_inventory_seal_snapshot;[\s\S]*RETURN 'snapshot_cache_reset';/
    );
    expect(
      code(sql).match(
        /v_snapshot_stage:=smarter_private\.fn_union_pnl_inventory_snapshot_prepare\(p_at\)/g
      )
    ).toHaveLength(2);
    expect(code(sql)).toContain("RAISE EXCEPTION 'inventory_snapshot_reset_must_commit'");
    expect(code(sql)).toContain("RAISE EXCEPTION 'inventory_snapshot_cache_not_empty'");
    expect(code(sql)).not.toMatch(/DELETE FROM public\.union_pnl_inventory_seal_snapshot\b/);
  });

  it('no later migration adds an unbounded TRUNCATE of a public table to a function', () => {
    const later = readdirSync(DIR)
      .filter((f) => f.endsWith('.sql') && f > LAW)
      .sort();
    for (const f of later) {
      const text = code(readFileSync(join(DIR, f), 'utf8'));
      if (!/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION/i.test(text)) continue;
      for (const m of text.matchAll(/TRUNCATE\s+(TABLE\s+)?public\./gi)) {
        const before = text.slice(Math.max(0, m.index! - 1200), m.index);
        expect(
          /fn_try_lock_for_truncate|lock_timeout/.test(before),
          `${f}: a TRUNCATE of a public table inside a function queues ACCESS EXCLUSIVE ` +
            'in front of every reader; take it through smarter_private.fn_try_lock_for_truncate'
        ).toBe(true);
      }
    }
  });
});

describe('the incident branches execute in native PostgreSQL qualification', () => {
  it('the required accounting matrix executes and retains the complete proof', () => {
    const workflow = readFileSync(join(DIR, '../../.github/workflows/ci.yml'), 'utf8');
    const harness = readFileSync(
      join(DIR, '../../scripts/ci/test-nov30-incident-recovery-postgres.py'),
      'utf8'
    );
    const manifest = readFileSync(
      join(DIR, '../../scripts/ci/accounting-harness-reads.json'),
      'utf8'
    );
    expect(workflow).toContain('python3 -B scripts/ci/test-nov30-incident-recovery-postgres.py');
    expect(workflow).toContain('steps.nov30_incident_recovery.outcome');
    for (const path of [
      LAW,
      PROJECTION,
      'live-definitions.json',
      'inventory-callers.json',
      'schema.sql',
      'lifecycle-metadata.json',
    ]) {
      expect(harness).toContain(path);
      expect(manifest).toContain(path);
    }
    for (const behavior of [
      'banking(before=True)',
      'banking(before=False)',
      'concurrent_banking()',
      'accounting(before=True)',
      'accounting(before=False)',
      'closed_projection(before=True)',
      'closed_projection(before=False)',
      'staging_readers(before=True)',
      'staging_readers(before=False)',
      'snapshot_readers(before=True)',
      'snapshot_readers(before=False)',
      'snapshot_boundaries()',
    ]) {
      expect(harness).toContain(behavior);
    }
  });
});

describe('an internal error never strands a rake', () => {
  it('XX000 is retried a bounded number of times, and only XX000', () => {
    const start = sql.indexOf(
      'CREATE OR REPLACE FUNCTION smarter_private.bank_refusal_is_retryable_internal'
    );
    expect(start).toBeGreaterThan(0);
    const body = code(sql.slice(start, sql.indexOf('$function$;', start)));
    expect(body).toContain("p_sqlstate = 'XX000'");
    expect(body).toMatch(/COALESCE\(p_attempts, 0\) < 5/);
    for (const s of ["'23", "'22", "'42", "'P0"]) expect(body).not.toContain(s);
  });

  it('both bankers use it, and the shared transient classifier is not widened', () => {
    expect(sql).toContain(
      "('public.fn_ca_bank_pending_cash_rake(uuid)',\n     $o$  IF smarter_private.bank_refusal_is_transient(v_state) THEN$o$"
    );
    expect(sql).toContain("('public.fn_ca_bank_pending_hand_obligations(uuid)'");
    expect(code(sql).match(/bank_refusal_is_retryable_internal\(v_state,/g)?.length).toBe(2);
    expect(sql).not.toMatch(
      /CREATE OR REPLACE FUNCTION smarter_private\.bank_refusal_is_transient/
    );
  });

  it('a held obligation on a closed table is re-asked by the code change, not a timer', () => {
    const closed = code(projection).match(
      /NOT EXISTS \(SELECT 1 FROM public\.tables t WHERE t\.id = (rp|bp)\.table_id AND t\.status IS DISTINCT FROM 'closed'\)/g
    );
    expect(closed?.length).toBe(2);
    expect(sql + projection).not.toMatch(/cron\.schedule/);
    expect(sql).not.toContain('public.fn_project_hand_side_effects(uuid)');
  });
});

describe('a certification club never blocks the weekly close', () => {
  it('record-only applies only when every person of record is a certification identity', () => {
    const start = sql.indexOf(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_accounting_party_is_certification_only'
    );
    const body = code(sql.slice(start, sql.indexOf('$function$;', start)));
    expect(body).toContain('SELECT EXISTS (SELECT 1 FROM raw)');
    expect(body).toContain('NOT public.fn_ca_reserved_certification_identity(r.id)');
    expect(body).toContain("p.status IS DISTINCT FROM 'deleted'");
  });

  it('both parties must be certification-only and every other missing audience still refuses', () => {
    const start = sql.indexOf('$n$ /* A CERTIFICATION-ONLY STATEMENT');
    expect(start).toBeGreaterThan(0);
    const body = code(sql.slice(start, sql.indexOf('$n$)', start)));
    expect(body).toMatch(
      /IF COALESCE\(cardinality\(issuer_users\),0\)=0 AND COALESCE\(cardinality\(recipient_users\),0\)=0\s+AND smarter_private\.fn_accounting_party_is_certification_only\(inv\.from_entity_type,issuer_id\)\s+AND smarter_private\.fn_accounting_party_is_certification_only\(inv\.to_entity_type,recipient_id\) THEN/
    );
    expect(body).toMatch(
      /END IF;\s+IF COALESCE\(cardinality\(issuer_users\),0\)=0 OR COALESCE\(cardinality\(recipient_users\),0\)=0\s+THEN RAISE EXCEPTION 'accounting_invoice_recipient_missing'/
    );
  });
});
