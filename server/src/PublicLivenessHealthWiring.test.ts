import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameServer } from './GameServer.js';
import { createRouter } from './router.js';
import { mockRes, parseJson } from './handlers/_testHelpers.js';
import type { IncomingMessage } from 'node:http';
import {
  __resetEngineAlerts,
  __setEngineAlertJournal,
  raiseEngineAlert,
} from './services/engineAlerts.js';
import {
  __resetPlayerExperienceTelemetry,
  playerExperienceTelemetry,
} from './observability/PlayerExperienceTelemetry.js';
import { TableStateHub } from './transport/TableStateHub.js';

afterEach(() => {
  vi.restoreAllMocks();
  __resetEngineAlerts();
  __resetPlayerExperienceTelemetry();
});

describe('public progress is bounded inside the real health snapshot', () => {
  it('exposes delivery storage failure without changing gameplay liveness or publishing event payloads', async () => {
    const server = new GameServer();
    const before = server.getStatus();
    __setEngineAlertJournal({
      load: async () => {
        throw new Error('journal read failed');
      },
      save: async () => {},
    });
    await raiseEngineAlert({
      alertname: 'PrivatePayload',
      component: 'test',
      severity: 'warning',
      summary: 'private incident details',
    });
    const after = server.getStatus();
    expect(after.alertDelivery).toMatchObject({
      loaded: false,
      active: 0,
      unpersistedObservations: 1,
      error: 'journal read failed',
      lastAttemptAt: null,
      lastAcknowledgedAt: null,
    });
    expect(after.status).toBe(before.status);
    expect(after.liveness).toBe(before.liveness);
    expect(JSON.stringify(after.alertDelivery)).not.toMatch(
      /PrivatePayload|private incident details/
    );
  });

  it('keeps default probes compact and binds requested tables to the same status snapshot', async () => {
    const server = new GameServer();
    const tableId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const otherId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const progress = {
      tableId,
      gameFormat: 'cash' as const,
      clubId: null,
      seated: 4,
      dealable: 4,
      humans: 0,
      handCount: 42,
      msSinceProgress: 100,
      settlementAgeMs: null,
      loopPhase: 'dealing+100ms',
      paused: false,
      isTournament: false,
    };
    const source = vi
      .spyOn(server as any, 'tableLivenessSnapshot')
      .mockReturnValue([progress, { ...progress, tableId: otherId }]);
    const ordinary = server.getStatus();
    expect(ordinary).not.toHaveProperty('tableLiveness');
    expect(ordinary.tableLivenessSummary.tables).toBe(2);
    expect(ordinary.eventDbBulkhead).toMatchObject({
      open: false,
      totalInFlight: expect.any(Number),
      parkedTotal: expect.any(Number),
      parkTimeoutsTotal: expect.any(Number),
      refusedFullTotal: expect.any(Number),
      events: expect.any(Array),
    });
    source.mockClear();
    const { res, captured } = mockRes();
    await createRouter({ gameServer: server } as never)(
      {
        method: 'GET',
        url: `/health?liveness_table_ids=${tableId}`,
        headers: {},
      } as IncomingMessage,
      res
    );
    const body = parseJson(captured) as any;
    expect(source).toHaveBeenCalledTimes(1);
    expect(body.tableLiveness).toHaveLength(1);
    expect(body.tableLiveness[0]).toMatchObject({ tableId, handCount: 42, msSinceProgress: 100 });
    expect(body.tableLivenessSummary.tables).toBe(2);
    expect(body.version).toBe(ordinary.version);
    expect(body.releaseSha).toBe(ordinary.releaseSha);
    expect(body.liveness).toBe(ordinary.liveness);
    expect(JSON.stringify(body.tableLiveness)).not.toMatch(/isTournament|settlementAgeMs|humans/);
  });

  it('cross-contract law: emits EVERY metric path consumed by scripts/release/post-cutover-baseline-diff.py on /health', async () => {
    const now = Date.UTC(2026, 11, 1, 12, 0, 0);
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const server = new GameServer();

    // Feed real first-party player-experience signals through the production producers:
    // WS connect/close + thaw resumeWaves.startedAt + TableStateHub hand_started.
    playerExperienceTelemetry.recordWsConnected(42.5, now - 1000);
    playerExperienceTelemetry.recordWsConnected(88.0, now - 900);
    playerExperienceTelemetry.recordWsClosed({ code: 1000 }, now - 500);
    playerExperienceTelemetry.observeThawStarted(now - 1200);
    const hub = new TableStateHub();
    hub.emitEvent('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', { type: 'hand_started', hand_number: 1 });

    const { res, captured } = mockRes();
    await createRouter({ gameServer: server } as never)(
      { method: 'GET', url: '/health', headers: {} } as IncomingMessage,
      res
    );
    const body = parseJson(captured) as Record<string, any>;

    // Read the authoritative CONSUMED_HEALTH_METRIC_PATHS directly from post-cutover-baseline-diff.py
    // so adding a new consumer path without a server producer fails this test immediately.
    const repoRoot = resolve(process.cwd(), '..');
    const diffScript = resolve(repoRoot, 'scripts/release/post-cutover-baseline-diff.py');
    const rawPaths = execFileSync(
      'python3',
      [
        '-B',
        '-c',
        'import importlib.util, json, sys; spec = importlib.util.spec_from_file_location("m", sys.argv[1]); mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod); print(json.dumps(mod.CONSUMED_HEALTH_METRIC_PATHS))',
        diffScript,
      ],
      { encoding: 'utf8' }
    );
    const consumedPaths = JSON.parse(rawPaths) as string[][];
    expect(consumedPaths.length).toBeGreaterThanOrEqual(15);

    for (const pathParts of consumedPaths) {
      let cur: any = body;
      for (const key of pathParts) {
        expect(
          cur != null && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, key),
          `missing /health producer path: ${pathParts.join('.')}`
        ).toBe(true);
        cur = cur[key];
      }
    }

    // Verify all three playerExperience fields produce live numeric values once sampled.
    expect(body.playerExperience.reconnectP95Ms).toBeGreaterThan(0);
    expect(body.playerExperience.firstHandAfterThawMs).toBeGreaterThanOrEqual(0);
    expect(body.playerExperience.wsDisconnectRatePct).toBe(0);
  });

  it('keeps GET /health pure read-only so resumeWaves.startedAt cannot overwrite firstHandAfterThawMs after >64 hands evict the first hand', async () => {
    const t0 = Date.UTC(2026, 11, 1, 12, 0, 0);
    vi.spyOn(Date, 'now').mockReturnValue(t0 + 100_000);
    const server = new GameServer();

    // MaintenanceBreak release observes thaw once; first hand deals 1,200 ms later.
    playerExperienceTelemetry.observeThawStarted(t0);
    playerExperienceTelemetry.recordHandDealt(t0 + 1200);
    // Deal 70 subsequent hands (> HAND_DEAL_RING_CAPACITY = 64) to evict the first hand from the ring.
    for (let i = 1; i <= 70; i += 1) {
      playerExperienceTelemetry.recordHandDealt(t0 + 2000 + i * 1000);
    }
    expect(playerExperienceTelemetry.snapshot(t0 + 100_000).firstHandAfterThawMs).toBe(1200);

    // Simulate resumeWaves.startedAt slightly later than breakEndedAtMs.
    const maintenanceBreak = (
      server as unknown as { maintenanceBreak: { snapshot: () => Record<string, unknown> } }
    ).maintenanceBreak;
    const realSnapshot = maintenanceBreak.snapshot.bind(maintenanceBreak);
    vi.spyOn(maintenanceBreak, 'snapshot').mockImplementation(() => ({
      ...realSnapshot(),
      resumeWaves: { startedAt: t0 + 50 },
    }));

    const { res, captured } = mockRes();
    await createRouter({ gameServer: server } as never)(
      { method: 'GET', url: '/health', headers: {} } as IncomingMessage,
      res
    );
    const body = parseJson(captured) as Record<string, any>;

    expect(body.playerExperience.firstHandAfterThawMs).toBe(1200);
  });
});
