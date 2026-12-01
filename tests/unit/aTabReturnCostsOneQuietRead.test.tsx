/**
 * A tab return costs one quiet read (2026-11-29).
 *
 * The operator pages fixed that night (Agent Network, Agent Team, Agent
 * Management, Club Dashboard) route every background signal through one
 * useCoalescedRefresh, and route the tab return through useVisibilityRefresh
 * into the same coalescer. Both hooks listen on visibilitychange. The pages
 * declare useVisibilityRefresh FIRST so its listener runs first: it asks the
 * coalescer, the coalescer reads once and clears what it missed, and its own
 * return handler then has nothing left to do. This pins that composition with
 * the real hooks, so a return after a busy hidden spell is one read, not one
 * now and another a floor later.
 */
import { act, render } from '@testing-library/react';
import { useEffect, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVisibilityRefresh } from '../../src/hooks/useVisibilityRefresh';
import { useCoalescedRefresh } from '../../src/hooks/useCoalescedRefresh';

let visibility: 'visible' | 'hidden' = 'visible';
let signal: () => void = () => undefined;

function Page({ read }: { read: () => void }) {
  const requestRef = useRef<() => void>(() => undefined);
  useVisibilityRefresh(() => requestRef.current());
  const { request } = useCoalescedRefresh(read, { minIntervalMs: 30_000 });
  useEffect(() => {
    requestRef.current = request;
    signal = request;
  }, [request]);
  return null;
}

const setVisibility = (next: 'visible' | 'hidden') =>
  act(() => {
    visibility = next;
    document.dispatchEvent(new Event('visibilitychange'));
  });

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a tab return through the coalescer', () => {
  it('is one read after a hidden spell full of signals', async () => {
    const read = vi.fn();
    render(<Page read={read} />);
    setVisibility('hidden');
    for (let row = 0; row < 10; row++) act(() => signal());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000);
    });
    expect(read).not.toHaveBeenCalled();
    setVisibility('visible');
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('is one read after a quiet hidden spell, and none after a short one', async () => {
    const read = vi.fn();
    render(<Page read={read} />);
    setVisibility('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    setVisibility('visible');
    expect(read).not.toHaveBeenCalled();
    setVisibility('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000);
    });
    setVisibility('visible');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(read).toHaveBeenCalledTimes(1);
  });
});
