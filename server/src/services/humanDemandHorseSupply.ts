/**
 * HORSE SUPPLY FOLLOWS HUMAN DEMAND IN TOURNAMENTS (2026-12-06, owner order: far fewer horse-only hands).
 *
 * Measured on production over seven Chicago days (2026-11-29 to 2026-12-05, hand_history): 139 satellites dealt
 * 61,570 hands and not one of those hands had a person in it; 185 of 205 ordinary paid MTTs never dealt a person in
 * and played 142,069 hands. Together about 29,000 of the platform's 76,000 hands a day, every one of them written
 * to the database, for games nobody was in.
 *
 * This module is the whole decision, pure, so it is tested without a database. It decides only HOW MANY HORSES THE
 * FLEET SENDS to an event (CLAUDE.md 10.5: the fleet is the horse's browser; choosing which lobby rows a horse
 * clicks is the fleet's plumbing). It is never read by a payout, a refund, a statistic or a report: a horse that
 * did enter is paid, refunded and counted exactly as a person is.
 *
 *  A. A SATELLITE WAITS FOR A PERSON. No horse enters a scheduled (MTT-format) satellite nobody has entered: a person
 *     enters first. An event that already holds entrants is always filled (nobody is left below a starting field). With a person in, the fleet fills it exactly as before (pre-start ramp, past-start top-up, late
 *     registration). With nobody in at its start it stays open for registration; thirty minutes later the existing
 *     empty-event rule (tournament/emptyPastStartEvent.ts, atomic_cancel_tournament) cancels it with nothing to
 *     refund. The fixed 6 and 9 seat Sit & Go feeders (sng-v1, FixedSngHorsePlan) are a different mechanism and are
 *     not touched.
 *
 *  B. AN ORDINARY PAID MTT WITH NO PERSON IN IT RUNS A SMALLER FIELD. While no person holds an entry, the fleet's
 *     field goal is the published fraction (default one half) of the normal goal, never below what the event needs
 *     to start. The moment a person enters, the normal goal applies again for every later arrival.
 *     A GUARANTEED event is a separate, higher scope (value 2) and is never planned below the entries that cover its
 *     guarantee plus one (the lowest field the normal plan itself ever draws): owner ruling 2026-11-05, horses
 *     register so there is no overlay. The overlay cover and closing rescue (HorseOverlayGuard) are not changed.
 *
 * EXEMPT FROM B, UNCHANGED (owner rulings): every free entry event (Free Buys and freerolls, 400 to 600 horses),
 * the Nightly 20K, the 40 Chip Freezeouts, the Sunday events, every pinned (featured) event, satellites (rule A is
 * theirs), and every Spin and Sit & Go (not an MTT format, never read here).
 *
 * LIVE SWITCHES, NO CUTOVER (standing rule 2026-11-15; engine/runtimeSettings/registry.ts, read every 30 s):
 *   tournamentSupply.satelliteWaitsForHuman   0 off, 1 on                      compiled 1
 *   tournamentSupply.mttNoHumanFieldScope     0 off, 1 events with no guarantee, 2 guaranteed events too
 *                                                                               compiled 1
 *   tournamentSupply.mttNoHumanFieldFraction  0.1 .. 1                          compiled 0.5
 * With both switches at 0 every function here returns its input unchanged.
 *
 * WHAT IT DOES NOT KNOW IS TODAY'S BEHAVIOUR (CLAUDE.md 10.86). An unreadable roster, an unreadable profile, a
 * missing settings snapshot or a value out of range all answer "a person may be in it": the fleet supplies the
 * normal field. The rule can only ever withhold horses on a complete read that found no person.
 */
import { isPersistedUnlimitedMtt } from '../tournament/tournamentEntryCapacity.js';

export const SATELLITE_WAITS_FOR_HUMAN_SETTING = 'tournamentSupply.satelliteWaitsForHuman' as const;
export const MTT_NO_HUMAN_FIELD_SCOPE_SETTING = 'tournamentSupply.mttNoHumanFieldScope' as const;
export const MTT_NO_HUMAN_FIELD_FRACTION_SETTING =
  'tournamentSupply.mttNoHumanFieldFraction' as const;

/** Compiled defaults: A on, B on for events with no guarantee, half field. */
export const SATELLITE_WAITS_FOR_HUMAN_COMPILED = 1 as const;
export const MTT_NO_HUMAN_FIELD_SCOPE_COMPILED = 1 as const;
export const MTT_NO_HUMAN_FIELD_FRACTION_COMPILED = 0.5 as const;

export const MTT_NO_HUMAN_FIELD_SCOPE_OFF = 0 as const;
export const MTT_NO_HUMAN_FIELD_SCOPE_UNGUARANTEED = 1 as const;
export const MTT_NO_HUMAN_FIELD_SCOPE_ALL = 2 as const;

