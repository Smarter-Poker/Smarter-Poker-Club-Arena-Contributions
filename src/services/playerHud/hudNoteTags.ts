/**
 * THE SMARTER HUD QUICK TAGS (2026-12-05).
 *
 * Owner list: in the Notes tab a player adds one or more quick tags to an opponent from a SHORT fixed list,
 * beside the free text. They are stored as the note's ordinary tags (`player_notes.tags`, the same column the
 * table's note dialog writes), so they are private to the note's author like the note itself and need no new
 * storage. A tag already on the note that is not in this list (one chosen in the table's note dialog, which
 * offers the full PLAYER_TAGS catalogue) is still shown and can be removed, never dropped silently.
 *
 * Words describe what the player has done, never advice.
 */
export const HUD_QUICK_TAGS = [
  'Calls Too Much',
  'Bluffs Rivers',
  'Tight',
  'Loose',
  'Aggressive',
  'Passive',
  'Tilts',
] as const;

/** The tags the Notes tab offers: the quick list, then any other tag the note already holds. */
export function hudNoteTagChoices(held: readonly string[]): string[] {
  const quick: readonly string[] = HUD_QUICK_TAGS;
  return [...quick, ...held.filter((tag) => !quick.includes(tag))];
}
