import { describe, expect, it, vi } from 'vitest';

// Subprocess contract suite: these tests drive REAL child processes, so their
// wall time scales with machine load, not with the code under test. vitest's
// 5000ms default is a UNIT-test budget: the slowest test here measures 402ms
// solo, and the pre-push hook runs this file in a 90-file suite at full width,
// where contention has been measured to stretch these runs by 7.1x and time
// them out. 90s is 223x the measured solo runtime - past anything observed,
// and still a real bound, so a genuinely hung child still fails the suite.
// File-scoped on purpose: no global testTimeout, no --no-file-parallelism.
vi.setConfig({ testTimeout: 90_000 });
import {
  readFileSync,
  existsSync,
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  renameSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parse } from 'yaml';
import {
  classifyChangedPaths,
  classifyGitChanges,
  cssBeatJobInputs,
  gitEnvironmentForCwd,
} from '../../scripts/ci/classify-ci-changes.mjs';

const root = resolve(__dirname, '../..');
// accounting_postgres runs as nine matrix shards (2026-12-02,
// tests/ci-tells-the-truth-faster.law.test.ts). A suite step's only condition
// is the one shard that runs it: never a bypass, never a failure suppression.
const ONLY_ITS_SHARD = /^matrix\.shard == [1-9]$/;
const ci = parse(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'));
const native = parse(
  readFileSync(join(root, '.github/workflows/component-fixture-native-smoke.yml'), 'utf8')
);

describe('Player Command history qualification stays connected', () => {
  it.each([
    'scripts/ci/test-player-command-history.py',
    'scripts/qualification/player-command-history.sql',
    'supabase/migrations/20261012220618_player_history_authorizes_realtime_join_check_rows.sql',
    'supabase/migrations/20261012144105_player_command_history_reads_sanitized_staff_scope.sql',
  ])('selects accounting and its source checks for %s', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({ server: true, tests: true });
  });
  it('runs history through the checked totals owner once in required accounting shard four', () => {
    const steps = ci.jobs.accounting_postgres.steps.filter((step: { run?: string }) =>
      step.run?.includes('scripts/ci/test-player-command-hand-totals.py')
    );
    expect(steps).toHaveLength(1);
    expect(steps[0].run).toBe('python3 scripts/ci/test-player-command-hand-totals.py');
    expect(steps[0].if).toBe('matrix.shard == 4');
    expect(steps[0]['continue-on-error']).toBeUndefined();
    expect(
      ci.jobs.accounting_postgres.steps.filter((step: { run?: string }) =>
        step.run?.includes('scripts/ci/test-player-command-history.py')
      )
    ).toHaveLength(0);
    const contract = execFileSync(
      'python3',
      [
        '-c',
        `import ast, pathlib
tree = ast.parse(pathlib.Path('scripts/ci/test-player-command-hand-totals.py').read_text())
calls = [node for node in ast.walk(tree) if isinstance(node, ast.Call)
         and isinstance(node.func, ast.Attribute) and node.func.attr == 'run'
         and isinstance(node.func.value, ast.Name) and node.func.value.id == 'subprocess'
         and any(isinstance(value, ast.Constant) and value.value == 'scripts/ci/test-player-command-history.py'
                 for value in ast.walk(node))]
assert len(calls) == 1, 'History must have exactly one checked execution owner'
call = calls[0]
assert isinstance(call.args[0], ast.List) and len(call.args[0].elts) == 2
interpreter = call.args[0].elts[0]
assert isinstance(interpreter, ast.Attribute) and isinstance(interpreter.value, ast.Name)
assert interpreter.value.id == 'sys' and interpreter.attr == 'executable'
options = {item.arg: item.value for item in call.keywords}
assert isinstance(options.get('check'), ast.Constant) and options['check'].value is True
assert isinstance(options.get('timeout'), ast.Constant) and 0 < options['timeout'].value <= 300
owner = next(node for node in tree.body if isinstance(node, ast.Try))
cleanup = owner.finalbody[-1]
assert isinstance(cleanup, ast.Expr) and isinstance(cleanup.value, ast.Call)
assert ast.unparse(cleanup.value.func) == 'shutil.rmtree'
invocation = next(node for node in tree.body if isinstance(node, ast.Expr) and node.value is call)
assert invocation.lineno > owner.end_lineno, 'History must execute only after successful totals and cleanup'
print('checked bounded history execution after totals cleanup')`,
      ],
      { cwd: root, encoding: 'utf8' }
    );
    expect(contract.trim()).toBe('checked bounded history execution after totals cleanup');
  });
});

describe('Daily Bonus accounting qualification follows its actual inputs', () => {
  it.each([
    'src/components/daily-bonus/useDailyBonus.ts',
    'src/services/DailyBonusService.ts',
    'tests/sql/daily-bonus-one-claim.sql',
  ])('executes required accounting for %s', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({ server: true, tests: true });
  });
});

describe('Stable Admin owning transactions retain native qualification', () => {
  it.each([
    'scripts/qualify-stable-admin-floor.mjs',
    'scripts/qualify-stable-admin-close-selector.mjs',
    'scripts/qualification/stable-admin-close-selector/behavior.sql',
    'scripts/qualification/stable-admin-close-selector/source.test.mjs',
    'scripts/qualify-stable-admin-cancel-stops-pg17.mjs',
    'scripts/qualify-stable-admin-cancel-lane-pg17.mjs',
    'scripts/qualification/stable-admin-cancel-lane/owners.json',
    'scripts/qualification/stable-admin-floor/bootstrap.sql',
    'scripts/qualification/stable-admin-cancel-stops/originals.json',
    'scripts/ci/schema-manifest.d/stable-admin-engine-operator.json',
    'scripts/ci/schema-manifest.d/stable-admin-emergency-stops.json',
  ])('selects the required accounting matrix and source contracts for %s', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({ server: true, tests: true });
  });

  it('runs each real PostgreSQL 17 qualifier once and joins its result in the required engine check', () => {
    for (const driver of ['floor', 'close-selector', 'cancel-stops-pg17', 'cancel-lane-pg17']) {
      const steps = ci.jobs.accounting_postgres.steps.filter((step: { run?: string }) =>
        step.run?.includes(`node scripts/qualify-stable-admin-${driver}.mjs`)
      );
      expect(steps).toHaveLength(1);
      expect(steps[0].if).toMatch(ONLY_ITS_SHARD);
      expect(steps[0]['continue-on-error']).toBeUndefined();
      expect(steps[0].env.PG_BIN).toBe('/usr/lib/postgresql/17/bin');
      expect(steps[0].env.TMPDIR).toBe('${{ runner.temp }}');
    }
    expect(ci.jobs.server.needs).toContain('accounting_postgres');
    expect(ci.jobs.server.name).toBe('Server Engine (typecheck + tests)');
    const joinStep = ci.jobs.server.steps.find(
      (step: { env?: Record<string, string> }) => step.env?.ACCOUNTING_RESULT
    );
    expect(joinStep.env.ACCOUNTING_RESULT).toBe('${{ needs.accounting_postgres.result }}');
    expect(joinStep.run).toContain('"accounting:$ACCOUNTING_RESULT"');
    expect(joinStep.run).toContain('exit 1');
  });
});

it('runs the real Diamond playfields once with an isolated software-rendering worker and one visible retry', () => {
  const beat = ci.jobs['css-beats-e2e'].steps.find(
    (step: { name?: string }) => step.name === "Run the beats against this commit's CSS"
  );
  // Its own job since 2026-10-01, beside the beats; css-beats-gate requires both.
  const playfieldStep = ci.jobs['diamond-playfield-e2e'].steps.find(
    (step: { name?: string }) => step.name === 'Run the Diamond playfields'
  );
  const commands = [beat.run, playfieldStep.run]
    .join('\n')
    .split('\n')
    .filter(
      (line: string) =>
        line.includes('playwright test') || line.includes('ui-test-selection.mjs browser')
    );
  const playfields = commands.filter((line: string) =>
    line.includes('tests/e2e/css/diamond-games-playfield.spec.ts')
  );
  expect(beat.run).not.toContain('tests/e2e/css/diamond-games-playfield.spec.ts');
  expect(playfields).toHaveLength(1);
  expect(playfields[0]).toContain('--workers=1');
  // One retry since 2026-09-26, and a retried pass is named, never hidden:
  // the JSON report feeds the flaky-case summary step that follows.
  expect(playfields[0]).toContain('--retries=1');
  expect(playfields[0]).toContain('--reporter=line,json');
  expect(playfields[0]).toContain(
    'PLAYWRIGHT_JSON_OUTPUT_NAME="$RUNNER_TEMP/diamond-playfield-report.json"'
  );
  expect(playfields[0]).not.toContain('tests/e2e/multi-table.spec.ts');
  expect(commands.some((line: string) => line.includes('tests/e2e/multi-table.spec.ts'))).toBe(
    true
  );
});

describe('cash lobby verification reaches the existing browser gate', () => {
  it.each([
    'tests/e2e/global-setup.ts',
    'tests/e2e/live-animations.spec.ts',
    'tests/e2e/mobile-lobby-chrome.spec.ts',
    'tests/e2e/production-live-table-realtime.spec.ts',
    'tests/e2e/support/cashLobbyOverlays.ts',
    'tests/e2e/support/observationDeadline.ts',
    'tests/e2e/support/initialTableOwnership.ts',
  ])('runs browser regressions when the individual input changes: %s', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({
      src: true,
      tests: true,
      server: false,
    });
  });

  it('does not route unrelated unit tests or similarly named notes to the browser build', () => {
    expect(classifyChangedPaths(['tests/unit/unrelated.test.ts']).src).toBe(false);
    expect(classifyChangedPaths(['tests/e2e/support/cashLobbyOverlays.ts.md']).src).toBe(false);
    expect(classifyChangedPaths(['tests/e2e/live-animations.spec.ts.md']).src).toBe(false);
  });
});

