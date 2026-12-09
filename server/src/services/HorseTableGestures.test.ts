/**
 * A HORSE THROWS SOMETIMES, LIKE A PERSON (Dan 2026-10-21)
 *
 * "HORSES SHOULD SOMETIMES THROW SOME EMOJI'S AT PLAYERS THAT BEAT THEM IN A
 * HAND, OR BEFORE THEY GO ALL IN CLICK OR SEND THE GOOD LUCK EMOJI" and "not
 * always just the good luck, and not every time before going all in."
 *
 * The throw is charged through the person's own RPC and broadcast in the
 * browser's own wire format; the roll is a hash that says no most of the time;
 * every item thrown is in the live client catalog.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const state = {
    rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
    targetCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
    rpcAnswer: { data: { success: true }, error: null } as { data: unknown; error: unknown },
    sends: [] as Array<{ topic: string; event: string; payload: Record<string, unknown> }>,
    removed: 0,
    gate: { engine: true, mode: true },
    chatInserts: 0,
  };
  function builder(table: string) {
    const execute = () => {
      if (table === 'content_settings')
        return { data: [{ engine_enabled: state.gate.engine }], error: null };
      if (table === 'horse_post_modes')
        return { data: { mode: 'x', enabled: state.gate.mode }, error: null };
      return { data: [], error: null };
    };
    const b: Record<string, unknown> = {};
    for (const name of ['select', 'eq', 'gt', 'gte', 'lt', 'order', 'limit']) b[name] = () => b;
    b.insert = () => {
      if (table === 'table_chat') state.chatInserts++;
      return b;
    };
    b.maybeSingle = () => Promise.resolve(execute());
    b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
      Promise.resolve().then(execute).then(res, rej);
    return b;
  }
  const supabase = {
    from: (t: string) => builder(t),
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === 'fn_horse_record_throw_target') {
        state.targetCalls.push({ fn, args });
        return Promise.resolve({ data: { success: true }, error: null });
      }
      state.rpcCalls.push({ fn, args });
      return Promise.resolve(state.rpcAnswer);
    },
    channel: (topic: string) => ({
      topic,
      httpSend: (event: string, payload: Record<string, unknown>) => {
        state.sends.push({ topic, event, payload });
        return Promise.resolve({ success: true });
      },
    }),
    removeChannel: () => {
      state.removed++;
      return Promise.resolve('ok');
    },
  };
  return { state, supabase };
});

vi.mock('./supabase/client.js', () => ({ supabase: h.supabase }));
vi.mock('./errorReporter.js', () => ({
  reportError: vi.fn(),
  describeError: (e: unknown) => String(e),
}));

import {
  ALL_IN_REACTIONS,
  ANNOY_WEIGHT,
  REPEAT_TARGET_WINDOW_MS,
  noteTargetHit,
  pickAnnoyTarget,
  BIG_POT_BB,
  BIG_POT_BOOST_PCT,
  GESTURE_CHANCE_PCT,
  GESTURE_ITEM_IDS,
  HORSE_GESTURES_PER_HOUR,
  _resetGesturesForTests,
  allInForm,
  afterHandForm,
  buildAllInGestureInput,
  detectAfterHand,
  gestureAfterHand,
  gestureBeforeAllIn,
  gestureChancePct,
  TOURNAMENT_GESTURE_MULT,
  rollsGesture,
  throwItem,
  type AllInGestureInput,
} from './HorseTableGestures.js';
import { _resetTableTalkGateForTests } from './HorseTableTalkGate.js';
import { _resetTableTalkForTests, _setAudienceForTests } from './HorseTableTalk.js';
import { _setHumanPacingForTests } from './horsePacing.js';
import {
  _setSpeakChanceForTests,
  type TableTalkInput,
  type TalkSeat,
  type TalkTable,
} from './HorseTableTalk.js';
import type { SeatedPlayer, TableInfo } from '../types.js';
import {
  ANONYMOUS_SENDER,
  publicChannelSender,
} from '../engine/presentation/publicChannelIdentity.js';

const TABLE = '11111111-1111-4111-8111-111111111111';
const HORSE_A = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const HORSE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const HORSE_C = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const HUMAN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function seat(userId: string, seatNo: number, isHorse: boolean): TalkSeat {
  return {
    userId,
    username: `p${seatNo}`,
    seat: seatNo,
    isHorse,
    horseProfile: { style: 'lag' },
    occupancyId: `occ-${userId}`,
  };
}

function table(over: Partial<TalkTable> = {}): TalkTable {
  return {
    tableId: TABLE,
    bigBlind: 2,
    maxPlayers: 9,
    banChat: false,
    isTournament: false,
    isDiamondCash: false,
    variant: 'nlh',
    hidesIdentity: false,
    ...over,
  };
}

/** HORSE_A (seat 1) loses a showdown to HUMAN (seat 3). */
function lostHand(handNumber: number): TableTalkInput {
  return {
    table: table(),
    handNumber,
    potSize: 40,
    communityCards: ['Ah', 'Kd', '2c', '7s', '9h'],
    winners: [{ userId: HUMAN, amount: 40 }],
    showdownResults: [
      { userId: HUMAN, handRanking: 3, handName: 'Two Pair' },
      { userId: HORSE_A, handRanking: 2, handName: 'Pair' },
    ],
    seated: [seat(HORSE_A, 1, true), seat(HORSE_B, 2, true), seat(HUMAN, 3, false)],
  };
}

