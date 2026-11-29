/**
 * LAW - A GAME THAT CANNOT START STAYS MARKED THROUGH A RELEASE (2026-11-29).
 *
 * Measured live on the 10 PM CST release of 2026-11-28. The room was full (40
 * of 40) and the only games owed a start were the two 5/10 fixed-limit games
 * no Horse can fund. The fleet's last beat before the stop (9:57:57 PM) named
 * both in detail.variety_cannot_start with the reason owed_cannot_start, as
 * every beat had for hours. Its first beat after the restart (10:05:19 PM)
 * named neither, and the drain released a Horse-only table for them, then a
 * second at 10:06:44 PM; both stayed named until 10:18:13 PM, six Horses
 * walked off one and it closed.
 *
 * The cannot-start mark (VarietyStartMemory) was process memory only, and
 * nothing rebuilds it while the room is full: a game the hourly cap does not
 * admit is never tried, so it cannot fail for its own reason again until a
 * slot has been freed for it, which is the very release the mark exists to
 * prevent.
 *
 * Now the one heartbeat row the fleet reads at boot for the first-owed times
 * also gives back the marks (HorseVarietyFirst.carriedCannotStart), and the
 * first seating cycle puts them on the games still owed
 * (VarietyStartMemory.carryCannotStart) before the drain looks. A carried mark
 * is an ordinary mark from then on. Every beat also names every marked game,
 * owed or resting (detail.variety_start_marks), so a stop inside a game's
 * 5-minute rest does not lose it.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabase } from './supabase.js';
import * as rules from './HorseVarietyFirst.js';
import {
  drainCycleOutcome,
  drainOwedGames,
  drainWhyForBeat,
  VARIETY_OWED_CARRY_MAX_AGE_MS,
  VARIETY_START_REST_MS,
  VarietyStartMemory,
  varietyDrainDecision,
  type DrainTable,
} from './HorseVarietyFirst.js';
import { HorseFleetManager } from './HorseFleetManager.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), 'utf8');

/* The 10 PM CST release of 2026-11-28, as the heartbeat table recorded it. */
const FIVE_TEN_A = '0736e5db-79fe-48cf-a316-c887b5667634';
const FIVE_TEN_B = '580989b9-f245-45b8-9e82-e035b10b85cb';
const LAST_BEAT = '2026-11-29T03:57:57.71914+00:00';
const FIRST_CYCLE = '2026-11-29T04:05:15.000Z';
const NOW = Date.parse(FIRST_CYCLE);
const BOOT = '2026-11-29T04:04:50.000Z';

type Carry = (input: {
  heartbeat: { beatAt: unknown; marks: unknown; cannotStart: unknown } | null;
  nowMs: number;
}) => string[];
/* Looked up by name so that on the old code each test fails by itself (the
   function is missing) instead of the whole file failing to load. */
const carriedCannotStart: Carry = (input) =>
  (rules as unknown as { carriedCannotStart: Carry }).carriedCannotStart(input);
type Memory = VarietyStartMemory & {
  carryCannotStart: (marked: Iterable<string>, owed: Iterable<string>, nowMs: number) => void;
};
const memory = () => new VarietyStartMemory() as Memory;

afterEach(() => vi.restoreAllMocks());

/** A full room: game X holds a Horse-only extra table the drain could release. */
type T = DrainTable & { seated: number };
const table = (id: string, game: string, role: 'main' | 'feeder', index: number | null): T => ({
  id,
  cluster_id: game,
  role,
  main_index: index,
  lifecycle: 'live',
  seated: 6,
  created_at: '2026-11-29T01:00:00.000Z',
});
const FLOOR = [table('x-m1', 'X', 'main', 1), table('x-f', 'X', 'feeder', null)];

