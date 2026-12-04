/**
 * EXPORT AND IMPORT A PLAYER'S NOTES (2026-12-03)
 *
 * Export writes every note the viewer holds as one JSON file, with the
 * opponent's current table name for reading and nothing else about another
 * player. Import validates the file and each row, skips opponents who no
 * longer exist, merges without ever overwriting, and writes only through the
 * one writer.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ db: null as null | import('../support/notesFakeDb').FakeDb }));
vi.mock('../../src/lib/supabase', async () => {
  const { createFakeDb, fakeSupabase } = await import('../support/notesFakeDb');
  fake.db = createFakeDb();
  return { supabase: fakeSupabase(fake.db) };
});
const reporter = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock('../../src/utils/errorReporter', () => reporter);
vi.mock('../../src/utils/playerDisplayName', () => ({
  PLAYER_NAME_COLUMNS: 'username',
  playerDisplayName: (profile?: { username?: string } | null) => profile?.username || 'Player',
}));

import { NOTE_TEXT_MAX, playerNotesService } from '../../src/services/PlayerNotesService';
import {
  NOTES_FILE_FORMAT,
  NOTES_FILE_MAX_ROWS,
  buildNotesExport,
  describeImport,
  importNotes,
  mergeImportedNote,
  notesExportFileName,
  parseNotesFile,
} from '../../src/services/notes/playerNotesTransfer';

const db = () => fake.db!;
const ME = '11111111-1111-4111-8111-111111111111';
const id = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
const file = (notes: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ format: NOTES_FILE_FORMAT, version: 1, exportedAt: 'x', notes, ...extra });
const note = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `note-${String(n).padStart(4, '0')}`,
  user_id: ME,
  target_user_id: id(n),
  notes: `Read ${n}`,
  tags: ['Fish'],
  color_label: 'green',
  created_at: '2026-11-01T12:00:00.000Z',
  updated_at: '2026-11-02T12:00:00.000Z',
  last_seen_at: null,
  ...extra,
});
const noteWrites = () =>
  db().calls.filter((call) => call.table === 'player_notes' && call.op !== 'select');

beforeEach(() => {
  db().reset();
  playerNotesService.clearCache();
  reporter.reportError.mockClear();
});

describe('export', () => {
  it('holds every note the viewer has, the opponent table name, and nothing else of theirs', async () => {
    db().tables.player_notes = [
      note(1, { last_seen_at: '2026-11-20T12:00:00.000Z' }),
      note(2, { notes: null, tags: null, color_label: null }),
      note(3, { user_id: 'someone-else' }),
      note(4, { target_user_id: null }),
    ];
    db().tables.profiles = [
      { id: id(1), username: 'RiverRat', email: 'secret@example.com', full_name: 'A Real Name' },
    ];
    const exported = await buildNotesExport(ME, new Date('2026-12-03T10:00:00.000Z'));
    expect(exported).toEqual({
      format: 'smarter-poker-player-notes',
      version: 1,
      exportedAt: '2026-12-03T10:00:00.000Z',
      notes: [
        {
          targetUserId: id(1),
          name: 'RiverRat',
          text: 'Read 1',
          tags: ['Fish'],
          colorLabel: 'green',
          createdAt: '2026-11-01T12:00:00.000Z',
          updatedAt: '2026-11-02T12:00:00.000Z',
          lastPlayedAt: '2026-11-20T12:00:00.000Z',
        },
        {
          targetUserId: id(2),
          name: 'Player',
          text: '',
          tags: [],
          colorLabel: 'none',
          createdAt: '2026-11-01T12:00:00.000Z',
          updatedAt: '2026-11-02T12:00:00.000Z',
          lastPlayedAt: null,
        },
      ],
    });
    // Only the name columns are ever asked of another player's profile.
    for (const call of db().calls.filter((entry) => entry.table === 'profiles')) {
      expect(call.columns).toBe('id, username');
    }
    expect(JSON.stringify(exported)).not.toContain('secret@example.com');
    expect(JSON.stringify(exported)).not.toContain('A Real Name');
  });

  it('reads a large library in pages and misses nothing', async () => {
    db().tables.player_notes = Array.from({ length: 2300 }, (_, index) => note(index + 1));
    const exported = await buildNotesExport(ME);
    expect(exported.notes).toHaveLength(2300);
    expect(new Set(exported.notes.map((entry) => entry.targetUserId)).size).toBe(2300);
    const pages = db().calls.filter(
      (call) => call.table === 'player_notes' && call.columns?.startsWith('id, target_user_id')
    );
    expect(pages.map((call) => call.limit)).toEqual([1000, 1000, 1000]);
  });

  it('a failed read throws instead of writing a short file', async () => {
    const failure = { message: 'offline' };
    db().fail = (call) => (call.table === 'player_notes' ? failure : null);
    await expect(buildNotesExport(ME)).rejects.toBe(failure);
  });

  it('names the file by the local day', () => {
    expect(notesExportFileName(new Date(2026, 11, 3, 9))).toBe(
      'smarter-poker-player-notes-2026-12-03.json'
    );
  });
});

describe('the file is refused whole', () => {
  it.each([
    ['not json', 'this is not json', 'not_json'],
    ['a list', '[]', 'wrong_format'],
    ['another format', JSON.stringify({ format: 'other', version: 1, notes: [] }), 'wrong_format'],
    ['another version', file([], { version: 2 }), 'wrong_format'],
    ['no notes list', JSON.stringify({ format: NOTES_FILE_FORMAT, version: 1 }), 'wrong_format'],
    [
      'too many rows',
      file(Array.from({ length: NOTES_FILE_MAX_ROWS + 1 }, () => ({}))),
      'too_many_rows',
    ],
  ])('%s', (_label, contents, reason) => {
    expect(parseNotesFile(contents, ME)).toEqual({ ok: false, reason });
  });
});

describe('each row is validated on its own', () => {
  it('keeps the good rows and names why each bad row was refused', () => {
    const parsed = parseNotesFile(
      file([
        {
          targetUserId: id(1).toUpperCase(),
          text: '  Calls Wide  ',
          tags: ['Fish', 'Fish'],
          colorLabel: 'red',
        },
        { targetUserId: id(2), text: 'Colour And Tags Left Out' },
        'not an object',
        { targetUserId: 'villain', text: 'a' },
        { targetUserId: ME, text: 'My Own Seat' },
        { targetUserId: id(3), text: 'a', colorLabel: 'pink' },
        { targetUserId: id(4), text: 'a', tags: ['Donkey'] },
        { targetUserId: id(5), text: 'a', tags: 'Fish' },
        { targetUserId: id(6), text: 'z'.repeat(NOTE_TEXT_MAX + 1) },
        { targetUserId: id(7), text: '   ', tags: [], colorLabel: 'none' },
        { targetUserId: id(1), text: 'A Second Row For The Same Player' },
        { targetUserId: id(8), text: 42 },
      ]),
      ME
    );
    expect(parsed).toEqual({
      ok: true,
      rows: [
        { targetUserId: id(1), text: 'Calls Wide', tags: ['Fish'], colorLabel: 'red' },
        { targetUserId: id(2), text: 'Colour And Tags Left Out', tags: [], colorLabel: 'none' },
      ],
      refused: [
        { index: 2, reason: 'not_an_object' },
        { index: 3, reason: 'bad_player_id' },
        { index: 4, reason: 'own_seat' },
        { index: 5, reason: 'bad_colour' },
        { index: 6, reason: 'bad_tags' },
        { index: 7, reason: 'bad_tags' },
        { index: 8, reason: 'text_too_long' },
        { index: 9, reason: 'blank' },
        { index: 10, reason: 'repeated_player' },
        { index: 11, reason: 'text_too_long' },
      ],
    });
  });
});

describe('the merge never overwrites', () => {
  const incoming = { targetUserId: id(1), text: 'Imported', tags: ['Fish'], colorLabel: 'blue' };
  it('creates when the viewer holds nothing', () => {
    expect(mergeImportedNote(null, incoming)).toEqual({
      action: 'create',
      text: 'Imported',
      tags: ['Fish'],
      colorLabel: 'blue',
    });
  });
  it('adds different text under the existing text, unions the tags, keeps an existing colour', () => {
    expect(
      mergeImportedNote({ text: 'Mine, Newer', tags: ['Tight'], colorLabel: 'red' }, incoming)
    ).toEqual({
      action: 'merge',
      text: 'Mine, Newer\nImported',
      tags: ['Tight', 'Fish'],
      colorLabel: 'red',
    });
  });
  it('takes the imported colour only when the note has none', () => {
    expect(
      mergeImportedNote({ text: 'Imported', tags: ['Fish'], colorLabel: 'none' }, incoming)
    ).toEqual({ action: 'merge', text: 'Imported', tags: ['Fish'], colorLabel: 'blue' });
  });
  it('changes nothing when the note already says it', () => {
    expect(
      mergeImportedNote(
        { text: 'First\nImported\nLast', tags: ['Fish', 'Tight'], colorLabel: 'red' },
        incoming
      )
    ).toEqual({ action: 'unchanged' });
    expect(
      mergeImportedNote(
        { text: 'Mine', tags: [], colorLabel: 'red' },
        { targetUserId: id(1), text: '', tags: [], colorLabel: 'green' }
      )
    ).toEqual({ action: 'unchanged' });
  });
  it('skips rather than trims when the two texts together would pass the cap', () => {
    expect(
      mergeImportedNote(
        { text: 'm'.repeat(NOTE_TEXT_MAX - 3), tags: [], colorLabel: 'none' },
        incoming
      )
    ).toEqual({ action: 'too_long' });
  });
});

describe('import', () => {
  const run = async (rows: unknown[]) => {
    const parsed = parseNotesFile(file(rows), ME);
    if (!parsed.ok) throw new Error('fixture refused');
    return importNotes(ME, parsed);
  };

  it('creates, merges, leaves alone and skips, and reports each', async () => {
    db().tables.player_notes = [
      note(1, { notes: 'Mine', tags: ['Tight'], color_label: 'none' }),
      note(2, { notes: 'Same', tags: ['Fish'], color_label: 'green' }),
    ];
    db().tables.profiles = [{ id: id(1) }, { id: id(2) }, { id: id(3) }];
    const announced: unknown[] = [];
    const stop = playerNotesService.subscribe((change) => announced.push(change));
    const summary = await run([
      { targetUserId: id(1), text: 'Imported', tags: ['Fish'], colorLabel: 'purple' },
      { targetUserId: id(2), text: 'Same', tags: ['Fish'], colorLabel: 'green' },
      { targetUserId: id(3), text: 'Brand New', tags: [], colorLabel: 'red' },
      { targetUserId: id(9), text: 'Player Is Gone', tags: [], colorLabel: 'none' },
      { targetUserId: 'nope', text: 'Bad Row' },
    ]);
    stop();
    expect(summary).toEqual({
      created: 1,
      merged: 1,
      unchanged: 1,
      invalid: 1,
      missingPlayer: 1,
      tooLong: 0,
      failed: 0,
    });
    const byTarget = new Map(db().tables.player_notes.map((row) => [row.target_user_id, row]));
    expect(byTarget.get(id(1))).toMatchObject({
      notes: 'Mine\nImported',
      tags: ['Tight', 'Fish'],
      color_label: 'purple',
    });
    expect(byTarget.get(id(2))).toMatchObject({
      notes: 'Same',
      updated_at: '2026-11-02T12:00:00.000Z',
    });
    expect(byTarget.get(id(3))).toMatchObject({ notes: 'Brand New', color_label: 'red' });
    expect(byTarget.has(id(9))).toBe(false);
    // Two writes, both the one writer's upsert, each announced after it landed.
    expect(noteWrites().map((call) => call.op)).toEqual(['upsert', 'upsert']);
    expect(announced).toEqual([
      { userId: ME, targetUserId: id(1), hasNote: true, colorLabel: 'purple' },
      { userId: ME, targetUserId: id(3), hasNote: true, colorLabel: 'red' },
    ]);
    expect(describeImport(summary)).toBe('2 Notes Imported, 1 Already Up To Date, 2 Skipped.');
  });

  it('writes nothing at all when it cannot check who still exists or what is held', async () => {
    db().tables.profiles = [{ id: id(1) }];
    const failure = { message: 'offline' };
    db().fail = (call) => (call.table === 'profiles' ? failure : null);
    await expect(run([{ targetUserId: id(1), text: 'a' }])).rejects.toBe(failure);
    db().fail = (call) => (call.table === 'player_notes' && call.op === 'select' ? failure : null);
    await expect(run([{ targetUserId: id(1), text: 'a' }])).rejects.toBe(failure);
    expect(noteWrites()).toEqual([]);
  });

  it('a row the database refuses is counted, reported once, and the rest still land', async () => {
    db().tables.profiles = [{ id: id(1) }, { id: id(2) }, { id: id(3) }];
    db().fail = (call) =>
      call.op === 'upsert' &&
      [id(1), id(2)].includes((call.payload as { target_user_id: string }).target_user_id)
        ? { message: 'refused' }
        : null;
    const summary = await run([
      { targetUserId: id(1), text: 'a' },
      { targetUserId: id(2), text: 'b' },
      { targetUserId: id(3), text: 'c' },
    ]);
    expect(summary).toMatchObject({ created: 1, failed: 2 });
    expect(reporter.reportError).toHaveBeenCalledTimes(1);
    expect(db().tables.player_notes.map((row) => row.notes)).toEqual(['c']);
    expect(describeImport(summary)).toBe('1 Note Imported, 2 Skipped.');
  });

  it('holds no write of its own: the only writer it names is the notes service', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/services/notes/playerNotesTransfer.ts'),
      'utf8'
    );
    expect(source).not.toMatch(/\.(?:insert|update|upsert|delete)\(/);
    expect(source).toContain('await playerNotesService.saveNote(userId, row.targetUserId, {');
  });
});
