import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameServer } from '../GameServer.js';
import { supabase } from '../services/supabase.js';
import { reportError } from '../services/errorReporter.js';
import {
  COMPILED_RUNTIME_SETTINGS,
  engineRuntimeSettings,
} from '../engine/runtimeSettings/index.js';
import { GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING } from '../services/humanDemandHorseSupply.js';
import { resetTournamentHumanEntryForTests } from '../services/tournamentHumanEntry.js';

/**
 * A GUARANTEED MTT NOBODY HAS ENTERED IS CANCELLED AT ITS START, NOT DEALT (2026-12-07).
 *
 * Rule C of services/humanDemandHorseSupply.ts, driven through the real GameServer.discoverTournaments pass, the
 * real roster reads (tournamentHumanEntry.ts), the real cancel step (guaranteedMttWaitsForPerson.ts) and the real
 * cancellation lane, against a small in-memory board. The cancellation authority here is a stand-in that does what
 * atomic_cancel_tournament does for an event that never launched: returns every entry's charge to the wallet it
 * came from, whoever holds it, marks the event CANCELLED and answers a repeated ask with its stored receipt. The
 * real function is exercised by the database's own tests; this file proves what the engine asks of it and when.
 */

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

const T = 'cccccccc-3333-4333-8333-333333333333';
// 12:30 in Chicago: no maintenance cycle near it.
const START = Date.parse('2026-10-18T17:30:00Z');
const PERSON = 'person-0001';
const BUY_IN = 18;
const FEE = 2;

type Row = Record<string, unknown>;

interface Board {
  event: Row & { status: string };
  roster: Array<{ id: string; tournament_id: string; user_id: string; status: string }>;
  horses: Set<string>;
  tickets: Array<{ id: string; source_tournament_id: string; status: string }>;
  wallets: Map<string, number>;
  receipt: Row | null;
  cancelCalls: number;
  cancelError: { code: string; message: string } | null;
  tablesRead: string[];
}

function board(opts: { horses?: number; event?: Row } = {}): Board {
  const horses = Array.from(
    { length: opts.horses ?? 40 },
    (_, i) => `horse-${String(i).padStart(4, '0')}`
  );
  const b: Board = {
    event: {
      id: T,
      name: 'Night Owl Special (NLH)',
      status: 'REGISTERING',
      format_contract: 'mtt-v2',
      tournament_type: 'MTT',
      variant: 'freezeout',
      max_players: null,
      min_players: 4,
      current_players: horses.length,
      start_time: new Date(START).toISOString(),
      prize_pool_finalized: false,
      guaranteed_prize: 500,
      prize_pool: horses.length * BUY_IN,
      buy_in_amount: BUY_IN,
      buy_in_fee: FEE,
      free_buy: false,
      is_pinned: false,
      satellite_target_id: null,
      satellite_target: null,
      ...opts.event,
    },
    roster: [],
    horses: new Set(horses),
    tickets: [],
    wallets: new Map(),
    receipt: null,
    cancelCalls: 0,
    cancelError: null,
    tablesRead: [],
  };
  for (const id of horses) enter(b, id);
  return b;
}

/** A paid entry: the charge leaves the wallet, exactly the same for a horse and a person. */
function enter(b: Board, userId: string) {
  b.wallets.set(userId, (b.wallets.get(userId) ?? 1000) - (BUY_IN + FEE));
  b.roster.push({
    id: `tp-${String(b.roster.length).padStart(4, '0')}`,
    tournament_id: T,
    user_id: userId,
    status: 'registered',
  });
}

