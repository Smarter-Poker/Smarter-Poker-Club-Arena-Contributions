import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetServerClock, currentFrameLagMs, noteServerTime } from '../../src/utils/serverClock';

describe('how late the engine frames arrive (2026-12-06)', () => {
  let now = 10_000_000;
  beforeEach(() => {
    __resetServerClock();
    now = 10_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    // The device clock and the monotonic clock move together here: no clock jump.
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });
  afterEach(() => vi.restoreAllMocks());

  it('reads 0 until there is enough to judge', () => {
    noteServerTime(now - 50);
    expect(currentFrameLagMs(now)).toBe(0);
  });

  it('frames arriving five seconds late read as five seconds of lag', () => {
    noteServerTime(now - 50); // the best case seen: 50 ms
    for (let i = 0; i < 4; i++) {
      now += 1_000;
      noteServerTime(now - 5_050);
    }
    expect(currentFrameLagMs(now)).toBe(5_000);
  });

  it('one slow frame among quick ones does not read as a slow link', () => {
    noteServerTime(now - 50);
    for (const late of [60, 70, 6_000, 55]) {
      now += 1_000;
      noteServerTime(now - late);
    }
    expect(currentFrameLagMs(now)).toBeLessThan(100);
  });

  it('old samples age out', () => {
    noteServerTime(now - 50);
    for (let i = 0; i < 4; i++) {
      now += 1_000;
      noteServerTime(now - 5_050);
    }
    now += 30_000;
    expect(currentFrameLagMs(now)).toBe(0);
  });
});

describe('a delay every frame shares is seen by the round trip (2026-12-06)', () => {
  let now = 20_000_000;
  beforeEach(() => {
    __resetServerClock();
    now = 20_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });
  afterEach(() => vi.restoreAllMocks());

  it('a constant five-second link: the frame samples see nothing, the round trip sees it all', async () => {
    const { noteRoundTrip, serverNow, oneWayDelayMs } = await import('../../src/utils/serverClock');
    // Same clocks on both sides; every frame takes 5 s, every heartbeat 10 s there and back.
    for (let i = 0; i < 5; i++) {
      now += 1_000;
      noteServerTime(now - 5_000);
    }
    // The one-way estimator alone believes the engine is 5 s behind the truth.
    expect(serverNow()).toBe(now - 5_000);
    noteRoundTrip(10_000);
    noteRoundTrip(10_400);
    expect(oneWayDelayMs()).toBe(5_000);
    // Corrected: the engine's true time.
    expect(serverNow()).toBe(now);
    // And the slow-connection warning reads it.
    expect(currentFrameLagMs(now)).toBe(5_000);
  });

  it('only ever moves the clock forward, and never by more than the bound', async () => {
    const { noteRoundTrip, oneWayDelayMs, MAX_ONE_WAY_CORRECTION_MS } =
      await import('../../src/utils/serverClock');
    noteRoundTrip(50_000);
    noteRoundTrip(55_000);
    expect(oneWayDelayMs()).toBe(MAX_ONE_WAY_CORRECTION_MS);
    noteRoundTrip(-5);
    noteRoundTrip(Number.NaN);
    expect(oneWayDelayMs()).toBeGreaterThanOrEqual(0);
  });

  it('one round trip is not enough to move the clock', async () => {
    const { noteRoundTrip, oneWayDelayMs } = await import('../../src/utils/serverClock');
    noteRoundTrip(4_000);
    expect(oneWayDelayMs()).toBe(0);
  });
});

describe("the engine's own lag measurement (2026-12-06)", () => {
  let now = 30_000_000;
  beforeEach(() => {
    __resetServerClock();
    now = 30_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });
  afterEach(() => vi.restoreAllMocks());

  it('a five-second link the heartbeat cannot see past is corrected by seat_lag', async () => {
    const { noteRoundTrip, noteEngineMeasuredOneWayLag, oneWayDelayMs, serverNow } =
      await import('../../src/utils/serverClock');
    for (let i = 0; i < 5; i++) {
      now += 1_000;
      noteServerTime(now - 5_000);
    }
    // The heartbeat was abandoned at its four-second deadline: lower bounds.
    noteRoundTrip(4_000);
    noteRoundTrip(4_000);
    expect(oneWayDelayMs()).toBe(2_000);
    noteEngineMeasuredOneWayLag(5_000);
    expect(oneWayDelayMs()).toBe(5_000);
    expect(serverNow()).toBe(now);
    // Stale after two minutes.
    now += 121_000;
    expect(oneWayDelayMs()).toBeLessThan(5_000);
  });
});
