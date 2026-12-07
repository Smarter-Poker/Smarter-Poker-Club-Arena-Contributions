import { describe, expect, it, vi } from 'vitest';
import { cancelUnattendedGuaranteedMtt } from './guaranteedMttWaitsForPerson.js';
import { CANCELLATION_LANE_ATTEMPTS } from './cancellationLane.js';
import {
  GUARANTEED_MTT_CANCEL_GIVE_UP_MS,
  HUMAN_DEMAND_SUPPLY_OFF,
  guaranteedMttStartVerdict,
  guaranteedMttWaitApplies,
  humanDemandSupplySettingsFrom,
  smallerFieldExemption,
  type HumanDemandSupplySettings,
} from '../services/humanDemandHorseSupply.js';
import { COMPILED_RUNTIME_SETTINGS } from '../engine/runtimeSettings/index.js';
import {
  GUARANTEED_MTT_HOLD_GRACE_MS,
  GUARANTEED_MTT_HOLD_MAX_MS,
  guaranteedMttHoldCloseMs,
  guaranteedMttHoldWindowMs,
} from '../services/humanDemandHorseSupply.js';
import {
  markStartsFreshAfterDemandHold,
  recordDemandHold,
  releaseDemandHold,
  resetDemandHoldStartsForTests,
  startsFreshAfterDemandHold,
} from './guaranteedMttWaitsForPerson.js';

const ON: HumanDemandSupplySettings = {
  ...HUMAN_DEMAND_SUPPLY_OFF,
  guaranteedMttWaitsForHuman: true,
};
const START = Date.parse('2026-12-07T18:30:00Z');
const event = {
  format_contract: 'mtt-v2',
  name: 'Night Owl Special (NLH)',
  buy_in_amount: 18,
  buy_in_fee: 2,
  guaranteed_prize: 500,
  is_pinned: false,
  free_buy: false,
};
const at = (nowMs: number, change: Partial<Parameters<typeof guaranteedMttStartVerdict>[0]> = {}) =>
  guaranteedMttStartVerdict({
    settings: ON,
    event,
    rosterCount: 40,
    humanEntered: false,
    ticketPending: false,
    poolFinalized: false,
    gaveUp: false,
    startTimeMs: START,
    nowMs,
    ...change,
  });

describe('rule C: the start verdict', () => {
  it('holds before the start, cancels from the start, and stops asking after the give-up bound', () => {
    expect(at(START - 60_000)).toBe('hold');
    expect(at(START - 1)).toBe('hold');
    expect(at(START)).toBe('cancel');
    expect(at(START + GUARANTEED_MTT_CANCEL_GIVE_UP_MS)).toBe('cancel');
    expect(at(START + GUARANTEED_MTT_CANCEL_GIVE_UP_MS + 1)).toBe('start');
    // inside TournamentNeverStarted's ten minutes (fn_tournament_metrics p_overdue_minutes)
    expect(GUARANTEED_MTT_CANCEL_GIVE_UP_MS).toBeLessThan(10 * 60_000);
  });

  it('a person, a pending ticket, or anything it could not tell is "start"', () => {
    for (const nowMs of [START - 30_000, START + 30_000]) {
      expect(at(nowMs, { humanEntered: true })).toBe('start');
      expect(at(nowMs, { humanEntered: null })).toBe('start');
      expect(at(nowMs, { ticketPending: true })).toBe('start');
      expect(at(nowMs, { ticketPending: null })).toBe('start');
      expect(at(nowMs, { rosterCount: undefined })).toBe('start');
      expect(at(nowMs, { startTimeMs: Number.NaN })).toBe('start');
      expect(at(Number.NaN)).toBe('start');
    }
  });

  it("an empty roster, a finalized pool and an event it gave up on are left to today's paths", () => {
    expect(at(START + 1, { rosterCount: 0 })).toBe('start');
    expect(at(START + 1, { poolFinalized: true })).toBe('start');
    expect(at(START + 1, { gaveUp: true })).toBe('start');
  });

  it('switched off, every input is "start"', () => {
    for (const settings of [
      HUMAN_DEMAND_SUPPLY_OFF,
      humanDemandSupplySettingsFrom(COMPILED_RUNTIME_SETTINGS),
      humanDemandSupplySettingsFrom(undefined),
      humanDemandSupplySettingsFrom({
        values: { 'tournamentSupply.guaranteedMttWaitsForHuman': 3 },
      }),
    ]) {
      expect(settings.guaranteedMttWaitsForHuman).toBe(false);
      for (const nowMs of [START - 30_000, START, START + 60_000])
        expect(at(nowMs, { settings })).toBe('start');
    }
  });

  it('applies only to an ordinary paid MTT whose guarantee was read and is above zero', () => {
    expect(guaranteedMttWaitApplies(ON, event)).toBe(true);
    const exempt = [
      { ...event, free_buy: true },
      { ...event, buy_in_amount: 0, buy_in_fee: 0 },
      { ...event, name: 'Nightly 20K (NLH)' },
      { ...event, name: 'Daily 40 Chip Freezeout' },
      { ...event, name: 'Sunday Major' },
      { ...event, name: '' },
      { ...event, is_pinned: true },
      { ...event, satellite_target_id: '22222222-2222-4222-8222-222222222222' },
      { ...event, satellite_target: 'Nightly 20K' },
      { ...event, format_contract: 'spin-v1' },
      { ...event, format_contract: 'sng-v1' },
      { ...event, guaranteed_prize: 0 },
      { ...event, guaranteed_prize: null },
      { ...event, guaranteed_prize: undefined },
      { ...event, guaranteed_prize: 'lots' },
    ];
    for (const e of exempt) {
      expect(guaranteedMttWaitApplies(ON, e), JSON.stringify(e)).toBe(false);
      expect(at(START + 1, { event: e }), JSON.stringify(e)).toBe('start');
    }
    // the exemptions are rule B's own function, not a second list
    expect(smallerFieldExemption(event)).toBeNull();
  });
});

