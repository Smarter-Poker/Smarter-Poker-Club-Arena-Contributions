import { describe, expect, it, vi } from 'vitest';
import {
  PLAYER_HUD_MEMBERSHIP_GRACE_MS,
  PLAYER_HUD_MEMBERSHIP_READ_TIMEOUT_MS,
  PLAYER_HUD_MEMBERSHIP_RETRY_MS,
  PLAYER_HUD_SERVED_TTL_MS,
  PLAYER_HUD_TRIAL_HANDS,
  PlayerHudEntitlement,
  decidePlayerHudAccess,
  playerHudMembershipActive,
  playerHudMembershipLapsed,
} from './PlayerHudEntitlement.js';

const NOW = Date.parse('2026-12-03T12:00:00Z');

describe('player HUD entitlement: the membership test is the rabbit hunt test', () => {
  it('is_vip AND (lifetime OR no expiry OR an expiry in the future)', () => {
    expect(playerHudMembershipActive(null, NOW)).toBe(false);
    expect(playerHudMembershipActive({ is_vip: false, vip_tier: 'lifetime' }, NOW)).toBe(false);
    expect(playerHudMembershipActive({ is_vip: null }, NOW)).toBe(false);
    expect(playerHudMembershipActive({ is_vip: true, vip_tier: 'lifetime' }, NOW)).toBe(true);
    expect(playerHudMembershipActive({ is_vip: true, vip_expires_at: null }, NOW)).toBe(true);
    expect(
      playerHudMembershipActive({ is_vip: true, vip_expires_at: '2026-12-04T00:00:00Z' }, NOW)
    ).toBe(true);
    expect(
      playerHudMembershipActive({ is_vip: true, vip_expires_at: '2026-12-03T11:59:59Z' }, NOW)
    ).toBe(false);
    expect(
      playerHudMembershipActive(
        { is_vip: true, vip_tier: 'lifetime', vip_expires_at: '2020-01-01T00:00:00Z' },
        NOW
      )
    ).toBe(true);
  });
});

describe('player HUD entitlement: the pure decision', () => {
  it('vip, then trial while hands remain, then locked', () => {
    expect(decidePlayerHudAccess({ vipActive: true, trialHandsUsed: 500 })).toEqual({
      access: 'vip',
    });
    expect(decidePlayerHudAccess({ vipActive: false, trialHandsUsed: 0 })).toEqual({
      access: 'trial',
      trialHandsLeft: 100,
    });
    expect(decidePlayerHudAccess({ vipActive: false, trialHandsUsed: 99 })).toEqual({
      access: 'trial',
      trialHandsLeft: 1,
    });
    expect(decidePlayerHudAccess({ vipActive: false, trialHandsUsed: 100 })).toEqual({
      access: 'locked',
    });
    expect(decidePlayerHudAccess({ vipActive: false, trialHandsUsed: Number.NaN })).toEqual({
      access: 'locked',
    });
    expect(PLAYER_HUD_TRIAL_HANDS).toBe(100);
  });
});

