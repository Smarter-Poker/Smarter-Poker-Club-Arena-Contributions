import { describe, expect, it } from 'vitest';
import {
  INSTALLED,
  JOBS,
  REFUSED,
  UNKNOWN,
  VERIFY_STEP,
  refProblem,
  verdict,
  verifyPathProblem,
} from '../../scripts/dev/draft-migration-rehearsal.mjs';

const run = (over: Partial<Record<keyof typeof JOBS, string | null>>, status = 'completed') => ({
  status,
  conclusion: 'success',
  jobs: (Object.keys(JOBS) as Array<keyof typeof JOBS>)
    .filter((k) => over[k] !== null)
    .map((k) => ({ name: JOBS[k], status: 'completed', conclusion: over[k] ?? 'success' })),
});

describe('draft migration rehearsal inputs', () => {
  it('accepts an agent branch and refuses main, traversal and shell characters', () => {
    expect(refProblem('agent/draftmig/feat/a-draft-migration-has-somewhere-to-run')).toBeNull();
    for (const bad of [
      '',
      'main',
      'HEAD',
      '-x',
      'a..b',
      'a//b',
      'a/',
      'a.lock',
      'a b',
      'a;b',
      '$(x)',
      'x/.y',
      '.x',
    ])
      expect(refProblem(bad), bad).not.toBeNull();
  });
  it('accepts a repository-relative .sql path or none, and refuses anything else', () => {
    expect(verifyPathProblem('')).toBeNull();
    expect(verifyPathProblem(undefined)).toBeNull();
    expect(verifyPathProblem('supabase/verify/check_it.sql')).toBeNull();
    for (const bad of [
      '/etc/x.sql',
      '../x.sql',
      'a/../x.sql',
      './x.sql',
      'x.txt',
      'a b.sql',
      'a//x.sql',
      '-x.sql',
    ])
      expect(verifyPathProblem(bad), bad).not.toBeNull();
  });
});

describe('draft migration rehearsal verdict', () => {
  it('installed only when every job succeeded', () => {
    expect(verdict(run({})).code).toBe(INSTALLED);
  });
  it('refused when the rehearsal or the guards failed after both captures succeeded', () => {
    expect(verdict(run({ rehearse: 'failure' })).code).toBe(REFUSED);
    expect(verdict(run({ guards: 'failure' })).code).toBe(REFUSED);
    expect(verdict(run({ rehearse: 'failure', guards: 'failure' })).reason).toContain(JOBS.guards);
  });
  it('names the verify query when it is the step that failed', () => {
    const withSteps = (conclusion: string) => {
      const r = run({ rehearse: 'failure' });
      const job = r.jobs.find((j) => j.name === JOBS.rehearse) as Record<string, unknown>;
      job.steps = [
        { name: "Install the queue in the installer's order", conclusion: 'success' },
        { name: VERIFY_STEP, conclusion },
      ];
      return r;
    };
    const v = verdict(withSteps('failure'));
    expect(v.code).toBe(REFUSED);
    expect(v.reason).toContain('the verify query');
    expect(v.reason).toContain('the migrations installed');
    expect(verdict(withSteps('skipped')).reason).toBe(`refused by: ${JOBS.rehearse}`);
    expect(verdict(run({ rehearse: 'failure' })).reason).toBe(`refused by: ${JOBS.rehearse}`);
  });
  it('could not tell when a capture failed, even though the rehearsal is red', () => {
    expect(verdict(run({ capture: 'failure', rehearse: 'failure' })).code).toBe(UNKNOWN);
    expect(verdict(run({ captureGuards: 'skipped', guards: 'failure' })).code).toBe(UNKNOWN);
    expect(verdict(run({ scope: 'failure' })).code).toBe(UNKNOWN);
  });
  it('could not tell when the run is unfinished, cancelled, unreadable or missing a job', () => {
    expect(verdict(run({}, 'in_progress')).code).toBe(UNKNOWN);
    expect(verdict(run({ rehearse: 'cancelled' })).code).toBe(UNKNOWN);
    expect(verdict(run({ guards: null })).code).toBe(UNKNOWN);
    expect(verdict(null).code).toBe(UNKNOWN);
    expect(verdict({ status: 'completed' }).code).toBe(UNKNOWN);
  });
  it('the three codes are distinct', () => {
    expect(new Set([INSTALLED, REFUSED, UNKNOWN]).size).toBe(3);
    expect([INSTALLED, REFUSED, UNKNOWN]).toEqual([0, 1, 3]);
  });
});
