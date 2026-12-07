import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameServer } from '../GameServer.js';
import { supabase } from '../services/supabase.js';
import { reportError } from '../services/errorReporter.js';
import {
  COMPILED_RUNTIME_SETTINGS,
  engineRuntimeSettings,
} from '../engine/runtimeSettings/index.js';
import {
  GUARANTEED_MTT_CANCEL_GIVE_UP_MS,
  GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING,
} from '../services/humanDemandHorseSupply.js';
import { resetTournamentHumanEntryForTests } from '../services/tournamentHumanEntry.js';
import {
  resetDemandHoldStartsForTests,
  startsFreshAfterDemandHold,
} from './guaranteedMttWaitsForPerson.js';

/**
 * A GUARANTEED MTT NOBODY HAS ENTERED IS HELD THROUGH LATE REGISTRATION, NOT DEALT (2026-12-07, value 2 of
 * tournamentSupply.guaranteedMttWaitsForHuman; built and switched off).
 *
 * Driven through the real GameServer.discoverTournaments pass, the real roster reads (tournamentHumanEntry.ts),
 * the real hold, release and cancel steps (guaranteedMttWaitsForPerson.ts) and the real cancellation lane, against
 * a small in-memory board. The board's stand-ins do what the database does: fn_ca_tournament_demand_hold_record
 * keeps the first hold and refuses one before the start, fn_ca_tournament_demand_hold_release keeps the first
 * release, and atomic_cancel_tournament refunds every entry, whoever holds it, and answers a repeated ask with its
 * stored receipt. The real functions are proved natively by scripts/ci/test-demand-hold-launch-health-postgres.py.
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
  hold: { holdUntil: number; releasedAt: number | null; reason: string | null } | null;
  holdRecordCalls: number;
  holdRecordError: boolean;
  releaseCalls: number;
  termsReads: number;
  rosterReads: number;
  rosterUnreadable: boolean;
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
      // nine 5-minute levels of late registration from 12:30, with the 12:55 break in the middle
      late_reg_levels: 9,
      synchronized_breaks: true,
      add_on_available: false,
      rebuy_levels: null,
      late_reg_mins: 0,
      is_multi_day: false,
      total_days: 1,
      blind_structure: JSON.stringify(
        Array.from({ length: 14 }, (_, i) => ({ level: i + 1, duration: 300 }))
      ),
      ...opts.event,
    },
    roster: [],
    horses: new Set(horses),
    tickets: [],
    wallets: new Map(),
    receipt: null,
    hold: null,
    holdRecordCalls: 0,
    holdRecordError: false,
    releaseCalls: 0,
    termsReads: 0,
    rosterReads: 0,
    rosterUnreadable: false,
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
    if (name === 'fn_ca_tournament_demand_hold_record') {
      b.holdRecordCalls++;
      if (b.holdRecordError) return { data: null, error: { message: 'connection lost' } } as any;
      if (b.event.status !== 'REGISTERING')
        return { data: { ok: false, reason: 'not_registering' }, error: null } as any;
      if (now < START) return { data: { ok: false, reason: 'before_start' }, error: null } as any;
      const until = Date.parse(args.p_hold_until);
      if (!(until > START) || until > START + 4 * 3_600_000)
        return { data: { ok: false, reason: 'close_out_of_range' }, error: null } as any;
      b.hold ??= { holdUntil: until, releasedAt: null, reason: null };
      return {
        data: {
          ok: true,
          hold_until: new Date(b.hold.holdUntil).toISOString(),
          released_at:
            b.hold.releasedAt === null ? null : new Date(b.hold.releasedAt).toISOString(),
        },
        error: null,
      } as any;
    }
    if (name === 'fn_ca_tournament_demand_hold_release') {
      b.releaseCalls++;
      if (!b.hold) return { data: { held: false }, error: null } as any;
      b.hold.releasedAt ??= now;
      b.hold.reason ??= args.p_reason;
      return { data: { held: true }, error: null } as any;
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
    q.maybeSingle = async () => {
      if (table === 'tournaments' && eq.id === b.event.id) {
        b.termsReads++;
        return { data: { ...b.event }, error: null };
      }
      return { data: null, error: null };
    };
    q.then = (resolve: (v: unknown) => unknown) => {
      let data: unknown[] = [];
      if (table === 'tournaments' && eq.status === 'REGISTERING')
        data = cursor || b.event.status !== 'REGISTERING' ? [] : [{ ...b.event }];
      if (table === 'tournament_players' && eq.tournament_id) {
        b.rosterReads++;
        if (b.rosterUnreadable)
          return Promise.resolve({ data: null, error: { message: 'timeout' } }).then(resolve);
      }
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
const publish = (value: 0 | 1 | 2) =>
  vi.spyOn(engineRuntimeSettings(), 'current').mockReturnValue({
    ...COMPILED_RUNTIME_SETTINGS,
    values: {
      ...COMPILED_RUNTIME_SETTINGS.values,
      [GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING]: value,
    },
  } as never);
const MIN = 60_000;
// nine 5-minute levels from 12:30, one synchronized :55 break crossed, and the ten-minute grace
const CLOSE = START + (45 + 5 + 10) * MIN;

beforeEach(() => {
  vi.mocked(reportError).mockClear();
  resetTournamentHumanEntryForTests();
  resetDemandHoldStartsForTests();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const everyWalletWhole = (b: Board) => [...b.wallets.values()].every((chips) => chips === 1000);

/** Passes every 20 s from `from` to `to` inclusive, as the discovery loop makes them. */
async function passes(e: ReturnType<typeof engine>, from: number, to: number, stepMs = 20_000) {
  for (let at = from; at <= to; at += stepMs) await e.pass(at);
}

