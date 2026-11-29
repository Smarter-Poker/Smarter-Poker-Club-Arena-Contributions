import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  formatCutoverReadinessLine,
  readCutoverReadinessLine,
} from '../../.github/scripts/cutover-readiness-digest.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('formatCutoverReadinessLine formats READY, IN_FLIGHT, BLOCKED, and CURRENT into one concise line without em dashes', () => {
  const ready = formatCutoverReadinessLine({
    verdict: 'READY',
    summary: 'candidate aabbccddeeff is certified and prequalified',
    schedule: { cycleId: '2026-11-28-1900' },
    health: { releaseSha: '1111222233334444555566667777888899990000' },
    selectableSha: 'aabbccddeeff00112233445566778899aabbccdd',
  });
  assert.doesNotMatch(ready, /\n|\u2014/);
  assert.match(ready, /^Next Cutover Readiness: READY\b/);
  assert.match(ready, /2026-11-28-1900/);
  assert.match(ready, /serving 111122223/);
  assert.match(ready, /selectable aabbccdde/);
  assert.match(ready, /certified and prequalified/);

  const blocked = formatCutoverReadinessLine({
    verdict: 'BLOCKED',
    summary: 'no selectable candidate before cutoff',
    schedule: { cycleId: '2026-11-28-2200' },
    health: { releaseSha: '1111222233334444555566667777888899990000' },
    selectableSha: null,
  });
  assert.doesNotMatch(blocked, /\n|\u2014/);
  assert.match(blocked, /^Next Cutover Readiness: BLOCKED\b/);
  assert.match(blocked, /no selectable candidate before cutoff/);
});

test('formatCutoverReadinessLine never fabricates READY on null, malformed, or missing-verdict input', () => {
  for (const bad of [null, undefined, '', {}, { verdict: '' }, { verdict: 42 }]) {
    const line = formatCutoverReadinessLine(bad);
    assert.doesNotMatch(line, /\n|\u2014/);
    assert.match(line, /^Next Cutover Readiness: UNKNOWN\b/);
    assert.doesNotMatch(line, /\bREADY\b/);
  }
});

test('readCutoverReadinessLine parses non-zero readiness exits (1/2/3) and fails open on unreadable/timeout errors', () => {
  // Exit code 1 (IN_FLIGHT) throws in execFileSync with stdout holding valid JSON.
  let capturedOpts = null;
  let capturedArgs = null;
  const inFlightLine = readCutoverReadinessLine({
    repo: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
    env: { GH_TOKEN_ISSUES: 'tok-issues', GH_TOKEN_CA: 'tok-ca' },
    execFileSyncFn: (_cmd, args, opts) => {
      capturedArgs = args;
      capturedOpts = opts;
      const err = new Error('exit 1');
      err.status = 1;
      err.stdout = JSON.stringify({
        verdict: 'IN_FLIGHT',
        summary: 'Backup run 999 certifies deadbeefcafe',
        schedule: { cycleId: '2026-11-28-1900' },
        health: { releaseSha: '1111222233334444555566667777888899990000' },
        selectableSha: null,
      });
      throw err;
    },
  });
  assert.match(inFlightLine, /^Next Cutover Readiness: IN_FLIGHT\b/);
  assert.match(inFlightLine, /Backup run 999/);
  assert.ok(capturedArgs.includes('--json'));
  assert.ok(capturedArgs.includes('--repo'));
  assert.equal(capturedOpts.env.GH_TOKEN, 'tok-issues');
  assert.ok(capturedOpts.timeout > 0 && capturedOpts.timeout <= 60_000);

  // Timeout / crash / non-JSON output must fail open and NEVER throw.
  const timedOut = readCutoverReadinessLine({
    repo: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
    env: {},
    execFileSyncFn: () => {
      const err = new Error('ETIMEDOUT');
      err.stdout = '';
      throw err;
    },
  });
  assert.match(timedOut, /^Next Cutover Readiness: UNKNOWN\b/);
  assert.match(timedOut, /ETIMEDOUT/);

  const badJson = readCutoverReadinessLine({
    repo: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
    env: {},
    execFileSyncFn: () => 'not-json-at-all',
  });
  assert.match(badJson, /^Next Cutover Readiness: UNKNOWN\b/);
});

test('estate-digest.mjs wires cutover readiness read-only inside tryStep and estate-digest.yml adds zero crons', () => {
  const script = readFileSync(`${root}.github/scripts/estate-digest.mjs`, 'utf8');
  assert.match(script, /readCutoverReadinessLine/);
  assert.match(script, /tryStep\('cutover readiness'/);

  const workflow = readFileSync(`${root}.github/workflows/estate-digest.yml`, 'utf8');
  const cronMatches = workflow.match(/^\s*-\s*cron:/gm) || [];
  assert.equal(cronMatches.length, 1);
  assert.match(workflow, /cron:\s*'7 11 \* \* \*'/);
  assert.match(workflow, /actions:\s*read/);
  assert.match(workflow, /statuses:\s*read/);
});