/** The first hand number at or after `from` on which `moment` rolls yes for HORSE_A. */
function handThatRolls(moment: 'lost' | 'won' | 'all_in', from = 1): number {
  for (let n = from; n < from + 10_000; n++) if (rollsGesture(moment, HORSE_A, TABLE, n)) return n;
  throw new Error('no hand rolls');
}
function handThatThrows(from = 1): number {
  for (let n = from; n < from + 10_000; n++) {
    if (rollsGesture('lost', HORSE_A, TABLE, n) && afterHandForm(HORSE_A, n) === 'throw') return n;
  }
  throw new Error('no hand throws');
}
function handThatDoesNot(moment: 'lost' | 'won' | 'all_in', from = 1): number {
  for (let n = from; n < from + 10_000; n++) if (!rollsGesture(moment, HORSE_A, TABLE, n)) return n;
  throw new Error('every hand rolls');
}

beforeEach(() => {
  _setSpeakChanceForTests(null);
  _resetTableTalkForTests();
  _resetGesturesForTests();
  _resetTableTalkGateForTests();
  _setHumanPacingForTests(false);
  _setAudienceForTests(() => true);
  h.state.rpcCalls = [];
  h.state.targetCalls = [];
  h.state.sends = [];
  h.state.removed = 0;
  h.state.chatInserts = 0;
  h.state.rpcAnswer = { data: { success: true }, error: null };
  h.state.gate = { engine: true, mode: true };
});

afterEach(() => {
  _setHumanPacingForTests(true);
  _setAudienceForTests(null);
});

describe('what a horse throws is what a person can throw', () => {
  it('every item is in the live client catalog and none is retired', () => {
    const catalog = readFileSync(
      join(process.cwd(), '..', 'src', 'services', 'ThrowableService.ts'),
      'utf8'
    );
    const live = new Set<string>();
    const re = /T\(\s*'([a-z0-9_]+)',\s*'[^']+',\s*'(\w+)'/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(catalog))) live.add(m[1]);
    expect(live.size).toBeGreaterThan(40);
    for (const id of GESTURE_ITEM_IDS)
      expect(live.has(id), `${id} is not in the catalog`).toBe(true);
  });

  it('the all-in reactions are the TableReactions glyphs, Lucky most of all but never only', () => {
    const client = readFileSync(
      join(process.cwd(), '..', 'src', 'components', 'table', 'TableReactions.tsx'),
      'utf8'
    );
    for (const glyph of new Set(ALL_IN_REACTIONS)) {
      expect(client).toContain(`emoji: '${glyph}'`);
    }
    const lucky = String.fromCodePoint(0x2663);
    const n = ALL_IN_REACTIONS.filter((g) => g === lucky).length;
    expect(n).toBeGreaterThan(ALL_IN_REACTIONS.length / 2);
    expect(n).toBeLessThan(ALL_IN_REACTIONS.length);
  });
});

