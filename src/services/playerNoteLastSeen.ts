/**
 * WHEN DID I LAST PLAY AGAINST A PLAYER I HAVE A NOTE ON? (2026-12-02)
 *
 * `player_notes.last_seen_at` is stamped by the note owner's own client when
 * the owner holds a seat at a table the noted player is also seated at
 * (hooks/useStampNotedPlayersSeen). The Notes Library sorts on it
 * ("Recently Played Against") and prints it ("Last Played Dec 2").
 *
 * One narrow update of the owner's own row (RLS: owner only). It touches
 * neither the note text, the colour nor `updated_at`, so "Recently Updated"
 * keeps meaning what the player wrote, and it does not announce a change on
 * the PlayerNotesService feed: whether a note exists and its colour are what
 * that feed carries, and neither moved.
 */
import { supabase } from '../lib/supabase';

/** Rejects when the write was refused, so the caller can report it once. */
export async function stampNotedPlayerSeen(
  viewerId: string,
  targetUserId: string,
  seenAtIso: string
): Promise<void> {
  const { error } = await supabase
    .from('player_notes')
    .update({ last_seen_at: seenAtIso })
    .eq('user_id', viewerId)
    .eq('target_user_id', targetUserId);
  if (error) throw error;
}
