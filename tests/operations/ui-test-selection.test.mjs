import '../helpers/sourceContractInventoryCases.mjs';
// Shared execution primitives run in this existing required CI gate.
import '../helpers/agentExecutionCases.mjs';
import { test } from 'node:test';
import { parse } from 'yaml';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  configOnly,
  presentationOnly,
  isolatedSimulationsUnchanged,
  outsideSimulationInputs,
  simulationInputsUntouched,
  runSelection,
  selectionInputs,
  consumedInputs,
  contractTests,
  browserSpecs,
  parseShardArg,
  vitestUnitFiles,
  estimateTestWeight,
  balanceTestShard,
} from '../../scripts/ci/ui-test-selection.mjs';
import {
  classifyChangedPaths,
  cssBeatJobInputs,
  gitEnvironmentForCwd,
  nonRuntimeCandidatePaths,
  clientUnitShards,
} from '../../scripts/ci/classify-ci-changes.mjs';

const owned = (fn) => {
  const root = mkdtempSync(join(tmpdir(), 'ui-selection-'));
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};
const write = (root, p, s) => {
  mkdirSync(join(root, p, '..'), { recursive: true });
  writeFileSync(join(root, p), s);
};

test('chained browser inputs admit their paid regression without unrelated server jobs', () => {
  for (const path of [
    'tests/browser/rabbit-hunt-flow.spec.ts',
    'tests/browser/fixtures/rabbit-flow/main.tsx',
    'tests/browser/fixtures/rabbit-flow/index.html',
    'tests/browser/fixtures/rabbit-flow/assets/card.png',
    'tests/browser/fixtures/future-suite/index.html',
  ]) {
    assert.deepEqual(
      classifyChangedPaths([path]),
      {
        src: true,
        server: false,
        tests: true,
        phase4: false,
        fixture: false,
      },
      path
    );
  }
  for (const path of [
    'tests/browser/rabbit-hunt-flow.spec.ts.md',
    'tests/browser/fixtures/rabbit-flow/README.md',
    'tests/browser/unrelated.spec.ts',
    'tests/browser/fixture-other/index.html',
  ])
    assert.equal(classifyChangedPaths([path]).src, false, path);
});

const browserReaderFixture = (root) => {
  write(
    root,
    '.github/workflows/ci.yml',
    'jobs:\n  css-beats-e2e:\n    steps:\n      - run: npm run test:e2e:parent\n  verdict:\n'
  );
  const scripts = {
    'test:e2e:parent':
      'playwright test --config=playwright.parent.config.ts && npm run next-browser',
    'next-browser':
      'playwright test --config="playwright.future.config.ts" && playwright test --config=playwright.other.config.ts',
  };
  write(root, 'package.json', JSON.stringify({ scripts }));
  write(
    root,
    'playwright.parent.config.ts',
    "export default { testDir: './tests/e2e', testMatch: /tests\\/e2e\\/parent\\.spec\\.ts$/, };\n"
  );
  write(
    root,
    'playwright.future.config.ts',
    "export default { testDir: './tests/browser', testMatch: 'future-boundary.spec.ts', };\n"
  );
  write(
    root,
    'playwright.other.config.ts',
    'export default { testDir: "./tests/future-browser", testMatch: "another.spec.ts", };\n'
  );
  return scripts;
};

test('the cash decision browser gate admits its exact spec and recorded inputs', () =>
  owned((root) => {
    write(
      root,
      '.github/workflows/ci.yml',
      'jobs:\n  css-beats-e2e:\n    steps:\n      - run: npx playwright test --config=playwright.live-turn.config.ts tests/live-turn/cash-street-decision.pw.ts\n  verdict:\n'
    );
    write(root, 'package.json', JSON.stringify({ scripts: {} }));
    const input = cssBeatJobInputs(root);
    assert.equal(typeof input, 'function');
    for (const path of [
      'tests/live-turn/cash-street-decision.pw.ts',
      'tests/live-turn/replay-engine.ts',
      'tests/live-turn/wire/same-seat-street-boundary.jsonl',
      'tests/stale-client/mock-backend.ts',
      'playwright.live-turn.config.ts',
    ])
      assert.equal(input(path), true, path);
    for (const path of [
      'tests/live-turn/cash-street-decision.pw.ts.md',
      'tests/live-turn/wire/README.md',
      'tests/live-turn/unrelated.pw.ts',
      'tests/stale-client/unrelated.ts',
    ])
      assert.equal(input(path), false, path);
  }));

test('browser reader follows generic chained scripts and every literal config', () =>
  owned((root) => {
    browserReaderFixture(root);
    const input = cssBeatJobInputs(root);
    assert.equal(typeof input, 'function');
    for (const path of [
      'tests/e2e/parent.spec.ts',
      'tests/browser/future-boundary.spec.ts',
      'tests/browser/nested/future-boundary.spec.ts',
      'tests/future-browser/another.spec.ts',
      'tests/browser/fixtures/new-suite/assets/card.webp',
      'tests/future-browser/fixtures/new-suite/main.tsx',
      'playwright.future.config.ts',
    ])
      assert.equal(input(path), true, path);
    for (const path of [
      'tests/browser/unrelated.spec.ts',
      'tests/future-browser/unrelated.spec.ts',
      'tests/browser/fixtures/new-suite/README.md',
      'tests/browser/fixtures-other/main.tsx',
      'tests/other-fixtures/new-suite/main.tsx',
    ])
      assert.equal(input(path), false, path);
  }));