describe('every input the CSS Beat job runs admits that job (2026-10-21)', () => {
  // Read independently of the classifier: the job's own steps, parsed as YAML.
  const beatSteps: string[] = (ci.jobs['css-beats-e2e'].steps as Array<{ run?: string }>)
    .map((step) => step.run || '')
    .filter(Boolean);
  const namedSpecs = [
    ...new Set(beatSteps.join('\n').match(/tests\/e2e\/[A-Za-z0-9_./-]+\.spec\.ts/g) || []),
  ];
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;
  const configSpecs = [...beatSteps.join('\n').matchAll(/npm run (test:e2e:[a-z0-9-]+)/g)].map(
    ([, name]) => {
      const config = /--config=([^\s]+)/.exec(scripts[name])![1];
      const text = readFileSync(join(root, config), 'utf8');
      const dir = /testDir:\s*['"]\.\/([^'"]+)['"]/.exec(text)![1];
      const match = /testMatch:\s*\/(.+)\/[a-z]*,/.exec(text)![1];
      return `${dir}/${match.replace(/\\/g, '').replace(/\$$/, '')}`;
    }
  );

  it('finds the job and its specs (a parse that finds nothing is not a pass)', () => {
    expect(namedSpecs.length).toBeGreaterThanOrEqual(20);
    expect(namedSpecs).toContain('tests/e2e/table-proportions.spec.ts');
    expect(configSpecs).toEqual(
      expect.arrayContaining([
        'tests/e2e/customization-studios.spec.ts',
        'tests/e2e/financial-decision-human-path.spec.ts',
        'tests/push-browser/push-enrollment-optin.spec.ts',
      ])
    );
  });

  it.each([
    'tests/e2e/table-proportions.spec.ts',
    'tests/e2e/top-rail-seat.spec.ts',
    'tests/e2e/pot-above-chips.spec.ts',
    'tests/e2e/hero-card-row.spec.ts',
    'tests/e2e/fixtures/table-art/vip_wolf@2x.webp',
    'tests/e2e/fixtures/TablePage.before.css',
    'tests/e2e/support/feltHarness.mjs',
  ])('the PR #7627 inputs that skipped the job now admit it: %s', (path) => {
    expect(classifyChangedPaths([path]).src).toBe(true);
  });

  /**
   * A WORKFLOW THAT IS NOT ci.yml DOES NOT ADMIT THE BROWSER (2026-11-07).
   * `wide` admitted every job for any .github/workflows/ file, so a pull
   * request touching backup-engine.yml, two laws and docs/laws.d/ ran the
   * full CSS Beat (Chromium + WebKit, 10 shards x 2 partitions) and Diamond
   * playfield suites and went red on a flake its diff could not reach. No
   * src-gated job (Production Build, browser harness, CSS Beat, Diamond
   * playfield) reads any workflow but ci.yml, which both defines them and is
   * what cssBeatJobInputs() parses. The server shards and unit suite still
   * run for every workflow change: dozens of tests read workflow YAML.
   */
  it.each([
    '.github/workflows/backup-engine.yml',
    '.github/workflows/publish-club-arena.yml',
    '.github/workflows/stage-engine-release.yml',
    '.github/workflows/auto-deploy-hetzner.yml',
    '.github/workflows/production-integrity-audit.yml',
    '.github/workflows/component-fixture-native-smoke.yml',
    '.github/workflows/release-component-qualification.yml',
  ])('a change to %s keeps the server and unit gates and skips the browser', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({
      src: false,
      server: true,
      tests: true,
    });
  });

  it('the exact diff that paid the browser fan-out on 2026-11-07 no longer does', () => {
    expect(
      classifyChangedPaths([
        '.github/workflows/backup-engine.yml',
        'tests/dr-posture.law.test.ts',
        'tests/a-backup-engine-is-isolated.law.test.ts',
        'docs/laws.d/a-backup-engine-is-isolated.md',
      ])
    ).toEqual({ src: false, server: true, tests: true, phase4: false, fixture: false });
  });

  it.each([
    ['.github/workflows/ci.yml'],
    ['package.json'],
    ['package-lock.json'],
    ['vite.config.ts'],
    ['vitest.config.ts'],
    ['tsconfig.json'],
    ['playwright.config.ts'],
    ['scripts/ci/classify-ci-changes.mjs'],
    ['scripts/ci/ui-test-selection.mjs'],
    ['scripts/ci/fixture-native-gate.mjs'],
    ['scripts/ci/publisher-ui-selection-base.mjs'],
    ['src/App.tsx'],
    ['tests/e2e/hero-cards-no-glitch.spec.ts'],
    ['tests/e2e/global-setup.ts'],
    // The narrowing is per path, never per diff: a workflow beside a
    // browser input still runs the browser.
    ['.github/workflows/backup-engine.yml', 'src/pages/TablePage.tsx'],
    ['.github/workflows/backup-engine.yml', 'tests/e2e/hero-cards-no-glitch.spec.ts'],
  ])('still admits the browser and build for %j', (paths) => {
    expect(classifyChangedPaths(paths).src).toBe(true);
  });

  it('every other wide input admits src exactly as before; only the workflow alternative narrowed', () => {
    const source = readFileSync(join(root, 'scripts/ci/classify-ci-changes.mjs'), 'utf8');
    const wide = source.match(/^const wide =\n\s*(\/.*\/);$/m)?.[1];
    const wideClient = source.match(/^const wideClient =\n\s*(\/.*\/);$/m)?.[1];
    expect(wide).toBeDefined();
    expect(wideClient).toBeDefined();
    expect(wideClient).toBe(
      wide!.replace('\\.github\\/workflows\\/', '\\.github\\/workflows\\/ci\\.yml$')
    );
    // And src is the only flag that reads the narrowed pattern.
    expect(source).toContain('const broadClient = matches(wideClient);');
    expect(source.match(/broadClient \|\|/g)).toHaveLength(1);
    expect(source).toMatch(/src:\n\s*broadClient \|\|/);
  });

  it('admits the job for every spec it names or selects through a config', () => {
    const skipped = [...namedSpecs, ...configSpecs].filter(
      (path) => !classifyChangedPaths([path]).src
    );
    expect(skipped).toEqual([]);
  });

  it('still keeps production-only specs, unit tests and notes off the browser build', () => {
    expect(classifyChangedPaths(['tests/e2e/production-mobile-lobby-chrome.spec.ts']).src).toBe(
      false
    );
    expect(classifyChangedPaths(['tests/unit/unrelated.test.ts']).src).toBe(false);
    expect(classifyChangedPaths(['tests/e2e/fixtures/table-art/README.md']).src).toBe(false);
  });

  it('answers could-not-tell when the workflow is unreadable, never an empty list', () => {
    const empty = mkdtempSync(join(tmpdir(), 'css-beat-inputs-'));
    try {
      expect(cssBeatJobInputs(empty)).toBeNull();
      mkdirSync(join(empty, '.github/workflows'), { recursive: true });
      writeFileSync(join(empty, '.github/workflows/ci.yml'), 'jobs:\n  other:\n    steps: []\n');
      writeFileSync(join(empty, 'package.json'), '{"scripts":{}}');
      expect(cssBeatJobInputs(empty)).toBeNull();
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe('build provenance changes reach the existing client verification', () => {
  it('runs Production Build, CSS Beat and client tests for the exact stamper path', () => {
    expect(classifyChangedPaths(['scripts/stamp-build-provenance.mjs'])).toEqual({
      src: true,
      server: false,
      tests: true,
      phase4: false,
      fixture: false,
    });
  });

  it.each([
    'scripts/stamp-build-provenance.mjs.md',
    'scripts/stamp-build-provenance.mjsx',
    'scripts/ci/stamp-build-provenance.mjs',
    'docs/scripts/stamp-build-provenance.mjs',
  ])('does not select client checks for a lookalike path: %s', (path) => {
    expect(classifyChangedPaths([path])).toEqual({
      src: false,
      server: false,
      tests: false,
      phase4: false,
      fixture: false,
    });
  });
});

type GitFixture = {
  directory: string;
  base: string;
  git: (...args: string[]) => string;
  write: (name: string, value?: string) => void;
  commit: () => string;
};

function withGitFixture(check: (fixture: GitFixture) => void) {
  const directory = mkdtempSync(join(tmpdir(), 'fixture-ci-git-'));
  try {
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: directory,
        env: gitEnvironmentForCwd(),
        encoding: 'utf8',
      }).trim();
    const write = (name: string, value = 'fixture') => {
      const path = join(directory, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, value);
    };
    const commit = () => {
      git('add', '--all');
      git(
        '-c',
        'user.name=Fixture CI Test',
        '-c',
        'user.email=fixture@invalid',
        'commit',
        '-qm',
        'fixture commit'
      );
      return git('rev-parse', 'HEAD');
    };
    git('init', '-q');
    write('docs/baseline.md');
    write('operations/release/fixture/provider.mjs');
    const base = commit();
    check({ directory, git, write, commit, base });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe('BBJ source changes reach their existing accounting verification', () => {
  it.each([
    'scripts/ci/test-bbj-bank-replay.py',
    'scripts/ci/probes/bbj-bank-replay/funded/source/internal-ledger-native-fixture-0006/build/10-historical-schema.sql',
  ])('runs the accounting job for the individual affected path %s', (path) => {
    expect(classifyChangedPaths([path]).server).toBe(true);
  });

  it('keeps unrelated documentation and similarly named scripts outside accounting', () => {
    for (const path of [
      'docs/bbj-notes.md',
      'scripts/ci/test-bbj-bank-replay.py.md',
      'scripts/ci/probes/bbj-bank-replay-other/fixture.sql',
    ]) {
      expect(classifyChangedPaths([path]).server).toBe(false);
    }
  });

  it('retains receipts after attempted BBJ execution without converting failures to success', () => {
    const steps = ci.jobs.accounting_postgres.steps;
    const invoke = steps.find((step: { id?: string }) => step.id === 'bbj');
    const receipt = steps.find((step: { id?: string }) => step.id === 'bbj_evidence');
    const upload = steps.find(
      (step: { name?: string }) => step.name === 'Retain BBJ accounting receipts'
    );
    expect(invoke.run).toContain('test_retain_evidence.py');
    expect(invoke.run).toContain('python3 scripts/ci/test-bbj-bank-replay.py');
    expect(invoke['continue-on-error']).toBeUndefined();
    const timing = steps.find((step: { id?: string }) => step.id === 'bbj_timing');
    expect(ci.jobs.accounting_postgres.permissions).toEqual({
      contents: 'read',
      actions: 'read',
    });
    expect(timing.env.GH_TOKEN).toBe('${{ github.token }}');
    expect(invoke.env.GH_TOKEN).toBeUndefined();
    expect(invoke.env.GITHUB_TOKEN).toBeUndefined();
    expect(invoke.env.BBJ_JOB_TIMING_FILE).toBe(
      '${{ runner.temp }}/bbj-job-timing-${{ github.run_id }}-${{ github.run_attempt }}.json'
    );

    expect(receipt.if).toBe(
      "always() && matrix.shard == 1 && (steps.bbj.outcome != 'skipped' || steps.bbj_timing.outcome == 'failure' || steps.bbj_timing.outcome == 'cancelled')"
    );
    expect(receipt.env.BBJ_STEP_OUTCOME).toBe('${{ steps.bbj.outcome }}');
    expect(upload.if).toBe(
      "always() && matrix.shard == 1 && steps.bbj_evidence.outputs.ready == 'true'"
    );
    expect(upload.uses).toBe('actions/upload-artifact@v4');
    expect(upload.with.path).toBe('artifacts/bbj-bank-replay/');
    expect(upload.with['if-no-files-found']).toBe('error');
    expect(upload.with['retention-days']).toBe(3);
    expect(upload['continue-on-error']).toBeUndefined();
  });
});

function withForeignGitContext(directory: string, extended: boolean, check: () => void) {
  // The hostile context points only to a disposable decoy, never the checkout
  // whose pre-push hook may be running this test.
  const gitDirectory = join(directory, '.git');
  try {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('GIT_')) vi.stubEnv(key, undefined);
    }
    vi.stubEnv('GIT_DIR', gitDirectory);
    if (extended) {
      for (const [key, value] of Object.entries({
        GIT_WORK_TREE: directory,
        GIT_COMMON_DIR: gitDirectory,
        GIT_INDEX_FILE: join(gitDirectory, 'index'),
        GIT_OBJECT_DIRECTORY: join(gitDirectory, 'objects'),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: join(gitDirectory, 'objects'),
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.bare',
        GIT_CONFIG_VALUE_0: 'true',
        GIT_CONFIG_PARAMETERS: "'core.bare=true'",
      }))
        vi.stubEnv(key, value);
    }
    check();
  } finally {
    vi.unstubAllEnvs();
  }
}

describe('required CI owns native fixture verification', () => {
  it.each([
    'scripts/ci/test-hand-submission.py',
    'scripts/ci/build-hand-submission-migration.py',
    'scripts/ci/probes/hand-submission-authority.sql',
    'scripts/ci/probes/hand-submission-successor.sql',
    'scripts/ci/probes/hand-submission-native.sql',
    'scripts/ci/probes/hand-submission-disposition.spec',
    'scripts/ci/probes/hand-submission-owner.spec',
    'scripts/ci/probes/hand-submission-maintenance.spec',
    'scripts/ci/fixtures/hand-submission/current-authorities-20260918.json',
  ])('enforces actual retained submission qualification for %s', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({
      server: true,
      tests: true,
    });
  });

  it('enforces and retains original submission and successor native proof', () => {
    const steps = ci.jobs.accounting_postgres.steps;
    const native = steps.filter((step: { run?: string }) =>
      step.run?.includes('python3 scripts/ci/test-hand-submission.py')
    );
    expect(native).toHaveLength(1);
    expect(native[0].id).toBe('hand_submission');
    expect(native[0]['continue-on-error']).not.toBe(true);
    expect(native[0].env.PG_ISOLATION_TESTER).toBe(
      '${{ github.workspace }}/artifacts/postgresql-17-isolationtester/toolchain/lib/pgxs/src/test/isolation/isolationtester'
    );
    expect(native[0].run).toContain('--pg-bin "$POKER_AUDIT_PG_BIN"');
    expect(native[0].run).toContain('--evidence artifacts/hand-submission');
    const artifact = steps.find(
      (step: { with?: { path?: string } }) => step.with?.path === 'artifacts/hand-submission/'
    );
    expect(artifact).toBeDefined();
    expect(artifact.if).toContain('always()');
    expect(artifact.if).toContain('steps.hand_submission.outcome');
    expect(artifact.with['if-no-files-found']).toBe('error');
  });

  it.each([
    'scripts/ci/test-f06-drained-custody.py',
    'scripts/ci/build-f06-drained-custody.py',
    'scripts/ci/build-f06-mixed-custody.py',
    'scripts/ci/probes/f06-mixed-custody.sql',
    'scripts/ci/probes/f06-mixed-custody-authority.sql',
    'scripts/ci/probes/f06-mixed-movement-authority.sql',
    'scripts/ci/probes/f06-mixed-restart-qualification.py',
    'scripts/ci/schema-manifest.d/f06-mixed-custody.json',
    'scripts/ci/probes/f06-drained-custody.sql',
    'scripts/ci/probes/f06-drained-custody.spec',
    'scripts/ci/probes/f06-drained-custody-authority.sql',
    'scripts/ci/fixtures/f06-drained-custody/installed-mixed-authority.json',
    'scripts/ci/fixtures/f06-drained-custody/installed-paid-dependency.sql',
    'scripts/ci/schema-manifest.d/f06-drained-custody.json',
    'scripts/ci/test-f06-movement-admission.py',
    'scripts/ci/probes/f06-movement-admission.sql',
    'scripts/ci/probes/f06-movement-admission.spec',
    'scripts/ci/probes/f06-movement-opening.sql',
    'scripts/ci/fixtures/f06-movement-admission/current-movement-receipt.json',
    'scripts/ci/fixtures/f06-movement-admission/current-movement-authorities.json',
    'scripts/ci/fixtures/f06-movement-admission/current-public-f06.json',
    'scripts/ci/fixtures/f06-movement-admission/current-final-relations.json',
    'scripts/ci/fixtures/f06-movement-admission/current-control-relations.json',
    'scripts/ci/fixtures/f06-movement-admission/current-private-authorities.json',
    'scripts/ci/fixtures/f06-movement-admission/g8-generation-dependency-catalog-1234.json',
    'scripts/ci/fixtures/f06-movement-admission/g8-generation-dependency-functions-1234.json',
    'scripts/ci/schema-manifest.d/f06-movement-admission.json',
    'tests/operations/f06-movement-results.test.py',
    'supabase/migrations/20260918095135_parked_tournament_movement_requires_canonical_custody.sql',
  ])('enforces movement custody qualification for fixture input %s', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({
      server: true,
      tests: true,
    });
  });

  it.each([
    'scripts/ci/test-f06-movement-admission.py.backup',
    'scripts/ci/fixtures/f06-movement-admission-other/readme.json',
    'scripts/ci/probes/f06-movement-opening.sql.notes',
    'docs/changelog/movement-custody.md',
  ])('does not widen movement qualification to unrelated input %s', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({
      server: false,
      tests: false,
    });
  });

  it('runs native movement custody and retains failed qualification evidence', () => {
    const steps = ci.jobs.accounting_postgres.steps;
    const calls = steps.filter((step: { run?: string }) =>
      step.run?.includes('scripts/ci/test-f06-movement-admission.py')
    );
    expect(calls).toHaveLength(1);
    const movement = calls[0];
    expect(movement.id).toBe('f06_movement_admission');
    expect(movement.run).toContain('python3 scripts/ci/test-f06-drained-custody.py');
    expect(movement.run).toContain(
      '--evidence "$RUNNER_TEMP/f06-movement-admission/drained-custody"'
    );
    expect(movement.run).toContain('tee "$RUNNER_TEMP/f06-movement-admission/drained-custody.log"');
    expect(movement.run).toContain('python3 tests/operations/f06-movement-results.test.py');
    expect(movement.run).toContain('--root "$GITHUB_WORKSPACE"');
    expect(movement.run).toContain('--pg-bin "$PG_BIN"');
    expect(movement.run).toContain('--evidence "$RUNNER_TEMP/f06-movement-admission/native"');
    expect(movement.run).toContain('set -euo pipefail');
    expect(movement.run).toContain('mkdir -p "$RUNNER_TEMP/f06-movement-admission"');
    expect(movement.run).toContain(
      'tee "$RUNNER_TEMP/f06-movement-admission/result-validator.log"'
    );
    expect(movement.run).toContain('tee "$RUNNER_TEMP/f06-movement-admission/qualification.log"');
    expect(movement.env.PG_BIN).toBe('/usr/lib/postgresql/17/bin');
    expect(movement.env.PG_ISOLATION_TESTER).toBe(
      '${{ github.workspace }}/artifacts/postgresql-17-isolationtester/toolchain/lib/pgxs/src/test/isolation/isolationtester'
    );
    expect(movement['continue-on-error']).toBeUndefined();
    expect(movement.if).toMatch(ONLY_ITS_SHARD);
    const artifact = steps.find(
      (step: { name?: string }) => step.name === 'Retain parked movement custody evidence'
    );
    expect(artifact.uses).toBe('actions/upload-artifact@v4');
    expect(artifact.if).toContain('always()');
    expect(artifact.if).toContain('steps.f06_movement_admission.outcome');
    expect(artifact.if).toContain('["success", "failure", "cancelled"]');
    expect(artifact.with.path).toBe('${{ runner.temp }}/f06-movement-admission/');
    expect(artifact.with['if-no-files-found']).toBe('error');
    expect(artifact.with['retention-days']).toBe(7);
  });

  it('declares qualified pending movement objects without a production installation claim', () => {
    const fragment = JSON.parse(
      readFileSync(join(root, 'scripts/ci/schema-manifest.d/f06-movement-admission.json'), 'utf8')
    );
    expect(fragment.functions).toEqual([
      'fn_f06_admit_parked_movement',
      'smarter_private.f06_movement_immutable',
      'smarter_private.f06_movement_permits',
      'smarter_private.f06_movement_prior',
      'smarter_private.f06_assert_movement',
      'smarter_private.f06_movement_transition_guard',
    ]);
    expect(fragment.tables).toEqual(['smarter_private.f06_movement_admissions']);
    expect(fragment.columns['smarter_private.f06_movement_admissions']).toEqual([
      'admission_id',
      'tournament_id',
      'lease_generation',
      'table_id',
      'lifecycle',
      'break_id',
      'custody_id',
      'revision',
      'requested_revision',
      'proof',
      'proof_hash',
      'created_at',
    ]);
    expect(fragment._comment).toContain('Pending');
    expect(fragment._comment).toContain('not a production installation claim');
  });

  it.each([
    'scripts/ci/test-original-paid-custody.py',
    'scripts/ci/build-original-paid-custody.py',
    'scripts/ci/original_paid_custody_native.py',
    'scripts/ci/probes/original-paid-custody-authority.sql',
    'scripts/ci/fixtures/original-paid-custody/owner-races.spec',
    'scripts/ci/fixtures/original-paid-custody/purchase-prevention.sql',
    'scripts/ci/fixtures/original-paid-custody/activation-guard.json',
    'scripts/ci/fixtures/original-paid-custody/conserved-hand.sql',
    'scripts/ci/fixtures/original-paid-custody/hand-authorities.json',
    'scripts/ci/fixtures/original-paid-custody/hand-dependencies.json',
    'scripts/ci/fixtures/original-paid-custody/hand-relations.json',
    'scripts/ci/fixtures/original-paid-custody/hand-postcommit.json',
    'scripts/ci/fixtures/original-paid-custody/hand-postcommit-tables.json',
    'supabase/migrations/20260918093004_original_paid_tournament_stack_keeps_its_custody.sql',
    'supabase/migrations/20260918125231_tournament_felt_guard_recognizes_conserved_hands.sql',
  ])('enforces original paid entry custody qualification for %s', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({
      server: true,
      tests: true,
    });
  });

  it('runs the actual original paid custody owner and retains failures', () => {
    const steps = ci.jobs.accounting_postgres.steps;
    const native = steps.filter((step: { run?: string }) =>
      step.run?.includes('scripts/ci/test-original-paid-custody.py')
    );
    expect(native).toHaveLength(1);
    expect(native[0].id).toBe('original_paid_custody');
    expect(native[0].run).toContain('scripts/ci/build-original-paid-custody.py --check');
    expect(native[0].run).toContain('--pg-bin "$PG_BIN"');
    expect(native[0].env.PG_BIN).toBe('/usr/lib/postgresql/17/bin');
    expect(native[0].env.PG_ISOLATION_TESTER).toContain('isolationtester');
    expect(native[0]['continue-on-error']).toBeUndefined();
    expect(native[0].if).toMatch(ONLY_ITS_SHARD);
    const artifact = steps.find(
      (step: { name?: string }) => step.name === 'Retain original paid custody evidence'
    );
    expect(artifact.uses).toBe('actions/upload-artifact@v4');
    expect(artifact.if).toContain('always()');
    expect(artifact.if).toContain('steps.original_paid_custody.outcome');
    expect(artifact.with['if-no-files-found']).toBe('error');
  });

  it.each([
    'scripts/ci/test-f06-accepted-elimination.py',
    'scripts/ci/build-f06-elimination-migration.py',
    'scripts/ci/probes/f06-accepted-elimination.sql',
    'scripts/ci/probes/f06-accepted-elimination.spec',
    'scripts/ci/fixtures/f06-accepted-elimination/current-authorities-20260918.json',
    'tests/operations/f06-elimination-results.test.py',
    'supabase/migrations/20260918082449_accepted_elimination_preserves_f06_source_custody.sql',
  ])('enforces accepted elimination custody qualification for %s', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({
      server: true,
      tests: true,
    });
  });

  it('runs the actual accepted elimination callers and retains failures', () => {
    const steps = ci.jobs.accounting_postgres.steps;
    const native = steps.filter((step: { run?: string }) =>
      step.run?.includes('scripts/ci/test-f06-accepted-elimination.py')
    );
    expect(native).toHaveLength(1);
    expect(native[0].id).toBe('f06_accepted_elimination');
    expect(native[0].run).toContain('tests/operations/f06-elimination-results.test.py');
    expect(native[0].run).toContain('--pg-bin "$PG_BIN"');
    expect(native[0].env.PG_BIN).toBe('/usr/lib/postgresql/17/bin');
    expect(native[0].env.PG_ISOLATION_TESTER).toContain('isolationtester');
    expect(native[0]['continue-on-error']).toBeUndefined();
    expect(native[0].if).toMatch(ONLY_ITS_SHARD);
    const artifact = steps.find(
      (step: { name?: string }) => step.name === 'Retain accepted elimination custody evidence'
    );
    expect(artifact.uses).toBe('actions/upload-artifact@v4');
    expect(artifact.if).toContain('always()');
    expect(artifact.if).toContain('steps.f06_accepted_elimination.outcome');
    expect(artifact.with['if-no-files-found']).toBe('error');
  });

  it.each([
    'scripts/ci/test-f06-shared-hand-lane.py',
    'scripts/ci/probes/f06-shared-hand-lane/interrupted-postflop/qualify.py',
    'scripts/ci/probes/f06-shared-hand-lane/interrupted-postflop/fixture.sql',
    'scripts/ci/probes/f06-shared-hand-lane/interrupted-postflop/capsule-disposition-contract.sql',
    'scripts/ci/probes/f06-shared-hand-lane/interrupted-postflop/floor-prerequisite.sql',
    'scripts/ci/probes/f06-shared-hand-lane/interrupted-postflop/actual-disposition-guards.sql',
    'supabase/migrations/20261029011340_legacy_postflop_void_preserves_original_principal.sql',
    'scripts/ci/probes/f06-shared-hand-lane/unsettled_qualification.py',
    'scripts/ci/probes/f06-shared-hand-lane/successor_qualification.py',
    'scripts/ci/probes/f06-shared-hand-lane/generation_qualification.py',
    'scripts/ci/probes/f06-shared-hand-lane/mixed_qualification.py',
    'scripts/ci/probes/f06-shared-hand-lane/mixed_cohort_qualification.py',
    'scripts/ci/probes/f06-shared-hand-lane/mixed-cohort-fixtures.sql',
    'scripts/ci/probes/f06-shared-hand-lane/mixed-authority.sql',
    'scripts/ci/probes/f06-shared-hand-lane/mixed-fixture.sql',
    'scripts/ci/probes/f06-shared-hand-lane/build-mixed-migration.py',
    'supabase/migrations/20260918065923_mixed_generation_disposition_preserves_committed_stacks.sql',
    'scripts/ci/probes/f06-shared-hand-lane/generation-authority.sql',
    'scripts/ci/probes/f06-shared-hand-lane/generation-preimages.json',
    'scripts/ci/probes/f06-shared-hand-lane/build-generation-migration.py',
    'supabase/migrations/20260918064213_interrupted_tournament_generation_disposition.sql',
    'scripts/ci/probes/f06-shared-hand-lane/prepared_cancellation_qualification.py',
    'scripts/ci/probes/f06-shared-hand-lane/snapshot_index_qualification.py',
    'scripts/ci/probes/f06-shared-hand-lane/snapshot-index/build-online.sql',
    'supabase/migrations/20260918130650_hand_snapshot_table_and_hand_access_path.sql',
    'scripts/ci/probes/f06-shared-hand-lane/no_start_continuation_qualification.py',
    'scripts/ci/probes/f06-shared-hand-lane/no-start-fixture.sql',
    'supabase/migrations/20260918094425_continue_positively_never_started_last_table_parks_without_m.sql',
    'scripts/ci/probes/f06-shared-hand-lane/prepared-preimages.json',
    'scripts/ci/probes/f06-shared-hand-lane/unsettled-preimages.json',
    'scripts/ci/probes/f06-shared-hand-lane/unsettled-authority.sql',
    'scripts/ci/probes/f06-shared-hand-lane/unsettled-bindings.json',
    'scripts/ci/probes/f06-shared-hand-lane/unsettled-fixture.sql',
    'scripts/ci/probes/f06-shared-hand-lane/unsettled-freeze-preimages.sql',
    'scripts/ci/probes/f06-shared-hand-lane/build-unsettled-migration.py',
    'scripts/ci/probes/f06-shared-hand-lane/build-spin-prior-migration.py',
    'scripts/ci/probes/f06-shared-hand-lane/spin-prior-boundary.sql',
    'scripts/ci/probes/f06-shared-hand-lane/spin-prior-current-guard.sql',
    'scripts/ci/probes/f06-shared-hand-lane/spin-prior-fixture.sql',
    'scripts/ci/probes/f06-shared-hand-lane/spin_prior_qualification.py',
    'scripts/ci/probes/f06-shared-hand-lane/spin-prior-ended-dispatch.sql',
    'scripts/ci/probes/f06-shared-hand-lane/spin-prior-refusal-preimages.json',
    'scripts/ci/probes/f06-shared-hand-lane/spin-prior-retention-prefix.sql',
    'scripts/ci/probes/f06-shared-hand-lane/spin-prior-current-journal.sql',
    'scripts/ci/probes/f06-shared-hand-lane/spin-prior-continuation-dependency.sql',
    'scripts/ci/probes/f06-shared-hand-lane/spin-prior-continuation-postimages.json',
    'supabase/migrations/20260918092117_spin_interrupted_hands_retain_their_prior_committed_stacks.sql',
    'scripts/ci/probes/f06-shared-hand-lane/build-completed-mtt-migration.py',
    'scripts/ci/probes/f06-shared-hand-lane/completed-mtt-boundary.sql',
    'scripts/ci/probes/f06-shared-hand-lane/completed-mtt-fixture.sql',
    'scripts/ci/probes/f06-shared-hand-lane/completed-mtt-index-contract.sql',
    'scripts/ci/probes/f06-shared-hand-lane/completed-mtt-paid-dependency.sql',
    'scripts/ci/probes/f06-shared-hand-lane/completed-mtt-paid-preimages.json',
    'scripts/ci/probes/f06-shared-hand-lane/completed_mtt_qualification.py',
    'supabase/migrations/20260918130733_completed_unaccepted_mtt_snapshots_retain_their_committed_st.sql',
    'scripts/ci/probes/f06-shared-hand-lane/build-interrupted-custody-migration.py',
    'scripts/ci/probes/f06-shared-hand-lane/snapshot-absent-spin-cards.sql',
    'scripts/ci/probes/f06-shared-hand-lane/snapshot-absent-spin-fixture.sql',
    'scripts/ci/probes/f06-shared-hand-lane/completed-mtt-earlier-receipts.sql',
    'scripts/ci/probes/f06-shared-hand-lane/completed-mtt-earlier-receipts-fixture.sql',
    'scripts/ci/probes/f06-shared-hand-lane/interrupted_custody_qualification.py',
    'scripts/ci/probes/f06-shared-hand-lane/build-earlybird-projected-migration.py',
    'scripts/ci/probes/f06-shared-hand-lane/earlybird-original-projected-witness.json',
    'scripts/ci/probes/f06-shared-hand-lane/earlybird-projected-fixture.sql',
    'scripts/ci/probes/f06-shared-hand-lane/earlybird_projected_qualification.py',
    'supabase/migrations/20260918232101_earlybird_original_projected_evidence_retains_truthful_dispo.sql',
    'scripts/ci/probes/f06-shared-hand-lane/snapshot_retention_qualification.py',
    'scripts/ci/probes/f06-shared-hand-lane/snapshot-retention-preimage.json',
    'supabase/migrations/20260918230713_unresolved_hand_permits_retain_their_original_snapshots.sql',
    'scripts/ci/build-f06-retired-origin.py',
    'scripts/ci/build-f06-stopped-bank-custody.py',
    'scripts/ci/probes/f06-shared-hand-lane/stopped-bank-fixture.sql',
    'scripts/ci/probes/f06-shared-hand-lane/stopped_bank_qualification.py',
    'scripts/ci/probes/f06-shared-hand-lane/stopped_cancelled_qualification.py',
    'scripts/ci/probes/f06-shared-hand-lane/stopped-cancelled-preimage.json',
    'supabase/migrations/20261106160107_a_stopped_bank_capture_retains_its_acknowledged_preparation_.sql',
    'scripts/ci/schema-manifest.d/f06-stopped-bank-custody.json',
    'supabase/migrations/20260919032212_stopped_mtt_banks_survive_their_original_owner_transfer.sql',
    'scripts/ci/probes/f06-retired-origin-authority.sql',
    'scripts/ci/probes/f06-retired-origin-cohorts.json',
    'scripts/ci/probes/f06-shared-hand-lane/retired-origin-fixture.sql',
    'scripts/ci/probes/f06-shared-hand-lane/retired_origin_qualification.py',
    'scripts/ci/schema-manifest.d/f06-retired-origin.json',
    'supabase/migrations/20260919024642_retired_original_managers_retain_authority_without_restoring.sql',
    'scripts/ci/probes/f06-shared-hand-lane/retained_mtt_qualification.py',
    'scripts/ci/probes/f06-shared-hand-lane/lease_reaper_qualification.py',
    'scripts/ci/probes/f06-shared-hand-lane/lease-reaper-preimage.json',
    'scripts/ci/schema-manifest.d/f06-lease-retention.json',
    'scripts/ci/schema-manifest.d/f06-retained-mtt-disposition.json',
    'scripts/ci/probes/f06-shared-hand-lane/retained-mtt-authority.sql',
    'scripts/ci/probes/f06-shared-hand-lane/retained-mtt-fixture.sql',
    'scripts/ci/probes/f06-shared-hand-lane/build-retained-mtt-migration.py',
    'supabase/migrations/20260918233825_retain_mixed_mtt_interrupted_hands_without_changing_custody_.sql',
    'supabase/migrations/20260918154419_interrupted_hands_preserve_original_custody_without_inventin.sql',
  ])('runs the existing accounting job for F06 input %s', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({
      server: true,
      tests: true,
    });
  });

  it('retains the actual F06 generation disposition result from the existing accounting owner', () => {
    const steps = ci.jobs.accounting_postgres.steps;
    const native = steps.filter((step: { run?: string }) =>
      step.run?.includes('python3 scripts/ci/test-f06-shared-hand-lane.py')
    );
    expect(native).toHaveLength(1);
    expect(native[0].id).toBe('f06_hand_authority');
    expect(native[0]['continue-on-error']).not.toBe(true);
    const artifact = steps.find((step: { with?: { path?: string } }) =>
      step.with?.path?.includes('artifacts/f06-shared-hand-lane/')
    );
    expect(artifact).toBeDefined();
    expect(artifact.if).toContain('always()');
    expect(artifact.if).toContain('steps.f06_hand_authority.outcome');
    expect(artifact.with['if-no-files-found']).toBe('error');
  });

  it.each([
    'scripts/ci/test-satellite-qualifiers.py',
    'scripts/ci/satellite_qualifier_fixture.py',
    'scripts/ci/satellite_qualifier_concurrency.py',
    'scripts/ci/satellite_entry_club_native.py',
    'scripts/ci/ordinary_terminal_transport.py',
    'scripts/ci/zero_pool_terminal_native.py',
    'scripts/ci/terminal_original_request_native.py',
    'scripts/ci/satellite_bubble_handoff.py',
    'scripts/ci/fixtures/terminal-original-request/custody-preimage.sql',
    'scripts/ci/fixtures/terminal-original-request/deal-consent.sql',
    'scripts/ci/fixtures/terminal-original-request/legacy-deal-votes.sql',
    'scripts/deploy/phase-three-versioned-final-deal.sql',
    'scripts/deploy/phase-three-activate-versioned-final-deal.sql',
    'server/scripts/qualify-terminal-intent.ts',
    'server/scripts/qualify-terminal-intent-transport.ts',
    'scripts/ci/fixtures/ordinary-terminal-transport/current-catalog.json',
    'scripts/ci/fixtures/ordinary-terminal-transport/spin-opening.sql',
    'server/scripts/qualify-ordinary-terminal-transport.ts',
    'scripts/ci/probes/satellite-entry-club-native.sql',
    'scripts/ci/fixtures/satellite-qualifiers/current-money-ddl-guard-20260917.json',
    'scripts/ci/probes/satellite-qualifiers-native.sql',
    'scripts/ci/probes/satellite-qualifier-reader.spec',
    'scripts/ci/probes/satellite-qualifier-finish.spec',
    'tests/operations/satellite-qualifier-results.test.py',
  ])('runs the existing accounting job for satellite input %s', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({
      server: true,
      tests: true,
    });
  });

  it.each([
    'scripts/ci/fixtures/tournament-abort/diamond/diamond_abort_native.py',
    'scripts/ci/fixtures/tournament-abort/diamond/authenticated-payout-guards.json',
  ])('runs existing accounting for authenticated Diamond payout input %s', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({ server: true, tests: true });
  });

  it('executes satellite settlement and retains exact receipts in accounting', () => {
    const steps = ci.jobs.accounting_postgres.steps;
    const satellite = steps.filter((step: { run?: string }) =>
      step.run?.includes('scripts/ci/test-satellite-qualifiers.py')
    );
    expect(satellite).toHaveLength(1);
    expect(satellite[0].run).toContain('satellite-qualifier-results.test.py');
    expect(satellite[0].run).toContain('--pg-bin "$PG_BIN"');
    expect(satellite[0].env.PG_BIN).toBe('/usr/lib/postgresql/17/bin');
    expect(satellite[0].env.PG_ISOLATION_TESTER).toBe(
      '${{ github.workspace }}/artifacts/postgresql-17-isolationtester/toolchain/lib/pgxs/src/test/isolation/isolationtester'
    );
    expect(satellite[0]['continue-on-error']).toBeUndefined();
    expect(satellite[0].if).toMatch(ONLY_ITS_SHARD);
    const upload = steps.find(
      (step: { name?: string }) => step.name === 'Retain satellite qualifier receipts'
    );
    expect(upload.uses).toBe('actions/upload-artifact@v4');
    expect(upload.if).toContain('always()');
    expect(upload.if).toContain('steps.satellite_qualifiers.outcome');
    expect(upload.with['if-no-files-found']).toBe('error');
  });

  it.each([
    'scripts/ci/test-mtt-unlimited.py',
    'scripts/ci/mtt_unlimited_fixture.py',
    'scripts/ci/mtt_format_qualification.py',
    'scripts/ci/mtt_historical_freebuy_proof.py',
    'scripts/ci/mtt_break_authoring_native.py',
    'scripts/ci/fixtures/mtt-break-authoring/source-binding.json',
    'scripts/ci/fixtures/mtt-break-authoring/catalog-supplement.sql',
    'scripts/dev/fixtures/mtt-blind-contract/authoring-native.sql',
    'scripts/ci/fixtures/mtt-historical-freebuy/current-authority-supplement.sql',
    'scripts/ci/fixtures/mtt-historical-freebuy/source-binding.json',
    'scripts/ci/mtt_isolation_results.py',
    'scripts/ci/fixtures/mtt-unlimited/accounting-schema.sql',
    'scripts/ci/fixtures/mtt-format-preparation/source-binding.json',
    'scripts/ci/fixtures/mtt-format-preparation/satellite-restart-future.sql',
    'scripts/ci/fixtures/mtt-format-preparation/satellite-creator-legacy.sql',
    'scripts/ci/probes/mtt-format-preparation-native.sql',
    'scripts/ci/probes/mtt-format-admission-lock.spec',
    'scripts/ci/probes/mtt-isolation/creation-commit.spec',
    'tests/operations/mtt-unlimited-runner.test.py',
    'tests/operations/mtt-isolation-results.test.py',
    'tests/operations/fixtures/mtt-preparation-lock/format_admission-actual.stdout',
  ])('selects the existing accounting job for MTT regression input %s', (path) => {
    expect(classifyChangedPaths([path]).server).toBe(true);
  });

  it.each([
    'scripts/ci/mtt_activation_native.py',
    'scripts/ci/mtt_activation_funding.py',
    'scripts/ci/mtt_activation_satellite.py',
    'scripts/ci/satellite_qualifier_fixture.py',
    'scripts/ci/mtt_break_authoring_native.py',
    'scripts/ci/fixtures/mtt-format-activation/source-binding.json',
    'scripts/ci/fixtures/mtt-format-activation/transition.sql',
    'scripts/ci/fixtures/satellite-qualifiers/current-money-ddl-guard-20260917.json',
    'scripts/ci/fixtures/mtt-break-authoring/catalog-supplement.sql',
    'scripts/ci/probes/mtt-activation/admission-activation-first-commit.spec',
    'tests/operations/mtt-activation-results.test.py',
  ])('routes each actual activation input to accounting and its routing tests: %s', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({
      server: true,
      tests: true,
    });
  });

  it('runs preparation and actual activation only in the existing private native job', () => {
    const steps = ci.jobs.accounting_postgres.steps;
    const mtt = steps.filter((step: { run?: string }) =>
      step.run?.includes('test-mtt-unlimited.py')
    );
    expect(mtt).toHaveLength(1);
    expect(mtt[0].run).toContain('--mode preparation');
    expect(mtt[0].run).toContain('mtt-unlimited-runner.test.py');
    expect(mtt[0].run).toContain('mtt-isolation-results.test.py');
    expect(mtt[0].run).toContain('mtt-activation-results.test.py');
    expect(mtt[0].run.match(/test-mtt-unlimited\.py --mode activation/g)).toHaveLength(1);
    expect(mtt[0].run).toContain(
      '--output "$RUNNER_TEMP/mtt-activation-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"'
    );
    expect(mtt[0].run).not.toMatch(/DATABASE_URL|SUPABASE|apply_migration|\|\|\s*true/);
    expect(mtt[0].env.PG_BIN).toBe('/usr/lib/postgresql/17/bin');
    expect(mtt[0].env.PG_ISOLATION_TESTER).toBe(
      '${{ github.workspace }}/artifacts/postgresql-17-isolationtester/toolchain/lib/pgxs/src/test/isolation/isolationtester'
    );
    expect(mtt[0].run).not.toContain('20260915150000');
    expect(mtt[0]['continue-on-error']).toBeUndefined();
    expect(mtt[0].if).toMatch(ONLY_ITS_SHARD);
    const evidence = steps.filter(
      (step: { name?: string }) =>
        step.name === 'Retain MTT preparation and activation receipts and exact native transcripts'
    );
    expect(evidence).toHaveLength(1);
    expect(evidence[0].uses).toBe('actions/upload-artifact@v4');
    expect(evidence[0].if).toContain('always()');
    expect(evidence[0].if).toContain('steps.mtt_preparation.outcome');
    expect(evidence[0].with['if-no-files-found']).toBe('error');
    expect(evidence[0].with.path.trim().split('\n')).toEqual([
      '${{ runner.temp }}/mtt-preparation-${{ github.run_id }}-${{ github.run_attempt }}',
      '${{ runner.temp }}/mtt-activation-${{ github.run_id }}-${{ github.run_attempt }}',
    ]);
  });

  it.each([
    'scripts/dev/probe-atomic-tournament-blinds-pg17.py',
    'scripts/dev/probe-played-mtt-launch-pg17.py',
  ])('executes the retained MTT native authority probe in accounting: %s', (path) => {
    const invocations = ci.jobs.accounting_postgres.steps.filter(
      (step: { run?: string }) => step.run === `python3 ${path}`
    );
    expect(invocations).toHaveLength(1);
    expect(invocations[0].env.POKER_AUDIT_PG_BIN).toBe('/usr/lib/postgresql/17/bin');
    expect(invocations[0].if).toMatch(ONLY_ITS_SHARD);
    expect(invocations[0]['continue-on-error']).toBeUndefined();
    expect(classifyChangedPaths([path]).server).toBe(true);
  });

  it.each([false, true])(
    'isolates fixture writes from foreign Git context (extended=%s)',
    (extended) => {
      withGitFixture((decoy) => {
        const files = ['config', 'index', 'HEAD'];
        const before = files.map((file) => readFileSync(join(decoy.directory, '.git', file)));
        withForeignGitContext(decoy.directory, extended, () => {
          withGitFixture(({ git, write, commit }) => {
            expect(git('rev-parse', '--is-bare-repository')).toBe('false');
            write('docs/isolated.md');
            commit();
          });
        });
        expect(decoy.git('rev-parse', 'HEAD')).toBe(decoy.base);
        expect(decoy.git('rev-parse', '--is-bare-repository')).toBe('false');
        files.forEach((file, index) => {
          expect(readFileSync(join(decoy.directory, '.git', file))).toEqual(before[index]);
        });
      });
    }
  );

  it.each([false, true])(
    'classifies the requested repository under foreign Git context (extended=%s)',
    (extended) => {
      withGitFixture((decoy) => {
        withGitFixture(({ directory, base, write, commit }) => {
          write('scripts/dev/probe-foreign-context.py');
          const head = commit();
          withForeignGitContext(decoy.directory, extended, () => {
            const result = classifyGitChanges({ cwd: directory, base, head });
            expect(result.complete).toBe(true);
            expect(result.paths).toEqual(['scripts/dev/probe-foreign-context.py']);
            expect(result.flags.server).toBe(true);
            expect(result.flags.fixture).toBe(false);
          });
        });
      });
    }
  );

  it('keeps the real public watermark qualification in the existing PKO gate', () => {
    const step = ci.jobs['accounting_postgres'].steps.find(
      (item: { name?: string }) =>
        item.name === 'PKO heads follow exact accepted knockout dependencies'
    );
    expect(step.env.PG_ISOLATION_TESTER).toBe(
      '${{ github.workspace }}/artifacts/postgresql-17-isolationtester/toolchain/lib/pgxs/src/test/isolation/isolationtester'
    );
    const runner = readFileSync(
      join(root, 'scripts/dev/probe-causal-pko-predecessors-pg17.sh'),
      'utf8'
    );
    const probe = readFileSync(
      join(root, 'scripts/dev/fixtures/causal-pko-predecessors/full-native.py'),
      'utf8'
    );
    expect(runner).toContain(
      'python3 -B "$FIX/full-native.py" --root "$ROOT" --evidence "$TMP/full-financial" --pg-bin "$BIN"'
    );
    expect(runner.indexOf('python3 -B "$FIX/full-native.py"')).toBeLessThan(
      runner.indexOf("echo 'PASS: causal PKO admission")
    );
    expect(probe).toContain('qualify_installation(e,root,db)');
    expect(probe).toContain('if shared:qualify_races(e,root,native,scene)');
    expect(probe).toContain('for shared in [False,True]:');
    expect(probe).toContain('for repaired in [False,True]:');
    expect(probe).toContain("raise RuntimeError('race verdict accepted missing/false evidence')");
  });

  it.each([
    'scripts/dev/probe-causal-pko-predecessors-pg17.sh',
    'scripts/dev/fixtures/causal-pko-predecessors/qualification.sql',
    ...[
      'full-native.py',
      'full-opening.sql',
      'full-cases.sql',
      'full-race.spec',
      'watermark-commuting.sql',
      'watermark-refusals.sql',
    ].map((file) => `scripts/dev/fixtures/causal-pko-predecessors/${file}`),
    'scripts/dev/probe-terminal-bounty-candidate-coverage-pg17.sh',
    'scripts/dev/probe-committed-payout-terms-pg17.py',
    'scripts/dev/probe-tournament-create-payout-depth-pg17.py',
    'tests/operations/pko-probe-cleanup.test.py',
  ])('selects the existing accounting job for MTT regression input %s', (path) => {
    expect(classifyChangedPaths([path]).server).toBe(true);
  });

  const externalMttInputs = [
    'docs/changelog/2026-09-11-a-bust-is-ranked-by-when-it-happened.rollback.sql',
    'scripts/ci/probes/chip-journal-atomicity/postgres-runtime/package.json',
    'scripts/ci/probes/chip-journal-atomicity/postgres-runtime/package-lock.json',
  ];

  it.each(externalMttInputs)(
    'selects accounting and routing tests for an executable MTT input outside scripts/dev: %s',
    (path) => {
      expect(classifyChangedPaths([path])).toEqual({
        src: false,
        server: true,
        tests: true,
        phase4: false,
        fixture: false,
      });
    }
  );

  it.each([
    'docs/changelog/2026-09-11-a-bust-is-ranked-by-when-it-happened.md',
    'docs/changelog/2026-09-11-a-bust-is-ranked-by-when-it-happened.rollback.sql.md',
    'docs/changelog/unrelated.rollback.sql',
    'scripts/ci/probes/chip-journal-atomicity/postgres-runtime/README.md',
    'scripts/ci/probes/chip-journal-atomicity/postgres-runtime/package.json.example',
    'scripts/ci/probes/chip-journal-atomicity/postgres-runtime-other/package.json',
  ])('keeps unrelated documentation and neighboring MTT input paths skipped: %s', (path) => {
    expect(classifyChangedPaths([path])).toEqual({
      src: false,
      server: false,
      tests: path === 'docs/changelog/2026-09-11-a-bust-is-ranked-by-when-it-happened.md',
      phase4: false,
      fixture: false,
    });
  });

  it.each(externalMttInputs)(
    'retains MTT checks when an executable input is renamed: %s',
    (path) => {
      withGitFixture(({ directory, git, write, commit }) => {
        write(path);
        const base = commit();
        git('mv', path, 'docs/retired-mtt-input.txt');
        const result = classifyGitChanges({
          cwd: directory,
          base,
          head: commit(),
        });
        expect(result.complete).toBe(true);
        expect(result.paths).toContain(path);
        expect(result.paths).toContain('docs/retired-mtt-input.txt');
        expect(result.flags.server).toBe(true);
        expect(result.flags.tests).toBe(true);
      });
    }
  );

  it.each([
    'operations/release/fixture/safeupdate-provider.mjs',
    'operations/release/native/component-observation-client.mjs',
    'operations/release/ci/fixture-smoke.py',
    '.github/workflows/component-fixture-native-smoke.yml',
    '.github/workflows/ci.yml',
    '.github/workflows/release-component-qualification.yml',
    'tests/operations/fixtures/realtime-launcher/bin/realtime',
    'scripts/ci/classify-ci-changes.mjs',
    'scripts/ci/fixture-native-gate.mjs',
    'tests/operations/fixture-required-ci.test.mjs',
    'package-lock.json',
  ])('classifies actual affected path %s for native execution', (path) => {
    expect(classifyChangedPaths([path]).fixture).toBe(true);
  });

  it('a provider renamed outside the fixture is detected from actual old and new Git paths', () => {
    withGitFixture(({ directory, base, git, write, commit }) => {
      write('scripts/keep.txt');
      git('mv', 'operations/release/fixture/provider.mjs', 'scripts/relocated.mjs');
      const head = commit();
      const result = classifyGitChanges({ cwd: directory, base, head });
      expect(result.complete).toBe(true);
      expect(result.paths).toContain('operations/release/fixture/provider.mjs');
      expect(result.paths).toContain('scripts/relocated.mjs');
      expect(result.flags.fixture).toBe(true);
    });
  });

  it('Git enumeration includes affected paths beyond a hundred files', () => {
    withGitFixture(({ directory, base, write, commit }) => {
      for (let i = 0; i < 105; i++) write(`docs/page-${i}.md`);
      write('operations/release/fixture/native-smoke.mjs');
      const result = classifyGitChanges({
        cwd: directory,
        base,
        head: commit(),
      });
      expect(result.complete).toBe(true);
      expect(result.paths).toHaveLength(106);
      expect(result.flags.fixture).toBe(true);
    });
  });

  it('head drift, absent Git objects and invalid event identities run every suite', () => {
    withGitFixture(({ directory, base, write, commit }) => {
      write('docs/first.md');
      const eventHead = commit();
      write('docs/second.md');
      const currentHead = commit();
      for (const input of [
        { base, head: eventHead },
        { base: 'f'.repeat(40), head: currentHead },
        { base: '', head: currentHead },
        { base, head: 'main' },
      ]) {
        const result = classifyGitChanges({ cwd: directory, ...input });
        expect(result.complete).toBe(false);
        expect(Object.values(result.flags).every((flag) => flag === true)).toBe(true);
      }
    });
  });

  it('verified unrelated diffs and empty diffs preserve legitimate native skips', () => {
    withGitFixture(({ directory, base, write, commit }) => {
      write('docs/other.md');
      const head = commit();
      const changed = classifyGitChanges({ cwd: directory, base, head });
      expect(changed.complete).toBe(true);
      expect(changed.flags.fixture).toBe(false);
      const empty = classifyGitChanges({ cwd: directory, base: head, head });
      expect(empty.complete).toBe(true);
      expect(empty.paths).toEqual([]);
      expect(empty.flags.fixture).toBe(false);
    });
  });

  it('checkout and classification use the event base/head, with no mutable PR listing', () => {
    expect(ci.jobs.changes.steps[0].with.ref).toBe(
      '${{ (github.event.pull_request.head.sha || github.event.merge_group.head_sha) }}'
    );
    expect(ci.jobs.changes.steps[0].with['fetch-depth']).toBe(0);
    expect(ci.jobs.changes.steps[0].with['persist-credentials']).toBe(false);
    expect(ci.jobs.changes.steps[1].env.CI_BASE_SHA).toBe(
      '${{ (github.event.pull_request.base.sha || github.event.merge_group.base_sha) }}'
    );
    expect(ci.jobs.changes.steps[1].env.CI_HEAD_SHA).toBe(
      '${{ (github.event.pull_request.head.sha || github.event.merge_group.head_sha) }}'
    );
    expect(ci.jobs.changes.steps[1].run).toBe('node scripts/ci/classify-ci-changes.mjs');
  });

  it('binds the required result to compilation and the native dependency without serializing compilation', () => {
    expect(ci.jobs.typecheck.name).toBe('TypeScript Check');
    expect(ci.jobs.typecheck.needs).toEqual([
      'typecheck_compile',
      'typecheck_chip_journal',
      'typecheck_fleet_throughput',
      'changes',
      'fixture_native',
      // 2026-12-02: the credential gate (scripts/ci/live-credential-scan.mjs)
      // runs beside compilation and is carried by this required check.
      'credential_gate',
    ]);
    expect(ci.jobs.typecheck.if).toBe(
      "always() && (github.event_name == 'pull_request' || github.event_name == 'merge_group')"
    );
    expect(ci.jobs.typecheck_compile.needs).toBeUndefined();
    expect(ci.jobs.typecheck_compile.if).toBe(
      "(github.event_name == 'pull_request' || github.event_name == 'merge_group')"
    );
    for (const probeJob of ['typecheck_chip_journal', 'typecheck_fleet_throughput'] as const) {
      expect(ci.jobs[probeJob].needs).toBeUndefined();
      expect(ci.jobs[probeJob].if).toBe(
        "(github.event_name == 'pull_request' || github.event_name == 'merge_group')"
      );
    }
    expect(ci.jobs.typecheck.steps[0].with.ref).toBe(
      '${{ (github.event.pull_request.head.sha || github.event.merge_group.head_sha) }}'
    );
    expect(ci.jobs.typecheck.steps[0].with['persist-credentials']).toBe(false);
    expect(ci.jobs.typecheck['timeout-minutes']).toBe(4);
    expect(ci.jobs.typecheck.steps[0].with.filter).toBe('blob:none');
    expect(ci.jobs.typecheck.steps[0].with['sparse-checkout-cone-mode']).toBe(false);
    expect(ci.jobs.typecheck.steps[0].with['sparse-checkout']).toBe(
      '/scripts/ci/fixture-native-gate.mjs\n'
    );
    expect(ci.jobs.typecheck.steps.at(-1).run).toBe('node scripts/ci/fixture-native-gate.mjs');
    expect(ci.jobs.typecheck.steps.at(-1).env.NATIVE_RESULT).toBe(
      '${{ needs.fixture_native.result }}'
    );
  });

  it('admits the ordinary mode for a same-repository PR and for a main merge group only', () => {
    const head = 'c'.repeat(40);
    const admit = new Function('inputs', 'github', `return (${native.jobs['native-smoke'].if});`);
    const inputs = { connected_ui_observations: false, source_sha: head };
    const group = {
      event_name: 'merge_group',
      repository: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
      event: { merge_group: { base_ref: 'refs/heads/main', head_sha: head } },
    };
    expect(admit(inputs, group)).toBe(true);
    for (const changed of [
      { event: { merge_group: { base_ref: 'refs/heads/release', head_sha: head } } },
      { event: { merge_group: { base_ref: 'refs/heads/main', head_sha: 'd'.repeat(40) } } },
      { repository: 'another/repo' },
      { event_name: 'push' },
      { event_name: 'workflow_run' },
    ])
      expect(admit(inputs, { ...group, ...changed })).toBe(false);
    expect(admit({ ...inputs, connected_ui_observations: true }, group)).toBe(false);
    const pr = {
      event_name: 'pull_request',
      repository: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
      event: {
        pull_request: {
          head: { repo: { full_name: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena' } },
        },
      },
    };
    expect(admit(inputs, pr)).toBe(true);
    expect(
      admit(inputs, {
        ...pr,
        event: { pull_request: { head: { repo: { full_name: 'fork/repo' } } } },
      })
    ).toBe(false);
    // The caller passes no secrets to this mode, so admitting a merge group
    // exposes nothing a same-repository PR does not already run with.
    expect(ci.jobs.fixture_native.secrets).toBeUndefined();
  });

  it('admits the connected mode only for its exact protected manual caller and keeps credentials capture-step-only', () => {
    const source = 'a'.repeat(40);
    const github = {
      event_name: 'workflow_dispatch',
      ref: 'refs/heads/main',
      repository_id: '1132369872',
      repository: 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena',
      sha: source,
      workflow_ref:
        'Smarter-Software-PIQ/Smarter-Poker-Club-Arena/.github/workflows/schema-manifest-refresh.yml@refs/heads/main',
    };
    const inputs = { connected_ui_observations: true, source_sha: source };
    const admit = new Function('inputs', 'github', `return (${native.jobs['native-smoke'].if});`);
    expect(admit(inputs, github)).toBe(true);
    for (const changed of [
      { event_name: 'pull_request' },
      { ref: 'refs/heads/unsafe' },
      { repository_id: '42' },
      { repository: 'another/repo' },
      { sha: 'b'.repeat(40) },
      { workflow_ref: github.workflow_ref.replace('schema-manifest-refresh', 'other') },
    ])
      expect(admit(inputs, { ...github, ...changed })).toBe(false);
    expect(admit({ ...inputs, connected_ui_observations: false }, github)).toBe(false);
    const schema = parse(
      readFileSync(join(root, '.github/workflows/schema-manifest-refresh.yml'), 'utf8')
    );
    const producer = schema.jobs['retain-original-web'];
    const producerAdmit = new Function('inputs', 'github', `return (${producer.if});`);
    expect(producerAdmit(inputs, github)).toBe(true);
    for (const changed of [
      { event_name: 'pull_request' },
      { ref: 'refs/heads/unsafe' },
      { repository_id: '42' },
      { repository: 'another/repo' },
      { workflow_ref: github.workflow_ref.replace('schema-manifest-refresh', 'other') },
    ])
      expect(producerAdmit(inputs, { ...github, ...changed })).toBe(false);
    expect(producerAdmit({ ...inputs, connected_ui_observations: false }, github)).toBe(false);
    expect(producer.permissions).toEqual({ contents: 'write', actions: 'read' });
    expect(producer['timeout-minutes']).toBe(5);
    expect(schema.jobs['isolated-connected-ui'].needs).toBe('retain-original-web');
    expect(schema.jobs['isolated-connected-ui'].permissions).toEqual({
      contents: 'read',
      actions: 'read',
    });
    expect(schema.jobs['isolated-connected-ui'].with.retained_web_artifact_id).toBe(
      '${{ needs.retain-original-web.outputs.artifact_id }}'
    );
    const reader = producer.steps.find(
      (step: { env?: Record<string, string> }) => step.env?.GH_TOKEN
    );
    expect(reader.env).toEqual({ GH_TOKEN: '${{ github.token }}' });
    expect(reader.run).toContain('original-web-retention.py --stage');
    expect(JSON.stringify(producer)).not.toMatch(/DATABASE_URL|npm |fixture-smoke.py|secrets\./);
    const transfer = producer.steps.find((step: { id?: string }) => step.id === 'original');
    expect(transfer.with.name).toBe('original-web-13059295561-${{ github.run_attempt }}');
    expect(transfer.with['retention-days']).toBe(1);
    expect(transfer.with.overwrite).toBeUndefined();

    const steps = native.jobs['native-smoke'].steps;
    const captures = steps.filter(
      (step: { env?: Record<string, string> }) => step.env?.DATABASE_URL
    );
    expect(captures).toHaveLength(1);
    expect(captures[0].if).toBe('inputs.connected_ui_observations');
    expect(captures[0].run).toBe(
      'node operations/release/fixture/schema-snapshot.mjs "$RUNNER_TEMP/isolated-schema-candidate"'
    );
    expect(native.jobs['native-smoke'].env).toBeUndefined();
    expect(native.on.workflow_call.secrets).toEqual({ DATABASE_URL: { required: false } });
    const uploaded = steps.find(
      (step: { name?: string }) =>
        step.name === 'Preserve only sanitized connected observation receipts'
    );
    expect(uploaded.with.path).not.toContain('schema.sql');
    expect(uploaded.with.path).not.toContain('catalogue');
    expect(uploaded.with.path).not.toContain('native-build.log');
    expect(uploaded.with.path).toContain('private-cleanup.json');
  });

  it('uses one exact-head native invocation on both ready and draft PRs with read-only permissions', () => {
    const controlChecks = native.jobs['native-smoke'].steps.filter((step: { run?: string }) =>
      step.run?.includes('tests/operations/fixture-realtime-control-plane.test.mjs')
    );
    expect(controlChecks).toHaveLength(1);
    expect(
      controlChecks[0].run.split('tests/operations/fixture-realtime-control-plane.test.mjs')
    ).toHaveLength(2);
    expect(controlChecks[0]['continue-on-error']).toBeUndefined();
    expect(controlChecks[0].if).toBe('${{ !inputs.connected_ui_observations }}');
    expect(ci.jobs.fixture_native.uses).toBe(
      './.github/workflows/component-fixture-native-smoke.yml'
    );
    expect(ci.jobs.fixture_native.with.source_sha).toBe(
      '${{ (github.event.pull_request.head.sha || github.event.merge_group.head_sha) }}'
    );
    expect(ci.jobs.fixture_native.if).toContain("needs.changes.outputs.fixture != 'false'");
    // `!cancelled()`, not `always()`: still evaluated when the classifier did
    // not succeed, but a run cancelled because its head was replaced stops
    // here. TypeScript Check keeps `always()` and reports that run as no verdict.
    expect(ci.jobs.fixture_native.if).toMatch(/^!cancelled\(\) && /);
    expect(ci.jobs.fixture_native.if).not.toContain('draft');
    expect(native.jobs['native-smoke'].if).not.toContain('draft');
    expect(Object.keys(native.on)).toEqual(['workflow_call']);
    expect(native.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(ci.jobs.fixture_native.permissions).toEqual({ contents: 'read', actions: 'read' });
    const checkout = native.jobs['native-smoke'].steps.find((s: { uses?: string }) =>
      s.uses?.startsWith('actions/checkout@')
    );
    expect(checkout.with.ref).toBe('${{ inputs.source_sha }}');
    expect(checkout.with['persist-credentials']).toBe(false);
    const build = native.jobs['native-smoke'].steps.find(
      (s: { env?: Record<string, string> }) => s.env?.FIXTURE_SOURCE_SHA
    );
    expect(build.env.FIXTURE_SOURCE_SHA).toBe('${{ inputs.source_sha }}');
    expect(build.id).toBe('smoke');
    const driver = build.run.indexOf('python3 -B operations/release/ci/fixture-smoke.py');
    expect(driver).toBeGreaterThanOrEqual(0);
    expect(driver).toBeLessThan(build.run.indexOf('echo "native_verified=true"'));
    expect(native.jobs['native-smoke'].outputs.native_verified).toBe(
      '${{ steps.smoke.outputs.native_verified }}'
    );
    expect(native.on.workflow_call.outputs.native_verified.value).toBe(
      '${{ jobs.native-smoke.outputs.native_verified }}'
    );
    expect(ci.jobs.typecheck.steps.at(-1).env.NATIVE_VERIFIED).toBe(
      '${{ needs.fixture_native.outputs.native_verified }}'
    );
    expect(ci.jobs.typecheck.steps.at(-1).env.NATIVE_SOURCE_SHA).toBe(
      '${{ needs.fixture_native.outputs.source_sha }}'
    );
    expect(ci.jobs.typecheck.steps.at(-1).env.SOURCE_SHA).toBe(
      '${{ (github.event.pull_request.head.sha || github.event.merge_group.head_sha) }}'
    );
  });
});

// Keep the full current qualification closure explicit: no manifest read is
// needed to classify its own removal, or a source renamed outside the scope.
const spinExpiryAccountingPaths = [
  'scripts/qualification/spin-first-archived.py',
  'scripts/qualification/spin-first-archived.manifest.json',
  'scripts/qualification/spin-first-archived-races.py',
  'scripts/qualification/spin-first-archived-concurrency.py',
  'scripts/qualification/spin-first-archived-locks.py',
  'scripts/qualification/spin-first-archived-production-probe.py',
  'scripts/qualification/test_first_archived_oracle.py',
  'scripts/qualification/test_first_archived_concurrency.py',
  'scripts/qualification/test_first_archived_locks.py',
  'scripts/qualification/test_first_archived_production_probe.py',
  'scripts/qualification/test_first_archived_completion.py',
  'scripts/qualification/test_first_archived_postabort.py',
  'scripts/qualification/test_first_archived_bank_observer.py',
  'scripts/qualification/fixtures/archived-spin/first-fee-owner-current-capture.json',
  'scripts/qualification/fixtures/archived-spin/first-fee-owner-current-provider.sql',
  'scripts/qualification/fixtures/archived-spin/first-fee-owner-current-readback.sql',
  'scripts/qualification/fixtures/archived-spin/first-fee-owner-operation-absence.json',
  'scripts/qualification/fixtures/archived-spin/first-recognition-capture.json',
  'scripts/qualification/spin-first-archived-completion-cases.py',
  'scripts/qualification/fixtures/archived-spin/first-connected-probe.sql',
  'scripts/qualification/fixtures/archived-spin/first-atomic-failures.sql',
  'supabase/components/spin-archived-first-witness.sql',
  'supabase/components/spin-archived-first-admission.sql',
  'supabase/components/spin-archived-first-bridge.sql',
  'supabase/migrations/20260927005812_first_archived_spin_canonical_terminal.sql',
  'scripts/qualification/spin-finalized-horse-admission.py',
  'scripts/qualification/spin-finalized-horse-admission.manifest.json',
  'scripts/qualification/spin-horse-admission-race.py',
  'scripts/qualification/spin-horse-platform-paid-entry.sql',
  'scripts/qualification/fixtures/finalized-horse-admission/prestart-seat.sql',
  'scripts/qualification/fixtures/finalized-horse-admission/closed-seat.sql',
  'scripts/qualification/fixtures/finalized-horse-admission/provider.sql',
  'scripts/qualification/fixtures/finalized-horse-admission/owner-capture.json',
  'scripts/qualification/fixtures/archived-spin-core-provider/generate.py',
  'scripts/qualification/fixtures/archived-spin-core-provider/catalog.json',
  'scripts/qualification/fixtures/archived-spin-core-provider/readback.sql',
  'supabase/migrations/20260926143705_finalized_horse_seating_preserves_existing_custody.sql',
  'scripts/qualification/spin-paid-terminal.py',
  'scripts/qualification/spin-paid-terminal.md',
  'scripts/qualification/spin-paid-terminal.hosted.manifest.json',
  'scripts/qualification/fixtures/spin-paid-terminal/capture.json',
  'scripts/qualification/fixtures/spin-paid-terminal/provider.sql',
  'scripts/qualification/fixtures/spin-paid-terminal/execute.sql',
  'scripts/qualification/fixtures/spin-paid-terminal/rules.json',
  'scripts/qualification/spin-positive-fee-entry.py',
  'scripts/qualification/spin-positive-fee-entry-oracle.py',
  'scripts/qualification/spin-mixed-positive-fee-entry.sql',
  'scripts/qualification/spin-positive-fee-entry.hosted.manifest.json',
  'scripts/qualification/spin-positive-fee-entry.md',
  'scripts/qualification/fixtures/spin-mixed-positive-fee/provider-supplement.sql',
  'scripts/qualification/fixtures/spin-mixed-positive-fee/catalog-readback.sql',
  'scripts/qualification/fixtures/spin-mixed-positive-fee/reference-data.sql',
  'scripts/qualification/fixtures/spin-mixed-positive-fee/expected-metadata.json',
  'scripts/qualification/fixtures/spin-mixed-positive-fee/preimage-metadata.json',
  'scripts/qualification/fixtures/spin-mixed-positive-fee/provenance.json',
  'scripts/qualification/fixtures/spin-mixed-positive-fee/hand-id-sequence.sql',
  'scripts/qualification/fixtures/spin-mixed-positive-fee/hand-id-sequence-capture.json',
  'supabase/components/spin-mixed-basis-current-terminal.sql',
  'supabase/components/spin-mixed-basis-current-terminal.rollback.sql',
  'scripts/qualification/spin-mixed-current.py',
  'scripts/qualification/spin-mixed-current-races.py',
  'scripts/qualification/spin-mixed-current-assertions.py',
  'scripts/qualification/spin-mixed-current.hosted.manifest.json',
  'scripts/qualification/spin-mixed-current.md',
  'scripts/qualification/fixtures/spin-mixed-current/actor-identity.sql',
  'scripts/qualification/fixtures/spin-mixed-current/authority.json',
  'scripts/qualification/fixtures/spin-mixed-current/catalog.json',
  'scripts/qualification/fixtures/spin-mixed-current/catalog-readback.sql',
  'scripts/qualification/fixtures/spin-mixed-current/catalog-restore.sql',
  'scripts/qualification/fixtures/spin-mixed-current/narrow-refusal.sql',
  'scripts/qualification/fixtures/spin-mixed-current/net-plan.json',
  'scripts/qualification/fixtures/spin-mixed-current/observer.sql',
  'scripts/qualification/fixtures/spin-mixed-current/period-requests.json',
  'scripts/qualification/fixtures/spin-mixed-current/provenance.json',
  'scripts/qualification/fixtures/spin-mixed-current/recognition-readback.sql',
  'scripts/qualification/fixtures/spin-mixed-current/recognition-restore.sql',
  'scripts/qualification/fixtures/spin-mixed-current/recognizer.json',
  'scripts/qualification/fixtures/spin-mixed-current/replay.sql',
  'scripts/qualification/fixtures/spin-mixed-current/rollback-refusals.sql',
  'scripts/qualification/fixtures/spin-mixed-current/store-policy.sql',
  'scripts/qualification/fixtures/spin-mixed-current/synthetic-entry-close.sql',
  'scripts/qualification/fixtures/spin-mixed-current/synthetic-input-check.sql',
  'scripts/qualification/fixtures/spin-mixed-current/synthetic-model.json',
  'scripts/qualification/fixtures/spin-mixed-current/synthetic-provider.sql',
  'scripts/qualification/fixtures/spin-mixed-current/synthetic-seed.sql',
  'scripts/qualification/fixtures/spin-mixed-current/wrapper-refusals.sql',
  'scripts/qualification/spin-receipt-lane.hosted.manifest.json',
  'supabase/components/spin-mixed-basis-current-receipt-lane.sql',
  'supabase/components/spin-mixed-basis-current-receipt-lane.rollback.sql',
  'scripts/qualification/fixtures/spin-mixed-current/current-lane-state.sql',
  'scripts/qualification/fixtures/spin-mixed-current/current-lane-snapshot.sql',
  'scripts/qualification/fixtures/spin-mixed-current/current-lane-refusals.sql',
  'scripts/qualification/fixtures/spin-mixed-current/doctrine-successor.json',
  'scripts/qualification/fixtures/spin-mixed-current/doctrine-successor-restore.sql',
  'supabase/components/spin-mixed-basis-receipt-lane.sql',
  'supabase/components/spin-mixed-basis-receipt-lane.rollback.sql',
  'scripts/qualification/spin-receipt-lane.py',
  'scripts/qualification/spin-receipt-lane.sql',
  'scripts/qualification/spin-receipt-lane-compactor.sql',
  'scripts/qualification/spin-receipt-lane.md',
  'scripts/qualification/fixtures/spin-receipt-lane/authority.json',
  'scripts/qualification/fixtures/spin-receipt-lane/boundary.sql',
  'scripts/qualification/fixtures/spin-receipt-lane/provider.sql',
  'scripts/qualification/fixtures/spin-receipt-lane/state.sql',
  'scripts/qualification/fixtures/spin-receipt-lane/snapshot.sql',
  'scripts/qualification/fixtures/spin-receipt-lane/component-inputs.sql',

  'supabase/components/spin-mixed-basis-evidence.sql',
  'scripts/qualification/spin-mixed-basis-shape.sql',
  'scripts/qualification/spin-mixed-basis-evidence.preimage.sql',
  'scripts/qualification/spin-mixed-basis-pure.sql',
  'scripts/qualification/spin-mixed-basis-pure.hosted.manifest.json',
  'scripts/qualification/fixtures/spin-history-retention/capture-closure.sql',
  'scripts/qualification/fixtures/spin-history-retention/capture-provider.sql',
  'scripts/qualification/fixtures/spin-history-retention/component-inputs.sql',
  'scripts/qualification/fixtures/spin-history-retention/database-state.sql',
  'scripts/qualification/fixtures/spin-history-retention/estate.sql',
  'scripts/qualification/fixtures/spin-history-retention/history-writer-authority.json',
  'scripts/qualification/fixtures/spin-history-retention/preimage.sql',
  'scripts/qualification/fixtures/spin-history-retention/provider-authority.json',
  'scripts/qualification/fixtures/spin-history-retention/provider-check.sql',
  'scripts/qualification/fixtures/spin-history-retention/provider-closure-authority.json',
  'scripts/qualification/fixtures/spin-history-retention/provider-closure-check.sql',
  'scripts/qualification/fixtures/spin-history-retention/provider-closure.sql',
  'scripts/qualification/fixtures/spin-history-retention/provider-supplement.sql',
  'scripts/qualification/fixtures/spin-history-retention/sequence-authority-capture.json',
  'scripts/qualification/fixtures/spin-history-retention/sequence-authority.sql',
  'scripts/qualification/fixtures/spin-history-retention/social-alias-reference.sql',
  'scripts/qualification/fixtures/spin-history-retention/social-alias-reference-authority.json',
  'scripts/qualification/fixtures/spin-history-retention/state.sql',
  'scripts/qualification/spin-history-retention-behavior.sql',
  'scripts/qualification/spin-history-retention.md',
  'scripts/qualification/spin-history-retention.sql',
  'supabase/components/spin-history-retention.rollback.sql',
  'supabase/components/spin-history-retention.sql',
  'scripts/qualification/spin-history-retention.manifest.json',
  'scripts/qualification/fixtures/spin-history-retention/capture-completed-start.sql',
  'scripts/qualification/fixtures/spin-history-retention/completed-start-authority.json',
  'scripts/qualification/fixtures/spin-history-retention/completed-start-input.sql',
  'scripts/qualification/fixtures/spin-history-retention/completed-start-restore.sql',
  'scripts/qualification/spin-history-retention-completed.sql',
  'scripts/qualification/spin-history-retention-completed.md',
  'scripts/qualification/spin-history-retention-completed.manifest.json',
  'scripts/qualification/spin-expiry-business-races.md',
  'scripts/qualification/spin-expiry-business-races.py',
  'scripts/qualification/spin-expiry-business-state.sql',
  'scripts/qualification/spin-expiry-committed-refund-oracle.py',
  'scripts/qualification/spin-expiry-committed-refund-state.sql',
  'scripts/qualification/spin-expiry-committed-refund.authority.json',
  'scripts/qualification/spin-expiry-committed-refund.md',
  'scripts/qualification/spin-expiry-committed-refund.py',
  'scripts/qualification/spin-expiry-lock-order.authority.json',
  'scripts/qualification/spin-expiry-lock-order.component-inputs.sql',
  'scripts/qualification/spin-expiry-lock-order.md',
  'scripts/qualification/spin-expiry-lock-order.sql',
  'scripts/qualification/spin-expiry-real-funded-fixture.sql',
  'supabase/components/spin-expiry-lock-order.rollback.sql',
  'supabase/components/spin-expiry-lock-order.sql',
  'scripts/ci/probes/spin-expiry/inputs/schema.sql',
  'scripts/ci/probes/spin-expiry/inputs/access.sql',
  'scripts/ci/probes/spin-expiry/inputs/policies.sql',
  'scripts/ci/probes/spin-expiry/principals.sql',
  'scripts/ci/probes/spin-expiry/provider-supplement.sql',
  'scripts/ci/probes/spin-expiry/provider-roles.sql',
  'scripts/ci/probes/spin-expiry/provider-roles-check.sql',
  'scripts/ci/probes/spin-expiry/provider-check.sql',
  'scripts/ci/probes/spin-expiry/empty-provider-check.sql',
  'scripts/ci/probes/spin-expiry/inputs/catalog-sequence-exact.json',
  'scripts/ci/probes/spin-expiry/inputs/spin-catalog-supplement.sql',
  'scripts/ci/probes/spin-expiry/inputs/entry-provider-supplement.sql',
  'scripts/ci/probes/spin-expiry/inputs/entry-sequence-authority.sql',
  'scripts/ci/probes/spin-expiry/inputs/settle-source-authority.sql',
  'scripts/ci/probes/spin-expiry/inputs/captured-financial-store-policy.sql',
  'scripts/ci/probes/spin-expiry/inputs/captured-spin-catalog.json',
  'scripts/ci/probes/spin-expiry/spin-catalog-observer.sql',
  'scripts/ci/probes/spin-expiry/manifest.json',
  'scripts/ci/test-spin-expiry-postgres.py',
  'scripts/ci/test_spin_expiry_wrapper.py',
] as const;

describe('required CI owns funded Spin expiry PostgreSQL qualification', () => {
  it.each(spinExpiryAccountingPaths)('selects accounting and its guards for %s', (path) => {
    const flags = classifyChangedPaths([path]);
    expect(flags.server).toBe(true);
    expect(flags.tests).toBe(true);
    expect(flags.src).toBe(false);
  });

  it.each(['modified', 'deleted', 'renamed'] as const)(
    'keeps the full qualification selected when its actual Git paths are %s',
    (operation) => {
      withGitFixture(({ directory, git, write, commit }) => {
        for (const path of spinExpiryAccountingPaths) write(path, 'original qualification input');
        const base = commit();
        const relocated = spinExpiryAccountingPaths.map(
          (_, index) => `docs/relocated-spin-${index}.txt`
        );
        for (const [index, path] of spinExpiryAccountingPaths.entries()) {
          if (operation === 'modified') write(path, 'changed qualification input');
          if (operation === 'deleted') rmSync(join(directory, path));
          // The commit stages real filesystem renames in one Git operation. Avoid
          // one subprocess per path while retaining the actual committed diff.
          if (operation === 'renamed')
            renameSync(join(directory, path), join(directory, relocated[index]));
        }
        const result = classifyGitChanges({
          cwd: directory,
          base,
          head: commit(),
        });
        expect(result.complete).toBe(true);
        for (const path of spinExpiryAccountingPaths) expect(result.paths).toContain(path);
        expect(result.flags.server).toBe(true);
        expect(result.flags.tests).toBe(true);
        if (operation === 'renamed') {
          for (const path of relocated) expect(result.paths).toContain(path);
          // The old paths, rather than harmless destinations, select the job.
          expect(classifyChangedPaths(relocated).server).toBe(false);
          expect(classifyChangedPaths(relocated).tests).toBe(false);
        }
      });
    }
  );

  it.each([
    'docs/spin-expiry-plan.md',
    'scripts/qualification/spin-first-archived.py.bak',
    'scripts/qualification/test_first_archived_oracle.py.bak',
    'scripts/qualification/test_first_archived_concurrency.py.bak',
    'scripts/qualification/test_first_archived_locks.py.bak',
    'scripts/qualification/test_first_archived_production_probe.py.bak',
    'scripts/qualification/test_first_archived_completion.py.bak',
    'scripts/qualification/test_first_archived_postabort.py.bak',
    'scripts/qualification/test_first_archived_bank_observer.py.bak',
    'scripts/qualification/fixtures/archived-spin-notes/input.sql',
    'supabase/components/spin-archived-first-admission.sql.bak',
    'scripts/qualification/spin-finalized-horse-admission.py.bak',
    'scripts/qualification/spin-horse-admission-race.py.bak',
    'scripts/qualification/spin-horse-platform-paid-entry.sql.bak',
    'scripts/qualification/fixtures/finalized-horse-admission-notes/input.sql',
    'scripts/qualification/fixtures/archived-spin-core-provider-notes/input.sql',
    'supabase/components/spin-mixed-basis-current-terminal.sql.bak',
    'supabase/components/spin-mixed-basis-current-terminal.rollback.sql.bak',
    'scripts/qualification/spin-positive-fee-entry.py.bak',
    'scripts/qualification/spin-positive-fee-entry-unrelated.py',
    'scripts/qualification/spin-mixed-positive-fee-entry.sql.bak',
    'scripts/qualification/fixtures/spin-mixed-positive-fee-notes/input.sql',
    'scripts/qualification/spin-mixed-current.py.bak',
    'scripts/qualification/spin-mixed-current-races.py.bak',
    'scripts/qualification/spin-mixed-current-assertions.py.bak',
    'scripts/qualification/spin-mixed-current.hosted.manifest.json.bak',
    'scripts/qualification/spin-mixed-current.md.bak',
    'scripts/qualification/spin-mixed-current-unrelated.py',
    'scripts/qualification/spin-mixed-current-races.md',
    'scripts/qualification/fixtures/spin-mixed-current-notes/input.sql',
    'docs/scripts/qualification/fixtures/spin-mixed-current/input.sql',
    'supabase/components/spin-mixed-basis-current-receipt-lane.sql.bak',
    'supabase/components/spin-mixed-basis-current-receipt-lane.rollback.sql.bak',
    'supabase/components/spin-mixed-basis-current-receipt-lane-other.sql',
    'supabase/components/spin-mixed-basis-receipt-lane.sql.bak',
    'scripts/qualification/spin-receipt-lane.py.bak',
    'scripts/qualification/spin-receipt-lane.hosted.manifest.json.bak',
    'scripts/qualification/unrelated.sql',
    'supabase/components/unrelated.sql',
    'supabase/components/spin-expiry-lock-order.sql.bak',
    'supabase/components/spin-mixed-basis-evidence.sql.bak',
    'scripts/qualification/spin-mixed-basis-pure.sql.bak',
    'scripts/qualification/spin-mixed-basis-pure.hosted.manifest.json.bak',
    'scripts/qualification/spin-mixed-basis-shape.sql.bak',
    'scripts/qualification/spin-mixed-basis-evidence.preimage.sql.bak',
    'supabase/components/spin-history-retention.sql.bak',
    'scripts/qualification/spin-history-retention.sql.bak',
    'scripts/qualification/spin-history-retention-completed.sql.bak',
    'scripts/ci/probes/unrelated/input.sql',
    'scripts/ci/test-spin-expiry-postgres.py.bak',
  ])('preserves an unrelated accounting skip for %s', (path) => {
    const flags = classifyChangedPaths([path]);
    expect(flags.server).toBe(false);
    expect(flags.tests).toBe(false);
  });

  it('preserves a verified empty Git diff without weakening uncertain-diff behavior', () => {
    withGitFixture(({ directory, base }) => {
      const result = classifyGitChanges({ cwd: directory, base, head: base });
      expect(result.complete).toBe(true);
      expect(result.paths).toEqual([]);
      expect(result.flags.server).toBe(false);
      expect(result.flags.tests).toBe(false);
    });
  });

  it('calls the finite Spin runner from the existing PostgreSQL dependency', () => {
    const accounting = ci.jobs.accounting_postgres;
    expect(accounting.needs).toBe('changes');
    expect(accounting.if).toContain("needs.changes.outputs.server == 'true'");
    expect(accounting.if).toContain("needs.changes.result != 'success'");
    expect(accounting['runs-on']).toBe(
      '$' + "{{ matrix.shard == 2 && 'ubuntu-24.04' || 'ubuntu-latest' }}"
    );
    expect(accounting['continue-on-error']).toBeUndefined();
    const calls = accounting.steps.filter(
      (step: { id?: string }) => step.id === 'spin_expiry_postgres'
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].run).toBe('python3 scripts/ci/test-spin-expiry-postgres.py');
    expect(calls[0].env.PG_BIN).toBe('/usr/lib/postgresql/17/bin');
    expect(calls[0].if).toMatch(ONLY_ITS_SHARD);
    expect(calls[0]['continue-on-error']).toBeUndefined();
    expect(ci.jobs.server.needs).toContain('accounting_postgres');
    const gate = ci.jobs.server.steps.find(
      (step: { name?: string }) => step.name === 'Every shard and real PostgreSQL accounting passed'
    );
    expect(ci.jobs.server.if).toBe('always()');
    expect(gate.env.ACCOUNTING_RESULT).toBe('${{ needs.accounting_postgres.result }}');
    expect(gate.run).toContain('"accounting:$ACCOUNTING_RESULT"');
    expect(gate.run).toContain('exit 1');
    expect(ci.jobs.unit_shards.if).toContain("needs.changes.outputs.tests == 'true'");
    expect(
      ci.jobs.unit_shards.steps.some(
        (step: { run?: string }) =>
          step.run ===
          'node scripts/ci/ui-test-selection.mjs unit --shard=${{ matrix.shard }}/${{ strategy.job-total }}'
      )
    ).toBe(true);
  });
});

