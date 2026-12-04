import { describe, expect, it, vi } from 'vitest';
import {
  PLAYER_HUD_BETA_READ_TIMEOUT_MS,
  PLAYER_HUD_BETA_REFRESH_MS,
  PlayerHudBetaList,
} from './PlayerHudBetaList.js';

const OWNER = '47965354-0e56-43ef-931c-ddaab82af765';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function make(reply: () => Promise<unknown>) {
  const clock = { now: 1_800_000_000_000 };
  const read = vi.fn(async () => reply());
  const list = new PlayerHudBetaList({ read, now: () => clock.now });
  return { list, read, clock };
}

describe('THE SMARTER HUD: the beta list rollout 1 serves', () => {
  it('a listed user is on it, anyone else is not; ids are matched case-blind', async () => {
    const { list } = make(async () => [OWNER.toUpperCase()]);
    expect(await list.has(OWNER)).toBe(true);
    expect(await list.has(OTHER)).toBe(false);
    expect(await list.has('')).toBe(false);
  });

  it('is read at most once a minute, one read at a time', async () => {
    const { list, read, clock } = make(async () => [OWNER]);
    await Promise.all([list.has(OWNER), list.has(OTHER), list.has(OWNER)]);
    expect(read).toHaveBeenCalledTimes(1);
    clock.now += PLAYER_HUD_BETA_REFRESH_MS - 1;
    await list.has(OWNER);
    expect(read).toHaveBeenCalledTimes(1);
    clock.now += 1;
    await list.has(OWNER);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('a stale list answers at once and is refreshed behind the caller; an added player appears after the refresh', async () => {
    let ids = [OWNER];
    const { list, clock } = make(async () => ids);
    expect(await list.has(OTHER)).toBe(false);
    ids = [OWNER, OTHER];
    clock.now += PLAYER_HUD_BETA_REFRESH_MS;
    // answered from the list held, the refresh starts
    expect(await list.has(OTHER)).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(await list.has(OTHER)).toBe(true);
  });

  it('with no list ever read, a failed read serves nobody; a later good read serves the listed', async () => {
    let fail = true;
    const { list, clock } = make(async () => {
      if (fail) throw new Error('database unavailable');
      return [OWNER];
    });
    expect(await list.has(OWNER)).toBe(false);
    expect(list.stats()).toEqual({ listed: null, reads: 1, failed: 1 });
    fail = false;
    clock.now += PLAYER_HUD_BETA_REFRESH_MS;
    expect(await list.has(OWNER)).toBe(true);
  });

  it('a failed read keeps the last good list; an answer that is not a list of ids is a failed read', async () => {
    let reply: unknown = [OWNER];
    const { list, clock } = make(async () => {
      if (reply instanceof Error) throw reply;
      return reply;
    });
    expect(await list.has(OWNER)).toBe(true);
    for (const bad of [new Error('down'), null, { ids: [OTHER] }, [OTHER, 7], [''], 'x']) {
      reply = bad;
      clock.now += PLAYER_HUD_BETA_REFRESH_MS;
      await list.has(OWNER);
      await new Promise((r) => setTimeout(r, 0));
      expect(await list.has(OWNER), String(bad)).toBe(true);
      expect(await list.has(OTHER), String(bad)).toBe(false);
    }
    // an empty list is a good answer: nobody
    reply = [];
    clock.now += PLAYER_HUD_BETA_REFRESH_MS;
    await list.has(OWNER);
    await new Promise((r) => setTimeout(r, 0));
    expect(await list.has(OWNER)).toBe(false);
  });

  it('a read that hangs is given up at the timeout and serves nobody', async () => {
    vi.useFakeTimers();
    try {
      const { list } = make(() => new Promise(() => undefined));
      const answer = list.has(OWNER);
      await vi.advanceTimersByTimeAsync(PLAYER_HUD_BETA_READ_TIMEOUT_MS);
      expect(await answer).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