function mockDatabase(b: Board) {
  vi.spyOn(supabase as any, 'rpc').mockImplementation(async (name: any, args: any) => {
    if (name === 'fn_ca_tournament_admission_snapshot') {
      return {
        error: null,
        data: {
          ok: true,
          admission_abi: 'unlimited-mtt-v2',
          entries: args.p_tournament_ids.map((id: string) => ({
            tournament_id: id,
            format_contract: b.event.format_contract,
            effective_max_players: null,
          })),
        },
      } as any;
    }
    if (name === 'atomic_cancel_tournament') {
      b.cancelCalls++;
      if (b.cancelError) return { data: null, error: b.cancelError } as any;
      if (b.receipt) return { data: b.receipt, error: null } as any;
      let total = 0;
      for (const entry of b.roster) {
        b.wallets.set(entry.user_id, (b.wallets.get(entry.user_id) ?? 0) + BUY_IN + FEE);
        total += BUY_IN + FEE;
      }
      b.event.status = 'CANCELLED';
      b.receipt = {
        ok: true,
        status: 'CANCELLED',
        fully_settled: true,
        refunded_count: b.roster.length,
        total_refunded: total,
      };
      return { data: b.receipt, error: null } as any;
    }
    throw new Error(`Unexpected RPC ${name}`);
  });
  vi.spyOn(supabase, 'from').mockImplementation((table: string) => {
    b.tablesRead.push(table);
    const eq: Record<string, unknown> = {};
    const inFilters: Record<string, string[]> = {};
    let cursor: string | null = null;
    let limit = 1000;
    const q: Record<string, any> = {};
    for (const method of ['select', 'is', 'not', 'lte', 'lt', 'order', 'range'])
      q[method] = () => q;
    q.in = (key: string, values: string[]) => ((inFilters[key] = values), q);
    q.limit = (n: number) => ((limit = n), q);
    q.eq = (key: string, value: unknown) => ((eq[key] = value), q);
    q.gt = (key: string, value: string) => {
      if (key === 'id') cursor = value;
      return q;
    };
    q.then = (resolve: (v: unknown) => unknown) => {
      let data: unknown[] = [];
      if (table === 'tournaments' && eq.status === 'REGISTERING')
        data = cursor || b.event.status !== 'REGISTERING' ? [] : [{ ...b.event }];
      if (table === 'tournament_players') {
        const wanted = inFilters.tournament_id ?? (eq.tournament_id ? [eq.tournament_id] : []);
        data = b.roster
          .filter((r) => wanted.includes(r.tournament_id))
          .filter((r) => cursor === null || r.id > cursor)
          .slice(0, limit)
          .map((r) => ({ ...r, is_satellite_qualifier: false, source_satellite_id: null }));
      }
      if (table === 'profiles')
        data = (inFilters.id ?? []).filter((id) => b.horses.has(id)).map((id) => ({ id }));
      if (table === 'tournament_tickets')
        data = b.tickets
          .filter(
            (t) => t.source_tournament_id === eq.source_tournament_id && t.status === eq.status
          )
          .slice(0, limit);
      return Promise.resolve({ data, count: 0, error: null }).then(resolve);
    };
    return q as never;
  });
}

/** One engine process. A second call is a restarted engine: nothing in memory carries over. */
function engine(b: Board) {
  const server = Object.create(GameServer.prototype) as any;
  let running = true;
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
    tournamentOwnedTables: new Set(),
    tableEngines: new Map(),
    engineStartBudget: 8,
    readSeatFirstPaidSeats: vi.fn(async () => new Map()),
    readPendingSatelliteTicketTargets: vi.fn(
      async () =>
        new Set(b.tickets.filter((t) => t.status === 'issued').map((t) => t.source_tournament_id))
    ),
    directAdmissionIsCurrent: (g: number) => running && server.lifecycleGeneration === g,
    sleep: vi.fn(async () => {
      await server.drainDiscoveryJobs();
      running = false;
    }),
    ensureTournamentManagerAdmission: vi.fn(async () => undefined),
    tournamentRecurring: {
      topUpWithHorses: vi.fn(async () => 0),
      seatFirstPartnerHoldUntil: vi.fn(() => -Infinity),
      horseSupplyWaitsOnDemand: vi.fn(() => false),
    },
  });
  const pass = async (atMs: number) => {
    now = atMs;
    running = true;
    await server.discoverTournaments();
  };
  const started = () =>
    server.ensureTournamentManagerAdmission.mock.calls.filter((c: unknown[]) => c[1] === 'start')
      .length;
  return { server, pass, started };
}

let now = START;
const switchOn = (on: boolean) =>
  vi.spyOn(engineRuntimeSettings(), 'current').mockReturnValue({
    ...COMPILED_RUNTIME_SETTINGS,
    values: {
      ...COMPILED_RUNTIME_SETTINGS.values,
      [GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING]: on ? 1 : 0,
    },
  } as never);

