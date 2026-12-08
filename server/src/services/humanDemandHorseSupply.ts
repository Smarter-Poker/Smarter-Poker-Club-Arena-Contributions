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
 *     registration). With nobody in at its start the empty-event rule (tournament/emptyPastStartEvent.ts,
 *     atomic_cancel_tournament) cancels it one minute later with nothing to refund (HELD_FOR_DEMAND_CANCEL_AFTER_MS,
 *     2026-12-07: thirty minutes left every empty satellite counted as a late start). The fixed 6 and 9 seat Sit & Go feeders (sng-v1, FixedSngHorsePlan) are a different mechanism and are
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
 *   tournamentSupply.satelliteWaitsForHuman   0 off, 1 on                      compiled 0
 *   tournamentSupply.mttNoHumanFieldScope     0 off, 1 events with no guarantee, 2 guaranteed events too
 *                                                                               compiled 0
 *   tournamentSupply.mttNoHumanFieldFraction  0.1 .. 1                          compiled 0.5
 *   tournamentSupply.guaranteedMttWaitsForHuman  0 off, 1 cancel at the start, 2 hold through late registration
 *                                                 (rule C below)               compiled 0
 *   tournamentSupply.spinWaitsForHuman           0 off, 1 on (rule D below)   compiled 0
 * With every switch at 0 every function here returns its input unchanged.
 *
 *  C. A GUARANTEED MTT NOBODY HAS ENTERED IS NOT DEALT (2026-12-07, BUILT AND SWITCHED OFF). Rule B does little for
 *     a guaranteed event: 195 of 198 ordinary paid MTTs a week carry a guarantee and horses are what cover it.
 *     With rule C on, the lobby before the start is exactly today's: horses pre-register and a person who enters
 *     before the start gets the normal event with its guarantee covered. When the event reaches its start with
 *     entrants and a complete read finds no person among them, it is not started; it is cancelled through the
 *     platform's one cancellation authority (atomic_cancel_tournament), which refunds every entry in full, a horse
 *     exactly as a person (CLAUDE.md 10.5), and closes the event's banks at zero. It never launched, so no hand was
 *     dealt and no guarantee shortfall exists. The decision is guaranteedMttStartVerdict below; the cancel and its
 *     last fresh read are tournament/guaranteedMttWaitsForPerson.ts. The same exemptions as rule B apply, and an
 *     event anyone holds an unredeemed satellite ticket for is always started.
 *
 *     VALUE 2, HELD THROUGH LATE REGISTRATION (2026-12-07, built and switched off). Measured over 21 days, 44 of
 *     the 54 such events a person played were first entered AFTER the start, through late registration, so a
 *     cancel at the start would take about two events a day away from real players. With value 2 the event is
 *     not dealt and not cancelled at its start: it stays open for registration, undealt, for as long as its
 *     late registration would have been open had it started on time (guaranteedMttHoldCloseMs). The moment
 *     a person enters it is started, fresh: level 1, full stacks for everyone, and late registration runs its
 *     normal length from that real start. If the window closes with no person it is cancelled exactly as value 1
 *     cancels at the start. The hold is recorded on the board (public.tournament_demand_holds) so the launch
 *     monitors measure a held event from the end of its hold, never from the advertised start, and a stuck one
 *     still pages. The effect is tournament/guaranteedMttWaitsForPerson.ts.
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
export const GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING =
  'tournamentSupply.guaranteedMttWaitsForHuman' as const;
export const SPIN_WAITS_FOR_HUMAN_SETTING = 'tournamentSupply.spinWaitsForHuman' as const;

/**
 *  D. A SPIN NOBODY HAS SAT AT GETS NO HORSE (2026-12-07, BUILT AND SWITCHED OFF). Today (the owner's seat-first
 *     ladder, 2026-11-08, sized by the 2026-12-03 ruling: four horse-seeded Spins at a time) one horse opens a Spin,
 *     a second sits after 60-80 minutes with no person, a third after another 30-60 and the horses play it out.
 *     Measured 2026-11-30 .. 2026-12-06 (tournaments, tournament_players, hand_history): 481 of 504 Spins that
 *     dealt had no person in them; since the 2026-12-03 ruling about 36 horse-only Spins and about 1,350 of the
 *     Spin hands a day. With rule D on, the Spin board mirrors rule A: no horse is the first to sit at a Spin, so
 *     every Spin waits at 0/3 for a person, and the moment a person sits the existing human path fills the field in
 *     3-7 minutes (seatFirstLadder.ts, HUMAN_ARRIVAL_*). A Spin that already holds a seat when the switch is turned
 *     on (a horse opened it earlier) is never stranded: it keeps its ladder and plays, exactly as rule A fills a
 *     satellite that already holds entrants. Heads-Up Sit & Gos and every satellite feeder are not touched.
 *     The decision is spinWaitsForHuman below; it is read by the Spin seeding budget (TournamentRecurringService
 *     checkAndLaunchSpins) and by the shared horse top-up for a seat-first board with no live seat
 *     (topUpWithHorses).
 */

