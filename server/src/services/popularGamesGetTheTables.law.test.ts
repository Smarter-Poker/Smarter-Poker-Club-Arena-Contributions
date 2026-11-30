/**
 * LAW - THE MOST PLAYED GAMES GET THE TABLES.
 *
 * Dan, 2026-11-29 16:09 Chicago: "WHY AREN'T THEIR 2 OR 3 TABLES RUNNING FOR
 * THE POPULAR GAMES, WITH WAITING LISTS?" 16:12: "GAMES SHOULD BE CONSOLIDATED
 * INTO SMALLER GAMES WITH MORE PLAYER IN EACH GAME, RATHER THEN MORE GAME
 * TYPES."
 *
 * What broke: at a full cap three rules decided which tables ran and none of
 * them asked which games people play. The database kept the OLDEST Horse-only
 * tables; its feeder opener refused a game's second table while any owed game
 * had none; the fleet owed a start to every plan game with no table and held
 * every extra table for it. At 16:42 Chicago: 20 tables, 20 different games,
 * four of them games no person has ever played, and PLO5 1/2 Madness, the most
 * played game on the platform, with none.
 *
 * The rule (20261129225316): the cap keeps a game's first three tables before
 * any fourth, the more played game first (tables a person sat at in 7 Chicago
 * days, then the latest person), then the game's own order, then age. An empty
 * table that outranks the worst kept Horse-only table takes its slot, one at a
 * time; the worst closes at its own hand boundary. The fleet owes a start only
 * where the cap admits it (varietyPlanAdmittedOnly), and says so on its
 * heartbeat (owed_starts_admitted_only) so the database ranks second tables.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  NO_VARIETY_PLAN,
  OWED_STARTS_ADMITTED_ONLY,
  varietyHoldsThisCycle,
  varietyOwedGamesThisCycle,
  varietyPlanAdmittedOnly,
  type VarietyFirstPlan,
} from './HorseVarietyFirst.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), 'utf8');
const MIGRATION = '../../../supabase/migrations/20261129225316_popular_games_get_the_tables.sql';
const sql = () => read(MIGRATION);

const plan: VarietyFirstPlan = {
  owedStarts: new Map([
    ['madness-m1', 'madness'],
    ['pineapple-m1', 'pineapple'],
    ['shortdeck-m1', 'shortdeck'],
  ]),
  heldStarts: new Set(['nlh-feeder', 'plo-feeder']),
};

describe('the most played games get the tables', () => {
  it('a game the cap gives no table owes nothing: no hold, no owed list', () => {
    const none = varietyPlanAdmittedOnly(plan, () => false);
    expect(none.owedStarts.size).toBe(0);
    expect(none.heldStarts).toBe(NO_VARIETY_PLAN.heldStarts);
    expect(varietyHoldsThisCycle(none, { withheld: false }).size).toBe(0);
    expect(varietyOwedGamesThisCycle(none, { withheld: false })).toEqual([]);
  });

  it('a start the cap admits is owed, and holds the extra tables for its one slot', () => {
    const some = varietyPlanAdmittedOnly(plan, (id) => id === 'madness-m1');
    expect([...some.owedStarts]).toEqual([['madness-m1', 'madness']]);
    expect([...varietyHoldsThisCycle(some, { withheld: false })].sort()).toEqual([
      'nlh-feeder',
      'plo-feeder',
    ]);
    expect(varietyOwedGamesThisCycle(some, { withheld: false })).toEqual(['madness']);
    /* The input plan is never changed. */
    expect(plan.owedStarts.size).toBe(3);
  });

  it("the fleet cuts the plan from the cycle's own admission read, and every owed consumer uses the cut", () => {
    const fleet = read('./HorseFleetManager.ts');
    const hourly = fleet.indexOf('const hourlyAdmissions = await readHourlyCashAdmissions();');
    const cut = fleet.indexOf(
      'const admittedVariety = varietyPlanAdmittedOnly(variety, (tableId) =>'
    );
    expect(hourly).toBeGreaterThan(-1);
    expect(cut).toBeGreaterThan(hourly);
    const decide = fleet.indexOf(
      'const varietyHeld = varietyHoldsThisCycle(admittedVariety, {',
      cut
    );
    expect(decide).toBeGreaterThan(cut);
    expect(fleet.slice(cut, decide)).toContain('hourlyAdmissions.has(tableId)');
    for (const use of [
      'varietyHoldsThisCycle(admittedVariety, {',
      'beat.varietyOwedGames = varietyOwedGamesThisCycle(admittedVariety, {',
      'owedGames: [...new Set(admittedVariety.owedStarts.values())],',
      'owedStartAdmitted = [...admittedVariety.owedStarts].some(',
      '? admittedVariety.owedStarts.get(table.id)',
    ])
      expect(fleet).toContain(use);
    for (const old of [
      'varietyHoldsThisCycle(variety,',
      'varietyOwedGamesThisCycle(variety,',
      '[...new Set(variety.owedStarts.values())]',
      '[...variety.owedStarts].some(',
    ])
      expect(fleet).not.toContain(old);
  });

  it('the heartbeat says the owed list is admitted only, under the key the database reads', () => {
    expect(OWED_STARTS_ADMITTED_ONLY).toBe(true);
    const fleet = read('./HorseFleetManager.ts');
    expect(fleet).toContain('owed_starts_admitted_only: OWED_STARTS_ADMITTED_ONLY,');
    expect(sql()).toContain(
      "coalesce(h.detail ->> 'owed_starts_admitted_only', '') = 'true' AS ranked_engine"
    );
    /* A stale beat grants nothing: the same 90 s window as the owed list. */
    expect(sql()).toContain("WHERE h.beat_at > clock_timestamp() - interval '90 seconds'");
  });

  it("the order is depth three, then the more played game, then the game's own order, then age", () => {
    const text = sql();
    expect(text).toContain('l.ordinal > 3 AS deep,');
    expect(text).toContain(
      'row_number() OVER (ORDER BY r.deep, r.played DESC, r.last_played DESC, r.ordinal,'
    );
    expect(text).toContain('r.opened_at NULLS LAST, r.table_id) AS n');
    /* A candidate yields only over a STRICTLY worse kept table, never its own game's. */
    expect(text).toContain(
      'WHERE ROW(nb.deep, -nb.played, -nb.last_played, nb.ordinal)\n                         > ROW(cd.deep, -cd.played, -cd.last_played, cd.ordinal)'
    );
    /* One swap at a time: nothing takes a slot while the floor is over its cap. */
    expect(text).toContain(
      'rm.occupied + rm.reserved - CASE WHEN cd.is_opening THEN 1 ELSE 0 END <= rm.cap'
    );
    /* Played means tables a person touched in the last 7 Chicago days. */
    expect(text).toContain(
      "WHERE d.day > (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 7), 0)::bigint,"
    );
  });

  it('every door reads the one plan: excess, drain, admissions, admit, seat calls, feeder opener', () => {
    const text = sql();
    const body = (name: string) => {
      const start = text.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
      expect(start, name).toBeGreaterThan(-1);
      return text.slice(start, text.indexOf('$function$;', start));
    };
    expect(body('fn_cash_hourly_table_excess')).toContain('public.fn_cash_hourly_slot_plan()');
    expect(body('fn_cash_hourly_table_drain_candidate')).toContain(
      'ORDER BY p.n DESC, p.table_id DESC'
    );
    expect(body('fn_cash_hourly_table_drain_candidate')).not.toContain('opened_at DESC');
    expect(body('fn_cash_hourly_table_admissions')).toContain('OR coalesce(pl.yields,false)');
    expect(body('fn_cash_hourly_table_admissions')).toContain(
      'ELSE coalesce(pl.n,0)<=b.retained END)'
    );
    expect(body('fn_cash_hourly_table_admit')).toContain(
      'WHERE pl.table_id=p_table_id AND NOT pl.occupied), false)'
    );
    expect(body('fn_cash_hourly_call_admissible')).toContain(
      'WHERE pl.table_id=p_table_id AND NOT pl.occupied), false))'
    );
    expect(body('fn_cash_hourly_feeder_admissible')).toContain(
      'coalesce((SELECT b.ranked_engine FROM beat b), false)'
    );
    /* The old age order is gone from every door. */
    for (const name of [
      'fn_cash_hourly_table_excess',
      'fn_cash_hourly_table_drain_candidate',
      'fn_cash_hourly_table_admissions',
    ])
      expect(body(name)).not.toMatch(/ORDER BY\s*opened_at NULLS LAST,\s*table_id\) n/);
  });

  it('a person is counted once per table per Chicago day by the roster trigger, and the count is backfilled', () => {
    const text = sql();
    expect(text).toContain(
      "CASE WHEN v_prev IS NULL OR (v_prev AT TIME ZONE 'America/Chicago')::date < v_day THEN 1 ELSE 0 END,"
    );
    expect(text).toContain("AND t.last_human_seen_at > clock_timestamp() - interval '30 days'");
    /* The count lives in the game roster's seat trigger, in a block of its own,
       so a failure there is a warning and never undoes the roster row. It is
       not in fn_note_human_seat_seen: that function is listed only by its
       2026-11-12 schema fragment, and redefining it made check-migrations-applied
       read this file as already-applied work. */
    const roster = text.slice(
      text.indexOf('CREATE OR REPLACE FUNCTION public.fn_cash_game_roster_track()'),
      text.indexOf(
        '$function$;',
        text.indexOf('CREATE OR REPLACE FUNCTION public.fn_cash_game_roster_track()')
      )
    );
    expect(roster).toContain(
      'SELECT t.last_human_seen_at INTO v_prev FROM public.tables t WHERE t.id = NEW.table_id;'
    );
    expect(roster).toContain(
      "RAISE WARNING 'fn_cash_game_roster_track played-tables count: % (seat %, user %)', SQLERRM, NEW.id, NEW.user_id;"
    );
    expect(roster.indexOf('INSERT INTO public.cash_game_human_days')).toBeGreaterThan(
      roster.indexOf("RAISE WARNING 'fn_cash_game_roster_track: %")
    );
    expect(text).not.toContain('CREATE OR REPLACE FUNCTION public.fn_note_human_seat_seen');
    expect(text).toContain('ALTER TABLE public.cash_game_human_days ENABLE ROW LEVEL SECURITY;');
  });

  it('the native proof runs in the hourly cap chain', () => {
    const chain = read('../../../scripts/ci/test-hourly-cash-caps-postgres.py');
    expect(chain).toContain('scripts/ci/test-popular-games-get-the-tables-postgres.py');
  });
});