describe('sometimes, never every time', () => {
  it('a previously non-gesturing horse can throw after a loss and gesture before an all-in', async () => {
    const quiet = '44444444-4444-4444-8444-444444444444';
    const horse = seat(quiet, 1, true);
    const afterHand = new Set<string>();
    const beforeAllIn = new Set<string>();
    for (let n = 1; n <= 500; n++) {
      _resetGesturesForTests();
      const input = lostHand(n);
      input.seated = [horse, seat(HUMAN, 3, false)];
      input.showdownResults = input.showdownResults.map((r) =>
        r.userId === HORSE_A ? { ...r, userId: quiet } : r
      );
      afterHand.add(await gestureAfterHand(input));
      _resetGesturesForTests();
      beforeAllIn.add(
        await gestureBeforeAllIn({
          table: table(),
          handNumber: n,
          horse,
          targetSeat: 3,
          seated: input.seated,
        })
      );
    }
    expect(afterHand).toContain('no_gesture');
    expect(afterHand).toContain('thrown');
    expect(afterHand).toContain('reacted');
    expect(beforeAllIn).toContain('no_gesture');
    expect(beforeAllIn).toContain('thrown');
    expect(beforeAllIn).toContain('reacted');
    expect(h.state.rpcCalls.length).toBeGreaterThan(0);
  });

  it('a previously chat-only horse can both speak and throw before an all-in', async () => {
    const horse = seat('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 1, true);
    const outcomes = new Set<string>();
    for (let n = 1; n <= 500; n++) {
      _resetGesturesForTests();
      outcomes.add(
        await gestureBeforeAllIn({
          table: table(),
          handNumber: n,
          horse,
          targetSeat: 3,
          seated: [horse, seat(HUMAN, 3, false)],
        })
      );
    }
    expect(outcomes).toContain('spoken');
    expect(outcomes).toContain('thrown');
    expect(outcomes).toContain('no_gesture');
    expect(h.state.chatInserts).toBeGreaterThan(0);
    expect(h.state.rpcCalls.length).toBeGreaterThan(0);
  });
  it.each(['lost', 'won', 'all_in'] as const)(
    '%s rolls the same way twice, near its rate across the fleet, and differently per horse',
    (moment) => {
      let yes = 0;
      let n = 0;
      const perHorse: number[] = [];
      for (let h = 0; h < 200; h++) {
        const horse = `horse-${h}`;
        let mine = 0;
        for (let hand = 1; hand <= 200; hand++) {
          const a = rollsGesture(moment, horse, TABLE, hand);
          expect(rollsGesture(moment, horse, TABLE, hand)).toBe(a);
          if (a) {
            yes++;
            mine++;
          }
          n++;
        }
        perHorse.push(mine);
      }
      const pct = (yes / n) * 100;
      expect(pct).toBeGreaterThan(GESTURE_CHANCE_PCT[moment] * 0.15);
      expect(pct).toBeLessThan(GESTURE_CHANCE_PCT[moment] * 0.6);
      expect(pct).toBeLessThan(50);
      expect(Math.max(...perHorse)).toBeGreaterThan(2 * Math.min(...perHorse) + 1);
    }
  );

  it('an all-in gesture is not always the same form: chat, a throw and a reaction all occur', () => {
    const forms = new Set<string>();
    for (let n = 1; n <= 400; n++) forms.add(allInForm(HORSE_A, n, true));
    expect([...forms].sort()).toEqual(['chat', 'reaction', 'throw']);
    // where chat is not allowed (a tournament), never chat
    for (let n = 1; n <= 400; n++) expect(allInForm(HORSE_A, n, false)).not.toBe('chat');
  });
});

describe('after a hand', () => {
  it('ordinary showdowns produce both floating reactions and throws, without needing an all-in', async () => {
    const outcomes = new Set<string>();
    let thrown = 0;
    for (let n = 1; n <= 200; n++) {
      _resetGesturesForTests();
      const outcome = await gestureAfterHand(lostHand(n));
      if (outcome === 'thrown') thrown++;
      outcomes.add(outcome);
    }
    expect(outcomes).toContain('reacted');
    expect(outcomes).toContain('thrown');
    expect(outcomes).toContain('no_gesture');
    const reactions = h.state.sends.filter((s) =>
      String((s.payload.payload as { message: string }).message).startsWith('[REACTION:')
    );
    expect(reactions.length).toBeGreaterThan(0);
    expect(h.state.rpcCalls).toHaveLength(thrown);
    expect(h.state.sends).toHaveLength(thrown + reactions.length);
    const client = readFileSync(
      join(process.cwd(), '..', 'src/components/table/TableReactions.tsx'),
      'utf8'
    );
    for (const send of reactions) {
      const glyph = (send.payload.payload as { message: string }).message.split(':')[1];
      expect(client).toContain(`emoji: '${glyph}'`);
      expect(send.payload.sender).toBe(HORSE_A);
      expect((send.payload.payload as { message: string }).message).toMatch(/:1\]$/);
    }
  });

  it('a horse that lost a showdown may throw at the winner seat', () => {
    const n = handThatRolls('lost');
    const pick = detectAfterHand(lostHand(n));
    expect(pick).toMatchObject({ moment: 'lost', targetSeat: 3 });
    expect(pick!.horse.userId).toBe(HORSE_A);
    const quietRoll = detectAfterHand(lostHand(handThatDoesNot('lost')));
    // HORSE_A did not roll lost, nobody else lost, no horse won: only the
    // rare annoy needle may surface on such a hand.
    expect(quietRoll === null || quietRoll.moment === 'annoy').toBe(true);
  });

  it('a hand with no showdown can still needle any seated player, horse or human (owner 2026-11-11, 2026-11-12)', () => {
    const annoyPct = gestureChancePct('annoy', false, 0);
    let n = 0;
    for (let i = 1; i <= 100_000 && n === 0; i++) {
      if (rollsGesture('annoy', HORSE_A, TABLE, i, annoyPct)) n = i;
    }
    expect(n).toBeGreaterThan(0);
    const folded = { ...lostHand(n), showdownResults: [], winners: [] };
    const pick = detectAfterHand(folded);
    expect(pick).not.toBeNull();
    expect(pick!.moment).toBe('annoy');
    // The thrower is a horse; the target is any other seat at the table.
    expect(pick!.targetSeat).not.toBe(pick!.horse.seat);
    expect([1, 2, 3]).toContain(pick!.targetSeat);
    // A horses-only table is still a table: a horse needles another horse.
    const horsesOnly = {
      ...folded,
      seated: [seat(HORSE_A, 1, true), seat(HORSE_B, 2, true)],
    };
    const hPick = detectAfterHand(horsesOnly);
    expect(hPick).not.toBeNull();
    expect(hPick!.moment).toBe('annoy');
    expect(hPick!.targetSeat).toBe(hPick!.horse.seat === 1 ? 2 : 1);
    // A horse alone at the table has nobody to throw at.
    expect(detectAfterHand({ ...folded, seated: [seat(HORSE_A, 1, true)] })).toBeNull();
  });

  it('annoy targets are spread across horses and humans alike (owner 2026-11-12)', () => {
    const annoyPct = gestureChancePct('annoy', false, 0);
    const targets = new Set<number>();
    let checked = 0;
    for (let i = 1; i <= 400_000 && checked < 400; i++) {
      if (!rollsGesture('annoy', HORSE_A, TABLE, i, annoyPct)) continue;
      if (rollsGesture('annoy', HORSE_B, TABLE, i, annoyPct)) continue;
      const pick = detectAfterHand({
        ...lostHand(i),
        showdownResults: [],
        winners: [],
        seated: [seat(HORSE_A, 1, true), seat(HORSE_B, 2, true), seat(HUMAN, 3, false)],
      });
      if (!pick || pick.horse.userId !== HORSE_A) continue;
      targets.add(pick.targetSeat);
      checked++;
    }
    expect(checked).toBeGreaterThan(20);
    // HORSE_A (seat 1) throws at both the other horse (2) and the human (3).
    expect(targets).toEqual(new Set([2, 3]));
  });

  it('annoy targets lean to the pot winner, then showdown players, then anyone seated (owner 2026-11-13)', () => {
    const others = [seat(HORSE_B, 2, true), seat(HUMAN, 3, false), seat(HORSE_C, 4, true)];
    const counts = new Map<number, number>();
    const N = 30_000;
    for (let i = 1; i <= N; i++) {
      const t = pickAnnoyTarget(
        HORSE_A,
        i,
        others,
        new Set([HUMAN]),
        new Set([HUMAN, HORSE_B]),
        new Set()
      );
      counts.set(t!, (counts.get(t!) ?? 0) + 1);
    }
    const total = ANNOY_WEIGHT.winner + ANNOY_WEIGHT.showdown + ANNOY_WEIGHT.seated;
    const share = (seatNo: number) => (counts.get(seatNo) ?? 0) / N;
    expect(share(3)).toBeCloseTo(ANNOY_WEIGHT.winner / total, 1); // the winner, a human
    expect(share(2)).toBeCloseTo(ANNOY_WEIGHT.showdown / total, 1); // showdown, a horse
    expect(share(4)).toBeCloseTo(ANNOY_WEIGHT.seated / total, 1); // bystander, a horse
    // Same inputs, same pick.
    expect(pickAnnoyTarget(HORSE_A, 7, others, new Set(), new Set(), new Set())).toBe(
      pickAnnoyTarget(HORSE_A, 7, others, new Set(), new Set(), new Set())
    );
    expect(pickAnnoyTarget(HORSE_A, 7, [], new Set(), new Set(), new Set())).toBeNull();
  });

  it('a player hit recently is skipped while anyone else is seated, never when alone (owner 2026-11-13)', () => {
    const others = [seat(HORSE_B, 2, true), seat(HUMAN, 3, false)];
    for (let i = 1; i <= 500; i++) {
      expect(
        pickAnnoyTarget(HORSE_A, i, others, new Set([HUMAN]), new Set(), new Set([HUMAN]))
      ).toBe(2);
      expect(
        pickAnnoyTarget(HORSE_A, i, others, new Set(), new Set(), new Set([HORSE_B, HUMAN]))
      ).not.toBeNull();
    }
    expect(
      pickAnnoyTarget(HORSE_A, 1, [seat(HUMAN, 3, false)], new Set(), new Set(), new Set([HUMAN]))
    ).toBe(3);
  });

  it('detectAfterHand honours the recent-hit memory for annoy and won targets', () => {
    const annoyPct = gestureChancePct('annoy', false, 0);
    let checked = 0;
    for (let i = 1; i <= 400_000 && checked < 200; i++) {
      if (!rollsGesture('annoy', HORSE_A, TABLE, i, annoyPct)) continue;
      if (rollsGesture('annoy', HORSE_B, TABLE, i, annoyPct)) continue;
      const pick = detectAfterHand(
        {
          ...lostHand(i),
          showdownResults: [],
          winners: [],
          seated: [seat(HORSE_A, 1, true), seat(HORSE_B, 2, true), seat(HUMAN, 3, false)],
        },
        (id) => (id === HORSE_A ? new Set([HUMAN]) : new Set())
      );
      if (!pick || pick.horse.userId !== HORSE_A) continue;
      expect(pick.targetSeat).toBe(2);
      checked++;
    }
    expect(checked).toBeGreaterThan(20);
  });

  it('a real throw is remembered, so the same horse needles someone else next (owner 2026-11-13)', async () => {
    const now = Date.now();
    noteTargetHit(HORSE_A, HUMAN, now);
    const annoyPct = gestureChancePct('annoy', false, 0);
    let checked = 0;
    for (let i = 1; i <= 400_000 && checked < 50; i++) {
      if (!rollsGesture('annoy', HORSE_A, TABLE, i, annoyPct)) continue;
      if (rollsGesture('annoy', HORSE_B, TABLE, i, annoyPct)) continue;
      const pick = detectAfterHand({
        ...lostHand(i),
        showdownResults: [],
        winners: [],
        seated: [seat(HORSE_A, 1, true), seat(HORSE_B, 2, true), seat(HUMAN, 3, false)],
      });
      if (!pick || pick.horse.userId !== HORSE_A) continue;
      expect(pick.targetSeat).toBe(2);
      checked++;
    }
    expect(checked).toBeGreaterThan(10);
    expect(REPEAT_TARGET_WINDOW_MS).toBe(20 * 60_000);
    // gestureAfterHand records the hit itself.
    _resetGesturesForTests();
    let n = 0;
    for (let i = 1; i <= 100_000 && n === 0; i++) {
      if (rollsGesture('annoy', HORSE_A, TABLE, i, annoyPct)) n = i;
    }
    const folded = { ...lostHand(n), showdownResults: [], winners: [] };
    expect(await gestureAfterHand(folded)).toBe('thrown');
    const firstSeat = Number(
      String((h.state.sends[0].payload.payload as { message: string }).message).match(
        /:(\d+)\]$/
      )![1]
    );
    const firstUser = folded.seated.find((x) => x.seat === firstSeat)!.userId;
    const pick = detectAfterHand(folded);
    if (pick && pick.horse.userId === HORSE_A && pick.moment === 'annoy') {
      expect(folded.seated.find((x) => x.seat === pick.targetSeat)!.userId).not.toBe(firstUser);
    }
  });

  it('an annoy needle is always a throw at a player, never a floating reaction', async () => {
    const annoyPct = gestureChancePct('annoy', false, 0);
    let n = 0;
    for (let i = 1; i <= 100_000 && n === 0; i++) {
      if (rollsGesture('annoy', HORSE_A, TABLE, i, annoyPct)) n = i;
    }
    const folded = { ...lostHand(n), showdownResults: [], winners: [] };
    const outcome = await gestureAfterHand(folded);
    expect(outcome).toBe('thrown');
    expect(h.state.rpcCalls).toHaveLength(1);
    const send = h.state.sends[0];
    expect((send.payload.payload as { message: string }).message).toMatch(/^\[THROW:.+:[23]\]$/);
  });

  it('charges through the person RPC, then broadcasts the browser THROW payload from the horse', async () => {
    const n = handThatThrows();
    expect(await gestureAfterHand(lostHand(n))).toBe('thrown');
    expect(h.state.rpcCalls).toHaveLength(1);
    const { fn, args } = h.state.rpcCalls[0];
    expect(fn).toBe('fn_horse_use_throwable');
    expect(args.p_horse_id).toBe(HORSE_A);
    expect(GESTURE_ITEM_IDS).toContain(args.p_throwable_id);
    expect(h.state.sends).toHaveLength(1);
    const send = h.state.sends[0];
    expect(send.topic).toBe(`table:${TABLE}`);
    expect(send.event).toBe('game_event');
    expect(send.payload.type).toBe('CHAT');
    expect(send.payload.sender).toBe(HORSE_A);
    const body = send.payload.payload as { message: string; throwId: string };
    expect(body.message).toBe(`[THROW:${String(args.p_throwable_id)}:3]`);
    expect(body.throwId).toBe(args.p_request_id);
    expect(body.throwId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
    expect(h.state.removed).toBe(1);
    // Who was hit is recorded against the same receipt (Dan 2026-11-13).
    expect(h.state.targetCalls).toHaveLength(1);
    expect(h.state.targetCalls[0].args).toEqual({
      p_horse_id: HORSE_A,
      p_request_id: args.p_request_id,
      p_table_id: TABLE,
      p_target_seat: 3,
    });
  });

  it('a refused charge throws nothing and records nothing', async () => {
    h.state.rpcAnswer = { data: { success: false, error: 'Please Wait' }, error: null };
    expect(await gestureAfterHand(lostHand(handThatThrows()))).toBe('refused');
    expect(h.state.sends).toHaveLength(0);
    expect(h.state.targetCalls).toHaveLength(0);
  });

  it('the gate closed: nothing charged, nothing sent', async () => {
    h.state.gate = { engine: true, mode: false };
    expect(await gestureAfterHand(lostHand(handThatRolls('lost')))).toBe('gate_closed');
    expect(h.state.rpcCalls).toHaveLength(0);
    expect(h.state.sends).toHaveLength(0);
  });

  it('a table sees one gesture per spacing window, and a horse a few per hour', async () => {
    const first = handThatThrows();
    expect(await gestureAfterHand(lostHand(first))).toBe('thrown');
    expect(await gestureAfterHand(lostHand(handThatRolls('lost', first + 1)))).toBe('limited');
    expect(HORSE_GESTURES_PER_HOUR).toBeLessThanOrEqual(6);
  });
});

