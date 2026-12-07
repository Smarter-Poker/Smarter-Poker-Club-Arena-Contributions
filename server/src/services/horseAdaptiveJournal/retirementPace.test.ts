import { describe, expect, it, vi } from 'vitest';
import { ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS, runJournalLoop } from './loop.js';
import {
  ADAPTIVE_RETIREMENT_PASS_GAP_COMPILED_MS,
  ADAPTIVE_RETIREMENT_PASS_GAP_MAX_MS,
  adaptiveRetentionNextDelayMs,
  adaptiveRetirementPassGapMs,
  isCompleteAdaptiveRetentionPass,
  type AdaptiveRetentionReceipt,
} from './retirementPace.js';
import { HorseAdaptiveJournalWorker } from '../HorseAdaptiveJournalWorker.js';

/** A v3 pass that ran its whole window: nothing pending in it, new certificates still arriving. */
const complete = (over: Partial<AdaptiveRetentionReceipt> = {}) => ({
  status: 'pruned' as const,
  completedWork: 0,
  batches: 0,
  observations: 12,
  retiredHands: 3,
  statisticsExpired: 40,
  membershipsRegistered: 0,
  membershipPending: false,
  handsScanned: 3,
  retirementPending: true,
  budgetReached: false,
  ...over,
});

/** Every delay the loop chose for the adaptive owner before this change. */
const TODAY_DELAYS = [ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS, 5000, 60000];

type Prune = () => Promise<Record<string, unknown>>;

async function trace(prune: Prune, untilMs: number, gap?: () => number) {
  const ctl = new AbortController();
  let now = 0;
  const prunedAt: number[] = [];
  await runJournalLoop(ctl.signal, {
    processWork: async () => ({ status: 'completed', batchKey: 'a'.repeat(64) }),
    prune: (async () => {
      prunedAt.push(now);
      return prune();
    }) as never,
    now: () => now,
    started: vi.fn(),
    completed: vi.fn(),
    ...(gap ? { retirementPassGapMs: gap } : {}),
    wait: async (ms) => {
      now += ms;
      if (now >= untilMs) ctl.abort();
    },
  });
  return prunedAt;
}

