/**
 * EVERY CLEANUP DELETES THROUGH THE GUARD (2026-12-08).
 *
 * On 2026-12-07 a disk cleanup on the operations Mac deleted 715 of the 744
 * folders under /Volumes/SmarterWork/agent-work/extreme-capacity, among them
 * cpu-memory-01a1d7f0: ~/.config/counselors-mcp-server/index.mjs was a symlink
 * into it, so the agents' terminal route to the Mac was left pointing at
 * nothing. The cleanup, like the scheduled worktree janitor, judged "safe" by
 * age and size alone.
 *
 * operations/ops-mac/guarded-delete.py is now the one way a cleanup deletes a
 * folder. It refuses, and logs why, when a symlink in the user's config or bin
 * folders, a launchd job, a running process (cwd or open file) or a git
 * worktree registration points into the folder. The janitor and the stale
 * worktree pruner delete and remove only through it.
 */
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'child_process';

const ROOT = path.resolve(__dirname, '..');
const GUARD = path.join(ROOT, 'operations/ops-mac/guarded-delete.py');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const code = (f: string) =>
  read(f)
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');

const children: ChildProcess[] = [];
afterAll(() => {
  for (const c of children) c.kill('SIGKILL');
});

/** Starts a process whose cwd is dir, and one holding file open, and waits until both run. */
function holdOpen(dir: string, file?: string) {
  const c = spawn('sleep', ['60'], { cwd: dir, stdio: 'ignore' });
  children.push(c);
  if (file) {
    const h = spawn(
      'python3',
      ['-c', `f=open(${JSON.stringify(file)});import time;time.sleep(60)`],
      {
        cwd: os.tmpdir(),
        stdio: 'ignore',
      }
    );
    children.push(h);
  }
  spawnSync('sleep', ['0.5']);
}

function world() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'guarded-delete-')));
  const work = path.join(root, 'agent-work');
  const config = path.join(root, 'home', '.config', 'some-server');
  const agents = path.join(root, 'LaunchAgents');
  const repo = path.join(root, 'repo');
  for (const d of [work, config, agents, path.join(repo, '.git', 'worktrees', 'wt')])
    fs.mkdirSync(d, { recursive: true });
  const mk = (name: string) => {
    const d = path.join(work, name);
    fs.mkdirSync(path.join(d, 'source'), { recursive: true });
    fs.writeFileSync(path.join(d, 'source', 'index.mjs'), 'export {};\n');
    return d;
  };
  const plain = mk('plain');
  const linked = mk('linked');
  const launchd = mk('launchd');
  const cwd = mk('process-cwd');
  const open = mk('open-file');
  const worktree = mk('registered-worktree');
  const named = mk('named-in-arguments');
  const unparsed = mk('unparsed-plist');
  fs.symlinkSync(path.join(linked, 'source', 'index.mjs'), path.join(config, 'index.mjs'));
  fs.writeFileSync(
    path.join(agents, 'com.example.server.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>com.example.server</string>
<key>ProgramArguments</key><array><string>/bin/bash</string><string>-lc</string>
<string>exec node '${launchd}/source/index.mjs'</string></array></dict></plist>
`
  );
  // A plist no parser accepts is still searched as text.
  fs.writeFileSync(
    path.join(agents, 'com.example.broken.plist'),
    `<plist><dict><key>Program</key><string>${unparsed}/run.sh</string> & </dict>`
  );
  fs.writeFileSync(path.join(repo, '.git', 'worktrees', 'wt', 'gitdir'), `${worktree}/.git\n`);
  fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${repo}/.git/worktrees/wt\n`);
  holdOpen(cwd);
  // A server that read its script and closed it: only its arguments name the folder.
  children.push(
    spawn('python3', ['-c', 'import time;time.sleep(60)', `${named}/source/index.mjs`], {
      cwd: os.tmpdir(),
      stdio: 'ignore',
    })
  );
  holdOpen(root, path.join(open, 'source', 'index.mjs'));
  const env = {
    ...process.env,
    GUARDED_DELETE_LINK_ROOTS: path.join(root, 'home'),
    GUARDED_DELETE_PLIST_DIRS: agents,
    GUARDED_DELETE_REPOS: repo,
    GUARDED_DELETE_LOG: path.join(root, 'guard.log'),
  };
  return { root, plain, linked, launchd, cwd, open, worktree, named, unparsed, env };
}

