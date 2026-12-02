import { execFileSync } from 'node:child_process';
import { createServer, get as httpGet } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createHealthExporterServer,
  renderHealthMetrics,
} from '../infra/monitoring/engine-health-exporter.mjs';

function fetchLoopbackText(url: string): Promise<{ status: number; text: string }> {
  return new Promise((res, rej) => {
    const req = httpGet(url, (resp) => {
      let body = '';
      resp.setEncoding('utf8');
      resp.on('data', (chunk) => {
        body += chunk;
      });
      resp.on('end', () => res({ status: resp.statusCode ?? 0, text: body }));
    });
    req.on('error', rej);
    req.setTimeout(3000, () => req.destroy(new Error('loopback request timeout')));
  });
}

const ROOT = resolve(__dirname, '..');
const MON = resolve(ROOT, 'infra/monitoring');

const serversToClose: Array<ReturnType<typeof createServer>> = [];

afterEach(async () => {
  while (serversToClose.length > 0) {
    const srv = serversToClose.pop()!;
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

describe('Wave D-G /health telemetry exporter, alert rules, Grafana panels, and drift guard', () => {
  it('renders live playerExperience and bootPhases.dealerReadyMs gauges without fabricating zeros for null', () => {
    const live = renderHealthMetrics(
      {
        playerExperience: {
          reconnectP95Ms: 142.5,
          firstHandAfterThawMs: 2810,
          wsDisconnectRatePct: 1.25,
        },
        bootPhases: {
          dealerReadyMs: 18450,
        },
      },
      true
    );
    expect(live).toContain('poker_health_exporter_scrape_ok 1');
    expect(live).toContain('poker_player_experience_reconnect_p95_ms 142.5');
    expect(live).toContain('poker_player_experience_first_hand_after_thaw_ms 2810');
    expect(live).toContain('poker_player_experience_ws_disconnect_rate_pct 1.25');
    expect(live).toContain('poker_boot_dealer_ready_ms 18450');

    const preSample = renderHealthMetrics(
      {
        playerExperience: {
          reconnectP95Ms: null,
          firstHandAfterThawMs: null,
          wsDisconnectRatePct: null,
        },
        bootPhases: {
          dealerReadyMs: null,
        },
      },
      true
    );
    expect(preSample).toContain('poker_health_exporter_scrape_ok 1');
    expect(preSample).toContain('poker_player_experience_reconnect_p95_ms -1');
    expect(preSample).toContain('poker_player_experience_first_hand_after_thaw_ms -1');
    expect(preSample).toContain('poker_player_experience_ws_disconnect_rate_pct -1');
    expect(preSample).toContain('poker_boot_dealer_ready_ms -1');

    const failed = renderHealthMetrics(null, false);
    expect(failed).toContain('poker_health_exporter_scrape_ok 0');
    expect(failed).toContain('poker_boot_dealer_ready_ms -1');
  });

  it('serves live Prometheus exposition over loopback HTTP and degrades cleanly on upstream 503', async () => {
    let status = 200;
    let payload: unknown = {
      playerExperience: {
        reconnectP95Ms: 87,
        firstHandAfterThawMs: 1950,
        wsDisconnectRatePct: 0.4,
      },
      bootPhases: {
        dealerReadyMs: 22100,
      },
    };
    const fakeHealth = createServer((_req, res) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
    fakeHealth.listen(0, '127.0.0.1');
    await once(fakeHealth, 'listening');
    serversToClose.push(fakeHealth);
    const healthPort = (fakeHealth.address() as { port: number }).port;

    const exporter = createHealthExporterServer({
      healthUrl: `http://127.0.0.1:${healthPort}/health`,
      timeoutMs: 2000,
    });
    exporter.listen(0, '127.0.0.1');
    await once(exporter, 'listening');
    serversToClose.push(exporter);
    const expPort = (exporter.address() as { port: number }).port;

    const okRes = await fetchLoopbackText(`http://127.0.0.1:${expPort}/metrics`);
    expect(okRes.status).toBe(200);
    const okText = okRes.text;
    expect(okText).toContain('poker_health_exporter_scrape_ok 1');
    expect(okText).toContain('poker_player_experience_reconnect_p95_ms 87');
    expect(okText).toContain('poker_player_experience_first_hand_after_thaw_ms 1950');
    expect(okText).toContain('poker_player_experience_ws_disconnect_rate_pct 0.4');
    expect(okText).toContain('poker_boot_dealer_ready_ms 22100');

    status = 503;
    payload = { error: 'unavailable' };
    const errRes = await fetchLoopbackText(`http://127.0.0.1:${expPort}/metrics`);
    expect(errRes.status).toBe(200);
    const errText = errRes.text;
    expect(errText).toContain('poker_health_exporter_scrape_ok 0');
    expect(errText).toContain('poker_player_experience_reconnect_p95_ms -1');
    expect(errText).toContain('poker_boot_dealer_ready_ms -1');
  });

  it('wires alert rules, Grafana panels, compose service, deploy symlinks, and prometheus scrape parity', () => {
    const alertRules = readFileSync(resolve(MON, 'alert-rules.yml'), 'utf8');
    for (const alertName of [
      'HostDiskNearlyFull',
      'ClusterHostDiskCritical',
      'ClusterHostInodeNearlyFull',
      'ClubArenaFleetReconnectP95High',
      'ClubArenaFleetWsDisconnectRateHigh',
      'EngineReleaseFirstHandAfterThawSlow',
      'EngineReleaseBootDealerReadySlow',
    ]) {
      expect(alertRules, `missing alert ${alertName}`).toContain(`- alert: ${alertName}`);
    }
    expect(alertRules).toContain('node_filesystem_files_free');
    expect(alertRules).toContain('node_filesystem_files{');

    const dashboard = JSON.parse(
      readFileSync(resolve(MON, 'grafana-dashboards/poker-engine.json'), 'utf8')
    );
    expect(Array.isArray(dashboard.panels)).toBe(true);
    const ids = dashboard.panels.map((p: { id: number }) => p.id);
    expect(new Set(ids).size).toBe(ids.length);

    const allExprs = dashboard.panels
      .flatMap((p: { targets?: Array<{ expr?: string }> }) => p.targets ?? [])
      .map((t: { expr?: string }) => t.expr ?? '')
      .join('\n');
    for (const metric of [
      'poker_player_experience_reconnect_p95_ms',
      'poker_player_experience_first_hand_after_thaw_ms',
      'poker_player_experience_ws_disconnect_rate_pct',
      'poker_boot_dealer_ready_ms',
      'node_filesystem_avail_bytes',
      'node_filesystem_size_bytes',
      'node_filesystem_files_free',
      'node_filesystem_files',
    ]) {
      expect(allExprs, `missing Grafana panel metric ${metric}`).toContain(metric);
    }

    const promMain = readFileSync(resolve(MON, 'prometheus.yml'), 'utf8');
    const promEngine01 = readFileSync(resolve(MON, 'engine-01/prometheus.yml'), 'utf8');
    const compose = readFileSync(resolve(MON, 'docker-compose.yml'), 'utf8');
    const deploy = readFileSync(resolve(MON, 'deploy.sh'), 'utf8');

    for (const cfg of [promMain, promEngine01]) {
      expect(cfg).toContain('- job_name: engine_health_exporter');
      expect(cfg).toContain('engine-health-exporter:9108');
    }
    expect(compose).toContain('engine-health-exporter:');
    expect(compose).toContain('./engine-health-exporter.mjs:/app/engine-health-exporter.mjs:ro');
    expect(deploy).toContain('engine-health-exporter.mjs');
    expect(existsSync(resolve(MON, 'engine-health-exporter.mjs'))).toBe(true);
  });

  it('passes check-monitoring-drift.mjs with zero broken mounts, missing producers, or dangling runbooks', () => {
    const out = execFileSync(
      process.execPath,
      [resolve(ROOT, 'scripts/ci/check-monitoring-drift.mjs')],
      {
        cwd: ROOT,
        encoding: 'utf8',
      }
    );
    expect(out).toContain('OK:');
  });
});