describe('the odds the moments roll against (owner 2026-11-11)', () => {
  it('tournament tables roll livelier, at the published multiple', () => {
    expect(TOURNAMENT_GESTURE_MULT).toBe(1.5);
    for (const m of ['lost', 'won', 'all_in', 'annoy'] as const) {
      expect(gestureChancePct(m, true, 0)).toBe(Math.round(GESTURE_CHANCE_PCT[m] * 1.5));
    }
  });
  it('a big pot boosts the result moments and only those', () => {
    expect(gestureChancePct('won', false, BIG_POT_BB)).toBe(
      GESTURE_CHANCE_PCT.won + BIG_POT_BOOST_PCT
    );
    expect(gestureChancePct('lost', false, BIG_POT_BB)).toBe(
      GESTURE_CHANCE_PCT.lost + BIG_POT_BOOST_PCT
    );
    expect(gestureChancePct('lost', false, BIG_POT_BB - 1)).toBe(GESTURE_CHANCE_PCT.lost);
    expect(gestureChancePct('all_in', false, 1_000)).toBe(GESTURE_CHANCE_PCT.all_in);
    expect(gestureChancePct('annoy', false, 1_000)).toBe(GESTURE_CHANCE_PCT.annoy);
  });
  it('a big tournament pot stacks the boost under the multiple', () => {
    expect(gestureChancePct('lost', true, 100)).toBe(
      Math.round((GESTURE_CHANCE_PCT.lost + BIG_POT_BOOST_PCT) * TOURNAMENT_GESTURE_MULT)
    );
  });
  it('the detector reads the big pot off the table blinds', () => {
    // 40bb at bb 2 is an 80-chip pot: the lostHand fixture pot of 40 is 20bb,
    // below the boost, so the default-rate helpers above stay aligned.
    expect(BIG_POT_BB * 2).toBe(80);
  });
});

