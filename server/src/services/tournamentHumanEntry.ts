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
/**
 * A roster this size is not read past: unknown, so the normal field. Rule A and B events are far smaller.
 * It is PostgREST's own page (db-max-rows, 1,000 on this project; supabase/pagination.ts POSTGREST_PAGE, held equal
 * by tournamentHumanEntry.test.ts rather than imported, because several suites mock that module): a larger limit is
 * silently capped there, so a roster of 1,000 or more came back as its first 1,000 rows and, at the 2,000 this
 * first shipped with, was read as complete (2026-12-07).
 */
export const HUMAN_ENTRY_ROSTER_LIMIT = 1_000;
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

/**
 * WHO HOLDS A CLAIM ON THIS EVENT RIGHT NOW (2026-12-07, humanDemandHorseSupply.ts rule C). Read fresh, never from
 * the minute-long memory above, immediately before an unattended guaranteed MTT is offered to the cancellation
 * authority: a person who registered ten seconds ago must be seen.
 *
 *   entrants        every roster row
 *   humanEntered    a row that is not a horse
 *   satelliteEntry  a row that came from a satellite (a seat somebody won)
 *   ticketPending   an unredeemed entry ticket for this event, whoever holds it
 *
 * null = could not tell (any read failed or was truncated). The caller then does NOT cancel.
 */
export interface TournamentDemandNow {
  entrants: number;
  humanEntered: boolean;
  satelliteEntry: boolean;
  ticketPending: boolean;
}

export async function readTournamentDemandNow(
  tournamentId: string
): Promise<TournamentDemandNow | null> {
  if (!tournamentId) return null;
  try {
    const { data: roster, error } = await supabase
      .from('tournament_players')
      .select('user_id, is_satellite_qualifier, source_satellite_id')
      .eq('tournament_id', tournamentId)
      .order('user_id', { ascending: true })
      .limit(HUMAN_ENTRY_ROSTER_LIMIT);
    if (error || !Array.isArray(roster) || roster.length >= HUMAN_ENTRY_ROSTER_LIMIT) return null;
    const rows = roster as {
      user_id?: unknown;
      is_satellite_qualifier?: unknown;
      source_satellite_id?: unknown;
    }[];
    const ids = [
      ...new Set(
        rows.map((r) => r.user_id).filter((id): id is string => typeof id === 'string' && !!id)
      ),
    ];
    // A row with no readable user id is not a known horse.
    if (rows.some((r) => typeof r.user_id !== 'string' || !r.user_id)) return null;
    const { data: tickets, error: ticketError } = await supabase
      .from('tournament_tickets')
      .select('id')
      .eq('source_tournament_id', tournamentId)
      .eq('status', 'issued')
      .limit(1);
    if (ticketError || !Array.isArray(tickets)) return null;
    let humanEntered = false;
    if (ids.length > 0) {
      const horses = await selectInChunks<{ id: string }>(
        ids,
        (chunk) => supabase.from('profiles').select('id').in('id', chunk).eq('is_horse', true),
        'HumanDemandSupply.demandNowHorseIds'
      );
      if (!horses.complete) return null;
      humanEntered = rosterHasHuman(ids, new Set(horses.rows.map((h) => h.id)));
    }
    if (humanEntered) {
      if (present.size >= CACHE_MAX) present.clear();
      present.add(tournamentId);
      absent.delete(tournamentId);
    }
    return {
      entrants: rows.length,
      humanEntered,
      satelliteEntry: rows.some(
        (r) =>
          r.is_satellite_qualifier === true ||
          (typeof r.source_satellite_id === 'string' && r.source_satellite_id.length > 0)
      ),
      ticketPending: tickets.length > 0,
    };
  } catch (err) {
    reportError(err, 'HumanDemandSupply.demand_now_read_failed');
    return null;
  }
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
