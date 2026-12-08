// THE CODE AN OPTION WAS GRADED ON (PLO lead-16 worker holdem-regrade, 2026-12-08).
//
// An authority doc that says "Evidence MET" names the decision source its grade ran on, as ONE line:
//
//   - Graded-Code: sha256 <64 hex>; files <path>[#<region>], <path>[#<region>] ...; graded <YYYY-MM-DD> on <commit>
//
// <path> is a repository path. `#<region>` limits the item to the lines between the markers
// `// graded-region:<region>:begin` and `// graded-region:<region>:end` in that file (for a call site inside a large
// shared file). The hash is over the listed items in the order written: for each item its name, a newline, its
// normalised text and a newline. Normalised = every line trimmed, blank lines and comment-only lines (starting with
// `//`, `/*`, `*` or `*/`) dropped, so a comment or formatting edit does not stale a grade and any change of code does.
//
// tests/an-authority-doc-grade-is-not-older-than-its-code.law.test.ts recomputes the hash. A doc that still says
// "Evidence MET" while its graded source has changed fails the build: re-grade and write the new line, or change the
// doc to "Evidence NOT MET". Print a line with: node scripts/ops/horse-option-graded-code.mjs <item> [<item> ...]
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const GRADED_CODE_UNPINNED_FILE = 'docs/horse-option-graded-code-unpinned.json';
const LINE =
  /^- Graded-Code: sha256 ([0-9a-f]{64}); files ([^;]+); graded (\d{4}-\d{2}-\d{2}) on ([0-9a-f]{7,40})\b.*$/m;

/** The Graded-Code line of a doc: { sha256, items, graded, commit }, or null when it has none (or a malformed one). */
export function parseGradedCode(text) {
  const m = LINE.exec(String(text ?? ''));
  if (!m) return null;
  const items = m[2]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return { sha256: m[1], items, graded: m[3], commit: m[4] };
}

/** True when the doc carries a line that starts like a Graded-Code line (well formed or not). */
export function hasGradedCodeLine(text) {
  return /^- Graded-Code:/m.test(String(text ?? ''));
}

export function normaliseGradedSource(text) {
  return String(text)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !/^(\/\/|\/\*|\*\/|\*)/.test(l))
    .join('\n');
}

/** The text of one item (`path` or `path#region`), normalised. Throws when the file or the region is missing. */
export function gradedItemText(item, read) {
  const [path, region] = item.split('#');
  const text = read(path);
  if (region === undefined) return normaliseGradedSource(text);
  const begin = `// graded-region:${region}:begin`;
  const end = `// graded-region:${region}:end`;
  const lines = text.split('\n');
  const a = lines.findIndex((l) => l.trim() === begin);
  const b = lines.findIndex((l) => l.trim() === end);
  if (a < 0 || b < 0 || b <= a)
    throw new Error(
      `graded region "${region}" not found (or empty) in ${path}: expected "${begin}" ... "${end}"`
    );
  if (
    lines.filter((l) => l.trim() === begin).length !== 1 ||
    lines.filter((l) => l.trim() === end).length !== 1
  )
    throw new Error(`graded region "${region}" is marked more than once in ${path}`);
  const body = normaliseGradedSource(lines.slice(a + 1, b).join('\n'));
  if (body === '') throw new Error(`graded region "${region}" in ${path} holds no code`);
  return body;
}

export function gradedCodeHash(items, read) {
  const h = createHash('sha256');
  for (const item of items) h.update(`${item}\n${gradedItemText(item, read)}\n`);
  return h.digest('hex');
}

export const repoReader = (root) => (path) => readFileSync(join(root, path), 'utf8');

/**
 * The verdict for one doc: 'not_claimed' (the doc does not say Evidence MET), 'pinned' (MET and the line matches
 * today's source), 'stale' (MET, a line, and the source differs or cannot be read), 'unpinned' (MET and no line).
 */
export function gradedCodeStatus({ evidence, text, read }) {
  if (evidence !== 'met') return { status: 'not_claimed' };
  if (!hasGradedCodeLine(text)) return { status: 'unpinned' };
  const line = parseGradedCode(text);
  if (!line) return { status: 'stale', why: 'the Graded-Code line is malformed' };
  if (line.items.length === 0)
    return { status: 'stale', why: 'the Graded-Code line names no file' };
  let now;
  try {
    now = gradedCodeHash(line.items, read);
  } catch (e) {
    return { status: 'stale', why: String(e?.message ?? e) };
  }
  if (now !== line.sha256)
    return {
      status: 'stale',
      why: `graded source changed after the grade of ${line.graded} on ${line.commit}: recorded ${line.sha256.slice(0, 12)}, today ${now.slice(0, 12)} (${line.items.join(', ')})`,
    };
  return { status: 'pinned', line };
}
