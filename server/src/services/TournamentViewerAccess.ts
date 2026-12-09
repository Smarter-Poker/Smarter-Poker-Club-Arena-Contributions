/**
 * WHO MAY SUBSCRIBE TO A TOURNAMENT'S CHANNEL (review F4.9, 2026-12-08).
 *
 * JOIN_TOURNAMENT checked the id's shape and a per-user cap and nothing else,
 * so any signed-in account received the presentation events and settled
 * standings of any club's tournament. The lobby does not show those to it:
 * the `tournaments` row policy (`poker_arena_tournament_access`) requires
 * `fn_poker_can_read_games` over the tournament's union or club. That function
 * reads the caller from the request token, which the engine's service client
 * does not carry, so the same rule is stated here, read by read:
 *
 *   - no club and no union: open to every signed-in account;
 *   - a retired club: nobody;
 *   - the Diamond Arena (a platform club whose asset is diamonds): every
 *     signed-in account;
 *   - a chip club: an active or approved member of any club in its scope
 *     (`fn_club_scope_ids`), or a union overseer (`fn_union_oversees_club`).
 *
 * One addition: an account entered in the tournament is admitted, whatever its
 * membership says now, because it is still playing the event.
 *
 * THREE answers, never two. A read that failed is `unavailable`, which is not
 * an admission and not a refusal: the caller retries and joins nothing yet.
 */
import { supabase } from './supabase.js';

export type TournamentViewerVerdict = 'allowed' | 'refused' | 'unavailable';

export async function tournamentViewerVerdict(
  tournamentId: string,
  userId: string
): Promise<TournamentViewerVerdict> {
  try {
    const { data: tournament, error: tournamentError } = await supabase
      .from('tournaments')
      .select('club_id, union_id')
      .eq('id', tournamentId)
      .maybeSingle();
    if (tournamentError) return 'unavailable';
    if (!tournament) return 'refused';
    const scopeId =
      (typeof tournament.union_id === 'string' && tournament.union_id) ||
      (typeof tournament.club_id === 'string' && tournament.club_id) ||
      null;
    if (!scopeId) return 'allowed';

    const { data: entry, error: entryError } = await supabase
      .from('tournament_players')
      .select('user_id')
      .eq('tournament_id', tournamentId)
      .eq('user_id', userId)
      .limit(1)
      .maybeSingle();
    if (entryError) return 'unavailable';
    if (entry) return 'allowed';

    const { data: club, error: clubError } = await supabase
      .from('clubs')
      .select('asset, is_platform, union_id, lifecycle_status')
      .eq('id', scopeId)
      .maybeSingle();
    if (clubError) return 'unavailable';
    if (!club || club.lifecycle_status === 'retired') return 'refused';
    if (club.asset === 'diamonds') {
      return club.is_platform === true && !club.union_id ? 'allowed' : 'refused';
    }
    if (club.asset !== 'chips' || club.is_platform === true) return 'refused';

    const [scope, memberships, overseer] = await Promise.all([
      supabase.rpc('fn_club_scope_ids', { p_club_id: scopeId }),
      supabase
        .from('club_members')
        .select('club_id')
        .eq('user_id', userId)
        .in('status', ['active', 'approved']),
      supabase.rpc('fn_union_oversees_club', { p_club_id: scopeId, p_user_id: userId }),
    ]);
    if (scope.error || memberships.error || overseer.error) return 'unavailable';
    if (overseer.data === true) return 'allowed';
    const scopeIds = new Set(
      Array.isArray(scope.data)
        ? scope.data.filter((id): id is string => typeof id === 'string')
        : []
    );
    const member = (memberships.data ?? []).some(
      (row) => typeof row.club_id === 'string' && scopeIds.has(row.club_id)
    );
    return member ? 'allowed' : 'refused';
  } catch {
    return 'unavailable';
  }
}
