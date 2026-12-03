/**
 * LAW (2026-12-02): A HAND FROM AN ANONYMOUS TABLE IS STORED ANONYMOUS.
 *
 * At a table created with `tables.is_anonymous` the felt shows every seat as
 * `Player <seat>`. Until this date the stored hand did not: both hand-row
 * writers put each player's REAL username into `hand_history.players[]`, so
 * the archive, every RPC returning the raw row and the World Hub clip renderer
 * could read who the anonymous seats were.
 *
 *   1. THE WRITERS. Every engine file that builds a hand row (the doors pinned
 *      by aHandNamesTheEngineBuildThatDealtIt) routes its stored roster through
 *      `anonymousHandRoster`, and both live serializers name an anonymous seat
 *      with the same `anonymousSeatName`, so the felt and the record cannot
 *      drift apart.
 *   2. LIGHTNING. A played Lightning hand at an anonymous pool stores
 *      `Player <seat>` for every participant, horse or human, each entry
 *      stamped `anonymous: true`, with every user id unchanged; at an ordinary
 *      pool the real names are stored and there is no stamp.
 *
 * Cash and tournament rows: handHistory.test.ts ("stores an anonymous table
 * hand ...", "a tournament hand at an anonymous table ...").
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: vi.fn(() => {
      throw Error('Unexpected database access in the anonymous-hand law fixture');
    }),
    rpc: vi.fn(),
  },
  maintenanceSupabase: {},
  DB_TIMEOUT_MS: 15_000,
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn(), describeError: String }));
vi.mock('../services/HorseDailyRollupContract.js', () => ({
  horseDailyRollupContract: vi.fn(async () => true),
}));
const { mulberry32 } = await import('../engine/HandFuzzer.js');
const kit = await import('../testing/lightningHostTestKit.js');
const { anonymousSeatName, anonymousHandRoster, storedHandIsAnonymous } =
  await import('../engine/presentation/anonymousSeat.js');

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');

async function playLightningHand(base: number, anonymous: boolean) {
  const formed = kit.formedHand(4, base);
  const t = kit.buildHost(formed, [100, 100, 100, 100], {
    horses: new Set([formed.players[0]!, formed.players[2]!]),
    rules: { is_anonymous: anonymous },
  });
  await t.host.start();
  await kit.playOut(t.host, mulberry32(base));
  await kit.flush(40);
  return t;
}

type StoredPlayer = { userId: string; username: string; seat: number; anonymous?: boolean };

describe('LAW: a hand from an anonymous table is stored anonymous', () => {
  it('1. every hand-row writer routes its roster through anonymousHandRoster', () => {
    const cash = read('services/supabase/handHistory.ts');
    expect(cash).toMatch(
      /players: anonymousHandRoster\(params\.players, params\.anonymous === true\)/
    );
    const lightning = read('lightning/LightningHandHost.ts');
    expect(lightning).toMatch(/players: anonymousHandRoster\(/);
    expect(lightning).toMatch(/rules\.is_anonymous === true\s*\)/);
    // The physical table's settlement passes the table's flag to the writer.
    expect(read('engine/ServerTableEngineSettlement.ts')).toMatch(
      /anonymous: tableInfo\.is_anonymous === true,/
    );
    // Both live serializers name an anonymous seat with the same helper.
    expect(read('engine/ServerTableEngine.ts')).toMatch(
      /username: anonymousSeatName\(p\.seat \?\? p\.seat_number\)/
    );
    expect(lightning).toMatch(/username: anonymousSeatName\(p\.seat\)/);
    // Nobody re-implements the format beside the helper.
    for (const rel of [
      'services/supabase/handHistory.ts',
      'lightning/LightningHandHost.ts',
      'engine/ServerTableEngine.ts',
    ]) {
      expect(read(rel), rel).not.toMatch(/`Player \$\{/);
    }
  });

  it('the helper names a seat exactly as the felt does and keeps every id', () => {
    expect(anonymousSeatName(4)).toBe('Player 4');
    expect(anonymousSeatName(0)).toBe('Player');
    expect(anonymousSeatName(undefined)).toBe('Player');
    const roster = [
      { userId: 'a', username: 'RealA', seat: 3, stack: 10 },
      { userId: 'b', username: 'RealB', seat: 5, stack: 20 },
    ];
    expect(anonymousHandRoster(roster, false)).toBe(roster);
    const scrubbed = anonymousHandRoster(roster, true);
    expect(scrubbed).toEqual([
      { userId: 'a', username: 'Player 3', seat: 3, stack: 10, anonymous: true },
      { userId: 'b', username: 'Player 5', seat: 5, stack: 20, anonymous: true },
    ]);
    expect(roster[0]!.username).toBe('RealA');
    expect(storedHandIsAnonymous({ players: scrubbed })).toBe(true);
    expect(storedHandIsAnonymous({ players: roster })).toBe(false);
    expect(storedHandIsAnonymous({ players: null })).toBe(false);
  });

  it('2. a Lightning hand at an anonymous pool stores seat names and the stamp, ids unchanged', async () => {
    const t = await playLightningHand(14_100, true);
    expect(t.calls.settle).toHaveLength(1);
    const row = t.calls.settle[0]!.handRow;
    const players = row.players as StoredPlayer[];
    expect(players.length).toBe(4);
    const participants = await t.backend.loadParticipants('fixture');
    for (const p of players) {
      expect(p.username).toBe(`Player ${p.seat}`);
      expect(p.anonymous).toBe(true);
      const part = participants.find((q) => q.playerId === p.userId);
      expect(part, `user id ${p.userId} must be a real participant id`).toBeDefined();
      expect(part!.seat).toBe(p.seat);
    }
    expect(storedHandIsAnonymous(row)).toBe(true);
    for (const real of participants.map((q) => q.username))
      expect(JSON.stringify(row)).not.toContain(`"username":"${real}"`);
  });

  it('2b. a Lightning hand at an ordinary pool stores the real names and no stamp', async () => {
    const t = await playLightningHand(14_200, false);
    expect(t.calls.settle).toHaveLength(1);
    const row = t.calls.settle[0]!.handRow;
    const participants = await t.backend.loadParticipants('fixture');
    const players = row.players as StoredPlayer[];
    for (const p of players) {
      expect(p.username).toBe(participants.find((q) => q.playerId === p.userId)!.username);
      expect('anonymous' in p).toBe(false);
    }
    expect(storedHandIsAnonymous(row)).toBe(false);
  });
});
