/**
 * A SATELLITE NOBODY ENTERED IS CANCELLED AT ITS START (2026-12-07).
 *
 * Since 2026-12-06 no horse enters a scheduled satellite until a person has
 * (services/humanDemandHorseSupply.ts). Left to the thirty-minute empty-event
 * rule, every such satellite sat REGISTERING past its start: counted as a late
 * start from 240 s by fn_tournament_launch_lateness_metrics (MttStartedLate)
 * and red on fn_ca_launch_health from fifteen minutes. See
 * tournament/emptyPastStartEvent.ts HELD_FOR_DEMAND_CANCEL_AFTER_MS.
 *
 * The second half drives the real discovery pass (GameServer.discoverTournaments)
 * against the real TournamentRecurringService: only the database is replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameServer } from '../GameServer.js';
import { supabase } from '../services/supabase.js';
import { TournamentRecurringService } from '../services/TournamentRecurringService.js';
import {
  COMPILED_RUNTIME_SETTINGS,
  engineRuntimeSettings,
} from '../engine/runtimeSettings/index.js';
import { SATELLITE_WAITS_FOR_HUMAN_SETTING } from '../services/humanDemandHorseSupply.js';
import { resetTournamentHumanEntryForTests } from '../services/tournamentHumanEntry.js';
import { LATE_START_HEADROOM_SECONDS, LATE_START_SECONDS } from '../services/TournamentMetrics.js';
import {
  EMPTY_PAST_START_CANCEL_AFTER_MS,
  EMPTY_PAST_START_LANE_BUSY_RETRY_MS,
  HELD_FOR_DEMAND_CANCEL_AFTER_MS,
  emptyEventAwaitsOnlyItsTopUp,
  shouldCancelEmptyPastStartEvent,
  type EmptyPastStartEvent,
} from './emptyPastStartEvent.js';

vi.mock('../maintenance/freezeState.js', () => ({ isMaintenanceFrozen: () => false }));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

const START = Date.parse('2026-12-07T15:45:00Z');
const held: EmptyPastStartEvent = {
  seatFirst: false,
  poolFinalized: false,
  rosterCount: 0,
  currentPlayers: 0,
  startTimeMs: START,
  nowMs: START + HELD_FOR_DEMAND_CANCEL_AFTER_MS,
  emptyTopUps: 0,
  heldForDemand: true,
};

describe('the rule', () => {
  it('cancels an empty event the fleet is holding its horses out of one minute past its start', () => {
    expect(shouldCancelEmptyPastStartEvent(held)).toBe(true);
    expect(shouldCancelEmptyPastStartEvent({ ...held, nowMs: held.nowMs - 1 })).toBe(false);
    expect(shouldCancelEmptyPastStartEvent({ ...held, nowMs: START - 60_000 })).toBe(false);
  });

  it('never cancels one with an entrant, an unread roster, a finalized pool or a seat-first format', () => {
    expect(shouldCancelEmptyPastStartEvent({ ...held, rosterCount: 1 })).toBe(false);
    expect(shouldCancelEmptyPastStartEvent({ ...held, currentPlayers: 1 })).toBe(false);
    expect(shouldCancelEmptyPastStartEvent({ ...held, rosterCount: undefined })).toBe(false);
    expect(shouldCancelEmptyPastStartEvent({ ...held, poolFinalized: true })).toBe(false);
    expect(shouldCancelEmptyPastStartEvent({ ...held, seatFirst: true })).toBe(false);
  });

  it('leaves every other empty event on the thirty-minute rule', () => {
    for (const heldForDemand of [false, undefined]) {
      const event = { ...held, heldForDemand, emptyTopUps: 1 };
      expect(shouldCancelEmptyPastStartEvent(event)).toBe(false);
      expect(
        shouldCancelEmptyPastStartEvent({
          ...event,
          nowMs: START + EMPTY_PAST_START_CANCEL_AFTER_MS,
        })
      ).toBe(true);
    }
  });

  it('needs no host-pool read: the fleet has already answered', () => {
    expect(emptyEventAwaitsOnlyItsTopUp(held)).toBe(false);
    expect(
      emptyEventAwaitsOnlyItsTopUp({
        ...held,
        heldForDemand: false,
        nowMs: START + EMPTY_PAST_START_CANCEL_AFTER_MS,
      })
    ).toBe(true);
  });

  it('leaves room for three busy-lane retries before the late-start gauge reads the event', () => {
    const gaugeMs = (LATE_START_SECONDS + LATE_START_HEADROOM_SECONDS) * 1000;
    expect(
      HELD_FOR_DEMAND_CANCEL_AFTER_MS + 3 * EMPTY_PAST_START_LANE_BUSY_RETRY_MS
    ).toBeLessThanOrEqual(gaugeMs);
  });
});

const T = 'bbbbbbbb-2222-4222-8222-222222222222';
const NOW = START + 90_000;

function harness(rosterRows: Array<{ id: string; user_id: string }>) {
  const server = Object.create(GameServer.prototype) as any;
  let running = true;
  const satellite = {
    id: T,
    name: 'Satellite Into Nightly 20K (NLH)',
    format_contract: 'mtt-v2',
    tournament_type: 'MTT',
    variant: 'freezeout',
    status: 'REGISTERING',
    max_players: null,
    min_players: 6,
    table_size: 9,
    current_players: rosterRows.length,
    start_time: new Date(START).toISOString(),
    created_at: new Date(START - 86_400_000).toISOString(),
    prize_pool_finalized: false,
    guaranteed_prize: 0,
    prize_pool: 0,
    buy_in_amount: 4.5,
    buy_in_fee: 0.5,
    free_buy: false,
    is_pinned: false,
    satellite_seats: 1,
    satellite_target_id: 'cccccccc-3333-4333-8333-333333333333',
    satellite_target: 'cccccccc-3333-4333-8333-333333333333',
    club_id: 'dddddddd-4444-4444-8444-444444444444',
  };
  const rpcs: string[] = [];
  vi.spyOn(supabase as any, 'rpc').mockImplementation(async (name: any, args: any) => {
    rpcs.push(String(name));
    if (name === 'fn_ca_tournament_admission_snapshot')
      return {
        error: null,
        data: {
          ok: true,
          admission_abi: 'unlimited-mtt-v2',
          entries: args.p_tournament_ids.map((id: string) => ({
            tournament_id: id,
            format_contract: satellite.format_contract,
            effective_max_players: null,
          })),
        },
      } as any;
    return { data: null, error: null } as any;
  });
  vi.spyOn(supabase, 'from').mockImplementation((table: string) => {
    let status: string | undefined;
    let byId = false;
    let horsesOnly = false;
    const b: Record<string, any> = {};
    for (const method of [
      'select',
      'in',
      'is',
      'not',
      'lte',
      'lt',
      'gt',
      'order',
      'limit',
      'range',
    ])
      b[method] = () => b;
    b.eq = (key: string, value: unknown) => {
      if (key === 'status') status = String(value);
      if (key === 'id') byId = true;
      if (key === 'is_horse') horsesOnly = true;
      return b;
    };
    const answer = () => {
      if (table === 'tournaments' && byId) return { data: satellite, error: null };
      if (table === 'tournaments' && status === 'REGISTERING')
        return { data: [satellite], count: 1, error: null };
      if (table === 'tournament_players')
        return { data: rosterRows, count: rosterRows.length, error: null };
      // Nobody on these rosters is a horse.
      if (table === 'profiles' && horsesOnly) return { data: [], error: null };
      return { data: [], count: 0, error: null };
    };
    b.maybeSingle = async () => answer();
    b.then = (resolve: (v: unknown) => unknown) => Promise.resolve(answer()).then(resolve);
    return b as never;
  });
  const recurring = new TournamentRecurringService();
  Object.assign(server, {
    lifecycleGeneration: 1,
    tournamentEngines: new Map(),
    tournamentTopUpsInFlight: new Map(),
    emptyEventCancelsInFlight: new Map(),
    readDurableEmptyTopUps: vi.fn(async () => new Map<string, number>()),
    recordPastStartTopUpOutcome: vi.fn(async () => {}),
    lastMttRampAt: new Map(),
    pastStartTopUpClock: new Map(),
    registeringButFinalizedReported: new Set(),
    finalizedFinishAttempt: new Map(),
    seatFirstFullSince: new Map(),
    tournamentManagerAdmissionOperations: new Map(),
    tournamentManagerAdmissionRetryTimers: new Map(),
    discoveryJobs: new Set(),
    engineStartBudget: 8,
    readSeatFirstPaidSeats: vi.fn(async () => new Map()),
    readPendingSatelliteTicketTargets: vi.fn(async () => new Set()),
    readEntrantRosterCounts: vi.fn(async () => new Map([[T, rosterRows.length]])),
    ensureTournamentManagerAdmission: vi.fn(async () => undefined),
    directAdmissionIsCurrent: (g: number) => running && server.lifecycleGeneration === g,
    sleep: vi.fn(async () => {
      await server.drainDiscoveryJobs();
      running = false;
    }),
    tournamentRecurring: recurring,
  });
  const pass = async () => {
    running = true;
    await server.discoverTournaments();
  };
  const cancels = () => rpcs.filter((name) => name === 'atomic_cancel_tournament').length;
  return { server, recurring, pass, cancels, satellite };
}

describe('the discovery pass, with the real fleet service', () => {
  beforeEach(() => {
    resetTournamentHumanEntryForTests();
    vi.spyOn(engineRuntimeSettings(), 'current').mockReturnValue({
      ...COMPILED_RUNTIME_SETTINGS,
      values: {
        ...COMPILED_RUNTIME_SETTINGS.values,
        [SATELLITE_WAITS_FOR_HUMAN_SETTING]: 1,
      },
    } as never);
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('asks the fleet once, is told no horse enters, and cancels the empty satellite on the next pass', async () => {
    const h = harness([]);
    await h.pass();
    // The first pass only asks: the fleet has not answered yet, so the thirty-minute rule still holds.
    expect(h.cancels()).toBe(0);
    expect(h.recurring.satelliteHeldForDemand(T)).toBe(true);
    // A deliberate wait does not back the event off.
    expect(h.server.pastStartTopUpClock.get(T)?.misses).toBe(0);
    const poolRead = vi.spyOn(h.server, 'readEmptyEventHostPoolHorse');
    await h.pass();
    // The fleet's own answer decides it: the host-pool read is not made.
    expect(poolRead).not.toHaveBeenCalled();
    expect(h.cancels()).toBe(1);
  });

  it('does not cancel inside the first minute', async () => {
    const h = harness([]);
    vi.mocked(Date.now).mockReturnValue(START + 30_000);
    await h.pass();
    expect(h.recurring.satelliteHeldForDemand(T, START + 30_000)).toBe(true);
    vi.mocked(Date.now).mockReturnValue(START + 45_000);
    await h.pass();
    expect(h.cancels()).toBe(0);
    vi.mocked(Date.now).mockReturnValue(START + HELD_FOR_DEMAND_CANCEL_AFTER_MS + 1_000);
    await h.pass();
    expect(h.cancels()).toBe(1);
  });

  it('never cancels a satellite a person has entered: the fleet is not holding, and the roster is not empty', async () => {
    const h = harness([{ id: 'entry-1', user_id: 'a-person' }]);
    await h.pass();
    expect(h.recurring.satelliteHeldForDemand(T)).toBe(false);
    await h.pass();
    expect(h.cancels()).toBe(0);
  });
});
