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
        values: { 'tournamentSupply.guaranteedMttWaitsForHuman': 2 },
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
