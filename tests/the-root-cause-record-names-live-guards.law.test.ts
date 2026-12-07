/**
 * LAW: the Horse option root-cause record keeps its method and names only guards that exist
 * (2026-12-01, PLO-OWNER lead-12 worker HARDEN; owner order of 2:24 AM CST Dec 1: find why each fix broke, harden it,
 * keep the method in the repository and in every handoff).
 *
 * 2026-12-05 (PLO-OWNER lead-15 worker HARDEN15): the record is one file per section in docs/horse-root-causes.d/.
 * Every option PR used to edit the same lines of docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md (a hand-picked "P<n>" id,
 * the end of the section list, two numbered gap lists, a covered-option array here and a count in
 * SecondLookIsNotLive.test.ts), so any two open option PRs conflicted and two of them landed the same id (P21). Now:
 *   - the method file keeps the method, its five steps, the handoff rule and a FROZEN table of the old ids;
 *   - the move was lossless: every old section's text is in exactly one file, whole (LEGACY-MANIFEST.json, frozen);
 *   - every section file has front matter; its id is its file name (no duplicate, no hand-numbered id);
 *   - every section names its registered options (or is a process section) and guards that resolve to a test;
 *   - every test file a section names exists; no option is named that is not registered;
 *   - no hard-coded count comes back where the count is derived (SecondLookIsNotLive copy-only writers);
 *   - the index is generated (scripts/horse-root-causes-index.mjs) and not committed;
 *   - the policy reference index and the authority README point at the method file; no em dash.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as RC from '../scripts/horse-root-causes-lib.mjs';

const ROOT = join(__dirname, '..');
const DOC = 'docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md';
const text = readFileSync(join(ROOT, DOC), 'utf8');
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** The frozen legacy id table (from its heading to the end of the method file) and the frozen manifest. */
const LEGACY_TABLE_SHA256 = 'f61c028cedce3945dcce7b250a6dfee75eb4d72118e4fb9e6af967052764da41';
const LEGACY_MANIFEST_SHA256 = '3061e4f705a34eda6082c2cd8b0ab3a8153b93d5faf941295e142897967955e6';

type Section = {
  file: string;
  slug: string;
  meta: Record<string, string | string[]> | null;
  body: string;
};
type Legacy = {
  file: string;
  heading: string;
  legacyId: string | null;
  length: number;
  sha256: string;
};

