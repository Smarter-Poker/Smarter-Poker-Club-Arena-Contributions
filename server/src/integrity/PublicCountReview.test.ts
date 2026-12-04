/**
 * The public-count review wired into the observe-only integrity feed (2026-12-03, lane INTEGRITY-WIRE;
 * docs/player-hud/INTEGRITY.md). Every reader here is a stand-in: no database, no store, no clock.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { IntegrityFeed, type PublicCountReviewPort } from './IntegrityFeed.js';
import type { HandHistoryRow } from './HandEventAdapter.js';
import { pairKey, scoreCollusionPairs, type PairAccum } from './CollusionDetector.js';
import {
  PUBLIC_COUNT_ACCOUNT_FLAG,
  PUBLIC_COUNT_REASON_PREFIX,
  PUBLIC_COUNT_REVIEW,
  PublicCountReview,
  type PublicCountLifetime,
  type PublicCountReader,
  type PublicCountRow,
} from './PublicCountReview.js';

type Family = 'plo4' | 'plo5' | 'nlh';
type Count = readonly [number, number];

const A = 'acct-0001';
const B = 'acct-0002';
const C = 'acct-0003';

/** A 3-bets B's opens 0 of 90 times, everyone else's 80 of 1,000 (fires: about 1 in 1,816) */
const FIRING_FIELD: Record<string, Count> = { 'pf.3bet': [1090, 80] };
const FIRING_VERSUS: PublicCountRow[] = [{ id: 'vs.threeBet', n: 90, hits: 0 }];
/** too few chances against the partner for any signal */
const THIN_VERSUS: PublicCountRow[] = [{ id: 'vs.threeBet', n: 5, hits: 0 }];
/** five positions of 400 hands, 200 hits each: the one-account signal says review */
const UNIFORM_LIFE: Record<string, Count> = Object.fromEntries(
  ['BTN', 'CO', 'EP', 'SB', 'BB'].flatMap((p) => [
    [`pf.vpip@${p}`, [400, 200] as Count],
    [`pf.pfr@${p}`, [400, 200] as Count],
  ])
);

interface FakeReaderSpec {
  recording?: () => boolean;
  lifetime?: Record<string, Partial<Record<Family, PublicCountLifetime>>>;
  /** key `${viewer}>${opponent}` */
  versus?: Record<string, Partial<Record<Family, PublicCountRow[]>>>;
  throwOn?: 'recording' | 'lifetime' | 'versus';
}

function fakeReader(spec: FakeReaderSpec) {
  const calls = { recording: 0, lifetime: 0, versus: 0 };
  const reader: PublicCountReader = {
    recording: () => {
      calls.recording += 1;
      if (spec.throwOn === 'recording') throw new Error('switch read failed');
      return spec.recording ? spec.recording() : true;
    },
    lifetime: (id, family) => {
      calls.lifetime += 1;
      if (spec.throwOn === 'lifetime') throw new Error('profile read failed');
      return spec.lifetime?.[id]?.[family] ?? null;
    },
    versus: (viewer, opponent, family) => {
      calls.versus += 1;
      if (spec.throwOn === 'versus') throw new Error('versus read failed');
      return spec.versus?.[`${viewer}>${opponent}`]?.[family] ?? null;
    },
  };
  return { reader, calls };
}

/** a reader whose A plays B softly in plo5 (record: viewer B, opponent A) */
function firingSpec(): FakeReaderSpec {
  return {
    lifetime: { [A]: { plo5: { life: FIRING_FIELD } } },
    versus: { [`${B}>${A}`]: { plo5: FIRING_VERSUS } },
  };
}

const immediate = async (): Promise<void> => {};

function row(index: number, players: string[]): HandHistoryRow {
  const at = 1_700_000_000_000 + index * 10_000;
  return {
    id: `hand-${index}`,
    table_id: 'table-1',
    hand_number: index,
    pot_size: 20,
    started_at: new Date(at).toISOString(),
    ended_at: new Date(at + 5_000).toISOString(),
    players: players.map((p, i) => ({ user_id: p, seat_number: i + 1, stack: 1000 })),
    actions: [],
    winners: [{ user_id: players[0], amount: 20 }],
  } as HandHistoryRow;
}