/** The drain's part of one seating cycle, in the fleet's order. */
function drainCycle(marks: VarietyStartMemory, owedGames: string[]) {
  const drainOwed = drainOwedGames({ owedGames, cannotStart: marks.cannotStart() });
  const decision =
    drainOwed.length > 0
      ? varietyDrainDecision<T>({
          tables: FLOOR,
          seatedAt: (id) => FLOOR.find((x) => x.id === id)?.seated ?? 0,
          personSeatedAt: () => false,
          personWaitingGames: new Set(),
          neverHeldGames: new Set(),
          owedGames: drainOwed,
          shortfall: drainOwed.length,
          current: [],
          mayAddNew: true,
        })
      : null;
  const outcome = drainCycleOutcome({
    withheld: false,
    readsComplete: true,
    owedThisCycle: drainOwed.length,
    owedInPlan: drainOwed.length,
    decision: decision?.tables ?? [],
    remembered: [],
    personSeatedAt: () => false,
  });
  const why = drainWhyForBeat({
    withheld: false,
    owedThisCycle: owedGames.length,
    owedCapBlocked: drainOwed.length,
    decided: outcome.decided,
    why: decision?.why ?? null,
    room: { cap: 40, counted: 40 },
    anOwedStartAdmitted: false,
  });
  return { released: outcome.released, why };
}

describe('the measured release: a full room and only unstartable games owed', () => {
  const owed = [FIVE_TEN_A, FIVE_TEN_B];

  it('what happened: the restarted fleet held no marks and released a table for them', () => {
    expect(drainCycle(new VarietyStartMemory(), owed)).toEqual({
      released: ['x-f'],
      why: 'released',
    });
  });

  it('now: the marks of the last beat before the stop are back before the drain looks, and nothing is released', () => {
    const carried = carriedCannotStart({
      heartbeat: { beatAt: LAST_BEAT, marks: null, cannotStart: [FIVE_TEN_A, FIVE_TEN_B] },
      nowMs: NOW,
    });
    expect(carried).toEqual([FIVE_TEN_A, FIVE_TEN_B]);
    const marks = memory();
    marks.carryCannotStart(carried, owed, NOW);
    expect([...marks.cannotStart()]).toEqual([FIVE_TEN_A, FIVE_TEN_B]);
    expect(drainCycle(marks, owed)).toEqual({ released: [], why: 'owed_cannot_start' });
  });

  it('a game the cap is really blocking, owed beside them, still gets its table', () => {
    const marks = memory();
    marks.carryCannotStart([FIVE_TEN_A, FIVE_TEN_B], [...owed, 'CAPPED'], NOW);
    expect(drainCycle(marks, [...owed, 'CAPPED'])).toEqual({
      released: ['x-f'],
      why: 'released',
    });
    expect(
      drainOwedGames({ owedGames: [...owed, 'CAPPED'], cannotStart: marks.cannotStart() })
    ).toEqual(['CAPPED']);
  });
});

describe('what may be carried', () => {
  it('a stop inside a rest: a marked game that was off the owed list is carried from the marks list', () => {
    /* FIVE_TEN_B failed again two minutes before the stop: it was resting, so
       the owed-and-marked list did not name it, and the marks list did */
    expect(
      carriedCannotStart({
        heartbeat: {
          beatAt: LAST_BEAT,
          marks: [FIVE_TEN_A, FIVE_TEN_B],
          cannotStart: [FIVE_TEN_A],
        },
        nowMs: NOW,
      })
    ).toEqual([FIVE_TEN_A, FIVE_TEN_B]);
    /* a beat written before this build has only the owed-and-marked list */
    expect(
      carriedCannotStart({
        heartbeat: { beatAt: LAST_BEAT, marks: undefined, cannotStart: [FIVE_TEN_A] },
        nowMs: NOW,
      })
    ).toEqual([FIVE_TEN_A]);
  });

  it('the same freshness bound as the first-owed times: 20 minutes, and never from the future', () => {
    const at = (beatAt: unknown, nowMs = NOW) =>
      carriedCannotStart({ heartbeat: { beatAt, marks: [FIVE_TEN_A], cannotStart: null }, nowMs });
    const beatMs = Date.parse(LAST_BEAT);
    expect(at(LAST_BEAT, beatMs + VARIETY_OWED_CARRY_MAX_AGE_MS)).toEqual([FIVE_TEN_A]);
    expect(at(LAST_BEAT, beatMs + VARIETY_OWED_CARRY_MAX_AGE_MS + 1)).toEqual([]);
    expect(at(LAST_BEAT, beatMs - 1)).toEqual([]);
    expect(at(null)).toEqual([]);
    expect(at(1764388677719)).toEqual([]);
    expect(at('yesterday')).toEqual([]);
    expect(at('2026-11-29')).toEqual([]);
    expect(carriedCannotStart({ heartbeat: null, nowMs: NOW })).toEqual([]);
  });

  it('a malformed list carries nothing, a malformed entry is skipped, a game is named once', () => {
    const from = (marks: unknown, cannotStart: unknown) =>
      carriedCannotStart({ heartbeat: { beatAt: LAST_BEAT, marks, cannotStart }, nowMs: NOW });
    expect(from('A', { A: true })).toEqual([]);
    expect(from(null, null)).toEqual([]);
    expect(from({ 0: 'A', length: 1 }, 7)).toEqual([]);
    expect(from(['A', '', 3, null, ['B'], 'A'], ['A', 'C'])).toEqual(['A', 'C']);
  });
});

