/**
 * THE ONE WRITER (2026-12-03)
 *
 * Until this date a note was written from three places with three sets of
 * rules. Every write now goes through playerNotesService: saveNote,
 * setNoteColor, appendNoteLine, clearNote, deleteNote. These cases pin the
 * rules they share, against an in-memory table:
 *  - a blank note is removed, never stored;
 *  - a failed read is never "no note";
 *  - text is capped and the colour must be a known label (default none);
 *  - updated_at moves only when the note's content changed;
 *  - the cache is replaced and subscribers are told only after the database
 *    has confirmed, and never on a failure;
 * and that nothing else in the client writes the table.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ db: null as null | import('../support/notesFakeDb').FakeDb }));
vi.mock('../../src/lib/supabase', async () => {
  const { createFakeDb, fakeSupabase } = await import('../support/notesFakeDb');
  fake.db = createFakeDb();
  return { supabase: fakeSupabase(fake.db) };
});

import {
  NOTE_TEXT_MAX,
  PlayerNoteRuleError,
  playerNoteFailureStage,
  playerNotesService,
  type PlayerNoteChange,
} from '../../src/services/PlayerNotesService';

const db = () => fake.db!;
const rows = () => db().tables.player_notes ?? [];
const writes = () => db().calls.filter((call) => call.op !== 'select');
const changes: PlayerNoteChange[] = [];
let unsubscribe = () => {};

const seed = (extra: Record<string, unknown> = {}) => {
  db().tables.player_notes = [
    {
      id: 'note-1',
      user_id: 'me',
      target_user_id: 'villain',
      notes: 'Folds To Pressure',
      tags: ['Tight'],
      color_label: 'red',
      created_at: '2026-11-27T12:00:00.000Z',
      updated_at: '2026-11-27T12:00:00.000Z',
      last_seen_at: null,
      ...extra,
    },
  ];
};

beforeEach(() => {
  db().reset();
  playerNotesService.clearCache();
  changes.length = 0;
  unsubscribe = playerNotesService.subscribe((change) => changes.push(change));
});
afterEach(() => unsubscribe());

describe('saveNote', () => {
  it('creates a note with the colour none by default, then tells subscribers', async () => {
    const result = await playerNotesService.saveNote('me', 'villain', {
      text: '  Calls Too Wide  ',
      tags: ['Fish', 'Fish', ' '],
      colorLabel: '',
    });
    expect(result).toEqual({
      hasNote: true,
      colorLabel: 'none',
      text: 'Calls Too Wide',
      tags: ['Fish'],
    });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      user_id: 'me',
      target_user_id: 'villain',
      notes: 'Calls Too Wide',
      tags: ['Fish'],
      color_label: 'none',
    });
    expect(changes).toEqual([
      { userId: 'me', targetUserId: 'villain', hasNote: true, colorLabel: 'none' },
    ]);
  });

  it('lands on the same row for the same opponent: one upsert on the unique pair', async () => {
    seed();
    await playerNotesService.saveNote('me', 'villain', {
      text: 'New Read',
      tags: [],
      colorLabel: 'green',
    });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ id: 'note-1', notes: 'New Read', color_label: 'green' });
    expect(writes().map((call) => call.op)).toEqual(['upsert']);
    expect(rows()[0].updated_at).not.toBe('2026-11-27T12:00:00.000Z');
  });

  it('writes nothing when the draft is what is stored: updated_at does not move', async () => {
    seed();
    const result = await playerNotesService.saveNote('me', 'villain', {
      text: 'Folds To Pressure',
      tags: ['Tight'],
      colorLabel: 'red',
    });
    expect(result.hasNote).toBe(true);
    expect(writes()).toEqual([]);
    expect(rows()[0].updated_at).toBe('2026-11-27T12:00:00.000Z');
    expect(changes).toEqual([]);
  });

  it('a draft with no text, no tags and no colour removes the note instead of storing a blank', async () => {
    seed();
    const result = await playerNotesService.saveNote('me', 'villain', {
      text: '   ',
      tags: [],
      colorLabel: 'none',
    });
    expect(result.hasNote).toBe(false);
    expect(rows()).toEqual([]);
    expect(writes().map((call) => call.op)).toEqual(['delete']);
    expect(changes).toEqual([{ userId: 'me', targetUserId: 'villain', hasNote: false }]);
  });

  it('refuses text over the cap, an unknown colour and the viewer as the opponent, before any query', async () => {
    await expect(
      playerNotesService.saveNote('me', 'villain', {
        text: 'x'.repeat(NOTE_TEXT_MAX + 1),
        tags: [],
        colorLabel: 'none',
      })
    ).rejects.toMatchObject({ code: 'too_long' });
    await expect(
      playerNotesService.saveNote('me', 'villain', { text: 'a', tags: [], colorLabel: 'pink' })
    ).rejects.toMatchObject({ code: 'bad_colour' });
    await expect(
      playerNotesService.saveNote('me', 'me', { text: 'a', tags: [], colorLabel: 'none' })
    ).rejects.toBeInstanceOf(PlayerNoteRuleError);
    await expect(
      playerNotesService.saveNote('me', '', { text: 'a', tags: [], colorLabel: 'none' })
    ).rejects.toMatchObject({ code: 'bad_target' });
    expect(db().calls).toEqual([]);
    expect(changes).toEqual([]);
  });

  it('accepts text exactly at the cap', async () => {
    const text = 'y'.repeat(NOTE_TEXT_MAX);
    await playerNotesService.saveNote('me', 'villain', { text, tags: [], colorLabel: 'none' });
    expect(rows()[0].notes).toBe(text);
  });

  it('a failed read is not "no note": nothing is written or announced', async () => {
    seed();
    const failure = { message: 'offline' };
    db().fail = (call) => (call.op === 'select' ? failure : null);
    const attempt = playerNotesService.saveNote('me', 'villain', {
      text: 'Other',
      tags: [],
      colorLabel: 'none',
    });
    await expect(attempt).rejects.toBe(failure);
    expect(playerNoteFailureStage(failure)).toBe('read');
    expect(writes()).toEqual([]);
    expect(rows()[0].notes).toBe('Folds To Pressure');
    expect(changes).toEqual([]);
  });

  it('a refused write announces nothing and leaves the cache alone', async () => {
    seed();
    const cached = await playerNotesService.getNote('me', 'villain');
    const failure = { message: 'refused' };
    db().fail = (call) => (call.op === 'upsert' ? failure : null);
    await expect(
      playerNotesService.saveNote('me', 'villain', { text: 'Other', tags: [], colorLabel: 'red' })
    ).rejects.toBe(failure);
    expect(playerNoteFailureStage(failure)).toBe('upsert');
    expect(changes).toEqual([]);
    expect(await playerNotesService.getNote('me', 'villain')).toBe(cached);
  });

  it('replaces the cache with what was confirmed, so the next read needs no query', async () => {
    seed();
    await playerNotesService.getNote('me', 'villain');
    await playerNotesService.saveNote('me', 'villain', {
      text: 'Now Bluffs Rivers',
      tags: ['Bluffs'],
      colorLabel: 'purple',
    });
    const before = db().calls.length;
    const note = await playerNotesService.getNote('me', 'villain');
    expect(db().calls.length).toBe(before);
    expect(note).toMatchObject({ note: 'Now Bluffs Rivers', color: '#a855f7', tags: ['Bluffs'] });
  });
});

describe('appendNoteLine', () => {
  it('creates the note with the line when none exists', async () => {
    const result = await playerNotesService.appendNoteLine('me', 'villain', 'Dec 3: Bluffs Rivers');
    expect(result).toMatchObject({
      added: true,
      hasNote: true,
      text: 'Dec 3: Bluffs Rivers',
      colorLabel: 'none',
    });
    expect(writes().map((call) => [call.op, call.payload])).toEqual([
      [
        'insert',
        {
          user_id: 'me',
          target_user_id: 'villain',
          notes: 'Dec 3: Bluffs Rivers',
          color_label: 'none',
          tags: [],
        },
      ],
    ]);
    expect(changes).toEqual([
      { userId: 'me', targetUserId: 'villain', hasNote: true, colorLabel: 'none' },
    ]);
  });

  it('adds the line under the text and writes only the text and updated_at', async () => {
    seed({ notes: 'Folds To Pressure\n' });
    const result = await playerNotesService.appendNoteLine('me', 'villain', 'Dec 3: Bluffs Rivers');
    expect(result.text).toBe('Folds To Pressure\nDec 3: Bluffs Rivers');
    expect(result.tags).toEqual(['Tight']);
    expect(result.colorLabel).toBe('red');
    const [write] = writes();
    expect(write.op).toBe('update');
    expect(Object.keys(write.payload as object).sort()).toEqual(['notes', 'updated_at']);
    expect(rows()[0]).toMatchObject({ tags: ['Tight'], color_label: 'red' });
  });

  it('writes nothing when the line is already the last line', async () => {
    seed({ notes: 'Folds To Pressure\nDec 3: Bluffs Rivers' });
    const result = await playerNotesService.appendNoteLine('me', 'villain', 'Dec 3: Bluffs Rivers');
    expect(result.added).toBe(false);
    expect(writes()).toEqual([]);
    expect(changes).toEqual([]);
    // The same read on another day, or after a different line, is added.
    await playerNotesService.appendNoteLine('me', 'villain', 'Dec 4: Bluffs Rivers');
    expect(rows()[0].notes).toBe('Folds To Pressure\nDec 3: Bluffs Rivers\nDec 4: Bluffs Rivers');
  });

  it('refuses a line that would pass the cap, and a failed read, without writing', async () => {
    seed({ notes: 'z'.repeat(NOTE_TEXT_MAX - 5) });
    await expect(
      playerNotesService.appendNoteLine('me', 'villain', 'Dec 3: Bluffs Rivers')
    ).rejects.toMatchObject({ code: 'too_long' });
    db().fail = (call) => (call.op === 'select' ? { message: 'offline' } : null);
    await expect(playerNotesService.appendNoteLine('me', 'villain', 'Short')).rejects.toEqual({
      message: 'offline',
    });
    expect(writes()).toEqual([]);
    expect(changes).toEqual([]);
  });
});

describe('clearNote and deleteNote', () => {
  it('both remove only the viewer own row on that opponent and announce it', async () => {
    seed();
    db().tables.player_notes.push(
      {
        id: 'other-1',
        user_id: 'somebody',
        target_user_id: 'villain',
        notes: 'Theirs',
        tags: [],
        color_label: 'none',
      },
      {
        id: 'note-2',
        user_id: 'me',
        target_user_id: 'another',
        notes: 'Mine',
        tags: [],
        color_label: 'none',
      }
    );
    await playerNotesService.clearNote('me', 'villain');
    expect(rows().map((row) => row.id)).toEqual(['other-1', 'note-2']);
    await playerNotesService.deleteNote('me', 'another');
    expect(rows().map((row) => row.id)).toEqual(['other-1']);
    expect(changes).toEqual([
      { userId: 'me', targetUserId: 'villain', hasNote: false },
      { userId: 'me', targetUserId: 'another', hasNote: false },
    ]);
  });

  it('a refused delete announces nothing', async () => {
    seed();
    const failure = { message: 'refused' };
    db().fail = (call) => (call.op === 'delete' ? failure : null);
    await expect(playerNotesService.deleteNote('me', 'villain')).rejects.toBe(failure);
    expect(playerNoteFailureStage(failure)).toBe('delete');
    expect(changes).toEqual([]);
    expect(rows()).toHaveLength(1);
  });
});

describe('nothing else writes player_notes', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) files.push(path);
    }
  };
  walk(join(process.cwd(), 'src'));

  it('the only file that writes a note is the notes service; the seen stamp writes one column', () => {
    /* A statement that names the table and then writes it, however the chain
       is wrapped. Reads are free to live where they are used. */
    const writer = /from\(\s*['"]player_notes['"]\s*\)\s*\.(?:insert|update|upsert|delete)\(/;
    const offenders = files.filter((path) => writer.test(readFileSync(path, 'utf8')));
    expect(offenders.map((path) => path.replace(`${process.cwd()}/`, '')).sort()).toEqual([
      'src/services/PlayerNotesService.ts',
      'src/services/playerNoteLastSeen.ts',
    ]);
    /* The one other statement is the table's "last played" stamp: one column
       that is not part of what a note says, on the owner's own row. It must
       never grow into a second writer of a note's text, tags or colour. */
    const stamp = readFileSync(join(process.cwd(), 'src/services/playerNoteLastSeen.ts'), 'utf8');
    expect(stamp.match(/\.(?:insert|update|upsert|delete)\(/g)).toEqual(['.update(']);
    expect(stamp).toContain('.update({ last_seen_at: seenAtIso })');
  });

  it('the editor, the library and the opponent menu call the writer', () => {
    const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
    const panel = read('src/components/gameplay/PlayerNotesPanel.tsx');
    expect(panel).toContain('await playerNotesService.saveNote(requestedUserId, targetUserId, {');
    expect(panel).toContain('await playerNotesService.clearNote(requestedUserId, targetUserId);');
    expect(panel).toContain(
      'await playerNotesService.deleteNote(requestedUserId, removed.targetUserId);'
    );
    expect(read('src/services/playerNoteQuickTag.ts')).toContain(
      'playerNotesService.setNoteColor('
    );
    expect(read('src/services/notes/playerNotesTransfer.ts')).toContain(
      'await playerNotesService.saveNote(userId, row.targetUserId, {'
    );
  });
});
