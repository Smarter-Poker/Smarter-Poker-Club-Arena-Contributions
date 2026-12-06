/**
 * THE NOTE TAG MARK (2026-12-05): a small label shape on a seat plate when the viewer has tagged that
 * opponent in their own private note. It prints no words (the plate is a 16px strip); the plate's spoken
 * label names the tags, and the Notes tab shows them. Only the note's author ever has tags to show: the
 * tags come from the viewer's own `player_notes` rows (owner-only RLS), read by PlayerHudContext.
 */
export function HudNoteTagMark({
  tags,
  foot = false,
}: {
  tags: readonly string[];
  foot?: boolean;
}) {
  if (tags.length === 0) return null;
  return (
    <span
      className={`hud-plate__tag${foot ? ' hud-plate__tag--foot' : ''}`}
      data-testid={foot ? 'hud-plate-tag-foot' : 'hud-plate-tag'}
      data-count={tags.length > 1 ? String(Math.min(9, tags.length)) : undefined}
      title={`Your Tags: ${tags.join(', ')}`}
    />
  );
}

export default HudNoteTagMark;