const feeds: IntegrityFeed[] = [];
function feedWith(port: PublicCountReviewPort | null, logs: string[] = []): IntegrityFeed {
  const feed = new IntegrityFeed({
    analyzeEvery: 1_000_000,
    logger: { warn: (m: string) => void logs.push(m) },
    publicCounts: port ? () => port : null,
  });
  feeds.push(feed);
  return feed;
}
afterEach(() => {
  for (const f of feeds.splice(0)) f.dispose();
});

describe('public-count review: wired into the integrity feed', () => {
  it('a pair that fires reaches the feed output as a collusion flag carrying the plain reason', async () => {
    const { reader } = fakeReader(firingSpec());
    const logs: string[] = [];
    const feed = feedWith(new PublicCountReview(reader, { yieldTurn: immediate }), logs);
    // three hands only: far below the detector's own 20 shared hands, so the flag is the review's alone
    for (let i = 0; i < 3; i++) feed.ingestRow(row(i, [A, B]));
    const flags = await feed.analyzeAsync();

    const flag = flags.find((f) => f.type === 'collusion');
    expect(flag).toBeDefined();
    expect(flag!.userIds).toEqual([A, B]);
    const reason = flag!.reasons.find(
      (r) => r.code === `${PUBLIC_COUNT_REASON_PREFIX}plo5.softPlay.threeBet.a`
    );
    expect(reason).toBeDefined();
    expect(reason!.detail).toContain(`Player A = ${A}, Player B = ${B}, game plo5.`);
    expect(reason!.detail.length).toBeGreaterThan(60);
    // the detector's own reasons are not invented for an edge it did not flag
    expect(flag!.reasons.map((r) => r.code)).not.toContain('chip_transfer');
    expect(flag!.score).toBeGreaterThanOrEqual(0.5);
    const edge = (flag!.evidence.edges as Array<Record<string, unknown>>)[0];
    expect(edge.flaggedByThisDetector).toBe(false);
    expect(edge.publicCounts).toBeTruthy();
    // the feed's log line (where an operator reads it) carries the sentence in full, and the coverage
    expect(logs.some((l) => l.includes(reason!.detail))).toBe(true);
    expect(logs.some((l) => l.includes('public-count coverage this pass'))).toBe(true);
  });

  it('a thin pair, and a pair with no record, yield nothing: no flag, no "clear", counted as NOT JUDGED', async () => {
    const { reader } = fakeReader({
      lifetime: { [A]: { plo5: { life: FIRING_FIELD } } },
      versus: { [`${B}>${A}`]: { plo5: THIN_VERSUS } },
    });
    const review = new PublicCountReview(reader, { yieldTurn: immediate });
    const feed = feedWith(review);
    for (let i = 0; i < 3; i++) feed.ingestRow(row(i, [A, B, C]));
    const flags = await feed.analyzeAsync();
    expect(flags).toEqual([]);
    const c = review.lastCoverage()!;
    expect(c.pairsThin).toBe(1); // A-B
    expect(c.pairsNoRecord).toBe(2); // A-C, B-C
    expect(c.pairsQuiet).toBe(0);
    expect(c.pairsFired).toBe(0);
  });

  it('switch off: the feed asks the switch once and reads nothing else', async () => {
    const { reader, calls } = fakeReader({ ...firingSpec(), recording: () => false });
    const review = new PublicCountReview(reader, { yieldTurn: immediate });
    let reviewCalled = 0;
    const port: PublicCountReviewPort = {
      active: () => review.active(),
      review: (p, s) => {
        reviewCalled += 1;
        return review.review(p, s);
      },
    };
    const feed = feedWith(port);
    for (let i = 0; i < 3; i++) feed.ingestRow(row(i, [A, B]));
    expect(await feed.analyzeAsync()).toEqual([]);
    expect(calls.recording).toBe(1);
    expect(calls.lifetime).toBe(0);
    expect(calls.versus).toBe(0);
    expect(reviewCalled).toBe(0);
    expect(review.remembered()).toBe(0);
    // and called directly, the review returns null having read nothing
    expect(await review.review([{ a: A, b: B }])).toBeNull();
    expect(calls.lifetime + calls.versus).toBe(0);
  });

  it('no public-count port (every feed but the engine singleton): analyzeAsync is exactly as before', async () => {
    const feed = feedWith(null);
    for (let i = 0; i < 3; i++) feed.ingestRow(row(i, [A, B]));
    expect(await feed.analyzeAsync()).toEqual(feed.analyze());
  });

  it('a throw anywhere never propagates: reader, review or port', async () => {
    for (const throwOn of ['recording', 'lifetime', 'versus'] as const) {
      const { reader } = fakeReader({ ...firingSpec(), throwOn });
      const review = new PublicCountReview(reader, { yieldTurn: immediate });
      const pass = await review.review([{ a: A, b: B }]);
      if (throwOn === 'recording') expect(pass).toBeNull();
      else expect(pass!.coverage.errors).toBeGreaterThan(0);
      const feed = feedWith(review);
      for (let i = 0; i < 3; i++) feed.ingestRow(row(i, [A, B]));
      await expect(feed.analyzeAsync()).resolves.toEqual([]);
    }
    const throwing: PublicCountReviewPort = {
      active: () => true,
      review: () => Promise.reject(new Error('boom')),
    };
    const feed = feedWith(throwing);
    for (let i = 0; i < 3; i++) feed.ingestRow(row(i, [A, B]));
    await expect(feed.analyzeAsync()).resolves.toEqual([]);
    const throwsActive: PublicCountReviewPort = {
      active: () => {
        throw new Error('boom');
      },
      review: () => Promise.resolve(null),
    };
    const feed2 = feedWith(throwsActive);
    feed2.ingestRow(row(0, [A, B]));
    await expect(feed2.analyzeAsync()).resolves.toEqual([]);
    // ingestRow (the settlement call site) never runs the review at all
    let touched = 0;
    const counting: PublicCountReviewPort = {
      active: () => {
        touched += 1;
        return true;
      },
      review: () => Promise.resolve(null),
    };
    const feed3 = feedWith(counting);
    feed3.ingestRow(row(0, [A, B]));
    expect(touched).toBe(0);
  });

  it('bounded: a pair is evaluated at most once per recheck window, then again after it', async () => {
    let now = 1_000_000;
    const { reader, calls } = fakeReader(firingSpec());
    const review = new PublicCountReview(reader, { yieldTurn: immediate, now: () => now });
    const first = await review.review([{ a: A, b: B }]);
    expect(first!.pairs.size).toBe(1);
    const versusAfterFirst = calls.versus;
    now += PUBLIC_COUNT_REVIEW.recheckMs - 1;
    const second = await review.review([{ a: B, b: A }]);
    expect(second!.pairs.size).toBe(0);
    expect(second!.coverage.pairsNotDue).toBe(1);
    expect(calls.versus).toBe(versusAfterFirst);
    now += 1;
    const third = await review.review([{ a: A, b: B }]);
    expect(third!.pairs.size).toBe(1);
  });

  it('bounded: the per-pass limit defers the rest, and the event loop is yielded every chunk', async () => {
    const { reader } = fakeReader({});
    let yields = 0;
    const review = new PublicCountReview(reader, {
      yieldTurn: async () => {
        yields += 1;
      },
      limits: { maxPairsPerPass: 3, chunk: 2 },
    });
    const pairs = Array.from({ length: 10 }, (_, i) => ({ a: `x-${i}`, b: `y-${i}` }));
    const pass = await review.review(pairs);
    expect(pass!.coverage.pairsLookedAt).toBe(3);
    expect(pass!.coverage.pairsDeferred).toBe(7);
    expect(yields).toBeGreaterThan(0);
  });

  it('the one-account signal reaches the feed as a play_pattern review flag, never as a trust deduction', async () => {
    const { reader } = fakeReader({ lifetime: { [C]: { nlh: { life: UNIFORM_LIFE } } } });
    const feed = feedWith(new PublicCountReview(reader, { yieldTurn: immediate }));
    feed.ingestRow(row(0, [A, C]));
    const flags = await feed.analyzeAsync();
    const solo = flags.filter((f) => f.type === PUBLIC_COUNT_ACCOUNT_FLAG);
    expect(solo).toHaveLength(1);
    expect(solo[0].userIds).toEqual([C]);
    expect(solo[0].reasons[0].code.startsWith(`${PUBLIC_COUNT_REASON_PREFIX}nlh.uniformity.`)).toBe(
      true
    );
  });
});