function guard(env: NodeJS.ProcessEnv, args: string[]) {
  const r = spawnSync('python3', [GUARD, ...args], { env, encoding: 'utf8' });
  return { status: r.status, out: r.stdout };
}

describe('guarded-delete.py deletes only a folder nothing depends on', () => {
  const w = world();
  const all = [w.plain, w.linked, w.launchd, w.cwd, w.open, w.worktree, w.named, w.unparsed];
  const r = guard(w.env, all);

  it('deletes the plain folder and nothing else', () => {
    expect(r.out).toContain(`DELETED ${w.plain}`);
    expect(fs.existsSync(w.plain)).toBe(false);
    for (const d of [w.linked, w.launchd, w.cwd, w.open, w.worktree, w.named, w.unparsed]) {
      expect(fs.existsSync(d), d).toBe(true);
      expect(r.out).toContain(`REFUSED ${d}: `);
    }
    expect(r.status).toBe(3);
  });

  it('names the reason for every refusal, and logs it', () => {
    expect(r.out).toMatch(new RegExp(`REFUSED ${w.linked}: symlink .*index\\.mjs -> ${w.linked}/`));
    expect(r.out).toMatch(
      new RegExp(
        `REFUSED ${w.launchd}: launchd com\\.example\\.server .* names it in ProgramArguments`
      )
    );
    expect(r.out).toMatch(
      new RegExp(`REFUSED ${w.cwd}: process \\d+ \\(sleep\\) has its cwd inside it`)
    );
    expect(r.out).toMatch(
      new RegExp(`REFUSED ${w.open}: process \\d+ \\([Pp]ython3?[^)]*\\) has its .*fd`)
    );
    expect(r.out).toMatch(
      new RegExp(`REFUSED ${w.worktree}: git worktree wt of .* is registered at`)
    );
    expect(r.out).toMatch(
      new RegExp(
        `REFUSED ${w.named}: process \\d+ \\([Pp]ython3?[^)]*\\) names it in its arguments`
      )
    );
    expect(r.out).toMatch(
      new RegExp(`REFUSED ${w.unparsed}: launchd .*broken.* names it in its text`)
    );
    const log = fs.readFileSync(w.env.GUARDED_DELETE_LOG!, 'utf8');
    expect(log).toContain(`DELETED ${w.plain}`);
    expect(log).toContain(`REFUSED ${w.linked}: symlink`);
  });

  it('never prints a command line: a process is named by pid and executable only', () => {
    expect(r.out).not.toContain('time.sleep');
    expect(r.out).not.toContain('sleep 60');
  });
});

describe('--check decides without deleting', () => {
  it('answers CLEAR or REFUSED and leaves every folder in place', () => {
    const w = world();
    const r = guard(w.env, ['--check', w.plain, w.cwd]);
    expect(r.out).toContain(`CLEAR ${w.plain}`);
    expect(r.out).toContain(`REFUSED ${w.cwd}: process`);
    expect(fs.existsSync(w.plain)).toBe(true);
    expect(r.status).toBe(3);
  });

  it('lets git remove exactly the registered worktree it is asked about, nothing wider', () => {
    const w = world();
    expect(guard(w.env, ['--check', '--allow-worktree', w.worktree]).out).toContain(
      `CLEAR ${w.worktree}`
    );
    // The folder that CONTAINS a registered worktree is still refused.
    expect(guard(w.env, ['--check', '--allow-worktree', path.dirname(w.worktree)]).out).toContain(
      'git worktree wt'
    );
    // --allow-worktree never deletes: git removes a worktree, not this helper.
    expect(guard(w.env, ['--allow-worktree', w.worktree]).status).toBe(2);
  });

  it('refuses a relative path, a root and the home folder outright', () => {
    const w = world();
    const r = guard(w.env, ['--check', 'relative/dir', '/', os.homedir()]);
    expect(r.out).toContain('REFUSED relative/dir: not an absolute path');
    expect(r.out).toContain('REFUSED /: a root, mount point or home folder is never deleted');
    expect(r.out).toContain(`REFUSED ${os.homedir()}: a root, mount point or home folder`);
  });
});