export interface HumanDemandSupplySettings {
  satelliteWaitsForHuman: boolean;
  /** 0 off, 1 events with no guarantee, 2 guaranteed events too. */
  mttNoHumanFieldScope: 0 | 1 | 2;
  /** Share of the normal field goal the fleet aims at while no person is entered. */
  mttNoHumanFieldFraction: number;
}

export const HUMAN_DEMAND_SUPPLY_OFF: HumanDemandSupplySettings = Object.freeze({
  satelliteWaitsForHuman: false,
  mttNoHumanFieldScope: 0,
  mttNoHumanFieldFraction: 1,
});

/**
 * The switches one settings snapshot sets. A missing snapshot is OFF (an engine whose settings store never
 * started behaves as before this file existed); a snapshot carries every registered key, so a production engine
 * with nothing published reads the compiled defaults above.
 */
export function humanDemandSupplySettingsFrom(
  snapshot: { values?: Readonly<Record<string, number>> } | null | undefined
): HumanDemandSupplySettings {
  const v = snapshot?.values;
  if (!v) return HUMAN_DEMAND_SUPPLY_OFF;
  const scope = v[MTT_NO_HUMAN_FIELD_SCOPE_SETTING];
  const fraction = v[MTT_NO_HUMAN_FIELD_FRACTION_SETTING];
  const fractionOk =
    typeof fraction === 'number' && Number.isFinite(fraction) && fraction > 0 && fraction <= 1;
  return Object.freeze({
    satelliteWaitsForHuman: v[SATELLITE_WAITS_FOR_HUMAN_SETTING] === 1,
    // A fraction that cannot be read switches B off rather than guess a field.
    mttNoHumanFieldScope: fractionOk && (scope === 1 || scope === 2) ? scope : 0,
    mttNoHumanFieldFraction: fractionOk ? fraction : 1,
  });
}

/** The columns the decision reads. Every one is the event's own published row. */
export interface HumanDemandSupplyEvent {
  format_contract?: unknown;
  name?: unknown;
  is_pinned?: unknown;
  free_buy?: unknown;
  buy_in_amount?: unknown;
  buy_in_fee?: unknown;
  guaranteed_prize?: unknown;
  satellite_target_id?: unknown;
  satellite_target?: unknown;
  min_players?: unknown;
}

function isMttFormat(event: HumanDemandSupplyEvent): boolean {
  try {
    return isPersistedUnlimitedMtt(event as never);
  } catch {
    // An unreadable format is never a reason to withhold a horse.
    return false;
  }
}

function hasSatelliteTarget(event: HumanDemandSupplyEvent): boolean {
  const filled = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
  return filled(event.satellite_target_id) || filled(event.satellite_target);
}

/** A scheduled satellite: MTT format with a target. Never a fixed Sit & Go feeder (sng-v1). */
export function isScheduledSatellite(event: HumanDemandSupplyEvent): boolean {
  return isMttFormat(event) && hasSatelliteTarget(event);
}

function isFreeEntry(event: HumanDemandSupplyEvent): boolean {
  if (event.free_buy === true) return true;
  const buyIn = Number(event.buy_in_amount);
  const fee = Number(event.buy_in_fee ?? 0);
  // An unreadable price is treated as free: exempt, the normal field.
  if (event.buy_in_amount === null || event.buy_in_amount === undefined) return true;
  if (!Number.isFinite(buyIn) || !Number.isFinite(fee)) return true;
  return buyIn <= 0 && fee <= 0;
}

/**
 * Owner-exempt names. The Nightly 20K, the 40 Chip Freezeouts (ruling: about 200 players) and the Sunday events
 * keep their normal field with or without a person. A name that cannot be read is exempt.
 */
export const SMALLER_FIELD_EXEMPT_NAMES: readonly RegExp[] = Object.freeze([
  /nightly\s*20k/i,
  /\b40\s*chip\b.*\bfreezeout\b/i,
  /\bsunday\b/i,
]);

export type SmallerFieldExemption =
  | 'not_an_mtt'
  | 'satellite'
  | 'free_entry'
  | 'pinned'
  | 'owner_exempt_name'
  | null;

/** Why rule B never applies to this event, or null when it may. */
export function smallerFieldExemption(event: HumanDemandSupplyEvent): SmallerFieldExemption {
  if (!isMttFormat(event)) return 'not_an_mtt';
  if (hasSatelliteTarget(event)) return 'satellite';
  if (isFreeEntry(event)) return 'free_entry';
  if (event.is_pinned === true) return 'pinned';
  const name = typeof event.name === 'string' ? event.name.trim() : '';
  if (!name || SMALLER_FIELD_EXEMPT_NAMES.some((re) => re.test(name))) return 'owner_exempt_name';
  return null;
}