describe('Production Alert SQL checks use the existing accounting job', () => {
  const paths = [
    'scripts/ci/test-hand-index-writer-order.py',
    'scripts/ci/test-hand-stat-writer-order.py',
    'scripts/ci/test-rake-attribution-atomic.py',
    'scripts/ci/probes/hand-index-writer-order/baseline.json',
    'scripts/ci/probes/hand-stat-writer-order/baseline.json',
    'scripts/ci/probes/rake-attribution-atomic/baseline.json',
    'supabase/migrations/20260914194928_hand_index_writers_share_a_canonical_order.sql',
    'supabase/migrations/20260914212802_hand_stat_writers_share_a_canonical_order.sql',
    'supabase/migrations/20260914223105_rake_settlement_requires_complete_attribution.sql',
    'tests/tournament-rake-attribution-retries-inside-its-own-transaction.law.test.ts',
  ];

  it.each(paths)('selects the real accounting check and source guards for %s', (path) => {
    const flags = classifyChangedPaths([path]);
    expect(flags.server).toBe(true);
    expect(flags.tests).toBe(true);
  });

  it.each([
    'scripts/ci/test-hand-stat-writer-order.py.bak',
    'scripts/ci/probes/unrelated-input/baseline.json',
  ])('does not select an unrelated accounting check for %s', (path) => {
    expect(classifyChangedPaths([path]).server).toBe(false);
  });

  it('runs all three real drivers with the installed PG17 tools and no failure bypass', () => {
    const accounting = ci.jobs.accounting_postgres;
    expect(accounting['runs-on']).toBe(
      '$' + "{{ matrix.shard == 2 && 'ubuntu-24.04' || 'ubuntu-latest' }}"
    );
    expect(accounting['continue-on-error']).toBeUndefined();
    const expected = [
      [
        'hand_index_writer_order',
        'python3 scripts/ci/test-hand-index-writer-order.py --migration supabase/migrations/20260914194928_hand_index_writers_share_a_canonical_order.sql --output artifacts/production-alerts-sql/hand-index',
      ],
      [
        'hand_stat_writer_order',
        'python3 scripts/ci/test-hand-stat-writer-order.py --migration supabase/migrations/20260914212802_hand_stat_writers_share_a_canonical_order.sql --output artifacts/production-alerts-sql/hand-stat',
      ],
      [
        'rake_attribution_atomic',
        'python3 scripts/ci/test-rake-attribution-atomic.py --output artifacts/production-alerts-sql/rake-attribution',
      ],
    ];
    let previous = -1;
    for (const [id, command] of expected) {
      const calls = accounting.steps.filter((step: { id?: string }) => step.id === id);
      expect(calls).toHaveLength(1);
      expect(calls[0].run).toBe(command);
      expect(calls[0].env.PG_BIN).toBe('/usr/lib/postgresql/17/bin');
      expect(calls[0].if).toMatch(ONLY_ITS_SHARD);
      expect(calls[0]['continue-on-error']).toBeUndefined();
      const current = accounting.steps.indexOf(calls[0]);
      expect(current).toBeGreaterThan(previous);
      previous = current;
    }
    expect(ci.jobs.server.needs).toContain('accounting_postgres');
    expect(
      ci.jobs.unit_shards.steps.some(
        (step: { run?: string }) =>
          step.run ===
          'node scripts/ci/ui-test-selection.mjs unit --shard=${{ matrix.shard }}/${{ strategy.job-total }}'
      )
    ).toBe(true);
  });
});

