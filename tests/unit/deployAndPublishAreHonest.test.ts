import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';

const read = (path: string) => readFileSync(resolve(__dirname, '../..', path), 'utf8');
const uncommented = (source: string) =>
  source
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
const job = (yaml: string, name: string) => {
  const start = yaml.search(new RegExp(`^ {2}${name}:$`, 'm'));
  expect(start, `missing job ${name}`).toBeGreaterThan(-1);
  const rest = yaml.slice(start + `  ${name}:`.length);
  const next = /^ {2}[A-Za-z0-9_-]+:\s*$/m.exec(rest);
  return yaml.slice(start, next ? start + `  ${name}:`.length + next.index : undefined);
};

const deploy = read('.github/workflows/auto-deploy-hetzner.yml');
const publish = read('.github/workflows/publish-club-arena.yml');
const client = read('.github/workflows/publish-club-arena-client.yml');
const transaction = read('.github/workflows/publish-club-arena-transaction.yml');
/**
 * The origin job's shell is the step text PLUS the activation transaction it
 * pipes to the host. That transaction was a heredoc inside the step until
 * 2026-09-22, when the step outgrew the size GitHub Actions accepts for one
 * `run` and the workflow stopped parsing. Reading both keeps every pin below
 * pointed at the same bytes, in the same order they execute.
 */
const originActivate = read('.github/scripts/publish-origin-activate.sh');
const ACTIVATION_PIPE = '< .github/scripts/publish-origin-activate.sh';
const originJob = () => {
  const text = job(transaction, 'publish-to-origin');
  const pipe = text.indexOf(ACTIVATION_PIPE);
  expect(pipe, 'the origin job must pipe the activation transaction').toBeGreaterThan(-1);
  const after = pipe + ACTIVATION_PIPE.length;
  // Spliced where it runs, so every ordering pin below still reads the real
  // sequence: stage, transfer, activate, then the separate rollback step.
  return `${text.slice(0, after)}\n${originActivate}${text.slice(after)}`;
};
const publishCode = uncommented(publish);
const buildProvenance = read('scripts/stamp-build-provenance.mjs');
const ci = read('.github/workflows/ci.yml');

describe('the required server check joins independent accounting and engine work', () => {
  const shards = uncommented(job(ci, 'server_shards'));
  const aggregate = uncommented(job(ci, 'server'));
  it('starts independent jobs together and retains both complete prerequisites', () => {
    expect(aggregate).toMatch(/^ {4}name: Server Engine \(typecheck \+ tests\)$/m);
    expect(aggregate).toMatch(
      /^ {4}needs: \[changes, server_shards, accounting_postgres, native_qualification_image, server_dockerfile_smoke\]$/m
    );
    expect(aggregate).toMatch(/^ {4}if: always\(\)$/m);
    expect(shards).toMatch(/^ {4}needs: changes$/m);
    expect(shards).not.toContain('needs.accounting_postgres');
    expect(shards).toMatch(/^ {8}shard: \[1, 2, 3, 4, 5, 6, 7, 8\]$/m);
    expect(shards).not.toMatch(/^\s+(?:include|exclude|continue-on-error):/m);
    expect(shards).toMatch(
      /^\s+npm test -- --exclude src\/engine\/RetainedHistoricalCheckpointQualification\.test\.ts --shard="\$SERVER_TEST_SHARD\/8" --exclude src\/maintenance\/legacyCensusNativeQualification\.test\.ts --exclude src\/handlers\/playerHudLoad\.test\.ts\s*$/m
    );
    expect(shards).toContain("needs.changes.result != 'success'");
    expect(aggregate).toContain('ACCOUNTING_RESULT: ${{ needs.accounting_postgres.result }}');
  });
  const script = aggregate
    .match(/^ {8}run: \|\n((?:^ {10}.+\n?)+)/m)?.[1]
    .split('\n')
    .map((line) => line.slice(10))
    .join('\n');
  // Execute the actual required-check script. Every missing, skipped, failed or
  // cancelled dependency refuses even if its independent peer passed.
  for (const matrix of ['success', 'failure', 'cancelled', 'skipped', 'unknown', '']) {
    for (const accounting of ['success', 'failure', 'cancelled', 'skipped', 'unknown', '']) {
      it(`joins engine=${matrix || 'missing'} and accounting=${accounting || 'missing'}`, () => {
        const run = spawnSync('bash', ['-euo', 'pipefail', '-c', script!], {
          encoding: 'utf8',
          timeout: 2000,
          env: {
            PATH: process.env.PATH,
            MATRIX_RESULT: matrix,
            ACCOUNTING_RESULT: accounting,
            CI_EVENT_NAME: 'pull_request',
            DIFF_RESULT: 'success',
            SERVER_CHANGED: 'true',
          },
        });
        expect(run.status, run.stderr).toBe(
          matrix === 'success' && accounting === 'success' ? 0 : 1
        );
      });
    }
  }
  for (const [event, diff, changed, expected] of [
    ['pull_request', 'success', 'false', 0],
    ['pull_request', 'success', 'true', 1],
    ['pull_request', 'failure', 'false', 1],
    ['pull_request', 'cancelled', 'false', 1],
    ['pull_request', 'success', '', 1],
    ['schedule', 'success', 'false', 1],
  ] as const) {
    it(`permits skipped work only for a verified unaffected diff: ${event}/${diff}/${changed}`, () => {
      const run = spawnSync('bash', ['-euo', 'pipefail', '-c', script!], {
        encoding: 'utf8',
        timeout: 2000,
        env: {
          PATH: process.env.PATH,
          MATRIX_RESULT: 'skipped',
          ACCOUNTING_RESULT: 'skipped',
          CI_EVENT_NAME: event,
          DIFF_RESULT: diff,
          SERVER_CHANGED: changed,
        },
      });
      expect(run.status, run.stderr).toBe(expected);
    });
  }
});

