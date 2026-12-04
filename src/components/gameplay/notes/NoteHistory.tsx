/**
 * NOTE HISTORY (2026-12-03)
 *
 * The database keeps one row per saved change of a note
 * (`public.player_note_revisions`, written by a trigger; owner-only SELECT).
 * The editor lists the earlier versions, newest first, behind a "History"
 * disclosure. "Restore" puts a past version's text into the draft; nothing is
 * saved until the player presses Save.
 *
 * IT DEGRADES SILENTLY. The table arrives with its own migration, and this
 * client can reach a database that does not have it yet. On any read error
 * the editor renders exactly as if the feature did not exist: no History
 * control, no message, no toast. The error is reported once per session.
 * With no earlier version to show there is no control either.
 */

import { useEffect, useState, type CSSProperties } from 'react';
import { supabase } from '../../../lib/supabase';
import { reportError } from '../../../utils/errorReporter';
import { LABEL_TO_HEX, NOTE_COLORS } from '../../../services/PlayerNotesService';
import styles from '../PlayerNotesPanel.module.css';

export const NOTE_HISTORY_LIMIT = 20;

export interface NoteRevision {
  text: string;
  tags: string[];
  colorLabel: string;
  savedAt: string;
}

let reported = false;
/** For tests: lets the next read error be reported again. */
export function resetNoteHistoryReport(): void {
  reported = false;
}

/** "Dec 3, 4:15 PM", with the year only when it is not the current one. */
export function formatRevisionTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
    hour: 'numeric',
    minute: '2-digit',
  });
}

const sameVersion = (
  revision: NoteRevision,
  current: { text: string; tags: string[]; colorLabel: string }
) =>
  revision.text.trim() === current.text.trim() &&
  revision.colorLabel === current.colorLabel &&
  revision.tags.length === current.tags.length &&
  revision.tags.every((tag, index) => tag === current.tags[index]);

export function NoteHistory({
  userId,
  targetUserId,
  stored,
  onRestore,
  disabled = false,
}: {
  userId: string;
  targetUserId: string;
  /** The note as it is stored now: the newest revision repeats it and is not listed. */
  stored: { text: string; tags: string[]; colorLabel: string };
  onRestore: (text: string) => void;
  disabled?: boolean;
}) {
  const [revisions, setRevisions] = useState<NoteRevision[] | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    setRevisions(null);
    setOpen(false);
    void (async () => {
      try {
        const { data, error } = await supabase
          .from('player_note_revisions')
          .select('notes, tags, color_label, saved_at')
          .eq('user_id', userId)
          .eq('target_user_id', targetUserId)
          .order('saved_at', { ascending: false })
          .limit(NOTE_HISTORY_LIMIT);
        if (error) throw error;
        if (!live) return;
        setRevisions(
          (data ?? []).map((row) => ({
            text: (row.notes as string | null) || '',
            tags: ((row.tags as string[] | null) || []).slice(),
            colorLabel: (row.color_label as string | null) || 'none',
            savedAt: row.saved_at as string,
          }))
        );
      } catch (error) {
        if (!reported) {
          reported = true;
          reportError(error, 'NoteHistory.read');
        }
        if (live) setRevisions(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [userId, targetUserId]);

  if (!revisions) return null;
  const earlier =
    revisions.length > 0 && sameVersion(revisions[0], stored) ? revisions.slice(1) : revisions;
  if (earlier.length === 0) return null;

  return (
    <div className={styles.section} data-testid="note-history">
      <div className={styles.historyHead}>
        <span className={`${styles.sectionTitle} sc-label sc-ink--blue`}>History</span>
        <button
          type="button"
          className={`${styles.word} sc-ink--white`}
          aria-expanded={open}
          aria-controls="player-note-history-list"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? 'Hide History' : `Show History (${earlier.length.toLocaleString()})`}
        </button>
      </div>
      {open && (
        <ol id="player-note-history-list" className={styles.historyList}>
          {earlier.map((revision, index) => {
            const colour = NOTE_COLORS.find((entry) => entry.value === revision.colorLabel);
            return (
              <li key={`${revision.savedAt}:${index}`} className={styles.historyRow}>
                <div className={styles.historyMeta}>
                  <span
                    className={styles.swatch}
                    style={
                      {
                        backgroundColor: LABEL_TO_HEX[revision.colorLabel] || LABEL_TO_HEX.none,
                      } as CSSProperties
                    }
                    role="img"
                    aria-label={`Color ${colour?.name ?? 'Default'}`}
                  />
                  <span className={`${styles.noteDate} sc-ink--muted`}>
                    {formatRevisionTime(revision.savedAt)}
                  </span>
                  <button
                    type="button"
                    className={`${styles.word} ${styles.restoreBtn} sc-ink--white`}
                    onClick={() => onRestore(revision.text)}
                    disabled={disabled || revision.text.trim() === ''}
                    aria-label={`Restore The Version Saved ${formatRevisionTime(revision.savedAt)}`}
                  >
                    Restore
                  </button>
                </div>
                {revision.tags.length > 0 && (
                  <div className={styles.noteTags}>
                    {revision.tags.map((tag) => (
                      <span key={tag} className={`${styles.noteTag} sc-ink--blue`}>
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
                <p className={`${styles.noteText} sc-copy`}>
                  {revision.text.trim() || 'No Text In This Version'}
                </p>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
