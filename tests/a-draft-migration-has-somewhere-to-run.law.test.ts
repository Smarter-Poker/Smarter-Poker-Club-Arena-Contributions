/**
 * A DRAFT MIGRATION HAS SOMEWHERE TO RUN (2026-12-03).
 *
 * On 2026-12-02 a probe of a draft migration held a lock on production's hand
 * save and three events froze (docs/changelog/2026-12-02-a-probe-locked-the-
 * hand-save-and-three-events-froze.md). CLAUDE.md DDL rules 3 and 7 already
 * forbid DDL probes against production; what was missing was a place to try a
 * draft before a pull request exists. window-migrations-install-before-merge.yml
 * now has a manual door, sent from main by scripts/dev/rehearse-migration.sh,
 * that installs the branch's migrations into a throwaway schema-only copy.
 *
 * This law keeps the door safe: only the two captures, which check out the
 * default branch, hold an environment or a secret; no job that holds one ever
 * reads the dispatched branch; and the caller keeps its three verdicts.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');
const WF_PATH = '.github/workflows/window-migrations-install-before-merge.yml';
const SCRIPT = 'scripts/dev/rehearse-migration.sh';
type Step = {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
};
type Job = { if?: string; environment?: unknown; steps?: Step[]; permissions?: unknown };
const wf = parse(read(WF_PATH)) as { on: Record<string, any>; jobs: Record<string, Job> };
const holdsSecret = (job: Job) =>
  'environment' in job || /secrets\.(?!GITHUB_TOKEN\b)/.test(JSON.stringify(job));
const DEFAULT_REF = '${{ github.event.repository.default_branch }}';

describe('LAW: a draft migration has somewhere to run', () => {
  it('the workflow has a manual door with a branch input and an optional verify path', () => {
    expect(Object.keys(wf.on)).toEqual(['pull_request_target', 'workflow_dispatch']);
    expect(wf.on.schedule).toBeUndefined();
    const inputs = wf.on.workflow_dispatch.inputs;
    expect(Object.keys(inputs).sort()).toEqual(['ref', 'verify_sql_path']);
    expect(inputs.ref.required).toBe(true);
    expect(inputs.verify_sql_path.required).toBe(false);
  });

  it('only the two captures hold an environment or a secret, and both name ci-main', () => {
    const holders = Object.entries(wf.jobs)
      .filter(([, j]) => holdsSecret(j))
      .map(([n]) => n)
      .sort();
    expect(holders).toEqual(['capture', 'capture-guards']);
    for (const n of holders) expect(wf.jobs[n].environment).toBe('ci-main');
  });

  it('no job that holds a secret checks out, fetches or names the dispatched branch', () => {
    for (const [name, job] of Object.entries(wf.jobs)) {
      if (!holdsSecret(job)) continue;
      const text = JSON.stringify(job);
      expect(text, name).not.toMatch(/inputs\.|head_sha|head\.sha|HEAD_SHA|verify/);
      for (const s of job.steps ?? []) {
        if (/^actions\/checkout@/.test(s.uses ?? '')) expect(s.with?.ref, name).toBe(DEFAULT_REF);
      }
    }
  });

  it('the dispatched branch is data: fetched at its commit and sent only to the throwaway copy', () => {
    const scope = JSON.stringify(wf.jobs.scope);
    expect(scope).toContain("github.event_name == 'workflow_dispatch'");
    expect(scope).toContain('node scripts/dev/draft-migration-rehearsal.mjs check-inputs');
    expect(scope).toContain('refs/heads/$DEFAULT_BRANCH');
    for (const n of ['rehearse', 'guards']) {
      const job = wf.jobs[n];
      expect(job.environment).toBeUndefined();
      expect(job.permissions).toEqual({ contents: 'read' });
      for (const s of job.steps ?? []) {
        if (/^actions\/checkout@/.test(s.uses ?? '')) expect(s.with?.ref).toBe(DEFAULT_REF);
      }
      const overlay = job.steps!.find((s) =>
        /Overlay the pull request's migration files/.test(String((s as any).name))
      );
      expect(overlay!.env!.HEAD_SHA).toBe(
        '${{ github.event.pull_request.head.sha || needs.scope.outputs.head_sha }}'
      );
    }
    const verify = wf.jobs.rehearse.steps!.find((s) =>
      /verify query/.test(String((s as any).name))
    )!;
    // The step hands the fetched file to main's runner script, which sends it
    // to the throwaway copy only (tests/a-rehearsal-verify-query-always-shows-
    // its-output.law.test.ts owns how it reports).
    expect(String(verify.env!.REHEARSAL_PSQL)).toBe(
      'docker exec -i window-rehearsal-db psql -U postgres -d postgres'
    );
    expect(String(verify.run)).toContain('bash scripts/ci/run-rehearsal-verify.sh');
    const runner = read('scripts/ci/run-rehearsal-verify.sh');
    expect(runner).toContain('GITHUB_STEP_SUMMARY');
    expect(runner).toContain('schema-only copy of production');
    expect(runner).toContain('**no rows**');
  });

  it('the caller dispatches from main with its own login and keeps its three verdicts', () => {
    expect(existsSync(resolve(ROOT, SCRIPT))).toBe(true);
    expect(statSync(resolve(ROOT, SCRIPT)).mode & 0o111).not.toBe(0);
    const sh = read(SCRIPT);
    expect(sh).toContain('env -u GH_TOKEN -u GITHUB_TOKEN gh');
    expect(sh).toContain('workflow run "$WF" --repo "$repo" --ref main -f "ref=$branch"');
    expect(sh).toContain('git ls-remote origin "refs/heads/$branch"');
    expect(sh).toContain('[ "$remote" = "$head" ] || refuse');
    expect(sh).toMatch(/^# {3}0 {2}dispatched \(without --wait\), or INSTALLED/m);
    expect(sh).toMatch(/^# {3}1 {2}REFUSED/m);
    expect(sh).toMatch(/^# {3}3 {2}COULD NOT TELL/m);
    expect(sh).toContain('node "$HELPER" verdict');
    expect(sh).toContain('case "$code" in 0 | 1 | 3) ;; *) code=3 ;; esac');
  });

  it('CLAUDE.md DDL rule 7 and probe-rpc.sql name the command', () => {
    const claude = read('CLAUDE.md');
    const rule7 = claude.slice(
      claude.indexOf('7. **A PROBE NEVER CARRIES DDL'),
      claude.indexOf('8. **THE DATABASE REFUSES')
    );
    expect(rule7).toContain('bash scripts/dev/rehearse-migration.sh [verify.sql] [--wait]');
    expect(read('scripts/dev/probe-rpc.sql')).toContain('scripts/dev/rehearse-migration.sh');
  });
});
