/**
 * LAW: World Hub web availability and Vercel billing pauses (HTTP 402 /
 * DEPLOYMENT_DISABLED) are probed directly from engine-01 into their own
 * independent textfile, and PagerDeliveryFailing documents HTTP 402 causes
 * (incident e00ab6af, 2026-12-02).
 *
 * Runs the real server/scripts/collect-monitoring-health.sh with a stand-in
 * curl covering: (1) HTTP 402 + x-vercel-error: DEPLOYMENT_DISABLED even when
 * the DB snapshot times out, (2) HTTP 200 healthy, and (3) network transport
 * error failing closed without publishing a fake paused=0.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const SCRIPT = join(ROOT, 'server/scripts/collect-monitoring-health.sh');
const RULES = readFileSync(join(ROOT, 'infra/monitoring/alert-rules.yml'), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'web-pause-probe-'));
const envFile = join(dir, 'engine.env');
writeFileSync(envFile, 'SUPABASE_URL=https://db.invalid\nSUPABASE_SERVICE_ROLE_KEY=test-key\n');

function runCollector(mode: 'paused_402' | 'healthy_200' | 'network_err') {
  const caseDir = join(dir, mode);
  const bin = join(caseDir, 'bin');
  const textfiles = join(caseDir, 'textfile');
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, 'curl'),
    `#!/usr/bin/env bash
case "$*" in
  *127.0.0.1:8080/health*) printf '%s' '{"horseWorkSchedule":{"cashAdmissionContract":"cash-population/v1","policyFingerprint":1}}' ;;
  *fn_lightning_admission_policy*) printf '%s' '[{"fingerprint":10}]' ;;
  *fn_monitoring_health_snapshot*) echo 'timeout' >&2; exit 28 ;;
  *smarter.poker/api/health*)
    hdr=""
    prev=""
    for arg in "$@"; do
      if [ "$prev" = "-D" ]; then hdr="$arg"; fi
      prev="$arg"
    done
    case "${mode}" in
      paused_402)
        [ -n "$hdr" ] && printf 'HTTP/2 402\\r\\nx-vercel-error: DEPLOYMENT_DISABLED\\r\\n' > "$hdr"
        printf '402'
        exit 0
        ;;
      healthy_200)
        [ -n "$hdr" ] && printf 'HTTP/2 200\\r\\ncontent-type: application/json\\r\\n' > "$hdr"
        printf '200'
        exit 0
        ;;
      network_err)
        exit 7
        ;;
    esac
    ;;
  *) exit 7 ;;
esac
`
  );
  chmodSync(join(bin, 'curl'), 0o755);
  const res = spawnSync('bash', [SCRIPT], {
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      ENGINE_ENV_FILE: envFile,
      TEXTFILE_DIR: textfiles,
    },
    encoding: 'utf8',
  });
  return { res, webFile: join(textfiles, 'smarter_poker_web_health.prom') };
}

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('World Hub Vercel pause probe and PagerDeliveryFailing diagnostics', () => {
  it('flags HTTP 402 DEPLOYMENT_DISABLED into its own textfile even when DB snapshot times out', () => {
    const { res, webFile } = runCollector('paused_402');
    expect(res.status).not.toBe(0); // DB snapshot still fails closed
    expect(existsSync(webFile)).toBe(true);
    const out = readFileSync(webFile, 'utf8');
    expect(out).toMatch(/^smarter_poker_web_http_status 402$/m);
    expect(out).toMatch(/^smarter_poker_web_deployment_paused 1$/m);
    expect(out).toMatch(/^smarter_poker_web_health_collect_ok 1$/m);
    expect(out).toMatch(/^smarter_poker_web_health_collected_timestamp_seconds \d+$/m);
  });

  it('publishes paused=0 and status=200 on a healthy response', () => {
    const { webFile } = runCollector('healthy_200');
    const out = readFileSync(webFile, 'utf8');
    expect(out).toMatch(/^smarter_poker_web_http_status 200$/m);
    expect(out).toMatch(/^smarter_poker_web_deployment_paused 0$/m);
    expect(out).toMatch(/^smarter_poker_web_health_collect_ok 1$/m);
  });

  it('fails closed on network transport error: collect_ok=0 and no fake paused=0', () => {
    const { webFile } = runCollector('network_err');
    const out = readFileSync(webFile, 'utf8');
    expect(out).toMatch(/^smarter_poker_web_health_collect_ok 0$/m);
    expect(out).not.toMatch(/^smarter_poker_web_deployment_paused\b/m);
    expect(out).not.toMatch(/^smarter_poker_web_http_status\b/m);
  });

  it('PagerDeliveryFailing explicitly documents HTTP 402 DEPLOYMENT_DISABLED alongside 401/403 and 503', () => {
    const block =
      /- alert: PagerDeliveryFailing\n([\s\S]*?)\n\s+- alert: CriticalEmailDeliveryFailing/.exec(
        RULES
      )?.[1] ?? '';
    expect(block).toContain('HTTP 402');
    expect(block).toContain('DEPLOYMENT_DISABLED');
    expect(block).toContain('vercel.com/smarter-poker/~/settings/invoices');
  });

  it('VercelDeploymentFailed alerts critically on smarter_poker_web_deployment_paused == 1 and routes to email-critical', () => {
    const block =
      /- alert: VercelDeploymentFailed\n([\s\S]*?)\n\s+- name: monitoring-canary/.exec(
        RULES
      )?.[1] ?? '';
    expect(block).toContain('smarter_poker_web_deployment_paused == 1');
    expect(block).toContain('for: 2m');
    expect(block).toContain('severity: critical');
    expect(block).toContain('component: web');
    expect(block).toContain('reason: deployment_paused');
    expect(block).toContain('vercel.com/smarter-poker/~/settings/invoices');

    const alertmanager = readFileSync(join(ROOT, 'infra/monitoring/alertmanager.yml'), 'utf8');
    expect(alertmanager).toMatch(/severity="critical"[\s\S]*?receiver:\s*email-critical/);
  });
});