describe('engine deployment reports what actually happened', () => {
  it('reports a missing production prerequisite before claiming a sealed release', () => {
    const receipt = job(deploy, 'record-receipt');
    expect(receipt).toContain('needs: [preflight, engine-doors, deploy]');
    const expression = /^ {10}REASON: \$\{\{ (.+) \}\}$/m.exec(receipt)?.[1];
    expect(expression).toBeTruthy();
    const reason = new Function('needs', 'format', `return (${expression})`);
    const format = (template: string, ...values: string[]) =>
      values.reduce((text, value, i) => text.replace(`{${i}}`, value), template);
    const needs = (
      doors: string,
      result: string,
      outputs: Record<string, string> = {},
      doorOutputs: Record<string, string> = {}
    ) => ({
      'engine-doors': { result: doors, outputs: doorOutputs },
      deploy: { result, outputs },
    });
    for (const doors of ['failure', 'cancelled', 'skipped']) {
      const actual = reason(needs(doors, 'skipped'), format);
      expect(actual).toContain('production database prerequisite');
      expect(actual).not.toMatch(/sealed|production still runs|identity could/);
    }
    // Phase 6: the refused door names itself in the receipt.
    expect(
      reason(
        needs('failure', 'skipped', {}, { refusal: 'missing database function fn_ca_x()' }),
        format
      )
    ).toContain('missing database function fn_ca_x()');
    expect(reason(needs('failure', 'skipped'), format)).toContain(
      'the refusal did not name itself'
    );
    // Phase 6: a release step that failed names the stage it stopped at.
    expect(
      reason(
        needs('success', 'failure', {
          release_result: 'failed:observe',
          release_failure: 'observe (exit 70)',
        }),
        format
      )
    ).toContain('failed at stage observe (exit 70)');
    expect(reason(needs('success', 'cancelled'), format)).toContain(
      'cancelled before a sealed release'
    );
    expect(reason(needs('success', 'skipped'), format)).toContain('did not run');
    expect(
      reason(needs('success', 'failure', { release_result: 'not completed' }), format)
    ).toContain('did not prove a completed durable Hetzner release transaction');
    expect(
      reason(needs('success', 'success', { release_result: 'sealed', verified: 'true' }), format)
    ).toBe('Hetzner transaction sealed and independently verified');
    expect(
      reason(
        needs('success', 'success', { release_result: 'already-released', verified: 'true' }),
        format
      )
    ).toBe('production already proved this exact release');
    expect(
      reason(
        needs('success', 'failure', { release_result: 'already-released', verified: 'false' }),
        format
      )
    ).toContain('identity could not be independently proved');
    expect(reason(needs('success', 'failure'), format)).toContain('outcome unknown');
    expect(
      reason(needs('success', 'failure', { release_result: 'not completed' }), format)
    ).not.toContain('production still runs');
    expect(
      reason(
        needs('success', 'success', { release_result: 'superseded', superseded_by: 'newer-sha' }),
        format
      )
    ).toContain('newer-sha');
  });

  it('a sealed release without proof is unknown, not declared absent from production', () => {
    const receipt = job(deploy, 'record-receipt');
    const step = receipt.slice(receipt.indexOf('      - name: Say plainly when nothing shipped'));
    const script = step
      .match(/ {8}run: \|\n([\s\S]*)/)?.[1]
      .split('\n')
      .map((line) => line.slice(10))
      .join('\n');
    expect(script).toBeTruthy();
    const run = spawnSync('bash', ['-euo', 'pipefail', '-c', script!], {
      encoding: 'utf8',
      timeout: 2000,
      env: {
        PATH: process.env.PATH,
        GITHUB_STEP_SUMMARY: '/dev/null',
        SHIPPED: 'false',
        TARGET_SHA: 'a'.repeat(40),
        RELEASE_RESULT: 'sealed',
        VERIFIED: 'false',
        SUPERSEDED_BY: '',
      },
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain('NOT VERIFIED');
    expect(run.stdout).not.toMatch(/did not reach production|still runs the previously/);
  });

  it('calls a release shipped only after the durable transaction and independent proof agree', () => {
    expect(deploy).toContain('[ "$UNIT_RESULT" = success ] && [ "$RESULT_SHA" = "$SHA" ]');
    expect(deploy).toContain('case "$RESULT" in sealed|already-released)');
    expect(deploy).toMatch(
      /shipped: .*steps\.release\.outputs\.result == 'sealed'.*steps\.verify\.outputs\.verified == 'true'/
    );
    expect(deploy).toContain("steps.release.outputs.result || 'not completed'");
    expect(deploy).toContain("steps.verify.outputs.verified || 'false'");
    expect(deploy).toContain("STRICT_RECEIPT: '1'");
  });

  it('keeps npm verification on a separate runner from root SSH release authority', () => {
    const preflight = uncommented(job(deploy, 'preflight'));
    const doors = uncommented(job(deploy, 'engine-doors'));
    const release = uncommented(job(deploy, 'deploy'));
    const receipt = uncommented(job(deploy, 'record-receipt'));

    const shards = uncommented(
      job(read('.github/workflows/engine-release-prequalification.yml'), 'qualify')
    );
    expect(shards).toMatch(/^ {4}runs-on: ubuntu-24.04$/m);
    expect(shards).toMatch(/^ {8}working-directory: server$/m);
    expect(shards).toMatch(/^\s+npm ci --no-audit --no-fund\s*$/m);
    expect(shards).toMatch(/^\s+npm run build\s*$/m);
    expect(shards).toMatch(/shard: \[1, 2, 3, 4, 5, 6, 7, 8\]/);
    expect(shards).toContain('--shard="$RELEASE_TEST_SHARD/8"');
    expect(shards).not.toMatch(/secrets\.|continue-on-error|exclude:/);
    expect(preflight).toContain('scripts/ci/read-engine-prequalification.py');
    expect(preflight).not.toContain('npm test');
    const eventGate = "    if: github.event.action == 'deploy-club-arena-engine'";
    expect(preflight.split('\n').filter((line) => line === eventGate)).toHaveLength(1);
    expect(preflight.replace(eventGate, '')).not.toMatch(
      /^\s+(?:if|exclude|include|continue-on-error):/m
    );
    expect(preflight).not.toMatch(/\$\{\{[^}\n]*\bsecrets\b[^}\n]*\}\}/);
    expect(preflight).not.toContain('SSH_USER: root');

    expect(doors).toMatch(/^ {2}engine-doors:/);
    expect(doors).toMatch(/^ {4}needs: preflight$/m);
    expect(doors).toContain('DATABASE_URL: ${{ secrets.DATABASE_URL }}');
    expect(doors).toContain('node scripts/ci/check-engine-doors-exist.mjs');
    expect(doors).not.toMatch(/secrets\.HETZNER_|\bSSH_(?:USER|KEY|DIR)\b|\bHSSH\b/);

    expect(release).toMatch(/^ {2}deploy:/);
    expect(release).toMatch(/^ {4}needs: \[preflight, engine-doors\]$/m);
    expect(release).toMatch(/^ {4}runs-on: ubuntu-latest$/m);
    expect(release).toMatch(/^ {6}SHA: \$\{\{ needs\.preflight\.outputs\.target_sha \}\}$/m);
    expect(release).toMatch(/^ {6}SSH_USER: root$/m);
    expect(release).toContain('SSH_KEY: ${{ secrets.HETZNER_SSH_PRIVATE_KEY }}');
    expect(release).toContain('HOST_KEY: ${{ secrets.HETZNER_HOST_KEY }}');
    expect(release).not.toMatch(/^\s*(?:npm|npx|pnpm|yarn)\b/m);
    expect(release).not.toContain('actions/setup-node@');

    expect(receipt).toMatch(/^ {2}record-receipt:/);
    expect(receipt).toMatch(/^ {4}needs: \[preflight, engine-doors, deploy\]$/m);
    expect(receipt).toMatch(/^ {4}runs-on: ubuntu-latest$/m);
    expect(receipt).toContain('DATABASE_URL: ${{ secrets.DATABASE_URL }}');
    expect(receipt).toContain('node scripts/ci/record-engine-deploy-attempt.mjs');
    expect(receipt).not.toMatch(/secrets\.HETZNER_|\bSSH_(?:USER|KEY|DIR)\b|\bHSSH\b/);
  });

  it('never represents a selectable ref or force flag as deployment authority', () => {
    const code = uncommented(deploy);
    expect(code).not.toMatch(/workflow_dispatch:|github\.event\.inputs/);
    expect(code).not.toMatch(/force=true|inputs\.force/);
    expect(code).toContain('github.event.client_payload.ref_sha');
  });

  it('immediately hands a successful exact engine release to cross-artifact production E2E', () => {
    const certification = job(deploy, 'certify-production');
    expect(certification).toContain('needs: [preflight, deploy, record-receipt]');
    expect(certification).toMatch(/^\s+contents:\s*write\s*$/m);
    expect(certification).toMatch(/^\s+actions:\s*read\s*$/m);
    expect(certification).toContain('ENGINE_SHA: ${{ needs.preflight.outputs.target_sha }}');
    // The body is the exact intent recorded first (scripts/ci/dispatch-intent.mjs).
    expect(certification).toContain('write --operation engine-certification');
    expect(certification).toContain('--input "engine_sha=$ENGINE_SHA"');
    expect(certification).toContain(
      '.event_type == "run-post-deploy-e2e" and .client_payload.engine_sha == $sha'
    );
    expect(certification).toContain(
      'actions/workflows/post-deploy-e2e.yml/runs?event=repository_dispatch'
    );
    expect(certification).toContain('Post-Deploy E2E $ENGINE_SHA $INTENT_NONCE');
    expect(certification).not.toContain('if: always()');
  });

  it('pins the engine SSH transport to only the supplied host-key file', () => {
    expect(deploy).toContain('StrictHostKeyChecking=yes');
    expect(deploy).toContain('UserKnownHostsFile=%q');
    expect(deploy).toContain('GlobalKnownHostsFile=/dev/null');
    expect(deploy).toContain('IdentitiesOnly=yes');
    expect(deploy).not.toContain('StrictHostKeyChecking=accept-new');
  });
});

