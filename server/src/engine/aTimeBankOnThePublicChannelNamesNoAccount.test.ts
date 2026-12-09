/**
 * Review E2 (2026-12-09): `time_bank_activated` is sent straight onto the PUBLIC
 * `table:<id>` channel, outside the hub and its alias book. At an anonymous
 * table it carried the acting player's account id, so anyone subscribed to the
 * topic learned which account held which seat. It now carries the seat's
 * per-table alias (the same one every other viewer already sees for that seat
 * in the hub's frames), the seat number, and `anonymous: true`, never the
 * account id. An ordinary table's payload is unchanged.
 *
 * Exercises the real engine callers (manual and automatic activation) through
 * the real supabase-js transport and a real TableStateHub.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';

const state = vi.hoisted(() => ({ client: undefined as any }));
vi.mock('../services/supabase.js', () => ({
  get supabase() {
    return state.client;
  },
}));
vi.mock('../services/supabase/client.js', () => ({
  get supabase() {
    return state.client;
  },
  get maintenanceSupabase() {
    return state.client;
  },
  get seedingSupabase() {
    return state.client;
  },
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn(), describeError: String }));

import { ServerTableEngine } from './ServerTableEngine.js';
import { TableStateHub } from '../transport/TableStateHub.js';
import {
  ANONYMOUS_SENDER,
  tableMayHideIdentity,
  timeBankActivationForPublicChannel,
} from './presentation/publicChannelIdentity.js';

// The clock is pinned: the turn clock reads Date.now (server test determinism law).
const NOW = Date.UTC(2026, 11, 9, 4, 0, 0);
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
});
afterEach(async () => {
  await state.client?.removeAllChannels();
  vi.restoreAllMocks();
});

const TABLE = '11111111-1111-4111-8111-111111111111';
const PLAYER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function transport() {
  const requests: any[] = [];
  state.client = createClient('https://example.test', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (_url: any, options: any) => {
        requests.push(JSON.parse(String(options?.body)));
        return new Response(null, { status: 202 });
      },
    },
    realtime: {
      fetch: async (_url: any, options: any) => {
        requests.push(JSON.parse(String(options?.body)));
        return new Response(null, { status: 202 });
      },
    } as any,
  });
  return requests;
}

async function activate(auto: boolean, tableInfo: Record<string, unknown>, hub: TableStateHub) {
  const requests = transport();
  const engine = new ServerTableEngine(TABLE) as any;
  try {
    engine.running = true;
    engine.isCurrentEngine = () => true;
    engine.tableInfo = tableInfo;
    engine.hub = hub;
    engine.seatedPlayers = [
      { user_id: PLAYER, seat_number: 3 },
      { user_id: OTHER, seat_number: 5 },
    ];
    engine.handController = {
      getState: () => ({
        currentPlayerSeat: 3,
        currentBet: 0,
        players: [
          { user_id: PLAYER, seat: 3, bet: 0 },
          { user_id: OTHER, seat: 5, bet: 0 },
        ],
      }),
    };
    engine.timeBankEngine.configure(TABLE, { secondsPerUse: 20 });
    engine.timeBankEngine.initializePlayer(TABLE, PLAYER, {
      remainingSeconds: 60,
      usesRemaining: 3,
    });
    engine.playerTurnDuration = 15;
    engine.playerTurnStartTime = NOW - 15000;
    if (auto) {
      const timer = vi.spyOn(engine.preciseTimer, 'startTimer');
      engine.startTurnTimer(PLAYER, 3, 15);
      const primary = timer.mock.calls.find((call) => call[1] === PLAYER);
      expect(primary).toBeDefined();
      (primary![3] as () => void)();
    } else {
      expect(await engine.activateTimeBank(PLAYER)).toMatchObject({ success: true });
    }
    await vi.waitFor(() => expect(state.client.getChannels()).toHaveLength(0));
    const sends = requests
      .flatMap((r) => r.messages ?? [])
      .filter((m: any) => m.event === 'time_bank_activated');
    expect(sends).toHaveLength(1);
    expect(sends[0].topic).toBe(`table:${TABLE}`);
    expect(sends[0].private).toBe(false);
    return sends[0].payload;
  } finally {
    engine.preciseTimer.dispose();
  }
}

/** The id other viewers see for an account in this hub's frames. */
function aliasOnTheWire(hub: TableStateHub, id: string): string {
  return JSON.parse(hub.viewerText(TABLE, JSON.stringify({ user_id: id }), null)).user_id;
}

describe('a time bank on the public channel names no account at an anonymous table', () => {
  for (const auto of [false, true])
    it(`${auto ? 'automatic' : 'manual'} activation sends the seat alias, the seat and no account id`, async () => {
      const hub = new TableStateHub();
      const payload = await activate(auto, { id: TABLE, is_anonymous: true }, hub);
      expect(JSON.stringify(payload)).not.toContain(PLAYER);
      expect(JSON.stringify(payload)).not.toContain(OTHER);
      const alias = aliasOnTheWire(hub, PLAYER);
      expect(alias).not.toBe(PLAYER);
      expect(payload).toMatchObject({
        player_id: alias,
        seat: 3,
        anonymous: true,
        table_id: TABLE,
        additional_seconds: 20,
        auto_activated: auto,
      });
    });

  for (const auto of [false, true])
    it(`${auto ? 'automatic' : 'manual'} activation at an ordinary table is unchanged`, async () => {
      const hub = new TableStateHub();
      const payload = await activate(auto, { id: TABLE, is_anonymous: false }, hub);
      expect(payload.player_id).toBe(PLAYER);
      expect(payload).not.toHaveProperty('anonymous');
      expect(payload).not.toHaveProperty('seat');
    });

  it('names no account when the table row is not known, and drops an id with no alias', () => {
    expect(tableMayHideIdentity(null)).toBe(true);
    expect(tableMayHideIdentity({ is_anonymous: true })).toBe(true);
    expect(tableMayHideIdentity({ is_anonymous: false })).toBe(false);
    const out = timeBankActivationForPublicChannel(
      { player_id: PLAYER, table_id: TABLE, additional_seconds: 20 },
      { anonymous: true, alias: null, seat: 4 }
    );
    expect(out).toEqual({ table_id: TABLE, additional_seconds: 20, seat: 4, anonymous: true });
    const same = { player_id: PLAYER, table_id: TABLE };
    expect(
      timeBankActivationForPublicChannel(same, { anonymous: false, alias: 'x', seat: 4 })
    ).toBe(same);
    expect(ANONYMOUS_SENDER).toBe('anonymous');
  });
});
