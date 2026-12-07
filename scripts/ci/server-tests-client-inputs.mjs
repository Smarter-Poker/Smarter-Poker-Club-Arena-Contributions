#!/usr/bin/env node
/**
 * THE CLIENT FILES THE SERVER SUITE READS (2026-12-07).
 *
 * `scripts/ci/server-tests-client-inputs.json` lists every path of the client
 * tree (`src/...`) that a `server/src` test reads from disk, with the tests
 * that read it. `scripts/ci/classify-ci-changes.mjs` runs the server suite
 * when a pull request changes a listed path, and
 * `server/src/testing/aServerTestThatReadsClientSourceIsRegistered.ts` fails
 * a server test that reads a client path which is not listed. Why: on
 * 2026-12-06 a client-only pull request (#12814) broke an engine test nobody
 * ran, and every engine build after it failed prequalification.
 *
 * An entry ending in `/` is a directory a test lists; it covers everything
 * under it.
 *
 *   node scripts/ci/server-tests-client-inputs.mjs            check the list
 *   node scripts/ci/server-tests-client-inputs.mjs --write <reads.jsonl>
 *       rebuild it from a recorded run:
 *       cd server && SERVER_TEST_CLIENT_READS_RECORD=<reads.jsonl> npx vitest run
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  SERVER_TESTS_CLIENT_INPUTS,
  isServerTestClientInput,
  serverTestsClientInputs,
} from './classify-ci-changes.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, '../..');
export { SERVER_TESTS_CLIENT_INPUTS, isServerTestClientInput, serverTestsClientInputs };

/** Folds recorded `{test, entry}` lines into the list: a listed directory absorbs what is under it. */
export function buildClientInputs(records) {
  const byEntry = new Map();
  for (const { test, entry } of records) {
    if (typeof test !== 'string' || typeof entry !== 'string') continue;
    if (!entry.startsWith('src/') && entry !== 'src/') continue;
    if (!byEntry.has(entry)) byEntry.set(entry, new Set());
    byEntry.get(entry).add(test);
  }
  const directories = [...byEntry.keys()].filter((entry) => entry.endsWith('/'));
  const files = {};
  for (const entry of [...byEntry.keys()].sort()) {
    const absorbedBy = directories.find((dir) => dir !== entry && entry.startsWith(dir));
    if (absorbedBy) {
      for (const test of byEntry.get(entry)) byEntry.get(absorbedBy).add(test);
      continue;
    }
    files[entry] = null;
  }
  for (const entry of Object.keys(files)) files[entry] = [...byEntry.get(entry)].sort();
  return {
    schemaVersion: 1,
    generator: 'scripts/ci/server-tests-client-inputs.mjs',
    description:
      'Client paths (src/...) that server/src tests read from disk, and the tests that read them. ' +
      'A pull request that changes one runs the server suite. An entry ending in / is a listed directory.',
    files,
  };
}

/** Entries or tests that no longer exist. A stale line reads as coverage that is not there. */
export function staleClientInputs(root = REPO_ROOT) {
  const { readable, files } = serverTestsClientInputs(root);
  if (!readable) return [`${SERVER_TESTS_CLIENT_INPUTS} is missing or malformed`];
  const problems = [];
  for (const [entry, tests] of Object.entries(files)) {
    const target = resolve(root, entry);
    const wantsDir = entry.endsWith('/');
    const ok = existsSync(target) && statSync(target).isDirectory() === wantsDir;
    if (!ok) problems.push(`${entry}: no such client ${wantsDir ? 'directory' : 'file'}`);
    if (!Array.isArray(tests) || tests.length === 0) {
      problems.push(`${entry}: names no server test`);
      continue;
    }
    for (const test of tests) {
      if (!existsSync(resolve(root, test))) problems.push(`${entry}: reader ${test} no longer exists`);
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const writeAt = process.argv.indexOf('--write');
  if (writeAt !== -1) {
    const source = process.argv[writeAt + 1];
    if (!source) {
      console.error('[server-tests-client-inputs] --write needs the recorded reads file');
      process.exit(2);
    }
    const records = readFileSync(source, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const manifest = buildClientInputs(records);
    writeFileSync(
      resolve(REPO_ROOT, SERVER_TESTS_CLIENT_INPUTS),
      JSON.stringify(manifest, null, 2) + '\n',
      'utf8'
    );
    console.log(
      `[server-tests-client-inputs] wrote ${Object.keys(manifest.files).length} client path(s) from ${records.length} recorded read(s).`
    );
    process.exit(0);
  }
  const problems = staleClientInputs();
  if (problems.length > 0) {
    console.error(`[server-tests-client-inputs] FAIL: ${problems.length} problem(s):`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  const { files } = serverTestsClientInputs();
  console.log(
    `[server-tests-client-inputs] PASS: ${Object.keys(files).length} client path(s) the server suite reads, all present.`
  );
}