beforeEach(() => {
  vi.mocked(reportError).mockClear();
  resetTournamentHumanEntryForTests();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const everyWalletWhole = (b: Board) => [...b.wallets.values()].every((chips) => chips === 1000);

describe('switched on: a guaranteed MTT with entrants and no person', () => {
  it('is not pre-seated in its last minute, and nothing is asked of the cancellation authority before the start', async () => {
    const b = board();
    mockDatabase(b);
    switchOn(true);
    const e = engine(b);
    await e.pass(START - 50_000);
    await e.pass(START - 5_000);
    expect(e.started()).toBe(0);
    expect(b.cancelCalls).toBe(0);
    expect(b.event.status).toBe('REGISTERING');
    expect(e.server.tournamentRecurring.topUpWithHorses).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });

  it('at its start is cancelled once: no hand dealt, every entry refunded in full, nothing owed, no alert', async () => {
    const b = board();
    mockDatabase(b);
    switchOn(true);
    const e = engine(b);
    await e.pass(START - 50_000);
    expect([...b.wallets.values()].every((chips) => chips === 1000 - BUY_IN - FEE)).toBe(true);
    await e.pass(START + 2_000);
    expect(b.cancelCalls).toBe(1);
    expect(b.event.status).toBe('CANCELLED');
    // never offered to the start authority, so no table, no seat and no hand
    expect(e.started()).toBe(0);
    expect(b.wallets.size).toBe(40);
    expect(everyWalletWhole(b)).toBe(true);
    expect(b.receipt).toMatchObject({
      fully_settled: true,
      refunded_count: 40,
      total_refunded: 800,
    });
    expect(reportError).not.toHaveBeenCalled();
    // it has left the board: later passes ask nothing more
    await e.pass(START + 10_000);
    await e.pass(START + 120_000);
    expect(b.cancelCalls).toBe(1);
    expect(e.started()).toBe(0);
    expect(everyWalletWhole(b)).toBe(true);
  });

  it('an engine restarted between the hold and the start still cancels it once, from the board alone', async () => {
    const b = board();
    mockDatabase(b);
    switchOn(true);
    await engine(b).pass(START - 40_000);
    resetTournamentHumanEntryForTests(); // the new process remembers nothing
    const restarted = engine(b);
    await restarted.pass(START + 20_000);
    expect(b.cancelCalls).toBe(1);
    expect(restarted.started()).toBe(0);
    expect(everyWalletWhole(b)).toBe(true);
  });

  it('an engine that was down across the start cancels it on its first pass, inside the give-up bound', async () => {
    const b = board();
    mockDatabase(b);
    switchOn(true);
    const e = engine(b);
    await e.pass(START + 6 * 60_000);
    expect(b.cancelCalls).toBe(1);
    expect(e.started()).toBe(0);
    expect(everyWalletWhole(b)).toBe(true);
  });

  it('more than eight minutes past its start it is started as today rather than left to page', async () => {
    const b = board();
    mockDatabase(b);
    switchOn(true);
    const e = engine(b);
    await e.pass(START + 9 * 60_000);
    expect(b.cancelCalls).toBe(0);
    expect(e.started()).toBe(1);
  });

  it('a refused cancel is reported once and the event is started as today on the next pass', async () => {
    const b = board();
    b.cancelError = { code: '55000', message: 'Tournament has started or committed awards' };
    mockDatabase(b);
    switchOn(true);
    const e = engine(b);
    await e.pass(START + 1_000);
    expect(b.cancelCalls).toBe(1);
    expect(e.started()).toBe(0);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError).mock.calls[0][1]).toBe(
      'GameServer.unattended_guaranteed_mtt_cancel_refused'
    );
    await e.pass(START + 7_000);
    expect(e.started()).toBe(1);
    expect(b.cancelCalls).toBe(1);
  });
});

