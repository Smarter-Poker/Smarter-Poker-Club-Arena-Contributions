/**
 * THE RECORD KEY LAW, static half (docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "The Record Key Class Of Bug").
 *
 * A bettor's own record and the people share it is compared with must be named by one key (HorseRecordKey.ts). This
 * law fails when engine source reads or writes a record cell, or compares a record with people, outside that key:
 *   1. no engine source but HorseOmahaBetRead.ts calls the old positional readers (omahaBetReadOwnCellOf /
 *      omahaBetReadOwnCheckedCellOf): a reader builds omahaOwnRecordKeyOf and reads omahaOwnRecordOf;
 *   2. inside HorseOmahaBetRead.ts a cell family (cells, cells2, cellsX, cellR and their clocks) is touched only by the
 *      one accessor (familyOf, seenAt, raiseCellOf) and the whole-row sum of the long layer (rowGet);
 *   3. the record-versus-people ratio arithmetic (OMAHA_PEOPLE_PRIOR_RECORD_BETS) lives only in the one ratio function,
 *      which takes a KeyedReference (its key is the reference's measurement key);
 *   4. no engine source but HorseRecordKey.ts makes a RecordKey by a cast;
 *   5. every reader that hands a record to a price builds its key with omahaOwnRecordKeyOf (no bare count pair).
 * The runtime half is aRecordReaderKeyHasAWriter.law.test.ts; the unit half aRecordKeyRefusesMixedUnits.test.ts.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = __dirname;
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.ts$/.test(n) && !/\.test\.ts$/.test(n) && !/test-support\.ts$/.test(n)) out.push(p);
  }
  return out;
}
/** Source without comments (line and block), so a word in a comment never counts. */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/.*$/gm, '');
}
const files = sources(ROOT).map((p) => ({
  rel: relative(ROOT, p),
  src: code(readFileSync(p, 'utf8')),
}));

/** The top-level declaration each line of a source belongs to (function / const name at column 0). */
function ownerOfLines(src: string): string[] {
  const owners: string[] = [];
  let cur = '(top)';
  for (const line of src.split('\n')) {
    const m =
      /^(?:export\s+)?(?:async\s+)?(?:function\s+([A-Za-z0-9_]+)|const\s+([A-Za-z0-9_]+)|interface\s+([A-Za-z0-9_]+)|type\s+([A-Za-z0-9_]+))/.exec(
        line
      );
    if (m) cur = m[1] ?? m[2] ?? m[3] ?? m[4] ?? cur;
    owners.push(cur);
  }
  return owners;
}

export function recordKeyStaticViolations(
  fs: ReadonlyArray<{ rel: string; src: string }>
): string[] {
  const bad: string[] = [];
  for (const f of fs) {
    // 1. the old positional readers
    if (f.rel !== 'HorseOmahaBetRead.ts' && /\bomahaBetReadOwn(?:Checked)?CellOf\s*\(/.test(f.src))
      bad.push(
        `${f.rel}: reads a record with a positional reader, not omahaOwnRecordKeyOf + omahaOwnRecordOf`
      );
    // 3. the ratio arithmetic
    if (
      f.rel !== 'HorseOmahaFacingBetPeoplePrior.ts' &&
      /\bOMAHA_PEOPLE_PRIOR_RECORD_BETS\b/.test(f.src)
    )
      bad.push(
        `${f.rel}: record-versus-people ratio arithmetic outside omahaPeoplePriorRecordRatio`
      );
    // 4. a key made by a cast
    if (f.rel !== 'HorseRecordKey.ts' && /\bas\s+RecordKey\b/.test(f.src))
      bad.push(`${f.rel}: makes a RecordKey by a cast, not recordKeyOf`);
  }
  // 2. the cell accessor
  const br = fs.find((f) => f.rel === 'HorseOmahaBetRead.ts');
  if (!br) bad.push('HorseOmahaBetRead.ts: not found');
  else {
    const owners = ownerOfLines(br.src);
    const allowed = new Set(['familyOf', 'seenAt', 'raiseCellOf', 'rowGet', 'Row', 'emptyRow']);
    br.src.split('\n').forEach((line, i) => {
      if (
        /\.(?:cells|cells2|cellsX|cellR|seen2|seenX|seenR)\b/.test(line) &&
        !allowed.has(owners[i]!)
      )
        bad.push(
          `HorseOmahaBetRead.ts:${i + 1} (${owners[i]}): touches a cell family outside the one accessor`
        );
    });
  }
  // 3b. the one ratio function takes a keyed reference
  const pp = fs.find((f) => f.rel === 'HorseOmahaFacingBetPeoplePrior.ts');
  if (
    !pp ||
    !/export function omahaPeoplePriorRecordRatio\(\s*rec:[^,]+,\s*ref: KeyedReference/.test(pp.src)
  )
    bad.push(
      'HorseOmahaFacingBetPeoplePrior.ts: omahaPeoplePriorRecordRatio does not take a KeyedReference'
    );
  const ratioUses = (pp?.src.match(/\bOMAHA_PEOPLE_PRIOR_RECORD_BETS\b/g) ?? []).length;
  // the definition and the one formula (numerator and denominator)
  if (ratioUses !== 3)
    bad.push(
      `HorseOmahaFacingBetPeoplePrior.ts: OMAHA_PEOPLE_PRIOR_RECORD_BETS used ${ratioUses} times (definition + one formula = 3)`
    );
  // 5. readers in the engine build their record keys with the one key function
  for (const f of fs) {
    if (f.rel === 'HorseOmahaBetRead.ts') continue;
    const reads = f.src.match(/\bomahaOwnRecordOf\s*\(/g)?.length ?? 0;
    const keys = f.src.match(/\bomahaOwnRecordKeyOf\s*\(/g)?.length ?? 0;
    if (reads !== keys)
      bad.push(`${f.rel}: ${reads} record reads but ${keys} keys built with omahaOwnRecordKeyOf`);
  }
  return bad;
}

describe('aRecordReadOrWriteUsesTheSharedKey: every record read, write and comparison goes through one key', () => {
  it('engine source today has no record read, write or ratio outside the shared key', () => {
    expect(recordKeyStaticViolations(files)).toEqual([]);
  });

  it('the readers of the served prices read through the key (the call sites exist)', () => {
    const logic = files.find((f) => f.rel === 'HorseLogic.ts')!.src;
    expect((logic.match(/\bomahaOwnRecordOf\s*\(/g) ?? []).length).toBeGreaterThanOrEqual(9);
  });

  it('the law bites: each bypass a later change could write is caught', () => {
    const base = files.map((f) => ({ ...f }));
    const withEdit = (rel: string, add: string) =>
      recordKeyStaticViolations(base.map((f) => (f.rel === rel ? { ...f, src: f.src + add } : f)));
    expect(withEdit('HorseLogic.ts', '\nomahaBetReadOwnCellOf(u, v, s, p, false);')).not.toEqual(
      []
    );
    expect(
      withEdit(
        'HorseOmahaTurnLinePeoplePrior.ts',
        '\nconst r = OMAHA_PEOPLE_PRIOR_RECORD_BETS * 2;'
      )
    ).not.toEqual([]);
    expect(withEdit('HorseLogic.ts', '\nconst k = {} as RecordKey;')).not.toEqual([]);
    expect(
      withEdit('HorseOmahaBetRead.ts', '\nfunction sneaky(r: Row) { return r.cells2.turn.big; }')
    ).not.toEqual([]);
    expect(withEdit('HorseLogic.ts', '\nomahaOwnRecordOf(u, someKey);')).not.toEqual([]);
  });
});
