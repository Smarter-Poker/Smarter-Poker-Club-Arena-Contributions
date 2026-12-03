/**
 * Dates printed on a player note (2026-12-02): the Notes Library's row date
 * and the editor's quiet "Noted" line, and the row's "Last Played" line.
 */

/** "Nov 27", with the year only when it is not the current one. */
export function formatNoteDate(dateStr: string, now: Date = new Date()): string {
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
  });
}

/**
 * The quiet date line under the editor: "Noted Nov 27", or "Noted Nov 27,
 * Updated Dec 1" when the note was last changed on a different local day.
 * Empty when the note has no readable creation date, so nothing is invented.
 */
export function formatNotedLine(
  createdAt: string | null | undefined,
  updatedAt: string | null | undefined,
  now: Date = new Date()
): string {
  if (!createdAt) return '';
  const noted = formatNoteDate(createdAt, now);
  if (!noted) return '';
  const created = new Date(createdAt);
  const updated = updatedAt ? new Date(updatedAt) : null;
  if (
    updated &&
    !Number.isNaN(updated.getTime()) &&
    updated.toDateString() !== created.toDateString()
  ) {
    return `Noted ${noted}, Updated ${formatNoteDate(updatedAt as string, now)}`;
  }
  return `Noted ${noted}`;
}

/**
 * "Last Played Dec 2": when the note's owner last held a seat at a table with
 * the noted player (player_notes.last_seen_at). Empty until that has happened.
 */
export function formatLastPlayed(
  lastSeenAt: string | null | undefined,
  now: Date = new Date()
): string {
  if (!lastSeenAt) return '';
  const seen = formatNoteDate(lastSeenAt, now);
  return seen ? `Last Played ${seen}` : '';
}
