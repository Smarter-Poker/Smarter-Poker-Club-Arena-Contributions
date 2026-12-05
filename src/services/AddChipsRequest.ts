/**
 * ADD CHIPS ASKS YOUR AGENT (owner, 2026-12-05).
 *
 * "the add chips button should open up to a message to the users upline
 * agent, not where it currently is, and it should have the message 'pre
 * filled' with 'I would like to add some more chips please' in ghost writing,
 * that they can touch to add or type their own message."
 *
 * Chips reach a player through their agent, so Add Chips opens the Messenger
 * conversation with the agent the player is under in this club
 * (`club_members.agent_id`, the same field ClubMessagingPermissions lets a
 * player message). `suggest` rides to the Hub's messenger, which shows it as
 * ghost text the player can tap to use; it never sends anything by itself.
 */

import { supabase } from '../lib/supabase';
import { resolveClubUUID } from '../utils/clubIdResolver';
import { reportError } from '../utils/errorReporter';

export const ADD_CHIPS_SUGGESTION = 'I Would Like To Add Some More Chips Please';

/** The agent this player is under in this club, or null when there is none or it cannot be read. */
export async function readUplineAgentId(userId: string, clubId: string): Promise<string | null> {
  if (!userId || !clubId) return null;
  try {
    const resolved = await resolveClubUUID(clubId);
    if (!resolved) return null;
    const { data, error } = await supabase
      .from('club_members')
      .select('agent_id')
      .eq('user_id', userId)
      .eq('club_id', resolved)
      .maybeSingle();
    if (error) {
      reportError(error, 'AddChipsRequest.readUplineAgentId');
      return null;
    }
    const agentId = (data as { agent_id?: string | null } | null)?.agent_id ?? null;
    return agentId && agentId !== userId ? agentId : null;
  } catch (error) {
    reportError(error, 'AddChipsRequest.readUplineAgentId');
    return null;
  }
}

/** The in-app path that opens the conversation with the agent (see NavigateToMessenger). */
export function addChipsMessagePath(agentId: string): string {
  const params = new URLSearchParams({ recipientId: agentId, suggest: ADD_CHIPS_SUGGESTION });
  return `/messages?${params.toString()}`;
}
