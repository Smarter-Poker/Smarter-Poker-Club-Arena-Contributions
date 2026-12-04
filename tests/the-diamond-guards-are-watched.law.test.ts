/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW - THE DIAMOND GUARDS ARE WATCHED
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Phase 8's exit clause is "cannot pay playing-stack units to wallets", and
 * the audit says to mirror the chip guard added after 46.4 million chips were
 * minted into horse wallets. On the Diamond side that guard ALREADY EXISTS, on
 * both axes, in every path that could turn a stack into wallet Diamonds:
 * cashout and settle_cash_hand refuse a tournament-attached table and refuse
 * custody that is not a cash seat; release refuses an active tournament entry;
 * reserve is behind tournaments_enabled.
 *
 * What did not exist was anything WATCHING those guards. fn_ca_guard_watchlist
 * named 28 functions whose definitions are hashed hourly so that an alarm
 * cannot be quietly disarmed, and not one of them was a Diamond function.
 * Remove a guard and nothing noticed. The same was true of the four unit rules
 * Phase 8 installed: pinned by laws that read migration source and by vectors,
 * neither of which sees a live redefinition in production.
 *
 * THE RULE: the eight Diamond money doors, the four Phase 8 unit rules and the
 * list itself are on the watchlist, baselined through the declaration door in
 * the same transaction that widened the list, and nothing that was watched
 * before is watched less. The watcher is not touched.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * TWO PINS MOVED 2026-09-13, in the commit that widened the list to 44
 * (`the_diamond_seat_guards_know_a_tournament_seat`). They asserted that THIS
 * migration is the newest definition of the watchlist, and that the newest
 * definition holds exactly 41 names. Both were true and both were pins that
 * could only ever be broken by the list GROWING - which is the one thing this
 * law exists to encourage. The rule they were reaching for is monotonicity, so
 * that is what is pinned now: every definition of the list, in order, keeps
 * every name the one before it carried, and the newest still names every
 * Diamond door and unit rule. That is strictly stronger than a count, and it
 * cannot go stale. The "expected 41" assertion stays where it belongs - inside
 * THIS migration's own text, which is what it was always about.
 *
 * ONE EXIT, 2026-12-03 (incident 8839f006). A name may leave the list only in
 * the migration that DROPS that function itself, in executable SQL. Watching a
 * function that no longer exists is not watching: fn_ca_guard_defs_watch would
 * raise "an alarm was deleted" every hour for it. A guard that still exists can
 * never be dropped from the list, which is all this law protects.
 * fn_bbj_redrive_unclaimed_shares, a re-drive retired as a band-aid 22 minutes
 * after it was installed, is the first name to leave this way.
 */
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';
import { watchlistDefinitions } from './helpers/watchlistDefinitions';

const SUFFIX = '_the_diamond_guards_are_watched.sql';

const migration = () => {
  const hits = migrationCorpus().filter((m) => m.name.endsWith(SUFFIX));
  expect(hits.length, 'exactly one migration widens the list for the Diamond guards').toBe(1);
  return hits[0]!;
};

/** The header discusses every string asserted below; prose is not the rule. */
const executable = () =>
  migration()
    .sql.replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ');

/** Read actual declarations; frozen catalog images never widen the live list. */
let definitionsCache: Array<{ name: string; names: string[] }> | undefined;
const watchlistHistory = () =>
  (definitionsCache ??= migrationCorpus().flatMap((migration) =>
    watchlistDefinitions(migration.sql).map((names) => ({ name: migration.name, names }))
  ));
const newestWatchlist = (): string[] => {
  const definitions = watchlistHistory();
  expect(definitions.length).toBeGreaterThanOrEqual(2);
  return definitions[definitions.length - 1]!.names;
};

/** True only when the migration itself drops the function, in executable SQL. */
export const dropsFunction = (sql: string, fn: string): boolean =>
  new RegExp(`\\bDROP\\s+FUNCTION\\s+(IF\\s+EXISTS\\s+)?(public\\.)?${fn}\\s*\\(`, "i").test(
    sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ")
  );
const sqlOf = (name: string): string => migrationCorpus().find((m) => m.name === name)?.sql ?? "";

const DIAMOND_DOORS = [
  'fn_poker_diamond_reserve',
  'fn_poker_diamond_release',
  'fn_poker_diamond_cashout',
  'fn_poker_diamond_settle_cash_hand',
  'fn_poker_diamond_buyin',
  'fn_poker_diamond_top_up',
  'fn_poker_diamond_seat_keeps_custody',
  'fn_poker_diamond_plain_cash_table',
];
const UNIT_RULES = [
  'fn_ca_unit_floor_cents',
  'fn_ca_tournament_unit_cents',
  'fn_ca_prize_ladder',
  'fn_ca_recovery_fee_cents',
];

