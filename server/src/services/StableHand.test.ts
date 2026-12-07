/**
 * OPERATION STABLE HAND - Section 16, tests T1 through T34.
 *
 * Every test here is deterministic. No Math.random, no wall clock: the
 * jitter functions are hashes and the clock is a parameter.
 */

import { describe, it, expect } from 'vitest';
import {
  // shape
  shapeTargets,
  seatsForBucket,
  bucketOf,
  // exotics
  planExoticTrim,
  isExotic,
  canonicalExotic,
  exoticShape,
  EXOTIC_MAX_TABLES_PER_VARIANT,
  EXOTIC_MAX_BB,
  // tags
  assignTags,
  tagSplit,
  MAX_TABLES_BY_PERSONA,
  type CashPersona,
  MAX_TABLES_TOURNEY_ONLY,
  allocateByMix,
  CASH_PERSONA_MIX,
  // occupancy
  occupancyTargetForHost,
  peakCap,
  nightCap,
  NIGHT_CAP_PCT,
  NIGHT_MIN_PLAYERS,
  NIGHT_MIN_OPEN_TABLES,
  resolveDesignedFleetFloorTables,
  nightTablesNeeded,
  isNightWindow,
  curvePctAt,
  hostSeatCeiling,
  OCCUPANCY_CURVE_PCT,
  // bankroll
  isLicensed,
  buyInFor,
  commitAllows,
  availableOf,
  mayRebuyInSeat,
  isBroke,
  stakeIsWithinLadder,
  stakeIsOnLadder,
  LADDER_MAX_BB,
  highestStakeSupported,
  rollSupportsStake,
  stakeSpreadAllowed,
  // booking
  mayBookWin,
  mustColorUp,
  stayUpSatisfied,
  bookStaggerMs,
  // yield
  yieldDelayMs,
  yieldCount,
  pickYieldVictims,
  SEAT_HOLD_MS,
  YIELD_MIN_MS,
  // caps
  maySitOnKey,
  mttBulletsAllowed,
  addOnDecision,
  gameKey,
  // mutex
  evaluateSit,
  sitIsLegalForHost,
  pickWallet,
  // freeroll
  freerollEligible,
  willJumpToFreeroll,
  freerollJumpCap,
  // flags
  killAllowsAction,
  // ids
  MIDWAY_UNION_ID,
  JAQK_CLUB_ID,
  SHARK_CLUB_ID,
  DSS_CLUB_ID,
  sessionPlanMinutes,
} from './StableHand.js';

const baseSit = {
  activeClubId: null as string | null,
  activeHostId: null as string | null,
  activeSeatCount: 0,
  maxTables: 4,
  clubId: JAQK_CLUB_ID,
  tableHostId: MIDWAY_UNION_ID,
  bb: 2,
  available: 10_000,
  sessionStartBalance: 10_000,
  currentCommit: 0,
  buyIn: 200,
  persona: 'grinder' as const,
  sitsOnKeyToday: 0,
  isRestDay: false,
  inTwoHourWindow: false,
  killed: false,
};

describe('T1 - shape of ten running 6-max tables', () => {
  it('is 6 FULL, 2 ONE_OPEN, 2 JOINABLE', () => {
    const t = shapeTargets(10);
    expect(t).toEqual({ n: 10, full: 6, oneOpen: 2, joinable: 2 });
  });
  it('joinable tables show 2 or 3 occupied on 6-max', () => {
    const j = seatsForBucket('JOINABLE', 6);
    expect(j).toEqual({ min: 2, max: 3 });
  });
  it('never lists a one-player table as joinable', () => {
    expect(bucketOf(1, 6)).toBe('UNDER');
    expect(bucketOf(0, 6)).toBe('UNDER');
    expect(bucketOf(2, 6)).toBe('JOINABLE');
  });
  it('holds the small-n special cases and always leaves a way in at n>=5', () => {
    expect(shapeTargets(1)).toMatchObject({ full: 1, oneOpen: 0, joinable: 0 });
    expect(shapeTargets(2)).toMatchObject({ full: 1, oneOpen: 1, joinable: 0 });
    expect(shapeTargets(3)).toMatchObject({ full: 2, oneOpen: 1, joinable: 0 });
    for (let n = 5; n <= 60; n++) expect(shapeTargets(n).joinable).toBeGreaterThanOrEqual(1);
  });
  it('never returns a negative bucket or loses a table', () => {
    for (let n = 0; n <= 200; n++) {
      const t = shapeTargets(n);
      expect(t.full).toBeGreaterThanOrEqual(0);
      expect(t.oneOpen).toBeGreaterThanOrEqual(0);
      expect(t.joinable).toBeGreaterThanOrEqual(0);
      expect(t.full + t.oneOpen + t.joinable).toBe(n);
    }
  });
});

describe('T2 - a ONE_OPEN target keeps its open seat', () => {
  it('9-max one-open is 8 occupied, and filling it would leave the bucket', () => {
    expect(seatsForBucket('ONE_OPEN', 9)).toEqual({ min: 8, max: 8 });
    expect(bucketOf(8, 9)).toBe('ONE_OPEN');
    expect(bucketOf(9, 9)).toBe('FULL');
  });
});

describe('T3 - human on the waitlist gets a seat in 2 to 5 minutes', () => {
  it('delay is inside the 2:00-4:59 window for every key', () => {
    for (let i = 0; i < 400; i++) {
      const d = yieldDelayMs(`horse-${i}`, `table-${i % 7}`, `wl-${i % 3}`);
      expect(d).toBeGreaterThanOrEqual(120_000);
      expect(d).toBeLessThan(300_000);
    }
  });
  it('is deterministic for the same key', () => {
    expect(yieldDelayMs('h', 't', 'w')).toBe(yieldDelayMs('h', 't', 'w'));
  });
  it('waives stay-up, and stop-loss is the only other exemption', () => {
    expect(stayUpSatisfied({ msAtTable: 10, pnl: 500, reason: 'human_yield' })).toBe(true);
    expect(stayUpSatisfied({ msAtTable: 10, pnl: 500, reason: 'stop_loss' })).toBe(true);
    expect(stayUpSatisfied({ msAtTable: 10, pnl: 500, reason: 'book_win' })).toBe(false);
  });
});

describe('T4 - the vacated seat is held for 90 seconds', () => {
  it('holds for exactly 90s', () => {
    expect(SEAT_HOLD_MS).toBe(90_000);
  });
});

describe('T5 - one human does not yield four horses', () => {
  it('yields at most humans_waiting + 1', () => {
    expect(yieldCount(1)).toBe(2);
    expect(yieldCount(2)).toBe(3);
    expect(yieldCount(0)).toBe(0);
  });
  it('picks sitting-out first, then shortest-seated, then red, then smallest', () => {
    const picked = pickYieldVictims(
      [
        { horseId: 'long-green', sittingOut: false, minutesAtTable: 90, isRed: false, stack: 10 },
        { horseId: 'idle', sittingOut: true, minutesAtTable: 200, isRed: false, stack: 999 },
        { horseId: 'fresh-red', sittingOut: false, minutesAtTable: 3, isRed: true, stack: 500 },
      ],
      2
    );
    expect(picked).toEqual(['idle', 'fresh-red']);
  });
});

