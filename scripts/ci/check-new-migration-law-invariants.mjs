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
const FN_REF_RE =
  /\b(?:public|smarter_private)\.((?:fn|sp|trg|assert|reliability|hand)_[a-z0-9_]+)\b/gi;
const CREATE_FN_RE =
  /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public|smarter_private)\.([a-z0-9_]+)\s*\(/gi;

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
  const text = String(sql || '');
  for (const m of text.matchAll(FN_REF_RE)) {
    names.add(m[1].toLowerCase());
  }
  for (const m of text.matchAll(CREATE_FN_RE)) {
    names.add(m[1].toLowerCase());
  }
  return [...names].sort();
}

function collectLawTestFiles(dir, prefix, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      collectLawTestFiles(full, rel, out);
    } else if (entry.isFile() && entry.name.endsWith('.law.test.ts')) {
      out.push({ abs: full, rel });
    }
  }
}

export function findReferencingLawTests(rootDir, functionNames) {
  if (!functionNames.length) return [];
  const testsDir = join(rootDir, 'tests');
  if (!existsSync(testsDir)) return [];
  const candidates = [];
  collectLawTestFiles(testsDir, 'tests', candidates);
  const matched = [];
  for (const { abs, rel } of candidates) {
    const body = readFileSync(abs, 'utf8').toLowerCase();
    if (functionNames.some((fn) => body.includes(fn))) {
      matched.push(rel);
    }
  }
  return matched.sort();
}

export function parseCliArgs(argv) {
  const dryRun = argv.includes('--no-vitest');
  const baseIdx = argv.indexOf('--base');
  const base =
    baseIdx !== -1 && argv[baseIdx + 1] && !argv[baseIdx + 1].startsWith('--')
      ? argv[baseIdx + 1]
      : 'origin/main';
  const filesIdx = argv.indexOf('--files');
  const files = [];
  if (filesIdx !== -1) {
    for (let i = filesIdx + 1; i < argv.length && !argv[i].startsWith('--'); i += 1) {
      files.push(argv[i]);
    }
  }
  return { dryRun, base, files: files.length ? files : null };
}

function changedMigrationsAgainstBase(rootDir, baseRef) {
  const out = execFileSync(
    'git',
    ['diff', '--name-only', '--diff-filter=AM', `${baseRef}...HEAD`, '--', 'supabase/migrations/*.sql'],
    { cwd: rootDir, encoding: 'utf8' }
  );
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.endsWith('.sql') && existsSync(join(rootDir, s)));
}

function main() {
  const rootDir = process.cwd();
  const { dryRun, base, files: explicitFiles } = parseCliArgs(process.argv.slice(2));
  const files = explicitFiles ?? changedMigrationsAgainstBase(rootDir, base);

  if (!files.length) {
    console.log(`[new-migration-law-gate] no new/modified migrations against ${base}; skipping.`);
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
