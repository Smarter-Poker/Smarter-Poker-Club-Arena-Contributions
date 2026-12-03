/**
 * ONE-TAP COLOUR TAG, THE WRITER (2026-12-02)
 *
 * The opponent menu's colour row writes through quickTagPlayerColor. These
 * cases pin what reaches the database and when subscribers are told:
 * a first tag creates a row with empty text, a later tag writes the colour
 * only (never the text or the tags), "none" on a row with nothing else in it
 * removes the row, and nothing is announced until the write is confirmed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

type Row = { id: string; notes: string | null; tags: string[] | null } | null;

const db = vi.hoisted(() => ({
  row: null as Row,
  readError: null as { message: string } | null,
  writeError: null as { message: string } | null,
  calls: [] as Array<[string, unknown?]>,
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => {
      const builder: Record<string, any> = {};
      builder.select = () => builder;
      builder.eq = () => builder;
      builder.maybeSingle = () => Promise.resolve({ data: db.row, error: db.readError });
      builder.insert = (payload: unknown) => {
        db.calls.push(['insert', payload]);
        return Promise.resolve({ error: db.writeError });
      };
      builder.update = (payload: unknown) => {
        db.calls.push(['update', payload]);
        return builder;
      };
      builder.delete = () => {
        db.calls.push(['delete']);
        return builder;
      };
      builder.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve({ error: db.writeError }).then(resolve, reject);
      return builder;
    },
  },
}));

const reporter = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock('../../src/utils/errorReporter', () => reporter);

import { playerNotesService } from '../../src/services/PlayerNotesService';
import { QUICK_TAG_COLORS, quickTagPlayerColor } from '../../src/services/playerNoteQuickTag';

const notify = vi.spyOn(playerNotesService, 'notifyChanged');
const clearCache = vi.spyOn(playerNotesService, 'clearCache');

afterEach(() => {
  db.row = null;
  db.readError = null;
  db.writeError = null;
  db.calls.length = 0;
  notify.mockClear();
  clearCache.mockClear();
  reporter.reportError.mockClear();
});

describe('quickTagPlayerColor', () => {
  it('offers the six colours and never the default', () => {
    expect(QUICK_TAG_COLORS.map((c) => c.value).sort()).toEqual(
      ['blue', 'green', 'orange', 'purple', 'red', 'yellow'].sort()
    );
  });

  it('creates a row with empty text and the colour when no note exists', async () => {
    const result = await quickTagPlayerColor('me', 'villain', 'red');
    expect(db.calls).toEqual([
      [
        'insert',
        { user_id: 'me', target_user_id: 'villain', notes: '', color_label: 'red', tags: [] },
      ],
    ]);
    expect(result).toEqual({ hasNote: true, colorLabel: 'red', text: '', tags: [] });
    expect(clearCache).toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith({
      userId: 'me',
      targetUserId: 'villain',
      hasNote: true,
      colorLabel: 'red',
    });
  });

  it('writes only the colour on an existing note, never its text or tags', async () => {
    db.row = { id: 'note-1', notes: 'Folds To Three Bets', tags: ['Tight'] };
    const result = await quickTagPlayerColor('me', 'villain', 'green');
    expect(db.calls).toHaveLength(1);
    const [op, payload] = db.calls[0];
    expect(op).toBe('update');
    expect(Object.keys(payload as object).sort()).toEqual(['color_label', 'updated_at']);
    expect((payload as { color_label: string }).color_label).toBe('green');
    expect(payload).not.toHaveProperty('notes');
    expect(payload).not.toHaveProperty('tags');
    expect(result).toEqual({
      hasNote: true,
      colorLabel: 'green',
      text: 'Folds To Three Bets',
      tags: ['Tight'],
    });
    expect(notify).toHaveBeenCalledWith({
      userId: 'me',
      targetUserId: 'villain',
      hasNote: true,
      colorLabel: 'green',
    });
  });

  it('none on a note that still has text or tags sets the colour to none and keeps the row', async () => {
    db.row = { id: 'note-1', notes: '', tags: ['Fish'] };
    const result = await quickTagPlayerColor('me', 'villain', 'none');
    expect(db.calls.map(([op]) => op)).toEqual(['update']);
    expect((db.calls[0][1] as { color_label: string }).color_label).toBe('none');
    expect(result.hasNote).toBe(true);
    expect(notify).toHaveBeenCalledWith({
      userId: 'me',
      targetUserId: 'villain',
      hasNote: true,
      colorLabel: 'none',
    });
  });

  it('none on a note with no text and no tags deletes the row: a blank note never exists', async () => {
    db.row = { id: 'note-1', notes: '   ', tags: [] };
    const result = await quickTagPlayerColor('me', 'villain', 'none');
    expect(db.calls.map(([op]) => op)).toEqual(['delete']);
    expect(result).toEqual({ hasNote: false, colorLabel: 'none', text: '', tags: [] });
    expect(notify).toHaveBeenCalledWith({ userId: 'me', targetUserId: 'villain', hasNote: false });
  });

  it('none with no note writes nothing and announces nothing', async () => {
    const result = await quickTagPlayerColor('me', 'villain', 'none');
    expect(db.calls).toEqual([]);
    expect(result.hasNote).toBe(false);
    expect(notify).not.toHaveBeenCalled();
  });

  it('a failed read is not "no note yet": nothing is written or announced', async () => {
    db.readError = { message: 'offline' };
    await expect(quickTagPlayerColor('me', 'villain', 'red')).rejects.toEqual({
      message: 'offline',
    });
    expect(db.calls).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
  });

  it('a refused write announces nothing', async () => {
    db.row = { id: 'note-1', notes: 'Read', tags: [] };
    db.writeError = { message: 'refused' };
    await expect(quickTagPlayerColor('me', 'villain', 'blue')).rejects.toEqual({
      message: 'refused',
    });
    expect(notify).not.toHaveBeenCalled();
    db.row = null;
    await expect(quickTagPlayerColor('me', 'villain', 'blue')).rejects.toEqual({
      message: 'refused',
    });
    expect(notify).not.toHaveBeenCalled();
  });

  /* A FAILED TAG LEAVES A RECORD (2026-12-02, round two). The menu only shows
     a toast, and a law keeps the reporter out of it, so the writer reports. */
  it('reports a failed read once, as the read', async () => {
    db.readError = { message: 'offline' };
    await expect(quickTagPlayerColor('me', 'villain', 'red')).rejects.toEqual({
      message: 'offline',
    });
    expect(reporter.reportError).toHaveBeenCalledTimes(1);
    expect(reporter.reportError).toHaveBeenCalledWith(
      { message: 'offline' },
      'playerNoteQuickTag.read'
    );
  });

  it('reports a refused insert once, as the insert', async () => {
    db.writeError = { message: 'refused' };
    await expect(quickTagPlayerColor('me', 'villain', 'blue')).rejects.toEqual({
      message: 'refused',
    });
    expect(reporter.reportError).toHaveBeenCalledTimes(1);
    expect(reporter.reportError).toHaveBeenCalledWith(
      { message: 'refused' },
      'playerNoteQuickTag.insert'
    );
  });

  it('reports a refused update once, as the update', async () => {
    db.row = { id: 'note-1', notes: 'Read', tags: [] };
    db.writeError = { message: 'refused' };
    await expect(quickTagPlayerColor('me', 'villain', 'blue')).rejects.toEqual({
      message: 'refused',
    });
    expect(reporter.reportError).toHaveBeenCalledTimes(1);
    expect(reporter.reportError).toHaveBeenCalledWith(
      { message: 'refused' },
      'playerNoteQuickTag.update'
    );
  });

  it('reports a refused delete once, as the delete', async () => {
    db.row = { id: 'note-1', notes: '', tags: [] };
    db.writeError = { message: 'refused' };
    await expect(quickTagPlayerColor('me', 'villain', 'none')).rejects.toEqual({
      message: 'refused',
    });
    expect(reporter.reportError).toHaveBeenCalledTimes(1);
    expect(reporter.reportError).toHaveBeenCalledWith(
      { message: 'refused' },
      'playerNoteQuickTag.delete'
    );
    expect(notify).not.toHaveBeenCalled();
  });

  it('reports nothing when the tag is written, removed or not needed', async () => {
    await quickTagPlayerColor('me', 'villain', 'red');
    await quickTagPlayerColor('me', 'villain', 'none');
    db.row = { id: 'note-1', notes: 'Read', tags: [] };
    await quickTagPlayerColor('me', 'villain', 'green');
    db.row = { id: 'note-1', notes: '', tags: [] };
    await quickTagPlayerColor('me', 'villain', 'none');
    expect(reporter.reportError).not.toHaveBeenCalled();
  });

  it("a refused argument is the caller's mistake and is not reported as a database failure", async () => {
    await expect(quickTagPlayerColor('me', 'villain', 'pink')).rejects.toThrow();
    expect(reporter.reportError).not.toHaveBeenCalled();
  });

  it('refuses an unknown colour and a tag on the viewer themself', async () => {
    await expect(quickTagPlayerColor('me', 'villain', 'pink')).rejects.toThrow();
    await expect(quickTagPlayerColor('me', 'me', 'red')).rejects.toThrow();
    expect(db.calls).toEqual([]);
  });
});