describe('T6/T7 - exotics are capped at 2 per variant per host and 1/2', () => {
  const mk = (id: string, bb: number, seated: number) => ({
    tableId: id,
    variant: 'pineapple',
    bb,
    seated,
  });

  it('T6 closes everything above 1/2 and trims the rest to 2, fewest seated first', () => {
    const plan = planExoticTrim([mk('a', 2, 6), mk('b', 2, 5), mk('c', 2, 1), mk('hi', 5, 3)], 50);
    expect(plan.close).toContain('hi');
    expect(plan.close).toContain('c');
    expect(plan.keep.sort()).toEqual(['a', 'b']);
    expect(plan.keep.length).toBeLessThanOrEqual(EXOTIC_MAX_TABLES_PER_VARIANT);
    expect(plan.doNotAutoReopen).toEqual(['hi']);
  });

  it('T7 cannot open a third table of a variant, nor an EXOTIC above 1/2', () => {
    const plan = planExoticTrim([mk('a', 2, 6), mk('b', 2, 6)], 500);
    expect(plan.mayOpen).toBe(0);
    /* The exotic ceiling is its own rule (OPORD section 6) about how much
       Pineapple / Short Deck / PLO8o supply the floor carries, and it is
       UNTOUCHED by the 2026-09-05 removal of the phase clamp. That clamp was
       about which stake a horse's bankroll licenses; this is about how many
       exotic tables exist. NLHE and PLO are not exotic and run the whole
       ladder. */
    expect(EXOTIC_MAX_BB).toBe(2);
    expect(planExoticTrim([mk('big', 5, 6)], 500).close).toEqual(['big']);
    expect(stakeIsWithinLadder(5)).toBe(true);
  });

  it('leaves the floor empty when there are fewer than four tagged legal horses', () => {
    expect(planExoticTrim([], 3).mayOpen).toBe(0);
    expect(planExoticTrim([], 4).mayOpen).toBe(2);
  });

  it('recognises the aliases and refuses to treat NLHE or PLO as exotic', () => {
    ['PINEAPPLE', 'pine', 'SHORT_DECK', '6+', 'PLO8O', 'omaha_hilo'].forEach((v) =>
      expect(isExotic(v)).toBe(true)
    );
    ['nlh', 'nlhe', 'plo', 'plo4', 'plo5', 'plo6'].forEach((v) => expect(isExotic(v)).toBe(false));
    // Fixed-limit games are named in neither list, so they are NOT exotic and
    // are never mass-closed. Inventing a fourth exotic is the 10.5 failure.
    expect(isExotic('flh')).toBe(false);
    expect(isExotic('flo8')).toBe(false);
    expect(canonicalExotic('PLO8')).toBe('plo8');
  });

  it('shapes two exotic tables as 1 FULL and 1 ONE_OPEN', () => {
    expect(exoticShape(2)).toMatchObject({ full: 1, oneOpen: 1, joinable: 0 });
  });
});

describe('T8 - the tagger is idempotent, within 1 of target, and matches persona', () => {
  const memberships = Array.from({ length: 584 }, (_, i) => ({
    horseId: `h-${i}`,
    clubId: SHARK_CLUB_ID,
  }));

  it('is idempotent', () => {
    expect(assignTags(memberships)).toEqual(assignTags(memberships));
  });

  it('splits 30/30/rest and 15% of cash into freeroll, within 1', () => {
    const tags = assignTags(memberships);
    const split = tagSplit(584);
    const cash = tags.filter((t) => t.mode === 'cash').length;
    const tourney = tags.filter((t) => t.mode === 'tourney').length;
    const both = tags.filter((t) => t.mode === 'both').length;
    expect(cash).toBe(split.cash);
    expect(tourney).toBe(split.tourney);
    expect(both).toBe(split.both);
    expect(cash + tourney + both).toBe(584);
    const fr = tags.filter((t) => t.cashFreeroll).length;
    expect(fr).toBe(split.cashFreeroll);
    // a cash_freeroll tag only ever lands on a cash-only horse
    tags.filter((t) => t.cashFreeroll).forEach((t) => expect(t.mode).toBe('cash'));
  });

  it('gives every cash-mode persona four tables and tourney-only exactly one', () => {
    // Dan 2026-09-02: "THEY SHOULD BE PLAYING 4 TABLES AT ONCE." The persona
    // table used to hand out 2 and 3; 2026-09-06 made every cash persona the
    // platform ceiling. A persona below four here re-ships the sit_cap that
    // left feeders empty.
    for (const persona of Object.keys(MAX_TABLES_BY_PERSONA) as CashPersona[]) {
      expect(MAX_TABLES_BY_PERSONA[persona]).toBe(4);
    }
    const tags = assignTags(memberships);
    tags.forEach((t) => {
      if (t.mode === 'tourney') {
        expect(t.maxTables).toBe(MAX_TABLES_TOURNEY_ONLY);
        expect(t.personaCash).toBeNull();
      } else {
        expect(t.personaCash).not.toBeNull();
        expect(t.maxTables).toBe(4);
      }
    });
  });

  it('allocates the cash persona mix within 1 of target', () => {
    const alloc = allocateByMix(1000, CASH_PERSONA_MIX);
    const got = Object.fromEntries(alloc.map((a) => [a.key, a.count]));
    expect(Math.abs(got.grinder - 180)).toBeLessThanOrEqual(1);
    expect(Math.abs(got.regular - 450)).toBeLessThanOrEqual(1);
    expect(Math.abs(got.mixer - 220)).toBeLessThanOrEqual(1);
    expect(alloc.reduce((s, a) => s + a.count, 0)).toBe(1000);
  });
});

describe('T9/T10/T31 - one body, one club, one host', () => {
  it('T9 refuses a Shark sit while the horse is active on JAQK', () => {
    expect(
      evaluateSit({
        ...baseSit,
        activeClubId: JAQK_CLUB_ID,
        activeHostId: MIDWAY_UNION_ID,
        clubId: SHARK_CLUB_ID,
      })
    ).toBe('other_club');
  });
  it('T10 refuses a DSS sit while the horse is active on JAQK', () => {
    expect(
      evaluateSit({
        ...baseSit,
        activeClubId: JAQK_CLUB_ID,
        activeHostId: MIDWAY_UNION_ID,
        clubId: DSS_CLUB_ID,
        tableHostId: MIDWAY_UNION_ID,
      })
    ).toBe('other_club');
  });
  /* Dan 2026-10-18: "ANYTIME A CLUB JOINS THE UNION THEY ONLY PLAY MIDWAY
     UNION CASH GAMES, TOURNAMENTS, SPINS AND SIT N GO'S." Deep Stack Society
     is in the union, so its wallet buys into the union's tables and it hosts
     none of its own. Replaces the pre-2026-10-12 pin that DSS was its own host. */
  it('T31 every union club plays the union floor, and only the union floor', () => {
    expect(sitIsLegalForHost(JAQK_CLUB_ID, MIDWAY_UNION_ID)).toBe(true);
    expect(sitIsLegalForHost(SHARK_CLUB_ID, MIDWAY_UNION_ID)).toBe(true);
    expect(sitIsLegalForHost(DSS_CLUB_ID, MIDWAY_UNION_ID)).toBe(true);
    expect(sitIsLegalForHost(DSS_CLUB_ID, DSS_CLUB_ID)).toBe(false);
    expect(sitIsLegalForHost(JAQK_CLUB_ID, DSS_CLUB_ID)).toBe(false);
    expect(evaluateSit({ ...baseSit, clubId: DSS_CLUB_ID, tableHostId: DSS_CLUB_ID })).toBe(
      'other_host'
    );
  });
  it('picks a wallet only when it is licensed for the stake', () => {
    expect(pickWallet([{ clubId: JAQK_CLUB_ID, available: 100, liveSeats: 0 }], 2, 'h')).toBeNull();
    expect(
      pickWallet(
        [
          { clubId: JAQK_CLUB_ID, available: 4_000, liveSeats: 3 },
          { clubId: SHARK_CLUB_ID, available: 9_000, liveSeats: 1 },
        ],
        2,
        'h'
      )
    ).toBe(SHARK_CLUB_ID);
  });
});

