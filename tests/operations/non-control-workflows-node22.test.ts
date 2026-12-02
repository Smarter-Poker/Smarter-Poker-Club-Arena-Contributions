/**
 * Regression guard: non-control workflows stay on Node 22+ and Node 24-native
 * official GitHub Actions (never regressing back to deprecated Node 20 runtime
 * or Node 20-backed @v4 action tags).
 *
 * Release-control workflows (classified via scripts/ci/release-control-paths.mjs)
 * and workflows SHA256-pinned in reviewed financial qualification source-binding
 * bundles are tracked on their own cadence and explicitly enumerated below.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error untyped ESM release-control classifier
import { isReleaseControlPath } from '../../scripts/ci/release-control-paths.mjs';

const ROOT = join(__dirname, '../..');
const WF_DIR = join(ROOT, '.github', 'workflows');

/**
 * Workflows temporarily excluded from the Node 20 / @v4 sweep because they are
 * either owned by a separate CI modernization lane or SHA256-pinned in reviewed
 * financial source-binding.json qualification bundles.
 */
const NODE20_EXEMPT_WORKFLOWS = new Set([
  // Owned by separate CI turbo modernization PR.
  '.github/workflows/ci.yml',
]);

const ACTION_V4_EXEMPT_WORKFLOWS = new Set([
  // Owned by separate CI turbo modernization PR.
  '.github/workflows/ci.yml',
  '.github/workflows/engine-build-resource-proof.yml',
  // SHA256-pinned in reviewed financial qualification source-binding.json bundles.
  '.github/workflows/apply-merged-migration.yml',
  '.github/workflows/approved-agent-adjustment.yml',
  '.github/workflows/unpaid-lightning-funding-contracts.yml',
  '.github/workflows/weekly-close-hour-guard.yml',
]);

const DEPRECATED_V4_ACTION_RE =
  /^\s*-?\s*uses:\s*actions\/(?:checkout|setup-node|upload-artifact|download-artifact|cache)@v4(?:\s|$|#)/gm;
const NODE20_VERSION_RE = /^\s*node-version:\s*['"]?20(?:\.x)?['"]?(?:\s|$|#)/gm;

describe('non-control workflows stay on Node 22+ and Node 24-native GitHub Actions', () => {
  const workflowFiles = readdirSync(WF_DIR)
    .filter((file) => /\.ya?ml$/.test(file))
    .sort();

  it('finds all non-control workflows and has no stale exemptions', () => {
    expect(workflowFiles.length).toBeGreaterThan(50);
    for (const rel of [...NODE20_EXEMPT_WORKFLOWS, ...ACTION_V4_EXEMPT_WORKFLOWS]) {
      expect(existsSync(join(ROOT, rel)), `stale exemption ${rel}`).toBe(true);
    }
  });

  it('has zero node-version: 20 regressions across non-control workflows', () => {
    const offenders: string[] = [];
    for (const file of workflowFiles) {
      const rel = `.github/workflows/${file}`;
      if (isReleaseControlPath(rel) || NODE20_EXEMPT_WORKFLOWS.has(rel)) continue;
      const text = readFileSync(join(WF_DIR, file), 'utf8');
      const matches = text.match(NODE20_VERSION_RE);
      if (matches && matches.length > 0) {
        offenders.push(`${rel} (${matches.length} occurrence(s))`);
      }
    }
    expect(
      offenders,
      `Non-control workflows must use node-version: 22 (not 20): ${offenders.join(', ')}`
    ).toEqual([]);
  });

  it('uses Node 24-native official Actions (no @v4) across unpinned non-control workflows', () => {
    const offenders: string[] = [];
    for (const file of workflowFiles) {
      const rel = `.github/workflows/${file}`;
      if (isReleaseControlPath(rel) || ACTION_V4_EXEMPT_WORKFLOWS.has(rel)) continue;
      const text = readFileSync(join(WF_DIR, file), 'utf8');
      const matches = text.match(DEPRECATED_V4_ACTION_RE);
      if (matches && matches.length > 0) {
        offenders.push(`${rel}: ${matches.map((m) => m.trim()).join('; ')}`);
      }
    }
    expect(
      offenders,
      `Unpinned non-control workflows must use Node 24-native action majors (checkout@v5+, setup-node@v6+, upload-artifact@v6+, download-artifact@v7+, cache@v5+): ${offenders.join('\n')}`
    ).toEqual([]);
  });
});
