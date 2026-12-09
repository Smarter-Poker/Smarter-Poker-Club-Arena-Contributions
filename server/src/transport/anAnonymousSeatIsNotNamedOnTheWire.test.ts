/**
 * Review F4.3 (2026-12-08): at an anonymous table no viewer receives another
 * seat's account id, in the live state, a delta, an event, a replay, a private
 * frame or the HTTP resync; the seat's own player still receives their own id.
 *
 * The state is built by the real projection (projectLiveHandState /
 * projectResyncHandState) and sent through a real TableStateHub, so this reads
 * what a socket is handed. The roster holds a person and a horse; the engine's
 * projection carries no field that tells them apart and neither may the wire.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/supabase/handFacts.js', () => ({
  captureAllInEquity: vi.fn(),
  captureRitEvent: vi.fn(),
}));

import { TableStateHub, type HubSubscriber } from './TableStateHub.js';
import {
  projectLiveHandState,
  projectResyncHandState,
} from '../engine/presentation/projectHandState.js';
import { anonymousSeatName } from '../engine/presentation/anonymousSeat.js';
import type { GameState, SeatPlayer } from '../types.js';

// The clock is pinned: this file reads no wall time (server test determinism law).
const NOW = Date.UTC(2026, 11, 8, 18, 0, 0);
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const TABLE = '11111111-1111-4111-8111-111111111111';
const HERO = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; // a person
const HORSE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'; // a horse
const THIRD = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const RAILBIRD = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const HAND_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

function seat(n: number, id: string): SeatPlayer {
  return {
    seat: n,
    user_id: id,
    username: `real-name-${n}`,
    stack: 100,
    bet: 0,
    totalInvested: 0,
    cards: [],
    is_folded: false,
    is_all_in: false,
  } as unknown as SeatPlayer;
}

function handState(): GameState {
  return {
    stage: 'flop',
    deck: null,
    communityCards: [],
    communityCards2: [],
    communityCards3: [],
    pot: 30,
    currentBet: 10,
    lastRaise: 10,
    minRaise: 10,
    dealerSeat: 1,
    currentPlayerSeat: 2,
    players: [seat(1, HERO), seat(2, HORSE), seat(3, THIRD)],
    pots: [{ amount: 30, eligiblePlayers: [HERO, HORSE, THIRD] }],
    actionHistory: [{ seat: 2, userId: HORSE, action: 'bet', amount: 10, stage: 'flop' }],
    sawFlop: true,
    lastAggressorSeat: 2,
  } as unknown as GameState;
}

const seats = {
  seatIdentity: (p: SeatPlayer) => ({
    username: anonymousSeatName(p.seat),
    avatar_url: '',
    equipped_frame: '',
    equipped_aura: '',
  }),
  seatPresence: () => ({
    is_sitting_out: false,
    is_disconnected: false,
    time_bank_remaining: 30,
    time_bank_uses_remaining: 1,
  }),
  seatContinuity: () => ({}),
};
const reveal = {
  runoutRevealActive: false,
  isMuckedAtShowdown: () => false,
  showHandCards: null,
  handHasWinners: true,
};
const header = {
  table_id: TABLE,
  hand_number: 7,
  dealerSeatFallback: 1,
  hand_variant: 'nlh',
  boardExtras: {},
  bettingStructure: {},
  action_context: null,
  turn_start_time_ms: 0,
  turnDurationSeconds: 20,
  server_time_ms: 1,
  pineappleFields: {},
  max_seats: 6,
  is_anonymous: true,
};

function liveState(stage = 'flop'): Record<string, unknown> {
  return projectLiveHandState({ ...handState(), stage } as GameState, {
    ...header,
    seats,
    reveal,
    winnerIds: [HORSE],
    winners: [{ userId: HORSE, amount: 30 }],
    time_bank_active: false,
    disconnect_states: { [THIRD]: { state: 'grace' } },
    waitingForBB: new Set([THIRD]),
    postBBWhenClear: new Set(),
    postingBBToEnter: new Set(),
    showdownResults: [],
  });
}

function socket(userId?: string): HubSubscriber & { frames: string[] } {
  const frames: string[] = [];
  return {
    id: `sock-${userId ?? 'none'}`,
    readyState: 1,
    userId,
    frames,
    send: (data: string) => void frames.push(data),
  };
}

/** Everything a table told its viewers, each with the ids it may not hold. */
function playTable() {
  const hub = new TableStateHub();
  const hero = socket(HERO);
  const horseSeat = socket(HORSE);
  const railbird = socket(RAILBIRD);
  const stranger = socket(undefined);
  for (const s of [hero, horseSeat, railbird, stranger]) hub.subscribe(TABLE, s);

  hub.publish(TABLE, liveState('flop')); // SNAPSHOT
  hub.publish(TABLE, liveState('turn')); // DELTA
  hub.emitEvent(TABLE, { type: 'player_action', user_id: HORSE, hand_id: HAND_ID, seat: 2 });
  hub.emitEvent(TABLE, {
    type: 'pot_awarded',
    winners: [{ userId: THIRD, amount: 30 }],
    replay_until: NOW + 5_000,
  });
  hub.sendToUser(TABLE, HERO, { type: 'insurance_offer', opponent_user_ids: [HORSE, THIRD] });
  for (const s of [hero, horseSeat, railbird, stranger]) hub.resync(TABLE, s);
  return { hub, hero, horseSeat, railbird, stranger };
}