/**
 * The same, stopping at the pass that offered the event to the start authority (the real authority then owns
 * it; this file's stand-in does not). Returns when that pass ran, or null.
 */
async function passesUntilStarted(
  e: ReturnType<typeof engine>,
  from: number,
  to: number,
  stepMs: number
): Promise<number | null> {
  for (let at = from; at <= to; at += stepMs) {
    await e.pass(at);
    if (e.started() > 0) return at;
  }
  return null;
}

describe('value 2: a guaranteed MTT with entrants and no person is held, not dealt', () => {
  it('is not pre-seated in its last minute and not cancelled at its start: it is held and the hold is recorded once', async () => {
    const b = board();
    mockDatabase(b);
    publish(2);
    const e = engine(b);
    await e.pass(START - 50_000);
    expect(e.started()).toBe(0);
    expect(b.holdRecordCalls).toBe(0); // nothing is recorded before the advertised start
    await passes(e, START + 2_000, START + 5 * MIN);
    expect(e.started()).toBe(0);
    expect(b.cancelCalls).toBe(0);
    expect(b.event.status).toBe('REGISTERING');
    expect(b.holdRecordCalls).toBe(1);
    // as long as late registration would have been open: nine 5-minute levels, the :55 break, the grace
    expect(b.hold).toEqual({ holdUntil: CLOSE, releasedAt: null, reason: null });
    expect(b.termsReads).toBe(1);
    expect(b.releaseCalls).toBe(0);
    expect(e.server.tournamentRecurring.topUpWithHorses).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
    // every entry is still paid in: nothing was refunded and nothing was dealt
    expect([...b.wallets.values()].every((chips) => chips === 1000 - BUY_IN - FEE)).toBe(true);
  });

  it('held with no person to the close: zero starts, one cancel at the close, every entry refunded in full', async () => {
    const b = board();
    mockDatabase(b);
    publish(2);
    const e = engine(b);
    await passes(e, START - 50_000, CLOSE - 10_000, 30_000);
    expect(b.cancelCalls).toBe(0);
    expect(e.started()).toBe(0);
    await e.pass(CLOSE + 5_000);
    expect(b.cancelCalls).toBe(1);
    expect(b.event.status).toBe('CANCELLED');
    expect(e.started()).toBe(0);
    expect(b.wallets.size).toBe(40);
    expect(everyWalletWhole(b)).toBe(true);
    expect(b.receipt).toMatchObject({
      fully_settled: true,
      refunded_count: 40,
      total_refunded: 800,
    });
    expect(reportError).not.toHaveBeenCalled();
    await e.pass(CLOSE + 60_000);
    expect(b.cancelCalls).toBe(1);
    expect(e.started()).toBe(0);
    expect(startsFreshAfterDemandHold(T)).toBe(false);
  });

  for (const minutes of [5, 20, 45, 58]) {
    it(`a person who enters ${minutes} minutes after the start is seen within 15 seconds and the event starts fresh, with the whole field`, async () => {
      const b = board();
      mockDatabase(b);
      publish(2);
      const e = engine(b);
      const entersAt = START + minutes * MIN;
      await passes(e, START + 1_000, entersAt - 1_000, 30_000);
      expect(e.started()).toBe(0);
      enter(b, PERSON);
      b.event.current_players = 41;
      const startedAt = await passesUntilStarted(e, entersAt, entersAt + 60_000, 5_000);
      expect(startedAt).not.toBeNull();
      expect(startedAt! - entersAt).toBeLessThanOrEqual(15_000);
      expect(e.started()).toBe(1);
      expect(e.server.ensureTournamentManagerAdmission).toHaveBeenCalledWith(
        T,
        'start',
        expect.stringContaining('41 players'),
        1
      );
      expect(b.cancelCalls).toBe(0);
      // the hold was released on the board at that moment, and the launch is told to stamp its own instant
      expect(b.hold?.reason).toBe('person_entered');
      expect(b.hold?.releasedAt).toBeGreaterThanOrEqual(entersAt);
      expect(b.hold?.releasedAt).toBeLessThanOrEqual(entersAt + 15_000);
      expect(startsFreshAfterDemandHold(T)).toBe(true);
      // nobody was refunded: 40 horses and the person all hold a paid entry, so the guarantee is funded as today
      expect(b.wallets.get(PERSON)).toBe(1000 - BUY_IN - FEE);
      expect(b.wallets.get('horse-0000')).toBe(1000 - BUY_IN - FEE);
      expect(reportError).not.toHaveBeenCalled();
    });
  }

  it('a person who entered and left again before the start leaves a held event, not a started one', async () => {
    const b = board();
    enter(b, PERSON);
    mockDatabase(b);
    publish(2);
    const e = engine(b);
    // unregisters two minutes before the start (the database refuses an unregister at or after the start)
    b.roster.pop();
    b.wallets.set(PERSON, 1000);
    await e.pass(START - 50_000);
    await passes(e, START + 1_000, START + 2 * MIN);
    expect(e.started()).toBe(0);
    expect(b.hold?.releasedAt).toBeNull();
    expect(b.cancelCalls).toBe(0);
  });

  it('a person entered before the start gets the normal event: pre-seated on time, no hold, no release', async () => {
    const b = board();
    enter(b, PERSON);
    mockDatabase(b);
    publish(2);
    const e = engine(b);
    await e.pass(START - 50_000);
    expect(e.started()).toBe(1);
    expect(e.server.ensureTournamentManagerAdmission).toHaveBeenCalledWith(
      T,
      'start',
      expect.stringContaining('pre-seating 41 players'),
      1
    );
    expect(b.holdRecordCalls + b.releaseCalls + b.cancelCalls).toBe(0);
    expect(startsFreshAfterDemandHold(T)).toBe(false);
  });

  it('an engine restarted in the middle of the hold keeps holding from the board alone, and still starts fresh for a person', async () => {
    const b = board();
    mockDatabase(b);
    publish(2);
    await passes(engine(b), START + 1_000, START + 10 * MIN, 60_000);
    resetTournamentHumanEntryForTests();
    resetDemandHoldStartsForTests(); // the new process remembers nothing
    const restarted = engine(b);
    await passes(restarted, START + 11 * MIN, START + 20 * MIN, 60_000);
    expect(restarted.started()).toBe(0);
    expect(b.cancelCalls).toBe(0);
    expect(b.holdRecordCalls).toBe(2); // asked again; the first row stands
    expect(b.hold?.holdUntil).toBe(CLOSE);
    enter(b, PERSON);
    await restarted.pass(START + 21 * MIN);
    expect(restarted.started()).toBe(1);
    expect(startsFreshAfterDemandHold(T)).toBe(true);

    // and a restart between the release and the start: the board still says it was held
    resetDemandHoldStartsForTests();
    const again = engine(b);
    await again.pass(START + 21 * MIN + 10_000);
    expect(again.started()).toBe(1);
    expect(startsFreshAfterDemandHold(T)).toBe(true);
    expect(b.hold?.releasedAt).toBe(START + 21 * MIN);
  });

  it('an engine restarted across the close cancels once from the board alone', async () => {
    const b = board();
    mockDatabase(b);
    publish(2);
    await passes(engine(b), START + 1_000, START + 30 * MIN, 60_000);
    resetTournamentHumanEntryForTests();
    const restarted = engine(b);
    await restarted.pass(CLOSE + 3 * MIN);
    expect(b.cancelCalls).toBe(1);
    expect(restarted.started()).toBe(0);
    expect(everyWalletWhole(b)).toBe(true);
  });

  it('a refused cancel at the close is reported once and the event is started on the next pass', async () => {
    const b = board();
    b.cancelError = { code: '55000', message: 'Tournament has started or committed awards' };
    mockDatabase(b);
    publish(2);
    const e = engine(b);
    await passes(e, START + 1_000, CLOSE - 30_000, 60_000);
    await e.pass(CLOSE + 1_000);
    expect(b.cancelCalls).toBe(1);
    expect(e.started()).toBe(0);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError).mock.calls[0][1]).toBe(
      'GameServer.unattended_guaranteed_mtt_cancel_refused'
    );
    await e.pass(CLOSE + 7_000);
    expect(e.started()).toBe(1);
    expect(b.cancelCalls).toBe(1);
  });

  it('a person who entered in the last seconds before the close is found by the fresh read: no cancel, a fresh start', async () => {
    const b = board();
    mockDatabase(b);
    publish(2);
    const e = engine(b);
    await passes(e, START + 1_000, CLOSE - 60_000, 60_000);
    await e.pass(CLOSE - 5_000); // "nobody" stands for fifteen seconds
    enter(b, PERSON);
    await e.pass(CLOSE + 1_000); // the remembered answer says cancel; the cancel's own fresh read finds the person
    expect(b.cancelCalls).toBe(0);
    await e.pass(CLOSE + 6_000);
    expect(e.started()).toBe(1);
    expect(b.cancelCalls).toBe(0);
    expect(startsFreshAfterDemandHold(T)).toBe(true);
  });

  it('a hold the board would not record is not a hold: reported once, started as today', async () => {
    const b = board();
    b.holdRecordError = true;
    mockDatabase(b);
    publish(2);
    const e = engine(b);
    await e.pass(START + 1_000);
    expect(e.started()).toBe(0);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError).mock.calls[0][1]).toBe(
      'GameServer.guaranteed_mtt_hold_not_recorded'
    );
    await e.pass(START + 6_000);
    expect(e.started()).toBe(1);
    expect(b.cancelCalls).toBe(0);
    expect(startsFreshAfterDemandHold(T)).toBe(false);
  });

  it('a roster that cannot be read never cancels: the event stays held for a minute, then starts as today', async () => {
    const b = board();
    mockDatabase(b);
    publish(2);
    const e = engine(b);
    await e.pass(START + 1_000);
    b.rosterUnreadable = true;
    await passes(e, START + 20_000, START + 50_000, 15_000);
    expect(e.started()).toBe(0);
    expect(await passesUntilStarted(e, START + 65_000, START + 95_000, 15_000)).not.toBeNull();
    expect(e.started()).toBe(1);
    expect(b.cancelCalls).toBe(0);
  });

  it('reads the roster at most every fifteen seconds while it holds', async () => {
    const b = board();
    mockDatabase(b);
    publish(2);
    const e = engine(b);
    await e.pass(START + 1_000);
    const first = b.rosterReads;
    await passes(e, START + 2_000, START + 14_000, 2_000);
    expect(b.rosterReads).toBe(first);
    await e.pass(START + 17_000);
    expect(b.rosterReads).toBeGreaterThan(first);
  });

  it('an event with no late registration at all has nothing to hold through: it is cancelled at its start, as value 1 does', async () => {
    const b = board({ event: { late_reg_levels: 0, late_reg_mins: 0 } });
    mockDatabase(b);
    publish(2);
    const e = engine(b);
    await e.pass(START + 2_000);
    expect(b.cancelCalls).toBe(1);
    expect(b.holdRecordCalls).toBe(0);
    expect(e.started()).toBe(0);
    expect(everyWalletWhole(b)).toBe(true);
  });

  it('more than eight minutes past the close with the engine down the whole time, it is started rather than left to page', async () => {
    const b = board();
    mockDatabase(b);
    publish(2);
    const e = engine(b);
    await e.pass(CLOSE + GUARANTEED_MTT_CANCEL_GIVE_UP_MS + 60_000);
    expect(b.cancelCalls).toBe(0);
    expect(e.started()).toBe(1);
  });
});

