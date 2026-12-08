import { describe, expect, it } from 'vitest';
import {
  HUMAN_DEMAND_SUPPLY_OFF,
  fieldGoalForDemand,
  guaranteeCoveringEntries,
  humanDemandMatters,
  humanDemandSupplySettingsFrom,
  isScheduledSatellite,
  rosterHasHuman,
  satelliteWaitsForHuman,
  smallerFieldApplies,
  smallerFieldExemption,
  type HumanDemandSupplySettings,
} from './humanDemandHorseSupply.js';
import { COMPILED_RUNTIME_SETTINGS } from '../engine/runtimeSettings/index.js';
import { mttPrestartHorseTarget } from './TournamentRecurringService.js';

const on = (scope: 0 | 1 | 2 = 2, fraction = 0.5): HumanDemandSupplySettings => ({
  satelliteWaitsForHuman: true,
  mttNoHumanFieldScope: scope,
  mttNoHumanFieldFraction: fraction,
  guaranteedMttWaitsForHuman: false,
  spinWaitsForHuman: false,
  guaranteedMttHoldsThroughLateRegistration: false,
});

const satellite = {
  format_contract: 'mtt-v2',
  name: 'Satellite Into Saturday Night Big Stack',
  buy_in_amount: 9,
  buy_in_fee: 1,
  guaranteed_prize: 0,
  satellite_target_id: '11111111-1111-4111-8111-111111111111',
  min_players: 4,
};
const paid = {
  format_contract: 'mtt-v2',
  name: 'Turbo Tuesday PKO',
  buy_in_amount: 18,
  buy_in_fee: 2,
  guaranteed_prize: 0,
  min_players: 4,
};
const guaranteed = {
  ...paid,
  name: 'Lunch Rush (NLH Deep)',
  buy_in_amount: 9,
  guaranteed_prize: 500,
};

describe('the switches', () => {
  it('compiled defaults: all human-demand gates are off so horse-only tournaments run normally', () => {
    expect(humanDemandSupplySettingsFrom(COMPILED_RUNTIME_SETTINGS)).toEqual({
      satelliteWaitsForHuman: false,
      mttNoHumanFieldScope: 0,
      mttNoHumanFieldFraction: 0.5,
      guaranteedMttWaitsForHuman: false,
      spinWaitsForHuman: false,
      guaranteedMttHoldsThroughLateRegistration: false,
    });
  });

  it('a missing snapshot, or values that cannot be read, are off', () => {
    expect(humanDemandSupplySettingsFrom(undefined)).toEqual(HUMAN_DEMAND_SUPPLY_OFF);
    expect(humanDemandSupplySettingsFrom({})).toEqual(HUMAN_DEMAND_SUPPLY_OFF);
    const broken = humanDemandSupplySettingsFrom({
      values: {
        'tournamentSupply.satelliteWaitsForHuman': 7,
        'tournamentSupply.mttNoHumanFieldScope': 2,
        'tournamentSupply.mttNoHumanFieldFraction': Number.NaN,
      },
    });
    expect(broken.satelliteWaitsForHuman).toBe(false);
    expect(broken.mttNoHumanFieldScope).toBe(0);
  });
});

describe('A. a scheduled satellite waits for a person', () => {
  it('no person entered on a complete read: no horse is sent', () => {
    expect(satelliteWaitsForHuman(on(), satellite, false, true)).toBe(true);
  });

  it('a person entered: the fleet fills it as before', () => {
    expect(satelliteWaitsForHuman(on(), satellite, true, false)).toBe(false);
  });

  it('an event that already holds entrants is always filled, person or not', () => {
    // horses registered before the rule was on, or the person who started it left
    expect(satelliteWaitsForHuman(on(), satellite, false, false)).toBe(false);
    expect(satelliteWaitsForHuman(on(), satellite, false, null)).toBe(false);
  });

  it('could not tell is never a reason to hold a horse back', () => {
    expect(satelliteWaitsForHuman(on(), satellite, null, null)).toBe(false);
  });

  it('switch off: unchanged whoever is entered', () => {
    expect(satelliteWaitsForHuman(HUMAN_DEMAND_SUPPLY_OFF, satellite, false, true)).toBe(false);
    expect(humanDemandMatters(HUMAN_DEMAND_SUPPLY_OFF, satellite)).toBe(false);
  });

  it('only an MTT-format event with a target is a scheduled satellite', () => {
    expect(isScheduledSatellite(satellite)).toBe(true);
    expect(isScheduledSatellite(paid)).toBe(false);
    // the fixed 6 and 9 seat Sit & Go feeders are a different mechanism
    expect(isScheduledSatellite({ ...satellite, format_contract: 'sng-v1' })).toBe(false);
    expect(isScheduledSatellite({ ...satellite, format_contract: 'seat-first-satellite-v1' })).toBe(
      false
    );
    expect(isScheduledSatellite({ ...satellite, format_contract: 'spin-v1' })).toBe(false);
    expect(
      satelliteWaitsForHuman(on(), { ...satellite, format_contract: 'sng-v1' }, false, true)
    ).toBe(false);
    // an unreadable format never withholds a horse
    expect(satelliteWaitsForHuman(on(), { ...satellite, format_contract: null }, false, true)).toBe(
      false
    );
  });
});