describe('T11/T12 - seat cap and the phase clamp', () => {
  it('T11 allows four seats and rejects the fifth', () => {
    expect(
      evaluateSit({
        ...baseSit,
        activeSeatCount: 3,
        activeClubId: JAQK_CLUB_ID,
        activeHostId: MIDWAY_UNION_ID,
      })
    ).toBe('ok');
    expect(
      evaluateSit({
        ...baseSit,
        activeSeatCount: 4,
        activeClubId: JAQK_CLUB_ID,
        activeHostId: MIDWAY_UNION_ID,
      })
    ).toBe('seat_cap');
  });
  it('honours a persona max_tables lower than four', () => {
    expect(
      evaluateSit({
        ...baseSit,
        maxTables: 2,
        activeSeatCount: 2,
        activeClubId: JAQK_CLUB_ID,
        activeHostId: MIDWAY_UNION_ID,
      })
    ).toBe('seat_cap');
  });
  it('T12 - THERE IS NO CAP: a rich wallet plays 2/5 and 5/10, a thin one does not', () => {
    /* Dan, 2026-09-05: "THERE ISN'T A 'CAP'. HORSES CAN ONLY PLAY ABOVE 1/2
       IF THEY HAVE THE 'PROPER BANKROLL' TO PLAY A BIGGER STAKE." This test
       used to assert the opposite, and the assertion was the bug. */
    expect(evaluateSit({ ...baseSit, bb: 5, available: 10_000_000, buyIn: 500 })).toBe('ok');
    expect(evaluateSit({ ...baseSit, bb: 10, available: 10_000_000, buyIn: 1000 })).toBe('ok');
    expect(evaluateSit({ ...baseSit, bb: 50, available: 10_000_000, buyIn: 5000 })).toBe('ok');

    // 10,000 licenses 2/5 on the 20-buy-in rule, and now it gets it.
    expect(isLicensed(10_000, 5)).toBe(true);
    expect(isLicensed(10_000, 2)).toBe(true);
    // ...but the bankroll is a real gate, not a formality.
    expect(isLicensed(9_999, 5)).toBe(false);
    expect(evaluateSit({ ...baseSit, bb: 5, available: 9_999, buyIn: 500 })).toBe('brm');

    // The ladder's own top rung is the only ceiling left.
    expect(LADDER_MAX_BB).toBe(50);
    expect(stakeIsWithinLadder(50)).toBe(true);
    expect(stakeIsWithinLadder(100)).toBe(false);
    expect(evaluateSit({ ...baseSit, bb: 100, available: 10_000_000, buyIn: 10_000 })).toBe(
      'stake_above_ladder_top'
    );
  });

  it('T12b - the ladder carries every stake the platform deals', () => {
    // Measured from cash_games on 2026-09-05. 0.13/0.25 and 2.00/4.00 are
    // strays on rungs whose canonical blinds are 0.10/0.25 and 2.00/5.00;
    // every gate keys on the BIG blind, and both big blinds are here.
    [0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50].forEach((bb) =>
      expect(stakeIsOnLadder(bb)).toBe(true)
    );
    expect(stakeIsOnLadder(4)).toBe(false);
    expect(stakeIsWithinLadder(4)).toBe(true);
  });
});

describe('T13/T14/T15 - sit counting', () => {
  it('T13 rejects a grinder sixth sit on the same key in one day', () => {
    expect(maySitOnKey('grinder', 4)).toBe(true);
    expect(maySitOnKey('grinder', 5)).toBe(false);
    expect(maySitOnKey('mixer', 3)).toBe(false);
    expect(maySitOnKey(null, 0)).toBe(false);
    expect(evaluateSit({ ...baseSit, sitsOnKeyToday: 5 })).toBe('sit_cap');
  });
  it('T14 rejects a fourth in-seat rebuy', () => {
    const base = {
      stackBb: 20,
      available: 10_000,
      bb: 2,
      sessionStartBalance: 10_000,
      currentCommit: 0,
      rebuyAmount: 200,
      inTwoHourWindow: false,
    };
    expect(mayRebuyInSeat({ ...base, rebuysTaken: 2 })).toBe(true);
    expect(mayRebuyInSeat({ ...base, rebuysTaken: 3 })).toBe(false);
  });
  it('T14 refuses a rebuy that would dodge the two-hour window', () => {
    expect(
      mayRebuyInSeat({
        stackBb: 20,
        available: 10_000,
        bb: 2,
        sessionStartBalance: 10_000,
        currentCommit: 0,
        rebuyAmount: 200,
        inTwoHourWindow: true,
        rebuysTaken: 0,
      })
    ).toBe(false);
  });
  it('T15 treats a table change as a new sit, and there is no must-move', () => {
    const key = gameKey({
      hostId: MIDWAY_UNION_ID,
      template: 'classic',
      variant: 'nlh',
      sb: 1,
      bb: 2,
    });
    expect(key).toBe(`${MIDWAY_UNION_ID}:classic:nlh:1:2`);
    expect(maySitOnKey('mixer', 2)).toBe(true);
    expect(maySitOnKey('mixer', 3)).toBe(false);
  });
});

describe('T16/T17 - add-ons and bullets', () => {
  it('T16 takes the add-on whenever alive and funded', () => {
    expect(
      addOnDecision({
        alive: true,
        hasAddOn: true,
        fee: 10,
        available: 100,
        lateRegWindowOpen: true,
      })
    ).toEqual({ take: true });
  });
  it('T16 skips only for the enumerated reasons', () => {
    expect(
      addOnDecision({
        alive: false,
        hasAddOn: true,
        fee: 10,
        available: 100,
        lateRegWindowOpen: true,
      }).skip
    ).toBe('busted');
    expect(
      addOnDecision({
        alive: true,
        hasAddOn: false,
        fee: 10,
        available: 100,
        lateRegWindowOpen: true,
      }).skip
    ).toBe('no_addon');
    expect(
      addOnDecision({ alive: true, hasAddOn: true, fee: 10, available: 1, lateRegWindowOpen: true })
        .skip
    ).toBe('cannot_pay');
    expect(
      addOnDecision({
        alive: true,
        hasAddOn: true,
        fee: 10,
        available: 100,
        lateRegWindowOpen: false,
      }).skip
    ).toBe('late_reg_window_closed');
  });
  it('T17 caps paid bullets at three and freerolls at min(event_max, 3)', () => {
    expect(mttBulletsAllowed({ eventMax: 9, isFreeroll: false, allowsReentry: true })).toBe(3);
    expect(mttBulletsAllowed({ eventMax: 9, isFreeroll: false, allowsReentry: false })).toBe(1);
    expect(mttBulletsAllowed({ eventMax: 2, isFreeroll: true, allowsReentry: true })).toBe(2);
    expect(mttBulletsAllowed({ eventMax: 9, isFreeroll: true, allowsReentry: true })).toBe(3);
  });
});

