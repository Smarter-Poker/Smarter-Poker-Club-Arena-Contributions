/**
 * LAW (opponentRecordIsOnePerPlayer, lane SEATJOIN 2026-12-05): an opponent is read from his ONE record, keyed by
 * the player alone, and the read never waits on a database.
 *
 * Owner Dec 3: "Horses have a shared memory, and should be picked up from the very first hand". The defect class
 * (l14-seatjoin/A-TRACE.md): a record filed by table size, game, speed or decision worker makes a new context a
 * stranger; a record read through a database call from the decision path makes the first decision wait or go cold.
 * This law scans the record's decision path and fails if either comes back. Mutation-checked: the scanner is run on
 * mutated copies of the real source and must flag each.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
/** The body of one top-level function or method, from its declaration to the next declaration at its indent. */
function body(text: string, head: string): string {
  const i = text.indexOf(head);
  if (i < 0) throw new Error(`missing ${head}`);
  const rest = text.slice(i + head.length);
  const indent = /^(\s*)/.exec(text.slice(text.lastIndexOf('\n', i) + 1))![1]!;
  const end = rest.search(
    new RegExp(`\\n${indent}(?:export |private |static |async |[a-zA-Z]+\\()`)
  );
  return head + (end < 0 ? rest : rest.slice(0, end));
}
const DB_OR_WAIT =
  /\bawait\b|\basync\b|\bsupabase\b|\.rpc\(|\bfetch\(|deps\.(read|recent|handsPage)\b|\.then\(/;
const CONTEXT_KEY =
  /\btableId\b|\btable_id\b|\bseatId\b|\bshard\b|\bworkerId\b|\bhostTableId\b|\bfence\b/;

const store = src('../../services/OpponentHudStore.ts');
const DECISION_PATH: [string, string][] = [
  ['opponentRecordSnapshotField', body(store, 'export function opponentRecordSnapshotField(')],
  ['recordPacketFor', body(store, '  recordPacketFor(input: {')],
  ['OpponentRecordRead.ts', src('./OpponentRecordRead.ts')],
  ['OpponentRecordSections.ts', src('./OpponentRecordSections.ts')],
];

describe('LAW: an opponent is read from his one record, keyed by the player alone, without waiting', () => {
  it('the record decision path makes no database call and never waits (decide never awaits a read)', () => {
    for (const [name, text] of DECISION_PATH) expect(DB_OR_WAIT.test(text), name).toBe(false);
  });
  it('no record key or read is filed by table, seat, shard, worker or decision fence', () => {
    for (const [name, text] of DECISION_PATH) expect(CONTEXT_KEY.test(text), name).toBe(false);
    // the store's record cache key is the player, his families' watermarks and the decision context only
    const k =
      /const k = `rec\|\$\{u\}\|\$\{marks\}\|\$\{ctx\.family\}\|\$\{ctx\.mode\}\|\$\{ctx\.size\}\|\$\{ctx\.speed\}\|\$\{constants\.version\}`;/;
    expect(k.test(store)).toBe(true);
  });
  it('MUTATION: the scanner flags an awaited read and a table-keyed record in the real source', () => {
    const [, packet] = DECISION_PATH[1]!;
    expect(
      DB_OR_WAIT.test(
        packet.replace('try {', 'try { await this.deps.read([], "plo5", undefined as never);')
      )
    ).toBe(true);
    const [, sections] = DECISION_PATH[3]!;
    expect(
      CONTEXT_KEY.test(
        sections.replace(
          'const k = recordCtxKey(ctx);',
          'const k = `${tableId}|` + recordCtxKey(ctx);'
        )
      )
    ).toBe(true);
  });
  it('every family is loaded at sit while the record is on (a first hand of a new game reads the others)', () => {
    const warm = body(store, 'export function warmOpponentHudSeats(');
    expect(warm).toMatch(/shared\.recordOn\(\)\)\s*\n\s*for \(const other of HUD_FAMILIES\)/);
    // MUTATION: loading only the table's family would remove this loop
    expect(
      /for \(const other of HUD_FAMILIES\)/.test(
        warm.replace(/for \(const other of HUD_FAMILIES\)[^\n]*\n/, '')
      )
    ).toBe(false);
  });
});