describe('B. an ordinary paid MTT with no person entered runs a smaller field', () => {
  const goal = (
    settings: HumanDemandSupplySettings,
    event: Record<string, unknown>,
    humanEntered: boolean | null,
    normalGoal: number,
    coveringEntries?: number
  ) => fieldGoalForDemand({ settings, event, humanEntered, normalGoal, coveringEntries });

  it('no guarantee, nobody entered: half the normal field, rounded up', () => {
    expect(goal(on(1), paid, false, 40)).toBe(20);
    expect(goal(on(1), paid, false, 33)).toBe(17);
    expect(goal(on(1, 0.25), paid, false, 40)).toBe(10);
  });

  it('a person entered, or unknown: the normal field', () => {
    expect(goal(on(2), paid, true, 40)).toBe(40);
    expect(goal(on(2), paid, null, 40)).toBe(40);
    expect(goal(on(2), guaranteed, true, 65, 56)).toBe(65);
  });

  it('never below what the event needs to start, never above the normal field', () => {
    expect(goal(on(1, 0.1), { ...paid, min_players: 15 }, false, 40)).toBe(15);
    expect(goal(on(1, 0.1), { ...paid, min_players: 90 }, false, 40)).toBe(40);
    expect(goal(on(1, 0.1), { ...paid, min_players: null }, false, 40)).toBe(4);
  });

  it('a guaranteed event is untouched at scope 1', () => {
    expect(smallerFieldApplies(on(1), guaranteed)).toBe(false);
    expect(goal(on(1), guaranteed, false, 65, 56)).toBe(65);
    // an unreadable guarantee is treated as a guarantee
    expect(smallerFieldApplies(on(1), { ...paid, guaranteed_prize: 'x' })).toBe(false);
  });

  it('at scope 2 a guaranteed event is never planned below guarantee cover plus one', () => {
    expect(guaranteeCoveringEntries(500, 9)).toBe(56);
    expect(goal(on(2), guaranteed, false, 65, 56)).toBe(57);
    expect(goal(on(2, 0.1), guaranteed, false, 73, 56)).toBe(57);
    // a small guarantee: half the field is the larger number
    expect(goal(on(2), guaranteed, false, 48, 10)).toBe(24);
    // the normal plan already sits at the floor: unchanged
    expect(goal(on(2), guaranteed, false, 57, 56)).toBe(57);
    for (let normal = 33; normal <= 120; normal++)
      for (const cover of [0, 20, 28, 45, 56, 70, 110]) {
        const reduced = goal(on(2, 0.5), guaranteed, false, normal, cover);
        expect(reduced).toBeLessThanOrEqual(normal);
        expect(reduced).toBeGreaterThanOrEqual(Math.min(normal, cover + 1));
      }
  });

  it('switch off or fraction 1: byte for byte the normal field', () => {
    for (const settings of [HUMAN_DEMAND_SUPPLY_OFF, on(0), on(2, 1)])
      for (const event of [paid, guaranteed, satellite])
        for (const human of [true, false, null])
          for (const normal of [0, 1, 33, 48, 73, 600])
            expect(goal(settings, event, human, normal, 56)).toBe(normal);
  });

  it('every owner exemption keeps its normal field', () => {
    const exempt: Array<[Record<string, unknown>, string]> = [
      [{ ...paid, free_buy: true, name: 'Midday Free Buy (NLH)' }, 'free_entry'],
      [{ ...paid, buy_in_amount: 0, buy_in_fee: 0, name: 'Coffee Break Freeroll' }, 'free_entry'],
      [{ ...paid, buy_in_amount: null }, 'free_entry'],
      [{ ...guaranteed, name: 'Nightly 20K (NLH)' }, 'owner_exempt_name'],
      [{ ...guaranteed, name: '40 Chip Freezeout - 2.5K GTD (NLH)' }, 'owner_exempt_name'],
      [{ ...guaranteed, name: '40 Chip Bounty Freezeout - 2.5K GTD (NLH)' }, 'owner_exempt_name'],
      [{ ...guaranteed, name: 'Sunday Funday Mini Main Event' }, 'owner_exempt_name'],
      [{ ...guaranteed, name: 'Sunday 200 Deep Stack' }, 'owner_exempt_name'],
      [{ ...guaranteed, name: '' }, 'owner_exempt_name'],
      [{ ...guaranteed, is_pinned: true }, 'pinned'],
      [satellite, 'satellite'],
      [{ ...paid, format_contract: 'spin-v1' }, 'not_an_mtt'],
      [{ ...paid, format_contract: 'sng-v1' }, 'not_an_mtt'],
      [{ ...paid, format_contract: undefined }, 'not_an_mtt'],
    ];
    for (const [event, why] of exempt) {
      expect(smallerFieldExemption(event), String(event.name)).toBe(why);
      expect(smallerFieldApplies(on(2), event), String(event.name)).toBe(false);
      expect(goal(on(2, 0.1), event, false, 480, 0), String(event.name)).toBe(480);
    }
    expect(smallerFieldExemption(paid)).toBeNull();
    expect(smallerFieldExemption({ ...guaranteed, name: 'Saturday Night Big Stack' })).toBeNull();
  });

  it('the roster is read only where the answer can change the decision', () => {
    expect(humanDemandMatters(on(1), satellite)).toBe(true);
    expect(humanDemandMatters(on(1), paid)).toBe(true);
    expect(humanDemandMatters(on(1), guaranteed)).toBe(false);
    expect(humanDemandMatters(on(2), guaranteed)).toBe(true);
    expect(humanDemandMatters(on(2), { ...guaranteed, name: 'Nightly 20K (NLH)' })).toBe(false);
    expect(humanDemandMatters({ ...on(0), satelliteWaitsForHuman: false }, satellite)).toBe(false);
  });
});

