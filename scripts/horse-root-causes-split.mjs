#!/usr/bin/env node
// Move root-cause sections out of a monolith text into docs/horse-root-causes.d/ (one file each), verbatim.
//   node scripts/horse-root-causes-split.mjs --from <monolith.md> [--migrate]
// --migrate (once, 2026-12-05): writes every section, LEGACY-MANIFEST.json and nothing else.
// Without --migrate (an open option PR after the directory landed; see the directory README): writes only the sections of
// <monolith.md> whose text is not already in a section file, as new files with no P id; prints what it wrote. Read-only on the monolith.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as L from './horse-root-causes-lib.mjs';
const arg = (k) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const ROOT = process.cwd();
const from = arg('--from');
if (!from) {
  console.error('usage: --from <monolith.md> [--migrate]');
  process.exit(2);
}
const migrate = process.argv.includes('--migrate');
const units = L.splitMonolith(readFileSync(from, 'utf8'));
mkdirSync(join(ROOT, L.DIR), { recursive: true });
const existing = migrate ? [] : L.readSections(ROOT);
const have = existing.map((s) => s.body);
const taken = new Set(existing.map((s) => s.slug));
const manifest = [];
let wrote = 0;
for (const u of units) {
  if (!migrate) {
    // the unit is already in the directory (verbatim, or its heading line in a file it grew from): skip
    if (have.some((b) => b.includes(u.body) || b.split('\n')[0] === u.heading)) continue;
    if (u.legacyId && u.group !== 'Gaps Still Open')
      console.error(`note: ${u.legacyId} was a hand-numbered id; the new file has none`);
  }
  if (!migrate && (u.group === 'Gaps Closed In This Change' || u.group === 'Gaps Still Open')) {
    console.error(
      `skip ${u.group}: add your open gaps to your own section file (a "- Gap (open):" line), not to a shared list`
    );
    continue;
  }
  let slug = L.slugOf(u.heading),
    k = 2;
  while (taken.has(slug)) slug = `${L.slugOf(u.heading)}-${k++}`;
  taken.add(slug);
  const options = [...new Set([...u.heading.matchAll(L.OPTION_RE)].map((m) => m[1]))];
  const guards = [...new Set([...u.body.matchAll(L.TEST_NAME_RE)].map((m) => m[1]))].filter((g) =>
    L.resolveTestFile(ROOT, g)
  );
  const meta = {};
  if (migrate && u.legacyId) meta['legacy-id'] = u.legacyId;
  meta.group = u.group;
  meta.options = options;
  meta.guards = guards.length ? guards : ['none'];
  if (!options.length) meta.kind = 'process';
  writeFileSync(join(ROOT, L.DIR, `${slug}.md`), L.formatSection(meta, u.body));
  manifest.push({
    file: `${slug}.md`,
    heading: u.heading,
    legacyId: u.legacyId,
    length: u.body.length,
    sha256: L.sha256(u.body),
  });
  wrote++;
  console.log(`${slug}.md  ${u.heading.slice(0, 90)}`);
}
if (migrate) writeFileSync(join(ROOT, L.MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
console.error(`${wrote} section file(s) written`);
