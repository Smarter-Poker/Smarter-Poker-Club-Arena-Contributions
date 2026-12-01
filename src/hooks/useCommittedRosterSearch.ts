import { useRef } from 'react';
import { useDebounce } from './useDebounce';
import { rosterServerSearch } from '../lib/rosterWorkspace';

/** How long typing must pause before the roster reads the new search. */
export const ROSTER_SEARCH_DEBOUNCE_MS = 260;

/**
 * THE ROSTER'S SEARCH, AS TYPED, AS COMMITTED, AS THE SERVER SEES IT
 * (2026-12-01, out of ClubMembersPage).
 *
 * - `debouncedSearch` is the committed search: what the operator typed once
 *   typing pauses. A search restored from the saved workspace is committed at
 *   once (it was already validated), never debounced again.
 * - `settlingRef.current` is true while typed text is not yet committed. A
 *   read requested then is declined; the page reads when it settles.
 * - `querySearch` is the committed search in the server's form (trimmed and
 *   bounded like ClubRosterService), so "King " is the query "King".
 *
 * Pinned by tests/unit/useCommittedRosterSearch.test.ts.
 */
export function useCommittedRosterSearch(searchQuery: string, hydratedSearch: string | null) {
  const pendingSearch = useDebounce(searchQuery, ROSTER_SEARCH_DEBOUNCE_MS);
  const debouncedSearch = searchQuery === hydratedSearch ? searchQuery : pendingSearch;
  const settlingRef = useRef(false);
  settlingRef.current = searchQuery !== debouncedSearch;
  return {
    debouncedSearch,
    querySearch: rosterServerSearch(debouncedSearch),
    settlingRef,
  };
}
