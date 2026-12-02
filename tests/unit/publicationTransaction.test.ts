import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { describe, it, expect } from 'vitest';
import { conservativeClientInput } from '../../scripts/ci/client-runtime-inputs.mjs';
import { publisherJobKey } from '../../scripts/ci/publisher-job-identity.mjs';

const caller = parse(readFileSync('.github/workflows/publish-club-arena.yml', 'utf8'));
const client = parse(readFileSync('.github/workflows/publish-club-arena-client.yml', 'utf8'));
const transaction = parse(
  readFileSync('.github/workflows/publish-club-arena-transaction.yml', 'utf8')
);
const golden = JSON.parse(
  readFileSync('tests/operations/publication-transaction-source.json', 'utf8')
);
const moved = [
  'retain-runtime',
  'publish-to-app',
  'publish-to-origin',
  'publish-record-gateway',
  'bootstrap-record-gateway',
  'install-record-gateway-credentials',
  'inspect-record-gateway-host',
];
const replacements: Record<string, string> = {
  'inputs.selection_base': 'needs.publish-needed.outputs.selection_base',
  'inputs.target_sha': 'needs.publish-needed.outputs.target_sha',
  'inputs.component': 'needs.publish-needed.outputs.component',
  'inputs.publish': 'needs.publish-needed.outputs.publish',
  'inputs.tests_proven': 'needs.publish-needed.outputs.tests_proven',
  'inputs.client_result': 'needs.client-tests.result',
  'inputs.build_result': 'needs.build-and-store.result',
  'inputs.gateway_build_result': 'needs.build-record-gateway.result',
};
// Snapshot from protected7447: only flow-control contexts are rebound.
const normalizeSteps = (body: unknown) => {
  let source = JSON.stringify(body);
  for (const [from, to] of Object.entries(replacements)) source = source.replaceAll(from, to);
  return source;
};
const gate = (overrides: Record<string, string> = {}) => {
  const values = {
    component: 'client',
    publish: 'true',
    tests_proven: 'false',
    client: 'success',
    build: 'success',
    gateway: 'skipped',
    admission: 'success',
    floor: 'success',
    published: 'false',
    ...overrides,
  };
  const expr = (
    values.component === 'client' ? client.jobs.production.if : caller.jobs.production.if
  )
    .replaceAll('needs.admit.outputs.published', JSON.stringify(values.published))
    .replaceAll('needs.admit.result', JSON.stringify(values.admission))
    .replaceAll('inputs.component', JSON.stringify(values.component))
    .replaceAll('inputs.publish', JSON.stringify(values.publish))
    .replaceAll('inputs.tests_proven', JSON.stringify(values.tests_proven))
    .replaceAll('needs.publish-needed.outputs.component', JSON.stringify(values.component))
    .replaceAll('needs.publish-needed.outputs.publish', JSON.stringify(values.publish))
    .replaceAll('needs.publish-needed.outputs.tests_proven', JSON.stringify(values.tests_proven))
    .replaceAll('needs.publish-needed.result', JSON.stringify(values.admission))
    .replaceAll('needs.publication-floor.result', JSON.stringify(values.floor))
    .replaceAll('needs.client-tests.result', JSON.stringify(values.client))
    .replaceAll('needs.build-and-store.result', JSON.stringify(values.build))
    .replaceAll('needs.build-record-gateway.result', JSON.stringify(values.gateway))
    // A person's push or dispatch; the job-token refusal is pinned in its own law.
    .replaceAll('github.triggering_actor', JSON.stringify('Smarter-Poker'))
    .replaceAll('github.actor', JSON.stringify('Smarter-Poker'))
    .replaceAll('github.run_attempt', JSON.stringify('1'))
    .replaceAll('github.event_name', JSON.stringify('push'));
  return Function('always', `return (${expr})`)(() => true);
};

