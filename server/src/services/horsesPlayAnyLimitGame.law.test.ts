/**
 * LAW: HORSES PLAY ANY LIMIT GAME (owner November 29, 2026, 3:07 PM Chicago).
 *
 * Dan, verbatim: "5/10 IS LIMIT NOT NO LIMIT, THE STAKES BUY INS ARE LOWER TO
 * WHAT 20 BIGS I THINK? HORSES ARE ALLOWED TO PLAY ANY LIMIT GAME, REGUARDLESS
 * OF THE '1/2 LIMIT' LAW. THAT SHOULD NEVER APPLY TO LIMIT GAMES"
 *
 * Why this exists: two 5/10 fixed-limit games (minimum buy-in 500, no
 * maximum) were created on November 3 and never dealt a hand. No Horse was
 * refused for a missing seat; every Horse was refused for money, because the
 * games were priced as 5/10 no-limit games: a 1,000 chip reference buy-in
 * (12,000 / 25,000 / 40,000 by temperament), a 20,000 chip licence, and a
 * 2,000 chip entry that had to fit inside 3 to 10 percent of the roll.
 *
 * What the law pins, on the real functions:
 *   1. The <= 1/2 ceiling never reaches a limit game: the planner closes no
 *      limit table for its blinds and raises no alert for one. The non-limit
 *      exotic variants keep the ceiling exactly as it was.
 *   2. A limit game's bankroll bar is counted in the game's own buy-in (its
 *      configured minimum), for the licence and for the temperament bar, and
 *      the Horse brings that same amount. The multipliers do not move.
 *   3. Every other game is untouched: no-limit, pot-limit, tournaments and
 *      Sit & Go rows have no limit unit, and a 1/2 table keeps the October 31
 *      order.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  bankrollPolicyFor,
  bankrollTemperamentFor,
  canSit,
  referenceBuyIn,
  type BankrollTemperament,
} from './HorseBankroll.js';
import { horseCashMaximum, isFixedLimitVariant, limitBuyInUnit } from './HorseBehavior.js';
import { HorseFleetManager } from './HorseFleetManager.js';
import { horseRebuyAmount } from './HorseRebuyPolicy.js';
import { EMPTY_REJOIN_CONSTRAINTS } from './HorseRejoinConstraints.js';
import { sitVerdictFor, type SitTable, type SitVerdictContext } from './HorseSitVerdict.js';
import {
  BUYINS_TO_LICENSE,
  EXOTIC_MAX_BB,
  JAQK_CLUB_ID,
  LIMIT_MAX_TABLES_PER_VARIANT,
  MIDWAY_UNION_ID,
  buyInUnitFor,
  isLicensed,
  planExoticTrim,
  planLimitGames,
} from './StableHand.js';
import { planFloor, type FloorSnapshot, type TableSnapshot } from './StableHandController.js';
import { tagKey, type HorseState, type HorseTag } from './StableHandTags.js';

const wallet = vi.hoisted(() => ({ balance: undefined as number | undefined }));
vi.mock('./supabase/wallets.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  readSeatWalletClub: async () => 'seat-club',
  readClubChipBalances: async (_club: string, ids: string[]) =>
    wallet.balance === undefined ? new Map() : new Map([[ids[0], wallet.balance]]),
}));

/** The two games that never dealt, as their rows read on 2026-11-29. */
const LIMIT_HOLDEM: SitTable = {
  id: '69cfe1be-limit-holdem',
  name: 'Fixed Limit Holdem 5/10 Classic',
  club_id: MIDWAY_UNION_ID,
  union_id: MIDWAY_UNION_ID,
  cluster_id: '580989b9-f245-45b8-9e82-e035b10b85cb',
  game_variant: 'flh',
  small_blind: 5,
  big_blind: 10,
  min_buy_in: 500,
  max_buy_in: null,
};
const LIMIT_HI_LO: SitTable = {
  ...LIMIT_HOLDEM,
  id: '08537f88-limit-hi-lo',
  name: 'a 5/10 fixed-limit game',
  cluster_id: '0736e5db-79fe-48cf-a316-c887b5667634',
  game_variant: 'flo8',
};
/** The same blinds, no-limit: the bar here must not move. */
const NO_LIMIT: SitTable = {
  ...LIMIT_HOLDEM,
  id: 'no-limit-5-10',
  name: 'NLH 5/10 Classic',
  cluster_id: 'no-limit-game',
  game_variant: 'nlh',
  min_buy_in: 400,
  max_buy_in: 2000,
};

