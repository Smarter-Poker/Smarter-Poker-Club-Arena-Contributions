/**
 * LAW - A TABLE NEVER BREAKS WITHIN 30-60 MINUTES OF ITS LAST HUMAN.
 *
 * Dan, 2026-11-29 15:53 Chicago: "A TABLE JUST BROKE LITERALLY WITHIN 5 HANDS
 * OF THE HUMAN GOING BUST!! THAT CAN NEVER HAPPEN AND WE HAD RULES IN PLACE TO
 * PREVENT THAT". 16:02: "30 MINUTES IS FINE AND WHAT IT SHOULD BE, NEVER
 * BEFORE THAT...". 16:05: "NOT A FLAT, A MINIMUM... IT SHOULD VARY FROM 30
 * MINUTES TO AN HOUR."
 *
 * What broke: PLO5 1/2 Madness. WooWoo busted at 21:50:04Z and stood up at
 * 21:50:10Z; one Horse-only hand later fn_cash_hourly_table_close cashed out
 * the five Horses and closed the table. The hourly cap (20261116153902)
 * protected a table only while a person was SEATED, and the 2026-11-11 dwell
 * lived only in the Horse seating plan, which the cap never read. Since
 * 2026-11-16 the cap had closed 182 of 542 tables within 30 minutes of a
 * human leaving.
 *
 * The one wait, 30-60 minutes per table, now lives in two places that must
 * agree byte for byte in arithmetic: the engine's humanDepartureDwellMinutes
 * and the database's fn_cash_human_departure_dwell (20261129220330). Every
 * door that can break a table under cap pressure reads it: the database
 * census behind drain_candidate / excess / admissions / close, the close
 * itself, and the engine's variety drain.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  HUMAN_DEPARTURE_DWELL_MAX_MINUTES,
  HUMAN_DEPARTURE_DWELL_MIN_MINUTES,
  humanDepartureDwellMinutes,
  withinHumanDepartureDwellFor,
} from './HorseUnionCashPlan.js';
import { varietyDrainDecision, type DrainTable } from './HorseVarietyFirst.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), 'utf8');
const MIGRATION =
  '../../../supabase/migrations/20261129220330_a_table_never_breaks_within_thirty_minutes_of_its_last_human.sql';

describe('a table never breaks within 30-60 minutes of its last human', () => {
  it('the wait is never under 30 minutes and never over an hour, fixed per table', () => {
    expect(HUMAN_DEPARTURE_DWELL_MIN_MINUTES).toBe(30);
    expect(HUMAN_DEPARTURE_DWELL_MAX_MINUTES).toBe(60);
    const seen = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      const m = humanDepartureDwellMinutes(id);
      expect(m).toBeGreaterThanOrEqual(30);
      expect(m).toBeLessThanOrEqual(60);
      expect(humanDepartureDwellMinutes(id)).toBe(m);
      seen.add(m);
    }
    // It varies across the whole window, not one clock for the floor.
    expect(seen.size).toBe(31);
  });

  it('the engine and the database compute the same wait (values read from production)', () => {
    // public.fn_cash_human_departure_dwell arithmetic, evaluated on production
    // 2026-11-29 for these ids, including one whose hash has its high bit set.
    expect(humanDepartureDwellMinutes('01814ab1-48e9-4a34-ac0f-6b41ed9fde61')).toBe(46);
    expect(humanDepartureDwellMinutes('9a8d34f8-3380-479c-9041-426057aa9abb')).toBe(41);
    expect(humanDepartureDwellMinutes('aaaaaaaa-0000-4000-8000-000000000001')).toBe(52);
    const sql = read(MIGRATION);
    expect(sql).toContain(
      "SELECT make_interval(mins => 30 + ((('x' || substr(md5(p_table_id::text || ':human_departure_dwell'), 1, 8))::bit(32)::bigint % 31))::integer);"
    );
  });

  it('the database cap counts a table inside its wait as a human table, and the close refuses it', () => {
    const sql = read(MIGRATION);
    expect(sql).toContain(
      'coalesce(t.last_human_seen_at > clock_timestamp() - public.fn_cash_human_departure_dwell(t.id), false) AS human_dwell'
    );
    expect(sql).toContain('CASE WHEN b.human_dwell THEN 1::bigint ELSE 0::bigint END');
    expect(sql).toContain(
      'bool_or(b.direct_humans > 0 OR b.human_dwell) OVER (PARTITION BY b.cluster_id)'
    );
    expect(sql).toContain(
      "IF t.last_human_seen_at > clock_timestamp() - public.fn_cash_human_departure_dwell(p_table_id) THEN\n  RETURN jsonb_build_object('closed',false,'reason','human_departure_dwell'); END IF;"
    );
  });

  it('the engine keeps the higher-stakes exception for the whole wait', () => {
    const t0 = Date.parse('2026-11-29T21:50:10Z');
    const table = {
      id: '01814ab1-48e9-4a34-ac0f-6b41ed9fde61',
      last_human_seen_at: new Date(t0).toISOString(),
    };
    expect(withinHumanDepartureDwellFor(table, t0 + 29 * 60_000)).toBe(true);
    expect(withinHumanDepartureDwellFor(table, t0 + 45 * 60_000 + 59_000)).toBe(true);
    expect(withinHumanDepartureDwellFor(table, t0 + 46 * 60_000)).toBe(false);
  });

  type T = DrainTable & { seated: number };
  const t = (id: string, role: 'main' | 'feeder', index: number | null, seated: number): T => ({
    id,
    cluster_id: 'A',
    role,
    main_index: index,
    lifecycle: 'live',
    seated,
    created_at: '2026-11-29T21:00:00.000Z',
  });
  const floor: T[] = [t('a-m1', 'main', 1, 6), t('a-f', 'feeder', null, 4)];
  const decide = (over: Partial<Parameters<typeof varietyDrainDecision<T>>[0]> = {}) =>
    varietyDrainDecision<T>({
      tables: floor,
      seatedAt: (id) => floor.find((x) => x.id === id)?.seated ?? 0,
      personSeatedAt: () => false,
      personWaitingGames: new Set(),
      neverHeldGames: new Set(),
      owedGames: ['owed-1'],
      shortfall: 1,
      current: [],
      mayAddNew: true,
      ...over,
    });

  it('the variety drain never releases a table a person left inside its wait', () => {
    expect(decide().tables).toEqual(['a-f']);
    expect(decide({ personLeftWithinDwellAt: (id) => id === 'a-f' }).tables).toEqual([]);
    // A table already being released stops being released.
    expect(
      decide({ current: ['a-f'], personLeftWithinDwellAt: (id) => id === 'a-f' }).tables
    ).toEqual([]);
  });

  it('the fleet wires the wait into the variety drain', () => {
    const fleet = read('./HorseFleetManager.ts');
    // The window is the call itself: from its opening to the `});` that closes it.
    const start = fleet.indexOf('const decision = varietyDrainDecision({');
    expect(start).toBeGreaterThan(-1);
    const call = fleet.slice(start, fleet.indexOf('});', start));
    expect(call).toContain('personLeftWithinDwellAt: (tableId) => {');
    expect(call).toContain('withinHumanDepartureDwellFor(row, Date.now())');
  });

  it('the native Postgres proof runs in CI', () => {
    const caps = read('../../../scripts/ci/test-hourly-cash-caps-postgres.py');
    expect(caps).toContain('scripts/ci/test-a-table-keeps-its-last-human-postgres.py');
  });
});