describe('the pre-start ramp builds toward the adjusted goal', () => {
  const base = {
    tournamentId: '7b0f2b0e-5a55-4b9e-9d57-0d0e6d5a1c11',
    msUntilStart: 45_000,
    maxPlayers: null,
    format_contract: 'mtt-v2',
    variant: 'nlh',
    currentPlayers: 0,
    guaranteedPrize: 0,
    buyInPrizeShare: 18,
  };

  it('no adjustment, or one that returns the normal goal, changes nothing', () => {
    const normal = mttPrestartHorseTarget(base);
    expect(normal).toBeGreaterThan(0);
    expect(mttPrestartHorseTarget({ ...base, fieldGoal: (n) => n })).toBe(normal);
    // an answer that is not a whole number from 1 to the normal goal is ignored
    for (const bad of [0, -3, 1.5, Number.NaN, 10_000])
      expect(mttPrestartHorseTarget({ ...base, fieldGoal: () => bad })).toBe(normal);
  });

  it('a smaller goal caps how many the ramp asks for', () => {
    let normalGoal = 0;
    mttPrestartHorseTarget({
      ...base,
      fieldGoal: (n) => {
        normalGoal = n;
        return n;
      },
    });
    expect(normalGoal).toBeGreaterThanOrEqual(32);
    const half = Math.ceil(normalGoal / 2);
    const reduced = (currentPlayers: number) =>
      mttPrestartHorseTarget({
        ...base,
        currentPlayers,
        fieldGoal: (n) =>
          fieldGoalForDemand({ settings: on(1), event: paid, humanEntered: false, normalGoal: n }),
      });
    expect(reduced(half)).toBe(0);
    expect(reduced(half - 1)).toBe(half);
    // with a person entered the same field is asked for as with no adjustment
    expect(
      mttPrestartHorseTarget({
        ...base,
        currentPlayers: half,
        fieldGoal: (n) =>
          fieldGoalForDemand({ settings: on(1), event: paid, humanEntered: true, normalGoal: n }),
      })
    ).toBe(mttPrestartHorseTarget({ ...base, currentPlayers: half }));
  });
});

describe('who on a roster is a person', () => {
  it('any entry that is not a horse', () => {
    const horses = new Set(['h1', 'h2']);
    expect(rosterHasHuman([], horses)).toBe(false);
    expect(rosterHasHuman(['h1', 'h2'], horses)).toBe(false);
    expect(rosterHasHuman(['h1', 'p1'], horses)).toBe(true);
  });
});
