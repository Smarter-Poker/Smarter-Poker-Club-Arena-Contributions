/**
 * LAW: the horse-only cash floor follows live human presence (2026-12-07).
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Owner cost programme, 2026-12-07: the fixed hourly schedule of
 * fn_cash_hourly_table_range is the CEILING. While nobody is on the cash floor
 * the floor runs the quiet level (2 tables); a person raises it to the ceiling
 * at once; it falls one table per 15 minutes after the last human table's
 * 30-60 minute dwell ends (20261207164110, public.fn_cash_floor_live_cap).
 * The rule is built and proved, and INSTALLED OFF: at the quiet level an
 * arriving person can find their game not running and wait for Horses, which
 * the owner's "nothing makes a real player wait longer" rule does not allow by
 * default. Turning it on is one row.
 *
 * What this pins, by reading the migration:
 *   1. The schedule is untouched: the four arrays and every line of the
 *      schedule CTEs are byte-for-byte the 20261207045821 body.
 *   2. The quiet level is never below the engine alarms' floor
 *      (DealRateVerifier FLEET_FLOOR_TABLES, StableHand NIGHT_MIN_OPEN_TABLES):
 *      a lower number paged critical for 2h 17m on 2026-12-06.
 *   3. The switch is read before any floor table, a missing row is OFF, and
 *      the migration installs it OFF.
 *   4. A person is the census's person; horse activity is never the signal.
 *   5. Named instants away from the present read the schedule.
 *   6. No hot table is altered, indexed, locked or written.
 *   7. The newest definition of fn_cash_hourly_table_range still asks
 *      fn_cash_floor_live_cap, so a later cap edit cannot silently drop the rule.
 *
 * Behaviour (quiet floor, instant rise, gradual fall, hysteresis, alarm
 * minimum, off switch equals the old schedule at every quarter hour of a week)
 * is proved on a disposable PostgreSQL by
 * scripts/ci/test-the-cash-floor-follows-live-humans-postgres.py.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NIGHT_MIN_OPEN_TABLES } from '../server/src/services/StableHand.js';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase/migrations');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const FILE = '20261207164110_the_cash_floor_follows_live_humans.sql';
const MIGRATION = read(`supabase/migrations/${FILE}`);
const PREDECESSOR = read(
  'supabase/migrations/20261207045821_cash_caps_follow_human_play_round_three.sql'
);
const RANGE_HEAD = 'CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_range(';
const body = (src: string, head: string): string => {
  const start = src.indexOf(head);
  const end = src.indexOf('$function$;', start);
  if (start < 0 || end < 0) throw new Error(`no body for ${head}`);
  return src.slice(start, end);
};
const RANGE = body(MIGRATION, RANGE_HEAD);
const LIVE = body(MIGRATION, 'CREATE FUNCTION public.fn_cash_floor_live_cap(');
const code = (src: string) =>
  src
    .split('\n')
    .filter((line) => !/^\s*--/.test(line))
    .join('\n');

describe('the cash floor follows live humans', () => {
  it('leaves the schedule exactly as round three wrote it', () => {
    const before = body(PREDECESSOR, RANGE_HEAD);
    const cut = ' SELECT e.h, least(e.eff_min, e.eff_cap), e.eff_cap';
    expect(before).toContain(cut);
    const schedule = before.slice(0, before.indexOf(cut)).replace(/\n \)\n$/, '\n');
    expect(RANGE.startsWith(schedule)).toBe(true);
    for (const name of ['lo', 'hi', 'wlo', 'whi']) {
      const re = new RegExp(`ARRAY\\[([0-9,]+)\\] AS ${name}\\b`);
      expect(RANGE.match(re)?.[1]).toBe(before.match(re)?.[1]);
    }
    expect(RANGE).toContain('public.fn_cash_floor_live_cap(e.eff_cap, p_at)');
    expect(RANGE).toMatch(/\n STABLE\n/);
  });

  it('replaces no other existing function and pins its preimage', () => {
    expect(MIGRATION.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(1);
    expect(MIGRATION).toContain("IS DISTINCT FROM '9dd3a1ca14fc3adde652c2373e3adbe4'");
    expect(MIGRATION.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(MIGRATION.match(/^COMMIT;$/gm)).toHaveLength(1);
  });

  it('never runs fewer tables than the engine alarms are tied to', () => {
    const quiet = Number(LIVE.match(/c_floor constant integer := (\d+);/)?.[1]);
    const verifier = read('server/src/services/DealRateVerifier.ts');
    const fleetFloor = Number(verifier.match(/const\s+FLEET_FLOOR_TABLES\s*=\s*(\d+)\s*;/)?.[1]);
    expect(quiet).toBe(2);
    expect(quiet).toBeGreaterThanOrEqual(fleetFloor);
    expect(quiet).toBeGreaterThanOrEqual(NIGHT_MIN_OPEN_TABLES);
    expect(LIVE).toContain('greatest(c_floor, y.quiet_tables)');
    expect(LIVE).toContain('live_cap := greatest(v_quiet,');
    expect(LIVE).toContain('p_ceiling <= c_floor');
    expect(MIGRATION).toContain(
      'quiet_tables integer NOT NULL DEFAULT 2 CHECK (quiet_tables BETWEEN 2 AND 8)'
    );
  });

  it('reads its switch first, a missing row is off, and it installs off', () => {
    const live = code(LIVE);
    const gate = live.indexOf('public.cash_floor_presence_policy');
    expect(gate).toBeGreaterThan(0);
    expect(live).toContain('IF NOT coalesce(v_enabled, false) OR p_ceiling <= v_quiet THEN');
    expect(gate).toBeLessThan(live.indexOf('public.tables'));
    expect(gate).toBeLessThan(live.indexOf('public.table_seats'));
    expect(MIGRATION).toContain(
      'INSERT INTO public.cash_floor_presence_policy (id, enabled, quiet_tables) VALUES (true, false, 2);'
    );
    // The only statement that turns it on is inside the probe that unwinds itself.
    const on = 'UPDATE public.cash_floor_presence_policy SET enabled = true WHERE id;';
    const src = code(MIGRATION);
    expect(src.split(on)).toHaveLength(2);
    expect(src.indexOf(on)).toBeGreaterThan(src.indexOf('DO $probe$'));
    expect(src.indexOf(on)).toBeLessThan(src.indexOf("RAISE EXCEPTION 'probe-unwind';"));
    expect(MIGRATION).toContain(
      'ALTER TABLE public.cash_floor_presence_policy ENABLE ROW LEVEL SECURITY;'
    );
    expect(MIGRATION).toContain(
      'REVOKE ALL ON TABLE public.cash_floor_presence_policy FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(MIGRATION).toContain(
      'GRANT SELECT ON TABLE public.cash_floor_presence_policy TO service_role;'
    );
  });

  it("counts a person the census's way and never reads horse activity", () => {
    const src = code(LIVE);
    expect(src).toContain('p.is_horse IS DISTINCT FROM true');
    expect(src).toContain('public.fn_cash_human_departure_dwell(t.id)');
    expect(src).toContain('t.tournament_id IS NULL');
    expect(src).toContain('NOT coalesce(t.is_spins, false)');
    expect(src).toContain('NOT coalesce(t.is_template, false)');
    expect(src).not.toMatch(/hand_history|horse_id|ca_horse|is_horse\s*=\s*true|is_horse IS TRUE/);
  });

  it('answers only for the present, rises at once and falls one table per step', () => {
    const src = code(LIVE);
    expect(src).toContain(
      "p_at < p_now - interval '2 minutes' OR p_at > p_now + interval '2 minutes'"
    );
    expect(src).toContain("c_step  constant interval := interval '15 minutes';");
    expect(src).toContain("c_grow  constant interval := interval '15 minutes';");
    expect(src).toContain('IF v_seated > 0 OR (v_expiry IS NOT NULL AND v_expiry > p_at) THEN');
    expect(src).toMatch(/\n STABLE\n/);
  });

  it('touches no hot table, schedules nothing and repairs nothing', () => {
    const src = code(MIGRATION);
    expect(src).not.toMatch(
      /ALTER TABLE public\.(tables|table_seats|profiles|clubs|hand_history)\b/
    );
    expect(src).not.toMatch(
      /CREATE (UNIQUE )?INDEX|REFERENCES|cron\.schedule|LOCK TABLE|CREATE TRIGGER/i
    );
    expect(src).not.toMatch(
      /(INSERT INTO|UPDATE|DELETE FROM) public\.(tables|table_seats|profiles)\b/
    );
    expect(MIGRATION).not.toMatch(/^-- @install-window:/m);
  });

  it('is still asked by the newest definition of fn_cash_hourly_table_range', () => {
    const newest = readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .filter((f) => readFileSync(join(MIGRATIONS, f), 'utf8').includes(RANGE_HEAD))
      .pop() as string;
    expect(newest >= FILE).toBe(true);
    expect(body(readFileSync(join(MIGRATIONS, newest), 'utf8'), RANGE_HEAD)).toContain(
      'public.fn_cash_floor_live_cap('
    );
  });

  it('ships its proof, its off switch and its undo', () => {
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'test-the-cash-floor-follows-live-humans-postgres.py'
    );
    const changelog = read('docs/changelog/2026-12-07-the-cash-floor-follows-live-humans.md');
    expect(changelog).toContain(
      'UPDATE public.cash_floor_presence_policy SET enabled = true, updated_at = now() WHERE id;'
    );
    expect(changelog).toContain(
      'UPDATE public.cash_floor_presence_policy SET enabled = false, updated_at = now() WHERE id;'
    );
    expect(changelog).toMatch(/Undo/);
  });
});
