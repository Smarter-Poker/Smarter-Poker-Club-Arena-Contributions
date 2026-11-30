import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  HORSE_UNION_CASH_PLAN as plan,
  horseUnionCashTableAllowed,
  horseCashPlanPrimaryTables,
  horseCashPlanSecondTables,
  type CashPlanTable,
  playingHumansAtCashTable,
  scheduledHorseCashGames,
  humanDepartureDwellMinutes,
  resetHumanPresenceMemoryForTest,
} from './HorseUnionCashPlan.js';
import { secondTablePicked } from './HorseBehavior.js';
import { CASH_VARIANTS_RESTORED_START_MS as restored } from './HorseCashSchedule.js';

const at = (s: string) => Date.parse(s);
const allowed = (table: CashPlanTable, humans: number, now: number) =>
  horseUnionCashTableAllowed(table, humans, now, horseCashPlanPrimaryTables([table]));
const low = {
  id: 'table',
  union_id: plan.unionId,
  cluster_id: plan.games[0].id,
  role: 'main',
  main_index: 1,
  game_variant: 'nlh',
  small_blind: 0.1,
  big_blind: 0.25,
};
const high = {
  ...low,
  cluster_id: 'bc1a347f-2b85-49df-b3b3-40a498a6e51b',
  small_blind: 1,
  big_blind: 2,
};

