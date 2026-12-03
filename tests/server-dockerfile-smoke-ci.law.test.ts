/**
 * LAW: server/Dockerfile builds and loads its native hist215 addon on every
 * server-touching pull request (shift-left Docker & native smoke check).
 *
 * Ensures a Dockerfile, native N-API (`public_hist215_wtl.cc` /
 * `legacy-census.cc`), or compiled runtime packaging defect is caught before
 * merge instead of failing post-merge during Engine release prequalification.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');

describe('server/Dockerfile shift-left build and hist215 native smoke check', () => {
  it('exists as a valid shell script with offline container smoke assertions', () => {
    const scriptPath = join(ROOT, 'scripts/ci/server-dockerfile-smoke.sh');
    expect(existsSync(scriptPath)).toBe(true);
    const bashCheck = spawnSync('bash', ['-n', scriptPath], { encoding: 'utf8' });
    expect(bashCheck.status, bashCheck.stderr).toBe(0);
    const src = readFileSync(scriptPath, 'utf8');
    expect(src).toContain('--network=none');
    expect(src).toContain('public_hist215_wtl.node');
    expect(src).toContain('exactRootWTL');
    expect(src).toContain('legacy-census.node');
    expect(src).toContain('server/Dockerfile');
    expect(src).toContain('--cache-from');
    expect(src).toContain('--cache-to');
  });

  it('runs on server-touching PRs in ci.yml with fail-closed server aggregate gating', () => {
    const ci = parse(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8'));
    const job = ci.jobs.server_dockerfile_smoke;
    expect(job, 'server_dockerfile_smoke job missing from ci.yml').toBeTruthy();
    expect(job.needs).toBe('changes');
    expect(job['continue-on-error']).toBeUndefined();
    expect(job.if).toContain('!cancelled()');
    expect(job.if).toContain("needs.changes.outputs.head_current != 'false'");
    expect(job.if).toContain("needs.changes.result != 'success'");
    expect(job.if).toContain("needs.changes.outputs.server == 'true'");
    expect(job.permissions).toEqual({ contents: 'read' });
    expect(job['timeout-minutes']).toBeGreaterThanOrEqual(10);

    const smokeStep = job.steps.find(
      (s: { run?: string }) =>
        typeof s.run === 'string' && s.run.includes('bash scripts/ci/server-dockerfile-smoke.sh')
    );
    expect(smokeStep, 'server-dockerfile-smoke.sh step missing').toBeTruthy();
    expect(smokeStep['continue-on-error']).toBeUndefined();

    // Required Server Engine rollup must depend on server_dockerfile_smoke and fail closed.
    expect(ci.jobs.server.needs).toContain('server_dockerfile_smoke');
    const gate = ci.jobs.server.steps.find(
      (s: { env?: Record<string, string> }) =>
        s.env?.DOCKER_SMOKE_RESULT === '${{ needs.server_dockerfile_smoke.result }}'
    );
    expect(gate, 'server aggregate gate for server_dockerfile_smoke missing').toBeTruthy();
    expect(gate.run).toContain('exit 1');
  });

  it('uses a true multi-stage builder so devDependencies never enter final runtime layers', () => {
    const dockerfile = readFileSync(join(ROOT, 'server/Dockerfile'), 'utf8');
    const fromMatches = [
      ...dockerfile.matchAll(/^FROM\s+node:22-slim@sha256:[0-9a-f]{64}(?:\s+AS\s+([\w-]+))?$/gm),
    ];
    expect(fromMatches.length).toBeGreaterThanOrEqual(3);
    const stageNames = fromMatches.map((m) => m[1] ?? '<runtime>');
    expect(stageNames).toContain('public-hist215-native');
    expect(stageNames).toContain('builder');
    expect(stageNames[stageNames.length - 1]).toBe('<runtime>');

    const lastFrom = fromMatches[fromMatches.length - 1]!;
    const runtimeStage = dockerfile.slice(lastFrom.index!);
    const builderStart = dockerfile.indexOf('AS builder');
    const builderStage = dockerfile.slice(builderStart, lastFrom.index!);

    // Builder stage owns devDependencies + TypeScript emit.
    expect(builderStage).toContain('npm ci --include=dev');
    expect(builderStage).toContain('tsc --project tsconfig.emit.json');

    // Final runtime stage installs production deps directly, never devDependencies,
    // restores the committed lockfile after prune, copies dist + native addons +
    // hashed policy sources + release-evidence, and verifies policy sources ship.
    expect(runtimeStage).toContain('npm ci --omit=dev');
    expect(runtimeStage).not.toContain('npm ci --include=dev');
    expect(runtimeStage).toContain('rm -rf /root/.npm');
    expect(runtimeStage).toContain('COPY --from=builder /app/dist ./dist');
    expect(runtimeStage).toContain('COPY src/ ./src/');
    expect(runtimeStage).toContain('public_hist215_wtl.node');
    expect(runtimeStage).toContain('legacy-census/');
    expect(runtimeStage).toContain('COPY release-evidence/ ./release-evidence/');
    expect(runtimeStage).toContain('RUN node dist/engine/horsePolicySourcesShippedMain.js');
    expect(runtimeStage.indexOf('COPY package-lock.json ./')).toBeGreaterThan(
      runtimeStage.indexOf('npm prune --omit=dev')
    );
  });

  it('HEALTHCHECK honors INTERNAL_LIVENESS_PORT=0|off|false|none by probing /health on PORT instead of PORT+10000', async () => {
    const dockerfile = readFileSync(join(ROOT, 'server/Dockerfile'), 'utf8');
    const hcMatch = dockerfile.match(/HEALTHCHECK[^\n]*\\\n\s*CMD node -e "([^"]+)"/);
    expect(hcMatch, 'HEALTHCHECK CMD node -e script missing from server/Dockerfile').toBeTruthy();
    const healthcheckJs = hcMatch![1];

    // Helper that runs the verbatim Dockerfile HEALTHCHECK script in a child Node
    // process with synthetic /proc/1/stat + /proc/uptime past the 300s boot grace.
    // Must be async so the parent event loop remains free to answer loopback HTTP.
    const runProbe = (
      env: Record<string, string | undefined>,
      procAgeSeconds = 400
    ): Promise<{ status: number | null; stdout: string; stderr: string }> =>
      new Promise((resolveDone, rejectDone) => {
        const shim = `
          (() => {
            const _fs = require('fs');
            const origReadFileSync = _fs.readFileSync.bind(_fs);
            _fs.readFileSync = (p, ...args) => {
              if (p === '/proc/1/stat') return '1 (node) S ' + Array(19).fill('0').join(' ') + ' 1000';
              if (p === '/proc/uptime') return '${10 + procAgeSeconds}.00 0.00';
              return origReadFileSync(p, ...args);
            };
          })();
          ${healthcheckJs}
        `;
        const cleanEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH };
        for (const [k, v] of Object.entries(env)) {
          if (v !== undefined) cleanEnv[k] = v;
        }
        const child = spawn(process.execPath, ['-e', shim], { env: cleanEnv });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => {
          stdout += String(chunk);
        });
        child.stderr.on('data', (chunk) => {
          stderr += String(chunk);
        });
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          rejectDone(new Error(`HEALTHCHECK probe timed out: ${stderr}`));
        }, 10000);
        child.on('error', (err) => {
          clearTimeout(timer);
          rejectDone(err);
        });
        child.on('close', (status) => {
          clearTimeout(timer);
          resolveDone({ status, stdout, stderr });
        });
      });

    let verdict: { running: boolean; liveness: string } = { running: true, liveness: 'ok' };
    const seenPaths: string[] = [];
    const mainServer = createServer((req, res) => {
      seenPaths.push(req.url ?? '');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(verdict));
    });
    const livezPaths: string[] = [];
    const livezServer = createServer((req, res) => {
      livezPaths.push(req.url ?? '');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(verdict));
    });

    await new Promise<void>((resolveListen) => mainServer.listen(0, '127.0.0.1', resolveListen));
    await new Promise<void>((resolveListen) => livezServer.listen(0, '127.0.0.1', resolveListen));
    try {
      const mainPort = (mainServer.address() as AddressInfo).port;
      const livezPort = (livezServer.address() as AddressInfo).port;

      // Explicit disable tokens (matching createInternalLivenessServer.ts + none) probe 127.0.0.1:${PORT}/health,
      // never a non-existent PORT+10000 /livez endpoint.
      for (const disabledValue of ['0', 'off', 'false', 'none', ' OFF ', 'False']) {
        seenPaths.length = 0;
        verdict = { running: true, liveness: 'ok' };
        const okRes = await runProbe({
          PORT: String(mainPort),
          INTERNAL_LIVENESS_PORT: disabledValue,
        });
        expect(okRes.status, `disabled=${disabledValue}: ${okRes.stderr}`).toBe(0);
        expect(seenPaths).toEqual(['/health']);
      }

      // Standby liveness passes; dead or running=false fails closed.
      verdict = { running: true, liveness: 'standby' };
      expect((await runProbe({ PORT: String(mainPort), INTERNAL_LIVENESS_PORT: '0' })).status).toBe(
        0
      );

      verdict = { running: true, liveness: 'dead' };
      expect(
        (await runProbe({ PORT: String(mainPort), INTERNAL_LIVENESS_PORT: 'off' })).status
      ).toBe(1);

      verdict = { running: false, liveness: 'ok' };
      expect(
        (await runProbe({ PORT: String(mainPort), INTERNAL_LIVENESS_PORT: 'false' })).status
      ).toBe(1);

      // Explicit custom INTERNAL_LIVENESS_PORT still probes /livez, not /health.
      seenPaths.length = 0;
      livezPaths.length = 0;
      verdict = { running: true, liveness: 'ok' };
      const livezRes = await runProbe({
        PORT: String(mainPort),
        INTERNAL_LIVENESS_PORT: String(livezPort),
      });
      expect(livezRes.status, livezRes.stderr).toBe(0);
      expect(livezPaths).toEqual(['/livez']);
      expect(seenPaths).toEqual([]);

      // Unset INTERNAL_LIVENESS_PORT resolves PORT+10000 on /livez (verified via fetch capture).
      const captureUrl = (env: Record<string, string | undefined>) => {
        const shim = `
          (() => {
            const _fs = require('fs');
            const origReadFileSync = _fs.readFileSync.bind(_fs);
            _fs.readFileSync = (p, ...args) => {
              if (p === '/proc/1/stat') return '1 (node) S ' + Array(19).fill('0').join(' ') + ' 1000';
              if (p === '/proc/uptime') return '410.00 0.00';
              return origReadFileSync(p, ...args);
            };
          })();
          globalThis.fetch = async (url) => {
            console.log('PROBE_URL=' + url);
            return { json: async () => ({ running: true, liveness: 'ok' }) };
          };
          ${healthcheckJs}
        `;
        const cleanEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH };
        for (const [k, v] of Object.entries(env)) {
          if (v !== undefined) cleanEnv[k] = v;
        }
        const res = spawnSync(process.execPath, ['-e', shim], {
          env: cleanEnv,
          encoding: 'utf8',
          timeout: 10000,
        });
        expect(res.status, res.stderr).toBe(0);
        return res.stdout.trim();
      };

      expect(captureUrl({ PORT: '8080' })).toBe('PROBE_URL=http://127.0.0.1:18080/livez');
      expect(captureUrl({ PORT: '8081', INTERNAL_LIVENESS_PORT: '' })).toBe(
        'PROBE_URL=http://127.0.0.1:18081/livez'
      );
      expect(captureUrl({ PORT: '8080', INTERNAL_LIVENESS_PORT: '8080' })).toBe(
        'PROBE_URL=http://127.0.0.1:18080/livez'
      );
      expect(captureUrl({ PORT: '60000' })).toBe('PROBE_URL=http://127.0.0.1:50000/livez');
      expect(captureUrl({ PORT: '8080', INTERNAL_LIVENESS_PORT: '0' })).toBe(
        'PROBE_URL=http://127.0.0.1:8080/health'
      );
      expect(captureUrl({ PORT: '8081', INTERNAL_LIVENESS_PORT: 'none' })).toBe(
        'PROBE_URL=http://127.0.0.1:8081/health'
      );
    } finally {
      await new Promise<void>((resolveClose) => mainServer.close(() => resolveClose()));
      await new Promise<void>((resolveClose) => livezServer.close(() => resolveClose()));
    }
  });
});