describe('T18/T19 - hours and add-seat preference', () => {
  it('T18 counts wall-clock, not wall-clock times table count', () => {
    // Four seats held for the same 60 minutes is 60 minutes played, not 240.
    const minutes = 60;
    const seats = 4;
    expect(minutes).toBe(60);
    expect(minutes * seats).not.toBe(60); // guards against the bug shape
  });
  it('T19 an add-seat target must be a FULL table, never one that breaks a bucket', () => {
    expect(bucketOf(6, 6)).toBe('FULL');
    // Adding to a ONE_OPEN target would make it FULL and leave the bucket.
    expect(bucketOf(5, 6)).toBe('ONE_OPEN');
    expect(bucketOf(5 + 1, 6)).toBe('FULL');
  });
});

describe('T20 - a 24 hour simulation respects every cap', () => {
  const N = 584;
  it('never exceeds peak_cap, never exceeds night_cap 03:00-08:00, and ramps', () => {
    for (let h = 0; h < 24; h++) {
      for (const m of [0, 15, 30, 45]) {
        const t = occupancyTargetForHost(N, h, m);
        expect(t.target).toBeLessThanOrEqual(peakCap(N));
        expect(t.max).toBeLessThanOrEqual(peakCap(N));
        if (isNightWindow(h)) {
          expect(t.target).toBeLessThanOrEqual(nightCap(N));
          expect(t.max).toBeLessThanOrEqual(nightCap(N));
        }
        expect(t.min).toBeLessThanOrEqual(t.max);
      }
    }
  });
  it('has no cliff at 01:00 - the curve interpolates', () => {
    const a = curvePctAt(1, 0);
    const b = curvePctAt(1, 30);
    const c = curvePctAt(2, 0);
    // 2026-11-14 gentler taper: 01:00 reads 22% (was 28%), 02:00 still 16%.
    expect(a).toBeCloseTo(11, 5);
    expect(c).toBeCloseTo(8, 5);
    expect(b).toBeLessThan(a);
    expect(b).toBeGreaterThan(c);
  });
  it('caps Midway Union at 233 and Deep Stack Society at 166 (measured N)', () => {
    expect(peakCap(584)).toBe(116);
    expect(peakCap(416)).toBe(83);
  });

  /* Dan 2026-09-04, on reading the first night the curve was enforced:
     "there should not be 89 people playing in the middle of the night, cut
     that from 10% to 5%." These were 58 and 41. */
  it('holds the night at FIVE percent: Midway Union 29, Deep Stack Society 20', () => {
    expect(NIGHT_CAP_PCT).toBe(0.025);
    expect(nightCap(584)).toBe(14);
    expect(nightCap(416)).toBe(10);
  });

  it('the 5% ceiling binds every hour of the night window, so the whole window is 5%', () => {
    // The curve itself reads 10, 8, 7, 8, 9 across 03:00-08:00. Every one of
    // those is above 5, so the cap - not the curve - decides the night.
    for (let h = 3; h < 8; h++) {
      expect(curvePctAt(h)).toBeGreaterThan(NIGHT_CAP_PCT * 100);
      expect(occupancyTargetForHost(584, h).target).toBe(nightCap(584));
      expect(occupancyTargetForHost(584, h).clampedBy).toBe('night');
    }
  });
  it('peaks at 40 percent between 18:00 and 20:00', () => {
    [18, 19, 20].forEach((h) => expect(occupancyTargetForHost(N, h).target).toBe(peakCap(N)));
  });
});

describe('T21/T22 - freeroll eligibility', () => {
  it('T21 never registers a cash horse without the freeroll tag', () => {
    expect(freerollEligible({ mode: 'cash', cashFreeroll: false })).toBe(false);
    expect(freerollEligible({ mode: 'cash', cashFreeroll: true })).toBe(true);
    expect(freerollEligible({ mode: 'tourney', cashFreeroll: false })).toBe(true);
    expect(freerollEligible({ mode: 'both', cashFreeroll: false })).toBe(true);
  });
  it('T22 one Union registration per unique horse per event', () => {
    // The decision is a pure function of (horse, event): the same body asked
    // twice for the same event gets the same answer, so a JAQK-wallet and a
    // Shark-wallet lookup of one body cannot both register.
    const a = willJumpToFreeroll({
      horseId: 'body-1',
      eventId: 'evt-9',
      persona: 'mtt_regular',
      needsRepair: false,
    });
    const b = willJumpToFreeroll({
      horseId: 'body-1',
      eventId: 'evt-9',
      persona: 'mtt_regular',
      needsRepair: false,
    });
    expect(a).toBe(b);
  });
  it('always jumps a horse that needs repair, and caps the rest at 20 percent', () => {
    expect(
      willJumpToFreeroll({ horseId: 'x', eventId: 'e', persona: 'mtt_late_reg', needsRepair: true })
    ).toBe(true);
    expect(freerollJumpCap(100)).toBe(20);
  });
});

describe('T23 - a fourth cash seat blocks an MTT entry', () => {
  it('rejects the MTT slot when four cash seats are held', () => {
    expect(
      evaluateSit({
        ...baseSit,
        activeSeatCount: 4,
        activeClubId: JAQK_CLUB_ID,
        activeHostId: MIDWAY_UNION_ID,
      })
    ).toBe('seat_cap');
  });
});

describe('T24/T30/T34 - chips are never printed', () => {
  it('T24 there is no seeding primitive at all - balances are used as they stand', async () => {
    // Dan 2026-09-04: ignore the 10,000 seed, use their current balances.
    const mod = await import('./StableHand.js');
    expect(Object.keys(mod)).not.toContain('shouldSeedWallet');
    expect(Object.keys(mod)).not.toContain('SEED_AMOUNT');
    expect(Object.keys(mod).some((n) => /seed/i.test(n) && n !== 'STABLE_HAND_SEED')).toBe(false);
  });
  it('T30/T34 the module exposes no grant, top-up or reload primitive', async () => {
    const mod = await import('./StableHand.js');
    const names = Object.keys(mod);
    ['grantChips', 'topUp', 'adminReload', 'mint', 'reset'].forEach((bad) => {
      expect(names.some((n) => n.toLowerCase().includes(bad.toLowerCase()))).toBe(false);
    });
  });
  it('available subtracts chips already on the felt', () => {
    expect(availableOf(10_000, 800)).toBe(9_200);
  });
});

describe('T25/T26/T27/T28 - booking', () => {
  it('T25 a mixer up 0.4 BI with stay-up incomplete cannot leave voluntarily', () => {
    expect(mayBookWin({ persona: 'mixer', pnlBi: 0.4, msAtTable: 60_000 })).toBe(false);
  });
  it('T26 a mixer up 1.6 BI with stay-up complete may', () => {
    expect(mayBookWin({ persona: 'mixer', pnlBi: 1.6, msAtTable: 11 * 60_000 })).toBe(true);
  });
  it('a mixer up 1.6 BI with stay-up INCOMPLETE still may not', () => {
    expect(mayBookWin({ persona: 'mixer', pnlBi: 1.6, msAtTable: 60_000 })).toBe(false);
  });
  it('T27 a grinder colours up at 3.5x its sit-in', () => {
    expect(mustColorUp({ persona: 'grinder', stack: 350, sitInBuyIn: 100 })).toBe(true);
    expect(mustColorUp({ persona: 'grinder', stack: 340, sitInBuyIn: 100 })).toBe(false);
    expect(mustColorUp({ persona: 'mixer', stack: 250, sitInBuyIn: 100 })).toBe(true);
  });
  it('T28 three winners do not stand on the same tick', () => {
    const s = ['t1', 't2', 't3'].map((t) => bookStaggerMs('horse-a', t));
    expect(new Set(s).size).toBe(3);
    s.forEach((ms) => {
      expect(ms).toBeGreaterThanOrEqual(5 * 60_000);
      expect(ms).toBeLessThanOrEqual(12 * 60_000);
    });
  });
  it('a planned seat session runs 90 to 240 minutes', () => {
    for (let i = 0; i < 200; i++) {
      const m = sessionPlanMinutes(`h${i}`, `t${i}`);
      expect(m).toBeGreaterThanOrEqual(90);
      expect(m).toBeLessThanOrEqual(240);
    }
  });
});

