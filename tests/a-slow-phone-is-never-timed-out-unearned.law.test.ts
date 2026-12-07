/**
 * A SLOW PHONE IS NEVER TIMED OUT FOR TIME IT WAS NOT SHOWN (Dan, 2026-12-06)
 *
 * Coachtim68, Satellite Into Sunday Funday Mini Main Event, table d596b428,
 * on an Android 10 phone whose screen ran 3 to 7 seconds behind the table:
 * 25 timeouts in 54 decisions after the 11:55 break, his KK all-in on the
 * flop arrived 7.5 seconds after the server had already checked for him, he
 * was force-sat-out after two missed clocks (the table says three) and then
 * folded at machine speed for twelve hands while still at the table.
 *
 * This test plays that phone. It runs the REAL engine (ServerTableEngine,
 * HandController, TableStateHub) in process, and puts the REAL client clock
 * (src/utils/serverClock) and snapshot mapper (src/utils/mapEngineSnapshot)
 * on the far side of a link that delays every frame DOWN to the phone and
 * every action and heartbeat UP to the engine by five seconds each way. The
 * phone behaves like a person: it reads the ring the page would draw and taps
 * while the ring still shows time, including an all-in.
 *
 * It fails if:
 *   1. any action the phone sent while its ring showed time is not applied
 *      (refused as stale, or replaced by a server-made check/fold);
 *   2. a tap made at the very last instant the ring shows (a quarter of a
 *      second) is not applied: whatever the ring shows, the engine honours;
 *   3. the hero is ever sat out, or carries a timeout strike, at the end;
 *   4. the ring disagrees with the deadline the engine published by more than
 *      a second, once the phone's link has been measured.
 *
 * A player who genuinely never acts is still timed out (the last case), so
 * this cannot pass by turning the clock off.
 *
 * Timers are faked: a 90-second table plays in well under a second.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../server/src/services/supabase/client.js', () => ({
  supabase: {},
  maintenanceSupabase: {},
}));
vi.mock('../server/src/services/errorReporter.js', () => ({
  reportError: vi.fn(),
  reportWarning: vi.fn(),
}));
import jsonPatch from 'fast-json-patch';
import { ServerTableEngine } from '../server/src/engine/ServerTableEngine';
import { HandController } from '../server/src/engine/HandController';
import { TableStateHub } from '../server/src/transport/TableStateHub';
import { deadlineScheduler } from '../server/src/engine/DeadlineScheduler';
import * as serverClock from '../src/utils/serverClock';
import { ENGINE_CLOCKED_CALL_TIMEOUT_MS } from '../src/services/GameServerAPI';

const { __resetServerClock, recordServerTime, serverNow } = serverClock;

/** One table per run: the engine keeps a current-engine registry per table id. */
let runs = 0;
let TABLE = '';
const HERO = 'a5100000-0000-4000-8000-000000000011'; // the slow phone
const VILLAIN = 'a5100000-0000-4000-8000-000000000066'; // a fast, scripted seat
const HERO_SEAT = 2;
const VILLAIN_SEAT = 6;
const ACTION_SECONDS = 15;

/** Coachtim68's measured lag: the display fell 3-7 s behind. Five, each way. */
const DOWN_MS = 5_000;
const UP_MS = 5_000;
/** The phone taps when its ring shows this much left: a thinking player. */
const TAP_AT_RING_MS = 3_000;
/**
 * How far the ring may disagree with the deadline the engine published, once
 * the phone has been at the table long enough to have measured its link.
 */
const RING_TOLERANCE_MS = 1_000;
/** The last-instant player: taps when the ring reads a quarter of a second. */
const LAST_INSTANT_RING_MS = 250;

/**
 * What the phone taps. `passive` is check when nothing is owed and call when
 * something is, read from the phone's own (late) view of the table, exactly as
 * the page decides which button it is showing.
 */
type Tap = { action: 'passive' | 'all_in' };
interface Seen {
  ringAtArrival: number;
  trueRemainingAtArrival: number;
  context: string;
}
interface Sent {
  action: string;
  sentAt: number;
  ringWhenSent: number;
  result?: any;
  context: string;
}

const engines: any[] = [];

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  vi.setSystemTime(new Date('2026-12-06T19:10:00Z'));
  // The engine's shared deadline scheduler ticks on an interval it started
  // once; restart it under this test's fake clock.
  deadlineScheduler.stop();
  deadlineScheduler.start();
  __resetServerClock();
});