describe('value 2: exempt events are started exactly as today', () => {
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
    it(`${what} with no person in it starts on time`, async () => {
      const b = board({ event: change });
      mockDatabase(b);
      publish(2);
      const e = engine(b);
      await e.pass(START - 50_000);
      await e.pass(START + 2_000);
      expect(e.started()).toBeGreaterThanOrEqual(1);
      expect(b.cancelCalls + b.holdRecordCalls + b.releaseCalls + b.termsReads).toBe(0);
      expect(b.tablesRead).not.toContain('profiles');
    });
  }

  for (const [what, change] of [
    ['a multi-day event', { is_multi_day: true }],
    ['an event of more than one day', { total_days: 2 }],
    ['an event whose late registration cannot be read', { blind_structure: 'not json' }],
  ] as Array<[string, Row]>) {
    it(`${what} is never held and never cancelled: it starts at its start`, async () => {
      const b = board({ event: change });
      mockDatabase(b);
      publish(2);
      const e = engine(b);
      await e.pass(START + 2_000);
      expect(e.started()).toBe(1);
      expect(b.cancelCalls + b.holdRecordCalls).toBe(0);
      expect(startsFreshAfterDemandHold(T)).toBe(false);
    });
  }

  it('an unredeemed satellite ticket for the event is a seat somebody won: it starts on time', async () => {
    const b = board();
    b.tickets.push({ id: 'ticket-1', source_tournament_id: T, status: 'issued' });
    mockDatabase(b);
    publish(2);
    const e = engine(b);
    await e.pass(START - 50_000);
    expect(e.started()).toBe(1);
    expect(b.cancelCalls + b.holdRecordCalls).toBe(0);
  });

  it('a ticket issued for the event during its hold starts it', async () => {
    const b = board();
    mockDatabase(b);
    publish(2);
    const e = engine(b);
    await e.pass(START + 1_000);
    b.tickets.push({ id: 'ticket-1', source_tournament_id: T, status: 'issued' });
    await e.pass(START + 6_000);
    expect(e.started()).toBe(1);
    expect(b.cancelCalls).toBe(0);
  });
});

