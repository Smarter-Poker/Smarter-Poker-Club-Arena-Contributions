/**
 * SCHEDULED GIT MAINTENANCE RUNS, AND EVERY RUN ENDS (2026-12-08).
 *
 * The launchd jobs `git maintenance start` writes (org.git-scm.git.hourly,
 * daily, weekly) started the git binary itself. Under launchd macOS refuses
 * that binary ~/Documents, so every run failed in every repository with
 * "Unable to read current working directory: Operation not permitted" and no
 * repository was repacked: club-arena reached 4,466 pack files and "Git
 * Maintenance Not Keeping Up" fired daily. Separately, 95 `git
 * fsmonitor--daemon` processes started in one burst on 2026-12-07 sat idle for
 * a day under launchd, because core.fsmonitor had been enabled in the shared
 * clone and every git command in any of its 305 worktrees started a daemon
 * that never exits.
 *
 * Pinned here: the jobs run operations/ops-mac/git-maintenance-run.sh with
 * /bin/bash; the runner is single-instance, bounds every repository itself and
 * stops the whole process group at the limit, skips a repository that is not
 * there, and forces core.fsmonitor off; and no tool of ours turns fsmonitor on.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, spawnSync } from 'child_process';

const ROOT = path.resolve(__dirname, '..');
const RUN = path.join(ROOT, 'operations/ops-mac/git-maintenance-run.sh');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function setup(gitBody: string) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-maint-')));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, '.git', 'objects', 'pack'), { recursive: true });
  const fake = path.join(root, 'git');
  fs.writeFileSync(fake, `#!/bin/bash\necho "$PWD $*" >> ${root}/calls\n${gitBody}\n`, {
    mode: 0o755,
  });
  const env = {
    ...process.env,
    HOME: root,
    GIT_BIN: fake,
    GIT_MAINT_REPOS: `${repo}\n${path.join(root, 'unplugged-drive', 'repo')}`,
    GIT_MAINT_LOG: path.join(root, 'run.log'),
    GIT_MAINT_LOCK: path.join(root, 'run.lock'),
  };
  return { root, repo, env };
}
const run = (env: NodeJS.ProcessEnv, s = 'hourly') =>
  spawnSync('bash', [RUN, s], { env, encoding: 'utf8', timeout: 60_000 });

describe('git-maintenance-run.sh', () => {
  it('runs the schedule in each repository with fsmonitor off, and skips one that is not there', () => {
    const { root, repo, env } = setup('exit 0');
    const r = run(env);
    expect(r.status).toBe(0);
    const calls = fs.readFileSync(path.join(root, 'calls'), 'utf8');
    expect(calls).toContain(`${repo} -c core.fsmonitor=false`);
    expect(calls).toContain('maintenance run --schedule=hourly');
    const log = fs.readFileSync(env.GIT_MAINT_LOG, 'utf8');
    expect(log).toMatch(/skip .*unplugged-drive\/repo: no \.git directory/);
    expect(log).toContain(`${repo}: exit 0`);
    expect(fs.existsSync(env.GIT_MAINT_LOCK)).toBe(false);
  });

  it('reports a failing repository as a failed run', () => {
    const { env } = setup('exit 1');
    expect(run(env).status).toBe(1);
    expect(fs.readFileSync(env.GIT_MAINT_LOG, 'utf8')).toContain('at least one failed');
  });

  it('stops a repository at its limit, with everything it started', () => {
    const { root, env } = setup(`sleep 300 & echo $! > ${'$'}(dirname "$0")/child; wait`);
    const t0 = Date.now();
    const r = run({ ...env, REPO_TIMEOUT: '2' });
    expect(Date.now() - t0).toBeLessThan(30_000);
    expect(r.status).not.toBe(0);
    expect(fs.readFileSync(env.GIT_MAINT_LOG, 'utf8')).toMatch(
      /over 2s; stopping its process group/
    );
    const child = Number(fs.readFileSync(path.join(root, 'child'), 'utf8'));
    expect(
      spawnSync('kill', ['-0', String(child)]).status,
      'the grandchild sleep survived'
    ).not.toBe(0);
  }, 60_000);

  it('runs one instance: a live holder makes a second run exit, a dead one is taken over', () => {
    const { root, env } = setup('exit 0');
    fs.mkdirSync(env.GIT_MAINT_LOCK);
    fs.writeFileSync(path.join(env.GIT_MAINT_LOCK, 'pid'), String(process.pid));
    expect(run(env).status).toBe(0);
    expect(fs.existsSync(path.join(root, 'calls'))).toBe(false);
    expect(fs.readFileSync(env.GIT_MAINT_LOG, 'utf8')).toContain(
      `another run (pid ${process.pid})`
    );
    fs.writeFileSync(path.join(env.GIT_MAINT_LOCK, 'pid'), '999999');
    expect(run(env).status).toBe(0);
    expect(fs.readFileSync(path.join(root, 'calls'), 'utf8')).toContain('--schedule=hourly');
  });

  it('refuses an unknown schedule', () => {
    expect(run(setup('exit 0').env, 'sometimes').status).toBe(2);
  });

  it('really maintains a real repository', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-maint-real-')));
    const repo = path.join(root, 'repo');
    execFileSync('git', ['init', '-q', repo]);
    const r = spawnSync('bash', [RUN, 'daily'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: root,
        GIT_MAINT_REPOS: repo,
        GIT_MAINT_LOG: path.join(root, 'run.log'),
        GIT_MAINT_LOCK: path.join(root, 'run.lock'),
      },
    });
    expect(r.status).toBe(0);
    expect(fs.readFileSync(path.join(root, 'run.log'), 'utf8')).toContain(`${repo}: exit 0`);
  }, 60_000);
});

describe('the launchd jobs start the runner with /bin/bash, never the git binary', () => {
  for (const s of ['hourly', 'daily', 'weekly']) {
    it(`org.git-scm.git.${s}`, () => {
      const p = read(`operations/ops-mac/launchd/org.git-scm.git.${s}.plist.template`);
      const args = p.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)![1];
      const strings = [...args.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);
      expect(strings).toEqual([
        '/bin/bash',
        '__HOME__/Library/Application Support/SmarterPoker/git-maintenance-run.sh',
        s,
      ]);
      expect(p).toContain(`<string>org.git-scm.git.${s}</string>`);
      expect(p).toContain('StartCalendarInterval');
    });
  }
  it('the installer renders all three and warns against git maintenance start', () => {
    const inst = read('operations/ops-mac/install-mac-housekeeping.sh');
    expect(inst).toContain('for J in hourly daily weekly');
    expect(inst).toContain('Never run `git maintenance start`');
    expect(read('operations/ops-mac/setup.sh')).toContain('install-mac-housekeeping.sh');
  });
});

describe('no tool of ours leaves a long-lived fsmonitor daemon behind', () => {
  it('nothing turns core.fsmonitor on or starts the daemon', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of fs.readdirSync(dir)) {
        if (name === 'node_modules' || name === '_archive') continue;
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        if (st.isDirectory()) {
          walk(full);
          continue;
        }
        if (st.size > 2_000_000 || full.endsWith('.test.ts')) continue;
        const text = fs.readFileSync(full, 'utf8');
        if (/core\.fsmonitor[ =]+(true|1|yes)\b|fsmonitor--daemon\s+start/i.test(text))
          offenders.push(path.relative(ROOT, full));
      }
    };
    for (const top of ['scripts', 'operations', '.husky']) walk(path.join(ROOT, top));
    expect(offenders).toEqual([]);
  });

  it('every pass over many worktrees forces it off', () => {
    for (const f of [
      'scripts/agent-tree-janitor.sh',
      'scripts/prune-stale-worktrees.sh',
      'operations/ops-mac/ca-tree-janitor-run',
    ]) {
      expect(read(f), f).toContain(
        'export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false'
      );
    }
    expect(read('operations/ops-mac/git-maintenance-run.sh')).toContain('-c core.fsmonitor=false');
  });
});
