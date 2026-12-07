/**
 * THE SMARTER HUD wave 3: the staff revoked list (PlayerHudRevokedList.ts) and its one effect, a revoked viewer is a
 * viewer with no HUD access (PlayerHudEntitlement.ts), byte for byte on every route (handlers/playerHud.ts).
 */
import { describe, expect, it, vi } from 'vitest';
import { emptyHudProfile } from '../../engine/opponentHud/OpponentHudProfile.js';
import { PLAYER_HUD_BETA_REFRESH_MS } from './PlayerHudBetaList.js';
import { PlayerHudEntitlement } from './PlayerHudEntitlement.js';
import { PlayerHudRevokedList, playerHudRevokedListRead } from './PlayerHudRevokedList.js';

vi.mock('../../http/auth.js', () => ({
  authenticateRequest: vi.fn(async () => ({ userId: 'me' })),
}));
vi.mock('../../http/body.js', () => ({ readBody: vi.fn() }));
vi.mock('../../services/errorReporter.js', () => ({ reportError: vi.fn() }));

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const T0 = 1_800_000_000_000;

function make(reply: () => Promise<unknown>) {
  const clock = { now: T0 };
  const read = vi.fn(async () => reply());
  const list = new PlayerHudRevokedList({ read, now: () => clock.now });
  return { list, read, clock };
}

