/**
 * Wave H PR #3 regression proof: parallel boot hydration in HorseMindPersistence
 * and bounded-concurrency paging in GtoPostflopLoader.
 */
import { describe, expect, it, vi, afterEach } from 'vitest';

const fromMock = vi.fn();

vi.mock('./supabase.js', () => ({
  supabase: {
    from: (...args: unknown[]) => fromMock(...args),
    rpc: vi.fn(),
  },
}));
vi.mock('./supabase/client.js', () => ({
  supabase: {
    from: (...args: unknown[]) => fromMock(...args),
    rpc: vi.fn(),
  },
}));
vi.mock('./errorReporter.js', () => ({
  reportError: vi.fn(),
}));

import { HorseMind } from '../engine/HorseMind.js';
import { hydrateHorseMindFromDb, hydrateHorsePairsFromDb } from './HorseMindPersistence.js';
import { fetchGtoPostflopSnapshot, GTO_POSTFLOP_FETCH_CONCURRENCY } from './GtoPostflopLoader.js';

afterEach(() => {
  fromMock.mockReset();
  HorseMind.reset();
  vi.restoreAllMocks();
});

describe('HorseMindPersistence.hydrateHorseMindFromDb concurrent table hydration', () => {
  it('starts pairs, scoped, and pooled stats queries concurrently and preserves rollback on stats failure', async () => {
    const startedTables: string[] = [];
    let releasePairs!: (value: { data: unknown[]; error: null }) => void;
    let releaseScoped!: (value: { data: unknown[]; error: null }) => void;
    let releaseStats!: (value: { data: unknown[]; error: null }) => void;

    fromMock.mockImplementation((table: string) => {
      startedTables.push(table);
      const chain: Record<string, unknown> = {};
      const returnChain = () => chain;
      chain.select = returnChain;
      chain.lte = returnChain;
      chain.or = returnChain;
      chain.order = returnChain;
      chain.limit = () => {
        if (table === 'horse_mind_pairs') {
          return new Promise((resolve) => {
            releasePairs = resolve;
          });
        }
        if (table === 'horse_mind_stats_scoped') {
          return new Promise((resolve) => {
            releaseScoped = resolve;
          });
        }
        if (table === 'horse_mind_stats') {
          return new Promise((resolve) => {
            releaseStats = resolve;
          });
        }
        return Promise.resolve({ data: [], error: null });
      };
      return chain;
    });

    const hydration = hydrateHorseMindFromDb();
    // Before pairs resolves, ALL THREE independent table reads must already be in flight!
    await vi.waitFor(() => {
      expect(startedTables).toContain('horse_mind_pairs');
      expect(startedTables).toContain('horse_mind_stats_scoped');
      expect(startedTables).toContain('horse_mind_stats');
    });

    releasePairs({
      data: [
        {
          attacker_id: 'a1',
          victim_id: 'v1',
          n3: 2,
          opp3: 10,
          n_r: 1,
          opp_r: 5,
          opps: 15,
          updated_at: '2026-12-02T16:00:00.000Z',
        },
      ],
      error: null,
    });
    releaseScoped({ data: [], error: null });
    releaseStats({
      data: [
        {
          user_id: 'u1',
          hands: 40,
          vpip: 12,
          pfr: 8,
          three_bet: 2,
          aggr: 10,
          passive: 10,
          folds: 6,
          faced_aggr: 12,
          cbet_opps: 5,
          cbet_folds: 2,
          f3b_opps: 3,
          f3b_folds: 1,
          bigbet_sd: 1,
          bigbet_sd_strong: 1,
          post_aggr: 4,
          post_passive: 4,
          river_bet_opps: 2,
          river_bet_folds: 1,
          checks: 5,
          snap_bet_sd: 0,
          snap_bet_sd_strong: 0,
          tank_bet_sd: 0,
          tank_bet_sd_strong: 0,
          r_checks: 0,
          r_hands: 0,
          r_folds: 0,
          r_faced_aggr: 0,
          r_aggr: 0,
          r_passive: 0,
          updated_at: '2026-12-02T16:05:00.000Z',
        },
      ],
      error: null,
    });

    const replayFrom = await hydration;
    // V12.3: older of pairs (16:00) and stats (16:05) bounds replay
    expect(replayFrom).toBe('2026-12-02T16:00:00.000Z');
    expect(HorseMind.getStats('u1')?.hands).toBe(40);
  });

  it('drops hydrated pairs if horse_mind_stats fails so full-window replay never double-counts', async () => {
    const clearSpy = vi.spyOn(HorseMind, 'clearPairs');
    fromMock.mockImplementation((table: string) => {
      const chain: Record<string, unknown> = {};
      const returnChain = () => chain;
      chain.select = returnChain;
      chain.lte = returnChain;
      chain.or = returnChain;
      chain.order = returnChain;
      chain.limit = () => {
        if (table === 'horse_mind_pairs') {
          return Promise.resolve({
            data: [
              {
                attacker_id: 'a2',
                victim_id: 'v2',
                n3: 1,
                opp3: 4,
                n_r: 0,
                opp_r: 2,
                opps: 6,
                updated_at: '2026-12-02T16:00:00.000Z',
              },
            ],
            error: null,
          });
        }
        if (table === 'horse_mind_stats') {
          return Promise.resolve({
            data: null,
            error: { code: '57014', message: 'statement timeout' },
          });
        }
        return Promise.resolve({ data: [], error: null });
      };
      return chain;
    });

    const replayFrom = await hydrateHorseMindFromDb();
    expect(replayFrom).toBeNull();
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  it('drops hydrated pairs when horse_mind_stats is empty and compares timestamps numerically', async () => {
    const clearSpy = vi.spyOn(HorseMind, 'clearPairs');
    fromMock.mockImplementation((table: string) => {
      const chain: Record<string, unknown> = {};
      const returnChain = () => chain;
      chain.select = returnChain;
      chain.lte = returnChain;
      chain.or = returnChain;
      chain.order = returnChain;
      chain.limit = () => {
        if (table === 'horse_mind_pairs') {
          return Promise.resolve({
            data: [
              {
                attacker_id: 'a3',
                victim_id: 'v3',
                n3: 1,
                opp3: 4,
                n_r: 0,
                opp_r: 2,
                opps: 6,
                updated_at: '2026-12-02T16:00:00+00:00',
              },
            ],
            error: null,
          });
        }
        return Promise.resolve({ data: [], error: null });
      };
      return chain;
    });

    const replayFrom = await hydrateHorseMindFromDb();
    expect(replayFrom).toBeNull();
    expect(clearSpy).toHaveBeenCalledTimes(1);

    // Verify hydrateHorsePairsFromDb returns { applied, newestFlush } directly and ignores malformed timestamps
    HorseMind.reset();
    fromMock.mockImplementation(() => {
      const chain: Record<string, unknown> = {};
      const returnChain = () => chain;
      chain.select = returnChain;
      chain.lte = returnChain;
      chain.or = returnChain;
      chain.order = returnChain;
      chain.limit = () =>
        Promise.resolve({
          data: [
            {
              attacker_id: 'a4',
              victim_id: 'v4',
              n3: 1,
              opp3: 2,
              n_r: 0,
              opp_r: 1,
              opps: 3,
              updated_at: 'not-a-timestamp',
            },
            {
              attacker_id: 'a5',
              victim_id: 'v5',
              n3: 1,
              opp3: 2,
              n_r: 0,
              opp_r: 1,
              opps: 3,
              updated_at: '2026-12-02T17:00:00+02:00', // 15:00Z
            },
            {
              attacker_id: 'a6',
              victim_id: 'v6',
              n3: 1,
              opp3: 2,
              n_r: 0,
              opp_r: 1,
              opps: 3,
              updated_at: '2026-12-02T16:00:00Z', // 16:00Z > 15:00Z even though '16' < '17' lexicographically
            },
          ],
          error: null,
        });
      return chain;
    });
    const pairResult = await hydrateHorsePairsFromDb();
    expect(pairResult).toEqual({ applied: 3, newestFlush: '2026-12-02T16:00:00Z' });
  });
});

describe('GtoPostflopLoader.fetchGtoPostflopSnapshot bounded-concurrency paging', () => {
  it('fails fast without fetching pages when before.count is null', async () => {
    let pageCalls = 0;
    fromMock.mockImplementation(() => ({
      select: (_cols: string, opts?: { count?: string; head?: boolean }) => {
        if (opts?.head) {
          return Promise.resolve({ count: null, error: null });
        }
        const chain: Record<string, unknown> = {};
        const returnChain = () => chain;
        chain.order = returnChain;
        chain.limit = () => ({
          maybeSingle: () =>
            Promise.resolve({ data: { built_at: '2026-12-02T15:00:00.000Z' }, error: null }),
        });
        chain.range = () => {
          pageCalls++;
          return Promise.resolve({ data: [], error: null });
        };
        return chain;
      },
    }));

    await expect(fetchGtoPostflopSnapshot()).rejects.toThrow('gto_postflop_exact_count_unavailable');
    expect(pageCalls).toBe(0);
  });

  it('aborts in-flight workers via AbortSignal and settles all workers before rethrowing on page error', async () => {
    const totalRows = 4_000; // 8 pages of 500
    const seenSignals: AbortSignal[] = [];
    let pagesStarted = 0;
    let settledInFlight = 0;
    let failFirstPage!: () => void;

    fromMock.mockImplementation(() => ({
      select: (_cols: string, opts?: { count?: string; head?: boolean }) => {
        if (opts?.head) {
          return Promise.resolve({ count: totalRows, error: null });
        }
        const chain: Record<string, unknown> = {};
        const returnChain = () => chain;
        chain.order = returnChain;
        chain.limit = () => ({
          maybeSingle: () =>
            Promise.resolve({ data: { built_at: '2026-12-02T15:00:00.000Z' }, error: null }),
        });
        chain.range = (from: number) => {
          const query = {
            abortSignal(signal: AbortSignal) {
              seenSignals.push(signal);
              pagesStarted++;
              return new Promise((resolve, reject) => {
                if (from === 0) {
                  failFirstPage = () => {
                    settledInFlight++;
                    resolve({ data: null, error: { message: 'page_0_timeout' } });
                  };
                  return;
                }
                signal.addEventListener(
                  'abort',
                  () => {
                    settledInFlight++;
                    reject(new Error('aborted'));
                  },
                  { once: true }
                );
              });
            },
          };
          return query;
        };
        return chain;
      },
    }));

    const snapshotPromise = fetchGtoPostflopSnapshot();
    await vi.waitFor(() => {
      expect(pagesStarted).toBe(GTO_POSTFLOP_FETCH_CONCURRENCY);
    });
    failFirstPage();

    await expect(snapshotPromise).rejects.toThrow('page_0_timeout');
    // Every started worker was aborted and settled before rethrow; remaining pages never started.
    expect(seenSignals.every((s) => s.aborted)).toBe(true);
    expect(settledInFlight).toBe(GTO_POSTFLOP_FETCH_CONCURRENCY);
    expect(pagesStarted).toBe(GTO_POSTFLOP_FETCH_CONCURRENCY);
  });
  it('fetches multiple pages concurrently up to GTO_POSTFLOP_FETCH_CONCURRENCY in deterministic order', async () => {
    const totalRows = 2_500; // 5 pages of 500
    let activePageFetches = 0;
    let peakConcurrency = 0;
    const pendingResolvers: Array<() => void> = [];

    fromMock.mockImplementation(() => {
      return {
        select: (_cols: string, opts?: { count?: string; head?: boolean }) => {
          if (opts?.head) {
            return Promise.resolve({ count: totalRows, error: null });
          }
          const chain: Record<string, unknown> = {};
          const returnChain = () => chain;
          chain.order = returnChain;
          chain.limit = () => ({
            maybeSingle: () =>
              Promise.resolve({
                data: { built_at: '2026-12-02T15:00:00.000Z' },
                error: null,
              }),
          });
          chain.range = (from: number, to: number) =>
            new Promise((resolve) => {
              activePageFetches++;
              peakConcurrency = Math.max(peakConcurrency, activePageFetches);
              const count = Math.min(to - from + 1, totalRows - from);
              const pageRows = Array.from({ length: count }, (_, idx) => ({
                street: 'flop',
                game_family: 'nlh',
                position: 'IP',
                depth_bucket: '100bb',
                texture_class: `tex_${from + idx}`,
                facing: 'check',
                hand_matrix: {},
              }));
              pendingResolvers.push(() => {
                activePageFetches--;
                resolve({ data: pageRows, error: null });
              });
            });
          return chain;
        },
      };
    });

    const snapshotPromise = fetchGtoPostflopSnapshot();
    // Wait for bounded concurrency workers to fill up to GTO_POSTFLOP_FETCH_CONCURRENCY (4)
    await vi.waitFor(() => {
      expect(pendingResolvers.length).toBe(GTO_POSTFLOP_FETCH_CONCURRENCY);
    });
    expect(peakConcurrency).toBe(GTO_POSTFLOP_FETCH_CONCURRENCY);

    // Resolve pages out of order (reverse) to prove output ordering is still strictly deterministic!
    while (pendingResolvers.length > 0) {
      const next = pendingResolvers.pop()!;
      next();
      await Promise.resolve();
      await Promise.resolve();
    }

    const snap = await snapshotPromise;
    expect(snap.rows).toHaveLength(totalRows);
    expect(snap.rows[0]!.texture_class).toBe('tex_0');
    expect(snap.rows[500]!.texture_class).toBe('tex_500');
    expect(snap.rows[2_499]!.texture_class).toBe('tex_2499');
    expect(snap.boundary).toEqual({
      count: totalRows,
      latestBuiltAt: '2026-12-02T15:00:00.000Z',
    });
  });
});
