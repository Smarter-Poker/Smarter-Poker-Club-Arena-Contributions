/**
 * ONE-TAP READS, THE WRITER'S SIDE (2026-12-03)
 *
 * A read tapped in the opponent menu becomes a dated line in the note. The
 * date is the player's own calendar day, the same read tapped twice in one
 * day is written once, and a failure is reported here once (the menu may not
 * report).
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

import { NOTE_TEXT_MAX, playerNotesService } from '../../src/services/PlayerNotesService';
import {
  QUICK_READS,
  addQuickRead,
  quickReadLine,
} from '../../src/services/notes/playerNoteQuickReads';

const db = () => fake.db!;
const DEC_3 = new Date(2026, 11, 3, 21, 30);
const DEC_4 = new Date(2026, 11, 4, 0, 5);

beforeEach(() => {
  db().reset();
  playerNotesService.clearCache();
  reporter.reportError.mockClear();
});

describe('the reads on offer', () => {
  it('are the six the table asked for, each in Title Case with no dash', () => {
    expect([...QUICK_READS]).toEqual([
      'Three Bets Light',
      'Calls Down Light',
      'Folds To Pressure',
      'Bluffs Rivers',
      'Slow Plays Big Hands',
      'Overvalues Top Pair',
    ]);
    for (const read of QUICK_READS) {
      expect(read).toMatch(/^([A-Z][a-z]+)( [A-Z][a-z]+)*$/);
      expect(read).not.toContain('—');
    }
  });

  it('are dated with the local calendar day', () => {
    expect(quickReadLine('Folds To Pressure', DEC_3)).toBe('Dec 3: Folds To Pressure');
    expect(quickReadLine('Bluffs Rivers', new Date(2027, 0, 9))).toBe('Jan 9: Bluffs Rivers');
  });
});

describe('addQuickRead', () => {
  it('creates the note when the player holds none', async () => {
    const result = await addQuickRead('me', 'villain', 'Three Bets Light', DEC_3);
    expect(result).toMatchObject({ added: true, hasNote: true, text: 'Dec 3: Three Bets Light' });
    expect(db().tables.player_notes).toHaveLength(1);
  });

  it('adds under existing text; the same read again that day writes nothing; the next day it is added', async () => {
    db().tables.player_notes = [
      {
        id: 'n',
        user_id: 'me',
        target_user_id: 'villain',
        notes: 'Sticky Postflop',
        tags: ['Station'],
        color_label: 'blue',
      },
    ];
    await addQuickRead('me', 'villain', 'Calls Down Light', DEC_3);
    const writesAfterFirst = db().calls.filter((call) => call.op !== 'select').length;
    const again = await addQuickRead('me', 'villain', 'Calls Down Light', DEC_3);
    expect(again.added).toBe(false);
    expect(db().calls.filter((call) => call.op !== 'select').length).toBe(writesAfterFirst);
    await addQuickRead('me', 'villain', 'Bluffs Rivers', DEC_3);
    await addQuickRead('me', 'villain', 'Calls Down Light', DEC_4);
    expect(db().tables.player_notes[0]).toMatchObject({
      notes:
        'Sticky Postflop\nDec 3: Calls Down Light\nDec 3: Bluffs Rivers\nDec 4: Calls Down Light',
      tags: ['Station'],
      color_label: 'blue',
    });
  });

  it('reports a database failure once and rethrows it; a full note is not reported', async () => {
    const failure = { message: 'offline' };
    db().fail = (call) => (call.op === 'select' ? failure : null);
    await expect(addQuickRead('me', 'villain', 'Bluffs Rivers', DEC_3)).rejects.toBe(failure);
    expect(reporter.reportError).toHaveBeenCalledTimes(1);
    expect(reporter.reportError).toHaveBeenCalledWith(failure, 'playerNoteQuickReads.read');

    reporter.reportError.mockClear();
    db().fail = () => null;
    db().tables.player_notes = [
      {
        id: 'n',
        user_id: 'me',
        target_user_id: 'villain',
        notes: 'q'.repeat(NOTE_TEXT_MAX),
        tags: [],
        color_label: 'none',
      },
    ];
    await expect(addQuickRead('me', 'villain', 'Bluffs Rivers', DEC_3)).rejects.toMatchObject({
      code: 'too_long',
    });
    expect(reporter.reportError).not.toHaveBeenCalled();
  });

  it('writes through the one writer and holds no query of its own', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/services/notes/playerNoteQuickReads.ts'),
      'utf8'
    );
    expect(source).toContain('playerNotesService.appendNoteLine(');
    expect(source).not.toContain('supabase');
  });

  it('refuses a read that is not on the list', async () => {
    await expect(addQuickRead('me', 'villain', 'Anything Else' as never, DEC_3)).rejects.toThrow();
    expect(db().calls).toEqual([]);
  });
});