describe('switched on: a person changes everything', () => {
  it('a person entered before the start gets the normal event: pre-seated on time, never cancelled', async () => {
    const b = board();
    enter(b, PERSON);
    mockDatabase(b);
    switchOn(true);
    const e = engine(b);
    await e.pass(START - 50_000);
    expect(e.started()).toBe(1);
    expect(e.server.ensureTournamentManagerAdmission).toHaveBeenCalledWith(
      T,
      'start',
      expect.stringContaining('pre-seating 41 players'),
      1
    );
    expect(b.cancelCalls).toBe(0);
  });

  it('a person who enters during the last-minute hold is seen within the minute and the event starts', async () => {
    const b = board();
    mockDatabase(b);
    switchOn(true);
    const e = engine(b);
    await e.pass(START - 55_000);
    expect(e.started()).toBe(0);
    enter(b, PERSON);
    await e.pass(START + 6_000); // the "nobody" answer above is 61 s old: read again
    expect(e.started()).toBe(1);
    expect(b.cancelCalls).toBe(0);
  });

  it('a person who entered seconds before the start is found by the fresh read: no cancel, and the event starts', async () => {
    const b = board();
    mockDatabase(b);
    switchOn(true);
    const e = engine(b);
    await e.pass(START - 20_000); // "nobody" is remembered for a minute
    enter(b, PERSON);
    await e.pass(START + 1_000); // the remembered answer says cancel; the fresh read says a person is in
    expect(b.cancelCalls).toBe(0);
    expect(e.started()).toBe(0);
    await e.pass(START + 6_000);
    expect(e.started()).toBe(1);
    expect(b.cancelCalls).toBe(0);
    expect(b.event.status).toBe('REGISTERING');
    expect(reportError).not.toHaveBeenCalled();
  });

  it('an unredeemed satellite ticket for the event is a seat somebody won: it starts as today', async () => {
    const b = board();
    b.tickets.push({ id: 'ticket-1', source_tournament_id: T, status: 'issued' });
    mockDatabase(b);
    switchOn(true);
    const e = engine(b);
    await e.pass(START - 50_000);
    expect(e.started()).toBe(1);
    expect(b.cancelCalls).toBe(0);
  });
});

describe('exempt events are started exactly as today, switch on', () => {
  const exempt: Array<[string, Row]> = [
    ['a free entry event', { free_buy: true, buy_in_amount: 0, buy_in_fee: 0 }],
    ['the Nightly 20K', { name: 'Nightly 20K (NLH)' }],
    ['a 40 Chip Freezeout', { name: 'Daily 40 Chip Freezeout' }],
    ['a Sunday event', { name: 'Sunday Major (NLH)' }],
    ['a pinned event', { is_pinned: true }],
    ['a satellite', { satellite_target_id: '22222222-2222-4222-8222-222222222222' }],
    ['an event with no guarantee', { guaranteed_prize: 0 }],
    ['an event whose guarantee cannot be read', { guaranteed_prize: null }],
  ];
  for (const [what, change] of exempt) {
    it(`${what} with no person in it starts`, async () => {
      const b = board({ event: change });
      mockDatabase(b);
      switchOn(true);
      const e = engine(b);
      await e.pass(START - 50_000);
      await e.pass(START + 2_000);
      expect(e.started()).toBeGreaterThanOrEqual(1);
      expect(b.cancelCalls).toBe(0);
      expect(b.tablesRead).not.toContain('profiles');
    });
  }
});

describe('switched off (the compiled default) nothing changes', () => {
  it('the compiled default is off', () => {
    expect(COMPILED_RUNTIME_SETTINGS.values[GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING]).toBe(0);
  });

  for (const [what, set] of [
    ['with the setting published as 0', () => switchOn(false)],
    ['with nothing published at all', () => undefined],
  ] as const) {
    it(`${what}, a horse-only guaranteed MTT is pre-seated and started on time, with no extra read`, async () => {
      const b = board();
      mockDatabase(b);
      set();
      const e = engine(b);
      await e.pass(START - 50_000);
      expect(e.started()).toBe(1);
      expect(e.server.ensureTournamentManagerAdmission).toHaveBeenCalledWith(
        T,
        'start',
        expect.stringContaining('pre-seating 40 players'),
        1
      );
      expect(b.cancelCalls).toBe(0);
      // the rule's own reads never happen: who is a horse, and the tickets
      expect(b.tablesRead).not.toContain('profiles');
      expect(b.tablesRead).not.toContain('tournament_tickets');
      expect(e.server.guaranteedMttWaits).toBeUndefined();
      expect(b.wallets.get('horse-0000')).toBe(1000 - BUY_IN - FEE);
    });
  }

  it('the same passes, switch off and switch on with a person entered, make the same calls', async () => {
    const calls = async (on: boolean) => {
      resetTournamentHumanEntryForTests();
      const b = board();
      enter(b, PERSON);
      mockDatabase(b);
      switchOn(on);
      const e = engine(b);
      await e.pass(START - 50_000);
      return e.server.ensureTournamentManagerAdmission.mock.calls;
    };
    expect(await calls(true)).toEqual(await calls(false));
  });
});
