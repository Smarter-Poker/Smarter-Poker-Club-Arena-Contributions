/**
 * LAW: migration pre-image MD5 pins never collide with an earlier migration's post-image MD5.
 * ═══════════════════════════════════════════════════════════════════════════
 * When an earlier or concurrent migration in `supabase/migrations/` already
 * rewrites `schema.fn(args)` to post-image MD5 `Y`, a later migration
 * (>= 20261120000000) that still pins expected pre-image MD5 `X` (`X != Y`)
 * is guaranteed to fail with "pre-image drifted" on install. This law catches
 * those collisions statically before merge.
 */
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  PREIMAGE_COLLISION_CHECKED_FROM,
  checkMigrationsDir,
  findPreimageCollisions,
  isPreimageCollisionChecked,
  normalizeSignature,
} from '../scripts/ci/check-migration-preimage-collisions.mjs';

const MIGRATIONS_DIR = join(__dirname, '..', 'supabase', 'migrations');

const MD5_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const MD5_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const MD5_C = 'cccccccccccccccccccccccccccccccc';

describe('migration pre-image MD5 freshness check', () => {
  it('flags a collision when an earlier VALUES substitution produces post-image Y != X', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261119181500_earlier.sql',
        sql: `
          DO $subs$
          BEGIN
            FOR r IN SELECT * FROM (VALUES
              ('public.fn_sample(uuid)', '${MD5_A}', '${MD5_B}', ARRAY[$o$old$o$], ARRAY[$n$new$n$])
            ) AS t(sig, pre_md5, post_md5, olds, news) LOOP NULL; END LOOP;
          END $subs$;
        `,
      },
      {
        file: 'supabase/migrations/20261120120000_stale_pin.sql',
        sql: `
          DO $subs$
          BEGIN
            FOR r IN SELECT * FROM (VALUES
              ('public.fn_sample(uuid)', '${MD5_A}', '${MD5_C}', ARRAY[$o$old$o$], ARRAY[$n$newer$n$])
            ) AS t(sig, pre_md5, post_md5, olds, news) LOOP NULL; END LOOP;
          END $subs$;
        `,
      },
    ];

    const collisions = findPreimageCollisions(migrations);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({
      file: 'supabase/migrations/20261120120000_stale_pin.sql',
      signature: 'public.fn_sample(uuid)',
      expectedPreMd5: MD5_A,
      earlierFile: 'supabase/migrations/20261119181500_earlier.sql',
      earlierPostMd5: MD5_B,
    });
  });

  it('flags a collision when an earlier @live-proof / DO $post$ produces Y != X for a direct md5 pin', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261120010000_first.sql',
        sql: `
          -- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_direct(uuid, timestamp with time zone)'::regprocedure)) = '${MD5_B}')
          DO $pins$
          BEGIN
            IF md5(pg_get_functiondef('public.fn_direct(uuid, timestamp with time zone)'::regprocedure))
                 IS DISTINCT FROM '${MD5_A}' THEN
              RAISE EXCEPTION 'pre-image drifted';
            END IF;
          END $pins$;
        `,
      },
      {
        file: 'supabase/migrations/20261120020000_second_stale.sql',
        sql: `
          DO $pins$
          BEGIN
            IF md5(pg_get_functiondef(to_regprocedure('public.fn_direct(uuid, timestamptz)')))
                 IS DISTINCT FROM '${MD5_A}' THEN
              RAISE EXCEPTION 'pre-image drifted';
            END IF;
          END $pins$;
        `,
      },
    ];

    const collisions = findPreimageCollisions(migrations);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({
      file: 'supabase/migrations/20261120020000_second_stale.sql',
      expectedPreMd5: MD5_A,
      earlierFile: 'supabase/migrations/20261120010000_first.sql',
      earlierPostMd5: MD5_B,
    });
  });

  it('reads the catalog-row spelling of @live-proof (the newest image of a function wins)', () => {
    // 20261118024233 on main declares its result this way. Until 2026-11-22 the
    // analyzer skipped it, kept the older image as current, and refused a
    // correct later pin (PR #11775, incident 9408cfd4).
    const rowProof = (md5: string) =>
      `-- @live-proof: (SELECT md5(pg_get_functiondef(oid))='${md5}' AND prosecdef FROM pg_proc WHERE oid='public.fn_row(uuid,timestamptz)'::regprocedure)`;
    const pin = (md5: string) => `
      DO $before$
      BEGIN
        IF md5(pg_get_functiondef('public.fn_row(uuid,timestamptz)'::regprocedure)) <> '${md5}' THEN
          RAISE EXCEPTION 'changed';
        END IF;
      END
      $before$;`;
    const first = {
      file: 'supabase/migrations/20261118010000_first.sql',
      sql: `-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_row(uuid,timestamptz)'::regprocedure)) = '${MD5_A}')`,
    };
    const second = {
      file: 'supabase/migrations/20261118020000_second.sql',
      sql: rowProof(MD5_B) + pin(MD5_A),
    };

    expect(
      findPreimageCollisions([
        first,
        second,
        {
          file: 'supabase/migrations/20261122010000_current.sql',
          sql: rowProof(MD5_C) + pin(MD5_B),
        },
      ])
    ).toEqual([]);

    const stale = findPreimageCollisions([
      first,
      second,
      { file: 'supabase/migrations/20261122010000_stale.sql', sql: pin(MD5_A) },
    ]);
    expect(stale).toHaveLength(1);
    expect(stale[0]).toMatchObject({
      expectedPreMd5: MD5_A,
      earlierFile: 'supabase/migrations/20261118020000_second.sql',
      earlierPostMd5: MD5_B,
    });
  });

  it('passes clean chaining when the later migration pins post-image Y from the earlier migration', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261120010000_first.sql',
        sql: `
          DO $subs$
          BEGIN
            FOR r IN SELECT * FROM (VALUES
              ('public.fn_chained(uuid)', '${MD5_A}', '${MD5_B}', ARRAY[$o$a$o$], ARRAY[$n$b$n$])
            ) AS t(sig, pre_md5, post_md5, olds, news) LOOP NULL; END LOOP;
          END $subs$;
        `,
      },
      {
        file: 'supabase/migrations/20261120020000_second_chained.sql',
        sql: `
          DO $subs$
          BEGIN
            FOR r IN SELECT * FROM (VALUES
              ('public.fn_chained(uuid)', '${MD5_B}', '${MD5_C}', ARRAY[$o$b$o$], ARRAY[$n$c$n$])
            ) AS t(sig, pre_md5, post_md5, olds, news) LOOP NULL; END LOOP;
          END $subs$;
        `,
      },
    ];

    expect(findPreimageCollisions(migrations)).toEqual([]);
  });

  it('passes when the later migration explicitly accepts Y via NOT IN (...)', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261120010000_first.sql',
        sql: `
          -- @live-proof: md5(pg_get_functiondef('public.fn_multi(uuid)'::regprocedure)) = '${MD5_B}'
          SELECT 1;
        `,
      },
      {
        file: 'supabase/migrations/20261120020000_accepts_both.sql',
        sql: `
          DO $pins$
          BEGIN
            IF md5(pg_get_functiondef('public.fn_multi(uuid)'::regprocedure))
                 NOT IN ('${MD5_A}', '${MD5_B}') THEN
              RAISE EXCEPTION 'pre-image drifted';
            END IF;
          END $pins$;
        `,
      },
    ];

    expect(findPreimageCollisions(migrations)).toEqual([]);
  });

  it('normalizes regprocedure type aliases and checks timestamp boundary >= 20261120000000', () => {
    expect(PREIMAGE_COLLISION_CHECKED_FROM).toBe('20261120000000');
    expect(isPreimageCollisionChecked('20261119235959_old.sql')).toBe(false);
    expect(isPreimageCollisionChecked('20261120000000_new.sql')).toBe(true);
    expect(normalizeSignature('public.fn_x(uuid, timestamptz, int4)')).toBe(
      normalizeSignature('public.fn_x(uuid, timestamp with time zone, integer)')
    );
  });

  it('clears a stale post-image when an intervening migration redefines the function without pinning a new post-image', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261119100000_pinned.sql',
        sql: `-- @live-proof: md5(pg_get_functiondef('public.fn_redef(date)'::regprocedure)) = '${MD5_A}'`,
      },
      {
        file: 'supabase/migrations/20261119173316_unpinned_redef.sql',
        sql: `CREATE OR REPLACE FUNCTION public.fn_redef(p_day date) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RETURN '{}'::jsonb; END; $$;`,
      },
      {
        file: 'supabase/migrations/20261124152017_later_live_pin.sql',
        sql: `
          DO $pins$
          BEGIN
            IF md5(pg_get_functiondef('public.fn_redef(date)'::regprocedure)) IS DISTINCT FROM '${MD5_B}' THEN
              RAISE EXCEPTION 'pre-image drifted';
            END IF;
          END $pins$;
        `,
      },
    ];

    expect(findPreimageCollisions(migrations)).toEqual([]);
  });

  it('preserves collision tracking on sibling overloads when a different overload is redefined unpinned', () => {
    const migrations = [
      {
        file: 'supabase/migrations/20261119100000_pinned_overload_1.sql',
        sql: `-- @live-proof: md5(pg_get_functiondef('public.fn_overloaded(uuid)'::regprocedure)) = '${MD5_B}'`,
      },
      {
        file: 'supabase/migrations/20261119173316_unpinned_overload_2.sql',
        sql: `CREATE OR REPLACE FUNCTION public.fn_overloaded(p_id uuid, p_note text DEFAULT 'a,b', OUT o_ok boolean) RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN o_ok := true; END; $$;`,
      },
      {
        file: 'supabase/migrations/20261124152017_stale_overload_1.sql',
        sql: `
          DO $pins$
          BEGIN
            IF md5(pg_get_functiondef('public.fn_overloaded(uuid)'::regprocedure)) IS DISTINCT FROM '${MD5_A}' THEN
              RAISE EXCEPTION 'pre-image drifted';
            END IF;
          END $pins$;
        `,
      },
    ];

    const collisions = findPreimageCollisions(migrations);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({
      signature: 'public.fn_overloaded(uuid)',
      expectedPreMd5: MD5_A,
      earlierPostMd5: MD5_B,
    });
  });

  it('uses the exact November 24 reader post-image only for its witnessed source and overload', () => {
    const filename = '20261124010800_weekly_club_statement_reads_gross_original_rake.sql';
    const prior = {
      file: `supabase/migrations/${filename}`,
      sql: readFileSync(join(MIGRATIONS_DIR, filename), 'utf8'),
    };
    const reader = 'public.fn_club_weekly_accounting_summary(uuid)';
    const sibling = 'public.fn_club_weekly_accounting_summary(uuid,text)';
    const other = 'public.fn_other(uuid)';
    const stale = '0b5f87114dd95cb3f2b9802f20a564ec';
    const current = '8c6bdafffa86fb6efaebb1613e6cd19a';
    const proof = (sig: string, md5: string) =>
      `-- @live-proof: md5(pg_get_functiondef('${sig}'::regprocedure)) = '${md5}'`;
    const baseline = {
      file: 'supabase/migrations/20261108000000_initial.sql',
      sql: [proof(reader, stale), proof(sibling, MD5_A), proof(other, MD5_B)].join('\n'),
    };
    const collisions = (sig: string, md5: string) =>
      findPreimageCollisions([
        baseline,
        prior,
        {
          file: 'supabase/migrations/20261207000000_pin.sql',
          sql: `DO $$ BEGIN IF md5(pg_get_functiondef('${sig}'::regprocedure)) <> '${md5}' THEN RAISE EXCEPTION 'drift'; END IF; END $$;`,
        },
      ]);
    expect(collisions(reader, current)).toEqual([]);
    expect(collisions(reader, stale)).toMatchObject([{ earlierPostMd5: current }]);
    expect(collisions(sibling, current)).toMatchObject([{ earlierPostMd5: MD5_A }]);
    expect(collisions(other, current)).toMatchObject([{ earlierPostMd5: MD5_B }]);
    expect(() => findPreimageCollisions([{ ...prior, sql: prior.sql + '\n' }])).toThrow(
      'Cannot use native post-image proof for changed source'
    );
  });

  it('all existing migrations >= 20261120000000 in supabase/migrations have zero pre-image collisions', () => {
    const { checkedCount, collisions } = checkMigrationsDir(MIGRATIONS_DIR);
    expect(checkedCount).toBeGreaterThan(0);
    expect(collisions).toEqual([]);
  });
});