describe('Watchlist declaration boundaries', () => {
  const ddl = (names: string[]) =>
    `CREATE OR REPLACE FUNCTION public.fn_ca_guard_watchlist() RETURNS text[] LANGUAGE sql AS $body$ SELECT ARRAY[${names.map((name) => `'${name}'`).join(',')}]::text[] $body$;`;
  it('reads both real definitions, including an actual narrowing', () => {
    expect(watchlistDefinitions(ddl(['fn_a', 'fn_b']) + ddl(['fn_a']))).toEqual([
      ['fn_a', 'fn_b'],
      ['fn_a'],
    ]);
  });
  it('ignores JSON catalog images, expected-definition literals and comments', () => {
    const saved = JSON.stringify({ definition: ddl(['fn_fake']) });
    const source = `-- ${ddl(['fn_comment'])}\nDO $guard$ DECLARE expected jsonb := $saved$${saved}$saved$::jsonb; BEGIN PERFORM $old$${ddl(['fn_literal'])}$old$; END $guard$;`;
    expect(watchlistDefinitions(source + ddl(['fn_real']))).toEqual([['fn_real']]);
  });
  it('refuses dynamic and malformed watchlist declarations', () => {
    expect(() =>
      watchlistDefinitions(`DO $guard$ BEGIN EXECUTE $ddl$${ddl(['fn_hidden'])}$ddl$; END $guard$;`)
    ).toThrow('Dynamic watchlist DDL');
    const saved = JSON.stringify({ definition: ddl(['fn_hidden']) });
    expect(() =>
      watchlistDefinitions(
        `DO $guard$ DECLARE saved jsonb := $saved$${saved}$saved$::jsonb; BEGIN EXECUTE saved->>'definition'; END $guard$;`
      )
    ).toThrow('Dynamic watchlist DDL');
    expect(() =>
      watchlistDefinitions(
        'CREATE OR REPLACE FUNCTION public.fn_ca_guard_watchlist() AS $unfinished$'
      )
    ).toThrow('Unreadable');
  });
});

describe('LAW: the Diamond guards are watched', () => {
  it('names every Diamond door and unit rule on the newest definition of the list', () => {
    // "Newest", not "this one". A later migration is allowed - encouraged - to
    // widen the list further; what it may never do is drop one of these.
    const list = newestWatchlist();
    for (const g of [...DIAMOND_DOORS, ...UNIT_RULES, 'fn_ca_guard_watchlist']) {
      expect(list, `${g} must be watched`).toContain(g);
    }
    expect(list.length).toBeGreaterThanOrEqual(41);
  });

  it('lets a name leave only with the DROP of that function itself', () => {
    expect(dropsFunction("DROP FUNCTION IF EXISTS public.fn_x();", "fn_x")).toBe(true);
    expect(dropsFunction("drop function fn_x(uuid);", "fn_x")).toBe(true);
    expect(dropsFunction("-- DROP FUNCTION fn_x();\nSELECT 1;", "fn_x")).toBe(false);
    expect(dropsFunction("/* DROP FUNCTION fn_x() */ SELECT 1;", "fn_x")).toBe(false);
    expect(dropsFunction("DROP FUNCTION fn_x_two();", "fn_x")).toBe(false);
    expect(dropsFunction("SELECT 1;", "fn_x")).toBe(false);
  });

  it('widens the list and never narrows it, at every step', () => {
    // Every definition in order keeps every name the one before it carried, so
    // a name cannot be lost by the newest migration OR by any one between.
    const defs = watchlistHistory();
    expect(defs.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < defs.length; i += 1) {
      for (const g of defs[i - 1]!.names) {
        if (!defs[i]!.names.includes(g) && dropsFunction(sqlOf(defs[i]!.name), g)) continue;
        expect(defs[i]!.names, `${g} was dropped from the watchlist by ${defs[i]!.name}`).toContain(
          g
        );
      }
    }
    // and this migration refuses to apply if the database disagrees
    expect(executable()).toContain('widening the watchlist dropped:');
    expect(executable()).toContain('expected 41');
  });

  it('refuses to watch a name that does not exist, before it widens anything', () => {
    const sql = executable();
    // the check comes before the CREATE OR REPLACE, so a typo never reaches
    // the list and the watcher never learns a name it cannot find
    const check = sql.indexOf('would alarm on every run if watched');
    const widen = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_guard_watchlist');
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(widen);
  });

  it('baselines the new names through the declaration door, in the same transaction', () => {
    const sql = executable();
    expect(sql).toContain(
      "fn_ca_declare_guard_redefinition(v_name, 'migration the_diamond_guards_are_watched')"
    );
    // a first baseline only: an existing one belongs to whoever set it
    expect(sql).toContain('this migration only records first baselines');
    // and it proves, rather than hopes, that the thirteen are quiet and declared
    expect(sql).toContain('these newly watched functions are already off their baseline:');
    expect(sql).toContain('these newly watched functions were not baselined by this migration:');
    expect(sql).toContain('was not kept, so a later notice would have nothing to diff against');
  });

  it('does not touch, mute or narrow the watcher', () => {
    const sql = migration().sql;
    expect(sql).not.toContain('CREATE OR REPLACE FUNCTION public.fn_ca_guard_defs_watch');
    expect(sql).not.toContain('DROP FUNCTION');
    expect(sql).not.toMatch(/UPDATE public\.ca_guard_defs/);
    expect(sql).not.toMatch(/ca_drift_incidents/);
    expect(sql).toContain('NOTHING ABOUT THE WATCHER CHANGES');
  });

  it('leaves an original that is already drifting to its own open notice', () => {
    // only the names this migration adds are asserted quiet; asserting the
    // originals quiet would make somebody else's open notice block this apply
    expect(executable()).toMatch(/ELSIF v_name = ANY\(c_added\) THEN/);
  });

  it('keeps the list unreadable without an account', () => {
    // the prize ladder migration recreated a function and found it granted to
    // anon; this one replaces in place and checks the grants came with it
    const sql = executable();
    expect(sql).toContain(
      "has_function_privilege('anon', 'public.fn_ca_guard_watchlist()', 'EXECUTE')"
    );
    expect(sql).toContain(
      "has_function_privilege('authenticated', 'public.fn_ca_guard_watchlist()', 'EXECUTE')"
    );
  });
});