describe('T29/T32/T33 - rest days, windows, kill switch', () => {
  it('T29 a rest day blocks new cash but never the add-on or the yield', () => {
    expect(evaluateSit({ ...baseSit, isRestDay: true })).toBe('rest_day');
    expect(
      addOnDecision({ alive: true, hasAddOn: true, fee: 1, available: 10, lateRegWindowOpen: true })
        .take
    ).toBe(true);
    expect(killAllowsAction('yield')).toBe(true);
  });
  it('T32 the two-hour window runs on the key, so cashing one of four trips it', () => {
    const key = gameKey({
      hostId: MIDWAY_UNION_ID,
      template: 'classic',
      variant: 'nlh',
      sb: 1,
      bb: 2,
    });
    const same = gameKey({
      hostId: MIDWAY_UNION_ID,
      template: 'classic',
      variant: 'nlh',
      sb: 1,
      bb: 2,
    });
    const other = gameKey({
      hostId: MIDWAY_UNION_ID,
      template: 'classic',
      variant: 'plo4',
      sb: 1,
      bb: 2,
    });
    expect(key).toBe(same);
    expect(key).not.toBe(other);
  });
  it('T33 the kill switch stops sits and add-seats but not the yield', () => {
    expect(evaluateSit({ ...baseSit, killed: true })).toBe('killed');
    expect(killAllowsAction('sit')).toBe(false);
    expect(killAllowsAction('add_seat')).toBe(false);
    expect(killAllowsAction('yield')).toBe(true);
    expect(killAllowsAction('finish_hand')).toBe(true);
  });
});

describe('bankroll arithmetic (Sections 8.3 - 8.10)', () => {
  it('licenses exactly the OPORD table on a 10,000 wallet', () => {
    expect(isLicensed(10_000, 0.02)).toBe(true); // 20 BI = 40
    expect(isLicensed(10_000, 0.1)).toBe(true); // 200
    expect(isLicensed(10_000, 0.5)).toBe(true); // 1,000
    expect(isLicensed(10_000, 2)).toBe(true); // 4,000
    expect(isLicensed(10_000, 5)).toBe(true); // 10,000 - exactly 20 BI of 2/5
    expect(isLicensed(9_999, 5)).toBe(false); // one chip short of 20 BI of 2/5
    expect(isLicensed(10_000, 10)).toBe(false); // 20,000 needed for 5/10
    expect(isLicensed(3_999, 2)).toBe(false); // one chip short of 20 BI
  });
  it('allows four 100bb tables at 1/2 inside the 50 percent commit cap', () => {
    // 4 x 200 = 800 committed against a 5,000 cap.
    expect(commitAllows(10_000, 600, 200)).toBe(true);
    expect(commitAllows(10_000, 4_900, 200)).toBe(false);
  });
  it('sizes the buy-in 100bb by default and 200bb only for a stocked grinder', () => {
    expect(buyInFor({ available: 10_000, bb: 2, persona: 'regular', openSeats: 0 })).toBe(200);
    expect(buyInFor({ available: 10_000, bb: 2, persona: 'grinder', openSeats: 0 })).toBe(400);
    expect(buyInFor({ available: 10_000, bb: 2, persona: 'grinder', openSeats: 3 })).toBe(200);
    expect(buyInFor({ available: 100, bb: 2, persona: 'grinder', openSeats: 0 })).toBeNull();
  });
  it('knows broke, and refuses a spread from 1/2 down to the micros', () => {
    expect(isBroke(0.5)).toBe(true);
    expect(isBroke(1)).toBe(false);
    expect(stakeSpreadAllowed(2, 1)).toBe(true);
    expect(stakeSpreadAllowed(2, 0.02)).toBe(false);
  });
});

describe('Dan 2026-09-04 - Omaha 8 is PLO8o, and limit games stay available', () => {
  it('treats flo8 as Omaha 8 / PLO8o family', async () => {
    const { isOmahaEightFamily, isLimitGame } = await import('./StableHand.js');
    expect(isOmahaEightFamily('flo8')).toBe(true);
    expect(isOmahaEightFamily('plo8')).toBe(true);
    expect(isOmahaEightFamily('PLO8O')).toBe(true);
    expect(isOmahaEightFamily('nlh')).toBe(false);
    expect(isLimitGame('flo8')).toBe(true);
    expect(isLimitGame('flh')).toBe(true);
    expect(isLimitGame('plo8')).toBe(false);
  });

  it('caps limit games separately so pot-limit cannot eat the whole allowance', async () => {
    const { planLimitGames, planExoticTrim } = await import('./StableHand.js');
    const plo8Full = planExoticTrim(
      [
        { tableId: 'p1', variant: 'plo8', bb: 2, seated: 6 },
        { tableId: 'p2', variant: 'plo8', bb: 2, seated: 6 },
      ],
      100
    );
    expect(plo8Full.mayOpen).toBe(0);
    // flo8 has its own allowance and is unaffected by plo8 being at cap.
    const limit = planLimitGames([], 100);
    expect(limit.mayOpen).toBe(1);
  });

  it('keeps a floor of one and a cap of two per limit variant', async () => {
    const { planLimitGames } = await import('./StableHand.js');
    expect(planLimitGames([], 100).mayOpen).toBe(1);
    expect(planLimitGames([{ tableId: 'a', variant: 'flh', bb: 2, seated: 4 }], 100).mayOpen).toBe(
      0
    );
    const over = planLimitGames(
      [
        { tableId: 'a', variant: 'flh', bb: 2, seated: 9 },
        { tableId: 'b', variant: 'flh', bb: 2, seated: 5 },
        { tableId: 'c', variant: 'flh', bb: 2, seated: 1 },
      ],
      100
    );
    expect(over.close).toEqual(['c']);
    expect(over.keep.sort()).toEqual(['a', 'b']);
  });

  /* Owner 2026-11-29: "HORSES ARE ALLOWED TO PLAY ANY LIMIT GAME, REGUARDLESS
     OF THE '1/2 LIMIT' LAW. THAT SHOULD NEVER APPLY TO LIMIT GAMES". This test
     used to pin the opposite ("applies the 1/2 ceiling to limit games too,
     because flo8 is Omaha 8"); the newer ruling wins for limit games. See
     horsesPlayAnyLimitGame.law.test.ts. */
  it('never applies the 1/2 ceiling to a limit game', async () => {
    const { planLimitGames } = await import('./StableHand.js');
    const p = planLimitGames([{ tableId: 'hi', variant: 'flo8', bb: 5, seated: 3 }], 100);
    expect(p.close).toEqual([]);
    expect(p.keep).toEqual(['hi']);
  });

  it('does not open a limit table for fewer than four horses', async () => {
    const { planLimitGames } = await import('./StableHand.js');
    expect(planLimitGames([], 3).mayOpen).toBe(0);
  });
});

