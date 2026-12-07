/**
 * LAW: A QUIET CYCLE STILL STARTS THE NEXT ONE (2026-12-07)
 *
 * A cycle is prepared only by a Stage run created inside its election window,
 * and only a push, a delivered schedule, a Backup completion a person or the
 * estate App started, or the operator's dispatch from the owner's Mac creates
 * one. The Backup started after a cycle ends before the next window opens when
 * there is nothing to certify, GitHub delivers about four of Stage's 96
 * scheduled runs a day, and on 2026-12-07 the owner's Mac was off from 00:41
 * to 10:09 Chicago: the 10:00 cycle had no owner.
 *
 * The owner run of every cycle now holds once until two minutes after the next
 * election window opens and, when nothing has started that election, sends ONE
 * Backup of main as the estate App ("Backup after keep-serving <cycle>"). Its
 * completion is a workflow_run the election already admits. This law pins the
 * decision (scripts/release/next-election-keeper.py, run for real) and the two
 * jobs that act on it.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = join(__dirname, '..');
const SCRIPT = join(root, 'scripts/release/next-election-keeper.py');
const POLICY = join(root, 'server/src/maintenance/maintenanceSchedulePolicy.json');
const stage = parse(readFileSync(join(root, '.github/workflows/stage-engine-release.yml'), 'utf8'));
const backup = parse(readFileSync(join(root, '.github/workflows/backup-engine.yml'), 'utf8'));
const EVALUATE = 'next-election-evaluate';
const DISPATCH = 'next-election-dispatch';
const dir = mkdtempSync(join(tmpdir(), 'quiet-cycle-'));
const epoch = (iso: string) => String(Math.floor(Date.parse(iso) / 1000));

function py(...args: string[]) {
  const r = spawnSync('python3', ['-B', SCRIPT, ...args], { encoding: 'utf8', timeout: 30_000 });
  const out: Record<string, string> = {};
  for (const line of r.stdout.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1);
  }
  return { status: r.status, out, stderr: r.stderr };
}

let n = 0;
function runs(list: unknown): string {
  const path = join(dir, `runs-${n++}.json`);
  writeFileSync(path, typeof list === 'string' ? list : JSON.stringify({ workflow_runs: list }));
  return path;
}

// 2026-12-07, the cycle that had no owner: 07:00 sealed, the 10:00 election
// opened at 07:50 CST (13:50Z) and closed at the 09:30 cutoff + 20 minutes.
const SEVEN = '2026-12-07T07';
const AT_OPEN = epoch('2026-12-07T13:52:00Z');
const postSealDone = {
  id: 47768853599,
  event: 'repository_dispatch',
  status: 'completed',
  conclusion: 'success',
  head_branch: 'main',
  run_attempt: 1,
  display_title: 'Backup after seal 47764389352-1',
  triggering_actor: { login: 'smarter-poker-autopilot[bot]' },
  created_at: '2026-12-07T13:04:21Z',
};
const decide = (
  stageRuns: string,
  backupRuns: string,
  now = AT_OPEN,
  cycle = SEVEN,
  policy = POLICY
) =>
  py(
    'decide',
    '--cycle',
    cycle,
    '--policy',
    policy,
    '--now',
    now,
    '--stage-runs',
    stageRuns,
    '--backup-runs',
    backupRuns
  );

describe('the decision, run for real', () => {
  it('holds after a three-hourly cycle until two minutes after the next window opens', () => {
    const r = py(
      'plan',
      '--cycle',
      SEVEN,
      '--policy',
      POLICY,
      '--now',
      epoch('2026-12-07T12:31:00Z')
    );
    expect(r.status).toBe(0);
    expect(r.out).toMatchObject({ hold: 'true', next: '2026-12-07T10' });
    expect(r.out.open).toBe(epoch('2026-12-07T13:50:00Z'));
    expect(r.out.target).toBe(epoch('2026-12-07T13:52:00Z'));
    expect(r.out.cutoff).toBe(epoch('2026-12-07T15:30:00Z'));
    expect(Number(r.out.wait)).toBe(3600 + 21 * 60);
  });

  it('never holds for a window that opens more than 100 minutes away (the daily policy)', () => {
    const daily = join(dir, 'daily.json');
    writeFileSync(
      daily,
      JSON.stringify({ ...JSON.parse(readFileSync(POLICY, 'utf8')), frequency: 'daily' })
    );
    const r = py(
      'plan',
      '--cycle',
      '2026-12-07',
      '--policy',
      daily,
      '--now',
      epoch('2026-12-07T09:31:00Z')
    );
    expect(r.status).toBe(0);
    expect(r.out.hold).toBe('false');
  });

  it('the 2026-12-07 10:00 election: nothing had started it, so one quiet Backup is owed', () => {
    const r = decide(runs([]), runs([postSealDone]));
    expect(r.out.send).toBe('true');
    expect(r.out.reason).toContain('2026-12-07T10');
  });

  it('sends nothing when a Stage run can already own the next cycle', () => {
    const owner = {
      id: 1,
      event: 'push',
      status: 'in_progress',
      head_branch: 'main',
      run_attempt: 1,
      display_title: 'Daily engine reservation',
      created_at: '2026-12-07T13:51:00Z',
    };
    expect(decide(runs([owner]), runs([])).out.send).toBe('false');
  });

  it('sends nothing while a Backup whose completion elects is still running', () => {
    for (const running of [
      { event: 'push', display_title: 'fix: something' },
      { event: 'repository_dispatch', display_title: 'Backup after seal 1-1' },
      { event: 'workflow_dispatch', display_title: 'Backup after keep-serving 2026-12-07T07 abc' },
    ]) {
      const run = {
        id: 2,
        status: 'in_progress',
        head_branch: 'main',
        run_attempt: 1,
        triggering_actor: { login: 'smarter-poker-autopilot[bot]' },
        ...running,
      };
      expect(decide(runs([]), runs([run])).out.send, running.display_title).toBe('false');
    }
  });

  it('a running Backup the job token started does not count: its completion raises no workflow_run', () => {
    const run = {
      id: 3,
      event: 'workflow_dispatch',
      status: 'in_progress',
      head_branch: 'main',
      run_attempt: 1,
      display_title: 'Backup after keep-serving 2026-12-07T07 abc',
      triggering_actor: { login: 'github-actions[bot]' },
    };
    expect(decide(runs([]), runs([run])).out.send).toBe('true');
  });

  it('a run list it cannot read is "could not tell", which still gives the cycle an event', () => {
    for (const [s, b] of [
      [runs('not json'), runs([])],
      [runs([]), runs('{"workflow_runs": 3}')],
      ['', ''],
    ]) {
      const r = decide(s, b);
      expect(r.out.send).toBe('true');
      expect(r.out.reason).toContain('could not read');
    }
  });

  it('never sends before the window opens or when it is about to close', () => {
    expect(decide(runs([]), runs([]), epoch('2026-12-07T13:49:00Z')).out.send).toBe('false');
    expect(decide(runs([]), runs([]), epoch('2026-12-07T15:21:00Z')).out.send).toBe('false');
  });

  it('reads the election rule from the look-back script, not a copy', () => {
    const source = readFileSync(SCRIPT, 'utf8');
    expect(source).toContain("_load('cycle_without_outcome', 'cycle-without-outcome.py')");
    expect(source).toContain('ELECTION.eligible(');
    expect(source).not.toMatch(/def eligible\(/);
  });
});

describe('the two jobs', () => {
  const evaluate = stage.jobs[EVALUATE];
  const dispatch = stage.jobs[DISPATCH];

  it('run only in a cycle owner, after detect, and nothing in the cutover path needs them', () => {
    expect(evaluate.needs).toEqual(['detect']);
    for (const clause of [
      "needs.detect.outputs.admission_allowed == 'true'",
      "needs.detect.outputs.daily_preparation == 'true'",
      "needs.detect.outputs.owner_window_id == ''",
      "github.ref == 'refs/heads/main'",
      'github.run_attempt == 1',
    ])
      expect(String(evaluate.if)).toContain(clause);
    expect(dispatch.needs).toEqual([EVALUATE]);
    expect(String(dispatch.if)).toContain(`needs.${EVALUATE}.outputs.send == 'true'`);
    for (const [name, job] of Object.entries(
      stage.jobs as Record<string, { needs?: string | string[] }>
    )) {
      if (name === DISPATCH) continue;
      for (const need of [job.needs ?? []].flat())
        expect(need, name).not.toMatch(/^next-election-/);
    }
    expect(evaluate['continue-on-error']).toBe(true);
    expect(dispatch['continue-on-error']).toBe(true);
  });

  it('the evaluator holds no secret and dispatches nothing', () => {
    const text = JSON.stringify(evaluate);
    expect(evaluate.environment).toBeUndefined();
    expect(text).not.toMatch(/secrets\./);
    expect(text).not.toContain('/dispatches');
    expect(evaluate.permissions).toEqual({ actions: 'read', contents: 'read' });
    expect(text).toContain('scripts/release/next-election-keeper.py plan');
    expect(text).toContain('scripts/release/next-election-keeper.py decide');
  });

  it('the sender sends once, as the estate App only, never with the job token', () => {
    expect(dispatch.environment).toBe('github-app-main');
    expect(dispatch.permissions).toEqual({ actions: 'read' });
    const [mint, send] = dispatch.steps;
    expect(mint.uses).toBe('actions/create-github-app-token@v3');
    expect(mint['continue-on-error']).toBe(true);
    expect(mint.with['permission-actions']).toBe('write');
    expect(dispatch.steps).toHaveLength(2);
    const run = String(send.run);
    const posts = run.match(/gh api --method POST/g) ?? [];
    expect(posts).toHaveLength(1);
    expect(run).toContain(
      'GH_TOKEN="$APP_TOKEN" gh api --method POST "repos/$REPO/actions/workflows/backup-engine.yml/dispatches"'
    );
    // No App token: nothing is sent.
    expect(run).toMatch(/if \[ -z "\$APP_TOKEN" \]; then[\s\S]*?exit 0\n\s*fi/);
    expect(run).not.toMatch(/send "\$GH_TOKEN"/);
  });

  it('the body is main, after_cycle and refresh=false only: nothing Backup would have to prove', () => {
    const run = String(dispatch.steps[1].run);
    expect(run).toContain(`'{ref: "main", inputs: {after_cycle: $cycle, refresh: "false"}}'`);
    expect(run).toContain('((.inputs | keys | length) == 2) and ((keys | length) == 2)');
    // Backup trusts the estate App like a person when it cites no intent.
    const prove = (backup.jobs.refresh.steps as Array<{ if?: string }>).find((s) =>
      String(s.if ?? '').includes("github.actor != 'smarter-poker-autopilot[bot]'")
    );
    expect(prove).toBeDefined();
  });

  it("its title is one Stage's election already admits", () => {
    const run = String(dispatch.steps[1].run);
    expect(run).toContain('title="Backup after keep-serving $CYCLE"');
    expect(String(backup['run-name'])).toContain(
      "format('Backup after keep-serving {0}{1}', inputs.after_cycle"
    );
    expect(String(stage['run-name'])).toContain(
      "(github.event.workflow_run.event == 'workflow_dispatch' && startsWith(github.event.workflow_run.display_title, 'Backup after keep-serving '))"
    );
  });
});