describe('memory observation rules keep their existing monitoring regression checks', () => {
  it.each([
    'infra/monitoring/alert-rules.yml',
    'infra/monitoring/grafana-dashboards/poker-engine.json',
  ])('runs the existing test suite for a rule-only change to %s', (path) => {
    expect(classifyChangedPaths([path]).tests).toBe(true);
    expect(classifyChangedPaths([path]).src).toBe(false);
  });
});

describe('committed evidence reaches the server and client tests that read it', () => {
  // #6687 added docs/evidence/phase13/1235b47a/phase13-qualification-2026-10-10-plo8.json
  // alone, classified as docs-only, and skipped HorsePhase13Authority.test.ts,
  // the server test that reads that directory. Main went red on the next PR.
  it.each([
    'docs/evidence/phase13/1235b47a/phase13-qualification-2026-10-10-plo8.json',
    'docs/evidence/phase12/phase12-qualification-2026-10-05-flh.json',
    'docs/evidence/phase15/a-future-phase.json',
  ])('selects server and client tests when only %s changes', (path) => {
    expect(classifyChangedPaths([path]).server).toBe(true);
    expect(classifyChangedPaths([path]).tests).toBe(true);
  });
  it('keeps other documentation outside the server suites', () => {
    expect(classifyChangedPaths(['docs/changelog/2026-10-11-a-note.md']).server).toBe(false);
    expect(classifyChangedPaths(['docs/evidence-notes.md']).server).toBe(false);
  });
});

