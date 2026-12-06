/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  PLAYER NOTES SERVICE — Store Notes on Other Players
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { supabase } from '../lib/supabase';

export interface PlayerNote {
  note: string;
  color: string;
  tags: string[];
  handsPlayed: number;
  lastSeen: Date | null;
}

/**
 * Canonical NOTE_COLORS — the single source of truth for player note colors.
 * `value` must match the DB CHECK constraint: none, red, orange, yellow, green, blue, purple.
 * `hex` is for UI rendering only.
 */
export const NOTE_COLORS = [
  { id: 'none', value: 'none', hex: '#6b7280', name: 'Default' },
  { id: 'green', value: 'green', hex: '#22c55e', name: 'Green' },
  { id: 'yellow', value: 'yellow', hex: '#eab308', name: 'Yellow' },
  { id: 'orange', value: 'orange', hex: '#f97316', name: 'Orange' },
  { id: 'red', value: 'red', hex: '#ef4444', name: 'Red' },
  { id: 'blue', value: 'blue', hex: '#3b82f6', name: 'Blue' },
  { id: 'purple', value: 'purple', hex: '#a855f7', name: 'Purple' },
];

/**
 * Canonical PLAYER_TAGS — the single source of truth for player tags.
 * Used by PlayerNotes, PlayerNotesPanel, and exported for external consumers.
 */
export const PLAYER_TAGS = [
  'Fish',
  'Shark',
  'Tight',
  'Loose',
  'Aggressive',
  'Passive',
  'Bluffs',
  'Value Heavy',
  'Tilts Easy',
  'Station',
  'Nit',
  'LAG',
  'TAG',
  'Rock',
  'Maniac',
  'Whale',
  'Gambler',
  'Tricky',
];

/** The longest text one note may hold, enforced by the editor and the writer. */
export const NOTE_TEXT_MAX = 2000;

/** What a note holds, as the writer takes it: text, tags and a colour LABEL. */
export interface PlayerNoteDraft {
  text: string;
  tags: string[];
  /** none / red / orange / yellow / green / blue / purple. */
  colorLabel: string;
}

/** What the database holds on one opponent after a confirmed write. */
export interface PlayerNoteWriteResult {
  /** Whether a note on this opponent exists after the write. */
  hasNote: boolean;
  /** The colour label the note now carries ('none' when it has none, or no note). */
  colorLabel: string;
  /** The note's text ('' for a removed note). */
  text: string;
  /** The note's tags. */
  tags: string[];
}

export type PlayerNoteRuleCode = 'too_long' | 'bad_colour' | 'bad_target';

/**
 * A write the rules refuse before anything reaches the database: text over
 * the cap, a colour the table does not accept, or no opponent (or the
 * viewer's own id). A caller tells these from a database failure by `code`.
 */
export class PlayerNoteRuleError extends Error {
  readonly code: PlayerNoteRuleCode;
  constructor(code: PlayerNoteRuleCode, message: string) {
    super(message);
    this.name = 'PlayerNoteRuleError';
    this.code = code;
  }
}

/* No note is no colour (2026-12-03). This used to read as blue, while the
   editor's default was none: a preview painted from it named a colour the
   player never chose. One default, the table's own: none. */
const DEFAULT_NOTE: PlayerNote = {
  note: '',
  color: '#6b7280',
  tags: [],
  handsPlayed: 0,
  lastSeen: null,
};

// DB stores a color LABEL (none/red/orange/yellow/green/blue/purple per the
// color_label CHECK); the UI paints a hex. This map turns one into the other.
export const LABEL_TO_HEX: Record<string, string> = {
  red: '#ef4444',
  orange: '#f97316',
  yellow: '#eab308',
  green: '#22c55e',
  blue: '#3b82f6',
  purple: '#a855f7',
  none: '#6b7280',
};

/**
 * A change to one of the signed-in player's notes: which opponent, and
 * whether a note on them now exists. The seat marker (the post-it on the
 * felt) listens for these, so it updates the moment a note is saved or
 * deleted, without a second read.
 */
export interface PlayerNoteChange {
  userId: string;
  targetUserId: string;
  hasNote: boolean;
  /** The note's colour label (none/red/...), when it exists. */
  colorLabel?: string;
}
type NoteChangeListener = (change: PlayerNoteChange) => void;

