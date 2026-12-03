/**
 * LAW: the database pair list is compared with the repository pair list on the MERGE RESULT (2026-12-02, P18).
 *
 * #12509 copied PAIRED_OPTION_PARENTS into fn_ca_horse_option_pairs() as it stood on its base; #12505 added a pair on
 * main; CI checks out the pull request head, so tests/unit/horseOptionPairsMatchTheDatabase.test.ts passed on both
 * and failed on main after both merged. The workflow
 * .github/workflows/the-pair-list-matches-main-on-the-merge-result.yml merges the current origin/main into the head
 * before it runs that test. This law keeps the workflow doing that: it runs on every pull request that can change
 * either list, the merge comes before the test, and the test is the pair test.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const WF = '.github/workflows/the-pair-list-matches-main-on-the-merge-result.yml';
const TEST = 'tests/unit/horseOptionPairsMatchTheDatabase.test.ts';

describe('the pair list is checked on the merge result', () => {
  const text = readFileSync(join(ROOT, WF), 'utf8');

  it('the workflow and the pair test exist', () => {
    expect(existsSync(join(ROOT, TEST))).toBe(true);
    expect(text).toMatch(/^on:\n {2}pull_request:\n/m);
  });

  it('it runs on every pull request that can change either pair list', () => {
    for (const p of [
      "'supabase/migrations/**'",
      'scripts/ops/horse-option-switch-lib.mjs',
      TEST,
      WF,
    ])
      expect(text, p).toContain(`      - ${p}\n`);
  });

  it('it merges the current main into the head before it runs the pair test', () => {
    const lines = text.split('\n').map((l) => l.trim());
    const checkout = lines.findIndex((l) => l === 'ref: ${{ github.event.pull_request.head.sha }}');
    const fetch = lines.findIndex((l) => l === 'git fetch --no-tags origin main');
    const merge = lines.findIndex((l) => l === 'git merge --no-edit --no-ff origin/main');
    const test = lines.findIndex((l) => l === `run: npx vitest run ${TEST}`);
    expect(checkout).toBeGreaterThan(0);
    expect(fetch).toBeGreaterThan(checkout);
    expect(merge).toBeGreaterThan(fetch);
    expect(test).toBeGreaterThan(merge);
    expect(text).toContain('fetch-depth: 0');
  });
});
