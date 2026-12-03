/**
 * A FAILED READ IS NOT "NO NOTES" (2026-12-02).
 *
 * PlayerNotesService.getAllNotes (the export read) returned an empty map when
 * the read failed, so a player with no notes and a read that never happened
 * looked the same to whatever called it. It throws now.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({
  result: { data: null as null | Array<Record<string, unknown>>, error: null as unknown },
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => {
      const builder: Record<string, any> = {};
      builder.select = () => builder;
      builder.eq = () => builder;
      builder.limit = () => Promise.resolve(db.result);
      return builder;
    },
  },
}));
vi.mock('../../src/utils/retryAsync', () => ({
  retryAsync: <T>(fn: () => Promise<T>) => fn(),
}));

import { playerNotesService } from '../../src/services/PlayerNotesService';

describe('PlayerNotesService.getAllNotes', () => {
  beforeEach(() => {
    db.result = { data: null, error: null };
  });

  it('throws the read error instead of answering with an empty library', async () => {
    const failure = { message: 'permission denied', code: '42501' };
    db.result = { data: null, error: failure };
    await expect(playerNotesService.getAllNotes('hero')).rejects.toBe(failure);
  });

  it('a player with no notes gets an empty map, without an error', async () => {
    db.result = { data: [], error: null };
    await expect(playerNotesService.getAllNotes('hero')).resolves.toEqual(new Map());
  });

  it('returns every note keyed by opponent, colour as hex', async () => {
    db.result = {
      data: [
        {
          target_user_id: 'villain-1',
          notes: 'Calls too wide',
          color_label: 'red',
          tags: ['Fish'],
        },
        { target_user_id: 'villain-2', notes: null, color_label: 'none', tags: null },
        { target_user_id: null, notes: 'orphan', color_label: 'blue', tags: [] },
      ],
      error: null,
    };
    const notes = await playerNotesService.getAllNotes('hero');
    expect([...notes.keys()]).toEqual(['villain-1', 'villain-2']);
    expect(notes.get('villain-1')).toMatchObject({
      note: 'Calls too wide',
      color: '#ef4444',
      tags: ['Fish'],
    });
    expect(notes.get('villain-2')).toMatchObject({ note: '', color: '#6b7280', tags: [] });
  });
});