function horseOf(temperament: BankrollTemperament): string {
  for (let i = 0; i < 5000; i++) {
    const id = `limit-law-horse-${i}`;
    if (bankrollTemperamentFor(id) === temperament) return id;
  }
  throw new Error(`no ${temperament} horse found`);
}
const STANDARD = horseOf('standard');
const GAMBLER = horseOf('gambler');
const NIT = horseOf('nit');

type SizingFleet = {
  computeHorseBuyIn(
    table: unknown,
    horseId: string,
    bankrolls: Map<string, number>,
    bankrollsLoaded: boolean,
    seatClub: string | null | undefined,
    rejoinFloor?: number,
    note?: (e: string) => void
  ): number;
};
const fleet = new HorseFleetManager({ buttonSeatOf: () => null }) as unknown as SizingFleet;

/** What the fleet's own sizing says this Horse brings: the real function. */
function brings(horseId: string, table: SitTable, roll: number): number {
  return fleet.computeHorseBuyIn(
    table,
    horseId,
    new Map([[`${JAQK_CLUB_ID}:${horseId}`, roll]]),
    true,
    JAQK_CLUB_ID,
    undefined,
    () => undefined
  );
}

/** The candidate filter's bankroll gate, as HorseFleetManager asks it. */
function passesTemperamentBar(horseId: string, table: SitTable, roll: number): boolean {
  const ref = referenceBuyIn(
    Number(table.big_blind),
    Number(table.min_buy_in) || undefined,
    Number(table.max_buy_in) || undefined,
    limitBuyInUnit(table)
  );
  return canSit(roll, ref, bankrollPolicyFor(horseId));
}

/** The seat stage: sizing, aggregate ceiling and the licence, in one verdict. */
function verdict(horseId: string, table: SitTable, roll: number, bankrollOnly: boolean) {
  const tag: HorseTag = {
    horseId,
    clubId: JAQK_CLUB_ID,
    mode: 'cash',
    cashFreeroll: false,
    personaCash: 'regular',
    personaMtt: null,
    variants: ['nlh', 'flh', 'flo8'],
    preferredStakes: [2],
    maxTables: 4,
  };
  const state: HorseState = {
    horseId,
    restWeekday: null,
    dailyCapMinutes: null,
    minutesPlayedToday: 0,
    sessionStartBalance: null,
    cashSitsToday: {},
    twoHourWindow: {},
    countersResetOn: null,
  };
  const bankrolls = new Map([[`${JAQK_CLUB_ID}:${horseId}`, roll]]);
  const ctx: SitVerdictContext = {
    bankrollOnlyCashHorse: () => bankrollOnly,
    resolveSeatClub: () => JAQK_CLUB_ID,
    sizeBuyIn: (t, id, club, floor) => ({
      buyIn: fleet.computeHorseBuyIn(t, id, bankrolls, true, club, floor, () => undefined),
      telemetry: [],
    }),
    bankrolls,
    bankrollsLoaded: true,
    rejoin: EMPTY_REJOIN_CONSTRAINTS,
    horseTables: new Map(),
    horseExposure: new Map(),
    activeClubOf: new Map(),
    activeHostOf: new Map(),
    book: {
      tags: new Map([[tagKey(horseId, JAQK_CLUB_ID), tag]]),
      states: new Map([[horseId, state]]),
      tagsReadAt: 0,
      statesReadAt: 0,
    },
    nowMs: Date.UTC(2026, 10, 29, 21, 7, 0),
    todayKey: '2026-11-29',
    chicagoWeekday: 0,
    killed: false,
    maxTablesPerHorse: 4,
  };
  return sitVerdictFor(horseId, table, ctx);
}