describe('horse journal retirement pace', () => {
  it('the compiled default is today: 1000 ms, never above any delay the loop takes, so it changes none', () => {
    expect(ADAPTIVE_RETIREMENT_PASS_GAP_COMPILED_MS).toBe(ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS);
    const receipts: AdaptiveRetentionReceipt[] = [
      complete(),
      complete({ retirementPending: false }),
      complete({ budgetReached: true }),
      complete({ handsScanned: 250 }),
      complete({ statisticsExpired: 1000 }),
      complete({ completedWork: 100 }),
      complete({ membershipPending: true }),
      { status: 'unknown' },
      { status: 'unavailable' },
    ];
    for (const today of TODAY_DELAYS)
      for (const r of receipts)
        expect(
          adaptiveRetentionNextDelayMs(today, r, ADAPTIVE_RETIREMENT_PASS_GAP_COMPILED_MS)
        ).toBe(today);
  });

  it('with nothing published the loop schedules every pass exactly as before', async () => {
    const receipts = [
      complete(),
      complete({ budgetReached: true }),
      complete({ retirementPending: false }),
      complete({ statisticsExpired: 1000, retirementPending: false }),
      complete(),
    ];
    const make = () => {
      let i = 0;
      return async () => receipts[i++ % receipts.length]!;
    };
    const absent = await trace(make(), 300_000);
    const compiled = await trace(make(), 300_000, () => ADAPTIVE_RETIREMENT_PASS_GAP_COMPILED_MS);
    expect(compiled).toEqual(absent);
    // today's rule, by hand: pending or budget -> 1 s, a capped pass -> 5 s, otherwise 60 s
    expect(absent.slice(0, 6)).toEqual([0, 1000, 2000, 62000, 67000, 68000]);
  });

  it('a published gap holds the next pass back only after a complete pass', async () => {
    const gap = 1_800_000;
    expect(
      await trace(
        async () => complete(),
        2 * gap + 1,
        () => gap
      )
    ).toEqual([0, gap, 2 * gap]);
    // and after a complete pass with nothing pending (today 60 s) as well
    expect(
      await trace(
        async () => complete({ retirementPending: false }),
        gap + 1,
        () => gap
      )
    ).toEqual([0, gap]);
  });

  it("a pass that stopped at any bound is continued at today's delay, so no backlog grows", async () => {
    for (const bound of [
      { budgetReached: true },
      { handsScanned: 250 },
      { statisticsExpired: 1000 },
      { completedWork: 100 },
      { observations: 1000 },
      { membershipPending: true },
    ]) {
      let i = 0;
      // the backlog takes three passes, then the window completes
      const at = await trace(
        async () => (++i <= 3 ? complete(bound) : complete()),
        3_700_000,
        () => 3_600_000
      );
      // retirement is still pending in each capped pass, so today's 1 s backlog delay continues it
      expect(at.slice(0, 4), JSON.stringify(bound)).toEqual([0, 1000, 2000, 3000]);
      expect(at[4], JSON.stringify(bound)).toBe(3000 + 3_600_000);
    }
  });

  it("an unknown or busy pass keeps today's 60 s retry whatever the gap", async () => {
    expect(
      await trace(
        async () => ({ status: 'unknown' }),
        120_001,
        () => 3_600_000
      )
    ).toEqual([0, 60000, 120000]);
  });

  it('a restart runs its first pass at once: the gap lives in the loop, never in the database or on disk', async () => {
    const gap = 3_600_000;
    const before = await trace(
      async () => complete(),
      10_000,
      () => gap
    );
    expect(before).toEqual([0]);
    // a new loop (the worker thread a cutover or a crash restarts) starts with nothing due-later
    const after = await trace(
      async () => complete(),
      10_000,
      () => gap
    );
    expect(after).toEqual([0]);
  });

  it('a published change applies from the next pass', async () => {
    let gap = 1000;
    let passes = 0;
    const at = await trace(
      async () => {
        if (++passes === 3) gap = 600_000;
        return complete();
      },
      700_000,
      () => gap
    );
    expect(at).toEqual([0, 1000, 2000, 602000]);
  });

  it('refuses a value outside the registered range and serves the compiled default', () => {
    for (const bad of [0, 999, 3_600_001, 1500.5, NaN, '60000', null, undefined])
      expect(adaptiveRetirementPassGapMs(bad)).toBe(ADAPTIVE_RETIREMENT_PASS_GAP_COMPILED_MS);
    expect(adaptiveRetirementPassGapMs(ADAPTIVE_RETIREMENT_PASS_GAP_MAX_MS)).toBe(3_600_000);
    expect(isCompleteAdaptiveRetentionPass({ status: 'pruned', completedWork: 0 })).toBe(false);
  });

  it('the owner posts the gap to each worker it spawns, and again only when it changes', async () => {
    const children: { postMessage: ReturnType<typeof vi.fn> }[] = [];
    let gap = 1000;
    const owner = new HorseAdaptiveJournalWorker(
      () => {
        const child = {
          on: vi.fn(),
          postMessage: vi.fn(),
          terminate: vi.fn(async () => 0),
        };
        children.push(child);
        return child;
      },
      () => gap
    );
    // A set clock (tests/server-test-determinism.law.test.ts): the same at any hour of the day.
    vi.useFakeTimers({ now: new Date('2026-01-05T18:00:00Z') });
    try {
      owner.start();
      expect(children[0]!.postMessage.mock.calls).toEqual([
        [{ type: 'SETTINGS', retirementPassGapMs: 1000 }],
      ]);
      gap = 1_800_000;
      vi.advanceTimersByTime(1000);
      vi.advanceTimersByTime(1000);
      expect(children[0]!.postMessage.mock.calls).toEqual([
        [{ type: 'SETTINGS', retirementPassGapMs: 1000 }],
        [{ type: 'SETTINGS', retirementPassGapMs: 1_800_000 }],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