/** Compiled defaults (owner directive 2026-12-07): all human-demand gates OFF — horse-only tournaments run normally. */
export const SATELLITE_WAITS_FOR_HUMAN_COMPILED = 0 as const;
export const MTT_NO_HUMAN_FIELD_SCOPE_COMPILED = 0 as const;
export const MTT_NO_HUMAN_FIELD_FRACTION_COMPILED = 0.5 as const;
/** Rule C ships OFF: it is switched on by publishing the setting, never by a deploy. */
export const GUARANTEED_MTT_WAITS_FOR_HUMAN_COMPILED = 0 as const;
/** Rule D ships OFF: today's Spin ladder byte for byte until the setting is published as 1. */
export const SPIN_WAITS_FOR_HUMAN_COMPILED = 0 as const;
/** The published value that cancels at the start (the 2026-12-07 rule, unchanged). */
export const GUARANTEED_MTT_WAITS_FOR_HUMAN_CANCEL_AT_START = 1 as const;
/** The published value that holds the event open through its late registration period. */
export const GUARANTEED_MTT_WAITS_FOR_HUMAN_HOLD = 2 as const;

export const MTT_NO_HUMAN_FIELD_SCOPE_OFF = 0 as const;
export const MTT_NO_HUMAN_FIELD_SCOPE_UNGUARANTEED = 1 as const;
export const MTT_NO_HUMAN_FIELD_SCOPE_ALL = 2 as const;

export interface HumanDemandSupplySettings {
  satelliteWaitsForHuman: boolean;
  /** 0 off, 1 events with no guarantee, 2 guaranteed events too. */
  mttNoHumanFieldScope: 0 | 1 | 2;
  /** Share of the normal field goal the fleet aims at while no person is entered. */
  mttNoHumanFieldFraction: number;
  /** Rule C: an ordinary guaranteed MTT with no person entered at its start is cancelled, not dealt. */
  guaranteedMttWaitsForHuman: boolean;
  /** Rule D: no horse is the first to sit at a Spin; a Spin waits at 0/3 for a person. */
  spinWaitsForHuman: boolean;
  /**
   * Rule C, value 2: instead of cancelling at the start, the event is held undealt through its late
   * registration period, started the moment a person enters, and cancelled only when that period closes.
   * Never true unless guaranteedMttWaitsForHuman is.
   */
  guaranteedMttHoldsThroughLateRegistration: boolean;
}