describe('values 0 and 1 are unchanged', () => {
  it('the compiled default is 0', () => {
    expect(COMPILED_RUNTIME_SETTINGS.values[GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING]).toBe(0);
  });

  it("value 0: a horse-only guaranteed MTT is pre-seated and started on time, with none of the rule's reads or writes", async () => {
    const b = board();
    mockDatabase(b);
    publish(0);
    const e = engine(b);
    await e.pass(START - 50_000);
    expect(e.started()).toBe(1);
    expect(e.server.ensureTournamentManagerAdmission).toHaveBeenCalledWith(
      T,
      'start',
      expect.stringContaining('pre-seating 40 players'),
      1
    );
    expect(b.cancelCalls + b.holdRecordCalls + b.releaseCalls + b.termsReads).toBe(0);
    expect(b.tablesRead).not.toContain('profiles');
    expect(b.tablesRead).not.toContain('tournament_tickets');
    expect(e.server.guaranteedMttWaits).toBeUndefined();
  });

  it('value 0: a late start (the engine was down across the start) makes exactly the calls it made before, and is not a fresh start', async () => {
    const b = board();
    mockDatabase(b);
    publish(0);
    const e = engine(b);
    await e.pass(START + 20 * MIN);
    expect(e.started()).toBe(1);
    expect(b.cancelCalls + b.holdRecordCalls + b.releaseCalls + b.termsReads).toBe(0);
    expect(new Set(b.tablesRead)).toEqual(new Set(['tournaments', 'tournament_players']));
    expect(startsFreshAfterDemandHold(T)).toBe(false);
  });

  it('value 1: cancelled once at its start, never held, with no hold written or read', async () => {
    const b = board();
    mockDatabase(b);
    publish(1);
    const e = engine(b);
    await e.pass(START - 50_000);
    await e.pass(START + 2_000);
    expect(b.cancelCalls).toBe(1);
    expect(b.event.status).toBe('CANCELLED');
    expect(e.started()).toBe(0);
    expect(everyWalletWhole(b)).toBe(true);
    expect(b.holdRecordCalls + b.releaseCalls + b.termsReads).toBe(0);
  });

  it('value 1: more than eight minutes past its start it is started as today, with no release asked', async () => {
    const b = board();
    mockDatabase(b);
    publish(1);
    const e = engine(b);
    await e.pass(START + 9 * MIN);
    expect(e.started()).toBe(1);
    expect(b.cancelCalls + b.releaseCalls + b.termsReads).toBe(0);
    expect(startsFreshAfterDemandHold(T)).toBe(false);
  });

  it('the same passes with a person entered make the same calls at 0, 1 and 2', async () => {
    const calls = async (value: 0 | 1 | 2) => {
      resetTournamentHumanEntryForTests();
      const b = board();
      enter(b, PERSON);
      mockDatabase(b);
      publish(value);
      const e = engine(b);
      await e.pass(START - 50_000);
      return e.server.ensureTournamentManagerAdmission.mock.calls;
    };
    const off = await calls(0);
    expect(await calls(1)).toEqual(off);
    expect(await calls(2)).toEqual(off);
  });
});
