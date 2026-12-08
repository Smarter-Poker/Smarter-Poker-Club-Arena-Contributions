/**
 * LAW: code changed after the grade => the evidence is stale (PLO lead-16 worker holdem-regrade, 2026-12-08;
 * docs/horse-root-causes.d/an-option-was-regraded-by-nobody-after-its-code-changed.md).
 *
 * holdemPremiumFourBetIsOneSize and horseSlowplayIsPriced were graded on 2026-12-05. #12873 (2026-12-07) changed the
 * decision code of both, their authority docs kept saying "Evidence MET", and both were switched on on 2026-12-08.
 * Nothing compared the code a doc's grade ran on with the code in the tree.
 *
 * An authority doc whose status paragraph says "Evidence MET" now names its graded source on one line
 * (`- Graded-Code: sha256 <hash>; files <path>[#<region>], ...; graded <date> on <commit>`,
 * scripts/ops/horse-option-graded-code-lib.mjs). This law recomputes the hash from the tree. When the graded source
 * has changed and the doc still says MET, the build fails: re-grade and write the new line, or say NOT MET.
 * Docs that said MET before the line existed are a closed list (docs/horse-option-graded-code-unpinned.json) that
 * may only shrink; a new or re-graded MET doc must carry the line.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseAuthorityDocEvidence } from '../scripts/ops/horse-option-switch-lib.mjs';
import {
  GRADED_CODE_UNPINNED_FILE,
  gradedCodeHash,
  gradedCodeStatus,
  gradedItemText,
  normaliseGradedSource,
  parseGradedCode,
  repoReader,
} from '../scripts/ops/horse-option-graded-code-lib.mjs';

const ROOT = resolve(__dirname, '..');
const AUTH_DIR = join(ROOT, 'docs/horse-option-authority.d');
/** The size of the closed list when the law was written (2026-12-08). NEVER raise it. */
const UNPINNED_CEILING = 28;

function authorityDocs(): Record<string, string> {
  const docs: Record<string, string> = {};
  for (const f of readdirSync(AUTH_DIR)) {
    if (!f.endsWith('.md')) continue;
    const name = f.slice(0, -3);
    if (name.includes('.')) continue; // <option>.UNREGISTERED.md and other suffixed files are not live docs
    docs[name] = readFileSync(join(AUTH_DIR, f), 'utf8');
  }
  return docs;
}

const REPAIR =
  'Repair: re-grade the option on this code (bars written and hashed first, one grade) and replace the line with the output of `node scripts/ops/horse-option-graded-code.mjs <files>`, or change the status paragraph to "Evidence NOT MET". Never edit the hash by hand without a grade.';

