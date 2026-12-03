import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * A MONITORING CHECK RE-RUNS WHEN ITS OWN CODE CHANGES (incident 83b9f2a0,
 * 2026-12-03).
 *
 * Deploy Monitoring runs `node scripts/ci/check-runbook-links.mjs`, but its
 * push `paths` listed only check-alert-rules-match.mjs and its import. The
 * runbook checker's fix (PR #12637) merged and the check it governs did not
 * run: a change to a verifier waited for an unrelated infra/monitoring push
 * to be exercised at all (CLAUDE.md 10.86 rule 4: the trap one level up).
 *
 * Every repo script the workflow runs with node/bash/python3, and every local
 * module those scripts import (transitively), must be in push.paths.
 */

const ROOT = join(__dirname, '..');
const WF = '.github/workflows/deploy-monitoring.yml';
const text = readFileSync(join(ROOT, WF), 'utf8');
const doc = parse(text) as { on: { push: { paths: string[] } } };

function localImports(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file) || !existsSync(join(ROOT, file))) return seen;
  seen.add(file);
  if (!/\.m?js$/.test(file)) return seen;
  const src = readFileSync(join(ROOT, file), 'utf8');
  for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
    localImports(normalize(join(dirname(file), m[1])), seen);
  }
  return seen;
}

function covered(file: string, paths: string[]): boolean {
  return paths.some((p) =>
    p.endsWith('/**') ? file.startsWith(p.replace(/\*\*$/, '')) : p === file
  );
}

describe('a monitoring check re-runs when its own code changes', () => {
  const run = [
    ...new Set(
      [...text.matchAll(/\b(?:node|bash|python3)\s+((?:scripts|server|infra)\/[A-Za-z0-9_./-]+\.(?:mjs|js|sh|py))/g)].map(
        (m) => m[1]
      )
    ),
  ];

  it('finds the scripts it governs, so a clean result is not a vacuous one', () => {
    expect(run).toContain('scripts/ci/check-runbook-links.mjs');
    expect(run).toContain('scripts/ci/check-alert-rules-match.mjs');
  });

  it('every script the workflow runs, and everything it imports, is in push.paths', () => {
    const paths = doc.on.push.paths;
    const all = new Set<string>();
    for (const f of run) for (const g of localImports(f)) all.add(g);
    const missing = [...all].filter((f) => !covered(f, paths));
    expect(missing, `${WF} would not re-run when these change`).toEqual([]);
  });
});
