import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACTION_LANE_MAX_HOLD_MS,
  __resetActionLaneForTests,
  ownTurnActive,
  setOwnTurnActive,
  whenActionLaneClear,
} from '../../src/lib/actionLane';

afterEach(() => {
  __resetActionLaneForTests();
  vi.useRealTimers();
});

describe('the action lane (2026-12-06)', () => {
  it('a read goes at once when no decision is up', async () => {
    let done = false;
    void whenActionLaneClear().then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(true);
  });

  it('a read waits while the viewer owns a decision and goes when it ends', async () => {
    vi.useFakeTimers();
    setOwnTurnActive('table:a', true);
    let done = false;
    void whenActionLaneClear().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(done).toBe(false);
    setOwnTurnActive('table:a', false);
    await Promise.resolve();
    expect(done).toBe(true);
  });

  it('two tables: the read waits until neither has a decision up', async () => {
    vi.useFakeTimers();
    setOwnTurnActive('table:a', true);
    setOwnTurnActive('table:b', true);
    let done = false;
    void whenActionLaneClear().then(() => (done = true));
    setOwnTurnActive('table:a', false);
    await Promise.resolve();
    expect(done).toBe(false);
    expect(ownTurnActive()).toBe(true);
    setOwnTurnActive('table:b', false);
    await Promise.resolve();
    expect(done).toBe(true);
  });

  it('a flag nobody clears holds a read for the bounded time only', async () => {
    vi.useFakeTimers();
    setOwnTurnActive('table:stuck', true);
    let done = false;
    void whenActionLaneClear().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(ACTION_LANE_MAX_HOLD_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });
});