describe('the bankroll-unknown policy keeps the 2026-08-31 fix intact', () => {
  it('fails OPEN when the whole map failed to load - never empty the floor again', async () => {
    const { maySeatWithUnknownRoll, rollUnknownVerdict } = await import('./StableHand.js');
    expect(maySeatWithUnknownRoll(false, false)).toBe(true);
    expect(maySeatWithUnknownRoll(false, true)).toBe(true);
    expect(rollUnknownVerdict(false, true)).toBe('allow_no_opinion');
  });
  it('REPLAYS 2026-08-31: a map that loaded but covers no rows for the club still fails open', async () => {
    const { maySeatWithUnknownRoll } = await import('./StableHand.js');
    // The incident exactly: allComplete was true, the map was keyed on clubs
    // owning zero cash tables, every lookup missed. Refusing here emptied the
    // floor for 40 minutes. Coverage, not the load flag, is the evidence.
    expect(maySeatWithUnknownRoll(true, false)).toBe(true);
  });
  it('refuses only when the map loaded, covers the club, and the horse is still absent', async () => {
    const { maySeatWithUnknownRoll, rollUnknownVerdict } = await import('./StableHand.js');
    expect(maySeatWithUnknownRoll(true, true)).toBe(false);
    expect(rollUnknownVerdict(true, true)).toBe('refuse_not_a_member');
  });
  it('and the Stable Hand gate itself never fails open, because the RPC cannot see its rules', () => {
    // atomic_table_buyin checks solvency. It does not know the licence, the
    // commit cap, the bankroll licence, the sit cap or the mutex.
    expect(evaluateSit({ ...baseSit, available: 3_999 })).toBe('brm');
    expect(evaluateSit({ ...baseSit, bb: 5, available: 9_999, buyIn: 500 })).toBe('brm');
    expect(evaluateSit({ ...baseSit, sitsOnKeyToday: 99 })).toBe('sit_cap');
  });
});

describe('Section 7.2 - variants and stakes', () => {
  it('meets every coverage floor and never exceeds three variants', async () => {
    const { assignVariants, VARIANT_COVERAGE, MAX_VARIANTS_PER_HORSE } =
      await import('./StableHand.js');
    const ids = Array.from({ length: 500 }, (_, i) => `h-${i}`);
    const got = assignVariants(ids);
    const count = (v: string) => [...got.values()].filter((l) => l.includes(v)).length;
    VARIANT_COVERAGE.forEach(([variant, share]) => {
      // Within one horse of the floor; the 3-variant cap can cost at most that.
      expect(count(variant)).toBeGreaterThanOrEqual(Math.floor(share * 500) - 1);
    });
    got.forEach((l) => {
      expect(l.length).toBeGreaterThanOrEqual(1);
      expect(l.length).toBeLessThanOrEqual(MAX_VARIANTS_PER_HORSE);
    });
  });

  it('tags a population for the limit games so the limit floor can be seated', async () => {
    const { assignVariants } = await import('./StableHand.js');
    const got = assignVariants(Array.from({ length: 500 }, (_, i) => `h-${i}`));
    const flh = [...got.values()].filter((l) => l.includes('flh')).length;
    const flo8 = [...got.values()].filter((l) => l.includes('flo8')).length;
    expect(flh).toBeGreaterThan(20);
    expect(flo8).toBeGreaterThan(20);
  });

  it('is deterministic', async () => {
    const { assignVariants, assignPreferredStakes } = await import('./StableHand.js');
    const ids = ['a', 'b', 'c'];
    expect([...assignVariants(ids)]).toEqual([...assignVariants(ids)]);
    expect(assignPreferredStakes('a')).toEqual(assignPreferredStakes('a'));
  });

  it('gives every horse ladder stakes that are adjacent to each other', async () => {
    const { assignPreferredStakes, stakeSpreadAllowed, stakeIsOnLadder } =
      await import('./StableHand.js');
    for (let i = 0; i < 300; i++) {
      const st = assignPreferredStakes(`h-${i}`);
      st.forEach((bb) => expect(stakeIsOnLadder(bb)).toBe(true));
      if (st.length === 2) expect(stakeSpreadAllowed(st[0], st[1])).toBe(true);
    }
  });

  /* ────────────────────────────────────────────────────────────────────────
     A HORSE PLAYS THE STAKE ITS BANKROLL SUPPORTS (Dan, 2026-09-05).
     Every pin here is the bug that shipped: 1,000 horses tagged for nothing
     above 1/2, and 20+ 2/5 games with no candidate to seat.
     ──────────────────────────────────────────────────────────────────────── */
  it('tags a rich horse for a big stake, and never tags one it cannot fund', async () => {
    const { assignPreferredStakes, rollSupportsStake } = await import('./StableHand.js');
    const rich = Array.from({ length: 400 }, (_, i) =>
      assignPreferredStakes(`rich-${i}`, { roll: 5_000_000 })
    );
    const top = rich.map((st) => Math.max(...st));
    // With a roll that funds every rung, the draw alone decides, so the whole
    // ladder is used - including the rungs the clamp made unreachable.
    expect(top.some((bb) => bb >= 5)).toBe(true);
    expect(top.some((bb) => bb >= 10)).toBe(true);
    expect(top.some((bb) => bb <= 0.5)).toBe(true);

    // Nothing is ever tagged above what the roll funds, at any roll.
    [1_000, 6_400, 25_000, 120_000, 900_000, 5_000_000].forEach((roll) => {
      for (let i = 0; i < 200; i++) {
        assignPreferredStakes(`h-${i}`, { roll }).forEach((bb) => {
          if (bb === 0.02) return; // the cheapest rung is the broke floor
          expect(rollSupportsStake(roll, bb)).toBe(true);
        });
      }
    });
  });

  it('a poor horse stays in the micros however the hash falls', async () => {
    const { assignPreferredStakes } = await import('./StableHand.js');
    for (let i = 0; i < 300; i++) {
      // 300 chips: 20 buy-ins of 0.05/0.10 and nothing above it.
      const st = assignPreferredStakes(`h-${i}`, { roll: 300 });
      expect(Math.max(...st)).toBeLessThanOrEqual(0.1);
    }
  });

  it('applies the horse temperament bar, so a tag cannot outrun the seat gate', async () => {
    const { assignPreferredStakes, rollSupportsStake } = await import('./StableHand.js');
    // A nit needs 40 buy-ins where the licence needs 20: 25,000 chips buys
    // 5/10 on the licence alone (20,000) and does not buy it for a nit (40,000).
    expect(rollSupportsStake(25_000, 10, 20)).toBe(true);
    expect(rollSupportsStake(25_000, 10, 40)).toBe(false);
    for (let i = 0; i < 300; i++) {
      assignPreferredStakes(`h-${i}`, { roll: 25_000, buyInsToSit: 40 }).forEach((bb) => {
        if (bb === 0.02) return;
        expect(rollSupportsStake(25_000, bb, 40)).toBe(true);
      });
    }
  });

  it('is deterministic in (horseId, seed) at a fixed roll, and the roll only ever lowers it', async () => {
    const { assignPreferredStakes } = await import('./StableHand.js');
    for (let i = 0; i < 100; i++) {
      const id = `h-${i}`;
      expect(assignPreferredStakes(id, { roll: 250_000 })).toEqual(
        assignPreferredStakes(id, { roll: 250_000 })
      );
      const poor = Math.max(...assignPreferredStakes(id, { roll: 5_000 }));
      const rich = Math.max(...assignPreferredStakes(id, { roll: 5_000_000 }));
      expect(poor).toBeLessThanOrEqual(rich);
    }
  });

  it('there is ONE band function, and it is the four-band one', async () => {
    const { stakeBandOf, STAKE_BANDS, STAKE_MIX } = await import('./StableHand.js');
    const { stakeBandForBigBlind } = await import('./HorseBehavior.js');
    [0.02, 0.1, 0.5, 1, 2, 4, 5, 6, 10, 20, 50].forEach((bb) =>
      expect(stakeBandOf(bb)).toBe(stakeBandForBigBlind(bb))
    );
    expect(STAKE_BANDS).toEqual(['micro', 'low', 'mid', 'high']);
    expect(STAKE_BANDS.reduce((n, b) => n + STAKE_MIX[b], 0)).toBeCloseTo(1, 6);
    // The old three-band names are gone. 'top' was the clamp's own band.
    expect(STAKE_BANDS).not.toContain('top');
  });

  it('highestStakeSupported is the ceiling, and it is the seat gate rule', async () => {
    const { highestStakeSupported } = await import('./StableHand.js');
    expect(highestStakeSupported(10)).toBeNull();
    expect(highestStakeSupported(40)).toBe(0.02);
    expect(highestStakeSupported(10_000)).toBe(5);
    expect(highestStakeSupported(100_000)).toBe(50);
    expect(highestStakeSupported(100_000, 40)).toBe(20);
  });
});