describe('one publication transaction follows parallel preparation', () => {
  it('has one event entry point and one continuous unchanged production lock', () => {
    expect(Object.keys(transaction.on)).toEqual(['workflow_call']);
    expect(transaction.concurrency).toBeUndefined();
    expect(caller.concurrency).toBeUndefined();
    expect(caller.jobs.production.concurrency).toEqual({
      group: 'publish-club-arena-production',
      'cancel-in-progress': false,
    });
    expect(caller.jobs.production.uses).toBe(
      './.github/workflows/publish-club-arena-transaction.yml'
    );
    expect(Object.keys(transaction.jobs).sort()).toEqual(moved.sort());
    for (const job of Object.values(transaction.jobs) as any[])
      expect(job.concurrency).toBeUndefined();
  });
  it('keeps qualification outside the lock and binds all exact preparation results', () => {
    expect(client.jobs.production.needs).toEqual([
      'admit',
      'client-tests',
      'build-and-store',
      'publication-floor',
    ]);
    expect(client.jobs.production.with).toEqual({
      target_sha: '${{ inputs.target_sha }}',
      component: '${{ inputs.component }}',
      publish: '${{ inputs.publish }}',
      tests_proven: '${{ inputs.tests_proven }}',
      client_result: '${{ needs.client-tests.result }}',
      build_result: '${{ needs.build-and-store.result }}',
      gateway_build_result: 'skipped',
    });
    expect(client.jobs.production.concurrency).toEqual(caller.jobs.production.concurrency);
    expect(caller.jobs.production.needs).toEqual(['publish-needed', 'build-record-gateway']);
    expect(caller.jobs['client-publication'].concurrency).toEqual({
      group:
        'publish-club-arena-client-${{ github.repository_id }}-${{ needs.publish-needed.outputs.target_sha }}',
      'cancel-in-progress': false,
    });
    for (const key of [
      'publish-needed',
      'client-tests',
      'build-and-store',
      'build-record-gateway',
    ]) {
      const job = caller.jobs[key] ?? client.jobs[key];
      expect(job).toBeDefined();
      expect(job.concurrency).toBeUndefined();
    }
    expect(transaction.jobs['publish-to-app'].needs).toBe('publish-to-origin');
  });
  for (const key of Object.keys(golden))
    it(`preserves every existing step, secret scope and command for ${key}`, () => {
      const job = caller.jobs[key] ?? client.jobs[key] ?? transaction.jobs[key];
      expect(job).toBeDefined();
      const body = { ...job };
      if (key === 'client-tests' || key === 'build-and-store') {
        const prior = key === 'client-tests' ? 20 : 30;
        expect(body['timeout-minutes']).toBe(prior * 2);
        body['timeout-minutes'] = prior;
      }
      delete body.if;
      delete body.needs;
      // Moved 2026-11-11 (secrets leave repository scope ahead of the merge
      // queue): every secret-reading publication job reads them from the
      // main-only ci-main environment. Normalize back to the reviewed snapshot.
      if (JSON.stringify(job).includes('secrets.')) {
        expect(body.environment).toBe('ci-main');
        delete body.environment;
      } else expect(body.environment).toBeUndefined();
      // These independent gateway jobs retain their original snapshots too.
      if (
        [
          'build-record-gateway',
          'publish-record-gateway',
          'bootstrap-record-gateway',
          'install-record-gateway-credentials',
          'inspect-record-gateway-host',
        ].includes(key)
      ) {
        expect(body['runs-on']).toBe('ubuntu-latest');
        const label = key === 'build-record-gateway' ? 'ca-linux-8core' : 'ca-linux-4core';
        body['runs-on'] =
          "${{ github.repository_owner == 'Smarter-Software-PIQ' && github.repository_id == '1132369872' && '" +
          label +
          "' || 'ubuntu-latest' }}";
      }
      // Assert only the standard hosted client routes and hardware-bounded client worker cap, then
      // retain the complete original command/permission/secret snapshot.
      if (
        [
          'publish-needed',
          'client-tests',
          'build-and-store',
          'retain-runtime',
          'publish-to-app',
          'publish-to-origin',
        ].includes(key)
      ) {
        expect(body['runs-on']).toBe('ubuntu-latest');
        const label = key === 'publish-needed' ? 'ca-linux-4core' : 'ca-linux-8core';
        body['runs-on'] =
          "${{ github.repository_owner == 'Smarter-Software-PIQ' && github.repository_id == '1132369872' && '" +
          label +
          "' || 'ubuntu-latest' }}";
        if (key === 'client-tests') {
          expect(body.strategy).toEqual({
            'fail-fast': true,
            matrix: { shard: Array.from({ length: 16 }, (_, index) => index + 1) },
          });
          body.strategy = { 'fail-fast': true, matrix: { shard: [1, 2, 3, 4] } };
          const suite = body.steps.filter((step: any) =>
            step.name?.startsWith('Client tests must pass')
          );
          expect(suite).toHaveLength(1);
          expect(suite[0].name).toBe(
            'Client tests must pass before the bundle ships (shard ${{ matrix.shard }}/16)'
          );
          expect(suite[0].run).toBe(
            'node scripts/ci/ui-test-selection.mjs unit --shard=${{ matrix.shard }}/16'
          );
          body.steps = body.steps.map((step: any) =>
            step === suite[0]
              ? {
                  ...step,
                  name: 'Client tests must pass before the bundle ships (shard ${{ matrix.shard }}/4)',
                  run: 'node scripts/ci/ui-test-selection.mjs unit --shard=${{ matrix.shard }}/4',
                }
              : step
          );
          expect(body.env.VITEST_MAX_THREADS).toBe(8);
          body.env = {
            ...body.env,
            VITEST_MAX_THREADS:
              "${{ github.repository_owner == 'Smarter-Software-PIQ' && github.repository_id == '1132369872' && '4' || '2' }}",
          };
        }
      }

      // The qualified gateway URL is the only intentionally changed build input.
      // Assert its exact value, then compare every other byte with the retained baseline.
      if (key === 'build-and-store' || key === 'publish-to-app') {
        const builds = body.steps.filter((step: any) =>
          Object.hasOwn(step.env ?? {}, 'VITE_PRIVATE_RECORD_FALLBACK_URL')
        );
        expect(builds).toHaveLength(1);
        expect(builds[0].env.VITE_PRIVATE_RECORD_FALLBACK_URL).toBe(
          'https://ca-static.smarter.poker/private-record'
        );
        body.steps = body.steps.map((step: any) =>
          step === builds[0]
            ? { ...step, env: { ...step.env, VITE_PRIVATE_RECORD_FALLBACK_URL: '' } }
            : step
        );
      }

      if (key === 'retain-runtime') {
        // Added 2026-11-24 (publisher run 45334000482, incident 838c2142): when another
        // publisher moves the origin while this run waits for the production lock,
        // finalize re-admits against what the origin now serves. Re-admission reads
        // the publisher run and its sealed artifact exactly as admission does, so the
        // job may read actions and the verification step carries the job token.
        // Independently exercised by tests/operations/client-runtime-retention.test.mjs.
        expect(body.permissions).toEqual({ contents: 'read', actions: 'read' });
        body.permissions = { contents: 'read' };
        const verified = body.steps.filter((step: any) => step.id === 'retained_verified');
        expect(verified).toHaveLength(1);
        expect(verified[0].env).toEqual({ GH_TOKEN: '${{ github.token }}' });
        body.steps = body.steps.map((step: any) => {
          if (step !== verified[0]) return step;
          const { env: _env, ...rest } = step;
          return rest;
        });
      }

      if (key === 'publish-to-origin') {
        // Independently exercised by mttPayoutPublication.test.ts; the original
        // transaction snapshot must remain identical after this narrow addition.
        const additions = [
          'Use the production Node major for payout admission',
          'Install locked payout publication driver',
          'Verify installed MTT payout policy before origin publication',
        ];
        expect(body.steps.filter((step: any) => additions.includes(step.name))).toHaveLength(3);
        body.steps = body.steps.filter((step: any) => !additions.includes(step.name));
      }

      // 2026-12-02: Node 24-native official Actions upgrade (checkout@v5, setup-node@v6,
      // upload-artifact@v6, download-artifact@v7, cache@v5) preserves every step, secret
      // scope and command. Assert no deprecated @v4 remains and normalize back to the
      // baseline action tags before comparing against the immutable golden SHA256.
      const upgradedActions: Array<[string, string]> = [
        ['actions/checkout@v5', 'actions/checkout@v4'],
        ['actions/setup-node@v6', 'actions/setup-node@v4'],
        ['actions/upload-artifact@v6', 'actions/upload-artifact@v4'],
        ['actions/download-artifact@v7', 'actions/download-artifact@v4'],
        ['actions/cache@v5', 'actions/cache@v4'],
      ];
      body.steps = body.steps.map((step: any) => {
        if (typeof step?.uses !== 'string') return step;
        expect(step.uses).not.toMatch(
          /^actions\/(?:checkout|setup-node|upload-artifact|download-artifact|cache)@v4$/
        );
        const match = upgradedActions.find(([upgraded]) => step.uses === upgraded);
        return match ? { ...step, uses: match[1] } : step;
      });

      expect(createHash('sha256').update(normalizeSteps(body)).digest('hex')).toBe(
        golden[key].bodySHA256
      );
    });
  for (const key of moved)
    it(`refuses foreign or branch-authored callers for ${key}`, () => {
      const condition = transaction.jobs[key].if;
      let original = String(golden[key].condition);
      for (const [to, from] of Object.entries(replacements))
        original = original.replaceAll(from, to);
      original = original.replaceAll("needs.publish-needed.result == 'success' &&", '');
      expect(condition.replace(/\s/g, '')).toContain(original.replace(/\s/g, ''));
      expect(condition).toContain("github.repository_id == '1132369872'");
      expect(condition).toContain("github.ref == 'refs/heads/main'");
      expect(condition).toContain(
        "github.workflow_ref == format('{0}/.github/workflows/publish-club-arena.yml@refs/heads/main', github.repository)"
      );
      expect(condition).toContain(
        "github.event_name == 'push' || github.event_name == 'repository_dispatch'"
      );
    });
  it('requires successful preparation, accepting only the existing proven-test skip', () => {
    expect(gate()).toBe(true);
    expect(gate({ published: 'true' })).toBe(false);
    expect(gate({ client: 'skipped', tests_proven: 'true' })).toBe(true);
    for (const status of ['failure', 'cancelled', 'skipped', 'unknown', '']) {
      expect(gate({ client: status })).toBe(false);
      expect(gate({ build: status })).toBe(false);
      expect(gate({ admission: status })).toBe(false);
      expect(gate({ floor: status })).toBe(false);
    }
    expect(
      gate({
        component: 'private-record-gateway',
        gateway: 'success',
        client: 'skipped',
        build: 'skipped',
      })
    ).toBe(true);
    expect(gate({ component: 'private-record-gateway', gateway: 'failure' })).toBe(false);
    expect(gate({ component: 'unknown' })).toBe(false);
  });
  it('treats transaction source as a conservative client release input', () => {
    for (const path of [
      '.github/workflows/publish-club-arena-transaction.yml',
      '.github/workflows/publish-club-arena-client.yml',
    ])
      expect(conservativeClientInput(path)).toBe(true);
  });
  it('normalizes only exact legacy or protected transaction job names', () => {
    for (const key of ['publish-to-origin', 'retain-runtime']) {
      expect(publisherJobKey(key)).toBe(key);
      expect(publisherJobKey(`production / ${key}`)).toBe(key);
      expect(publisherJobKey(`client-publication / production / ${key}`)).toBe(key);
      for (const bad of [`other / ${key}`, `production / other / ${key}`, `${key} extra`, '', null])
        expect(publisherJobKey(bad)).toBeNull();
    }
  });
});