describe('the Club Arena bundle publishes directly to its Hetzner origin', () => {
  it('a recovery event can publish only the exact current protected-main SHA', () => {
    const resolver = publish.slice(
      publish.indexOf('- name: Resolve the tip of main'),
      publish.indexOf('- name: Has this exact tree already passed the client suite?')
    );
    expect(resolver).toContain('[ "$REQUESTED_SHA" = "$TIP" ]');
    expect(resolver).toContain('TARGET="$REQUESTED_SHA"');
    expect(resolver).not.toContain('/compare/${REQUESTED_SHA}...${TIP}');
    expect(resolver).not.toMatch(/identical\|ahead/);
  });

  it('contains no executable World Hub checkout, sync token, or Vercel deploy', () => {
    for (const source of [publishCode, uncommented(client), uncommented(transaction)]) {
      expect(source).not.toMatch(/repository:\s*Smarter-Poker\/Smarter-Poker-World-Hub/);
      expect(source).not.toMatch(/WORLD_HUB_(?:SYNC_)?TOKEN/);
      expect(source).not.toMatch(/\bvercel\s+(?:deploy|--prod)\b/i);
    }
    expect(uncommented(transaction)).toContain('ORIGIN_URL: https://ca-static.smarter.poker');
  });

  it('uses only the Club Arena origin credential names', () => {
    const origin = originJob();
    expect(origin).toContain('secrets.CA_ORIGIN_HOST');
    expect(origin).toContain('secrets.CA_ORIGIN_SSH_KEY');
    expect(origin).toContain('secrets.CA_ORIGIN_HOST_KEY');
    expect(origin).not.toMatch(/HETZNER_SSH_KEY|WORLD_HUB|VERCEL_TOKEN/);
  });

  it('uses the dedicated identity and pinned host key as the only SSH trust path', () => {
    const origin = originJob();
    const count = (needle: string) => origin.split(needle).length - 1;
    const transports = count('UserKnownHostsFile=$HOME/.ssh/ca_origin_known_hosts');

    expect(transports).toBe(5);
    expect(count('GlobalKnownHostsFile=/dev/null')).toBe(transports);
    expect(count('StrictHostKeyChecking=yes')).toBe(transports);
    expect(count('IdentitiesOnly=yes')).toBe(transports);
    expect(origin).toContain('chmod 600 ~/.ssh/ca_origin_known_hosts');
    expect(origin).not.toContain('StrictHostKeyChecking=accept-new');
  });

  it('runs every release job on a fresh hosted runner', () => {
    const runners = [publish, client, transaction]
      .flatMap((source) => [...source.matchAll(/^\s+runs-on:\s*(.+)$/gm)])
      .map((match) => match[1].trim());
    expect(runners.length).toBeGreaterThanOrEqual(4);
    expect(new Set(runners)).toEqual(new Set(['ubuntu-latest']));
    expect(runners.join('\n')).not.toContain('ca-linux');
    expect(publish).not.toContain('vars.CI_RUNNER');
    // Attestation verification explicitly denies self-hosted provenance.
    // Runner selection itself remains strictly hosted.
    expect(runners.join('\n')).not.toContain('self-hosted');
    expect(transaction).toContain('--deny-self-hosted-runners');
  });

  it('requires both the built artifact and the test verdict before publishing', () => {
    const origin = originJob();
    expect(job(client, 'production')).toContain(
      'needs: [admit, client-tests, build-and-store, publication-floor]'
    );
    expect(origin).toContain("inputs.build_result == 'success'");
    expect(origin).toContain("inputs.client_result == 'success'");
  });

  it('checks out the exact publish control before invoking repository proof scripts', () => {
    const origin = originJob();
    const checkout = origin.indexOf('- name: Checkout the exact protected-main publish control');
    const download = origin.indexOf('- name: Download the dist built by the previous job');
    const proof = origin.indexOf(
      'OURS_SHA=$(node scripts/ci/production-e2e-provenance.mjs build-info'
    );

    expect(checkout).toBeGreaterThan(-1);
    expect(download).toBeGreaterThan(checkout);
    expect(proof).toBeGreaterThan(download);
    expect(origin).toContain('ref: ${{ inputs.target_sha }}');
    expect(origin).toContain('persist-credentials: false');
  });

  it('has read-only repository authority while the origin SSH key performs the publish', () => {
    const origin = originJob();
    expect(origin).toMatch(/^\s+contents:\s*read\s*$/m);
    expect(origin).not.toMatch(/^\s+(?:contents|actions):\s*write\s*$/m);
  });

  it('uploads an immutable release and swaps current only after the transfer', () => {
    const origin = originJob();
    const upload = origin.indexOf('"$ORIGIN_USER@$ORIGIN_HOST:$ORIGIN_ROOT/incoming/$STAGE_NAME/"');
    const manifest = origin.indexOf(
      '(cd "$STAGE" && sha256sum --strict -c .release-manifest.sha256'
    );
    const lock = origin.indexOf('flock -w 45 9');
    const swap = origin.indexOf('mv -Tf "$NEXT" "$ROOT/current"');
    expect(upload).toBeGreaterThan(-1);
    expect(lock).toBeGreaterThan(upload);
    expect(manifest).toBeGreaterThan(lock);
    expect(swap).toBeGreaterThan(manifest);
    expect(origin).not.toContain('$ORIGIN_ROOT/releases/$SHA/"');
    expect(client).toContain('Seal the immutable release bytes');
    expect(origin).toContain('(cd "$FINAL" && sha256sum --strict -c');
  });

  it('reuses a sealed same-SHA release even when a rebuild has new run-time metadata', () => {
    const origin = originJob();
    const existingReleaseStart = origin.indexOf('if [ -e "$FINAL" ] || [ -L "$FINAL" ]');
    const existingReleaseEnd = origin.indexOf('else\n  mv -- "$STAGE" "$FINAL"');
    expect(existingReleaseStart).toBeGreaterThan(-1);
    expect(existingReleaseEnd).toBeGreaterThan(existingReleaseStart);
    const existingRelease = origin.slice(existingReleaseStart, existingReleaseEnd);

    expect(client).toContain('"built_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"');
    expect(buildProvenance).toContain('buildTime: new Date().toISOString()');
    expect(existingRelease).not.toContain(
      'cmp -s "$STAGE/.release-manifest.sha256" "$FINAL/.release-manifest.sha256"'
    );
    expect(existingRelease).toContain('find "$FINAL" -type l -print -quit');
    expect(existingRelease).toContain('sealed release contains a symlink');
    expect(existingRelease).toContain('find "$FINAL" ! -type d ! -type f -print -quit');
    expect(existingRelease).toContain('sealed release contains a special file');
    expect(existingRelease).toContain(
      '(cd "$FINAL" && sha256sum --strict -c .release-manifest.sha256 >/dev/null)'
    );
    expect(existingRelease).toContain('verify_complete_manifest "$FINAL"');
    expect(existingRelease).toContain('verify_release_identity "$FINAL" "$SHA" "$REPOSITORY"');
    expect(origin).toContain("provenance.get('schema')");
    expect(origin).toContain("provenance.get('commit') == expected_sha");
    expect(origin).toContain("provenance.get('builtBy') == 'github-actions'");
    expect(origin).toContain("provenance.get('dirty') is False");
    expect(origin).toContain("provenance.get('historyComplete') is True");
    expect(origin).toContain("provenance['behindMain'] == 0");
    expect(origin).toContain("provenance['aheadMain'] == 0");
    expect(origin).toContain("build_info.get('ca_sha') == expected_sha");
    expect(origin).toContain("build_info.get('built_by') == 'publish-club-arena.yml'");
    expect(origin).toContain("re.fullmatch(r'[0-9]+', build_info['run_id'])");
    expect(origin).toContain(
      'expected_run = f"https://github.com/{source_repository}/actions/runs/{build_info[\'run_id\']}"'
    );
    expect(origin).toContain("provenance.get('ciRun') == expected_run");
    expect(existingRelease).toContain('rm -rf -- "$STAGE"');
  });

  it('seals the exact pre-manifest current release for first-adoption rollback under the activation lock', () => {
    const origin = originJob();
    const lock = origin.indexOf('flock -w 45 9');
    const seal = origin.indexOf('seal_current_release_for_rollback \\');
    const pool = origin.indexOf('assert_additive_pool_has_no_collision "$FINAL/assets"');
    const swap = origin.indexOf('mv -Tf "$NEXT" "$ROOT/current"');
    expect(seal).toBeGreaterThan(lock);
    expect(pool).toBeGreaterThan(seal);
    expect(swap).toBeGreaterThan(pool);
    expect(origin).toContain(
      'verify_release_identity "$release_dir" "$expected_sha" "$repository"'
    );
    expect(origin).toContain('legacy manifest staging is not on the release filesystem');
    expect(origin).toContain('sync -f "$staged_manifest"');
    expect(origin).toContain('mv -Tf "$staged_manifest" "$manifest"');
    expect(origin).toContain('rm -f -- "$ROOT/incoming/.legacy-release-manifest.$STAGE_NAME"');
  });

  it('carries the hidden release seal through the artifact courier', () => {
    const upload = client.slice(
      client.indexOf('- name: Upload dist for the sync job'),
      client.indexOf('- name: Verify dist is complete')
    );
    expect(upload).toContain('uses: actions/upload-artifact@v6');
    expect(upload).toContain('include-hidden-files: true');
    expect(transaction).toContain('test -s dist/.release-manifest.sha256');
  });

  it('requires the artifact to prove its exact clean protected-main CI source', () => {
    const origin = originJob();
    const gateStart = origin.indexOf('EXPECTED_SHA="${{ inputs.target_sha }}"');
    const gateEnd = origin.indexOf(
      'OURS_SHA=$(node scripts/ci/production-e2e-provenance.mjs build-info'
    );
    expect(gateStart).toBeGreaterThan(-1);
    expect(gateEnd).toBeGreaterThan(gateStart);
    const gate = origin.slice(gateStart, gateEnd);
    expect(gate).toContain("fs.readFileSync('dist/ca-provenance.json', 'utf8')");
    expect(gate).toContain('provenance.schema === 1');
    expect(gate).toContain('provenance.commit === expectedSha');
    expect(gate).toContain("provenance.builtBy === 'github-actions'");
    expect(gate).toContain('provenance.dirty === false');
    expect(gate).toContain('provenance.historyComplete === true');
    expect(gate).toContain('provenance.behindMain === 0');
    expect(gate).toContain('provenance.aheadMain === 0');
    expect(gate).toContain('provenance.ciRun === expectedRun');
  });

  it('performs the final decision as a host-locked compare-and-swap', () => {
    const origin = originJob();
    const lock = origin.indexOf('flock -w 45 9');
    const readCurrent = origin.indexOf(
      'CURRENT_SHA=$(read_exact_build_info_sha "$ROOT/current/build-info.json")',
      lock
    );
    const compare = origin.indexOf('[ "$CURRENT_SHA" != "$EXPECTED_SHA" ]', readCurrent);
    const swap = origin.indexOf('mv -Tf "$NEXT" "$ROOT/current"', compare);
    expect(lock).toBeGreaterThan(-1);
    expect(readCurrent).toBeGreaterThan(lock);
    expect(compare).toBeGreaterThan(readCurrent);
    expect(swap).toBeGreaterThan(compare);
    expect(origin).toContain('refusing stale activation');
  });

  it('parses every publish-authority build-info as strict JSON, never matching text with sed', () => {
    const origin = originJob();
    expect(origin).toContain(
      'OURS_SHA=$(node scripts/ci/production-e2e-provenance.mjs build-info < dist/build-info.json)'
    );
    expect(origin).toContain('node scripts/ci/production-e2e-provenance.mjs build-info); then');
    expect(origin).toContain('read_exact_build_info_sha "$ROOT/current/build-info.json"');
    expect(origin).toContain('read_exact_build_info_sha "$STAGE/build-info.json"');
    expect(origin).not.toMatch(/sed -n[\s\S]*ca_sha/);
  });

  it('flushes release bytes before activation and the symlink rename before success', () => {
    const origin = originJob();
    const swap = origin.indexOf('mv -Tf "$NEXT" "$ROOT/current"');
    const flushes = [...origin.matchAll(/sync -f "\$ROOT"/g)].map((match) => match.index!);
    expect(flushes.some((index) => index < swap)).toBe(true);
    expect(flushes.some((index) => index > swap)).toBe(true);
    expect(origin).toContain('rsync -az --delete --fsync');
  });

  it('serializes the additive pool with activation and gives mutable fonts one pointer', () => {
    const origin = originJob();
    const lock = origin.indexOf('flock -w 45 9');
    const collisionGuard = origin.indexOf(
      'assert_additive_pool_has_no_collision "$FINAL/assets"',
      lock
    );
    const pool = origin.indexOf('rsync -a --ignore-existing --fsync "$FINAL/assets/"', lock);
    const poolProof = origin.indexOf('prove_additive_pool_contains_release "$FINAL/assets"', pool);
    const fontPointer = origin.indexOf('ln -s "$ROOT/current/fonts/fonts.css" "$FONT_NEXT"', pool);
    const swap = origin.indexOf('mv -Tf "$NEXT" "$ROOT/current"', fontPointer);
    expect(collisionGuard).toBeGreaterThan(lock);
    expect(pool).toBeGreaterThan(collisionGuard);
    expect(poolProof).toBeGreaterThan(pool);
    expect(fontPointer).toBeGreaterThan(pool);
    expect(swap).toBeGreaterThan(fontPointer);
    expect(origin).not.toContain('dist/fonts/ "$ORIGIN_USER@$ORIGIN_HOST:$ORIGIN_ROOT/pool');
    expect(origin).not.toContain('find "$ROOT/pool" -type f -mtime +30 -delete');
  });

  it('rejects both changed bytes and files omitted from an existing manifest', () => {
    const origin = originJob();
    expect(origin).toContain('verify_complete_manifest "$STAGE"');
    expect(origin).toContain('verify_complete_manifest "$FINAL"');
    expect(origin).toContain("find . -type f ! -path './.release-manifest.sha256' -print0");
    expect(origin).toContain('cmp -s "$check_path" "$release_dir/.release-manifest.sha256"');
  });

  it('bounds every job and every origin transport operation', () => {
    const jobTimeouts = [publish, client, transaction]
      .flatMap((source) => [...source.matchAll(/^ {4}timeout-minutes: (\d+)$/gm)])
      .map((match) => Number(match[1]));
    expect(jobTimeouts).toHaveLength(13);
    expect(jobTimeouts.every((minutes) => minutes > 0 && minutes <= 60)).toBe(true);
    const origin = originJob();
    expect(origin).toContain('timeout 35s ssh');
    expect(origin).toContain('timeout 240s rsync');
    expect(origin).toContain('-o ServerAliveCountMax=2');
  });

  it('cleans the exact staging path and credentials on every terminal path', () => {
    const origin = originJob();
    expect(origin).toContain("if: always() && steps.verdict.outputs.verdict == 'publish'");
    expect(origin).toContain('rm -rf -- "$ROOT/incoming/$STAGE_NAME"');
    expect(origin).toContain('- name: Remove origin credentials and control sockets');
    expect(origin).toMatch(
      /Remove origin credentials and control sockets[\s\S]*?if: always\(\)[\s\S]*?rm -f -- "\$HOME\/\.ssh\/ca_origin"/
    );
  });

  it('proves the exact ca_sha from the live origin before declaring success', () => {
    const origin = originJob();
    const proof = origin.slice(
      origin.indexOf('- name: Verify the origin serves this bundle'),
      origin.indexOf('- name: Restore the previously verified release after any publish failure')
    );
    expect(proof).toContain('$ORIGIN_URL/build-info.json?cb=$RANDOM');
    expect(proof).toContain('$PUBLIC_URL/build-info.json?cb=$RANDOM');
    expect(proof.match(/production-e2e-provenance\.mjs unchanged "\$SHA"/g)).toHaveLength(2);
    expect(proof).toContain('[ "$LIVE_ORIGIN" = "$SHA" ]');
    expect(proof).toContain('[ "$LIVE_PUBLIC" = "$SHA" ]');
    expect(proof).toContain('echo "sha=$SHA" >> "$GITHUB_OUTPUT"');
    expect(proof).toMatch(/origin serves '\$LIVE_ORIGIN'.*wanted \$SHA[\s\S]{0,80}exit 1/);
    expect(proof).not.toMatch(/sed -n[\s\S]*ca_sha/);
    const app = job(transaction, 'publish-to-app');
    expect(app).toContain("needs.publish-to-origin.outputs.verified_sha != ''");
    expect(app).toContain('needs.publish-to-origin.outputs.verified_sha == inputs.target_sha');
  });

  it('restores the exact prior immutable release when post-activation proof fails', () => {
    const origin = originJob();
    const verify = origin.indexOf('- name: Verify the origin serves this bundle');
    const rollback = origin.indexOf(
      '- name: Restore the previously verified release after any publish failure'
    );
    const credentialCleanup = origin.indexOf(
      '- name: Remove origin credentials and control sockets'
    );
    expect(rollback).toBeGreaterThan(verify);
    expect(credentialCleanup).toBeGreaterThan(rollback);
    const body = origin.slice(rollback, credentialCleanup);
    expect(body).toContain("if: failure() && steps.verdict.outputs.verdict == 'publish'");
    expect(body).toContain('flock -w 45 9');
    expect(body).toContain('if [ "$CURRENT_LINK" != "$CANDIDATE" ]');
    expect(body).toContain('refusing to overwrite it');
    expect(body).toContain('(cd "$PREVIOUS" && sha256sum --strict -c');
    expect(body).toContain('cmp -s "$CHECK" "$PREVIOUS/.release-manifest.sha256"');
    expect(body).toContain(
      'python3 - "$PREVIOUS/build-info.json" "$EXPECTED_SHA" <<\'PYTHON_ROLLBACK_BUILD_INFO\''
    );
    expect(body).toContain('mv -Tf "$NEXT" "$ROOT/current"');
    expect(body.match(/production-e2e-provenance\.mjs unchanged "\$EXPECTED_SHA"/g)).toHaveLength(
      2
    );
    expect(body).toContain('[ "$LIVE_ORIGIN" = "$EXPECTED_SHA" ]');
    expect(body).toContain('[ "$LIVE_PUBLIC" = "$EXPECTED_SHA" ]');
    expect(body).not.toMatch(/sed -n[\s\S]*ca_sha/);
  });
});
