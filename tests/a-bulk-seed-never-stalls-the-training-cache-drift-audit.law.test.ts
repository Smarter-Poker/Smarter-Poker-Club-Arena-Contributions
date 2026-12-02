/**
 * A BULK SEED NEVER STALLS THE TRAINING CACHE DRIFT AUDIT (2026-12-02).
 *
 * Incident 0e59f080-2aa7-44c1-bb60-d477c0ee631c (/api/cron/training-cache-drift-audit):
 * After 41,940 SOLVER_EXACT rows were seeded (42,939 dirty rows), the nightly
 * audit timed out at 8.3-8.5 s ("canceling statement due to statement timeout")
 * because fn_training_cache_run_drift_audit(date) had:
 *   1. an unbounded `OR c.source_classification IN ('SOLVER_EXACT', ...)` full
 *      table scan bypassing the 32-shard rotation, and
 *   2. unbounded dirty-row scans in both `inspected` and `due` with no LIMIT.
 *
 * Migration 20261202102638 bounds dirty candidates (LIMIT 300) and shard
 * candidates (LIMIT 500) = max 800 rows per run, scopes `due` strictly to the
 * inspected `v_audited_qids`, and removes the unbounded solver full-scan bypass.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const MIGRATION = '20261202102638_training_cache_drift_audit_inspects_in_bounded_batches.sql';
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const sql = readFileSync(join(DIR, MIGRATION), 'utf8');

describe('a bulk seed never stalls the training cache drift audit', () => {
  it('pins exact pre-image and post-image hashes, probe, and live-proof', () => {
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).toContain("md5(v_def) IS DISTINCT FROM '9fc4f777b03f8a8d3e63bd2954e8da19'");
    expect(sql).toContain(
      "md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM 'ddbc9b4fb9cd8b0ad58a9a8adc833c18'"
    );
    expect(sql).toContain('-- @probe-for: public.fn_training_cache_run_drift_audit');
  });

  it('bounds both dirty and shard candidates and scopes counter reconciliation to v_audited_qids', () => {
    expect(sql).toContain('WITH dirty_candidates AS MATERIALIZED');
    expect(sql).toContain('LIMIT 300');
    expect(sql).toContain('shard_candidates AS MATERIALIZED');
    expect(sql).toContain('LIMIT 500');
    expect(sql).toContain('WHERE c.question_id = ANY(v_audited_qids)');
  });

  it('no later migration redefines fn_training_cache_run_drift_audit without bounded candidates', () => {
    const idx = files.indexOf(MIGRATION);
    expect(idx).toBeGreaterThanOrEqual(0);
    for (const f of files.slice(idx + 1)) {
      const body = readFileSync(join(DIR, f), 'utf8');
      if (
        /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_training_cache_run_drift_audit\b/i.test(body)
      ) {
        expect(body, `${f} redefines fn_training_cache_run_drift_audit without LIMIT`).toMatch(
          /\bLIMIT\s+\d+\b/i
        );
        expect(body, `${f} reintroduces unbounded solver full-scan bypass`).not.toMatch(
          /OR\s+c\.source_classification\s+IN\s*\(\s*'SOLVER_EXACT'/i
        );
      }
    }
  });
});
