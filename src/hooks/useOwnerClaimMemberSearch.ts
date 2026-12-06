import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';

export interface OwnerClaimMember {
  user_id: string;
  alias: string | null;
  username: string | null;
  display_name: string | null;
  player_number: string | null;
  role: string;
  status: string;
  player_wallet: number | null;
}

const EMPTY: OwnerClaimMember[] = [];
export function useOwnerClaimMemberSearch(
  clubId: string | null,
  actorId: string | undefined,
  query: string
) {
  const term = query.trim();
  const key = JSON.stringify([clubId, actorId, term]);
  const [state, setState] = useState<{
    key: string;
    rows: OwnerClaimMember[];
    error: boolean;
  } | null>(null);
  useEffect(() => {
    if (!clubId || !actorId || term.length < 2) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const { data, error } = await supabase.rpc('fn_owner_claim_wallet_search', {
          p_club_id: clubId,
          p_query: term,
        });
        if (error || !Array.isArray(data)) throw new Error('Could Not Search Wallets');
        if (active) setState({ key, rows: data, error: false });
      } catch {
        if (active) setState({ key, rows: EMPTY, error: true });
      }
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [key, clubId, actorId, term]);
  return {
    rows: state?.key === key ? state.rows : EMPTY,
    loading: Boolean(clubId && actorId && term.length >= 2 && state?.key !== key),
    error: state?.key === key && state.error,
  };
}