afterEach(() => {
  for (const engine of engines.splice(0)) {
    try {
      engine.timeBankEngine.disposeAll?.();
      engine.disconnectEngine.disposeAll?.();
      engine.preciseTimer.dispose();
      engine.clearLooseHandTimers?.();
      (engine.constructor as any).releaseCurrentEngine?.(engine.tableId, engine);
    } catch {
      /* a test engine with no timers left */
    }
  }
  deadlineScheduler.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * One heads-up tournament hand: hero is the big blind (first to act on every
 * street after preflop). `heroPlan` is what the phone taps, in order, each time
 * it sees its own turn. The villain is fast and local: it calls or checks.
 */
async function playTheSlowPhone(
  heroPlan: Array<Tap | 'never'>,
  tapAtRingMs: number = TAP_AT_RING_MS
) {
  TABLE = `a5100000-0000-4000-8000-${String(++runs).padStart(12, '0')}`;
  const engine = new ServerTableEngine(TABLE) as any;
  engines.push(engine);
  engine.running = true;
  engine.isCurrentEngine = () => true;
  engine.lifecycleCanMutate = () => true;
  engine.tableInfo = {
    action_time_seconds: ACTION_SECONDS,
    big_blind: 500,
    small_blind: 250,
    variant: 'nlh',
    game_variant: 'nlh',
    max_players: 9,
    max_consecutive_timeouts: 3,
    time_bank_enabled: true,
  };
  const hub = new TableStateHub();
  engine.hub = hub;
  engine.persistHoleCardsWithRetry = async () => undefined;
  engine.requestSnapshot = vi.fn();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});

  const seat = (seatNumber: number, userId: string, username: string, stack: number) => ({
    seat: seatNumber,
    user_id: userId,
    username,
    stack,
    bet: 0,
    totalInvested: 0,
    deadInvested: 0,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
  });
  const seats = [
    seat(HERO_SEAT, HERO, 'Coachtim68', 4298),
    seat(VILLAIN_SEAT, VILLAIN, 'Rebuy23', 31751),
  ];
  const hc = new HandController(
    {
      tableId: TABLE,
      handNumber: 62128648,
      gameVariant: 'nlh',
      smallBlind: 250,
      bigBlind: 500,
      rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true, playerCountCaps: [] },
    } as any,
    seats as any,
    VILLAIN_SEAT
  );
  engine.handController = hc;
  engine.handCount = 1;
  engine.seatedPlayers = seats.map((s) => ({ user_id: s.user_id, seat_number: s.seat }));
  // The hero holds no time bank, exactly like Coachtim68 (Dan's rule: a bank
  // is owned before the hand, never bought mid-hand).
  engine.timeBankEngine.configure(TABLE, { secondsPerUse: 20, autoActivate: true });
  engine.timeBankEngine.initializePlayer(TABLE, HERO, { remainingSeconds: 0, usesRemaining: 0 });
  engine.timeBankEngine.initializePlayer(TABLE, VILLAIN, { remainingSeconds: 0, usesRemaining: 0 });
  engine.disconnectEngine.configure(TABLE, {
    disconnectTimeoutSeconds: 30,
    maxConsecutiveTimeouts: 3,
    preferCheckOverFold: true,
    reconnectGraceSeconds: 5,
  });
  for (const s of seats) engine.disconnectEngine.registerPlayer(TABLE, s.user_id);
  hc.onEvent((event: any) => {
    // The hand's end is persisted by a lane this test does not run; what is
    // under test ends when the last decision is made.
    if (event?.type === 'HAND_COMPLETE') return;
    void Promise.resolve(engine.handleHandEvent(event, engine.seatedPlayers)).catch(() => {});
  });

  // ── THE LINK ──────────────────────────────────────────────────────────────
  // Up: everything the phone sends reaches the engine UP_MS later.
  const uplink = (fn: () => void) => setTimeout(fn, UP_MS);
  // The engine socket's own keep-alive, as EngineWebSocketServer runs it: a
  // PING with the server's clock every 25 s, answered by the phone, the PONG
  // arriving a full round trip later. Its arrival is the transport heartbeat
  // (onAlive) and, where the engine measures it, the seat's lag (onLatency).
  const ping = () => {
    const sentAt = Date.now();
    setTimeout(() => {
      uplink(() => {
        engine.heartbeat(HERO, { transportOnly: true });
        engine.recordSeatLatency?.(HERO, Date.now() - sentAt);
      });
    }, DOWN_MS);
  };
  const pinger = setInterval(ping, 25_000);
  // The table page's own heartbeat, every 5 s (TablePage), over the same link.
  // The page gives up on a beat after ENGINE_CLOCKED_CALL_TIMEOUT_MS; a beat
  // that comes back in time is the round trip the client clock may learn from.
  const beat = () => {
    const sentAt = Date.now();
    uplink(() => {
      engine.heartbeat(HERO);
      setTimeout(() => {
        // A beat that outlives the page's deadline is abandoned there; what
        // the page learns from it is that the round trip took at least that.
        const rtt = Math.min(Date.now() - sentAt, ENGINE_CLOCKED_CALL_TIMEOUT_MS);
        (serverClock as any).noteRoundTrip?.(rtt);
      }, DOWN_MS);
    });
  };
  const beater = setInterval(beat, 5_000);
  engine.disconnectEngine.heartbeat(TABLE, HERO);

  // ── THE PHONE ─────────────────────────────────────────────────────────────
  let state: Record<string, any> | null = null;
  const seen: Seen[] = [];
  const sent: Sent[] = [];
  // The turns the phone has already answered, by the engine clock that armed
  // them. After the hero's own action closes a street the engine goes on
  // naming the hero on the clock it already had, and arms the next street on
  // a newer one (src/lib/heroActedFence.ts): the page waits for that newer
  // clock, and so does this phone.
  const answered = new Set<number>();
  let tapTimer: ReturnType<typeof setTimeout> | null = null;
  let plan = 0;

  const onPhoneFrame = (frame: Record<string, any>) => {
    // The engine tells this player alone the lag it measured on the engine
    // socket; the page's socket client hands it to the clock
    // (src/services/EngineStateClient.ts, USER_EVENT seat_lag).
    if (frame.type === 'USER_EVENT' && frame.payload?.type === 'seat_lag') {
      (serverClock as any).noteEngineMeasuredOneWayLag?.(Number(frame.payload.one_way_lag_ms));
      return;
    }
    if (frame.type === 'SNAPSHOT') state = structuredClone(frame.state);
    else if (frame.type === 'DELTA' && state) {
      state = jsonPatch.applyPatch(structuredClone(state), frame.patch).newDocument;
    } else return;
    if (!state) return;
    // Exactly what the page does with every state (serverClock header).
    recordServerTime(state.server_time_ms);
    const context = String(state.action_context ?? '');
    const deadline = Number(state.turn_deadline_ms ?? 0);
    const clock = Number(state.turn_start_time_ms ?? 0);
    if (state.current_player !== HERO || !context || !deadline || !clock || answered.has(clock))
      return;
    answered.add(clock);
    const ring = deadline - serverNow();
    seen.push({
      ringAtArrival: ring,
      // The test can read the engine's true clock; the phone cannot.
      trueRemainingAtArrival: deadline - Date.now(),
      context,
    });
    const step = heroPlan[plan++];
    if (!step || step === 'never') return;
    const mine = (state.players ?? []).find((p: any) => p.user_id === HERO);
    const owed = Math.max(0, Number(state.current_bet ?? 0) - Number(mine?.bet ?? 0));
    const action = step.action === 'passive' ? (owed > 0 ? 'call' : 'check') : step.action;
    if (tapTimer) clearTimeout(tapTimer);
    tapTimer = setTimeout(
      () => {
        const ringWhenSent = deadline - serverNow();
        const record: Sent = { action, sentAt: Date.now(), ringWhenSent, context };
        sent.push(record);
        uplink(() => {
          record.result = engine.handlePlayerAction(HERO, action, undefined, context);
        });
      },
      Math.max(0, ring - tapAtRingMs)
    );
  };

  hub.subscribe(TABLE, {
    id: 'slow-android-10',
    readyState: 1,
    userId: HERO,
    send(data: string) {
      const frame = JSON.parse(data);
      setTimeout(() => onPhoneFrame(frame), DOWN_MS);
    },
  } as any);

  // ── THE VILLAIN: local and fast ────────────────────────────────────────────
  const villainTick = setInterval(() => {
    const s = hc.getState();
    const me = s.players.find((p: any) => p.seat === VILLAIN_SEAT);
    if (s.currentPlayerSeat !== VILLAIN_SEAT || !me) return;
    const toCall = Math.max(0, s.currentBet - (me.bet ?? 0));
    engine.handlePlayerAction(
      VILLAIN,
      toCall > 0 ? 'call' : 'check',
      undefined,
      engine.getActionContext()
    );
  }, 700);

  // The phone sits at the table for a minute before this hand is dealt, as
  // Coachtim68 had been all level: the keep-alive has measured it by then.
  ping();
  await vi.advanceTimersByTimeAsync(60_000);
  hc.start();
  // A whole level's worth of table time for one hand: generous on purpose.
  for (let i = 0; i < 180; i++) {
    await vi.advanceTimersByTimeAsync(500);
    if (hc.getState().stage === 'complete' || hc.getState().street === 'showdown') {
      await vi.advanceTimersByTimeAsync(12_000);
      break;
    }
  }
  clearInterval(pinger);
  clearInterval(beater);
  clearInterval(villainTick);

  const actions: any[] = (hc as any).state?.actionHistory ?? hc.getState().actionHistory ?? [];
  const heroForced = actions.filter(
    (a: any) =>
      (a.userId === HERO || a.user_id === HERO || a.seat === HERO_SEAT) &&
      a.origin === 'forced' &&
      ['fold', 'check'].includes(String(a.action))
  );
  const strikes = (engine.disconnectEngine as any).playerStates?.get(
    `${TABLE}:${HERO}`
  )?.consecutiveTimeouts;
  const satOut = engine.disconnectEngine.isSittingOut(TABLE, HERO);
  return { engine, hc, seen, sent, heroForced, strikes, satOut };
}