describe('an authority doc grade is not older than its code', () => {
  const docs = authorityDocs();
  const unpinned = JSON.parse(readFileSync(join(ROOT, GRADED_CODE_UNPINNED_FILE), 'utf8')) as {
    schema: string;
    unpinned: Record<string, string>;
  };
  const read = repoReader(ROOT);
  const status = Object.fromEntries(
    Object.entries(docs).map(([option, text]) => [
      option,
      gradedCodeStatus({ evidence: parseAuthorityDocEvidence(text), text, read }),
    ])
  );

  it('no doc says Evidence MET while its graded source differs from the tree', () => {
    const stale = Object.entries(status)
      .filter(([, s]) => s.status === 'stale')
      .map(([option, s]) => `${option}: ${(s as { why: string }).why}`);
    expect(stale, `${stale.join('\n')}\n${REPAIR}`).toEqual([]);
  });

  it('every doc that says Evidence MET carries a Graded-Code line, or is on the closed list', () => {
    const missing = Object.entries(status)
      .filter(([option, s]) => s.status === 'unpinned' && !(option in unpinned.unpinned))
      .map(([option]) => option);
    expect(
      missing,
      `these docs say Evidence MET and name no graded source: ${missing.join(', ')}. Add the line printed by node scripts/ops/horse-option-graded-code.mjs <files> (the option's decision module(s) and marked call-site regions). The closed list is not for new docs.`
    ).toEqual([]);
  });

  it('the closed list only shrinks', () => {
    expect(unpinned.schema).toBe('horse-option-graded-code-unpinned/v1');
    const names = Object.keys(unpinned.unpinned);
    expect(names).toEqual([...names].sort());
    const gone = names.filter((o) => status[o]?.status !== 'unpinned');
    expect(
      gone,
      'these docs no longer say Evidence MET without a Graded-Code line (pinned, NOT MET or removed): remove them from the list'
    ).toEqual([]);
    for (const [option, reason] of Object.entries(unpinned.unpinned))
      expect(String(reason).length, option).toBeGreaterThan(20);
    expect(names.length).toBeLessThanOrEqual(UNPINNED_CEILING);
  });

  describe('the check itself', () => {
    const files: Record<string, string> = {
      'a.ts': [
        '// a comment',
        'export const x = 1;',
        '',
        '  // graded-region:site:begin',
        '  if (opts.o === true) act();',
        '  // graded-region:site:end',
        'export const y = 2;',
      ].join('\n'),
    };
    const reader =
      (over: Record<string, string> = {}) =>
      (p: string) => {
        const t = { ...files, ...over }[p];
        if (t === undefined) throw new Error(`no such file ${p}`);
        return t;
      };
    const lineFor = (items: string[], r = reader()) =>
      `- Graded-Code: sha256 ${gradedCodeHash(items, r)}; files ${items.join(', ')}; graded 2026-12-08 on 0123456789ab`;

    it('a MET doc whose graded file changed is stale; a comment or blank-line edit is not', () => {
      const text = `# o\n\n**State: OFF** Evidence MET.\n\n${lineFor(['a.ts'])}\n`;
      expect(gradedCodeStatus({ evidence: 'met', text, read: reader() }).status).toBe('pinned');
      const commentOnly = files['a.ts'].replace('// a comment', '// another comment\n\n');
      expect(
        gradedCodeStatus({ evidence: 'met', text, read: reader({ 'a.ts': commentOnly }) }).status
      ).toBe('pinned');
      const changed = files['a.ts'].replace('x = 1', 'x = 2');
      const s = gradedCodeStatus({ evidence: 'met', text, read: reader({ 'a.ts': changed }) });
      expect(s.status).toBe('stale');
      expect((s as { why: string }).why).toContain('changed after the grade');
    });

    it('a region item sees a change inside the region and none outside it', () => {
      const text = `# o\n\nEvidence MET.\n\n${lineFor(['a.ts#site'])}\n`;
      const outside = files['a.ts'].replace('y = 2', 'y = 3');
      expect(
        gradedCodeStatus({ evidence: 'met', text, read: reader({ 'a.ts': outside }) }).status
      ).toBe('pinned');
      const inside = files['a.ts'].replace('act();', 'actTwice();');
      expect(
        gradedCodeStatus({ evidence: 'met', text, read: reader({ 'a.ts': inside }) }).status
      ).toBe('stale');
      const unmarked = files['a.ts'].replace('  // graded-region:site:end\n', '');
      expect(
        gradedCodeStatus({ evidence: 'met', text, read: reader({ 'a.ts': unmarked }) }).status
      ).toBe('stale');
      expect(gradedItemText('a.ts#site', reader())).toBe('if (opts.o === true) act();');
    });

    it('a deleted file, a malformed line and a missing line are never a pass', () => {
      const text = `# o\n\nEvidence MET.\n\n${lineFor(['a.ts'])}\n`;
      expect(
        gradedCodeStatus({
          evidence: 'met',
          text,
          read: () => {
            throw new Error('gone');
          },
        }).status
      ).toBe('stale');
      expect(
        gradedCodeStatus({
          evidence: 'met',
          text: '# o\n\nEvidence MET.\n\n- Graded-Code: trust me\n',
          read: reader(),
        }).status
      ).toBe('stale');
      expect(
        gradedCodeStatus({ evidence: 'met', text: '# o\n\nEvidence MET.\n', read: reader() }).status
      ).toBe('unpinned');
      expect(gradedCodeStatus({ evidence: 'not_met', text, read: reader() }).status).toBe(
        'not_claimed'
      );
      expect(parseGradedCode(text)?.items).toEqual(['a.ts']);
      expect(normaliseGradedSource(' a \n\n // c\n b ')).toBe('a\nb');
    });
  });
});