test('unknown browser chains decline proof and conservatively admit both browser families', () => {
  for (const fault of [
    'cycle',
    'missing-script',
    'missing-config',
    'unsafe-config',
    'unknown-match',
    'dynamic-script',
  ])
    owned((root) => {
      const scripts = browserReaderFixture(root);
      if (fault === 'cycle') scripts['next-browser'] = 'npm run test:e2e:parent';
      if (fault === 'missing-script') scripts['next-browser'] = 'npm run absent';
      if (fault === 'missing-config')
        scripts['next-browser'] = 'playwright test --config=playwright.absent.config.ts';
      if (fault === 'unsafe-config')
        scripts['next-browser'] = 'playwright test --config=../outside.config.ts';
      if (fault === 'dynamic-script') scripts['next-browser'] = 'npm run $BROWSER_SCRIPT';
      if (fault === 'unknown-match')
        write(
          root,
          'playwright.future.config.ts',
          "export default { testDir: './tests/browser', testMatch: computeMatch(), };\n"
        );
      write(root, 'package.json', JSON.stringify({ scripts }));
      assert.equal(cssBeatJobInputs(root), null, fault);
      // Import the actual classifier in this isolated layout to exercise its
      // caller's broad fallback, rather than duplicating the fallback in a test.
      write(
        root,
        'scripts/ci/classify-ci-changes.mjs',
        readFileSync(new URL('../../scripts/ci/classify-ci-changes.mjs', import.meta.url), 'utf8')
      );
      const output = execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { classifyChangedPaths as classify } from './scripts/ci/classify-ci-changes.mjs';
       console.log(JSON.stringify([
         'tests/browser/unknown.spec.ts', 'tests/e2e/unknown.spec.ts',
         'playwright.unknown.config.ts', 'tests/browser/fixtures/README.md',
         'tests/unit/unrelated.test.ts', 'tests/live-turn/cash-street-decision.pw.ts',
         'tests/live-turn/replay-engine.ts', 'tests/live-turn/wire/hand.jsonl',
         'tests/stale-client/mock-backend.ts', 'tests/live-turn/wire/README.md'
       ].map(path => classify([path]).src)));`,
        ],
        { cwd: root, encoding: 'utf8', env: gitEnvironmentForCwd() }
      );
      assert.deepEqual(
        JSON.parse(output),
        [true, true, true, false, false, true, true, true, true, false],
        fault
      );
    });
});

test('configuration proof focuses erased types and navigation copy, never runtime rules', () => {
  const path = 'src/config/cashGames.ts';
  const before = 'export type BombInterval = 9 | 15;\nexport const enabled = true;\n';
  assert.equal(configOnly(path, before, before.replace('9 | 15', '12 | 15')), true);
  for (const after of [
    before.replace('true', 'false'),
    before + 'pay();',
    before.replace('type BombInterval = 9 | 15', 'const enum BombInterval { Nine = 9 }'),
  ])
    assert.equal(configOnly(path, before, after), false);
  for (const p of [
    'src/services/cashGames.ts',
    'src/config/cashRakePolicy.ts',
    'src/config/bbjMini.ts',
    'tsconfig.json',
  ])
    assert.equal(configOnly(p, before, before.replace('9 | 15', '12 | 15')), false);
  const navigation =
    "export const items = [{label: 'Overview', path: '/home', description: 'Your activity'}];\n";
  const navPath = 'src/config/clubArenaNavigation.ts';
  assert.equal(configOnly(navPath, navigation, navigation.replace('Overview', 'Home')), true);
  assert.equal(
    configOnly(navPath, navigation, navigation.replace('Your activity', 'Recent activity')),
    true
  );
  for (const after of [
    navigation.replace('/home', '/wallet'),
    navigation.replace('Overview', 'Pay 50'),
    navigation + 'export const role = "owner";',
    navigation.replace('label:', '[label]:'),
  ])
    assert.equal(configOnly(navPath, navigation, after), false);
  assert.equal(
    configOnly('src/config/unknown.ts', navigation, navigation.replace('Overview', 'Home')),
    false
  );
  const enumBefore = 'export const enum Amount { Value = 9 }';
  assert.equal(configOnly(path, enumBefore, enumBefore.replace('9', '12')), false);
  assert.equal(classifyChangedPaths(['scripts/ci/ui-test-selection.mjs']).server, true);
});

test('immutable safe configuration focuses consumers but financial and unknown inputs remain full', () =>
  owned((root) => {
    const git = (...args) =>
      execFileSync('git', args, {
        cwd: root,
        env: gitEnvironmentForCwd(),
        encoding: 'utf8',
      }).trim();
    git('init', '-q');
    git('config', 'user.name', 'Selection Test');
    git('config', 'user.email', 'selection@example.invalid');
    const p = 'src/config/cashGames.ts';
    const other = 'src/config/runtime.ts';
    write(root, other, 'export const amount = 10;\n');
    write(root, p, 'export type Interval = 9 | 15;\nexport const enabled = true;\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    write(root, p, 'export type Interval = 12 | 15;\nexport const enabled = true;\n');
    git('add', '.');
    git('commit', '-qm', 'type configuration');
    const head = git('rev-parse', 'HEAD');
    const proof = selectionInputs(root, base, head);
    assert.equal(proof.focused, true);
    assert.deepEqual(proof.changed, [p]);
    write(root, other, 'export const amount = 20;\n');
    assert.equal(selectionInputs(root, base, head).focused, false);
    git('add', other);
    assert.equal(selectionInputs(root, base, head).focused, false);
    write(root, other, 'export const amount = 10;\n');
    git('add', other);
    assert.equal(selectionInputs(root, base, head).focused, true);
    write(root, 'src/config/untracked.ts', 'export const amount = 20;\n');
    assert.equal(selectionInputs(root, base, head).focused, false);
    rmSync(join(root, 'src/config/untracked.ts'));
    const output = join(root, 'compiler-scope');
    runSelection(root, ['scope'], {
      ...process.env,
      CI_BASE_SHA: base,
      CI_HEAD_SHA: head,
      GITHUB_OUTPUT: output,
    });
    assert.match(readFileSync(output, 'utf8'), /presentation_only=true/);
    const note = 'docs/changelog/2026-10-29-config-example.md';
    write(root, note, '# Type configuration\n');
    git('add', note);
    git('commit', '-qm', 'required changelog companion');
    const documented = git('rev-parse', 'HEAD');
    assert.equal(selectionInputs(root, base, documented).focused, true);
    assert.deepEqual(selectionInputs(root, base, documented).changed, [note, p]);
    assert.equal(selectionInputs(root, head, documented).focused, false);
    write(root, p, 'export type Interval = 12 | 15;\nexport const enabled = false;\n');
    assert.equal(selectionInputs(root, base, documented).focused, false);
    git('add', p);
    git('commit', '-qm', 'runtime configuration');
    assert.equal(selectionInputs(root, base, git('rev-parse', 'HEAD')).focused, false);
    write(root, p, 'export type Interval = 12 | 15;\nexport const enabled = true;\n');
    write(root, 'supabase/migrations/financial.sql', 'BEGIN; COMMIT;');
    git('add', '.');
    git('commit', '-qm', 'mixed database input');
    assert.equal(selectionInputs(root, base, git('rev-parse', 'HEAD')).focused, false);
  }));

test('presentation proof rejects executable, global and malformed changes', () => {
  const p = 'src/components/example/Control.tsx';
  const a = 'export const Control = () => <button onClick={pay}>Continue</button>;';
  assert.equal(presentationOnly(p, a, a.replace('Continue', 'Proceed')), true);
  for (const b of [
    a.replace('pay', 'cancel'),
    a.replace('button onClick', 'button disabled onClick'),
    a.replace('pay', '() => pay(2)'),
    a + '\nrunPayment();',
  ])
    assert.equal(presentationOnly(p, a, b), false);
  const css = 'src/components/example/Control.module.css';
  assert.equal(presentationOnly(css, '.button { color: red }', '.button { color: blue }'), true);
  for (const b of [
    'body {color:red}',
    ':global(.button) {color:red}',
    '.x {background:url(/x)}',
    '@keyframes x {from {opacity:0}}',
    '@property --x {syntax: "*";inherits:true}',
    '.x {composes: y from "./other.css"}',
    '.x {',
  ])
    assert.equal(presentationOnly(css, '.x {}', b), false);
  assert.equal(presentationOnly('src/services/PaymentService.ts', a, a), false);
  for (const tag of ['option', 'textarea', 'script', 'style', 'Amount']) {
    assert.equal(
      presentationOnly(
        p,
        `export const X=()=> <${tag}>One</${tag}>;`,
        `export const X=()=> <${tag}>Two</${tag}>;`
      ),
      false
    );
  }
  assert.equal(
    presentationOnly(p, a.replace('Continue', 'Pay 10'), a.replace('Continue', 'Pay 20')),
    false
  );
  assert.equal(
    presentationOnly('src/pages/CashierPage.tsx', a, a.replace('Continue', 'Proceed')),
    false
  );

  assert.equal(classifyChangedPaths(['scripts/ci/ui-test-selection.mjs']).server, true);
});

test('exact Git proof refuses missing inputs, executable companions, deletes and wrong checkout', () =>
  owned((root) => {
    const git = (...a) =>
      execFileSync('git', a, { cwd: root, env: gitEnvironmentForCwd(), encoding: 'utf8' }).trim();
    git('init', '-q');
    git('config', 'user.name', 'Selection Test');
    git('config', 'user.email', 'selection@example.invalid');
    const p = 'src/components/example/Control.tsx';
    write(root, p, 'export const Control = () => <button>Continue</button>;');
    write(root, '.gitignore', '**/ignored-local.*\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    write(root, p, 'export const Control = () => <button>Proceed</button>;');
    git('add', '.');
    git('commit', '-qm', 'copy');
    const head = git('rev-parse', 'HEAD');
    assert.equal(selectionInputs(root, base, head).focused, true);
    for (const file of [
      'public/assets/untracked.png',
      'docs/art/untracked-baseline.json',
      'public/assets/ignored-local.png',
      'docs/art/ignored-local.json',
    ]) {
      write(root, file, 'local detector input');
      if (file.includes('ignored-local')) {
        assert.equal(git('check-ignore', '--', file), file);
        assert.equal(git('ls-files', '--others', '--exclude-standard', '--', file), '');
      }
      const proof = selectionInputs(root, base, head);
      assert.equal(proof.focused, false, file);
      assert.equal(proof.reason, 'Untracked asset or art baseline input', file);
      rmSync(join(root, file));
      assert.equal(selectionInputs(root, base, head).focused, true, file);
    }
    const output = join(root, 'scope-output');
    runSelection(root, ['scope'], {
      ...process.env,
      CI_BASE_SHA: base,
      CI_HEAD_SHA: head,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: '',
    });
    assert.equal(
      readFileSync(output, 'utf8'),
      'presentation_only=true\nisolated_simulations_unchanged=true\n'
    );
    runSelection(root, ['scope'], {
      ...process.env,
      CI_BASE_SHA: '',
      CI_HEAD_SHA: head,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: '',
    });
    assert.ok(
      readFileSync(output, 'utf8').endsWith(
        'presentation_only=false\nisolated_simulations_unchanged=false\n'
      )
    );
    assert.equal(selectionInputs(root, undefined, head).focused, false);
    write(root, p, 'export const Control = () => <button onClick={pay}>Proceed</button>;');
    assert.equal(selectionInputs(root, base, head).focused, false);
    git('add', '.');
    git('commit', '-qm', 'handler');
    assert.equal(selectionInputs(root, base, head).focused, false);
    assert.equal(selectionInputs(root, base, git('rev-parse', 'HEAD')).focused, false);
  }));

test('source readers retain computed inputs and imported network helpers; omit only proved unrelated fixtures', () =>
  owned((root) => {
    write(
      root,
      'tests/e2e/fixture.spec.ts',
      "import fs from 'node:fs'; import path from 'node:path'; const css=fs.readFileSync(path.join(process.cwd(),'src/components/A.module.css'),'utf8');"
    );
    write(
      root,
      'tests/e2e/dynamic.spec.ts',
      "import {readFileSync} from 'node:fs'; readFileSync(input);"
    );
    write(root, 'tests/e2e/helper.ts', "export const load=()=>fetch('/bundle.css');");
    write(root, 'tests/e2e/network.spec.ts', "import {load} from './helper'; load();");
    assert.equal(consumedInputs(root, 'tests/e2e/fixture.spec.ts').unknown, false);
    write(
      root,
      'tests/e2e/mutable.spec.ts',
      "import {readFileSync} from 'node:fs';let file='src/A';file='src/B';readFileSync(file);"
    );
    write(
      root,
      'tests/e2e/shadow.spec.ts',
      "import {readFileSync} from 'node:fs';const file='src/A';function probe(file){readFileSync(file)}"
    );
    write(
      root,
      'tests/e2e/unproved-helper.spec.ts',
      "import {readFileSync} from 'node:fs';function join(){return 'src/B'}readFileSync(join('src/A'));"
    );
    for (const p of ['mutable', 'shadow', 'unproved-helper'])
      assert.equal(consumedInputs(root, `tests/e2e/${p}.spec.ts`).unknown, true);

    const specs = [
      'tests/e2e/fixture.spec.ts',
      'tests/e2e/dynamic.spec.ts',
      'tests/e2e/network.spec.ts',
    ];
    assert.deepEqual(browserSpecs(root, ['src/components/B.module.css'], specs), specs.slice(1));
    assert.deepEqual(browserSpecs(root, ['src/components/A.module.css'], specs), specs);
    write(
      root,
      'tests/e2e/a.ts',
      "import './b';import {readFileSync} from 'node:fs';readFileSync('src/components/A.module.css');"
    );
    write(root, 'tests/e2e/b.ts', "import './a';");
    const cache = new Map();
    consumedInputs(root, 'tests/e2e/a.ts', new Set(), cache);
    assert.ok(
      consumedInputs(root, 'tests/e2e/b.ts', new Set(), cache).paths.includes(
        'src/components/A.module.css'
      )
    );
  }));

test('data indexing is not an unknown read, while filesystem aliases and shadowed inputs remain unknown', () =>
  owned((root) => {
    write(
      root,
      'tests/data.test.ts',
      "import {readFileSync} from 'node:fs'; const source=readFileSync('src/Other.ts','utf8'); const [first]=source.split(''); const {length}=source; first[0];"
    );
    assert.equal(consumedInputs(root, 'tests/data.test.ts').unknown, false);
    assert.ok(consumedInputs(root, 'tests/data.test.ts').paths.includes('src/Other.ts'));
    write(
      root,
      'tests/wrapper.test.ts',
      "import {readFileSync} from 'node:fs';import {dirname,resolve} from 'node:path';import {fileURLToPath} from 'node:url';const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');const read=(p:string)=>readFileSync(resolve(ROOT,p),'utf8');read('src/Other.ts');"
    );
    assert.equal(consumedInputs(root, 'tests/wrapper.test.ts').unknown, false);
    assert.ok(consumedInputs(root, 'tests/wrapper.test.ts').paths.includes('src/Other.ts'));
    for (const [name, source] of Object.entries({
      namespace: "import * as fs from 'node:fs';const {readFileSync}=fs;readFileSync('src/A');",
      alias: "import {readFileSync} from 'node:fs';const reader=readFileSync;reader('src/A');",
      computed: "import * as fs from 'node:fs';fs['readFileSync']('src/A');",
      shadow:
        "import {readFileSync} from 'node:fs';const file='src/A';function probe({file}){readFileSync(file)}",
      wrapperNestedRead:
        "import {readFileSync} from 'node:fs';const read=(p:string)=>readFileSync(p,(readFileSync(input),'utf8'));read('src/Other.ts');",
      wrapperComputed:
        "import {readFileSync} from 'node:fs';const read=(p:string)=>readFileSync(p,'utf8');read(input);",
      wrapperEscape:
        "import {readFileSync} from 'node:fs';const read=(p:string)=>readFileSync(p,'utf8');consume(read);",
      wrapperShadow:
        "import {readFileSync} from 'node:fs';const read=(p:string)=>readFileSync(p,'utf8');function probe(read){read('src/Other.ts')}",
    })) {
      const path = `tests/${name}.test.ts`;
      write(root, path, source);
      assert.equal(consumedInputs(root, path).unknown, true, name);
    }
  }));

test('real locked Vitest runs related tests and source contracts, excludes unrelated tests and propagates failure', () =>
  owned((root) => {
    const git = (...a) =>
      execFileSync('git', a, { cwd: root, env: gitEnvironmentForCwd(), encoding: 'utf8' }).trim();
    git('init', '-q');
    git('config', 'user.name', 'Selection Test');
    git('config', 'user.email', 'selection@example.invalid');
    const p = 'src/components/example/Control.tsx';
    write(root, p, 'export const Control = () => <button>Continue</button>;');
    git('add', '.');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    write(root, p, 'export const Control = () => <button>Proceed</button>;');
    git('add', '.');
    git('commit', '-qm', 'copy');
    const head = git('rev-parse', 'HEAD');
    write(
      root,
      'vitest.config.mjs',
      "export default {test:{environment:'node',include:['tests/**/*.test.ts']}};"
    );
    write(
      root,
      'tests/contract.test.ts',
      "import {test,expect} from 'vitest';import {readFileSync} from 'node:fs';test('source contract',()=>expect(readFileSync('src/components/example/Control.tsx','utf8')).toContain('Proceed'));"
    );
    write(
      root,
      'tests/related.test.ts',
      "import {test,expect} from 'vitest';import {Control} from '../src/components/example/Control';test('related import',()=>expect(typeof Control).toBe('function'));"
    );
    write(
      root,
      'tests/unrelated.test.ts',
      "import {test} from 'vitest';const [first]=['data'];const {length}=first;first[0];test('unrelated must not execute',()=>{throw Error('unrelated executed')});"
    );
    // Dependencies belong to this task; this does not touch a shared installation.
    execFileSync('ln', ['-s', join(process.cwd(), 'node_modules'), join(root, 'node_modules')]);
    const command = [
      join(process.cwd(), 'scripts/ci/ui-test-selection.mjs'),
      'unit',
      '--reporter=verbose',
    ];
    const env = { ...process.env, CI_BASE_SHA: base, CI_HEAD_SHA: head, GITHUB_STEP_SUMMARY: '' };
    const output = execFileSync(process.execPath, command, {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.match(output, /source contract/);
    assert.match(output, /related import/);
    assert.doesNotMatch(output, /unrelated must not execute/);
    write(
      root,
      'tests/related.test.ts',
      "import {test,expect} from 'vitest';import {Control} from '../src/components/example/Control';test('related import fails',()=>expect(typeof Control).toBe('number'));"
    );
    assert.throws(() => execFileSync(process.execPath, command, { cwd: root, env, stdio: 'pipe' }));
  }));

test('real Playwright lists only the proved relevant fixture and never accepts an empty selection', () =>
  owned((root) => {
    const git = (...a) =>
      execFileSync('git', a, { cwd: root, env: gitEnvironmentForCwd(), encoding: 'utf8' }).trim();
    git('init', '-q');
    git('config', 'user.name', 'Selection Test');
    git('config', 'user.email', 'selection@example.invalid');
    const p = 'src/components/example/Control.module.css';
    write(root, p, '.button { color: red }');
    git('add', '.');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    write(root, p, '.button { color: blue }');
    git('add', '.');
    git('commit', '-qm', 'style');
    const head = git('rev-parse', 'HEAD');
    write(root, 'playwright.config.ts', "export default {testDir:'./tests/e2e'};");
    write(
      root,
      'tests/e2e/relevant.spec.ts',
      "import {test} from '@playwright/test';import {readFileSync} from 'node:fs';readFileSync('src/components/example/Control.module.css');test('relevant',()=>{});"
    );
    write(
      root,
      'tests/e2e/unrelated.spec.ts',
      "import {test} from '@playwright/test';test('unrelated',()=>{});"
    );
    execFileSync('ln', ['-s', join(process.cwd(), 'node_modules'), join(root, 'node_modules')]);
    const env = { ...process.env, CI_BASE_SHA: base, CI_HEAD_SHA: head, GITHUB_STEP_SUMMARY: '' };
    const command = [
      join(process.cwd(), 'scripts/ci/ui-test-selection.mjs'),
      'browser',
      'tests/e2e/relevant.spec.ts',
      'tests/e2e/unrelated.spec.ts',
      '--list',
      '--reporter=line',
    ];
    const output = execFileSync(process.execPath, command, {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.match(output, /relevant.spec.ts/);
    assert.doesNotMatch(output, /unrelated.spec.ts/);
    const fallback = execFileSync(
      process.execPath,
      [...command.slice(0, 2), 'tests/e2e/unrelated.spec.ts', '--list', '--reporter=line'],
      { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
    assert.match(fallback, /unrelated.spec.ts/);
  }));

test('isolated simulations accept exact CSS and binary artwork without narrowing presentation checks', () =>
  owned((root) => {
    const git = (...args) =>
      execFileSync('git', args, {
        cwd: root,
        env: gitEnvironmentForCwd(),
        encoding: 'utf8',
      }).trim();
    git('init', '-q');
    git('config', 'user.name', 'Selection Test');
    git('config', 'user.email', 'selection@example.invalid');
    write(root, 'src/styles/global.css', 'body { color: red }');
    write(root, 'public/assets/table.png', Buffer.from([137, 80, 78, 71, 255, 0]));
    write(root, 'server/guard.ts', 'export const guard = true;');
    git('add', '.');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    write(root, 'src/styles/global.css', 'body { color: blue }');
    write(root, 'public/assets/table.png', Buffer.from([137, 80, 78, 71, 254, 0]));
    write(root, 'docs/changelog/2026-10-31-colors.md', 'Scoped colors.');
    git('add', '.');
    git('commit', '-qm', 'styles');
    const head = git('rev-parse', 'HEAD');
    assert.equal(isolatedSimulationsUnchanged(root, base, head), true);
    assert.equal(selectionInputs(root, base, head).focused, false);
    const output = join(root, 'scope-output');
    runSelection(root, ['scope'], {
      ...process.env,
      CI_BASE_SHA: base,
      CI_HEAD_SHA: head,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: '',
    });
    assert.equal(
      readFileSync(output, 'utf8'),
      'presentation_only=false\nisolated_simulations_unchanged=true\n'
    );
    for (const file of ['src/styles/global.css', 'public/assets/table.png', 'server/guard.ts']) {
      write(root, file, 'dirty candidate');
      assert.equal(isolatedSimulationsUnchanged(root, base, head), false, file);
      git('restore', '--', file);
    }
    for (const [file, content] of [
      ['server/new.ts', 'export const x = 1;'],
      ['supabase/migrations/new.sql', 'SELECT 1;'],
      ['.github/workflows/ci.yml', 'name: changed'],
    ]) {
      write(root, file, content);
      git('add', '.');
      git('commit', '-qm', 'mixed');
      assert.equal(isolatedSimulationsUnchanged(root, base, git('rev-parse', 'HEAD')), false, file);
      git('reset', '--hard', head);
    }
    // The style and artwork proof itself still refuses these (2026-11-19: the
    // simulations are released by the complete client-path proof instead).
    for (const [file, content] of [
      ['src/styles/global.css', 'body {'],
      ['public/assets/vector.svg', '<svg/>'],
      ['src/styles/added.css', 'body {}'],
    ]) {
      write(root, file, content);
      git('add', '.');
      git('commit', '-qm', 'mixed');
      assert.equal(selectionInputs(root, base, git('rev-parse', 'HEAD'), true).focused, false, file);
      git('reset', '--hard', head);
    }
    git('rm', 'public/assets/table.png');
    git('commit', '-qm', 'delete');
    assert.equal(selectionInputs(root, base, git('rev-parse', 'HEAD'), true).focused, false);
    assert.equal(isolatedSimulationsUnchanged(root, '', head), false);
  }));

test('a complete client diff outside every simulation input omits only the unrelated simulations', () =>
  owned((root) => {
    const git = (...args) =>
      execFileSync('git', args, {
        cwd: root,
        env: gitEnvironmentForCwd(),
        encoding: 'utf8',
      }).trim();
    for (const path of [
      'src/pages/ClubMembersPage.css',
      'src/pages/ClubMembersPage.tsx',
      'src/services/CashierService.ts',
      'public/assets/vector.svg',
      'docs/changelog/2026-11-19-members-page.md',
      'tests/unit/clubMembersPage.test.tsx',
      'tests/browser/fixtures/rabbit-flow/main.tsx',
    ])
      assert.equal(outsideSimulationInputs(path), true, path);
    for (const path of [
      'server/src/engine.ts',
      'supabase/migrations/20261119000000_money.sql',
      'scripts/ci/probes/chip-journal-atomicity/fixture.sql',
      'scripts/ci/test-fleet-throughput.sh',
      'scripts/dev/probe-hand-seat-generation.py',
      'tests/fixtures/deferred-settlement/schema.sql',
      'tests/monitoring/fleet-throughput.test.yml',
      'tests/sql/fixtures/case.sql',
      'infra/monitoring/alert-rules.yml',
      '.github/workflows/ci.yml',
      '.husky/pre-push',
      'package.json',
      'package-lock.json',
      'vite.config.ts',
      'README.md',
      'src',
      'src/',
      'src/../server/src/engine.ts',
      'Src/pages/Page.tsx',
      '/src/pages/Page.tsx',
      'src\\pages\\Page.tsx',
      '',
      undefined,
    ])
      assert.equal(outsideSimulationInputs(path), false, String(path));
    git('init', '-q');
    git('config', 'user.name', 'Client Diff Fixture');
    git('config', 'user.email', 'fixture@example.invalid');
    write(root, '.gitignore', 'node_modules/\nscope-output\n');
    write(root, 'src/pages/ClubMembersPage.css', '.members { color: red }');
    write(root, 'src/pages/ClubMembersPage.tsx', 'export const rows = (n: number) => n + 1;\n');
    write(root, 'src/pages/Retired.tsx', 'export const retired = true;\n');
    write(root, 'tests/unit/clubMembersPage.test.tsx', 'export {};\n');
    write(root, 'server/guard.ts', 'export const guard = true;');
    write(root, 'tests/fixtures/deferred-settlement/schema.sql', 'SELECT 1;');
    write(root, 'tests/monitoring/fleet-throughput.test.yml', 'tests: []\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    write(root, 'src/pages/ClubMembersPage.css', 'body { color: blue }');
    write(root, 'src/pages/ClubMembersPage.tsx', 'export const rows = (n: number) => n + 2;\n');
    write(root, 'tests/unit/clubMembersPage.test.tsx', 'export const changed = true;\n');
    write(root, 'tests/unit/clubMembersSort.test.tsx', 'export {};\n');
    write(root, 'docs/changelog/2026-11-19-members-page.md', 'Members page.');
    git('rm', '-q', 'src/pages/Retired.tsx');
    git('mv', 'src/pages/ClubMembersPage.css', 'src/pages/ClubMembers.css');
    git('add', '.');
    git('commit', '-qm', 'ordinary client change');
    const head = git('rev-parse', 'HEAD');
    // Executable client logic is never called presentation; only the two
    // simulations that cannot read these paths are released.
    assert.equal(selectionInputs(root, base, head).focused, false);
    assert.equal(selectionInputs(root, base, head, true).focused, false);
    assert.equal(selectionInputs(root, base, head, false, true).focused, false);
    assert.equal(simulationInputsUntouched(root, base, head), true);
    assert.equal(isolatedSimulationsUnchanged(root, base, head), true);
    const output = join(root, 'scope-output');
    runSelection(root, ['scope'], {
      ...process.env,
      CI_BASE_SHA: base,
      CI_HEAD_SHA: head,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: '',
    });
    assert.equal(
      readFileSync(output, 'utf8'),
      'presentation_only=false\nisolated_simulations_unchanged=true\n'
    );
    // The pull request merge checkout proves the same diff.
    git('checkout', '-q', '-b', 'main-moved', base);
    write(root, 'server/guard.ts', 'export const guard = false;');
    git('commit', '-qam', 'main moved');
    const moved = git('rev-parse', 'HEAD');
    git('merge', '-q', '--no-ff', '-m', 'merge', head);
    assert.equal(simulationInputsUntouched(root, moved, head), true);
    assert.equal(simulationInputsUntouched(root, base, head), false);
    git('checkout', '-q', '--detach', head);
    // Missing, abbreviated or reversed inputs, an empty diff and a dirty or
    // untracked checkout all keep the simulations.
    assert.equal(simulationInputsUntouched(root, '', head), false);
    assert.equal(simulationInputsUntouched(root, base, undefined), false);
    assert.equal(simulationInputsUntouched(root, base.slice(0, 12), head), false);
    assert.equal(simulationInputsUntouched(root, head, head), false);
    assert.equal(simulationInputsUntouched(root, head, base), false);
    assert.equal(simulationInputsUntouched(join(root, 'absent'), base, head), false);
    write(root, 'src/pages/ClubMembersPage.tsx', 'dirty candidate');
    assert.equal(simulationInputsUntouched(root, base, head), false);
    git('restore', '--', 'src/pages/ClubMembersPage.tsx');
    write(root, 'supabase/migrations/untracked.sql', 'SELECT 1;');
    assert.equal(simulationInputsUntouched(root, base, head), false);
    rmSync(join(root, 'supabase'), { recursive: true });
    assert.equal(simulationInputsUntouched(root, base, head), true);
    // One simulation input beside the client edit keeps both simulations.
    for (const [file, content] of [
      ['server/guard.ts', 'export const guard = 2;'],
      ['server/new.ts', 'export const x = 1;'],
      ['supabase/migrations/new.sql', 'SELECT 1;'],
      ['scripts/ci/probes/chip-journal-atomicity/fixture.sql', 'SELECT 1;'],
      ['scripts/ci/test-fleet-throughput.sh', 'exit 0'],
      ['tests/fixtures/deferred-settlement/schema.sql', 'SELECT 2;'],
      ['tests/monitoring/fleet-throughput.test.yml', 'tests: [1]\n'],
      ['infra/monitoring/alert-rules.yml', 'groups: []\n'],
      ['.github/workflows/ci.yml', 'name: changed'],
      ['package.json', '{}'],
      ['package-lock.json', '{}'],
      ['vite.config.ts', 'export default {};'],
      ['README.md', 'mixed with a client edit'],
    ]) {
      write(root, file, content);
      git('add', '.');
      git('commit', '-qm', 'mixed');
      assert.equal(isolatedSimulationsUnchanged(root, base, git('rev-parse', 'HEAD')), false, file);
      git('reset', '-q', '--hard', head);
    }
    git('rm', '-q', 'tests/fixtures/deferred-settlement/schema.sql');
    git('commit', '-qm', 'deleted fixture');
    assert.equal(isolatedSimulationsUnchanged(root, base, git('rev-parse', 'HEAD')), false);
    git('reset', '-q', '--hard', head);
    git('mv', 'server/guard.ts', 'src/guard.ts');
    git('commit', '-qm', 'moved out of the server');
    assert.equal(isolatedSimulationsUnchanged(root, base, git('rev-parse', 'HEAD')), false);
    git('reset', '-q', '--hard', head);
    // A link under a client path is not a regular file and proves nothing.
    execFileSync('ln', ['-s', '../../server/guard.ts', join(root, 'src/pages/link.ts')]);
    git('add', '.');
    git('commit', '-qm', 'link');
    assert.equal(isolatedSimulationsUnchanged(root, base, git('rev-parse', 'HEAD')), false);
  }));


test('isolated delivery tools retain readers and omit only proved unchanged simulations', () => owned(root => {
  const git = (...args) => execFileSync('git', args, { cwd: root, env: gitEnvironmentForCwd(), encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Tool Selection Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  write(root, '.gitignore', 'node_modules/\ncalls.jsonl\nscope.out\n');
  write(root, '.husky/pre-push', '# before\n');
  write(root, 'tests/direct.test.ts', "import {readFileSync} from 'node:fs'; import {test} from 'vitest'; test('hook',()=>readFileSync('.husky/pre-push'));\n");
  write(root, 'tests/dynamic.test.ts', "import {readFileSync} from 'node:fs'; import {test} from 'vitest'; test('dynamic',()=>readFileSync(process.env.TARGET));\n");
  write(root, 'tests/unrelated.test.ts', "import {test,expect} from 'vitest'; test('unrelated',()=>expect(1).toBe(1));\n");
  git('add', '.'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  write(root, '.husky/pre-push', '# after\n');
  git('add', '.'); git('commit', '-qm', 'tool');
  const head = git('rev-parse', 'HEAD');
  assert.equal(selectionInputs(root, base, head).focused, false);
  assert.equal(selectionInputs(root, base, head, false, true).focused, true);
  assert.equal(isolatedSimulationsUnchanged(root, base, head), true);
  assert.deepEqual(contractTests(root, ['.husky/pre-push']), ['tests/direct.test.ts', 'tests/dynamic.test.ts']);
  const scope = join(root, 'scope.out');
  runSelection(root, ['scope'], { ...process.env, CI_BASE_SHA: base, CI_HEAD_SHA: head, GITHUB_OUTPUT: scope });
  assert.match(readFileSync(scope, 'utf8'), /presentation_only=false/);
  assert.match(readFileSync(scope, 'utf8'), /isolated_simulations_unchanged=true/);
  write(root, 'node_modules/.bin/vitest', `#!${process.execPath}\nimport('node:fs').then(fs=>fs.appendFileSync('calls.jsonl',JSON.stringify(process.argv.slice(2))+'\\n'));\n`);
  execFileSync('chmod', ['+x', join(root, 'node_modules/.bin/vitest')]);
  runSelection(root, ['unit'], { ...process.env, CI_BASE_SHA: base, CI_HEAD_SHA: head });
  const calls = readFileSync(join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.ok(calls[0].includes('tests/direct.test.ts'));
  assert.ok(calls[0].includes('tests/dynamic.test.ts'));
  assert.ok(!calls[0].includes('tests/unrelated.test.ts'));
  assert.ok(calls[1].includes('--exclude'));
  write(root, 'untracked-test-input.json', '{}');
  assert.equal(selectionInputs(root, base, head, false, true).focused, false);
  rmSync(join(root, 'untracked-test-input.json'));
  write(root, '.github/workflows/ci.yml', 'jobs: {}\n');
  git('add', '.'); git('commit', '-qm', 'mixed delivery controls');
  assert.equal(selectionInputs(root, base, git('rev-parse', 'HEAD'), false, true).focused, false);
  assert.equal(isolatedSimulationsUnchanged(root, base, git('rev-parse', 'HEAD')), false);
}));

test('re-exported helper readers retain uncertainty instead of dropping a source contract', () => owned(root => {
  write(root, 'tests/forwarder.ts', "export {reader} from './reader';\n");
  write(root, 'tests/reader.ts', "import {readFileSync} from 'node:fs'; export const reader=()=>readFileSync(process.env.INPUT);\n");
  write(root, 'tests/case.test.ts', "import {reader} from './forwarder'; reader();\n");
  assert.equal(consumedInputs(root, 'tests/case.test.ts').unknown, true);
}));

test('qualification execution/admission projections preserve their actual dependency boundaries', () => {
  execFileSync('python3', ['-m', 'unittest', 'discover', '-s', 'scripts/ci', '-p', 'test_qualification_input_projections.py'], {
    cwd: process.cwd(), env: gitEnvironmentForCwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
});

test('projection and lifecycle fixture inputs admit their real native consumers', () => {
  for (const path of [
    'scripts/ci/qualification-input-projections.py',
    'scripts/qualification/ci-accounting-inputs.json',
    'scripts/qualification/ci-admission-inputs.json',
    'scripts/ci/test-tournament-opening-blinds.py',
    'scripts/ci/test-mtt-lobby-entry-counts.py',
    'scripts/qualification/fixtures/tournament-opening-blinds/lifecycle-guard-capture.json',
  ]) {
    const flags = classifyChangedPaths([path]);
    assert.equal(flags.server, true, path);
    assert.equal(flags.tests, true, path);
  }
  assert.equal(classifyChangedPaths(['scripts/qualification/fixtures/tournament-opening-blinds/README.md']).server, false);
});


test('instruction and routing catalogs stay focused candidates and every unit run keeps the full shard budget', () => {
  for (const path of ['README.md', 'AGENTS.md', 'docs/changelog/2026-11-06-actual-note.md', 'tests/unit/fixtureNativeCi.test.ts']) {
    assert.equal(nonRuntimeCandidatePaths([path]), true, path);
    // #12697 (job 145749731644): one shard ran a changelog's retained
    // source-contract set alone and hit the 30-minute timeout twice.
    assert.deepEqual(clientUnitShards({ complete: true, paths: [path] }), [1,2,3,4,5,6,7,8]);
    const flags = classifyChangedPaths([path]);
    assert.equal(flags.tests, true, path);
    assert.equal(flags.server, false, path);
    assert.equal(flags.fixture, false, path);
  }
  for (const paths of [[], ['README.md', 'supabase/migrations/money.sql'], ['docs/evidence/qualification.md'], ['.github/workflows/ci.yml']])
    assert.deepEqual(clientUnitShards({ complete: true, paths }), [1,2,3,4,5,6,7,8]);
  assert.deepEqual(clientUnitShards({ complete: false, paths: ['README.md'] }), [1,2,3,4,5,6,7,8]);
  assert.deepEqual(clientUnitShards(), [1,2,3,4,5,6,7,8]);
  // A caller cannot shrink the shared budget by mutating a returned list.
  clientUnitShards().pop();
  assert.equal(clientUnitShards().length, 8);
});

test('a changelog-only diff in this repository retains most of the suite, so one shard could never carry it', () => {
  // The reason the budget above is fixed, measured on the real inventory: the
  // focused route keeps every test whose footprint cannot be closed. If this
  // ever drops below a single shard's share, a smaller budget can be proved.
  const root = process.cwd();
  const changelog = readdirSync(join(root, 'docs/changelog')).find((name) => /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.md$/.test(name));
  assert.ok(changelog, 'a dated changelog exists');
  const retained = contractTests(root, ['docs/changelog/' + changelog]).length;
  assert.ok(retained > 1000, `retained ${retained}`);
});

test('a real documentation-only immutable diff omits unchanged simulations without calling it presentation', () => owned(root => {
  const git = (...args) => execFileSync('git', args, { cwd: root, env: gitEnvironmentForCwd(), encoding: 'utf8' }).trim();
  git('init', '-q'); git('config', 'user.name', 'Documentation Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  write(root, 'README.md', 'Before\n'); git('add', '.'); git('commit', '-qm', 'before');
  const base = git('rev-parse', 'HEAD');
  write(root, 'README.md', 'After\n'); git('add', '.'); git('commit', '-qm', 'after');
  const head = git('rev-parse', 'HEAD');
  assert.equal(selectionInputs(root, base, head).focused, false);
  assert.equal(isolatedSimulationsUnchanged(root, base, head), true);
  write(root, 'docs/changelog/2026-11-06-actual-note.md', '# Actual change\n'); git('add', '.'); git('commit', '-qm', 'record');
  assert.equal(isolatedSimulationsUnchanged(root, head, git('rev-parse', 'HEAD')), true);
}));

test('the actual required unit aggregate rejects unexplained skip, empty matrix and cancelled work', () => owned(root => {
  const workflow = parse(readFileSync(' .github/workflows/ci.yml'.trim(), 'utf8'));
  const script = workflow.jobs.unit.steps.find(step => step.name === 'Every shard passed').run;
  const evaluate = ({ result, changes = 'success', src = 'false', tests = 'false', event = 'pull_request' }) => {
    const values = { 'needs.unit_shards.result': result, 'needs.changes.result': changes,
      'needs.changes.outputs.src': src, 'needs.changes.outputs.tests': tests, 'github.event_name': event };
    const expanded = script.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_, name) => {
      assert.ok(Object.hasOwn(values, name), name); return values[name];
    });
    try { execFileSync('bash', ['-c', expanded], { env: { ...process.env, GITHUB_STEP_SUMMARY: join(root, 'summary') }, stdio: 'pipe' }); return true; }
    catch { return false; }
  };
  assert.equal(evaluate({ result: 'success', tests: 'true' }), true);
  assert.equal(evaluate({ result: 'skipped' }), true);
  for (const state of [{ result: 'skipped', tests: 'true' }, { result: 'skipped', changes: 'failure' },
    { result: 'skipped', event: 'schedule' }, { result: 'cancelled' }, { result: 'failure' }])
    assert.equal(evaluate(state), false, JSON.stringify(state));
}));

test('weight-balanced client shard allocator partitions every test exactly once and removes alphabetical skew', () => {
  assert.deepEqual(parseShardArg(['--shard=2/8', '--reporter=dot']), {
    shard: { index: 2, total: 8 },
    rest: ['--reporter=dot'],
  });
  assert.deepEqual(parseShardArg(['--shard', '3/8', '--bail=1']), {
    shard: { index: 3, total: 8 },
    rest: ['--bail=1'],
  });
  assert.deepEqual(parseShardArg(['--shard=9/8']), { shard: null, rest: ['--shard=9/8'] });
  assert.deepEqual(parseShardArg(['--reporter=verbose']), {
    shard: null,
    rest: ['--reporter=verbose'],
  });

  // Synthetic skewed suite: 16 heavy .tsx files under tests/components/ and 16 light .law files at root.
  owned((root) => {
    for (let i = 0; i < 16; i++) {
      const idx = String(i).padStart(2, '0');
      write(root, `tests/a-law-${idx}.law.test.ts`, 'x'.repeat(500));
      write(root, `tests/components/Widget${idx}.test.tsx`, 'y'.repeat(12_000));
    }
    write(root, 'tests/_archive/ignored.test.ts', 'x');
    const discovered = vitestUnitFiles(root);
    assert.equal(discovered.length, 32);
    assert.ok(!discovered.some((p) => p.includes('_archive')));

    const seen = new Set();
    for (let s = 1; s <= 8; s++) {
      const shard = balanceTestShard(root, discovered, s, 8);
      const tsx = shard.filter((p) => p.endsWith('.tsx')).length;
      const law = shard.filter((p) => p.includes('.law.test.')).length;
      // Every shard receives an even 2 .tsx + 2 .law split instead of 4 .tsx on half the shards.
      assert.equal(tsx, 2, `shard ${s} tsx count`);
      assert.equal(law, 2, `shard ${s} law count`);
      for (const p of shard) {
        assert.ok(!seen.has(p), `duplicate assignment: ${p}`);
        seen.add(p);
      }
    }
    assert.equal(seen.size, discovered.length);

    // Verify runSelection passes the balanced file subset without forwarding --shard twice.
    write(
      root,
      'node_modules/.bin/vitest',
      `#!${process.execPath}\nimport('node:fs').then(fs=>fs.appendFileSync('calls.jsonl',JSON.stringify(process.argv.slice(2))+'\\n'));\n`
    );
    execFileSync('chmod', ['+x', join(root, 'node_modules/.bin/vitest')]);
    runSelection(root, ['unit', '--shard=2/8', '--reporter=dot'], {
      ...process.env,
      CI_BASE_SHA: '',
      CI_HEAD_SHA: '',
      GITHUB_STEP_SUMMARY: '',
    });
    const calls = readFileSync(join(root, 'calls.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'run');
    assert.ok(!calls[0].some((arg) => arg.startsWith('--shard')));
    assert.ok(calls[0].includes('--reporter=dot'));
    assert.equal(
      calls[0].filter((arg) => arg.endsWith('.test.ts') || arg.endsWith('.test.tsx')).length,
      4
    );
  });

  // Real repository inventory: exact partition across 8 shards with <5% weight spread.
  const root = process.cwd();
  const realFiles = vitestUnitFiles(root);
  assert.ok(realFiles.length > 1000, `expected >1000 test files, got ${realFiles.length}`);
  const seenReal = new Set();
  const weights = [];
  for (let s = 1; s <= 8; s++) {
    const shard = balanceTestShard(root, realFiles, s, 8);
    assert.ok(shard.length > 0, `shard ${s} must be non-empty`);
    let totalWeight = 0;
    for (const p of shard) {
      assert.ok(!seenReal.has(p), `duplicate real test: ${p}`);
      seenReal.add(p);
      totalWeight += estimateTestWeight(root, p);
    }
    weights.push(totalWeight);
  }
  assert.equal(seenReal.size, realFiles.length);
  const ratio = Math.max(...weights) / Math.min(...weights);
  assert.ok(ratio < 1.05, `expected balanced shard weight ratio < 1.05, got ${ratio.toFixed(4)}`);
});