/**
 * Does the answer to "is a person entered?" change anything the fleet does for this event with these switches?
 * False means the roster need not be read at all: the cost of the rule is zero where it does not apply.
 */
export function humanDemandMatters(
  settings: HumanDemandSupplySettings,
  event: HumanDemandSupplyEvent
): boolean {
  if (settings.satelliteWaitsForHuman && isScheduledSatellite(event)) return true;
  return smallerFieldApplies(settings, event);
}

/** Rule B's scope: the switch, the exemptions and the guarantee. Says nothing about who is entered. */
export function smallerFieldApplies(
  settings: HumanDemandSupplySettings,
  event: HumanDemandSupplyEvent
): boolean {
  if (settings.mttNoHumanFieldScope === 0) return false;
  if (!(settings.mttNoHumanFieldFraction > 0) || settings.mttNoHumanFieldFraction >= 1)
    return false;
  if (smallerFieldExemption(event) !== null) return false;
  const guarantee = Number(event.guaranteed_prize ?? 0);
  // An unreadable guarantee is treated as a guarantee: the stricter scope.
  const guaranteed = !Number.isFinite(guarantee) || guarantee > 0;
  return guaranteed ? settings.mttNoHumanFieldScope === 2 : true;
}

/**
 * RULE A. True only when the switch is on, the event is a scheduled satellite and a COMPLETE read found the roster
 * empty (`humanEntered === false` and `rosterEmpty === true`). null (unknown) never holds a horse back.
 *
 * AN EVENT THAT ALREADY HOLDS ENTRANTS IS ALWAYS FILLED. With the rule on, no horse enters first, so entrants mean a
 * person started it. If that person later leaves, or the rule was switched on while horses were already registered,
 * the fleet still fills the event and it plays: holding horses back then would strand the entrants below the
 * starting field, in an event the empty-event cancel can no longer end.
 */
export function satelliteWaitsForHuman(
  settings: HumanDemandSupplySettings,
  event: HumanDemandSupplyEvent,
  humanEntered: boolean | null,
  rosterEmpty: boolean | null
): boolean {
  return (
    settings.satelliteWaitsForHuman &&
    isScheduledSatellite(event) &&
    humanEntered === false &&
    rosterEmpty === true
  );
}

/** The fewest entrants the event's own row says it needs to start (at least two). */
function startFloor(event: HumanDemandSupplyEvent): number {
  const min = Number(event.min_players);
  return Number.isSafeInteger(min) && min > 2 ? min : 2;
}

/** Entries whose buy-ins cover the guarantee; 0 with no guarantee or no price. */
export function guaranteeCoveringEntries(guarantee: unknown, entryAmount: unknown): number {
  const g = Number(guarantee);
  const e = Number(entryAmount);
  if (!Number.isFinite(g) || !Number.isFinite(e) || g <= 0 || e <= 0) return 0;
  const covering = Math.ceil(g / e);
  return Number.isSafeInteger(covering) ? covering : 0;
}

/**
 * RULE B. The field goal the fleet aims at: `normalGoal` unchanged unless the rule applies and a complete read
 * found no person entered. Then the larger of
 *   - the published fraction of the normal goal,
 *   - what the event needs to start (never above the normal goal), and
 *   - for a guaranteed event, the entries that cover the guarantee plus one,
 * and never more than the normal goal. `coveringEntries` is 0 for a goal the guarantee does not bind (the
 * pre-start opening field, which the late plan and the overlay cover complete).
 */
export function fieldGoalForDemand(p: {
  settings: HumanDemandSupplySettings;
  event: HumanDemandSupplyEvent;
  humanEntered: boolean | null;
  normalGoal: number;
  coveringEntries?: number;
}): number {
  const normal = p.normalGoal;
  if (!Number.isSafeInteger(normal) || normal <= 0) return normal;
  if (p.humanEntered !== false || !smallerFieldApplies(p.settings, p.event)) return normal;
  const covering = Math.max(0, Math.floor(Number(p.coveringEntries) || 0));
  const reduced = Math.max(
    Math.ceil(normal * p.settings.mttNoHumanFieldFraction),
    Math.min(normal, startFloor(p.event)),
    covering > 0 ? covering + 1 : 0
  );
  return Math.min(normal, reduced);
}

/**
 * Who on a roster is a person. Pure: `entrantIds` is every entry's user id, `horseIds` the ids among them that are
 * horses, both from complete reads. Identification only (CLAUDE.md 10.5).
 */
export function rosterHasHuman(
  entrantIds: readonly string[],
  horseIds: ReadonlySet<string>
): boolean {
  return entrantIds.some((id) => !horseIds.has(id));
}
