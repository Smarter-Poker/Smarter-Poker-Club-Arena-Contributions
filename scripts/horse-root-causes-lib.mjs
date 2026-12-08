// The Horse root-cause record as one file per section (docs/horse-root-causes.d/; 2026-12-05, PLO-OWNER lead-15 worker HARDEN15).
// Why: every option PR used to edit the same lines of docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md (a hand-picked "P<n>" id, the end of the
// section list, two numbered gap lists), so any two open option PRs conflicted and two of them once landed the same id (P21 twice, 2026-12-05).
// A section is now a file: its id is its file name, its open gaps live in it, and the index is generated, never committed.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export const DIR = 'docs/horse-root-causes.d';
export const MONOLITH = 'docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md';
export const MANIFEST = `${DIR}/LEGACY-MANIFEST.json`;
/** Files of the directory that are not sections. */
export const NOT_SECTIONS = new Set(['README.md', 'LEGACY-MANIFEST.json']);
/** Where a bare test file name is looked up (as the record law always did). */
export const TEST_DIRS = [
  'server/src/engine',
  'server/src/engine/horseDecision',
  'server/src/benchmark',
  'tests',
  'tests/operations',
  'tests/unit',
];
export const OPTION_RE = /\b((?:omaha|holdem|vpip|horse|preflop)[A-Z][A-Za-z]+)\b/g;
export const TEST_NAME_RE = /`([A-Za-z0-9_./-]+\.test\.(?:ts|py|mjs))`/g;

export const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

export function resolveTestFile(root, name) {
  if (name.includes('/')) return existsSync(join(root, name)) ? name : null;
  for (const d of TEST_DIRS) if (existsSync(join(root, d, name))) return `${d}/${name}`;
  return null;
}

/** "---\nkey: value\nkey: [a, b]\n---\n<body>" -> { meta, body }. Values: string or string[]. */
export function parseSection(text) {
  const m = /^---\n([\s\S]*?)\n---\n\n?/.exec(text);
  if (!m) return { meta: null, body: text };
  const meta = {};
  // a value may continue on indented lines (Prettier folds a long flow list: "guards:\n  [\n    a,\n    b,\n  ]")
  const entries = [];
  for (const line of m[1].split('\n')) {
    if (/^\s/.test(line) && entries.length) entries[entries.length - 1][1] += ` ${line.trim()}`;
    else {
      const kv = /^([a-z-]+):\s*(.*)$/.exec(line);
      if (kv) entries.push([kv[1], kv[2]]);
    }
  }
  for (const [k, raw] of entries) {
    const v = raw.trim();
    meta[k] =
      v.startsWith('[') && v.endsWith(']')
        ? v
            .slice(1, -1)
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean)
        : v;
  }
  return { meta, body: text.slice(m[0].length) };
}

export function formatSection(meta, body) {
  const lines = Object.entries(meta).map(
    ([k, v]) => `${k}: ${Array.isArray(v) ? `[${v.join(', ')}]` : v}`
  );
  return `---\n${lines.join('\n')}\n---\n\n${body}`;
}

/** Every section file of the directory: { file, slug, meta, body }. */
export function readSections(root) {
  return readdirSync(join(root, DIR))
    .filter((f) => f.endsWith('.md') && !NOT_SECTIONS.has(f))
    .sort()
    .map((file) => ({
      file,
      slug: file.replace(/\.md$/, ''),
      ...parseSection(readFileSync(join(root, DIR, file), 'utf8')),
    }));
}

export function slugOf(heading) {
  const words = heading
    .replace(/^#+\s*/, '')
    .replace(/^(P|PR)\d+\.\s*/, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/);
  let s = '';
  for (const w of words) {
    if ((s + '-' + w).length > 64 && s) break;
    s = s ? `${s}-${w}` : w;
  }
  return s || 'section';
}

/**
 * Split the monolith (as it stood before the directory) into section units, verbatim. The method (### 1..5) and the
 * preamble stay; every other ### is a unit, except the ### parts of an essay H2 (one whose ### headings name no option
 * and carry no P id), which stay with it as one unit; an H2 with no ### is one unit; the two gap lists are units.
 */
export function splitMonolith(text) {
  const lines = text.split('\n');
  const isUnitHeading = (h) => /^### ((P|PR)\d+\.|.*\b(?:omaha|holdem|vpip|horse|preflop)[A-Z])/.test(h);
  const units = [];
  let group = null,
    cur = null,
    keepStart = -1;
  const close = (end) => {
    if (cur) {
      cur.end = end;
      units.push(cur);
      cur = null;
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('## ')) {
      close(i);
      group = l.slice(3).trim();
      if (group === 'The Method') {
        keepStart = i;
        continue;
      }
      keepStart = -1;
      // an H2 is a unit of its own unless its body opens directly with unit sections
      cur = { group, heading: l, start: i, essay: true };
      continue;
    }
    if (keepStart >= 0) continue;
    if (l.startsWith('### ') && isUnitHeading(l)) {
      if (cur && cur.essay) {
        const bodyBefore = lines
          .slice(cur.start + 1, i)
          .join('\n')
          .trim();
        if (bodyBefore === '') cur = null;
        else close(i);
      } else close(i);
      cur = { group, heading: l, start: i, essay: false };
    }
  }
  close(lines.length);
  return units.map((u) => {
    let end = u.end;
    const body = lines.slice(u.start, end).join('\n').replace(/\n+$/, '') + '\n';
    return {
      group: u.group,
      heading: u.heading,
      body,
      legacyId: (/^### ((?:P|PR)\d+)\./.exec(u.heading) ?? [])[1] ?? null,
    };
  });
}

/** The generated index (never committed): sections by group, their options, guards and open gaps. */
export function renderIndex(root) {
  const secs = readSections(root);
  const groups = new Map();
  for (const s of secs) {
    const g = s.meta?.group ?? 'Ungrouped';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(s);
  }
  const out = [
    '# Horse root-cause record: generated index (do not commit)',
    '',
    `Generated from ${DIR}/ (${secs.length} sections).`,
    '',
  ];
  for (const [g, list] of groups) {
    out.push(`## ${g}`, '');
    for (const s of list) {
      const h = (s.body.split('\n')[0] || s.slug).replace(/^#+\s*/, '');
      out.push(
        `- [${h}](${DIR}/${s.file})${s.meta?.['legacy-id'] ? ` (was ${s.meta['legacy-id']})` : ''}: options ${[].concat(s.meta?.options ?? []).join(', ') || 'none'}; guards ${[].concat(s.meta?.guards ?? []).join(', ')}`
      );
      for (const gap of s.body.split('\n').filter((x) => /^- (Gap|Gaps|Open)\b/i.test(x)))
        out.push(`  - ${gap.slice(2)}`);
    }
    out.push('');
  }
  return out.join('\n');
}