describe('Horse League priority fixture stays in the existing server verification', () => {
  it.each([
    'scripts/qualification/horse-league-process-priority-native.mjs',
    'scripts/qualification/fixtures/horse-league-process-priority/child.mjs',
  ])('selects server checks when only %s changes', (path) => {
    expect(classifyChangedPaths([path]).server).toBe(true);
    expect(classifyChangedPaths([path]).tests).toBe(true);
  });
  it('does not select the server for qualification prose alone', () => {
    expect(
      classifyChangedPaths(['scripts/qualification/horse-league-process-priority-native.md']).server
    ).toBe(false);
  });
});

describe('native PG17 isolation tool is built by the existing accounting job', () => {
  it('reads the authoritative version without creating build output or checking a server', () => {
    const box = mkdtempSync(join(tmpdir(), 'pg-version-only-'));
    const output = join(box, 'must-not-exist');
    try {
      const version = execFileSync(
        'python3',
        ['-B', 'scripts/ci/build_pg17_isolationtester.py', '--print-version', '--output', output],
        {
          cwd: root,
          encoding: 'utf8',
          env: { ...process.env, PG_BIN: '/nonexistent' },
        }
      );
      const manifest = JSON.parse(
        readFileSync('scripts/ci/probes/class4-hand-outcome/manifest.json', 'utf8')
      );
      expect(version.trim()).toMatch(/^17\.[0-9]+$/);
      expect(readFileSync('scripts/ci/build_pg17_isolationtester.py', 'utf8')).toContain(
        `VERSION = '${version.trim()}'`
      );
      expect(JSON.stringify(manifest)).toContain(`"sourceVersion":"${version.trim()}"`);
      expect(existsSync(output)).toBe(false);
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  });

  it('tool source changes require the accounting and contract suites', () => {
    const flags = classifyChangedPaths(['scripts/ci/build_pg17_isolationtester.py']);
    expect(flags.server).toBe(true);
    expect(flags.tests).toBe(true);
    expect(flags.src).toBe(false);
    expect(classifyChangedPaths(['scripts/ci/build_pg17_isolationtester.py.bak']).server).toBe(
      false
    );
  });

  it('builds the pinned upstream tool once before PostgreSQL business qualification', () => {
    const steps = ci.jobs.accounting_postgres.steps;
    const builders = steps.filter((step: { id?: string }) => step.id === 'pg17_isolation_tool');
    expect(builders).toHaveLength(1);
    expect(builders[0].run).toBe('python3 scripts/ci/build_pg17_isolationtester.py');
    expect(builders[0].env.PG_BIN).toBe('/usr/lib/postgresql/17/bin');
    expect(builders[0]['continue-on-error']).toBeUndefined();
    const bbj = steps.filter((step: { id?: string }) => step.id === 'bbj');
    expect(bbj).toHaveLength(1);
    expect(bbj[0].run).toContain('python3 scripts/ci/test-bbj-bank-replay.py');
    expect(steps.indexOf(builders[0])).toBeLessThan(steps.indexOf(bbj[0]));
    const evidence = steps.find(
      (step: { name?: string }) => step.name === 'Retain PostgreSQL isolation tool build evidence'
    );
    expect(evidence.if).toBe(
      "always() && (matrix.shard == 3 || matrix.shard == 4) && steps.pg17_isolation_tool.outcome != 'skipped'"
    );
    expect(evidence.with.path).toContain('artifacts/postgresql-17-isolationtester/receipt.json');
    expect(evidence.with.path).not.toContain('**');
  });
});

describe('composed alert inputs stay in the existing accounting qualification', () => {
  it.each([
    'supabase/components/production-alert-identity-and-rake-wording.sql',
    'supabase/components/production-alert-identity-and-rake-wording.rollback.sql',
    'supabase/components/direct-operational-source-intake.sql',
    'supabase/components/direct-operational-source-legacy-envelope.sql',
    'supabase/components/direct-operational-source-legacy-envelope.rollback.sql',
    'scripts/qualification/direct-operational-source-legacy-envelope.sql',
    'supabase/components/direct-operational-source-intake.rollback.sql',
    'supabase/components/direct-operational-source-intake.authority.sql',
    'supabase/components/direct-operational-source-intake.functions.sql',
    'supabase/components/direct-operational-source-intake.postimage.sql',
    'scripts/qualification/direct-operational-source-intake.sql',
    'scripts/qualification/fixtures/direct-operational-source-intake/prepare.sql',
    'scripts/qualification/fixtures/direct-operational-source-intake/authority.json',
    'scripts/qualification/fixtures/direct-operational-source-intake/race.sql',
    'scripts/qualification/fixtures/direct-operational-source-intake/retained.sql',
    'scripts/qualification/production-alert-core-connected.sql',
    'scripts/qualification/production-alert-core-identity.sql',
    'scripts/ci/probes/production-alert-core/notification/inputs/schema.sql',
    'scripts/ci/test-production-alert-core-postgres.py',
    'scripts/ci/test_production_alert_core_postgres.py',
    'supabase/components/duplicate-structure-record-evidence.rollback.sql',
    'supabase/components/rake-repair-record-evidence-rollback.sql',
    'supabase/components/spin-repair-evidence.sql',
    'scripts/qualification/duplicate-structure-record-evidence.sql',
    'scripts/qualification/rake-repair-record-evidence.manifest.json',
    'scripts/qualification/spin-repair-evidence-race.spec',
    'scripts/qualification/fixtures/spin-repair-evidence/original.sql',
    'scripts/qualification/alert-evidence-hosted.manifest.json',
    'scripts/ci/test-alert-evidence-postgres.py',
    'scripts/ci/test_alert_evidence_wrapper.py',
  ])('selects server and test checks for %s', (path) => {
    const flags = classifyChangedPaths([path]);
    expect(flags.server).toBe(true);
    expect(flags.tests).toBe(true);
  });

  it.each([
    'scripts/ci/test-production-alert-core-postgres.py.bak',
    'supabase/components/spin-repair-evidence.sql.bak',
    'supabase/components/direct-operational-source-intake.sql.bak',
    'supabase/components/direct-operational-source-legacy-envelope.sql.bak',
    'scripts/qualification/direct-operational-source-intake.md',
    'scripts/qualification/unrelated.sql',
  ])('does not select unrelated input %s', (path) => {
    expect(classifyChangedPaths([path]).server).toBe(false);
  });

  it('calls both real qualifiers without a conditional or error bypass', () => {
    const steps = ci.jobs.accounting_postgres.steps;
    for (const [id, command] of [
      [
        'production_alert_core',
        'python3 scripts/ci/test-production-alert-core-postgres.py --output artifacts/production-alerts-sql/core',
      ],
      [
        'alert_evidence_postgres',
        'python3 scripts/ci/test-alert-evidence-postgres.py --output artifacts/production-alerts-sql/evidence',
      ],
    ]) {
      const calls = steps.filter((step: { id?: string }) => step.id === id);
      expect(calls).toHaveLength(1);
      expect(calls[0].run).toBe(command);
      expect(calls[0].env.PG_BIN).toBe('/usr/lib/postgresql/17/bin');
      expect(calls[0].if).toMatch(ONLY_ITS_SHARD);
      expect(calls[0]['continue-on-error']).toBeUndefined();
      expect(steps.indexOf(calls[0])).toBeLessThan(
        steps.findIndex(
          (step: { name?: string }) =>
            step.name === 'Retain production alert SQL qualification evidence'
        )
      );
    }
    const evidence = steps.find((step: { id?: string }) => step.id === 'alert_evidence_postgres');
    expect(evidence.env.PG_ISOLATION_TESTER).toBe(
      '${{ github.workspace }}/artifacts/postgresql-17-isolationtester/toolchain/lib/pgxs/src/test/isolation/isolationtester'
    );
  });
});

describe('Class4 evidence uses the same PostgreSQL job', () => {
  it.each([
    'supabase/components/class4-hand-outcome-evidence.sql',
    'supabase/components/class4-hand-outcome-evidence.rollback.sql',
    'scripts/qualification/class4-hand-outcome-evidence.sql',
    'scripts/qualification/class4-hand-outcome-evidence.drift.sql',
    'scripts/qualification/class4-hand-outcome-evidence.concurrency.spec',
    'scripts/qualification/fixtures/class4-hand-outcome-evidence.preimage.sql',
    'scripts/qualification/fixtures/class4-hand-outcome-evidence.candidate.sql',
    'scripts/qualification/fixtures/class4-hand-outcome-evidence.originals.sql',
    'scripts/ci/test-class4-hand-outcome-postgres.py',
    'scripts/ci/test_class4_hand_outcome_postgres.py',
    'scripts/ci/probes/class4-hand-outcome/manifest.json',
  ])('selects server and test execution for %s', (path) => {
    expect(classifyChangedPaths([path]).server).toBe(true);
    expect(classifyChangedPaths([path]).tests).toBe(true);
  });
  it('does not classify an unrelated or backup SQL file', () => {
    expect(
      classifyChangedPaths(['supabase/components/class4-hand-outcome-evidence.sql.bak']).server
    ).toBe(false);
  });
  it('runs the original states and native concurrency without a bypass', () => {
    const calls = ci.jobs.accounting_postgres.steps.filter(
      (step: { id?: string }) => step.id === 'class4_hand_outcome'
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].if).toMatch(ONLY_ITS_SHARD);
    expect(calls[0]['continue-on-error']).toBeUndefined();
    expect(calls[0].env.PG_BIN).toBe('/usr/lib/postgresql/17/bin');
    expect(calls[0].run.trim()).toBe(
      'python3 -m unittest discover -s scripts/ci -p test_class4_hand_outcome_postgres.py\npython3 scripts/ci/test-class4-hand-outcome-postgres.py --output artifacts/production-alerts-sql/class4'
    );
  });
});