describe('the union cash floor follows the November 11 relaunch (zero game-count restrictions)', () => {
  it('schedules every plan game at every hour of every day, with the target tripled', () => {
    expect(plan.games).toHaveLength(31);
    expect(plan.games.every((game) => game.window === 'always')).toBe(true);
    expect(plan.weeklyRakeTarget).toBe(600000);
    for (let hour = 0; hour < 168; hour++) {
      const now = at('2026-11-09T00:00:00-06:00') + hour * 3600000 + 30 * 60000;
      const scheduled = scheduledHorseCashGames(now);
      expect(scheduled.size).toBe(31);
      const variants = plan.games
        .filter((game) => scheduled.has(game.id))
        .map((game) => game.variant);
      expect(variants).toContain('nlh');
      expect(variants.some((variant) => variant.startsWith('plo'))).toBe(true);
      // Lightning is never on this clock (Dan 2026-11-05: "LIGHTNING MUST
      // ALWAYS BE ON"); see LightningGamesAlwaysRun.law.test.ts.
      expect(plan.games.some((game) => game.name.startsWith('Lightning'))).toBe(false);
    }
  });
  it('runs all six 1/2 games full time, Horse-only play included (Dan 2026-11-11; PLO5 1/2 is the one Madness game, one game per stake)', () => {
    // The lobby's six "1/2" games, by id: NLH/PLO 1/2 are 1/2 blinds; FLH and
    // FLO8 1/2 are 1/2 LIMITS on .50/1 blinds (the 1/2-blind fixed-limit
    // games are FLH/FLO8 2/4, also full time).
    const sixIds = [
      '3a02580d-92b4-4404-9d2d-d0b5f8b8031c', // FLH 1/2 Classic
      '4757f674-2492-4fb8-91a7-b1aa428d969d', // FLO8 1/2 Classic
    ];
    const oneTwo = [
      ...plan.games.filter(
        (game) =>
          game.smallBlind === 1 && game.bigBlind === 2 && !['flh', 'flo8'].includes(game.variant)
      ),
      ...plan.games.filter((game) => sixIds.includes(game.id)),
    ];
    expect(oneTwo.map((game) => game.variant).sort()).toEqual([
      'flh',
      'flo8',
      'nlh',
      'plo4',
      'plo5',
      'plo6',
    ]);
    for (const game of oneTwo) expect(game.window).toBe('always');
    for (const hour of [
      '2026-11-12T05:00:00-06:00',
      '2026-11-12T12:00:00-06:00',
      '2026-11-13T02:30:00-06:00',
    ])
      for (const game of oneTwo)
        expect(
          allowed(
            {
              ...high,
              cluster_id: game.id,
              game_variant: game.variant,
              small_blind: game.smallBlind,
              big_blind: game.bigBlind,
            },
            0,
            at(hour)
          )
        ).toBe(true);
  });
  it('every enabled Midway game inside the stake ceiling is in the plan (zero restrictions, 2026-11-12)', () => {
    for (const id of [
      '009016ed-24cb-4eb7-a9e3-04590c67fcce',
      '20f1b6af-7046-4c48-a3cc-a05e7cbe34a0',
      '37ac7634-69dd-434c-b947-bfcf8941ecf4',
      'e2952da8-26c5-4878-b066-65fbebd80381',
      '0914a283-1834-405a-9a2e-d20620e70333',
    ])
      expect(plan.games.find((game) => game.id === id)?.window).toBe('always');
  });
  it('uses Chicago DST rules rather than a fixed UTC offset', () => {
    for (const date of [
      '2027-03-15T13:00:00Z',
      '2026-11-09T13:00:00Z',
      '2027-11-07T01:30:00-05:00',
      '2027-11-07T01:30:00-06:00',
    ])
      expect(scheduledHorseCashGames(at(date)).size).toBe(31);
  });
  it('does not turn lower-stakes games into human-only games', () => {
    const now = at('2026-11-04T05:00:00-06:00');
    expect(allowed(low, 0, now)).toBe(true);
    // Unscheduled low stakes stay unscheduled, even with a human present.
    expect(allowed({ ...low, cluster_id: 'unlisted' }, 1, now)).toBe(false);
  });
  it('does not seed extra mains, feeders, or unnamed games outside the table budget', () => {
    const now = at('2026-11-04T18:00:00-06:00');
    for (const table of [
      { ...low, main_index: 2 },
      { ...low, role: 'feeder' },
      { ...low, main_index: null },
      { ...low, cluster_id: null },
      { ...low, small_blind: 0.25, big_blind: 0.5 },
    ])
      expect(allowed(table, 0, now)).toBe(false);
    expect(allowed({ ...high, main_index: 2 }, 1, now)).toBe(true);
  });
  it('selects one stable Main 1 even if duplicate numbering drifts in the database', () => {
    const first = { ...low, id: 'a' },
      second = { ...low, id: 'b' };
    const selected = horseCashPlanPrimaryTables([second, first]);
    expect([...selected]).toEqual(['a']);
    expect(horseUnionCashTableAllowed(first, 0, at('2026-11-04T05:00:00-06:00'), selected)).toBe(
      true
    );
    expect(horseUnionCashTableAllowed(second, 0, at('2026-11-04T05:00:00-06:00'), selected)).toBe(
      false
    );
  });
  it('never extends the human exception to forbidden variants or stakes', () => {
    const now = at('2026-11-04T05:00:00-06:00');
    for (const game_variant of ['pineapple', 'short_deck', 'plo8'])
      expect(allowed({ ...high, game_variant }, 1, now)).toBe(false);
    expect(allowed({ ...high, game_variant: 'plo5', small_blind: 2, big_blind: 5 }, 1, now)).toBe(
      false
    );
    expect(allowed({ ...high, game_variant: 'flh', small_blind: 5, big_blind: 10 }, 1, now)).toBe(
      true
    );
    // After the November 14 restore the three variants keep the .50/1 ceiling:
    // a human at a higher-stakes table never lets a Horse past it.
    for (const later of [restored, restored + 30 * 86400000])
      for (const game_variant of ['pineapple', 'short_deck', 'plo8']) {
        expect(allowed({ ...high, game_variant }, 1, later)).toBe(false);
        expect(
          allowed({ ...high, game_variant, small_blind: 0.75, big_blind: 1.5 }, 1, later)
        ).toBe(false);
      }
  });
  /* Owner direction November 14 (19:07, 19:10 and 20:42 Chicago): short deck,
     pineapple and PLO8 cash made operational (overwatch decision, 19:22 delegation).
     One Midway Classic .50/1 game per variant joins the plan on the existing
     around-the-clock window; nothing else about the plan changes. */
  const restoredGames = [
    ['a7067b2e-50f9-47b4-975c-79468f907a65', 'short_deck'],
    ['be58fe80-1744-44fa-92e8-dfe3c7c7ba55', 'pineapple'],
    ['c1094914-d1cd-4a4e-940d-aba9e8acbcec', 'plo8'],
  ] as const;
  it('schedules one Midway Classic .50/1 game for each restored variant, around the clock', () => {
    for (const [id, variant] of restoredGames) {
      const game = plan.games.find((g) => g.id === id);
      expect(game).toMatchObject({ window: 'always', variant, smallBlind: 0.5, bigBlind: 1 });
      expect(plan.games.filter((g) => g.variant === variant)).toHaveLength(1);
    }
  });
  it('seats Horses at a restored game Main 1 from the owner direction on, with no human needed', () => {
    for (const [cluster_id, game_variant] of restoredGames) {
      const main1 = { ...low, id: `main-${game_variant}`, cluster_id, game_variant };
      const table = { ...main1, small_blind: 0.5, big_blind: 1 };
      for (const hour of [0, 4, 9, 13, 18, 23])
        expect(allowed(table, 0, restored + hour * 3600000)).toBe(true);
      // Before the restore the November 1 exclusion still answers, as it did.
      expect(allowed(table, 0, restored - 1)).toBe(false);
      // The plan names the game, the stake and Main 1; nothing else is seeded.
      expect(allowed({ ...table, small_blind: 0.25, big_blind: 0.5 }, 0, restored)).toBe(false);
      expect(allowed({ ...table, main_index: 2 }, 0, restored)).toBe(false);
      expect(allowed({ ...table, role: 'feeder', main_index: null }, 0, restored)).toBe(false);
      expect(allowed({ ...table, game_variant: 'nlh' }, 0, restored)).toBe(false);
    }
  });
  it('preserves non-union games, tournaments, Spins and pre-policy behavior', () => {
    const now = at('2026-11-04T05:00:00-06:00');
    expect(allowed({ ...high, union_id: 'other' }, 0, now)).toBe(true);
    expect(allowed({ ...high, tournament_id: 'event' }, 0, now)).toBe(true);
    expect(allowed({ ...high, is_spins: true }, 0, now)).toBe(true);
    expect(allowed(high, 0, at('2026-11-03T05:00:00-06:00'))).toBe(true);
  });
  it('requires a playing human at this table, never a Horse or a sitting-out/departing chair', () => {
    expect(
      playingHumansAtCashTable(
        [
          { user_id: 'horse' },
          { user_id: 'sitting', is_sitting_out: true },
          { user_id: 'leaving', leave_pending: true },
          { user_id: '' },
        ],
        new Set(['horse'])
      )
    ).toBe(0);
    expect(
      playingHumansAtCashTable([{ user_id: 'playing', is_sitting_out: false }], new Set())
    ).toBe(1);
  });
  it('uses the same decision before seating and for safe existing-seat departures', () => {
    const fleet = readFileSync(new URL('./HorseFleetManager.ts', import.meta.url), 'utf8');
    const rotator = readFileSync(new URL('./HorseSessionRotator.ts', import.meta.url), 'utf8');
    expect(fleet).toContain('playingHumansAtCashTable(tableOccupiedSeats, horseIdSet)');
    expect(fleet).toContain('stack, club_id, joined_at, is_sitting_out, leave_pending');
    expect(fleet).toContain('club_id, union_id, is_spins, arena:clubs');
    expect(rotator).toContain('game_variant, tournament_id, is_spins, status');
    expect(fleet).toContain('!horseUnionCashTableAllowed(');
    const tablePolicy = fleet.indexOf('const tableWithheld =');
    expect(tablePolicy).toBeGreaterThan(0);
    expect(fleet.indexOf('!horseUnionCashTableAllowed(')).toBeLessThan(tablePolicy);
    expect(rotator).toContain('playingHumansAtCashTable(tableSeats, horseIds)');
    expect(rotator).toContain('!restrictedCashGame && !outsideCashPlan && !offDuty)');
    expect(rotator).toContain('await engine.leaveTable(uid)');
  });
});