describe('a carried mark is an ordinary mark', () => {
  it('only a game owed on the first seating cycle takes one', () => {
    const marks = memory();
    /* B found a table of its own during the stop: it is not owed, so not marked */
    marks.carryCannotStart(['A', 'B'], ['A', 'C'], NOW);
    expect([...marks.cannotStart()]).toEqual(['A']);
  });

  it('it rests nothing: the game is on the owed list and is tried as soon as the cap admits it', () => {
    const marks = memory();
    marks.carryCannotStart(['A'], ['A'], NOW);
    expect([...marks.resting(NOW)]).toEqual([]);
    expect([...marks.resting(NOW + 1)]).toEqual([]);
    /* the try fails for its own reason: now it rests, as any marked game does */
    marks.noteCouldNotStart('A', NOW + 30_000, 'own_reason');
    expect([...marks.resting(NOW + 60_000)]).toEqual(['A']);
    expect([...marks.resting(NOW + 30_000 + VARIETY_START_REST_MS)]).toEqual([]);
    expect([...marks.cannotStart()]).toEqual(['A']);
  });

  it('it goes by every rule that clears a real one: a start, a cap refusal, no longer owed', () => {
    const started = memory();
    started.carryCannotStart(['A'], ['A'], NOW);
    started.noteStarted('A');
    expect([...started.cannotStart()]).toEqual([]);

    const capRefused = memory();
    capRefused.carryCannotStart(['A'], ['A'], NOW);
    capRefused.noteCouldNotStart('A', NOW + 30_000, 'cap_blocked');
    expect([...capRefused.cannotStart()]).toEqual([]);

    const notOwed = memory();
    notOwed.carryCannotStart(['A', 'B'], ['A', 'B'], NOW);
    notOwed.forgetAllBut(['B']);
    expect([...notOwed.cannotStart()]).toEqual(['B']);
    /* and while it is owed, forgetAllBut keeps it, cycle after cycle */
    notOwed.forgetAllBut(['B']);
    expect([...notOwed.cannotStart()]).toEqual(['B']);
  });

  it('what this process already knows wins: a mark it holds is not restamped', () => {
    const marks = memory();
    marks.noteCouldNotStart('A', NOW, 'own_reason');
    marks.carryCannotStart(['A'], ['A'], NOW + 4 * 60_000);
    /* the rest still ends 5 minutes after the real failure, not later */
    expect([...marks.resting(NOW + VARIETY_START_REST_MS - 1)]).toEqual(['A']);
    expect([...marks.resting(NOW + VARIETY_START_REST_MS)]).toEqual([]);
    expect([...marks.cannotStart()]).toEqual(['A']);
  });
});