describe('the <= 1/2 ceiling never applies to a limit game', () => {
  it('the planner keeps a 5/10 limit table: it is not closed for its blinds', () => {
    for (const variant of ['flh', 'flo8']) {
      const p = planLimitGames([{ tableId: 'five-ten', variant, bb: 10, seated: 0 }], 100);
      expect(p.close).toEqual([]);
      expect(p.keep).toEqual(['five-ten']);
    }
    // Every rung the platform deals, in one go.
    for (const bb of [0.5, 1, 2, 5, 10, 20, 50]) {
      expect(planLimitGames([{ tableId: 't', variant: 'flh', bb, seated: 3 }], 100).close).toEqual(
        []
      );
    }
  });

  it('the count cap and the floor are what they were, and they count tables, not stakes', () => {
    expect(LIMIT_MAX_TABLES_PER_VARIANT).toBe(2);
    const over = planLimitGames(
      [
        { tableId: 'a', variant: 'flh', bb: 10, seated: 9 },
        { tableId: 'b', variant: 'flh', bb: 2, seated: 5 },
        { tableId: 'c', variant: 'flh', bb: 5, seated: 1 },
      ],
      100
    );
    expect(over.close).toEqual(['c']);
    expect(over.keep.sort()).toEqual(['a', 'b']);
    expect(planLimitGames([], 100).mayOpen).toBe(1);
    expect(planLimitGames([], 3).mayOpen).toBe(0);
    // A 5/10 table counts toward the floor: nothing more is opened beside it.
    expect(
      planLimitGames([{ tableId: 'a', variant: 'flo8', bb: 10, seated: 0 }], 100).mayOpen
    ).toBe(0);
  });

  it('the non-limit exotic variants keep the ceiling exactly as it was', () => {
    expect(EXOTIC_MAX_BB).toBe(2);
    for (const variant of ['pineapple', 'short_deck', 'plo8']) {
      const p = planExoticTrim([{ tableId: 'hi', variant, bb: 5, seated: 3 }], 100);
      expect(p.close).toEqual(['hi']);
      expect(p.doNotAutoReopen).toEqual(['hi']);
    }
  });

  it('the floor plan closes and alerts on an exotic above 1/2 and on no limit table', () => {
    const seated = (id: string) => ({
      horseId: id,
      sittingOut: false,
      minutesAtTable: 30,
      isRed: false,
      stack: 100,
    });
    const table = (o: Partial<TableSnapshot> & { tableId: string }): TableSnapshot => ({
      hostId: MIDWAY_UNION_ID,
      variant: 'nlh',
      sb: 1,
      bb: 2,
      maxPlayers: 6,
      occupied: 6,
      humansSeated: 0,
      humansWaiting: 0,
      seatedHorses: Array.from({ length: 6 }, (_, i) => seated(`${o.tableId}-h${i}`)),
      status: 'running',
      ...o,
    });
    const snap: FloorSnapshot = {
      chicagoHour: 19,
      chicagoMinute: 0,
      killed: false,
      hosts: [
        {
          hostId: MIDWAY_UNION_ID,
          n: 584,
          uniqueLive: 100,
          tables: [
            table({ tableId: 'limit-holdem-5-10', variant: 'flh', sb: 5, bb: 10 }),
            table({ tableId: 'limit-hi-lo-5-10', variant: 'flo8', sb: 5, bb: 10 }),
            table({ tableId: 'exotic-2-5', variant: 'pineapple', sb: 2, bb: 5 }),
          ],
        },
      ],
    };
    const p = planFloor(snap);
    expect(p.close).toContain('exotic-2-5');
    expect(p.close).not.toContain('limit-holdem-5-10');
    expect(p.close).not.toContain('limit-hi-lo-5-10');
    const above = p.alerts.filter((a) => a.startsWith('exotic_above_half'));
    expect(above).toHaveLength(1);
    expect(above[0]).toContain('table=exotic-2-5');
  });
});