describe('a game may run a second table (Dan 2026-11-06)', () => {
  const now = at('2026-11-04T05:00:00-06:00');
  const main1 = { ...low, id: 'm1', lifecycle: 'live' };
  const feeder = { ...low, id: 'f1', role: 'feeder', main_index: null, lifecycle: 'opening' };
  const feeder2 = { ...low, id: 'f2', role: 'feeder', main_index: null, lifecycle: 'opening' };
  // A time the game is picked for two tables, and one it is not (2026-11-07).
  const game = String(low.cluster_id);
  const hours = Array.from({ length: 96 }, (_, i) => now + i * 3_600_000);
  const picked = hours.find((t) =>
    secondTablePicked(game, t, Number(low.big_blind), String(low.game_variant))
  ) as number;
  const unpicked = hours.find(
    (t) => !secondTablePicked(game, t, Number(low.big_blind), String(low.game_variant))
  ) as number;
  // ZERO RESTRICTIONS ON THE GAMES THAT CAN BE OPEN (Dan 2026-11-11): the
  // second/third-table picks were the retired rake throttle. A Classic game's
  // every live/opening secondary table follows its Main 1, picked or not.
  it('a Classic game admits every secondary table, picked or not', () => {
    const main2 = { ...main1, id: 'm2', main_index: 2 };
    const main3 = { ...main1, id: 'm3', main_index: 3 };
    const all = [feeder2, main3, main2, main1, feeder];
    const primary = horseCashPlanPrimaryTables(all);
    for (const t of [picked, unpicked]) {
      const second = horseCashPlanSecondTables(all, primary, () => true, t);
      expect([...second]).toEqual(['m2', 'm3', 'f1', 'f2']);
      for (const table of [main2, main3, feeder, feeder2])
        expect(horseUnionCashTableAllowed(table, 0, now, primary, null, null, second)).toBe(true);
    }
  });
  it('nine tables of one Classic game are all seatable: no artificial table count', () => {
    const mains = Array.from({ length: 8 }, (_, i) => ({
      ...main1,
      id: `m${i + 1}`,
      main_index: i + 1,
    }));
    const all = [...mains, feeder];
    const primary = horseCashPlanPrimaryTables(all);
    expect(horseCashPlanSecondTables(all, primary, () => true, unpicked).size).toBe(8);
  });
  it('a Lightning game admits every secondary too; only an unread Lightning set stays pick-gated', () => {
    const main2 = { ...main1, id: 'm2', main_index: 2 };
    const all = [feeder2, main2, main1, feeder];
    const primary = horseCashPlanPrimaryTables(all);
    for (const t of [picked, unpicked])
      expect([...horseCashPlanSecondTables(all, primary, () => true, t, new Set([game]))]).toEqual([
        'm2',
        'f1',
        'f2',
      ]);
    expect([...horseCashPlanSecondTables(all, primary, () => true, picked, null)]).toEqual(['m2']);
    expect(horseCashPlanSecondTables(all, primary, () => true, unpicked, null).size).toBe(0);
  });
  it('twenty tables of one game are all seatable: no count, not cap_mains either', () => {
    const mains = Array.from({ length: 19 }, (_, i) => ({
      ...main1,
      id: `m${i + 1}`,
      main_index: i + 1,
    }));
    const all = [...mains, feeder];
    const primary = horseCashPlanPrimaryTables(all);
    expect(horseCashPlanSecondTables(all, primary, () => true, unpicked).size).toBe(19);
  });
  it('a closing table is never admitted, so the tick can still break it', () => {
    const closing = { ...feeder, lifecycle: 'breaking' };
    const primary = horseCashPlanPrimaryTables([main1, closing]);
    expect(horseCashPlanSecondTables([main1, closing], primary, () => true, unpicked).size).toBe(0);
  });
  it('a Main 1 horses may not sit at gives its second table nothing', () => {
    const primary = horseCashPlanPrimaryTables([main1, feeder]);
    const second = horseCashPlanSecondTables([main1, feeder], primary, () => false);
    expect(second.size).toBe(0);
    expect(horseUnionCashTableAllowed(feeder, 0, now, primary, null, null, second)).toBe(false);
  });
  it('forbidden variants stay forbidden on a second table', () => {
    const bad = { ...feeder, game_variant: 'short_deck' };
    const primary = horseCashPlanPrimaryTables([main1, bad]);
    const second = horseCashPlanSecondTables([main1, bad], primary, () => true);
    expect(horseUnionCashTableAllowed(bad, 0, now, primary, null, null, second)).toBe(false);
  });
  it('a restored variant second table follows its Main 1 inside the .50/1 ceiling only', () => {
    const restoredMain = {
      ...main1,
      cluster_id: 'a7067b2e-50f9-47b4-975c-79468f907a65',
      game_variant: 'short_deck',
      small_blind: 0.5,
      big_blind: 1,
    };
    const restoredFeeder = {
      ...feeder,
      ...restoredMain,
      id: 'f1',
      role: 'feeder',
      main_index: null,
    };
    const all = [restoredMain, restoredFeeder];
    const primary = horseCashPlanPrimaryTables(all);
    const second = horseCashPlanSecondTables(all, primary, () => true, restored);
    expect([...second]).toEqual(['f1']);
    expect(
      horseUnionCashTableAllowed(restoredFeeder, 0, restored, primary, null, null, second)
    ).toBe(true);
    const tooHigh = { ...restoredFeeder, small_blind: 1, big_blind: 2 };
    expect(horseUnionCashTableAllowed(tooHigh, 0, restored, primary, null, null, second)).toBe(
      false
    );
  });
});