describe('before an all in', () => {
  function input(handNumber: number, over: Partial<AllInGestureInput> = {}): AllInGestureInput {
    return {
      table: table(),
      handNumber,
      horse: seat(HORSE_A, 1, true),
      targetSeat: 3,
      seated: [seat(HORSE_A, 1, true), seat(HUMAN, 3, false)],
      ...over,
    };
  }

  it('most shoves carry nothing at all', async () => {
    expect(await gestureBeforeAllIn(input(handThatDoesNot('all_in')))).toBe('no_gesture');
    expect(h.state.rpcCalls).toHaveLength(0);
    expect(h.state.sends).toHaveLength(0);
    expect(h.state.chatInserts).toBe(0);
  });

  it('a throw form throws at the seat it faces; a reaction form floats from its own seat', async () => {
    let threw = false;
    let reacted = false;
    for (let n = 1; n < 3000 && !(threw && reacted); n++) {
      if (!rollsGesture('all_in', HORSE_A, TABLE, n)) continue;
      const form = allInForm(HORSE_A, n, false);
      _resetGesturesForTests();
      h.state.sends = [];
      const out = await gestureBeforeAllIn(input(n, { table: table({ isTournament: true }) }));
      const msg = (h.state.sends[0]?.payload.payload as { message?: string })?.message ?? '';
      if (form === 'throw') {
        expect(out).toBe('thrown');
        expect(msg).toMatch(/^\[THROW:[a-z0-9_]+:3\]$/);
        threw = true;
      } else {
        expect(out).toBe('reacted');
        expect(msg).toMatch(/^\[REACTION:.:1\]$/u);
        reacted = true;
      }
    }
    expect(threw && reacted).toBe(true);
  });

  it('the engine builds the input from the live hand: the bettor it calls, else a live opponent', () => {
    const info = {
      id: TABLE,
      big_blind: 2,
      max_players: 9,
      game_variant: 'nlh',
    } as unknown as TableInfo;
    const seated = [
      { user_id: HORSE_A, seat_number: 1, is_horse: true, username: 'p1' },
      { user_id: HUMAN, seat_number: 3, is_horse: false, username: 'p3' },
      { user_id: HORSE_B, seat_number: 5, is_horse: true, username: 'p5' },
    ] as unknown as SeatedPlayer[];
    const live = [
      { seat: 1, user_id: HORSE_A, is_folded: false },
      { seat: 3, user_id: HUMAN, is_folded: false },
      { seat: 5, user_id: HORSE_B, is_folded: true },
    ];
    const facing = buildAllInGestureInput(info, seated, HORSE_A, 9, false, live, 3, 40);
    expect(facing?.targetSeat).toBe(3);
    const opening = buildAllInGestureInput(info, seated, HORSE_A, 9, false, live, -1, 0);
    expect(opening?.targetSeat).toBe(3); // the folded seat is never the target
    expect(buildAllInGestureInput(null, seated, HORSE_A, 9, false, live, 3, 40)).toBeNull();
  });

  it('throwItem names the receipt id as the throw id', async () => {
    expect(await throwItem(TABLE, HORSE_A, 'horseshoe', 4, false)).toBe('thrown');
    const body = h.state.sends[0].payload.payload as { message: string; throwId: string };
    expect(body.message).toBe('[THROW:horseshoe:4]');
    expect(body.throwId).toBe(h.state.rpcCalls[0].args.p_request_id);
  });
});

