import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  DAILY_START_HOUR,
  DEFAULT_TYPICAL_CYCLE_MINUTES,
  NEXT_CYCLE_THRESHOLD_MINUTES,
  THIS_CYCLE_THRESHOLD_MINUTES,
  computeCutoverWindowEta,
  formatCutoverEtaMarkdown,
  loadStartHours,
} from '../../scripts/ci/cutover-window-eta.mjs';

const ROOT = resolve(__dirname, '../..');
const SCRIPT = resolve(ROOT, 'scripts/ci/cutover-window-eta.mjs');
const WORKFLOW = resolve(ROOT, '.github/workflows/cutover-eta-advisory.yml');

describe('cutover-window-eta advisory calculation', () => {
  it('classifies >= 55m before the next :30 America/Chicago cutoff as THIS CYCLE', () => {
    // 2026-12-01 10:35 CST (16:35Z) -> next cutoff is 12:30 CST (18:30Z) = 115m left -> THIS CYCLE
    const eta = computeCutoverWindowEta(Date.parse('2026-12-01T16:35:00Z'));
    expect(eta.status).toBe('THIS CYCLE');
    expect(eta.minutesUntilCutoff).toBe(115);
    expect(eta.nextCutoffChicago).toBe('2026-12-01 12:30 America/Chicago');
    expect(eta.targetCycleChicago).toBe('2026-12-01 13:00 America/Chicago');
    expect(eta.typicalCycleMinutes).toBe(DEFAULT_TYPICAL_CYCLE_MINUTES);

    // Exact boundary: 55m left (11:35 CST = 17:35Z) -> THIS CYCLE
    const exactBoundary = computeCutoverWindowEta(Date.parse('2026-12-01T17:35:00Z'));
    expect(exactBoundary.minutesUntilCutoff).toBe(THIS_CYCLE_THRESHOLD_MINUTES);
    expect(exactBoundary.status).toBe('THIS CYCLE');
  });

  it('classifies 40m to <55m before cutoff as TIGHT', () => {
    // 11:45 CST (17:45Z) -> 45m until 12:30 CST -> TIGHT
    const mid = computeCutoverWindowEta(Date.parse('2026-12-01T17:45:00Z'));
    expect(mid.minutesUntilCutoff).toBe(45);
    expect(mid.status).toBe('TIGHT');

    // Exact lower boundary: 40m left (11:50 CST = 17:50Z) -> TIGHT
    const lower = computeCutoverWindowEta(Date.parse('2026-12-01T17:50:00Z'));
    expect(lower.minutesUntilCutoff).toBe(NEXT_CYCLE_THRESHOLD_MINUTES);
    expect(lower.status).toBe('TIGHT');

    // Upper side of TIGHT: 54m left (11:36 CST = 17:36Z) -> TIGHT
    const upper = computeCutoverWindowEta(Date.parse('2026-12-01T17:36:00Z'));
    expect(upper.minutesUntilCutoff).toBe(54);
    expect(upper.status).toBe('TIGHT');
  });

  it('classifies < 40m before cutoff as NEXT CYCLE and names the following cycle', () => {
    // 11:51 CST (17:51Z) -> 39m until 12:30 CST -> NEXT CYCLE (following cycle 16:00 CST)
    const eta = computeCutoverWindowEta(Date.parse('2026-12-01T17:51:00Z'));
    expect(eta.minutesUntilCutoff).toBe(39);
    expect(eta.status).toBe('NEXT CYCLE');
    expect(eta.nextCutoffChicago).toBe('2026-12-01 12:30 America/Chicago');
    expect(eta.followingCycleChicago).toBe('2026-12-01 16:00 America/Chicago');

    // Right after 12:30 CST cutoff (12:35 CST = 18:35Z) -> next cutoff is 15:30 CST (175m) -> THIS CYCLE
    const afterCutoff = computeCutoverWindowEta(Date.parse('2026-12-01T18:35:00Z'));
    expect(afterCutoff.minutesUntilCutoff).toBe(175);
    expect(afterCutoff.status).toBe('THIS CYCLE');
    expect(afterCutoff.nextCutoffChicago).toBe('2026-12-01 15:30 America/Chicago');
    expect(afterCutoff.targetCycleChicago).toBe('2026-12-01 16:00 America/Chicago');
  });

  it('handles CDT (summer UTC-5) and midnight rollover accurately', () => {
    // 2026-07-15 11:45 CDT (16:45Z, UTC-5) -> 45m until 12:30 CDT (17:30Z) -> TIGHT
    const summer = computeCutoverWindowEta(Date.parse('2026-07-15T16:45:00Z'));
    expect(summer.minutesUntilCutoff).toBe(45);
    expect(summer.status).toBe('TIGHT');
    expect(summer.nextCutoffChicago).toBe('2026-07-15 12:30 America/Chicago');
    expect(summer.targetCycleChicago).toBe('2026-07-15 13:00 America/Chicago');

    // Midnight rollover: 2026-12-01 22:10 CST (2026-12-02T04:10Z) -> next cutoff is 2026-12-02 00:30 CST (140m)
    const lateNight = computeCutoverWindowEta(Date.parse('2026-12-02T04:10:00Z'));
    expect(lateNight.minutesUntilCutoff).toBe(140);
    expect(lateNight.status).toBe('THIS CYCLE');
    expect(lateNight.nextCutoffChicago).toBe('2026-12-02 00:30 America/Chicago');
    expect(lateNight.targetCycleChicago).toBe('2026-12-02 01:00 America/Chicago');
  });

  it('resolves Fall-Back DST (2026-11-01) ambiguous 01:00 to the FIRST occurrence (CDT) and handles Spring-Forward (2026-03-08)', () => {
    // 2026-11-01 00:15 CDT = 05:15Z. First 01:00 CDT is 06:00Z -> cutoff is 00:30 CDT (05:30Z) = 15m -> NEXT CYCLE!
    // The second 01:00 CST (07:00Z) MUST be skipped so following cycle is 04:00 CST (10:00Z, cutoff 03:30 CST).
    const fallBack = computeCutoverWindowEta(Date.parse('2026-11-01T05:15:00Z'));
    expect(fallBack.minutesUntilCutoff).toBe(15);
    expect(fallBack.status).toBe('NEXT CYCLE');
    expect(fallBack.nextCutoffChicago).toBe('2026-11-01 00:30 America/Chicago');
    expect(fallBack.nextCutoffUtc).toBe('2026-11-01T05:30:00.000Z');
    expect(fallBack.targetCycleChicago).toBe('2026-11-01 01:00 America/Chicago');
    expect(fallBack.followingCycleChicago).toBe('2026-11-01 04:00 America/Chicago');
    expect(fallBack.followingCutoffChicago).toBe('2026-11-01 03:30 America/Chicago');

    // After 00:30 CDT cutoff (00:45 CDT = 05:45Z), MUST NOT treat 01:00 CST as another slot;
    // next cutoff is 03:30 CST (09:30Z) = 225m -> THIS CYCLE targeting 04:00 CST.
    const afterFirstCutoff = computeCutoverWindowEta(Date.parse('2026-11-01T05:45:00Z'));
    expect(afterFirstCutoff.minutesUntilCutoff).toBe(225);
    expect(afterFirstCutoff.status).toBe('THIS CYCLE');
    expect(afterFirstCutoff.nextCutoffChicago).toBe('2026-11-01 03:30 America/Chicago');
    expect(afterFirstCutoff.targetCycleChicago).toBe('2026-11-01 04:00 America/Chicago');

    // Spring-Forward 2026-03-08 01:45 CST = 07:45Z (02:00 does not exist -> 03:00 CDT is 08:00Z).
    // Next cycle is 04:00 CDT (09:00Z) -> cutoff 03:30 CDT (08:30Z) = 45m -> TIGHT.
    const springForward = computeCutoverWindowEta(Date.parse('2026-03-08T07:45:00Z'));
    expect(springForward.minutesUntilCutoff).toBe(45);
    expect(springForward.status).toBe('TIGHT');
    expect(springForward.nextCutoffChicago).toBe('2026-03-08 03:30 America/Chicago');
    expect(springForward.targetCycleChicago).toBe('2026-03-08 04:00 America/Chicago');
  });

  it('honors frequency: "daily" in maintenanceSchedulePolicy.json instead of silently assuming 3-hourly', () => {
    const dailyHours = loadStartHours(() =>
      JSON.stringify({
        schema: 'engine-maintenance-schedule/v2',
        frequency: 'daily',
        startHours: [1, 4, 7, 10, 13, 16, 19, 22],
      })
    );
    expect(dailyHours).toEqual([DAILY_START_HOUR]);
    expect(dailyHours).toEqual([4]);

    // At 2026-12-01 10:35 CST (16:35Z) with daily schedule, next cutoff is tomorrow 03:30 CST (2026-12-02 09:30Z).
    const eta = computeCutoverWindowEta(Date.parse('2026-12-01T16:35:00Z'), {
      startHours: dailyHours,
    });
    expect(eta.nextCutoffChicago).toBe('2026-12-02 03:30 America/Chicago');
    expect(eta.targetCycleChicago).toBe('2026-12-02 04:00 America/Chicago');
    expect(eta.followingCycleChicago).toBe('2026-12-03 04:00 America/Chicago');
    expect(eta.status).toBe('THIS CYCLE');
  });

  it('renders a clean Markdown table without em dashes and CLI always exits 0', () => {
    const eta = computeCutoverWindowEta(Date.parse('2026-12-01T17:45:00Z'));
    const md = formatCutoverEtaMarkdown(eta);
    expect(md).toContain('## Cutover Window ETA (Advisory)');
    expect(md).toContain('| Window Status | `TIGHT` |');
    expect(md).toContain('45m');
    expect(md).toContain('~52m');
    expect(md).not.toContain('\u2014');

    const tmpRoot = process.env.TMPDIR || join(ROOT, '..');
    const dir = mkdtempSync(join(tmpRoot, 'cutover-eta-test-'));
    try {
      const summaryFile = join(dir, 'summary.md');
      const stdout = execFileSync(
        process.execPath,
        [SCRIPT, '--now', '2026-12-01T17:51:00Z', '--summary-file', summaryFile],
        { encoding: 'utf8' }
      );
      expect(stdout).toContain('NEXT CYCLE');
      const written = readFileSync(summaryFile, 'utf8');
      expect(written).toContain('| Window Status | `NEXT CYCLE` |');
      expect(written).not.toContain('\u2014');

      // Invalid --now input STILL exits 0 (strictly advisory, never a merge gate!)
      const invalidOut = execFileSync(process.execPath, [SCRIPT, '--now', 'not-a-date'], {
        encoding: 'utf8',
      });
      expect(invalidOut).toContain('advisory');

      // With --json, invalid --now input emits structured JSON with { error: ... } and still exits 0!
      const invalidJsonOut = execFileSync(
        process.execPath,
        [SCRIPT, '--json', '--now', 'not-a-date'],
        { encoding: 'utf8' }
      );
      const invalidParsed = JSON.parse(invalidJsonOut);
      expect(typeof invalidParsed.error).toBe('string');
      expect(invalidParsed.error.length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('cutover-eta-advisory.yml workflow contract', () => {
  it('triggers only on pull_request touching server/**, has zero timers, read-only permissions, and 3m timeout', () => {
    const raw = readFileSync(WORKFLOW, 'utf8');
    const doc = parse(raw) as {
      on?: Record<string, unknown>;
      permissions?: Record<string, string>;
      jobs?: Record<string, { 'timeout-minutes'?: number; steps?: Array<{ run?: string }> }>;
    };

    expect(raw).not.toMatch(/^\s*schedule:/m);
    expect(raw).not.toMatch(/cron:/);
    expect(Object.keys(doc.on || {})).toEqual(['pull_request']);

    const prTrigger = doc.on?.pull_request as { branches?: string[]; paths?: string[] };
    expect(prTrigger.branches).toEqual(['main']);
    expect(prTrigger.paths).toEqual(['server/**']);

    expect(doc.permissions).toEqual({ contents: 'read' });
    const job = doc.jobs?.cutover_window_eta;
    expect(job).toBeDefined();
    expect(job?.['timeout-minutes']).toBe(3);
    expect(JSON.stringify(job?.steps || [])).toContain('scripts/ci/cutover-window-eta.mjs');
  });
});