describe('THE SMARTER HUD: the revoked list', () => {
  it('a listed user is revoked, anyone else is not; ids are matched case-blind', async () => {
    const { list } = make(async () => [A.toUpperCase()]);
    expect(await list.isRevoked(A)).toBe(true);
    expect(await list.isRevoked(B)).toBe(false);
  });

  it('is read at most once a minute, one read at a time (the beta list loader)', async () => {
    const { list, read, clock } = make(async () => [A]);
    await Promise.all([list.isRevoked(A), list.isRevoked(B), list.isRevoked(A)]);
    expect(read).toHaveBeenCalledTimes(1);
    clock.now += PLAYER_HUD_BETA_REFRESH_MS - 1;
    await list.isRevoked(B);
    expect(read).toHaveBeenCalledTimes(1);
    clock.now += 1;
    await list.isRevoked(B);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('the last good list keeps charge through a failed read; a restored player is free after the next good read', async () => {
    let reply: () => Promise<unknown> = async () => [A];
    const { list, clock } = make(() => reply());
    expect(await list.isRevoked(A)).toBe(true);
    reply = async () => {
      throw new Error('down');
    };
    clock.now += PLAYER_HUD_BETA_REFRESH_MS;
    await list.isRevoked(A);
    await Promise.resolve();
    expect(await list.isRevoked(A)).toBe(true);
    expect(await list.isRevoked(B)).toBe(false);
    reply = async () => [];
    clock.now += PLAYER_HUD_BETA_REFRESH_MS;
    await list.isRevoked(A); // answered from the held list, refreshed behind
    await new Promise((r) => setTimeout(r, 0));
    expect(await list.isRevoked(A)).toBe(false);
  });

  it('with no list ever read, nobody can be told apart: every viewer counts as revoked', async () => {
    const { list } = make(async () => {
      throw new Error('down');
    });
    expect(await list.isRevoked(B)).toBe(true);
    const garbage = make(async () => 'not a list');
    expect(await garbage.list.isRevoked(B)).toBe(true);
  });

  it('the production read calls the one service-role function and throws on its error', async () => {
    const rpc = vi.fn((name: string) => ({
      abortSignal: async () =>
        name === 'fn_player_hud_revoked_users'
          ? { data: [A], error: null }
          : { data: null, error: new Error('no such function') },
    }));
    const read = playerHudRevokedListRead({ rpc });
    expect(await read(new AbortController().signal)).toEqual([A]);
    expect(rpc).toHaveBeenCalledWith('fn_player_hud_revoked_users');
    const failing = playerHudRevokedListRead({
      rpc: () => ({ abortSignal: async () => ({ data: null, error: new Error('x') }) }),
    });
    await expect(failing(new AbortController().signal)).rejects.toThrow();
  });
});

describe('THE SMARTER HUD: a revoked viewer is a viewer with no access', () => {
  const vipRow = async () => ({ is_vip: true, vip_tier: 'lifetime' });
  const neverMember = async () => ({ is_vip: false });

  it('a member is locked while revoked and vip again once restored; nothing is read for him while revoked', async () => {
    let revoked = true;
    const readMembership = vi.fn(vipRow);
    const ent = new PlayerHudEntitlement({
      now: () => T0,
      readMembership,
      revoked: { isRevoked: async () => revoked },
    });
    expect(await ent.access(A, { tableId: 't', handNumber: 1 })).toEqual({ access: 'locked' });
    expect(readMembership).not.toHaveBeenCalled();
    revoked = false;
    expect(await ent.access(A)).toEqual({ access: 'vip' });
  });

  it('a revoked never-member gets no trial, and a trial viewer revoked mid-session stops spending at once', async () => {
    let revoked = false;
    const meterUsage = vi.fn();
    const ent = new PlayerHudEntitlement({
      now: () => T0,
      readMembership: neverMember,
      revoked: { isRevoked: async () => revoked },
      meterUsage,
    });
    expect((await ent.access(B, { tableId: 't', handNumber: 1 })).access).toBe('trial');
    ent.noteServed(B, 'trial');
    expect(ent.onAcceptedHand('h1', [B])).toBe(1);
    revoked = true;
    // the same table and hand he was granted: still locked (no grant survives a revocation)
    expect(await ent.access(B, { tableId: 't', handNumber: 1 })).toEqual({ access: 'locked' });
    expect(ent.onAcceptedHand('h2', [B])).toBe(0);
    expect(meterUsage).toHaveBeenCalledTimes(1);
    expect(ent.trialHandsUsed(B)).toBe(1);
  });

  it('a list that throws counts as revoked; no list at all revokes nobody', async () => {
    const throwing = new PlayerHudEntitlement({
      now: () => T0,
      readMembership: vipRow,
      revoked: {
        isRevoked: async () => {
          throw new Error('x');
        },
      },
    });
    expect(await throwing.access(A)).toEqual({ access: 'locked' });
    const none = new PlayerHudEntitlement({ now: () => T0, readMembership: vipRow });
    expect(await none.access(A)).toEqual({ access: 'vip' });
  });

  it('on every route the answer to a revoked member is byte-identical to the answer to a never-member with no trial left', async () => {
    const { handlePlayerHudTable, handlePlayerHudPlayer, handlePlayerHudMe } =
      await import('../../handlers/playerHud.js');
    const { readBody } = await import('../../http/body.js');
    const { mockReq, mockRes } = await import('../../handlers/_testHelpers.js');
    const profile = (u: string) => {
      const p = emptyHudProfile(u, 'nlh');
      p.hands = 900;
      p.recAt = T0;
      p.life = { 'pf.vpip': [900, 270], 'pf.pfr': [900, 180] };
      return p;
    };
    const depsWith = (entitlement: PlayerHudEntitlement) => ({
      gameServer: {
        playerHudTable: () => ({
          variant: 'nlh',
          tournament: false,
          tournamentRow: null,
          seatedUserIds: ['me', 'p1'],
          handCount: 4,
        }),
      },
      formats: {
        noteEntitledViewer: vi.fn(),
        warm: vi.fn(),
        formatSeatStats: () => null,
        versusStats: () => null,
      },
      sleep: async () => undefined,
      store: { warm: vi.fn(), profile, familyPriors: () => ({}) },
      entitlement,
      rollout: () => 2 as const,
      betaList: { has: async () => false },
      rateLimit: () => true,
      now: () => T0,
    });
    const revokedMember = new PlayerHudEntitlement({
      now: () => T0,
      readMembership: vipRow,
      revoked: { isRevoked: async (u) => u === 'me' },
    });
    const noAccess = new PlayerHudEntitlement({
      now: () => T0,
      readMembership: neverMember,
      trialAllowance: 0,
      revoked: { isRevoked: async () => false },
    });
    const servedMember = new PlayerHudEntitlement({
      now: () => T0,
      readMembership: vipRow,
      revoked: { isRevoked: async () => false },
    });
    const bodies = [
      [handlePlayerHudTable, { tableId: 'c' }],
      [handlePlayerHudPlayer, { tableId: 'c', userId: 'p1' }],
      [handlePlayerHudMe, { tableId: 'c' }],
    ] as const;
    const answer = async (ent: PlayerHudEntitlement) => {
      const out: string[] = [];
      for (const [handler, body] of bodies) {
        vi.mocked(readBody).mockResolvedValue(JSON.stringify(body));
        const { res, captured } = mockRes();
        await handler(mockReq(), res, depsWith(ent));
        out.push(`${captured.statusCode} ${captured.body}`);
      }
      return out;
    };
    const revoked = await answer(revokedMember);
    expect(revoked).toEqual(await answer(noAccess));
    expect(revoked[0]).toContain('"access":"locked"');
    expect(revoked[0]).toContain('"seats":{}');
    // the same member, not revoked, is served: the difference is the revocation and nothing else
    expect((await answer(servedMember))[0]).toContain('"access":"vip"');
  });
});
