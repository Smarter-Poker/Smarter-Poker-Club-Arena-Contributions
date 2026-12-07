/**
 * LAW: A TABLE ONLY THE ENGINE READ IS NOT PUBLISHED TO REALTIME (2026-12-07).
 *
 * Realtime decodes every change to every table in the supabase_realtime
 * publication whether or not anything subscribes to it. cash_cluster_events
 * was 67 million inserts and 40.7 million retention deletes of that stream
 * (2026-10-04 to 2026-12-07) and its one reader, the engine, moved to a
 * private broadcast on 2026-12-05. This law keeps the table out of the
 * publication, keeps a browser from subscribing to it, and keeps the engine's
 * database fallback behind its switch, compiled off, because a subscription to
 * an unpublished table reports SUBSCRIBED and delivers nothing.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const MIGRATIONS = path.join(ROOT, 'supabase', 'migrations');
const DROP = '20261207164003_a_table_only_the_engine_read_leaves_the_realtime_publication.sql';
const sqlOnly = (sql: string) => sql.replace(/--[^\n]*/g, '');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name)) out.push(p);
  }
  return out;
}

describe('a table only the engine read is not published', () => {
  const sql = sqlOnly(read(`supabase/migrations/${DROP}`));

  it('the migration removes exactly one member and never replaces the list', () => {
    const drops = [
      ...sql.matchAll(/ALTER\s+PUBLICATION\s+supabase_realtime\s+([A-Z ]+?)\s+public\.(\w+)/g),
    ];
    expect(drops.map((m) => [m[1].trim(), m[2]])).toEqual([['DROP TABLE', 'cash_cluster_events']]);
    expect(sql).not.toMatch(/SET\s+TABLE/i);
    expect(sql).toContain("array_remove(v_before, 'public.cash_cluster_events')");
    expect(sql.match(/\bBEGIN;/g)).toHaveLength(1);
    expect(sql.match(/\bCOMMIT;/g)).toHaveLength(1);
    expect(sql).toMatch(/SET LOCAL lock_timeout = '1s'/);
  });

  it('it refuses unless the broadcast that replaced the publication is in place and no engine is on the fallback', () => {
    expect(sql).toMatch(/tgname = 'z9_notify_engine_change_feed'[\s\S]*tgenabled = 'O'/);
    expect(sql).toContain("position('engine:change-feed' IN pg_get_functiondef(v_fn))");
    expect(sql).toMatch(
      /FROM realtime\.subscription\s+WHERE entity = 'public\.cash_cluster_events'::regclass/
    );
    // The schema-only rehearsal copy has no realtime schema: the read is dynamic and guarded.
    expect(sql).toMatch(
      /IF to_regclass\('realtime\.subscription'\) IS NOT NULL THEN\s+EXECUTE \$q\$SELECT EXISTS/
    );
    expect(sql.indexOf('$precheck$')).toBeLessThan(sql.indexOf('DROP TABLE'));
  });

  it('no later migration publishes the table again', () => {
    const later = fs
      .readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) > DROP.slice(0, 14));
    for (const file of later) {
      const body = sqlOnly(read(`supabase/migrations/${file}`));
      expect(
        /ALTER\s+PUBLICATION\s+supabase_realtime\s+(ADD|SET)\s+TABLE[^;]*cash_cluster_events/i.test(
          body
        ),
        `${file} puts cash_cluster_events back into supabase_realtime. Its only reader is the engine, over the ` +
          'engine:change-feed broadcast; publishing it makes Realtime decode every insert and retention delete again.'
      ).toBe(false);
    }
  });

  it('no browser code subscribes to it', () => {
    const offenders = walk(path.join(ROOT, 'src')).filter((file) =>
      /table:\s*['"]cash_cluster_events['"]/.test(fs.readFileSync(file, 'utf8'))
    );
    expect(offenders.map((f) => path.relative(ROOT, f))).toEqual([]);
  });

  it('the engine opens its database fallback only behind the switch, and the switch is compiled off', () => {
    const engine = read('server/src/lightning/LightningOperatorEvents.ts');
    expect(engine).toContain(
      'export const OPERATOR_EVENTS_DATABASE_FALLBACK_COMPILED = 0 as const;'
    );
    expect(engine).toMatch(
      /if \(!this\.feed\?\.isConnected && this\.feedOff\.length && this\.fallbackAllowed\(\)\)\s+this\.startRealtime\(\);/
    );
    expect(engine).toMatch(/private fallbackAllowed: \(\) => boolean = \(\) => false/);
    // With a feed, startRealtime has exactly one caller: the gated one.
    const callers = engine.match(/this\.startRealtime\(\)/g) ?? [];
    expect(callers).toHaveLength(2); // the no-feed constructor path and the gated fallback
    const registry = read('server/src/engine/runtimeSettings/registry.ts');
    expect(registry).toMatch(
      /key: 'lightning\.operatorEventsDatabaseFallback',\s+kind: 'integer',\s+min: 0,\s+max: 1,\s+compiledDefault: 0,/
    );
    const server = read('server/src/GameServer.ts');
    expect(server).toContain(
      '() => operatorEventsDatabaseFallbackFrom(engineRuntimeSettings().current())'
    );
  });
});