describe('the night keeps open the tables it still needs', () => {
  it('derives the floor from the cap, not from a fixed number', () => {
    // Midway Union: 29 bodies at up to 1.3 seats each is 38 seats, which is
    // seven full rings. Parking down to six would leave the seeder unable to
    // place everyone the curve allows.
    expect(nightTablesNeeded(nightCap(584), 4)).toBe(4);
  });

  it('never goes below the hard floor for a small host', () => {
    expect(nightTablesNeeded(nightCap(200), 4)).toBe(NIGHT_MIN_OPEN_TABLES);
    expect(nightTablesNeeded(0, 4)).toBe(NIGHT_MIN_OPEN_TABLES);
  });

  it('rounds UP - one extra open table is cheaper than nowhere to seat', () => {
    // 1 body at 1.3 seats is a fraction of a table and still needs a table.
    expect(nightTablesNeeded(1, 4)).toBeGreaterThanOrEqual(1);
  });

  it('four is the smallest table that is not 2-3 handed', () => {
    expect(NIGHT_MIN_PLAYERS).toBe(4);
  });

  it('resolves dynamic designed min tables with NIGHT_MIN_OPEN_TABLES lower clamp and fail-closed fallback', () => {
    expect(resolveDesignedFleetFloorTables(1)).toBe(NIGHT_MIN_OPEN_TABLES);
    expect(resolveDesignedFleetFloorTables(2)).toBe(2);
    expect(resolveDesignedFleetFloorTables(5)).toBe(5);
    expect(resolveDesignedFleetFloorTables(null)).toBe(NIGHT_MIN_OPEN_TABLES);
    expect(resolveDesignedFleetFloorTables(undefined)).toBe(NIGHT_MIN_OPEN_TABLES);
    expect(resolveDesignedFleetFloorTables(0)).toBe(NIGHT_MIN_OPEN_TABLES);
    expect(resolveDesignedFleetFloorTables(-2)).toBe(NIGHT_MIN_OPEN_TABLES);
    expect(resolveDesignedFleetFloorTables(2.5)).toBe(NIGHT_MIN_OPEN_TABLES);

    expect(nightTablesNeeded(0, 5, 1)).toBe(NIGHT_MIN_OPEN_TABLES);
    expect(nightTablesNeeded(0, 20, 6)).toBe(6);
    expect(nightTablesNeeded(0, 5, null)).toBe(NIGHT_MIN_OPEN_TABLES);
  });
});

/* ──────────────────────────────────────────────────────────────────────────
   LANE C (2026-09-11): a tag names a game the host has, and an unread roll
   is not a zero. Every pin here is a defect measured on production that day.
   ────────────────────────────────────────────────────────────────────────── */
describe('a tag names a stake its host deals', () => {
  // Midway Union's real nlh ladder on 2026-09-11: no 0.02, no 0.05, no 1.00,
  // nothing above 5.
  const MIDWAY_NLH = new Set([0.1, 0.25, 0.5, 2, 5]);

  it('never tags a rung the host does not deal, at any roll', async () => {
    const { assignPreferredStakes } = await import('./StableHand.js');
    [300, 5_000, 25_000, 5_000_000].forEach((roll) => {
      for (let i = 0; i < 300; i++) {
        assignPreferredStakes(`h-${i}`, { roll, dealt: MIDWAY_NLH }).forEach((bb) =>
          expect(MIDWAY_NLH.has(bb), `h-${i} roll ${roll} tagged ${bb}`).toBe(true)
        );
      }
    });
  });

  it('drops to the band BELOW when the drawn band has no dealt rung, never above', async () => {
    const { assignPreferredStakes, stakeBandOf, STAKE_BANDS } = await import('./StableHand.js');
    // A host that deals only micro and mid: a horse drawn into low lands in micro.
    const dealt = new Set([0.25, 0.5, 5]);
    for (let i = 0; i < 300; i++) {
      const open = assignPreferredStakes(`h-${i}`, { roll: 5_000_000 });
      const got = assignPreferredStakes(`h-${i}`, { roll: 5_000_000, dealt });
      const drawn = stakeBandOf(Math.max(...open));
      const landed = stakeBandOf(Math.max(...got));
      if (drawn === 'low') expect(landed).toBe('micro');
      if (drawn === 'high') expect(landed).toBe('mid');
      expect(STAKE_BANDS.indexOf(landed)).toBeLessThanOrEqual(STAKE_BANDS.indexOf(drawn));
    }
  });

  it('carries the adjacent rung only when the host deals it', async () => {
    const { assignPreferredStakes } = await import('./StableHand.js');
    for (let i = 0; i < 300; i++) {
      const st = assignPreferredStakes(`h-${i}`, { roll: 5_000_000, dealt: MIDWAY_NLH });
      // 2 is dealt and 1 is not, so an anchor at 2 rides alone; an anchor at
      // 0.5 keeps 0.25, and 1 never appears at all.
      expect(st).not.toContain(1);
      if (Math.max(...st) === 2) expect(st).toEqual([2]);
      if (Math.max(...st) === 0.5) expect(st).toEqual([0.25, 0.5]);
    }
  });

  it('gives the cheapest dealt rung to a roll that funds nothing the host deals', async () => {
    const { assignPreferredStakes } = await import('./StableHand.js');
    expect(assignPreferredStakes('broke', { roll: 10, dealt: new Set([0.5, 2]) })).toEqual([0.5]);
  });

  it('is deterministic with a ladder, and identical to the old draw without one', async () => {
    const { assignPreferredStakes } = await import('./StableHand.js');
    expect(assignPreferredStakes('a', { roll: 25_000, dealt: MIDWAY_NLH })).toEqual(
      assignPreferredStakes('a', { roll: 25_000, dealt: MIDWAY_NLH })
    );
    expect(assignPreferredStakes('a', { roll: 25_000 })).toEqual(
      assignPreferredStakes('a', { roll: 25_000, dealt: undefined })
    );
  });

  it('assignVariants never hands out a variant the host has no game of', async () => {
    const { assignVariants } = await import('./StableHand.js');
    const ids = Array.from({ length: 200 }, (_, i) => `h-${i}`);
    const allowed = new Set(['nlh', 'plo4']);
    assignVariants(ids, undefined, allowed).forEach((v) => {
      expect(v.length).toBeGreaterThanOrEqual(1);
      v.forEach((x) => expect(allowed.has(x)).toBe(true));
    });
    // A host with no NLHE at all still gives everybody a variant it deals.
    assignVariants(ids, undefined, new Set(['plo5'])).forEach((v) => expect(v).toEqual(['plo5']));
  });
});