describe('an anonymous seat is not named on the wire (review F4.3)', () => {
  it('sends a viewer with no seat, and a caller with no account, nobody at all', () => {
    const { railbird, stranger } = playTable();
    for (const viewer of [railbird, stranger]) {
      const wire = viewer.frames.join('\n');
      expect(viewer.frames.length).toBeGreaterThan(3);
      for (const id of [HERO, HORSE, THIRD]) expect(wire).not.toContain(id);
      expect(wire).not.toContain('real-name');
    }
  });

  it('sends an opponent no other seat, and still their own id', () => {
    const { hero, horseSeat } = playTable();
    const heroWire = hero.frames.join('\n');
    expect(heroWire).toContain(HERO);
    expect(heroWire).not.toContain(HORSE);
    expect(heroWire).not.toContain(THIRD);
    const horseWire = horseSeat.frames.join('\n');
    expect(horseWire).toContain(HORSE);
    expect(horseWire).not.toContain(HERO);
    expect(horseWire).not.toContain(THIRD);
  });

  it('keeps the table playable: seats stay distinct and every reference agrees', () => {
    const { hero } = playTable();
    const snapshot = JSON.parse(hero.frames[0]).state;
    const ids: string[] = snapshot.players.map((p: { user_id: string }) => p.user_id);
    expect(ids[0]).toBe(HERO);
    expect(new Set(ids).size).toBe(3);
    // The same alias everywhere a seat is named, so the client's keys line up.
    expect(snapshot.current_player).toBe(ids[1]);
    expect(snapshot.winner_ids).toEqual([ids[1]]);
    expect(snapshot.action_history[0].userId).toBe(ids[1]);
    expect(snapshot.pots[0].eligible).toEqual(ids);
    expect(Object.keys(snapshot.disconnect_states)).toEqual([ids[2]]);
    expect(snapshot.waiting_for_bb_user_ids).toEqual([ids[2]]);
    // An alias has the shape of an id, and is not one a viewer could look up.
    for (const id of ids) expect(id).toMatch(/^[0-9a-f-]{36}$/);
    // Ids that are not accounts pass through untouched.
    expect(snapshot.table_id).toBe(TABLE);
    const action = hero.frames.map((f) => JSON.parse(f)).find((m) => m.payload?.hand_id);
    expect(action.payload.hand_id).toBe(HAND_ID);
    expect(action.payload.user_id).toBe(ids[1]);
  });

  it('gives a person and a horse the same field shapes', () => {
    const { railbird } = playTable();
    const players = JSON.parse(railbird.frames[0]).state.players;
    expect(Object.keys(players[0])).toEqual(Object.keys(players[1]));
    for (const p of players) expect(p.username).toMatch(/^Player \d$/);
  });

  it('uses a different alias at another table, so a seat cannot be followed', () => {
    const a = playTable();
    const b = playTable();
    const idAt = (t: ReturnType<typeof playTable>) =>
      JSON.parse(t.railbird.frames[0]).state.players[1].user_id;
    expect(idAt(a)).not.toBe(idAt(b));
  });

  it('names the resync exactly as the live stream does', () => {
    const { hub, railbird } = playTable();
    const state = projectResyncHandState(handState(), { ...header, seats, reveal }, RAILBIRD);
    const body = hub.viewerText(TABLE, JSON.stringify(state), RAILBIRD, state);
    for (const id of [HERO, HORSE, THIRD]) expect(body).not.toContain(id);
    const live = JSON.parse(railbird.frames[0]).state.players.map(
      (p: { user_id: string }) => p.user_id
    );
    expect(JSON.parse(body).players.map((p: { user_id: string }) => p.user_id)).toEqual(live);
    const own = hub.viewerText(TABLE, JSON.stringify(state), HERO, state);
    expect(JSON.parse(own).players[0].user_id).toBe(HERO);
  });

  it('sends no real name or picture in an event, a replay or a private frame', () => {
    const hub = new TableStateHub();
    const viewer = socket(RAILBIRD);
    const hero = socket(HERO);
    hub.subscribe(TABLE, viewer);
    hub.subscribe(TABLE, hero);
    hub.publish(TABLE, liveState());
    const equity = {
      type: 'all_in_equity',
      replay_until: NOW + 5_000,
      equities: [
        { userId: HERO, username: 'DanTheMan', seat: 1, equity: 60 },
        { userId: HORSE, username: 'LuckyHorse', seat: 2, equity: 40 },
      ],
    };
    hub.emitEvent(TABLE, equity);
    hub.emitEvent(TABLE, {
      type: 'jackpot_hit',
      winner_name: 'DanTheMan',
      avatar_url: 'https://cdn.example/dan.png',
      equipped_frame: 'frame-hellfire',
    });
    hub.sendToUser(TABLE, HERO, {
      type: 'insurance_preview',
      opponents: [{ playerId: HORSE, username: 'LuckyHorse', seat: 2 }],
    });
    const late = socket(THIRD);
    hub.subscribe(TABLE, late); // receives the retained event as a replay
    for (const s of [viewer, hero, late]) {
      const wire = s.frames.join('\n');
      for (const leak of ['DanTheMan', 'LuckyHorse', 'dan.png', 'hellfire']) {
        expect(wire).not.toContain(leak);
      }
    }
    const sent = viewer.frames.map((f) => JSON.parse(f)).find((m) => m.payload?.equities);
    expect(sent.payload.equities.map((e: { username: string }) => e.username)).toEqual([
      'Player 1',
      'Player 2',
    ]);
    expect(late.frames.some((f) => f.includes('"replayed":true'))).toBe(true);
    // The engine's own object is untouched: stats capture still reads real data.
    expect(equity.equities[0].username).toBe('DanTheMan');
  });

  it('leaves an ordinary table exactly as it was', () => {
    const hub = new TableStateHub();
    const viewer = socket(RAILBIRD);
    hub.subscribe(TABLE, viewer);
    hub.publish(TABLE, { ...liveState(), is_anonymous: false });
    hub.emitEvent(TABLE, { type: 'player_action', user_id: HORSE });
    const wire = viewer.frames.join('\n');
    expect(wire).toContain(HERO);
    expect(wire).toContain(HORSE);
    expect(hub.isAnonymous(TABLE)).toBe(false);
  });

  it('covers an event sent before any state, once the dealer has declared the table', () => {
    const hub = new TableStateHub();
    const viewer = socket(RAILBIRD);
    hub.subscribe(TABLE, viewer);
    hub.declareAnonymous(TABLE, true);
    hub.registerSeatUsers(TABLE, [HERO, HORSE]);
    hub.emitEvent(TABLE, { type: 'seat_note', by: HERO, text: `kicked ${HORSE}` });
    expect(viewer.frames.join('\n')).not.toContain(HERO);
    expect(viewer.frames.join('\n')).not.toContain(HORSE);
  });
});