describe('in the fleet: one read per boot gives the marks too', () => {
  type Harness = {
    beatBeforeBoot: Promise<unknown> | null;
    readBeatBeforeBoot: (bootIso: string) => Promise<unknown>;
    takeBeatBeforeBoot: () => Promise<{ owedSince: Record<string, string>; cannotStart: string[] }>;
    varietyStarts: VarietyStartMemory;
    seedAllTables: () => Promise<void>;
  };
  const harness = () => new HorseFleetManager() as unknown as Harness;

  function heartbeats(answer: { data: unknown; error: unknown } | Error) {
    const calls: Array<[string, ...unknown[]]> = [];
    const spy = vi.spyOn(supabase, 'from').mockImplementation(((name: string) => {
      calls.push(['from', name]);
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'lt', 'order', 'limit']) {
        b[m] = (...args: unknown[]) => (calls.push([m, ...args]), b);
      }
      b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
        (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)).then(ok, bad);
      return b;
    }) as never);
    return { calls, spy };
  }
  const SINCE = '2026-11-28T07:05:15.915Z';
  const measuredBeat = {
    beat_at: LAST_BEAT,
    detail: {
      reason: 'owed_cannot_start',
      variety_owed_games: [FIVE_TEN_A, FIVE_TEN_B],
      variety_owed_since: { [FIVE_TEN_A]: SINCE, [FIVE_TEN_B]: SINCE },
      variety_cannot_start: [FIVE_TEN_A, FIVE_TEN_B],
    },
  };

  it('the measured beat: the same single query returns the times and the marks, taken once', async () => {
    const db = heartbeats({ data: [measuredBeat], error: null });
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    const fleet = harness();
    fleet.beatBeforeBoot = fleet.readBeatBeforeBoot(BOOT);
    expect(await fleet.takeBeatBeforeBoot()).toEqual({
      owedSince: { [FIVE_TEN_A]: SINCE, [FIVE_TEN_B]: SINCE },
      cannotStart: [FIVE_TEN_A, FIVE_TEN_B],
    });
    expect(fleet.beatBeforeBoot).toBeNull();
    expect(await fleet.takeBeatBeforeBoot()).toEqual({ owedSince: {}, cannotStart: [] });
    /* one query, the one #12323 made: no second read for the marks */
    expect(db.spy).toHaveBeenCalledTimes(1);
    expect(db.calls).toEqual([
      ['from', 'ca_horse_fleet_heartbeat'],
      ['select', 'beat_at, detail'],
      ['lt', 'beat_at', BOOT],
      ['order', 'beat_at', { ascending: false }],
      ['limit', 1],
    ]);
  });

  it('the read prefers nothing: both lists come back, and a beat with neither carries no mark', async () => {
    heartbeats({
      data: [
        {
          beat_at: LAST_BEAT,
          detail: { variety_start_marks: [FIVE_TEN_B], variety_cannot_start: [FIVE_TEN_A] },
        },
      ],
      error: null,
    });
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    const both = harness();
    both.beatBeforeBoot = both.readBeatBeforeBoot(BOOT);
    expect((await both.takeBeatBeforeBoot()).cannotStart).toEqual([FIVE_TEN_B, FIVE_TEN_A]);
    for (const answer of [
      new Error('supabase_timeout'),
      { data: null, error: { message: 'boom' } },
      { data: [], error: null },
      { data: [{ beat_at: LAST_BEAT, detail: null }], error: null },
      { data: [{ beat_at: LAST_BEAT, detail: { variety_owed_games: [FIVE_TEN_A] } }], error: null },
    ]) {
      vi.restoreAllMocks();
      heartbeats(answer);
      vi.spyOn(Date, 'now').mockReturnValue(NOW);
      const fleet = harness();
      fleet.beatBeforeBoot = fleet.readBeatBeforeBoot(BOOT);
      expect((await fleet.takeBeatBeforeBoot()).cannotStart).toEqual([]);
    }
  });

  it('too old by the first seating cycle: no mark is carried', async () => {
    heartbeats({ data: [measuredBeat], error: null });
    const late = harness();
    late.beatBeforeBoot = late.readBeatBeforeBoot(BOOT);
    vi.spyOn(Date, 'now').mockReturnValue(
      Date.parse(LAST_BEAT) + VARIETY_OWED_CARRY_MAX_AGE_MS + 1
    );
    expect(await late.takeBeatBeforeBoot()).toEqual({ owedSince: {}, cannotStart: [] });
  });

  it('every beat names every marked game, resting or not, even from a cycle that ends early', async () => {
    const fleet = harness();
    const t0 = Date.now();
    /* A failed 6 minutes ago (rest over), B failed a minute ago (resting now) */
    fleet.varietyStarts.noteCouldNotStart(FIVE_TEN_A, t0 - 6 * 60_000, 'own_reason');
    fleet.varietyStarts.noteCouldNotStart(FIVE_TEN_B, t0 - 60_000, 'own_reason');
    /* the database is down: the cycle's first read fails and the cycle ends early */
    const down: unknown = new Proxy(
      {},
      {
        get: (_t, key) =>
          key === 'then'
            ? (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
                Promise.resolve({ data: null, error: { message: 'down' } }).then(ok, bad)
            : () => down,
      }
    );
    const from = vi.spyOn(supabase, 'from').mockImplementation((() => down) as never);
    const beats: Array<{ detail: Record<string, unknown> }> = [];
    vi.spyOn(supabase, 'rpc').mockImplementation(((name: string, args: { p_beat?: never }) => {
      if (name === 'fn_ca_fleet_state_upsert' && args?.p_beat) beats.push(args.p_beat);
      return Promise.resolve({ data: null, error: null });
    }) as never);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await fleet.seedAllTables();
    expect(beats).toHaveLength(1);
    expect(beats[0].detail.variety_owed_games).toEqual([]);
    expect(beats[0].detail.variety_cannot_start).toEqual([]);
    expect(beats[0].detail.variety_start_marks).toEqual([FIVE_TEN_A, FIVE_TEN_B]);
    /* what the next process would take from that beat */
    expect(
      carriedCannotStart({
        heartbeat: {
          beatAt: new Date(t0).toISOString(),
          marks: beats[0].detail.variety_start_marks,
          cannotStart: beats[0].detail.variety_cannot_start,
        },
        nowMs: t0 + 442_000,
      })
    ).toEqual([FIVE_TEN_A, FIVE_TEN_B]);
    /* the cycle forgot nothing and asked the heartbeat table nothing */
    expect([...fleet.varietyStarts.cannotStart()]).toEqual([FIVE_TEN_A, FIVE_TEN_B]);
    expect(from.mock.calls.map((c) => c[0])).not.toContain('ca_horse_fleet_heartbeat');
  }, 60_000);

  it('the wiring: the marks go in once, on the first seating cycle, before the drain reads them and before the walk', () => {
    const fleet = read('./HorseFleetManager.ts');
    const count = (needle: string) => fleet.split(needle).length - 1;
    /* still one heartbeat read in the whole fleet, made by start() */
    expect(count(".from('ca_horse_fleet_heartbeat')")).toBe(1);
    expect(count('this.readBeatBeforeBoot(')).toBe(1);
    expect(count('this.takeBeatBeforeBoot()')).toBe(1);
    /* one place carries, with the games this cycle publishes as owed */
    expect(count('.carryCannotStart(')).toBe(1);
    const carry = fleet.indexOf(
      'this.varietyStarts.carryCannotStart(\n' +
        '          carriedOverBoot.cannotStart,\n' +
        '          beat.varietyOwedGames,\n'
    );
    expect(carry).toBeGreaterThan(-1);
    const take = fleet.indexOf('await this.takeBeatBeforeBoot();');
    const drainReads = fleet.indexOf(
      'const varietyCannotStart = this.varietyStarts.cannotStart();'
    );
    const walkNotes = fleet.indexOf("noteCouldNotStart(varietyGame, Date.now(), 'own_reason')");
    expect(take).toBeGreaterThan(-1);
    expect(carry).toBeGreaterThan(take);
    expect(drainReads).toBeGreaterThan(carry);
    expect(walkNotes).toBeGreaterThan(drainReads);
    /* the beat's list is read from the memory when the beat is written */
    expect(fleet).toContain('variety_start_marks: [...this.varietyStarts.cannotStart()],');
  });
});
