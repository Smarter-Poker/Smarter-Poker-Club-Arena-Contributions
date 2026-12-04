import { usePlayerNoteFeed } from './usePlayerNoteMarkers';

/**
 * Whether the signed-in player holds a note on anybody.
 *
 * Three answers, never two: `true`, `false`, and `null` for "not read yet or
 * could not be read". The first-use hint in the opponent menu prints only on
 * a confirmed `false`, so a failed read never tells a player with a library of
 * notes that they have never written one.
 *
 * NO READ OF ITS OWN (2026-12-03). This used to read the viewer's whole set
 * of noted players on every mount of the opponent menu while the hint was
 * undismissed, beside the shared note feed that had already read the same
 * rows for the seat post-its. It now answers from that feed
 * (usePlayerNoteFeed: one feed per signed-in viewer, however many readers):
 *   - `true` as soon as the feed holds a note, including one saved from this
 *     device before the first read has answered;
 *   - `false` only when the feed's read has SUCCEEDED and found none;
 *   - `null` until then, and for as long as the read keeps failing.
 */
export function useHasAnyPlayerNote(userId: string | null | undefined): boolean | null {
  const { noted, loaded } = usePlayerNoteFeed(userId);
  if (!userId) return null;
  if (noted.size > 0) return true;
  return loaded ? false : null;
}