describe("a limit game's bankroll bar is counted in the game's own buy-in", () => {
  it('the unit is the configured minimum of a fixed-limit cash table, and nothing else', () => {
    expect(limitBuyInUnit(LIMIT_HOLDEM)).toBe(500);
    expect(limitBuyInUnit(LIMIT_HI_LO)).toBe(500);
    expect(limitBuyInUnit({ ...LIMIT_HOLDEM, game_variant: ' FLH ' })).toBe(500);
    // No configured minimum: today's 100 big blind unit stays.
    expect(limitBuyInUnit({ ...LIMIT_HOLDEM, min_buy_in: null })).toBeNull();
    expect(limitBuyInUnit({ ...LIMIT_HOLDEM, min_buy_in: 0 })).toBeNull();
    expect(buyInUnitFor(10, null)).toBe(1000);
    expect(buyInUnitFor(10, 500)).toBe(500);
    expect(isFixedLimitVariant('flh')).toBe(true);
    expect(isFixedLimitVariant('flo8')).toBe(true);
    for (const v of ['nlh', 'plo4', 'plo5', 'plo6', 'plo8', 'pineapple', 'short_deck', ''])
      expect(isFixedLimitVariant(v)).toBe(false);
  });

  it('the licence is twenty of the limit buy-in, not twenty no-limit stacks', () => {
    expect(BUYINS_TO_LICENSE).toBe(20);
    const unit = limitBuyInUnit(LIMIT_HOLDEM);
    expect(isLicensed(10_000, 10, unit)).toBe(true);
    expect(isLicensed(9_999.99, 10, unit)).toBe(false);
    // The same roll at 5/10 no-limit: twenty 100 big blind stacks, as before.
    expect(isLicensed(10_000, 10, limitBuyInUnit(NO_LIMIT))).toBe(false);
    expect(isLicensed(19_999, 10)).toBe(false);
    expect(isLicensed(20_000, 10)).toBe(true);
  });

  it('the temperament bar is 12 / 25 / 40 of the limit buy-in, and the multipliers did not move', () => {
    expect(bankrollPolicyFor(GAMBLER).buyInsToSit).toBe(12);
    expect(bankrollPolicyFor(STANDARD).buyInsToSit).toBe(25);
    expect(bankrollPolicyFor(NIT).buyInsToSit).toBe(40);
    for (const table of [LIMIT_HOLDEM, LIMIT_HI_LO]) {
      expect(passesTemperamentBar(GAMBLER, table, 6_000)).toBe(true);
      expect(passesTemperamentBar(GAMBLER, table, 5_999)).toBe(false);
      expect(passesTemperamentBar(STANDARD, table, 12_500)).toBe(true);
      expect(passesTemperamentBar(STANDARD, table, 12_499)).toBe(false);
      expect(passesTemperamentBar(NIT, table, 20_000)).toBe(true);
      expect(passesTemperamentBar(NIT, table, 19_999)).toBe(false);
    }
    // 5/10 no-limit is still counted in 1,000 chip buy-ins.
    expect(passesTemperamentBar(GAMBLER, NO_LIMIT, 11_999)).toBe(false);
    expect(passesTemperamentBar(STANDARD, NO_LIMIT, 24_999)).toBe(false);
    expect(passesTemperamentBar(NIT, NO_LIMIT, 39_999)).toBe(false);
  });

  it('a Horse brings the limit buy-in: a legal amount, the one its bar was counted in', () => {
    for (const table of [LIMIT_HOLDEM, LIMIT_HI_LO]) {
      expect(brings(STANDARD, table, 12_500)).toBe(500);
      expect(horseCashMaximum(table, 2000)).toBe(500);
      expect(brings(GAMBLER, table, 10_000)).toBe(500);
      expect(brings(NIT, table, 20_000)).toBe(500);
      // Never above the unit, however rich the Horse.
      expect(brings(STANDARD, table, 1_000_000)).toBe(500);
      // A share of the roll that does not reach the minimum is no seat at all.
      expect(brings(STANDARD, table, 9_999)).toBe(0);
    }
    // A limit table that DOES configure a maximum keeps the October 26 order.
    expect(horseCashMaximum({ ...LIMIT_HOLDEM, max_buy_in: 1500 }, 1500)).toBe(1500);
  });

  it('a standard Horse holding 12,500 passes every money gate at both games', () => {
    for (const table of [LIMIT_HOLDEM, LIMIT_HI_LO]) {
      for (const bankrollOnly of [true, false]) {
        const v = verdict(STANDARD, table, 12_500, bankrollOnly);
        expect(v.ok).toBe(true);
        if (v.ok) expect(v.buyIn).toBe(500);
        expect(passesTemperamentBar(STANDARD, table, 12_500)).toBe(true);
      }
    }
  });

  it('a Horse holding 10,000 passes when its temperament bar is at or under the licence', () => {
    // The licence is 20 x 500 = 10,000. A gambler (12 buy-ins) is inside it.
    for (const table of [LIMIT_HOLDEM, LIMIT_HI_LO]) {
      const v = verdict(GAMBLER, table, 10_000, true);
      expect(v.ok).toBe(true);
      if (v.ok) expect(v.buyIn).toBe(500);
      expect(passesTemperamentBar(GAMBLER, table, 10_000)).toBe(true);
      // One chip under the licence is refused by the licence.
      const under = verdict(GAMBLER, table, 9_999, true);
      expect(under.ok).toBe(false);
      if (!under.ok) expect(under.reason).toBe('brm');
    }
    /* A standard Horse needs 25 x 500 = 12,500: the multiplier is the owner's
       and this law does not move it. At 10,000 it clears the licence and is
       refused by its own temperament bar. */
    expect(isLicensed(10_000, 10, limitBuyInUnit(LIMIT_HOLDEM))).toBe(true);
    expect(passesTemperamentBar(STANDARD, LIMIT_HOLDEM, 10_000)).toBe(false);
  });

  it('the same Horse is still refused at a 5/10 no-limit table', () => {
    for (const [horseId, roll] of [
      [STANDARD, 12_500],
      [STANDARD, 10_000],
      [GAMBLER, 10_000],
    ] as const) {
      expect(passesTemperamentBar(horseId, NO_LIMIT, roll)).toBe(false);
      expect(isLicensed(roll, 10, limitBuyInUnit(NO_LIMIT))).toBe(false);
      expect(brings(horseId, NO_LIMIT, roll)).toBe(0);
      expect(verdict(horseId, NO_LIMIT, roll, true).ok).toBe(false);
    }
  });

  it('a reload at a limit table is the limit buy-in, from the same bar', async () => {
    const request = {
      clubId: 'club',
      tableId: 'table',
      userId: STANDARD,
      bigBlind: 10,
      smallBlind: 5,
      minBuyIn: 500,
      maxBuyIn: null,
      rebuysTaken: 0,
    };
    wallet.balance = 12_500;
    expect(await horseRebuyAmount({ ...request, variant: 'flh' })).toBe(500);
    expect(await horseRebuyAmount({ ...request, variant: 'flo8' })).toBe(500);
    wallet.balance = 12_499;
    expect(await horseRebuyAmount({ ...request, variant: 'flh' })).toBe(0);
    // No-limit at the same blinds: the 200 big blind maximum, or nothing.
    wallet.balance = 12_500;
    expect(await horseRebuyAmount({ ...request, variant: 'nlh', minBuyIn: 400 })).toBe(0);
    wallet.balance = 1_000_000;
    expect(await horseRebuyAmount({ ...request, variant: 'nlh', minBuyIn: 400 })).toBe(2000);
  });
});