export function sectionOffenders(root: string, sections: Section[], legacy: Legacy[]): string[] {
  const out: string[] = [];
  const legacyFiles = new Set(legacy.map((l) => l.file));
  const registry = [
    'server/src/engine/HorseOptionSwitch.ts',
    'server/src/engine/HorseDataLedger.ts',
  ]
    .map((f) => readFileSync(join(root, f), 'utf8'))
    .join('\n');
  const seen = new Map<string, string>();
  for (const s of sections) {
    const arr = (k: string) => (Array.isArray(s.meta?.[k]) ? (s.meta![k] as string[]) : null);
    if (!s.meta) {
      out.push(`${s.file}: no front matter`);
      continue;
    }
    if (!/^[a-z0-9][a-z0-9-]*$/.test(s.slug))
      out.push(`${s.file}: the id (file name) is not lowercase words joined by hyphens`);
    const lower = s.slug.toLowerCase();
    if (seen.has(lower)) out.push(`${s.file}: duplicate id of ${seen.get(lower)}`);
    seen.set(lower, s.file);
    const heading = s.body.split('\n')[0] ?? '';
    for (const o of s.slug === heading ? [] : [heading])
      if (!o.startsWith('#')) out.push(`${s.file}: the section does not open with its heading`);
    const legacyRow = legacy.find((l) => l.file === s.file);
    if (!legacyRow) {
      if (/^p(r)?\d/.test(s.slug) || /^#+\s*(P|PR)\d+\./.test(heading))
        out.push(`${s.file}: a hand-numbered id ("P<n>") is not an id; the file name is`);
      if (s.meta['legacy-id'])
        out.push(`${s.file}: legacy-id is only for the sections moved on 2026-12-05`);
    } else if ((s.meta['legacy-id'] ?? null) !== legacyRow.legacyId)
      out.push(`${s.file}: legacy-id differs from the frozen manifest`);
    if (typeof s.meta.group !== 'string' || !s.meta.group) out.push(`${s.file}: no group`);
    const options = arr('options');
    const allHeadings = [...s.body.matchAll(/^#+ .+$/gm)].map((m) => m[0]);
    const optionH3Headings = [...s.body.matchAll(/^### .+$/gm)]
      .map((m) => m[0])
      .filter((h) => [...h.matchAll(RC.OPTION_RE)].length > 0);
    if (optionH3Headings.length > 1)
      out.push(
        `${s.file}: multiple option-bearing ### headings in one file (${optionH3Headings.length}); split each option into its own file`
      );
    if (!options) out.push(`${s.file}: no options list`);
    else {
      if (options.length === 0 && s.meta.kind !== 'process')
        out.push(`${s.file}: names no option and is not kind: process`);
      for (const o of options)
        if (!registry.includes(`'${o}'`)) out.push(`${s.file}: option ${o} is not registered`);
      for (const h of allHeadings) {
        for (const m of h.matchAll(RC.OPTION_RE))
          if (!options.includes(m[1]))
            out.push(`${s.file}: heading names ${m[1]}, options does not`);
      }
    }
    if (/^(?:<{7}|\|{7}|={7}|>{7})(?:\s|$)/m.test(s.body))
      out.push(`${s.file}: contains a git conflict marker`);
    const guards = arr('guards');
    if (!guards || guards.length === 0) out.push(`${s.file}: no guards`);
    else if (guards.length === 1 && guards[0] === 'none') {
      // only a moved section whose old text named no test may say none
      const named = [...s.body.matchAll(RC.TEST_NAME_RE)].filter((m) =>
        RC.resolveTestFile(root, m[1])
      );
      if (!legacyFiles.has(s.file) || named.length > 0)
        out.push(`${s.file}: guards: [none] (a section names its guard)`);
    } else
      for (const g of guards)
        if (!RC.resolveTestFile(root, g)) out.push(`${s.file}: guard ${g} resolves to no test`);
    for (const m of s.body.matchAll(RC.TEST_NAME_RE))
      if (!RC.resolveTestFile(root, m[1]))
        out.push(`${s.file}: names ${m[1]}, which does not exist`);
    if (s.body.includes('—')) out.push(`${s.file}: em dash`);
  }
  return out;
}

const sections = RC.readSections(ROOT) as Section[];
const legacy = JSON.parse(readFileSync(join(ROOT, RC.MANIFEST), 'utf8')) as Legacy[];

describe('LAW: the Horse option root-cause record keeps its method and names only guards that exist', () => {
  it('keeps the method, its five steps and the handoff rule; no section and no gap list is in the method file', () => {
    expect(text).toContain('## The Method');
    for (const h of [
      '### 1. Verify that the fix is a real source fix, not a patch',
      '### 2. Find why it broke and how it got there',
      '### 3. Harden it',
      '### 4. Record it',
      '### 5. Hand it over',
    ])
      expect(text).toContain(h);
    expect(text).toMatch(/Every handoff prompt includes this method/);
    expect(text).toContain('## Where The Sections Live');
    expect(
      [...text.matchAll(/^### (.+)$/gm)].map((m) => m[1]).filter((h) => !/^[1-5]\. /.test(h))
    ).toEqual([]);
    expect(text).not.toMatch(/^## Gaps (Still Open|Closed)/m);
  });

  it('the legacy id table and the manifest are frozen (a new section is a new file, never a row)', () => {
    const i = text.indexOf('## Legacy Section Ids (Frozen)');
    expect(i).toBeGreaterThan(0);
    expect(sha(text.slice(i))).toBe(LEGACY_TABLE_SHA256);
    expect(sha(readFileSync(join(ROOT, RC.MANIFEST), 'utf8'))).toBe(LEGACY_MANIFEST_SHA256);
  });

  it('the move was lossless: every old section is whole in exactly one file', () => {
    expect(legacy.length).toBeGreaterThan(50);
    for (const l of legacy) {
      const holders = sections.filter((s) => {
        const at = s.body.indexOf(`${l.heading}\n`);
        return at >= 0 && sha(s.body.slice(at, at + l.length)) === l.sha256;
      });
      expect(
        holders.map((h) => h.file),
        l.heading
      ).toEqual([l.file]);
    }
  });

  it('every section file is well formed: its own id, options or process, guards that exist, registered options', () => {
    expect(sections.length).toBeGreaterThanOrEqual(legacy.length);
    expect(sectionOffenders(ROOT, sections, legacy)).toEqual([]);
  });

  it('the law catches each shape it exists for (synthetic sections through the same check)', () => {
    // a fixed example (not a real file: a real section may be a process section)
    const ok: Section = {
      file: 'an-example.md',
      slug: 'an-example',
      meta: {
        group: 'X',
        options: ['omahaRiverBluffRollIsPriced'],
        guards: ['SecondLookIsNotLive.test.ts'],
      },
      body: '### omahaRiverBluffRollIsPriced example\n\n- Guard: `SecondLookIsNotLive.test.ts`.\n',
    };
    const base = { ...ok, meta: { ...(ok.meta as object) } } as Section;
    const run = (s: Partial<Section>) =>
      sectionOffenders(ROOT, [{ ...base, ...s } as Section], legacy).join('\n');
    expect(sectionOffenders(ROOT, [base], legacy)).toEqual([]);
    expect(run({ file: 'p28-x.md', slug: 'p28-x' })).toMatch(/hand-numbered/);
    expect(run({ body: `### P28. Something\n` })).toMatch(/hand-numbered/);
    expect(run({ meta: { ...base.meta!, guards: [] } })).toMatch(/no guards/);
    expect(run({ meta: { ...base.meta!, guards: ['none'] } })).toMatch(/guards: \[none\]/);
    expect(run({ meta: { ...base.meta!, guards: ['noSuchFile.law.test.ts'] } })).toMatch(
      /resolves to no test/
    );
    expect(run({ meta: { ...base.meta!, options: [] } })).toMatch(/names no option/);
    expect(run({ meta: { ...base.meta!, options: ['omahaNoSuchOptionAtAll'] } })).toMatch(
      /not registered/
    );
    expect(
      sectionOffenders(ROOT, [base, { ...base, file: 'An-Example.md' } as Section], legacy).join(
        '\n'
      )
    ).toMatch(/duplicate id/);
    expect(
      run({
        body: '### omahaRiverBluffRollIsPriced first\n\n### horseCoreEvIsDeterministic second\n',
      })
    ).toMatch(/multiple option-bearing ### headings/);
    expect(
      run({
        body: '### horseCoreEvIsDeterministic unlisted\n',
      })
    ).toMatch(/heading names horseCoreEvIsDeterministic, options does not/);
    expect(
      run({
        body: '### omahaRiverBluffRollIsPriced conflict\n\n||||||| deadbeef\n',
      })
    ).toMatch(/git conflict marker/);
  });

  it('no hard-coded count comes back where the count is derived (SecondLookIsNotLive copy-only writers)', () => {
    const src = readFileSync(join(ROOT, 'server/src/engine/SecondLookIsNotLive.test.ts'), 'utf8');
    expect(src).not.toMatch(/^\s*(noteDecisionRuleReceipt|noteDecisionSource):\s*\[\s*\d+/m);
    expect(src).not.toMatch(/^\s*'const tele = telemetryOn\(opts\);':\s*\[\s*\d+/m);
  });

  it('the index is generated from the directory and not committed', () => {
    const index = RC.renderIndex(ROOT) as string;
    for (const s of sections) expect(index).toContain(`${RC.DIR}/${s.file}`);
    expect(existsSync(join(ROOT, 'docs/HORSE-ROOT-CAUSES-INDEX.md'))).toBe(false);
    expect(existsSync(join(ROOT, RC.DIR, 'INDEX.md'))).toBe(false);
  });

  it('the policy reference index and the authority README point at the method file', () => {
    expect(readFileSync(join(ROOT, 'docs/agent-policy/REFERENCE-INDEX.md'), 'utf8')).toContain(DOC);
    expect(readFileSync(join(ROOT, 'docs/horse-option-authority.d/README.md'), 'utf8')).toContain(
      'HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md'
    );
    expect(existsSync(join(ROOT, RC.DIR, 'README.md'))).toBe(true);
  });

  it('carries no em dash', () => {
    expect(text.includes('—')).toBe(false);
  });
});
