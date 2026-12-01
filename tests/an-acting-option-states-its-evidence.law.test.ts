/**
 * LAW: an option that acts or is staged states its evidence in its status paragraph (2026-12-01, P14).
 *
 * The switch gate (migration 20261201101524) reads ONLY the status paragraph of an authority doc, the first
 * paragraph under the `# ` title, exactly as parseAuthorityDocEvidence does, and refuses an `on` write unless it
 * states "Evidence MET". omahaRiverBluffRollIsPriced went to shadow at audit #251 while that paragraph read
 * "**State: OFF** (dark) ... no switch row" and its "Evidence MET ... as the pair" sat in the second paragraph:
 * the ON write planned for it would have been refused, and no law saw it because the drift law reads only the
 * State token and the committed snapshot had not been refreshed since audit #245.
 *
 * Deterministic: it reads the committed snapshot docs/horse-option-switch-state.json (never the database). It fails
 * when an option with a snapshot row in shadow, on_shadow or on has a doc whose status paragraph states no
 * "Evidence MET" / "Evidence NOT MET", or whose State token says OFF. Docs written before the gate read the status
 * paragraph are a closed list that may only shrink.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AUTHORITY_DOCS_WRITTEN_BEFORE_THE_EVIDENCE_STATUS,
  SWITCH_STATE_FILE,
  findActingAuthorityDocsWithoutEvidence,
  parseAuthorityDocEvidence,
  snapshotFromRows,
} from '../scripts/ops/horse-option-switch-lib.mjs';

const ROOT = resolve(__dirname, '..');
const AUTH_DIR = join(ROOT, 'docs/horse-option-authority.d');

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
  'Repair: put the "Evidence MET ..." / "Evidence NOT MET ..." sentence in the status paragraph (the first paragraph under the # title, no blank line inside it) and make its **State: ...** token match the switch row; refresh the snapshot with node scripts/ops/horse-option-switch.mjs records.';

describe('an option that acts or is staged states its evidence in its status paragraph', () => {
  const snapshot = JSON.parse(readFileSync(join(ROOT, SWITCH_STATE_FILE), 'utf8'));

  it('every doc of a shadow, on_shadow or on option states its evidence and no State OFF', () => {
    const found = findActingAuthorityDocsWithoutEvidence({ snapshot, docs: authorityDocs() });
    const fresh = found.filter(
      (f) => !AUTHORITY_DOCS_WRITTEN_BEFORE_THE_EVIDENCE_STATUS.includes(f.option)
    );
    expect(fresh, `${JSON.stringify(fresh)}. ${REPAIR}`).toEqual([]);
  });

  it('the docs written before the evidence status only leave that list', () => {
    const found = new Set(
      findActingAuthorityDocsWithoutEvidence({ snapshot, docs: authorityDocs() }).map(
        (f) => f.option
      )
    );
    const gone = AUTHORITY_DOCS_WRITTEN_BEFORE_THE_EVIDENCE_STATUS.filter((o) => !found.has(o));
    expect(
      gone,
      'these docs now state their evidence (or no longer act): remove them from the list'
    ).toEqual([]);
    expect([...AUTHORITY_DOCS_WRITTEN_BEFORE_THE_EVIDENCE_STATUS].sort()).toEqual(
      AUTHORITY_DOCS_WRITTEN_BEFORE_THE_EVIDENCE_STATUS
    );
  });

  it('catches the 2026-12-01 case: evidence in the second paragraph, State OFF, row in shadow', () => {
    const snap = snapshotFromRows(
      [
        {
          option: 'rRoll',
          state: 'shadow',
          updated_at: '2026-12-01 16:41:53+00',
          audit_id: 251,
          audit_max: 251,
        },
        {
          option: 'cMath',
          state: 'shadow',
          updated_at: '2026-12-01 08:08:30+00',
          audit_id: 244,
          audit_max: 251,
        },
        {
          option: 'oldOff',
          state: 'off',
          updated_at: '2026-11-20 05:00:00+00',
          audit_id: 100,
          audit_max: 251,
        },
        {
          option: 'onNotMet',
          state: 'on',
          updated_at: '2026-11-28 01:32:18+00',
          audit_id: 212,
          audit_max: 251,
        },
        {
          option: 'onStaleOff',
          state: 'on',
          updated_at: '2026-11-28 01:32:18+00',
          audit_id: 213,
          audit_max: 251,
        },
      ],
      '2026-12-01T19:30:00Z'
    );
    const docs = {
      rRoll:
        '# r\n\n**State: OFF** (dark): no switch row.\n\n**Evidence MET for PLO4 and PLO5 as the pair.**\n',
      cMath:
        '# c\n\n**State: SHADOW since audit #244.** **Evidence MET for PLO4 and PLO5 (2026-11-29).**\n',
      oldOff: '# o\n\nNo claim at all.\n', // off: not judged
      onNotMet: '# n\n\n**State: LIVE ON** since audit #212. Evidence NOT MET for PLO4.\n', // states its evidence
      onStaleOff: '# s\n\n**State: OFF** Evidence MET.\n',
      noRow: '# x\n\nNo claim.\n', // release default: not judged
    };
    expect(findActingAuthorityDocsWithoutEvidence({ snapshot: snap, docs })).toEqual([
      { option: 'onStaleOff', liveState: 'on', evidence: 'met', docStateText: 'OFF' },
      { option: 'rRoll', liveState: 'shadow', evidence: 'none', docStateText: 'OFF' },
    ]);
    // the repaired shape: one status paragraph carrying State and Evidence
    expect(
      parseAuthorityDocEvidence(
        '# r\n\n**State: SHADOW since audit #251.** **Evidence MET for PLO4 and PLO5 as the pair. Alone it is NOT MET.**\n'
      )
    ).toBe('met');
  });
});