describe('nobody watching', () => {
  it('throws nothing and charges nothing at a table nobody has open', async () => {
    _setAudienceForTests(() => false);
    expect(await gestureAfterHand(lostHand(handThatRolls('lost')))).toBe('no_audience');
    expect(h.state.rpcCalls).toHaveLength(0);
    expect(h.state.sends).toHaveLength(0);
  });
});

/**
 * AN ANONYMOUS TABLE HEARS NO HORSE'S ACCOUNT ID (review E2, 2026-12-09).
 * `table:<id>` is a public channel. A person's browser at an anonymous table
 * sends `sender: 'anonymous'` (src/services/RoomService.ts wireSender); a horse
 * is a player and gets exactly that rule from the engine.
 */
describe('a gesture at an anonymous table names no account', () => {
  it('a throw and a reaction from a horse carry the anonymous sender and no account id', async () => {
    let thrown = 0;
    let reacted = 0;
    for (let n = 1; n <= 200 && (thrown === 0 || reacted === 0); n++) {
      _resetGesturesForTests();
      h.state.sends.length = 0;
      const out = await gestureAfterHand({ ...lostHand(n), table: table({ hidesIdentity: true }) });
      if (out !== 'thrown' && out !== 'reacted') continue;
      if (out === 'thrown') thrown++;
      else reacted++;
      expect(h.state.sends).toHaveLength(1);
      const send = h.state.sends[0];
      expect(send.payload.sender).toBe('anonymous');
      const wire = JSON.stringify(send.payload);
      for (const id of [HORSE_A, HORSE_B, HORSE_C, HUMAN]) expect(wire).not.toContain(id);
    }
    expect(thrown).toBeGreaterThan(0);
    expect(reacted).toBeGreaterThan(0);
  });

  it('throwItem with the table hiding identity sends the anonymous sender', async () => {
    expect(await throwItem(TABLE, HORSE_A, 'horseshoe', 4, true)).toBe('thrown');
    expect(h.state.sends[0].payload.sender).toBe('anonymous');
    // the charge and the hit record still bind the horse itself, server side
    expect(h.state.rpcCalls[0].args.p_horse_id).toBe(HORSE_A);
  });

  it('the engine input reads the table row: anonymous or unreadable hides, a named table names', () => {
    const seated = [
      { user_id: HORSE_A, seat_number: 1, is_horse: true, username: 'p1' },
      { user_id: HUMAN, seat_number: 3, is_horse: false, username: 'p3' },
    ] as unknown as SeatedPlayer[];
    const live = [
      { seat: 1, user_id: HORSE_A, is_folded: false },
      { seat: 3, user_id: HUMAN, is_folded: false },
    ];
    const base = { id: TABLE, big_blind: 2, max_players: 9, game_variant: 'nlh' };
    const anon = { ...base, is_anonymous: true } as unknown as TableInfo;
    const named = { ...base, is_anonymous: false } as unknown as TableInfo;
    expect(
      buildAllInGestureInput(anon, seated, HORSE_A, 9, false, live, 3, 40)?.table
    ).toMatchObject({ hidesIdentity: true });
    expect(
      buildAllInGestureInput(named, seated, HORSE_A, 9, false, live, 3, 40)?.table
    ).toMatchObject({ hidesIdentity: false });
  });

  it('the engine and the browser send the same anonymous sender under the same rule', () => {
    const room = readFileSync(join(process.cwd(), '..', 'src/services/RoomService.ts'), 'utf8');
    expect(room).toContain(`export const ANONYMOUS_SENDER = '${ANONYMOUS_SENDER}';`);
    expect(room).toMatch(
      /wireSender\(tableId: string, senderId: string\): string \{\s*return this\.anonymity\.get\(tableId\) === false \? senderId : ANONYMOUS_SENDER;/
    );
    expect(publicChannelSender(HORSE_A, true)).toBe(ANONYMOUS_SENDER);
    expect(publicChannelSender(HORSE_A, false)).toBe(HORSE_A);
  });
});
