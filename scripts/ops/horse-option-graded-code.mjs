#!/usr/bin/env node
// Prints the Graded-Code line for an authority doc (see horse-option-graded-code-lib.mjs).
//   node scripts/ops/horse-option-graded-code.mjs <path>[#<region>] [...]      from the repository root
// Writes nothing. Paste the line into docs/horse-option-authority.d/<option>.md after a grade on this checkout.
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gradedCodeHash, repoReader } from './horse-option-graded-code-lib.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const items = process.argv.slice(2);
if (items.length === 0) {
  console.error('usage: node scripts/ops/horse-option-graded-code.mjs <path>[#<region>] [...]');
  process.exit(2);
}
let commit = 'unknown';
try {
  commit = execFileSync('git', ['-C', root, 'rev-parse', '--short=12', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
} catch {
  /* not a git checkout */
}
const today = new Date().toISOString().slice(0, 10);
console.log(
  `- Graded-Code: sha256 ${gradedCodeHash(items, repoReader(root))}; files ${items.join(', ')}; graded ${today} on ${commit}`
);
