import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFlooredRefresh } from '../../src/lib/flooredRefresh';

const policy = { minIntervalMs: 180_000, settleMs: 1_000 };
let hidden = false;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  hidden = false;
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  });
});
afterEach(() => vi.useRealTimers());

it('collapses any number of requests into one run on the floor after the last read began', () => {
  const run = vi.fn();
  const floor = createFlooredRefresh(run, policy);
  floor.markRead();
  for (let n = 0; n < 50; n++) {
    floor.request();
    vi.advanceTimersByTime(200);
  }
  vi.advanceTimersByTime(180_000 - 10_000 - 1);
  expect(run).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(run).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(600_000);
  expect(run).toHaveBeenCalledTimes(1);
});

it('a read that starts meanwhile satisfies pending requests and restarts the floor', () => {
  const run = vi.fn();
  const floor = createFlooredRefresh(run, policy);
  floor.markRead();
  floor.request();
  vi.advanceTimersByTime(100_000);
  floor.markRead();
  vi.advanceTimersByTime(100_000);
  expect(run).not.toHaveBeenCalled();
  // The floor runs from the newer read: 80 more seconds, not 180 from the request.
  floor.request();
  vi.advanceTimersByTime(79_999);
  expect(run).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(run).toHaveBeenCalledTimes(1);
});

it('never runs while hidden and runs once at the next visible moment', () => {
  const run = vi.fn();
  const floor = createFlooredRefresh(run, policy);
  floor.markRead();
  hidden = true;
  floor.request();
  vi.advanceTimersByTime(900_000);
  floor.request();
  expect(run).not.toHaveBeenCalled();
  hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  document.dispatchEvent(new Event('visibilitychange'));
  expect(run).toHaveBeenCalledTimes(1);
});

it('settles a burst after the floor has passed into one run', () => {
  const run = vi.fn();
  const floor = createFlooredRefresh(run, policy);
  floor.markRead();
  vi.advanceTimersByTime(400_000);
  floor.request();
  floor.request();
  vi.advanceTimersByTime(999);
  expect(run).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(run).toHaveBeenCalledTimes(1);
});

it('cancel drops the pending run', () => {
  const run = vi.fn();
  const floor = createFlooredRefresh(run, policy);
  floor.request();
  floor.cancel();
  vi.advanceTimersByTime(600_000);
  expect(run).not.toHaveBeenCalled();
});