describe('the cleanups delete only through the guard', () => {
  it('the janitor and the pruner never rm -r a folder themselves', () => {
    for (const f of ['scripts/agent-tree-janitor.sh', 'scripts/prune-stale-worktrees.sh']) {
      expect(code(f), f).not.toMatch(/\brm\s+-[a-zA-Z]*r/);
      expect(code(f), f).toContain('operations/ops-mac/guarded-delete.py');
    }
  });

  it('every git worktree remove is reached only through a guard answer', () => {
    const pruner = code('scripts/prune-stale-worktrees.sh');
    expect(pruner).toMatch(/"CLEAR "\*\)[\s\S]*?git worktree remove "\$WT"/);
    expect(pruner.match(/git worktree remove/g)).toHaveLength(1);
    const janitor = code('scripts/agent-tree-janitor.sh');
    expect(janitor).toMatch(
      /elif ! G=\$\(python3 "\$GUARDED_DELETE" --check --allow-worktree[^\n]*\n[^\n]*\n\s*elif git worktree remove --force "\$T"/
    );
  });

  it('the scheduled runner extracts the guard beside the janitor and refuses a main without it', () => {
    const runner = read('operations/ops-mac/ca-tree-janitor-run');
    expect(runner).toContain('GUARD_REL="operations/ops-mac/guarded-delete.py"');
    expect(runner).toMatch(/FILES="[^"]*\$GUARD_REL"/);
    expect(runner).toContain('does not delete through operations/ops-mac/guarded-delete.py');
    expect(read('operations/ops-mac/install-mac-housekeeping.sh')).toContain(
      'put $SRC/ca-tree-janitor-run ~/bin/ca-tree-janitor-run'
    );
  });
});

describe('the stale worktree pruner keeps a tree a process is using', () => {
  it('removes the idle tree and keeps the one a process has its cwd in', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pruner-guard-')));
    const g = (cwd: string, ...a: string[]) =>
      execFileSync('git', a, {
        cwd,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z',
          GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z',
        },
      });
    const remote = path.join(root, 'remote.git');
    const repo = path.join(root, 'repo');
    g(root, 'init', '-q', '--bare', '-b', 'main', remote);
    g(root, 'init', '-q', '-b', 'main', repo);
    g(repo, 'config', 'user.email', 't@example.com');
    g(repo, 'config', 'user.name', 't');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    g(repo, 'add', 'a.txt');
    g(repo, 'commit', '-qm', 'a');
    g(repo, 'remote', 'add', 'origin', remote);
    g(repo, 'push', '-q', 'origin', 'main');
    const busy = path.join(root, 'busy');
    const idle = path.join(root, 'idle');
    g(repo, 'worktree', 'add', '-q', '--detach', busy, 'main');
    g(repo, 'worktree', 'add', '-q', '--detach', idle, 'main');
    holdOpen(busy);
    const empty = path.join(root, 'empty');
    fs.mkdirSync(empty);
    const out = execFileSync('bash', [path.join(ROOT, 'scripts/prune-stale-worktrees.sh')], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        IDLE_HOURS: '1',
        GUARDED_DELETE: GUARD,
        GUARDED_DELETE_LINK_ROOTS: empty,
        GUARDED_DELETE_PLIST_DIRS: empty,
        GUARDED_DELETE_REPOS: empty,
        GUARDED_DELETE_LOG: path.join(root, 'guard.log'),
      },
    });
    expect(out).toContain(`PRUNED            ${idle}`);
    expect(fs.existsSync(idle)).toBe(false);
    expect(out).toMatch(
      new RegExp(`KEEP  \\(guarded\\)   ${busy}: process \\d+ \\(sleep\\) has its cwd`)
    );
    expect(fs.existsSync(busy)).toBe(true);
  }, 60_000);
});
