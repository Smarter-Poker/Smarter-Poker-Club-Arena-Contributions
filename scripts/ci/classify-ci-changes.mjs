import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, statSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';

// THE CSS BEAT JOB NAMES ITS OWN INPUTS (2026-10-21).
//
// `cashLobbyBrowser` below was a hand-typed list of the browser specs whose
// change admits css-beats-e2e. It had rotted exactly as its own comment warned
// a basename list would: 21 of the 26 specs that job runs were missing from it,
// among them table-proportions, top-rail-seat, pot-above-chips and
// hero-card-row, and so was tests/e2e/fixtures/. PR #7627 changed
// table-proportions.spec.ts and its bundled artwork, classified src: false, and
// merged with the browser job SKIPPED - its own regression never ran in CI.
//
// So the job is read instead of restated: every tests/e2e spec named in the
// css-beats-e2e block of ci.yml, plus the spec each `npm run test:e2e:*` there
// selects through every statically chained npm script and Playwright config, plus the
// directories those specs read at run time. Adding a spec to the job admits it
// here with no second list to forget.
//
// FAILS OPEN (CLAUDE.md 10.86 rule 1). If the workflow, package.json or a
// config cannot be read, or the block yields no spec at all, every tests/e2e/
// and tests/browser/ change admits the job. `src` only ADMITS jobs, so a wider answer can cost a
// run but never withhold a check.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CSS_BEAT_SHARED_INPUTS =
  /^tests\/e2e\/(?:global-setup\.ts|support\/|fixtures\/|helpers\/[^/]+\.mjs$|__screenshots__\/)|^tests\/live-turn\/(?:replay-engine\.ts$|wire\/)|^tests\/stale-client\/mock-backend\.ts$|^playwright(?:\.[a-z-]+)?\.config\.ts$/;