describe('every other game is untouched', () => {
  it('a no-limit or pot-limit table has no limit unit and is priced as before', () => {
    for (const variant of ['nlh', 'plo4', 'plo5', 'plo6', 'plo8', 'pineapple', 'short_deck']) {
      for (const [sb, bb, min, max] of [
        [0.5, 1, 40, 200],
        [2, 5, 200, 1000],
        [5, 10, 400, 2000],
        [5, 10, 500, null],
        [25, 50, null, null],
      ] as const) {
        const table = {
          game_variant: variant,
          small_blind: sb,
          big_blind: bb,
          min_buy_in: min,
          max_buy_in: max,
        };
        const unit = limitBuyInUnit(table);
        expect(unit).toBeNull();
        const fallback = Number(max) || bb * 200;
        expect(horseCashMaximum(table, fallback)).toBe(fallback);
        expect(referenceBuyIn(bb, min ?? undefined, max ?? undefined, unit)).toBe(
          referenceBuyIn(bb, min ?? undefined, max ?? undefined)
        );
        for (const roll of [0, 1999, 2000, 19_999, 20_000, 100_000])
          expect(isLicensed(roll, bb, unit)).toBe(roll >= 20 * 100 * bb);
      }
    }
  });

  it('a tournament or Sit & Go row never has a limit unit, whatever its variant', () => {
    const event = { ...LIMIT_HOLDEM, tournament_id: 'an-event' };
    expect(limitBuyInUnit(event)).toBeNull();
    expect(limitBuyInUnit({ ...LIMIT_HI_LO, is_tournament: true })).toBeNull();
    expect(horseCashMaximum(event, 2000)).toBe(2000);
    expect(limitBuyInUnit(null)).toBeNull();
    expect(limitBuyInUnit(undefined)).toBeNull();
  });

  it('a 1/2 limit table keeps the October 31 order: the legal maximum, no limit unit', () => {
    const oneTwo = { ...LIMIT_HOLDEM, small_blind: 1, big_blind: 2, min_buy_in: 100 };
    expect(limitBuyInUnit(oneTwo)).toBeNull();
    expect(horseCashMaximum(oneTwo, 400)).toBe(400);
    expect(brings(STANDARD, oneTwo, 400)).toBe(400);
    expect(brings(STANDARD, oneTwo, 399)).toBe(0);
  });

  it('the fleet asks these questions where it seats, tops up and reloads', () => {
    const src = (f: string) => readFileSync(join(__dirname, f), 'utf8');
    const fleetSrc = src('HorseFleetManager.ts');
    // The stake tag and the merit band do not refuse a limit table.
    expect(fleetSrc).toMatch(
      /let stakeOk = bankrollOnly \? true : tagAllowsStake\(tag, Number\(table\.big_blind\)\);\s*if \(isFixedLimitVariant\(table\.game_variant\)\) stakeOk = true;/
    );
    // The candidate bar is counted in the limit unit.
    expect(fleetSrc).toMatch(
      /Number\(\(table as any\)\.max_buy_in\) \|\| undefined,\s*limitBuyInUnit\(table\)\s*\);\s*if \(\s*isMaximumHorseCashStake\(table\)/
    );
    // The entry is sized from the same unit.
    expect(fleetSrc).toContain(
      'const maxB = horseCashMaximum(table, Number(table.max_buy_in) || table.big_blind * 200);'
    );
    // The licence is handed the unit.
    expect(src('HorseSitVerdict.ts')).toContain('limitBuyInUnit: limitBuyInUnit(table),');
    // Top-ups and the session verdict read the same unit: the top-up target
    // is the unit, and the reference clamped under it is the unit as well.
    const rotator = src('HorseSessionRotator.ts');
    expect(rotator.match(/const tableMax = horseCashMaximum\(/g)?.length).toBe(2);
    expect(referenceBuyIn(10, 500, horseCashMaximum(LIMIT_HOLDEM, 2000))).toBe(500);
    expect(referenceBuyIn(10, 400, horseCashMaximum(NO_LIMIT, 2000))).toBe(1000);
  });
});