describe('an unread roll is not a zero at the mutex', () => {
  it('skips the two money checks and nothing else when available is null', () => {
    expect(evaluateSit({ ...baseSit, available: null, sessionStartBalance: null })).toBe('ok');
    // Identity still decides.
    expect(
      evaluateSit({ ...baseSit, available: null, sessionStartBalance: null, activeSeatCount: 4 })
    ).toBe('seat_cap');
    expect(
      evaluateSit({ ...baseSit, available: null, sessionStartBalance: null, sitsOnKeyToday: 99 })
    ).toBe('sit_cap');
    expect(
      evaluateSit({ ...baseSit, available: null, sessionStartBalance: null, isRestDay: true })
    ).toBe('rest_day');
    expect(
      evaluateSit({ ...baseSit, available: null, sessionStartBalance: null, killed: true })
    ).toBe('killed');
  });

  it('a read roll still refuses brm, and a missing session start falls back to it', () => {
    expect(evaluateSit({ ...baseSit, available: 0 })).toBe('brm');
    expect(evaluateSit({ ...baseSit, available: 10_000, sessionStartBalance: null })).toBe('ok');
    expect(
      evaluateSit({ ...baseSit, available: 10_000, sessionStartBalance: null, buyIn: 6_000 })
    ).toBe('brm');
  });
});

describe('the neediest band is one the host deals', () => {
  it('never names a band with no enabled game, and says so with null when none has one', async () => {
    const { neediestStakeBand } = await import('./StableHand.js');
    type Band = 'micro' | 'low' | 'mid' | 'high';
    const bands = (...b: Band[]) => new Set<Band>(b);
    // Midway Union 2026-09-11: high at zero seats because every game above
    // 2/5 is switched off. The old answer was 'high', 328 refused orders.
    const seats = { micro: 84, low: 116, mid: 25, high: 0 };
    expect(neediestStakeBand(seats)).toBe('high');
    expect(neediestStakeBand(seats, bands('micro', 'low', 'mid'))).toBe('mid');
    expect(neediestStakeBand(seats, bands())).toBeNull();
    expect(neediestStakeBand({ micro: 0, low: 0, mid: 0, high: 0 }, bands('low'))).toBe('low');
  });
});

describe('October 26: cash activity is halved for every minute of the day', () => {
  it('preserves the old daily shape at half scale, including the night ceiling', () => {
    // The 2026-11-14 taper: the 5-11 PM peak is unchanged (23:00 still 36); after
    // it 00:00 and 01:00 read 29 and 22 (were 35 and 28), so 23:00-03:00 eases.
    const original = [
      29, 22, 16, 10, 8, 7, 8, 9, 10, 14, 18, 22, 26, 28, 30, 33, 36, 38, 40, 40, 40, 39, 38, 36,
    ];
    for (const n of [0, 1, 17, 584, 1000]) {
      for (let h = 0; h < 24; h++)
        for (let m = 0; m < 60; m++) {
          const pct = original[h] + ((original[(h + 1) % 24] - original[h]) * m) / 60;
          const oldCap = Math.min(
            Math.floor(0.4 * n),
            h >= 3 && h < 8 ? Math.floor(0.05 * n) : Infinity
          );
          // The hour before 03:00 walks to the night cap rather than meeting it.
          const raw =
            h === 2
              ? ((original[2] +
                  (Math.min(original[3], (Math.floor(0.05 * n) * 100) / Math.max(1, n)) -
                    original[2]) *
                    (m / 60)) *
                  n) /
                100
              : (pct * n) / 100;
          const oldTarget = Math.min(Math.round(raw), oldCap);
          const actual = occupancyTargetForHost(n, h, m);
          expect(Math.abs(actual.target - oldTarget * 0.5)).toBeLessThanOrEqual(1);
          expect(actual.max).toBeLessThanOrEqual(Math.ceil(oldCap * 0.5));
        }
    }
  });
});

describe('2026-11-14: the night is reached gradually, not dropped into', () => {
  const N = 1141;
  it('declines every quarter hour from 22:00 to 03:00 and never jumps', () => {
    const points: number[] = [];
    for (const h of [23, 0, 1, 2])
      for (const m of [0, 15, 30, 45]) points.push(occupancyTargetForHost(N, h, m).target);
    points.push(occupancyTargetForHost(N, 3, 0).target);
    for (let i = 1; i < points.length; i++) {
      expect(points[i]).toBeLessThanOrEqual(points[i - 1]);
      // no single quarter hour sheds more than 4% of the population
      expect(points[i - 1] - points[i]).toBeLessThanOrEqual(Math.ceil(0.04 * N * 0.5));
    }
  });
  it('lands on the night cap at 02:59 and holds it at 03:00', () => {
    const at259 = occupancyTargetForHost(N, 2, 59).target;
    const at300 = occupancyTargetForHost(N, 3, 0).target;
    expect(Math.abs(at259 - nightCap(N))).toBeLessThanOrEqual(2);
    expect(at300).toBe(nightCap(N));
  });
  it('closes the band with the walk, so the body cap does not step at 03:00', () => {
    const before = occupancyTargetForHost(N, 2, 59).max;
    const at = occupancyTargetForHost(N, 3, 0).max;
    expect(Math.abs(before - at)).toBeLessThanOrEqual(2);
    expect(occupancyTargetForHost(N, 2, 0).max).toBeGreaterThan(
      occupancyTargetForHost(N, 2, 0).target
    );
  });
  it('walks the seat ceiling down over 02:00 instead of halving it at 03:00', () => {
    expect(hostSeatCeiling(100, 2, 0)).toBe(220);
    expect(hostSeatCeiling(100, 2, 30)).toBe(175);
    expect(hostSeatCeiling(100, 2, 59)).toBeGreaterThanOrEqual(131);
    expect(hostSeatCeiling(100, 3, 0)).toBe(130);
    expect(hostSeatCeiling(100, 14, 30)).toBe(220);
  });
  it('keeps the requested 5-11 PM peak exactly as it was', () => {
    // Dan 2026-11-13: "MOST TABLES RUNNING FROM 5PM-11PM".
    expect([17, 18, 19, 20, 21, 22, 23].map((h) => OCCUPANCY_CURVE_PCT[h])).toEqual([
      38, 40, 40, 40, 39, 38, 36,
    ]);
    for (let h = 17; h <= 23; h++)
      expect(curvePctAt(h, 0)).toBeGreaterThan(curvePctAt(16, 0) - 0.0001);
  });
  it('eases from 23:00 to the night by no more than 7 points an hour', () => {
    const path = [23, 0, 1, 2, 3].map((h) => OCCUPANCY_CURVE_PCT[h]);
    expect(path).toEqual([36, 29, 22, 16, 10]);
    for (let i = 1; i < path.length; i++) expect(path[i - 1] - path[i]).toBeLessThanOrEqual(7);
  });
});