const VALID_COLOR_LABELS = new Set(NOTE_COLORS.map((color) => color.value));

const noNote = (): PlayerNoteWriteResult => ({
  hasNote: false,
  colorLabel: 'none',
  text: '',
  tags: [],
});

interface StoredNoteRow {
  id: string;
  text: string;
  tags: string[];
  colorLabel: string;
}

export type PlayerNoteWriteStage = 'read' | 'insert' | 'update' | 'upsert' | 'delete';

/* Which step of a write failed, kept beside the error rather than inside it:
   the caller gets back the database's own error object, unchanged, and can
   still report the step. */
const failedStage = new WeakMap<object, PlayerNoteWriteStage>();

function failAt(stage: PlayerNoteWriteStage, error: unknown): never {
  if (error && typeof error === 'object') failedStage.set(error, stage);
  throw error;
}

/** The step of the one writer a thrown error came from, when it came from one. */
export function playerNoteFailureStage(error: unknown): PlayerNoteWriteStage | null {
  return error && typeof error === 'object' ? (failedStage.get(error) ?? null) : null;
}

/** Trimmed, no blanks, no repeats, first spelling kept. */
function cleanTags(tags: readonly string[] | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags ?? []) {
    const tag = typeof raw === 'string' ? raw.trim() : '';
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function sameTags(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((tag, index) => tag === b[index]);
}

type NoteInvalidationListener = (userId: string, targetUserId: string) => void;

class PlayerNotesServiceClass {
  private cache: Map<string, PlayerNote> = new Map();
  private listeners: Set<NoteChangeListener> = new Set();
  private invalidationListeners: Set<NoteInvalidationListener> = new Set();

  /**
   * Subscribe to cross-device cache invalidations for one opponent's note.
   */
  subscribeInvalidation(listener: NoteInvalidationListener): () => void {
    this.invalidationListeners.add(listener);
    return () => {
      this.invalidationListeners.delete(listener);
    };
  }

  /**
   * Subscribe to note saves and deletes made from this device. Returns the
   * unsubscribe function.
   */
  subscribe(listener: NoteChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Tell every subscriber that a note was written or removed. Called by the
   * one writer below after the database has confirmed the change, never
   * before (and by the live feed, for a change made on another device).
   */
  notifyChanged(change: PlayerNoteChange): void {
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch {
        /* a marker that fails to repaint must never break a save */
      }
    }
  }

  /**
   * Every opponent the signed-in player holds a note on, with the note's
   * colour label. One narrow read (ids and labels only) so a table with nine seats costs one query, not
   * nine. Rows are self-owned under RLS; a failed read reports as an error
   * rather than as "no notes".
   */
  async getNotedTargets(userId: string): Promise<Map<string, string>> {
    const { data, error } = await supabase
      .from('player_notes')
      .select('target_user_id, color_label')
      .eq('user_id', userId)
      .not('target_user_id', 'is', null)
      .limit(5000);
    if (error) throw error;
    const targets = new Map<string, string>();
    for (const row of data ?? []) {
      if (row.target_user_id) {
        targets.set(row.target_user_id as string, (row.color_label as string) || 'none');
      }
    }
    return targets;
  }

  /**
   * The signed-in player's own tags on a set of opponents (the Smarter HUD seat plate's tag mark,
   * 2026-12-05). One narrow read for a whole table: ids and tags only, never note text. Rows are
   * self-owned under RLS, so only the note's author ever reads them. Opponents with no tags are
   * absent from the map. A failed read throws; it is never "no tags".
   */
  async getTagsForTargets(
    userId: string,
    targetIds: readonly string[]
  ): Promise<Map<string, string[]>> {
    const ids = [...new Set(targetIds.filter((id) => typeof id === 'string' && id))].slice(0, 20);
    const out = new Map<string, string[]>();
    if (!userId || ids.length === 0) return out;
    const { data, error } = await supabase
      .from('player_notes')
      .select('target_user_id, tags')
      .eq('user_id', userId)
      .in('target_user_id', ids);
    if (error) throw error;
    for (const row of data ?? []) {
      const target = row.target_user_id as string | null;
      const tags = cleanTags(row.tags as string[] | null);
      if (target && tags.length > 0) out.set(target, tags);
    }
    return out;
  }

  /**
   * Get note for a player
   */
  async getNote(userId: string, targetId: string): Promise<PlayerNote> {
    const cacheKey = `${userId}:${targetId}`;

    // Check cache
    const cached = this.cache.get(cacheKey);
    if (cached) return cached;

    // player_notes is a self-owned table (RLS: user_id = auth.uid()); read it
    // directly. There is no fn_get_player_note RPC.
    const { data: row, error } = await supabase
      .from('player_notes')
      .select('notes, color_label, tags')
      .eq('user_id', userId)
      .eq('target_user_id', targetId)
      .maybeSingle();

    // A failed read is not "no note" (2026-11-04): the only caller paints a
    // preview from this, and a default blue painted over a real red note is
    // a wrong read at the table. Throw, and let the caller print nothing.
    if (error) throw error;
    if (!row) return DEFAULT_NOTE;

    const note: PlayerNote = {
      note: row.notes || '',
      color: LABEL_TO_HEX[row.color_label as string] || LABEL_TO_HEX.none,
      tags: row.tags || [],
      handsPlayed: 0,
      lastSeen: null,
    };

    this.cache.set(cacheKey, note);
    return note;
  }

  /* ════════════════════════════════════════════════════════════════════════
     THE ONE WRITER (2026-12-03)

     Until this date three code paths wrote a note: the editor's own upsert,
     the opponent menu's colour tag, and an older saveNote here (find, then
     update or insert, default colour blue while the editor's was none). Each
     had its own idea of a blank note, of the cache and of when to announce.
     Every write now goes through the five methods below, and nothing outside
     this class writes `player_notes`:

       saveNote       text, tags and colour together (the editor, an import)
       setNoteColor   the colour alone (the one-tap colour tag)
       appendNoteLine one more line of text (a one-tap read)
       clearNote      a save that left nothing to keep
       deleteNote     the library's Delete

     One set of rules for all of them:
      - a note with no text, no tags and no colour is removed, never stored;
      - a read that decides what to write is checked: a failed read throws,
        it is never "no note yet";
      - text is capped at NOTE_TEXT_MAX and the colour must be a known label
        (default `none`), refused here before anything is sent;
      - `updated_at` moves only when something the note holds changed;
      - the cache is replaced and subscribers are told only after the
        database has confirmed, never before, and never on a failure.
     No retry: a write that failed is reported to the caller, once.
     ════════════════════════════════════════════════════════════════════════ */

  private assertPair(userId: string, targetId: string): void {
    if (!userId || !targetId) {
      throw new PlayerNoteRuleError(
        'bad_target',
        'player note: a viewer and an opponent are required'
      );
    }
    if (userId === targetId) {
      throw new PlayerNoteRuleError(
        'bad_target',
        'player note: a player cannot note their own seat'
      );
    }
  }

  private assertColor(colorLabel: string): void {
    if (!VALID_COLOR_LABELS.has(colorLabel)) {
      throw new PlayerNoteRuleError('bad_colour', `player note: unknown colour ${colorLabel}`);
    }
  }

  /** The row the viewer holds on one opponent, or null. A failed read throws. */
  private async readRow(userId: string, targetId: string): Promise<StoredNoteRow | null> {
    const { data, error } = await supabase
      .from('player_notes')
      .select('id, notes, tags, color_label')
      .eq('user_id', userId)
      .eq('target_user_id', targetId)
      .maybeSingle();
    if (error) failAt('read', error);
    if (!data) return null;
    return {
      id: data.id as string,
      text: (data.notes as string | null) || '',
      tags: ((data.tags as string[] | null) || []).slice(),
      colorLabel: (data.color_label as string | null) || 'none',
    };
  }

  /** After the database has confirmed: replace the cache, then tell subscribers. */
  private confirmed(
    userId: string,
    targetId: string,
    result: PlayerNoteWriteResult
  ): PlayerNoteWriteResult {
    this.clearCache();
    if (result.hasNote) {
      const { colorLabel } = result;
      this.cache.set(`${userId}:${targetId}`, {
        note: result.text,
        color: LABEL_TO_HEX[colorLabel] || LABEL_TO_HEX.none,
        tags: result.tags.slice(),
        handsPlayed: 0,
        lastSeen: null,
      });
      this.notifyChanged({ userId, targetUserId: targetId, hasNote: true, colorLabel });
    } else {
      this.notifyChanged({ userId, targetUserId: targetId, hasNote: false });
    }
    return result;
  }

  private async removeRow(userId: string, targetId: string): Promise<PlayerNoteWriteResult> {
    const { error } = await supabase
      .from('player_notes')
      .delete()
      .eq('user_id', userId)
      .eq('target_user_id', targetId);
    if (error) failAt('delete', error);
    return this.confirmed(userId, targetId, noNote());
  }

  /**
   * THE SAVE: text, tags and colour together. A draft with nothing in it
   * clears the note. A draft identical to what is stored writes nothing, so
   * `updated_at` (and the note's history) only move on a real change.
   */
  async saveNote(
    userId: string,
    targetId: string,
    draft: PlayerNoteDraft
  ): Promise<PlayerNoteWriteResult> {
    this.assertPair(userId, targetId);
    const text = (draft.text || '').trim();
    const tags = cleanTags(draft.tags);
    const colorLabel = draft.colorLabel || 'none';
    this.assertColor(colorLabel);
    if (text.length > NOTE_TEXT_MAX) {
      throw new PlayerNoteRuleError(
        'too_long',
        `player note: text is ${text.length} characters, the cap is ${NOTE_TEXT_MAX}`
      );
    }
    if (text === '' && tags.length === 0 && colorLabel === 'none') {
      return this.clearNote(userId, targetId);
    }

    const existing = await this.readRow(userId, targetId);
    const result: PlayerNoteWriteResult = { hasNote: true, colorLabel, text, tags };
    if (
      existing &&
      existing.text === text &&
      existing.colorLabel === colorLabel &&
      sameTags(existing.tags, tags)
    ) {
      return result;
    }
    // The unique index on (user_id, target_user_id) settles a race with
    // another device: the later save lands on the same row, never a second.
    const { error } = await supabase.from('player_notes').upsert(
      {
        user_id: userId,
        target_user_id: targetId,
        notes: text,
        tags,
        color_label: colorLabel,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,target_user_id' }
    );
    if (error) failAt('upsert', error);
    return this.confirmed(userId, targetId, result);
  }

  /**
   * THE COLOUR ALONE. No row yet: a colour creates one with empty text;
   * `none` writes nothing. A row exists: only `color_label` and `updated_at`
   * are in the payload, so a tap can never overwrite typed text or tags.
   * `none` on a row with no text and no tags removes the row.
   */
  async setNoteColor(
    userId: string,
    targetId: string,
    colorLabel: string
  ): Promise<PlayerNoteWriteResult> {
    this.assertPair(userId, targetId);
    this.assertColor(colorLabel);
    const existing = await this.readRow(userId, targetId);

    if (!existing) {
      if (colorLabel === 'none') return noNote();
      const { error } = await supabase.from('player_notes').insert({
        user_id: userId,
        target_user_id: targetId,
        notes: '',
        color_label: colorLabel,
        tags: [],
      });
      if (error) failAt('insert', error);
      return this.confirmed(userId, targetId, { hasNote: true, colorLabel, text: '', tags: [] });
    }

    if (colorLabel === 'none' && existing.text.trim() === '' && existing.tags.length === 0) {
      return this.removeRow(userId, targetId);
    }

    const result: PlayerNoteWriteResult = {
      hasNote: true,
      colorLabel,
      text: existing.text,
      tags: existing.tags,
    };
    const { error } = await supabase
      .from('player_notes')
      .update({ color_label: colorLabel, updated_at: new Date().toISOString() })
      .eq('id', existing.id)
      .eq('user_id', userId);
    if (error) failAt('update', error);
    return this.confirmed(userId, targetId, result);
  }

  /**
   * ONE MORE LINE (a one-tap read at the table). The line goes on the end of
   * the text; a new note is created when none exists. When the note's last
   * line is already this exact line nothing is written (`added: false`), so
   * a second tap of the same read on the same day cannot repeat it. Only
   * `notes` and `updated_at` are in an update's payload: the tags and the
   * colour are never touched.
   */
  async appendNoteLine(
    userId: string,
    targetId: string,
    line: string
  ): Promise<PlayerNoteWriteResult & { added: boolean }> {
    this.assertPair(userId, targetId);
    const added = (line || '').replace(/\s+/g, ' ').trim();
    if (!added)
      throw new PlayerNoteRuleError('too_long', 'player note: an empty line cannot be added');
    const existing = await this.readRow(userId, targetId);

    if (!existing) {
      if (added.length > NOTE_TEXT_MAX) {
        throw new PlayerNoteRuleError('too_long', 'player note: the line is longer than a note');
      }
      const { error } = await supabase.from('player_notes').insert({
        user_id: userId,
        target_user_id: targetId,
        notes: added,
        color_label: 'none',
        tags: [],
      });
      if (error) failAt('insert', error);
      const created = this.confirmed(userId, targetId, {
        hasNote: true,
        colorLabel: 'none',
        text: added,
        tags: [],
      });
      return { ...created, added: true };
    }

    const kept = existing.text.replace(/\s+$/, '');
    const lastLine = kept.slice(kept.lastIndexOf('\n') + 1).trim();
    const unchanged: PlayerNoteWriteResult = {
      hasNote: true,
      colorLabel: existing.colorLabel,
      text: existing.text,
      tags: existing.tags,
    };
    if (lastLine === added) return { ...unchanged, added: false };

    const text = kept ? `${kept}\n${added}` : added;
    if (text.length > NOTE_TEXT_MAX) {
      throw new PlayerNoteRuleError(
        'too_long',
        `player note: one more line would pass the cap of ${NOTE_TEXT_MAX}`
      );
    }
    const { error } = await supabase
      .from('player_notes')
      .update({ notes: text, updated_at: new Date().toISOString() })
      .eq('id', existing.id)
      .eq('user_id', userId);
    if (error) failAt('update', error);
    const written = this.confirmed(userId, targetId, { ...unchanged, text });
    return { ...written, added: true };
  }

  /**
   * THE CLEAR: a save that left nothing to keep. Removes the viewer's row on
   * this opponent (scoped to the owner) and announces that no note exists.
   */
  async clearNote(userId: string, targetId: string): Promise<PlayerNoteWriteResult> {
    this.assertPair(userId, targetId);
    return this.removeRow(userId, targetId);
  }

  /**
   * THE DELETE (the library's Delete key). Removes the signed-in player's
   * note on one opponent. Scoped to the owner so it can never touch another
   * player's note.
   */
  async deleteNote(userId: string, targetId: string): Promise<void> {
    this.assertPair(userId, targetId);
    await this.removeRow(userId, targetId);
  }

  /**
   * Every note the signed-in player holds, keyed by opponent (for export).
   *
   * A FAILED READ IS NOT "NO NOTES" (2026-12-02). This used to return an
   * empty map on an error, so an export or a library built on it could not
   * tell a player with no notes from a read that never happened. It throws,
   * and the caller says the notes could not be read.
   */
  async getAllNotes(userId: string): Promise<Map<string, PlayerNote>> {
    const { data, error } = await supabase
      .from('player_notes')
      .select('target_user_id, notes, color_label, tags')
      .eq('user_id', userId)
      .limit(2000);
    if (error) throw error;

    const notes = new Map<string, PlayerNote>();
    for (const row of data ?? []) {
      if (!row.target_user_id) continue;
      notes.set(row.target_user_id as string, {
        note: row.notes || '',
        color: LABEL_TO_HEX[row.color_label as string] || LABEL_TO_HEX.none,
        tags: row.tags || [],
        handsPlayed: 0,
        lastSeen: null,
      });
    }
    return notes;
  }

  /**
   * Forget the cached note on one opponent. The live feed calls it when the
   * row changes on another device, so the opponent menu's preview reads the
   * new text instead of the copy this device cached earlier.
   */
  invalidate(userId: string, targetId: string): void {
    this.cache.delete(`${userId}:${targetId}`);
    for (const listener of this.invalidationListeners) {
      try {
        listener(userId, targetId);
      } catch {
        /* listener failure must never break realtime invalidation */
      }
    }
  }

  /**
   * Clear cache
   */
  clearCache(): void {
    this.cache.clear();
  }
}

export const playerNotesService = new PlayerNotesServiceClass();