describe('player HUD entitlement: the engine-memory service', () => {
  const make = (over: Partial<ConstructorParameters<typeof PlayerHudEntitlement>[0]> = {}) => {
    let now = NOW;
    const readMembership = vi.fn(async () => ({ is_vip: false }) as { is_vip: boolean });
    const e = new PlayerHudEntitlement({ readMembership, now: () => now, ...over });
    return { e, readMembership, tick: (ms: number) => (now += ms) };
  };
  /** the viewer is served on trial and then dealt one accepted hand */
  let seq = 0;
  const hand = (e: PlayerHudEntitlement, users: string[]) => e.onAcceptedHand(`h${++seq}`, users);

  it('reads the membership once a minute per viewer, not once a request', async () => {
    const { e, readMembership, tick } = make();
    await e.access('u1');
    await e.access('u1');
    tick(59_000);
    await e.access('u1');
    expect(readMembership).toHaveBeenCalledTimes(1);
    tick(2_000);
    await e.access('u1');
    expect(readMembership).toHaveBeenCalledTimes(2);
  });

  it('REVIEW M7: a failed membership read is LOCKED, never "trial", and spends nothing', async () => {
    const readMembership = vi
      .fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue({ is_vip: true, vip_tier: 'lifetime' });
    const { e, tick } = make({ readMembership });
    // no good verdict to fall back on: locked (the old code answered 'trial' here and then spent his hands)
    expect(await e.access('u1')).toEqual({ access: 'locked' });
    expect(hand(e, ['u1'])).toBe(0);
    expect(e.trialHandsUsed('u1')).toBe(0);
    // asked again after the short pause, not on every request
    expect(await e.access('u1')).toEqual({ access: 'locked' });
    expect(readMembership).toHaveBeenCalledTimes(1);
    tick(PLAYER_HUD_MEMBERSHIP_RETRY_MS);
    expect(await e.access('u1')).toEqual({ access: 'vip' });
    expect(readMembership).toHaveBeenCalledTimes(2);
  });

  it('REVIEW M7: while the read fails a member keeps his last good verdict for five minutes, then is locked', async () => {
    let fail = false;
    const readMembership = vi.fn(async () => {
      if (fail) throw new Error('brownout');
      return { is_vip: true, vip_tier: 'lifetime' };
    });
    const { e, tick } = make({ readMembership });
    expect(await e.access('vip')).toEqual({ access: 'vip' });
    e.noteServed('vip', 'vip');
    fail = true;
    expect(PLAYER_HUD_MEMBERSHIP_GRACE_MS).toBe(5 * 60_000);
    tick(61_000);
    // the cached verdict is a minute old and the read fails: the last good verdict stands
    expect(await e.access('vip')).toEqual({ access: 'vip' });
    tick(PLAYER_HUD_MEMBERSHIP_GRACE_MS - 62_000);
    expect(await e.access('vip')).toEqual({ access: 'vip' });
    // a member is never charged a trial hand through all of it
    expect(hand(e, ['vip'])).toBe(0);
    expect(e.trialHandsUsed('vip')).toBe(0);
    tick(2_000);
    expect(await e.access('vip')).toEqual({ access: 'locked' });
    // the database is back: vip again on the next read
    fail = false;
    tick(PLAYER_HUD_MEMBERSHIP_RETRY_MS);
    expect(await e.access('vip')).toEqual({ access: 'vip' });
  });

  it('REVIEW M7: one membership read in flight per viewer however many requests arrive, given up after 2 s', async () => {
    vi.useFakeTimers();
    try {
      const signals: AbortSignal[] = [];
      const readMembership = vi.fn(
        (_user: string, signal: AbortSignal) =>
          new Promise<{ is_vip: boolean }>(() => {
            // a read that never answers and ignores its signal
            signals.push(signal);
          })
      );
      const e = new PlayerHudEntitlement({ readMembership, now: () => Date.now() });
      const asked = Array.from({ length: 40 }, () => e.access('u1'));
      const other = e.access('u2');
      expect(PLAYER_HUD_MEMBERSHIP_READ_TIMEOUT_MS).toBe(2_000);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(readMembership).toHaveBeenCalledTimes(2); // one for u1, one for u2
      expect(signals.every((s) => !s.aborted)).toBe(true);
      await vi.advanceTimersByTimeAsync(2);
      // every request is answered, locked; the read's signal was aborted
      expect(await Promise.all(asked)).toEqual(Array(40).fill({ access: 'locked' }));
      expect(await other).toEqual({ access: 'locked' });
      expect(signals.every((s) => s.aborted)).toBe(true);
      // inside the pause no new read is started
      await e.access('u1');
      expect(readMembership).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('spends one trial hand per accepted hand he was dealt into while served, and locks at zero', async () => {
    const { e } = make({ trialAllowance: 3 });
    expect(await e.access('u1')).toEqual({ access: 'trial', trialHandsLeft: 3 });
    // not served yet: being dealt a hand spends nothing
    expect(hand(e, ['u1', 'x'])).toBe(0);
    e.noteServed('u1', 'trial');
    expect(hand(e, ['u1', 'x'])).toBe(1);
    // the same hand reported again is the same hand
    expect(e.onAcceptedHand('same', ['u1'])).toBe(1);
    expect(e.onAcceptedHand('same', ['u1'])).toBe(0);
    expect(await e.access('u1')).toEqual({ access: 'trial', trialHandsLeft: 1 });
    // a hand he was not dealt into
    expect(hand(e, ['x', 'y'])).toBe(0);
    expect(hand(e, ['u1'])).toBe(1);
    expect(hand(e, ['u1'])).toBe(0);
    expect(e.trialHandsUsed('u1')).toBe(3);
    expect(await e.access('u1')).toEqual({ access: 'locked' });
    // another viewer has his own count
    expect(await e.access('u2')).toEqual({ access: 'trial', trialHandsLeft: 3 });
  });

  it('being served lasts ten minutes from the last packet; a member being served is metered, never charged', async () => {
    const usage: string[] = [];
    const { e, tick, readMembership } = make({ meterUsage: (u) => void usage.push(u) });
    await e.access('u1');
    e.noteServed('u1', 'trial');
    tick(PLAYER_HUD_SERVED_TTL_MS - 1);
    expect(hand(e, ['u1'])).toBe(1);
    tick(1);
    expect(hand(e, ['u1'])).toBe(0);
    expect(usage).toEqual(['u1']);
    readMembership.mockResolvedValue({ is_vip: true });
    await e.access('m');
    e.noteServed('m', 'vip');
    expect(hand(e, ['m'])).toBe(0);
    expect(usage).toEqual(['u1', 'm']);
    expect(e.trialHandsUsed('m')).toBe(0);
  });

  it('a (table, hand) granted on trial stands to the end of that hand when the trial runs out elsewhere', async () => {
    const { e } = make({ trialAllowance: 1 });
    expect(await e.access('u1', { tableId: 't1', handNumber: 7 })).toEqual({
      access: 'trial',
      trialHandsLeft: 1,
    });
    e.noteServed('u1', 'trial');
    expect(hand(e, ['u1'])).toBe(1);
    expect(await e.access('u1', { tableId: 't1', handNumber: 7 })).toEqual({
      access: 'trial',
      trialHandsLeft: 0,
    });
    // the next hand of that table, any other table, and a request that names no table: locked
    expect(await e.access('u1', { tableId: 't1', handNumber: 8 })).toEqual({ access: 'locked' });
    expect(await e.access('u1', { tableId: 't2', handNumber: 7 })).toEqual({ access: 'locked' });
    expect(await e.access('u1')).toEqual({ access: 'locked' });
    // a Lightning hand is told apart by its id
    const l = make({ trialAllowance: 1 }).e;
    await l.access('u1', { tableId: 'room', handNumber: 'hand-a' });
    l.noteServed('u1', 'trial');
    l.onAcceptedHand('hand-a', ['u1']);
    expect((await l.access('u1', { tableId: 'room', handNumber: 'hand-a' })).access).toBe('trial');
    expect((await l.access('u1', { tableId: 'room', handNumber: 'hand-b' })).access).toBe('locked');
  });

  it('THE TRIAL IS ONCE PER ACCOUNT: a lapsed member is locked whatever his trial count says', async () => {
    const now = NOW;
    const past = new Date(now - 86_400_000).toISOString();
    const future = new Date(now + 86_400_000).toISOString();
    expect(playerHudMembershipLapsed({ is_vip: true, vip_expires_at: past }, now)).toBe(true);
    expect(playerHudMembershipLapsed({ is_vip: false, vip_expires_at: past }, now)).toBe(true);
    // a row that still carries an expiry but is no longer a member has had a membership
    expect(playerHudMembershipLapsed({ is_vip: false, vip_expires_at: future }, now)).toBe(true);
    // an active member has not lapsed; a row that never held a membership has not either
    expect(playerHudMembershipLapsed({ is_vip: true, vip_expires_at: future }, now)).toBe(false);
    expect(playerHudMembershipLapsed({ is_vip: true, vip_tier: 'lifetime' }, now)).toBe(false);
    expect(playerHudMembershipLapsed({ is_vip: false }, now)).toBe(false);
    expect(playerHudMembershipLapsed({ is_vip: false, vip_expires_at: null }, now)).toBe(false);
    expect(playerHudMembershipLapsed(null, now)).toBe(false);
    expect(decidePlayerHudAccess({ vipActive: false, trialHandsUsed: 0, lapsed: true })).toEqual({
      access: 'locked',
    });
    const readMembership = vi.fn(async () => ({ is_vip: true, vip_expires_at: past }));
    const read = vi.fn(async () => 0);
    const { e } = make({ readMembership, trialPersistence: { read, note: vi.fn() } });
    // he never spent a trial hand, and he gets none: he has had the product
    expect(await e.access('lapsed')).toEqual({ access: 'locked' });
    expect(read).not.toHaveBeenCalled();
  });

  it('with a durable store: reads the stored count once and reports each new total', async () => {
    const read = vi.fn(async () => 98);
    const note = vi.fn();
    const { e } = make({ trialPersistence: { read, note } });
    expect(await e.access('u1')).toEqual({ access: 'trial', trialHandsLeft: 2 });
    await e.access('u1');
    expect(read).toHaveBeenCalledTimes(1);
    e.noteServed('u1', 'trial');
    expect(hand(e, ['u1'])).toBe(1);
    expect(note).toHaveBeenLastCalledWith('u1', 99);
    expect(e.onAcceptedHand('again', ['u1'])).toBe(1);
    expect(e.onAcceptedHand('again', ['u1'])).toBe(0);
    expect(note).toHaveBeenCalledTimes(2);
    expect(await e.access('u1')).toEqual({ access: 'locked' });
  });

  it('a durable store that throws never reaches the caller', async () => {
    const { e } = make({
      trialPersistence: {
        read: async () => {
          throw new Error('down');
        },
        note: () => {
          throw new Error('down');
        },
      },
    });
    // lane ENGINE-INTEGRATE: a stored count that cannot be read is never read as "nothing spent". The viewer is
    // locked until it can be read, so a restart during a database fault cannot hand out a fresh allowance.
    expect(await e.access('u1')).toEqual({ access: 'locked' });
    // and nothing here can throw into the recorder
    e.noteServed('u1', 'trial');
    expect(() => e.onAcceptedHand('h', ['u1'])).not.toThrow();
    expect(e.trialHandsUsed('u1')).toBe(0);
  });

  it('a durable store whose note throws still counts the hand in memory', async () => {
    const { e } = make({
      trialPersistence: {
        read: async () => 0,
        note: () => {
          throw new Error('down');
        },
      },
    });
    expect(await e.access('u1')).toEqual({ access: 'trial', trialHandsLeft: 100 });
    e.noteServed('u1', 'trial');
    expect(hand(e, ['u1'])).toBe(1);
    expect(await e.access('u1')).toEqual({ access: 'trial', trialHandsLeft: 99 });
  });

  it('stays bounded, and a viewer forgotten from memory keeps his trial count (it is stored, not remembered)', async () => {
    let stored = 0;
    const { e, tick } = make({
      maxViewers: 2,
      trialPersistence: {
        read: async () => stored,
        note: (_u, used) => {
          stored = used;
        },
      },
    });
    await e.access('trial');
    e.noteServed('trial', 'trial');
    expect(hand(e, ['trial'])).toBe(1);
    tick(1);
    await e.access('idle');
    tick(1);
    await e.access('new');
    expect(e.stats().viewers).toBe(2);
    // the least recently used went: it was the trial viewer, and his count comes back from the store
    expect(e.trialHandsUsed('trial')).toBe(0);
    expect(await e.access('trial')).toEqual({ access: 'trial', trialHandsLeft: 99 });
  });

  it('the membership read asks for the membership fields only (the beta list is a separate read)', async () => {
    const readMembership = vi.fn(async () => ({ is_vip: false }));
    const { e } = make({ readMembership });
    expect(await e.viewer('s')).toEqual({ known: true, vip: false, lapsed: false });
    await e.access('s');
    expect(readMembership).toHaveBeenCalledTimes(1);
  });
});