describe('a slow phone is never timed out for time it was not shown', () => {
  it('every tap made while the ring showed time is applied, including the all-in', async () => {
    const r = await playTheSlowPhone([
      { action: 'passive' }, // preflop: hero is the big blind
      { action: 'passive' }, // flop
      { action: 'all_in' }, // turn: Coachtim68's kings
    ]);

    expect(r.sent.length, 'the phone saw its turn and tapped').toBeGreaterThan(0);
    for (const s of r.sent) {
      expect(s.ringWhenSent, 'the tap was made while the ring showed time').toBeGreaterThan(0);
      expect(
        s.result,
        `${s.action} sent with ${Math.round(s.ringWhenSent)}ms on the ring was not applied: ${JSON.stringify(s.result)}`
      ).toMatchObject({ success: true });
    }
    expect(r.sent.map((s) => s.action)).toContain('all_in');
    expect(r.heroForced, 'the server made a check/fold for a player who tapped').toEqual([]);
    expect(r.satOut, 'the hero was sat out').toBe(false);
    expect(r.strikes ?? 0, 'the hero carries a timeout strike').toBe(0);
  });

  it('a tap at the last instant the ring shows is still applied, on every street', async () => {
    // The ring is the only clock a player has. Whatever it shows, the engine
    // must honour: here the phone waits until its ring reads a quarter of a
    // second and only then taps, on preflop, flop and turn.
    const r = await playTheSlowPhone(
      [{ action: 'passive' }, { action: 'passive' }, { action: 'passive' }],
      LAST_INSTANT_RING_MS
    );
    expect(r.sent.length, 'the phone saw its turn and tapped').toBe(3);
    for (const s of r.sent) {
      expect(s.ringWhenSent).toBeGreaterThan(0);
      expect(
        s.result,
        `${s.action} sent with ${Math.round(s.ringWhenSent)}ms on the ring was not applied: ${JSON.stringify(s.result)}`
      ).toMatchObject({ success: true });
    }
    expect(r.heroForced).toEqual([]);
    expect(r.satOut).toBe(false);
    expect(r.strikes ?? 0).toBe(0);
  });

  it('the ring shows the time the engine published, not the link delay on top', async () => {
    // Before 2026-12-06 the client clock learned its offset from the best
    // one-way frame, and on a link that is always five seconds slow every
    // frame is five seconds slow: the ring drew five seconds the player did
    // not have, for the whole session.
    const r = await playTheSlowPhone([
      { action: 'passive' },
      { action: 'passive' },
      { action: 'passive' },
    ]);
    expect(r.seen.length).toBeGreaterThan(0);
    for (const s of r.seen) {
      expect(
        Math.abs(s.ringAtArrival - s.trueRemainingAtArrival),
        `the ring read ${s.ringAtArrival}ms with ${s.trueRemainingAtArrival}ms really left (${s.context})`
      ).toBeLessThanOrEqual(RING_TOLERANCE_MS);
    }
  });

  it('a player who genuinely never acts is still timed out', async () => {
    const r = await playTheSlowPhone(['never', 'never', 'never']);
    expect(
      r.heroForced.length,
      'the clock still runs out for an absent player ' +
        JSON.stringify(
          r.hc
            .getState()
            .actionHistory?.map((a: any) => [
              a.seat,
              a.action,
              a.origin,
              a.stage,
              a.userId ?? a.user_id,
            ])
        ) +
        ' ' +
        r.hc.getState().stage
    ).toBeGreaterThan(0);
  });
});
