/**
 * Native PostgreSQL 17 proof for 20261206005044_definer_exposure_copy_clean_and_cron_roster.sql:
 *
 *   1. Static contract: migration file itself carries zero banned dashes/emoji,
 *      keeps statement_timeout <= 8s, and both anon-definer manifests account
 *      for fn_staking_link_is_active and fn_staking_statement.
 *   2. Real PG17 pre-state: 8 unscoped browser-reachable definers and 6 banned
 *      literal checkmark lines across the 3 digest/proof functions.
 *   3. Verbatim migration execution closes the 3 zero-browser-caller definers,
 *      records the 5 reviewed browser-required definers, rewrites all 6 literal
 *      checkmark regexes to chr(9989), preserves exact runtime ~* matching for
 *      both checkmark-prefixed and RECOVERED messages, and satisfies the exact
 *      -- @live-proof: expression.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const MIGRATION_PATH = resolve(
  ROOT,
  'supabase/migrations/20261206005044_definer_exposure_copy_clean_and_cron_roster.sql'
);
const MIGRATION_SQL = readFileSync(MIGRATION_PATH, 'utf8');

function findPgBin(): string | null {
  for (const dir of [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/bin',
  ]) {
    try {
      execFileSync(join(dir, 'initdb'), ['--version'], { stdio: 'ignore' });
      return dir;
    } catch {
      // try next
    }
  }
  return null;
}

const PG_BIN = findPgBin();
const maybeDescribe = PG_BIN ? describe : describe.skip;

describe('20261206005044 static audit and manifest alignment', () => {
  it('migration contains zero literal banned dash or emoji characters and stays within install budget', () => {
    expect(MIGRATION_SQL).not.toMatch(/[\u2012\u2013\u2014\u2015]/);
    expect(MIGRATION_SQL).not.toMatch(/[\u{1F000}-\u{1FAFF}\u2728\u2B50\u2705\u274C]/u);
    expect(MIGRATION_SQL).toContain("SET LOCAL lock_timeout = '2s';");
    expect(MIGRATION_SQL).toContain("SET LOCAL statement_timeout = '8s';");
    expect(MIGRATION_SQL).toContain('-- @live-proof:');
  });

  it('both anon-definer security manifests account for the two staking share-link readers', () => {
    const anonManifest = JSON.parse(
      readFileSync(resolve(ROOT, 'docs/security/anon-executable-definers.json'), 'utf8')
    );
    const fns = new Set((anonManifest.allowed ?? []).map((e: { fn: string }) => e.fn));
    expect(fns.has('fn_staking_link_is_active(p_token uuid)')).toBe(true);
    expect(fns.has('fn_staking_statement(p_token uuid)')).toBe(true);

    const baseline = JSON.parse(
      readFileSync(resolve(ROOT, 'scripts/ci/definer-exposure-baseline.json'), 'utf8')
    );
    expect(typeof baseline.reviewedAnonReaders?.fn_staking_link_is_active).toBe('string');
    expect(typeof baseline.reviewedAnonReaders?.fn_staking_statement).toBe('string');
  });
});

maybeDescribe('20261206005044 definer exposure + copy clean (native PG17 proof)', () => {
  let tmpDir = '';
  let sockDir = '';
  let dataDir = '';
  let qSeq = 0;

  const psql = (sqlText: string): string => {
    const sqlFile = join(tmpDir, `q-${++qSeq}.sql`);
    writeFileSync(sqlFile, sqlText, 'utf8');
    try {
      return execFileSync(
        join(PG_BIN!, 'psql'),
        [
          '-q',
          '-h',
          sockDir,
          '-p',
          '5432',
          '-d',
          'postgres',
          '-v',
          'ON_ERROR_STOP=1',
          '-At',
          '-f',
          sqlFile,
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      ).trim();
    } catch (err: any) {
      throw new Error(`psql failed:\n${err?.stderr ?? err?.message ?? err}`);
    }
  };

  beforeAll(() => {
    const baseTmp =
      process.env.PG_SCRATCH_PARENT ||
      process.env.RUNNER_TEMP ||
      (existsSync('/Volumes/SmarterWork/agent-work/extreme-capacity')
        ? '/Volumes/SmarterWork/agent-work/extreme-capacity'
        : tmpdir());
    tmpDir = mkdtempSync(join(baseTmp, 'pg-definer-copy-'));
    sockDir = join(tmpDir, 's');
    dataDir = join(tmpDir, 'd');
    execFileSync('mkdir', ['-p', sockDir]);
    execFileSync(
      join(PG_BIN!, 'initdb'),
      ['-D', dataDir, '-A', 'trust', '--no-locale', '--no-sync', '--encoding=UTF8'],
      { stdio: 'ignore' }
    );
    execFileSync(
      join(PG_BIN!, 'pg_ctl'),
      [
        '-D',
        dataDir,
        '-o',
        `-k '${sockDir}' -c listen_addresses='' -F`,
        '-l',
        join(tmpDir, 'pg.log'),
        'start',
      ],
      { stdio: 'ignore' }
    );

    psql(`
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE service_role NOLOGIN;

      CREATE TABLE public.ca_browser_definer_allowlist (
        proname text PRIMARY KEY,
        reason text NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE FUNCTION public.fn_sp_announcement_reach(p_slug text)
      RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_catalog
      AS $$ SELECT jsonb_build_object('slug', p_slug) $$;

      CREATE FUNCTION public.ca_club_id_for_slug(p_slug text)
      RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
      AS $$ SELECT NULL::uuid $$;

      CREATE FUNCTION public.fn_ca_satellite_display_name(p_target_id uuid, p_target uuid)
      RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
      AS $$ SELECT 'sat' $$;

      CREATE FUNCTION public.fn_daily_window_policy()
      RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
      AS $$ SELECT '{}'::jsonb $$;

      CREATE FUNCTION public.fn_cash_game_waiting_counts(p_game_ids uuid[])
      RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
      AS $$ SELECT '{}'::jsonb $$;

      CREATE FUNCTION public.fn_kings_club_display_totals()
      RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
      AS $$ SELECT '{}'::jsonb $$;

      CREATE FUNCTION public.fn_staking_link_is_active(p_token uuid)
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
      AS $$ SELECT false $$;

      CREATE FUNCTION public.fn_staking_statement(p_token uuid)
      RETURNS TABLE(entry_date date) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
      AS $$ SELECT CURRENT_DATE WHERE false $$;

      GRANT EXECUTE ON FUNCTION public.fn_sp_announcement_reach(text) TO PUBLIC, anon, authenticated, service_role;
      GRANT EXECUTE ON FUNCTION public.ca_club_id_for_slug(text) TO PUBLIC, anon, authenticated, service_role;
      GRANT EXECUTE ON FUNCTION public.fn_ca_satellite_display_name(uuid, uuid) TO PUBLIC, anon, authenticated, service_role;
      GRANT EXECUTE ON FUNCTION public.fn_daily_window_policy() TO authenticated, service_role;
      GRANT EXECUTE ON FUNCTION public.fn_cash_game_waiting_counts(uuid[]) TO authenticated, service_role;
      GRANT EXECUTE ON FUNCTION public.fn_kings_club_display_totals() TO authenticated, service_role;
      GRANT EXECUTE ON FUNCTION public.fn_staking_link_is_active(uuid) TO anon, authenticated, service_role;
      GRANT EXECUTE ON FUNCTION public.fn_staking_statement(uuid) TO anon, authenticated, service_role;

      -- Build the 3 digest/proof stubs containing the exact literal checkmark regex via chr(9989)
      DO $seed$
      DECLARE
        pat text := '''(^' || chr(9989) || '|\\yRECOVERED\\y)''';
      BEGIN
        EXECUTE format($f$
          CREATE FUNCTION public.fn_sp_daily_metrics_compute(p_day date)
          RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
          AS $body$
          DECLARE max_degraded_run integer := 0;
          BEGIN
            RETURN max_degraded_run >= 0 AND (('a' ~* %s) OR ('b' ~* %s) OR ('c' ~* %s) OR (p_day::text ~* %s));
          END;
          $body$;
        $f$, pat, pat, pat, pat);

        EXECUTE format($f$
          CREATE FUNCTION public.fn_sp_digest_attention(p_day date, p_metrics jsonb)
          RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
          AS $body$
            SELECT COALESCE((p_metrics->>'max_degraded_run')::int, 0) >= 0
              AND (COALESCE(p_metrics->>'message', '') ~* %s);
          $body$;
        $f$, pat);

        EXECUTE format($f$
          CREATE FUNCTION public.fn_sp_original_alert_proof(p_id bigint)
          RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
          AS $body$
          DECLARE msg text := CASE WHEN p_id = 1 THEN chr(9989) || ' Resolved' WHEN p_id = 2 THEN 'RECOVERED' ELSE 'FIRING' END;
          BEGIN
            IF COALESCE(msg, '') ~* %s THEN RETURN true; END IF;
            RETURN false;
          END;
          $body$;
        $f$, pat);
      END $seed$;

      REVOKE ALL ON FUNCTION public.fn_sp_daily_metrics_compute(date) FROM PUBLIC, anon, authenticated;
      REVOKE ALL ON FUNCTION public.fn_sp_digest_attention(date, jsonb) FROM PUBLIC, anon, authenticated;
      REVOKE ALL ON FUNCTION public.fn_sp_original_alert_proof(bigint) FROM PUBLIC, anon, authenticated;
      GRANT EXECUTE ON FUNCTION public.fn_sp_daily_metrics_compute(date) TO service_role;
      GRANT EXECUTE ON FUNCTION public.fn_sp_digest_attention(date, jsonb) TO service_role;
      GRANT EXECUTE ON FUNCTION public.fn_sp_original_alert_proof(bigint) TO service_role;

      -- Exact production audit predicates
      CREATE FUNCTION public.fn_ca_browser_reachable_telemetry()
      RETURNS TABLE(proname text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
      AS $$
        SELECT p.proname::text
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.prosecdef
          AND (has_function_privilege('anon', p.oid, 'EXECUTE')
            OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
          AND p.proname NOT IN ('fn_ca_browser_reachable_telemetry', 'fn_ca_banned_copy_characters')
          AND NOT EXISTS (SELECT 1 FROM public.ca_browser_definer_allowlist a WHERE a.proname = p.proname)
        ORDER BY p.proname;
      $$;

      CREATE FUNCTION public.fn_ca_banned_copy_characters()
      RETURNS TABLE(kind text, object_name text, detail text)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_catalog
      AS $$
        WITH lines AS (
          SELECT p.proname, p.oid::regprocedure::text AS sig, l
          FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
          CROSS JOIN LATERAL unnest(string_to_array(p.prosrc, E'\\n')) AS l
          WHERE n.nspname = 'public' AND p.prokind = 'f'
            AND p.proname <> 'fn_ca_banned_copy_characters'
        )
        SELECT 'emoji'::text, sig, left(trim(l), 200)
        FROM lines
        WHERE strpos(l, chr(9989)) > 0;
      $$;

      REVOKE ALL ON FUNCTION public.fn_ca_browser_reachable_telemetry() FROM PUBLIC, anon, authenticated;
      REVOKE ALL ON FUNCTION public.fn_ca_banned_copy_characters() FROM PUBLIC, anon, authenticated;
      GRANT EXECUTE ON FUNCTION public.fn_ca_browser_reachable_telemetry() TO service_role;
      GRANT EXECUTE ON FUNCTION public.fn_ca_banned_copy_characters() TO service_role;
    `);
  }, 120_000);

  afterAll(() => {
    if (PG_BIN && dataDir && existsSync(dataDir)) {
      try {
        execFileSync(join(PG_BIN, 'pg_ctl'), ['-D', dataDir, '-m', 'immediate', 'stop'], {
          stdio: 'ignore',
        });
      } catch {
        // already stopped
      }
    }
    if (tmpDir && existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 60_000);

  it('closes the 3 definers, allowlists the 5 callers, removes all literal checkmarks, and preserves runtime regex behavior', () => {
    // Pre-state proves the fixtures reproduce the live failures before migration.
    expect(Number(psql('SELECT count(*) FROM public.fn_ca_browser_reachable_telemetry();'))).toBe(
      8
    );
    expect(Number(psql('SELECT count(*) FROM public.fn_ca_banned_copy_characters();'))).toBe(3);

    // Apply the exact migration file verbatim.
    psql(MIGRATION_SQL);

    // Post-state: both audits return zero findings.
    expect(Number(psql('SELECT count(*) FROM public.fn_ca_browser_reachable_telemetry();'))).toBe(
      0
    );
    expect(Number(psql('SELECT count(*) FROM public.fn_ca_banned_copy_characters();'))).toBe(0);

    // Runtime behavior of the rewritten regex is byte-for-byte preserved.
    expect(psql('SELECT public.fn_sp_original_alert_proof(1);')).toBe('t');
    expect(psql('SELECT public.fn_sp_original_alert_proof(2);')).toBe('t');
    expect(psql('SELECT public.fn_sp_original_alert_proof(3);')).toBe('f');
    expect(
      psql(
        "SELECT public.fn_sp_digest_attention(CURRENT_DATE, jsonb_build_object('message', chr(9989) || ' Resolved'));"
      )
    ).toBe('t');
    expect(
      psql(
        "SELECT public.fn_sp_digest_attention(CURRENT_DATE, jsonb_build_object('message', 'RECOVERED ok'));"
      )
    ).toBe('t');
    expect(
      psql(
        "SELECT public.fn_sp_digest_attention(CURRENT_DATE, jsonb_build_object('message', 'FIRING now'));"
      )
    ).toBe('f');

    // Exact -- @live-proof: expression evaluates to true.
    const proofMatch = MIGRATION_SQL.match(/^--\s*@live-proof:\s*(.+)$/m);
    expect(proofMatch).not.toBeNull();
    expect(psql(`SELECT ${proofMatch![1]};`)).toBe('t');
  });
});