const demand = (change: object = {}) => ({
  entrants: 40,
  humanEntered: false,
  satelliteEntry: false,
  ticketPending: false,
  ...change,
});
const settled = {
  data: {
    ok: true,
    status: 'CANCELLED',
    fully_settled: true,
    refunded_count: 40,
    total_refunded: 800,
  },
  error: null,
};
const run = (o: {
  demand?: ReturnType<typeof demand> | null;
  cancel?: () => Promise<any>;
  canContinue?: () => boolean;
}) => {
  const cancel = vi.fn(o.cancel ?? (async () => settled));
  const pause = vi.fn(async () => {});
  return cancelUnattendedGuaranteedMtt({
    tournamentId: 't1',
    readDemand: async () => (o.demand === undefined ? demand() : o.demand),
    cancel,
    canContinue: o.canContinue ?? (() => true),
    pause,
  }).then((result) => ({ result, cancel, pause }));
};

describe('rule C: the one ask of the cancellation authority', () => {
  it('nobody wants it: one ask, and the receipt is the answer', async () => {
    const { result, cancel } = await run({});
    expect(result).toEqual({
      outcome: 'cancelled',
      entrants: 40,
      refundedCount: 40,
      totalRefunded: 800,
    });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('the fresh read finds a person, a satellite seat or a ticket: nothing is asked', async () => {
    for (const [change, why] of [
      [{ humanEntered: true }, 'person_entered'],
      [{ satelliteEntry: true }, 'satellite_entry'],
      [{ ticketPending: true }, 'ticket_pending'],
    ] as const) {
      const { result, cancel } = await run({ demand: demand(change) });
      expect(result).toEqual({ outcome: 'wanted', why });
      expect(cancel).not.toHaveBeenCalled();
    }
  });

  it('a read that could not tell, an emptied roster, or a stopped owner asks nothing', async () => {
    const unknown = await run({ demand: null });
    expect(unknown.result).toEqual({ outcome: 'unknown' });
    expect(unknown.cancel).not.toHaveBeenCalled();
    const empty = await run({ demand: demand({ entrants: 0 }) });
    expect(empty.result).toEqual({ outcome: 'empty' });
    expect(empty.cancel).not.toHaveBeenCalled();
    const stopped = await run({ canContinue: () => false });
    expect(stopped.result).toEqual({ outcome: 'stopped' });
    expect(stopped.cancel).not.toHaveBeenCalled();
  });

  it('a busy lane is asked a fixed number of times, then reported as busy, never as a failure', async () => {
    const busy = { data: null, error: { code: '55P03', message: 'CANCELLATION_GLOBAL_LANE_BUSY' } };
    const { result, cancel } = await run({ cancel: async () => busy });
    expect(result).toEqual({ outcome: 'lane_busy', message: 'CANCELLATION_GLOBAL_LANE_BUSY' });
    expect(cancel).toHaveBeenCalledTimes(CANCELLATION_LANE_ATTEMPTS);
    let n = 0;
    const gap = await run({ cancel: async () => (++n < 3 ? busy : settled) });
    expect(gap.result.outcome).toBe('cancelled');
    expect(gap.cancel).toHaveBeenCalledTimes(3);
  });

  it('a refusal, or a reply that is not a settled cancellation, is "refused" and is asked once', async () => {
    const refused = await run({
      cancel: async () => ({
        data: null,
        error: { code: '55000', message: 'Tournament has started' },
      }),
    });
    expect(refused.result).toEqual({ outcome: 'refused', message: 'Tournament has started' });
    expect(refused.cancel).toHaveBeenCalledTimes(1);
    for (const data of [
      null,
      {},
      { status: 'CANCELLED', fully_settled: false },
      { status: 'REGISTERING', fully_settled: true },
    ]) {
      const odd = await run({ cancel: async () => ({ data, error: null }) });
      expect(odd.result.outcome, JSON.stringify(data)).toBe('refused');
    }
  });
});

describe('value 2: how long the hold lasts', () => {
  const ladder = (minutes: number[]) =>
    minutes.map((m, i) => ({ level: i + 1, durationMinutes: m }));
  const MIN = 60_000;

  it("is the sum of the first late_reg_levels entries of the event's own ladder", () => {
    expect(
      guaranteedMttHoldWindowMs({ late_reg_levels: 9, blind_structure: ladder(Array(14).fill(8)) })
    ).toBe(72 * MIN);
    // seconds (`duration`) and a JSON string are read the same way
    expect(
      guaranteedMttHoldWindowMs({
        late_reg_levels: 11,
        late_reg_mins: 0,
        blind_structure: JSON.stringify(Array.from({ length: 12 }, () => ({ duration: 300 }))),
      })
    ).toBe(55 * MIN);
  });

  it('late_reg_levels wins when set, zero included; rebuy_levels stands in only when it is not set', () => {
    const blind_structure = ladder(Array(14).fill(5));
    expect(
      guaranteedMttHoldWindowMs({ late_reg_levels: null, rebuy_levels: 12, blind_structure })
    ).toBe(60 * MIN);
    expect(
      guaranteedMttHoldWindowMs({ late_reg_levels: 0, rebuy_levels: 12, blind_structure })
    ).toBe(0);
    expect(
      guaranteedMttHoldWindowMs({ late_reg_levels: 10, rebuy_levels: 12, blind_structure })
    ).toBe(50 * MIN);
  });

  it('with a level cap and a minute deadline the door closes at whichever comes first', () => {
    const blind_structure = ladder(Array(14).fill(10));
    expect(
      guaranteedMttHoldWindowMs({ late_reg_levels: 8, late_reg_mins: 84, blind_structure })
    ).toBe(80 * MIN);
    expect(
      guaranteedMttHoldWindowMs({ late_reg_levels: 8, late_reg_mins: 30, blind_structure })
    ).toBe(30 * MIN);
    expect(guaranteedMttHoldWindowMs({ late_reg_levels: null, late_reg_mins: 45 })).toBe(45 * MIN);
  });

  it('no late registration at all is zero: nobody could have entered after the start', () => {
    expect(guaranteedMttHoldWindowMs({ late_reg_levels: 0, late_reg_mins: 0 })).toBe(0);
    expect(guaranteedMttHoldWindowMs({})).toBe(0);
  });

  it('never above the bound', () => {
    expect(
      guaranteedMttHoldWindowMs({
        late_reg_levels: 12,
        blind_structure: ladder(Array(12).fill(30)),
      })
    ).toBe(GUARANTEED_MTT_HOLD_MAX_MS);
    expect(GUARANTEED_MTT_HOLD_MAX_MS).toBeLessThan(4 * 60 * MIN); // the database refuses a longer hold
  });

  it('what it cannot tell, and a multi-day event, are null: the event starts as today', () => {
    expect(guaranteedMttHoldWindowMs(null)).toBeNull();
    expect(
      guaranteedMttHoldWindowMs({ late_reg_levels: 9, blind_structure: 'not json' })
    ).toBeNull();
    expect(
      guaranteedMttHoldWindowMs({ late_reg_levels: 9, blind_structure: ladder([8, 8]) })
    ).toBeNull();
    expect(
      guaranteedMttHoldWindowMs({
        late_reg_levels: 2,
        blind_structure: [{ duration: 0 }, { duration: 300 }],
      })
    ).toBeNull();
    expect(guaranteedMttHoldWindowMs({ late_reg_levels: -1 })).toBeNull();
    expect(
      guaranteedMttHoldWindowMs({ late_reg_levels: 1.5, blind_structure: ladder([8, 8]) })
    ).toBeNull();
    expect(guaranteedMttHoldWindowMs({ late_reg_mins: 'soon' })).toBeNull();
    expect(
      guaranteedMttHoldWindowMs({
        is_multi_day: true,
        late_reg_levels: 2,
        blind_structure: ladder([8, 8]),
      })
    ).toBeNull();
    expect(
      guaranteedMttHoldWindowMs({
        total_days: 2,
        late_reg_levels: 2,
        blind_structure: ladder([8, 8]),
      })
    ).toBeNull();
    // an unreadable ladder with a minute deadline still has the deadline
    expect(
      guaranteedMttHoldWindowMs({ late_reg_levels: 9, late_reg_mins: 40, blind_structure: null })
    ).toBe(40 * MIN);
  });
});

describe('value 2: when the hold closes', () => {
  const MIN = 60_000;
  const ladder = (n: number, minutes: number) =>
    Array.from({ length: n }, (_, i) => ({ level: i + 1, durationMinutes: minutes }));
  const at = (iso: string) => Date.parse(iso);
  const GRACE = GUARANTEED_MTT_HOLD_GRACE_MS;

  it('is the nominal window plus the grace when the event takes no synchronized break and has no add-on', () => {
    const start = at('2026-12-07T18:00:00Z');
    expect(
      guaranteedMttHoldCloseMs({ late_reg_levels: 9, blind_structure: ladder(12, 5) }, start)
    ).toBe(start + 45 * MIN + GRACE);
    expect(GRACE).toBe(10 * MIN);
  });

  it('adds five minutes for every :55 break the level clock would have crossed', () => {
    const terms = {
      late_reg_levels: 11,
      blind_structure: ladder(12, 8),
      synchronized_breaks: true,
    };
    // 88 minutes of levels from 17:30: 25 played to 17:55, break to 18:00, 55 to 18:55, break to 19:00, 8 more
    expect(guaranteedMttHoldCloseMs(terms, at('2026-12-07T17:30:00Z'))).toBe(
      at('2026-12-07T19:08:00Z') + GRACE
    );
    // a window that ends exactly as a break begins does not cross it
    expect(
      guaranteedMttHoldCloseMs(
        { late_reg_levels: 5, blind_structure: ladder(12, 5), synchronized_breaks: true },
        at('2026-12-07T17:30:00Z')
      )
    ).toBe(at('2026-12-07T17:55:00Z') + GRACE);
    // an event that starts inside a break plays from the top of the hour
    expect(
      guaranteedMttHoldCloseMs(
        { late_reg_levels: 2, blind_structure: ladder(12, 5), synchronized_breaks: true },
        at('2026-12-07T17:57:00Z')
      )
    ).toBe(at('2026-12-07T18:10:00Z') + GRACE);
    // the same event without synchronized breaks is not extended
    expect(
      guaranteedMttHoldCloseMs({ ...terms, synchronized_breaks: false }, at('2026-12-07T17:30:00Z'))
    ).toBe(at('2026-12-07T18:58:00Z') + GRACE);
  });

  it('adds the add-on break for an add-on event', () => {
    const start = at('2026-12-07T18:00:00Z');
    expect(
      guaranteedMttHoldCloseMs(
        {
          late_reg_levels: 9,
          blind_structure: ladder(12, 5),
          add_on_available: true,
          addon_break_minutes: 1,
        },
        start
      )
    ).toBe(start + 46 * MIN + GRACE);
  });

  it('covers every late first entry measured on production (21 days to 2026-12-07)', () => {
    // [start, levels x minutes, minutes after the start the person entered]
    const measured: Array<[string, number, number, number]> = [
      ['2026-11-18T17:30:00Z', 11, 8, 105.4],
      ['2026-11-19T01:30:00Z', 12, 8, 107.9],
      ['2026-12-04T23:30:00Z', 11, 5, 61.8],
      ['2026-11-28T03:00:00Z', 9, 8, 77.5],
      ['2026-11-21T15:30:00Z', 11, 5, 58.6],
    ];
    for (const [iso, levels, minutes, enteredAfter] of measured) {
      const start = at(iso);
      const close = guaranteedMttHoldCloseMs(
        {
          late_reg_levels: levels,
          blind_structure: ladder(14, minutes),
          synchronized_breaks: true,
          add_on_available: true,
          addon_break_minutes: 1,
        },
        start
      );
      expect(close).not.toBeNull();
      expect(close!).toBeGreaterThan(start + enteredAfter * MIN);
    }
  });

  it('no late registration closes at the start with no allowance; what cannot be told is null; never past the bound', () => {
    const start = at('2026-12-07T18:00:00Z');
    expect(guaranteedMttHoldCloseMs({ late_reg_levels: 0, synchronized_breaks: true }, start)).toBe(
      start
    );
    expect(guaranteedMttHoldCloseMs(null, start)).toBeNull();
    expect(
      guaranteedMttHoldCloseMs({ late_reg_levels: 9, blind_structure: 'x' }, start)
    ).toBeNull();
    expect(guaranteedMttHoldCloseMs({ is_multi_day: true, late_reg_mins: 30 }, start)).toBeNull();
    expect(guaranteedMttHoldCloseMs({ late_reg_mins: 30 }, Number.NaN)).toBeNull();
    expect(
      guaranteedMttHoldCloseMs(
        { late_reg_levels: 12, blind_structure: ladder(12, 30), synchronized_breaks: true },
        start
      )
    ).toBe(start + GUARANTEED_MTT_HOLD_MAX_MS);
  });
});

describe('value 2: the start verdict', () => {
  const HOLD: HumanDemandSupplySettings = {
    ...HUMAN_DEMAND_SUPPLY_OFF,
    guaranteedMttWaitsForHuman: true,
    guaranteedMttHoldsThroughLateRegistration: true,
  };
  const CLOSE = START + 45 * 60_000;
  const held = (
    nowMs: number,
    change: Partial<Parameters<typeof guaranteedMttStartVerdict>[0]> = {}
  ) => at(nowMs, { settings: HOLD, holdCloseMs: CLOSE, ...change });

  it('2 is read as on and holding; 1 is on and not holding', () => {
    const two = humanDemandSupplySettingsFrom({
      values: { 'tournamentSupply.guaranteedMttWaitsForHuman': 2 },
    });
    expect([two.guaranteedMttWaitsForHuman, two.guaranteedMttHoldsThroughLateRegistration]).toEqual(
      [true, true]
    );
    const one = humanDemandSupplySettingsFrom({
      values: { 'tournamentSupply.guaranteedMttWaitsForHuman': 1 },
    });
    expect([one.guaranteedMttWaitsForHuman, one.guaranteedMttHoldsThroughLateRegistration]).toEqual(
      [true, false]
    );
  });

  it('holds before the start, holds open to the close, cancels from the close, and stops asking after the give-up bound', () => {
    expect(held(START - 1)).toBe('hold');
    expect(held(START)).toBe('hold_open');
    expect(held(CLOSE - 1)).toBe('hold_open');
    expect(held(CLOSE)).toBe('cancel');
    expect(held(CLOSE + GUARANTEED_MTT_CANCEL_GIVE_UP_MS)).toBe('cancel');
    expect(held(CLOSE + GUARANTEED_MTT_CANCEL_GIVE_UP_MS + 1)).toBe('start');
  });

  it('a person, a ticket, anything it could not tell, and a close it could not tell are "start"', () => {
    for (const nowMs of [START + 60_000, CLOSE + 1_000]) {
      expect(held(nowMs, { humanEntered: true })).toBe('start');
      expect(held(nowMs, { humanEntered: null })).toBe('start');
      expect(held(nowMs, { ticketPending: true })).toBe('start');
      expect(held(nowMs, { rosterCount: undefined })).toBe('start');
      expect(held(nowMs, { gaveUp: true })).toBe('start');
      expect(held(nowMs, { poolFinalized: true })).toBe('start');
      expect(held(nowMs, { holdCloseMs: null })).toBe('start');
      expect(held(nowMs, { holdCloseMs: undefined })).toBe('start');
      expect(held(nowMs, { holdCloseMs: Number.NaN })).toBe('start');
      expect(held(nowMs, { holdCloseMs: START - 1 })).toBe('start');
    }
  });

  it('a close equal to the start (no late registration) cancels at the start, as value 1 does', () => {
    expect(held(START, { holdCloseMs: START })).toBe('cancel');
  });

  it('value 1 ignores the close entirely', () => {
    expect(at(START + 60_000, { holdCloseMs: CLOSE })).toBe('cancel');
    expect(at(START + 60_000, { holdCloseMs: null })).toBe('cancel');
  });

  it('exempt events are "start" at every moment', () => {
    for (const change of [
      { free_buy: true },
      { name: 'Nightly 20K (NLH)' },
      { name: 'Daily 40 Chip Freezeout' },
      { name: 'Sunday Major' },
      { is_pinned: true },
      { satellite_target_id: 'x' },
      { guaranteed_prize: 0 },
      { format_contract: 'spin-v1' },
      { format_contract: 'sng-v1' },
    ])
      for (const nowMs of [START - 1, START + 60_000, CLOSE + 1])
        expect(held(nowMs, { event: { ...event, ...change } })).toBe('start');
  });
});

describe('value 2: recording and releasing the hold', () => {
  it("a recorded hold answers with the board's close, whatever was asked", async () => {
    const iso = '2026-12-07T19:15:00.000Z';
    expect(
      await recordDemandHold(async () => ({
        data: { ok: true, hold_until: iso, released_at: null },
        error: null,
      }))
    ).toEqual({ outcome: 'held', holdUntilMs: Date.parse(iso) });
  });

  it('a hold already released, a refusal, an error, a throw and an unreadable answer are never "held"', async () => {
    expect(
      await recordDemandHold(async () => ({
        data: { ok: true, hold_until: 'x', released_at: '2026-12-07T19:00:00Z' },
        error: null,
      }))
    ).toEqual({ outcome: 'released' });
    expect(
      await recordDemandHold(async () => ({
        data: { ok: false, reason: 'before_start' },
        error: null,
      }))
    ).toEqual({ outcome: 'refused', message: 'before_start' });
    expect(
      (await recordDemandHold(async () => ({ data: null, error: { message: 'timeout' } }))).outcome
    ).toBe('refused');
    expect(
      (
        await recordDemandHold(async () => {
          throw new Error('network');
        })
      ).outcome
    ).toBe('refused');
    expect((await recordDemandHold(async () => ({ data: null, error: null }))).outcome).toBe(
      'refused'
    );
    expect(
      (await recordDemandHold(async () => ({ data: { ok: true, hold_until: 'x' }, error: null })))
        .outcome
    ).toBe('refused');
  });

  it('a release says whether the board held the event, and null when it could not tell', async () => {
    expect(await releaseDemandHold(async () => ({ data: { held: true }, error: null }))).toBe(true);
    expect(await releaseDemandHold(async () => ({ data: { held: false }, error: null }))).toBe(
      false
    );
    expect(
      await releaseDemandHold(async () => ({ data: null, error: { message: 'x' } }))
    ).toBeNull();
    expect(await releaseDemandHold(async () => ({ data: {}, error: null }))).toBeNull();
    expect(
      await releaseDemandHold(async () => {
        throw new Error('network');
      })
    ).toBeNull();
  });

  it('only an event whose hold was released starts fresh', () => {
    resetDemandHoldStartsForTests();
    expect(startsFreshAfterDemandHold('t-1')).toBe(false);
    markStartsFreshAfterDemandHold('t-1');
    expect(startsFreshAfterDemandHold('t-1')).toBe(true);
    expect(startsFreshAfterDemandHold('t-2')).toBe(false);
    expect(startsFreshAfterDemandHold(undefined)).toBe(false);
    resetDemandHoldStartsForTests();
  });
});
