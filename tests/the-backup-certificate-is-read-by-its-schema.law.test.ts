/**
 * THE BACKUP CERTIFICATE IS READ BY ITS SCHEMA (2026-12-02, release custody)
 *
 * On 2026-12-02 the 16:00 and 19:00 CST engine cycles kept serving although
 * the Backup host had passed the build both times (runs 46982454325 and
 * 46982442270, verdict "pass", no reasons). The certify step captures the
 * whole host session with 2>&1 and took its LAST LINE as the certificate.
 * #12552 (merged 15:16 CST) pruned the Docker cache after the certificate was
 * printed, so the last line became a log line, the reader answered
 * "installed migrations: Expecting ',' delimiter: line 1 column 6", and the
 * status was written as "Backup Engine refused: see run".
 * #12569 (19:41 CST) moved the prune before the print; this law keeps it there
 * and makes the reader independent of the order.
 *
 * Laws:
 *  1. The certify step takes the last line that carries the certificate
 *     schema, wherever it sits in the session. A session with no such line
 *     keeps the last-line reading, which fails closed as before.
 *  2. cmd_certify writes nothing after it prints the certificate: only the
 *     verdict test follows the print.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const workflow = readFileSync(resolve(ROOT, '.github/workflows/backup-engine.yml'), 'utf8');
const script = readFileSync(resolve(ROOT, 'server/standby/standby-engine.sh'), 'utf8');

const CERT =
  '{"schema": "club-arena-standby-certificate/v1", "sha": "644a1032b74b5ae6b9c2f09cdac3dc836de40221", "verdict": "pass", "reasons": []}';
const PRUNE_LOG =
  '[2026-12-02T23:41:53Z] disk: post-prune removed 0 stale standby image(s) and 0 prestaged ref(s); buildkit cap 4GB';

function extractionLines(): string {
  const lines = workflow
    .split('\n')
    .filter((line) => /> certificate\.json \|\| true\s*$/.test(line));
  return lines.map((line) => line.trim()).join('\n');
}

function extract(session: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'backup-cert-'));
  writeFileSync(join(dir, 'certificate.out'), session);
  const run = spawnSync('bash', ['-c', `set -uo pipefail\n${extractionLines()}\n`], {
    cwd: dir,
    encoding: 'utf8',
  });
  expect(run.status).toBe(0);
  return readFileSync(join(dir, 'certificate.json'), 'utf8').trim();
}

describe('the Backup certificate is read by its schema, not by its position', () => {
  it('the certify step has exactly the schema reading and its last-line fallback', () => {
    const lines = extractionLines().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('club-arena-standby-certificate/v1');
    expect(lines[1].startsWith('[ -s certificate.json ] ||')).toBe(true);
  });

  it('a log line after the certificate does not replace it (2026-12-02, runs 46982454325 and 46982442270)', () => {
    const got = extract(`[2026-12-02T23:41:50Z] certify: ok\n${CERT}\n${PRUNE_LOG}\n`);
    expect(JSON.parse(got)).toMatchObject({
      schema: 'club-arena-standby-certificate/v1',
      verdict: 'pass',
    });
  });

  it('the newest certificate of a session wins', () => {
    const older = CERT.replace('"pass"', '"fail"');
    expect(JSON.parse(extract(`${older}\n${CERT}\n${PRUNE_LOG}\n`)).verdict).toBe('pass');
  });

  it('a session with no certificate keeps the last line, which no reader accepts', () => {
    const got = extract(`[2026-12-02T23:41:50Z] certify: died\n${PRUNE_LOG}\n`);
    expect(got).toBe(PRUNE_LOG);
    expect(() => JSON.parse(got)).toThrow();
  });

  it('the host prints the certificate under the schema the step reads', () => {
    expect(script).toContain('doc = {"schema": "club-arena-standby-certificate/v1",');
    expect(script).toContain('print(json.dumps(doc))');
  });

  it('cmd_certify writes nothing after the certificate', () => {
    const start = script.indexOf('\ncmd_certify() {');
    expect(start).toBeGreaterThan(-1);
    const printed = script.indexOf('print(json.dumps(doc))\nPY\n', start);
    expect(printed).toBeGreaterThan(start);
    const end = script.indexOf('\n}\n', printed);
    const after = script.slice(printed + 'print(json.dumps(doc))\nPY\n'.length, end).trim();
    expect(after).toBe('[ "$verdict" = pass ]');
  });
});
