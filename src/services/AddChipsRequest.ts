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

/**
 * Fallback for cold `/wallet` entry when no club is in URL/store context (or when the
 * active context is the synthetic `diamond-arena` slug): inspect the player's active
 * club memberships and resolve their unique upline agent (or single club cashier).
 */
export async function readAnyUplineAgentTarget(
  userId: string
): Promise<{ agentId: string | null; clubId: string | null }> {
  if (!userId) return { agentId: null, clubId: null };
  try {
    const { data, error } = await supabase
      .from('club_members')
      .select('club_id, agent_id')
      .eq('user_id', userId)
      .in('status', ['active', 'approved'])
      .order('club_id', { ascending: true })
      .limit(25);
    if (error) {
      reportError(error, 'AddChipsRequest.readAnyUplineAgentTarget');
      return { agentId: null, clubId: null };
    }
    const rows = (data ?? []) as Array<{ club_id?: string | null; agent_id?: string | null }>;
    const agents = Array.from(
      new Set(
        rows.map((r) => r.agent_id ?? null).filter((a): a is string => Boolean(a) && a !== userId)
      )
    );
    if (agents.length === 1) {
      return { agentId: agents[0], clubId: null };
    }
    const clubs = Array.from(
      new Set(rows.map((r) => r.club_id ?? null).filter((c): c is string => Boolean(c)))
    );
    if (clubs.length === 1) {
      return { agentId: null, clubId: clubs[0] };
    }
    return { agentId: null, clubId: null };
  } catch (error) {
    reportError(error, 'AddChipsRequest.readAnyUplineAgentTarget');
    return { agentId: null, clubId: null };
  }
}

/** The in-app path that opens the conversation with the agent (see NavigateToMessenger). */
export function addChipsMessagePath(agentId: string): string {
  const params = new URLSearchParams({ recipientId: agentId, suggest: ADD_CHIPS_SUGGESTION });
  return `/messages?${params.toString()}`;
}
