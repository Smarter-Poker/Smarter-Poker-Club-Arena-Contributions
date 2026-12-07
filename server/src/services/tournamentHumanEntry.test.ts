/**
 * IS A PERSON ENTERED? The roster read behind humanDemandHorseSupply.ts (2026-12-07).
 *
 * PostgREST caps every response at db-max-rows (1,000 on this project) without an error. The read first shipped
 * with a limit of 2,000 and called a roster incomplete only at 2,000 rows, so a roster of 1,000 or more came back
 * as its first 1,000 rows and was read as complete. A capped page is "could not tell", never "no person".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from './supabase.js';
import { POSTGREST_PAGE } from './supabase/pagination.js';
import {
  HUMAN_ENTRY_ROSTER_LIMIT,
  resetTournamentHumanEntryForTests,
  tournamentEntryState,
} from './tournamentHumanEntry.js';

vi.mock('./errorReporter.js', () => ({ reportError: vi.fn() }));

/** The database: `entrants` rows on the roster, every one of them a horse, capped as PostgREST caps. */
function database(entrants: number, opts: { rosterError?: boolean; person?: boolean } = {}) {
  const roster = Array.from({ length: entrants }, (_, i) => ({
    user_id: `horse-${String(i).padStart(5, '0')}`,
  }));
  if (opts.person && roster.length > 0) roster[roster.length - 1] = { user_id: 'zz-a-person' };
  vi.spyOn(supabase, 'from').mockImplementation((table: string) => {
    let limit = Infinity;
    let ids: string[] = [];
    const b: Record<string, any> = {};
    for (const method of ['select', 'eq', 'order']) b[method] = () => b;
    b.limit = (n: number) => {
      limit = n;
      return b;
    };
    b.in = (_key: string, values: string[]) => {
      ids = values;
      return b;
    };
    b.then = (resolve: (v: unknown) => unknown) =>
      Promise.resolve(
        table === 'tournament_players'
          ? opts.rosterError
            ? { data: null, error: { message: 'offline' } }
            : { data: roster.slice(0, Math.min(limit, POSTGREST_PAGE)), error: null }
          : { data: ids.filter((id) => id.startsWith('horse-')).map((id) => ({ id })), error: null }
      ).then(resolve);
    return b as never;
  });
}

describe('the roster read', () => {
  beforeEach(() => resetTournamentHumanEntryForTests());
  afterEach(() => vi.restoreAllMocks());

  it('never asks for more rows than one response can carry', () => {
    expect(HUMAN_ENTRY_ROSTER_LIMIT).toBeLessThanOrEqual(POSTGREST_PAGE);
  });

  it('an empty roster is empty, and a roster of horses holds no person', async () => {
    database(0);
    expect(await tournamentEntryState('t-empty')).toEqual({
      humanEntered: false,
      rosterEmpty: true,
    });
    database(40);
    expect(await tournamentEntryState('t-horses')).toEqual({
      humanEntered: false,
      rosterEmpty: false,
    });
  });

  it('finds the person on a complete roster', async () => {
    database(POSTGREST_PAGE - 1, { person: true });
    expect(await tournamentEntryState('t-person')).toEqual({ humanEntered: true });
  });

  it('a capped page is could-not-tell, not "no person": the rows past it were never read', async () => {
    // 1,200 entrants, the person sorts last; the response carries the first 1,000, every one a horse.
    database(1_200, { person: true });
    expect(await tournamentEntryState('t-capped')).toBeNull();
    database(POSTGREST_PAGE);
    expect(await tournamentEntryState('t-exactly-a-page')).toBeNull();
  });

  it('a failed read is could-not-tell and is not remembered', async () => {
    database(0, { rosterError: true });
    expect(await tournamentEntryState('t-failed')).toBeNull();
    database(0);
    expect(await tournamentEntryState('t-failed')).toEqual({
      humanEntered: false,
      rosterEmpty: true,
    });
  });
});