export function cssBeatJobInputs(root = REPO_ROOT) {
  const read = (file) => readFileSync(resolve(root, file), 'utf8');
  try {
    const workflow = read('.github/workflows/ci.yml');
    const start = workflow.search(/^  css-beats-e2e:\s*$/m);
    if (start < 0) return null;
    const rest = workflow.slice(start + 1);
    const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
    const block = next < 0 ? rest : rest.slice(0, next);
    const specs = new Set(block.match(/tests\/[A-Za-z0-9_./-]+\.(?:spec|pw)\.ts/g) || []);
    const matchers = [];
    const scripts = JSON.parse(read('package.json')).scripts || {};
    const visited = new Set();
    const visiting = new Set();
    const addConfig = (config) => {
      // Read only maintained root Playwright configurations, never a shell value
      // or an arbitrary relative file. Unsupported syntax takes the broad path.
      if (!/^playwright(?:\.[a-z0-9-]+)?\.config\.ts$/.test(config)) throw Error('Unknown config');
      const text = read(config);
      const dir = /testDir:\s*['"]\.\/([^'"]+)['"]/.exec(text)?.[1];
      if (
        !dir ||
        !/^tests(?:\/[A-Za-z0-9_.-]+)+$/.test(dir) ||
        dir.split('/').some((part) => part === '.' || part === '..')
      )
        throw Error('Unknown testDir');
      const literal = /testMatch:\s*(['"])([^'"\r\n]+)\1\s*,/.exec(text)?.[2];
      const regex = /testMatch:\s*\/((?:\\.|[^/\\\r\n])+)\/([a-z]*)\s*,/.exec(text);
      let matches;
      if (
        literal &&
        /^[A-Za-z0-9_./-]+$/.test(literal) &&
        !literal.split('/').some((part) => !part || part === '.' || part === '..')
      ) {
        matches = (name) => name === literal || name.endsWith('/' + literal);
      } else if (regex && !/[gy]/.test(regex[2])) {
        const pattern = new RegExp(regex[1], regex[2]);
        matches = (name, path) => pattern.test(resolve(root, path)) || pattern.test(name);
      } else throw Error('Unknown testMatch');
      const prefix = dir + '/';
      matchers.push(
        (p) =>
          p.startsWith(prefix) &&
          (p.startsWith(prefix + 'fixtures/') || matches(p.slice(prefix.length), p))
      );
      specs.add(config);
    };
    const visit = (name) => {
      if (visiting.has(name)) throw Error('Cyclic browser script');
      if (visited.has(name)) return;
      const command = scripts[name];
      if (typeof command !== 'string') throw Error('Missing browser script');
      visiting.add(name);
      const configs = [
        ...command.matchAll(/--config(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g),
      ];
      if (configs.length !== [...command.matchAll(/--config\b/g)].length)
        throw Error('Unknown config argument');
      for (const config of configs) addConfig(config[1] ?? config[2] ?? config[3]);
      const children = [...command.matchAll(/\bnpm\s+run\s+([^\s;&|]+)/g)];
      if (children.length !== [...command.matchAll(/\bnpm\s+run\b/g)].length)
        throw Error('Unknown script argument');
      for (const [, child] of children) {
        if (!/^[A-Za-z0-9:_-]+$/.test(child)) throw Error('Unknown browser script');
        visit(child);
      }
      if (!configs.length && !children.length) throw Error('Unknown browser entry point');
      visiting.delete(name);
      visited.add(name);
    };
    for (const [, name] of block.matchAll(/\bnpm\s+run\s+(test:e2e(?::[^\s;&|]+)?)/g)) {
      if (!/^[A-Za-z0-9:_-]+$/.test(name)) throw Error('Unknown browser entry point');
      visit(name);
    }
    if (specs.size === 0) return null;
    // A `.md` companion is documentation and admits nothing (see below).
    return (p) =>
      !p.endsWith('.md') &&
      (specs.has(p) || matchers.some((m) => m(p)) || CSS_BEAT_SHARED_INPUTS.test(p));
  } catch {
    return null;
  }
}
const cssBeatInput =
  cssBeatJobInputs() ||
  ((p) =>
    !p.endsWith('.md') &&
    (/^tests\/(?:e2e|browser|live-turn)\//.test(p) || CSS_BEAT_SHARED_INPUTS.test(p)));

// THE ACCOUNTING JOB NAMES ITS OWN INPUTS (2026-11-08).
//
// #10004 changed scripts/ci/test-horse-hand-review-atomic.py, a harness that
// only accounting_postgres runs (shard 4), and every accounting shard was
// SKIPPED: the hand-kept patterns below name hundreds of such harnesses but
// not that one, so the fix merged without CI ever running it. As for CSS Beat
// above, the job is read instead of restated: every scripts/, tests/,
// server/scripts/ or operations/ file named in the accounting_postgres block of
// ci.yml admits the job. FAILS OPEN: if ci.yml cannot be read or names
// nothing, any scripts/ci/test-* or scripts/dev/test-* change admits it.
export function accountingJobInputs(root = REPO_ROOT) {
  try {
    const named = accountingJobNamedInputs(root);
    if (!named.size) return null;
    const reads = accountingHarnessReadsManifest(root);
    return (p) => named.has(p) || p === ACCOUNTING_HARNESS_READS || reads.files.has(p);
  } catch {
    return null;
  }
}

// WHAT A HARNESS READS IS AN INPUT OF THE JOB THAT RUNS IT (2026-11-15).
//
// #10888 changed scripts/verification-harness/cashier-release-contract.sql and
// its fixture scripts/ci/fixtures/world-hub-cashier-migrations-20261114.json.
// Neither is named in the accounting_postgres block, so the change admitted
// no job at all, and scripts/ci/test-promo-downline-limit-postgres.py, which
// reads both (and is itself reached only through
// scripts/ci/test-cashier-authority-exact-intent-postgres.py), was not run. It
// broke on main. Restating the list by hand is how the gap opened, so the job
// is read once more: every repository path a named harness spells out as a
// literal, followed through the harnesses it starts, admits the job. A literal
// that names an existing file admits that file; a directory admits nothing by
// itself (a harness that lists a whole fixture tree would otherwise buy the
// job for every neighbour the routing laws keep out); anything else (a partial
// name built at run time) admits nothing. Only widens admission; never skips a
// job.
//
// Reading several hundred harnesses takes seconds on a busy disk, so the set
// is generated into ACCOUNTING_HARNESS_READS (node
// scripts/ci/accounting-harness-reads.mjs --write) and the classifier reads
// that file. tests/unit/theAccountingJobNamesItsOwnInputs.test.ts regenerates
// it and fails when it differs. That law runs wherever the unit suite runs,
// including the daily whole-branch run; a harness-only change does not run it
// (the routing laws keep the unit suite out of accounting-only changes), so a
// harness that starts reading a new file is caught there, not in its own PR.
// Only harnesses the job starts are followed: a named one, or a
// scripts/ci|dev/test-* harness one of them names.
export const ACCOUNTING_HARNESS_READS = 'scripts/ci/accounting-harness-reads.json';
export function accountingHarnessReadsManifest(root = REPO_ROOT) {
  try {
    const value = JSON.parse(readFileSync(resolve(root, ACCOUNTING_HARNESS_READS), 'utf8'));
    return { files: new Set(value.files) };
  } catch {
    return { files: new Set() };
  }
}
export function accountingJobNamedInputs(root = REPO_ROOT) {
  const workflow = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8');
  const start = workflow.search(/^  accounting_postgres:\s*$/m);
  if (start < 0) return new Set();
  const rest = workflow.slice(start + 1);
  const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
  const block = next < 0 ? rest : rest.slice(0, next);
  const pathPattern =
    /(?:scripts|tests|server\/scripts|operations)\/[A-Za-z0-9_./-]+\.(?:py|sh|mjs|sql|ts|js|json)/g;
  const named = new Set(block.match(pathPattern) || []);
  // Also expand `npm run <script>` steps in accounting_postgres (e.g. `npm run test:data:postgres`)
  // so harnesses invoked via package.json scripts and the fixtures they read stay tracked.
  try {
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
    const scripts = pkg && typeof pkg.scripts === 'object' ? pkg.scripts : {};
    for (const [, scriptName] of block.matchAll(/\bnpm\s+run\s+([\w:-]+)/g)) {
      const command = scripts[scriptName];
      if (typeof command !== 'string') continue;
      for (const path of command.match(pathPattern) || []) named.add(path);
    }
  } catch {
    // Keep directly named workflow inputs when package.json is absent.
  }
  return named;
}
const STARTED_HARNESS = /^scripts\/(?:ci|dev)\/test-[^/]+\.(?:py|sh|mjs)$/;
const HARNESS_SOURCE = /\.(?:py|sh|mjs|js|ts|mts)$/;
// A law test spells paths as routing data (which path admits which lane), not
// as files it reads: tests/ci-tells-the-truth-faster.law.test.ts lists the
// Diamond screenshot tools precisely to keep them OUT of this job.
const ROUTING_LAW = /\.law\.test\.[cm]?[jt]s$/;
// A test file is a unit-suite input whose routing those laws pin; a harness
// that names one hashes it as data (tests/unit/fixtureNativeCi.test.ts in the
// f06 qualification probes), so naming it does not admit this job.
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.test\.py$/;
// A harness usually reads a fixture as `FIXTURES / 'name.sql'`: the directory
// and the file name are two literals. A quoted relative name is joined to each
// directory the same harness spells out, and admits the file only when that
// joined path is an existing file (a name built at run time still admits
// nothing).
const QUOTED_NAME = /(['"`])([A-Za-z0-9_][\w.\/-]*\.[A-Za-z0-9]{1,8})\1/g;
const HARNESS_LITERAL = /\b(?:scripts|tests|server\/scripts|operations|supabase)\/[\w./-]+/g;
export function accountingHarnessReads(root, named) {
  const files = new Set();
  const queue = [...named];
  const seen = new Set(queue);
  while (queue.length) {
    const harness = queue.shift();
    if (!HARNESS_SOURCE.test(harness) || ROUTING_LAW.test(harness)) continue;
    let source;
    try {
      source = readFileSync(resolve(root, harness), 'utf8');
    } catch {
      continue;
    }
    const directories = new Set();
    const admit = (path) => {
      if (!named.has(path) && !TEST_FILE.test(path)) files.add(path);
      if (!seen.has(path) && STARTED_HARNESS.test(path)) {
        seen.add(path);
        queue.push(path);
      }
    };
    for (const literal of source.match(HARNESS_LITERAL) || []) {
      const path = literal.replace(/[./]+$/, '');
      let stat;
      try {
        stat = statSync(resolve(root, path));
      } catch {
        continue;
      }
      if (stat.isFile()) admit(path);
      else if (stat.isDirectory()) directories.add(path);
    }
    if (directories.size) {
      for (const [, , name] of source.matchAll(QUOTED_NAME)) {
        if (name.startsWith('/') || name.includes('..')) continue;
        for (const directory of directories) {
          const path = `${directory}/${name}`;
          try {
            if (statSync(resolve(root, path)).isFile()) admit(path);
          } catch {
            // not a file under that directory
          }
        }
      }
    }
  }
  return { files: [...files].sort() };
}
const accountingJobInput =
  accountingJobInputs() || ((p) => /^scripts\/(?:ci|dev)\/test-[^/]+$/.test(p));

const all = () => ({ src: true, server: true, tests: true, phase4: true, fixture: true });
const wide =
  /^(package(-lock)?\.json|vite\.config|vitest\.config|tsconfig|\.npmrc|\.nvmrc|\.node-version|\.github\/workflows\/|scripts\/ci\/(classify-ci-changes|fixture-native-gate|ui-test-selection|publisher-ui-selection-base)\.mjs)/;
// A WORKFLOW THAT IS NOT ci.yml DOES NOT ADMIT THE BROWSER (2026-11-07).
//
// `wide` admitted every job for any file under .github/workflows/. That is
// right for the server shards and the unit suite: dozens of tests under
// tests/ and server/src read workflow files from disk and must run when one
// changes. It was wrong for `src`, which gates only the Production Build, the
// browser harness, CSS Beat (Chromium + WebKit, 10 shards x 2 partitions) and
// the Diamond playfield - and none of those reads any workflow but ci.yml
// (ci.yml is both their definition and what cssBeatJobInputs() parses). A pull
// request touching backup-engine.yml, two laws and docs/laws.d/ paid the full
// browser fan-out and went red on a flake in a suite its diff could not reach.
//
// So `src` keeps every other `wide` input exactly (package manifests, Vite,
// vitest, tsconfig, the selection scripts) and, of the workflows, ci.yml only.
// The required check names stay green the way they already do for a src:false
// diff: the jobs skip and the ruleset counts the skip as satisfied; an
// unreadable diff still runs everything (classification falls to all()).
const wideClient =
  /^(package(-lock)?\.json|vite\.config|vitest\.config|tsconfig|\.npmrc|\.nvmrc|\.node-version|\.github\/workflows\/ci\.yml$|scripts\/ci\/(classify-ci-changes|fixture-native-gate|ui-test-selection|publisher-ui-selection-base)\.mjs)/;
const phase4 =
  /^(\.github\/workflows\/ci\.yml|scripts\/ci\/(?:classify-ci-changes\.mjs|test-v4-policy-metadata\.mjs$)|scripts\/ci\/probes\/horse-phase4-certified-solver\/|supabase\/migrations\/(?:20260909(165541|170039|170749|171644|172537|175000|180000)_|20261007043848_v4_policy_schema_is_immutable_input_metadata\.sql$|20261007043945_solver_v4_nodes_prove_complete_public_state\.sql$|20261007051641_v4_consumers_bind_the_immutable_policy_schema\.sql$)|server\/src\/(benchmark\/(HorseLeague|HorseSolverAgreementV31|GtoV31EvaluationConfig\.(?:test\.)?ts$)|scripts\/gtoV31Evaluate\.ts$|engine\/(GtoDecisionContext|GtoPostflopV31|GtoV31|HorseDataLedger|HorseLogic|LiveHorseDecisionWorkerHealth|horseDecision\/)|services\/GtoPostflopV31Loader))/;
const breakfastWitness =
  /^scripts\/ci\/(?:test-breakfast-original-witness\.py$|breakfast_(?:fixture|original_witness|qualification|concurrency)\.py$|fixtures\/breakfast-original-witness\/|probes\/breakfast-original-witness\/)/;

const cancellationAdmission =
  /^(scripts\/ci\/(?:test-(?:tournament-cancellation-lane|undrawn-spin-cancellation|tournament-original-recovery)\.py$|(?:tournament_entry_hold_native|additional_five_refund_native)\.py$|fixtures\/(?:tournament-cancellation-lane|undrawn-spin-cancellation|tournament-recovery20|tournament-abort)\/)|\.github\/scripts\/(?:owner-retirement-control|additional-five-refund-control|tournament-original-recovery-control)\.mjs$|tests\/operations\/tournament-original-recovery-control\.test\.mjs$|tests\/unit\/(?:tournamentCancellationLane|undrawnSpinCancellation)\.test\.ts$)/;

const satelliteQualifiers =
  /^(scripts\/deploy\/phase-three-(?:versioned-final-deal|activate-versioned-final-deal)\.sql$|scripts\/ci\/(?:test-satellite-qualifiers\.py$|(?:satellite_qualifier_(?:fixture|concurrency)|satellite_entry_club_native|ordinary_terminal_transport|zero_pool_terminal_native|terminal_original_request_native|satellite_bubble_handoff)\.py$|fixtures\/(?:satellite-qualifiers|ordinary-terminal-transport|terminal-original-request)\/|probes\/(?:satellite-entry-club-native\.sql|satellite-qualifier(?:s-native\.sql|-(?:finish|reader)\.spec))$)|tests\/operations\/satellite-qualifier-results\.test\.py$)/;
const mttPreparation =
  /^(scripts\/ci\/(test-mtt-unlimited\.py$|mtt_(unlimited_fixture|isolation_results|format_qualification|historical_freebuy_proof|break_authoring_native)\.py$|fixtures\/mtt-(unlimited|format-preparation|historical-freebuy|break-authoring)\/|probes\/mtt-(isolation\/|.*(?:native\.sql|lock\.spec)$))|tests\/operations\/(mtt-(unlimited-runner|isolation-results)\.test\.py$|fixtures\/mtt-preparation-lock\/))/;
// Actual activation reuses the same owned PG runner and its exact financial
// and authoring dependencies. Fixture-only changes must reach this job too.
const mttActivation =
  /^(scripts\/ci\/(mtt_activation_native\.py$|mtt_activation_funding\.py$|mtt_activation_satellite\.py$|satellite_qualifier_fixture\.py$|mtt_break_authoring_native\.py$|fixtures\/(mtt-format-activation|satellite-qualifiers|mtt-break-authoring)\/|probes\/mtt-activation\/)|tests\/operations\/mtt-activation-results\.test\.py$)/;
const originalPaidCustody =
  /^(?:scripts\/ci\/(?:(?:test|build)-original-paid-custody\.py$|original_paid_custody_native\.py$|fixtures\/original-paid-custody\/|probes\/original-paid-custody-authority\.sql$))/;
// Accounting 3 loads these retained original sources and their native driver.
// Input-only changes must execute that existing qualification too.
const retainedOriginalCorrection =
  /^(?:scripts\/qualification\/retained18-correction\/|scripts\/ci\/(?:test-superseded-(?:horse-actions|retention-progress)\.py$|fixtures\/superseded-action-preimages\.json$)|tests\/unit\/(?:supersededHorseActionRetention|supersededRetentionProgress)\.test\.ts$)/;
const f06HandAuthority =
  /^(?:scripts\/ci\/(?:(?:test-f06-shared-hand-lane|build-f06-retired-origin|build-f06-stopped-bank-custody)\.py$|(?:test|build)-f06-(?:accepted-elimination|elimination-migration|movement-admission|drained-custody|mixed-custody)\.py$|fixtures\/f06-(?:accepted-elimination|movement-admission|drained-custody|mixed-custody)\/|probes\/f06-(?:retired-origin-cohorts\.json$|shared-hand-lane\/|mixed-restart-qualification\.py$|(?:accepted-elimination|movement-admission|drained-custody|mixed-custody)\.(?:sql|spec)$|(?:retired-origin-authority|movement-opening|drained-custody-authority|mixed-custody-authority|mixed-movement-authority)\.sql$)|schema-manifest\.d\/f06-(?:movement-admission|drained-custody|mixed-custody|retained-mtt-disposition|retired-origin|stopped-bank-custody|lease-retention)\.json$|(?:test-hand-continuation|test-hand-submission|build-hand-submission-migration|played_clock_floor_cases|build-played-level-recovery-migration)\.py$|schema-manifest\.d\/hand-continuation\.json$|probes\/hand-continuation-native\.sql$|fixtures\/(?:hand-continuation|played-clock-floor)\/|probes\/hand-submission-[a-z-]+\.(?:sql|spec)$|fixtures\/hand-submission\/)|tests\/operations\/f06-(?:elimination|movement)-results\.test\.py$)/;
// The gateway consumer has its own native runtime and transactional intake
// contract; source-only changes must reach their existing required jobs too.
const nativeAlerts =
  /^(tools\/production-alerts-native-wakeup\/(?!.*\.md$)|tests\/nativeAlertEvent\.test\.ts$)/;
const nativeAlertSql =
  /^(scripts\/ci\/test-native-alert-event\.py$|tests\/fixtures\/native-alert-event\/|supabase\/migrations\/20261027175950_native_alert_event_delivery\.sql$)/;
const fixture =
  /^(server\/(src\/(?!.*\.test\.)|package(-lock)?\.json|tsconfig\.json)|supabase\/migrations\/20260917(230925|232243)_|operations\/release\/(fixture\/|native\/|ci\/fixture-smoke\.py)|\.github\/workflows\/(ci|component-fixture-native-smoke|release-component-qualification)\.yml|scripts\/ci\/(fixture-native-gate|classify-ci-changes)\.mjs|tests\/(fixtures\/ev-cashout-lifecycle\/|fixtures\/full-weekly-accounting\/(tables|functions|types|sequences|triggers-round-3)\.json$|fixtures\/cash-participant-funding\/(bootstrap\.sql|captured-(preimages|hand-preimages|integration-preimages|reader-preimages)\.json)$|fixtures\/union-weekly-basis\/captured-cash-dependencies\.json$|operations\/(fixture-|financial-|component-source-contract|native-component-semantics|fixtures\/realtime-launcher\/))|package(-lock)?\.json|\.npmrc|\.nvmrc|\.node-version)/;

// These maintained SQL components and fixture inputs feed the existing required
// PostgreSQL accounting job even when no server application source changes.
const accounting =
  /^(scripts\/ci\/test-weekly-round-maintenance-postgres\.py$|scripts\/ci\/schema-manifest\.d\/weekly-recompute-split\.json$|tests\/unit\/weeklyRecomputeSplitCi\.test\.ts$|supabase\/accounting\/|scripts\/ops\/build-cashier-totals-index-concurrently\.sql$|scripts\/ci\/build-weekly-accounting-activation\.py$|tests\/fixtures\/(accounting-agreement-history|accounting-alert-38644|accounting-delivery|agent-accounting-statements|browser-period-observer|cash-commission-sources|cash-rake-earning-evidence|cash-source-compatibility|cash-source-refusals|cashier-document-authority|cashier-statements|club-weekly-summary|correction-document-authority|correction-writer-authority|credit-invoice-generation|credit-reduction-authority|credit-request-authority|full-weekly-accounting|earlybird-fee-custody|held-fee-owner-basis|legacy-fee-finality|sep8-spin-custody|messenger-private-accounting|mixed-rake-period|pnl-evidence|push-health-reader|push-subscription-ownership|push-subscription-rotation|rakeback-history-privacy|rakeback-write-authority|routed-accounting|scope-weekly-accounting|tournament-fee-lifecycle|tournament-fee-sources|unified-weekly-accounting|union-earned-close|union-weekly-accounting|union-weekly-basis|weekly-recompute-split|weekly-accounting-coordinator|weekly-scheduler-fairness|weekly-scheduler-timing|weekly-union-continuation)\/)/;
// A driver, builder or transformation edit must run the actual native restore,
// even when no application or workflow is changed alongside it.
const nativeRecovery =
  /^(scripts\/dr\/(native-supabase-export|build-native-export-client)\.py$|scripts\/ci\/(?:test_native_supabase_export\.py$|(?:test_launch_reset_balance|test_launch_reporting_prearchive|run_launch_reset_accounting_fixture|test_launch_reset_floor|test_launch_reset_installer|test_launch_reset_floor_admission|test_launch_reset_policy_lock_order)\.py$|fixtures\/launch-reset\/)|scripts\/verification-harness\/(?:leaderboard-native-function-batch\.mjs|standby-sequence-owners\.py)$|tests\/dr-posture\.test\.ts$)/;
// Data/Stats console PostgreSQL contracts run inside accounting_postgres. The
// wrapper, its wiring test, and every fixture are executable inputs; a change
// to any one of them must select that job even without a migration beside it.
const dataConsolePostgres =
  /^(scripts\/ci\/(?:test-full-session-hands-postgres\.py|test-data-console-postgres-contracts\.sh|test-bug-report-routing\.sh|test-member-jackpot-win-loss\.sh|test-hand-player-facts-bomb-pot\.sh|test-club-data-(?:(?:union-mtt|fact-db|report-db|legacy-pacific)-postgres|pacific-fees)\.py)$|tests\/(?:data-console-postgres-contracts-wired|rake-agent-report-native-contract)\.test\.ts$|tests\/fixtures\/(?:player-throwable-favorites|throw-targets|hand-player-facts-bomb-pot|bug-report-routing|member-jackpot-win-loss|club-data-(?:fact-db|report-db|pacific)|rake-agent-report|financial-admin-revenue|union-ops-financial-admin|union-statement-availability|stats-(?:cash-opportunities|club-scope|evidence-session|exact-cash-sessions|facts-phase2|financial-reports|operational-quality|owner-workspace))\/)/;
// Every input to the managed-game one-door fixture must select the hosted
// PostgreSQL job, including a fixture-only correction.
const managedGameOneDoor =
  /^(scripts\/dev\/test-managed-game-one-door-postgres\.sh$|tests\/fixtures\/managed-game-one-door\/|tests\/unit\/managedGameOneDoorMigration\.test\.ts$|supabase\/migrations\/20261004195024_managed_game_browser_updates_use_command_gateway\.sql$)/;

// These original-owner qualifications execute inside the required accounting
// matrix. Changes to a driver, captured owner or manifest must run it too.
const stableAdminQualification =
  /^(scripts\/qualify-stable-admin-(?:floor|close-selector|cancel-stops-pg17|cancel-lane-pg17)\.mjs$|scripts\/qualification\/stable-admin-(?:floor|close-selector|cancel-stops|cancel-lane)\/|scripts\/ci\/schema-manifest\.d\/stable-admin-[a-z-]+\.json$)/;

// Spin qualification and every reviewed input use the existing accounting job.
const spinExpiry =
  /^(supabase\/components\/(?:spin-expiry-lock-order|spin-history-retention|spin-mixed-basis-(?:receipt-lane|current-receipt-lane|current-terminal))(?:\.rollback)?\.sql$|supabase\/components\/spin-mixed-basis-evidence\.sql$|scripts\/qualification\/(?:spin-mixed-basis-(?:shape\.sql|evidence\.preimage\.sql|pure\.(?:sql|hosted\.manifest\.json))$|spin-finalized-horse-admission\.(?:py|manifest\.json)$|spin-horse-admission-race\.py$|spin-horse-platform-paid-entry\.sql$|spin-paid-terminal\.(?:py|md|hosted\.manifest\.json)$|spin-positive-fee-entry(?:-oracle)?\.py$|spin-positive-fee-entry\.(?:md|hosted\.manifest\.json)$|spin-mixed-positive-fee-entry\.sql$|spin-mixed-current(?:-(?:races|assertions))?\.py$|spin-mixed-current\.(?:md|hosted\.manifest\.json)$|spin-receipt-lane(?:-compactor)?\.(?:sql|py|md|hosted\.manifest\.json)$|spin-expiry-|spin-history-retention(?:-behavior\.sql|(?:-completed)?\.(?:sql|md|manifest\.json))$|fixtures\/(?:finalized-horse-admission|archived-spin-core-provider|spin-history-retention|spin-receipt-lane|spin-mixed-current|spin-mixed-positive-fee|spin-paid-terminal)\/)|scripts\/ci\/(?:test-spin-expiry-postgres\.py$|test_spin_expiry_wrapper\.py$|probes\/spin-expiry\/))/;

// The first archived recovery uses the same required PostgreSQL job. Include
// input-only edits and removals, rather than relying on a simultaneous driver edit.
const firstArchivedSpin =
  /^(supabase\/components\/spin-archived-first-[a-z0-9-]+\.sql$|scripts\/qualification\/(?:spin-first-archived(?:-[a-z0-9-]+)?\.(?:py|manifest\.json)$|test_first_archived_(?:oracle|concurrency|locks|production_probe|completion|postabort|bank_observer)\.py$|fixtures\/archived-spin\/))/;

// Production Alert SQL inputs select the existing accounting checks.
const productionAlertsSql =
  /^(scripts\/ci\/(?:test-(?:hand-index-writer-order|hand-stat-writer-order|rake-attribution-atomic)\.py$|probes\/(?:hand-index-writer-order|hand-stat-writer-order|rake-attribution-atomic)\/)|tests\/tournament-rake-attribution-retries-inside-its-own-transaction\.law\.test\.ts$)/;

// These alert components and their exact inputs run in the same accounting job.
const productionAlertCore =
  /^(supabase\/components\/(?:production-alert-identity-and-rake-wording(?:\.rollback)?|direct-operational-source-legacy-envelope(?:\.rollback)?|direct-operational-source-intake(?:\.(?:rollback|authority|functions|postimage))?)\.sql$|scripts\/qualification\/(?:production-alert-core-(?:identity|connected)\.sql$|direct-operational-source-(?:intake|legacy-envelope)\.sql$|fixtures\/direct-operational-source-intake\/)|scripts\/ci\/(?:test-production-alert-core-postgres\.py$|test_production_alert_core_postgres\.py$|probes\/production-alert-core\/))/;
const alertEvidence =
  /^(supabase\/components\/(?:duplicate-structure-record-evidence(?:\.rollback)?|rake-repair-record-evidence(?:-rollback)?|spin-repair-evidence(?:\.rollback)?)\.sql$|scripts\/qualification\/(?:alert-evidence-hosted\.manifest\.json$|(?:duplicate-structure-record-evidence|rake-repair-record-evidence|spin-repair-evidence)(?:\.manifest\.json|\.md|\.sql|-race\.spec)$|fixtures\/(?:duplicate-structure-record-evidence|rake-repair-record-evidence|spin-repair-evidence)\/)|scripts\/ci\/(?:test-alert-evidence-postgres|test_alert_evidence_wrapper)\.py$)/;

const class4HandOutcome =
  /^(supabase\/components\/class4-hand-outcome-evidence(?:\.rollback)?\.sql$|scripts\/qualification\/(?:class4-hand-outcome-evidence\.(?:sql|drift\.sql|concurrency\.spec|md|manifest\.json)$|fixtures\/class4-hand-outcome-evidence\.(?:preimage|candidate|originals)\.sql$)|scripts\/ci\/(?:test-class4-hand-outcome-postgres\.py$|test_class4_hand_outcome_postgres\.py$|probes\/class4-hand-outcome\/))/;

const cashEvidence =
  /^(supabase\/components\/(?:cash-pot-check-evidence|cash-failed-run-intake)(?:\.rollback)?\.sql$|scripts\/operational-alerts\/cash-pot-failed-run-intake\.(?:sql|md)$|scripts\/qualification\/(?:cash-native-hosted\.manifest\.json$|cash-pot-check-connected\.sql$|cash-pot-check-evidence(?:\.sql|\.md|\.manifest\.json|-concurrency\.spec)$|cash-pot-failed-run-intake\.sql$|fixtures\/(?:cash-pot-check-evidence|cash-pot-failed-run-intake|cash-native-pgcron)\/)|scripts\/ci\/(?:build_pg17_cash_pgcron|test-cash-failure-pgcron|test_cash_native_pgcron)\.py$)/;

// The discovery privacy fixture must execute even when only its inputs change.
const discoveryPrivacy =
  /^(scripts\/ci\/(?:test-discovery-privacy-postgres\.py$|fixtures\/discovery-privacy\/)|tests\/discoveryPrivacyRegression\.test\.ts$)/;
const playerSearchPrivacy =
  /^(scripts\/ci\/(?:test-player-search-privacy-postgres\.py$|fixtures\/player-search-privacy\/)|tests\/playerSearchPrivacyRegression\.test\.ts$)/;
const agentWalletSignals =
  /^(scripts\/ci\/(?:test-agent-wallet-postgres\.py$|fixtures\/agent-wallet\/)|tests\/agentWalletSignalQualification\.test\.ts$)/;
const clubCreateCapacity =
  /^(scripts\/ci\/check-club-create-capacity\.mjs$|tests\/unit\/clubCreateCapacity\.test\.ts$|\.github\/workflows\/club-create-certification\.yml$)/;
const backedPayoutScan =
  /^(scripts\/ci\/(?:test-backed-payout-scan-postgres\.py$|fixtures\/backed-payout-scan\/)|tests\/backedPayoutScanRegression\.test\.ts$)/;
// The cashier launch's database qualifications (2026-10-09). Each harness
// replays one migration on PostgreSQL 17 inside accounting_postgres (shard 2)
// against its own fixtures, so an edit to a harness or a fixture alone must
// still run it. Add a later cashier harness by its name to both groups.
const cashierDbHarnesses =
  /^(scripts\/ci\/(?:test-(?:chip-request-approval|union-send|cashier-arena-names|finance-gate|cashier-statement|horse-reads|tournament-chat-default|union-owner-membership|only-staff-remove-member)-db-postgres\.py$|test-stranded-satellite-part2-postgres\.py$)|tests\/fixtures\/(?:(?:chip-request-approval-db|union-send-db|cashier-arena-names-db|finance-gate-db|horse-reads-db|tournament-chat-default-db|union-owner-membership-db|only-staff-remove-member-db)\/|stranded-satellite-money-registry\.json$))/;
const bbjContributionCover =
  /^(scripts\/ci\/(?:test-bbj-contribution-cover-postgres\.py$|fixtures\/bbj-contribution-cover\/)|scripts\/ops\/build-bbj-contribution-cover-concurrently\.sql$|tests\/bbjContributionCoverRegression\.test\.ts$)/;
const scopedAuditReads =
  /^(scripts\/ci\/(?:test-scoped-audit-reads\.py$|fixtures\/scoped-audit-reads\/)|tests\/scopedAuditReadRegression\.test\.ts$)/;
const settlementAttribution =
  /^(scripts\/ci\/(?:test-settlement-attribution-postgres\.py$|fixtures\/settlement-attribution\/)|tests\/settlementAttributionRegression\.test\.ts$)/;
const strandedPlayerRead =
  /^(scripts\/ci\/(?:test-stranded-player-read-postgres\.py$|fixtures\/stranded-player-read\/)|tests\/strandedPlayerReadRegression\.test\.ts$)/;
const contractIndexRecovery =
  /^(?:scripts\/ci\/(?:contract-index-recovery(?:\.test)?\.mjs|serial-journal-index\.mjs|final-table-cleanup-batches(?:\.test)?\.mjs|test-contract-index-recovery-postgres\.py|test-accepted-horse-window-index-postgres\.py|apply-recorded-migration\.mjs)|tests\/unit\/acceptedHorseWindowIndexCi\.test\.ts|\.github\/workflows\/apply-merged-migration\.yml)$/;
const settlementConservationIndex =
  /^(scripts\/(?:ci\/(?:test-settlement-conservation-index-postgres\.py$|fixtures\/settlement-conservation-index\/)|ops\/(?:build|recover)-settlement-conservation-index-concurrently\.sql$)|tests\/settlementConservationIndexRegression\.test\.ts$)/;

// Sparse satellite receipt reads qualify their actual online index and audit.
const satelliteAuditIndex =
  /^(scripts\/(?:ci\/(?:test-satellite-audit-index-postgres\.py$|fixtures\/satellite-audit-index\/)|ops\/(?:build|recover)-satellite-audit-index-concurrently\.sql$)|tests\/satelliteAuditIndexRegression\.test\.ts$)/;

// The same audit's pool-transfer fallback also owns a sparse entity index.
const satelliteLedgerAuditIndex =
  /^(scripts\/(?:ci\/(?:test-satellite-ledger-audit-index-postgres\.py$|fixtures\/satellite-ledger-audit-index\/)|ops\/build-satellite-ledger-audit-index-concurrently\.sql$)|tests\/satelliteLedgerAuditIndexRegression\.test\.ts$)/;

// Reserved identity retirement must always run its real-role native fixture.
const certificationRetirement =
  /^(scripts\/ci\/(?:test-certification-retirement-postgres\.py$|production-e2e-account\.mjs$|fixtures\/certification-retirement\/)|tests\/unit\/productionE2EAccount\.test\.ts$)/;

// Actual reserved cleanup/FK access must retain native concurrency qualification.
const certificationPlayerIndex =
  /^(scripts\/(?:ci\/(?:test-certification-player-index-postgres\.py$|fixtures\/certification-player-index\/)|ops\/build-certification-player-index-concurrently\.sql$)|tests\/certificationPlayerIndexRegression\.test\.ts$)/;

// Phase 1 customization has a two-step database cutover. Its native harness,
// loaded fixtures, durable marker and service-role sealer are one qualification
// unit with both migrations; changing any one of them must admit the existing
// PostgreSQL accounting lane even when no application source changed.
const phase1CustomizationPostgres =
  /^(scripts\/ci\/(?:test-phase1-customization-postgres\.py$|fixtures\/phase1-customization\/|phase1-customization-cutover-v1\.json$|seal-phase1-customization-cutover\.mjs$|schema-manifest\.d\/(?:phase-one-customization|final-table-cleanup)\.json$)|supabase\/migrations\/20261005(?:11(?:1453_phase_one_customization_ownership_face_decks_and_avatar_styl|1523_short_formats_never_reach_final_table)|230204_the_final_table_cleanup_advances_in_bounded_transactions|230230_the_final_table_cleanup_seals_its_completed_transition)\.sql$)/;

export function gitEnvironmentForCwd() {
  // Hooks export repository context that overrides cwd. These local-only Git
  // calls must also discard inherited index/object/config overrides so a
  // foreign fixture cannot read or modify the hook's repository.
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))
  );
}

// Only these non-executable instruction inputs can omit the isolated SQL replay.
// Every compiler/invariant and the entire client/source-contract suite still runs.
const instructionFiles = new Set([
  'docs/agent-policy/OWNER-POLICY.md',
  'docs/agent-policy/OPERATING-LAW.md',
  'docs/agent-policy/HARDENING.md',
  'docs/agent-policy/REFERENCE-INDEX.md',
  'docs/agent-policy/policy-manifest.json',
]);
export function instructionOnlyPaths(paths) {
  return Array.isArray(paths) && paths.length > 0 && paths.every((p) => instructionFiles.has(p));
}

// These are known instruction/delivery inputs, not application or fixture data.
// ui-test-selection.mjs admits them to the focused tooling proof; immutable
// downstream proof still owns omissions. It no longer chooses the shard count.
export function nonRuntimeCandidatePaths(paths) {
  return (
    Array.isArray(paths) &&
    paths.length > 0 &&
    paths.every(
      (path) =>
        typeof path === 'string' &&
        /^(?:\.husky\/pre-push|(?:README|AGENTS|CLAUDE|AGENT-PLAYBOOK|PUBLISHING)\.md|docs\/agent-policy\/(?:OWNER-POLICY|OPERATING-LAW|HARDENING|REFERENCE-INDEX)\.md|docs\/agent-policy\/policy-manifest\.json|docs\/changelog\/\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.md|scripts\/(?:agent-push\.sh|ci\/(?:agent-execution(?:-cli)?|execution-preview)\.mjs|ci\/vendor\/agentExecution\.(?:mjs|source\.json))|tests\/(?:unit\/(?:agentPushVerifiesTheRemoteRef|fixtureNativeCi)\.test\.ts|helpers\/agentExecutionCases\.mjs|operations\/ui-test-selection\.test\.mjs))$/.test(
          path
        )
    )
  );
}
// EVERY CLIENT UNIT RUN KEEPS THE FULL EIGHT-SHARD BUDGET (2026-12-05).
// This used to return [1] for the non-runtime candidates above, on the
// assumption that their focused proof selects a small set. It does not: the
// focused unit route runs contractTests(), which retains every test whose
// footprint consumedInputs() cannot close, and measured on 656ec5045 a
// changelog-only diff retained 3,588 of the suite's test files (all of them
// as "unknown" footprints, none by name or read). One shard then ran almost
// the whole suite alone and hit the job's 30-minute timeout: #12697, job
// 145749731644, cancelled twice. The selection still decides WHICH tests run;
// the shard count only divides them, so the full budget is never wrong and
// one shard is wrong whenever the proof cannot close the footprints.
// Pinned by tests/operations/ui-test-selection.test.mjs.
export const CLIENT_UNIT_SHARDS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8]);
export function clientUnitShards() {
  return [...CLIENT_UNIT_SHARDS];
}

const openingBlindFixture =
  /^(?:scripts\/ci\/test-(?:tournament-opening-blinds|mtt-lobby-entry-counts)\.py$|scripts\/qualification\/fixtures\/tournament-opening-blinds\/(?!.*\.md$)|tests\/mtt-and-sng-open-at-25-50\.law\.test\.ts$)/;
const qualificationProjections =
  /^scripts\/(?:ci\/qualification-input-projections\.py|qualification\/ci-(?:accounting|admission)-inputs\.json)$/;

// THE NATIVE QUALIFICATION IMAGE PROVES ITSELF WHEN ITS INPUTS CHANGE
// (2026-11-19). #11404 changed only
// scripts/verification-harness/leaderboard-native-function-batch.Dockerfile,
// and its CI never built the image: the Dockerfile is not a path the
// accounting job names, so shard 4/7 (the only job that ran
// leaderboard-native-function-batch-build.sh) was skipped and the fix merged
// unproven. Every input of that image - the Dockerfile, the transformation and
// its fixture test, the build script, and the one Ubuntu package entry point
// and mirror list the image installs through - schedules the dedicated
// native_qualification_image job in ci.yml, which runs exactly that build.
// A separate output, not a classifier suite: the five suite keys are pinned by
// the qualification admission projection.
export const NATIVE_QUALIFICATION_IMAGE_INPUTS =
  /^(?:scripts\/verification-harness\/leaderboard-native-function-batch(?:\.Dockerfile|\.mjs|\.test\.mjs|-build\.sh)|scripts\/ci\/ubuntu-apt(?:\.sh|-mirrors\.txt))$/;
export function nativeQualificationImageChanged(paths) {
  // Unknown evidence builds the image, like every other suite.
  if (!Array.isArray(paths)) return true;
  return paths.some((p) => NATIVE_QUALIFICATION_IMAGE_INPUTS.test(p));
}

// THE SERVER SUITE READS CLIENT FILES, AND THE LIST IS MEASURED (2026-12-07).
//
// The server shards are gated off for a pull request that never touches the
// server. Dozens of server tests read a file of the client tree and assert on
// its text. #12814 changed one line of src/services/TableService.ts, every
// check was green, and the engine test that read that line was never run: the
// next engine commit failed prequalification on it and no engine build could
// be certified until it was repaired by hand (#12828).
//
// scripts/ci/server-tests-client-inputs.json lists those client paths. It is
// not hand-typed: a setup file in the server suite fails any server test that
// reads a client path missing from it. A changed path on the list runs the
// server suite. A list that cannot be read is "could not tell", so every
// client change runs the server suite until it can be.
//
// The list is read here directly, with no import: the publisher's admission
// checks out this file alone (publish-club-arena-client.yml), and there the
// list is absent, which reads as "could not tell". The builder and checker of
// the list, scripts/ci/server-tests-client-inputs.mjs, imports these two.
export const SERVER_TESTS_CLIENT_INPUTS = 'scripts/ci/server-tests-client-inputs.json';

/**
 * `{ readable, files }`. An unreadable or malformed list is `readable: false`
 * and never an empty list: the caller treats "could not tell" as "every
 * client change may break the server suite".
 */
export function serverTestsClientInputs(root = REPO_ROOT) {
  try {
    const value = JSON.parse(readFileSync(resolve(root, SERVER_TESTS_CLIENT_INPUTS), 'utf8'));
    const files = value?.files;
    if (!files || typeof files !== 'object' || Array.isArray(files)) return { readable: false, files: {} };
    return { readable: true, files };
  } catch {
    return { readable: false, files: {} };
  }
}

/** True when `path` is a listed file, a listed directory, or under one. */
export function isServerTestClientInput(entries, path) {
  return entries.some((entry) =>
    entry.endsWith('/') ? path === entry.slice(0, -1) || path.startsWith(entry) : path === entry
  );
}

export function serverSuiteReadsChangedClientPath(paths, root = REPO_ROOT) {
  const { readable, files } = serverTestsClientInputs(root);
  if (!readable) return paths.some((p) => p.startsWith('src/'));
  const entries = Object.keys(files);
  return paths.some((p) => isServerTestClientInput(entries, p));
}

export function classifyChangedPaths(paths) {
  if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string' || !p || p.includes('\0'))) {
    return all();
  }
  const matches = (pattern) => paths.some((p) => pattern.test(p));
  const serverReadsClientPath = serverSuiteReadsChangedClientPath(paths);
  const broad = matches(wide);
  const broadClient = matches(wideClient);
  const privateRecordHosting =
    paths.includes('server/tsconfig.private-record-gateway.json') ||
    matches(
      /^(?:infra\/ca-origin\/(?!.*\.md$)[^/]+$|scripts\/ci\/(?:private-record-gateway-[^/]+\.(?:mjs|sql)|private-record-compatibility\.test\.mjs|test-unused-pg-net-removal\.py|(?:test-private-record-hosting|test-private-record-bootstrap-linux|test-private-record-credentials-postgres|test-private-record-gateway-access-postgres|build-private-record-gateway)\.sh)$|scripts\/ci\/fixtures\/private-record-(?:bootstrap-linux|credentials-postgres)\.mjs$|scripts\/ci\/fixtures\/private-record-gateway-access-[^/]+\.sql$|server\/scripts\/privateRecordGateway[^/]+\.mts$|scripts\/dev\/test-member-record-live-postgres\.sh$|tests\/fixtures\/stats-club-scope\/member-record-live\/|tests\/unit\/privateRecordHosting\.test\.ts$)/
    );
  const cashHalfNative = matches(
    /^scripts\/qualification\/(?:test-cash-half-top-horses\.py$|fixtures\/horse-cash-november\/)/
  );
  const onTimeMaintenance = matches(
    /^scripts\/ci\/(?:test-on-time-maintenance-thaw\.py$|test-multi-day-stage-foundation\.py$|fixtures\/on-time-start\/)/
  );
  // These maintained verification inputs execute in the existing CSS browser
  // job. A test-only correction must run its connected browser regressions.
  //
  // `helpers/` AND `css/` ARE WHOLE DIRECTORIES, NOT LISTS OF BASENAMES
  // (2026-09-20). Both used to be alternations of hand-typed names, and both
  // had already rotted past them - measured, not supposed:
  //
  //   tests/e2e/helpers/diamond-test-fixture.mjs        -> src: false
  //   tests/e2e/helpers/diamond-wheel-page-fixture.mjs  -> src: false
  //   tests/e2e/css/club-lobby-sticky-selector.spec.ts  -> src: false
  //
  // The first drives 12 of the 13 tests in css/diamond-games-playfield.spec.ts
  // and the second drives the recovery half of css/diamond-wheel-reveal.spec.ts,
  // so a change to either answered "no browser job needed" about the very job
  // that runs it (CLAUDE.md 10.86 rule 1: that is not an answer, it is a guess
  // wearing one). Both are reached by `await import(...)` INSIDE a test body,
  // so no static import scan would have caught the omission either.
  //
  // A basename list cannot hold this rule, because nothing fails when the next
  // fixture is left out of it. The directory can: every file in `helpers/` is a
  // fixture module a spec bundles, and all three specs in `css/` are named in
  // the css-beats-e2e Playwright invocation. `cashLobbyBrowser` feeds `src` and
  // nothing else, and `src` only ADMITS jobs (build, css-beats-e2e), so a wider
  // match here can never withhold a check - it can only pay for one.
  // The `$` anchor stays load-bearing: a `.md` companion of a fixture is
  // documentation and admits nothing (tests/unit/fixtureNativeCi.test.ts).
  const cashLobbyBrowser = matches(
    /^tests\/e2e\/(?:global-setup\.ts|live-animations\.spec\.ts|css\/[^/]+\.spec\.ts|helpers\/[^/]+\.mjs|mobile-lobby-chrome\.spec\.ts|production-live-table-realtime\.spec\.ts|support\/(?:cashLobbyOverlays|observationDeadline|initialTableOwnership)\.ts)$/
  );
  // Both PR builds invoke this stamper; its own changes must reach them.
  const buildProvenance = paths.includes('scripts/stamp-build-provenance.mjs');
  // Production Build runs the route-performance gate and the helpers it
  // imports; a change to the gate must be exercised by the build that runs it
  // before it can merge (2026-10-25: #7985 changed the gate and its build was
  // skipped, so the new gate would first run on someone else's PR).
  const buildGate = matches(
    /^scripts\/ci\/(?:route-performance|initial-load-bytes|paint-readiness|e2e-port)\.mjs$/
  );
  const nativeIsolationTool = matches(/^scripts\/ci\/build_pg17_isolationtester\.py$/);
  const horsePriority = matches(
    /^scripts\/qualification\/(?:horse-league-process-priority-native\.mjs$|fixtures\/horse-league-process-priority\/)/
  );
  // Rule-only changes must run the existing reporting contract suites.
  const spinRules = matches(/^infra\/monitoring\/spin-rules\.yml$/);
  const memoryMonitoring = matches(
    /^infra\/monitoring\/(?:alert-rules\.yml|grafana-dashboards\/poker-engine\.json)$/
  );
  const spinComparator = matches(
    /^(scripts\/ci\/(check-alert-rules-match|rule-metric-producers)\.mjs|infra\/monitoring\/prometheus\.yml)$/
  );
  // The existing accounting job owns the BBJ runner and its nested fixture inputs.
  const bbjFixture = matches(
    /^(scripts\/ci\/(?:test-bbj-(?:bank-replay|audit-reads|cumulative-reads)\.py$|migration-concurrent-preamble\.mjs$|probes\/bbj-bank-replay\/|fixtures\/bbj-audit-reads\/)|scripts\/ops\/build-bbj-(?:audit-indexes|cumulative-bank-indexes)-concurrently\.sql$|tests\/bbj-(?:audit-reads|cumulative-reads)\.test\.ts$)/
  );
  const chipStoreCoverage = matches(
    /^(scripts\/ci\/(?:test-chip-store-coverage\.py$|fixtures\/chip-store-coverage\/)|tests\/chip-store-coverage\.test\.ts$)/
  );
  // The never-dealt proof owner must qualify every runner/fixture-only edit.
  const neverDealtRebuy = matches(
    /^(scripts\/ci\/(?:test-never-dealt-rebuy\.py$|fixtures\/never-dealt-rebuy\/)|tests\/never-dealt-diamond-rebuy\.guard\.test\.ts$)/
  );
  // Diamond request/receipt changes and retained real SQL probes must reach
  // the existing required PostgreSQL accounting job.
  //
  // THE DIAMOND PROBE LANE IS A PREFIX, NOT A LIST (2026-09-20). The same rot
  // as the browser alternation above, one directory over and already past the
  // list: `scripts/dev/test-accounting-delivery.sh` (step "Diamond games" of
  // accounting_postgres) executes ELEVEN tests/sql/diamond-*.sql probes, and
  // ten were named here. Measured:
  //
  //   tests/sql/diamond-one-setting-super-guarantee.sql -> server: false
  //
  // while line 166 of that script runs it and asserts its exact success
  // witness. The probe could be edited, or broken, and the only job that
  // executes it would be skipped. `diamond-` after `tests/sql/` is the lane's
  // own naming rule, so a new probe is admitted by being named like one; the
  // `poker-diamond-*` probes and the `.ts`/`.py` drivers are untouched.
  const diamondGames = matches(
    /^(tests\/sql\/diamond-[a-z0-9-]+\.sql|tests\/fixtures\/(diamond-wheel-v2-(receipts|state)|diamond-spins\/wheel-(?:earned|v3|v4)-postgres-receipts)\.json|tests\/unit\/wheel(ServerReceipts|EarnedPostgresContract|UpgradeReceipts|UpgradePostgresContract|V4PostgresContract)\.test\.ts|src\/services\/(DiamondBonusService|DiamondGamesService|DiamondChoiceService|DiamondWheelService|DiamondReplayService|DiamondStatementService|WheelBonusEntryService|diamondBonusRecovery)\.ts|src\/hooks\/use(BonusBudget|EarnedBonus)\.ts|src\/components\/games\/BonusSetup\.tsx|src\/utils\/(crashReceipt|bonusGameBudget|wheelAward|wheelPendingSpin|wheelFairness|wheelV4Model)\.ts|src\/pages\/Diamond(Choice|Crash|Plinko|Wheel)Page\.tsx)$/
  );
  // Daily Bonus grants share the canonical Diamond award path and the
  // accounting PostgreSQL runner. Input-only edits must run that job too.
  const dailyBonus = matches(
    /^(tests\/sql\/daily-bonus-[a-z0-9-]+\.sql|src\/services\/DailyBonusService\.ts|src\/components\/daily-bonus\/useDailyBonus\.ts)$/
  );

  // The Diamond Arena SQL acceptance (2026-09-19): every runner, every fixture
  // file the runners read and the wrapper that runs them in the accounting job.
  // The diamond-tournament-* captures, deltas, manifests, seed and cases were
  // added on 2026-09-20 with the two tournament runners that load them: the
  // runner is what the job executes, so a change to what it loads has to reach
  // the same job or the acceptance certifies the old bytes. The `diamondGames`
  // prefix above happens to claim the `.sql` half of those today; they are
  // named here as well because THIS is the lane that executes them, so a future
  // narrowing of that prefix cannot quietly take them out of the job that runs
  // them. The manifests are claimed only here. Nothing is derived from the
  // other lane, so the two cannot disagree - a path matched by either is in.
  // The diamond-concurrency-* capture, manifest, tables and seed (2026-09-30)
  // are what run-diamond-concurrency.py loads, named here for the same reason.
  // diamond-cross-format-*.manifest.json (2026-10-04) is the md5 pin list
  // run-diamond-cross-format-conservation.py checks its loaded readers
  // against; its two .sql fixtures are poker-diamond-* and are already routed
  // by that prefix, deliberately, so they do not also select the eleven
  // tests/sql/diamond-*.sql game probes.
  const diamondSqlAcceptance = matches(
    /^(tests\/sql\/(?:run-[a-z0-9-]*diamond[a-z0-9-]*\.py|poker-diamond-[a-z0-9-]+\.sql|poker-arena-access\.sql|diamond-controlled-play-driver\.ts|diamond-session-fixture\.sql|diamond-transfer-cap-fixture\.sql|diamond-tournament-[a-z0-9-]+\.sql|diamond-tournament-[a-z0-9-]+\.manifest\.json|diamond-concurrency-[a-z0-9-]+\.sql|diamond-concurrency-[a-z0-9-]+\.manifest\.json|diamond-cross-format-[a-z0-9-]+\.manifest\.json|diamond-jackpot-integration-[a-z0-9-]+\.json|diamond-session-recap\.fixture\.sql)|tests\/fixtures\/diamond-must-move\/[a-z0-9-]+\.(?:json|sql)|scripts\/ci\/(?:run-diamond-sql-acceptance\.py|check-diamond-runners-listed\.mjs|test-diamond-own-history-postgres\.py))$/
  );
  // The Phase 4 PostgreSQL step cannot run when its parent job is skipped.
  const phase4Changed = matches(phase4);
  const playerHistoryQualification = matches(
    /^(scripts\/ci\/test-player-command-history\.py|scripts\/qualification\/player-command-history\.sql)$/
  );
  // Script/fixture-only edits must admit accounting and its routing tests.
  const commitmentAudit = matches(
    /^(scripts\/ci\/test-horse-(?:commitment-audit|own-public-history|daily-counts|future-purchase-budget|registration-timing|tournament-paying-wallet)\.py$|scripts\/ci\/probes\/horse-commitment-audit\/|tests\/sql\/fixtures\/(?:horse-daily-counts\/(?:schema|add|projector-before)\.sql|horse-overlay-risk-before\.sql|horse-future-purchase-(?:lock|before)\.sql)$|tests\/unit\/horseCi\.test\.ts$)/
  );
  // THE LAW REGISTRY IS READ FROM DISK, SO IT HAS TO SEE ITS OWN DIRECTORY
  // (2026-09-20). `tests/law-registry.law.test.ts` readdirSync's docs/laws.d/
  // and enforces the registry BOTH ways - an unregistered law fails, a registry
  // file naming a law that no longer exists fails, and a malformed first line
  // fails. It runs in exactly one place, `npx vitest run tests/` under
  // unit_shards, gated on `src || tests`. A pull request that touched only
  // docs/laws.d/ therefore classified as {tests: false} and skipped the single
  // reader of the directory it had just edited: retiring a law, or breaking the
  // registry, went green with nothing looking (CLAUDE.md 10.83). docs/ is
  // deliberately outside the application suites otherwise - this one directory
  // is test input, so it is named, exactly as docs/agent-policy/ already is.
  const lawRegistry = matches(/^docs\/laws\.d\//);
  // DOCS/EVIDENCE IS TEST INPUT TOO (2026-10-11). Server tests read committed
  // evidence from disk - HorsePhase13Authority.test.ts walks
  // docs/evidence/phase13/, and the phase8-14 authority and strength-assembly
  // tests read their own directories - and several tests/ laws read it as
  // well. #6687 changed only docs/ (a Phase 13 PLO8 qualification record), so
  // it classified as docs-only, skipped every reader of the file it had just
  // added, and main went red on the next pull request that ran the server
  // shards. The whole directory, not a list of phases: the next phase must be
  // admitted by where it is written, not by somebody remembering to name it.
  const committedEvidence = matches(/^docs\/evidence\//);
  // The ranking inverse and reminder pg dependencies are executable accounting
  // inputs outside scripts/dev. Their changes also need the routing laws.
  // These inputs are executed by test-midway-bounty-freezeout.py in the
  // existing required native shard, including source-only proposal edits.
  const midwayScheduleReview = matches(
    /^(scripts\/tournament-schedules\/|scripts\/ci\/(?:test-midway-(?:bounty-freezeout|weekly-schedule)\.py$|fixtures\/midway-weekly\/)|docs\/tournament-schedules\/midway-weekly-2026-11-07\.json$)/
  );
  const tournamentAccountingInput = matches(
    /^(scripts\/qualification\/(?:chip-deadlocks|replay-locks-and-player-stats-keys|cash-batch-profile-admission)(?:\.py|\.manifest\.json|-capture\.json|-(?:schema|stubs|live|live-doors)\.sql)|tests\/(?:the-chip-estate-takes-its-locks-in-one-order|the-replay-and-player-stats-writers-take-no-lock-out-of-order)\.law\.test\.ts|scripts\/ci\/test-a-finish-does-not-hold-the-union-wallet\.py|tests\/a-finish-does-not-hold-the-union-wallet\.law\.test\.ts|docs\/changelog\/2026-09-11-a-bust-is-ranked-by-when-it-happened\.rollback\.sql|scripts\/ci\/probes\/chip-journal-atomicity\/postgres-runtime\/package(-lock)?\.json)$/
  );
  // THE DIAMOND SCREENSHOT HARNESSES ARE NOT ACCOUNTING INPUTS (2026-09-26).
  // `scripts/dev/` admits the PostgreSQL accounting job because its
  // test-*.sh and probe-*.py/sql files are what that job executes. Two files
  // in the same directory are headless-Chromium screenshot and frame-time
  // tools for the Diamond fixture page; nothing in accounting_postgres, the
  // server shards or any other script invokes them (grep, 2026-09-26). PR
  // #5260 changed one of them beside a client-only scene change and paid
  // 29.5 minutes of accounting plus four server shards for it. Named exactly,
  // never a pattern: every other scripts/dev/ path still admits the job, and
  // a harness changed together with anything server-bound still runs it.
  const devPaths = paths.filter(
    (p) => !/^scripts\/dev\/diamond-(?:test-shots|scene-perf)\.mjs$/.test(p)
  );
  const devMatches = (pattern) => devPaths.some((p) => pattern.test(p));
  return {
    src:
      broadClient ||
      cashLobbyBrowser ||
      paths.some(cssBeatInput) ||
      buildProvenance ||
      buildGate ||
      matches(/^src\//),
    server:
      serverReadsClientPath ||
      paths.some(accountingJobInput) ||
      // Every SQL fixture under tests/fixtures/** feeds native PostgreSQL accounting proofs
      // (PR #12539 changed tests/fixtures/test-funded-vip-void/bootstrap.sql and skipped accounting_postgres).
      // Non-SQL documentation (e.g. tests/fixtures/*/README.md) stays outside the server lane.
      matches(/^tests\/fixtures\/.+\.sql$/) ||
      matches(qualificationProjections) ||
      matches(openingBlindFixture) ||
      matches(cancellationAdmission) ||
      matches(/^scripts\/ci\/fixtures\/hand-prune-one-page\.sql$/) ||
      // The promo Lightning settlement proof reads production's preimages from this fixture.
      matches(/^scripts\/ci\/fixtures\/lightning-promo-stack-before-preimages\.sql$/) ||
      matches(
        /^scripts\/ci\/(?:test-club-promo-journal-source\.py|fixtures\/club-promo-journal-[^/]+\.(?:json|sql))$/
      ) ||
      privateRecordHosting ||
      matches(nativeAlertSql) ||
      cashHalfNative ||
      // Default opening reuses funded welcome reserves and the real publisher.
      matches(
        /^(src\/services\/Club(?:QuickStart|OpeningSetup|WelcomePackage)Service\.ts|scripts\/ci\/test-quick-club-opening\.py|tests\/unit\/clubQuickStart\.test\.ts)$/
      ) ||
      matches(/^scripts\/ci\/test-club-entry-news-postgres\.py$/) ||
      onTimeMaintenance ||
      playerHistoryQualification ||
      broad ||
      committedEvidence ||
      bbjFixture ||
      chipStoreCoverage ||
      neverDealtRebuy ||
      diamondGames ||
      dailyBonus ||
      diamondSqlAcceptance ||
      phase4Changed ||
      matches(mttPreparation) ||
      matches(satelliteQualifiers) ||
      matches(breakfastWitness) ||
      matches(mttActivation) ||
      matches(f06HandAuthority) ||
      matches(originalPaidCustody) ||
      matches(retainedOriginalCorrection) ||
      commitmentAudit ||
      matches(accounting) ||
      matches(nativeRecovery) ||
      matches(dataConsolePostgres) ||
      matches(managedGameOneDoor) ||
      matches(stableAdminQualification) ||
      nativeIsolationTool ||
      spinRules ||
      horsePriority ||
      tournamentAccountingInput ||
      midwayScheduleReview ||
      devMatches(
        /^(server\/|supabase\/migrations\/|scripts\/dev\/|tests\/fixtures\/accounting-delivery\/|tests\/operations\/pko-probe-cleanup\.test\.py$)/
      ) ||
      matches(spinExpiry) ||
      matches(firstArchivedSpin) ||
      matches(productionAlertsSql) ||
      matches(productionAlertCore) ||
      matches(alertEvidence) ||
      matches(class4HandOutcome) ||
      matches(cashEvidence) ||
      matches(discoveryPrivacy) ||
      matches(playerSearchPrivacy) ||
      matches(agentWalletSignals) ||
      matches(bbjContributionCover) ||
      matches(scopedAuditReads) ||
      matches(backedPayoutScan) ||
      matches(cashierDbHarnesses) ||
      matches(settlementAttribution) ||
      matches(strandedPlayerRead) ||
      matches(contractIndexRecovery) ||
      matches(settlementConservationIndex) ||
      matches(phase1CustomizationPostgres) ||
      matches(certificationRetirement) ||
      matches(satelliteAuditIndex) ||
      matches(satelliteLedgerAuditIndex) ||
      matches(certificationPlayerIndex),
    tests:
      // The existing Horse study wrapper discovers these Python regressions.
      // Source-only edits must execute it, not merely a skipped unit gate.
      matches(/^scripts\/ops\/(?:(?:test_)?horse[-_][^/]+|(?:test_)?omaha_reference)\.py$/) ||
      matches(/^scripts\/ops\/horse-river-terminal-prices\.mjs$/) ||
      nonRuntimeCandidatePaths(paths) ||
      matches(qualificationProjections) ||
      matches(openingBlindFixture) ||
      matches(cancellationAdmission) ||
      matches(/^scripts\/ci\/fixtures\/hand-prune-one-page\.sql$/) ||
      privateRecordHosting ||
      matches(nativeAlerts) ||
      matches(nativeAlertSql) ||
      cashHalfNative ||
      matches(/^scripts\/ci\/test-club-entry-news-postgres\.py$/) ||
      onTimeMaintenance ||
      playerHistoryQualification ||
      bbjFixture ||
      chipStoreCoverage ||
      neverDealtRebuy ||
      matches(/^scripts\/ops\/build-cashier-totals-index-concurrently\.sql$/) ||
      instructionOnlyPaths(paths) ||
      paths.some((p) => p.startsWith('docs/agent-policy/')) ||
      lawRegistry ||
      committedEvidence ||
      broad ||
      matches(satelliteQualifiers) ||
      matches(breakfastWitness) ||
      buildProvenance ||
      diamondGames ||
      dailyBonus ||
      diamondSqlAcceptance ||
      commitmentAudit ||
      matches(dataConsolePostgres) ||
      tournamentAccountingInput ||
      midwayScheduleReview ||
      matches(nativeRecovery) ||
      matches(stableAdminQualification) ||
      matches(mttPreparation) ||
      matches(mttActivation) ||
      matches(f06HandAuthority) ||
      matches(originalPaidCustody) ||
      matches(retainedOriginalCorrection) ||
      matches(/^scripts\/ci\/detect-silent-revert\.mjs$/) ||
      nativeIsolationTool ||
      spinRules ||
      spinComparator ||
      memoryMonitoring ||
      horsePriority ||
      matches(/^(tests\/|supabase\/migrations\/|server\/|scripts\/dev\/|\.husky\/pre-push$)/) ||
      matches(spinExpiry) ||
      matches(firstArchivedSpin) ||
      matches(productionAlertsSql) ||
      matches(productionAlertCore) ||
      matches(alertEvidence) ||
      matches(class4HandOutcome) ||
      matches(cashEvidence) ||
      matches(discoveryPrivacy) ||
      matches(playerSearchPrivacy) ||
      matches(agentWalletSignals) ||
      matches(clubCreateCapacity) ||
      matches(bbjContributionCover) ||
      matches(scopedAuditReads) ||
      matches(backedPayoutScan) ||
      matches(cashierDbHarnesses) ||
      matches(settlementAttribution) ||
      matches(strandedPlayerRead) ||
      matches(contractIndexRecovery) ||
      matches(settlementConservationIndex) ||
      matches(phase1CustomizationPostgres) ||
      matches(certificationRetirement) ||
      matches(satelliteAuditIndex) ||
      matches(satelliteLedgerAuditIndex) ||
      matches(certificationPlayerIndex),
    phase4: phase4Changed,
    fixture: matches(fixture) || matches(nativeAlerts),
  };
}

export function classifyGitChanges({ cwd, base, head }) {
  const uncertain = () => ({
    complete: false,
    reason: 'immutable_git_diff_unavailable',
    flags: all(),
  });
  if (![base, head].every((sha) => typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha)))
    return uncertain();
  const git = (...args) =>
    execFileSync('git', args, {
      cwd,
      env: gitEnvironmentForCwd(),
      maxBuffer: 16 * 1024 * 1024,
      timeout: 30000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  try {
    if (git('rev-parse', 'HEAD').toString().trim() !== head) return uncertain();
    for (const sha of [base, head]) git('cat-file', '-e', `${sha}^{commit}`);
    // Multiple merge bases, missing shallow history or failed enumeration are
    // uncertainty, never evidence that the fixture did not change.
    const mergeBase = git('merge-base', '--all', base, head).toString().trim();
    if (!/^[0-9a-f]{40}$/.test(mergeBase)) return uncertain();
    // Disabling rename detection deliberately emits both deleted old and added
    // new paths. NUL framing preserves whitespace/newlines and has no API cap.
    const bytes = git('diff', '--name-only', '--no-renames', '-z', `${mergeBase}..${head}`, '--');
    const decoded = bytes.toString('utf8');
    if (!Buffer.from(decoded, 'utf8').equals(bytes) || (bytes.length && !decoded.endsWith('\0')))
      return uncertain();
    const paths = bytes.length ? decoded.slice(0, -1).split('\0') : [];
    if (
      paths.some((p) => !p || p.startsWith('/') || p.split('/').includes('..')) ||
      new Set(paths).size !== paths.length
    )
      return uncertain();
    return { complete: true, base, head, mergeBase, paths, flags: classifyChangedPaths(paths) };
  } catch {
    return uncertain();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = classifyGitChanges({
    cwd: process.cwd(),
    base: process.env.CI_BASE_SHA,
    head: process.env.CI_HEAD_SHA,
  });
  if (!result.complete)
    console.log('::notice::Immutable changed-file evidence unavailable; running every suite.');
  else console.log(`Classified ${result.paths.length} paths from exact base/head Git commits.`);
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    Object.entries({
      ...result.flags,
      instructions_only: result.complete && instructionOnlyPaths(result.paths),
      native_image: !result.complete || nativeQualificationImageChanged(result.paths),
      unit_shards: JSON.stringify(clientUnitShards(result)),
    })
      .map(([key, value]) => `${key}=${value}\n`)
      .join('')
  );
}
