/**
 * The roster reads and compares its search in the form the server receives
 * (2026-12-01): "King " was a second full read and left "Not Yet Verified"
 * on screen. The page's form and ClubRosterService's must never drift.
 */
import { describe, expect, it } from 'vitest';
import { rosterServerSearch, sameRosterQuery } from '../../src/lib/rosterWorkspace';
import { normalizeRosterSearch } from '../../src/services/ClubRosterService';

describe('the roster query uses the server search', () => {
  it.each(['', 'King', ' King', 'King ', '  King Fish  ', 'x'.repeat(200), ' '.repeat(5)])(
    'matches the service for %j',
    (value) => {
      expect(rosterServerSearch(value)).toBe(normalizeRosterSearch(value));
    }
  );
  it('treats surrounding spaces as the same query', () => {
    const base = { search: 'King', filter: 'all', sort: 'activity', columns: [] } as never;
    expect(sameRosterQuery(base, { ...(base as object), search: 'King ' } as never)).toBe(true);
    expect(sameRosterQuery(base, { ...(base as object), search: 'Kin' } as never)).toBe(false);
  });
});
