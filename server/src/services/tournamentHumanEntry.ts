/**
 * IS A PERSON ENTERED IN THIS EVENT? (2026-12-06) The one read humanDemandHorseSupply.ts needs.
 *
 * true  = a complete read found an entry that is not a horse. Remembered for the life of the process: once a person
 *         has entered, the fleet supplies the normal field for the rest of the event.
 * false = a complete read found no such entry. Remembered for HUMAN_ENTRY_ABSENT_TTL_MS only, so a person who
 *         registers is seen within a minute.
 * null  = could not tell (a failed or truncated read). Never cached, never treated as false: the caller supplies
 *         the normal field (CLAUDE.md 10.86).
 *
 * is_horse is read to IDENTIFY who is on the roster and for nothing else (CLAUDE.md 10.5). This answer feeds only
 * the fleet's own registration decision.
 */
import { supabase } from './supabase.js';
import { reportError } from './errorReporter.js';
import { selectInChunks } from './supabase/chunkedIn.js';
import { rosterHasHuman } from './humanDemandHorseSupply.js';

export const HUMAN_ENTRY_ABSENT_TTL_MS = 60_000;
/** A roster this size is not read past: unknown, so the normal field. Rule A and B events are far smaller. */
export const HUMAN_ENTRY_ROSTER_LIMIT = 2_000;
const CACHE_MAX = 2_000;

const present = new Set<string>();
const absent = new Map<string, { until: number; rosterEmpty: boolean }>();
const inFlight = new Map<string, Promise<TournamentEntryState | null>>();

/**
 * What a complete roster read found. `rosterEmpty` matters to a satellite: horses are held back only from an event
 * nobody at all has entered, so an event that already holds entrants is always filled and played.
 */
export type TournamentEntryState =
  | { humanEntered: true }
  | { humanEntered: false; rosterEmpty: boolean };

async function read(tournamentId: string): Promise<TournamentEntryState | null> {
  const { data: roster, error } = await supabase
    .from('tournament_players')
    .select('user_id')
    .eq('tournament_id', tournamentId)
    .order('user_id', { ascending: true })
    .limit(HUMAN_ENTRY_ROSTER_LIMIT);
  if (error || !Array.isArray(roster)) {
    reportError(
      new Error(
        `[HumanDemandSupply] roster unreadable for ${tournamentId.slice(0, 8)}: ${error?.message ?? 'no rows'}`
      ),
      'HumanDemandSupply.roster_unreadable'
    );
    return null;
  }
  if (roster.length >= HUMAN_ENTRY_ROSTER_LIMIT) return null;
  const ids = [
    ...new Set(
      roster
        .map((r) => (r as { user_id?: unknown }).user_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
    ),
  ];
  if (roster.length === 0) return { humanEntered: false, rosterEmpty: true };
  // Entries with no readable user id: not an empty roster, and not a known person.
  if (ids.length === 0) return null;
  const horses = await selectInChunks<{ id: string }>(
    ids,
    (chunk) => supabase.from('profiles').select('id').in('id', chunk).eq('is_horse', true),
    'HumanDemandSupply.horseIds'
  );
  // selectInChunks has already reported the failed chunk.
  if (!horses.complete) return null;
  return rosterHasHuman(ids, new Set(horses.rows.map((h) => h.id)))
    ? { humanEntered: true }
    : { humanEntered: false, rosterEmpty: false };
}

/** See the file header. One read per event is in flight at a time. null = could not tell. */
export function tournamentEntryState(
  tournamentId: string,
  nowMs: number = Date.now()
): Promise<TournamentEntryState | null> {
  if (!tournamentId) return Promise.resolve(null);
  if (present.has(tournamentId)) return Promise.resolve({ humanEntered: true });
  const known = absent.get(tournamentId);
  if (known !== undefined && known.until > nowMs)
    return Promise.resolve({ humanEntered: false, rosterEmpty: known.rosterEmpty });
  const running = inFlight.get(tournamentId);
  if (running) return running;
  const started = read(tournamentId)
    .catch((err: unknown) => {
      reportError(err, 'HumanDemandSupply.human_entry_read_failed');
      return null;
    })
    .then((answer) => {
      if (answer?.humanEntered === true) {
        if (present.size >= CACHE_MAX) present.clear();
        present.add(tournamentId);
        absent.delete(tournamentId);
      } else if (answer) {
        if (absent.size >= CACHE_MAX) absent.clear();
        absent.set(tournamentId, {
          until: Date.now() + HUMAN_ENTRY_ABSENT_TTL_MS,
          rosterEmpty: answer.rosterEmpty,
        });
      }
      return answer;
    })
    .finally(() => inFlight.delete(tournamentId));
  inFlight.set(tournamentId, started);
  return started;
}

/** Is a person entered: true, false, or null for could not tell. */
export async function tournamentHumanEntered(
  tournamentId: string,
  nowMs: number = Date.now()
): Promise<boolean | null> {
  const state = await tournamentEntryState(tournamentId, nowMs);
  return state ? state.humanEntered : null;
}

/** Tests only. */
export function resetTournamentHumanEntryForTests(): void {
  present.clear();
  absent.clear();
  inFlight.clear();
}
