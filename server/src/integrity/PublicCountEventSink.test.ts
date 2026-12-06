/**
 * Unit + schema + determinism tests for `PublicCountEventSink.ts` and its wiring in
 * `IntegrityFeed.analyzeAsync` (2026-12-05, lane HUD-OPS).
 *
 * Clocks are strictly pinned (zero Date.now / Math.random calls in test source).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { IntegrityFeed } from './IntegrityFeed.js';
import type { HandHistoryRow } from './HandEventAdapter.js';
import { PublicCountReview, type PublicCountReader } from './PublicCountReview.js';
import {
  PLAYER_HUD_INTEGRITY_PUBLISH_COMPILED,
  PLAYER_HUD_INTEGRITY_PUBLISH_SETTING,
  PUBLIC_COUNT_SINK_DEDUPE_MS,
  PUBLIC_COUNT_SINK_FAILURE_COOLDOWN_MS,
  PUBLIC_COUNT_SINK_INSERT_TIMEOUT_MS,
  PUBLIC_COUNT_TRIGGERED_BY,
  PublicCountEventSink,
  playerHudIntegrityPublishFrom,
} from './PublicCountEventSink.js';
import {
  DATA_ACTOR_HEADER,
  SERVICE_DATA_ACTOR,
  currentTournamentDataAuthority,
  dataActorHeaders,
  runWithTournamentDataAuthority,
} from '../services/supabase/dataActorContext.js';
import { ingestAcceptedLightningHandForIntegrity } from '../lightning/LightningHandBackend.js';
import type { AntiCheatEventInsert, IntegrityFlag } from './types.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const CLUB = '44444444-4444-4444-8444-444444444444';
const TABLE = '55555555-5555-4555-8555-555555555555';

const UNIFORM_LIFE = Object.fromEntries(
  ['BTN', 'CO', 'EP', 'SB', 'BB'].flatMap((p) => [
    [`pf.vpip@${p}`, [400, 200] as const],
    [`pf.pfr@${p}`, [400, 200] as const],
  ])
);

function handRow(index: number, players: string[]): HandHistoryRow {
  return {
    id: `hand-${index}`,
    table_id: TABLE,
    club_id: CLUB,
    hand_number: index,
    pot_size: 40,
    started_at: 1_700_000_000_000 + index * 10_000,
    ended_at: 1_700_000_005_000 + index * 10_000,
    players: players.map((userId, i) => ({ user_id: userId, seat: i + 1, stack: 1000 })),
    actions: [],
    winners: [{ user_id: players[0], amount: 40 }],
  };
}

const feeds: IntegrityFeed[] = [];
afterEach(() => {
  for (const f of feeds.splice(0)) f.dispose();
});

describe('PublicCountEventSink', () => {
  it('compiled default of playerHud.integrityPublish is 0 (OFF) and snapshot parser fails closed', () => {
    expect(PLAYER_HUD_INTEGRITY_PUBLISH_SETTING).toBe('playerHud.integrityPublish');
    expect(PLAYER_HUD_INTEGRITY_PUBLISH_COMPILED).toBe(0);
    expect(playerHudIntegrityPublishFrom(null)).toBe(0);
    expect(playerHudIntegrityPublishFrom({})).toBe(0);
    expect(playerHudIntegrityPublishFrom({ values: { 'playerHud.integrityPublish': 0 } })).toBe(0);
    expect(playerHudIntegrityPublishFrom({ values: { 'playerHud.integrityPublish': 2 } })).toBe(0);
    expect(playerHudIntegrityPublishFrom({ values: { 'playerHud.integrityPublish': 1 } })).toBe(1);
  });

  it('does ZERO work unless INTEGRITY_FEED=on AND playerHud.rollout > 0 AND playerHud.integrityPublish === 1', async () => {
    const soloFlag: IntegrityFlag = {
      type: 'play_pattern',
      userIds: [A],
      score: 0.9,
      severity: 'high',
      reasons: [
        { code: 'publicCounts.nlh.uniformity.vpipByPosition', detail: 'uniform', weight: 0.9 },
      ],
      handsAnalyzed: 2000,
      evidence: {},
    };

    const cases: Array<[boolean, 0 | 1 | 2, 0 | 1]> = [
      [false, 2, 1],
      [true, 0, 1],
      [true, 1, 0],
      [true, 2, 0],
    ];

    for (const [feedOn, rollout, publish] of cases) {
      let insertCalls = 0;
      const sink = new PublicCountEventSink({
        feedEnabled: () => feedOn,
        rollout: () => rollout,
        publishSetting: () => publish,
        now: () => 1_800_000_000_000,
        insertEvent: async () => {
          insertCalls += 1;
          return { error: null };
        },
      });
      expect(sink.active()).toBe(false);
      expect(await sink.publish([soloFlag])).toBe(0);
      expect(insertCalls).toBe(0);
      expect(sink.remembered()).toBe(0);
    }
  });

  it('publishes fired public-count solo and pair flags once per 24h per (user_id, event_type, pair_key)', async () => {
    let clock = 1_800_000_000_000;
    const inserted: AntiCheatEventInsert[] = [];
    const sink = new PublicCountEventSink({
      feedEnabled: () => true,
      rollout: () => 2,
      publishSetting: () => 1,
      now: () => clock,
      insertEvent: async (row) => {
        inserted.push(row);
        return { error: null };
      },
    });

    const reader: PublicCountReader = {
      recording: () => true,
      lifetime: (id, family) => {
        if (id === A && family === 'plo5') return { life: { 'pf.3bet': [1090, 80] } };
        if (id === C && family === 'nlh') return { life: UNIFORM_LIFE };
        return null;
      },
      versus: (viewer, opponent, family) =>
        viewer === B && opponent === A && family === 'plo5'
          ? [{ id: 'vs.threeBet', n: 90, hits: 0 }]
          : null,
    };

    const review = new PublicCountReview(reader, {
      now: () => clock,
      yieldTurn: async () => {},
    });
    const feed = new IntegrityFeed({
      analyzeEvery: 1_000_000,
      logger: { warn: () => undefined },
      publicCounts: () => review,
      publicCountSink: () => sink,
    });
    feeds.push(feed);

    // Settlement call (`ingestRow`) never invokes the sink
    feed.ingestRow(handRow(1, [A, B, C]));
    expect(inserted).toHaveLength(0);

    // First background pass inserts one play_pattern_review (C) and one collusion_suspicion (A:B)
    await feed.analyzeAsync();
    expect(inserted).toHaveLength(2);
    expect(inserted.map((r) => r.event_type).sort()).toEqual([
      'collusion_suspicion',
      'play_pattern_review',
    ]);
    for (const row of inserted) {
      expect(row.club_id).toBe(CLUB);
      expect(row.table_id).toBe(TABLE);
      expect(row.triggered_by).toBe(PUBLIC_COUNT_TRIGGERED_BY);
    }

    // Advance 7 hours (> 6h review recheck, < 24h sink dedupe): review fires again, sink suppresses duplicate!
    clock += 7 * 60 * 60_000;
    await feed.analyzeAsync();
    expect(inserted).toHaveLength(2);
    expect(sink.counters.deduplicated).toBe(2);

    // Advance past 24h from first insert: sink publishes once more
    clock += PUBLIC_COUNT_SINK_DEDUPE_MS;
    await feed.analyzeAsync();
    expect(inserted).toHaveLength(4);
  });

  it('never throws on insert errors or rejected promises, and cools down failed keys for 5 minutes', async () => {
    let clock = 1_800_000_000_000;
    let attempts = 0;
    let shouldFail = true;
    const sink = new PublicCountEventSink({
      feedEnabled: () => true,
      rollout: () => 1,
      publishSetting: () => 1,
      now: () => clock,
      insertEvent: async () => {
        attempts += 1;
        if (shouldFail) throw new Error('network down');
        return { error: null };
      },
    });

    const flag: IntegrityFlag = {
      type: 'play_pattern',
      userIds: [A],
      score: 0.85,
      severity: 'high',
      reasons: [
        { code: 'publicCounts.nlh.uniformity.pfrByPosition', detail: 'uniform', weight: 0.85 },
      ],
      handsAnalyzed: 2000,
      evidence: {},
    };

    expect(await sink.publish([flag])).toBe(0);
    expect(attempts).toBe(1);
    expect(sink.counters.errors).toBe(1);

    // Within 5-minute failure cooldown, does not hammer insert
    clock += PUBLIC_COUNT_SINK_FAILURE_COOLDOWN_MS - 1;
    expect(await sink.publish([flag])).toBe(0);
    expect(attempts).toBe(1);

    // After 5-minute cooldown, retries cleanly and succeeds
    shouldFail = false;
    clock += 2;
    expect(await sink.publish([flag])).toBe(1);
    expect(attempts).toBe(2);
  });

  it('inserts only verified anti_cheat_events columns and carries zero player-kind words in code', () => {
    const manifest = JSON.parse(
      readFileSync(join(REPO, 'scripts/ci/supabase-columns-manifest.json'), 'utf8')
    ) as { columns: Record<string, string[]> };
    const allowedColumns = new Set(manifest.columns.anti_cheat_events ?? []);
    for (const col of [
      'event_type',
      'player_id',
      'club_id',
      'table_id',
      'details',
      'triggered_by',
    ]) {
      expect(allowedColumns.has(col), `anti_cheat_events must hold ${col}`).toBe(true);
    }

    const code = readFileSync(join(HERE, 'PublicCountEventSink.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    const forbidden =
      /horse|is_?horse|(^|[^a-z])bots?([^a-z]|$)|[a-z]Bots?([A-Z_]|$)|isHuman|human|simulated|synthetic/i;
    expect(forbidden.test(code)).toBe(false);
  });

  it('binds scheduleAsyncAnalyze and PublicCountEventSink inserts to process root (never leaks tournament authority)', async () => {
    const TOURNAMENT_ID = '66666666-6666-4666-8666-666666666666';
    const LEASE_GEN = '77777777-7777-4777-8777-777777777777';
    const observedReviewActors: Array<string | null> = [];
    const observedInsertActors: Array<string | null> = [];
    const observedAuthorities: Array<unknown> = [];

    const sink = new PublicCountEventSink({
      feedEnabled: () => true,
      rollout: () => 2,
      publishSetting: () => 1,
      now: () => 1_800_000_000_000,
      insertEvent: async (_row, signal) => {
        expect(signal).toBeInstanceOf(AbortSignal);
        observedInsertActors.push(dataActorHeaders().get(DATA_ACTOR_HEADER));
        observedAuthorities.push(currentTournamentDataAuthority());
        return { error: null };
      },
    });

    const reader: PublicCountReader = {
      recording: () => {
        observedReviewActors.push(dataActorHeaders().get(DATA_ACTOR_HEADER));
        observedAuthorities.push(currentTournamentDataAuthority());
        return true;
      },
      lifetime: (id, family) => (id === C && family === 'nlh' ? { life: UNIFORM_LIFE } : null),
      versus: () => null,
    };
    const review = new PublicCountReview(reader, {
      now: () => 1_800_000_000_000,
      yieldTurn: async () => {},
    });

    let doneResolve: (() => void) | null = null;
    const done = new Promise<void>((r) => {
      doneResolve = r;
    });
    const feed = new IntegrityFeed({
      analyzeEvery: 1,
      logger: { warn: () => undefined },
      publicCounts: () => review,
      publicCountSink: () => ({
        active: () => sink.active(),
        publish: async (flags, ctx) => {
          const n = await sink.publish(flags, ctx);
          doneResolve?.();
          return n;
        },
      }),
    });
    feeds.push(feed);

    runWithTournamentDataAuthority(
      { tournamentId: TOURNAMENT_ID, leaseGeneration: LEASE_GEN },
      () => {
        expect(currentTournamentDataAuthority()?.tournamentId).toBe(TOURNAMENT_ID);
        feed.ingestRow(handRow(1, [A, C]));
      }
    );

    await done;
    expect(observedReviewActors.length).toBeGreaterThan(0);
    expect(observedReviewActors.every((a) => a === SERVICE_DATA_ACTOR)).toBe(true);
    expect(observedInsertActors).toEqual([SERVICE_DATA_ACTOR]);
    expect(observedAuthorities.every((a) => a === null)).toBe(true);

    // Direct sink.publish inside tournament authority also strips authority via bindToProcessRoot
    await runWithTournamentDataAuthority(
      { tournamentId: TOURNAMENT_ID, leaseGeneration: LEASE_GEN },
      async () => {
        await sink.publish([
          {
            type: 'play_pattern',
            userIds: [B],
            score: 0.9,
            severity: 'high',
            reasons: [
              {
                code: 'publicCounts.nlh.uniformity.vpipByPosition',
                detail: 'uniform',
                weight: 0.9,
              },
            ],
            handsAnalyzed: 2000,
            evidence: {},
          },
        ]);
      }
    );
    expect(observedInsertActors).toEqual([SERVICE_DATA_ACTOR, SERVICE_DATA_ACTOR]);
    expect(observedAuthorities.every((a) => a === null)).toBe(true);
  });

  it('aborts hung anti_cheat_events inserts at the timeout budget (default 5,000ms) and enters cooldown', async () => {
    expect(PUBLIC_COUNT_SINK_INSERT_TIMEOUT_MS).toBe(5_000);
    let aborted = false;
    const sink = new PublicCountEventSink({
      feedEnabled: () => true,
      rollout: () => 2,
      publishSetting: () => 1,
      now: () => 1_800_000_000_000,
      insertTimeoutMs: 15,
      insertEvent: (_row, signal) =>
        new Promise<{ error: unknown }>(() => {
          signal?.addEventListener(
            'abort',
            () => {
              aborted = true;
            },
            { once: true }
          );
        }),
    });

    const flag: IntegrityFlag = {
      type: 'play_pattern',
      userIds: [A],
      score: 0.9,
      severity: 'high',
      reasons: [
        { code: 'publicCounts.nlh.uniformity.vpipByPosition', detail: 'uniform', weight: 0.9 },
      ],
      handsAnalyzed: 2000,
      evidence: {},
    };

    expect(await sink.publish([flag])).toBe(0);
    expect(aborted).toBe(true);
    expect(sink.counters.errors).toBe(1);
    expect(sink.remembered()).toBe(1);
  });

  it('isolates multi-user pair flags from solo hands in other clubs and prefers non-null clubId', async () => {
    const CLUB_OTHER = '88888888-8888-4888-8888-888888888888';
    const TABLE_OTHER = '99999999-9999-4999-8999-999999999999';
    const D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const inserted: AntiCheatEventInsert[] = [];

    const sink = new PublicCountEventSink({
      feedEnabled: () => true,
      rollout: () => 2,
      publishSetting: () => 1,
      now: () => 1_800_000_000_000,
      insertEvent: async (row) => {
        inserted.push(row);
        return { error: null };
      },
    });

    const reader: PublicCountReader = {
      recording: () => true,
      lifetime: (id, family) => {
        if (id === A && family === 'plo5') return { life: { 'pf.3bet': [1090, 80] } };
        if (id === C && family === 'nlh') return { life: UNIFORM_LIFE };
        return null;
      },
      versus: (viewer, opponent, family) =>
        viewer === B && opponent === A && family === 'plo5'
          ? [{ id: 'vs.threeBet', n: 90, hits: 0 }]
          : null,
    };

    const review = new PublicCountReview(reader, {
      now: () => 1_800_000_000_000,
      yieldTurn: async () => {},
    });
    const feed = new IntegrityFeed({
      analyzeEvery: 1_000_000,
      logger: { warn: () => undefined },
      publicCounts: () => review,
      publicCountSink: () => sink,
    });
    feeds.push(feed);

    // 1. Pair (A, B) shared hand in CLUB, plus a newer shared hand with club_id: null,
    //    followed by A playing solo in CLUB_OTHER with D!
    feed.ingestRow({ ...handRow(1, [A, B]), club_id: CLUB, table_id: TABLE });
    feed.ingestRow({ ...handRow(2, [A, B]), club_id: null, table_id: 'table-null-club' });
    feed.ingestRow({ ...handRow(3, [A, D]), club_id: CLUB_OTHER, table_id: TABLE_OTHER });

    // 2. Solo player C played in CLUB, followed by a newer hand with club_id: null
    feed.ingestRow({ ...handRow(4, [C, D]), club_id: CLUB, table_id: TABLE });
    feed.ingestRow({ ...handRow(5, [C, D]), club_id: null, table_id: 'table-solo-null' });

    await feed.analyzeAsync();
    const pairRow = inserted.find((r) => r.event_type === 'collusion_suspicion');
    const soloRow = inserted.find((r) => r.event_type === 'play_pattern_review');
    expect(pairRow?.club_id).toBe(CLUB);
    expect(pairRow?.table_id).toBe(TABLE);
    expect(soloRow?.club_id).toBe(CLUB);
    expect(soloRow?.table_id).toBe(TABLE);

    // Fallback check: if (A, B) ONLY ever shared club_id: null hands while A played solo in CLUB_OTHER,
    // pair flag falls back to the shared hand (club_id: null), NEVER to CLUB_OTHER!
    const fallbackInserted: AntiCheatEventInsert[] = [];
    const sink2 = new PublicCountEventSink({
      feedEnabled: () => true,
      rollout: () => 2,
      publishSetting: () => 1,
      now: () => 1_800_000_000_000,
      insertEvent: async (row) => {
        fallbackInserted.push(row);
        return { error: null };
      },
    });
    const review2 = new PublicCountReview(reader, {
      now: () => 1_800_000_000_000,
      yieldTurn: async () => {},
    });
    const feed2 = new IntegrityFeed({
      analyzeEvery: 1_000_000,
      logger: { warn: () => undefined },
      publicCounts: () => review2,
      publicCountSink: () => sink2,
    });
    feeds.push(feed2);
    feed2.ingestRow({ ...handRow(10, [A, B]), club_id: null, table_id: 'shared-null-club' });
    feed2.ingestRow({ ...handRow(11, [A, D]), club_id: CLUB_OTHER, table_id: TABLE_OTHER });
    await feed2.analyzeAsync();
    const pairFallback = fallbackInserted.find((r) => r.event_type === 'collusion_suspicion');
    expect(pairFallback?.club_id).toBeNull();
    expect(pairFallback?.table_id).toBe('shared-null-club');
  });

  it('wires accepted Lightning hands into IntegrityFeed when INTEGRITY_FEED=on', () => {
    const prev = process.env.INTEGRITY_FEED;
    try {
      const captured: HandHistoryRow[] = [];
      const mockFeed = { ingestRow: (r: HandHistoryRow) => void captured.push(r) };

      delete process.env.INTEGRITY_FEED;
      ingestAcceptedLightningHandForIntegrity(
        { hand_number: 7, pot_size: 20, players: [{ userId: A, seat: 1, stack: 100 }] },
        'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        TABLE,
        CLUB,
        mockFeed
      );
      expect(captured).toHaveLength(0);

      process.env.INTEGRITY_FEED = 'on';
      ingestAcceptedLightningHandForIntegrity(
        { hand_number: 8, pot_size: 30, players: [{ userId: A, seat: 1, stack: 100 }] },
        'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        TABLE,
        CLUB,
        mockFeed
      );
      expect(captured).toHaveLength(1);
      expect(captured[0]).toMatchObject({
        id: 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        table_id: TABLE,
        club_id: CLUB,
        hand_number: 8,
      });

      const backendSrc = readFileSync(
        join(REPO, 'server/src/lightning/LightningHandBackend.ts'),
        'utf8'
      );
      expect(backendSrc).toContain("process.env.INTEGRITY_FEED === 'on'");
      expect(backendSrc).toContain('ingestAcceptedLightningHandForIntegrity(');
    } finally {
      if (prev === undefined) delete process.env.INTEGRITY_FEED;
      else process.env.INTEGRITY_FEED = prev;
    }
  });
});
