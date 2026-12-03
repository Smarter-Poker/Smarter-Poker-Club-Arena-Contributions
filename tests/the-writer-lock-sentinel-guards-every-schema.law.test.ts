/**
 * LAW: THE WRITER LOCK SENTINEL GUARDS EVERY SCHEMA AND ENDS AN IDLE HOLDER
 * (2026-12-02, incidents 77e30480, 84a55549, 153d749a, 816b36a9).
 *
 * At 22:40:25 UTC a direct postgres session probed a migration draft against
 * production in one transaction: DROP/CREATE TRIGGER on
 * smarter_private.hand_submission_dispositions, then a 35 s verification
 * query with the ACCESS EXCLUSIVE lock still held. Every hand save
 * (fn_f06_retain_hand_continuation reads that table) queued for 38 s, 63
 * table engines fenced themselves and three events froze for twenty minutes.
 *
 * The sentinel that exists to end such a session inside 15 s read
 * `n.nspname = 'public'`, so it never looked at smarter_private. And it only
 * ever cancelled, which a holder idle in transaction ignores.
 *
 * What this pins, on the newest migration that defines the sentinel:
 *   1. the guarded relations are chosen by who owns the schema (every schema
 *      of this project, present and future), never by a schema name;
 *   2. a holder idle in transaction is terminated, an active one cancelled;
 *   3. the 2026-10-22 contract is otherwise intact: the four writer-blocking
 *      modes, the authenticator / non-client / self exemptions, nobody
 *      blocked means nobody touched, every signal recorded and raised;
 *   4. the 5 s job and its 15 s ceiling are not rescheduled.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const DEFINES = /CREATE (?:OR REPLACE )?FUNCTION public\.fn_ca_writer_lock_sentinel\(/;
const defining = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort()
  .filter((f) => DEFINES.test(readFileSync(resolve(DIR, f), 'utf8')));
const LATEST = defining[defining.length - 1];
const MIG = readFileSync(resolve(DIR, LATEST), 'utf8');
const code = MIG.replace(/--[^\n]*/g, ' ');
const body = code.slice(code.search(DEFINES), code.indexOf('$function$;'));

describe('the writer lock sentinel guards every schema and ends an idle holder', () => {
  it('the newest definition is at or after the every-schema migration, in one transaction', () => {
    expect(LATEST >= '20261202').toBe(true);
    expect(defining.length).toBeGreaterThanOrEqual(2);
    expect(MIG.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(MIG.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(body.length).toBeGreaterThan(1000);
  });

  it('chooses the guarded relations by schema owner, never by schema name', () => {
    expect(body).toContain("pg_catalog.pg_has_role('postgres', n.nspowner, 'MEMBER')");
    expect(body).not.toMatch(/n\.nspname\s*(=|IN\b|<>|NOT IN\b|~|LIKE\b)/i);
    expect(body).toContain("c.relpersistence = 'p'");
  });

  it('terminates a holder that is idle in transaction and cancels an active one', () => {
    expect(body).toContain("COALESCE(a.state, '') LIKE 'idle in transaction%' AS idle_in_xact");
    expect(body).toMatch(
      /IF v_sent = 'terminated' THEN\s*v_ok := pg_catalog\.pg_terminate_backend\(r\.pid\);\s*ELSE\s*v_ok := pg_catalog\.pg_cancel_backend\(r\.pid\);\s*END IF;/
    );
    expect(body).toContain(
      "v_sent := CASE WHEN r.idle_in_xact AND NOT r.waiting THEN 'terminated' ELSE 'cancelled' END;"
    );
  });

  it('keeps the 2026-10-22 contract', () => {
    expect(body).toContain(
      "l.mode IN ('ShareLock','ShareRowExclusiveLock','ExclusiveLock','AccessExclusiveLock')"
    );
    expect(body).toContain("a.usename IS DISTINCT FROM 'authenticator'");
    expect(body).toContain("a.backend_type = 'client backend'");
    expect(body).toContain('a.pid <> pg_backend_pid()');
    expect(body).toContain('a.xact_start < now() - v_max');
    expect(body).toContain('CONTINUE WHEN NOT r.waiting AND v_blk = 0;');
    expect(body).toContain('INSERT INTO public.ca_writer_lock_sentinel_cancels');
    expect(body).toContain("'fn_ca_writer_lock_sentinel'");
    expect(body).toContain('GREATEST(COALESCE(p_max_xact_seconds, 15), 5)');
  });

  it('does not reschedule the 5 second job', () => {
    for (const f of defining.slice(1)) {
      const sql = readFileSync(resolve(DIR, f), 'utf8').replace(/--[^\n]*/g, ' ');
      expect(sql, f).not.toMatch(/cron\.(schedule|unschedule|alter_job)\(/);
    }
    const first = readFileSync(resolve(DIR, defining[0]), 'utf8');
    expect(first).toMatch(
      /cron\.schedule\('ca-writer-lock-sentinel-5s', '5 seconds',\s*\$job\$SELECT public\.fn_ca_writer_lock_sentinel\(15\)\$job\$\)/
    );
  });
});