describe('cash failure intake is exercised by the actual hosted scheduler fixture', () => {
  it.each([
    'supabase/components/cash-failed-run-intake.sql',
    'supabase/components/cash-failed-run-intake.rollback.sql',
    'supabase/components/cash-pot-check-evidence.sql',
    'supabase/components/cash-pot-check-evidence.rollback.sql',
    'scripts/ci/build_pg17_cash_pgcron.py',
    'scripts/ci/test-cash-failure-pgcron.py',
    'scripts/ci/test_cash_native_pgcron.py',
    'scripts/qualification/cash-native-hosted.manifest.json',
    'scripts/qualification/cash-pot-check-connected.sql',
    'scripts/ci/probes/production-alert-core/cash-checker-preimage.sql',
    'scripts/qualification/cash-pot-check-evidence-concurrency.spec',
    'scripts/qualification/fixtures/cash-native-pgcron/pg_cron-heap-tables.patch',
    'scripts/qualification/fixtures/cash-pot-check-evidence/preimage.sql',
  ])('requires accounting and its guard suite for %s', (path) => {
    const result = classifyChangedPaths([path]);
    expect(result.server).toBe(true);
    expect(result.tests).toBe(true);
  });
  it('keeps backup files outside the production source match', () => {
    expect(
      classifyChangedPaths(['supabase/components/cash-failed-run-intake.sql.bak']).server
    ).toBe(false);
  });
  it('builds and executes the native scheduler without suppressing failure', () => {
    const job = ci.jobs.accounting_postgres;
    const build = job.steps.filter((s: { id?: string }) => s.id === 'cash_pgcron_build');
    const execution = job.steps.filter((s: { id?: string }) => s.id === 'cash_native_failure');
    expect(job['runs-on']).toBe(
      '$' + "{{ matrix.shard == 2 && 'ubuntu-24.04' || 'ubuntu-latest' }}"
    );
    expect(job['continue-on-error']).toBeUndefined();
    expect(build).toHaveLength(1);
    expect(execution).toHaveLength(1);
    expect(build[0].run).toBe('python3 scripts/ci/build_pg17_cash_pgcron.py');
    expect(execution[0].run.trim()).toBe(
      'python3 -m unittest discover -s scripts/ci -p test_cash_native_pgcron.py\npython3 scripts/ci/test-cash-failure-pgcron.py'
    );
    expect(execution[0].if).toMatch(ONLY_ITS_SHARD);
    expect(execution[0]['continue-on-error']).toBeUndefined();
    expect(job.steps.indexOf(build[0])).toBeLessThan(job.steps.indexOf(execution[0]));
  });
});

