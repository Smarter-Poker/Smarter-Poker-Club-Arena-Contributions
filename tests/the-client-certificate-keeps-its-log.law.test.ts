/**
 * THE CLIENT CERTIFICATE KEEPS ITS LOG (2026-12-04).
 *
 * Every Post-Deploy E2E "Client browser verification" job from 2026-12-03
 * 03:04 UTC on (eleven in a row) reached its 120-minute job deadline while
 * still inside "Run the specs that need a deployed page". GitHub cancels a
 * job at its deadline. A cancelled job keeps no log, skips the cleanup and
 * verdict steps, and so said nothing about what it was doing.
 * PostDeployVerificationIncomplete fired on every one of those runs.
 *
 * The long step is now bounded below the job. When it overruns, the step
 * fails by name, its log is kept, and the cleanup and verdict steps after it
 * still run.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Step = { name?: string; 'timeout-minutes'?: number };
const workflow = parse(readFileSync('.github/workflows/post-deploy-e2e.yml', 'utf8')) as {
  jobs: Record<string, { 'timeout-minutes'?: number; steps: Step[] }>;
};
const job = workflow.jobs['production-e2e'];
const steps = job.steps;
const index = steps.findIndex((step) => step.name === 'Run the specs that need a deployed page');

// Measured on the eleven cancelled jobs: up to 24 minutes before the step.
const BEFORE_STEP_MINUTES = 24;
// Reports, honesty checks, fixture cleanup and release classification.
const AFTER_STEP_RESERVE_MINUTES = 10;

describe('the client certificate keeps its log', () => {
  it('bounds the deployed-page step below the job deadline', () => {
    expect(index).toBeGreaterThan(0);
    const step = steps[index]['timeout-minutes'];
    const deadline = job['timeout-minutes'];
    expect(typeof step).toBe('number');
    expect(typeof deadline).toBe('number');
    expect(step! + BEFORE_STEP_MINUTES + AFTER_STEP_RESERVE_MINUTES).toBeLessThanOrEqual(deadline!);
  });

  it('still gives the step the longest run it ever finished', () => {
    // 2026-11-28 to 2026-12-03, finished runs: 68 to 96 minutes.
    expect(steps[index]['timeout-minutes']!).toBeGreaterThanOrEqual(96 + 15);
  });

  it('keeps cleanup after the step', () => {
    const after = steps.slice(index + 1).map((step) => step.name);
    expect(after).toContain('Hard-delete the isolated production E2E account');
    expect(after).toContain('Did the suite actually verify production?');
  });
});