describe('a game does not break right away after a human leaves (Dan 2026-11-11)', () => {
  beforeEach(() => resetHumanPresenceMemoryForTest());
  // A higher-stakes union table outside the plan: only the human exception
  // admits horses, so its dwell is observable.
  const offPlan = {
    ...high,
    id: 'dwell-table',
    cluster_id: 'unlisted-two-five',
    game_variant: 'flh',
    small_blind: 2,
    big_blind: 5,
  };
  it('keeps the human exception for the table own 30-60 minute dwell after the last human leaves', () => {
    const dwell = humanDepartureDwellMinutes(String(offPlan.id));
    const t0 = at('2026-11-12T20:00:00-06:00');
    expect(allowed(offPlan, 0, t0)).toBe(false); // no human was ever seen
    expect(allowed(offPlan, 1, t0)).toBe(true); // a person is playing
    expect(allowed(offPlan, 0, t0 + 60000)).toBe(true); // one minute after they left
    expect(allowed(offPlan, 0, t0 + dwell * 60000 - 1000)).toBe(true); // inside the dwell
    expect(allowed(offPlan, 0, t0 + dwell * 60000)).toBe(false); // the dwell has run out
  });
  it('a restart cannot erase or shorten the dwell: the table row remembers the departure', () => {
    const t0 = at('2026-11-12T20:00:00-06:00');
    const dwell = humanDepartureDwellMinutes('dwell-persisted');
    const persisted = {
      ...offPlan,
      id: 'dwell-persisted',
      last_human_seen_at: new Date(t0).toISOString(),
    };
    // Memory is empty (the beforeEach reset simulates the restart); the
    // column alone keeps the game running through the dwell.
    expect(allowed(persisted, 0, t0 + 60000)).toBe(true);
    expect(allowed(persisted, 0, t0 + dwell * 60000 - 1000)).toBe(true);
    expect(allowed(persisted, 0, t0 + dwell * 60000)).toBe(false);
    // A returning human refreshes the condition; their later departure
    // restarts the dwell from the newer of memory and the column.
    const t1 = t0 + dwell * 60000;
    expect(allowed(persisted, 1, t1)).toBe(true);
    expect(allowed(persisted, 0, t1 + 60000)).toBe(true);
    expect(allowed(persisted, 0, t1 + dwell * 60000)).toBe(false);
  });
  it('every table dwell lands inside the owner 30-60 minute window, deterministically (Dan 2026-11-29)', () => {
    for (let i = 0; i < 256; i++) {
      const minutes = humanDepartureDwellMinutes(`table-${i}`);
      expect(minutes).toBeGreaterThanOrEqual(30);
      expect(minutes).toBeLessThanOrEqual(60);
      expect(humanDepartureDwellMinutes(`table-${i}`)).toBe(minutes);
    }
  });
});