describe('restored provider accounting qualification', () => {
  const fixtureDirectories = [
    'accounting-agreement-history',
    'accounting-alert-38644',
    'accounting-delivery',
    'agent-accounting-statements',
    'browser-period-observer',
    'cash-commission-sources',
    'cash-rake-earning-evidence',
    'cash-source-compatibility',
    'cash-source-refusals',
    'cashier-document-authority',
    'cashier-statements',
    'club-weekly-summary',
    'correction-document-authority',
    'correction-writer-authority',
    'credit-invoice-generation',
    'credit-reduction-authority',
    'credit-request-authority',
    'full-weekly-accounting',
    'legacy-fee-finality',
    'earlybird-fee-custody',
    'sep8-spin-custody',
    'messenger-private-accounting',
    'mixed-rake-period',
    'pnl-evidence',
    'push-health-reader',
    'push-subscription-ownership',
    'push-subscription-rotation',
    'rakeback-history-privacy',
    'rakeback-write-authority',
    'routed-accounting',
    'scope-weekly-accounting',
    'tournament-fee-lifecycle',
    'tournament-fee-sources',
    'unified-weekly-accounting',
    'union-earned-close',
    'union-weekly-accounting',
    'weekly-accounting-coordinator',
    'weekly-scheduler-fairness',
    'weekly-scheduler-timing',
    'weekly-union-continuation',
  ];

  it.each([
    'supabase/accounting/weekly-v3/components/20260915150000_credit_reductions_retain_exact_intent_and_private_records.sql',
    'supabase/accounting/credit-reduction-v1/server-functions.sql',
    'scripts/ci/build-weekly-accounting-activation.py',
    ...fixtureDirectories.map((directory) => `tests/fixtures/${directory}/regression.sql`),
  ])('runs the existing required accounting job for %s', (path) => {
    const flags = classifyChangedPaths([path]);
    expect(flags.server).toBe(true);
    expect(flags.src).toBe(false);
    expect(flags.phase4).toBe(false);
    expect(flags.fixture).toBe(false);
    expect(flags.tests).toBe(path.startsWith('tests/'));
  });

  it.each([
    'docs/accounting/notes.md',
    'supabase/accounting-notes/readme.md',
    'scripts/ci/build-weekly-accounting-activation.py.backup',
    'tests/fixtures/full-weekly-accounting-other/README.md',
    'tests/fixtures/unrelated-game/notes.txt',
  ])('does not widen accounting execution to unrelated path %s', (path) => {
    expect(classifyChangedPaths([path]).server).toBe(false);
  });

  it('retains prior application, migration and runner classifications and fail-closed input', () => {
    for (const path of [
      'server/src/services/Accounting.ts',
      'supabase/migrations/example.sql',
      'scripts/dev/test-full-weekly-accounting-activation.sh',
    ]) {
      expect(classifyChangedPaths([path])).toEqual({
        src: false,
        server: true,
        tests: true,
        phase4: false,
        // Real engine source is now consumed by the EV native actor.
        fixture: path.startsWith('server/'),
      });
    }
    expect(classifyChangedPaths([]).server).toBe(false);
    expect(Object.values(classifyChangedPaths([''])).every(Boolean)).toBe(true);
  });

  it('keeps the Early Bird original-fee transaction in normal accounting qualification', () => {
    const runner = readFileSync(
      join(root, 'scripts/dev/test-full-weekly-accounting-activation.sh'),
      'utf8'
    );
    expect(runner).toMatch(/phases=\([^\n]*earlybird-fee-custody/);
    expect(runner).toContain('scripts/dev/qualify-earlybird-fee-custody.py');
    const qualifier = readFileSync(
      join(root, 'scripts/dev/qualify-earlybird-fee-custody.py'),
      'utf8'
    );
    for (const input of [
      'before.sql',
      'after.sql',
      'paid-originals.json',
      'credit-originals.json',
    ]) {
      expect(qualifier).toContain(input);
    }
    expect(readFileSync(join(root, '.prettierignore'), 'utf8')).toContain(
      'tests/fixtures/earlybird-fee-custody/*.json'
    );
  });

  it('resolves the actual receipt compiler from the locked dependencies installed by accounting', () => {
    const steps = ci.jobs.accounting_postgres.steps;
    const install = steps.findIndex(
      (step: { name?: string }) => step.name === 'Install server test dependencies'
    );
    const qualify = steps.findIndex(
      (step: { name?: string }) =>
        step.name === 'Full weekly accounting activation, rollback and concurrent authority'
    );
    expect(install).toBeGreaterThanOrEqual(0);
    expect(install).toBeLessThan(qualify);
    expect(steps[install]).toMatchObject({
      'working-directory': 'server',
      run: 'npm ci',
    });
    const verifier = readFileSync(
      join(root, 'tests/fixtures/legacy-fee-finality/verify-native-receipts.mjs'),
      'utf8'
    );
    expect(verifier).toContain(
      "createRequire(path.join(root, 'server/package.json'))('typescript')"
    );
    expect(verifier).not.toMatch(/import\s+.*from\s+['"]typescript['"]/);
  });

  it('runs each required source suite once on the original provider job', () => {
    const job = ci.jobs.accounting_postgres;
    const steps = job.steps as Array<{
      run?: string;
      if?: string;
      env?: Record<string, string>;
      'continue-on-error'?: boolean;
    }>;
    expect(job['runs-on']).toBe(
      '$' + "{{ matrix.shard == 2 && 'ubuntu-24.04' || 'ubuntu-latest' }}"
    );
    expect(job.if).toBe(ci.jobs.server_shards.if);
    expect(ci.jobs.server.needs).toContain('accounting_postgres');
    expect(job['continue-on-error']).not.toBe(true);
    const requiredRunners = [
      'union-weekly-accounting',
      'credit-invoice-generation',
      'accounting-delivery',
      'credit-invoice-payment',
      'agent-accounting-statements',
      'cashier-statements',
      'accounting-agreement-history',
      'club-weekly-summary',
      'weekly-accounting-coordinator',
      'full-weekly-accounting-activation',
      'cash-commission-sources',
      'cash-source-refusals',
      'cash-source-compatibility',
      'tournament-fee-sources',
      'scope-weekly-accounting',
      'unified-weekly-accounting',
      'push-health-reader',
    ];
    for (const runner of requiredRunners) {
      const command = `bash scripts/dev/test-${runner}.sh`;
      const matches = steps.filter((step) => step.run?.includes(command));
      expect(matches, runner).toHaveLength(1);
      const step = matches[0];
      expect(step.run!.split(command)).toHaveLength(2);
      expect(step.if, runner).toMatch(ONLY_ITS_SHARD);
      expect(step['continue-on-error'], runner).not.toBe(true);
      expect(step.env?.PG_BIN, runner).toBe('/usr/lib/postgresql/17/bin');
      if (runner !== 'full-weekly-accounting-activation') expect(step.run).toBe(command);
    }
    const full = steps.find((step) =>
      step.run?.includes('test-full-weekly-accounting-activation.sh')
    )!;
    expect(full.run).toContain('set -euo pipefail');
    expect(
      full.run!.indexOf('python3 scripts/ci/build-weekly-accounting-activation.py')
    ).toBeLessThan(full.run!.indexOf('bash scripts/dev/test-full-weekly-accounting-activation.sh'));
    expect(full.env?.ACCOUNTING_ACTIVATION_DIR).toBe(
      '${{ runner.temp }}/union-accounting-activation'
    );
    expect(full.env?.ACCOUNTING_TEST_OUTPUT_DIR).toBe(
      '${{ runner.temp }}/union-accounting-results'
    );
    expect(full.env?.ACCOUNTING_FIXTURE_PARENT).toBe('${{ runner.temp }}/union-accounting-scratch');
  });

  it('requires the actual private pg_net, provider, Lightning and export build tools', () => {
    const install = ci.jobs.accounting_postgres.steps.find(
      (step: { name?: string }) =>
        step.name === 'Install PostgreSQL 17 tools without a default database service'
    );
    expect(install.env.PG_CI_SHARD).toBe('${{ matrix.shard }}');
    expect(install.run).toContain(
      'PG_PACKAGES="${pg_ci_server_packages[*]} ${pg_ci_build_packages[*]-}"'
    );
    expect(install.run).toContain('bash .github/actions/install-postgres-17/install.sh');
    const temp = mkdtempSync(join(tmpdir(), 'pg-shard-readiness-'));
    try {
      const versionBin = join(temp, 'version-tools');
      mkdirSync(versionBin);
      const versionReader = '#!/bin/sh\n[ "$3" = --print-version ] || exit 1\nprintf "17.11\\n"\n';
      writeFileSync(join(versionBin, 'python3'), versionReader, { mode: 0o755 });
      for (const path of [
        'lib/postgresql/17/bin/postgres',
        'lib/postgresql/17/bin/initdb',
        'lib/postgresql/17/bin/pg_ctl',
        'lib/postgresql/17/bin/psql',
        'lib/postgresql/17/bin/createdb',
        'lib/postgresql/17/bin/pg_dump',
        'share/postgresql/17/extension/pg_cron.control',
        'lib/postgresql/17/lib/pg_cron.so',
      ]) {
        const file = join(temp, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, '', { mode: 0o755 });
      }
      const prefix = install.run
        .split('          # The hosted image')[0]
        .split('# The hosted image')[0]
        .replaceAll('/usr/', temp + '/');
      for (const shard of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
        const output = execFileSync(
          '/bin/bash',
          ['-c', prefix + '\nprintf "INSTALL:%s" "${pg_ci_build_packages[*]-}"'],
          {
            encoding: 'utf8',
            env: { ...process.env, PATH: versionBin, PG_CI_SHARD: String(shard) },
          }
        );
        if (shard >= 5)
          expect(output).toBe(''); // Complete PG17/pg_cron fixture needs no compiler package.
        else if (shard === 2)
          expect(output).toBe(
            'INSTALL:build-essential bison flex perl bzip2 pkg-config libcurl4-openssl-dev'
          );
        else if (shard === 1)
          expect(output).toBe('INSTALL:postgresql-server-dev-17=17.11-* build-essential');
        else
          expect(output).toBe(
            'INSTALL:postgresql-server-dev-17=17.11-* build-essential bison flex perl bzip2 patch' +
              (shard === 4 ? ' pkg-config libssl-dev libzstd-dev' : '')
          );
      }
      expect(() =>
        execFileSync('/bin/bash', ['-c', prefix], {
          env: { ...process.env, PATH: '', PG_CI_SHARD: '11' },
          stdio: 'pipe',
        })
      ).toThrow();
      const toolBin = join(temp, 'build-tools');
      mkdirSync(toolBin);
      writeFileSync(join(toolBin, 'python3'), versionReader, { mode: 0o755 });
      for (const name of [
        'cc',
        'make',
        'bison',
        'flex',
        'perl',
        'bzip2',
        'tar',
        'patch',
        'pkg-config',
        'curl-config',
      ])
        writeFileSync(join(toolBin, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      expect(
        execFileSync(
          '/bin/bash',
          ['-c', prefix + '\nprintf "INSTALL:%s" "${pg_ci_build_packages[*]-}"'],
          {
            encoding: 'utf8',
            env: { ...process.env, PATH: toolBin, PG_CI_SHARD: '2' },
          }
        )
      ).toBe('');
      const versioned = ['postgres', 'psql', 'pg_config'];
      for (const binary of versioned) {
        const file = join(temp, 'lib/postgresql/17/bin', binary);
        writeFileSync(file, '#!/bin/sh\nprintf "PostgreSQL 17.11\\n"\n', { mode: 0o755 });
      }
      mkdirSync(join(temp, 'include/postgresql/17/server'), { recursive: true });
      writeFileSync(join(temp, 'include/postgresql/17/server/postgres.h'), '');
      for (const shard of [1, 3, 4]) {
        const run = () =>
          execFileSync(
            '/bin/bash',
            [
              '-c',
              prefix +
                '\nprintf "INSTALL:%s|%s" "${pg_ci_server_packages[*]}" "${pg_ci_build_packages[*]}"',
            ],
            {
              encoding: 'utf8',
              env: { ...process.env, PATH: toolBin, PG_CI_SHARD: String(shard) },
            }
          );
        expect(run()).toBe('');
        for (const binary of versioned) {
          const file = join(temp, 'lib/postgresql/17/bin', binary);
          writeFileSync(file, '#!/bin/sh\nprintf "PostgreSQL 17.12\\n"\n', { mode: 0o755 });
          expect(run()).toContain(
            'INSTALL:postgresql-17=17.11-* postgresql-client-17=17.11-* postgresql-17-cron|postgresql-server-dev-17=17.11-*'
          );
          writeFileSync(file, '#!/bin/sh\nprintf "PostgreSQL 17.11\\n"\n', { mode: 0o755 });
        }
      }
      for (const binary of ['createdb', 'pg_dump']) {
        const path = join(temp, 'lib/postgresql/17/bin', binary);
        rmSync(path);
        expect(
          execFileSync(
            '/bin/bash',
            ['-c', prefix + '\nprintf "INSTALL:%s" "${pg_ci_build_packages[*]-}"'],
            { encoding: 'utf8', env: { ...process.env, PATH: '', PG_CI_SHARD: '2' } }
          )
        ).toBe('INSTALL:build-essential bison flex perl bzip2 pkg-config libcurl4-openssl-dev');
        writeFileSync(path, '', { mode: 0o755 });
      }
      rmSync(join(temp, 'lib/postgresql/17/lib/pg_cron.so'));
      expect(
        execFileSync(
          '/bin/bash',
          ['-c', prefix + '\nprintf "INSTALL:%s" "${pg_ci_build_packages[*]-}"'],
          {
            encoding: 'utf8',
            env: { ...process.env, PATH: '', PG_CI_SHARD: '2' },
          }
        )
      ).toBe('INSTALL:build-essential bison flex perl bzip2 pkg-config libcurl4-openssl-dev');
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  it('requires real pg_cron even when PostgreSQL tools are already present', () => {
    const install = ci.jobs.accounting_postgres.steps.find(
      (step: { name?: string }) =>
        step.name === 'Install PostgreSQL 17 tools without a default database service'
    );
    expect(install.run).toContain('-f /usr/share/postgresql/17/extension/pg_cron.control &&');
    expect(install.run).toContain('-f /usr/lib/postgresql/17/lib/pg_cron.so ]]; then exit 0; fi');
    expect(install.run).toContain('PG_PACKAGES="${pg_ci_server_packages[*]}');
    expect(install.run).toContain('bash .github/actions/install-postgres-17/install.sh');
    // The shared installer creates no default cluster and installs exactly PG_PACKAGES.
    const shared = readFileSync('.github/actions/install-postgres-17/install.sh', 'utf8');
    expect(shared).toContain('create_main_cluster = false');
    expect(shared).toContain('install -y --no-install-recommends "${pg_packages[@]}"');
    const evidence = ci.jobs.accounting_postgres.steps.find(
      (step: { name?: string }) => step.name === 'Preserve weekly accounting qualification evidence'
    );
    expect(evidence.if).toBe('always() && matrix.shard == 6');
    expect(evidence.uses).toBe('actions/upload-artifact@v4');
    expect(evidence.with.path).toContain('${{ runner.temp }}/union-accounting-results');
    expect(evidence.with.path).toContain('${{ runner.temp }}/union-accounting-activation');
  });
});

describe('instruction-only verification preserves source contracts without replaying unchanged SQL', () => {
  it('admits only the exact maintained policy prose and hash manifest', async () => {
    const { instructionOnlyPaths } = await import('../../scripts/ci/classify-ci-changes.mjs');
    const allowed = [
      'OWNER-POLICY.md',
      'OPERATING-LAW.md',
      'HARDENING.md',
      'REFERENCE-INDEX.md',
      'policy-manifest.json',
    ].map((p) => `docs/agent-policy/${p}`);
    expect(instructionOnlyPaths(allowed)).toBe(true);
    expect(classifyChangedPaths(allowed)).toMatchObject({
      tests: true,
      src: false,
      server: false,
      fixture: false,
    });
    for (const path of [
      'CLAUDE.md',
      'docs/changelog/rollback.sql',
      'docs/agent-policy/agent-policy.mjs',
      'src/App.tsx',
      'server/src/index.ts',
      'supabase/migrations/fix.sql',
      '.github/workflows/ci.yml',
      'scripts/ci/classify-ci-changes.mjs',
      'docs/agent-policy/../other.md',
    ]) {
      expect(instructionOnlyPaths([...allowed, path]), path).toBe(false);
    }
    expect(instructionOnlyPaths([])).toBe(false);
    expect(instructionOnlyPaths(null)).toBe(false);
  });
  it('the existing required compiler route invokes policy checks and fails closed for missing classification', () => {
    const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
    expect(ci).toContain('node docs/agent-policy/agent-policy.mjs check');
    expect(ci).toContain('node --test docs/agent-policy/agent-policy.test.mjs');
    expect(ci).toContain("if: steps.compile_scope.outputs.instructions_only != 'true'");
    expect(ci).toContain('npx tsc --noEmit');
    expect(ci).toContain(
      'node scripts/ci/ui-test-selection.mjs unit --shard=${{ matrix.shard }}/${{ strategy.job-total }}'
    );
  });
});

it('the actual replay condition executes for missing output and non-instruction diffs', () => {
  const condition = ci.jobs.typecheck_chip_journal.steps.find(
    (step: { name: string }) =>
      step.name === 'Chip journal transactions survive failures and replays'
  ).if;
  const evaluate = new Function('steps', `return (${condition});`);
  for (const value of ['true', 'false', undefined, '']) {
    for (const presentation of ['true', 'false', undefined, '']) {
      expect(
        evaluate({
          compile_scope: {
            outputs: { instructions_only: value, isolated_simulations_unchanged: presentation },
          },
        })
      ).toBe(value !== 'true' && presentation !== 'true');
    }
  }
  for (const jobName of [
    'typecheck_compile',
    'typecheck_chip_journal',
    'typecheck_fleet_throughput',
  ] as const) {
    const classifier = ci.jobs[jobName].steps.find(
      (step: { id: string }) => step.id === 'compile_scope'
    );
    expect(classifier.run).toBe(
      'node scripts/ci/classify-ci-changes.mjs\nnode scripts/ci/ui-test-selection.mjs scope\n'
    );
    expect(classifier.env.CI_HEAD_SHA).toBe('${{ github.sha }}');
    expect(classifier['continue-on-error']).toBeUndefined();
    expect(ci.jobs[jobName].needs).toBeUndefined();
    expect(ci.jobs[jobName].if).toBe(
      "(github.event_name == 'pull_request' || github.event_name == 'merge_group')"
    );
  }
  expect(ci.jobs.typecheck.needs).toContain('typecheck_compile');
  expect(ci.jobs.typecheck.needs).toContain('typecheck_chip_journal');
  expect(ci.jobs.typecheck.needs).toContain('typecheck_fleet_throughput');
});

it('paid terminal qualification uses the actual engine rule manifest', async () => {
  const { spinRuleManifest } = await import('../../server/src/tournament/SpinDrawReceipt');
  const rules = JSON.parse(
    readFileSync(join(root, 'scripts/qualification/fixtures/spin-paid-terminal/rules.json'), 'utf8')
  );
  expect(rules).toEqual(spinRuleManifest(1, 1000));
});

describe('original Breakfast witness reaches its existing accounting gate', () => {
  it.each([
    'scripts/ci/test-breakfast-original-witness.py',
    'scripts/ci/breakfast_fixture.py',
    'scripts/ci/breakfast_original_witness.py',
    'scripts/ci/breakfast_qualification.py',
    'scripts/ci/breakfast_concurrency.py',
    'scripts/ci/fixtures/breakfast-original-witness/installed-terminal.json',
    'scripts/ci/probes/breakfast-original-witness/authority.sql',
  ])('selects accounting and source tests for %s', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({
      server: true,
      tests: true,
    });
  });
  it('runs one real qualifier with no conditional or failure suppression', () => {
    const steps = ci.jobs.accounting_postgres.steps;
    const run = steps.filter((step: { run?: string }) =>
      step.run?.includes('scripts/ci/test-breakfast-original-witness.py')
    );
    expect(run).toHaveLength(1);
    expect(run[0].if).toMatch(ONLY_ITS_SHARD);
    expect(run[0]['continue-on-error']).toBeUndefined();
    expect(run[0].env.PG_BIN).toBe('/usr/lib/postgresql/17/bin');
    expect(run[0].env.PG_ISOLATION_TESTER).toContain('postgresql-17-isolationtester');
    const artifact = steps.find(
      (step: { name?: string }) => step.name === 'Retain original Breakfast witness qualification'
    );
    expect(artifact.if).toContain('steps.breakfast_original_witness.outcome');
    expect(artifact.with['if-no-files-found']).toBe('error');
  });
});

describe('weekly accounting fixture background isolation', () => {
  it('disables unsolicited maintenance and retains actual startup settings', () => {
    const runner = readFileSync('scripts/dev/test-full-weekly-accounting-activation.sh', 'utf8');
    expect(runner).toContain('-c cron.launch_active_jobs=off -c autovacuum=off');
    expect(runner).toContain(
      "SELECT json_build_object('autovacuum',current_setting('autovacuum'),'cron.launch_active_jobs',current_setting('cron.launch_active_jobs')) AS native_background_settings"
    );
    expect(runner).toContain(
      "current_setting('autovacuum') <> 'off' OR current_setting('cron.launch_active_jobs') <> 'off'"
    );
    expect(runner).toContain("RAISE EXCEPTION 'Native fixture background writers are enabled'");
    expect(runner).toMatch(/for artifact in background-isolation\.log /);
    expect(runner).toContain('> "$fixture/background-isolation.log" 2>&1');
  });

  it('captures bounded failure diagnostics without replacing the original error', () => {
    const runner = readFileSync('scripts/dev/qualify-held-fee-owner-basis.py', 'utf8');
    expect(runner).toContain("timing','after_failed_client_exit'");
    expect(runner).toContain("SET LOCAL statement_timeout='3s'");
    expect(runner).toContain("'backend_type',backend_type");
    expect(runner).toContain('pg_blocking_pids(pid)');
    expect(runner).toContain('capture_output=True,text=True,timeout=5');
    expect(runner).toMatch(
      /except \(OSError,subprocess\.TimeoutExpired\) as diagnostic_error:[\s\S]*raise AssertionError\(label\+': '\+r\.stderr\[-6000:\]\)/
    );
  });
});

describe('authenticated EV lifecycle remains in the maintained native gate', () => {
  it.each([
    'tests/fixtures/ev-cashout-lifecycle/actor.mjs',
    'tests/fixtures/ev-cashout-lifecycle/bootstrap.py',
    'tests/fixtures/full-weekly-accounting/functions.json',
    'tests/fixtures/cash-participant-funding/captured-hand-preimages.json',
    'tests/fixtures/union-weekly-basis/captured-cash-dependencies.json',
    'server/src/handlers/insurance.ts',
    'server/src/engine/ServerTableEngineSettlement.ts',
    'server/src/http/auth.ts',
    'server/package-lock.json',
  ])('qualifies its actual shared input %s', (path) => {
    expect(classifyChangedPaths([path]).fixture).toBe(true);
  });
  it('keeps the existing smoke before EV execution and compiles real engine source', () => {
    const driver = readFileSync(join(root, 'operations/release/ci/fixture-smoke.py'), 'utf8');
    expect(driver.indexOf("PREFIX + 'smoke-image.sh'")).toBeLessThan(
      driver.indexOf("'tests/fixtures/ev-cashout-lifecycle/run-native.py'")
    );
    expect(
      native.jobs['native-smoke'].steps.some((step: { run?: string }) =>
        step.run?.includes('npm run build --prefix server')
      )
    ).toBe(true);
  });
});

describe('scoped launch reset keeps its real recovery regression enforced', () => {
  it.each([
    'scripts/ci/test_launch_reset_balance.py',
    'scripts/ci/run_launch_reset_accounting_fixture.py',
    'scripts/ci/test_launch_reset_floor.py',
    'scripts/ci/test_launch_reset_installer.py',
    'scripts/ci/test_launch_reset_floor_admission.py',
    'scripts/ci/fixtures/launch-reset/original-bootstrap.sql',
    'scripts/ci/fixtures/launch-reset/fixture-hashes.json',
    'scripts/ci/fixtures/launch-reset/accounting/invoice-visibility-qualification.sql',
  ])('requires accounting and source checks for %s', (path) => {
    const flags = classifyChangedPaths([path]);
    expect(flags.server).toBe(true);
    expect(flags.tests).toBe(true);
    expect(flags.src).toBe(false);
  });
  it('runs the complete installed candidate and connected owners in the existing job', () => {
    const steps = ci.jobs.accounting_postgres.steps;
    const step = steps.find((value: { id?: string }) => value.id === 'scoped_launch_reset');
    expect(step.if).toBe('matrix.shard == 1');
    expect(step['continue-on-error']).toBeUndefined();
    expect(step.run).toContain('20261012181905_scoped_club_launch_reset_and_guarded_recovery.sql');
    expect(step.run).toContain('test_launch_reset_balance.py --candidate-migration');
    expect(step.run).toContain(
      'commission-assertion reporting invoice-visibility treasury-selftest'
    );
    expect(step.run).toContain('test_launch_reset_floor.py --candidate-migration');
    expect(step.run).toContain('test_launch_reset_floor_admission.py --candidate');
    expect(step.run).toContain('--production-roster');
    expect(step.run).toContain('npm ci --ignore-scripts');
    expect(step.run).toContain(
      'test_launch_reset_installer.py --installer scripts/ci/apply-recorded-migration.mjs'
    );
    expect(step.run).not.toContain('--prefix-roster');
    const evidence = steps.find(
      (value: { name?: string }) => value.name === 'Retain scoped launch reset qualification'
    );
    expect(evidence.with['if-no-files-found']).toBe('error');
    expect(evidence.if).toContain('always()');
  });
});

describe('Additional five original refund qualification', () => {
  it.each([
    '.github/scripts/additional-five-refund-control.mjs',
    'scripts/ci/additional_five_refund_native.py',
  ])('selects required accounting and source checks for %s', (path) => {
    expect(classifyChangedPaths([path])).toMatchObject({ server: true, tests: true });
  });
});