export const HUMAN_DEMAND_SUPPLY_OFF: HumanDemandSupplySettings = Object.freeze({
  satelliteWaitsForHuman: false,
  mttNoHumanFieldScope: 0,
  mttNoHumanFieldFraction: 1,
  guaranteedMttWaitsForHuman: false,
  spinWaitsForHuman: false,
  guaranteedMttHoldsThroughLateRegistration: false,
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
    // Exactly 1 (cancel at the start) or 2 (hold through late registration) is on. Anything else, a missing
    // key included, is off.
    guaranteedMttWaitsForHuman:
      v[GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING] === 1 ||
      v[GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING] === GUARANTEED_MTT_WAITS_FOR_HUMAN_HOLD,
    guaranteedMttHoldsThroughLateRegistration:
      v[GUARANTEED_MTT_WAITS_FOR_HUMAN_SETTING] === GUARANTEED_MTT_WAITS_FOR_HUMAN_HOLD,
    // Rule D, the same reading: exactly 1 is on, anything else is today's Spin ladder.
    spinWaitsForHuman: v[SPIN_WAITS_FOR_HUMAN_SETTING] === 1,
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

/**
 * RULE C's scope: the switch, rule B's exemptions (reused, not copied) and a guarantee that was READ and is above
 * zero. An unreadable guarantee is not a guarantee here: the event starts as it does today. Says nothing about who
 * is entered.
 */
export function guaranteedMttWaitApplies(
  settings: HumanDemandSupplySettings,
  event: HumanDemandSupplyEvent
): boolean {
  if (!settings.guaranteedMttWaitsForHuman) return false;
  if (smallerFieldExemption(event) !== null) return false;
  if (event.guaranteed_prize === null || event.guaranteed_prize === undefined) return false;
  const guarantee = Number(event.guaranteed_prize);
  return Number.isFinite(guarantee) && guarantee > 0;
}

/**
 * How long past its start rule C keeps asking the cancellation authority before it stops and lets the event start
 * as it does today. Inside TournamentNeverStarted's ten minutes (fn_tournament_metrics counts an entered MTT from
 * start + 10 minutes), so an event rule C could not cancel is started, never left to page.
 */
export const GUARANTEED_MTT_CANCEL_GIVE_UP_MS = 8 * 60 * 1000;

export type GuaranteedMttStartVerdict = 'start' | 'hold' | 'hold_open' | 'cancel';

/**
 * The longest a held event is ever kept open. No ordinary MTT's late registration runs this long (measured
 * 2026-12-07: nine to twelve levels of five to ten minutes); a window read as longer is cut to this, and the
 * database refuses to record a hold that ends more than four hours after the start.
 */
export const GUARANTEED_MTT_HOLD_MAX_MS = 3 * 60 * 60 * 1000;

/** The columns the hold window is computed from: the event's own published entry terms. */
export interface GuaranteedMttHoldTerms {
  late_reg_levels?: unknown;
  rebuy_levels?: unknown;
  late_reg_mins?: unknown;
  blind_structure?: unknown;
  is_multi_day?: unknown;
  total_days?: unknown;
}

function ladderWindowMs(raw: unknown, levels: number): number | undefined {
  let ladder: unknown = raw;
  if (typeof ladder === 'string') {
    try {
      ladder = JSON.parse(ladder);
    } catch {
      return undefined;
    }
  }
  if (!Array.isArray(ladder) || ladder.length < levels) return undefined;
  let total = 0;
  for (const level of ladder.slice(0, levels)) {
    const seconds =
      level && typeof level === 'object'
        ? Number((level as { durationMinutes?: unknown }).durationMinutes ?? 0) * 60 ||
          Number((level as { duration?: unknown }).duration)
        : NaN;
    if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
    total += seconds * 1000;
  }
  return Number.isSafeInteger(total) ? total : undefined;
}

/**
 * HOW LONG LATE REGISTRATION WOULD HAVE BEEN OPEN HAD THE EVENT STARTED ON TIME, in ms from the advertised start.
 *
 * The same two clocks the registration door itself reads (fn_tournament_late_registration_open, mirrored in
 * TournamentBrainContext): a level cap, late_reg_levels when it is set (zero included) and otherwise
 * rebuy_levels, whose window is the sum of the first that many entries of the event's own blind ladder; and a
 * minute deadline, late_reg_mins. Where both are set the door closes at whichever comes first, so the window is
 * the shorter. It is the nominal schedule: no synchronized break, maintenance pause or add-on minute is added.
 *
 *   a number  the window, never above GUARANTEED_MTT_HOLD_MAX_MS
 *   0         the event has no late registration at all: nobody could have entered after the start
 *   null      could not tell (terms unread or malformed, a level cap with an unreadable ladder and no minute
 *             deadline) or the event is multi-day: the caller starts it as it does today
 */
export function guaranteedMttHoldWindowMs(
  terms: GuaranteedMttHoldTerms | null | undefined
): number | null {
  if (!terms) return null;
  if (terms.is_multi_day === true) return null;
  const days = terms.total_days;
  if (days !== null && days !== undefined && Number(days) !== 1) return null;
  const whole = (v: unknown): number | null => {
    if (v === null || v === undefined) return 0;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const levels = whole(terms.late_reg_levels ?? terms.rebuy_levels);
  const minutes = whole(terms.late_reg_mins);
  if (levels === null || minutes === null || !Number.isSafeInteger(levels)) return null;
  const windows: number[] = [];
  if (levels > 0) {
    const ladder = ladderWindowMs(terms.blind_structure, levels);
    if (ladder !== undefined) windows.push(ladder);
    else if (!(minutes > 0)) return null;
  }
  if (minutes > 0) windows.push(Math.round(minutes * 60_000));
  if (windows.length === 0) return 0;
  return Math.min(GUARANTEED_MTT_HOLD_MAX_MS, ...windows);
}

/** The synchronized tournament break: minute 55 of every hour to the top of the next. */
const SYNCHRONIZED_BREAK_START_MINUTE = 55;
const SYNCHRONIZED_BREAK_MS = 5 * 60_000;
/**
 * Added to every hold with a late registration period. Measured on production over 21 days to 2026-12-07: six
 * people entered such an event after its nominal close (start + the ladder window), between 1.2 and 17.4 minutes
 * after it, because a running event's door stays open through its synchronized breaks, its add-on minute and the
 * hands that finish each level. With the breaks and the add-on minute counted the largest gap left was 6.4
 * minutes. Holding a little longer costs nothing (no hand is dealt); closing early would lose a player.
 */
export const GUARANTEED_MTT_HOLD_GRACE_MS = 10 * 60_000;

/** `playMs` of level clock starting at `startMs`, with the clock stopped from :55 to :00 of every hour. */
function afterSynchronizedBreaks(startMs: number, playMs: number): number {
  const HOUR = 60 * 60_000;
  const breakOffset = SYNCHRONIZED_BREAK_START_MINUTE * 60_000;
  let at = startMs;
  let left = playMs;
  // At most one break an hour: bounded by the window's own length.
  for (let i = 0; i < 12; i++) {
    const hourStart = Math.floor(at / HOUR) * HOUR;
    const breakStart = hourStart + breakOffset;
    if (at >= breakStart) {
      at = hourStart + HOUR; // inside a break: the clock starts when it ends
      continue;
    }
    if (at + left <= breakStart) return at + left;
    left -= breakStart - at;
    at = breakStart + SYNCHRONIZED_BREAK_MS;
  }
  return at + left;
}

/**
 * WHEN THE HOLD CLOSES: the instant late registration would have closed had the event started on time.
 *
 *   start + guaranteedMttHoldWindowMs (the nominal level and minute clocks)
 *         + five minutes for every synchronized :55 break the level clock would have crossed, when the event
 *           takes those breaks (synchronized_breaks) and its window is a level window
 *         + the add-on break (addon_break_minutes) when the event has an add-on, which ends its entry period
 *         + GUARANTEED_MTT_HOLD_GRACE_MS
 * and never later than start + GUARANTEED_MTT_HOLD_MAX_MS. An event with no late registration closes at its
 * start, with no allowance: nobody could have entered after it. null = could not tell (see the window).
 */
export function guaranteedMttHoldCloseMs(
  terms:
    | (GuaranteedMttHoldTerms & {
        synchronized_breaks?: unknown;
        add_on_available?: unknown;
        addon_break_minutes?: unknown;
      })
    | null
    | undefined,
  startTimeMs: number
): number | null {
  if (!Number.isFinite(startTimeMs)) return null;
  const windowMs = guaranteedMttHoldWindowMs(terms);
  if (windowMs === null || !terms) return null;
  if (windowMs === 0) return startTimeMs;
  let close =
    terms.synchronized_breaks === true
      ? afterSynchronizedBreaks(startTimeMs, windowMs)
      : startTimeMs + windowMs;
  if (terms.add_on_available === true) {
    const addOn = Number(terms.addon_break_minutes);
    if (Number.isFinite(addOn) && addOn > 0) close += Math.min(addOn, 15) * 60_000;
  }
  close += GUARANTEED_MTT_HOLD_GRACE_MS;
  return Math.min(startTimeMs + GUARANTEED_MTT_HOLD_MAX_MS, close);
}

/**
 * RULE C, the whole decision, for an event the start gate has reached (its preparation time has come).
 *
 *   'start'  today's behaviour: the caller goes on exactly as if this function did not exist.
 *   'hold'   before the advertised start, entrants on the roster and a complete read found no person: the field is
 *            not pre-seated yet. A person who registers in this last minute is seen and the event starts.
 *   'cancel' at or past the advertised start, same finding: offer the event to the cancellation authority.
 *
 * WITH VALUE 2 (settings.guaranteedMttHoldsThroughLateRegistration) the same finding at or past the start is
 *   'hold_open' until `holdCloseMs` (start + guaranteedMttHoldWindowMs): the event is neither started nor
 *            cancelled; it stays open for registration, undealt.
 *   'cancel' from `holdCloseMs`, for the same GUARANTEED_MTT_CANCEL_GIVE_UP_MS, then 'start'.
 * A window that could not be told (`holdCloseMs` null, not a number, or before the start) is 'start'.
 *
 * Every "could not tell" is 'start' (CLAUDE.md 10.86): an unread roster, an unknown entry state, an unreadable
 * ticket hint, a clock that is not a number. So is an empty roster (the existing empty-event rule owns it), a
 * finalized pool (it has left registration), an unredeemed satellite ticket for the event (a seat somebody won),
 * a cancel the authority refused, and an event more than GUARANTEED_MTT_CANCEL_GIVE_UP_MS past its start.
 */
export function guaranteedMttStartVerdict(p: {
  settings: HumanDemandSupplySettings;
  event: HumanDemandSupplyEvent;
  /** Registered or playing entrants from a COMPLETE roster read; undefined if unread. */
  rosterCount: number | undefined;
  /** true a person is entered, false a complete read found none, null could not tell. */
  humanEntered: boolean | null;
  /** true an unredeemed ticket for this event exists, false none, null could not tell. */
  ticketPending: boolean | null;
  poolFinalized: boolean;
  /** The cancellation authority refused this event, or a fresh read found demand: start it. */
  gaveUp: boolean;
  startTimeMs: number;
  nowMs: number;
  /** Value 2 only: when the hold closes (start + the late registration window); null if it cannot be told. */
  holdCloseMs?: number | null;
}): GuaranteedMttStartVerdict {
  if (!guaranteedMttWaitApplies(p.settings, p.event)) return 'start';
  if (p.poolFinalized || p.gaveUp) return 'start';
  if (p.rosterCount === undefined || !(p.rosterCount > 0)) return 'start';
  if (p.humanEntered !== false || p.ticketPending !== false) return 'start';
  if (!Number.isFinite(p.startTimeMs) || !Number.isFinite(p.nowMs)) return 'start';
  if (p.nowMs < p.startTimeMs) return 'hold';
  let cancelFromMs = p.startTimeMs;
  if (p.settings.guaranteedMttHoldsThroughLateRegistration) {
    const close = p.holdCloseMs;
    if (typeof close !== 'number' || !Number.isFinite(close) || close < p.startTimeMs)
      return 'start';
    if (p.nowMs < close) return 'hold_open';
    cancelFromMs = close;
  }
  if (p.nowMs - cancelFromMs > GUARANTEED_MTT_CANCEL_GIVE_UP_MS) return 'start';
  return 'cancel';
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

/** The columns rule D reads: the board's own row. */
export interface SpinSupplyBoard {
  variant?: unknown;
  satellite_target_id?: unknown;
  satellite_target?: unknown;
}

/** A Spin on the open board: variant spin and no satellite target. Never a Heads-Up or a feeder. */
export function isOpenBoardSpin(board: SpinSupplyBoard): boolean {
  if (board.variant !== 'spin') return false;
  return !hasSatelliteTarget(board as HumanDemandSupplyEvent);
}

/**
 * RULE D. True only when the switch is on, the board is an open-board Spin and a COMPLETE read found no live seat
 * on it (`liveSeats === 0`). Then no horse may be the first to sit. A board with any seat sold (a person, or a horse
 * seated before the switch was turned on) is always filled exactly as today, and an unreadable count (null, NaN)
 * never holds a horse back (CLAUDE.md 10.86).
 */
export function spinWaitsForHuman(
  settings: HumanDemandSupplySettings,
  board: SpinSupplyBoard,
  liveSeats: number | null
): boolean {
  return (
    settings.spinWaitsForHuman === true &&
    isOpenBoardSpin(board) &&
    typeof liveSeats === 'number' &&
    liveSeats === 0
  );
}

/**
 * RULE D on the Spin seeding budget: how many Spins may receive an OPENING horse this tick. With the switch on the
 * answer is zero, so no Spin is horse-seeded and every Spin stays open at 0/3 for a person. With it off the budget
 * is returned unchanged (today's four horse-seeded Spins, seatFirstLadder.ts SPIN_BOARD_OPEN_TARGET).
 */
export function spinOpeningSeedBudget(settings: HumanDemandSupplySettings, budget: number): number {
  return settings.spinWaitsForHuman === true ? 0 : budget;
}
