import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NON_REFUSING_EVENT_FUNCTIONS,
  NOT_REHEARSED,
  REFUSING_GUARDS,
  classifyExact,
  unclassifiedArmed,
  verdict,
} from '../scripts/ci/migration-guards-before-merge.mjs';

/**
 * THE DDL-GUARD REHEARSAL NEVER GUESSES (2026-12-03, found under incident
 * 838c2142's sweep; the merged-migration incident was 7a93c2e4).
 *
 * #12603's migration was checked at 02:18 Chicago. Production's wall-clock
 * release-freeze trigger was armed on the throwaway copy, refused the file
 * for the time of day, and the verdict fell back to the static half:
 * "ok (decided by the static half)". The hand-path guard never ran, the file
 * merged, and production refused it at install, blocking four migrations for
 * six hours. #12625 skipped the two release-freeze triggers it named; this
 * law closes the shape: an armed guard the check has not classified can
 * never turn into "ok".
 *
 * - every event trigger a migration creates is classified in the same PR:
 *   skipped (NOT_REHEARSED, by trigger name) or its function listed as
 *   REFUSING_GUARDS or NON_REFUSING_EVENT_FUNCTIONS;
 * - a RAISE from an armed, unclassified function fails the file;
 * - the guards that decide by clock, session or stored state are skipped.
 */

const ROOT = join(__dirname, '..');
const base = (fn: string) => fn.replace(/^.*\./, '').replace(/\(.*$/, '');

/** Event triggers the migrations leave defined: name -> function, in version order. */
function migrationEventTriggers(): Map<string, { fn: string; file: string }> {
  const dir = join(ROOT, 'supabase/migrations');
  const live = new Map<string, { fn: string; file: string }>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = readFileSync(join(dir, file), 'utf8').replace(/--[^\n]*/g, '');
    const re =
      /(CREATE\s+EVENT\s+TRIGGER\s+([a-z_0-9]+)\s+ON\s+[a-z_]+[\s\S]*?EXECUTE\s+(?:FUNCTION|PROCEDURE)\s+([a-z_0-9.]+)\s*\()|(DROP\s+EVENT\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?([a-z_0-9]+))/gi;
    for (const m of sql.matchAll(re)) {
      if (m[2]) live.set(m[2].toLowerCase(), { fn: m[3].toLowerCase(), file });
      else live.delete(m[5].toLowerCase());
    }
  }
  return live;
}

describe('the DDL-guard rehearsal never guesses', () => {
  it('finds the event triggers the migrations define (not vacuous)', () => {
    const live = migrationEventTriggers();
    expect(live.size).toBeGreaterThanOrEqual(20);
    expect(live.get('ca_cash_rake_provenance_law')?.fn).toBe(
      'smarter_private.fn_cash_rake_provenance_law_guard'
    );
  });

  it('every event trigger a migration creates is classified', () => {
    const unclassified = [...migrationEventTriggers()]
      .filter(([name, { fn }]) => {
        if (NOT_REHEARSED[name as keyof typeof NOT_REHEARSED]) return false;
        if (!/^(public|smarter_private)\./.test(fn)) return false; // platform schemas are skipped
        return !REFUSING_GUARDS.includes(base(fn)) && !NON_REFUSING_EVENT_FUNCTIONS.includes(base(fn));
      })
      .map(([name, { fn, file }]) => `${name} (${fn}) from ${file}`);
    expect(
      unclassified,
      'classify each in scripts/ci/migration-guards-before-merge.mjs: NOT_REHEARSED (decides by clock/session/state), REFUSING_GUARDS (refuses by what the file does) or NON_REFUSING_EVENT_FUNCTIONS (logs/rewrites only)'
    ).toEqual([]);
  });

  it('no function is both refusing and non-refusing', () => {
    expect(REFUSING_GUARDS.filter((f) => NON_REFUSING_EVENT_FUNCTIONS.includes(f))).toEqual([]);
  });

  it('every guard that decides by clock, session or stored state is skipped on the copy', () => {
    for (const name of [
      'ca_break_window_refuses_ddl',
      'ca_break_window_refuses_drops',
      'ca_release_freeze_refuses_ddl',
      'ca_release_freeze_refuses_drops',
      'ca_release_freeze_refuses_mgmt_api_ddl',
      'ca_live_tables_refuse_manual_ddl',
      'ca_live_tables_refuse_manual_ddl_held',
      'ca_backup_export_refuses_ddl',
      'ca_backup_export_refuses_drops',
    ])
      expect(NOT_REHEARSED, name).toHaveProperty(name);
    expect(REFUSING_GUARDS).not.toContain('fn_ca_release_freeze_refuses_mgmt_api_ddl');
    expect(REFUSING_GUARDS).toContain('fn_cash_rake_provenance_law_guard');
  });

  const raise = (fn: string) =>
    `ERROR:  refused by ${fn}\nCONTEXT:  PL/pgSQL function smarter_private.${fn}() line 9 at RAISE\n`;

  it('a refusal from an armed, unclassified guard fails the file instead of reading as ok', () => {
    const armed = ['smarter_private.fn_some_new_guard()'];
    const exact = classifyExact(3, raise('fn_some_new_guard'), armed);
    expect(exact.outcome).toBe('unclassified-guard');
    const v = verdict(exact, { stale: [] }, { findings: [] });
    expect(v.fail).toBe(true);
    expect(v.reason).toMatch(/fn_some_new_guard/);
    expect(unclassifiedArmed([{ name: 'x', fn: armed[0] }])).toHaveLength(1);
  });

  it('a refusal from a known refusing guard fails as guard-refused', () => {
    const exact = classifyExact(3, raise('fn_cash_rake_provenance_law_guard'), [
      'smarter_private.fn_cash_rake_provenance_law_guard()',
    ]);
    expect(exact.outcome).toBe('guard-refused');
    expect(verdict(exact, { stale: [] }, { findings: [] }).fail).toBe(true);
  });

  it('an error inside a logging trigger stays not-installable (the static half decides)', () => {
    const exact = classifyExact(3, raise('fn_money_law_changed'), [
      'smarter_private.fn_money_law_changed()',
    ]);
    expect(exact.outcome).toBe('not-installable');
  });

  it("the exact refusal that let #12603 pass overnight can no longer be armed", () => {
    // The wall-clock trigger is skipped, so its refusal never reaches the copy.
    expect(NOT_REHEARSED).toHaveProperty('ca_release_freeze_refuses_ddl');
  });
});
