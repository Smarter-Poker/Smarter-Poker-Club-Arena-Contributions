#!/usr/bin/env node
/**
 * FAST PRE-PUSH MIGRATION LAW INVARIANT GATE (2026-12-02)
 *
 * Runs in ~2 seconds BEFORE waiting in heavy-queue or pushing to CI:
 *   1. Inspects new supabase/migrations/*.sql files added against origin/main
 *      (or passed explicitly via --files).
 *   2. Rejects Dan's banned dash characters (em-dash U+2014 / en-dash U+2013)
 *      unless the line carries `-- dash-ok:`.
 *   3. Extracts every public.<fn> / smarter_private.<fn> modified by the new
 *      migration(s), discovers every tests/*.law.test.ts referencing any of
 *      those functions, and runs them with Vitest immediately.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const BANNED_DASH_RE = /[\u2013\u2014]/;
const FN_REF_RE = /\b(?:public|smarter_private)\.(fn_[a-z0-9_]+|reliability_[a-z0-9_]+)\b/gi;

export function findBannedDashLines(sql) {
  const hits = [];
  const lines = String(sql || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (BANNED_DASH_RE.test(line) && !/--\s*dash-ok:/i.test(line)) {
      hits.push({ line: i + 1, text: line.trim().slice(0, 100) });
    }
  }
  return hits;
}

export function extractTouchedFunctions(sql) {
  const names = new Set();
  for (const m of String(sql || '').matchAll(FN_REF_RE)) {
    names.add(m[1].toLowerCase());
  }
  return [...names].sort();
}

export function findReferencingLawTests(rootDir, functionNames) {
  if (!functionNames.length) return [];
  const testsDir = join(rootDir, 'tests');
  if (!existsSync(testsDir)) return [];
  const matched = [];
  for (const entry of readdirSync(testsDir)) {
    if (!entry.endsWith('.law.test.ts')) continue;
    const rel = `tests/${entry}`;
    const body = readFileSync(join(testsDir, entry), 'utf8').toLowerCase();
    if (functionNames.some((fn) => body.includes(fn))) {
      matched.push(rel);
    }
  }
  return matched.sort();
}

function addedMigrationsAgainstMain(rootDir) {
  const out = execFileSync(
    'git',
    ['diff', '--name-only', '--diff-filter=A', 'origin/main...HEAD', '--', 'supabase/migrations/*.sql'],
    { cwd: rootDir, encoding: 'utf8' }
  );
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.endsWith('.sql') && existsSync(join(rootDir, s)));
}

function main() {
  const rootDir = process.cwd();
  const args = process.argv.slice(2);
  const dryRun = args.includes('--no-vitest');
  const filesIdx = args.indexOf('--files');
  const files =
    filesIdx !== -1
      ? args.slice(filesIdx + 1).filter((a) => !a.startsWith('--'))
      : addedMigrationsAgainstMain(rootDir);

  if (!files.length) {
    console.log('[new-migration-law-gate] no new migrations added against origin/main; skipping.');
    return;
  }

  const dashViolations = [];
  const touchedFunctions = new Set();
  for (const rel of files) {
    const abs = resolve(rootDir, rel);
    const sql = readFileSync(abs, 'utf8');
    const bad = findBannedDashLines(sql);
    if (bad.length) dashViolations.push({ file: rel, hits: bad });
    for (const fn of extractTouchedFunctions(sql)) touchedFunctions.add(fn);
  }

  if (dashViolations.length) {
    console.error('[new-migration-law-gate] BLOCKED: banned em-dash/en-dash character in new migration:');
    for (const v of dashViolations) {
      for (const h of v.hits) console.error(`  ${v.file}:${h.line}: ${h.text}`);
    }
    console.error('  Replace with plain ASCII hyphen "-" (or chr(8212) if genuinely required).');
    process.exit(1);
  }

  const lawTests = findReferencingLawTests(rootDir, [...touchedFunctions]);
  console.log(
    `[new-migration-law-gate] ${files.length} new migration(s), ${touchedFunctions.size} function(s), ${lawTests.length} referencing law test(s).`
  );
  if (!lawTests.length || dryRun) return;

  const vitestBin = join(rootDir, 'node_modules', '.bin', 'vitest');
  if (!existsSync(vitestBin)) {
    console.warn('[new-migration-law-gate] vitest binary not present locally; skipping local run (CI will enforce).');
    return;
  }
  execFileSync(vitestBin, ['run', ...lawTests], { cwd: rootDir, stdio: 'inherit' });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main();
}
