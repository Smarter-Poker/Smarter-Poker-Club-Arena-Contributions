/**
 * A club can turn the HUD off at a table (lanes ENGINE-GAMES and CLUB-SWITCH, 2026-12-03): the switch is its own row
 * in player_hud_table_switches, keyed by the table's cash game id (else the table id); only `true` turns it off, one
 * read in flight, a fresh answer for a minute, a stale one while it refreshes, the last good answer through a
 * failure, "could not tell" with none, and the production read is one function call by key.
 */
import { describe, expect, it } from 'vitest';
import {
  PLAYER_HUD_SWITCH_GRACE_MS,
  PLAYER_HUD_SWITCH_READ_RPC,
  PLAYER_HUD_SWITCH_RETRY_MS,
  PLAYER_HUD_SWITCH_TTL_MS,
  PlayerHudTableSwitches,
  playerHudOffIn,
  playerHudTableSwitchReads,
} from './PlayerHudTableSwitch.js';

function harness() {
  const clock = { now: 1_000_000 };
  const rows = new Map<string, boolean>();
  const reads: string[] = [];
  const fail = { on: false };
  const s = new PlayerHudTableSwitches({
    now: () => clock.now,
    readSwitch: async (key) => {
      reads.push(key);
      if (fail.on) throw new Error('down');
      return rows.has(key) ? rows.get(key)! : null;
    },
  });
  return { s, clock, rows, reads, fail };
}

describe('the club table switch', () => {
  it('only the literal true turns the HUD off', () => {
    expect(playerHudOffIn(true)).toBe(true);
    for (const v of [false, null, undefined, 'true', 1, { hudOff: true }, [true]])
      expect(playerHudOffIn(v)).toBe(false);
  });

  it('the row under the key decides; no row means on; no key is governed by no switch', async () => {
    const h = harness();
    expect(await h.s.hudOff({ hudSwitchKey: 'g1' })).toBe(false);
    h.rows.set('g2', true);
    expect(await h.s.hudOff({ hudSwitchKey: 'g2' })).toBe(true);
    h.rows.set('g3', false);
    expect(await h.s.hudOff({ hudSwitchKey: 'g3' })).toBe(false);
    expect(await h.s.hudOff({})).toBe(false);
    expect(await h.s.hudOff({ hudSwitchKey: null })).toBe(false);
    expect(h.reads).toEqual(['g1', 'g2', 'g3']);
  });

  it('a fresh answer is read once a minute; a change shows within the minute after', async () => {
    const h = harness();
    expect(await h.s.hudOff({ hudSwitchKey: 'g1' })).toBe(false);
    expect(await h.s.hudOff({ hudSwitchKey: 'g1' })).toBe(false);
    expect(h.reads).toEqual(['g1']);
    h.rows.set('g1', true);
    h.clock.now += PLAYER_HUD_SWITCH_TTL_MS;
    // stale: served while it refreshes, then the new answer
    expect(await h.s.hudOff({ hudSwitchKey: 'g1' })).toBe(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(await h.s.hudOff({ hudSwitchKey: 'g1' })).toBe(true);
    expect(h.reads).toEqual(['g1', 'g1']);
  });

  it('a failed read keeps the last good answer through the grace; with none it cannot tell, and waits to retry', async () => {
    const h = harness();
    h.rows.set('g1', true);
    expect(await h.s.hudOff({ hudSwitchKey: 'g1' })).toBe(true);
    h.fail.on = true;
    h.clock.now += PLAYER_HUD_SWITCH_TTL_MS;
    expect(await h.s.hudOff({ hudSwitchKey: 'g1' })).toBe(true);
    h.clock.now += PLAYER_HUD_SWITCH_GRACE_MS;
    // past the grace: nothing known, fail closed (the handler refuses)
    await h.s.hudOff({ hudSwitchKey: 'g1' });
    expect(await h.s.hudOff({ hudSwitchKey: 'g9' })).toBeNull();
    const n = h.reads.length;
    expect(await h.s.hudOff({ hudSwitchKey: 'g9' })).toBeNull();
    expect(h.reads.length).toBe(n);
    h.fail.on = false;
    h.clock.now += PLAYER_HUD_SWITCH_RETRY_MS;
    expect(await h.s.hudOff({ hudSwitchKey: 'g9' })).toBe(false);
  });

  it('the production read is one call of the read function by key, given up on a signal', async () => {
    const G = '11111111-2222-4333-8444-555555555555';
    const calls: string[] = [];
    const signals: AbortSignal[] = [];
    const answers: Record<string, { data: unknown; error: unknown }> = {
      [G]: { data: true, error: null },
    };
    const client = {
      rpc: (fn: string, args: { p_key: string }) => ({
        abortSignal: async (signal: AbortSignal) => {
          calls.push(`${fn}(${args.p_key})`);
          signals.push(signal);
          return answers[args.p_key] ?? { data: null, error: null };
        },
      }),
    };
    const r = playerHudTableSwitchReads(client as never, () => 0);
    const ac = new AbortController();
    expect(await r.readSwitch(G, ac.signal)).toBe(true);
    expect(calls).toEqual([`${PLAYER_HUD_SWITCH_READ_RPC}(${G})`]);
    expect(signals[0]).toBe(ac.signal);
    expect(PLAYER_HUD_SWITCH_READ_RPC).toBe('fn_player_hud_table_switch_read');
    // no row: on
    const H = '11111111-2222-4333-8444-666666666666';
    expect(await r.readSwitch(H, ac.signal)).toBeNull();
    // a key that is not a uuid is never sent
    expect(await r.readSwitch('not-a-uuid', ac.signal)).toBeNull();
    expect(calls).toHaveLength(2);
    // a database without the function: on; any other error is a failed read
    answers[H] = { data: null, error: { code: 'PGRST202' } };
    expect(await r.readSwitch(H, ac.signal)).toBeNull();
    answers[H] = { data: null, error: { code: '57014' } };
    await expect(r.readSwitch(H, ac.signal)).rejects.toMatchObject({ code: '57014' });
  });

  it('the engine keys a cash table by its cash game id, a tournament table by its tournament id, and a cluster-less table by nothing', async () => {
    const { ServerTableEngineBase } = await import('../../engine/ServerTableEngineBase.js');
    const proto = ServerTableEngineBase.prototype as unknown as {
      playerHudCashGameId(): string | null;
      playerHudTournamentId(): string | null;
    };
    const cashKey = (tournament: boolean, cluster: string | null | undefined) =>
      proto.playerHudCashGameId.call({
        isTournamentTable: () => tournament,
        tableInfo: { cluster_id: cluster },
      } as never);
    const tournKey = (tournament: boolean, tourn: string | null | undefined) =>
      proto.playerHudTournamentId.call({
        isTournamentTable: () => tournament,
        tableInfo: { tournament_id: tourn },
      } as never);
    expect(cashKey(false, 'game-1')).toBe('game-1');
    expect(cashKey(false, null)).toBeNull();
    expect(cashKey(false, undefined)).toBeNull();
    expect(cashKey(true, 'game-1')).toBeNull();
    expect(tournKey(true, 'tourn-1')).toBe('tourn-1');
    expect(tournKey(true, null)).toBeNull();
    expect(tournKey(true, undefined)).toBeNull();
    expect(tournKey(false, 'tourn-1')).toBeNull();
  });
});