describe('public-count review: one formula for every account (CLAUDE.md 10.5, 10.8)', () => {
  it('the same counts give the same reasons whatever the two account ids are: no pair is left out', async () => {
    const ids = [
      ['acct-0001', 'acct-0002'],
      ['zz-9', 'aa-1'],
      ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'],
    ];
    const shapes: unknown[] = [];
    for (const [x, y] of ids) {
      const { reader } = fakeReader({
        lifetime: { [x]: { plo5: { life: FIRING_FIELD } } },
        versus: { [`${y}>${x}`]: { plo5: FIRING_VERSUS } },
      });
      const pass = await new PublicCountReview(reader, { yieldTurn: immediate }).review([
        { a: x, b: y },
      ]);
      expect(pass!.pairs.size).toBe(1);
      const r = [...pass!.pairs.values()][0];
      const actor = x < y ? 'a' : 'b';
      shapes.push({
        score: r.score,
        codes: r.reasons.map((q) =>
          q.code.replace(/\.(a|b)$/, (m) => (m === `.${actor}` ? '.ME' : '.OTHER'))
        ),
      });
    }
    expect(shapes[1]).toEqual(shapes[0]);
    expect(shapes[2]).toEqual(shapes[0]);
  });

  it('scoreCollusionPairs flags every reviewed pair, whatever its shared-hand count', () => {
    const pairs = new Map<string, PairAccum>();
    const accum = (a: string, b: string, hands: number): PairAccum => ({
      a,
      b,
      handsTogether: hands,
      flowAtoB: 0,
      flowBtoA: 0,
      foldToAB: 0,
      facedAB: 0,
      foldToBA: 0,
      facedBA: 0,
      headsUpPostflop: 0,
      softPlayHands: 0,
    });
    pairs.set(pairKey(A, B), accum(A, B, 1));
    pairs.set(pairKey(A, C), accum(A, C, 500));
    pairs.set(pairKey(B, C), accum(B, C, 500));
    const reason = { code: `${PUBLIC_COUNT_REASON_PREFIX}x`, detail: 'd', weight: 0.6 };
    const flags = scoreCollusionPairs(pairs, {
      pairReviews: new Map([
        [pairKey(A, B), { score: 0.6, reasons: [reason] }],
        [pairKey(B, C), { score: 0.7, reasons: [reason] }],
      ]),
    });
    expect(flags).toHaveLength(1);
    expect(flags[0].userIds).toEqual([A, B, C]);
    expect(flags[0].score).toBe(0.7);
    // without reviews nothing changes
    expect(scoreCollusionPairs(pairs)).toEqual([]);
  });

  it('the reader takes account ids and a game family only, and no executable token names a kind of player', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const forbidden =
      /horse|is_?horse|(^|[^a-z])bots?([^a-z]|$)|[a-z]Bots?([A-Z_]|$)|isHuman|human|simulated|synthetic/i;
    for (const file of ['PublicCountReview.ts', 'PublicCountSources.ts']) {
      const code = readFileSync(join(here, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(forbidden.test(code), file).toBe(false);
    }
    const src = readFileSync(join(here, 'PublicCountReview.ts'), 'utf8');
    const iface = src.slice(src.indexOf('export interface PublicCountReader'));
    const body = iface.slice(0, iface.indexOf('\n}'));
    expect(body).toMatch(/recording\(\): boolean;/);
    expect(body).toMatch(/lifetime\(accountId: string, family: HudFamily\)/);
    expect(body).toMatch(/versus\(viewerId: string, opponentId: string, family: HudFamily\)/);
  });

  it('observe only: the review and its reader name no database client, write, timer or scheduler', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    for (const file of ['PublicCountReview.ts', 'PublicCountSources.ts']) {
      const code = readFileSync(join(here, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(
        /supabase|\.from\(['"]|\.rpc\(|\.insert\(|\.upsert\(|\.update\(|setInterval|setTimeout|cron|fetch\(/i.test(
          code
        ),
        file
      ).toBe(false);
    }
  });
});
